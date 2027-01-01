import path from 'node:path';
import crypto from 'node:crypto';
import type { StorageDriveSyncJob, StorageFileRecord } from '../../src/types.ts';
import { resolveTenantGoogleAccessToken } from '../calendar/googleWorkspaceService.ts';
import { createMediaStorage, sanitizeOriginalFileName } from '../mediaStorage.ts';
import {
  getMediaBlobFromPostgres,
  isPostgresConfigured,
  saveMediaBlobToPostgres,
} from '../postgresStore.ts';
import { publishRealtimeEvent } from '../realtime.ts';
import {
  classifyFileCategory,
  claimDueDriveSyncJobs,
  clearFailedDriveSyncJobs,
  enqueueDriveSyncJob,
  getDriveSyncConfig,
  getFile,
  getFileByDriveId,
  getFolder,
  getFolderByDriveId,
  getLatestDriveSyncJob,
  listDriveEnabledTenants,
  recordDriveConflict,
  saveDriveSyncConfig,
  saveDriveSyncJob,
  saveFile,
  saveFolder,
} from './storageStore.ts';
import {
  createDriveFolder,
  downloadDriveFile,
  DriveApiError,
  getDriveStartPageToken,
  isSupportedDriveDownloadMime,
  listDriveChanges,
  listDriveItems,
  updateDriveFileMetadata,
  uploadDriveFile,
} from './googleDriveService.ts';

const mediaStorage = createMediaStorage();

export interface DriveAutomationFilter {
  watchedFolderIds?: string[];
  allowedMimeTypes?: string[];
  filenameContains?: string;
}

export interface DriveAutomationEvent {
  tenantId: string;
  eventName:
    | 'drive.file_created'
    | 'drive.file_changed'
    | 'drive.file_moved'
    | 'drive.file_trashed'
    | 'drive.folder_changed';
  idempotencyKey: string;
  payload: Record<string, unknown>;
}

export type DriveAutomationEventListener = (ev: DriveAutomationEvent) => void;
const driveAutomationListeners = new Set<DriveAutomationEventListener>();

export function registerDriveAutomationEventListener(listener: DriveAutomationEventListener): () => void {
  driveAutomationListeners.add(listener);
  return () => {
    driveAutomationListeners.delete(listener);
  };
}

function emitDriveAutomationEvent(ev: DriveAutomationEvent): void {
  for (const listener of Array.from(driveAutomationListeners)) {
    try {
      listener(ev);
    } catch (err) {
      console.warn('[DriveSyncWorker] automation listener error:', err instanceof Error ? err.message : err);
    }
  }
}

export function matchesDriveAutomationFilter(
  item: { name?: string; mimeType?: string; parents?: string[] },
  filter: DriveAutomationFilter
): boolean {
  const watched = (filter.watchedFolderIds || []).map((x) => x.trim()).filter(Boolean);
  if (watched.length > 0) {
    const parents = item.parents || [];
    if (!parents.some((p) => watched.includes(p))) return false;
  }
  const mimes = (filter.allowedMimeTypes || []).map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (mimes.length > 0) {
    const mime = String(item.mimeType || '').toLowerCase();
    if (!mimes.some((m) => mime === m || mime.startsWith(m))) return false;
  }
  if (filter.filenameContains && filter.filenameContains.trim()) {
    const needle = filter.filenameContains.trim().toLowerCase();
    if (!String(item.name || '').toLowerCase().includes(needle)) return false;
  }
  return true;
}

export async function readStorageFileBuffer(file: StorageFileRecord): Promise<Buffer | null> {
  if (!file.storageKey) return null;
  if (isPostgresConfigured()) {
    try {
      const blob = await getMediaBlobFromPostgres(file.tenantId, file.storageKey);
      if (blob?.buffer) return blob.buffer;
    } catch {
      // fall through to disk
    }
  }
  return mediaStorage.readBuffer({
    id: file.id,
    tenantId: file.tenantId,
    kind: 'storage_file',
    storageKey: file.storageKey,
    mimeType: file.mimeType,
    fileName: file.originalName,
    sizeBytes: file.sizeBytes,
    sha256: file.sha256,
    createdAt: file.createdAt,
  });
}

