import crypto from 'node:crypto';
import { decryptAuthPayload, encryptAuthPayload, resolveEncryptionKey } from '../credentialCrypto.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import type {
  Appointment,
  AppointmentReminder,
  BookingPage,
  BookingService,
  CalendarAvailability,
  CalendarConnectionPublic,
  CalendarExternalEvent,
  CalendarSyncLog,
  CalendarSyncState,
  CalendarTeamMember,
  CalendarWebhookChannel,
  DayAvailabilityRule,
  GoogleContactLinkRecord,
  MarkaCalendar,
} from '../../src/types.ts';

/**
 * Durable Google Workspace, Calendar & Appointment Booking Ecosystem store.
 *
 * Follows the exact same `app_meta` persistence architecture as `socialStore.ts`
 * and `ghlStore.ts` so NO destructive SQL schema changes or DB resets are needed.
 * All OAuth access/refresh tokens and webhook tokens are encrypted with AES-256-GCM
 * via `server/credentialCrypto.ts` and are NEVER exposed to API callers.
 */

export const CALENDAR_APP_META_KEY = 'calendar_ecosystem_v1';
const MAX_SYNC_LOGS = 300;
const MAX_JOBS = 400;

export interface GoogleConnectionRecord {
  id: string;
  tenantId: string;
  /** Present on per-user Drive/Workspace connections (keyed by tenantId:userId). */
  userId?: string;
  provider: 'google';
  email?: string;
  displayName?: string;
  photoUrl?: string;
  status: 'connected' | 'disconnected' | 'needs_reauth' | 'error';
  authMode: 'offline_oauth' | 'browser_session' | 'none';
  accessTokenEnc?: string;
  refreshTokenEnc?: string;
  grantedScopes: string[];
  /** Cached Drive ID of the user's dedicated root `content` folder. */
  contentFolderId?: string;
  contentFolderName?: string;
  contentFolderCheckedAt?: string;
  tokenExpiresAt?: string;
  lastSyncAt?: string;
  lastError?: string;
  connectedAt?: string;
  updatedAt: string;
}

export interface StoredAppointment extends Appointment {
  /** SHA-256 hash of the public manage/reschedule/cancel token (plaintext token never persisted). */
  manageTokenHash?: string;
}

export interface StoredWebhookChannel extends CalendarWebhookChannel {
  /** SHA-256 hash of Google X-Goog-Channel-Token for constant-time verification. */
  tokenHash: string;
}

