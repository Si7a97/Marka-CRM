import { getAuthToken } from './api.ts';
import { getWorkspaceAccessTokenSync } from './firebase.ts';
import type { DriveConnectionStatus, DriveContentItem } from '../types.ts';

export type DriveMediaFilter = 'all' | 'media' | 'image' | 'video' | 'audio' | 'documents';

export interface DriveUploadProgress {
  bytesUploaded: number;
  totalBytes: number;
  percent: number;
  transport: 'direct_drive' | 'stateless_relay';
}

export interface LegacyMigrationFileItem {
  id: string;
  name: string;
  mimeType: string;
  category: string;
  sizeBytes: number;
  createdAt: string;
  alreadyCopiedToDrive: boolean;
  driveFileId?: string;
}

export interface LegacyMigrationStatusResponse {
  totalLegacyFiles: number;
  copiedCount: number;
  pendingCount: number;
  pendingBytes: number;
  files: LegacyMigrationFileItem[];
}

function buildAuthHeaders(extra?: Record<string, string>, includeGoogleToken = true): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'Marka-SPA',
    ...(extra || {}),
  };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (includeGoogleToken) {
    const gToken = getWorkspaceAccessTokenSync();
    if (gToken) headers['X-Google-Access-Token'] = gToken;
  }
  return headers;
}

async function driveRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = buildAuthHeaders(
    {
      'Content-Type': 'application/json',
      ...((options.headers as Record<string, string> | undefined) || {}),
    },
    true
  );

  const res = await fetch(`/api/v1${path}`, {
    ...options,
    credentials: 'same-origin',
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = new Error(String(data.error || `Google Drive request failed (${res.status})`)) as Error & {
      status?: number;
      code?: string;
    };
    err.status = res.status;
    if (typeof data.code === 'string') err.code = data.code;
    throw err;
  }
  return data as T;
}

function parseRangeCommittedEnd(rangeHeader: string | null): number | null {
  if (!rangeHeader) return null;
  const match = /bytes=\d+-(\d+)/i.exec(rangeHeader);
  if (!match) return null;
  const end = Number(match[1]);
  return Number.isFinite(end) ? end + 1 : null;
}

