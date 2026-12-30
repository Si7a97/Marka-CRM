import fs from 'node:fs';
import path from 'node:path';
import type {
  TeamActivityLogEntry,
  TeamNotification,
  TeamTaskNote,
} from '../../src/types.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import { resolvePersistencePaths } from '../persistence.ts';
import { bridgeLegacyTeamNotification } from '../notifications/notificationStore.ts';

const META_TEAM_KEY = 'marka_team_v1';

interface PersistedTeamState {
  version: 1;
  taskNotes: TeamTaskNote[];
  notifications: TeamNotification[];
  activityLog: TeamActivityLogEntry[];
  overdueTaskNotified: Record<string, string>;
  overdueInvoiceNotified: Record<string, string>;
}

const DEFAULT_STATE: PersistedTeamState = {
  version: 1,
  taskNotes: [],
  notifications: [],
  activityLog: [],
  overdueTaskNotified: {},
  overdueInvoiceNotified: {},
};

let state: PersistedTeamState = structuredClone(DEFAULT_STATE);
let hydrated = false;
let pendingWrite: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function getJsonFallbackPath(): string {
  const paths = resolvePersistencePaths();
  return path.join(path.dirname(paths.storeFile), 'team_meta.json');
}

export async function hydrateTeamStore(): Promise<void> {
  if (hydrated) return;
  try {
    let saved: Partial<PersistedTeamState> | null = null;
    if (isPostgresConfigured()) {
      saved = await getAppMeta<PersistedTeamState>(META_TEAM_KEY);
    } else {
      const file = getJsonFallbackPath();
      if (fs.existsSync(file)) {
        saved = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<PersistedTeamState>;
      }
    }
    if (saved && typeof saved === 'object') {
      state = {
        version: 1,
        taskNotes: Array.isArray(saved.taskNotes) ? saved.taskNotes : [],
        notifications: Array.isArray(saved.notifications) ? saved.notifications : [],
        activityLog: Array.isArray(saved.activityLog) ? saved.activityLog : [],
        overdueTaskNotified:
          saved.overdueTaskNotified && typeof saved.overdueTaskNotified === 'object'
            ? saved.overdueTaskNotified
            : {},
        overdueInvoiceNotified:
          saved.overdueInvoiceNotified && typeof saved.overdueInvoiceNotified === 'object'
            ? saved.overdueInvoiceNotified
            : {},
      };
    }
    hydrated = true;
  } catch (err) {
    console.warn('[TeamStore] Hydration warning:', err instanceof Error ? err.message : err);
    hydrated = true;
  }
}

async function persistNow(): Promise<void> {
  try {
    const snapshot = structuredClone(state);
    if (snapshot.notifications.length > 2000) {
      snapshot.notifications = snapshot.notifications
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 2000);
    }
    if (snapshot.activityLog.length > 2000) {
      snapshot.activityLog = snapshot.activityLog
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 2000);
    }
    if (isPostgresConfigured()) {
      await saveAppMeta(META_TEAM_KEY, snapshot);
    } else {
      const file = getJsonFallbackPath();
      const dir = path.dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf-8');
      fs.renameSync(tmp, file);
    }
  } catch (err) {
    console.warn('[TeamStore] Persist warning:', err instanceof Error ? err.message : err);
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

export async function flushTeamStore(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
    await persistNow();
  }
  if (pendingWrite) await pendingWrite;
}

export function listTaskNotes(tenantId: string, taskId: string): TeamTaskNote[] {
  return state.taskNotes
    .filter((n) => n.tenantId === tenantId && n.taskId === taskId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function addTaskNote(note: TeamTaskNote): TeamTaskNote {
  state.taskNotes.push(note);
  schedulePersist();
  return note;
}

export function listNotificationsForUser(tenantId: string, userId: string): TeamNotification[] {
  return state.notifications
    .filter((n) => n.tenantId === tenantId && n.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 100);
}

export function addTeamNotification(notification: TeamNotification): TeamNotification {
  state.notifications.push(notification);
  schedulePersist();
  try {
    bridgeLegacyTeamNotification(notification);
  } catch {
    // non-fatal bridge
  }
  return notification;
}

export function markNotificationRead(tenantId: string, userId: string, notificationId: string): boolean {
  const n = state.notifications.find(
    (x) => x.tenantId === tenantId && x.userId === userId && x.id === notificationId
  );
  if (!n) return false;
  if (!n.readAt) {
    n.readAt = new Date().toISOString();
    schedulePersist();
  }
  return true;
}

export function markAllNotificationsRead(tenantId: string, userId: string): number {
  const now = new Date().toISOString();
  let count = 0;
  for (const n of state.notifications) {
    if (n.tenantId === tenantId && n.userId === userId && !n.readAt) {
      n.readAt = now;
      count += 1;
    }
  }
  if (count > 0) schedulePersist();
  return count;
}

export function listActivityLog(tenantId: string, entityType?: string, entityId?: string): TeamActivityLogEntry[] {
  return state.activityLog
    .filter((a) => a.tenantId === tenantId)
    .filter((a) => (!entityType ? true : a.entityType === entityType))
    .filter((a) => (!entityId ? true : a.entityId === entityId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 150);
}

export function addActivityLog(entry: TeamActivityLogEntry): TeamActivityLogEntry {
  state.activityLog.push(entry);
  schedulePersist();
  return entry;
}

export function isTaskOverdueNotified(taskId: string, dueAt: string): boolean {
  return state.overdueTaskNotified[taskId] === dueAt;
}

export function markTaskOverdueNotified(taskId: string, dueAt: string): void {
  state.overdueTaskNotified[taskId] = dueAt;
  schedulePersist();
}

export function isInvoiceOverdueNotified(invoiceId: string, dueDate: string): boolean {
  return state.overdueInvoiceNotified[invoiceId] === dueDate;
}

export function markInvoiceOverdueNotified(invoiceId: string, dueDate: string): void {
  state.overdueInvoiceNotified[invoiceId] = dueDate;
  schedulePersist();
}
