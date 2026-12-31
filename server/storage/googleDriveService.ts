/**
 * Google Drive v3 API service for Drive-first content storage & streaming media access.
 *
 * Architectural rules:
 * - Never persists content media permanently on MARKA servers or PostgreSQL.
 * - Supports idempotent per-user `content` folder creation/resolution.
 * - Supports direct browser-to-Google-Drive resumable uploads (`uploadType=resumable`).
 * - Supports full Drive browsing across ALL user-accessible files with pagination, search,
 *   folder navigation, and media filters.
 * - Supports HTTP Range streaming (`openDriveFileResponse`) and bounded chunk reading
 *   (`readDriveFileRange`) for YouTube/TikTok/Meta publishing without loading large files into RAM.
 */

export interface GoogleDriveItem {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  modifiedTime?: string;
  createdTime?: string;
  parents?: string[];
  trashed?: boolean;
  webViewLink?: string;
  thumbnailLink?: string;
  hasThumbnail?: boolean;
  iconLink?: string;
  md5Checksum?: string;
  appProperties?: Record<string, string>;
  imageMediaMetadata?: { width?: number; height?: number };
  videoMediaMetadata?: { width?: number; height?: number; durationMillis?: number };
  capabilities?: { canDownload?: boolean; canEdit?: boolean; canTrash?: boolean };
}

export type DriveMediaFilter = 'all' | 'media' | 'image' | 'video' | 'audio' | 'documents';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_FILE_ID_RE = /^[a-zA-Z0-9_-]{5,128}$/;

export function isValidDriveFileId(id: string | undefined | null): id is string {
  return typeof id === 'string' && DRIVE_FILE_ID_RE.test(id.trim());
}

export function assertValidDriveFileId(id: string | undefined | null): string {
  const trimmed = String(id || '').trim();
  if (!DRIVE_FILE_ID_RE.test(trimmed)) {
    throw new DriveApiError('Invalid Google Drive file identifier.', 400);
  }
  return trimmed;
}

export class DriveApiError extends Error {
  status: number;
  retryable: boolean;
  isQuota: boolean;
  isAuth: boolean;
  isNotFound: boolean;
  isForbidden: boolean;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
    this.isQuota = status === 429 || (status === 403 && /rate|quota|limit/i.test(message));
    this.isAuth = status === 401;
    this.isNotFound = status === 404;
    this.isForbidden = status === 403 && !this.isQuota;
    this.retryable = this.isQuota || status >= 500 || status === 408;
  }
}

async function throwDriveError(res: Response, fallback: string): Promise<never> {
  let msg = fallback;
  try {
    const data = (await res.json()) as { error?: { message?: string } };
    if (data?.error?.message) msg = data.error.message;
  } catch {
    // ignore JSON parse failure
  }
  throw new DriveApiError(msg, res.status);
}

const FILE_FIELDS =
  'id,name,mimeType,size,modifiedTime,createdTime,parents,trashed,webViewLink,thumbnailLink,hasThumbnail,iconLink,md5Checksum,appProperties,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis),capabilities(canDownload,canEdit,canTrash)';

