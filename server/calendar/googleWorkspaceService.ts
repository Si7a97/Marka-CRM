import crypto from 'node:crypto';
import type {
  Appointment,
  CalendarExternalEvent,
  GmailAttachmentInput,
  GmailAttachmentMeta,
  GmailMessageDetail,
  GmailThreadSummary,
  GoogleCalendarSummaryItem,
  GoogleContactEntry,
} from '../../src/types.ts';
import {
  clearExternalEventsForCalendar,
  decryptGoogleToken,
  deleteExternalEventByRemoteId,
  encryptGoogleToken,
  findAppointmentByGoogleEventId,
  findExternalEventByRemoteId,
  getEffectiveGoogleConnection,
  getGoogleConnection,
  getSyncState,
  getUserGoogleConnection,
  hashSecretToken,
  listAppointments,
  recordCalendarLog,
  saveAppointment,
  saveWebhookChannel,
  upsertExternalEvent,
  upsertGoogleConnection,
  upsertSyncState,
  upsertUserGoogleConnection,
} from './calendarStore.ts';

export class GoogleApiError extends Error {
  status: number;
  reason?: string;
  constructor(message: string, status: number, reason?: string) {
    super(message);
    this.name = 'GoogleApiError';
    this.status = status;
    this.reason = reason;
  }
}

export function isGoogleQuotaOrTransientError(err: unknown): { retryable: boolean; isQuota: boolean; isAuth: boolean } {
  const status = err instanceof GoogleApiError ? err.status : 0;
  const reason = err instanceof GoogleApiError ? String(err.reason || '').toLowerCase() : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : '';

  if (status === 401 || msg.includes('invalid credentials') || msg.includes('token expired')) {
    return { retryable: false, isQuota: false, isAuth: true };
  }
  const isQuota =
    status === 429 ||
    (status === 403 &&
      (reason.includes('ratelimit') ||
        reason.includes('quota') ||
        msg.includes('rate limit') ||
        msg.includes('quota')));
  if (isQuota) return { retryable: true, isQuota: true, isAuth: false };
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return { retryable: true, isQuota: false, isAuth: false };
  }
  if (status === 0 && (msg.includes('network') || msg.includes('fetch') || msg.includes('timeout') || msg.includes('econnreset'))) {
    return { retryable: true, isQuota: false, isAuth: false };
  }
  return { retryable: status === 0, isQuota: false, isAuth: false };
}

async function throwGoogleError(res: Response, fallback: string): Promise<never> {
  const body = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; errors?: Array<{ reason?: string }> };
  };
  const reason = body?.error?.errors?.[0]?.reason;
  throw new GoogleApiError(body?.error?.message || `${fallback} (${res.status}).`, res.status, reason);
}

/**
 * Real Google Workspace REST API adapter (Calendar v3, Gmail v1, People v1).
 *
 * Supports two authentication modes transparently:
 * 1. Offline server-side OAuth refresh token (when GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
 *    are configured and user authorized offline access — enables background bidirectional sync & webhooks).
 * 2. Per-request Firebase Google Workspace access token (`X-Google-Access-Token` header)
 *    for seamless interactive Calendar, Gmail, and Contacts operations without extra secrets.
 */

export const GOOGLE_REQUIRED_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/contacts',
  'https://www.googleapis.com/auth/drive',
  'openid',
  'email',
  'profile',
];

export function isOfflineGoogleOAuthConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() &&
      process.env.GOOGLE_CLIENT_SECRET?.trim() &&
      (process.env.GOOGLE_REDIRECT_URI?.trim() || process.env.PUBLIC_APP_URL?.trim())
  );
}

export function getGoogleOAuthRedirectUri(): string {
  if (process.env.GOOGLE_REDIRECT_URI?.trim()) {
    return process.env.GOOGLE_REDIRECT_URI.trim();
  }
  const base = (process.env.PUBLIC_APP_URL || '').replace(/\/+$/, '');
  return `${base}/api/v1/google/oauth/callback`;
}

export async function resolveTenantGoogleAccessToken(
  tenantId: string,
  headerAccessToken?: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ token: string | null; authMode: 'offline_oauth' | 'browser_session' | 'none'; error?: string }> {
  const conn = getGoogleConnection(tenantId);
  if (conn?.status === 'connected' && conn.refreshTokenEnc && isOfflineGoogleOAuthConfigured()) {
    const expiresAt = conn.tokenExpiresAt ? Date.parse(conn.tokenExpiresAt) : 0;
    if (conn.accessTokenEnc && expiresAt > Date.now() + 60_000) {
      return { token: decryptGoogleToken(conn.accessTokenEnc), authMode: 'offline_oauth' };
    }
    try {
      const refreshToken = decryptGoogleToken(conn.refreshTokenEnc);
      const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: process.env.GOOGLE_CLIENT_ID!.trim(),
          client_secret: process.env.GOOGLE_CLIENT_SECRET!.trim(),
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }).toString(),
      });
      if (!tokenRes.ok) {
        const body = await tokenRes.json().catch(() => ({}));
        const errText = body?.error_description || body?.error || `HTTP ${tokenRes.status}`;
        upsertGoogleConnection(tenantId, { status: 'needs_reauth', lastError: errText });
        return { token: null, authMode: 'offline_oauth', error: errText };
      }
      const data = (await tokenRes.json()) as { access_token: string; expires_in?: number; scope?: string };
      upsertGoogleConnection(tenantId, {
        status: 'connected',
        accessTokenEnc: encryptGoogleToken(data.access_token),
        tokenExpiresAt: new Date(Date.now() + (data.expires_in || 3600) * 1000).toISOString(),
        ...(data.scope ? { grantedScopes: data.scope.split(/\s+/).filter(Boolean) } : {}),
        lastError: undefined,
      });
      return { token: data.access_token, authMode: 'offline_oauth' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to refresh Google access token.';
      return { token: null, authMode: 'offline_oauth', error: msg };
    }
  }

  const trimmed = (headerAccessToken || '').trim();
  if (trimmed) {
    return { token: trimmed, authMode: 'browser_session' };
  }

  if (conn?.accessTokenEnc && (!conn.tokenExpiresAt || Date.parse(conn.tokenExpiresAt) > Date.now() + 30_000)) {
    try {
      return { token: decryptGoogleToken(conn.accessTokenEnc), authMode: conn.authMode };
    } catch {
      // fall through
    }
  }

  return {
    token: null,
    authMode: 'none',
    error: 'Google account is not currently authorized. Connect Google under Settings → Integrations → Google.',
  };
}

