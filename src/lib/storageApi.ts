import { getAuthToken } from './api.ts';
import { getWorkspaceAccessTokenSync } from './firebase.ts';
import type {
  KnowledgeDocument,
  SpreadsheetPreviewResult,
  StorageDriveConflictRecord,
  StorageDriveSyncConfig,
  StorageDriveSyncDirection,
  StorageDriveSyncJob,
  StorageFileCategory,
  StorageFileRecord,
  StorageFolderRecord,
  StorageOverviewResponse,
  StorageSectionKey,
  StructuredColumnSemanticField,
  StructuredKnowledgeDataset,
  StructuredKnowledgeRecord,
} from '../types.ts';

async function storageRequest<T>(
  path: string,
  options: RequestInit = {},
  includeGoogleToken = true
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'Marka-SPA',
    ...((options.headers as Record<string, string> | undefined) || {}),
  };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (includeGoogleToken) {
    const gToken = getWorkspaceAccessTokenSync();
    if (gToken) headers['X-Google-Access-Token'] = gToken;
  }

  const res = await fetch(`/api/v1${path}`, {
    ...options,
    credentials: 'same-origin',
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = new Error(String(data.error || `Request failed (${res.status})`)) as Error & {
      status?: number;
      code?: string;
      usageReferences?: StorageFileRecord['usageReferences'];
    };
    err.status = res.status;
    if (typeof data.code === 'string') err.code = data.code;
    if (Array.isArray(data.usageReferences)) {
      err.usageReferences = data.usageReferences as StorageFileRecord['usageReferences'];
    }
    throw err;
  }
  return data as T;
}

export interface DriveBrowseItem {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  modifiedTime?: string;
  webViewLink?: string;
  parents?: string[];
  isFolder: boolean;
}