export async function persistStorageFileBuffer(params: {
  tenantId: string;
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  validateStrict?: boolean;
}): Promise<{ storageKey: string; sha256: string; sizeBytes: number; mimeType: string; safeFileName: string; extension: string }> {
  const asset = mediaStorage.saveBuffer({
    tenantId: params.tenantId,
    buffer: params.buffer,
    mimeType: params.mimeType,
    originalFileName: params.fileName,
    kind: 'storage_file',
    validateStrict: params.validateStrict,
    persistToDisk: true,
  });
  if (isPostgresConfigured()) {
    await saveMediaBlobToPostgres({
      assetId: asset.storageKey,
      tenantId: params.tenantId,
      mimeType: asset.mimeType,
      buffer: params.buffer,
      sha256: asset.sha256,
      createdAt: new Date().toISOString(),
    });
  }
  const ext = path.extname(asset.storageKey).replace(/^\./, '').toLowerCase();
  return {
    storageKey: asset.storageKey,
    sha256: asset.sha256,
    sizeBytes: asset.sizeBytes,
    mimeType: asset.mimeType,
    safeFileName: asset.fileName,
    extension: ext,
  };
}

function computeBackoffMs(attempts: number, isQuota: boolean): number {
  const base = isQuota ? 120_000 : 30_000;
  const exp = Math.min(60 * 60_000, base * Math.pow(2, Math.max(0, attempts - 1)));
  return exp + Math.floor(Math.random() * 10_000);
}

export function enqueuePushFileToDrive(tenantId: string, fileId: string): StorageDriveSyncJob {
  return enqueueDriveSyncJob({ tenantId, type: 'push_file', entityId: fileId });
}

export function enqueuePushFolderToDrive(tenantId: string, folderId: string): StorageDriveSyncJob {
  return enqueueDriveSyncJob({ tenantId, type: 'push_folder', entityId: folderId });
}

export function enqueueRenameMoveDriveFile(
  tenantId: string,
  fileId: string,
  payload: { name?: string; newParentDriveId?: string; oldParentDriveId?: string }
): StorageDriveSyncJob {
  return enqueueDriveSyncJob({ tenantId, type: 'rename_move_file', entityId: fileId, payload });
}

export function enqueueTrashDriveFile(tenantId: string, fileId: string, driveFileId: string): StorageDriveSyncJob {
  return enqueueDriveSyncJob({ tenantId, type: 'trash_file', entityId: fileId, payload: { driveFileId } });
}

export function enqueuePullDriveChanges(tenantId: string): StorageDriveSyncJob {
  return enqueueDriveSyncJob({ tenantId, type: 'pull_changes', entityId: 'root' });
}

/**
 * Runs an incremental Google Drive -> MARKA sync pass using the Drive Changes API.
 * Prevents duplicates by `driveFileId` and avoids echoes by comparing `driveModifiedTime`.
 */
export interface DriveSyncResult {
  ok: boolean;
  imported: number;
  updated: number;
  conflicts: number;
  trashed: number;
  error?: string;
  status?: number;
  isAuth?: boolean;
  isQuota?: boolean;
  retryable?: boolean;
}

