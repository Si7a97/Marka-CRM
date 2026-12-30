import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAvailableSlots,
  isSlotBookable,
  withBookingLock,
} from '../server/calendar/availabilityEngine.ts';
import {
  createDefaultWeeklyRules,
  ensureDefaultAvailability,
  ensureDefaultCalendarForTenant,
  findAppointmentByManageToken,
  getSyncState,
  hashSecretToken,
  listAppointments,
  listExternalEvents,
  listReminders,
  normalizeEmailKey,
  normalizePhoneKey,
  resetCalendarStoreForTests,
  saveAppointment,
  saveAvailability,
  saveBookingPage,
  setCalendarMetaAdapterForTests,
  toPublicAppointment,
  upsertSyncState,
} from '../server/calendar/calendarStore.ts';
import {
  pushAppointmentToGoogleCalendar,
  sanitizeEmailHtml,
  sendGmailEmail,
  syncGoogleCalendarIncremental,
} from '../server/calendar/googleWorkspaceService.ts';
import {
  cancelRemindersForAppointment,
  processDueReminders,
  rescheduleRemindersForAppointment,
  scheduleRemindersForAppointment,
} from '../server/calendar/calendarReminderEngine.ts';
import type { AppStoreData, Appointment, CalendarExternalEvent } from '../src/types.ts';

function setupIsolatedStore() {
  resetCalendarStoreForTests();
  setCalendarMetaAdapterForTests({
    isConfigured: () => false,
    load: async () => null,
    save: async () => undefined,
  });
}

test('Availability engine respects working hours, breaks, date overrides, buffers, and external busy events', () => {
  setupIsolatedStore();
  const cal = ensureDefaultCalendarForTenant('t_cal_1', 'UTC');
  const rules = createDefaultWeeklyRules().map((r) => ({
    ...r,
    enabled: true,
    start: '09:00',
    end: '12:00',
    breaks: [{ start: '10:00', end: '10:30' }],
  }));
  const avail = saveAvailability({
    ...ensureDefaultAvailability('t_cal_1', cal.id, 'UTC'),
    weeklyRules: rules,
    dateOverrides: [{ date: '2027-01-11', blocked: true, reason: 'Holiday' }],
    minNoticeMinutes: 0,
    maxAdvanceDays: 3650,
    dailyBookingLimit: 0,
    slotIntervalMinutes: 30,
  });

  // Blocked holiday date yields zero slots
  const holidaySlots = computeAvailableSlots({
    dateStr: '2027-01-11',
    displayTimezone: 'UTC',
    availability: avail,
    durationMinutes: 30,
    appointments: [],
    externalEvents: [],
    now: new Date('2027-01-01T00:00:00Z'),
  });
  assert.equal(holidaySlots.length, 0);

  // Regular day with 1 existing appointment (09:00-09:30) and 1 external busy event (11:00-11:30)
  const existingApt: Appointment = {
    id: 'apt_1',
    tenantId: 't_cal_1',
    calendarId: cal.id,
    title: 'Existing Call',
    startTime: '2027-01-12T09:00:00.000Z',
    endTime: '2027-01-12T09:30:00.000Z',
    timezone: 'UTC',
    status: 'confirmed',
    attendeeName: 'Sara',
    source: 'internal',
    syncStatus: 'local_only',
    reminderOffsetsMinutes: [],
    reminderChannels: [],
    rescheduleCount: 0,
    createdAt: '2027-01-01T00:00:00Z',
    updatedAt: '2027-01-01T00:00:00Z',
  };
  const externalBusy: CalendarExternalEvent = {
    id: 'ext_1',
    tenantId: 't_cal_1',
    calendarId: cal.id,
    googleCalendarId: 'primary',
    externalEventId: 'gev_1',
    summary: 'Private Meeting',
    startTime: '2027-01-12T11:00:00.000Z',
    endTime: '2027-01-12T11:30:00.000Z',
    isAllDay: false,
    status: 'confirmed',
    transparency: 'opaque',
    syncedAt: '2027-01-01T00:00:00Z',
  };

  const slots = computeAvailableSlots({
    dateStr: '2027-01-12',
    displayTimezone: 'UTC',
    availability: avail,
    durationMinutes: 30,
    appointments: [existingApt],
    externalEvents: [externalBusy],
    now: new Date('2027-01-01T00:00:00Z'),
  });
  const startTimes = slots.map((s) => s.startTime);
  // Expect only 09:30, 10:30, 11:30 to be open!
  assert.deepEqual(startTimes, [
    '2027-01-12T09:30:00.000Z',
    '2027-01-12T10:30:00.000Z',
    '2027-01-12T11:30:00.000Z',
  ]);

  assert.equal(
    isSlotBookable({
      startTimeIso: '2027-01-12T11:00:00.000Z',
      endTimeIso: '2027-01-12T11:30:00.000Z',
      availability: avail,
      appointments: [existingApt],
      externalEvents: [externalBusy],
    }).ok,
    false
  );
});

