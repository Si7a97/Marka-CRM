/**
 * Google Drive v3 API service for bidirectional synchronization with MARKA Storage.
 * Reuses the existing Google Workspace token resolver (`resolveTenantGoogleAccessToken`)
 * so no duplicate OAuth connection is created.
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
  md5Checksum?: string;
  appProperties?: Record<string, string>;
}

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

export class DriveApiError extends Error {
  status: number;
  retryable: boolean;
  isQuota: boolean;
  isAuth: boolean;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
    this.isQuota = status === 429 || (status === 403 && /rate|quota|limit/i.test(message));
    this.isAuth = status === 401;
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
  'id,name,mimeType,size,modifiedTime,createdTime,parents,trashed,webViewLink,md5Checksum,appProperties';

export async function listDriveItems(params: {
  accessToken: string;
  parentId?: string;
  foldersOnly?: boolean;
  search?: string;
  pageSize?: number;
  fetchImpl?: typeof fetch;
}): Promise<GoogleDriveItem[]> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const clauses: string[] = ['trashed = false'];
  if (params.foldersOnly) {
    clauses.push("mimeType = 'application/vnd.google-apps.folder'");
  }
  if (params.parentId) {
    const safeParent = params.parentId.replace(/'/g, '');
    clauses.push(`'${safeParent}' in parents`);
  }
  if (params.search?.trim()) {
    const safeQ = params.search.trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    clauses.push(`name contains '${safeQ}'`);
  }
  const qs = new URLSearchParams({
    q: clauses.join(' and '),
    pageSize: String(Math.min(100, Math.max(1, params.pageSize ?? 50))),
    orderBy: 'folder,modifiedTime desc',
    fields: `files(${FILE_FIELDS})`,
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const res = await fetchImpl(`${DRIVE_API_BASE}/files?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (!res.ok) await throwDriveError(res, 'Failed to list Google Drive files.');
  const data = (await res.json()) as { files?: Array<Record<string, unknown>> };
  return (data.files || []).map(mapDriveItem);
}

function mapDriveItem(raw: Record<string, unknown>): GoogleDriveItem {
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
    md5Checksum: typeof raw.md5Checksum === 'string' ? raw.md5Checksum : undefined,
    appProperties:
      raw.appProperties && typeof raw.appProperties === 'object'
        ? (raw.appProperties as Record<string, string>)
        : undefined,
  };
}

export async function createDriveFolder(params: {
  accessToken: string;
  name: string;
  parentId?: string;
  markaFolderId?: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleDriveItem> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const body: Record<string, unknown> = {
    name: params.name,
    mimeType: 'application/vnd.google-apps.folder',
    ...(params.parentId ? { parents: [params.parentId] } : {}),
    ...(params.markaFolderId ? { appProperties: { markaFolderId: params.markaFolderId } } : {}),
  };
  const res = await fetchImpl(`${DRIVE_API_BASE}/files?fields=${FILE_FIELDS}&supportsAllDrives=true`, {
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

export async function uploadDriveFile(params: {
  accessToken: string;
  name: string;
  mimeType: string;
  buffer: Buffer;
  parentId?: string;
  markaFileId: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleDriveItem> {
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
    `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=${FILE_FIELDS}&supportsAllDrives=true`,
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
  const qs = new URLSearchParams({ fields: FILE_FIELDS, supportsAllDrives: 'true' });
  if (params.addParents?.length) qs.set('addParents', params.addParents.join(','));
  if (params.removeParents?.length) qs.set('removeParents', params.removeParents.join(','));
  const patch: Record<string, unknown> = {};
  if (params.name !== undefined) patch.name = params.name;
  if (params.trashed !== undefined) patch.trashed = params.trashed;
  if (params.markaFileId) patch.appProperties = { markaFileId: params.markaFileId };
  const res = await fetchImpl(`${DRIVE_API_BASE}/files/${encodeURIComponent(params.driveFileId)}?${qs.toString()}`, {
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
  const res = await fetchImpl(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(params.driveFileId)}?fields=${FILE_FIELDS}&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } }
  );
  if (!res.ok) await throwDriveError(res, 'Failed to read Google Drive file metadata.');
  return mapDriveItem((await res.json()) as Record<string, unknown>);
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
 * into standard Office/PDF formats so they can be stored and indexed safely.
 */
export async function downloadDriveFile(params: {
  accessToken: string;
  driveFileId: string;
  mimeType?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ buffer: Buffer; mimeType: string; extension?: string }> {
  const fetchImpl = params.fetchImpl ?? fetch;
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
    ? `${DRIVE_API_BASE}/files/${encodeURIComponent(params.driveFileId)}/export?mimeType=${encodeURIComponent(exportMime)}`
    : `${DRIVE_API_BASE}/files/${encodeURIComponent(params.driveFileId)}?alt=media&supportsAllDrives=true`;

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
