import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppStoreData,
  NotificationAnnouncement,
  NotificationCategory,
  NotificationCounts,
  NotificationEntityType,
  NotificationFilterKey,
  NotificationListResponse,
  NotificationMutePreset,
  NotificationPreferences,
  NotificationPriority,
  NotificationSourceModule,
  TeamNotification,
  UnifiedNotification,
} from '../../src/types.ts';
import { getEmailProviderStatus, sendAuthEmail } from '../authDelivery.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import { resolvePersistencePaths } from '../persistence.ts';
import { publishRealtimeEvent } from '../realtime.ts';

const META_NOTIFICATIONS_KEY = 'marka_notifications_v1';
const MAX_NOTIFICATIONS_STORED = 5000;
const MAX_ANNOUNCEMENTS_STORED = 500;
const DEFAULT_DEDUPE_TTL_MS = 5 * 60_000;
const RATE_WINDOW_MS = 60_000;
const MAX_NOTIFICATIONS_PER_USER_PER_MIN = 25;

interface PersistedNotificationState {
  version: 1;
  notifications: UnifiedNotification[];
  preferences: Record<string, NotificationPreferences>;
  announcements: NotificationAnnouncement[];
  dedupeKeys: Record<string, number>; // `${tenantId}:${userId}:${dedupeKey}` -> expiresAtMs
  sweepFlags: {
    upcomingAppointments: Record<string, string>;
    dueSoonTasks: Record<string, string>;
    billing: Record<string, string>;
    pausedWorkflows: Record<string, string>;
  };
}

const DEFAULT_STATE: PersistedNotificationState = {
  version: 1,
  notifications: [],
  preferences: {},
  announcements: [],
  dedupeKeys: {},
  sweepFlags: {
    upcomingAppointments: {},
    dueSoonTasks: {},
    billing: {},
    pausedWorkflows: {},
  },
};

let state: PersistedNotificationState = structuredClone(DEFAULT_STATE);
let hydrated = false;
let pendingWrite: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const rateBuckets = new Map<string, number[]>();

function getJsonFallbackPath(): string {
  const paths = resolvePersistencePaths();
  return path.join(path.dirname(paths.storeFile), 'notifications_meta.json');
}

function prefsKey(tenantId: string, userId: string): string {
  return `${tenantId}::${userId}`;
}

export function buildDefaultPreferences(tenantId: string, userId: string): NotificationPreferences {
  return {
    tenantId,
    userId,
    inAppEnabled: true,
    emailEnabled: false,
    soundEnabled: true,
    quietHoursEnabled: false,
    quietHoursStart: '22:00',
    quietHoursEnd: '08:00',
    categories: {
      business: { inApp: true, email: false },
      team: { inApp: true, email: true },
      system: { inApp: true, email: false },
      billing: { inApp: true, email: true },
      updates: { inApp: true, email: false },
    },
    updatedAt: new Date().toISOString(),
  };
}

function pruneDedupeKeys(nowMs = Date.now()): void {
  const keys = Object.keys(state.dedupeKeys);
  if (keys.length < 4000) {
    for (const k of keys) {
      if (state.dedupeKeys[k] <= nowMs) delete state.dedupeKeys[k];
    }
    return;
  }
  const active = keys
    .filter((k) => state.dedupeKeys[k] > nowMs)
    .sort((a, b) => state.dedupeKeys[b] - state.dedupeKeys[a])
    .slice(0, 3000);
  const next: Record<string, number> = {};
  for (const k of active) next[k] = state.dedupeKeys[k];
  state.dedupeKeys = next;
}