function mapDriveItem(raw: Record<string, unknown>): GoogleDriveItem {
  const imgMeta = raw.imageMediaMetadata && typeof raw.imageMediaMetadata === 'object'
    ? (raw.imageMediaMetadata as { width?: unknown; height?: unknown })
    : undefined;
  const vidMeta = raw.videoMediaMetadata && typeof raw.videoMediaMetadata === 'object'
    ? (raw.videoMediaMetadata as { width?: unknown; height?: unknown; durationMillis?: unknown })
    : undefined;
  const caps = raw.capabilities && typeof raw.capabilities === 'object'
    ? (raw.capabilities as { canDownload?: unknown; canEdit?: unknown; canTrash?: unknown })
    : undefined;

  return {
    id: String(raw.id || ''),
    name: String(raw.name || 'Untitled'),
    mimeType: String(raw.mimeType || 'application/octet-stream'),
    size: raw.size !== undefined ? Number(raw.size) : undefined,
    modifiedTime: typeof raw.modifiedTime === 'string' ? raw.modifiedTime : undefined,
    createdTime: typeof raw.createdTime === 'string' ? raw.createdTime : undefined,
    parents: Array.isArray(raw.parents) ? raw.parents.map(String) : undefined,
    trashed: Boolean(raw.trashed),
    webViewLink: typeof raw.webViewLink === 'string' ? raw.webViewLink : undefined,
    thumbnailLink: typeof raw.thumbnailLink === 'string' ? raw.thumbnailLink : undefined,
    hasThumbnail: typeof raw.hasThumbnail === 'boolean' ? raw.hasThumbnail : Boolean(raw.thumbnailLink),
    iconLink: typeof raw.iconLink === 'string' ? raw.iconLink : undefined,
    md5Checksum: typeof raw.md5Checksum === 'string' ? raw.md5Checksum : undefined,
    appProperties:
      raw.appProperties && typeof raw.appProperties === 'object'
        ? (raw.appProperties as Record<string, string>)
        : undefined,
    ...(imgMeta
      ? {
          imageMediaMetadata: {
            ...(imgMeta.width !== undefined ? { width: Number(imgMeta.width) } : {}),
            ...(imgMeta.height !== undefined ? { height: Number(imgMeta.height) } : {}),
          },
        }
      : {}),
    ...(vidMeta
      ? {
          videoMediaMetadata: {
            ...(vidMeta.width !== undefined ? { width: Number(vidMeta.width) } : {}),
            ...(vidMeta.height !== undefined ? { height: Number(vidMeta.height) } : {}),
            ...(vidMeta.durationMillis !== undefined ? { durationMillis: Number(vidMeta.durationMillis) } : {}),
          },
        }
      : {}),
    ...(caps
      ? {
          capabilities: {
            ...(typeof caps.canDownload === 'boolean' ? { canDownload: caps.canDownload } : {}),
            ...(typeof caps.canEdit === 'boolean' ? { canEdit: caps.canEdit } : {}),
            ...(typeof caps.canTrash === 'boolean' ? { canTrash: caps.canTrash } : {}),
          },
        }
      : {}),
  };
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export interface ListDriveItemsPaginatedResult {
  items: GoogleDriveItem[];
  nextPageToken?: string;
}

export async function listDriveItemsPaginated(params: {
  accessToken: string;
  parentId?: string;
  foldersOnly?: boolean;
  includeFolders?: boolean;
  mediaFilter?: DriveMediaFilter;
  search?: string;
  pageSize?: number;
  pageToken?: string;
  fetchImpl?: typeof fetch;
}): Promise<ListDriveItemsPaginatedResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const clauses: string[] = ['trashed = false'];
  const includeFolders = params.includeFolders !== false;

  if (params.foldersOnly) {
    clauses.push("mimeType = 'application/vnd.google-apps.folder'");
  } else if (params.mediaFilter && params.mediaFilter !== 'all') {
    const folderClause = includeFolders ? "mimeType = 'application/vnd.google-apps.folder' or " : '';
    if (params.mediaFilter === 'media') {
      clauses.push(`(${folderClause}mimeType contains 'image/' or mimeType contains 'video/')`);
    } else if (params.mediaFilter === 'image') {
      clauses.push(`(${folderClause}mimeType contains 'image/')`);
    } else if (params.mediaFilter === 'video') {
      clauses.push(`(${folderClause}mimeType contains 'video/')`);
    } else if (params.mediaFilter === 'audio') {
      clauses.push(`(${folderClause}mimeType contains 'audio/')`);
    } else if (params.mediaFilter === 'documents') {
      clauses.push(
        `(${folderClause}mimeType = 'application/pdf' or mimeType contains 'document' or mimeType contains 'spreadsheet' or mimeType contains 'presentation' or mimeType contains 'text/')`
      );
    }
  } else if (!includeFolders) {
    clauses.push("mimeType != 'application/vnd.google-apps.folder'");
  }

  if (params.parentId && params.parentId !== '__all__') {
    const safeParent =
      params.parentId === 'root' ? 'root' : assertValidDriveFileId(params.parentId);
    clauses.push(`'${safeParent}' in parents`);
  }

  if (params.search?.trim()) {
    const safeQ = escapeDriveQueryValue(params.search.trim().slice(0, 120));
    clauses.push(`name contains '${safeQ}'`);
  }

  const qs = new URLSearchParams({
    q: clauses.join(' and '),
    pageSize: String(Math.min(100, Math.max(1, params.pageSize ?? 50))),
    orderBy: 'folder,modifiedTime desc',
    fields: `nextPageToken,files(${FILE_FIELDS})`,
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  if (params.pageToken?.trim()) {
    qs.set('pageToken', params.pageToken.trim());
  }

  const res = await fetchImpl(`${DRIVE_API_BASE}/files?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (!res.ok) await throwDriveError(res, 'Failed to list Google Drive files.');
  const data = (await res.json()) as {
    nextPageToken?: string;
    files?: Array<Record<string, unknown>>;
  };
  return {
    items: (data.files || []).map(mapDriveItem),
    ...(data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}),
  };
}

export async function listDriveItems(params: {
  accessToken: string;
  parentId?: string;
  foldersOnly?: boolean;
  search?: string;
  pageSize?: number;
  fetchImpl?: typeof fetch;
}): Promise<GoogleDriveItem[]> {
  const result = await listDriveItemsPaginated(params);
  return result.items;
}

export async function createDriveFolder(params: {
  accessToken: string;
  name: string;
  parentId?: string;
  markaFolderId?: string;
  appProperties?: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<GoogleDriveItem> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const safeParent =
    params.parentId && params.parentId !== 'root'
      ? assertValidDriveFileId(params.parentId)
      : params.parentId === 'root'
        ? 'root'
        : undefined;
  const appProps: Record<string, string> = {
    ...(params.appProperties || {}),
    ...(params.markaFolderId ? { markaFolderId: params.markaFolderId } : {}),
  };
  const body: Record<string, unknown> = {
    name: params.name.trim().slice(0, 200),
    mimeType: 'application/vnd.google-apps.folder',
    ...(safeParent ? { parents: [safeParent] } : {}),
    ...(Object.keys(appProps).length > 0 ? { appProperties: appProps } : {}),
  };
  const res = await fetchImpl(`${DRIVE_API_BASE}/files?fields=${encodeURIComponent(FILE_FIELDS)}&supportsAllDrives=true`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) await throwDriveError(res, 'Failed to create Google Drive folder.');
  return mapDriveItem((await res.json()) as Record<string, unknown>);
}

const inFlightContentFolderLocks = new Map<string, Promise<{ id: string; name: string; created: boolean }>>();

/**
 * Idempotently locates or creates the user's dedicated root `content` folder in Google Drive.
 * Uses an in-flight lock per owner key so concurrent upload/browse calls never create duplicate folders.
 */
export async function ensureUserContentFolder(params: {
  accessToken: string;
  lockKey: string;
  cachedFolderId?: string;
  folderName?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ id: string; name: string; created: boolean }> {
  const existingLock = inFlightContentFolderLocks.get(params.lockKey);
  if (existingLock) return existingLock;

  const task = (async (): Promise<{ id: string; name: string; created: boolean }> => {
    const fetchImpl = params.fetchImpl ?? fetch;
    const folderName = (params.folderName || 'content').trim() || 'content';

    // 1. Validate cached folder ID if present (ensure it still exists and is not trashed)
    if (isValidDriveFileId(params.cachedFolderId)) {
      try {
        const meta = await getDriveFileMetadata({
          accessToken: params.accessToken,
          driveFileId: params.cachedFolderId,
          fetchImpl,
        });
        if (!meta.trashed && meta.mimeType === 'application/vnd.google-apps.folder') {
          return { id: meta.id, name: meta.name, created: false };
        }
      } catch (err) {
        if (err instanceof DriveApiError && err.isAuth) throw err;
        // Cached folder was deleted or inaccessible — re-discover/re-create below
      }
    }

    // 2. Look up existing `content` folder in Drive root
    const q = `'root' in parents and name = '${escapeDriveQueryValue(folderName)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    const qs = new URLSearchParams({
      q,
      pageSize: '5',
      orderBy: 'createdTime asc',
      fields: 'files(id,name,mimeType,trashed,parents)',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    const listRes = await fetchImpl(`${DRIVE_API_BASE}/files?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${params.accessToken}` },
    });
    if (!listRes.ok) {
      await throwDriveError(listRes, 'Failed to locate Google Drive content folder.');
    }
    const listData = (await listRes.json()) as { files?: Array<{ id?: string; name?: string; trashed?: boolean }> };
    const found = (listData.files || []).find((f) => f.id && !f.trashed);
    if (found?.id) {
      return { id: found.id, name: found.name || folderName, created: false };
    }

    // 3. Create dedicated root `content` folder
    const created = await createDriveFolder({
      accessToken: params.accessToken,
      name: folderName,
      parentId: 'root',
      appProperties: { markaRole: 'content_root' },
      fetchImpl,
    });
    return { id: created.id, name: created.name, created: true };
  })();

  inFlightContentFolderLocks.set(params.lockKey, task);
  try {
    return await task;
  } finally {
    inFlightContentFolderLocks.delete(params.lockKey);
  }
}

