import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import express, { type Express, type Request, type Response } from 'express';
import type { DriveConnectionStatus, DriveContentItem } from '../../src/types.ts';
import type { AuthService } from '../auth.ts';
import {
  getEffectiveGoogleConnection,
  getGoogleConnection,
  getUserGoogleConnection,
  upsertGoogleConnection,
  upsertUserGoogleConnection,
} from '../calendar/calendarStore.ts';
import {
  isOfflineGoogleOAuthConfigured,
  resolveUserGoogleAccessToken,
  type ResolvedUserGoogleToken,
} from '../calendar/googleWorkspaceService.ts';
import {
  assertValidDriveFileId,
  createDriveFolder,
  DriveApiError,
  ensureUserContentFolder,
  fetchDriveThumbnailResponse,
  getDriveFileMetadata,
  initDriveResumableUpload,
  isAllowedGoogleDriveUploadSessionUrl,
  isValidDriveFileId,
  listDriveItemsPaginated,
  openDriveFileResponse,
  updateDriveFileMetadata,
  uploadDriveFileResumableBuffer,
  type DriveMediaFilter,
  type GoogleDriveItem,
} from './googleDriveService.ts';
import {
  classifyFileCategory,
  getFile,
  listFiles,
  saveFile,
} from './storageStore.ts';
import { readStorageFileBuffer } from './driveSyncWorker.ts';

export interface DriveContentRouteDeps {
  authService: AuthService;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
  sessionSecret?: string;
  fetchFn?: typeof fetch;
}

const PREVIEW_LINK_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours (dynamically minted on browse/load)
const PUBLISH_STREAM_TTL_MS = 30 * 60 * 1000; // 30 minutes (minted at publish execution time only)
const ephemeralDriveSignKey = crypto.randomBytes(32).toString('hex');

function getDriveSigningSecret(configured?: string): string {
  const s = (configured || process.env.AUTH_SESSION_SECRET || '').trim();
  if (s.length >= 16) return s;
  return ephemeralDriveSignKey;
}

type DriveLinkPurpose = 'preview' | 'thumbnail' | 'publish';

function signDriveLink(
  purpose: DriveLinkPurpose,
  tenantId: string,
  ownerUserId: string,
  driveFileId: string,
  exp: number,
  secret?: string
): string {
  const payload = `${purpose}:${tenantId}:${ownerUserId}:${driveFileId}:${exp}`;
  return crypto.createHmac('sha256', getDriveSigningSecret(secret)).update(payload).digest('hex');
}

function verifyDriveLink(
  purpose: DriveLinkPurpose,
  tenantId: string,
  ownerUserId: string,
  driveFileId: string,
  expStr: string,
  sigStr: string,
  secret?: string
): boolean {
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Date.now() > exp || !tenantId || !sigStr || !isValidDriveFileId(driveFileId)) {
    return false;
  }
  const expected = signDriveLink(purpose, tenantId, ownerUserId, driveFileId, exp, secret);
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(sigStr, 'utf-8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createSignedDrivePreviewUrl(
  driveFileId: string,
  tenantId: string,
  ownerUserId = '',
  secret?: string,
  ttlMs = PREVIEW_LINK_TTL_MS
): string {
  const exp = Date.now() + ttlMs;
  const sig = signDriveLink('preview', tenantId, ownerUserId, driveFileId, exp, secret);
  const qs = new URLSearchParams({ t: tenantId, u: ownerUserId, exp: String(exp), sig });
  return `/api/v1/drive/preview/${encodeURIComponent(driveFileId)}?${qs.toString()}`;
}

export function createSignedDriveThumbnailUrl(
  driveFileId: string,
  tenantId: string,
  ownerUserId = '',
  secret?: string,
  ttlMs = PREVIEW_LINK_TTL_MS
): string {
  const exp = Date.now() + ttlMs;
  const sig = signDriveLink('thumbnail', tenantId, ownerUserId, driveFileId, exp, secret);
  const qs = new URLSearchParams({ t: tenantId, u: ownerUserId, exp: String(exp), sig });
  return `/api/v1/drive/thumbnail/${encodeURIComponent(driveFileId)}?${qs.toString()}`;
}

/**
 * Generates a short-lived execution-time HTTPS streaming URL for Meta/TikTok publishing.
 * Must NEVER be persisted in scheduled posts — always minted fresh at execution time.
 */
export function createSignedDrivePublishStreamUrl(
  driveFileId: string,
  tenantId: string,
  ownerUserId = '',
  secret?: string,
  ttlMs = PUBLISH_STREAM_TTL_MS
): string {
  const exp = Date.now() + ttlMs;
  const sig = signDriveLink('publish', tenantId, ownerUserId, driveFileId, exp, secret);
  const qs = new URLSearchParams({ t: tenantId, u: ownerUserId, exp: String(exp), sig });
  return `/api/v1/drive/publish-stream/${encodeURIComponent(driveFileId)}?${qs.toString()}`;
}