export async function hydrateNotificationStore(): Promise<void> {
  if (hydrated) return;
  try {
    let saved: Partial<PersistedNotificationState> | null = null;
    if (isPostgresConfigured()) {
      saved = await getAppMeta<PersistedNotificationState>(META_NOTIFICATIONS_KEY);
    } else {
      const file = getJsonFallbackPath();
      if (fs.existsSync(file)) {
        saved = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<PersistedNotificationState>;
      }
    }
    if (saved && typeof saved === 'object') {
      state = {
        version: 1,
        notifications: Array.isArray(saved.notifications) ? saved.notifications : [],
        preferences: saved.preferences && typeof saved.preferences === 'object' ? saved.preferences : {},
        announcements: Array.isArray(saved.announcements) ? saved.announcements : [],
        dedupeKeys: saved.dedupeKeys && typeof saved.dedupeKeys === 'object' ? saved.dedupeKeys : {},
        sweepFlags: {
          upcomingAppointments:
            saved.sweepFlags?.upcomingAppointments && typeof saved.sweepFlags.upcomingAppointments === 'object'
              ? saved.sweepFlags.upcomingAppointments
              : {},
          dueSoonTasks:
            saved.sweepFlags?.dueSoonTasks && typeof saved.sweepFlags.dueSoonTasks === 'object'
              ? saved.sweepFlags.dueSoonTasks
              : {},
          billing:
            saved.sweepFlags?.billing && typeof saved.sweepFlags.billing === 'object'
              ? saved.sweepFlags.billing
              : {},
          pausedWorkflows:
            saved.sweepFlags?.pausedWorkflows && typeof saved.sweepFlags.pausedWorkflows === 'object'
              ? saved.sweepFlags.pausedWorkflows
              : {},
        },
      };
    }
    pruneDedupeKeys();
    hydrated = true;
  } catch (err) {
    console.warn('[NotificationStore] Hydration warning:', err instanceof Error ? err.message : err);
    hydrated = true;
  }
}

async function persistNow(): Promise<void> {
  try {
    pruneDedupeKeys();
    const snapshot = structuredClone(state);
    if (snapshot.notifications.length > MAX_NOTIFICATIONS_STORED) {
      const unread = snapshot.notifications.filter((n) => !n.readAt && !n.dismissedAt);
      const rest = snapshot.notifications
        .filter((n) => n.readAt || n.dismissedAt)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      snapshot.notifications = [...unread, ...rest]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, MAX_NOTIFICATIONS_STORED);
    }
    if (snapshot.announcements.length > MAX_ANNOUNCEMENTS_STORED) {
      snapshot.announcements = snapshot.announcements
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, MAX_ANNOUNCEMENTS_STORED);
    }
    if (isPostgresConfigured()) {
      await saveAppMeta(META_NOTIFICATIONS_KEY, snapshot);
    } else {
      const file = getJsonFallbackPath();
      const dir = path.dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf-8');
      fs.renameSync(tmp, file);
    }
  } catch (err) {
    console.warn('[NotificationStore] Persist warning:', err instanceof Error ? err.message : err);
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

export async function flushNotificationStore(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
    await persistNow();
  }
  if (pendingWrite) await pendingWrite;
}

