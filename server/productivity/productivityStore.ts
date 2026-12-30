import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import { resolvePersistencePaths } from '../persistence.ts';

export type SavedViewEntity = 'contacts' | 'tasks' | 'opportunities';
export type RecentItemEntityType =
  | 'contact'
  | 'conversation'
  | 'opportunity'
  | 'task'
  | 'appointment'
  | 'invoice'
  | 'quote'
  | 'page';

export type ImportEntityType = 'contacts' | 'opportunities' | 'tasks';
export type ImportDuplicateStrategy = 'skip' | 'update' | 'create';

export interface SavedViewFilters {
  search?: string;
  status?: string;
  assignedUserId?: string;
  tag?: string;
  dateFrom?: string;
  dateTo?: string;
  pipelineId?: string;
  stageId?: string;
  priority?: string;
  teamView?: string;
  customFields?: Record<string, string>;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  columns?: string[];
}

export interface SavedViewRecord {
  id: string;
  tenantId: string;
  entity: SavedViewEntity;
  name: string;
  ownerUserId: string;
  ownerName: string;
  shared: boolean;
  isDefault: boolean;
  order: number;
  filters: SavedViewFilters;
  createdAt: string;
  updatedAt: string;
}

export interface RecentItemRecord {
  id: string;
  tenantId: string;
  userId: string;
  entityType: RecentItemEntityType;
  entityId: string;
  title: string;
  subtitle?: string;
  actionPage: string;
  visitedAt: string;
}

export interface ImportRowError {
  rowNumber: number;
  reason: string;
  rawSummary?: string;
}