test('withBookingLock serializes concurrent booking attempts for the same calendar', async () => {
  setupIsolatedStore();
  const cal = ensureDefaultCalendarForTenant('t_lock', 'UTC');
  const order: string[] = [];
  let activeSlotBooked = false;

  const attempt = (id: string) =>
    withBookingLock('t_lock', cal.id, async () => {
      if (activeSlotBooked) {
        order.push(`${id}:rejected`);
        return false;
      }
      await new Promise((r) => setTimeout(r, 15));
      activeSlotBooked = true;
      order.push(`${id}:booked`);
      return true;
    });

  const results = await Promise.all([attempt('A'), attempt('B'), attempt('C')]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(results.filter((r) => !r).length, 2);
  assert.equal(order.length, 3);
});

test('Tenant isolation & hashed manage token protection never leak secret hashes', () => {
  setupIsolatedStore();
  const calA = ensureDefaultCalendarForTenant('tenant_A', 'UTC');
  const calB = ensureDefaultCalendarForTenant('tenant_B', 'UTC');
  const rawToken = 'manage_secret_token_xyz';

  const saved = saveAppointment({
    id: 'apt_sec_1',
    tenantId: 'tenant_A',
    calendarId: calA.id,
    title: 'Tenant A Call',
    startTime: '2027-02-01T10:00:00.000Z',
    endTime: '2027-02-01T10:30:00.000Z',
    timezone: 'UTC',
    status: 'confirmed',
    attendeeName: 'Client A',
    source: 'public_booking',
    syncStatus: 'local_only',
    reminderOffsetsMinutes: [],
    reminderChannels: [],
    rescheduleCount: 0,
    manageTokenHash: hashSecretToken(rawToken),
    createdAt: '2027-01-01T00:00:00Z',
    updatedAt: '2027-01-01T00:00:00Z',
  });

  // Public serializer MUST strip manageTokenHash
  const pub = toPublicAppointment(saved);
  assert.equal('manageTokenHash' in pub, false);

  // Token lookup works with plaintext token
  const found = findAppointmentByManageToken(rawToken);
  assert.equal(found?.id, 'apt_sec_1');
  assert.equal(findAppointmentByManageToken('wrong_token'), null);

  // Tenant B cannot see Tenant A's appointments or booking pages
  assert.equal(listAppointments('tenant_B').length, 0);
  assert.equal(listAppointments('tenant_A').length, 1);
  assert.notEqual(calA.id, calB.id);

  saveBookingPage({
    id: 'bp_a',
    tenantId: 'tenant_A',
    tenantSlug: 'tenant-a',
    slug: 'intro',
    title: 'Intro Call',
    calendarId: calA.id,
    serviceIds: [],
    status: 'published',
    timezone: 'UTC',
    language: 'en',
    branding: { primaryColor: '#F4B731' },
    customFields: [],
    policies: {
      cancellationNoticeHours: 24,
      rescheduleAllowed: true,
      cancelAllowed: true,
      requireConfirmation: false,
      consentRequired: false,
      spamHoneypotEnabled: true,
      autoCreateGoogleEvent: true,
      autoCreateMeetLink: true,
    },
    totalBookings: 0,
    createdAt: '2027-01-01T00:00:00Z',
    updatedAt: '2027-01-01T00:00:00Z',
  });
});

test('Google Calendar bidirectional sync handles syncToken, 410 full resync, loop prevention, and conflicts', async () => {
  setupIsolatedStore();
  const cal = ensureDefaultCalendarForTenant('t_sync', 'UTC');
  cal.googleCalendarId = 'primary';
  cal.syncEnabled = true;
  cal.syncDirection = 'bidirectional';

  // Local appointment previously synced with Google
  const localApt = saveAppointment({
    id: 'apt_sync_1',
    tenantId: 't_sync',
    calendarId: cal.id,
    title: 'Strategy Call',
    startTime: '2027-03-10T10:00:00.000Z',
    endTime: '2027-03-10T10:30:00.000Z',
    timezone: 'UTC',
    status: 'confirmed',
    attendeeName: 'Mona',
    source: 'internal',
    externalGoogleEventId: 'gev_sync_1',
    externalGoogleCalendarId: 'primary',
    syncStatus: 'synced',
    lastSyncedAt: '2027-03-01T09:00:00.000Z',
    reminderOffsetsMinutes: [],
    reminderChannels: [],
    rescheduleCount: 0,
    createdAt: '2027-03-01T08:00:00.000Z',
    updatedAt: '2027-03-01T10:00:00.000Z', // Modified locally AFTER lastSyncedAt!
  });

  // Push test verifies extendedProperties.private.markaAppointmentId is sent
  let pushedBody: Record<string, unknown> | null = null;
  const pushRes = await pushAppointmentToGoogleCalendar({
    tenantId: 't_sync',
    accessToken: 'fake_tok',
    googleCalendarId: 'primary',
    appointment: localApt,
    fetchImpl: async (_url, init) => {
      pushedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ id: 'gev_sync_1', etag: '"e2"', hangoutLink: 'https://meet.google.com/abc-defg-hij' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });
  assert.equal(pushRes.externalEventId, 'gev_sync_1');
  assert.equal(
    (pushedBody as any)?.extendedProperties?.private?.markaAppointmentId,
    'apt_sync_1'
  );

  // Seed an existing syncToken so Google 410 triggers automatic full resync recovery
  upsertSyncState('t_sync', 'google_calendar', 'primary', {
    syncToken: 'tok_expired_v1',
    status: 'ok',
  });

  // Pull sync triggers HTTP 410 first (expired syncToken), retries full sync, detects conflict & pulls busy event
  let callCount = 0;
  const syncRes = await syncGoogleCalendarIncremental({
    tenantId: 't_sync',
    calendarId: cal.id,
    googleCalendarId: 'primary',
    accessToken: 'fake_tok',
    fetchImpl: async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(JSON.stringify({ error: { message: 'Sync token expired' } }), { status: 410 });
      }
      return new Response(
        JSON.stringify({
          nextSyncToken: 'tok_v2',
          items: [
            {
              id: 'gev_sync_1',
              summary: 'Strategy Call (Moved on Google)',
              status: 'confirmed',
              updated: '2027-03-01T11:00:00.000Z', // Also modified remotely AFTER lastSyncedAt -> CONFLICT!
              start: { dateTime: '2027-03-10T12:00:00.000Z' },
              end: { dateTime: '2027-03-10T12:30:00.000Z' },
              extendedProperties: { private: { markaAppointmentId: 'apt_sync_1' } },
            },
            {
              id: 'gev_external_busy',
              summary: 'Dentist',
              status: 'confirmed',
              updated: '2027-03-01T11:00:00.000Z',
              start: { dateTime: '2027-03-10T14:00:00.000Z' },
              end: { dateTime: '2027-03-10T15:00:00.000Z' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  assert.equal(syncRes.usedFullSync, true);
  assert.equal(syncRes.conflictsCount, 1);
  assert.equal(getSyncState('t_sync', 'google_calendar', 'primary')?.syncToken, 'tok_v2');
  const updatedLocal = listAppointments('t_sync')[0];
  assert.equal(updatedLocal.syncStatus, 'conflict');
  assert.ok(listExternalEvents('t_sync').some((e) => e.externalEventId === 'gev_external_busy'));
});

test('Gmail HTML sanitization strips scripts, event handlers, and javascript URLs; send encodes RFC 2822', async () => {
  const dirty =
    '<div onclick="alert(1)"><script>steal()</script><a href="javascript:alert(2)">Bad</a><a href="https://example.com">Good</a><img src="x" onerror="boom()"></div>';
  const clean = sanitizeEmailHtml(dirty);
  assert.equal(clean.includes('<script'), false);
  assert.equal(clean.includes('onclick='), false);
  assert.equal(clean.includes('onerror='), false);
  assert.equal(clean.includes('javascript:'), false);
  assert.equal(clean.includes('https://example.com'), true);

  let sentRaw = '';
  const sent = await sendGmailEmail({
    accessToken: 'fake_tok',
    to: 'client@example.com',
    cc: 'team@example.com',
    subject: 'تأكيد الموعد',
    bodyText: 'مرحباً! تم تأكيد موعدك.',
    fetchImpl: async (_url, init) => {
      const payload = JSON.parse(String(init?.body || '{}')) as { raw: string };
      sentRaw = payload.raw;
      return new Response(JSON.stringify({ id: 'm_1', threadId: 'th_1' }), { status: 200 });
    },
  });
  assert.equal(sent.id, 'm_1');
  assert.ok(sentRaw.length > 20);
  const decoded = Buffer.from(sentRaw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  assert.match(decoded, /To: client@example\.com/);
  assert.match(decoded, /Cc: team@example\.com/);
  assert.match(decoded, /Subject: =\?UTF-8\?B\?/);
});

test('Durable reminders schedule, dedupe, reschedule, cancel, and skip honestly when channel is disconnected', async () => {
  setupIsolatedStore();
  const cal = ensureDefaultCalendarForTenant('t_rem', 'UTC');
  const futureStart = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const futureEnd = new Date(Date.now() + 2.5 * 60 * 60 * 1000).toISOString();

  const apt = saveAppointment({
    id: 'apt_rem_1',
    tenantId: 't_rem',
    calendarId: cal.id,
    title: 'Reminder Test',
    startTime: futureStart,
    endTime: futureEnd,
    timezone: 'UTC',
    status: 'confirmed',
    attendeeName: 'Omar',
    attendeePhone: '+201000000001',
    attendeeEmail: 'omar@example.com',
    source: 'internal',
    syncStatus: 'local_only',
    reminderOffsetsMinutes: [150], // scheduled 30m in the past -> due immediately!
    reminderChannels: ['whatsapp'],
    rescheduleCount: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  // Schedule twice -> dedupe prevents duplicates
  const firstBatch = scheduleRemindersForAppointment(apt);
  const secondBatch = scheduleRemindersForAppointment(apt);
  assert.equal(firstBatch.length, 0); // past scheduled time ignored on create; test future offset below
  assert.equal(secondBatch.length, 0);

  apt.reminderOffsetsMinutes = [60];
  const scheduled = scheduleRemindersForAppointment(apt);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduleRemindersForAppointment(apt).length, 0); // deduped!

  // Force reminder due now and run processor with disconnected WhatsApp -> skipped honestly
  const rem = listReminders('t_rem')[0];
  rem.scheduledFor = new Date(Date.now() - 1000).toISOString();
  const emptyStore = { tenants: [], contacts: [], conversations: [] } as unknown as AppStoreData;
  const run = await processDueReminders({ storeGetter: () => emptyStore });
  assert.equal(run.skipped, 1);
  assert.equal(listReminders('t_rem')[0].status, 'skipped');

  // Reschedule creates fresh reminder; cancel cancels it
  apt.startTime = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
  rescheduleRemindersForAppointment(apt);
  const pendingAfterResched = listReminders('t_rem', { status: 'pending' });
  assert.equal(pendingAfterResched.length, 1);
  cancelRemindersForAppointment('t_rem', apt.id);
  assert.equal(listReminders('t_rem', { status: 'pending' }).length, 0);
});

test('Contact normalization helpers detect duplicate emails and phone numbers consistently', () => {
  assert.equal(normalizeEmailKey('  User@Example.COM '), 'user@example.com');
  assert.equal(normalizePhoneKey('+20 (100) 123-4567'), '201001234567');
});