export function isNotificationMuted(prefs: NotificationPreferences, nowMs = Date.now()): boolean {
  if (prefs.muteIndefinite) return true;
  if (!prefs.mutedUntil) return false;
  const untilMs = Date.parse(prefs.mutedUntil);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

export function isCriticalNotification(input: {
  bypassPreferences?: boolean;
  priority?: NotificationPriority;
  eventType?: string;
}): boolean {
  if (input.bypassPreferences) return true;
  if (input.priority === 'urgent') return true;
  const ev = String(input.eventType || '');
  return /security|password|login|auth|suspended|breach|lockout/i.test(ev);
}

const MUTE_PRESET_DURATION_MS: Partial<Record<NotificationMutePreset, number>> = {
  '1h': 60 * 60_000,
  '8h': 8 * 60 * 60_000,
  '20h': 20 * 60 * 60_000,
};

export function getUserNotificationPreferences(tenantId: string, userId: string): NotificationPreferences {
  const key = prefsKey(tenantId, userId);
  const existing = state.preferences[key];
  const defaults = buildDefaultPreferences(tenantId, userId);
  if (!existing) return { ...defaults, mutedUntil: null, muteIndefinite: false };

  let mutedUntil: string | null = existing.mutedUntil || null;
  let muteIndefinite = Boolean(existing.muteIndefinite);
  if (!muteIndefinite && mutedUntil) {
    const untilMs = Date.parse(mutedUntil);
    if (!Number.isFinite(untilMs) || untilMs <= Date.now()) {
      mutedUntil = null;
      // Clean up expired mute timestamp on server lazily so all devices see it cleared
      state.preferences[key] = {
        ...defaults,
        ...existing,
        mutedUntil: null,
        muteIndefinite: false,
        updatedAt: new Date().toISOString(),
      };
      schedulePersist();
    }
  }
  if (muteIndefinite) {
    mutedUntil = null;
  }

  return {
    ...defaults,
    ...existing,
    mutedUntil,
    muteIndefinite,
    categories: {
      business: { ...defaults.categories.business, ...(existing.categories?.business || {}) },
      team: { ...defaults.categories.team, ...(existing.categories?.team || {}) },
      system: { ...defaults.categories.system, ...(existing.categories?.system || {}) },
      billing: { ...defaults.categories.billing, ...(existing.categories?.billing || {}) },
      updates: { ...defaults.categories.updates, ...(existing.categories?.updates || {}) },
    },
  };
}

export function saveUserNotificationPreferences(
  tenantId: string,
  userId: string,
  patch: Partial<Omit<NotificationPreferences, 'tenantId' | 'userId' | 'updatedAt'>>
): NotificationPreferences {
  const current = getUserNotificationPreferences(tenantId, userId);
  const clampTime = (val: unknown, fallback: string): string =>
    typeof val === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(val) ? val : fallback;

  let nextMuteIndefinite = current.muteIndefinite ?? false;
  let nextMutedUntil: string | null = current.mutedUntil ?? null;
  if (typeof patch.muteIndefinite === 'boolean') {
    nextMuteIndefinite = patch.muteIndefinite;
    if (nextMuteIndefinite) nextMutedUntil = null;
  }
  if (patch.mutedUntil !== undefined) {
    if (patch.mutedUntil === null || patch.mutedUntil === '') {
      nextMutedUntil = null;
    } else if (typeof patch.mutedUntil === 'string') {
      const parsed = Date.parse(patch.mutedUntil);
      if (Number.isFinite(parsed) && parsed > Date.now()) {
        nextMutedUntil = new Date(parsed).toISOString();
        if (patch.muteIndefinite === undefined) {
          nextMuteIndefinite = false;
        }
      } else {
        nextMutedUntil = null;
      }
    }
  }
  if (nextMuteIndefinite) {
    nextMutedUntil = null;
  }

  const next: NotificationPreferences = {
    ...current,
    ...(typeof patch.inAppEnabled === 'boolean' ? { inAppEnabled: patch.inAppEnabled } : {}),
    ...(typeof patch.emailEnabled === 'boolean' ? { emailEnabled: patch.emailEnabled } : {}),
    ...(typeof patch.soundEnabled === 'boolean' ? { soundEnabled: patch.soundEnabled } : {}),
    ...(typeof patch.quietHoursEnabled === 'boolean' ? { quietHoursEnabled: patch.quietHoursEnabled } : {}),
    quietHoursStart: clampTime(patch.quietHoursStart, current.quietHoursStart),
    quietHoursEnd: clampTime(patch.quietHoursEnd, current.quietHoursEnd),
    mutedUntil: nextMutedUntil,
    muteIndefinite: nextMuteIndefinite,
    categories: {
      business: { ...current.categories.business, ...(patch.categories?.business || {}) },
      team: { ...current.categories.team, ...(patch.categories?.team || {}) },
      system: { ...current.categories.system, ...(patch.categories?.system || {}) },
      billing: { ...current.categories.billing, ...(patch.categories?.billing || {}) },
      updates: { ...current.categories.updates, ...(patch.categories?.updates || {}) },
    },
    updatedAt: new Date().toISOString(),
  };
  state.preferences[prefsKey(tenantId, userId)] = next;
  schedulePersist();

  publishRealtimeEvent({
    tenantId,
    type: 'notification.updated',
    payload: {
      userId,
      unreadCount: getUnreadCount(tenantId, userId),
      muteChanged: true,
      muted: isNotificationMuted(next),
      mutedUntil: next.mutedUntil,
      muteIndefinite: next.muteIndefinite,
    },
  });

  return next;
}

export function setUserNotificationMute(
  tenantId: string,
  userId: string,
  preset: NotificationMutePreset
): NotificationPreferences {
  if (preset === 'off') {
    return saveUserNotificationPreferences(tenantId, userId, {
      muteIndefinite: false,
      mutedUntil: null,
    });
  }
  if (preset === 'indefinite') {
    return saveUserNotificationPreferences(tenantId, userId, {
      muteIndefinite: true,
      mutedUntil: null,
    });
  }
  const durationMs = MUTE_PRESET_DURATION_MS[preset] ?? 60 * 60_000;
  return saveUserNotificationPreferences(tenantId, userId, {
    muteIndefinite: false,
    mutedUntil: new Date(Date.now() + durationMs).toISOString(),
  });
}

export function isWithinQuietHours(prefs: NotificationPreferences, now = new Date()): boolean {
  if (!prefs.quietHoursEnabled) return false;
  const [sh, sm] = prefs.quietHoursStart.split(':').map(Number);
  const [eh, em] = prefs.quietHoursEnd.split(':').map(Number);
  if (![sh, sm, eh, em].every(Number.isFinite)) return false;
  const currentMin = now.getHours() * 60 + now.getMinutes();
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  if (startMin === endMin) return false;
  if (startMin < endMin) return currentMin >= startMin && currentMin < endMin;
  return currentMin >= startMin || currentMin < endMin;
}

function allowRateForUser(tenantId: string, userId: string, priority: NotificationPriority): boolean {
  if (priority === 'urgent' || priority === 'high') return true;
  const key = `${tenantId}:${userId}`;
  const now = Date.now();
  const recent = (rateBuckets.get(key) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (recent.length >= MAX_NOTIFICATIONS_PER_USER_PER_MIN) return false;
  recent.push(now);
  rateBuckets.set(key, recent);
  return true;
}

export function resolveActionPageForEntity(entityType?: NotificationEntityType): string | undefined {
  switch (entityType) {
    case 'conversation':
      return 'inbox';
    case 'contact':
      return 'contacts';
    case 'opportunity':
    case 'quote':
    case 'invoice':
    case 'payment':
      return 'opportunities';
    case 'appointment':
      return 'calendar';
    case 'task':
      return 'team';
    case 'social_post':
    case 'social_account':
      return 'social';
    case 'workflow':
      return 'automation';
    case 'subscription':
      return 'settings';
    case 'settings':
      return 'settings';
    default:
      return undefined;
  }
}

function sanitizeSafeActionUrl(url?: string): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('/')) return trimmed.slice(0, 500);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString().slice(0, 500);
  } catch {
    return undefined;
  }
  return undefined;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function maybeSendNotificationEmail(
  recipientEmail: string | undefined,
  notification: UnifiedNotification,
  prefs: NotificationPreferences
): Promise<void> {
  if (!recipientEmail) return;
  if (!prefs.emailEnabled) return;
  if (!prefs.categories[notification.category]?.email) return;
  const critical = isCriticalNotification({
    priority: notification.priority,
    eventType: notification.eventType,
  });
  if (!critical && (isWithinQuietHours(prefs) || isNotificationMuted(prefs))) return;
  if (!getEmailProviderStatus().configured) return;

  try {
    await sendAuthEmail({
      to: recipientEmail,
      subject: `[MARKA] ${notification.title}`,
      text: `${notification.title}\n\n${notification.message}\n`,
      html: `
        <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e5e7eb;border-radius:12px;">
          <div style="font-size:12px;font-weight:700;letter-spacing:0.06em;color:#e11d48;text-transform:uppercase;margin-bottom:8px;">
            MARKA CRM · ${escapeHtml(notification.category)}
          </div>
          <h2 style="margin:0 0 10px;font-size:18px;color:#111827;">${escapeHtml(notification.title)}</h2>
          <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#374151;">${escapeHtml(notification.message)}</p>
          <p style="margin:0;font-size:11px;color:#6b7280;">You received this because email notifications are enabled in your MARKA Notification Center preferences.</p>
        </div>
      `,
    });
  } catch {
    // Email delivery is strictly best-effort and must never break CRM actions
  }
}