/**
 * Strictly in-memory ephemeral cache for interactive Firebase Google OAuth access tokens
 * (never written to disk or PostgreSQL; max 50m TTL) so authenticated <img/video> preview
 * streams work even before the user upgrades to offline_oauth.
 */
const EPHEMERAL_BROWSER_TOKEN_TTL_MS = 50 * 60_000;
const ephemeralBrowserGoogleTokens = new Map<string, { token: string; expiresAt: number }>();

function ephemeralUserKey(tenantId: string, userId: string): string {
  return `${tenantId}:${userId}`;
}

export function rememberEphemeralUserGoogleToken(tenantId: string, userId: string | undefined, token: string | undefined): void {
  if (!tenantId || !userId || !token?.trim()) return;
  if (ephemeralBrowserGoogleTokens.size > 2000) {
    const now = Date.now();
    for (const [k, v] of ephemeralBrowserGoogleTokens.entries()) {
      if (v.expiresAt <= now) ephemeralBrowserGoogleTokens.delete(k);
    }
  }
  ephemeralBrowserGoogleTokens.set(ephemeralUserKey(tenantId, userId), {
    token: token.trim(),
    expiresAt: Date.now() + EPHEMERAL_BROWSER_TOKEN_TTL_MS,
  });
}

export function clearEphemeralUserGoogleToken(tenantId: string, userId: string | undefined): void {
  if (!tenantId || !userId) return;
  ephemeralBrowserGoogleTokens.delete(ephemeralUserKey(tenantId, userId));
}

function getEphemeralUserGoogleToken(tenantId: string, userId: string | undefined): string | null {
  if (!tenantId || !userId) return null;
  const entry = ephemeralBrowserGoogleTokens.get(ephemeralUserKey(tenantId, userId));
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    ephemeralBrowserGoogleTokens.delete(ephemeralUserKey(tenantId, userId));
    return null;
  }
  return entry.token;
}

export interface ResolvedUserGoogleToken {
  token: string | null;
  authMode: 'offline_oauth' | 'browser_session' | 'none';
  ownerScope: 'user' | 'tenant' | 'none';
  ownerUserId?: string;
  needsReauth?: boolean;
  error?: string;
}

/**
 * Resolves a valid Google Drive/Workspace access token for a specific MARKA user (`tenantId + userId`)
 * with automatic refresh-token rotation and backward-compatible fallback to the tenant-level connection.
 */
export async function resolveUserGoogleAccessToken(params: {
  tenantId: string;
  userId?: string;
  headerAccessToken?: string;
  allowTenantFallback?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<ResolvedUserGoogleToken> {
  const { tenantId, userId, headerAccessToken, allowTenantFallback = true, fetchImpl = fetch } = params;
  const trimmedHeader = (headerAccessToken || '').trim();
  if (trimmedHeader && userId) {
    rememberEphemeralUserGoogleToken(tenantId, userId, trimmedHeader);
  }

  // 1. Per-user offline OAuth connection (preferred for Drive-first ownership & background scheduling)
  if (userId) {
    const userConn = getUserGoogleConnection(tenantId, userId);
    if (userConn?.status === 'connected' && userConn.refreshTokenEnc && isOfflineGoogleOAuthConfigured()) {
      const expiresAt = userConn.tokenExpiresAt ? Date.parse(userConn.tokenExpiresAt) : 0;
      if (userConn.accessTokenEnc && expiresAt > Date.now() + 60_000) {
        return {
          token: decryptGoogleToken(userConn.accessTokenEnc),
          authMode: 'offline_oauth',
          ownerScope: 'user',
          ownerUserId: userId,
        };
      }
      try {
        const refreshToken = decryptGoogleToken(userConn.refreshTokenEnc);
        const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: process.env.GOOGLE_CLIENT_ID!.trim(),
            client_secret: process.env.GOOGLE_CLIENT_SECRET!.trim(),
            refresh_token: refreshToken,
            grant_type: 'refresh_token',
          }).toString(),
        });
        if (!tokenRes.ok) {
          const body = (await tokenRes.json().catch(() => ({}))) as { error?: string; error_description?: string };
          const errText = body?.error_description || body?.error || `HTTP ${tokenRes.status}`;
          upsertUserGoogleConnection(tenantId, userId, { status: 'needs_reauth', lastError: errText });
          // If the user currently has a live interactive browser token, allow interactive preview/upload while signaling needs_reauth
          if (trimmedHeader) {
            return {
              token: trimmedHeader,
              authMode: 'browser_session',
              ownerScope: 'user',
              ownerUserId: userId,
              needsReauth: true,
            };
          }
          return {
            token: null,
            authMode: 'offline_oauth',
            ownerScope: 'user',
            ownerUserId: userId,
            needsReauth: true,
            error: `Google Drive authorization expired or was revoked (${errText}). Please reconnect your Google Drive.`,
          };
        }
        const data = (await tokenRes.json()) as { access_token: string; expires_in?: number; scope?: string };
        upsertUserGoogleConnection(tenantId, userId, {
          status: 'connected',
          accessTokenEnc: encryptGoogleToken(data.access_token),
          tokenExpiresAt: new Date(Date.now() + (data.expires_in || 3600) * 1000).toISOString(),
          ...(data.scope ? { grantedScopes: data.scope.split(/\s+/).filter(Boolean) } : {}),
          lastError: undefined,
        });
        return {
          token: data.access_token,
          authMode: 'offline_oauth',
          ownerScope: 'user',
          ownerUserId: userId,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to refresh user Google access token.';
        return {
          token: null,
          authMode: 'offline_oauth',
          ownerScope: 'user',
          ownerUserId: userId,
          error: msg,
        };
      }
    }

    // If user explicitly had a per-user connection that needs reauth, do not silently fall back to another user's Drive
    if (userConn?.status === 'needs_reauth') {
      if (trimmedHeader) {
        return {
          token: trimmedHeader,
          authMode: 'browser_session',
          ownerScope: 'user',
          ownerUserId: userId,
          needsReauth: true,
        };
      }
      return {
        token: null,
        authMode: userConn.authMode,
        ownerScope: 'user',
        ownerUserId: userId,
        needsReauth: true,
        error: userConn.lastError || 'Your Google Drive connection requires re-authorization.',
      };
    }

    // 2. Interactive browser session token for this user (live header or short-lived in-memory cache)
    const browserTok = trimmedHeader || getEphemeralUserGoogleToken(tenantId, userId);
    if (browserTok) {
      return {
        token: browserTok,
        authMode: 'browser_session',
        ownerScope: 'user',
        ownerUserId: userId,
      };
    }
  } else if (trimmedHeader) {
    return {
      token: trimmedHeader,
      authMode: 'browser_session',
      ownerScope: 'user',
    };
  }

  // 3. Backward-compatible fallback to existing tenant-level Google connection
  if (allowTenantFallback) {
    const tenantRes = await resolveTenantGoogleAccessToken(tenantId, undefined, fetchImpl);
    if (tenantRes.token) {
      return {
        token: tenantRes.token,
        authMode: tenantRes.authMode,
        ownerScope: 'tenant',
      };
    }
    const { connection: effConn } = getEffectiveGoogleConnection(tenantId, userId);
    if (effConn?.status === 'needs_reauth') {
      return {
        token: null,
        authMode: effConn.authMode,
        ownerScope: effConn.userId ? 'user' : 'tenant',
        ownerUserId: effConn.userId,
        needsReauth: true,
        error: tenantRes.error || effConn.lastError || 'Google Drive connection requires re-authorization.',
      };
    }
  }

  return {
    token: null,
    authMode: 'none',
    ownerScope: 'none',
    error: 'Connect your Google Drive to upload, browse, and publish content media.',
  };
}

