import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type {
  AppStoreData,
  Appointment,
  AuthPermission,
  BookingPage,
  BookingService,
  CalendarAvailability,
  CalendarEcosystemOverview,
  CalendarTeamMember,
  Contact,
  GmailAttachmentInput,
  GoogleContactEntry,
  MarkaCalendar,
  ReminderChannel,
} from '../../src/types.ts';
import { hasPermission, type AuthService } from '../auth.ts';
import { canConsumeResource } from '../subscriptions/entitlementService.ts';
import {
  computeAvailableSlots,
  formatDateInZone,
  formatTimeInZone,
  isSlotBookable,
  selectRoundRobinMember,
  withBookingLock,
} from './availabilityEngine.ts';
import {
  createDefaultWeeklyRules,
  deleteBookingPage,
  deleteBookingService,
  deleteCalendar,
  deleteTeamMember,
  disconnectGoogleConnection,
  disconnectUserGoogleConnection,
  encryptGoogleToken,
  ensureDefaultAvailability,
  ensureDefaultCalendarForTenant,
  findAppointmentByIdempotencyKey,
  findAppointmentByManageToken,
  findGoogleContactLinkByContactId,
  findGoogleContactLinkByResource,
  findPublicBookingPage,
  getAppointment,
  getAvailability,
  getBookingPage,
  getBookingService,
  getCalendar,
  getEffectiveGoogleConnection,
  getGoogleConnection,
  getSyncState,
  getUserGoogleConnection,
  getWebhookChannelById,
  hashSecretToken,
  listAppointments,
  listBookingPages,
  listBookingServices,
  listCalendars,
  listCalendarLogs,
  listExternalEvents,
  listGoogleContactLinks,
  listReminders,
  listTeamMembers,
  listWebhookChannels,
  normalizeEmailKey,
  normalizePhoneKey,
  recordCalendarLog,
  saveAppointment,
  saveAvailability,
  saveBookingPage,
  saveBookingService,
  saveCalendar,
  saveGoogleContactLink,
  saveTeamMember,
  slugifyText,
  toPublicAppointment,
  toPublicConnection,
  upsertGoogleConnection,
  upsertSyncState,
  upsertUserGoogleConnection,
  verifySecretTokenHash,
  type StoredAppointment,
} from './calendarStore.ts';
import {
  clearEphemeralUserGoogleToken,
  createGoogleCalendarWatchChannel,
  createOrUpdateGoogleContactApi,
  deleteGoogleCalendarEvent,
  getGmailAttachment,
  getGmailProfile,
  getGmailThreadDetail,
  getGoogleOAuthRedirectUri,
  GOOGLE_REQUIRED_OAUTH_SCOPES,
  isOfflineGoogleOAuthConfigured,
  listGmailHistory,
  listGmailThreads,
  listGoogleCalendars,
  listGoogleContactsApi,
  modifyGmailThreadLabels,
  pushAppointmentToGoogleCalendar,
  resolveTenantGoogleAccessToken,
  resolveUserGoogleAccessToken,
  sendGmailEmail,
  syncGoogleCalendarIncremental,
} from './googleWorkspaceService.ts';
import {
  enqueueDeleteGoogleEventJob,
  enqueuePullCalendarJob,
  enqueuePushAppointmentJob,
  enqueueSyncContactsJob,
} from './calendarSyncWorker.ts';
import {
  cancelRemindersForAppointment,
  rescheduleRemindersForAppointment,
  scheduleRemindersForAppointment,
} from './calendarReminderEngine.ts';
import { publishRealtimeEvent } from '../realtime.ts';
import { publishEvent } from '../eventRegistry.ts';

export interface CalendarRouteDeps {
  authService: AuthService;
  storeGetter: () => AppStoreData;
  storeSaver: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
  fetchFn?: typeof fetch;
  sessionSecret?: string;
}

// Simple per-IP+slug sliding window rate limiter for public booking routes
const publicBookingHits = new Map<string, number[]>();
function checkPublicRateLimit(key: string, maxPerMin = 30): boolean {
  const now = Date.now();
  const recent = (publicBookingHits.get(key) || []).filter((ts) => now - ts < 60_000);
  if (recent.length >= maxPerMin) return false;
  recent.push(now);
  publicBookingHits.set(key, recent);
  return true;
}

function getHeaderGoogleToken(req: Request): string | undefined {
  const raw = req.header('X-Google-Access-Token') || '';
  return raw.trim() || undefined;
}

