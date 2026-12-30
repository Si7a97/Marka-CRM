import {
  claimDueSyncJobs,
  deactivateWebhookChannel,
  enqueueSyncJob,
  findGoogleContactLinkByResource,
  getAppointment,
  getCalendar,
  getSyncState,
  getWebhookChannelById,
  listActiveGoogleConnections,
  listActiveSyncedCalendars,
  listExpiringWebhookChannels,
  listWebhookChannels,
  recordCalendarLog,
  saveAppointment,
  saveCalendar,
  saveGoogleContactLink,
  saveSyncJob,
  upsertGoogleConnection,
  upsertSyncState,
  type GoogleSyncJob,
} from './calendarStore.ts';
import {
  createGoogleCalendarWatchChannel,
  deleteGoogleCalendarEvent,
  getGmailProfile,
  isGoogleQuotaOrTransientError,
  listGmailHistory,
  listGoogleContactsApi,
  pushAppointmentToGoogleCalendar,
  resolveTenantGoogleAccessToken,
  stopGoogleCalendarWatchChannel,
  syncGoogleCalendarIncremental,
} from './googleWorkspaceService.ts';
import { publishRealtimeEvent } from '../realtime.ts';

/**
 * Durable Google Workspace background synchronization worker.
 *
 * Uses the persisted `syncJobs` queue inside `calendarStore.ts` (`app_meta`) to:
 * - Push MARKA appointment creates/updates/reschedules to Google Calendar with retries
 * - Delete/cancel linked Google Calendar events durably
 * - Pull incremental Google Calendar changes (both webhook-triggered & periodic fallback)
 * - Renew expiring Google Calendar webhook watch channels automatically
 * - Perform incremental background Google Contacts & Gmail history sync
 *
 * All jobs survive server restarts, are deduplicated on enqueue, leased via `claimDueSyncJobs`
 * to avoid duplicate execution, and retried with exponential backoff + quota awareness.
 */

export type CalendarWorkerEventEmitter = (
  tenantId: string,
  eventName: string,
  payload: Record<string, unknown>,
  idempotencyKey?: string
) => void;

export interface CalendarSyncWorkerDeps {
  isStoreReady: () => boolean;
  onEvent?: CalendarWorkerEventEmitter;
  fetchFn?: typeof fetch;
  webhookBaseUrl?: () => string;
  jobPollIntervalMs?: number;
  fallbackPullIntervalMs?: number;
  contactsSyncIntervalMs?: number;
  gmailHistoryIntervalMs?: number;
  watchRenewIntervalMs?: number;
}

const DEFAULT_MAX_ATTEMPTS = 6;
const DEFAULT_JOB_POLL_MS = 15_000; // 15s
const DEFAULT_FALLBACK_PULL_MS = 10 * 60_000; // 10m
const DEFAULT_CONTACTS_SYNC_MS = 30 * 60_000; // 30m
const DEFAULT_GMAIL_HISTORY_MS = 10 * 60_000; // 10m
const DEFAULT_WATCH_RENEW_MS = 60 * 60_000; // 1h

function computeBackoffMs(attempts: number, isQuota: boolean): number {
  const base = isQuota ? 120_000 : 30_000;
  const max = 60 * 60_000; // 1 hour cap
  const exp = Math.min(max, base * Math.pow(2, Math.max(0, attempts - 1)));
  const jitter = Math.floor(Math.random() * Math.min(15_000, exp * 0.2));
  return exp + jitter;
}

export function enqueuePushAppointmentJob(
  tenantId: string,
  appointmentId: string,
  payload: { createMeetLink?: boolean } = {},
  delayMs = 0
): GoogleSyncJob {
  return enqueueSyncJob({
    tenantId,
    type: 'push_appointment',
    entityId: appointmentId,
    payload,
    maxAttempts: DEFAULT_MAX_ATTEMPTS,
    nextRunAt: new Date(Date.now() + delayMs).toISOString(),
  });
}