async function googleApiFetch(
  url: string,
  accessToken: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetchImpl(url, { ...init, headers });
}

// ==================== GOOGLE CALENDAR API v3 ====================

export async function listGoogleCalendars(
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<GoogleCalendarSummaryItem[]> {
  const res = await googleApiFetch(
    'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=100',
    accessToken,
    {},
    fetchImpl
  );
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error?.message || `Failed to list Google Calendars (${res.status}).`);
  }
  const data = (await res.json()) as { items?: Array<Record<string, any>> };
  return (data.items || []).map((item) => ({
    id: String(item.id || ''),
    summary: String(item.summaryOverride || item.summary || item.id || ''),
    description: item.description ? String(item.description) : undefined,
    timeZone: item.timeZone ? String(item.timeZone) : undefined,
    primary: Boolean(item.primary),
    accessRole: item.accessRole ? String(item.accessRole) : undefined,
    backgroundColor: item.backgroundColor ? String(item.backgroundColor) : undefined,
  }));
}

export async function pushAppointmentToGoogleCalendar(params: {
  tenantId: string;
  appointment: Appointment;
  googleCalendarId: string;
  accessToken: string;
  createMeetLink?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ externalEventId: string; etag?: string; meetLink?: string }> {
  const { tenantId, appointment, googleCalendarId, accessToken, createMeetLink, fetchImpl = fetch } = params;
  const encodedCal = encodeURIComponent(googleCalendarId);
  const eventBody: Record<string, unknown> = {
    summary: appointment.title,
    description: appointment.description || appointment.notes || '',
    start: { dateTime: appointment.startTime, timeZone: appointment.timezone || 'UTC' },
    end: { dateTime: appointment.endTime, timeZone: appointment.timezone || 'UTC' },
    status: appointment.status === 'cancelled' ? 'cancelled' : 'confirmed',
    ...(appointment.location ? { location: appointment.location } : {}),
    ...(appointment.attendeeEmail
      ? {
          attendees: [
            {
              email: appointment.attendeeEmail,
              displayName: appointment.attendeeName || undefined,
            },
          ],
        }
      : {}),
    extendedProperties: {
      private: {
        markaAppointmentId: appointment.id,
        markaTenantId: tenantId,
        markaOrigin: 'marka_crm',
        markaSyncVersion: String(appointment.syncVersion || 1),
      },
    },
  };

  if (createMeetLink && !appointment.externalGoogleEventId) {
    eventBody.conferenceData = {
      createRequest: {
        requestId: `marka_${appointment.id}`,
        conferenceSolutionKey: { type: 'hangoutsMeet' },
      },
    };
  }

  let res: Response;
  if (appointment.externalGoogleEventId) {
    const encodedEv = encodeURIComponent(appointment.externalGoogleEventId);
    res = await googleApiFetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodedCal}/events/${encodedEv}?sendUpdates=all`,
      accessToken,
      { method: 'PATCH', body: JSON.stringify(eventBody) },
      fetchImpl
    );
  } else {
    const confParam = createMeetLink ? '&conferenceDataVersion=1' : '';
    res = await googleApiFetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodedCal}/events?sendUpdates=all${confParam}`,
      accessToken,
      { method: 'POST', body: JSON.stringify(eventBody) },
      fetchImpl
    );
  }

  if (!res.ok) {
    await throwGoogleError(res, 'Google Calendar API error');
  }

  const created = (await res.json()) as Record<string, any>;
  const meetLink =
    created.hangoutLink ||
    created.conferenceData?.entryPoints?.find((ep: { entryPointType?: string; uri?: string }) => ep.entryPointType === 'video')?.uri ||
    undefined;

  return {
    externalEventId: String(created.id || appointment.externalGoogleEventId || ''),
    etag: created.etag ? String(created.etag) : undefined,
    meetLink: meetLink ? String(meetLink) : undefined,
  };
}