export interface CreateNotificationInput {
  tenantId: string;
  userId: string;
  eventType: string;
  sourceModule: NotificationSourceModule;
  category: NotificationCategory;
  priority?: NotificationPriority;
  important?: boolean;
  title: string;
  message: string;
  entityType?: NotificationEntityType;
  entityId?: string;
  actionPage?: string;
  actionUrl?: string;
  actorName?: string;
  dedupeKey?: string;
  dedupeTtlMs?: number;
  isAnnouncement?: boolean;
  announcementId?: string;
  announcementScope?: 'tenant' | 'platform';
  recipientEmail?: string;
  bypassPreferences?: boolean;
  store?: AppStoreData;
}

export function createNotification(input: CreateNotificationInput): UnifiedNotification | null {
  if (!input.tenantId || !input.userId) return null;
  const nowMs = Date.now();
  const priority: NotificationPriority = input.priority || 'normal';

  if (input.dedupeKey) {
    const dk = `${input.tenantId}:${input.userId}:${input.dedupeKey}`;
    const exp = state.dedupeKeys[dk];
    if (exp && exp > nowMs) return null;
    state.dedupeKeys[dk] = nowMs + (input.dedupeTtlMs ?? DEFAULT_DEDUPE_TTL_MS);
  }

  const prefs = getUserNotificationPreferences(input.tenantId, input.userId);
  const categoryAllowed = prefs.categories[input.category]?.inApp !== false;
  const allowInApp =
    input.bypassPreferences ||
    input.isAnnouncement ||
    priority === 'urgent' ||
    (prefs.inAppEnabled && categoryAllowed);

  if (!allowInApp) {
    // Still honor email if opted in
    const emailTarget = input.recipientEmail || resolveEmailFromStore(input.store, input.tenantId, input.userId);
    if (emailTarget) {
      void maybeSendNotificationEmail(
        emailTarget,
        {
          id: `ntf_email_${crypto.randomBytes(4).toString('hex')}`,
          tenantId: input.tenantId,
          userId: input.userId,
          eventType: input.eventType,
          sourceModule: input.sourceModule,
          category: input.category,
          priority,
          important: Boolean(input.important),
          title: input.title,
          message: input.message,
          createdAt: new Date(nowMs).toISOString(),
        },
        prefs
      );
    }
    return null;
  }

  if (!input.isAnnouncement && !allowRateForUser(input.tenantId, input.userId, priority)) {
    return null;
  }

  const record: UnifiedNotification = {
    id: `ntf_${nowMs}_${crypto.randomBytes(4).toString('hex')}`,
    tenantId: input.tenantId,
    userId: input.userId,
    eventType: input.eventType,
    sourceModule: input.sourceModule,
    category: input.category,
    priority,
    important: Boolean(input.important || priority === 'high' || priority === 'urgent' || input.isAnnouncement),
    title: input.title.trim().slice(0, 180),
    message: input.message.trim().slice(0, 1000),
    entityType: input.entityType,
    entityId: input.entityId,
    actionPage: input.actionPage || resolveActionPageForEntity(input.entityType),
    actionUrl: sanitizeSafeActionUrl(input.actionUrl),
    actorName: input.actorName,
    dedupeKey: input.dedupeKey,
    isAnnouncement: input.isAnnouncement,
    announcementId: input.announcementId,
    announcementScope: input.announcementScope,
    createdAt: new Date(nowMs).toISOString(),
  };

  state.notifications.unshift(record);
  schedulePersist();

  const muted = isNotificationMuted(prefs, nowMs);
  const quiet = isWithinQuietHours(prefs);
  const critical = isCriticalNotification({
    bypassPreferences: input.bypassPreferences,
    priority,
    eventType: input.eventType,
  });
  const suppressDisruptive = (muted || quiet) && !critical;

  // Real-time push via existing tenant-scoped SSE/polling hub.
  // Notifications are ALWAYS saved and unreadCount ALWAYS updated even when muted.
  publishRealtimeEvent({
    tenantId: record.tenantId,
    type: 'notification.created',
    payload: {
      id: record.id,
      userId: record.userId,
      category: record.category,
      priority: record.priority,
      title: record.title,
      unreadCount: getUnreadCount(record.tenantId, record.userId),
      createdAt: record.createdAt,
      muted: muted && !critical,
      suppressPopup: suppressDisruptive,
      critical,
      sound: critical ? prefs.soundEnabled : prefs.soundEnabled && !muted && !quiet,
    },
  });

  const emailTarget = input.recipientEmail || resolveEmailFromStore(input.store, input.tenantId, input.userId);
  if (emailTarget) {
    void maybeSendNotificationEmail(emailTarget, record, prefs);
  }

  return record;
}