export function enqueueDeleteGoogleEventJob(
  tenantId: string,
  appointmentId: string,
  googleCalendarId: string,
  externalEventId: string,
  delayMs = 0
): GoogleSyncJob {
  return enqueueSyncJob({
    tenantId,
    type: 'delete_google_event',
    entityId: appointmentId,
    payload: { googleCalendarId, externalEventId },
    maxAttempts: DEFAULT_MAX_ATTEMPTS,
    nextRunAt: new Date(Date.now() + delayMs).toISOString(),
  });
}

export function enqueuePullCalendarJob(
  tenantId: string,
  calendarId: string,
  fullResync = false,
  delayMs = 0
): GoogleSyncJob {
  return enqueueSyncJob({
    tenantId,
    type: 'pull_calendar',
    entityId: calendarId,
    payload: { fullResync },
    maxAttempts: DEFAULT_MAX_ATTEMPTS,
    nextRunAt: new Date(Date.now() + delayMs).toISOString(),
  });
}

export function enqueueRenewWatchJob(
  tenantId: string,
  channelId: string,
  calendarId: string,
  delayMs = 0
): GoogleSyncJob {
  return enqueueSyncJob({
    tenantId,
    type: 'renew_watch',
    entityId: channelId,
    payload: { calendarId },
    maxAttempts: 4,
    nextRunAt: new Date(Date.now() + delayMs).toISOString(),
  });
}

export function enqueueSyncContactsJob(
  tenantId: string,
  fullResync = false,
  delayMs = 0
): GoogleSyncJob {
  return enqueueSyncJob({
    tenantId,
    type: 'sync_contacts',
    entityId: 'default',
    payload: { fullResync },
    maxAttempts: 4,
    nextRunAt: new Date(Date.now() + delayMs).toISOString(),
  });
}

let inFlightSweep = false;

export async function processDueGoogleSyncJobs(opts: {
  fetchImpl?: typeof fetch;
  onEvent?: CalendarWorkerEventEmitter;
  webhookBaseUrl?: () => string;
  maxJobs?: number;
} = {}): Promise<{ processed: number; succeeded: number; retried: number; failed: number }> {
  if (inFlightSweep) {
    return { processed: 0, succeeded: 0, retried: 0, failed: 0 };
  }
  inFlightSweep = true;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const onEvent = opts.onEvent;
  const stats = { processed: 0, succeeded: 0, retried: 0, failed: 0 };

  try {
    const claimed = claimDueSyncJobs(opts.maxJobs ?? 10);
    for (const job of claimed) {
      stats.processed += 1;
      try {
        await executeSingleJob(job, { fetchImpl, onEvent, webhookBaseUrl: opts.webhookBaseUrl });
        job.status = 'done';
        job.lastError = undefined;
        saveSyncJob(job);
        stats.succeeded += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Google sync job failed.';
        const cls = isGoogleQuotaOrTransientError(err);
        const skipReauth = Boolean((err as Error & { _skipReauth?: boolean })?._skipReauth);
        job.lastError = msg;

        if (cls.isAuth && !skipReauth) {
          job.status = 'failed';
          upsertGoogleConnection(job.tenantId, {
            status: 'needs_reauth',
            lastError: msg,
          });
          stats.failed += 1;
        } else if (!skipReauth && cls.retryable && job.attempts < job.maxAttempts) {
          job.status = 'pending';
          job.nextRunAt = new Date(Date.now() + computeBackoffMs(job.attempts, cls.isQuota)).toISOString();
          stats.retried += 1;
        } else {
          job.status = 'failed';
          stats.failed += 1;
        }
        saveSyncJob(job);

        recordCalendarLog({
          tenantId: job.tenantId,
          category: job.type === 'sync_contacts' ? 'contacts' : job.type === 'renew_watch' ? 'webhook' : 'calendar_sync',
          status: 'error',
          message: `Sync job (${job.type}) attempt ${job.attempts}/${job.maxAttempts}: ${msg}`,
          entityId: job.entityId,
        });
      }
    }
    return stats;
  } finally {
    inFlightSweep = false;
  }
}