export async function deleteGoogleCalendarEvent(params: {
  googleCalendarId: string;
  externalEventId: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const { googleCalendarId, externalEventId, accessToken, fetchImpl = fetch } = params;
  const res = await googleApiFetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(googleCalendarId)}/events/${encodeURIComponent(externalEventId)}?sendUpdates=all`,
    accessToken,
    { method: 'DELETE' },
    fetchImpl
  );
  if (!res.ok && res.status !== 404 && res.status !== 410) {
    await throwGoogleError(res, 'Failed to delete Google Calendar event');
  }
}

export async function syncGoogleCalendarIncremental(params: {
  tenantId: string;
  calendarId: string;
  googleCalendarId: string;
  accessToken: string;
  fullResync?: boolean;
  fetchImpl?: typeof fetch;
  onAppointmentEvent?: (event: string, payload: Record<string, unknown>, idempotencyKey?: string) => void;
}): Promise<{
  syncedCount: number;
  deletedCount: number;
  conflictsCount: number;
  nextSyncToken?: string;
  usedFullSync: boolean;
}> {
  const { tenantId, calendarId, googleCalendarId, accessToken, fullResync = false, fetchImpl = fetch, onAppointmentEvent } = params;
  const syncState = getSyncState(tenantId, 'google_calendar', googleCalendarId);
  let useToken = !fullResync && Boolean(syncState?.syncToken);
  let usedFullSync = !useToken;

  upsertSyncState(tenantId, 'google_calendar', googleCalendarId, { status: 'syncing', lastError: undefined });

  const encodedCal = encodeURIComponent(googleCalendarId);
  let pageToken: string | undefined;
  let nextSyncToken: string | undefined;
  let syncedCount = 0;
  let deletedCount = 0;
  let conflictsCount = 0;
  const nowIso = new Date().toISOString();

  const runFetchPage = async (): Promise<{ items: Array<Record<string, any>>; nextPageToken?: string; nextSyncToken?: string } | 'RESET_SYNC'> => {
    const qs = new URLSearchParams({ singleEvents: 'true', maxResults: '250' });
    if (useToken && syncState?.syncToken) {
      qs.set('syncToken', syncState.syncToken);
    } else {
      const timeMin = new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString();
      const timeMax = new Date(Date.now() + 180 * 24 * 60 * 60_000).toISOString();
      qs.set('timeMin', timeMin);
      qs.set('timeMax', timeMax);
    }
    if (pageToken) qs.set('pageToken', pageToken);

    const res = await googleApiFetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodedCal}/events?${qs.toString()}`,
      accessToken,
      {},
      fetchImpl
    );
    if (res.status === 410 && useToken) {
      return 'RESET_SYNC';
    }
    if (!res.ok) {
      await throwGoogleError(res, 'Google Calendar sync failed');
    }
    return (await res.json()) as {
      items?: Array<Record<string, any>>;
      nextPageToken?: string;
      nextSyncToken?: string;
    } as { items: Array<Record<string, any>>; nextPageToken?: string; nextSyncToken?: string };
  };

  try {
    let firstPass = await runFetchPage();
    if (firstPass === 'RESET_SYNC') {
      // Expired syncToken → clear stale cache & perform full resync
      clearExternalEventsForCalendar(tenantId, googleCalendarId);
      useToken = false;
      usedFullSync = true;
      pageToken = undefined;
      firstPass = await runFetchPage();
      if (firstPass === 'RESET_SYNC') throw new Error('Unable to reset Google Calendar sync token.');
    }

    let current: { items: Array<Record<string, any>>; nextPageToken?: string; nextSyncToken?: string } = firstPass;
    while (true) {
      const items = current.items || [];
      for (const item of items) {
        const externalEventId = String(item.id || '');
        if (!externalEventId) continue;

        const privateProps = item.extendedProperties?.private || {};
        const linkedAptId = typeof privateProps.markaAppointmentId === 'string' ? privateProps.markaAppointmentId : undefined;

        if (item.status === 'cancelled') {
          if (deleteExternalEventByRemoteId(tenantId, googleCalendarId, externalEventId)) {
            deletedCount += 1;
          }
          const linkedApt = linkedAptId
            ? listAppointments(tenantId).find((a) => a.id === linkedAptId)
            : findAppointmentByGoogleEventId(tenantId, externalEventId);
          if (linkedApt && linkedApt.status !== 'cancelled') {
            linkedApt.status = 'cancelled';
            linkedApt.syncStatus = 'synced';
            linkedApt.syncVersion = (linkedApt.syncVersion || 0) + 1;
            linkedApt.lastUpdatedBy = 'google';
            linkedApt.lastSyncedAt = nowIso;
            linkedApt.updatedAt = nowIso;
            linkedApt.cancelReason = linkedApt.cancelReason || 'Cancelled from Google Calendar';
            saveAppointment(linkedApt);
            onAppointmentEvent?.(
              'appointment.cancelled',
              {
                appointmentId: linkedApt.id,
                calendarId: linkedApt.calendarId,
                title: linkedApt.title,
                startTime: linkedApt.startTime,
                source: 'google_sync',
              },
              `apt_cancel_g:${linkedApt.id}:${externalEventId}`
            );
          }
          continue;
        }

        const isAllDay = Boolean(item.start?.date && !item.start?.dateTime);
        const startRaw = item.start?.dateTime || (item.start?.date ? `${item.start.date}T00:00:00Z` : '');
        const endRaw = item.end?.dateTime || (item.end?.date ? `${item.end.date}T23:59:59Z` : '');
        if (!startRaw || !endRaw) continue;

        const startIso = new Date(startRaw).toISOString();
        const endIso = new Date(endRaw).toISOString();
        const prevExternal = findExternalEventByRemoteId(tenantId, googleCalendarId, externalEventId);

        // Store external event cache
        const cached: CalendarExternalEvent = {
          id: `gext_${tenantId}_${googleCalendarId.slice(0, 12)}_${externalEventId}`.replace(/[^a-zA-Z0-9_-]/g, '_'),
          tenantId,
          calendarId,
          googleCalendarId,
          externalEventId,
          etag: item.etag ? String(item.etag) : undefined,
          summary: String(item.summary || 'Busy'),
          description: item.description ? String(item.description) : undefined,
          startTime: startIso,
          endTime: endIso,
          isAllDay,
          status: item.status === 'tentative' ? 'tentative' : 'confirmed',
          transparency: item.transparency === 'transparent' ? 'transparent' : 'opaque',
          htmlLink: item.htmlLink ? String(item.htmlLink) : undefined,
          hangoutLink: item.hangoutLink ? String(item.hangoutLink) : undefined,
          originAppointmentId: linkedAptId,
          updatedAtRemote: item.updated ? String(item.updated) : undefined,
          syncedAt: nowIso,
        };
        upsertExternalEvent(cached);
        syncedCount += 1;

        // Loop prevention & conflict handling for linked MARKA appointments
        const linkedApt = linkedAptId
          ? listAppointments(tenantId).find((a) => a.id === linkedAptId)
          : findAppointmentByGoogleEventId(tenantId, externalEventId);
        if (linkedApt) {
          const remoteVersion = Number(privateProps.markaSyncVersion || 0);
          const remoteEtagUnchanged = Boolean(
            item.etag && linkedApt.externalGoogleEtag && String(item.etag) === linkedApt.externalGoogleEtag
          );
          const timeChanged =
            Date.parse(linkedApt.startTime) !== Date.parse(startIso) ||
            Date.parse(linkedApt.endTime) !== Date.parse(endIso);
          const titleChanged =
            Boolean(item.summary) && String(item.summary) !== linkedApt.title;
          const remoteNewer =
            item.updated && Date.parse(String(item.updated)) > Date.parse(linkedApt.updatedAt) + 2000;

          const localModifiedSinceSync =
            Boolean(linkedApt.lastSyncedAt) &&
            Date.parse(linkedApt.updatedAt) > Date.parse(linkedApt.lastSyncedAt!) + 2000;
          const remoteModifiedSinceSync =
            Boolean(linkedApt.lastSyncedAt && item.updated) &&
            Date.parse(String(item.updated)) > Date.parse(linkedApt.lastSyncedAt!) + 2000;

          // Skip echo of our own latest push
          if (remoteEtagUnchanged && !timeChanged) {
            continue;
          }
          if (
            !timeChanged &&
            !titleChanged &&
            remoteVersion > 0 &&
            remoteVersion === (linkedApt.syncVersion || 0)
          ) {
            linkedApt.externalGoogleEtag = item.etag ? String(item.etag) : linkedApt.externalGoogleEtag;
            linkedApt.lastSyncedAt = nowIso;
            saveAppointment(linkedApt);
            continue;
          }

          if (timeChanged && (linkedApt.syncStatus === 'pending' || (localModifiedSinceSync && remoteModifiedSinceSync))) {
            linkedApt.syncStatus = 'conflict';
            linkedApt.conflictDetails = {
              reason: 'Both MARKA and Google Calendar modified this appointment since the last sync.',
              detectedAt: nowIso,
              localUpdatedAt: linkedApt.updatedAt,
              remoteUpdatedAt: item.updated ? String(item.updated) : undefined,
              remoteStartTime: startIso,
              remoteEndTime: endIso,
              remoteSummary: String(item.summary || linkedApt.title),
            };
            saveAppointment(linkedApt);
            conflictsCount += 1;
          } else if ((timeChanged || titleChanged) && remoteNewer) {
            const wasTimeChanged = timeChanged;
            linkedApt.startTime = startIso;
            linkedApt.endTime = endIso;
            linkedApt.title = String(item.summary || linkedApt.title);
            linkedApt.externalGoogleEtag = item.etag ? String(item.etag) : linkedApt.externalGoogleEtag;
            if (wasTimeChanged) {
              linkedApt.status = 'rescheduled';
              linkedApt.rescheduleCount = (linkedApt.rescheduleCount || 0) + 1;
            }
            linkedApt.syncStatus = 'synced';
            linkedApt.syncVersion = Math.max(linkedApt.syncVersion || 0, remoteVersion) + 1;
            linkedApt.lastUpdatedBy = 'google';
            linkedApt.lastSyncedAt = nowIso;
            linkedApt.updatedAt = nowIso;
            saveAppointment(linkedApt);
            if (wasTimeChanged) {
              onAppointmentEvent?.(
                'appointment.rescheduled',
                {
                  appointmentId: linkedApt.id,
                  calendarId: linkedApt.calendarId,
                  title: linkedApt.title,
                  startTime: linkedApt.startTime,
                  endTime: linkedApt.endTime,
                  source: 'google_sync',
                },
                `apt_resch_g:${linkedApt.id}:${item.etag || startIso}`
              );
            }
          } else if (linkedApt.syncStatus === 'synced') {
            linkedApt.externalGoogleEtag = item.etag ? String(item.etag) : linkedApt.externalGoogleEtag;
            linkedApt.lastSyncedAt = nowIso;
            saveAppointment(linkedApt);
          }
        } else if (!prevExternal) {
          onAppointmentEvent?.(
            'calendar.event_created',
            {
              externalEventId,
              calendarId,
              googleCalendarId,
              summary: cached.summary,
              startTime: cached.startTime,
              endTime: cached.endTime,
              source: 'google_sync',
            },
            `cal_ext_created:${googleCalendarId}:${externalEventId}`
          );
        } else {
          const externalChanged =
            prevExternal.summary !== cached.summary ||
            prevExternal.startTime !== cached.startTime ||
            prevExternal.endTime !== cached.endTime ||
            prevExternal.status !== cached.status ||
            (cached.etag && prevExternal.etag && cached.etag !== prevExternal.etag) ||
            (cached.updatedAtRemote && prevExternal.updatedAtRemote && cached.updatedAtRemote !== prevExternal.updatedAtRemote);
          if (externalChanged) {
            onAppointmentEvent?.(
              'calendar.event_updated',
              {
                externalEventId,
                calendarId,
                googleCalendarId,
                summary: cached.summary,
                startTime: cached.startTime,
                endTime: cached.endTime,
                previousStartTime: prevExternal.startTime,
                previousEndTime: prevExternal.endTime,
                source: 'google_sync',
              },
              `cal_ext_updated:${googleCalendarId}:${externalEventId}:${cached.etag || cached.updatedAtRemote || cached.startTime}`
            );
          }
        }
      }

      if (current.nextPageToken) {
        pageToken = current.nextPageToken;
        const nextPass = await runFetchPage();
        if (nextPass === 'RESET_SYNC') break;
        current = nextPass;
      } else {
        nextSyncToken = current.nextSyncToken;
        break;
      }
    }

    upsertSyncState(tenantId, 'google_calendar', googleCalendarId, {
      status: 'ok',
      syncToken: nextSyncToken || syncState?.syncToken,
      lastSyncedAt: nowIso,
      ...(usedFullSync ? { lastFullSyncAt: nowIso } : {}),
      errorCount: 0,
      lastError: undefined,
    });
    recordCalendarLog({
      tenantId,
      category: 'calendar_sync',
      status: conflictsCount > 0 ? 'conflict' : 'ok',
      message: `Synced ${syncedCount} event(s), removed ${deletedCount}, conflicts ${conflictsCount} (${usedFullSync ? 'full' : 'incremental'}).`,
      entityId: calendarId,
    });
    onAppointmentEvent?.(
      'calendar.sync_completed',
      {
        calendarId,
        googleCalendarId,
        syncedCount,
        deletedCount,
        conflictsCount,
      },
      `cal_sync_ok:${calendarId}:${nextSyncToken || Math.floor(Date.now() / 60_000)}`
    );

    return { syncedCount, deletedCount, conflictsCount, nextSyncToken, usedFullSync };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Google Calendar sync failed.';
    upsertSyncState(tenantId, 'google_calendar', googleCalendarId, {
      status: 'error',
      errorCount: (syncState?.errorCount || 0) + 1,
      lastError: msg,
    });
    recordCalendarLog({
      tenantId,
      category: 'calendar_sync',
      status: 'error',
      message: msg,
      entityId: calendarId,
    });
    onAppointmentEvent?.(
      'calendar.sync_failed',
      { calendarId, googleCalendarId, error: msg },
      `cal_sync_err:${calendarId}:${Math.floor(Date.now() / 60_000)}`
    );
    throw err;
  }
}

