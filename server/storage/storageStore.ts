import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppStoreData,
  StorageDriveConflictRecord,
  StorageDriveSyncConfig,
  StorageDriveSyncDirection,
  StorageDriveSyncJob,
  StorageFileCategory,
  StorageFileRecord,
  StorageFolderRecord,
  StorageSectionKey,
  StorageUsageReference,
} from '../../src/types.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import { resolvePersistencePaths } from '../persistence.ts';
import { listContentItems } from '../social/socialStore.ts';

const META_STORAGE_KEY = 'marka_storage_v1';
const DEFAULT_QUOTA_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB per tenant

interface PersistedStorageState {
  version: 1;
  folders: StorageFolderRecord[];
  files: StorageFileRecord[];
  driveConfigs: Record<string, StorageDriveSyncConfig>;
  syncJobs: StorageDriveSyncJob[];
  conflicts: StorageDriveConflictRecord[];
}

const DEFAULT_STATE: PersistedStorageState = {
  version: 1,
  folders: [],
  files: [],
  driveConfigs: {},
  syncJobs: [],
  conflicts: [],
};

let state: PersistedStorageState = structuredClone(DEFAULT_STATE);
let hydrated = false;
let pendingWrite: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function getJsonFallbackPath(): string {
  const paths = resolvePersistencePaths();
  const dir = path.dirname(paths.storeFile);
  return path.join(dir, 'storage_meta.json');
}

function recoverStuckDriveJobs(): void {
  const nowIso = new Date().toISOString();
  let changed = false;
  for (const job of state.syncJobs) {
    if (job.status === 'processing') {
      job.status = 'pending';
      job.nextRunAt = nowIso;
      job.updatedAt = nowIso;
      changed = true;
    }
  }
  if (changed) schedulePersist();
}

export async function hydrateStorageStore(): Promise<void> {
  if (hydrated) return;
  try {
    if (isPostgresConfigured()) {
      const saved = await getAppMeta<PersistedStorageState>(META_STORAGE_KEY);
      if (saved && typeof saved === 'object') {
        state = {
          version: 1,
          folders: Array.isArray(saved.folders) ? saved.folders : [],
          files: Array.isArray(saved.files) ? saved.files : [],
          driveConfigs: saved.driveConfigs && typeof saved.driveConfigs === 'object' ? saved.driveConfigs : {},
          syncJobs: Array.isArray(saved.syncJobs) ? saved.syncJobs : [],
          conflicts: Array.isArray(saved.conflicts) ? saved.conflicts : [],
        };
      }
    } else {
      const file = getJsonFallbackPath();
      if (fs.existsSync(file)) {
        const raw = fs.readFileSync(file, 'utf-8');
        const saved = JSON.parse(raw) as Partial<PersistedStorageState>;
        state = {
          version: 1,
          folders: Array.isArray(saved.folders) ? saved.folders : [],
          files: Array.isArray(saved.files) ? saved.files : [],
          driveConfigs: saved.driveConfigs && typeof saved.driveConfigs === 'object' ? saved.driveConfigs : {},
          syncJobs: Array.isArray(saved.syncJobs) ? saved.syncJobs : [],
          conflicts: Array.isArray(saved.conflicts) ? saved.conflicts : [],
        };
      }
    }
    hydrated = true;
    recoverStuckDriveJobs();
  } catch (err) {
    console.warn('[StorageStore] Hydration warning:', err instanceof Error ? err.message : err);
    hydrated = true;
  }
}

export function isStorageStoreHydrated(): boolean {
  return hydrated;
}