async function executeSingleJob(
  job: GoogleSyncJob,
  ctx: {
    fetchImpl: typeof fetch;
    onEvent?: CalendarWorkerEventEmitter;
    webhookBaseUrl?: () => string;
  }
): Promise<void> {
  const { fetchImpl, onEvent, webhookBaseUrl } = ctx;
  const tok = await resolveTenantGoogleAccessToken(job.tenantId, undefined, fetchImpl);
  if (!tok.token) {
    // Throw a non-retryable-auth deferral when offline OAuth is not available yet; keep pending briefly?
    // If no offline token is configured, fail only after marking error on appointment so user sees status.
    const msg = tok.error || 'Offline Google authorization is required for background sync.';
    if (job.type === 'push_appointment') {
      const apt = getAppointment(job.tenantId, job.entityId);
      if (apt) {
        apt.syncStatus = 'pending';
        apt.syncError = msg;
        saveAppointment(apt);
      }
    }
    const err = new Error(msg);
    (err as Error & { _skipReauth?: boolean })._skipReauth = true;
    throw err;
  }

  if (job.type === 'push_appointment') {
    const apt = getAppointment(job.tenantId, job.entityId);
    if (!apt) return;
    const cal = getCalendar(job.tenantId, apt.calendarId);
    if (!cal?.syncEnabled || !cal.googleCalendarId) return;

    if (apt.status === 'cancelled' && apt.externalGoogleEventId) {
      await deleteGoogleCalendarEvent({
        googleCalendarId: apt.externalGoogleCalendarId || cal.googleCalendarId,
        externalEventId: apt.externalGoogleEventId,
        accessToken: tok.token,
        fetchImpl,
      });
      apt.syncStatus = 'synced';
      apt.syncError = undefined;
      apt.lastSyncedAt = new Date().toISOString();
      saveAppointment(apt);
      return;
    }

    if (apt.status === 'cancelled') {
      apt.syncStatus = 'synced';
      apt.syncError = undefined;
      saveAppointment(apt);
      return;
    }

    const pushed = await pushAppointmentToGoogleCalendar({
      tenantId: job.tenantId,
      appointment: apt,
      googleCalendarId: cal.googleCalendarId,
      accessToken: tok.token,
      createMeetLink: Boolean(job.payload?.createMeetLink),
      fetchImpl,
    });
    apt.externalGoogleEventId = pushed.externalEventId;
    apt.externalGoogleCalendarId = cal.googleCalendarId;
    apt.externalGoogleEtag = pushed.etag;
    if (pushed.meetLink) apt.meetLink = pushed.meetLink;
    apt.syncStatus = 'synced';
    apt.syncError = undefined;
    apt.lastSyncedAt = new Date().toISOString();
    saveAppointment(apt);
    publishRealtimeEvent({ tenantId: job.tenantId, type: 'resync', payload: { resource: 'calendar' } });
    return;
  }

  if (job.type === 'delete_google_event') {
    const googleCalendarId = String(job.payload?.googleCalendarId || '');
    const externalEventId = String(job.payload?.externalEventId || '');
    if (!googleCalendarId || !externalEventId) return;
    await deleteGoogleCalendarEvent({
      googleCalendarId,
      externalEventId,
      accessToken: tok.token,
      fetchImpl,
    });
    const apt = getAppointment(job.tenantId, job.entityId);
    if (apt) {
      apt.syncStatus = 'synced';
      apt.syncError = undefined;
      apt.lastSyncedAt = new Date().toISOString();
      saveAppointment(apt);
    }
    publishRealtimeEvent({ tenantId: job.tenantId, type: 'resync', payload: { resource: 'calendar' } });
    return;
  }

  if (job.type === 'pull_calendar') {
    const cal = getCalendar(job.tenantId, job.entityId);
    if (!cal?.syncEnabled || !cal.googleCalendarId) return;
    if (cal.syncDirection !== 'read_only' && cal.syncDirection !== 'bidirectional') return;
    const pulled = await syncGoogleCalendarIncremental({
      tenantId: job.tenantId,
      calendarId: cal.id,
      googleCalendarId: cal.googleCalendarId,
      accessToken: tok.token,
      fullResync: Boolean(job.payload?.fullResync),
      fetchImpl,
      onAppointmentEvent: (evt, payload, idemKey) => onEvent?.(job.tenantId, evt, payload, idemKey),
    });
    cal.lastSyncAt = new Date().toISOString();
    cal.lastSyncStatus = pulled.conflictsCount > 0 ? 'conflict' : 'ok';
    cal.lastSyncError = undefined;
    saveCalendar(cal);
    upsertGoogleConnection(job.tenantId, { lastSyncAt: cal.lastSyncAt, lastError: undefined });
    publishRealtimeEvent({ tenantId: job.tenantId, type: 'resync', payload: { resource: 'calendar' } });
    return;
  }

  if (job.type === 'renew_watch') {
    const oldChannel = getWebhookChannelById(job.entityId);
    const calId = String(job.payload?.calendarId || oldChannel?.calendarId || '');
    const cal = calId ? getCalendar(job.tenantId, calId) : null;
    if (!cal?.syncEnabled || !cal.googleCalendarId) {
      if (oldChannel) deactivateWebhookChannel(oldChannel.id);
      return;
    }
    const base = (webhookBaseUrl?.() || process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
    const address = oldChannel?.address || (base ? `${base}/api/v1/webhooks/google/calendar` : '');
    if (!address.startsWith('https://')) {
      throw new Error('Cannot renew Google Calendar webhook channel without an HTTPS public URL.');
    }
    await createGoogleCalendarWatchChannel({
      tenantId: job.tenantId,
      calendarId: cal.id,
      googleCalendarId: cal.googleCalendarId,
      webhookAddress: address,
      accessToken: tok.token,
      fetchImpl,
    });
    if (oldChannel) {
      if (oldChannel.resourceId) {
        await stopGoogleCalendarWatchChannel({
          channelId: oldChannel.id,
          resourceId: oldChannel.resourceId,
          accessToken: tok.token,
          fetchImpl,
        });
      }
      deactivateWebhookChannel(oldChannel.id);
    }
    recordCalendarLog({
      tenantId: job.tenantId,
      category: 'webhook',
      status: 'ok',
      message: `Renewed Google Calendar webhook watch channel for "${cal.name}".`,
      entityId: cal.id,
    });
    return;
  }

  if (job.type === 'sync_contacts') {
    const syncState = getSyncState(job.tenantId, 'google_contacts', 'default');
    let apiRes = await listGoogleContactsApi({
      accessToken: tok.token,
      syncToken: !job.payload?.fullResync ? syncState?.syncToken : undefined,
      fetchImpl,
    });
    if (apiRes.resetRequired) {
      apiRes = await listGoogleContactsApi({ accessToken: tok.token, fetchImpl });
    }
    let deletedCount = 0;
    for (const person of apiRes.contacts) {
      if (person.deleted) {
        const existing = findGoogleContactLinkByResource(job.tenantId, person.resourceName);
        if (existing && existing.status !== 'remote_deleted') {
          saveGoogleContactLink({
            ...existing,
            status: 'remote_deleted',
            lastSyncedAt: new Date().toISOString(),
            lastDirection: 'sync',
          });
          deletedCount += 1;
        }
      }
    }
    if (apiRes.nextSyncToken) {
      upsertSyncState(job.tenantId, 'google_contacts', 'default', {
        syncToken: apiRes.nextSyncToken,
        lastSyncedAt: new Date().toISOString(),
        status: 'ok',
        errorCount: 0,
        lastError: undefined,
      });
    }
    recordCalendarLog({
      tenantId: job.tenantId,
      category: 'contacts',
      status: 'ok',
      message: `Background contacts sync checked ${apiRes.contacts.length} record(s), marked ${deletedCount} remote deletion(s).`,
    });
  }
}

export function sweepExpiringWebhookChannels(withinMs = 24 * 60 * 60_000): number {
  const expiring = listExpiringWebhookChannels(withinMs);
  for (const ch of expiring) {
    enqueueRenewWatchJob(ch.tenantId, ch.id, ch.calendarId);
  }
  return expiring.length;
}

export function sweepPeriodicFallbackCalendarPulls(intervalMs = DEFAULT_FALLBACK_PULL_MS): number {
  const now = Date.now();
  const calendars = listActiveSyncedCalendars();
  let queued = 0;
  for (const cal of calendars) {
    if (cal.syncDirection !== 'read_only' && cal.syncDirection !== 'bidirectional') continue;
    const activeChannels = listWebhookChannels(cal.tenantId).filter(
      (c) => c.calendarId === cal.id && c.active && Date.parse(c.expiration) > now
    );
    const lastSyncMs = cal.lastSyncAt ? Date.parse(cal.lastSyncAt) : 0;
    // Always pull if no active webhook exists, or safety reconcile every 30m even with webhooks
    const staleThreshold = activeChannels.length > 0 ? Math.max(intervalMs, 30 * 60_000) : intervalMs;
    if (now - lastSyncMs >= staleThreshold) {
      enqueuePullCalendarJob(cal.tenantId, cal.id, false);
      queued += 1;
    }
  }
  return queued;
}

export function sweepPeriodicContactsSync(intervalMs = DEFAULT_CONTACTS_SYNC_MS): number {
  const now = Date.now();
  let queued = 0;
  for (const conn of listActiveGoogleConnections()) {
    const state = getSyncState(conn.tenantId, 'google_contacts', 'default');
    const lastMs = state?.lastSyncedAt ? Date.parse(state.lastSyncedAt) : 0;
    if (now - lastMs >= intervalMs) {
      enqueueSyncContactsJob(conn.tenantId, false);
      queued += 1;
    }
  }
  return queued;
}

export async function sweepPeriodicGmailHistory(deps: {
  fetchImpl?: typeof fetch;
  intervalMs?: number;
} = {}): Promise<number> {
  const now = Date.now();
  const intervalMs = deps.intervalMs ?? DEFAULT_GMAIL_HISTORY_MS;
  const fetchImpl = deps.fetchImpl ?? fetch;
  let updated = 0;

  for (const conn of listActiveGoogleConnections()) {
    const state = getSyncState(conn.tenantId, 'gmail', 'me');
    const lastMs = state?.lastSyncedAt ? Date.parse(state.lastSyncedAt) : 0;
    if (now - lastMs < intervalMs) continue;
    try {
      const tok = await resolveTenantGoogleAccessToken(conn.tenantId, undefined, fetchImpl);
      if (!tok.token) continue;
      if (state?.historyId) {
        const hist = await listGmailHistory({
          accessToken: tok.token,
          startHistoryId: state.historyId,
          fetchImpl,
        });
        if (hist.resetRequired) {
          const prof = await getGmailProfile({ accessToken: tok.token, fetchImpl });
          upsertSyncState(conn.tenantId, 'gmail', 'me', {
            historyId: prof.historyId,
            lastSyncedAt: new Date().toISOString(),
            status: 'ok',
            errorCount: 0,
            lastError: undefined,
          });
        } else {
          upsertSyncState(conn.tenantId, 'gmail', 'me', {
            historyId: hist.historyId || state.historyId,
            lastSyncedAt: new Date().toISOString(),
            status: 'ok',
            errorCount: 0,
            lastError: undefined,
          });
          if (hist.messageIds.length > 0) {
            publishRealtimeEvent({ tenantId: conn.tenantId, type: 'resync', payload: { resource: 'gmail' } });
          }
        }
      } else {
        const prof = await getGmailProfile({ accessToken: tok.token, fetchImpl });
        upsertSyncState(conn.tenantId, 'gmail', 'me', {
          historyId: prof.historyId,
          lastSyncedAt: new Date().toISOString(),
          status: 'ok',
          errorCount: 0,
          lastError: undefined,
        });
      }
      updated += 1;
    } catch (err) {
      upsertSyncState(conn.tenantId, 'gmail', 'me', {
        status: 'error',
        errorCount: (state?.errorCount || 0) + 1,
        lastError: err instanceof Error ? err.message : 'Gmail history sync failed.',
      });
    }
  }
  return updated;
}

let activeWorkerStop: (() => void) | null = null;

/**
 * Starts the singleton durable Google Workspace sync worker loops.
 * Guards against duplicate intervals and returns a clean `stop()` handle for graceful shutdown.
 */
export function startCalendarSyncWorker(deps: CalendarSyncWorkerDeps): { stop: () => void } {
  if (activeWorkerStop) {
    return { stop: activeWorkerStop };
  }

  const jobTimer = setInterval(() => {
    if (!deps.isStoreReady()) return;
    void processDueGoogleSyncJobs({
      fetchImpl: deps.fetchFn,
      onEvent: deps.onEvent,
      webhookBaseUrl: deps.webhookBaseUrl,
      maxJobs: 15,
    }).catch((err) => {
      console.warn('[CalendarSyncWorker] Job sweep warning:', err instanceof Error ? err.message : err);
    });
  }, deps.jobPollIntervalMs ?? DEFAULT_JOB_POLL_MS);
  if (typeof jobTimer.unref === 'function') jobTimer.unref();

  const fallbackPullTimer = setInterval(() => {
    if (!deps.isStoreReady()) return;
    try {
      sweepPeriodicFallbackCalendarPulls(deps.fallbackPullIntervalMs ?? DEFAULT_FALLBACK_PULL_MS);
      sweepPeriodicContactsSync(deps.contactsSyncIntervalMs ?? DEFAULT_CONTACTS_SYNC_MS);
    } catch (err) {
      console.warn('[CalendarSyncWorker] Periodic sweep warning:', err instanceof Error ? err.message : err);
    }
  }, 5 * 60_000);
  if (typeof fallbackPullTimer.unref === 'function') fallbackPullTimer.unref();

  const gmailTimer = setInterval(() => {
    if (!deps.isStoreReady()) return;
    void sweepPeriodicGmailHistory({
      fetchImpl: deps.fetchFn,
      intervalMs: deps.gmailHistoryIntervalMs ?? DEFAULT_GMAIL_HISTORY_MS,
    }).catch((err) => {
      console.warn('[CalendarSyncWorker] Gmail history warning:', err instanceof Error ? err.message : err);
    });
  }, 5 * 60_000);
  if (typeof gmailTimer.unref === 'function') gmailTimer.unref();

  const watchRenewTimer = setInterval(() => {
    if (!deps.isStoreReady()) return;
    try {
      sweepExpiringWebhookChannels(24 * 60 * 60_000);
    } catch (err) {
      console.warn('[CalendarSyncWorker] Watch renewal sweep warning:', err instanceof Error ? err.message : err);
    }
  }, deps.watchRenewIntervalMs ?? DEFAULT_WATCH_RENEW_MS);
  if (typeof watchRenewTimer.unref === 'function') watchRenewTimer.unref();

  const stop = () => {
    clearInterval(jobTimer);
    clearInterval(fallbackPullTimer);
    clearInterval(gmailTimer);
    clearInterval(watchRenewTimer);
    activeWorkerStop = null;
  };
  activeWorkerStop = stop;
  return { stop };
}
