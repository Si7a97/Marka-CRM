import { getAuthToken } from './api.ts';
import { connectGoogleWorkspace, getWorkspaceAccessTokenSync } from './firebase.ts';
import type {
  Appointment,
  AppointmentReminder,
  AvailableTimeSlot,
  BookingPage,
  BookingService,
  CalendarAvailability,
  CalendarConnectionPublic,
  CalendarEcosystemOverview,
  CalendarExternalEvent,
  CalendarSyncLog,
  CalendarTeamMember,
  CalendarWebhookChannel,
  Contact,
  GmailAttachmentInput,
  GmailMessageDetail,
  GmailThreadSummary,
  GoogleCalendarSummaryItem,
  GoogleContactEntry,
  GoogleContactLinkRecord,
  MarkaCalendar,
  PublicBookingPageResponse,
} from '../types.ts';

async function calRequest<T>(
  path: string,
  options: RequestInit = {},
  opts: { includeAuth?: boolean; includeGoogleToken?: boolean } = {}
): Promise<T> {
  const { includeAuth = true, includeGoogleToken = true } = opts;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'Marka-SPA',
    ...((options.headers as Record<string, string> | undefined) || {}),
  };

  if (includeAuth) {
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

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
    };
    err.status = res.status;
    if (typeof data.code === 'string') err.code = data.code;
    throw err;
  }
  return data as T;
}

export interface GoogleServicesAvailability {
  gmail: boolean;
  drive: boolean;
  calendar: boolean;
  contacts: boolean;
  sheets: boolean;
  tasks: boolean;
  meet: boolean;
}

export interface GoogleStatusPayload {
  connection: CalendarConnectionPublic | null;
  userConnection?: CalendarConnectionPublic | null;
  effectiveConnection?: CalendarConnectionPublic | null;
  connectionScope?: 'user' | 'tenant' | 'none';
  canManageWorkspaceConnection?: boolean;
  services?: GoogleServicesAvailability;
  offlineOAuthConfigured: boolean;
  requiredScopes: string[];
  webhookUrl: string;
  redirectUri?: string;
}