export async function stopGoogleCalendarWatchChannel(params: {
  channelId: string;
  resourceId: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const { channelId, resourceId, accessToken, fetchImpl = fetch } = params;
  await googleApiFetch(
    'https://www.googleapis.com/calendar/v3/channels/stop',
    accessToken,
    { method: 'POST', body: JSON.stringify({ id: channelId, resourceId }) },
    fetchImpl
  ).catch(() => undefined);
}

export async function createGoogleCalendarWatchChannel(params: {
  tenantId: string;
  calendarId: string;
  googleCalendarId: string;
  webhookAddress: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
}) {
  const { tenantId, calendarId, googleCalendarId, webhookAddress, accessToken, fetchImpl = fetch } = params;
  const channelId = `mk_${crypto.randomBytes(12).toString('hex')}`;
  const rawToken = crypto.randomBytes(24).toString('hex');
  const expirationMs = Date.now() + 6 * 24 * 60 * 60_000; // 6 days (Google max ~7 days)

  const res = await googleApiFetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(googleCalendarId)}/events/watch`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        id: channelId,
        type: 'web_hook',
        address: webhookAddress,
        token: rawToken,
        expiration: String(expirationMs),
      }),
    },
    fetchImpl
  );
  if (!res.ok) {
    await throwGoogleError(res, 'Failed to create Google Calendar watch channel');
  }
  const data = (await res.json()) as { id?: string; resourceId?: string; expiration?: string };
  return saveWebhookChannel({
    id: data.id || channelId,
    tenantId,
    calendarId,
    googleCalendarId,
    resourceId: data.resourceId,
    tokenHash: hashSecretToken(rawToken),
    address: webhookAddress,
    expiration: data.expiration ? new Date(Number(data.expiration)).toISOString() : new Date(expirationMs).toISOString(),
    active: true,
    createdAt: new Date().toISOString(),
  });
}

// ==================== GMAIL API v1 ====================

function getHeader(headers: Array<{ name?: string; value?: string }> | undefined, key: string): string {
  return (headers || []).find((h) => h.name?.toLowerCase() === key.toLowerCase())?.value || '';
}

export function extractEmailAddress(headerVal: string): string {
  const m = headerVal.match(/<([^>]+)>/);
  const candidate = (m ? m[1] : headerVal).trim().toLowerCase();
  return candidate.includes('@') ? candidate : '';
}

function decodeBase64UrlToUtf8(input?: string): string {
  if (!input) return '';
  try {
    const norm = input.replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 === 0 ? norm : norm + '='.repeat(4 - (norm.length % 4));
    return Buffer.from(pad, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

export function encodeBase64Url(input: string): string {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Strips executable markup and dangerous URL schemes before storing/rendering HTML emails.
 */
export function sanitizeEmailHtml(html: string): string {
  if (!html) return '';
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<(iframe|object|embed|form|input|button|meta|link|base)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(iframe|object|embed|form|input|button|meta|link|base)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*(javascript:|vbscript:|data:text\/html)[^"']*\2/gi, '$1="#"');
}

function extractGmailBodyAndAttachments(payload: Record<string, any> | undefined): {
  text: string;
  html: string;
  attachments: GmailAttachmentMeta[];
} {
  let text = '';
  let html = '';
  const attachments: GmailAttachmentMeta[] = [];

  const walk = (part: Record<string, any> | undefined) => {
    if (!part) return;
    const mimeType = String(part.mimeType || '').toLowerCase();
    const filename = String(part.filename || '').trim();
    if (filename) {
      attachments.push({
        attachmentId: part.body?.attachmentId ? String(part.body.attachmentId) : undefined,
        filename,
        mimeType: mimeType || 'application/octet-stream',
        size: Number(part.body?.size || 0),
      });
    } else if (part.body?.data) {
      const decoded = decodeBase64UrlToUtf8(String(part.body.data));
      if (mimeType === 'text/plain' && !text) text = decoded;
      else if (mimeType === 'text/html' && !html) html = decoded;
    }
    if (Array.isArray(part.parts)) {
      for (const child of part.parts) walk(child);
    }
  };
  walk(payload);

  return { text, html, attachments };
}

export async function listGmailThreads(params: {
  accessToken: string;
  query?: string;
  maxResults?: number;
  labelIds?: string[];
  fetchImpl?: typeof fetch;
}): Promise<GmailThreadSummary[]> {
  const { accessToken, query = '', maxResults = 25, labelIds, fetchImpl = fetch } = params;
  const qs = new URLSearchParams({ maxResults: String(Math.min(50, Math.max(1, maxResults))) });
  if (query.trim()) qs.set('q', query.trim());
  if (labelIds?.length) {
    for (const l of labelIds) qs.append('labelIds', l);
  }
  const listRes = await googleApiFetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/threads?${qs.toString()}`,
    accessToken,
    {},
    fetchImpl
  );
  if (!listRes.ok) {
    const body = await listRes.json().catch(() => ({}));
    throw new Error(body?.error?.message || `Gmail list threads failed (${listRes.status}).`);
  }
  const listData = (await listRes.json()) as { threads?: Array<{ id: string; snippet?: string }> };
  const threadIds = listData.threads || [];

  const details = await Promise.all(
    threadIds.map(async (t) => {
      try {
        const res = await googleApiFetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(t.id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
          accessToken,
          {},
          fetchImpl
        );
        if (!res.ok) return null;
        const d = (await res.json()) as { id: string; messages?: Array<Record<string, any>> };
        const msgs = d.messages || [];
        const first = msgs[0];
        const last = msgs[msgs.length - 1] || first;
        if (!last) return null;
        const from = getHeader(last.payload?.headers, 'From') || getHeader(first?.payload?.headers, 'From') || '—';
        const allLabels = new Set<string>();
        let hasAttachments = false;
        for (const m of msgs) {
          for (const lbl of m.labelIds || []) allLabels.add(String(lbl));
          const parts = m.payload?.parts || [];
          if (parts.some((p: Record<string, any>) => Boolean(p.filename))) hasAttachments = true;
        }
        return {
          threadId: String(d.id || t.id),
          subject: getHeader(first?.payload?.headers, 'Subject') || '(No subject)',
          from,
          fromEmail: extractEmailAddress(from),
          snippet: String(last.snippet || t.snippet || ''),
          lastDate: getHeader(last.payload?.headers, 'Date') || '',
          messageCount: msgs.length,
          isUnread: allLabels.has('UNREAD'),
          labelIds: Array.from(allLabels),
          hasAttachments,
        } satisfies GmailThreadSummary;
      } catch {
        return null;
      }
    })
  );

  return details.filter((x): x is GmailThreadSummary => x !== null);
}