/**
 * Initiates an official Google Drive Resumable Upload session (`uploadType=resumable`).
 * Passing `clientOrigin` causes Google Drive to return CORS headers on the upload session URI
 * so the browser can PUT chunks directly to Google Drive without sending binaries through MARKA's server.
 */
export async function initDriveResumableUpload(params: {
  accessToken: string;
  name: string;
  mimeType: string;
  sizeBytes?: number;
  parentId?: string;
  clientOrigin?: string;
  appProperties?: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<{ uploadUrl: string; parentId?: string }> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const safeParent =
    params.parentId && params.parentId !== 'root'
      ? assertValidDriveFileId(params.parentId)
      : params.parentId === 'root'
        ? 'root'
        : undefined;

  const metadata: Record<string, unknown> = {
    name: params.name.trim().slice(0, 240) || 'untitled',
    ...(safeParent ? { parents: [safeParent] } : {}),
    ...(params.appProperties && Object.keys(params.appProperties).length > 0
      ? { appProperties: params.appProperties }
      : {}),
  };

  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.accessToken}`,
    'Content-Type': 'application/json; charset=UTF-8',
    'X-Upload-Content-Type': params.mimeType || 'application/octet-stream',
  };
  if (typeof params.sizeBytes === 'number' && Number.isFinite(params.sizeBytes) && params.sizeBytes > 0) {
    headers['X-Upload-Content-Length'] = String(Math.floor(params.sizeBytes));
  }
  if (params.clientOrigin && /^https?:\/\/[^/\s]+$/i.test(params.clientOrigin)) {
    headers.Origin = params.clientOrigin;
  }

  const res = await fetchImpl(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=${encodeURIComponent(FILE_FIELDS)}&supportsAllDrives=true`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(metadata),
    }
  );
  if (!res.ok) {
    await throwDriveError(res, 'Failed to initiate Google Drive resumable upload.');
  }
  const uploadUrl = res.headers.get('location') || res.headers.get('Location');
  if (!uploadUrl) {
    throw new DriveApiError('Google Drive did not return a resumable upload session URL.', 502);
  }
  return { uploadUrl, parentId: safeParent };
}