export const calendarApi = {
  // ---- Google Connection & OAuth ----
  getGoogleStatus: () => calRequest<GoogleStatusPayload>('/google/status'),
  syncGoogleSession: (body: {
    email?: string;
    displayName?: string;
    photoUrl?: string;
    grantedScopes?: string[];
  }) =>
    calRequest<{
      connection: CalendarConnectionPublic | null;
      userConnection?: CalendarConnectionPublic | null;
      effectiveConnection?: CalendarConnectionPublic | null;
      connectionScope?: 'user' | 'tenant' | 'none';
      services?: GoogleServicesAvailability;
    }>('/google/connection/sync-session', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  disconnectGoogle: (scope?: 'all' | 'user') =>
    calRequest<{
      ok: boolean;
      connection: CalendarConnectionPublic | null;
      userConnection?: CalendarConnectionPublic | null;
      effectiveConnection?: CalendarConnectionPublic | null;
      connectionScope?: 'user' | 'tenant' | 'none';
      services?: GoogleServicesAvailability;
    }>('/google/disconnect', {
      method: 'POST',
      body: JSON.stringify(scope ? { scope } : {}),
    }),
  startGoogleOfflineOAuth: (returnTo?: string) =>
    calRequest<{ authUrl?: string; url?: string }>(
      `/google/oauth/start${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`
    ),

  // ---- Calendar Ecosystem Overview ----
  getOverview: () => calRequest<CalendarEcosystemOverview>('/calendar/overview'),

  // ---- Calendars CRUD & Sync ----
  listCalendars: () =>
    calRequest<{ calendars: MarkaCalendar[]; webhookChannels: CalendarWebhookChannel[] }>('/calendar/calendars'),
  createCalendar: (body: Partial<MarkaCalendar>) =>
    calRequest<{ calendar: MarkaCalendar }>('/calendar/calendars', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateCalendar: (id: string, body: Partial<MarkaCalendar>) =>
    calRequest<{ calendar: MarkaCalendar }>(`/calendar/calendars/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteCalendar: (id: string) =>
    calRequest<{ ok: boolean }>(`/calendar/calendars/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  listGoogleCalendars: () =>
    calRequest<{ calendars: GoogleCalendarSummaryItem[]; authMode?: string }>('/calendar/google/calendars'),
  syncCalendar: (id: string, opts: { fullResync?: boolean } = {}) =>
    calRequest<{
      ok: boolean;
      pulled: number;
      pushed: number;
      conflicts: number;
      fullResyncTriggered: boolean;
      errors: string[];
    }>(`/calendar/calendars/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),
  enableCalendarWatch: (id: string) =>
    calRequest<{ channel: CalendarWebhookChannel }>(`/calendar/calendars/${encodeURIComponent(id)}/watch`, {
      method: 'POST',
    }),

  // ---- Services CRUD ----
  listServices: (calendarId?: string) =>
    calRequest<{ services: BookingService[] }>(
      `/calendar/services${calendarId ? `?calendarId=${encodeURIComponent(calendarId)}` : ''}`
    ),
  createService: (body: Partial<BookingService>) =>
    calRequest<{ service: BookingService }>('/calendar/services', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateService: (id: string, body: Partial<BookingService>) =>
    calRequest<{ service: BookingService }>(`/calendar/services/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteService: (id: string) =>
    calRequest<{ ok: boolean }>(`/calendar/services/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // ---- Availability ----
  getAvailability: (calendarId: string) =>
    calRequest<{ availability: CalendarAvailability }>(
      `/calendar/availability/${encodeURIComponent(calendarId)}`
    ),
  saveAvailability: (calendarId: string, body: Partial<CalendarAvailability>) =>
    calRequest<{ availability: CalendarAvailability }>(
      `/calendar/availability/${encodeURIComponent(calendarId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      }
    ),

  // ---- Team Members ----
  listTeam: (calendarId?: string) =>
    calRequest<{ members: CalendarTeamMember[] }>(
      `/calendar/team${calendarId ? `?calendarId=${encodeURIComponent(calendarId)}` : ''}`
    ),
  saveTeamMember: (body: Partial<CalendarTeamMember>) =>
    calRequest<{ member: CalendarTeamMember }>('/calendar/team', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteTeamMember: (id: string) =>
    calRequest<{ ok: boolean }>(`/calendar/team/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // ---- Booking Pages ----
  listBookingPages: () => calRequest<{ pages: BookingPage[] }>('/booking-pages'),
  createBookingPage: (body: Partial<BookingPage>) =>
    calRequest<{ page: BookingPage }>('/booking-pages', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateBookingPage: (id: string, body: Partial<BookingPage>) =>
    calRequest<{ page: BookingPage }>(`/booking-pages/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  duplicateBookingPage: (id: string) =>
    calRequest<{ page: BookingPage }>(`/booking-pages/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
    }),
  deleteBookingPage: (id: string) =>
    calRequest<{ ok: boolean }>(`/booking-pages/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // ---- Appointments ----
  listAppointments: (params: {
    calendarId?: string;
    status?: string;
    assignedUserId?: string;
    contactId?: string;
    from?: string;
    to?: string;
    search?: string;
  } = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v) qs.set(k, v);
    });
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return calRequest<{
      appointments: Appointment[];
      externalEvents: CalendarExternalEvent[];
      reminders: AppointmentReminder[];
    }>(`/calendar/appointments${suffix}`);
  },
  createAppointment: (body: Partial<Appointment> & { createMeetLink?: boolean }) =>
    calRequest<{ appointment: Appointment }>('/calendar/appointments', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateAppointment: (
    id: string,
    body: Partial<Appointment> & { resolveConflict?: 'keep_local' | 'keep_remote' }
  ) =>
    calRequest<{ appointment: Appointment }>(`/calendar/appointments/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteAppointment: (id: string) =>
    calRequest<{ ok: boolean; appointment: Appointment }>(
      `/calendar/appointments/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  // ---- Public Booking (no login required) ----
  getPublicBookingPage: (tenantSlug: string, pageSlug: string) =>
    calRequest<PublicBookingPageResponse>(
      `/public/booking/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(pageSlug)}`,
      {},
      { includeAuth: false, includeGoogleToken: false }
    ),
  getPublicAvailability: (
    tenantSlug: string,
    pageSlug: string,
    params: { date: string; serviceId?: string; timezone?: string }
  ) => {
    const qs = new URLSearchParams({ date: params.date });
    if (params.serviceId) qs.set('serviceId', params.serviceId);
    if (params.timezone) qs.set('timezone', params.timezone);
    return calRequest<{ date: string; timezone: string; slots: AvailableTimeSlot[] }>(
      `/public/booking/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(pageSlug)}/availability?${qs.toString()}`,
      {},
      { includeAuth: false, includeGoogleToken: false }
    );
  },
  submitPublicBooking: (
    tenantSlug: string,
    pageSlug: string,
    body: {
      serviceId?: string;
      startTime: string;
      timezone: string;
      attendeeName: string;
      attendeeEmail: string;
      attendeePhone?: string;
      notes?: string;
      customResponses?: Record<string, string | boolean | number>;
      consentAccepted?: boolean;
      website_hp?: string;
      idempotencyKey?: string;
    }
  ) =>
    calRequest<{ appointment: Appointment }>(
      `/public/booking/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(pageSlug)}/book`,
      { method: 'POST', body: JSON.stringify(body) },
      { includeAuth: false, includeGoogleToken: false }
    ),
  getManagedBooking: (token: string) =>
    calRequest<{
      appointment: Appointment;
      page: BookingPage | null;
      calendarName: string;
      service: BookingService | null;
    }>(`/public/booking/manage/${encodeURIComponent(token)}`, {}, { includeAuth: false, includeGoogleToken: false }),
  cancelManagedBooking: (token: string, reason?: string) =>
    calRequest<{ appointment: Appointment }>(
      `/public/booking/manage/${encodeURIComponent(token)}/cancel`,
      { method: 'POST', body: JSON.stringify({ reason }) },
      { includeAuth: false, includeGoogleToken: false }
    ),
  rescheduleManagedBooking: (token: string, body: { startTime: string; timezone?: string }) =>
    calRequest<{ appointment: Appointment }>(
      `/public/booking/manage/${encodeURIComponent(token)}/reschedule`,
      { method: 'POST', body: JSON.stringify(body) },
      { includeAuth: false, includeGoogleToken: false }
    ),

  // ---- Gmail inside Conversations ----
  listGmailThreads: (query = '', maxResults = 25) => {
    const qs = new URLSearchParams({ maxResults: String(maxResults) });
    if (query.trim()) qs.set('q', query.trim());
    return calRequest<{ threads: GmailThreadSummary[]; authMode?: string }>(`/gmail/threads?${qs.toString()}`);
  },
  getGmailThread: (threadId: string) =>
    calRequest<{ messages: GmailMessageDetail[] }>(`/gmail/threads/${encodeURIComponent(threadId)}`),
  sendGmail: (body: {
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
  }) =>
    calRequest<{ ok: boolean; id: string; threadId: string }>('/gmail/send', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  syncGmail: () =>
    calRequest<{ ok: boolean; resetRequired: boolean; newMessagesCount: number; historyId?: string }>(
      '/gmail/sync',
      { method: 'POST' }
    ),
  downloadGmailAttachment: async (params: {
    messageId: string;
    attachmentId: string;
    filename?: string;
    mimeType?: string;
  }): Promise<void> => {
    const headers: Record<string, string> = { 'X-Requested-With': 'Marka-SPA' };
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const gToken = getWorkspaceAccessTokenSync();
    if (gToken) headers['X-Google-Access-Token'] = gToken;
    const qs = new URLSearchParams();
    if (params.filename) qs.set('filename', params.filename);
    if (params.mimeType) qs.set('mimeType', params.mimeType);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(
      `/api/v1/gmail/messages/${encodeURIComponent(params.messageId)}/attachments/${encodeURIComponent(params.attachmentId)}${suffix}`,
      { credentials: 'same-origin', headers }
    );
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error || `Failed to download attachment (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = params.filename || 'attachment';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  setGmailReadState: (threadId: string, unread: boolean) =>
    calRequest<{ ok: boolean; unread: boolean }>(`/gmail/threads/${encodeURIComponent(threadId)}/read-state`, {
      method: 'POST',
      body: JSON.stringify({ unread }),
    }),

  // ---- Google Contacts inside Contacts ----
  listGoogleContacts: (query = '') =>
    calRequest<{ contacts: GoogleContactEntry[]; linksCount: number; authMode?: string }>(
      `/google-contacts${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''}`
    ),
  syncGoogleContacts: (fullResync = false) =>
    calRequest<{ ok: boolean; jobId: string; status: string }>('/google-contacts/sync', {
      method: 'POST',
      body: JSON.stringify({ fullResync }),
    }),
  importGoogleContact: (body: {
    strategy: 'create' | 'link' | 'merge';
    person: GoogleContactEntry;
    targetContactId?: string;
  }) =>
    calRequest<{ contact: Contact; link: GoogleContactLinkRecord; deduplicated?: boolean }>(
      '/google-contacts/import',
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    ),
  pushContactToGoogle: (contactId: string) =>
    calRequest<{ ok: boolean; resourceName: string; link: GoogleContactLinkRecord }>(
      `/google-contacts/push/${encodeURIComponent(contactId)}`,
      { method: 'POST' }
    ),
};

export async function connectUnifiedGoogleAccount(
  returnTo = '/app?settingsTab=integrations&googleStatus=connected'
): Promise<{ mode: 'redirect' } | { mode: 'browser_session'; email?: string; displayName?: string }> {
  const status = await calendarApi.getGoogleStatus().catch(() => null);
  if (status?.offlineOAuthConfigured) {
    const res = await calendarApi.startGoogleOfflineOAuth(returnTo);
    const targetUrl = res.authUrl || res.url;
    if (targetUrl) {
      window.location.href = targetUrl;
      return { mode: 'redirect' };
    }
  }
  const res = await connectGoogleWorkspace();
  await calendarApi.syncGoogleSession({
    email: res.user.email || undefined,
    displayName: res.user.displayName || undefined,
    photoUrl: res.user.photoURL || undefined,
  });
  return {
    mode: 'browser_session',
    email: res.user.email || undefined,
    displayName: res.user.displayName || undefined,
  };
}

export type { CalendarSyncLog };