export async function syncDriveChangesForTenant(params: {
  tenantId: string;
  headerGoogleToken?: string;
  fetchImpl?: typeof fetch;
}): Promise<DriveSyncResult> {
  const { tenantId, fetchImpl = fetch } = params;
  const cfg = getDriveSyncConfig(tenantId);
  if (!cfg.enabled) {
    return { ok: false, imported: 0, updated: 0, conflicts: 0, trashed: 0, error: 'Google Drive sync is disabled.', status: 400 };
  }
  if (cfg.direction === 'marka_to_drive') {
    return { ok: true, imported: 0, updated: 0, conflicts: 0, trashed: 0 };
  }
  const tok = await resolveTenantGoogleAccessToken(tenantId, params.headerGoogleToken, fetchImpl);
  if (!tok.token) {
    return {
      ok: false,
      imported: 0,
      updated: 0,
      conflicts: 0,
      trashed: 0,
      error: tok.error || 'Google Drive authorization required. Please reconnect Google Workspace.',
      status: 401,
      isAuth: true,
    };
  }

  let pageToken = cfg.changePageToken;
  let imported = 0;
  let updated = 0;
  let conflicts = 0;
  let trashed = 0;

  try {
    if (!pageToken) {
      // Initial baseline sync of configured Drive folder (if any) + capture start page token
      const startToken = await getDriveStartPageToken({ accessToken: tok.token, fetchImpl });
      if (cfg.rootDriveFolderId) {
        const items = await listDriveItems({
          accessToken: tok.token,
          parentId: cfg.rootDriveFolderId,
          pageSize: 100,
          fetchImpl,
        });
        for (const item of items) {
          if (item.mimeType === 'application/vnd.google-apps.folder') {
            if (!getFolderByDriveId(tenantId, item.id)) {
              saveFolder({
                id: `fld_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
                tenantId,
                name: sanitizeOriginalFileName(item.name) || item.name,
                parentId: null,
                visibility: 'shared',
                ownerUserId: 'system_drive',
                ownerName: 'Google Drive',
                driveFolderId: item.id,
                driveSyncEnabled: true,
                driveSyncDirection: cfg.direction,
                driveSyncStatus: 'synced',
                createdAt: item.createdTime || new Date().toISOString(),
                updatedAt: item.modifiedTime || new Date().toISOString(),
              });
            }
            continue;
          }
          if (!isSupportedDriveDownloadMime(item.mimeType)) {
            continue;
          }
          const existing = getFileByDriveId(tenantId, item.id);
          if (!existing) {
            const dl = await downloadDriveFile({
              accessToken: tok.token,
              driveFileId: item.id,
              mimeType: item.mimeType,
              fetchImpl,
            });
            const ext = dl.extension || path.extname(item.name).replace(/^\./, '').toLowerCase() || 'bin';
            const finalName = dl.extension && !item.name.toLowerCase().endsWith(`.${dl.extension}`)
              ? `${item.name}.${dl.extension}`
              : item.name;
            const saved = await persistStorageFileBuffer({
              tenantId,
              buffer: dl.buffer,
              mimeType: dl.mimeType,
              fileName: finalName,
              validateStrict: false,
            });
            saveFile({
              id: `file_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`,
              tenantId,
              folderId: null,
              name: saved.safeFileName,
              originalName: saved.safeFileName,
              mimeType: saved.mimeType,
              extension: saved.extension || ext,
              category: classifyFileCategory(saved.mimeType, saved.safeFileName),
              sizeBytes: saved.sizeBytes,
              sha256: saved.sha256,
              provider: 'google_drive',
              storageKey: saved.storageKey,
              visibility: 'shared',
              ownerUserId: 'system_drive',
              ownerName: 'Google Drive',
              starredByUserIds: [],
              tags: ['google-drive'],
              isKnowledgeSource: false,
              version: 1,
              driveFileId: item.id,
              driveParentId: item.parents?.[0],
              driveWebViewLink: item.webViewLink,
              driveModifiedTime: item.modifiedTime,
              driveSyncStatus: 'synced',
              lastSyncedAt: new Date().toISOString(),
              createdAt: item.createdTime || new Date().toISOString(),
              updatedAt: item.modifiedTime || new Date().toISOString(),
            });
            imported += 1;
          }
        }
      }
      saveDriveSyncConfig(tenantId, {
        changePageToken: startToken,
        lastSyncAt: new Date().toISOString(),
        lastSyncStatus: 'ok',
        lastError: undefined,
      });
      clearFailedDriveSyncJobs(tenantId, 'pull_changes');
      if (imported > 0) {
        publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'storage' } });
      }
      return { ok: true, imported, updated, conflicts, trashed };
    }

    const delta = await listDriveChanges({ accessToken: tok.token, pageToken, fetchImpl });
    if (delta.resetRequired) {
      const freshToken = await getDriveStartPageToken({ accessToken: tok.token, fetchImpl });
      saveDriveSyncConfig(tenantId, {
        changePageToken: freshToken,
        lastSyncAt: new Date().toISOString(),
        lastSyncStatus: 'ok',
        lastError: undefined,
      });
      clearFailedDriveSyncJobs(tenantId, 'pull_changes');
      return { ok: true, imported: 0, updated: 0, conflicts: 0, trashed: 0 };
    }

    const changedFolderCounts = new Map<string, number>();
    for (const ch of delta.changes) {
      const existing = getFileByDriveId(tenantId, ch.fileId);
      if (ch.removed || ch.file?.trashed) {
        if (existing && !existing.trashedAt) {
          existing.driveSyncStatus = 'remote_deleted';
          existing.trashedAt = new Date().toISOString();
          existing.updatedAt = new Date().toISOString();
          saveFile(existing);
          trashed += 1;
        }
        emitDriveAutomationEvent({
          tenantId,
          eventName: 'drive.file_trashed',
          idempotencyKey: `drive_trash:${tenantId}:${ch.fileId}:${delta.newStartPageToken || ''}`,
          payload: {
            driveFileId: ch.fileId,
            fileName: ch.file?.name || existing?.name,
          },
        });
        continue;
      }
      const item = ch.file;
      if (!item) continue;

      // Skip folders unless mapped
      if (item.mimeType === 'application/vnd.google-apps.folder') {
        const ef = getFolderByDriveId(tenantId, item.id);
        if (ef && ef.name !== item.name) {
          ef.name = sanitizeOriginalFileName(item.name) || item.name;
          ef.updatedAt = item.modifiedTime || new Date().toISOString();
          saveFolder(ef);
        }
        emitDriveAutomationEvent({
          tenantId,
          eventName: 'drive.folder_changed',
          idempotencyKey: `drive_fld:${tenantId}:${item.id}:${item.modifiedTime || delta.newStartPageToken || ''}`,
          payload: {
            folderId: item.id,
            folderName: item.name,
            changeCount: 1,
          },
        });
        continue;
      }

      // Emit reference-only Drive automation events for watched changes (never copies binaries for automation)
      const prevParentId = existing?.driveParentId;
      const nextParentId = item.parents?.[0];
      const refPayload = {
        driveFileId: item.id,
        fileName: item.name,
        mimeType: item.mimeType,
        folderId: nextParentId,
        parents: item.parents || [],
        sizeBytes: item.size ? Number(item.size) : undefined,
        webViewLink: item.webViewLink,
        modifiedTime: item.modifiedTime,
      };
      if (!existing) {
        emitDriveAutomationEvent({
          tenantId,
          eventName: 'drive.file_created',
          idempotencyKey: `drive_new:${tenantId}:${item.id}:${item.modifiedTime || ''}`,
          payload: refPayload,
        });
      } else if (prevParentId && nextParentId && prevParentId !== nextParentId) {
        emitDriveAutomationEvent({
          tenantId,
          eventName: 'drive.file_moved',
          idempotencyKey: `drive_move:${tenantId}:${item.id}:${nextParentId}:${item.modifiedTime || ''}`,
          payload: { ...refPayload, fromFolderId: prevParentId },
        });
      } else if (!existing.driveModifiedTime || existing.driveModifiedTime !== item.modifiedTime) {
        emitDriveAutomationEvent({
          tenantId,
          eventName: 'drive.file_changed',
          idempotencyKey: `drive_chg:${tenantId}:${item.id}:${item.modifiedTime || ''}`,
          payload: refPayload,
        });
      }
      if (nextParentId) {
        changedFolderCounts.set(nextParentId, (changedFolderCounts.get(nextParentId) || 0) + 1);
      }

      // Only pull files matching our root folder or already linked in MARKA
      const inRoot = cfg.rootDriveFolderId ? (item.parents || []).includes(cfg.rootDriveFolderId) : false;
      const mappedParent = item.parents?.map((p) => getFolderByDriveId(tenantId, p)).find(Boolean);
      if (!existing && !inRoot && !mappedParent) continue;

      if (existing) {
        // Echo prevention: skip if Drive modifiedTime matches last known sync
        if (item.modifiedTime && existing.driveModifiedTime === item.modifiedTime && existing.name === item.name) {
          continue;
        }
        // Detect simultaneous conflict if local file was updated after lastSyncedAt
        const localNewer =
          existing.lastSyncedAt &&
          Date.parse(existing.updatedAt) > Date.parse(existing.lastSyncedAt) + 2000;
        const remoteNewer =
          item.modifiedTime &&
          existing.driveModifiedTime &&
          Date.parse(item.modifiedTime) > Date.parse(existing.driveModifiedTime) + 1000;
        if (localNewer && remoteNewer) {
          existing.driveSyncStatus = 'conflict';
          saveFile(existing);
          recordDriveConflict({
            tenantId,
            fileId: existing.id,
            driveFileId: item.id,
            localName: existing.name,
            remoteName: item.name,
            localModifiedAt: existing.updatedAt,
            remoteModifiedAt: item.modifiedTime || new Date().toISOString(),
          });
          conflicts += 1;
          continue;
        }

        // Apply remote update
        existing.name = sanitizeOriginalFileName(item.name) || item.name;
        existing.driveModifiedTime = item.modifiedTime;
        existing.driveWebViewLink = item.webViewLink || existing.driveWebViewLink;
        existing.driveSyncStatus = 'synced';
        existing.driveSyncError = undefined;
        existing.lastSyncedAt = new Date().toISOString();
        existing.version += 1;
        existing.updatedAt = item.modifiedTime || new Date().toISOString();
        if (mappedParent) existing.folderId = mappedParent.id;
        saveFile(existing);
        updated += 1;
      } else {
        // Skip non-exportable Google Workspace items (Forms, Shortcuts, Maps, Sites, etc.)
        if (!isSupportedDriveDownloadMime(item.mimeType)) {
          continue;
        }
        // Import new Drive file into MARKA
        const dl = await downloadDriveFile({
          accessToken: tok.token,
          driveFileId: item.id,
          mimeType: item.mimeType,
          fetchImpl,
        });
        const finalName = dl.extension && !item.name.toLowerCase().endsWith(`.${dl.extension}`)
          ? `${item.name}.${dl.extension}`
          : item.name;
        const saved = await persistStorageFileBuffer({
          tenantId,
          buffer: dl.buffer,
          mimeType: dl.mimeType,
          fileName: finalName,
          validateStrict: false,
        });
        saveFile({
          id: `file_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`,
          tenantId,
          folderId: mappedParent?.id ?? null,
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
          ownerUserId: 'system_drive',
          ownerName: 'Google Drive',
          starredByUserIds: [],
          tags: ['google-drive'],
          isKnowledgeSource: false,
          version: 1,
          driveFileId: item.id,
          driveParentId: item.parents?.[0],
          driveWebViewLink: item.webViewLink,
          driveModifiedTime: item.modifiedTime,
          driveSyncStatus: 'synced',
          lastSyncedAt: new Date().toISOString(),
          createdAt: item.createdTime || new Date().toISOString(),
          updatedAt: item.modifiedTime || new Date().toISOString(),
        });
        imported += 1;
      }
    }

    for (const [folderId, changeCount] of changedFolderCounts.entries()) {
      emitDriveAutomationEvent({
        tenantId,
        eventName: 'drive.folder_changed',
        idempotencyKey: `drive_fld_batch:${tenantId}:${folderId}:${delta.newStartPageToken || ''}`,
        payload: { folderId, changeCount },
      });
    }

    saveDriveSyncConfig(tenantId, {
      changePageToken: delta.newStartPageToken || pageToken,
      lastSyncAt: new Date().toISOString(),
      lastSyncStatus: conflicts > 0 ? 'conflict' : 'ok',
      lastError: undefined,
    });
    clearFailedDriveSyncJobs(tenantId, 'pull_changes');
    if (imported > 0 || updated > 0 || conflicts > 0 || trashed > 0) {
      publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'storage' } });
    }
    return { ok: true, imported, updated, conflicts, trashed };
  } catch (err) {
    const isDriveErr = err instanceof DriveApiError;
    const status = isDriveErr ? err.status : undefined;
    const isAuth = isDriveErr ? err.isAuth : false;
    const isQuota = isDriveErr ? err.isQuota : false;
    const retryable = isDriveErr ? err.retryable : false;
    const rawMsg = err instanceof Error ? err.message : 'Google Drive sync failed.';
    const msg = isAuth
      ? 'Google Drive session expired. Please reconnect Google Workspace.'
      : rawMsg;
    saveDriveSyncConfig(tenantId, { lastSyncStatus: 'error', lastError: msg });
    return { ok: false, imported, updated, conflicts, trashed, error: msg, status, isAuth, isQuota, retryable };
  }
}

let inFlightDriveSweep = false;

export async function processDueDriveSyncJobs(opts: { fetchImpl?: typeof fetch; maxJobs?: number } = {}): Promise<{
  processed: number;
  succeeded: number;
  retried: number;
  failed: number;
}> {
  if (inFlightDriveSweep) return { processed: 0, succeeded: 0, retried: 0, failed: 0 };
  inFlightDriveSweep = true;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const stats = { processed: 0, succeeded: 0, retried: 0, failed: 0 };

  try {
    const jobs = claimDueDriveSyncJobs(opts.maxJobs ?? 8);
    for (const job of jobs) {
      stats.processed += 1;
      try {
        await executeDriveJob(job, fetchImpl);
        job.status = 'done';
        job.lastError = undefined;
        saveDriveSyncJob(job);
        stats.succeeded += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Drive sync job failed.';
        job.lastError = msg;
        const retryable = err instanceof DriveApiError ? err.retryable : false;
        const isQuota = err instanceof DriveApiError ? err.isQuota : false;
        if (retryable && job.attempts < job.maxAttempts) {
          job.status = 'pending';
          job.nextRunAt = new Date(Date.now() + computeBackoffMs(job.attempts, isQuota)).toISOString();
          stats.retried += 1;
        } else {
          job.status = 'failed';
          stats.failed += 1;
        }
        saveDriveSyncJob(job);
        if (job.type === 'push_file') {
          const file = getFile(job.tenantId, job.entityId);
          if (file) {
            file.driveSyncStatus = job.status === 'pending' ? 'pending' : 'error';
            file.driveSyncError = msg;
            saveFile(file);
          }
        }
      }
    }
    return stats;
  } finally {
    inFlightDriveSweep = false;
  }
}

async function executeDriveJob(job: StorageDriveSyncJob, fetchImpl: typeof fetch): Promise<void> {
  if (job.type === 'pull_changes') {
    const res = await syncDriveChangesForTenant({ tenantId: job.tenantId, fetchImpl });
    if (!res.ok) {
      throw new DriveApiError(
        res.error || 'Drive pull failed.',
        res.status ?? (res.isAuth ? 401 : res.isQuota ? 429 : 500)
      );
    }
    return;
  }

  const tok = await resolveTenantGoogleAccessToken(job.tenantId, undefined, fetchImpl);
  if (!tok.token) {
    throw new DriveApiError(
      tok.error || 'Offline Google authorization required for background Drive sync.',
      401
    );
  }

  if (job.type === 'push_folder') {
    const folder = getFolder(job.tenantId, job.entityId);
    if (!folder || folder.driveFolderId) return;
    const parent = folder.parentId ? getFolder(job.tenantId, folder.parentId) : undefined;
    const cfg = getDriveSyncConfig(job.tenantId);
    const created = await createDriveFolder({
      accessToken: tok.token,
      name: folder.name,
      parentId: parent?.driveFolderId || cfg.rootDriveFolderId,
      markaFolderId: folder.id,
      fetchImpl,
    });
    folder.driveFolderId = created.id;
    folder.driveSyncStatus = 'synced';
    saveFolder(folder);
    return;
  }

  if (job.type === 'push_file') {
    const file = getFile(job.tenantId, job.entityId);
    if (!file) return;
    const buf = await readStorageFileBuffer(file);
    if (!buf) throw new Error('File content not found in storage.');
    const folder = file.folderId ? getFolder(job.tenantId, file.folderId) : undefined;
    const cfg = getDriveSyncConfig(job.tenantId);
    let parentDriveId = folder?.driveFolderId || cfg.rootDriveFolderId;
    if (folder && !folder.driveFolderId) {
      const df = await createDriveFolder({
        accessToken: tok.token,
        name: folder.name,
        parentId: cfg.rootDriveFolderId,
        markaFolderId: folder.id,
        fetchImpl,
      });
      folder.driveFolderId = df.id;
      folder.driveSyncStatus = 'synced';
      saveFolder(folder);
      parentDriveId = df.id;
    }

    if (file.driveFileId) {
      const updated = await updateDriveFileMetadata({
        accessToken: tok.token,
        driveFileId: file.driveFileId,
        name: file.name,
        markaFileId: file.id,
        fetchImpl,
      });
      file.driveModifiedTime = updated.modifiedTime;
      file.driveWebViewLink = updated.webViewLink || file.driveWebViewLink;
      file.driveSyncStatus = 'synced';
      file.driveSyncError = undefined;
      file.lastSyncedAt = new Date().toISOString();
      saveFile(file);
    } else {
      const created = await uploadDriveFile({
        accessToken: tok.token,
        name: file.name,
        mimeType: file.mimeType,
        buffer: buf,
        parentId: parentDriveId,
        markaFileId: file.id,
        fetchImpl,
      });
      file.driveFileId = created.id;
      file.driveParentId = created.parents?.[0];
      file.driveWebViewLink = created.webViewLink;
      file.driveModifiedTime = created.modifiedTime;
      file.driveSyncStatus = 'synced';
      file.driveSyncError = undefined;
      file.lastSyncedAt = new Date().toISOString();
      saveFile(file);
    }
    publishRealtimeEvent({ tenantId: job.tenantId, type: 'resync', payload: { resource: 'storage' } });
    return;
  }

  if (job.type === 'rename_move_file') {
    const file = getFile(job.tenantId, job.entityId);
    if (!file?.driveFileId) return;
    const updated = await updateDriveFileMetadata({
      accessToken: tok.token,
      driveFileId: file.driveFileId,
      name: typeof job.payload?.name === 'string' ? job.payload.name : file.name,
      addParents: typeof job.payload?.newParentDriveId === 'string' ? [job.payload.newParentDriveId] : undefined,
      removeParents: typeof job.payload?.oldParentDriveId === 'string' ? [job.payload.oldParentDriveId] : undefined,
      fetchImpl,
    });
    file.driveModifiedTime = updated.modifiedTime;
    file.driveParentId = updated.parents?.[0];
    file.driveSyncStatus = 'synced';
    file.lastSyncedAt = new Date().toISOString();
    saveFile(file);
    return;
  }

  if (job.type === 'trash_file') {
    const driveFileId = String(job.payload?.driveFileId || '');
    if (!driveFileId) return;
    await updateDriveFileMetadata({
      accessToken: tok.token,
      driveFileId,
      trashed: true,
      fetchImpl,
    });
  }
}

let activeDriveWorkerStop: (() => void) | null = null;

let inFlightPullSweep = false;

export async function sweepBackgroundDrivePulls(fetchImpl: typeof fetch = fetch): Promise<number> {
  if (inFlightPullSweep) return 0;
  inFlightPullSweep = true;
  let enqueued = 0;
  try {
    const now = Date.now();
    for (const cfg of listDriveEnabledTenants()) {
      if (cfg.direction === 'marka_to_drive') continue;
      const lastMs = cfg.lastSyncAt ? Date.parse(cfg.lastSyncAt) : 0;
      if (now - lastMs < 10 * 60_000) continue;

      // Skip queueing doomed background pull jobs when no valid offline/active background token exists.
      const tok = await resolveTenantGoogleAccessToken(cfg.tenantId, undefined, fetchImpl);
      if (!tok.token) continue;

      // Avoid piling up repeated failed pull_changes jobs inside a 30-minute cooldown.
      const latest = getLatestDriveSyncJob(cfg.tenantId, 'pull_changes');
      if (latest) {
        if (latest.status === 'pending' || latest.status === 'processing') continue;
        if (latest.status === 'failed' && now - Date.parse(latest.updatedAt) < 30 * 60_000) continue;
      }

      enqueuePullDriveChanges(cfg.tenantId);
      enqueued += 1;
    }
    return enqueued;
  } finally {
    inFlightPullSweep = false;
  }
}

export function startStorageDriveSyncWorker(deps: {
  isStoreReady: () => boolean;
  fetchFn?: typeof fetch;
}): { stop: () => void } {
  if (activeDriveWorkerStop) return { stop: activeDriveWorkerStop };

  const jobTimer = setInterval(() => {
    if (!deps.isStoreReady()) return;
    void processDueDriveSyncJobs({ fetchImpl: deps.fetchFn, maxJobs: 10 }).catch((err) => {
      console.warn('[DriveSyncWorker] Job sweep warning:', err instanceof Error ? err.message : err);
    });
  }, 20_000);
  if (typeof jobTimer.unref === 'function') jobTimer.unref();

  const pullTimer = setInterval(() => {
    if (!deps.isStoreReady()) return;
    void sweepBackgroundDrivePulls(deps.fetchFn ?? fetch).catch((err) => {
      console.warn('[DriveSyncWorker] Pull sweep warning:', err instanceof Error ? err.message : err);
    });
  }, 5 * 60_000);
  if (typeof pullTimer.unref === 'function') pullTimer.unref();

  const stop = () => {
    clearInterval(jobTimer);
    clearInterval(pullTimer);
    activeDriveWorkerStop = null;
  };
  activeDriveWorkerStop = stop;
  return { stop };
}