/**
 * Validates that a resumable upload session URL strictly belongs to Google Drive's official upload endpoint.
 */
export function isAllowedGoogleDriveUploadSessionUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'www.googleapis.com' &&
      parsed.pathname.startsWith('/upload/drive/v3/files') &&
      parsed.searchParams.has('upload_id')
    );
  } catch {
    return false;
  }
}

/**
 * Streams a buffer in 256KB-aligned chunks to Google Drive via `uploadType=resumable`.
 * Used for optional legacy file migration without multipart size limits.
 */
export async function uploadDriveFileResumableBuffer(params: {
  accessToken: string;
  name: string;
  mimeType: string;
  buffer: Buffer;
  parentId?: string;
  appProperties?: Record<string, string>;
  chunkSizeBytes?: number;
  fetchImpl?: typeof fetch;
}): Promise<GoogleDriveItem> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const totalBytes = params.buffer.length;
  if (totalBytes <= 0) {
    throw new DriveApiError('Cannot upload an empty file to Google Drive.', 400);
  }
  const { uploadUrl } = await initDriveResumableUpload({
    accessToken: params.accessToken,
    name: params.name,
    mimeType: params.mimeType,
    sizeBytes: totalBytes,
    parentId: params.parentId,
    appProperties: params.appProperties,
    fetchImpl,
  });

  const chunkMultiple = 256 * 1024;
  const rawChunk = params.chunkSizeBytes ?? 4 * 1024 * 1024;
  const chunkSize = Math.max(chunkMultiple, Math.floor(rawChunk / chunkMultiple) * chunkMultiple);

  let offset = 0;
  while (offset < totalBytes) {
    const end = Math.min(offset + chunkSize, totalBytes);
    const slice = params.buffer.subarray(offset, end);
    const res = await fetchImpl(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': params.mimeType || 'application/octet-stream',
        'Content-Length': String(slice.length),
        'Content-Range': `bytes ${offset}-${end - 1}/${totalBytes}`,
      },
      body: new Uint8Array(slice),
    });
    if (res.status === 200 || res.status === 201) {
      return mapDriveItem((await res.json()) as Record<string, unknown>);
    }
    if (res.status === 308) {
      const range = res.headers.get('range') || res.headers.get('Range');
      const m = range?.match(/bytes=0-(\d+)/i);
      offset = m ? Math.min(Number(m[1]) + 1, totalBytes) : end;
      continue;
    }
    await throwDriveError(res, `Google Drive resumable chunk upload failed (HTTP ${res.status}).`);
  }

  throw new DriveApiError('Google Drive resumable upload ended unexpectedly without completing.', 502);
}