function resolveEmailFromStore(store: AppStoreData | undefined, tenantId: string, userId: string): string | undefined {
  if (!store) return undefined;
  const authMatch = store.authUsers?.find((u) => u.id === userId);
  if (authMatch?.email) return authMatch.email;
  const teamMatch = store.users?.find((u) => u.tenantId === tenantId && u.id === userId);
  return teamMatch?.email;
}

/**
 * Bridge legacy TeamNotification records into the Unified Notification Center
 * so @mentions, task assignments, overdue tasks, and appointment notices are unified.
 */
export function bridgeLegacyTeamNotification(ntf: TeamNotification): void {
  const category: NotificationCategory =
    ntf.type === 'payment_received' || ntf.type === 'invoice_overdue'
      ? 'billing'
      : ntf.type.startsWith('task_') || ntf.type === 'mention'
        ? 'team'
        : 'business';
  const sourceModule: NotificationSourceModule =
    ntf.type === 'booking_assigned'
      ? 'calendar'
      : ntf.type === 'opportunity_won' || ntf.type === 'payment_received' || ntf.type === 'invoice_overdue'
        ? 'sales'
        : 'team';
  const priority: NotificationPriority =
    ntf.type === 'task_overdue' || ntf.type === 'opportunity_won' || ntf.type === 'invoice_overdue'
      ? 'high'
      : 'normal';
  createNotification({
    tenantId: ntf.tenantId,
    userId: ntf.userId,
    eventType: `team.${ntf.type}`,
    sourceModule,
    category,
    priority,
    title: ntf.title,
    message: ntf.message,
    entityType: (ntf.entityType as NotificationEntityType | undefined) || undefined,
    entityId: ntf.entityId,
    dedupeKey: `legacy:${ntf.id}`,
    dedupeTtlMs: 24 * 60 * 60_000,
  });
}

