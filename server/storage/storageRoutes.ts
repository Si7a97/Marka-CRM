import crypto from 'node:crypto';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import type {
  AppStoreData,
  AuthPermission,
  StorageDriveSyncDirection,
  StorageFileCategory,
  StorageFileRecord,
  StorageFolderRecord,
  StorageOverviewResponse,
  StorageSectionKey,
} from '../../src/types.ts';
import { hasPermission, type AuthService } from '../auth.ts';
import { getGoogleConnection } from '../calendar/calendarStore.ts';
import {
  isOfflineGoogleOAuthConfigured,
  resolveTenantGoogleAccessToken,
} from '../calendar/googleWorkspaceService.ts';
import { createMediaStorage, sanitizeOriginalFileName } from '../mediaStorage.ts';
import { deleteMediaBlobFromPostgres, isPostgresConfigured } from '../postgresStore.ts';
import { publishRealtimeEvent } from '../realtime.ts';
import {
  classifyFileCategory,
  clearFailedDriveSyncJobs,
  collectFileUsageReferences,
  deleteFolderRecord,
  filterFilesBySection,
  getDriveConflict,
  getDriveSyncConfig,
  getEffectiveFolderSyncConfig,
  getFile,
  getFileByDriveId,
  getFolder,
  getTenantQuotaBytes,
  getTenantStorageUsageBytes,
  listDriveConflicts,
  listDriveSyncJobs,
  listFiles,
  listFolders,
  removeFilePermanently,
  resolveDriveConflictRecord,
  saveDriveSyncConfig,
  saveFile,
  saveFolder,
  wouldCreateFolderCycle,
} from './storageStore.ts';
import { downloadDriveFile, listDriveItems, updateDriveFileMetadata } from './googleDriveService.ts';
import {
  enqueuePushFileToDrive,
  enqueuePushFolderToDrive,
  enqueueRenameMoveDriveFile,
  enqueueTrashDriveFile,
  persistStorageFileBuffer,
  readStorageFileBuffer,
  syncDriveChangesForTenant,
} from './driveSyncWorker.ts';
import { registerDriveContentRoutes } from './driveContentRoutes.ts';

export interface StorageRouteDeps {
  authService: AuthService;
  storeGetter: () => AppStoreData;
  storeSaver: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
  sessionSecret?: string;
  fetchFn?: typeof fetch;
}

const mediaStorage = createMediaStorage();
const DEFAULT_SIGNED_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const ephemeralSigningSecret = crypto.randomBytes(32).toString('hex');

function getSigningSecret(configured?: string): string {
  const s = (configured || process.env.AUTH_SESSION_SECRET || '').trim();
  if (s.length >= 16) return s;
  return ephemeralSigningSecret;
}

export function createSignedStorageUrl(fileId: string, tenantId: string, secret?: string, ttlMs = DEFAULT_SIGNED_TTL_MS): string {
  const exp = Date.now() + ttlMs;
  const payload = `${tenantId}:${fileId}:${exp}`;
  const sig = crypto.createHmac('sha256', getSigningSecret(secret)).update(payload).digest('hex');
  return `/api/v1/storage/signed/${encodeURIComponent(fileId)}?t=${encodeURIComponent(tenantId)}&exp=${exp}&sig=${sig}`;
}