export function fileToDataBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, exp);
  return `${val >= 10 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
}

export const storageApi = {
  getOverview: () => storageRequest<StorageOverviewResponse>('/storage/overview'),

  listFiles: (params: {
    section?: StorageSectionKey;
    folderId?: string | null | '__any__';
    category?: StorageFileCategory | 'all';
    sortBy?: 'name' | 'date' | 'size' | 'type';
    sortDir?: 'asc' | 'desc';
    q?: string;
    extensions?: string[];
    allowedCategories?: StorageFileCategory[];
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.section) qs.set('section', params.section);
    if (params.folderId !== undefined) qs.set('folderId', params.folderId === null ? 'null' : params.folderId);
    if (params.category) qs.set('category', params.category);
    if (params.sortBy) qs.set('sortBy', params.sortBy);
    if (params.sortDir) qs.set('sortDir', params.sortDir);
    if (params.q) qs.set('q', params.q);
    if (params.extensions?.length) qs.set('extensions', params.extensions.join(','));
    if (params.allowedCategories?.length) qs.set('allowedCategories', params.allowedCategories.join(','));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return storageRequest<{ files: StorageFileRecord[]; folders: StorageFolderRecord[] }>(`/storage/files${suffix}`);
  },

  getFile: (id: string) => storageRequest<{ file: StorageFileRecord }>(`/storage/files/${encodeURIComponent(id)}`),

  getSignedUrl: (id: string) =>
    storageRequest<{ previewUrl: string; downloadUrl: string }>(`/storage/files/${encodeURIComponent(id)}/signed-url`, {
      method: 'POST',
    }),

  fetchFileContent: async (id: string): Promise<{ dataUrl: string; mimeType: string; fileName: string }> => {
    const headers: Record<string, string> = { 'X-Requested-With': 'Marka-SPA' };
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`/api/v1/storage/files/${encodeURIComponent(id)}/content`, {
      headers,
      credentials: 'same-origin',
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch file content (${res.status})`);
    }
    const blob = await res.blob();
    const mimeType = blob.type || res.headers.get('content-type') || 'application/octet-stream';
    const disposition = res.headers.get('content-disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/i);
    const fileName = match?.[1] || 'attachment';
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to decode attachment'));
      reader.readAsDataURL(blob);
    });
    return { dataUrl, mimeType, fileName };
  },

  uploadFiles: (payload: {
    folderId?: string | null;
    visibility?: 'private' | 'shared';
    tags?: string[];
    description?: string;
    files: Array<{ fileName: string; mimeType: string; dataBase64: string }>;
  }) =>
    storageRequest<{ files: StorageFileRecord[]; errors?: Array<{ fileName: string; error: string }> }>(
      '/storage/files/upload',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  updateFile: (
    id: string,
    patch: {
      name?: string;
      folderId?: string | null;
      starred?: boolean;
      visibility?: 'private' | 'shared';
      tags?: string[];
      description?: string;
    }
  ) =>
    storageRequest<{ file: StorageFileRecord }>(`/storage/files/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  duplicateFile: (id: string, targetFolderId?: string | null) =>
    storageRequest<{ file: StorageFileRecord }>(`/storage/files/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
      body: JSON.stringify(targetFolderId !== undefined ? { folderId: targetFolderId } : {}),
    }),

  deleteFile: (id: string, opts: { permanent?: boolean; confirmReferenced?: boolean } = {}) => {
    const qs = new URLSearchParams();
    if (opts.permanent) qs.set('permanent', 'true');
    if (opts.confirmReferenced) qs.set('confirmReferenced', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return storageRequest<{ deleted?: boolean; trashed?: boolean; file?: StorageFileRecord }>(
      `/storage/files/${encodeURIComponent(id)}${suffix}`,
      { method: 'DELETE' }
    );
  },

  restoreFile: (id: string) =>
    storageRequest<{ file: StorageFileRecord }>(`/storage/files/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
    }),

  bulkAction: (payload: {
    action: 'trash' | 'restore' | 'delete_permanent' | 'move' | 'star' | 'unstar';
    fileIds: string[];
    folderId?: string | null;
    confirmReferenced?: boolean;
  }) =>
    storageRequest<{ affected: number; skipped?: number; referenced?: Array<{ fileId: string; name: string; count: number }> }>(
      '/storage/bulk',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  // ---- Folders ----
  listFolders: (includeTrashed = false) =>
    storageRequest<{ folders: StorageFolderRecord[] }>(`/storage/folders${includeTrashed ? '?includeTrashed=true' : ''}`),

  createFolder: (body: { name: string; parentId?: string | null; color?: string; syncWithDrive?: boolean }) =>
    storageRequest<{ folder: StorageFolderRecord }>('/storage/folders', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateFolder: (id: string, body: { name?: string; parentId?: string | null; color?: string; syncWithDrive?: boolean }) =>
    storageRequest<{ folder: StorageFolderRecord }>(`/storage/folders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteFolder: (id: string, permanent = false) =>
    storageRequest<{ deleted?: boolean; trashed?: boolean }>(
      `/storage/folders/${encodeURIComponent(id)}${permanent ? '?permanent=true' : ''}`,
      { method: 'DELETE' }
    ),

  // ---- Google Drive Sync ----
  getDriveConfig: () =>
    storageRequest<{
      config: StorageDriveSyncConfig;
      conflicts: StorageDriveConflictRecord[];
      jobs: StorageDriveSyncJob[];
      googleConnected: boolean;
      googleEmail?: string;
      googleAuthMode?: 'offline_oauth' | 'browser_session' | 'none';
      backgroundSyncReady?: boolean;
    }>('/storage/drive/config'),

  updateDriveConfig: (patch: {
    enabled?: boolean;
    direction?: StorageDriveSyncDirection;
    rootDriveFolderId?: string;
    rootDriveFolderName?: string;
    syncedFolderIds?: string[];
    deletionPolicy?: 'keep_remote' | 'trash_remote';
  }) =>
    storageRequest<{ config: StorageDriveSyncConfig }>('/storage/drive/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  browseDrive: (params: { parentId?: string; foldersOnly?: boolean; q?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.parentId) qs.set('parentId', params.parentId);
    if (params.foldersOnly) qs.set('foldersOnly', 'true');
    if (params.q) qs.set('q', params.q);
    return storageRequest<{ items: DriveBrowseItem[]; authMode: string }>(
      `/storage/drive/browse${qs.toString() ? `?${qs.toString()}` : ''}`
    );
  },

  syncDriveNow: () =>
    storageRequest<{
      ok: boolean;
      imported: number;
      updated: number;
      conflicts: number;
      trashed: number;
      error?: string;
      isAuth?: boolean;
    }>('/storage/drive/sync', { method: 'POST' }),

  clearFailedDriveJobs: () =>
    storageRequest<{ ok: boolean; cleared: number }>('/storage/drive/jobs/failed', {
      method: 'DELETE',
    }),

  importFromDrive: (body: { driveFileId: string; name: string; mimeType: string; folderId?: string | null }) =>
    storageRequest<{ file: StorageFileRecord; deduplicated?: boolean }>('/storage/drive/import', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  resolveDriveConflict: (conflictId: string, resolution: 'keep_local' | 'keep_remote' | 'keep_both') =>
    storageRequest<{ ok: boolean }>(`/storage/drive/conflicts/${encodeURIComponent(conflictId)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ resolution }),
    }),
};

export const knowledgeApi = {
  previewFile: (body: { storageFileId?: string; fileName?: string; mimeType?: string; dataBase64?: string }) =>
    storageRequest<{ preview: SpreadsheetPreviewResult }>('/knowledge/preview-file', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  ingestStructured: (body: {
    storageFileId?: string;
    fileName?: string;
    mimeType?: string;
    dataBase64?: string;
    saveToStorage?: boolean;
    name?: string;
    replaceDocId?: string;
    selectedSheetNames?: string[];
    headerRowIndex?: number;
    columnMapping: Record<string, { field: StructuredColumnSemanticField; customLabel?: string }>;
    defaultCurrency?: string;
    authorizedAgentIds?: string[];
    active?: boolean;
  }) =>
    storageRequest<{
      doc: KnowledgeDocument;
      dataset: StructuredKnowledgeDataset;
      recordsCount: number;
      warnings: string[];
    }>('/knowledge/ingest-structured', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  ingestDocument: (body: {
    storageFileId?: string;
    fileName?: string;
    mimeType?: string;
    dataBase64?: string;
    saveToStorage?: boolean;
    name?: string;
    authorizedAgentIds?: string[];
    active?: boolean;
  }) =>
    storageRequest<{ doc: KnowledgeDocument }>('/knowledge/ingest-document', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateDoc: (
    id: string,
    patch: { name?: string; content?: string; active?: boolean; authorizedAgentIds?: string[] }
  ) =>
    storageRequest<{ doc: KnowledgeDocument }>(`/knowledge/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  reprocessDoc: (id: string) =>
    storageRequest<{ doc: KnowledgeDocument; dataset?: StructuredKnowledgeDataset; warnings?: string[] }>(
      `/knowledge/${encodeURIComponent(id)}/reprocess`,
      { method: 'POST' }
    ),

  listDatasets: () => storageRequest<{ datasets: StructuredKnowledgeDataset[] }>('/knowledge/datasets'),

  getDatasetRecords: (datasetId: string, params: { search?: string; page?: number; pageSize?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return storageRequest<{
      dataset: StructuredKnowledgeDataset;
      records: StructuredKnowledgeRecord[];
      total: number;
      page: number;
      pageSize: number;
    }>(`/knowledge/datasets/${encodeURIComponent(datasetId)}/records${qs.toString() ? `?${qs.toString()}` : ''}`);
  },

  queryTest: (query: string, agentId?: string) =>
    storageRequest<{
      matched: boolean;
      records: Array<{ record: StructuredKnowledgeRecord; datasetName: string; score: number }>;
      contextText: string;
      sources: string[];
      totalCatalogCount: number;
    }>('/knowledge/query-test', {
      method: 'POST',
      body: JSON.stringify({ query, agentId }),
    }),
};