function getBasePublicUrl(req: Request): string {
  const envBase = (process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
  if (envBase) return envBase;
  const proto = String(req.header('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  const host = String(req.header('x-forwarded-host') || req.header('host') || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : '';
}

function isSafeHttpUrl(val?: string): boolean {
  if (!val) return true;
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

// Ephemeral non-production-only fallback generated per process (never a hardcoded string).
const EPHEMERAL_OAUTH_STATE_SECRET = crypto.randomBytes(32).toString('hex');

function resolveOAuthStateSecret(configured?: string): string | null {
  const raw = (configured !== undefined ? configured : process.env.AUTH_SESSION_SECRET || '').trim();
  if (raw.length >= 16) return raw;
  if (process.env.NODE_ENV === 'production') {
    return null; // Fail closed in production when AUTH_SESSION_SECRET is missing
  }
  return EPHEMERAL_OAUTH_STATE_SECRET;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^[+\d][\d\s().-]{5,24}$/;

function validatePublicBookingFields(
  page: BookingPage,
  body: Record<string, unknown>
): {
  ok: true;
  attendeeName: string;
  attendeeEmail: string;
  attendeePhone: string;
  notes?: string;
  customResponses: Record<string, string | boolean | number>;
} | { ok: false; error: string } {
  const attendeeName = String(body.attendeeName ?? '').trim();
  const attendeeEmail = String(body.attendeeEmail ?? '').trim().toLowerCase();
  const attendeePhone = String(body.attendeePhone ?? '').trim();
  const notesRaw = body.notes !== undefined && body.notes !== null ? String(body.notes).trim() : '';

  if (!attendeeName || attendeeName.length > 160) {
    return { ok: false, error: 'A valid name (1–160 characters) is required.' };
  }
  if (!attendeeEmail && !attendeePhone) {
    return { ok: false, error: 'Either an email address or phone number is required.' };
  }
  if (attendeeEmail && (attendeeEmail.length > 254 || !EMAIL_RE.test(attendeeEmail))) {
    return { ok: false, error: 'Please provide a valid email address.' };
  }
  if (attendeePhone && (attendeePhone.length > 32 || !PHONE_RE.test(attendeePhone))) {
    return { ok: false, error: 'Please provide a valid phone number.' };
  }
  if (notesRaw.length > 2000) {
    return { ok: false, error: 'Notes cannot exceed 2000 characters.' };
  }

  const rawResponses =
    body.customResponses && typeof body.customResponses === 'object' && !Array.isArray(body.customResponses)
      ? (body.customResponses as Record<string, unknown>)
      : {};
  const validatedResponses: Record<string, string | boolean | number> = {};

  for (const field of page.customFields || []) {
    const val = rawResponses[field.key];
    const isEmpty =
      val === undefined || val === null || (typeof val === 'string' && val.trim() === '');

    if (field.required) {
      if (field.type === 'checkbox') {
        if (val !== true) return { ok: false, error: `"${field.label}" is required.` };
      } else if (isEmpty) {
        return { ok: false, error: `"${field.label}" is required.` };
      }
    }
    if (isEmpty) continue;

    if (field.type === 'checkbox') {
      if (typeof val !== 'boolean') {
        return { ok: false, error: `"${field.label}" must be a boolean value.` };
      }
      validatedResponses[field.key] = val;
    } else if (field.type === 'number') {
      const n = Number(val);
      if (!Number.isFinite(n)) {
        return { ok: false, error: `"${field.label}" must be a valid number.` };
      }
      validatedResponses[field.key] = n;
    } else if (field.type === 'dropdown') {
      const str = String(val).trim();
      if (Array.isArray(field.options) && field.options.length > 0 && !field.options.includes(str)) {
        return { ok: false, error: `Invalid option selected for "${field.label}".` };
      }
      validatedResponses[field.key] = str.slice(0, 300);
    } else if (field.type === 'email') {
      const str = String(val).trim().toLowerCase();
      if (str.length > 254 || !EMAIL_RE.test(str)) {
        return { ok: false, error: `"${field.label}" must be a valid email address.` };
      }
      validatedResponses[field.key] = str;
    } else if (field.type === 'phone') {
      const str = String(val).trim();
      if (str.length > 32 || !PHONE_RE.test(str)) {
        return { ok: false, error: `"${field.label}" must be a valid phone number.` };
      }
      validatedResponses[field.key] = str;
    } else {
      const maxLen = field.type === 'textarea' ? 2000 : 300;
      const str = String(val).trim();
      if (str.length > maxLen) {
        return { ok: false, error: `"${field.label}" exceeds the maximum length of ${maxLen} characters.` };
      }
      validatedResponses[field.key] = str;
    }
  }

  return {
    ok: true,
    attendeeName,
    attendeeEmail,
    attendeePhone,
    notes: notesRaw || undefined,
    customResponses: validatedResponses,
  };
}

function checkCancellationNoticeWindow(
  page: BookingPage | null,
  appointment: Appointment,
  action: 'cancel' | 'reschedule'
): { ok: boolean; error?: string } {
  if (!page) return { ok: true };
  const noticeHours = Math.max(0, Number(page.policies?.cancellationNoticeHours || 0));
  if (noticeHours <= 0) return { ok: true };
  const startMs = Date.parse(appointment.startTime);
  const cutoffMs = startMs - noticeHours * 60 * 60_000;
  if (Date.now() > cutoffMs) {
    return {
      ok: false,
      error: `Cannot ${action} within ${noticeHours} hour(s) of the scheduled appointment time.`,
    };
  }
  return { ok: true };
}

export function registerCalendarRoutes(app: Express, deps: CalendarRouteDeps): void {
  const { authService, storeGetter, storeSaver, auditLogger } = deps;
  const fetchImpl = deps.fetchFn ?? fetch;
  const requireAuth = authService.requireAuth;
  const requirePerm = (perm: AuthPermission) => (req: Request, res: Response, next: () => void) => {
    if (!req.auth || !hasPermission(req.auth, perm)) {
      res.status(403).json({ error: `Permission denied: requires ${perm}.` });
      return;
    }
    next();
  };
  const computeGoogleServicesAvailability = (conn: { status?: string; grantedScopes?: string[] } | null | undefined) => {
    const isConnected = conn?.status === 'connected';
    const scopes = Array.isArray(conn?.grantedScopes) ? conn!.grantedScopes : [];
    const hasScope = (patterns: string[]) =>
      isConnected && scopes.some((s) => patterns.some((p) => s.includes(p)));
    return {
      gmail: hasScope(['gmail.modify', 'mail.google.com', 'gmail.readonly']),
      drive: hasScope(['/auth/drive']),
      calendar: hasScope(['/auth/calendar']),
      contacts: hasScope(['/auth/contacts']),
      sheets: hasScope(['/auth/spreadsheets']),
      tasks: hasScope(['/auth/tasks']),
      meet: hasScope(['/auth/meetings.space']),
    };
  };
  const resolveUnifiedRequestGoogleToken = (req: Request) =>
    resolveUserGoogleAccessToken({
      tenantId: req.auth!.tenantId,
      userId: req.auth!.id,
      headerAccessToken: getHeaderGoogleToken(req),
      allowTenantFallback: true,
      fetchImpl,
    });
  const getMemberAvailabilityMap = (tenantId: string, calendarId: string) => {
    const map: Record<string, CalendarAvailability | undefined> = {};
    for (const m of listTeamMembers(tenantId, calendarId)) {
      const av = getAvailability(tenantId, calendarId, m.userId);
      if (av) map[m.userId] = av;
    }
    return map;
  };
  const getAuthorizedUserIds = (tenantId: string): Set<string> => {
    const store = storeGetter();
    const set = new Set<string>();
    for (const u of store.users) {
      if (u.tenantId === tenantId) set.add(u.id);
    }
    for (const au of store.authUsers || []) {
      if (au.tenantId === tenantId && au.status === 'active') set.add(au.id);
    }
    return set;
  };

  const emitCalendarWorkflowEvent = (
    tenantId: string,
    eventName: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ) => {
    try {
      const store = storeGetter();
      publishEvent(
        store,
        {
          eventName,
          tenantId,
          idempotencyKey: idempotencyKey || `cal:${eventName}:${String(payload.appointmentId || payload.externalEventId || crypto.randomBytes(5).toString('hex'))}:${Date.now()}`,
          source: 'calendar',
          origin: payload.source === 'google_sync' ? 'external' : payload.source === 'public_booking' ? 'customer' : 'employee',
          payload,
        },
        { saveStore: storeSaver }
      );
    } catch (err) {
      console.error('[Calendar] Failed to emit workflow event:', eventName, err);
    }
  };

  const attachPublicUrls = (req: Request, apt: StoredAppointment, rawToken?: string): StoredAppointment => {
    const base = getBasePublicUrl(req);
    if (!rawToken) return apt;
    const enc = encodeURIComponent(rawToken);
    apt.publicManageUrl = `${base}/book/manage/${enc}`;
    apt.rescheduleUrl = `${base}/book/manage/${enc}?action=reschedule`;
    apt.cancelUrl = `${base}/book/manage/${enc}?action=cancel`;
    return apt;
  };

  const ensureContactForAttendee = (
    tenantId: string,
    name: string,
    email?: string,
    phone?: string,
    source = 'Booking Page'
  ): Contact | undefined => {
    const store = storeGetter();
    const normEmail = normalizeEmailKey(email);
    const normPhone = normalizePhoneKey(phone);
    if (!normEmail && !normPhone) return undefined;

    let match = store.contacts.find((c) => {
      if (c.tenantId !== tenantId) return false;
      if (normEmail && normalizeEmailKey(c.email) === normEmail) return true;
      if (normPhone && normalizePhoneKey(c.phone) === normPhone) return true;
      return false;
    });
    if (match) return match;

    const nowIso = new Date().toISOString();
    match = {
      id: `ct_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      name: name.trim() || email || phone || 'Guest',
      phone: phone?.trim() || '',
      whatsappId: normPhone ? `${normPhone}@s.whatsapp.net` : '',
      email: email?.trim() || undefined,
      source,
      tags: ['Booked Appointment'],
      customFields: {},
      createdAt: nowIso,
      lastActivityAt: nowIso,
    };
    store.contacts.unshift(match);
    storeSaver();
    return match;
  };

  // ==================== GOOGLE OAUTH & CONNECTION STATUS ====================

  app.get('/api/v1/google/status', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const canManageSettings = hasPermission(req.auth!, 'settings:manage');
    const tenantConnRaw = getGoogleConnection(tenantId);
    const userConnRaw = getUserGoogleConnection(tenantId, userId);
    const { connection: effectiveRaw, scope: connectionScope } = getEffectiveGoogleConnection(tenantId, userId);
    const conn = toPublicConnection(tenantConnRaw, 'tenant');
    const userConn = toPublicConnection(userConnRaw, 'user');
    const effectiveConnection = toPublicConnection(effectiveRaw, connectionScope === 'none' ? undefined : connectionScope);
    const offlineConfigured = isOfflineGoogleOAuthConfigured();
    res.json({
      connection: conn,
      userConnection: userConn,
      effectiveConnection,
      connectionScope,
      canManageWorkspaceConnection: canManageSettings,
      services: computeGoogleServicesAvailability(effectiveConnection),
      offlineOAuthConfigured: offlineConfigured,
      requiredScopes: GOOGLE_REQUIRED_OAUTH_SCOPES,
      webhookUrl: `${getBasePublicUrl(req)}/api/v1/webhooks/google/calendar`,
      redirectUri: offlineConfigured ? getGoogleOAuthRedirectUri() : undefined,
    });
  });

  app.get('/api/v1/google/drive/connection', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const { connection, scope } = getEffectiveGoogleConnection(tenantId, userId);
    res.json({
      connection: toPublicConnection(connection, scope === 'none' ? undefined : scope),
      connectionScope: scope,
      offlineOAuthConfigured: isOfflineGoogleOAuthConfigured(),
    });
  });

  app.post('/api/v1/google/drive/disconnect', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    clearEphemeralUserGoogleToken(tenantId, userId);
    disconnectUserGoogleConnection(tenantId, userId);
    auditLogger(tenantId, req.auth!.name, 'Disconnected personal Google Drive connection', 'integration', 'google_drive');
    res.json({ ok: true, connection: toPublicConnection(getUserGoogleConnection(tenantId, userId), 'user') });
  });

  app.post('/api/v1/google/connection/sync-session', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const body = req.body || {};
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : undefined;
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : undefined;
    const photoUrl = typeof body.photoUrl === 'string' && isSafeHttpUrl(body.photoUrl) ? body.photoUrl : undefined;
    const grantedScopes = Array.isArray(body.grantedScopes)
      ? body.grantedScopes.map(String).filter(Boolean)
      : GOOGLE_REQUIRED_OAUTH_SCOPES;

    // Always track per-user Drive/Workspace connection metadata
    const existingUser = getUserGoogleConnection(tenantId, userId);
    const updatedUser = upsertUserGoogleConnection(tenantId, userId, {
      status: 'connected',
      authMode: existingUser?.refreshTokenEnc ? 'offline_oauth' : 'browser_session',
      email: email || existingUser?.email,
      displayName: displayName || existingUser?.displayName,
      photoUrl: photoUrl || existingUser?.photoUrl,
      grantedScopes: Array.from(new Set([...(existingUser?.grantedScopes || []), ...grantedScopes])),
      connectedAt: existingUser?.connectedAt || new Date().toISOString(),
      lastError: undefined,
    });

    // Preserve tenant-level Workspace sync for users with settings:manage permission
    let updatedTenant = getGoogleConnection(tenantId);
    if (hasPermission(req.auth!, 'settings:manage')) {
      const existing = updatedTenant;
      updatedTenant = upsertGoogleConnection(tenantId, {
        status: 'connected',
        authMode: existing?.refreshTokenEnc ? 'offline_oauth' : 'browser_session',
        email: email || existing?.email,
        displayName: displayName || existing?.displayName,
        photoUrl: photoUrl || existing?.photoUrl,
        grantedScopes: Array.from(new Set([...(existing?.grantedScopes || []), ...grantedScopes])),
        connectedAt: existing?.connectedAt || new Date().toISOString(),
        lastError: undefined,
      });
    }

    const { connection: effectiveRaw, scope: connectionScope } = getEffectiveGoogleConnection(tenantId, userId);
    const effectiveConnection = toPublicConnection(effectiveRaw, connectionScope === 'none' ? undefined : connectionScope);
    res.json({
      connection: toPublicConnection(updatedTenant, 'tenant'),
      userConnection: toPublicConnection(updatedUser, 'user'),
      effectiveConnection,
      connectionScope,
      services: computeGoogleServicesAvailability(effectiveConnection),
    });
  });

  app.post('/api/v1/google/disconnect', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const requestedScope = typeof req.body?.scope === 'string' ? req.body.scope.toLowerCase() : 'all';
    clearEphemeralUserGoogleToken(tenantId, userId);
    disconnectUserGoogleConnection(tenantId, userId);
    const shouldDisconnectTenant = hasPermission(req.auth!, 'settings:manage') && requestedScope !== 'user';
    if (shouldDisconnectTenant) {
      disconnectGoogleConnection(tenantId);
    }
    auditLogger(
      tenantId,
      req.auth!.name,
      shouldDisconnectTenant ? 'Disconnected unified Google Account (workspace & personal)' : 'Disconnected personal Google Account',
      'integration',
      'google'
    );
    recordCalendarLog({
      tenantId,
      category: 'oauth',
      status: 'ok',
      message: `Google account disconnected by ${req.auth!.name} (${shouldDisconnectTenant ? 'workspace & personal' : 'personal'}).`,
    });
    const { connection: effectiveRaw, scope: connectionScope } = getEffectiveGoogleConnection(tenantId, userId);
    const effectiveConnection = toPublicConnection(effectiveRaw, connectionScope === 'none' ? undefined : connectionScope);
    res.json({
      ok: true,
      connection: toPublicConnection(getGoogleConnection(tenantId), 'tenant'),
      userConnection: toPublicConnection(getUserGoogleConnection(tenantId, userId), 'user'),
      effectiveConnection,
      connectionScope,
      services: computeGoogleServicesAvailability(effectiveConnection),
    });
  });

  // Server-Side Google OAuth (for full offline refresh token + Drive-first background scheduling & sync)
  app.get('/api/v1/google/oauth/start', requireAuth, (req: Request, res: Response) => {
    const rawScope = String(req.query.scope || '').toLowerCase();
    const canManageSettings = hasPermission(req.auth!, 'settings:manage');
    let requestedScope: 'user' | 'tenant';
    if (rawScope === 'user') {
      requestedScope = 'user';
    } else if (rawScope === 'tenant') {
      if (!canManageSettings) {
        return res.status(403).json({ error: 'Insufficient permissions for workspace-level Google OAuth.' });
      }
      requestedScope = 'tenant';
    } else {
      requestedScope = canManageSettings ? 'tenant' : 'user';
    }
    if (!isOfflineGoogleOAuthConfigured()) {
      return res.status(400).json({
        error:
          'Server-side offline Google OAuth is not configured (missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / PUBLIC_APP_URL). You can still connect interactively via Google Sign-In.',
      });
    }
    const secret = resolveOAuthStateSecret(deps.sessionSecret);
    if (!secret) {
      return res.status(503).json({
        error: 'Server AUTH_SESSION_SECRET is missing. Offline Google OAuth state signing is disabled until configured.',
      });
    }
    const redirectUri = getGoogleOAuthRedirectUri();
    if (process.env.NODE_ENV === 'production' && !redirectUri.startsWith('https://')) {
      return res.status(400).json({ error: 'GOOGLE_REDIRECT_URI / PUBLIC_APP_URL must use HTTPS in production.' });
    }
    const rawReturnTo = typeof req.query.returnTo === 'string' ? req.query.returnTo.trim() : '';
    const safeReturnTo =
      rawReturnTo && rawReturnTo.startsWith('/app') && !rawReturnTo.startsWith('//') && !rawReturnTo.includes('\\')
        ? rawReturnTo.slice(0, 200)
        : undefined;
    const tenantId = req.auth!.tenantId;
    const statePayload = Buffer.from(
      JSON.stringify({
        tenantId,
        userId: req.auth!.id,
        scope: requestedScope,
        ...(safeReturnTo ? { returnTo: safeReturnTo } : {}),
        ts: Date.now(),
        nonce: crypto.randomBytes(8).toString('hex'),
      })
    ).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(statePayload).digest('base64url');
    const params = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!.trim(),
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: GOOGLE_REQUIRED_OAUTH_SCOPES.join(' '),
      access_type: 'offline',
      include_granted_scopes: 'true',
      prompt: 'consent',
      state: `${statePayload}.${sig}`,
    });
    const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    res.json({ authUrl, url: authUrl });
  });

  app.get('/api/v1/google/oauth/callback', async (req: Request, res: Response) => {
    try {
      const code = String(req.query.code || '');
      const stateRaw = String(req.query.state || '');
      if (!code || !stateRaw.includes('.')) {
        return res.status(400).send('Invalid Google OAuth callback parameters.');
      }
      const secret = resolveOAuthStateSecret(deps.sessionSecret);
      if (!secret) {
        return res.status(503).send('Server AUTH_SESSION_SECRET is not configured.');
      }
      const [payloadB64, sig] = stateRaw.split('.');
      const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
      if (sig.length !== expectedSig.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) {
        return res.status(400).send('Invalid OAuth state signature.');
      }
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
        tenantId: string;
        userId?: string;
        scope?: 'user' | 'tenant';
        returnTo?: string;
        ts: number;
      };
      if (!parsed.tenantId || Date.now() - parsed.ts > 15 * 60_000) {
        return res.status(400).send('OAuth state expired. Please retry.');
      }

      const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: process.env.GOOGLE_CLIENT_ID!.trim(),
          client_secret: process.env.GOOGLE_CLIENT_SECRET!.trim(),
          redirect_uri: getGoogleOAuthRedirectUri(),
          grant_type: 'authorization_code',
        }).toString(),
      });
      if (!tokenRes.ok) {
        return res.status(400).send('Failed to exchange Google OAuth authorization code.');
      }
      const tok = (await tokenRes.json()) as {
        access_token: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
      };
      let email: string | undefined;
      let displayName: string | undefined;
      let photoUrl: string | undefined;
      const profileRes = await fetchImpl('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${tok.access_token}` },
      });
      if (profileRes.ok) {
        const prof = (await profileRes.json()) as { email?: string; name?: string; picture?: string };
        email = prof.email?.toLowerCase();
        displayName = prof.name;
        photoUrl = prof.picture;
      }

      const expiresAtIso = new Date(Date.now() + (tok.expires_in || 3600) * 1000).toISOString();
      const grantedScopes = tok.scope ? tok.scope.split(/\s+/).filter(Boolean) : GOOGLE_REQUIRED_OAUTH_SCOPES;
      const nowIso = new Date().toISOString();

      // Always store per-user Drive connection when userId is present in signed OAuth state
      if (parsed.userId) {
        const existingUser = getUserGoogleConnection(parsed.tenantId, parsed.userId);
        const emailChanged = Boolean(email && existingUser?.email && email !== existingUser.email);
        upsertUserGoogleConnection(parsed.tenantId, parsed.userId, {
          status: 'connected',
          authMode: 'offline_oauth',
          accessTokenEnc: encryptGoogleToken(tok.access_token),
          ...(tok.refresh_token
            ? { refreshTokenEnc: encryptGoogleToken(tok.refresh_token) }
            : existingUser?.refreshTokenEnc
              ? { refreshTokenEnc: existingUser.refreshTokenEnc }
              : {}),
          tokenExpiresAt: expiresAtIso,
          grantedScopes,
          email: email || existingUser?.email,
          displayName: displayName || existingUser?.displayName,
          photoUrl: photoUrl || existingUser?.photoUrl,
          ...(emailChanged ? { contentFolderId: undefined, contentFolderName: undefined, contentFolderCheckedAt: undefined } : {}),
          connectedAt: existingUser?.connectedAt || nowIso,
          lastError: undefined,
        });
      }

      // Preserve tenant-level Workspace connection for workspace-scoped OAuth
      if (parsed.scope !== 'user') {
        const existing = getGoogleConnection(parsed.tenantId);
        const emailChanged = Boolean(email && existing?.email && email !== existing.email);
        upsertGoogleConnection(parsed.tenantId, {
          status: 'connected',
          authMode: 'offline_oauth',
          accessTokenEnc: encryptGoogleToken(tok.access_token),
          ...(tok.refresh_token
            ? { refreshTokenEnc: encryptGoogleToken(tok.refresh_token) }
            : existing?.refreshTokenEnc
              ? { refreshTokenEnc: existing.refreshTokenEnc }
              : {}),
          tokenExpiresAt: expiresAtIso,
          grantedScopes,
          email: email || existing?.email,
          displayName: displayName || existing?.displayName,
          photoUrl: photoUrl || existing?.photoUrl,
          ...(emailChanged ? { contentFolderId: undefined, contentFolderName: undefined, contentFolderCheckedAt: undefined } : {}),
          connectedAt: existing?.connectedAt || nowIso,
          lastError: undefined,
        });
      }

      recordCalendarLog({
        tenantId: parsed.tenantId,
        category: 'oauth',
        status: 'ok',
        message: `Connected Google account (${email || 'unknown'}) [${parsed.scope === 'user' ? 'user Drive' : 'workspace'}] with offline background sync.`,
      });
      const redirectTarget =
        parsed.returnTo && parsed.returnTo.startsWith('/app') && !parsed.returnTo.startsWith('//')
          ? parsed.returnTo
          : '/app?settingsTab=integrations&googleStatus=connected';
      res.redirect(redirectTarget);
    } catch (err) {
      console.error('[Google OAuth Callback Error]', err);
      res.status(500).send('Unable to complete Google OAuth authorization.');
    }
  });

  // ==================== OVERVIEW & BOOTSTRAP ====================

  app.get('/api/v1/calendar/overview', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const tenant = storeGetter().tenants.find((t) => t.id === tenantId);
    ensureDefaultCalendarForTenant(tenantId, tenant?.timezone || 'Africa/Cairo');

    const appointments = listAppointments(tenantId).map(toPublicAppointment);
    const nowMs = Date.now();
    const todayKey = new Date().toISOString().slice(0, 10);

    const calendars = listCalendars(tenantId);
    const pages = listBookingPages(tenantId);
    const services = listBookingServices(tenantId);
    const reminders = listReminders(tenantId);
    const { connection: effectiveConn, scope: effectiveScope } = getEffectiveGoogleConnection(tenantId, req.auth!.id);

    const overview: CalendarEcosystemOverview = {
      todayCount: appointments.filter((a) => a.startTime.slice(0, 10) === todayKey && a.status !== 'cancelled').length,
      upcomingCount: appointments.filter((a) => Date.parse(a.startTime) >= nowMs && a.status !== 'cancelled' && a.status !== 'completed').length,
      pendingCount: appointments.filter((a) => a.status === 'pending').length,
      completedCount: appointments.filter((a) => a.status === 'completed').length,
      cancelledCount: appointments.filter((a) => a.status === 'cancelled').length,
      noShowCount: appointments.filter((a) => a.status === 'no_show').length,
      activeBookingPages: pages.filter((p) => p.status === 'published').length,
      activeServices: services.filter((s) => s.active).length,
      syncedCalendarsCount: calendars.filter((c) => c.syncEnabled && c.googleCalendarId).length,
      conflictCount: appointments.filter((a) => a.syncStatus === 'conflict').length,
      pendingRemindersCount: reminders.filter((r) => r.status === 'pending').length,
      failedRemindersCount: reminders.filter((r) => r.status === 'failed').length,
      connection: toPublicConnection(effectiveConn, effectiveScope === 'none' ? undefined : effectiveScope),
      upcomingAppointments: appointments
        .filter((a) => Date.parse(a.endTime) >= nowMs && a.status !== 'cancelled')
        .slice(0, 8),
      recentLogs: listCalendarLogs(tenantId, 20),
    };
    res.json(overview);
  });

  // ==================== CALENDARS CRUD ====================

  app.get('/api/v1/calendar/calendars', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const tenant = storeGetter().tenants.find((t) => t.id === tenantId);
    ensureDefaultCalendarForTenant(tenantId, tenant?.timezone || 'Africa/Cairo');
    const calendars = listCalendars(tenantId);
    const channels = listWebhookChannels(tenantId);
    res.json({ calendars, webhookChannels: channels });
  });

  app.post('/api/v1/calendar/calendars', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Calendar name is required.' });
    const nowIso = new Date().toISOString();
    const cal: MarkaCalendar = {
      id: `cal_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      name,
      description: b.description ? String(b.description).trim() : undefined,
      color: typeof b.color === 'string' ? b.color : '#F4B731',
      timezone: typeof b.timezone === 'string' && b.timezone ? b.timezone : 'Africa/Cairo',
      isDefault: Boolean(b.isDefault),
      active: b.active !== false,
      googleCalendarId: b.googleCalendarId ? String(b.googleCalendarId).trim() : undefined,
      googleCalendarSummary: b.googleCalendarSummary ? String(b.googleCalendarSummary).trim() : undefined,
      syncDirection: b.syncDirection || 'none',
      syncEnabled: Boolean(b.syncEnabled && b.googleCalendarId),
      assignmentMode: b.assignmentMode === 'round_robin_ready' ? 'round_robin_ready' : 'manual',
      lastSyncStatus: 'idle',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    saveCalendar(cal);
    ensureDefaultAvailability(tenantId, cal.id, cal.timezone);
    auditLogger(tenantId, req.auth!.name, `Created calendar ${cal.name}`, 'calendar', cal.id);
    res.status(201).json({ calendar: cal });
  });

  app.patch('/api/v1/calendar/calendars/:id', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const cal = getCalendar(tenantId, req.params.id);
    if (!cal) return res.status(404).json({ error: 'Calendar not found.' });
    const b = req.body || {};
    if (typeof b.name === 'string' && b.name.trim()) cal.name = b.name.trim();
    if (typeof b.description === 'string') cal.description = b.description.trim();
    if (typeof b.color === 'string') cal.color = b.color;
    if (typeof b.timezone === 'string' && b.timezone) cal.timezone = b.timezone;
    if (typeof b.active === 'boolean') cal.active = b.active;
    if (typeof b.isDefault === 'boolean') cal.isDefault = b.isDefault;
    if ('googleCalendarId' in b) cal.googleCalendarId = b.googleCalendarId ? String(b.googleCalendarId).trim() : undefined;
    if ('googleCalendarSummary' in b) cal.googleCalendarSummary = b.googleCalendarSummary ? String(b.googleCalendarSummary).trim() : undefined;
    if (typeof b.syncDirection === 'string') cal.syncDirection = b.syncDirection as MarkaCalendar['syncDirection'];
    if (typeof b.syncEnabled === 'boolean') cal.syncEnabled = b.syncEnabled && Boolean(cal.googleCalendarId);
    if (b.assignmentMode === 'manual' || b.assignmentMode === 'round_robin_ready') cal.assignmentMode = b.assignmentMode;
    cal.updatedAt = new Date().toISOString();
    saveCalendar(cal);
    res.json({ calendar: cal });
  });

  app.delete('/api/v1/calendar/calendars/:id', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const ok = deleteCalendar(tenantId, req.params.id);
    if (!ok) return res.status(404).json({ error: 'Calendar not found.' });
    auditLogger(tenantId, req.auth!.name, `Deleted calendar ${req.params.id}`, 'calendar', req.params.id);
    res.json({ ok: true });
  });

  // ==================== GOOGLE CALENDAR SYNC ====================

  app.get('/api/v1/calendar/google/calendars', requireAuth, async (req: Request, res: Response) => {
    try {
      const tok = await resolveUnifiedRequestGoogleToken(req);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });
      const items = await listGoogleCalendars(tok.token, fetchImpl);
      res.json({ calendars: items, authMode: tok.authMode });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to list Google Calendars.' });
    }
  });

  app.post('/api/v1/calendar/calendars/:id/sync', requireAuth, requirePerm('settings:manage'), async (req: Request, res: Response) => {
    try {
      const tenantId = req.auth!.tenantId;
      const cal = getCalendar(tenantId, req.params.id);
      if (!cal) return res.status(404).json({ error: 'Calendar not found.' });
      if (!cal.googleCalendarId) return res.status(400).json({ error: 'Link a Google Calendar first.' });
      const tok = await resolveUnifiedRequestGoogleToken(req);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });

      let pulled = { syncedCount: 0, deletedCount: 0, conflictsCount: 0, usedFullSync: false };
      if (cal.syncDirection === 'read_only' || cal.syncDirection === 'bidirectional') {
        pulled = await syncGoogleCalendarIncremental({
          tenantId,
          calendarId: cal.id,
          googleCalendarId: cal.googleCalendarId,
          accessToken: tok.token,
          fullResync: Boolean(req.body?.fullResync),
          fetchImpl,
          onAppointmentEvent: (evt, payload, idemKey) => emitCalendarWorkflowEvent(tenantId, evt, payload, idemKey),
        });
      }

      let pushedCount = 0;
      if (cal.syncDirection === 'write_only' || cal.syncDirection === 'bidirectional') {
        const toPush = listAppointments(tenantId, { calendarId: cal.id }).filter(
          (a) => a.syncStatus === 'pending' || a.syncStatus === 'local_only' || a.syncStatus === 'error'
        );
        for (const apt of toPush) {
          if (apt.status === 'cancelled' && apt.externalGoogleEventId) {
            await deleteGoogleCalendarEvent({
              googleCalendarId: cal.googleCalendarId,
              externalEventId: apt.externalGoogleEventId,
              accessToken: tok.token,
              fetchImpl,
            });
          } else if (apt.status !== 'cancelled') {
            const pushed = await pushAppointmentToGoogleCalendar({
              tenantId,
              appointment: apt,
              googleCalendarId: cal.googleCalendarId,
              accessToken: tok.token,
              fetchImpl,
            });
            apt.externalGoogleEventId = pushed.externalEventId;
            apt.externalGoogleCalendarId = cal.googleCalendarId;
            apt.externalGoogleEtag = pushed.etag;
            if (pushed.meetLink) apt.meetLink = pushed.meetLink;
          }
          apt.syncStatus = 'synced';
          apt.syncError = undefined;
          apt.lastSyncedAt = new Date().toISOString();
          saveAppointment(apt);
          pushedCount += 1;
        }
      }

      cal.lastSyncAt = new Date().toISOString();
      cal.lastSyncStatus = pulled.conflictsCount > 0 ? 'conflict' : 'ok';
      cal.lastSyncError = undefined;
      saveCalendar(cal);
      upsertGoogleConnection(tenantId, { lastSyncAt: cal.lastSyncAt, lastError: undefined });
      publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'calendar' } });

      res.json({
        ok: true,
        pulled: pulled.syncedCount,
        pushed: pushedCount,
        conflicts: pulled.conflictsCount,
        fullResyncTriggered: pulled.usedFullSync,
        errors: [],
        calendar: cal,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Calendar sync failed.';
      const cal = getCalendar(req.auth!.tenantId, req.params.id);
      if (cal) {
        cal.lastSyncStatus = 'error';
        cal.lastSyncError = msg;
        saveCalendar(cal);
      }
      res.status(502).json({ error: msg });
    }
  });

  app.post('/api/v1/calendar/calendars/:id/watch', requireAuth, requirePerm('settings:manage'), async (req: Request, res: Response) => {
    try {
      const tenantId = req.auth!.tenantId;
      const cal = getCalendar(tenantId, req.params.id);
      if (!cal || !cal.googleCalendarId) return res.status(400).json({ error: 'Calendar must be linked to Google Calendar.' });
      const tok = await resolveUnifiedRequestGoogleToken(req);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });
      const address = `${getBasePublicUrl(req)}/api/v1/webhooks/google/calendar`;
      if (!address.startsWith('https://')) {
        return res.status(400).json({ error: 'Google Calendar webhooks require an HTTPS public URL.' });
      }
      const ch = await createGoogleCalendarWatchChannel({
        tenantId,
        calendarId: cal.id,
        googleCalendarId: cal.googleCalendarId,
        webhookAddress: address,
        accessToken: tok.token,
        fetchImpl,
      });
      res.status(201).json({
        channel: {
          id: ch.id,
          calendarId: ch.calendarId,
          googleCalendarId: ch.googleCalendarId,
          address: ch.address,
          expiration: ch.expiration,
          active: ch.active,
        },
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to enable webhook watch.' });
    }
  });

  // Google Calendar Push Notification Webhook (enqueues durable pull job so retries survive restarts)
  app.post('/api/v1/webhooks/google/calendar', async (req: Request, res: Response) => {
    const channelId = String(req.header('X-Goog-Channel-ID') || '');
    const channelToken = String(req.header('X-Goog-Channel-Token') || '');
    const resourceState = String(req.header('X-Goog-Resource-State') || '');
    const channel = getWebhookChannelById(channelId);
    if (!channel || !channel.active || !verifySecretTokenHash(channelToken, channel.tokenHash)) {
      return res.status(401).json({ error: 'Invalid webhook channel credentials.' });
    }
    res.status(200).send('OK');
    if (resourceState === 'sync') return;
    // Queue durable pull job first so restarts/quota failures never lose notifications
    enqueuePullCalendarJob(channel.tenantId, channel.calendarId, false);
    try {
      const tok = await resolveTenantGoogleAccessToken(channel.tenantId, undefined, fetchImpl);
      if (!tok.token) return;
      await syncGoogleCalendarIncremental({
        tenantId: channel.tenantId,
        calendarId: channel.calendarId,
        googleCalendarId: channel.googleCalendarId,
        accessToken: tok.token,
        fetchImpl,
        onAppointmentEvent: (evt, payload, idemKey) => emitCalendarWorkflowEvent(channel.tenantId, evt, payload, idemKey),
      });
      publishRealtimeEvent({ tenantId: channel.tenantId, type: 'resync', payload: { resource: 'calendar' } });
    } catch (err) {
      recordCalendarLog({
        tenantId: channel.tenantId,
        category: 'webhook',
        status: 'error',
        message: err instanceof Error ? err.message : 'Webhook sync failed; retry queued.',
        entityId: channel.calendarId,
      });
    }
  });

  // ==================== SERVICES CRUD ====================

  app.get('/api/v1/calendar/services', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const calendarId = typeof req.query.calendarId === 'string' ? req.query.calendarId : undefined;
    res.json({ services: listBookingServices(tenantId, calendarId) });
  });

  app.post('/api/v1/calendar/services', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const tenant = storeGetter().tenants.find((t) => t.id === tenantId);
    const defaultCal = ensureDefaultCalendarForTenant(tenantId, tenant?.timezone || 'Africa/Cairo');
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Service name is required.' });
    const nowIso = new Date().toISOString();
    const service: BookingService = {
      id: `srv_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      calendarId: String(b.calendarId || defaultCal.id),
      name,
      description: b.description ? String(b.description).trim() : undefined,
      durationMinutes: Math.max(5, Math.min(480, Number(b.durationMinutes || 30))),
      bufferBeforeMinutes: Math.max(0, Math.min(180, Number(b.bufferBeforeMinutes || 0))),
      bufferAfterMinutes: Math.max(0, Math.min(180, Number(b.bufferAfterMinutes || 0))),
      price: b.price !== undefined && b.price !== '' ? Number(b.price) : undefined,
      currency: typeof b.currency === 'string' ? b.currency : tenant?.currency || 'EGP',
      color: typeof b.color === 'string' ? b.color : '#F4B731',
      locationType: b.locationType || 'online',
      locationValue: b.locationValue ? String(b.locationValue).trim() : undefined,
      active: b.active !== false,
      reminderOffsetsMinutes: Array.isArray(b.reminderOffsetsMinutes) ? b.reminderOffsetsMinutes.map(Number).filter((n: number) => n > 0) : [1440, 60],
      reminderChannels: Array.isArray(b.reminderChannels) ? b.reminderChannels : ['email', 'whatsapp'],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    saveBookingService(service);
    res.status(201).json({ service });
  });

  app.patch('/api/v1/calendar/services/:id', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const service = getBookingService(tenantId, req.params.id);
    if (!service) return res.status(404).json({ error: 'Service not found.' });
    const b = req.body || {};
    if (typeof b.name === 'string' && b.name.trim()) service.name = b.name.trim();
    if (typeof b.description === 'string') service.description = b.description.trim();
    if (typeof b.calendarId === 'string' && b.calendarId) service.calendarId = b.calendarId;
    if (b.durationMinutes !== undefined) service.durationMinutes = Math.max(5, Math.min(480, Number(b.durationMinutes)));
    if (b.bufferBeforeMinutes !== undefined) service.bufferBeforeMinutes = Math.max(0, Math.min(180, Number(b.bufferBeforeMinutes)));
    if (b.bufferAfterMinutes !== undefined) service.bufferAfterMinutes = Math.max(0, Math.min(180, Number(b.bufferAfterMinutes)));
    if (b.price !== undefined) service.price = b.price === '' || b.price === null ? undefined : Number(b.price);
    if (typeof b.currency === 'string') service.currency = b.currency;
    if (typeof b.color === 'string') service.color = b.color;
    if (typeof b.locationType === 'string') service.locationType = b.locationType as BookingService['locationType'];
    if (typeof b.locationValue === 'string') service.locationValue = b.locationValue.trim();
    if (typeof b.active === 'boolean') service.active = b.active;
    if (Array.isArray(b.reminderOffsetsMinutes)) service.reminderOffsetsMinutes = b.reminderOffsetsMinutes.map(Number).filter((n: number) => n > 0);
    if (Array.isArray(b.reminderChannels)) service.reminderChannels = b.reminderChannels as ReminderChannel[];
    service.updatedAt = new Date().toISOString();
    saveBookingService(service);
    res.json({ service });
  });

  app.delete('/api/v1/calendar/services/:id', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    if (!deleteBookingService(req.auth!.tenantId, req.params.id)) {
      return res.status(404).json({ error: 'Service not found.' });
    }
    auditLogger(req.auth!.tenantId, req.auth!.name, `Deleted service ${req.params.id}`, 'booking_service', req.params.id);
    res.json({ ok: true });
  });

  // ==================== AVAILABILITY & TEAM ====================

  app.get('/api/v1/calendar/availability/:calendarId', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const cal = getCalendar(tenantId, req.params.calendarId);
    if (!cal) return res.status(404).json({ error: 'Calendar not found.' });
    const avail = ensureDefaultAvailability(tenantId, cal.id, cal.timezone);
    res.json({ availability: avail });
  });

  app.put('/api/v1/calendar/availability/:calendarId', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const cal = getCalendar(tenantId, req.params.calendarId);
    if (!cal) return res.status(404).json({ error: 'Calendar not found.' });
    const existing = ensureDefaultAvailability(tenantId, cal.id, cal.timezone);
    const b = req.body || {};
    const updated: CalendarAvailability = {
      ...existing,
      timezone: typeof b.timezone === 'string' && b.timezone ? b.timezone : existing.timezone,
      weeklyRules: Array.isArray(b.weeklyRules) ? b.weeklyRules : existing.weeklyRules,
      dateOverrides: Array.isArray(b.dateOverrides) ? b.dateOverrides : existing.dateOverrides,
      minNoticeMinutes: b.minNoticeMinutes !== undefined ? Math.max(0, Number(b.minNoticeMinutes)) : existing.minNoticeMinutes,
      maxAdvanceDays: b.maxAdvanceDays !== undefined ? Math.max(1, Number(b.maxAdvanceDays)) : existing.maxAdvanceDays,
      dailyBookingLimit: b.dailyBookingLimit !== undefined ? Math.max(0, Number(b.dailyBookingLimit)) : existing.dailyBookingLimit,
      slotIntervalMinutes: b.slotIntervalMinutes !== undefined ? Math.max(5, Math.min(240, Number(b.slotIntervalMinutes))) : existing.slotIntervalMinutes,
      updatedAt: new Date().toISOString(),
    };
    saveAvailability(updated);
    res.json({ availability: updated });
  });

  app.get('/api/v1/calendar/team', requireAuth, (req: Request, res: Response) => {
    const calendarId = typeof req.query.calendarId === 'string' ? req.query.calendarId : undefined;
    res.json({ members: listTeamMembers(req.auth!.tenantId, calendarId) });
  });

  app.post('/api/v1/calendar/team', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const b = req.body || {};
    if (!b.calendarId || !b.name || !b.email) {
      return res.status(400).json({ error: 'calendarId, name, and email are required.' });
    }
    const nowIso = new Date().toISOString();
    const member: CalendarTeamMember = {
      id: `ctm_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      calendarId: String(b.calendarId),
      userId: String(b.userId || `u_${crypto.randomBytes(4).toString('hex')}`),
      name: String(b.name).trim(),
      email: String(b.email).trim().toLowerCase(),
      role: String(b.role || 'member'),
      active: b.active !== false,
      weight: Math.max(1, Number(b.weight || 1)),
      googleCalendarId: b.googleCalendarId ? String(b.googleCalendarId).trim() : undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    saveTeamMember(member);
    res.status(201).json({ member });
  });

  app.delete('/api/v1/calendar/team/:id', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    if (!deleteTeamMember(req.auth!.tenantId, req.params.id)) {
      return res.status(404).json({ error: 'Team member not found.' });
    }
    auditLogger(req.auth!.tenantId, req.auth!.name, `Removed calendar team member ${req.params.id}`, 'calendar_team', req.params.id);
    res.json({ ok: true });
  });

  // ==================== BOOKING PAGES CRUD ====================

  app.get('/api/v1/booking-pages', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const pages = listBookingPages(tenantId);
    const base = getBasePublicUrl(req);
    res.json({
      pages: pages.map((p) => ({
        ...p,
        publicUrl: `${base}/book/${encodeURIComponent(p.tenantSlug)}/${encodeURIComponent(p.slug)}`,
      })),
    });
  });

  app.post('/api/v1/booking-pages', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const limitCheck = canConsumeResource(store, tenantId, 'bookingPages');
    if (!limitCheck.allowed) {
      return res.status(limitCheck.statusCode).json({
        error: limitCheck.message,
        code: limitCheck.code,
        resource: limitCheck.resource,
        used: limitCheck.used,
        limit: limitCheck.limit,
        planId: limitCheck.planId,
      });
    }
    const tenant = store.tenants.find((t) => t.id === tenantId);
    const defaultCal = ensureDefaultCalendarForTenant(tenantId, tenant?.timezone || 'Africa/Cairo');
    const b = req.body || {};
    const title = String(b.title || '').trim();
    if (!title) return res.status(400).json({ error: 'Booking page title is required.' });
    const slug = slugifyText(b.slug || title);
    const nowIso = new Date().toISOString();
    const page: BookingPage = {
      id: `bp_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      tenantSlug: tenant?.slug || tenantId,
      slug,
      title,
      subtitle: b.subtitle ? String(b.subtitle).trim() : undefined,
      description: b.description ? String(b.description).trim() : undefined,
      calendarId: String(b.calendarId || defaultCal.id),
      serviceIds: Array.isArray(b.serviceIds) ? b.serviceIds.map(String) : [],
      status: b.status === 'published' ? 'published' : 'draft',
      timezone: typeof b.timezone === 'string' && b.timezone ? b.timezone : defaultCal.timezone,
      language: b.language === 'ar' ? 'ar' : 'en',
      branding: {
        primaryColor: typeof b.branding?.primaryColor === 'string' ? b.branding.primaryColor : '#F4B731',
        logoUrl: isSafeHttpUrl(b.branding?.logoUrl) ? b.branding?.logoUrl : tenant?.logoUrl,
        coverImageUrl: isSafeHttpUrl(b.branding?.coverImageUrl) ? b.branding?.coverImageUrl : undefined,
        welcomeMessage: b.branding?.welcomeMessage || '',
        confirmationMessage: b.branding?.confirmationMessage || 'Your appointment is confirmed! We look forward to speaking with you.',
        companyDisplayName: b.branding?.companyDisplayName || tenant?.name || 'MARKA',
      },
      customFields: Array.isArray(b.customFields) ? b.customFields : [],
      policies: {
        cancellationNoticeHours: Number(b.policies?.cancellationNoticeHours ?? 12),
        rescheduleAllowed: b.policies?.rescheduleAllowed !== false,
        cancelAllowed: b.policies?.cancelAllowed !== false,
        requireConfirmation: Boolean(b.policies?.requireConfirmation),
        consentRequired: Boolean(b.policies?.consentRequired),
        consentLabel: b.policies?.consentLabel || 'I agree to receive appointment reminders.',
        spamHoneypotEnabled: b.policies?.spamHoneypotEnabled !== false,
        cancellationPolicyText: b.policies?.cancellationPolicyText || '',
        autoCreateGoogleEvent: b.policies?.autoCreateGoogleEvent !== false,
        autoCreateMeetLink: Boolean(b.policies?.autoCreateMeetLink),
      },
      totalBookings: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    saveBookingPage(page);
    res.status(201).json({ page });
  });

  app.patch('/api/v1/booking-pages/:id', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const page = getBookingPage(tenantId, req.params.id);
    if (!page) return res.status(404).json({ error: 'Booking page not found.' });
    const b = req.body || {};
    if (typeof b.title === 'string' && b.title.trim()) page.title = b.title.trim();
    if (typeof b.slug === 'string' && b.slug.trim()) page.slug = slugifyText(b.slug);
    if (typeof b.subtitle === 'string') page.subtitle = b.subtitle.trim();
    if (typeof b.description === 'string') page.description = b.description.trim();
    if (typeof b.calendarId === 'string' && b.calendarId) page.calendarId = b.calendarId;
    if (Array.isArray(b.serviceIds)) page.serviceIds = b.serviceIds.map(String);
    if (b.status === 'draft' || b.status === 'published') page.status = b.status;
    if (typeof b.timezone === 'string' && b.timezone) page.timezone = b.timezone;
    if (b.language === 'en' || b.language === 'ar') page.language = b.language;
    if (b.branding && typeof b.branding === 'object') {
      page.branding = {
        ...page.branding,
        ...b.branding,
        ...(b.branding.logoUrl && !isSafeHttpUrl(b.branding.logoUrl) ? { logoUrl: page.branding.logoUrl } : {}),
        ...(b.branding.coverImageUrl && !isSafeHttpUrl(b.branding.coverImageUrl) ? { coverImageUrl: page.branding.coverImageUrl } : {}),
      };
    }
    if (Array.isArray(b.customFields)) page.customFields = b.customFields;
    if (b.policies && typeof b.policies === 'object') {
      page.policies = { ...page.policies, ...b.policies };
    }
    page.updatedAt = new Date().toISOString();
    saveBookingPage(page);
    res.json({ page });
  });

  app.post('/api/v1/booking-pages/:id/duplicate', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const limitCheck = canConsumeResource(storeGetter(), tenantId, 'bookingPages');
    if (!limitCheck.allowed) {
      return res.status(limitCheck.statusCode).json({
        error: limitCheck.message,
        code: limitCheck.code,
        resource: limitCheck.resource,
        used: limitCheck.used,
        limit: limitCheck.limit,
        planId: limitCheck.planId,
      });
    }
    const orig = getBookingPage(tenantId, req.params.id);
    if (!orig) return res.status(404).json({ error: 'Booking page not found.' });
    const nowIso = new Date().toISOString();
    const copy: BookingPage = {
      ...structuredClone(orig),
      id: `bp_${crypto.randomBytes(6).toString('hex')}`,
      title: `${orig.title} (Copy)`,
      slug: `${orig.slug}-copy-${crypto.randomBytes(2).toString('hex')}`,
      status: 'draft',
      totalBookings: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    saveBookingPage(copy);
    res.status(201).json({ page: copy });
  });

  app.delete('/api/v1/booking-pages/:id', requireAuth, requirePerm('settings:manage'), (req: Request, res: Response) => {
    if (!deleteBookingPage(req.auth!.tenantId, req.params.id)) {
      return res.status(404).json({ error: 'Booking page not found.' });
    }
    auditLogger(req.auth!.tenantId, req.auth!.name, `Deleted booking page ${req.params.id}`, 'booking_page', req.params.id);
    res.json({ ok: true });
  });

  // ==================== APPOINTMENTS CRUD ====================

  app.get('/api/v1/calendar/appointments', requireAuth, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const appointments = listAppointments(tenantId, {
      calendarId: typeof req.query.calendarId === 'string' ? req.query.calendarId : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      assignedUserId: typeof req.query.assignedUserId === 'string' ? req.query.assignedUserId : undefined,
      contactId: typeof req.query.contactId === 'string' ? req.query.contactId : undefined,
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
    }).map(toPublicAppointment);

    const externalEvents = listExternalEvents(tenantId, {
      calendarId: typeof req.query.calendarId === 'string' ? req.query.calendarId : undefined,
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
    }).filter((e) => !e.originAppointmentId); // hide duplicates of MARKA-originated events

    const reminders = listReminders(tenantId);
    res.json({ appointments, externalEvents, reminders });
  });

  app.post('/api/v1/calendar/appointments', requireAuth, requirePerm('contacts:write'), async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const b = req.body || {};
    const tenant = storeGetter().tenants.find((t) => t.id === tenantId);
    const defaultCal = ensureDefaultCalendarForTenant(tenantId, tenant?.timezone || 'Africa/Cairo');
    const calendarId = String(b.calendarId || defaultCal.id);
    const cal = getCalendar(tenantId, calendarId) || defaultCal;
    const service = b.serviceId ? getBookingService(tenantId, String(b.serviceId)) : null;

    const title = String(b.title || service?.name || '').trim();
    const startMs = Date.parse(String(b.startTime || ''));
    const endMs = b.endTime
      ? Date.parse(String(b.endTime))
      : startMs + (service?.durationMinutes || 30) * 60_000;
    if (!title || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return res.status(400).json({ error: 'Valid title, startTime, and endTime are required.' });
    }

    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(endMs).toISOString();
    const canOverride = Boolean(b.ignoreConflict && hasPermission(req.auth, 'settings:manage'));

    const result = await withBookingLock(tenantId, cal.id, () => {
      const existingApts = listAppointments(tenantId, { calendarId: cal.id });
      const extEvents = listExternalEvents(tenantId, { calendarId: cal.id });
      const avail = getAvailability(tenantId, cal.id);
      let assignedUserId = b.assignedUserId ? String(b.assignedUserId) : undefined;

      if (!assignedUserId && cal.assignmentMode === 'round_robin_ready') {
        const rr = selectRoundRobinMember({
          members: listTeamMembers(tenantId, cal.id),
          lastAssignedUserId: cal.roundRobinCursorUserId,
          authorizedUserIds: getAuthorizedUserIds(tenantId),
          startTimeIso: startIso,
          endTimeIso: endIso,
          bufferBeforeMinutes: service?.bufferBeforeMinutes || 0,
          bufferAfterMinutes: service?.bufferAfterMinutes || 0,
          defaultAvailability: avail,
          memberAvailabilityByUserId: getMemberAvailabilityMap(tenantId, cal.id),
          appointments: existingApts,
          externalEvents: extEvents,
          enforceAvailabilityRules: !canOverride,
          enforceNoticeAndWindow: false,
        });
        if (!rr && !canOverride) {
          return { conflict: 'No eligible team members are available for the selected time slot.' };
        }
        if (rr) {
          assignedUserId = rr.member.userId;
          cal.roundRobinCursorUserId = rr.nextCursorUserId;
          cal.roundRobinUpdatedAt = new Date().toISOString();
          saveCalendar(cal);
        }
      }

      if (!canOverride) {
        const memberAvail = assignedUserId ? getAvailability(tenantId, cal.id, assignedUserId) : null;
        const check = isSlotBookable({
          startTimeIso: startIso,
          endTimeIso: endIso,
          bufferBeforeMinutes: service?.bufferBeforeMinutes || 0,
          bufferAfterMinutes: service?.bufferAfterMinutes || 0,
          availability: memberAvail || avail,
          appointments: existingApts,
          externalEvents: extEvents,
          assignedUserId,
          enforceAvailabilityRules: true,
          enforceNoticeAndWindow: false,
        });
        if (!check.ok) return { conflict: check.reason };
      }

      const attendeeName = String(b.attendeeName || 'Guest').trim();
      const attendeeEmail = b.attendeeEmail ? String(b.attendeeEmail).trim().toLowerCase() : undefined;
      const attendeePhone = b.attendeePhone ? String(b.attendeePhone).trim() : undefined;
      const contactId = b.contactId
        ? String(b.contactId)
        : ensureContactForAttendee(tenantId, attendeeName, attendeeEmail, attendeePhone, 'Calendar')?.id;

      const rawManageToken = crypto.randomBytes(24).toString('base64url');
      const nowIso = new Date().toISOString();
      const shouldSyncGoogle =
        cal.syncEnabled &&
        Boolean(cal.googleCalendarId) &&
        (cal.syncDirection === 'write_only' || cal.syncDirection === 'bidirectional');

      const apt: StoredAppointment = {
        id: `apt_${crypto.randomBytes(6).toString('hex')}`,
        tenantId,
        calendarId: cal.id,
        serviceId: service?.id,
        contactId,
        conversationId: b.conversationId ? String(b.conversationId) : undefined,
        assignedUserId,
        title,
        description: b.description ? String(b.description).trim() : undefined,
        startTime: startIso,
        endTime: endIso,
        timezone: typeof b.timezone === 'string' && b.timezone ? b.timezone : cal.timezone,
        status: b.status || 'confirmed',
        attendeeName,
        attendeeEmail,
        attendeePhone,
        location: b.location ? String(b.location).trim() : service?.locationValue,
        notes: b.notes ? String(b.notes).trim() : undefined,
        source: 'internal',
        syncStatus: shouldSyncGoogle ? 'pending' : 'local_only',
        syncVersion: 1,
        lastUpdatedBy: 'marka',
        reminderOffsetsMinutes: Array.isArray(b.reminderOffsetsMinutes) ? b.reminderOffsetsMinutes : service?.reminderOffsetsMinutes || [1440, 60],
        reminderChannels: Array.isArray(b.reminderChannels) ? b.reminderChannels : service?.reminderChannels || ['email', 'whatsapp'],
        rescheduleCount: 0,
        manageTokenHash: hashSecretToken(rawManageToken),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      attachPublicUrls(req, apt, rawManageToken);
      saveAppointment(apt);
      scheduleRemindersForAppointment(apt);
      return { appointment: apt, shouldSyncGoogle };
    });

    if ('conflict' in result) {
      return res.status(409).json({ error: result.conflict });
    }
    const apt = result.appointment;

    // Immediate Google push with durable retry fallback queue
    if (result.shouldSyncGoogle && cal.googleCalendarId) {
      let queuedRetry = false;
      try {
        const tok = await resolveUnifiedRequestGoogleToken(req);
        if (tok.token) {
          const pushed = await pushAppointmentToGoogleCalendar({
            tenantId,
            appointment: apt,
            googleCalendarId: cal.googleCalendarId,
            accessToken: tok.token,
            createMeetLink: Boolean(b.createMeetLink),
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
        } else {
          queuedRetry = true;
        }
      } catch (err) {
        apt.syncStatus = 'error';
        apt.syncError = err instanceof Error ? err.message : 'Google Calendar push failed.';
        saveAppointment(apt);
        queuedRetry = true;
      }
      if (queuedRetry) {
        enqueuePushAppointmentJob(tenantId, apt.id, { createMeetLink: Boolean(b.createMeetLink) }, 5_000);
      }
    }

    auditLogger(tenantId, req.auth!.name, `Created appointment "${apt.title}"`, 'appointment', apt.id);
    emitCalendarWorkflowEvent(
      tenantId,
      'appointment.created',
      {
        appointmentId: apt.id,
        calendarId: apt.calendarId,
        calendarName: cal.name,
        title: apt.title,
        startTime: apt.startTime,
        endTime: apt.endTime,
        attendeeName: apt.attendeeName,
        attendeeEmail: apt.attendeeEmail,
        attendeePhone: apt.attendeePhone,
        contactId: apt.contactId,
        assignedUserId: apt.assignedUserId,
        status: apt.status,
        source: apt.source,
      },
      `apt_created:${apt.id}`
    );
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'calendar' } });
    res.status(201).json({ appointment: toPublicAppointment(apt) });
  });

  app.patch('/api/v1/calendar/appointments/:id', requireAuth, requirePerm('contacts:write'), async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const existing = getAppointment(tenantId, req.params.id);
    if (!existing) return res.status(404).json({ error: 'Appointment not found.' });
    const b = req.body || {};
    const prevStart = existing.startTime;
    const prevStatus = existing.status;

    const lockedResult = await withBookingLock(tenantId, existing.calendarId, () => {
      const apt = getAppointment(tenantId, req.params.id);
      if (!apt) return { notFound: true as const };

      if (typeof b.title === 'string' && b.title.trim()) apt.title = b.title.trim();
      if (typeof b.description === 'string') apt.description = b.description.trim();
      if (typeof b.notes === 'string') apt.notes = b.notes.trim();
      if (typeof b.location === 'string') apt.location = b.location.trim();
      if (typeof b.attendeeName === 'string') apt.attendeeName = b.attendeeName.trim();
      if (typeof b.attendeeEmail === 'string') apt.attendeeEmail = b.attendeeEmail.trim().toLowerCase();
      if (typeof b.attendeePhone === 'string') apt.attendeePhone = b.attendeePhone.trim();
      if (typeof b.assignedUserId === 'string') apt.assignedUserId = b.assignedUserId || undefined;
      if (typeof b.status === 'string' && b.status !== apt.status) {
        const nextStatus = b.status as Appointment['status'];
        const allowedTransitions: Record<string, string[]> = {
          pending: ['confirmed', 'rescheduled', 'cancelled', 'no_show'],
          confirmed: ['rescheduled', 'cancelled', 'completed', 'no_show'],
          rescheduled: ['confirmed', 'rescheduled', 'cancelled', 'completed', 'no_show'],
          cancelled: ['rescheduled', 'pending', 'confirmed'],
          completed: ['completed'],
          no_show: ['rescheduled', 'confirmed', 'completed', 'cancelled'],
        };
        const allowedNext = allowedTransitions[apt.status] || [];
        const canOverride = Boolean(b.overrideStatus && hasPermission(req.auth, 'settings:manage'));
        if (!allowedNext.includes(nextStatus) && !canOverride) {
          return { invalid: `Invalid status transition from "${apt.status}" to "${nextStatus}".` };
        }
        apt.status = nextStatus;
      }
      if (typeof b.cancelReason === 'string') apt.cancelReason = b.cancelReason.trim();

      const forceOverride = Boolean(b.ignoreConflict && hasPermission(req.auth, 'settings:manage'));
      if (b.startTime && b.endTime) {
        const s = Date.parse(String(b.startTime));
        const e = Date.parse(String(b.endTime));
        if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) {
          return { invalid: 'Invalid rescheduled startTime/endTime.' };
        }
        const nextStartIso = new Date(s).toISOString();
        const nextEndIso = new Date(e).toISOString();
        const timeActuallyChanged = nextStartIso !== prevStart || nextEndIso !== apt.endTime;
        if (timeActuallyChanged && !forceOverride && apt.status !== 'cancelled') {
          const service = apt.serviceId ? getBookingService(tenantId, apt.serviceId) : null;
          const avail =
            (apt.assignedUserId ? getAvailability(tenantId, apt.calendarId, apt.assignedUserId) : null) ||
            getAvailability(tenantId, apt.calendarId);
          const check = isSlotBookable({
            startTimeIso: nextStartIso,
            endTimeIso: nextEndIso,
            bufferBeforeMinutes: service?.bufferBeforeMinutes || 0,
            bufferAfterMinutes: service?.bufferAfterMinutes || 0,
            availability: avail,
            appointments: listAppointments(tenantId, { calendarId: apt.calendarId }),
            externalEvents: listExternalEvents(tenantId, { calendarId: apt.calendarId }),
            excludeAppointmentId: apt.id,
            assignedUserId: apt.assignedUserId,
            enforceAvailabilityRules: true,
            enforceNoticeAndWindow: false,
          });
          if (!check.ok) return { conflict: check.reason };
        }
        apt.startTime = nextStartIso;
        apt.endTime = nextEndIso;
        if (apt.startTime !== prevStart) {
          apt.rescheduleCount = (apt.rescheduleCount || 0) + 1;
          if (!b.status) apt.status = 'rescheduled';
        }
      }

      if (b.resolveConflict === 'keep_local') {
        apt.conflictDetails = undefined;
        apt.syncStatus = 'pending';
      } else if (b.resolveConflict === 'keep_remote' && apt.conflictDetails?.remoteStartTime && apt.conflictDetails?.remoteEndTime) {
        apt.startTime = apt.conflictDetails.remoteStartTime;
        apt.endTime = apt.conflictDetails.remoteEndTime;
        if (apt.conflictDetails.remoteSummary) apt.title = apt.conflictDetails.remoteSummary;
        apt.conflictDetails = undefined;
        apt.syncStatus = 'synced';
        apt.lastUpdatedBy = 'google';
      }
      if (apt.status === 'cancelled' && !apt.archivedAt) {
        apt.archivedAt = new Date().toISOString();
      }
      if (b.resolveConflict !== 'keep_remote') {
        apt.syncVersion = (apt.syncVersion || 1) + 1;
        apt.lastUpdatedBy = 'marka';
      }
      apt.updatedAt = new Date().toISOString();
      saveAppointment(apt);
      return { appointment: apt };
    });

    if ('notFound' in lockedResult) return res.status(404).json({ error: 'Appointment not found.' });
    if ('invalid' in lockedResult) return res.status(400).json({ error: lockedResult.invalid });
    if ('conflict' in lockedResult) return res.status(409).json({ error: lockedResult.conflict });
    const apt = lockedResult.appointment;

    const cal = getCalendar(tenantId, apt.calendarId);
    const shouldSyncGoogle =
      cal?.syncEnabled &&
      Boolean(cal.googleCalendarId) &&
      (cal.syncDirection === 'write_only' || cal.syncDirection === 'bidirectional') &&
      b.resolveConflict !== 'keep_remote';

    if (shouldSyncGoogle && cal?.googleCalendarId) {
      let queuedRetry = false;
      try {
        const tok = await resolveUnifiedRequestGoogleToken(req);
        if (tok.token) {
          if (apt.status === 'cancelled' && apt.externalGoogleEventId) {
            await deleteGoogleCalendarEvent({
              googleCalendarId: apt.externalGoogleCalendarId || cal.googleCalendarId,
              externalEventId: apt.externalGoogleEventId,
              accessToken: tok.token,
              fetchImpl,
            });
          } else if (apt.status !== 'cancelled') {
            const pushed = await pushAppointmentToGoogleCalendar({
              tenantId,
              appointment: apt,
              googleCalendarId: cal.googleCalendarId,
              accessToken: tok.token,
              fetchImpl,
            });
            apt.externalGoogleEventId = pushed.externalEventId;
            apt.externalGoogleCalendarId = cal.googleCalendarId;
            apt.externalGoogleEtag = pushed.etag;
          }
          apt.syncStatus = 'synced';
          apt.syncError = undefined;
          apt.lastSyncedAt = new Date().toISOString();
          saveAppointment(apt);
        } else {
          apt.syncStatus = 'pending';
          saveAppointment(apt);
          queuedRetry = true;
        }
      } catch (err) {
        apt.syncStatus = 'error';
        apt.syncError = err instanceof Error ? err.message : 'Google Calendar sync failed.';
        saveAppointment(apt);
        queuedRetry = true;
      }
      if (queuedRetry) {
        if (apt.status === 'cancelled' && apt.externalGoogleEventId) {
          enqueueDeleteGoogleEventJob(tenantId, apt.id, apt.externalGoogleCalendarId || cal.googleCalendarId, apt.externalGoogleEventId, 5_000);
        } else if (apt.status !== 'cancelled') {
          enqueuePushAppointmentJob(tenantId, apt.id, {}, 5_000);
        }
      }
    }

    if (apt.status === 'cancelled' || apt.status === 'completed' || apt.status === 'no_show') {
      cancelRemindersForAppointment(tenantId, apt.id);
    } else if (apt.startTime !== prevStart) {
      rescheduleRemindersForAppointment(apt);
    }

    if (apt.status !== prevStatus) {
      emitCalendarWorkflowEvent(
        tenantId,
        `appointment.${apt.status}`,
        {
          appointmentId: apt.id,
          calendarId: apt.calendarId,
          title: apt.title,
          startTime: apt.startTime,
          endTime: apt.endTime,
          status: apt.status,
          contactId: apt.contactId,
        },
        `apt_status:${apt.id}:${apt.status}:${apt.rescheduleCount || 0}`
      );
    } else if (apt.startTime !== prevStart) {
      emitCalendarWorkflowEvent(
        tenantId,
        'appointment.rescheduled',
        {
          appointmentId: apt.id,
          calendarId: apt.calendarId,
          title: apt.title,
          startTime: apt.startTime,
          endTime: apt.endTime,
          contactId: apt.contactId,
        },
        `apt_resch:${apt.id}:${apt.rescheduleCount || 0}`
      );
    }
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'calendar' } });
    res.json({ appointment: toPublicAppointment(apt) });
  });

  // Safe soft cancellation & archival endpoint preserving history and Google sync relationships
  app.delete('/api/v1/calendar/appointments/:id', requireAuth, requirePerm('contacts:write'), async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const apt = getAppointment(tenantId, req.params.id);
    if (!apt) return res.status(404).json({ error: 'Appointment not found.' });

    const alreadyCancelled = apt.status === 'cancelled';
    const nowIso = new Date().toISOString();
    apt.status = 'cancelled';
    apt.archivedAt = apt.archivedAt || nowIso;
    apt.cancelReason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim()
        : apt.cancelReason || `Cancelled by ${req.auth!.name}`;
    apt.syncVersion = (apt.syncVersion || 1) + 1;
    apt.lastUpdatedBy = 'marka';
    apt.updatedAt = nowIso;
    saveAppointment(apt);
    cancelRemindersForAppointment(tenantId, apt.id);

    const cal = getCalendar(tenantId, apt.calendarId);
    if (apt.externalGoogleEventId && (apt.externalGoogleCalendarId || cal?.googleCalendarId)) {
      const targetGoogleCalId = apt.externalGoogleCalendarId || cal!.googleCalendarId!;
      let queuedRetry = false;
      try {
        const tok = await resolveUnifiedRequestGoogleToken(req);
        if (tok.token) {
          await deleteGoogleCalendarEvent({
            googleCalendarId: targetGoogleCalId,
            externalEventId: apt.externalGoogleEventId,
            accessToken: tok.token,
            fetchImpl,
          });
          apt.syncStatus = 'synced';
          apt.syncError = undefined;
          apt.lastSyncedAt = new Date().toISOString();
          saveAppointment(apt);
        } else {
          queuedRetry = true;
        }
      } catch (err) {
        apt.syncStatus = 'error';
        apt.syncError = err instanceof Error ? err.message : 'Google Calendar cancellation failed.';
        saveAppointment(apt);
        queuedRetry = true;
      }
      if (queuedRetry) {
        enqueueDeleteGoogleEventJob(tenantId, apt.id, targetGoogleCalId, apt.externalGoogleEventId, 5_000);
      }
    }

    if (!alreadyCancelled) {
      auditLogger(tenantId, req.auth!.name, `Cancelled & archived appointment "${apt.title}"`, 'appointment', apt.id);
      emitCalendarWorkflowEvent(
        tenantId,
        'appointment.cancelled',
        {
          appointmentId: apt.id,
          calendarId: apt.calendarId,
          title: apt.title,
          startTime: apt.startTime,
          contactId: apt.contactId,
          source: 'internal',
        },
        `apt_cancel:${apt.id}`
      );
    }
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'calendar' } });
    res.json({ ok: true, idempotent: alreadyCancelled, appointment: toPublicAppointment(apt) });
  });

  // ==================== PUBLIC BOOKING ROUTES (NO LOGIN REQUIRED) ====================

  app.get('/api/v1/public/booking/:tenantSlug/:pageSlug', (req: Request, res: Response) => {
    const page = findPublicBookingPage(req.params.tenantSlug, req.params.pageSlug);
    if (!page) return res.status(404).json({ error: 'Booking page not found or unpublished.' });
    const tenant = storeGetter().tenants.find((t) => t.id === page.tenantId);
    const cal = getCalendar(page.tenantId, page.calendarId);
    const allServices = listBookingServices(page.tenantId, page.calendarId).filter((s) => s.active);
    const services = page.serviceIds.length > 0
      ? allServices.filter((s) => page.serviceIds.includes(s.id))
      : allServices;
    res.json({
      page,
      tenantName: page.branding.companyDisplayName || tenant?.name || 'MARKA',
      tenantLogoUrl: page.branding.logoUrl || tenant?.logoUrl,
      services,
      calendarName: cal?.name || page.title,
      timezone: page.timezone || cal?.timezone || 'UTC',
    });
  });

  app.get('/api/v1/public/booking/:tenantSlug/:pageSlug/availability', (req: Request, res: Response) => {
    const page = findPublicBookingPage(req.params.tenantSlug, req.params.pageSlug);
    if (!page) return res.status(404).json({ error: 'Booking page not found.' });
    const dateStr = String(req.query.date || '');
    const serviceId = String(req.query.serviceId || '');
    const displayTz = String(req.query.timezone || page.timezone || 'UTC');
    const service = serviceId ? getBookingService(page.tenantId, serviceId) : null;
    const avail = ensureDefaultAvailability(page.tenantId, page.calendarId, page.timezone);
    const existingApts = listAppointments(page.tenantId, { calendarId: page.calendarId });
    const extEvents = listExternalEvents(page.tenantId, { calendarId: page.calendarId });

    // IMPORTANT: Never leak private Google Calendar titles/details; only return free slot times!
    const slots = computeAvailableSlots({
      dateStr,
      displayTimezone: displayTz,
      availability: avail,
      durationMinutes: service?.durationMinutes || 30,
      bufferBeforeMinutes: service?.bufferBeforeMinutes || 0,
      bufferAfterMinutes: service?.bufferAfterMinutes || 0,
      appointments: existingApts,
      externalEvents: extEvents,
      locale: page.language === 'ar' ? 'ar-EG' : 'en-US',
    });
    res.json({ date: dateStr, timezone: displayTz, slots });
  });

  app.post('/api/v1/public/booking/:tenantSlug/:pageSlug/book', async (req: Request, res: Response) => {
    const ip = String(req.header('x-forwarded-for') || req.ip || 'unknown').split(',')[0].trim();
    if (!checkPublicRateLimit(`${ip}:${req.params.tenantSlug}:${req.params.pageSlug}`, 20)) {
      return res.status(429).json({ error: 'Too many booking attempts. Please wait a minute and try again.' });
    }
    const page = findPublicBookingPage(req.params.tenantSlug, req.params.pageSlug);
    if (!page) return res.status(404).json({ error: 'Booking page not found or unpublished.' });
    const b = (req.body || {}) as Record<string, unknown>;

    // Spam honeypot check
    if (page.policies.spamHoneypotEnabled && String(b.website_hp || '').trim()) {
      return res.status(400).json({ error: 'Booking rejected.' });
    }

    const validated = validatePublicBookingFields(page, b);
    if (!validated.ok) {
      return res.status(400).json({ error: validated.error });
    }
    const { attendeeName, attendeeEmail, attendeePhone, notes, customResponses } = validated;
    const startRaw = String(b.startTime || '');
    if (!startRaw) {
      return res.status(400).json({ error: 'Selected time slot is required.' });
    }
    if (page.policies.consentRequired && !b.consentAccepted) {
      return res.status(400).json({ error: 'Please accept the consent checkbox to proceed.' });
    }

    // Idempotency check
    const idemKey = typeof b.idempotencyKey === 'string' ? b.idempotencyKey.trim() : '';
    if (idemKey) {
      const existing = findAppointmentByIdempotencyKey(page.tenantId, idemKey);
      if (existing) {
        return res.json({ appointment: toPublicAppointment(existing), deduplicated: true });
      }
    }

    const service = b.serviceId ? getBookingService(page.tenantId, String(b.serviceId)) : null;
    const duration = service?.durationMinutes || 30;
    const startMs = Date.parse(startRaw);
    if (!Number.isFinite(startMs)) return res.status(400).json({ error: 'Invalid time slot.' });
    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(startMs + duration * 60_000).toISOString();

    const cal = getCalendar(page.tenantId, page.calendarId);
    const result = await withBookingLock(page.tenantId, page.calendarId, () => {
      const avail = ensureDefaultAvailability(page.tenantId, page.calendarId, page.timezone);
      const existingApts = listAppointments(page.tenantId, { calendarId: page.calendarId });
      const extEvents = listExternalEvents(page.tenantId, { calendarId: page.calendarId });

      let assignedUserId: string | undefined;
      if (cal?.assignmentMode === 'round_robin_ready') {
        const rr = selectRoundRobinMember({
          members: listTeamMembers(page.tenantId, page.calendarId),
          lastAssignedUserId: cal.roundRobinCursorUserId,
          authorizedUserIds: getAuthorizedUserIds(page.tenantId),
          startTimeIso: startIso,
          endTimeIso: endIso,
          bufferBeforeMinutes: service?.bufferBeforeMinutes || 0,
          bufferAfterMinutes: service?.bufferAfterMinutes || 0,
          defaultAvailability: avail,
          memberAvailabilityByUserId: getMemberAvailabilityMap(page.tenantId, page.calendarId),
          appointments: existingApts,
          externalEvents: extEvents,
          enforceAvailabilityRules: true,
          enforceNoticeAndWindow: true,
        });
        if (!rr) {
          return { conflict: 'No eligible team members are available for the selected time slot.' };
        }
        assignedUserId = rr.member.userId;
        cal.roundRobinCursorUserId = rr.nextCursorUserId;
        cal.roundRobinUpdatedAt = new Date().toISOString();
        saveCalendar(cal);
      }

      const memberAvail = assignedUserId ? getAvailability(page.tenantId, page.calendarId, assignedUserId) : null;
      const check = isSlotBookable({
        startTimeIso: startIso,
        endTimeIso: endIso,
        bufferBeforeMinutes: service?.bufferBeforeMinutes || 0,
        bufferAfterMinutes: service?.bufferAfterMinutes || 0,
        availability: memberAvail || avail,
        appointments: existingApts,
        externalEvents: extEvents,
        assignedUserId,
        enforceAvailabilityRules: true,
        enforceNoticeAndWindow: true,
      });
      if (!check.ok) return { conflict: check.reason };

      const contact = ensureContactForAttendee(page.tenantId, attendeeName, attendeeEmail, attendeePhone, `Booking: ${page.title}`);
      const rawManageToken = crypto.randomBytes(24).toString('base64url');
      const nowIso = new Date().toISOString();
      const shouldSyncGoogle = Boolean(cal?.syncEnabled && cal.googleCalendarId && page.policies.autoCreateGoogleEvent);

      const apt: StoredAppointment = {
        id: `apt_${crypto.randomBytes(6).toString('hex')}`,
        tenantId: page.tenantId,
        calendarId: page.calendarId,
        serviceId: service?.id,
        bookingPageId: page.id,
        contactId: contact?.id,
        assignedUserId,
        title: service ? `${service.name} — ${attendeeName}` : `${page.title} — ${attendeeName}`,
        startTime: startIso,
        endTime: endIso,
        timezone: typeof b.timezone === 'string' && b.timezone ? b.timezone : page.timezone,
        status: page.policies.requireConfirmation ? 'pending' : 'confirmed',
        attendeeName,
        attendeeEmail: attendeeEmail || undefined,
        attendeePhone: attendeePhone || undefined,
        customResponses: Object.keys(customResponses).length > 0 ? customResponses : undefined,
        location: service?.locationValue,
        notes,
        source: 'public_booking',
        syncStatus: shouldSyncGoogle ? 'pending' : 'local_only',
        syncVersion: 1,
        lastUpdatedBy: 'marka',
        reminderOffsetsMinutes: service?.reminderOffsetsMinutes || [1440, 60],
        reminderChannels: service?.reminderChannels || ['email', 'whatsapp'],
        idempotencyKey: idemKey || undefined,
        rescheduleCount: 0,
        manageTokenHash: hashSecretToken(rawManageToken),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      attachPublicUrls(req, apt, rawManageToken);
      saveAppointment(apt);
      scheduleRemindersForAppointment(apt);
      page.totalBookings = (page.totalBookings || 0) + 1;
      saveBookingPage(page);
      return { appointment: apt, shouldSyncGoogle };
    });

    if ('conflict' in result) {
      return res.status(409).json({ error: result.conflict });
    }
    const apt = result.appointment;

    // Immediate Google push with durable retry fallback queue
    if (result.shouldSyncGoogle && cal?.googleCalendarId) {
      let queuedRetry = false;
      try {
        const tok = await resolveTenantGoogleAccessToken(page.tenantId, undefined, fetchImpl);
        if (tok.token) {
          const pushed = await pushAppointmentToGoogleCalendar({
            tenantId: page.tenantId,
            appointment: apt,
            googleCalendarId: cal.googleCalendarId,
            accessToken: tok.token,
            createMeetLink: page.policies.autoCreateMeetLink,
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
        } else {
          queuedRetry = true;
        }
      } catch (err) {
        apt.syncStatus = 'error';
        apt.syncError = err instanceof Error ? err.message : 'Google Calendar push failed.';
        saveAppointment(apt);
        queuedRetry = true;
      }
      if (queuedRetry) {
        enqueuePushAppointmentJob(page.tenantId, apt.id, { createMeetLink: page.policies.autoCreateMeetLink }, 5_000);
      }
    }

    const base = getBasePublicUrl(req);
    const payload = {
      appointmentId: apt.id,
      bookingPageId: page.id,
      bookingPageUrl: `${base}/book/${encodeURIComponent(page.tenantSlug)}/${encodeURIComponent(page.slug)}`,
      calendarId: page.calendarId,
      calendarName: cal?.name || page.title,
      serviceName: service?.name || page.title,
      date: formatDateInZone(new Date(apt.startTime), apt.timezone),
      time: formatTimeInZone(new Date(apt.startTime), apt.timezone),
      status: apt.status,
      rescheduleUrl: apt.rescheduleUrl,
      cancelUrl: apt.cancelUrl,
      contactId: apt.contactId,
      assignedUserId: apt.assignedUserId,
      attendeeName: apt.attendeeName,
      attendeeEmail: apt.attendeeEmail,
      attendeePhone: apt.attendeePhone,
      source: 'public_booking',
    };
    emitCalendarWorkflowEvent(page.tenantId, 'booking_page.submitted', payload, `bp_submit:${apt.id}`);
    emitCalendarWorkflowEvent(page.tenantId, 'appointment.created', payload, `apt_created:${apt.id}`);
    recordCalendarLog({
      tenantId: page.tenantId,
      category: 'booking',
      status: 'ok',
      message: `Public booking created by ${attendeeName} on "${page.title}".`,
      entityId: apt.id,
    });
    publishRealtimeEvent({ tenantId: page.tenantId, type: 'resync', payload: { resource: 'calendar' } });

    res.status(201).json({ appointment: toPublicAppointment(apt) });
  });

  app.get('/api/v1/public/booking/manage/:token', (req: Request, res: Response) => {
    const apt = findAppointmentByManageToken(req.params.token);
    if (!apt) return res.status(404).json({ error: 'Booking link is invalid or expired.' });
    const page = apt.bookingPageId ? getBookingPage(apt.tenantId, apt.bookingPageId) : null;
    const cal = getCalendar(apt.tenantId, apt.calendarId);
    const service = apt.serviceId ? getBookingService(apt.tenantId, apt.serviceId) : null;
    res.json({
      appointment: toPublicAppointment(apt),
      page,
      calendarName: cal?.name || 'MARKA Calendar',
      service,
    });
  });

  app.post('/api/v1/public/booking/manage/:token/cancel', async (req: Request, res: Response) => {
    const apt = findAppointmentByManageToken(req.params.token);
    if (!apt) return res.status(404).json({ error: 'Booking link is invalid or expired.' });
    const page = apt.bookingPageId ? getBookingPage(apt.tenantId, apt.bookingPageId) : null;
    if (page && !page.policies.cancelAllowed) {
      return res.status(403).json({ error: 'Cancellations are not enabled for this booking page.' });
    }
    // Idempotent if already cancelled
    if (apt.status === 'cancelled') {
      return res.json({ appointment: toPublicAppointment(apt), idempotent: true });
    }
    const notice = checkCancellationNoticeWindow(page, apt, 'cancel');
    if (!notice.ok) {
      return res.status(403).json({ error: notice.error });
    }

    const nowIso = new Date().toISOString();
    apt.status = 'cancelled';
    apt.archivedAt = apt.archivedAt || nowIso;
    apt.cancelReason = typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim().slice(0, 500)
      : 'Cancelled by attendee';
    apt.syncVersion = (apt.syncVersion || 1) + 1;
    apt.lastUpdatedBy = 'marka';
    apt.updatedAt = nowIso;
    saveAppointment(apt);
    cancelRemindersForAppointment(apt.tenantId, apt.id);

    // Sync cancellation to Google Calendar (inline + durable fallback job)
    const cal = getCalendar(apt.tenantId, apt.calendarId);
    if (apt.externalGoogleEventId && (apt.externalGoogleCalendarId || cal?.googleCalendarId)) {
      const targetGoogleCalId = apt.externalGoogleCalendarId || cal!.googleCalendarId!;
      let queuedRetry = false;
      try {
        const tok = await resolveTenantGoogleAccessToken(apt.tenantId, undefined, fetchImpl);
        if (tok.token) {
          await deleteGoogleCalendarEvent({
            googleCalendarId: targetGoogleCalId,
            externalEventId: apt.externalGoogleEventId,
            accessToken: tok.token,
            fetchImpl,
          });
          apt.syncStatus = 'synced';
          apt.syncError = undefined;
          apt.lastSyncedAt = new Date().toISOString();
          saveAppointment(apt);
        } else {
          apt.syncStatus = 'pending';
          saveAppointment(apt);
          queuedRetry = true;
        }
      } catch (err) {
        apt.syncStatus = 'error';
        apt.syncError = err instanceof Error ? err.message : 'Google Calendar cancellation failed.';
        saveAppointment(apt);
        queuedRetry = true;
      }
      if (queuedRetry) {
        enqueueDeleteGoogleEventJob(apt.tenantId, apt.id, targetGoogleCalId, apt.externalGoogleEventId, 5_000);
      }
    }

    emitCalendarWorkflowEvent(
      apt.tenantId,
      'appointment.cancelled',
      {
        appointmentId: apt.id,
        calendarId: apt.calendarId,
        title: apt.title,
        contactId: apt.contactId,
        source: 'public_booking',
      },
      `apt_cancel:${apt.id}`
    );
    publishRealtimeEvent({ tenantId: apt.tenantId, type: 'resync', payload: { resource: 'calendar' } });
    res.json({ appointment: toPublicAppointment(apt) });
  });

  app.post('/api/v1/public/booking/manage/:token/reschedule', async (req: Request, res: Response) => {
    const apt = findAppointmentByManageToken(req.params.token);
    if (!apt) return res.status(404).json({ error: 'Booking link is invalid or expired.' });
    const page = apt.bookingPageId ? getBookingPage(apt.tenantId, apt.bookingPageId) : null;
    if (page && !page.policies.rescheduleAllowed) {
      return res.status(403).json({ error: 'Rescheduling is not enabled for this booking page.' });
    }
    if (apt.status === 'cancelled') {
      return res.status(409).json({ error: 'Cannot reschedule a cancelled appointment.' });
    }
    const notice = checkCancellationNoticeWindow(page, apt, 'reschedule');
    if (!notice.ok) {
      return res.status(403).json({ error: notice.error });
    }
    const startMs = Date.parse(String(req.body?.startTime || ''));
    if (!Number.isFinite(startMs)) return res.status(400).json({ error: 'Valid startTime is required.' });
    const service = apt.serviceId ? getBookingService(apt.tenantId, apt.serviceId) : null;
    const durationMs = Math.max(
      5 * 60_000,
      service ? service.durationMinutes * 60_000 : Date.parse(apt.endTime) - Date.parse(apt.startTime)
    );
    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(startMs + durationMs).toISOString();

    const result = await withBookingLock(apt.tenantId, apt.calendarId, () => {
      const avail =
        (apt.assignedUserId ? getAvailability(apt.tenantId, apt.calendarId, apt.assignedUserId) : null) ||
        ensureDefaultAvailability(apt.tenantId, apt.calendarId, page?.timezone || apt.timezone);
      const check = isSlotBookable({
        startTimeIso: startIso,
        endTimeIso: endIso,
        bufferBeforeMinutes: service?.bufferBeforeMinutes || 0,
        bufferAfterMinutes: service?.bufferAfterMinutes || 0,
        availability: avail,
        appointments: listAppointments(apt.tenantId, { calendarId: apt.calendarId }),
        externalEvents: listExternalEvents(apt.tenantId, { calendarId: apt.calendarId }),
        excludeAppointmentId: apt.id,
        assignedUserId: apt.assignedUserId,
        enforceAvailabilityRules: true,
        enforceNoticeAndWindow: true,
      });
      if (!check.ok) return { conflict: check.reason };
      apt.startTime = startIso;
      apt.endTime = endIso;
      apt.status = 'rescheduled';
      apt.rescheduleCount = (apt.rescheduleCount || 0) + 1;
      apt.syncVersion = (apt.syncVersion || 1) + 1;
      apt.lastUpdatedBy = 'marka';
      apt.updatedAt = new Date().toISOString();
      saveAppointment(apt);
      rescheduleRemindersForAppointment(apt);
      return { appointment: apt };
    });
    if ('conflict' in result) return res.status(409).json({ error: result.conflict });

    // Sync reschedule to Google Calendar (inline + durable fallback job)
    const cal = getCalendar(apt.tenantId, apt.calendarId);
    if (cal?.syncEnabled && cal.googleCalendarId && (cal.syncDirection === 'write_only' || cal.syncDirection === 'bidirectional')) {
      let queuedRetry = false;
      try {
        const tok = await resolveTenantGoogleAccessToken(apt.tenantId, undefined, fetchImpl);
        if (tok.token) {
          const pushed = await pushAppointmentToGoogleCalendar({
            tenantId: apt.tenantId,
            appointment: apt,
            googleCalendarId: cal.googleCalendarId,
            accessToken: tok.token,
            fetchImpl,
          });
          apt.externalGoogleEventId = pushed.externalEventId;
          apt.externalGoogleCalendarId = cal.googleCalendarId;
          apt.externalGoogleEtag = pushed.etag;
          apt.syncStatus = 'synced';
          apt.syncError = undefined;
          apt.lastSyncedAt = new Date().toISOString();
          saveAppointment(apt);
        } else {
          apt.syncStatus = 'pending';
          saveAppointment(apt);
          queuedRetry = true;
        }
      } catch (err) {
        apt.syncStatus = 'error';
        apt.syncError = err instanceof Error ? err.message : 'Google Calendar reschedule sync failed.';
        saveAppointment(apt);
        queuedRetry = true;
      }
      if (queuedRetry) {
        enqueuePushAppointmentJob(apt.tenantId, apt.id, {}, 5_000);
      }
    }

    emitCalendarWorkflowEvent(
      apt.tenantId,
      'appointment.rescheduled',
      {
        appointmentId: apt.id,
        calendarId: apt.calendarId,
        title: apt.title,
        startTime: apt.startTime,
        endTime: apt.endTime,
        contactId: apt.contactId,
        source: 'public_booking',
      },
      `apt_resch:${apt.id}:${apt.rescheduleCount}`
    );
    publishRealtimeEvent({ tenantId: apt.tenantId, type: 'resync', payload: { resource: 'calendar' } });
    res.json({ appointment: toPublicAppointment(apt) });
  });

  // ==================== GMAIL INSIDE CONVERSATIONS ====================

  app.get('/api/v1/gmail/threads', requireAuth, requirePerm('conversations:private_read'), async (req: Request, res: Response) => {
    try {
      const tenantId = req.auth!.tenantId;
      const tok = await resolveUnifiedRequestGoogleToken(req);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });
      const threads = await listGmailThreads({
        accessToken: tok.token,
        query: typeof req.query.q === 'string' ? req.query.q : '',
        maxResults: req.query.maxResults ? Number(req.query.maxResults) : 25,
        fetchImpl,
      });
      const contacts = storeGetter().contacts.filter((c) => c.tenantId === tenantId);
      const enriched = threads.map((t) => {
        const match = t.fromEmail
          ? contacts.find((c) => normalizeEmailKey(c.email) === t.fromEmail)
          : undefined;
        return {
          ...t,
          contactId: match?.id,
          contactName: match?.name,
        };
      });
      res.json({ threads: enriched, authMode: tok.authMode });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to load Gmail threads.' });
    }
  });

  app.get('/api/v1/gmail/threads/:threadId', requireAuth, requirePerm('conversations:private_read'), async (req: Request, res: Response) => {
    try {
      const tenantId = req.auth!.tenantId;
      const tok = await resolveUnifiedRequestGoogleToken(req);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });
      const messages = await getGmailThreadDetail({
        accessToken: tok.token,
        threadId: req.params.threadId,
        fetchImpl,
      });
      const contacts = storeGetter().contacts.filter((c) => c.tenantId === tenantId);
      const enriched = messages.map((m) => {
        const match = m.fromEmail ? contacts.find((c) => normalizeEmailKey(c.email) === m.fromEmail) : undefined;
        return { ...m, contactId: match?.id, contactName: match?.name };
      });
      res.json({ messages: enriched });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to load Gmail thread.' });
    }
  });

  app.get('/api/v1/gmail/messages/:messageId/attachments/:attachmentId', requireAuth, requirePerm('conversations:private_read'), async (req: Request, res: Response) => {
    try {
      const tok = await resolveUnifiedRequestGoogleToken(req);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });
      const rawFilename = String(req.query.filename || 'attachment')
        .replace(/[\r\n"\\/:*?<>|]+/g, '_')
        .trim()
        .slice(0, 120) || 'attachment';
      const rawMime = String(req.query.mimeType || 'application/octet-stream').trim().toLowerCase();
      const safeMime = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(rawMime)
        ? rawMime
        : 'application/octet-stream';
      const file = await getGmailAttachment({
        accessToken: tok.token,
        messageId: req.params.messageId,
        attachmentId: req.params.attachmentId,
        fetchImpl,
      });
      res.setHeader('Content-Type', safeMime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${rawFilename}"`);
      res.setHeader('Content-Length', String(file.size));
      res.send(file.buffer);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to download Gmail attachment.' });
    }
  });

  app.post('/api/v1/gmail/sync', requireAuth, requirePerm('conversations:private_read'), async (req: Request, res: Response) => {
    try {
      const tenantId = req.auth!.tenantId;
      const tok = await resolveUnifiedRequestGoogleToken(req);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });
      const state = getSyncState(tenantId, 'gmail', 'me');
      if (state?.historyId) {
        const hist = await listGmailHistory({ accessToken: tok.token, startHistoryId: state.historyId, fetchImpl });
        if (hist.resetRequired) {
          const prof = await getGmailProfile({ accessToken: tok.token, fetchImpl });
          upsertSyncState(tenantId, 'gmail', 'me', {
            historyId: prof.historyId,
            lastSyncedAt: new Date().toISOString(),
            status: 'ok',
            errorCount: 0,
            lastError: undefined,
          });
          return res.json({ ok: true, resetRequired: true, newMessagesCount: 0, historyId: prof.historyId });
        }
        upsertSyncState(tenantId, 'gmail', 'me', {
          historyId: hist.historyId || state.historyId,
          lastSyncedAt: new Date().toISOString(),
          status: 'ok',
          errorCount: 0,
          lastError: undefined,
        });
        return res.json({ ok: true, resetRequired: false, newMessagesCount: hist.messageIds.length, historyId: hist.historyId || state.historyId });
      }
      const prof = await getGmailProfile({ accessToken: tok.token, fetchImpl });
      upsertSyncState(tenantId, 'gmail', 'me', {
        historyId: prof.historyId,
        lastSyncedAt: new Date().toISOString(),
        status: 'ok',
        errorCount: 0,
        lastError: undefined,
      });
      res.json({ ok: true, resetRequired: false, newMessagesCount: 0, historyId: prof.historyId });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to sync Gmail history.' });
    }
  });

  app.post('/api/v1/gmail/send', requireAuth, requirePerm('messages:send'), async (req: Request, res: Response) => {
    try {
      const tenantId = req.auth!.tenantId;
      const b = req.body || {};
      const to = String(b.to || '').trim();
      const subject = String(b.subject || '').trim();
      const bodyText = String(b.bodyText || '');
      if (!to || !subject) return res.status(400).json({ error: 'Recipient (to) and subject are required.' });
      const tok = await resolveUnifiedRequestGoogleToken(req);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });

      const attachments: GmailAttachmentInput[] = Array.isArray(b.attachments)
        ? b.attachments
            .filter((a: unknown): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
            .map((a: Record<string, unknown>) => ({
              filename: String(a.filename || 'attachment'),
              mimeType: String(a.mimeType || 'application/octet-stream'),
              contentBase64: String(a.contentBase64 || ''),
              size: a.size !== undefined ? Number(a.size) : undefined,
            }))
        : [];

      const sent = await sendGmailEmail({
        accessToken: tok.token,
        to,
        cc: typeof b.cc === 'string' && b.cc.trim() ? b.cc.trim() : undefined,
        bcc: typeof b.bcc === 'string' && b.bcc.trim() ? b.bcc.trim() : undefined,
        subject,
        bodyText,
        bodyHtml: typeof b.bodyHtml === 'string' ? b.bodyHtml : undefined,
        threadId: typeof b.threadId === 'string' && b.threadId ? b.threadId : undefined,
        inReplyTo: typeof b.inReplyTo === 'string' ? b.inReplyTo : undefined,
        references: typeof b.references === 'string' ? b.references : undefined,
        attachments,
        fetchImpl,
      });
      recordCalendarLog({
        tenantId,
        category: 'gmail',
        status: 'ok',
        message: `Sent email "${subject}" to ${to}${attachments.length > 0 ? ` (${attachments.length} attachment(s))` : ''}.`,
        entityId: sent.threadId,
      });
      res.status(201).json({ ok: true, ...sent });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to send email.' });
    }
  });

  app.post('/api/v1/gmail/threads/:threadId/read-state', requireAuth, requirePerm('conversations:private_read'), async (req: Request, res: Response) => {
    try {
      const tok = await resolveUnifiedRequestGoogleToken(req);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });
      const unread = Boolean(req.body?.unread);
      await modifyGmailThreadLabels({
        accessToken: tok.token,
        threadId: req.params.threadId,
        addLabelIds: unread ? ['UNREAD'] : [],
        removeLabelIds: unread ? [] : ['UNREAD'],
        fetchImpl,
      });
      res.json({ ok: true, unread });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to update read state.' });
    }
  });

  // ==================== GOOGLE CONTACTS INSIDE CONTACTS ====================

  app.get('/api/v1/google-contacts', requireAuth, requirePerm('contacts:read'), async (req: Request, res: Response) => {
    try {
      const tenantId = req.auth!.tenantId;
      const tok = await resolveUnifiedRequestGoogleToken(req);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });
      const query = typeof req.query.q === 'string' ? req.query.q : '';
      const syncState = getSyncState(tenantId, 'google_contacts', 'default');

      let apiRes = await listGoogleContactsApi({
        accessToken: tok.token,
        query,
        syncToken: !query && req.query.incremental === 'true' ? syncState?.syncToken : undefined,
        fetchImpl,
      });
      if (apiRes.resetRequired) {
        apiRes = await listGoogleContactsApi({ accessToken: tok.token, query: '', fetchImpl });
      }
      if (!query && apiRes.nextSyncToken) {
        upsertSyncState(tenantId, 'google_contacts', 'default', {
          syncToken: apiRes.nextSyncToken,
          lastSyncedAt: new Date().toISOString(),
          status: 'ok',
          errorCount: 0,
          lastError: undefined,
        });
      }

      const crmContacts = storeGetter().contacts.filter((c) => c.tenantId === tenantId);
      const links = listGoogleContactLinks(tenantId);

      // Handle remote deletions safely without deleting MARKA contact records
      const activePeople = [];
      for (const person of apiRes.contacts) {
        if (person.deleted) {
          const existingLink = findGoogleContactLinkByResource(tenantId, person.resourceName);
          if (existingLink && existingLink.status !== 'remote_deleted') {
            saveGoogleContactLink({
              ...existingLink,
              status: 'remote_deleted',
              lastSyncedAt: new Date().toISOString(),
              lastDirection: 'sync',
            });
          }
          continue;
        }
        activePeople.push(person);
      }

      const enriched: GoogleContactEntry[] = activePeople.map((person) => {
        const byLink = links.find((l) => l.googleResourceName === person.resourceName);
        if (byLink) {
          const ct = crmContacts.find((c) => c.id === byLink.contactId);
          return {
            ...person,
            linkedContactId: byLink.contactId,
            duplicateMatch: ct ? { contactId: ct.id, contactName: ct.name, matchedBy: 'google_id' } : undefined,
            syncStatus: byLink.status === 'remote_deleted' ? 'remote_deleted' : 'linked',
          };
        }
        const nEmail = normalizeEmailKey(person.email);
        const nPhone = normalizePhoneKey(person.phone);
        const emailMatch = nEmail ? crmContacts.find((c) => normalizeEmailKey(c.email) === nEmail) : undefined;
        const phoneMatch = !emailMatch && nPhone ? crmContacts.find((c) => normalizePhoneKey(c.phone) === nPhone) : undefined;
        const match = emailMatch || phoneMatch;
        if (match) {
          return {
            ...person,
            duplicateMatch: {
              contactId: match.id,
              contactName: match.name,
              matchedBy: emailMatch ? 'email' : 'phone',
            },
            syncStatus: 'duplicate',
          };
        }
        return { ...person, syncStatus: 'new' };
      });

      res.json({ contacts: enriched, linksCount: links.length, authMode: tok.authMode });
    } catch (err) {
      upsertSyncState(req.auth!.tenantId, 'google_contacts', 'default', {
        status: 'error',
        lastError: err instanceof Error ? err.message : 'Google Contacts sync error.',
      });
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to fetch Google Contacts.' });
    }
  });

  app.post('/api/v1/google-contacts/sync', requireAuth, requirePerm('contacts:write'), async (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const job = enqueueSyncContactsJob(tenantId, Boolean(req.body?.fullResync));
    res.status(202).json({ ok: true, jobId: job.id, status: job.status });
  });

  app.post('/api/v1/google-contacts/import', requireAuth, requirePerm('contacts:write'), (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const b = req.body || {};
    const strategy = (b.strategy || 'create') as 'create' | 'link' | 'merge';
    const person = b.person as GoogleContactEntry | undefined;
    if (!person?.resourceName || !person.name) {
      return res.status(400).json({ error: 'Valid Google contact payload is required.' });
    }
    const store = storeGetter();
    const nowIso = new Date().toISOString();
    const nEmail = normalizeEmailKey(person.email);
    const nPhone = normalizePhoneKey(person.phone);

    // Prevent duplicate import if Google resource is already linked
    const existingResourceLink = findGoogleContactLinkByResource(tenantId, person.resourceName);
    if (strategy === 'create' && existingResourceLink) {
      const existingContact = store.contacts.find(
        (c) => c.tenantId === tenantId && c.id === existingResourceLink.contactId
      );
      if (existingContact) {
        return res.json({ contact: existingContact, link: existingResourceLink, deduplicated: true });
      }
    }

    let target: Contact | undefined;
    if (strategy === 'link' || strategy === 'merge') {
      const targetId = String(b.targetContactId || person.duplicateMatch?.contactId || '');
      target = store.contacts.find((c) => c.tenantId === tenantId && c.id === targetId);
      if (!target) return res.status(404).json({ error: 'Target CRM contact not found.' });
      if (strategy === 'merge') {
        if (!target.email && person.email) target.email = person.email;
        if (!target.phone && person.phone) target.phone = person.phone;
        if (!target.company && person.organization) target.company = person.organization;
        if (!target.jobTitle && person.jobTitle) target.jobTitle = person.jobTitle;
        target.lastActivityAt = nowIso;
        storeSaver();
      }
    } else {
      target = {
        id: `ct_${crypto.randomBytes(6).toString('hex')}`,
        tenantId,
        name: person.name,
        phone: person.phone || '',
        whatsappId: nPhone ? `${nPhone}@s.whatsapp.net` : '',
        email: person.email || undefined,
        company: person.organization || undefined,
        jobTitle: person.jobTitle || undefined,
        source: 'Google Contacts',
        tags: ['Google Contact'],
        customFields: {},
        createdAt: nowIso,
        lastActivityAt: nowIso,
      };
      store.contacts.unshift(target);
      storeSaver();
    }

    const link = saveGoogleContactLink({
      id: existingResourceLink?.id || `gcl_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      contactId: target.id,
      googleResourceName: person.resourceName,
      googleEtag: person.etag,
      normalizedEmail: nEmail || undefined,
      normalizedPhone: nPhone || undefined,
      lastSyncedAt: nowIso,
      lastDirection: 'import',
      status: 'linked',
    });

    recordCalendarLog({
      tenantId,
      category: 'contacts',
      status: 'ok',
      message: `${strategy === 'create' ? 'Imported' : strategy === 'merge' ? 'Merged' : 'Linked'} Google contact "${person.name}".`,
      entityId: target.id,
    });
    res.json({ contact: target, link });
  });

  app.post('/api/v1/google-contacts/push/:contactId', requireAuth, requirePerm('contacts:write'), async (req: Request, res: Response) => {
    try {
      const tenantId = req.auth!.tenantId;
      const contact = storeGetter().contacts.find((c) => c.tenantId === tenantId && c.id === req.params.contactId);
      if (!contact) return res.status(404).json({ error: 'Contact not found.' });
      const tok = await resolveUnifiedRequestGoogleToken(req);
      if (!tok.token) return res.status(401).json({ error: tok.error || 'Google authorization required.' });

      const existingLink = findGoogleContactLinkByContactId(tenantId, contact.id);
      const saved = await createOrUpdateGoogleContactApi({
        accessToken: tok.token,
        resourceName: existingLink?.status === 'remote_deleted' ? undefined : existingLink?.googleResourceName,
        etag: existingLink?.status === 'remote_deleted' ? undefined : existingLink?.googleEtag,
        name: contact.name,
        email: contact.email,
        phone: contact.phone,
        company: contact.company,
        jobTitle: contact.jobTitle,
        fetchImpl,
      });

      const link = saveGoogleContactLink({
        id: existingLink?.id || `gcl_${crypto.randomBytes(6).toString('hex')}`,
        tenantId,
        contactId: contact.id,
        googleResourceName: saved.resourceName,
        googleEtag: saved.etag,
        normalizedEmail: normalizeEmailKey(contact.email) || undefined,
        normalizedPhone: normalizePhoneKey(contact.phone) || undefined,
        lastSyncedAt: new Date().toISOString(),
        lastDirection: 'push',
        status: 'linked',
        lastError: undefined,
      });
      res.json({ ok: true, resourceName: saved.resourceName, link });
    } catch (err) {
      const existingLink = findGoogleContactLinkByContactId(req.auth!.tenantId, req.params.contactId);
      if (existingLink) {
        saveGoogleContactLink({
          ...existingLink,
          status: 'error',
          lastError: err instanceof Error ? err.message : 'Failed to push contact to Google.',
        });
      }
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to push contact to Google.' });
    }
  });
}