function verifySignedStorageUrl(fileId: string, tenantId: string, expStr: string, sigStr: string, secret?: string): boolean {
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Date.now() > exp || !tenantId || !sigStr) return false;
  const payload = `${tenantId}:${fileId}:${exp}`;
  const expected = crypto.createHmac('sha256', getSigningSecret(secret)).update(payload).digest('hex');
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(sigStr, 'utf-8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function getHeaderGoogleToken(req: Request): string | undefined {
  const raw = req.headers['x-google-access-token'];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

function decorateFile(
  file: StorageFileRecord,
  store: AppStoreData,
  secret?: string,
  includeRefs = false
): StorageFileRecord {
  const signed = createSignedStorageUrl(file.id, file.tenantId, secret);
  const refs = includeRefs ? collectFileUsageReferences(store, file.tenantId, file.id) : undefined;
  return {
    ...file,
    previewUrl: signed,
    downloadUrl: `${signed}&download=1`,
    ...(refs ? { usageReferences: refs, usageCount: refs.length } : {}),
  };
}

function parseDataBase64(raw: string): Buffer {
  const idx = raw.indexOf(',');
  const clean = idx >= 0 && raw.slice(0, idx).includes('base64') ? raw.slice(idx + 1) : raw;
  return Buffer.from(clean, 'base64');
}

function safeDownloadFilename(raw: string): string {
  return (raw || 'file').replace(/[\r\n"\\/:*?<>|]+/g, '_').trim().slice(0, 140) || 'file';
}

export function registerStorageRoutes(app: Express, deps: StorageRouteDeps): void {
  const { authService, storeGetter, auditLogger, sessionSecret, fetchFn = fetch } = deps;
  registerDriveContentRoutes(app, { authService, auditLogger, sessionSecret, fetchFn });
  const requireAuth = authService.requireAuth;

  const requirePerm = (perm: AuthPermission) => (req: Request, res: Response, next: () => void) => {
    if (!req.auth) return res.status(401).json({ error: 'Authentication required.' });
    if (!hasPermission(req.auth, perm)) {
      return res.status(403).json({ error: 'Insufficient permissions for this storage action.' });
    }
    next();
  };

  // ---- Signed Preview / Download (allows <img>/<video>/social publishing without exposing paths) ----
  app.get('/api/v1/storage/signed/:id', async (req: Request, res: Response) => {
    const fileId = req.params.id;
    const tenantId = String(req.query.t || '');
    const expStr = String(req.query.exp || '');
    const sigStr = String(req.query.sig || '');
    if (!verifySignedStorageUrl(fileId, tenantId, expStr, sigStr, sessionSecret)) {
      return res.status(403).json({ error: 'Invalid or expired file access link.' });
    }
    const file = getFile(tenantId, fileId);
    if (!file) return res.status(404).json({ error: 'File not found.' });
    const buf = await readStorageFileBuffer(file);
    if (!buf) return res.status(404).json({ error: 'File binary is unavailable.' });

    const isDownload = req.query.download === '1';
    const isSafeInlineMime = /^(image\/(jpeg|jpg|png|webp|gif)|video\/(mp4|webm|quicktime)|audio\/|application\/pdf|text\/plain)/i.test(
      file.mimeType
    );
    res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader(
      'Content-Disposition',
      `${isDownload || !isSafeInlineMime ? 'attachment' : 'inline'}; filename="${safeDownloadFilename(file.name)}"`
    );
    res.setHeader('Content-Length', String(buf.length));
    res.send(buf);
  });

  // ---- Overview ----
  app.get('/api/v1/storage/overview', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const allFiles = listFiles(tenantId);
    const activeFiles = allFiles.filter((f) => !f.trashedAt);
    const allFolders = listFolders(tenantId, false);
    const countsByCategory: Record<string, number> = {};
    for (const f of activeFiles) {
      countsByCategory[f.category] = (countsByCategory[f.category] || 0) + 1;
    }
    const driveConfig = getDriveSyncConfig(tenantId);
    const gConn = getGoogleConnection(tenantId);
    const payload: StorageOverviewResponse = {
      totalFiles: activeFiles.length,
      totalFolders: allFolders.length,
      totalBytes: getTenantStorageUsageBytes(tenantId),
      quotaBytes: getTenantQuotaBytes(),
      countsBySection: {
        all: activeFiles.length,
        my_files: activeFiles.filter((f) => f.ownerUserId === userId).length,
        shared: activeFiles.filter((f) => f.visibility === 'shared').length,
        recent: Math.min(60, activeFiles.length),
        starred: activeFiles.filter((f) => f.starredByUserIds.includes(userId)).length,
        trash: allFiles.filter((f) => Boolean(f.trashedAt)).length,
        drive: activeFiles.filter((f) => Boolean(f.driveFileId) || f.provider === 'google_drive').length,
        knowledge: activeFiles.filter(
          (f) => f.isKnowledgeSource || ['pdf', 'document', 'spreadsheet', 'text'].includes(f.category)
        ).length,
        media: activeFiles.filter((f) => ['image', 'video', 'audio'].includes(f.category)).length,
      },
      countsByCategory,
      driveConfig,
      openConflictsCount: listDriveConflicts(tenantId, false).length,
      pendingJobsCount: listDriveSyncJobs(tenantId, 100).filter(
        (j) => j.status === 'pending' || j.status === 'processing'
      ).length,
      googleConnected: Boolean(gConn?.status === 'connected'),
      googleEmail: gConn?.email,
    };
    res.json(payload);
  });

  // ---- List Files ----
  app.get('/api/v1/storage/files', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const section = (String(req.query.section || 'all') as StorageSectionKey) || 'all';
    const rawFolderId = req.query.folderId;
    const folderId =
      rawFolderId === undefined || rawFolderId === '__any__'
        ? undefined
        : rawFolderId === '' || rawFolderId === 'null' || rawFolderId === 'root'
          ? null
          : String(rawFolderId);
    const category = (String(req.query.category || 'all') as StorageFileCategory | 'all') || 'all';
    const sortBy = (String(req.query.sortBy || 'date') as 'name' | 'date' | 'size' | 'type') || 'date';
    const sortDir = req.query.sortDir === 'asc' ? 'asc' : 'desc';
    const search = String(req.query.q || '');
    const extensions = req.query.extensions
      ? String(req.query.extensions).split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    const allowedCategories = req.query.allowedCategories
      ? (String(req.query.allowedCategories).split(',').map((s) => s.trim()).filter(Boolean) as StorageFileCategory[])
      : undefined;

    const files = filterFilesBySection({
      tenantId,
      userId,
      section,
      folderId,
      search,
      category,
      sortBy,
      sortDir,
      extensions,
      allowedCategories,
    });
    const store = storeGetter();
    const folders =
      section === 'trash'
        ? listFolders(tenantId, true).filter((f) => Boolean(f.trashedAt))
        : listFolders(tenantId, false).filter((f) =>
            folderId === undefined ? true : (f.parentId ?? null) === folderId
          );

    res.json({
      files: files.map((f) => decorateFile(f, store, sessionSecret, false)),
      folders,
    });
  });

  // ---- Get Single File (with full usage references) ----
  app.get('/api/v1/storage/files/:id', requireAuth, (req: Request, res: Response) => {
    const file = getFile(req.auth!.tenantId, req.params.id);
    if (!file) return res.status(404).json({ error: 'File not found.' });
    res.json({ file: decorateFile(file, storeGetter(), sessionSecret, true) });
  });

  // ---- Generate Short-Lived Signed URL ----
  app.post('/api/v1/storage/files/:id/signed-url', requireAuth, (req: Request, res: Response) => {
    const file = getFile(req.auth!.tenantId, req.params.id);
    if (!file) return res.status(404).json({ error: 'File not found.' });
    const relativeUrl = createSignedStorageUrl(file.id, file.tenantId, sessionSecret);
    res.json({
      fileId: file.id,
      url: relativeUrl,
      downloadUrl: `${relativeUrl}&download=1`,
      fileName: file.name,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
    });
  });

  // ---- Authenticated File Content Stream (preview/download) ----
  app.get('/api/v1/storage/files/:id/content', requireAuth, async (req: Request, res: Response) => {
    const file = getFile(req.auth!.tenantId, req.params.id);
    if (!file) return res.status(404).json({ error: 'File not found.' });
    const buf = await readStorageFileBuffer(file);
    if (!buf) return res.status(404).json({ error: 'File content not available.' });
    const isDownload = req.query.download === '1';
    const isSafeInlineMime = /^(image\/(jpeg|jpg|png|webp|gif)|video\/(mp4|webm|quicktime)|audio\/|application\/pdf|text\/plain)/i.test(
      file.mimeType
    );
    res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `${isDownload || !isSafeInlineMime ? 'attachment' : 'inline'}; filename="${safeDownloadFilename(file.name)}"`
    );
    res.setHeader('Content-Length', String(buf.length));
    res.send(buf);
  });

  // ---- Upload Single or Multiple Files ----
  app.post('/api/v1/storage/files/upload', requireAuth, async (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const body = req.body as {
      folderId?: string | null;
      visibility?: 'private' | 'shared';
      tags?: string[];
      description?: string;
      files?: Array<{ fileName: string; mimeType: string; dataBase64: string }>;
      // Single-file shortcut
      fileName?: string;
      mimeType?: string;
      dataBase64?: string;
    };

    const incoming = Array.isArray(body.files)
      ? body.files
      : body.fileName && body.dataBase64
        ? [{ fileName: body.fileName, mimeType: body.mimeType || 'application/octet-stream', dataBase64: body.dataBase64 }]
        : [];

    if (incoming.length === 0) {
      return res.status(400).json({ error: 'At least one file is required.' });
    }
    if (incoming.length > 20) {
      return res.status(400).json({ error: 'You can upload up to 20 files at once.' });
    }

    const folderId = body.folderId ? String(body.folderId) : null;
    if (folderId && !getFolder(tenantId, folderId)) {
      return res.status(404).json({ error: 'Target folder not found.' });
    }

    const quota = getTenantQuotaBytes();
    let currentBytes = getTenantStorageUsageBytes(tenantId);
    const syncCfg = getEffectiveFolderSyncConfig(tenantId, folderId);
    const uploaded: StorageFileRecord[] = [];
    const errors: Array<{ fileName: string; error: string }> = [];
    const store = storeGetter();

    for (const item of incoming) {
      try {
        const buffer = parseDataBase64(item.dataBase64 || '');
        if (currentBytes + buffer.length > quota) {
          throw new Error('Workspace storage quota exceeded.');
        }
        const saved = await persistStorageFileBuffer({
          tenantId,
          buffer,
          mimeType: item.mimeType || 'application/octet-stream',
          fileName: item.fileName || 'upload.bin',
          validateStrict: true,
        });
        const nowIso = new Date().toISOString();
        const shouldPushDrive = syncCfg.enabled && syncCfg.direction !== 'drive_to_marka';
        const record: StorageFileRecord = {
          id: `file_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`,
          tenantId,
          folderId,
          name: saved.safeFileName,
          originalName: saved.safeFileName,
          mimeType: saved.mimeType,
          extension: saved.extension,
          category: classifyFileCategory(saved.mimeType, saved.safeFileName),
          sizeBytes: saved.sizeBytes,
          sha256: saved.sha256,
          provider: isPostgresConfigured() ? 'postgres' : 'local',
          storageKey: saved.storageKey,
          visibility: body.visibility === 'private' ? 'private' : 'shared',
          ownerUserId: auth.id,
          ownerName: auth.name,
          starredByUserIds: [],
          description: body.description?.trim().slice(0, 500) || undefined,
          tags: Array.isArray(body.tags) ? body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20) : [],
          isKnowledgeSource: false,
          version: 1,
          driveSyncStatus: shouldPushDrive ? 'pending' : 'none',
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        saveFile(record);
        currentBytes += saved.sizeBytes;
        if (shouldPushDrive) {
          enqueuePushFileToDrive(tenantId, record.id);
        }
        uploaded.push(decorateFile(record, store, sessionSecret, false));
        auditLogger(tenantId, auth.name, `Uploaded storage file "${record.name}"`, 'storage', record.id);
      } catch (err) {
        errors.push({
          fileName: item.fileName || 'file',
          error: err instanceof Error ? err.message : 'Upload failed.',
        });
      }
    }

    if (uploaded.length > 0) {
      publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'storage' } });
    }
    res.status(uploaded.length > 0 ? 201 : 400).json({ files: uploaded, errors });
  });

  // ---- Update File (rename, move, star, visibility, tags) ----
  app.patch('/api/v1/storage/files/:id', requireAuth, (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const file = getFile(tenantId, req.params.id);
    if (!file) return res.status(404).json({ error: 'File not found.' });
    const b = req.body as Partial<StorageFileRecord> & { starred?: boolean };
    const oldFolderId = file.folderId;
    const oldName = file.name;

    if (typeof b.name === 'string' && b.name.trim()) {
      file.name = sanitizeOriginalFileName(b.name.trim()) || file.name;
    }
    if (b.folderId !== undefined) {
      const nextFolderId = b.folderId ? String(b.folderId) : null;
      if (nextFolderId && !getFolder(tenantId, nextFolderId)) {
        return res.status(404).json({ error: 'Destination folder not found.' });
      }
      file.folderId = nextFolderId;
    }
    if (b.visibility === 'private' || b.visibility === 'shared') {
      file.visibility = b.visibility;
    }
    if (typeof b.description === 'string') {
      file.description = b.description.trim().slice(0, 500) || undefined;
    }
    if (Array.isArray(b.tags)) {
      file.tags = b.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20);
    }
    if (typeof b.starred === 'boolean') {
      const set = new Set(file.starredByUserIds);
      if (b.starred) set.add(auth.id);
      else set.delete(auth.id);
      file.starredByUserIds = Array.from(set);
    }
    file.updatedAt = new Date().toISOString();
    saveFile(file);

    // Propagate rename/move to Google Drive when linked & permitted
    if (file.driveFileId && (oldName !== file.name || oldFolderId !== file.folderId)) {
      const oldFolder = oldFolderId ? getFolder(tenantId, oldFolderId) : undefined;
      const newFolder = file.folderId ? getFolder(tenantId, file.folderId) : undefined;
      enqueueRenameMoveDriveFile(tenantId, file.id, {
        ...(oldName !== file.name ? { name: file.name } : {}),
        ...(oldFolderId !== file.folderId
          ? {
              newParentDriveId: newFolder?.driveFolderId || getDriveSyncConfig(tenantId).rootDriveFolderId,
              oldParentDriveId: oldFolder?.driveFolderId || file.driveParentId,
            }
          : {}),
      });
    }

    res.json({ file: decorateFile(file, storeGetter(), sessionSecret, true) });
  });

  // ---- Duplicate / Copy File ----
  app.post('/api/v1/storage/files/:id/duplicate', requireAuth, async (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const file = getFile(tenantId, req.params.id);
    if (!file) return res.status(404).json({ error: 'File not found.' });
    const targetFolderId = req.body?.folderId !== undefined ? (req.body.folderId || null) : file.folderId;
    if (targetFolderId && !getFolder(tenantId, targetFolderId)) {
      return res.status(404).json({ error: 'Destination folder not found.' });
    }
    const buf = await readStorageFileBuffer(file);
    if (!buf) return res.status(404).json({ error: 'Source file binary not found.' });
    const ext = path.extname(file.name);
    const base = ext ? file.name.slice(0, -ext.length) : file.name;
    const copyName = sanitizeOriginalFileName(`${base} (copy)${ext}`) || file.name;
    const saved = await persistStorageFileBuffer({
      tenantId,
      buffer: buf,
      mimeType: file.mimeType,
      fileName: copyName,
      validateStrict: false,
    });
    const nowIso = new Date().toISOString();
    const dup: StorageFileRecord = {
      ...file,
      id: `file_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`,
      folderId: targetFolderId,
      name: copyName,
      originalName: copyName,
      storageKey: saved.storageKey,
      sha256: saved.sha256,
      ownerUserId: auth.id,
      ownerName: auth.name,
      isKnowledgeSource: false,
      driveFileId: undefined,
      driveParentId: undefined,
      driveWebViewLink: undefined,
      driveModifiedTime: undefined,
      driveSyncStatus: 'none',
      trashedAt: undefined,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    saveFile(dup);
    res.status(201).json({ file: decorateFile(dup, storeGetter(), sessionSecret, false) });
  });

  // ---- Delete File (safe reference protection, Trash vs Permanent) ----
  app.delete('/api/v1/storage/files/:id', requireAuth, async (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const file = getFile(tenantId, req.params.id);
    if (!file) return res.status(404).json({ error: 'File not found.' });
    const permanent = req.query.permanent === 'true';
    const confirmReferenced = req.query.confirmReferenced === 'true';
    const refs = collectFileUsageReferences(storeGetter(), tenantId, file.id);

    if (refs.length > 0 && !confirmReferenced) {
      return res.status(409).json({
        error: 'This file is actively used inside MARKA CRM. Confirm deletion to proceed.',
        code: 'FILE_IN_USE',
        usageReferences: refs,
      });
    }

    if (!permanent && !file.trashedAt) {
      file.trashedAt = new Date().toISOString();
      file.updatedAt = file.trashedAt;
      saveFile(file);
      const driveCfg = getDriveSyncConfig(tenantId);
      if (file.driveFileId && driveCfg.deletionPolicy === 'trash_remote') {
        enqueueTrashDriveFile(tenantId, file.id, file.driveFileId);
      }
      auditLogger(tenantId, auth.name, `Moved file "${file.name}" to Trash`, 'storage', file.id);
      return res.json({ ok: true, trashed: true, file: decorateFile(file, storeGetter(), sessionSecret, false) });
    }

    // Permanent delete
    const removed = removeFilePermanently(tenantId, file.id);
    if (removed?.storageKey) {
      mediaStorage.deleteAsset({
        id: removed.id,
        tenantId,
        kind: 'storage_file',
        storageKey: removed.storageKey,
        mimeType: removed.mimeType,
        fileName: removed.originalName,
        sizeBytes: removed.sizeBytes,
        sha256: removed.sha256,
        createdAt: removed.createdAt,
      });
      if (isPostgresConfigured()) {
        await deleteMediaBlobFromPostgres(tenantId, removed.storageKey).catch(() => undefined);
      }
    }
    const driveCfg = getDriveSyncConfig(tenantId);
    if (removed?.driveFileId && driveCfg.deletionPolicy === 'trash_remote') {
      enqueueTrashDriveFile(tenantId, removed.id, removed.driveFileId);
    }
    auditLogger(tenantId, auth.name, `Permanently deleted file "${file.name}"`, 'storage', file.id);
    res.json({ ok: true, deleted: true });
  });

  // ---- Restore File from Trash ----
  app.post('/api/v1/storage/files/:id/restore', requireAuth, (req: Request, res: Response) => {
    const file = getFile(req.auth!.tenantId, req.params.id);
    if (!file) return res.status(404).json({ error: 'File not found.' });
    file.trashedAt = undefined;
    file.updatedAt = new Date().toISOString();
    saveFile(file);
    res.json({ file: decorateFile(file, storeGetter(), sessionSecret, false) });
  });

  // ---- Bulk Operations ----
  app.post('/api/v1/storage/bulk', requireAuth, async (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const { action, fileIds, targetFolderId, confirmReferenced } = (req.body || {}) as {
      action: 'move' | 'star' | 'unstar' | 'trash' | 'restore' | 'delete';
      fileIds: string[];
      targetFolderId?: string | null;
      confirmReferenced?: boolean;
    };
    if (!Array.isArray(fileIds) || fileIds.length === 0) {
      return res.status(400).json({ error: 'No files selected.' });
    }
    const store = storeGetter();
    let affected = 0;
    const blocked: Array<{ id: string; name: string; refsCount: number }> = [];

    for (const id of fileIds.slice(0, 100)) {
      const f = getFile(tenantId, id);
      if (!f) continue;
      if (action === 'move') {
        if (targetFolderId && !getFolder(tenantId, targetFolderId)) {
          return res.status(404).json({ error: 'Destination folder not found.' });
        }
        f.folderId = targetFolderId ?? null;
        f.updatedAt = new Date().toISOString();
        saveFile(f);
        affected += 1;
      } else if (action === 'star') {
        if (!f.starredByUserIds.includes(auth.id)) f.starredByUserIds.push(auth.id);
        saveFile(f);
        affected += 1;
      } else if (action === 'unstar') {
        f.starredByUserIds = f.starredByUserIds.filter((u) => u !== auth.id);
        saveFile(f);
        affected += 1;
      } else if (action === 'trash') {
        const refs = collectFileUsageReferences(store, tenantId, f.id);
        if (refs.length > 0 && !confirmReferenced) {
          blocked.push({ id: f.id, name: f.name, refsCount: refs.length });
          continue;
        }
        f.trashedAt = new Date().toISOString();
        f.updatedAt = f.trashedAt;
        saveFile(f);
        affected += 1;
      } else if (action === 'restore') {
        f.trashedAt = undefined;
        f.updatedAt = new Date().toISOString();
        saveFile(f);
        affected += 1;
      } else if (action === 'delete') {
        const refs = collectFileUsageReferences(store, tenantId, f.id);
        if (refs.length > 0 && !confirmReferenced) {
          blocked.push({ id: f.id, name: f.name, refsCount: refs.length });
          continue;
        }
        const rem = removeFilePermanently(tenantId, f.id);
        if (rem?.storageKey) {
          mediaStorage.deleteAsset({
            id: rem.id,
            tenantId,
            kind: 'storage_file',
            storageKey: rem.storageKey,
            mimeType: rem.mimeType,
            fileName: rem.originalName,
            sizeBytes: rem.sizeBytes,
            sha256: rem.sha256,
            createdAt: rem.createdAt,
          });
          if (isPostgresConfigured()) {
            await deleteMediaBlobFromPostgres(tenantId, rem.storageKey).catch(() => undefined);
          }
        }
        affected += 1;
      }
    }

    res.json({ ok: true, affected, blocked });
  });

  // ---- Folders CRUD ----
  app.get('/api/v1/storage/folders', requireAuth, (req: Request, res: Response) => {
    const includeTrashed = req.query.includeTrashed === 'true';
    res.json({ folders: listFolders(req.auth!.tenantId, includeTrashed) });
  });

  app.post('/api/v1/storage/folders', requireAuth, (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const b = req.body as Partial<StorageFolderRecord>;
    const name = sanitizeOriginalFileName(String(b.name || '').trim());
    if (!name) return res.status(400).json({ error: 'Folder name is required.' });
    const parentId = b.parentId ? String(b.parentId) : null;
    if (parentId && !getFolder(tenantId, parentId)) {
      return res.status(404).json({ error: 'Parent folder not found.' });
    }
    const nowIso = new Date().toISOString();
    const folder: StorageFolderRecord = {
      id: `fld_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      tenantId,
      name,
      parentId,
      visibility: b.visibility === 'private' ? 'private' : 'shared',
      ownerUserId: auth.id,
      ownerName: auth.name,
      color: typeof b.color === 'string' ? b.color.slice(0, 20) : undefined,
      driveSyncEnabled: Boolean(b.driveSyncEnabled),
      driveSyncDirection: b.driveSyncDirection,
      driveSyncStatus: b.driveSyncEnabled ? 'pending' : 'none',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    saveFolder(folder);
    const parentCfg = getEffectiveFolderSyncConfig(tenantId, parentId);
    if (folder.driveSyncEnabled || (parentCfg.enabled && parentCfg.direction !== 'drive_to_marka')) {
      enqueuePushFolderToDrive(tenantId, folder.id);
    }
    res.status(201).json({ folder });
  });

  app.patch('/api/v1/storage/folders/:id', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const folder = getFolder(tenantId, req.params.id);
    if (!folder) return res.status(404).json({ error: 'Folder not found.' });
    const b = req.body as Partial<StorageFolderRecord>;
    if (typeof b.name === 'string' && b.name.trim()) {
      folder.name = sanitizeOriginalFileName(b.name.trim()) || folder.name;
    }
    if (b.parentId !== undefined) {
      const nextParent = b.parentId ? String(b.parentId) : null;
      if (wouldCreateFolderCycle(tenantId, folder.id, nextParent)) {
        return res.status(400).json({ error: 'Cannot move a folder into itself or one of its subfolders.' });
      }
      if (nextParent && !getFolder(tenantId, nextParent)) {
        return res.status(404).json({ error: 'Destination parent folder not found.' });
      }
      folder.parentId = nextParent;
    }
    if (b.visibility === 'private' || b.visibility === 'shared') folder.visibility = b.visibility;
    if (typeof b.driveSyncEnabled === 'boolean') folder.driveSyncEnabled = b.driveSyncEnabled;
    if (b.driveSyncDirection) folder.driveSyncDirection = b.driveSyncDirection;
    folder.updatedAt = new Date().toISOString();
    saveFolder(folder);
    if (folder.driveSyncEnabled && !folder.driveFolderId) {
      enqueuePushFolderToDrive(tenantId, folder.id);
    }
    res.json({ folder });
  });

  app.delete('/api/v1/storage/folders/:id', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const folder = getFolder(tenantId, req.params.id);
    if (!folder) return res.status(404).json({ error: 'Folder not found.' });
    const hasChildFolders = listFolders(tenantId, false).some((f) => f.parentId === folder.id);
    const hasFiles = listFiles(tenantId).some((f) => !f.trashedAt && f.folderId === folder.id);
    if ((hasChildFolders || hasFiles) && req.query.force !== 'true') {
      return res.status(409).json({
        error: 'Folder is not empty. Move or delete its contents first, or confirm recursive trash.',
      });
    }
    if (req.query.force === 'true') {
      const nowIso = new Date().toISOString();
      for (const f of listFiles(tenantId)) {
        if (f.folderId === folder.id && !f.trashedAt) {
          f.trashedAt = nowIso;
          saveFile(f);
        }
      }
      deleteFolderRecord(tenantId, folder.id);
      return res.json({ ok: true });
    }
    deleteFolderRecord(tenantId, folder.id);
    res.json({ ok: true });
  });

  // ---- Google Drive Sync Config, Browse, Manual Sync & Conflicts ----
  app.get('/api/v1/storage/drive/config', requireAuth, requirePerm('settings:view'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const gConn = getGoogleConnection(tenantId);
    const backgroundSyncReady = Boolean(
      gConn?.status === 'connected' && gConn.refreshTokenEnc && isOfflineGoogleOAuthConfigured()
    );
    res.json({
      config: getDriveSyncConfig(tenantId),
      conflicts: listDriveConflicts(tenantId, false),
      jobs: listDriveSyncJobs(tenantId, 25),
      googleConnected: Boolean(gConn?.status === 'connected'),
      googleEmail: gConn?.email,
      googleAuthMode: gConn?.authMode || 'none',
      backgroundSyncReady,
    });
  });

  app.delete('/api/v1/storage/drive/jobs/failed', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const cleared = clearFailedDriveSyncJobs(req.auth!.tenantId);
    res.json({ ok: true, cleared });
  });

  app.put('/api/v1/storage/drive/config', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const b = req.body as {
      enabled?: boolean;
      direction?: StorageDriveSyncDirection;
      rootDriveFolderId?: string;
      rootDriveFolderName?: string;
      syncedFolderIds?: string[];
      deletionPolicy?: 'keep_remote' | 'trash_remote';
    };
    const next = saveDriveSyncConfig(tenantId, {
      ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}),
      ...(b.direction && ['bidirectional', 'marka_to_drive', 'drive_to_marka'].includes(b.direction)
        ? { direction: b.direction }
        : {}),
      ...(b.rootDriveFolderId !== undefined ? { rootDriveFolderId: b.rootDriveFolderId || undefined } : {}),
      ...(b.rootDriveFolderName !== undefined ? { rootDriveFolderName: b.rootDriveFolderName || undefined } : {}),
      ...(Array.isArray(b.syncedFolderIds) ? { syncedFolderIds: b.syncedFolderIds.map(String) } : {}),
      ...(b.deletionPolicy === 'keep_remote' || b.deletionPolicy === 'trash_remote'
        ? { deletionPolicy: b.deletionPolicy }
        : {}),
    });
    res.json({ config: next });
  });

  app.get('/api/v1/storage/drive/browse', requireAuth, async (req: Request, res: Response) => {
    try {
      const tok = await resolveTenantGoogleAccessToken(req.auth!.tenantId, getHeaderGoogleToken(req), fetchFn);
      if (!tok.token) {
        return res.status(401).json({ error: tok.error || 'Connect Google Workspace to browse Google Drive.' });
      }
      const items = await listDriveItems({
        accessToken: tok.token,
        parentId: req.query.parentId ? String(req.query.parentId) : undefined,
        foldersOnly: req.query.foldersOnly === 'true',
        search: req.query.q ? String(req.query.q) : undefined,
        pageSize: 60,
        fetchImpl: fetchFn,
      });
      res.json({ items, authMode: tok.authMode });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to browse Google Drive.' });
    }
  });

  app.post('/api/v1/storage/drive/sync', requireAuth, async (req: Request, res: Response) => {
    const result = await syncDriveChangesForTenant({
      tenantId: req.auth!.tenantId,
      headerGoogleToken: getHeaderGoogleToken(req),
      fetchImpl: fetchFn,
    });
    if (!result.ok) {
      const errText = (result.error || '').toLowerCase();
      const status = result.isAuth || result.status === 401 || /authorized|authorization|expired/.test(errText)
        ? 401
        : result.isQuota || result.status === 429
          ? 429
          : result.status && result.status >= 500
            ? 502
            : 400;
      return res.status(status).json(result);
    }
    res.json(result);
  });

  app.post('/api/v1/storage/drive/import', requireAuth, async (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const { driveFileId, name, mimeType, folderId } = (req.body || {}) as {
      driveFileId: string;
      name: string;
      mimeType: string;
      folderId?: string | null;
    };
    if (!driveFileId || !name) {
      return res.status(400).json({ error: 'driveFileId and name are required.' });
    }
    const existing = getFileByDriveId(tenantId, driveFileId);
    if (existing) {
      return res.json({ file: decorateFile(existing, storeGetter(), sessionSecret, false), deduplicated: true });
    }
    try {
      const tok = await resolveTenantGoogleAccessToken(tenantId, getHeaderGoogleToken(req), fetchFn);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });
      const dl = await downloadDriveFile({ accessToken: tok.token, driveFileId, mimeType, fetchImpl: fetchFn });
      const finalName =
        dl.extension && !name.toLowerCase().endsWith(`.${dl.extension}`) ? `${name}.${dl.extension}` : name;
      const saved = await persistStorageFileBuffer({
        tenantId,
        buffer: dl.buffer,
        mimeType: dl.mimeType,
        fileName: finalName,
        validateStrict: false,
      });
      const nowIso = new Date().toISOString();
      const rec: StorageFileRecord = {
        id: `file_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`,
        tenantId,
        folderId: folderId || null,
        name: saved.safeFileName,
        originalName: saved.safeFileName,
        mimeType: saved.mimeType,
        extension: saved.extension,
        category: classifyFileCategory(saved.mimeType, saved.safeFileName),
        sizeBytes: saved.sizeBytes,
        sha256: saved.sha256,
        provider: 'google_drive',
        storageKey: saved.storageKey,
        visibility: 'shared',
        ownerUserId: auth.id,
        ownerName: auth.name,
        starredByUserIds: [],
        tags: ['google-drive'],
        isKnowledgeSource: false,
        version: 1,
        driveFileId,
        driveSyncStatus: 'synced',
        lastSyncedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      saveFile(rec);
      res.status(201).json({ file: decorateFile(rec, storeGetter(), sessionSecret, false) });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to import file from Drive.' });
    }
  });

  app.post('/api/v1/storage/drive/conflicts/:id/resolve', requireAuth, async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const resolution = req.body?.resolution === 'keep_remote' ? 'keep_remote' : 'keep_local';
    const conflict = getDriveConflict(tenantId, req.params.id);
    if (!conflict) return res.status(404).json({ error: 'Conflict not found.' });
    const file = getFile(tenantId, conflict.fileId);
    if (file) {
      if (resolution === 'keep_remote') {
        file.name = conflict.remoteName;
        file.driveModifiedTime = conflict.remoteModifiedAt;
        file.driveSyncStatus = 'synced';
        file.lastSyncedAt = new Date().toISOString();
        saveFile(file);
      } else {
        const tok = await resolveTenantGoogleAccessToken(tenantId, getHeaderGoogleToken(req), fetchFn);
        if (tok.token) {
          await updateDriveFileMetadata({
            accessToken: tok.token,
            driveFileId: conflict.driveFileId,
            name: file.name,
            fetchImpl: fetchFn,
          }).catch(() => undefined);
        } else {
          enqueueRenameMoveDriveFile(tenantId, file.id, { name: file.name });
        }
        file.driveSyncStatus = 'synced';
        file.lastSyncedAt = new Date().toISOString();
        saveFile(file);
      }
    }
    const resolved = resolveDriveConflictRecord(tenantId, conflict.id, resolution);
    res.json({ ok: true, conflict: resolved, file: file ? decorateFile(file, storeGetter(), sessionSecret, false) : null });
  });
}