function computeCounts(userItems: UnifiedNotification[]): NotificationCounts {
  const counts: NotificationCounts = {
    all: userItems.length,
    unread: 0,
    read: 0,
    important: 0,
    business: 0,
    team: 0,
    system: 0,
    billing: 0,
    updates: 0,
  };
  for (const n of userItems) {
    if (n.readAt) counts.read += 1;
    else counts.unread += 1;
    if (n.important) counts.important += 1;
    if (n.category in counts) counts[n.category] += 1;
  }
  return counts;
}

export function getUnreadCount(tenantId: string, userId: string): number {
  let count = 0;
  for (const n of state.notifications) {
    if (n.tenantId === tenantId && n.userId === userId && !n.dismissedAt && !n.readAt) {
      count += 1;
    }
  }
  return count;
}

export function listNotifications(
  tenantId: string,
  userId: string,
  opts: {
    filter?: NotificationFilterKey;
    search?: string;
    page?: number;
    pageSize?: number;
  } = {}
): NotificationListResponse {
  const active = state.notifications
    .filter((n) => n.tenantId === tenantId && n.userId === userId && !n.dismissedAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const counts = computeCounts(active);
  const filter: NotificationFilterKey = opts.filter || 'all';
  const search = (opts.search || '').trim().toLowerCase();

  let filtered = active;
  if (filter === 'unread') filtered = filtered.filter((n) => !n.readAt);
  else if (filter === 'read') filtered = filtered.filter((n) => Boolean(n.readAt));
  else if (filter === 'important') filtered = filtered.filter((n) => n.important);
  else if (filter !== 'all') filtered = filtered.filter((n) => n.category === filter);

  if (search) {
    filtered = filtered.filter(
      (n) =>
        n.title.toLowerCase().includes(search) ||
        n.message.toLowerCase().includes(search) ||
        n.eventType.toLowerCase().includes(search) ||
        n.sourceModule.toLowerCase().includes(search) ||
        (n.actorName || '').toLowerCase().includes(search)
    );
  }

  const pageSize = Math.min(100, Math.max(1, Number(opts.pageSize) || 20));
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, Number(opts.page) || 1));
  const start = (page - 1) * pageSize;

  return {
    items: filtered.slice(start, start + pageSize),
    total,
    page,
    pageSize,
    totalPages,
    unreadCount: counts.unread,
    counts,
  };
}