async function persistNow(): Promise<void> {
  try {
    const snapshot = structuredClone(state);
    // Keep job log bounded across both completed and failed entries
    if (snapshot.syncJobs.length > 300) {
      const active = snapshot.syncJobs.filter((j) => j.status === 'pending' || j.status === 'processing');
      const failed = snapshot.syncJobs
        .filter((j) => j.status === 'failed')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 60);
      const done = snapshot.syncJobs
        .filter((j) => j.status === 'done')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 100);
      snapshot.syncJobs = [...active, ...failed, ...done].slice(0, 300);
    }
    if (isPostgresConfigured()) {
      await saveAppMeta(META_STORAGE_KEY, snapshot);
    } else {
      const file = getJsonFallbackPath();
      const dir = path.dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf-8');
      fs.renameSync(tmp, file);
    }
  } catch (err) {
    console.warn('[StorageStore] Persist warning:', err instanceof Error ? err.message : err);
  }
}

function schedulePersist(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    pendingWrite = persistNow().finally(() => {
      pendingWrite = null;
    });
  }, 150);
  if (typeof flushTimer.unref === 'function') flushTimer.unref();
}

export async function flushStorageStore(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
    await persistNow();
  }
  if (pendingWrite) await pendingWrite;
}

export function getTenantQuotaBytes(): number {
  const raw = Number(process.env.STORAGE_TENANT_QUOTA_BYTES || 0);
  if (Number.isFinite(raw) && raw > 10 * 1024 * 1024) return raw;
  return DEFAULT_QUOTA_BYTES;
}