export async function getGmailThreadDetail(params: {
  accessToken: string;
  threadId: string;
  fetchImpl?: typeof fetch;
}): Promise<GmailMessageDetail[]> {
  const { accessToken, threadId, fetchImpl = fetch } = params;
  const res = await googleApiFetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=full`,
    accessToken,
    {},
    fetchImpl
  );
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error?.message || `Failed to fetch Gmail thread (${res.status}).`);
  }
  const data = (await res.json()) as { id: string; messages?: Array<Record<string, any>> };
  return (data.messages || []).map((m) => {
    const headers = m.payload?.headers || [];
    const extracted = extractGmailBodyAndAttachments(m.payload);
    const labelIds = (m.labelIds || []).map(String);
    const from = getHeader(headers, 'From');
    return {
      id: String(m.id || ''),
      threadId: String(m.threadId || data.id),
      labelIds,
      isUnread: labelIds.includes('UNREAD'),
      subject: getHeader(headers, 'Subject') || '(No subject)',
      from,
      fromEmail: extractEmailAddress(from),
      to: getHeader(headers, 'To'),
      cc: getHeader(headers, 'Cc') || undefined,
      bcc: getHeader(headers, 'Bcc') || undefined,
      date: getHeader(headers, 'Date'),
      messageIdHeader: getHeader(headers, 'Message-ID') || undefined,
      referencesHeader: getHeader(headers, 'References') || undefined,
      snippet: String(m.snippet || ''),
      bodyText: extracted.text || extracted.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      bodyHtmlSanitized: extracted.html ? sanitizeEmailHtml(extracted.html) : undefined,
      attachments: extracted.attachments,
    };
  });
}

function sanitizeHeaderValue(value: string): string {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

export async function getGmailAttachment(params: {
  accessToken: string;
  messageId: string;
  attachmentId: string;
  fetchImpl?: typeof fetch;
}): Promise<{ buffer: Buffer; size: number }> {
  const { accessToken, messageId, attachmentId, fetchImpl = fetch } = params;
  const res = await googleApiFetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    accessToken,
    {},
    fetchImpl
  );
  if (!res.ok) {
    await throwGoogleError(res, 'Failed to download Gmail attachment');
  }
  const data = (await res.json()) as { data?: string; size?: number };
  const rawB64 = String(data.data || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = rawB64.length % 4 === 0 ? rawB64 : rawB64 + '='.repeat(4 - (rawB64.length % 4));
  const buffer = Buffer.from(pad, 'base64');
  return { buffer, size: buffer.length };
}

export async function getGmailProfile(params: {
  accessToken: string;
  fetchImpl?: typeof fetch;
}): Promise<{ emailAddress?: string; historyId?: string }> {
  const res = await googleApiFetch(
    'https://gmail.googleapis.com/gmail/v1/users/me/profile',
    params.accessToken,
    {},
    params.fetchImpl || fetch
  );
  if (!res.ok) {
    await throwGoogleError(res, 'Failed to fetch Gmail profile');
  }
  const data = (await res.json()) as { emailAddress?: string; historyId?: string };
  return {
    emailAddress: data.emailAddress ? String(data.emailAddress) : undefined,
    historyId: data.historyId ? String(data.historyId) : undefined,
  };
}

export async function listGmailHistory(params: {
  accessToken: string;
  startHistoryId: string;
  fetchImpl?: typeof fetch;
}): Promise<{ historyId?: string; messageIds: string[]; resetRequired?: boolean }> {
  const { accessToken, startHistoryId, fetchImpl = fetch } = params;
  const qs = new URLSearchParams({
    startHistoryId,
    historyTypes: 'messageAdded',
    maxResults: '100',
  });
  const res = await googleApiFetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/history?${qs.toString()}`,
    accessToken,
    {},
    fetchImpl
  );
  if (res.status === 404) {
    return { messageIds: [], resetRequired: true };
  }
  if (!res.ok) {
    await throwGoogleError(res, 'Failed to sync Gmail history');
  }
  const data = (await res.json()) as {
    historyId?: string;
    history?: Array<{ messagesAdded?: Array<{ message?: { id?: string } }> }>;
  };
  const ids = new Set<string>();
  for (const h of data.history || []) {
    for (const ma of h.messagesAdded || []) {
      if (ma.message?.id) ids.add(String(ma.message.id));
    }
  }
  return {
    historyId: data.historyId ? String(data.historyId) : undefined,
    messageIds: Array.from(ids),
  };
}