export function setNotificationReadState(
  tenantId: string,
  userId: string,
  notificationId: string,
  read = true
): UnifiedNotification | null {
  const n = state.notifications.find(
    (x) => x.tenantId === tenantId && x.userId === userId && x.id === notificationId && !x.dismissedAt
  );
  if (!n) return null;
  n.readAt = read ? n.readAt || new Date().toISOString() : undefined;
  schedulePersist();
  publishRealtimeEvent({
    tenantId,
    type: 'notification.updated',
    payload: {
      userId,
      id: n.id,
      read,
      unreadCount: getUnreadCount(tenantId, userId),
    },
  });
  return n;
}

export function markAllUnifiedNotificationsRead(
  tenantId: string,
  userId: string,
  filter?: NotificationFilterKey
): number {
  const now = new Date().toISOString();
  let count = 0;
  for (const n of state.notifications) {
    if (n.tenantId !== tenantId || n.userId !== userId || n.dismissedAt || n.readAt) continue;
    if (filter && filter !== 'all' && filter !== 'unread' && filter !== 'read') {
      if (filter === 'important' && !n.important) continue;
      if (filter !== 'important' && n.category !== filter) continue;
    }
    n.readAt = now;
    count += 1;
  }
  if (count > 0) {
    schedulePersist();
    publishRealtimeEvent({
      tenantId,
      type: 'notification.updated',
      payload: {
        userId,
        markAll: true,
        unreadCount: getUnreadCount(tenantId, userId),
      },
    });
  }
  return count;
}

export function dismissNotification(tenantId: string, userId: string, notificationId: string): boolean {
  const n = state.notifications.find(
    (x) => x.tenantId === tenantId && x.userId === userId && x.id === notificationId && !x.dismissedAt
  );
  if (!n) return false;
  n.dismissedAt = new Date().toISOString();
  schedulePersist();
  publishRealtimeEvent({
    tenantId,
    type: 'notification.updated',
    payload: {
      userId,
      id: n.id,
      dismissed: true,
      unreadCount: getUnreadCount(tenantId, userId),
    },
  });
  return true;
}

// ==================== ANNOUNCEMENTS ====================

export function saveAnnouncement(ann: NotificationAnnouncement): NotificationAnnouncement {
  const idx = state.announcements.findIndex((a) => a.id === ann.id);
  if (idx >= 0) state.announcements[idx] = ann;
  else state.announcements.unshift(ann);
  schedulePersist();
  return ann;
}

export function listTenantAnnouncements(tenantId: string): NotificationAnnouncement[] {
  return state.announcements
    .filter((a) => a.scope === 'tenant' && a.tenantId === tenantId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 100);
}

export function listPlatformAnnouncements(): NotificationAnnouncement[] {
  return state.announcements
    .filter((a) => a.scope === 'platform')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 100);
}

export function listDueScheduledAnnouncements(nowIso = new Date().toISOString()): NotificationAnnouncement[] {
  return state.announcements.filter(
    (a) => a.status === 'scheduled' && a.scheduledFor && a.scheduledFor <= nowIso
  );
}

export function cancelAnnouncement(
  id: string,
  scope: 'tenant' | 'platform',
  tenantId?: string
): NotificationAnnouncement | null {
  const ann = state.announcements.find(
    (a) => a.id === id && a.scope === scope && (scope === 'platform' || a.tenantId === tenantId)
  );
  if (!ann || ann.status !== 'scheduled') return null;
  ann.status = 'cancelled';
  schedulePersist();
  return ann;
}

// ==================== SWEEP DEDUPE FLAGS ====================

export function isSweepFlagSet(
  bucket: keyof PersistedNotificationState['sweepFlags'],
  key: string,
  value: string
): boolean {
  return state.sweepFlags[bucket][key] === value;
}

export function setSweepFlag(
  bucket: keyof PersistedNotificationState['sweepFlags'],
  key: string,
  value: string
): void {
  state.sweepFlags[bucket][key] = value;
  schedulePersist();
}

export function resetNotificationStoreForTests(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  state = structuredClone(DEFAULT_STATE);
  hydrated = true;
  rateBuckets.clear();
}