export interface GoogleSyncJob {
  id: string;
  tenantId: string;
  type: 'push_appointment' | 'delete_google_event' | 'pull_calendar' | 'renew_watch' | 'sync_contacts';
  entityId: string;
  payload?: Record<string, unknown>;
  status: 'pending' | 'processing' | 'done' | 'failed';
  attempts: number;
  maxAttempts: number;
  nextRunAt: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CalendarEcosystemState {
  connections: Record<string, GoogleConnectionRecord>;
  /** Per-user Google connections keyed by `${tenantId}:${userId}` for Drive-first content ownership. */
  userConnections: Record<string, GoogleConnectionRecord>;
  calendars: Record<string, MarkaCalendar>;
  services: Record<string, BookingService>;
  bookingPages: Record<string, BookingPage>;
  availability: Record<string, CalendarAvailability>;
  teamMembers: Record<string, CalendarTeamMember>;
  appointments: Record<string, StoredAppointment>;
  externalEvents: Record<string, CalendarExternalEvent>;
  syncStates: Record<string, CalendarSyncState>;
  webhookChannels: Record<string, StoredWebhookChannel>;
  reminders: Record<string, AppointmentReminder>;
  contactLinks: Record<string, GoogleContactLinkRecord>;
  syncJobs: Record<string, GoogleSyncJob>;
  logs: CalendarSyncLog[];
}

function emptyState(): CalendarEcosystemState {
  return {
    connections: {},
    userConnections: {},
    calendars: {},
    services: {},
    bookingPages: {},
    availability: {},
    teamMembers: {},
    appointments: {},
    externalEvents: {},
    syncStates: {},
    webhookChannels: {},
    reminders: {},
    contactLinks: {},
    syncJobs: {},
    logs: [],
  };
}

export interface CalendarMetaAdapter {
  isConfigured: () => boolean;
  load: (key: string) => Promise<Partial<CalendarEcosystemState> | null>;
  save: (key: string, value: CalendarEcosystemState) => Promise<void>;
}

const defaultMetaAdapter: CalendarMetaAdapter = {
  isConfigured: isPostgresConfigured,
  load: (key) => getAppMeta<Partial<CalendarEcosystemState>>(key),
  save: (key, value) => saveAppMeta(key, value),
};

let metaAdapter: CalendarMetaAdapter = defaultMetaAdapter;
let state: CalendarEcosystemState = emptyState();
let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let persistChain: Promise<void> = Promise.resolve();
let lastPersistError: string | null = null;
let lastHydrateError: string | null = null;

function resolveTokenKey(): Buffer {
  // Prefer dedicated GOOGLE_TOKEN_ENCRYPTION_KEY, fall back to SOCIAL/WA key, else deterministic dev key (never in prod).
  const candidate =
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY ||
    process.env.SOCIAL_TOKEN_ENCRYPTION_KEY ||
    process.env.WA_AUTH_ENCRYPTION_KEY ||
    process.env.AUTH_SESSION_SECRET;
  if (candidate && candidate.trim().length >= 32) {
    return resolveEncryptionKey(candidate.trim())!;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Token encryption key is not configured for Google Workspace credentials.');
  }
  return crypto.createHash('sha256').update('marka-dev-google-token-key-v1').digest();
}

export function encryptGoogleToken(plaintext: string): string {
  return encryptAuthPayload(plaintext, resolveTokenKey());
}

export function decryptGoogleToken(envelope: string): string {
  return decryptAuthPayload(envelope, resolveTokenKey());
}

export function hashSecretToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export function verifySecretTokenHash(raw: string, expectedHash: string): boolean {
  if (!raw || !expectedHash) return false;
  const actual = Buffer.from(hashSecretToken(raw), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function setCalendarMetaAdapterForTests(adapter: CalendarMetaAdapter | null): void {
  metaAdapter = adapter || defaultMetaAdapter;
}

export function resetCalendarStoreForTests(): void {
  state = emptyState();
  hydrated = true;
  hydratePromise = null;
  lastPersistError = null;
  lastHydrateError = null;
}

function schedulePersist(): void {
  if (!metaAdapter.isConfigured()) return;
  if (!hydrated) return;
  const snapshot = structuredClone(state);
  persistChain = persistChain
    .then(async () => {
      await metaAdapter.save(CALENDAR_APP_META_KEY, snapshot);
      lastPersistError = null;
    })
    .catch((err) => {
      lastPersistError = err instanceof Error ? err.message : 'Calendar store persist failed.';
      console.error('[CalendarStore] Persist failed:', lastPersistError);
    });
}

export async function flushCalendarStore(): Promise<void> {
  await persistChain;
}

export async function hydrateCalendarStore(): Promise<void> {
  if (hydrated) return;
  if (hydratePromise) return hydratePromise;
  if (!metaAdapter.isConfigured()) {
    hydrated = true;
    return;
  }
  hydratePromise = (async () => {
    try {
      const loaded = await metaAdapter.load(CALENDAR_APP_META_KEY);
      if (loaded && typeof loaded === 'object') {
        state = {
          connections: loaded.connections || {},
          userConnections: loaded.userConnections || {},
          calendars: loaded.calendars || {},
          services: loaded.services || {},
          bookingPages: loaded.bookingPages || {},
          availability: loaded.availability || {},
          teamMembers: loaded.teamMembers || {},
          appointments: loaded.appointments || {},
          externalEvents: loaded.externalEvents || {},
          syncStates: loaded.syncStates || {},
          webhookChannels: loaded.webhookChannels || {},
          reminders: loaded.reminders || {},
          contactLinks: loaded.contactLinks || {},
          syncJobs: loaded.syncJobs || {},
          logs: Array.isArray(loaded.logs) ? loaded.logs : [],
        };
        recoverStuckSyncJobs();
      }
      hydrated = true;
      lastHydrateError = null;
    } catch (err) {
      lastHydrateError = err instanceof Error ? err.message : 'Failed to hydrate calendar store.';
      console.error('[CalendarStore] Hydrate failed:', lastHydrateError);
    } finally {
      hydratePromise = null;
    }
  })();
  return hydratePromise;
}

export function getCalendarPersistenceStatus() {
  return {
    metaKey: CALENDAR_APP_META_KEY,
    hydrated,
    lastHydrateError,
    lastPersistError,
    counts: {
      calendars: Object.keys(state.calendars).length,
      services: Object.keys(state.services).length,
      bookingPages: Object.keys(state.bookingPages).length,
      appointments: Object.keys(state.appointments).length,
      externalEvents: Object.keys(state.externalEvents).length,
      reminders: Object.keys(state.reminders).length,
      contactLinks: Object.keys(state.contactLinks).length,
    },
  };
}

// ==================== DEFAULT RULES ====================

export function createDefaultWeeklyRules(): DayAvailabilityRule[] {
  // Sunday–Thursday business week (friendly default for MENA) with Friday–Saturday off; fully editable.
  return [
    { dayOfWeek: 0, enabled: true, start: '09:00', end: '17:00', breaks: [{ start: '13:00', end: '14:00' }] },
    { dayOfWeek: 1, enabled: true, start: '09:00', end: '17:00', breaks: [{ start: '13:00', end: '14:00' }] },
    { dayOfWeek: 2, enabled: true, start: '09:00', end: '17:00', breaks: [{ start: '13:00', end: '14:00' }] },
    { dayOfWeek: 3, enabled: true, start: '09:00', end: '17:00', breaks: [{ start: '13:00', end: '14:00' }] },
    { dayOfWeek: 4, enabled: true, start: '09:00', end: '17:00', breaks: [{ start: '13:00', end: '14:00' }] },
    { dayOfWeek: 5, enabled: false, start: '09:00', end: '17:00', breaks: [] },
    { dayOfWeek: 6, enabled: false, start: '09:00', end: '17:00', breaks: [] },
  ];
}

export function ensureDefaultCalendarForTenant(tenantId: string, timezone = 'Africa/Cairo'): MarkaCalendar {
  const existing = Object.values(state.calendars).filter((c) => c.tenantId === tenantId);
  if (existing.length > 0) {
    return existing.find((c) => c.isDefault) || existing[0];
  }
  const now = new Date().toISOString();
  const cal: MarkaCalendar = {
    id: `cal_${crypto.randomBytes(6).toString('hex')}`,
    tenantId,
    name: 'Main Calendar',
    description: 'Default workspace scheduling calendar',
    color: '#F4B731',
    timezone,
    isDefault: true,
    active: true,
    syncDirection: 'none',
    syncEnabled: false,
    assignmentMode: 'manual',
    lastSyncStatus: 'idle',
    createdAt: now,
    updatedAt: now,
  };
  state.calendars[cal.id] = cal;
  ensureDefaultAvailability(tenantId, cal.id, timezone);
  schedulePersist();
  return cal;
}

export function ensureDefaultAvailability(
  tenantId: string,
  calendarId: string,
  timezone = 'Africa/Cairo'
): CalendarAvailability {
  const existing = Object.values(state.availability).find(
    (a) => a.tenantId === tenantId && a.calendarId === calendarId && !a.userId
  );
  if (existing) return existing;
  const now = new Date().toISOString();
  const avail: CalendarAvailability = {
    id: `av_${crypto.randomBytes(6).toString('hex')}`,
    tenantId,
    calendarId,
    timezone,
    weeklyRules: createDefaultWeeklyRules(),
    dateOverrides: [],
    minNoticeMinutes: 60,
    maxAdvanceDays: 60,
    dailyBookingLimit: 0,
    slotIntervalMinutes: 30,
    updatedAt: now,
  };
  state.availability[avail.id] = avail;
  schedulePersist();
  return avail;
}

// ==================== CONNECTIONS ====================

export function toPublicConnection(
  rec: GoogleConnectionRecord | null | undefined,
  connectionScope?: 'user' | 'tenant'
): CalendarConnectionPublic | null {
  if (!rec) return null;
  const scopes = rec.grantedScopes || [];
  const hasScope = (s: string) => scopes.some((gs) => gs.toLowerCase().includes(s.toLowerCase()));
  return {
    id: rec.id,
    tenantId: rec.tenantId,
    ...(rec.userId ? { userId: rec.userId } : {}),
    ...(connectionScope ? { connectionScope } : rec.userId ? { connectionScope: 'user' as const } : { connectionScope: 'tenant' as const }),
    provider: 'google',
    email: rec.email,
    displayName: rec.displayName,
    photoUrl: rec.photoUrl,
    status: rec.status,
    authMode: rec.authMode,
    hasRefreshToken: Boolean(rec.refreshTokenEnc),
    grantedScopes: scopes,
    calendarAccessGranted: hasScope('auth/calendar'),
    gmailAccessGranted: hasScope('gmail') || hasScope('mail.google.com'),
    contactsAccessGranted: hasScope('contacts'),
    driveAccessGranted: hasScope('drive'),
    ...(rec.contentFolderId ? { contentFolderId: rec.contentFolderId } : {}),
    ...(rec.contentFolderName ? { contentFolderName: rec.contentFolderName } : {}),
    tokenExpiresAt: rec.tokenExpiresAt,
    lastSyncAt: rec.lastSyncAt,
    lastError: rec.lastError,
    connectedAt: rec.connectedAt,
    updatedAt: rec.updatedAt,
  };
}

function userConnectionKey(tenantId: string, userId: string): string {
  return `${tenantId}:${userId}`;
}

export function getGoogleConnection(tenantId: string): GoogleConnectionRecord | null {
  return state.connections[tenantId] || null;
}

export function getUserGoogleConnection(tenantId: string, userId: string): GoogleConnectionRecord | null {
  if (!tenantId || !userId) return null;
  return state.userConnections[userConnectionKey(tenantId, userId)] || null;
}

export function getEffectiveGoogleConnection(
  tenantId: string,
  userId?: string
): { connection: GoogleConnectionRecord | null; scope: 'user' | 'tenant' | 'none' } {
  if (userId) {
    const userConn = getUserGoogleConnection(tenantId, userId);
    if (userConn && userConn.status !== 'disconnected') {
      return { connection: userConn, scope: 'user' };
    }
  }
  const tenantConn = getGoogleConnection(tenantId);
  if (tenantConn && tenantConn.status !== 'disconnected') {
    return { connection: tenantConn, scope: 'tenant' };
  }
  if (userId) {
    const userConn = getUserGoogleConnection(tenantId, userId);
    if (userConn) return { connection: userConn, scope: 'user' };
  }
  if (tenantConn) return { connection: tenantConn, scope: 'tenant' };
  return { connection: null, scope: 'none' };
}

export function upsertGoogleConnection(
  tenantId: string,
  patch: Partial<GoogleConnectionRecord>
): GoogleConnectionRecord {
  const now = new Date().toISOString();
  const existing = state.connections[tenantId];
  const next: GoogleConnectionRecord = {
    ...existing,
    ...patch,
    id: patch.id || existing?.id || `gconn_${crypto.randomBytes(6).toString('hex')}`,
    tenantId,
    provider: 'google',
    status: patch.status || existing?.status || 'connected',
    authMode: patch.authMode || existing?.authMode || 'browser_session',
    grantedScopes: patch.grantedScopes || existing?.grantedScopes || [],
    updatedAt: now,
  };
  state.connections[tenantId] = next;
  schedulePersist();
  return next;
}

export function upsertUserGoogleConnection(
  tenantId: string,
  userId: string,
  patch: Partial<GoogleConnectionRecord>
): GoogleConnectionRecord {
  const now = new Date().toISOString();
  const key = userConnectionKey(tenantId, userId);
  const existing = state.userConnections[key];
  const next: GoogleConnectionRecord = {
    ...existing,
    ...patch,
    id: patch.id || existing?.id || `ugconn_${crypto.randomBytes(6).toString('hex')}`,
    tenantId,
    userId,
    provider: 'google',
    status: patch.status || existing?.status || 'connected',
    authMode: patch.authMode || existing?.authMode || 'browser_session',
    grantedScopes: patch.grantedScopes || existing?.grantedScopes || [],
    updatedAt: now,
  };
  state.userConnections[key] = next;
  schedulePersist();
  return next;
}

export function disconnectGoogleConnection(tenantId: string): void {
  const existing = state.connections[tenantId];
  if (!existing) return;
  state.connections[tenantId] = {
    ...existing,
    status: 'disconnected',
    authMode: 'none',
    accessTokenEnc: undefined,
    refreshTokenEnc: undefined,
    tokenExpiresAt: undefined,
    contentFolderId: undefined,
    contentFolderName: undefined,
    contentFolderCheckedAt: undefined,
    updatedAt: new Date().toISOString(),
  };
  schedulePersist();
}

export function disconnectUserGoogleConnection(tenantId: string, userId: string): void {
  const key = userConnectionKey(tenantId, userId);
  const existing = state.userConnections[key];
  if (!existing) return;
  state.userConnections[key] = {
    ...existing,
    status: 'disconnected',
    authMode: 'none',
    accessTokenEnc: undefined,
    refreshTokenEnc: undefined,
    tokenExpiresAt: undefined,
    contentFolderId: undefined,
    contentFolderName: undefined,
    contentFolderCheckedAt: undefined,
    updatedAt: new Date().toISOString(),
  };
  schedulePersist();
}

// ==================== CALENDARS ====================

export function listCalendars(tenantId: string): MarkaCalendar[] {
  return Object.values(state.calendars)
    .filter((c) => c.tenantId === tenantId)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.createdAt.localeCompare(b.createdAt));
}

export function getCalendar(tenantId: string, calendarId: string): MarkaCalendar | null {
  const c = state.calendars[calendarId];
  return c && c.tenantId === tenantId ? c : null;
}

export function saveCalendar(cal: MarkaCalendar): MarkaCalendar {
  if (cal.isDefault) {
    for (const other of Object.values(state.calendars)) {
      if (other.tenantId === cal.tenantId && other.id !== cal.id && other.isDefault) {
        other.isDefault = false;
      }
    }
  }
  state.calendars[cal.id] = cal;
  schedulePersist();
  return cal;
}

export function deleteCalendar(tenantId: string, calendarId: string): boolean {
  const c = state.calendars[calendarId];
  if (!c || c.tenantId !== tenantId) return false;
  delete state.calendars[calendarId];
  schedulePersist();
  return true;
}

// ==================== SERVICES ====================

export function listBookingServices(tenantId: string, calendarId?: string): BookingService[] {
  return Object.values(state.services)
    .filter((s) => s.tenantId === tenantId && (!calendarId || s.calendarId === calendarId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function getBookingService(tenantId: string, serviceId: string): BookingService | null {
  const s = state.services[serviceId];
  return s && s.tenantId === tenantId ? s : null;
}

export function saveBookingService(service: BookingService): BookingService {
  state.services[service.id] = service;
  schedulePersist();
  return service;
}

export function deleteBookingService(tenantId: string, serviceId: string): boolean {
  const s = state.services[serviceId];
  if (!s || s.tenantId !== tenantId) return false;
  delete state.services[serviceId];
  schedulePersist();
  return true;
}

// ==================== BOOKING PAGES ====================

export function listBookingPages(tenantId: string): BookingPage[] {
  return Object.values(state.bookingPages)
    .filter((p) => p.tenantId === tenantId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getBookingPage(tenantId: string, pageId: string): BookingPage | null {
  const p = state.bookingPages[pageId];
  return p && p.tenantId === tenantId ? p : null;
}

export function findPublicBookingPage(tenantSlug: string, pageSlug: string): BookingPage | null {
  const tSlug = tenantSlug.trim().toLowerCase();
  const pSlug = pageSlug.trim().toLowerCase();
  return (
    Object.values(state.bookingPages).find(
      (p) =>
        p.status === 'published' &&
        p.tenantSlug.toLowerCase() === tSlug &&
        p.slug.toLowerCase() === pSlug
    ) || null
  );
}

export function saveBookingPage(page: BookingPage): BookingPage {
  state.bookingPages[page.id] = page;
  schedulePersist();
  return page;
}

export function deleteBookingPage(tenantId: string, pageId: string): boolean {
  const p = state.bookingPages[pageId];
  if (!p || p.tenantId !== tenantId) return false;
  delete state.bookingPages[pageId];
  schedulePersist();
  return true;
}

// ==================== AVAILABILITY ====================

export function getAvailability(
  tenantId: string,
  calendarId: string,
  userId?: string
): CalendarAvailability | null {
  return (
    Object.values(state.availability).find(
      (a) =>
        a.tenantId === tenantId &&
        a.calendarId === calendarId &&
        (userId ? a.userId === userId : !a.userId)
    ) || null
  );
}

export function listAvailabilityForCalendar(tenantId: string, calendarId: string): CalendarAvailability[] {
  return Object.values(state.availability).filter(
    (a) => a.tenantId === tenantId && a.calendarId === calendarId
  );
}

export function saveAvailability(avail: CalendarAvailability): CalendarAvailability {
  state.availability[avail.id] = avail;
  schedulePersist();
  return avail;
}

// ==================== TEAM MEMBERS ====================

export function listTeamMembers(tenantId: string, calendarId?: string): CalendarTeamMember[] {
  return Object.values(state.teamMembers).filter(
    (m) => m.tenantId === tenantId && (!calendarId || m.calendarId === calendarId)
  );
}

export function saveTeamMember(member: CalendarTeamMember): CalendarTeamMember {
  state.teamMembers[member.id] = member;
  schedulePersist();
  return member;
}

export function deleteTeamMember(tenantId: string, memberId: string): boolean {
  const m = state.teamMembers[memberId];
  if (!m || m.tenantId !== tenantId) return false;
  delete state.teamMembers[memberId];
  schedulePersist();
  return true;
}

// ==================== APPOINTMENTS ====================

export function toPublicAppointment(apt: StoredAppointment): Appointment {
  const { manageTokenHash: _hidden, ...pub } = apt;
  return pub;
}

export function listAppointments(tenantId: string, filters?: {
  calendarId?: string;
  status?: string;
  assignedUserId?: string;
  contactId?: string;
  from?: string;
  to?: string;
  search?: string;
}): StoredAppointment[] {
  const fromMs = filters?.from ? Date.parse(filters.from) : NaN;
  const toMs = filters?.to ? Date.parse(filters.to) : NaN;
  const q = (filters?.search || '').trim().toLowerCase();

  return Object.values(state.appointments)
    .filter((a) => {
      if (a.tenantId !== tenantId) return false;
      if (filters?.calendarId && a.calendarId !== filters.calendarId) return false;
      if (filters?.status && filters.status !== 'all' && a.status !== filters.status) return false;
      if (filters?.assignedUserId && a.assignedUserId !== filters.assignedUserId) return false;
      if (filters?.contactId && a.contactId !== filters.contactId) return false;
      if (Number.isFinite(fromMs) && Date.parse(a.endTime) < fromMs) return false;
      if (Number.isFinite(toMs) && Date.parse(a.startTime) > toMs) return false;
      if (q) {
        const hay = `${a.title} ${a.attendeeName} ${a.attendeeEmail || ''} ${a.attendeePhone || ''} ${a.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
}

export function getAppointment(tenantId: string, appointmentId: string): StoredAppointment | null {
  const a = state.appointments[appointmentId];
  return a && a.tenantId === tenantId ? a : null;
}

export function findAppointmentByGoogleEventId(
  tenantId: string,
  externalEventId: string
): StoredAppointment | null {
  return (
    Object.values(state.appointments).find(
      (a) => a.tenantId === tenantId && a.externalGoogleEventId === externalEventId
    ) || null
  );
}

export function findAppointmentByIdempotencyKey(
  tenantId: string,
  idempotencyKey: string
): StoredAppointment | null {
  if (!idempotencyKey) return null;
  return (
    Object.values(state.appointments).find(
      (a) => a.tenantId === tenantId && a.idempotencyKey === idempotencyKey
    ) || null
  );
}

export function findAppointmentByManageToken(rawToken: string): StoredAppointment | null {
  if (!rawToken || rawToken.length < 16) return null;
  const hash = hashSecretToken(rawToken);
  return (
    Object.values(state.appointments).find(
      (a) => a.manageTokenHash && verifySecretTokenHash(rawToken, a.manageTokenHash)
    ) || Object.values(state.appointments).find((a) => a.manageTokenHash === hash) || null
  );
}

export function saveAppointment(apt: StoredAppointment): StoredAppointment {
  state.appointments[apt.id] = apt;
  schedulePersist();
  return apt;
}

export function deleteAppointment(tenantId: string, appointmentId: string): boolean {
  const a = state.appointments[appointmentId];
  if (!a || a.tenantId !== tenantId) return false;
  delete state.appointments[appointmentId];
  schedulePersist();
  return true;
}

// ==================== EXTERNAL GOOGLE EVENTS ====================

export function listExternalEvents(
  tenantId: string,
  filters?: { calendarId?: string; googleCalendarId?: string; from?: string; to?: string }
): CalendarExternalEvent[] {
  const fromMs = filters?.from ? Date.parse(filters.from) : NaN;
  const toMs = filters?.to ? Date.parse(filters.to) : NaN;
  return Object.values(state.externalEvents)
    .filter((e) => {
      if (e.tenantId !== tenantId) return false;
      if (filters?.calendarId && e.calendarId !== filters.calendarId) return false;
      if (filters?.googleCalendarId && e.googleCalendarId !== filters.googleCalendarId) return false;
      if (Number.isFinite(fromMs) && Date.parse(e.endTime) < fromMs) return false;
      if (Number.isFinite(toMs) && Date.parse(e.startTime) > toMs) return false;
      return true;
    })
    .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
}

export function upsertExternalEvent(ev: CalendarExternalEvent): CalendarExternalEvent {
  state.externalEvents[ev.id] = ev;
  schedulePersist();
  return ev;
}

export function deleteExternalEventByRemoteId(
  tenantId: string,
  googleCalendarId: string,
  externalEventId: string
): boolean {
  const found = Object.values(state.externalEvents).find(
    (e) =>
      e.tenantId === tenantId &&
      e.googleCalendarId === googleCalendarId &&
      e.externalEventId === externalEventId
  );
  if (!found) return false;
  delete state.externalEvents[found.id];
  schedulePersist();
  return true;
}

export function clearExternalEventsForCalendar(tenantId: string, googleCalendarId: string): void {
  for (const [id, ev] of Object.entries(state.externalEvents)) {
    if (ev.tenantId === tenantId && ev.googleCalendarId === googleCalendarId) {
      delete state.externalEvents[id];
    }
  }
  schedulePersist();
}

// ==================== SYNC STATES ====================

export function getSyncState(
  tenantId: string,
  resourceType: CalendarSyncState['resourceType'],
  resourceKey: string
): CalendarSyncState | null {
  return (
    Object.values(state.syncStates).find(
      (s) =>
        s.tenantId === tenantId &&
        s.resourceType === resourceType &&
        s.resourceKey === resourceKey
    ) || null
  );
}

export function upsertSyncState(
  tenantId: string,
  resourceType: CalendarSyncState['resourceType'],
  resourceKey: string,
  patch: Partial<CalendarSyncState>
): CalendarSyncState {
  const now = new Date().toISOString();
  const existing = getSyncState(tenantId, resourceType, resourceKey);
  const next: CalendarSyncState = {
    id: existing?.id || `cs_${crypto.randomBytes(6).toString('hex')}`,
    tenantId,
    resourceType,
    resourceKey,
    status: 'idle',
    errorCount: 0,
    ...existing,
    ...patch,
    updatedAt: now,
  };
  state.syncStates[next.id] = next;
  schedulePersist();
  return next;
}

// ==================== WEBHOOK CHANNELS ====================

export function saveWebhookChannel(channel: StoredWebhookChannel): StoredWebhookChannel {
  state.webhookChannels[channel.id] = channel;
  schedulePersist();
  return channel;
}

export function getWebhookChannelById(channelId: string): StoredWebhookChannel | null {
  return state.webhookChannels[channelId] || null;
}

export function listWebhookChannels(tenantId: string): CalendarWebhookChannel[] {
  return Object.values(state.webhookChannels)
    .filter((c) => c.tenantId === tenantId)
    .map(({ tokenHash: _h, ...pub }) => pub);
}

export function listExpiringWebhookChannels(withinMs = 24 * 60 * 60 * 1000): StoredWebhookChannel[] {
  const threshold = Date.now() + withinMs;
  return Object.values(state.webhookChannels).filter(
    (c) => c.active && Date.parse(c.expiration) <= threshold
  );
}

export function deactivateWebhookChannel(channelId: string): boolean {
  const existing = state.webhookChannels[channelId];
  if (!existing) return false;
  existing.active = false;
  schedulePersist();
  return true;
}

export function listActiveSyncedCalendars(): MarkaCalendar[] {
  return Object.values(state.calendars).filter(
    (c) => c.active && c.syncEnabled && Boolean(c.googleCalendarId) && c.syncDirection !== 'none'
  );
}

export function listActiveGoogleConnections(): GoogleConnectionRecord[] {
  return Object.values(state.connections).filter(
    (c) => c.status === 'connected' && c.authMode === 'offline_oauth'
  );
}

export function findExternalEventByRemoteId(
  tenantId: string,
  googleCalendarId: string,
  externalEventId: string
): CalendarExternalEvent | null {
  return (
    Object.values(state.externalEvents).find(
      (ev) =>
        ev.tenantId === tenantId &&
        ev.googleCalendarId === googleCalendarId &&
        ev.externalEventId === externalEventId
    ) || null
  );
}

// ==================== REMINDERS ====================

export function listReminders(tenantId?: string, filters?: {
  appointmentId?: string;
  status?: AppointmentReminder['status'];
}): AppointmentReminder[] {
  return Object.values(state.reminders)
    .filter((r) => {
      if (tenantId && r.tenantId !== tenantId) return false;
      if (filters?.appointmentId && r.appointmentId !== filters.appointmentId) return false;
      if (filters?.status && r.status !== filters.status) return false;
      return true;
    })
    .sort((a, b) => Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor));
}

export function findReminderByDedupeKey(dedupeKey: string): AppointmentReminder | null {
  return Object.values(state.reminders).find((r) => r.dedupeKey === dedupeKey) || null;
}

export function saveReminder(reminder: AppointmentReminder): AppointmentReminder {
  state.reminders[reminder.id] = reminder;
  schedulePersist();
  return reminder;
}

// ==================== GOOGLE CONTACT LINKS ====================

export function listGoogleContactLinks(tenantId: string): GoogleContactLinkRecord[] {
  return Object.values(state.contactLinks).filter((l) => l.tenantId === tenantId);
}

export function findGoogleContactLinkByResource(
  tenantId: string,
  resourceName: string
): GoogleContactLinkRecord | null {
  return (
    Object.values(state.contactLinks).find(
      (l) => l.tenantId === tenantId && l.googleResourceName === resourceName
    ) || null
  );
}

export function findGoogleContactLinkByContactId(
  tenantId: string,
  contactId: string
): GoogleContactLinkRecord | null {
  return (
    Object.values(state.contactLinks).find(
      (l) => l.tenantId === tenantId && l.contactId === contactId
    ) || null
  );
}

export function saveGoogleContactLink(link: GoogleContactLinkRecord): GoogleContactLinkRecord {
  state.contactLinks[link.id] = link;
  schedulePersist();
  return link;
}

// ==================== SYNC JOBS ====================

export function enqueueSyncJob(
  input: Omit<GoogleSyncJob, 'id' | 'status' | 'attempts' | 'createdAt' | 'updatedAt'>
): GoogleSyncJob {
  const now = new Date().toISOString();
  // Deduplicate active pending/processing job for the same (tenant, type, entity)
  const existing = Object.values(state.syncJobs).find(
    (j) =>
      j.tenantId === input.tenantId &&
      j.type === input.type &&
      j.entityId === input.entityId &&
      (j.status === 'pending' || j.status === 'processing')
  );
  if (existing) {
    if (input.payload) {
      existing.payload = { ...(existing.payload || {}), ...input.payload };
    }
    if (Date.parse(input.nextRunAt) < Date.parse(existing.nextRunAt) && existing.status === 'pending') {
      existing.nextRunAt = input.nextRunAt;
    }
    existing.maxAttempts = Math.max(existing.maxAttempts, input.maxAttempts);
    existing.updatedAt = now;
    schedulePersist();
    return existing;
  }

  const job: GoogleSyncJob = {
    ...input,
    id: `gsj_${crypto.randomBytes(6).toString('hex')}`,
    status: 'pending',
    attempts: 0,
    createdAt: now,
    updatedAt: now,
  };
  state.syncJobs[job.id] = job;
  const keys = Object.keys(state.syncJobs);
  if (keys.length > MAX_JOBS) {
    const doneOld = Object.values(state.syncJobs)
      .filter((j) => j.status === 'done' || j.status === 'failed')
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    for (const old of doneOld.slice(0, keys.length - MAX_JOBS)) {
      delete state.syncJobs[old.id];
    }
  }
  schedulePersist();
  return job;
}

export function recoverStuckSyncJobs(staleMs = 5 * 60_000): number {
  const nowMs = Date.now();
  let recovered = 0;
  for (const job of Object.values(state.syncJobs)) {
    if (job.status === 'processing' && nowMs - Date.parse(job.updatedAt) >= 0 && staleMs >= 0) {
      // On boot hydration, reset any job left in `processing` back to `pending`.
      job.status = 'pending';
      job.nextRunAt = new Date(nowMs).toISOString();
      job.updatedAt = new Date(nowMs).toISOString();
      recovered += 1;
    }
  }
  if (recovered > 0) schedulePersist();
  return recovered;
}

export function listDueSyncJobs(nowIso = new Date().toISOString()): GoogleSyncJob[] {
  const nowMs = Date.parse(nowIso);
  return Object.values(state.syncJobs)
    .filter((j) => j.status === 'pending' && Date.parse(j.nextRunAt) <= nowMs)
    .sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt));
}

export function claimDueSyncJobs(maxJobs = 10, nowIso = new Date().toISOString()): GoogleSyncJob[] {
  const due = listDueSyncJobs(nowIso).slice(0, maxJobs);
  const claimed: GoogleSyncJob[] = [];
  for (const job of due) {
    if (job.status !== 'pending') continue;
    job.status = 'processing';
    job.attempts = (job.attempts || 0) + 1;
    job.updatedAt = nowIso;
    claimed.push(job);
  }
  if (claimed.length > 0) schedulePersist();
  return claimed;
}

export function listSyncJobs(tenantId: string, limit = 50): GoogleSyncJob[] {
  return Object.values(state.syncJobs)
    .filter((j) => j.tenantId === tenantId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

export function saveSyncJob(job: GoogleSyncJob): GoogleSyncJob {
  job.updatedAt = new Date().toISOString();
  state.syncJobs[job.id] = job;
  schedulePersist();
  return job;
}

// ==================== LOGS ====================

export function recordCalendarLog(entry: Omit<CalendarSyncLog, 'id' | 'createdAt'>): CalendarSyncLog {
  const log: CalendarSyncLog = {
    ...entry,
    id: `clog_${crypto.randomBytes(5).toString('hex')}`,
    createdAt: new Date().toISOString(),
  };
  state.logs.unshift(log);
  if (state.logs.length > MAX_SYNC_LOGS) {
    state.logs.length = MAX_SYNC_LOGS;
  }
  schedulePersist();
  return log;
}

export function listCalendarLogs(tenantId: string, limit = 80): CalendarSyncLog[] {
  return state.logs.filter((l) => l.tenantId === tenantId).slice(0, limit);
}

// ==================== HELPERS ====================

export function slugifyText(input: string): string {
  return String(input || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'booking';
}

export function normalizeEmailKey(email?: string): string {
  return String(email || '').trim().toLowerCase();
}

export function normalizePhoneKey(phone?: string): string {
  const digits = String(phone || '').replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) return digits.slice(2);
  return digits;
}