const MAX_ATTACHMENTS_COUNT = 5;
const MAX_SINGLE_ATTACHMENT_BYTES = 7 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENTS_BYTES = 10 * 1024 * 1024;

function sanitizeAttachmentFilename(name: string): string {
  return String(name || 'attachment')
    .replace(/[\r\n"\\/:*?<>|]+/g, '_')
    .trim()
    .slice(0, 120) || 'attachment';
}

function sanitizeAttachmentMimeType(mime?: string): string {
  const cleaned = String(mime || 'application/octet-stream').trim().toLowerCase();
  if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(cleaned)) {
    return 'application/octet-stream';
  }
  return cleaned;
}

export async function sendGmailEmail(params: {
  accessToken: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  bodyText: string;
  bodyHtml?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  attachments?: GmailAttachmentInput[];
  fetchImpl?: typeof fetch;
}): Promise<{ id: string; threadId: string }> {
  const {
    accessToken,
    to,
    cc,
    bcc,
    subject,
    bodyText,
    bodyHtml,
    threadId,
    inReplyTo,
    references,
    attachments = [],
    fetchImpl = fetch,
  } = params;

  if (attachments.length > MAX_ATTACHMENTS_COUNT) {
    throw new Error(`Maximum ${MAX_ATTACHMENTS_COUNT} attachments are allowed per email.`);
  }
  const normalizedAtts = attachments.map((att) => {
    const cleanB64 = String(att.contentBase64 || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length > MAX_SINGLE_ATTACHMENT_BYTES) {
      throw new Error(`Attachment "${att.filename}" exceeds the 7 MB size limit.`);
    }
    return {
      filename: sanitizeAttachmentFilename(att.filename),
      mimeType: sanitizeAttachmentMimeType(att.mimeType),
      base64: buf.toString('base64'),
      bytes: buf.length,
    };
  });
  const totalBytes = normalizedAtts.reduce((sum, a) => sum + a.bytes, 0);
  if (totalBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
    throw new Error('Total attachment size exceeds the 10 MB limit.');
  }

  const encodedSubject = `=?UTF-8?B?${Buffer.from(sanitizeHeaderValue(subject), 'utf8').toString('base64')}?=`;
  const headers: string[] = [
    `To: ${sanitizeHeaderValue(to)}`,
    ...(cc ? [`Cc: ${sanitizeHeaderValue(cc)}`] : []),
    ...(bcc ? [`Bcc: ${sanitizeHeaderValue(bcc)}`] : []),
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
    ...(inReplyTo ? [`In-Reply-To: ${sanitizeHeaderValue(inReplyTo)}`] : []),
    ...(references ? [`References: ${sanitizeHeaderValue(references)}`] : []),
  ];

  const altBoundary = `marka_alt_${crypto.randomBytes(8).toString('hex')}`;
  const buildBodyPart = (): string[] => {
    if (bodyHtml) {
      return [
        `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
        '',
        `--${altBoundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        '',
        bodyText,
        '',
        `--${altBoundary}`,
        'Content-Type: text/html; charset="UTF-8"',
        '',
        sanitizeEmailHtml(bodyHtml),
        '',
        `--${altBoundary}--`,
      ];
    }
    return ['Content-Type: text/plain; charset="UTF-8"', '', bodyText];
  };

  let mime: string;
  if (normalizedAtts.length > 0) {
    const mixedBoundary = `marka_mix_${crypto.randomBytes(8).toString('hex')}`;
    const lines: string[] = [
      ...headers,
      `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
      '',
      `--${mixedBoundary}`,
      ...buildBodyPart(),
      '',
    ];
    for (const att of normalizedAtts) {
      const wrapped = att.base64.replace(/(.{76})/g, '$1\r\n');
      lines.push(
        `--${mixedBoundary}`,
        `Content-Type: ${att.mimeType}; name="${att.filename}"`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${att.filename}"`,
        '',
        wrapped,
        ''
      );
    }
    lines.push(`--${mixedBoundary}--`);
    mime = lines.join('\r\n');
  } else {
    mime = [...headers, ...buildBodyPart()].join('\r\n');
  }

  const res = await googleApiFetch(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        raw: encodeBase64Url(mime),
        ...(threadId ? { threadId } : {}),
      }),
    },
    fetchImpl
  );
  if (!res.ok) {
    await throwGoogleError(res, 'Gmail send failed');
  }
  const data = (await res.json()) as { id: string; threadId: string };
  return { id: String(data.id), threadId: String(data.threadId) };
}