/**
 * Legacy small-file multipart upload retained for backward compatibility with driveSyncWorker.
 */
export async function uploadDriveFile(params: {
  accessToken: string;
  name: string;
  mimeType: string;
  buffer: Buffer;
  parentId?: string;
  markaFileId: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleDriveItem> {
  if (params.buffer.length > 4 * 1024 * 1024) {
    return uploadDriveFileResumableBuffer({
      accessToken: params.accessToken,
      name: params.name,
      mimeType: params.mimeType,
      buffer: params.buffer,
      parentId: params.parentId,
      appProperties: { markaFileId: params.markaFileId },
      fetchImpl: params.fetchImpl,
    });
  }
  const fetchImpl = params.fetchImpl ?? fetch;
  const boundary = `marka_drv_${Date.now().toString(16)}`;
  const metadata = JSON.stringify({
    name: params.name,
    ...(params.parentId ? { parents: [params.parentId] } : {}),
    appProperties: { markaFileId: params.markaFileId },
  });
  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
      `--${boundary}\r\nContent-Type: ${params.mimeType || 'application/octet-stream'}\r\n\r\n`,
    'utf-8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--`, 'utf-8');
  const body = Buffer.concat([head, params.buffer, tail]);

  const res = await fetchImpl(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}&supportsAllDrives=true`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  if (!res.ok) await throwDriveError(res, 'Failed to upload file to Google Drive.');
  return mapDriveItem((await res.json()) as Record<string, unknown>);
}

export async function updateDriveFileMetadata(params: {
  accessToken: string;
  driveFileId: string;
  name?: string;
  addParents?: string[];
  removeParents?: string[];
  trashed?: boolean;
  markaFileId?: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleDriveItem> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const safeId = assertValidDriveFileId(params.driveFileId);
  const qs = new URLSearchParams({ fields: FILE_FIELDS, supportsAllDrives: 'true' });
  if (params.addParents?.length) qs.set('addParents', params.addParents.join(','));
  if (params.removeParents?.length) qs.set('removeParents', params.removeParents.join(','));
  const patch: Record<string, unknown> = {};
  if (params.name !== undefined) patch.name = params.name;
  if (params.trashed !== undefined) patch.trashed = params.trashed;
  if (params.markaFileId) patch.appProperties = { markaFileId: params.markaFileId };
  const res = await fetchImpl(`${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?${qs.toString()}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(patch),
  });
  if (!res.ok) await throwDriveError(res, 'Failed to update Google Drive item.');
  return mapDriveItem((await res.json()) as Record<string, unknown>);
}

export async function getDriveFileMetadata(params: {
  accessToken: string;
  driveFileId: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleDriveItem> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const safeId = assertValidDriveFileId(params.driveFileId);
  const res = await fetchImpl(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?fields=${encodeURIComponent(FILE_FIELDS)}&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } }
  );
  if (!res.ok) await throwDriveError(res, 'Failed to read Google Drive file metadata.');
  return mapDriveItem((await res.json()) as Record<string, unknown>);
}