function getHeaderGoogleToken(req: Request): string | undefined {
  const raw = req.headers['x-google-access-token'];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

function resolveAllowedClientOrigin(req: Request): string | undefined {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (!originHeader) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;

  const allowedHosts = new Set<string>();
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  if (hostHeader) allowedHosts.add(hostHeader);
  for (const envUrl of [process.env.PUBLIC_APP_URL, process.env.APP_URL]) {
    if (!envUrl) continue;
    try {
      allowedHosts.add(new URL(envUrl.trim()).host.toLowerCase());
    } catch {
      // ignore invalid env URL
    }
  }
  if (
    allowedHosts.has(parsed.host.toLowerCase()) ||
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1'
  ) {
    return parsed.origin;
  }
  return undefined;
}

function safeContentDispositionName(raw: string): string {
  return (raw || 'file').replace(/[\r\n"\\/:*?<>|]+/g, '_').trim().slice(0, 140) || 'file';
}

function pipeWebStreamToExpress(upstreamRes: globalThis.Response, req: Request, res: Response): void {
  if (!upstreamRes.body) {
    res.end();
    return;
  }
  const nodeStream = Readable.fromWeb(upstreamRes.body as unknown as NodeWebReadableStream);
  const cleanup = () => {
    if (!nodeStream.destroyed) nodeStream.destroy();
  };
  req.on('close', cleanup);
  nodeStream.on('error', (err) => {
    if (!res.headersSent) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Google Drive stream interrupted.' });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
  nodeStream.pipe(res);
}

function toDriveContentItem(
  item: GoogleDriveItem,
  tenantId: string,
  ownerUserId: string,
  connectionScope: 'user' | 'tenant',
  secret?: string
): DriveContentItem {
  const isFolder = item.mimeType === 'application/vnd.google-apps.folder';
  const category = isFolder ? 'other' : classifyFileCategory(item.mimeType, item.name);
  const previewUrl = isFolder ? undefined : createSignedDrivePreviewUrl(item.id, tenantId, ownerUserId, secret);
  const thumbnailUrl =
    !isFolder && (item.hasThumbnail || item.thumbnailLink || category === 'image' || category === 'video')
      ? createSignedDriveThumbnailUrl(item.id, tenantId, ownerUserId, secret)
      : undefined;

  return {
    id: item.id,
    name: item.name,
    mimeType: item.mimeType,
    isFolder,
    category,
    sizeBytes: item.size,
    modifiedTime: item.modifiedTime,
    createdTime: item.createdTime,
    parents: item.parents,
    webViewLink: item.webViewLink,
    hasThumbnail: Boolean(item.hasThumbnail || item.thumbnailLink),
    ...(previewUrl ? { previewUrl, streamUrl: previewUrl } : {}),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(item.imageMediaMetadata?.width ? { width: item.imageMediaMetadata.width } : {}),
    ...(item.imageMediaMetadata?.height ? { height: item.imageMediaMetadata.height } : {}),
    ...(item.videoMediaMetadata?.width ? { width: item.videoMediaMetadata.width } : {}),
    ...(item.videoMediaMetadata?.height ? { height: item.videoMediaMetadata.height } : {}),
    ...(item.videoMediaMetadata?.durationMillis ? { durationMillis: item.videoMediaMetadata.durationMillis } : {}),
    ...(ownerUserId ? { ownerUserId } : {}),
    connectionScope,
    ...(item.appProperties ? { appProperties: item.appProperties } : {}),
  };
}

async function resolveAndEnsureContentFolder(params: {
  tenantId: string;
  userId?: string;
  tok: ResolvedUserGoogleToken;
  fetchFn: typeof fetch;
}): Promise<{ id: string; name: string; created: boolean }> {
  const { tenantId, userId, tok, fetchFn } = params;
  if (!tok.token) {
    throw new DriveApiError(tok.error || 'Google Drive is not connected.', 401);
  }
  const ownerScope = tok.ownerScope === 'tenant' ? 'tenant' : 'user';
  const effectiveUserId = tok.ownerUserId || userId;
  const cachedConn =
    ownerScope === 'user' && effectiveUserId
      ? getUserGoogleConnection(tenantId, effectiveUserId)
      : getGoogleConnection(tenantId);

  const lockKey = ownerScope === 'user' && effectiveUserId ? `u:${tenantId}:${effectiveUserId}` : `t:${tenantId}`;
  const folder = await ensureUserContentFolder({
    accessToken: tok.token,
    lockKey,
    cachedFolderId: cachedConn?.contentFolderId,
    fetchImpl: fetchFn,
  });

  const checkedAt = new Date().toISOString();
  if (ownerScope === 'user' && effectiveUserId) {
    if (getUserGoogleConnection(tenantId, effectiveUserId)) {
      upsertUserGoogleConnection(tenantId, effectiveUserId, {
        contentFolderId: folder.id,
        contentFolderName: folder.name,
        contentFolderCheckedAt: checkedAt,
      });
    }
  } else if (getGoogleConnection(tenantId)) {
    upsertGoogleConnection(tenantId, {
      contentFolderId: folder.id,
      contentFolderName: folder.name,
      contentFolderCheckedAt: checkedAt,
    });
  }

  return folder;
}

function handleDriveRouteError(res: Response, err: unknown, fallback: string) {
  if (err instanceof DriveApiError) {
    const code = err.isAuth
      ? 'DRIVE_REAUTH_REQUIRED'
      : err.isNotFound
        ? 'DRIVE_FILE_NOT_FOUND'
        : err.isForbidden
          ? 'DRIVE_FORBIDDEN'
          : err.isQuota
            ? 'DRIVE_QUOTA'
            : 'DRIVE_API_ERROR';
    const status = err.isAuth ? 401 : err.isNotFound ? 404 : err.isForbidden ? 403 : err.isQuota ? 429 : err.status >= 400 && err.status < 600 ? err.status : 502;
    return res.status(status).json({
      error: err.message || fallback,
      code,
      needsReauth: err.isAuth,
    });
  }
  return res.status(502).json({
    error: err instanceof Error ? err.message : fallback,
    code: 'DRIVE_API_ERROR',
  });
}

export function registerDriveContentRoutes(app: Express, deps: DriveContentRouteDeps): void {
  const { authService, auditLogger, sessionSecret, fetchFn = fetch } = deps;
  const requireAuth = authService.requireAuth;

  // ---- 1. Connection & `content` Folder Status ----
  app.get('/api/v1/drive/status', requireAuth, async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const headerToken = getHeaderGoogleToken(req);
    const offlineConfigured = isOfflineGoogleOAuthConfigured();
    const { connection, scope } = getEffectiveGoogleConnection(tenantId, userId);

    let contentFolder: { id: string; name: string } | null = connection?.contentFolderId
      ? { id: connection.contentFolderId, name: connection.contentFolderName || 'content' }
      : null;

    let resolvedAuthMode: 'offline_oauth' | 'browser_session' | 'none' = connection?.authMode || 'none';
    let resolvedScope: 'user' | 'tenant' | 'none' = scope;
    let needsReauth = connection?.status === 'needs_reauth';
    let lastError = connection?.lastError;
    let connected = Boolean(connection?.status === 'connected') || Boolean(headerToken);

    if (req.query.ensureContentFolder === 'true' && (connected || headerToken)) {
      const tok = await resolveUserGoogleAccessToken({
        tenantId,
        userId,
        headerAccessToken: headerToken,
        fetchImpl: fetchFn,
      });
      if (tok.token) {
        connected = true;
        resolvedAuthMode = tok.authMode;
        resolvedScope = tok.ownerScope;
        needsReauth = Boolean(tok.needsReauth);
        try {
          const ensured = await resolveAndEnsureContentFolder({ tenantId, userId, tok, fetchFn });
          contentFolder = { id: ensured.id, name: ensured.name };
        } catch (err) {
          if (err instanceof DriveApiError && err.isAuth) {
            needsReauth = true;
            lastError = err.message;
          } else {
            lastError = err instanceof Error ? err.message : 'Unable to ensure Google Drive content folder.';
          }
        }
      } else {
        connected = false;
        needsReauth = Boolean(tok.needsReauth);
        lastError = tok.error || lastError;
      }
    } else if (headerToken) {
      // Cache ephemeral interactive token in memory so <img/video> preview streams work immediately
      await resolveUserGoogleAccessToken({ tenantId, userId, headerAccessToken: headerToken, fetchImpl: fetchFn });
      if (resolvedAuthMode === 'none') resolvedAuthMode = 'browser_session';
      if (resolvedScope === 'none') resolvedScope = 'user';
    }

    const scopes = connection?.grantedScopes || [];
    const driveAccessGranted =
      Boolean(headerToken) ||
      scopes.length === 0 ||
      scopes.some((s) => s.toLowerCase().includes('drive'));

    const statusPayload: DriveConnectionStatus = {
      connected,
      status: needsReauth ? 'needs_reauth' : connected ? 'connected' : connection?.status || 'disconnected',
      authMode: resolvedAuthMode,
      connectionScope: resolvedScope,
      hasRefreshToken: Boolean(connection?.refreshTokenEnc),
      schedulingReady: Boolean(connection?.status === 'connected' && connection?.refreshTokenEnc && offlineConfigured),
      offlineOAuthConfigured: offlineConfigured,
      driveAccessGranted,
      needsReauth,
      email: connection?.email,
      displayName: connection?.displayName,
      photoUrl: connection?.photoUrl,
      ownerUserId: resolvedScope === 'user' ? connection?.userId || userId : undefined,
      contentFolder,
      lastError,
    };

    res.json(statusPayload);
  });

  // ---- 2. Idempotently Ensure User's `content` Folder ----
  app.post('/api/v1/drive/content-folder/ensure', requireAuth, async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const tok = await resolveUserGoogleAccessToken({
      tenantId,
      userId,
      headerAccessToken: getHeaderGoogleToken(req),
      fetchImpl: fetchFn,
    });
    if (!tok.token) {
      return res.status(401).json({
        error: tok.error || 'Connect your Google Drive first.',
        code: tok.needsReauth ? 'DRIVE_REAUTH_REQUIRED' : 'DRIVE_NOT_CONNECTED',
        needsReauth: Boolean(tok.needsReauth),
      });
    }
    try {
      const folder = await resolveAndEnsureContentFolder({ tenantId, userId, tok, fetchFn });
      res.json({
        folder,
        authMode: tok.authMode,
        connectionScope: tok.ownerScope,
        ownerUserId: tok.ownerUserId,
      });
    } catch (err) {
      return handleDriveRouteError(res, err, 'Failed to ensure Google Drive content folder.');
    }
  });

  // ---- 3. Full Drive Browsing (Pagination, Search, Folder Navigation, Media Filters) ----
  app.get('/api/v1/drive/files', requireAuth, async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const tok = await resolveUserGoogleAccessToken({
      tenantId,
      userId,
      headerAccessToken: getHeaderGoogleToken(req),
      fetchImpl: fetchFn,
    });
    if (!tok.token) {
      return res.status(401).json({
        error: tok.error || 'Connect your Google Drive to browse files.',
        code: tok.needsReauth ? 'DRIVE_REAUTH_REQUIRED' : 'DRIVE_NOT_CONNECTED',
        needsReauth: Boolean(tok.needsReauth),
      });
    }

    try {
      const rawParent = typeof req.query.parentId === 'string' ? req.query.parentId.trim() : '';
      const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const rawFilter = String(req.query.mediaFilter || 'all').toLowerCase();
      const mediaFilter: DriveMediaFilter =
        rawFilter === 'media' || rawFilter === 'image' || rawFilter === 'video' || rawFilter === 'audio' || rawFilter === 'documents'
          ? rawFilter
          : 'all';
      const foldersOnly = req.query.foldersOnly === 'true';
      const includeFolders = req.query.includeFolders !== 'false';
      const pageToken = typeof req.query.pageToken === 'string' ? req.query.pageToken.trim() : undefined;
      const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 48));

      let contentFolder: { id: string; name: string } | null = null;
      let effectiveParentId: string | undefined;

      if (rawParent === 'content') {
        const ensured = await resolveAndEnsureContentFolder({ tenantId, userId, tok, fetchFn });
        contentFolder = { id: ensured.id, name: ensured.name };
        effectiveParentId = ensured.id;
      } else if (rawParent === '__all__') {
        effectiveParentId = '__all__';
      } else if (rawParent) {
        effectiveParentId = rawParent;
      } else if (search) {
        // Global search across ALL accessible Drive files when no explicit folder is pinned
        effectiveParentId = '__all__';
      } else {
        effectiveParentId = 'root';
      }

      if (!contentFolder) {
        const cachedConn =
          tok.ownerScope === 'user' && (tok.ownerUserId || userId)
            ? getUserGoogleConnection(tenantId, tok.ownerUserId || userId)
            : getGoogleConnection(tenantId);
        if (cachedConn?.contentFolderId) {
          contentFolder = { id: cachedConn.contentFolderId, name: cachedConn.contentFolderName || 'content' };
        }
      }

      const listed = await listDriveItemsPaginated({
        accessToken: tok.token,
        parentId: effectiveParentId,
        foldersOnly,
        includeFolders,
        mediaFilter,
        search: search || undefined,
        pageSize,
        pageToken,
        fetchImpl: fetchFn,
      });

      const ownerUserId = tok.ownerScope === 'user' ? tok.ownerUserId || userId : '';
      const scope: 'user' | 'tenant' = tok.ownerScope === 'tenant' ? 'tenant' : 'user';
      const items = listed.items.map((it) => toDriveContentItem(it, tenantId, ownerUserId, scope, sessionSecret));

      res.json({
        items,
        nextPageToken: listed.nextPageToken,
        parentId: effectiveParentId,
        contentFolder,
        authMode: tok.authMode,
        connectionScope: scope,
        ownerUserId: ownerUserId || undefined,
        needsReauth: Boolean(tok.needsReauth),
      });
    } catch (err) {
      return handleDriveRouteError(res, err, 'Failed to browse Google Drive files.');
    }
  });

  // ---- 4. Get Single Drive File Metadata ----
  app.get('/api/v1/drive/files/:driveFileId', requireAuth, async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const tok = await resolveUserGoogleAccessToken({
      tenantId,
      userId,
      headerAccessToken: getHeaderGoogleToken(req),
      fetchImpl: fetchFn,
    });
    if (!tok.token) {
      return res.status(401).json({
        error: tok.error || 'Connect your Google Drive first.',
        code: tok.needsReauth ? 'DRIVE_REAUTH_REQUIRED' : 'DRIVE_NOT_CONNECTED',
      });
    }
    try {
      const safeId = assertValidDriveFileId(req.params.driveFileId);
      const meta = await getDriveFileMetadata({ accessToken: tok.token, driveFileId: safeId, fetchImpl: fetchFn });
      if (meta.trashed) {
        return res.status(404).json({ error: 'This file is in Google Drive Trash.', code: 'DRIVE_FILE_NOT_FOUND' });
      }
      const ownerUserId = tok.ownerScope === 'user' ? tok.ownerUserId || userId : '';
      const scope: 'user' | 'tenant' = tok.ownerScope === 'tenant' ? 'tenant' : 'user';
      res.json({ file: toDriveContentItem(meta, tenantId, ownerUserId, scope, sessionSecret) });
    } catch (err) {
      return handleDriveRouteError(res, err, 'Failed to load Google Drive file details.');
    }
  });

  // ---- 5. Create Folder in Google Drive ----
  app.post('/api/v1/drive/folders', requireAuth, async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const tok = await resolveUserGoogleAccessToken({
      tenantId,
      userId,
      headerAccessToken: getHeaderGoogleToken(req),
      fetchImpl: fetchFn,
    });
    if (!tok.token) {
      return res.status(401).json({
        error: tok.error || 'Connect your Google Drive first.',
        code: tok.needsReauth ? 'DRIVE_REAUTH_REQUIRED' : 'DRIVE_NOT_CONNECTED',
      });
    }
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Folder name is required.' });

    try {
      let parentId = typeof req.body?.parentId === 'string' ? req.body.parentId.trim() : '';
      if (!parentId || parentId === 'content') {
        const ensured = await resolveAndEnsureContentFolder({ tenantId, userId, tok, fetchFn });
        parentId = ensured.id;
      }
      const created = await createDriveFolder({
        accessToken: tok.token,
        name,
        parentId,
        fetchImpl: fetchFn,
      });
      const ownerUserId = tok.ownerScope === 'user' ? tok.ownerUserId || userId : '';
      const scope: 'user' | 'tenant' = tok.ownerScope === 'tenant' ? 'tenant' : 'user';
      res.status(201).json({ folder: toDriveContentItem(created, tenantId, ownerUserId, scope, sessionSecret) });
    } catch (err) {
      return handleDriveRouteError(res, err, 'Failed to create Google Drive folder.');
    }
  });

  // ---- 6. Trash File in Google Drive (Explicit User Action Only) ----
  app.delete('/api/v1/drive/files/:driveFileId', requireAuth, async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const tok = await resolveUserGoogleAccessToken({
      tenantId,
      userId,
      headerAccessToken: getHeaderGoogleToken(req),
      fetchImpl: fetchFn,
    });
    if (!tok.token) {
      return res.status(401).json({
        error: tok.error || 'Connect your Google Drive first.',
        code: tok.needsReauth ? 'DRIVE_REAUTH_REQUIRED' : 'DRIVE_NOT_CONNECTED',
      });
    }
    try {
      const safeId = assertValidDriveFileId(req.params.driveFileId);
      await updateDriveFileMetadata({
        accessToken: tok.token,
        driveFileId: safeId,
        trashed: true,
        fetchImpl: fetchFn,
      });
      auditLogger(tenantId, req.auth!.name, `Moved Google Drive file ${safeId} to Drive Trash`, 'google_drive', safeId);
      res.json({ ok: true, trashed: true });
    } catch (err) {
      return handleDriveRouteError(res, err, 'Failed to move Google Drive file to Trash.');
    }
  });

  // ---- 7. Direct Browser-to-Google-Drive Resumable Upload Session Init ----
  app.post('/api/v1/drive/uploads/init', requireAuth, async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const tok = await resolveUserGoogleAccessToken({
      tenantId,
      userId,
      headerAccessToken: getHeaderGoogleToken(req),
      fetchImpl: fetchFn,
    });
    if (!tok.token) {
      return res.status(401).json({
        error: tok.error || 'Connect your Google Drive before uploading content media.',
        code: tok.needsReauth ? 'DRIVE_REAUTH_REQUIRED' : 'DRIVE_NOT_CONNECTED',
        needsReauth: Boolean(tok.needsReauth),
      });
    }

    const { fileName, mimeType, sizeBytes, parentId } = (req.body || {}) as {
      fileName?: string;
      mimeType?: string;
      sizeBytes?: number;
      parentId?: string;
    };
    const cleanName = String(fileName || '').trim();
    if (!cleanName) {
      return res.status(400).json({ error: 'fileName is required to start a Drive upload.' });
    }
    const cleanMime = String(mimeType || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const numericSize = typeof sizeBytes === 'number' && Number.isFinite(sizeBytes) && sizeBytes > 0 ? Math.floor(sizeBytes) : undefined;

    try {
      let targetParentId: string;
      let contentFolderId: string | undefined;

      if (!parentId || parentId === 'content') {
        const ensured = await resolveAndEnsureContentFolder({ tenantId, userId, tok, fetchFn });
        targetParentId = ensured.id;
        contentFolderId = ensured.id;
      } else if (parentId === 'root') {
        targetParentId = 'root';
      } else {
        targetParentId = assertValidDriveFileId(parentId);
      }

      const clientOrigin = resolveAllowedClientOrigin(req);
      const session = await initDriveResumableUpload({
        accessToken: tok.token,
        name: cleanName,
        mimeType: cleanMime,
        sizeBytes: numericSize,
        parentId: targetParentId,
        clientOrigin,
        appProperties: {
          markaTenantId: tenantId,
          markaOwnerUserId: userId,
          markaSource: 'content_upload',
        },
        fetchImpl: fetchFn,
      });

      const ownerUserId = tok.ownerScope === 'user' ? tok.ownerUserId || userId : '';
      const scope: 'user' | 'tenant' = tok.ownerScope === 'tenant' ? 'tenant' : 'user';

      res.status(201).json({
        uploadUrl: session.uploadUrl,
        parentId: targetParentId,
        contentFolderId,
        ownerUserId: ownerUserId || undefined,
        connectionScope: scope,
        authMode: tok.authMode,
      });
    } catch (err) {
      return handleDriveRouteError(res, err, 'Failed to initiate Google Drive resumable upload.');
    }
  });

  // ---- 8. Stateless Chunk Relay Fallback (ONLY if browser CORS blocks direct PUT to googleapis.com) ----
  // Never writes to disk, never stores in PostgreSQL, never buffers more than a single <= 8 MB chunk.
  app.put(
    '/api/v1/drive/uploads/relay',
    requireAuth,
    express.raw({ type: '*/*', limit: '10mb' }),
    async (req: Request, res: Response) => {
      const uploadUrl = String(req.headers['x-drive-upload-url'] || '').trim();
      if (!isAllowedGoogleDriveUploadSessionUrl(uploadUrl)) {
        return res.status(400).json({ error: 'Invalid Google Drive resumable upload session URL.' });
      }
      const contentRange = String(req.headers['x-drive-content-range'] || '').trim();
      if (contentRange && !/^bytes (\d+-\d+|\*)\/(\d+|\*)$/i.test(contentRange)) {
        return res.status(400).json({ error: 'Invalid Content-Range header.' });
      }
      const contentType = String(req.headers['x-drive-content-type'] || req.headers['content-type'] || 'application/octet-stream')
        .split(';')[0]
        .trim();
      const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

      try {
        const upstreamHeaders: Record<string, string> = {
          'Content-Type': contentType || 'application/octet-stream',
          'Content-Length': String(bodyBuf.length),
        };
        if (contentRange) upstreamHeaders['Content-Range'] = contentRange;

        const upstream = await fetchFn(uploadUrl, {
          method: 'PUT',
          headers: upstreamHeaders,
          body: new Uint8Array(bodyBuf),
        });

        if (upstream.status === 308) {
          const range = upstream.headers.get('range') || upstream.headers.get('Range') || '';
          return res.status(202).json({ status: 308, range });
        }

        const text = await upstream.text().catch(() => '');
        if (!upstream.ok) {
          return res.status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502).json({
            error: text || `Google Drive chunk relay failed (HTTP ${upstream.status}).`,
          });
        }

        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          parsed = {};
        }
        return res.status(200).json({ status: upstream.status, driveFile: parsed });
      } catch (err) {
        return res.status(502).json({
          error: err instanceof Error ? err.message : 'Failed to relay upload chunk to Google Drive.',
        });
      }
    }
  );

  // ---- 9. Finalize Uploaded Drive File & Mint Short-Lived Preview Links ----
  app.post('/api/v1/drive/uploads/complete', requireAuth, async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const driveFileId = String(req.body?.driveFileId || '').trim();
    if (!isValidDriveFileId(driveFileId)) {
      return res.status(400).json({ error: 'Valid driveFileId is required.' });
    }
    const tok = await resolveUserGoogleAccessToken({
      tenantId,
      userId,
      headerAccessToken: getHeaderGoogleToken(req),
      fetchImpl: fetchFn,
    });
    if (!tok.token) {
      return res.status(401).json({
        error: tok.error || 'Google Drive authorization required.',
        code: tok.needsReauth ? 'DRIVE_REAUTH_REQUIRED' : 'DRIVE_NOT_CONNECTED',
      });
    }
    try {
      const meta = await getDriveFileMetadata({ accessToken: tok.token, driveFileId, fetchImpl: fetchFn });
      const ownerUserId = tok.ownerScope === 'user' ? tok.ownerUserId || userId : '';
      const scope: 'user' | 'tenant' = tok.ownerScope === 'tenant' ? 'tenant' : 'user';
      auditLogger(tenantId, req.auth!.name, `Uploaded "${meta.name}" to Google Drive`, 'google_drive', meta.id);
      res.status(201).json({
        file: toDriveContentItem(meta, tenantId, ownerUserId, scope, sessionSecret),
      });
    } catch (err) {
      return handleDriveRouteError(res, err, 'Failed to verify uploaded Google Drive file.');
    }
  });

  // ---- 10. Authenticated Streaming Preview (HTTP Range Support for <video> & <img>) ----
  const handleStreamDriveFile = (purpose: 'preview' | 'publish') => async (req: Request, res: Response) => {
    const driveFileId = String(req.params.driveFileId || '').trim();
    const tenantId = String(req.query.t || '').trim();
    const ownerUserId = String(req.query.u || '').trim();
    const expStr = String(req.query.exp || '').trim();
    const sigStr = String(req.query.sig || '').trim();

    if (!verifyDriveLink(purpose, tenantId, ownerUserId, driveFileId, expStr, sigStr, sessionSecret)) {
      return res.status(403).json({ error: 'Invalid or expired Google Drive stream link.' });
    }

    const tok = await resolveUserGoogleAccessToken({
      tenantId,
      userId: ownerUserId || undefined,
      allowTenantFallback: true,
      fetchImpl: fetchFn,
    });
    if (!tok.token) {
      return res.status(401).json({
        error: tok.error || 'Google Drive authorization expired. Reconnect Google Drive.',
        code: 'DRIVE_REAUTH_REQUIRED',
      });
    }

    try {
      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      const upstream = await openDriveFileResponse({
        accessToken: tok.token,
        driveFileId,
        rangeHeader,
        fetchImpl: fetchFn,
      });

      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      const contentLength = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      const acceptRanges = upstream.headers.get('accept-ranges') || 'bytes';
      const isDownload = req.query.download === '1';

      res.status(upstream.status === 206 ? 206 : 200);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Accept-Ranges', acceptRanges);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', purpose === 'publish' ? 'no-store' : 'private, max-age=300');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (isDownload) {
        const safeName = safeContentDispositionName(String(req.query.name || 'drive-file'));
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      }

      if (req.method === 'HEAD') {
        return res.end();
      }
      pipeWebStreamToExpress(upstream, req, res);
    } catch (err) {
      return handleDriveRouteError(res, err, 'Failed to stream Google Drive file.');
    }
  };

  app.get('/api/v1/drive/preview/:driveFileId', handleStreamDriveFile('preview'));
  app.head('/api/v1/drive/preview/:driveFileId', handleStreamDriveFile('preview'));
  app.get('/api/v1/drive/publish-stream/:driveFileId', handleStreamDriveFile('publish'));
  app.head('/api/v1/drive/publish-stream/:driveFileId', handleStreamDriveFile('publish'));

  // ---- 11. Authenticated Thumbnail Proxy (Fast Grid Previews Without Exposing Drive Tokens) ----
  app.get('/api/v1/drive/thumbnail/:driveFileId', async (req: Request, res: Response) => {
    const driveFileId = String(req.params.driveFileId || '').trim();
    const tenantId = String(req.query.t || '').trim();
    const ownerUserId = String(req.query.u || '').trim();
    const expStr = String(req.query.exp || '').trim();
    const sigStr = String(req.query.sig || '').trim();

    if (!verifyDriveLink('thumbnail', tenantId, ownerUserId, driveFileId, expStr, sigStr, sessionSecret)) {
      return res.status(403).json({ error: 'Invalid or expired thumbnail link.' });
    }

    const tok = await resolveUserGoogleAccessToken({
      tenantId,
      userId: ownerUserId || undefined,
      allowTenantFallback: true,
      fetchImpl: fetchFn,
    });
    if (!tok.token) {
      return res.status(401).end();
    }

    try {
      const meta = await getDriveFileMetadata({ accessToken: tok.token, driveFileId, fetchImpl: fetchFn });
      if (meta.thumbnailLink) {
        const thumbRes = await fetchDriveThumbnailResponse({
          accessToken: tok.token,
          thumbnailLink: meta.thumbnailLink,
          fetchImpl: fetchFn,
        });
        if (thumbRes) {
          res.status(200);
          res.setHeader('Content-Type', thumbRes.headers.get('content-type') || 'image/jpeg');
          res.setHeader('Cache-Control', 'private, max-age=600');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          pipeWebStreamToExpress(thumbRes, req, res);
          return;
        }
      }
      // Fallback for small images that don't yet have a Drive-generated thumbnail
      if (meta.mimeType.startsWith('image/') && (!meta.size || meta.size <= 5 * 1024 * 1024)) {
        const imgRes = await openDriveFileResponse({ accessToken: tok.token, driveFileId, fetchImpl: fetchFn });
        res.status(200);
        res.setHeader('Content-Type', imgRes.headers.get('content-type') || meta.mimeType);
        res.setHeader('Cache-Control', 'private, max-age=600');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        pipeWebStreamToExpress(imgRes, req, res);
        return;
      }
      return res.status(404).end();
    } catch {
      return res.status(404).end();
    }
  });

  // ---- 12. PHASE 4 — Optional, User-Triggered Legacy Media Migration (Non-Destructive) ----
  // Never runs automatically and NEVER deletes existing server/DB binaries or breaks scheduled posts.
  app.get('/api/v1/drive/legacy-migration/status', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const legacyFiles = listFiles(tenantId).filter(
      (f) => !f.trashedAt && f.provider !== 'google_drive'
    );
    const alreadyLinkedCount = legacyFiles.filter((f) => Boolean(f.driveFileId)).length;
    const unlinked = legacyFiles.filter((f) => !f.driveFileId);
    res.json({
      totalLegacyFiles: legacyFiles.length,
      alreadyCopiedCount: alreadyLinkedCount,
      pendingCopyCount: unlinked.length,
      pendingBytes: unlinked.reduce((sum, f) => sum + (f.sizeBytes || 0), 0),
      files: legacyFiles.slice(0, 100).map((f) => ({
        id: f.id,
        name: f.name,
        category: f.category,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
        driveFileId: f.driveFileId,
        createdAt: f.createdAt,
      })),
    });
  });

  app.post('/api/v1/drive/legacy-migration/copy', requireAuth, async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const fileIds = Array.isArray(req.body?.fileIds) ? req.body.fileIds.map(String).slice(0, 25) : [];
    if (fileIds.length === 0) {
      return res.status(400).json({ error: 'Select at least one legacy file to copy to Google Drive.' });
    }

    const tok = await resolveUserGoogleAccessToken({
      tenantId,
      userId,
      headerAccessToken: getHeaderGoogleToken(req),
      fetchImpl: fetchFn,
    });
    if (!tok.token) {
      return res.status(401).json({
        error: tok.error || 'Connect your Google Drive before copying legacy files.',
        code: tok.needsReauth ? 'DRIVE_REAUTH_REQUIRED' : 'DRIVE_NOT_CONNECTED',
      });
    }

    try {
      const contentFolder = await resolveAndEnsureContentFolder({ tenantId, userId, tok, fetchFn });
      const copied: Array<{ legacyFileId: string; driveFileId: string; name: string }> = [];
      const skipped: Array<{ legacyFileId: string; reason: string }> = [];
      const errors: Array<{ legacyFileId: string; error: string }> = [];

      for (const fileId of fileIds) {
        const rec = getFile(tenantId, fileId);
        if (!rec) {
          skipped.push({ legacyFileId: fileId, reason: 'Legacy file not found.' });
          continue;
        }
        if (rec.driveFileId) {
          skipped.push({ legacyFileId: fileId, reason: 'Already copied to Google Drive.' });
          continue;
        }
        try {
          const buf = await readStorageFileBuffer(rec);
          if (!buf) {
            errors.push({ legacyFileId: fileId, error: 'Legacy binary is unavailable on server.' });
            continue;
          }
          const uploaded = await uploadDriveFileResumableBuffer({
            accessToken: tok.token,
            name: rec.name,
            mimeType: rec.mimeType,
            buffer: buf,
            parentId: contentFolder.id,
            appProperties: {
              markaLegacyFileId: rec.id,
              markaTenantId: tenantId,
              markaOwnerUserId: userId,
            },
            fetchImpl: fetchFn,
          });
          // Link metadata ONLY; keep existing legacy binary intact so old references/scheduled posts never break
          rec.driveFileId = uploaded.id;
          rec.driveParentId = contentFolder.id;
          rec.driveWebViewLink = uploaded.webViewLink;
          rec.driveModifiedTime = uploaded.modifiedTime;
          rec.driveSyncStatus = 'synced';
          rec.lastSyncedAt = new Date().toISOString();
          saveFile(rec);
          copied.push({ legacyFileId: rec.id, driveFileId: uploaded.id, name: rec.name });
        } catch (fileErr) {
          errors.push({
            legacyFileId: fileId,
            error: fileErr instanceof Error ? fileErr.message : 'Failed to copy file to Drive.',
          });
        }
      }

      if (copied.length > 0) {
        auditLogger(
          tenantId,
          req.auth!.name,
          `Copied ${copied.length} legacy file(s) to Google Drive content folder (non-destructive)`,
          'google_drive',
          contentFolder.id
        );
      }

      res.json({
        ok: true,
        contentFolder,
        copied,
        skipped,
        errors,
      });
    } catch (err) {
      return handleDriveRouteError(res, err, 'Failed to copy legacy files to Google Drive.');
    }
  });
}