export const driveApi = {
  getStatus: async (ensureContentFolder = false): Promise<{ status: DriveConnectionStatus }> => {
    const raw = await driveRequest<DriveConnectionStatus | { status: DriveConnectionStatus }>(
      `/drive/status${ensureContentFolder ? '?ensureContentFolder=true' : ''}`
    );
    if ('status' in raw && typeof raw.status === 'object' && raw.status !== null) {
      return { status: raw.status };
    }
    return { status: raw as DriveConnectionStatus };
  },

  ensureContentFolder: () =>
    driveRequest<{
      folder: { id: string; name: string; created: boolean };
      authMode?: 'offline_oauth' | 'browser_session' | 'none';
      connectionScope: 'user' | 'tenant';
      ownerUserId?: string;
    }>('/drive/content-folder/ensure', { method: 'POST' }),

  getPersonalOAuthUrl: (returnTo = '/app/storage?googleStatus=connected') =>
    driveRequest<{ authUrl: string; url?: string }>(
      `/google/oauth/start?returnTo=${encodeURIComponent(returnTo)}`
    ),

  disconnectPersonalDrive: () =>
    driveRequest<{ ok: boolean }>('/google/drive/disconnect', { method: 'POST' }),

  listFiles: async (params?: {
    parentId?: string;
    q?: string;
    mediaFilter?: DriveMediaFilter;
    includeFolders?: boolean;
    pageToken?: string;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.parentId) qs.set('parentId', params.parentId);
    if (params?.q) qs.set('q', params.q);
    if (params?.mediaFilter) qs.set('mediaFilter', params.mediaFilter);
    if (params?.includeFolders !== undefined) qs.set('includeFolders', String(params.includeFolders));
    if (params?.pageToken) qs.set('pageToken', params.pageToken);
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    const res = await driveRequest<{
      items: DriveContentItem[];
      nextPageToken?: string;
      parentId?: string;
      contentFolder?: { id: string; name: string } | null;
      connectionScope: 'user' | 'tenant';
      ownerUserId?: string;
    }>(`/drive/files${query ? `?${query}` : ''}`);
    return {
      ...res,
      contentFolderId: res.contentFolder?.id,
    };
  },

  getFile: async (driveFileId: string): Promise<{ item: DriveContentItem }> => {
    const res = await driveRequest<{ file: DriveContentItem }>(`/drive/files/${encodeURIComponent(driveFileId)}`);
    return { item: res.file };
  },

  createFolder: async (name: string, parentId?: string): Promise<{ item: DriveContentItem }> => {
    const res = await driveRequest<{ folder: DriveContentItem }>('/drive/folders', {
      method: 'POST',
      body: JSON.stringify({ name, ...(parentId ? { parentId } : {}) }),
    });
    return { item: res.folder };
  },

  trashFile: (driveFileId: string) =>
    driveRequest<{ ok: boolean; trashed: boolean }>(
      `/drive/files/${encodeURIComponent(driveFileId)}`,
      { method: 'DELETE' }
    ),

  /**
   * Direct browser-to-Google-Drive chunked resumable upload (zero Base64, zero permanent server storage).
   * Uploads into the user's `content` folder by default unless `parentId` is explicitly specified.
   * Falls back seamlessly to the stateless single-chunk relay ONLY if browser CORS blocks direct Google PUT.
   */
  uploadFileResumable: async (
    file: File,
    options?: {
      parentId?: string;
      onProgress?: (progress: DriveUploadProgress) => void;
      signal?: AbortSignal;
      chunkSizeBytes?: number;
    }
  ): Promise<DriveContentItem> => {
    const totalBytes = file.size;
    if (totalBytes <= 0) {
      throw new Error(`"${file.name}" is empty and cannot be uploaded.`);
    }
    const mimeType = (file.type || 'application/octet-stream').split(';')[0].trim().toLowerCase();

    // Step 1: Initialize resumable upload session on Google Drive via backend
    const initRes = await driveRequest<{
      uploadUrl: string;
      parentId: string;
      contentFolderId?: string;
      connectionScope: 'user' | 'tenant';
    }>('/drive/uploads/init', {
      method: 'POST',
      body: JSON.stringify({
        fileName: file.name,
        mimeType,
        sizeBytes: totalBytes,
        ...(options?.parentId ? { parentId: options.parentId } : {}),
      }),
      signal: options?.signal,
    });

    const uploadSessionUrl = initRes.uploadUrl;
    if (!uploadSessionUrl) {
      throw new Error('Server did not return a Google Drive upload session URL.');
    }

    const chunkMultiple = 256 * 1024;
    const rawChunk = options?.chunkSizeBytes ?? 4 * 1024 * 1024; // 4 MB chunks (256 KB aligned)
    const chunkSize = Math.max(chunkMultiple, Math.floor(rawChunk / chunkMultiple) * chunkMultiple);

    let offset = 0;
    let useRelay = false;
    let uploadedDriveFileId: string | null = null;

    options?.onProgress?.({
      bytesUploaded: 0,
      totalBytes,
      percent: 0,
      transport: 'direct_drive',
    });

    // Step 2: Stream chunks directly to Google Drive resumable session URI
    while (offset < totalBytes) {
      if (options?.signal?.aborted) {
        throw new Error('Upload cancelled.');
      }
      const end = Math.min(offset + chunkSize, totalBytes);
      const slice = file.slice(offset, end);
      const contentRange = `bytes ${offset}-${end - 1}/${totalBytes}`;

      if (!useRelay) {
        try {
          const directRes = await fetch(uploadSessionUrl, {
            method: 'PUT',
            headers: {
              'Content-Type': mimeType,
              'Content-Range': contentRange,
            },
            body: slice,
            signal: options?.signal,
          });

          if (directRes.status === 200 || directRes.status === 201) {
            const payload = (await directRes.json().catch(() => ({}))) as { id?: string };
            if (!payload.id) {
              throw new Error('Google Drive finished upload without returning a file ID.');
            }
            uploadedDriveFileId = payload.id;
            offset = totalBytes;
            options?.onProgress?.({
              bytesUploaded: totalBytes,
              totalBytes,
              percent: 100,
              transport: 'direct_drive',
            });
            break;
          }

          if (directRes.status === 308) {
            const committed = parseRangeCommittedEnd(directRes.headers.get('Range') || directRes.headers.get('range'));
            offset = committed !== null ? Math.min(committed, totalBytes) : end;
            options?.onProgress?.({
              bytesUploaded: offset,
              totalBytes,
              percent: Math.min(99, Math.round((offset / totalBytes) * 100)),
              transport: 'direct_drive',
            });
            continue;
          }

          const errText = await directRes.text().catch(() => '');
          throw new Error(
            `Google Drive upload failed (HTTP ${directRes.status})${errText ? `: ${errText.slice(0, 180)}` : ''}.`
          );
        } catch (err) {
          if (options?.signal?.aborted) {
            throw new Error('Upload cancelled.');
          }
          // Network/CORS block from browser to googleapis.com → switch transparently to stateless single-chunk relay
          if (err instanceof TypeError) {
            useRelay = true;
          } else {
            throw err;
          }
        }
      }

      // Stateless single-chunk relay fallback (zero disk, zero DB, raw binary bytes)
      const relayRes = await fetch('/api/v1/drive/uploads/relay', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: buildAuthHeaders(
          {
            'Content-Type': 'application/octet-stream',
            'X-Drive-Upload-Url': uploadSessionUrl,
            'X-Drive-Content-Range': contentRange,
            'X-Drive-Content-Type': mimeType,
          },
          true
        ),
        body: slice,
        signal: options?.signal,
      });

      const relayJson = (await relayRes.json().catch(() => ({}))) as {
        status?: number;
        range?: string | null;
        driveFile?: { id?: string };
        error?: string;
      };

      if (!relayRes.ok) {
        throw new Error(relayJson.error || `Drive upload relay failed (HTTP ${relayRes.status}).`);
      }

      if ((relayJson.status === 200 || relayJson.status === 201) && relayJson.driveFile?.id) {
        uploadedDriveFileId = relayJson.driveFile.id;
        offset = totalBytes;
        options?.onProgress?.({
          bytesUploaded: totalBytes,
          totalBytes,
          percent: 100,
          transport: 'stateless_relay',
        });
        break;
      }

      const committed = parseRangeCommittedEnd(relayJson.range || null);
      offset = committed !== null ? Math.min(committed, totalBytes) : end;
      options?.onProgress?.({
        bytesUploaded: offset,
        totalBytes,
        percent: Math.min(99, Math.round((offset / totalBytes) * 100)),
        transport: 'stateless_relay',
      });
    }

    if (!uploadedDriveFileId) {
      throw new Error('Upload reached EOF without a confirmed Google Drive file ID.');
    }

    // Step 3: Fetch canonical metadata + signed preview/thumbnail URLs
    const completed = await driveRequest<{ file: DriveContentItem }>('/drive/uploads/complete', {
      method: 'POST',
      body: JSON.stringify({ driveFileId: uploadedDriveFileId }),
      signal: options?.signal,
    });
    return completed.file;
  },

  // Phase 4: Optional, user-triggered, non-destructive legacy migration helpers
  getLegacyMigrationStatus: async (): Promise<LegacyMigrationStatusResponse> => {
    const raw = await driveRequest<{
      totalLegacyFiles: number;
      alreadyCopiedCount: number;
      pendingCopyCount: number;
      pendingBytes: number;
      files: Array<{
        id: string;
        name: string;
        category: string;
        mimeType: string;
        sizeBytes: number;
        driveFileId?: string;
        createdAt: string;
      }>;
    }>('/drive/legacy-migration/status');

    return {
      totalLegacyFiles: raw.totalLegacyFiles || 0,
      copiedCount: raw.alreadyCopiedCount || 0,
      pendingCount: raw.pendingCopyCount || 0,
      pendingBytes: raw.pendingBytes || 0,
      files: (raw.files || []).map((f) => ({
        ...f,
        alreadyCopiedToDrive: Boolean(f.driveFileId),
      })),
    };
  },

  copyLegacyFilesToDrive: async (fileIds: string[]) => {
    const raw = await driveRequest<{
      ok: boolean;
      contentFolder: { id: string; name: string };
      copied: Array<{ legacyFileId: string; driveFileId: string; name: string }>;
      skipped: Array<{ legacyFileId: string; reason: string }>;
      errors: Array<{ legacyFileId: string; error: string }>;
    }>('/drive/legacy-migration/copy', {
      method: 'POST',
      body: JSON.stringify({ fileIds }),
    });

    return {
      copiedCount: raw.copied?.length || 0,
      failedCount: raw.errors?.length || 0,
      targetFolderId: raw.contentFolder?.id || '',
      targetFolderName: raw.contentFolder?.name || 'content',
      results: [
        ...(raw.copied || []).map((c) => ({
          fileId: c.legacyFileId,
          name: c.name,
          status: 'copied' as const,
          driveFileId: c.driveFileId,
        })),
        ...(raw.skipped || []).map((s) => ({
          fileId: s.legacyFileId,
          name: s.legacyFileId,
          status: 'already_copied' as const,
          error: s.reason,
        })),
        ...(raw.errors || []).map((e) => ({
          fileId: e.legacyFileId,
          name: e.legacyFileId,
          status: 'failed' as const,
          error: e.error,
        })),
      ],
    };
  },
};