export function classifyFileCategory(mimeType: string, fileName?: string): StorageFileCategory {
  const m = (mimeType || '').split(';')[0].trim().toLowerCase();
  const ext = path.extname(fileName || '').replace(/^\./, '').toLowerCase();
  if (m.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'].includes(ext)) return 'image';
  if (m.startsWith('video/') || ['mp4', 'mov', 'webm', '3gp', 'mkv', 'avi'].includes(ext)) return 'video';
  if (m.startsWith('audio/') || ['mp3', 'ogg', 'opus', 'wav', 'm4a', 'aac', 'flac'].includes(ext)) return 'audio';
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (
    m.includes('spreadsheet') ||
    m.includes('ms-excel') ||
    m === 'text/csv' ||
    ['xlsx', 'xls', 'csv', 'tsv'].includes(ext)
  ) {
    return 'spreadsheet';
  }
  if (m.includes('presentation') || m.includes('ms-powerpoint') || ['ppt', 'pptx'].includes(ext)) {
    return 'presentation';
  }
  if (m.includes('wordprocessing') || m === 'application/msword' || ['doc', 'docx', 'rtf', 'odt'].includes(ext)) {
    return 'document';
  }
  if (m.startsWith('text/') || ['txt', 'md', 'json', 'log'].includes(ext)) return 'text';
  if (m.includes('zip') || m.includes('archive') || m.includes('compressed') || ['zip', 'rar', '7z', 'gz'].includes(ext)) {
    return 'archive';
  }
  return 'other';
}

// ==================== FOLDERS ====================

export function listFolders(tenantId: string, includeTrashed = false): StorageFolderRecord[] {
  return state.folders
    .filter((f) => f.tenantId === tenantId && (includeTrashed || !f.trashedAt))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function getFolder(tenantId: string, folderId: string): StorageFolderRecord | undefined {
  return state.folders.find((f) => f.tenantId === tenantId && f.id === folderId);
}

export function getFolderByDriveId(tenantId: string, driveFolderId: string): StorageFolderRecord | undefined {
  return state.folders.find((f) => f.tenantId === tenantId && f.driveFolderId === driveFolderId);
}

export function saveFolder(folder: StorageFolderRecord): StorageFolderRecord {
  const idx = state.folders.findIndex((f) => f.id === folder.id && f.tenantId === folder.tenantId);
  if (idx >= 0) {
    state.folders[idx] = { ...folder };
  } else {
    state.folders.unshift({ ...folder });
  }
  schedulePersist();
  return folder;
}

export function deleteFolderRecord(tenantId: string, folderId: string): boolean {
  const idx = state.folders.findIndex((f) => f.tenantId === tenantId && f.id === folderId);
  if (idx === -1) return false;
  state.folders.splice(idx, 1);
  schedulePersist();
  return true;
}

export function wouldCreateFolderCycle(tenantId: string, folderId: string, newParentId: string | null): boolean {
  if (!newParentId) return false;
  if (newParentId === folderId) return true;
  let cur: string | null = newParentId;
  const seen = new Set<string>([folderId]);
  while (cur) {
    if (seen.has(cur)) return true;
    seen.add(cur);
    const parent = getFolder(tenantId, cur);
    cur = parent?.parentId ?? null;
  }
  return false;
}

export function getEffectiveFolderSyncConfig(
  tenantId: string,
  folderId: string | null
): { enabled: boolean; direction: StorageDriveSyncDirection; driveFolderId?: string } {
  const tenantCfg = getDriveSyncConfig(tenantId);
  if (!folderId) {
    return {
      enabled: Boolean(tenantCfg.enabled && tenantCfg.rootDriveFolderId && tenantCfg.syncedFolderIds.includes('__root__')),
      direction: tenantCfg.direction,
      driveFolderId: tenantCfg.rootDriveFolderId,
    };
  }
  let cur: string | null = folderId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const folder = getFolder(tenantId, cur);
    if (!folder) break;
    if (folder.driveSyncEnabled) {
      return {
        enabled: true,
        direction: folder.driveSyncDirection || tenantCfg.direction || 'bidirectional',
        driveFolderId: folder.driveFolderId || tenantCfg.rootDriveFolderId,
      };
    }
    if (tenantCfg.syncedFolderIds.includes(folder.id)) {
      return {
        enabled: tenantCfg.enabled,
        direction: tenantCfg.direction,
        driveFolderId: folder.driveFolderId || tenantCfg.rootDriveFolderId,
      };
    }
    cur = folder.parentId;
  }
  return {
    enabled: Boolean(tenantCfg.enabled && tenantCfg.syncedFolderIds.includes('__all__')),
    direction: tenantCfg.direction,
    driveFolderId: tenantCfg.rootDriveFolderId,
  };
}

// ==================== FILES ====================

export function listFiles(tenantId: string, opts: { includeDeleted?: boolean } = {}): StorageFileRecord[] {
  return state.files.filter((f) => f.tenantId === tenantId && (opts.includeDeleted || !f.deletedAt));
}

export function getFile(tenantId: string, fileId: string): StorageFileRecord | undefined {
  return state.files.find((f) => f.tenantId === tenantId && f.id === fileId && !f.deletedAt);
}

export function getFileByDriveId(tenantId: string, driveFileId: string): StorageFileRecord | undefined {
  return state.files.find((f) => f.tenantId === tenantId && f.driveFileId === driveFileId && !f.deletedAt);
}

export function saveFile(file: StorageFileRecord): StorageFileRecord {
  const idx = state.files.findIndex((f) => f.id === file.id && f.tenantId === file.tenantId);
  if (idx >= 0) {
    state.files[idx] = { ...file };
  } else {
    state.files.unshift({ ...file });
  }
  schedulePersist();
  return file;
}

export function removeFilePermanently(tenantId: string, fileId: string): StorageFileRecord | null {
  const idx = state.files.findIndex((f) => f.tenantId === tenantId && f.id === fileId);
  if (idx === -1) return null;
  const [removed] = state.files.splice(idx, 1);
  schedulePersist();
  return removed;
}

export function filterFilesBySection(params: {
  tenantId: string;
  userId: string;
  section: StorageSectionKey;
  folderId?: string | null;
  search?: string;
  category?: StorageFileCategory | 'all';
  sortBy?: 'name' | 'date' | 'size' | 'type';
  sortDir?: 'asc' | 'desc';
  extensions?: string[];
  allowedCategories?: StorageFileCategory[];
}): StorageFileRecord[] {
  const { tenantId, userId, section, folderId, search, category, sortBy = 'date', sortDir = 'desc' } = params;
  let items = listFiles(tenantId);

  if (section === 'trash') {
    items = items.filter((f) => Boolean(f.trashedAt));
  } else {
    items = items.filter((f) => !f.trashedAt);
    if (section === 'my_files') {
      items = items.filter((f) => f.ownerUserId === userId);
    } else if (section === 'shared') {
      items = items.filter((f) => f.visibility === 'shared');
    } else if (section === 'recent') {
      items = [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 60);
    } else if (section === 'starred') {
      items = items.filter((f) => f.starredByUserIds.includes(userId));
    } else if (section === 'drive') {
      items = items.filter((f) => Boolean(f.driveFileId) || f.provider === 'google_drive');
    } else if (section === 'knowledge') {
      items = items.filter(
        (f) =>
          f.isKnowledgeSource ||
          ['pdf', 'document', 'spreadsheet', 'text'].includes(f.category)
      );
    } else if (section === 'media') {
      items = items.filter((f) => ['image', 'video', 'audio'].includes(f.category));
    }

    if (folderId !== undefined && section !== 'recent' && section !== 'starred') {
      items = items.filter((f) => (f.folderId ?? null) === folderId);
    }
  }

  if (category && category !== 'all') {
    items = items.filter((f) => f.category === category);
  }
  if (params.allowedCategories && params.allowedCategories.length > 0) {
    const allowed = new Set(params.allowedCategories);
    items = items.filter((f) => allowed.has(f.category));
  }
  if (params.extensions && params.extensions.length > 0) {
    const allowedExt = new Set(params.extensions.map((e) => e.replace(/^\./, '').toLowerCase()));
    items = items.filter((f) => allowedExt.has((f.extension || '').toLowerCase()));
  }

  const q = (search || '').trim().toLowerCase();
  if (q) {
    items = items.filter(
      (f) =>
        f.name.toLowerCase().includes(q) ||
        f.originalName.toLowerCase().includes(q) ||
        (f.description || '').toLowerCase().includes(q) ||
        f.tags.some((t) => t.toLowerCase().includes(q)) ||
        f.extension.toLowerCase().includes(q) ||
        f.ownerName.toLowerCase().includes(q)
    );
  }

  const mult = sortDir === 'asc' ? 1 : -1;
  items.sort((a, b) => {
    if (sortBy === 'name') return a.name.localeCompare(b.name) * mult;
    if (sortBy === 'size') return (a.sizeBytes - b.sizeBytes) * mult;
    if (sortBy === 'type') return `${a.category}:${a.extension}`.localeCompare(`${b.category}:${b.extension}`) * mult;
    return a.updatedAt.localeCompare(b.updatedAt) * mult;
  });

  return items;
}

export function getTenantStorageUsageBytes(tenantId: string): number {
  return listFiles(tenantId)
    .filter((f) => f.provider !== 'google_drive')
    .reduce((sum, f) => sum + (f.sizeBytes || 0), 0);
}

// ==================== USAGE REFERENCES ====================

export function collectFileUsageReferences(
  store: AppStoreData,
  tenantId: string,
  fileId: string
): StorageUsageReference[] {
  const refs: StorageUsageReference[] = [];

  // 1. AI Knowledge Base documents
  for (const doc of store.knowledgeDocs || []) {
    if (doc.tenantId !== tenantId) continue;
    if (doc.storageFileId === fileId) {
      refs.push({
        module: 'knowledge_base',
        entityId: doc.id,
        label: doc.name,
        detail: `${doc.sourceType}${doc.recordsCount ? ` · ${doc.recordsCount} records` : ` · ${doc.chunksCount} chunks`}`,
      });
    }
  }

  // 2. Social Media Posts & Scheduled Campaigns
  try {
    const socialItems = listContentItems(tenantId);
    for (const item of socialItems) {
      const matched = (item.media || []).some(
        (m: { storageFileId?: string; url?: string }) =>
          m.storageFileId === fileId || (m.url && m.url.includes(`/storage/signed/${fileId}`))
      );
      if (matched) {
        const isScheduled = item.status === 'scheduled';
        refs.push({
          module: isScheduled ? 'scheduled_campaign' : 'social_post',
          entityId: item.id,
          label: (item.caption || 'Social Post').slice(0, 60),
          detail: item.status,
        });
      }
    }
  } catch {
    // socialStore may not be hydrated in isolated unit tests
  }

  // 3. Snippets
  for (const sn of store.snippets || []) {
    if (sn.tenantId !== tenantId) continue;
    if (Array.isArray(sn.attachmentFileIds) && sn.attachmentFileIds.includes(fileId)) {
      refs.push({
        module: 'snippet',
        entityId: sn.id,
        label: sn.title,
        detail: sn.category,
      });
    }
  }

  // 4. Messages (WhatsApp / Social / Email)
  for (const msg of store.messages || []) {
    if (msg.tenantId !== tenantId) continue;
    const msgRecord = msg as unknown as Record<string, unknown>;
    const meta = (msgRecord.mediaMetadata || msgRecord.sourceMetadata) as Record<string, unknown> | undefined;
    const mediaUrl = typeof msgRecord.mediaUrl === 'string' ? msgRecord.mediaUrl : '';
    if (
      mediaUrl.includes(`/storage/signed/${fileId}`) ||
      (meta &&
        (meta.storageFileId === fileId ||
          (typeof meta.mediaUrl === 'string' && meta.mediaUrl.includes(`/storage/signed/${fileId}`))))
    ) {
      refs.push({
        module: 'message',
        entityId: msg.id,
        label: msg.content?.slice(0, 50) || msg.messageType || 'Attachment',
        detail: msg.platform || 'whatsapp',
      });
      if (refs.length > 40) break;
    }
  }

  // 5. Workflows
  for (const wf of store.workflows || []) {
    if (wf.tenantId !== tenantId) continue;
    const raw = JSON.stringify(wf.graph || '');
    if (raw.includes(fileId)) {
      refs.push({
        module: 'workflow',
        entityId: wf.id,
        label: wf.name,
        detail: wf.status,
      });
    }
  }

  return refs;
}

// ==================== GOOGLE DRIVE SYNC CONFIG, JOBS & CONFLICTS ====================

export function getDriveSyncConfig(tenantId: string): StorageDriveSyncConfig {
  const existing = state.driveConfigs[tenantId];
  if (existing) return existing;
  return {
    tenantId,
    enabled: false,
    direction: 'bidirectional',
    syncedFolderIds: [],
    deletionPolicy: 'keep_remote',
    lastSyncStatus: 'idle',
    updatedAt: new Date().toISOString(),
  };
}

export function saveDriveSyncConfig(
  tenantId: string,
  patch: Partial<StorageDriveSyncConfig>
): StorageDriveSyncConfig {
  const prev = getDriveSyncConfig(tenantId);
  const next: StorageDriveSyncConfig = {
    ...prev,
    ...patch,
    tenantId,
    updatedAt: new Date().toISOString(),
  };
  state.driveConfigs[tenantId] = next;
  schedulePersist();
  return next;
}

export function listDriveEnabledTenants(): StorageDriveSyncConfig[] {
  return Object.values(state.driveConfigs).filter((c) => c.enabled);
}

export function enqueueDriveSyncJob(input: {
  tenantId: string;
  type: StorageDriveSyncJob['type'];
  entityId: string;
  payload?: Record<string, unknown>;
  maxAttempts?: number;
  nextRunAt?: string;
}): StorageDriveSyncJob {
  const nowIso = new Date().toISOString();
  const existing = state.syncJobs.find(
    (j) =>
      j.tenantId === input.tenantId &&
      j.type === input.type &&
      j.entityId === input.entityId &&
      (j.status === 'pending' || j.status === 'processing')
  );
  if (existing) {
    if (input.payload) existing.payload = { ...(existing.payload || {}), ...input.payload };
    existing.updatedAt = nowIso;
    if (input.nextRunAt && input.nextRunAt < existing.nextRunAt) {
      existing.nextRunAt = input.nextRunAt;
    }
    schedulePersist();
    return existing;
  }

  const job: StorageDriveSyncJob = {
    id: `drvjob_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    tenantId: input.tenantId,
    type: input.type,
    entityId: input.entityId,
    payload: input.payload,
    status: 'pending',
    attempts: 0,
    maxAttempts: input.maxAttempts ?? 6,
    nextRunAt: input.nextRunAt || nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.syncJobs.push(job);
  schedulePersist();
  return job;
}

export function claimDueDriveSyncJobs(limit = 10): StorageDriveSyncJob[] {
  const nowIso = new Date().toISOString();
  const due = state.syncJobs
    .filter((j) => j.status === 'pending' && j.nextRunAt <= nowIso)
    .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))
    .slice(0, limit);
  for (const job of due) {
    job.status = 'processing';
    job.attempts += 1;
    job.updatedAt = nowIso;
  }
  if (due.length > 0) schedulePersist();
  return due;
}

export function saveDriveSyncJob(job: StorageDriveSyncJob): void {
  const idx = state.syncJobs.findIndex((j) => j.id === job.id);
  if (idx >= 0) {
    state.syncJobs[idx] = { ...job, updatedAt: new Date().toISOString() };
  } else {
    state.syncJobs.push({ ...job, updatedAt: new Date().toISOString() });
  }
  schedulePersist();
}

export function listDriveSyncJobs(tenantId: string, limit = 50): StorageDriveSyncJob[] {
  return state.syncJobs
    .filter((j) => j.tenantId === tenantId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

export function getLatestDriveSyncJob(
  tenantId: string,
  type: StorageDriveSyncJob['type']
): StorageDriveSyncJob | undefined {
  return state.syncJobs
    .filter((j) => j.tenantId === tenantId && j.type === type)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

export function clearFailedDriveSyncJobs(
  tenantId: string,
  type?: StorageDriveSyncJob['type']
): number {
  const before = state.syncJobs.length;
  state.syncJobs = state.syncJobs.filter(
    (j) =>
      !(
        j.tenantId === tenantId &&
        j.status === 'failed' &&
        (!type || j.type === type)
      )
  );
  const cleared = before - state.syncJobs.length;
  if (cleared > 0) schedulePersist();
  return cleared;
}

export function recordDriveConflict(
  input: Omit<StorageDriveConflictRecord, 'id' | 'status' | 'createdAt'>
): StorageDriveConflictRecord {
  const existing = state.conflicts.find(
    (c) => c.tenantId === input.tenantId && c.fileId === input.fileId && c.status === 'open'
  );
  if (existing) {
    existing.remoteName = input.remoteName;
    existing.remoteModifiedAt = input.remoteModifiedAt;
    existing.localModifiedAt = input.localModifiedAt;
    schedulePersist();
    return existing;
  }
  const conflict: StorageDriveConflictRecord = {
    ...input,
    id: `drvcnf_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    status: 'open',
    createdAt: new Date().toISOString(),
  };
  state.conflicts.unshift(conflict);
  schedulePersist();
  return conflict;
}

export function listDriveConflicts(tenantId: string, includeResolved = false): StorageDriveConflictRecord[] {
  return state.conflicts
    .filter((c) => c.tenantId === tenantId && (includeResolved || c.status === 'open'))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getDriveConflict(tenantId: string, conflictId: string): StorageDriveConflictRecord | undefined {
  return state.conflicts.find((c) => c.tenantId === tenantId && c.id === conflictId);
}

export function resolveDriveConflictRecord(
  tenantId: string,
  conflictId: string,
  resolution: 'keep_local' | 'keep_remote'
): StorageDriveConflictRecord | null {
  const c = getDriveConflict(tenantId, conflictId);
  if (!c) return null;
  c.status = 'resolved';
  c.resolution = resolution;
  c.resolvedAt = new Date().toISOString();
  schedulePersist();
  return c;
}