export async function modifyGmailThreadLabels(params: {
  accessToken: string;
  threadId: string;
  addLabelIds?: string[];
  removeLabelIds?: string[];
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const { accessToken, threadId, addLabelIds = [], removeLabelIds = [], fetchImpl = fetch } = params;
  const res = await googleApiFetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}/modify`,
    accessToken,
    { method: 'POST', body: JSON.stringify({ addLabelIds, removeLabelIds }) },
    fetchImpl
  );
  if (!res.ok) {
    await throwGoogleError(res, 'Failed to update Gmail labels');
  }
}

// ==================== GOOGLE PEOPLE / CONTACTS API v1 ====================

export async function listGoogleContactsApi(params: {
  accessToken: string;
  query?: string;
  syncToken?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ contacts: GoogleContactEntry[]; nextSyncToken?: string; resetRequired?: boolean }> {
  const { accessToken, query = '', syncToken, fetchImpl = fetch } = params;
  let url: string;
  if (query.trim()) {
    url = `https://people.googleapis.com/v1/people:searchContacts?query=${encodeURIComponent(
      query.trim()
    )}&readMask=names,emailAddresses,phoneNumbers,organizations,photos&pageSize=50`;
  } else {
    const qs = new URLSearchParams({
      personFields: 'names,emailAddresses,phoneNumbers,organizations,photos,metadata',
      pageSize: '100',
      sortOrder: 'LAST_MODIFIED_DESCENDING',
      requestSyncToken: 'true',
    });
    if (syncToken) qs.set('syncToken', syncToken);
    url = `https://people.googleapis.com/v1/people/me/connections?${qs.toString()}`;
  }

  const res = await googleApiFetch(url, accessToken, {}, fetchImpl);
  if (res.status === 410 && syncToken) {
    return { contacts: [], resetRequired: true };
  }
  if (!res.ok) {
    await throwGoogleError(res, 'Google Contacts API error');
  }
  const data = (await res.json()) as Record<string, any>;
  const rawList = query.trim()
    ? (data.results || []).map((r: { person?: Record<string, any> }) => r.person).filter(Boolean)
    : data.connections || [];

  const contacts: GoogleContactEntry[] = rawList.map((p: Record<string, any>) => ({
    resourceName: String(p.resourceName || ''),
    etag: p.etag ? String(p.etag) : undefined,
    name: String(p.names?.[0]?.displayName || p.emailAddresses?.[0]?.value || 'Unnamed'),
    email: String(p.emailAddresses?.[0]?.value || ''),
    phone: String(p.phoneNumbers?.[0]?.value || ''),
    organization: String(p.organizations?.[0]?.name || ''),
    jobTitle: p.organizations?.[0]?.title ? String(p.organizations[0].title) : undefined,
    photoUrl: p.photos?.[0]?.url ? String(p.photos[0].url) : undefined,
    deleted: Boolean(p.metadata?.deleted),
  }));

  return {
    contacts,
    nextSyncToken: data.nextSyncToken ? String(data.nextSyncToken) : undefined,
  };
}

export async function createOrUpdateGoogleContactApi(params: {
  accessToken: string;
  resourceName?: string;
  etag?: string;
  name: string;
  email?: string;
  phone?: string;
  company?: string;
  jobTitle?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ resourceName: string; etag?: string }> {
  const { accessToken, resourceName, etag, name, email, phone, company, jobTitle, fetchImpl = fetch } = params;
  const parts = String(name || '').trim().split(/\s+/);
  const givenName = parts[0] || name || 'Contact';
  const familyName = parts.slice(1).join(' ');

  const personBody: Record<string, unknown> = {
    names: [{ givenName, ...(familyName ? { familyName } : {}) }],
    ...(email ? { emailAddresses: [{ value: email }] } : {}),
    ...(phone ? { phoneNumbers: [{ value: phone }] } : {}),
    ...(company || jobTitle ? { organizations: [{ ...(company ? { name: company } : {}), ...(jobTitle ? { title: jobTitle } : {}) }] } : {}),
  };

  let res: Response;
  if (resourceName) {
    personBody.etag = etag;
    const fields = ['names'];
    if (email) fields.push('emailAddresses');
    if (phone) fields.push('phoneNumbers');
    if (company || jobTitle) fields.push('organizations');
    res = await googleApiFetch(
      `https://people.googleapis.com/v1/${resourceName}:updateContact?updatePersonFields=${encodeURIComponent(fields.join(','))}`,
      accessToken,
      { method: 'PATCH', body: JSON.stringify(personBody) },
      fetchImpl
    );
  } else {
    res = await googleApiFetch(
      'https://people.googleapis.com/v1/people:createContact',
      accessToken,
      { method: 'POST', body: JSON.stringify(personBody) },
      fetchImpl
    );
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error?.message || `Google Contacts save error (${res.status}).`);
  }
  const data = (await res.json()) as { resourceName: string; etag?: string };
  return { resourceName: String(data.resourceName), etag: data.etag ? String(data.etag) : undefined };
}