export interface ImportJobRecord {
  id: string;
  tenantId: string;
  createdByUserId: string;
  createdByName: string;
  entity: ImportEntityType;
  fileName: string;
  sheetName?: string;
  duplicateStrategy: ImportDuplicateStrategy;
  idempotencyKey?: string;
  status: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';
  totalRows: number;
  processedRows: number;
  importedCount: number;
  updatedCount: number;
  skippedDuplicatesCount: number;
  invalidCount: number;
  failedCount: number;
  errors: ImportRowError[];
  cancelRequested?: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

interface PersistedProductivityState {
  version: 1;
  savedViews: SavedViewRecord[];
  recentItems: Record<string, RecentItemRecord[]>; // key: `${tenantId}:${userId}`
  dismissedTips: Record<string, string[]>; // key: `${tenantId}:${userId}`
  recentSearches: Record<string, string[]>; // key: `${tenantId}:${userId}`
  importJobs: ImportJobRecord[];
  bulkIdempotency: Record<string, number>; // key -> expiresAtMs
}

const META_PRODUCTIVITY_KEY = 'marka_productivity_v1';
const MAX_RECENT_ITEMS_PER_USER = 25;
const MAX_RECENT_SEARCHES_PER_USER = 10;
const MAX_IMPORT_JOBS_STORED = 100;
const MAX_IMPORT_ERRORS_PER_JOB = 250;
const BULK_IDEMPOTENCY_TTL_MS = 10 * 60_000;

let state: PersistedProductivityState = {
  version: 1,
  savedViews: [],
  recentItems: {},
  dismissedTips: {},
  recentSearches: {},
  importJobs: [],
  bulkIdempotency: {},
};

let hydrated = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let pendingWrite: Promise<void> | null = null;

function userKey(tenantId: string, userId: string): string {
  return `${tenantId}:${userId}`;
}

function getJsonFallbackPath(): string {
  const { dataDir } = resolvePersistencePaths();
  return path.join(dataDir, 'productivity_meta.json');
}

function pruneBulkIdempotency(): void {
  const now = Date.now();
  const next: Record<string, number> = {};
  for (const [k, exp] of Object.entries(state.bulkIdempotency)) {
    if (exp > now) next[k] = exp;
  }
  state.bulkIdempotency = next;
}

export async function hydrateProductivityStore(): Promise<void> {
  if (hydrated) return;
  try {
    let saved: Partial<PersistedProductivityState> | null = null;
    if (isPostgresConfigured()) {
      saved = await getAppMeta<PersistedProductivityState>(META_PRODUCTIVITY_KEY);
    } else {
      const file = getJsonFallbackPath();
      if (fs.existsSync(file)) {
        saved = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<PersistedProductivityState>;
      }
    }
    if (saved && typeof saved === 'object') {
      state = {
        version: 1,
        savedViews: Array.isArray(saved.savedViews) ? saved.savedViews : [],
        recentItems: saved.recentItems && typeof saved.recentItems === 'object' ? saved.recentItems : {},
        dismissedTips: saved.dismissedTips && typeof saved.dismissedTips === 'object' ? saved.dismissedTips : {},
        recentSearches: saved.recentSearches && typeof saved.recentSearches === 'object' ? saved.recentSearches : {},
        importJobs: Array.isArray(saved.importJobs) ? saved.importJobs : [],
        bulkIdempotency: saved.bulkIdempotency && typeof saved.bulkIdempotency === 'object' ? saved.bulkIdempotency : {},
      };
    }
    // Recover any in-flight import job marked running across restart
    let recovered = false;
    for (const job of state.importJobs) {
      if (job.status === 'running' || job.status === 'queued') {
        job.status = 'failed';
        job.completedAt = new Date().toISOString();
        job.errors.push({ rowNumber: 0, reason: 'Server restarted before import finished. Re-run with skip/update duplicates.' });
        recovered = true;
      }
    }
    pruneBulkIdempotency();
    if (recovered) schedulePersist();
    hydrated = true;
  } catch (err) {
    console.warn('[ProductivityStore] Hydration warning:', err instanceof Error ? err.message : err);
    hydrated = true;
  }
}

async function persistNow(): Promise<void> {
  try {
    pruneBulkIdempotency();
    const snapshot = structuredClone(state);
    if (snapshot.importJobs.length > MAX_IMPORT_JOBS_STORED) {
      snapshot.importJobs = snapshot.importJobs
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, MAX_IMPORT_JOBS_STORED);
    }
    if (isPostgresConfigured()) {
      await saveAppMeta(META_PRODUCTIVITY_KEY, snapshot);
    } else {
      const file = getJsonFallbackPath();
      const dir = path.dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf-8');
      fs.renameSync(tmp, file);
    }
  } catch (err) {
    console.warn('[ProductivityStore] Persist warning:', err instanceof Error ? err.message : err);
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

export async function flushProductivityStore(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
    await persistNow();
  }
  if (pendingWrite) await pendingWrite;
}

// ==================== SAVED VIEWS ====================

export function listSavedViews(
  tenantId: string,
  userId: string,
  entity: SavedViewEntity
): SavedViewRecord[] {
  return state.savedViews
    .filter((v) => v.tenantId === tenantId && v.entity === entity && (v.ownerUserId === userId || v.shared))
    .sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
}

export function createSavedView(input: {
  tenantId: string;
  userId: string;
  userName: string;
  entity: SavedViewEntity;
  name: string;
  shared: boolean;
  isDefault?: boolean;
  filters: SavedViewFilters;
}): SavedViewRecord {
  const existing = state.savedViews.filter((v) => v.tenantId === input.tenantId && v.entity === input.entity);
  const now = new Date().toISOString();
  if (input.isDefault) {
    for (const v of existing) {
      if (v.ownerUserId === input.userId) v.isDefault = false;
    }
  }
  const view: SavedViewRecord = {
    id: `view_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    tenantId: input.tenantId,
    entity: input.entity,
    name: input.name.trim().slice(0, 80),
    ownerUserId: input.userId,
    ownerName: input.userName,
    shared: Boolean(input.shared),
    isDefault: Boolean(input.isDefault),
    order: existing.length > 0 ? Math.max(...existing.map((v) => v.order)) + 1 : 0,
    filters: input.filters || {},
    createdAt: now,
    updatedAt: now,
  };
  state.savedViews.push(view);
  schedulePersist();
  return view;
}

export function updateSavedView(
  tenantId: string,
  userId: string,
  isAdmin: boolean,
  entity: SavedViewEntity,
  id: string,
  patch: Partial<{ name: string; shared: boolean; isDefault: boolean; filters: SavedViewFilters }>
): SavedViewRecord | 'forbidden' | null {
  const view = state.savedViews.find((v) => v.id === id && v.tenantId === tenantId && v.entity === entity);
  if (!view) return null;
  if (view.ownerUserId !== userId && !isAdmin) return 'forbidden';

  if (patch.name !== undefined && patch.name.trim()) {
    view.name = patch.name.trim().slice(0, 80);
  }
  if (patch.shared !== undefined) {
    view.shared = Boolean(patch.shared);
  }
  if (patch.isDefault === true) {
    for (const other of state.savedViews) {
      if (other.tenantId === tenantId && other.entity === entity && other.ownerUserId === userId) {
        other.isDefault = false;
      }
    }
    view.isDefault = true;
  } else if (patch.isDefault === false) {
    view.isDefault = false;
  }
  if (patch.filters && typeof patch.filters === 'object') {
    view.filters = patch.filters;
  }
  view.updatedAt = new Date().toISOString();
  schedulePersist();
  return view;
}

export function deleteSavedView(
  tenantId: string,
  userId: string,
  isAdmin: boolean,
  entity: SavedViewEntity,
  id: string
): boolean | 'forbidden' {
  const idx = state.savedViews.findIndex((v) => v.id === id && v.tenantId === tenantId && v.entity === entity);
  if (idx === -1) return false;
  const view = state.savedViews[idx];
  if (view.ownerUserId !== userId && !isAdmin) return 'forbidden';
  state.savedViews.splice(idx, 1);
  schedulePersist();
  return true;
}

export function reorderSavedViews(
  tenantId: string,
  userId: string,
  entity: SavedViewEntity,
  orderedIds: string[]
): SavedViewRecord[] {
  const rank = new Map<string, number>();
  orderedIds.forEach((id, i) => rank.set(String(id), i));
  for (const v of state.savedViews) {
    if (v.tenantId === tenantId && v.entity === entity && (v.ownerUserId === userId || v.shared)) {
      const nextOrder = rank.get(v.id);
      if (nextOrder !== undefined) {
        v.order = nextOrder;
        v.updatedAt = new Date().toISOString();
      }
    }
  }
  schedulePersist();
  return listSavedViews(tenantId, userId, entity);
}

// ==================== RECENT ITEMS & SEARCHES ====================

export function listRecentItems(tenantId: string, userId: string): RecentItemRecord[] {
  return (state.recentItems[userKey(tenantId, userId)] || []).slice(0, MAX_RECENT_ITEMS_PER_USER);
}

export function recordRecentItem(input: {
  tenantId: string;
  userId: string;
  entityType: RecentItemEntityType;
  entityId: string;
  title: string;
  subtitle?: string;
  actionPage: string;
}): RecentItemRecord[] {
  const key = userKey(input.tenantId, input.userId);
  const current = state.recentItems[key] || [];
  const filtered = current.filter(
    (x) => !(x.entityType === input.entityType && x.entityId === input.entityId)
  );
  const item: RecentItemRecord = {
    id: `rec_${input.entityType}_${input.entityId}`.slice(0, 120),
    tenantId: input.tenantId,
    userId: input.userId,
    entityType: input.entityType,
    entityId: String(input.entityId).slice(0, 120),
    title: String(input.title || '').trim().slice(0, 120),
    subtitle: input.subtitle ? String(input.subtitle).trim().slice(0, 80) : undefined,
    actionPage: String(input.actionPage || 'dashboard').trim().slice(0, 40),
    visitedAt: new Date().toISOString(),
  };
  const next = [item, ...filtered].slice(0, MAX_RECENT_ITEMS_PER_USER);
  state.recentItems[key] = next;
  schedulePersist();
  return next;
}

export function removeRecentItem(tenantId: string, userId: string, itemId: string): RecentItemRecord[] {
  const key = userKey(tenantId, userId);
  const next = (state.recentItems[key] || []).filter((x) => x.id !== itemId);
  state.recentItems[key] = next;
  schedulePersist();
  return next;
}

export function clearRecentItems(tenantId: string, userId: string): void {
  state.recentItems[userKey(tenantId, userId)] = [];
  schedulePersist();
}

export function listRecentSearches(tenantId: string, userId: string): string[] {
  return (state.recentSearches[userKey(tenantId, userId)] || []).slice(0, MAX_RECENT_SEARCHES_PER_USER);
}

export function recordRecentSearch(tenantId: string, userId: string, query: string): string[] {
  const clean = query.trim().slice(0, 80);
  if (clean.length < 2) return listRecentSearches(tenantId, userId);
  const key = userKey(tenantId, userId);
  const lower = clean.toLowerCase();
  const next = [
    clean,
    ...(state.recentSearches[key] || []).filter((q) => q.toLowerCase() !== lower),
  ].slice(0, MAX_RECENT_SEARCHES_PER_USER);
  state.recentSearches[key] = next;
  schedulePersist();
  return next;
}

export function clearRecentSearches(tenantId: string, userId: string): void {
  state.recentSearches[userKey(tenantId, userId)] = [];
  schedulePersist();
}

// ==================== CONTEXTUAL HELP DISMISSED TIPS ====================

export function listDismissedTips(tenantId: string, userId: string): string[] {
  return state.dismissedTips[userKey(tenantId, userId)] || [];
}

export function dismissHelpTip(tenantId: string, userId: string, tipId: string): string[] {
  const key = userKey(tenantId, userId);
  const set = new Set(state.dismissedTips[key] || []);
  set.add(String(tipId).trim().slice(0, 80));
  const next = Array.from(set).slice(-100);
  state.dismissedTips[key] = next;
  schedulePersist();
  return next;
}

export function resetHelpTips(tenantId: string, userId: string): void {
  state.dismissedTips[userKey(tenantId, userId)] = [];
  schedulePersist();
}

// ==================== BULK IDEMPOTENCY ====================

export function checkAndClaimBulkIdempotency(tenantId: string, key?: string): boolean {
  if (!key || typeof key !== 'string' || !key.trim()) return true;
  pruneBulkIdempotency();
  const scoped = `${tenantId}:${key.trim().slice(0, 120)}`;
  if (state.bulkIdempotency[scoped] && state.bulkIdempotency[scoped] > Date.now()) {
    return false;
  }
  state.bulkIdempotency[scoped] = Date.now() + BULK_IDEMPOTENCY_TTL_MS;
  schedulePersist();
  return true;
}

// ==================== IMPORT JOBS ====================

export function findImportJobByIdempotencyKey(tenantId: string, key?: string): ImportJobRecord | undefined {
  if (!key || !key.trim()) return undefined;
  return state.importJobs.find((j) => j.tenantId === tenantId && j.idempotencyKey === key.trim());
}

export function createImportJob(input: {
  tenantId: string;
  createdByUserId: string;
  createdByName: string;
  entity: ImportEntityType;
  fileName: string;
  sheetName?: string;
  duplicateStrategy: ImportDuplicateStrategy;
  totalRows: number;
  idempotencyKey?: string;
}): ImportJobRecord {
  const now = new Date().toISOString();
  const job: ImportJobRecord = {
    id: `imp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    tenantId: input.tenantId,
    createdByUserId: input.createdByUserId,
    createdByName: input.createdByName,
    entity: input.entity,
    fileName: input.fileName.slice(0, 180),
    sheetName: input.sheetName?.slice(0, 100),
    duplicateStrategy: input.duplicateStrategy,
    idempotencyKey: input.idempotencyKey?.trim().slice(0, 120) || undefined,
    status: 'queued',
    totalRows: input.totalRows,
    processedRows: 0,
    importedCount: 0,
    updatedCount: 0,
    skippedDuplicatesCount: 0,
    invalidCount: 0,
    failedCount: 0,
    errors: [],
    cancelRequested: false,
    createdAt: now,
    updatedAt: now,
  };
  state.importJobs.unshift(job);
  schedulePersist();
  return job;
}

export function getImportJob(tenantId: string, jobId: string): ImportJobRecord | undefined {
  return state.importJobs.find((j) => j.tenantId === tenantId && j.id === jobId);
}

export function listImportJobs(tenantId: string, limit = 30): ImportJobRecord[] {
  return state.importJobs.filter((j) => j.tenantId === tenantId).slice(0, limit);
}

export function updateImportJob(job: ImportJobRecord): void {
  job.updatedAt = new Date().toISOString();
  if (job.errors.length > MAX_IMPORT_ERRORS_PER_JOB) {
    job.errors = job.errors.slice(0, MAX_IMPORT_ERRORS_PER_JOB);
  }
  schedulePersist();
}

export function requestImportJobCancel(tenantId: string, jobId: string): ImportJobRecord | undefined {
  const job = getImportJob(tenantId, jobId);
  if (!job) return undefined;
  if (job.status === 'queued' || job.status === 'running') {
    job.cancelRequested = true;
    job.updatedAt = new Date().toISOString();
    schedulePersist();
  }
  return job;
}