/**
 * Opens a streaming HTTP response directly from Google Drive `alt=media` with optional HTTP Range support.
 * Callers must pipe `res.body` rather than buffering large files into RAM.
 */
export async function openDriveFileResponse(params: {
  accessToken: string;
  driveFileId: string;
  rangeHeader?: string;
  fetchImpl?: typeof fetch;
}): Promise<Response> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const safeId = assertValidDriveFileId(params.driveFileId);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.accessToken}`,
  };
  if (params.rangeHeader && /^bytes=\d*-\d*$/i.test(params.rangeHeader.trim())) {
    headers.Range = params.rangeHeader.trim();
  }
  const res = await fetchImpl(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?alt=media&supportsAllDrives=true`,
    { method: 'GET', headers }
  );
  if (!res.ok && res.status !== 206) {
    await throwDriveError(res, 'Failed to stream file from Google Drive.');
  }
  return res;
}

/**
 * Reads a bounded byte range `[start, end]` (inclusive) from a Google Drive file.
 * Keeps peak RAM proportional to a single chunk (e.g. 4–10 MB) even for multi-GB videos.
 */
export async function readDriveFileRange(params: {
  accessToken: string;
  driveFileId: string;
  start: number;
  end: number;
  fetchImpl?: typeof fetch;
}): Promise<Buffer> {
  const start = Math.max(0, Math.floor(params.start));
  const end = Math.max(start, Math.floor(params.end));
  const res = await openDriveFileResponse({
    accessToken: params.accessToken,
    driveFileId: params.driveFileId,
    rangeHeader: `bytes=${start}-${end}`,
    fetchImpl: params.fetchImpl,
  });
  const arr = await res.arrayBuffer();
  return Buffer.from(arr);
}

/**
 * Fetches a Google Drive thumbnail safely (host-allowlisted) without exposing Drive credentials to browsers.
 */
export async function fetchDriveThumbnailResponse(params: {
  accessToken: string;
  thumbnailLink: string;
  fetchImpl?: typeof fetch;
}): Promise<Response | null> {
  const fetchImpl = params.fetchImpl ?? fetch;
  let parsed: URL;
  try {
    parsed = new URL(params.thumbnailLink);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const isGoogleThumbHost =
    parsed.protocol === 'https:' &&
    (host.endsWith('.googleusercontent.com') ||
      host === 'lh3.googleusercontent.com' ||
      host.endsWith('.google.com'));
  if (!isGoogleThumbHost) return null;

  const res = await fetchImpl(parsed.toString(), {
    method: 'GET',
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (!res.ok) return null;
  return res;
}

const EXPORTABLE_GOOGLE_APPS_MIMES = new Set([
  'application/vnd.google-apps.document',
  'application/vnd.google-apps.spreadsheet',
  'application/vnd.google-apps.presentation',
]);

/**
 * Returns false for Google Workspace virtual items (Forms, Shortcuts, Maps, Sites, etc.)
 * that cannot be downloaded with alt=media or exported via Drive v3 export.
 */
export function isSupportedDriveDownloadMime(mimeType?: string): boolean {
  const mt = (mimeType || '').toLowerCase();
  if (!mt.startsWith('application/vnd.google-apps.')) return true;
  return EXPORTABLE_GOOGLE_APPS_MIMES.has(mt);
}

/**
 * Downloads a Google Drive file. Google Docs/Sheets/Slides are exported automatically
 * into standard Office/PDF formats. Only used for small documents/thumbnails or legacy sync.
 */
export async function downloadDriveFile(params: {
  accessToken: string;
  driveFileId: string;
  mimeType?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ buffer: Buffer; mimeType: string; extension?: string }> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const safeId = assertValidDriveFileId(params.driveFileId);
  const mt = (params.mimeType || '').toLowerCase();

  if (mt.startsWith('application/vnd.google-apps.') && !EXPORTABLE_GOOGLE_APPS_MIMES.has(mt)) {
    throw new DriveApiError(`Unsupported Google Workspace item type: ${mt}`, 400);
  }

  let exportMime = '';
  let ext = '';
  if (mt === 'application/vnd.google-apps.document') {
    exportMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    ext = 'docx';
  } else if (mt === 'application/vnd.google-apps.spreadsheet') {
    exportMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    ext = 'xlsx';
  } else if (mt === 'application/vnd.google-apps.presentation') {
    exportMime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    ext = 'pptx';
  }

  const url = exportMime
    ? `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}/export?mimeType=${encodeURIComponent(exportMime)}`
    : `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?alt=media&supportsAllDrives=true`;

  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (!res.ok) await throwDriveError(res, 'Failed to download file from Google Drive.');
  const arr = await res.arrayBuffer();
  return {
    buffer: Buffer.from(arr),
    mimeType: exportMime || res.headers.get('content-type') || params.mimeType || 'application/octet-stream',
    ...(ext ? { extension: ext } : {}),
  };
}

export async function getDriveStartPageToken(params: {
  accessToken: string;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const res = await fetchImpl(`${DRIVE_API_BASE}/changes/startPageToken?supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (!res.ok) await throwDriveError(res, 'Failed to obtain Drive start page token.');
  const data = (await res.json()) as { startPageToken?: string };
  const token = String(data.startPageToken || '').trim();
  if (!token) {
    throw new DriveApiError('Google Drive returned an empty startPageToken.', 502);
  }
  return token;
}

export async function listDriveChanges(params: {
  accessToken: string;
  pageToken: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  changes: Array<{ fileId: string; removed: boolean; file?: GoogleDriveItem }>;
  newStartPageToken?: string;
  resetRequired: boolean;
}> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const changes: Array<{ fileId: string; removed: boolean; file?: GoogleDriveItem }> = [];
  let token = params.pageToken;
  let newStartPageToken: string | undefined;

  for (let page = 0; page < 10; page += 1) {
    const qs = new URLSearchParams({
      pageToken: token,
      pageSize: '100',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
      fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
    });
    const res = await fetchImpl(`${DRIVE_API_BASE}/changes?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${params.accessToken}` },
    });
    if (res.status === 410 || res.status === 404) {
      return { changes: [], resetRequired: true };
    }
    if (!res.ok) await throwDriveError(res, 'Failed to fetch Google Drive changes.');
    const data = (await res.json()) as {
      nextPageToken?: string;
      newStartPageToken?: string;
      changes?: Array<{ fileId?: string; removed?: boolean; file?: Record<string, unknown> }>;
    };
    for (const ch of data.changes || []) {
      changes.push({
        fileId: String(ch.fileId || ''),
        removed: Boolean(ch.removed),
        file: ch.file ? mapDriveItem(ch.file) : undefined,
      });
    }
    if (data.newStartPageToken) {
      newStartPageToken = data.newStartPageToken;
      break;
    }
    if (!data.nextPageToken) break;
    token = data.nextPageToken;
  }

  return { changes, newStartPageToken, resetRequired: false };
}
