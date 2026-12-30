import crypto from 'node:crypto';
import type { Task } from '../../src/types.ts';
import type { RegisteredWorkflowAction } from './actionRegistry.ts';
import {
  ensureDefaultCalendarForTenant,
  getAppointment,
  getBookingPage,
  listBookingPages,
  recordCalendarLog,
  saveAppointment,
} from '../calendar/calendarStore.ts';
import {
  cancelRemindersForAppointment,
  scheduleRemindersForAppointment,
} from '../calendar/calendarReminderEngine.ts';
import { resolveTenantGoogleAccessToken, sendGmailEmail } from '../calendar/googleWorkspaceService.ts';
import { isLiveSocketConnected, sendLiveWhatsAppMessage } from '../whatsapp.ts';
import { publishRealtimeEvent } from '../realtime.ts';

/**
 * Native MARKA Calendar & Appointment Booking Workflow Actions.
 * Registered directly inside the existing Workflow Action Registry so every
 * workflow builder screen, validation check, and durable execution automatically supports them.
 */
export function buildCalendarWorkflowActions(): RegisteredWorkflowAction[] {
  const baseMeta = {
    category: 'Appointments & Calendar' as const,
    tenantScope: 'tenant' as const,
    retryPolicy: { maxRetries: 1, backoffSeconds: 2 },
    idempotencyPolicy: 'optional' as const,
    errorHandling: 'error_branch' as const,
    availability: 'implemented' as const,
    requiredPermissions: ['workflows:manage'],
  };

  return [
    {
      ...baseMeta,
      id: 'calendar.create_appointment',
      displayName: 'Calendar: Create Appointment',
      description: 'Creates a native MARKA Calendar appointment and schedules default reminders.',
      inputFields: [
        { key: 'title', label: 'Appointment Title', type: 'string', required: true },
        { key: 'calendarId', label: 'Calendar ID (optional)', type: 'string', required: false },
        { key: 'startTime', label: 'Start Time (ISO)', type: 'string', required: true },
        { key: 'durationMinutes', label: 'Duration (minutes)', type: 'number', required: false, defaultValue: 30 },
        { key: 'attendeeName', label: 'Attendee Name', type: 'string', required: false },
        { key: 'attendeeEmail', label: 'Attendee Email', type: 'string', required: false },
        { key: 'attendeePhone', label: 'Attendee Phone', type: 'string', required: false },
        { key: 'notes', label: 'Notes', type: 'text', required: false },
      ],
      outputSchema: [
        { key: 'appointmentId', label: 'Appointment ID', type: 'string' },
        { key: 'startTime', label: 'Start Time', type: 'string' },
        { key: 'endTime', label: 'End Time', type: 'string' },
        { key: 'status', label: 'Status', type: 'string' },
      ],
      execute: (p, ctx) => {
        const title = String(p.title || '').trim();
        const startRaw = String(p.startTime || '').trim();
        if (!title || !startRaw) return { ok: false, error: 'Title and startTime are required.' };
        const startMs = Date.parse(startRaw);
        if (!Number.isFinite(startMs)) return { ok: false, error: 'startTime must be a valid ISO datetime.' };
        const duration = Math.max(5, Math.min(480, Number(p.durationMinutes || 30)));
        const endIso = new Date(startMs + duration * 60_000).toISOString();

        if (ctx.testMode) {
          return {
            ok: true,
            simulated: true,
            output: { appointmentId: 'apt_sim', startTime: new Date(startMs).toISOString(), endTime: endIso, status: 'confirmed' },
          };
        }

        const tenant = ctx.store.tenants.find((t) => t.id === ctx.tenantId);
        const cal = ensureDefaultCalendarForTenant(ctx.tenantId, tenant?.timezone || 'Africa/Cairo');
        const calId = String(p.calendarId || cal.id).trim();
        const nowIso = new Date().toISOString();
        const apt = saveAppointment({
          id: `apt_${crypto.randomBytes(6).toString('hex')}`,
          tenantId: ctx.tenantId,
          calendarId: calId,
          contactId: ctx.contactId,
          conversationId: ctx.conversationId,
          title,
          startTime: new Date(startMs).toISOString(),
          endTime: endIso,
          timezone: cal.timezone,
          status: 'confirmed',
          attendeeName: String(p.attendeeName || ctx.variables.contactName || 'Guest'),
          attendeeEmail: p.attendeeEmail ? String(p.attendeeEmail) : undefined,
          attendeePhone: p.attendeePhone ? String(p.attendeePhone) : undefined,
          notes: p.notes ? String(p.notes) : undefined,
          source: 'workflow',
          syncStatus: cal.syncEnabled && cal.googleCalendarId ? 'pending' : 'local_only',
          reminderOffsetsMinutes: [1440, 60],
          reminderChannels: ['email', 'whatsapp'],
          rescheduleCount: 0,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        scheduleRemindersForAppointment(apt);
        publishRealtimeEvent({ tenantId: ctx.tenantId, type: 'resync', payload: { resource: 'calendar' } });
        return {
          ok: true,
          output: { appointmentId: apt.id, startTime: apt.startTime, endTime: apt.endTime, status: apt.status },
        };
      },
    },
    {
      ...baseMeta,
      id: 'calendar.confirm_appointment',
      displayName: 'Calendar: Confirm Appointment',
      description: 'Marks an appointment as confirmed and ensures reminders are scheduled.',
      inputFields: [
        { key: 'appointmentId', label: 'Appointment ID', type: 'string', required: false },
      ],
      outputSchema: [
        { key: 'appointmentId', label: 'Appointment ID', type: 'string' },
        { key: 'status', label: 'Status', type: 'string' },
      ],
      execute: (p, ctx) => {
        const aptId = String(p.appointmentId || (ctx.variables.appointment as any)?.id || ctx.variables.appointmentId || '').trim();
        if (!aptId) return { ok: false, error: 'appointmentId is required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { appointmentId: aptId, status: 'confirmed' } };
        const apt = getAppointment(ctx.tenantId, aptId);
        if (!apt) return { ok: false, error: 'Appointment not found.' };
        apt.status = 'confirmed';
        apt.updatedAt = new Date().toISOString();
        saveAppointment(apt);
        scheduleRemindersForAppointment(apt);
        publishRealtimeEvent({ tenantId: ctx.tenantId, type: 'resync', payload: { resource: 'calendar' } });
        return { ok: true, output: { appointmentId: apt.id, status: apt.status } };
      },
    },
    {
      ...baseMeta,
      id: 'calendar.cancel_appointment',
      displayName: 'Calendar: Cancel Appointment',
      description: 'Cancels an appointment and cancels all pending reminders.',
      inputFields: [
        { key: 'appointmentId', label: 'Appointment ID', type: 'string', required: false },
        { key: 'reason', label: 'Cancellation Reason', type: 'string', required: false },
      ],
      outputSchema: [
        { key: 'appointmentId', label: 'Appointment ID', type: 'string' },
        { key: 'status', label: 'Status', type: 'string' },
      ],
      execute: (p, ctx) => {
        const aptId = String(p.appointmentId || (ctx.variables.appointment as any)?.id || ctx.variables.appointmentId || '').trim();
        if (!aptId) return { ok: false, error: 'appointmentId is required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { appointmentId: aptId, status: 'cancelled' } };
        const apt = getAppointment(ctx.tenantId, aptId);
        if (!apt) return { ok: false, error: 'Appointment not found.' };
        apt.status = 'cancelled';
        apt.cancelReason = p.reason ? String(p.reason) : 'Cancelled by workflow automation';
        apt.updatedAt = new Date().toISOString();
        saveAppointment(apt);
        cancelRemindersForAppointment(ctx.tenantId, apt.id);
        publishRealtimeEvent({ tenantId: ctx.tenantId, type: 'resync', payload: { resource: 'calendar' } });
        return { ok: true, output: { appointmentId: apt.id, status: apt.status } };
      },
    },
    {
      ...baseMeta,
      id: 'calendar.assign_member',
      displayName: 'Calendar: Assign Team Member',
      description: 'Assigns an appointment to a specific workspace team member.',
      inputFields: [
        { key: 'appointmentId', label: 'Appointment ID', type: 'string', required: false },
        { key: 'userId', label: 'Team Member User ID', type: 'string', required: true },
      ],
      outputSchema: [
        { key: 'appointmentId', label: 'Appointment ID', type: 'string' },
        { key: 'assignedUserId', label: 'Assigned User ID', type: 'string' },
      ],
      execute: (p, ctx) => {
        const aptId = String(p.appointmentId || (ctx.variables.appointment as any)?.id || ctx.variables.appointmentId || '').trim();
        const userId = String(p.userId || '').trim();
        if (!aptId || !userId) return { ok: false, error: 'appointmentId and userId are required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { appointmentId: aptId, assignedUserId: userId } };
        const apt = getAppointment(ctx.tenantId, aptId);
        if (!apt) return { ok: false, error: 'Appointment not found.' };
        apt.assignedUserId = userId;
        apt.updatedAt = new Date().toISOString();
        saveAppointment(apt);
        return { ok: true, output: { appointmentId: apt.id, assignedUserId: userId } };
      },
    },
    {
      ...baseMeta,
      id: 'calendar.send_booking_link',
      displayName: 'Calendar: Send Booking Link',
      description: 'Sends a public MARKA booking page URL to the contact via WhatsApp or Email.',
      inputFields: [
        { key: 'bookingPageId', label: 'Booking Page ID (optional)', type: 'string', required: false },
        { key: 'channel', label: 'Channel', type: 'select', required: true, options: [
          { value: 'whatsapp', label: 'WhatsApp' },
          { value: 'email', label: 'Email (Gmail)' },
        ], defaultValue: 'whatsapp' },
        { key: 'message', label: 'Message Template', type: 'text', required: false },
      ],
      outputSchema: [
        { key: 'bookingUrl', label: 'Booking URL', type: 'string' },
        { key: 'channel', label: 'Channel', type: 'string' },
      ],
      execute: async (p, ctx) => {
        const pages = listBookingPages(ctx.tenantId).filter((pg) => pg.status === 'published');
        const page = p.bookingPageId
          ? getBookingPage(ctx.tenantId, String(p.bookingPageId))
          : pages[0] || null;
        if (!page) return { ok: false, error: 'No published booking page found in this workspace.' };
        const base = (process.env.PUBLIC_APP_URL || '').replace(/\/+$/, '');
        const url = `${base}/book/${encodeURIComponent(page.tenantSlug)}/${encodeURIComponent(page.slug)}`;
        const channel = String(p.channel || 'whatsapp');
        const body = String(
          p.message || `Hi ${String(ctx.variables.contactName || 'there')}, book your appointment here: ${url}`
        ).replace(/\{\{\s*booking_page\.url\s*\}\}/g, url);

        if (ctx.testMode) return { ok: true, simulated: true, output: { bookingUrl: url, channel } };

        const contact = ctx.contactId
          ? ctx.store.contacts.find((c) => c.id === ctx.contactId && c.tenantId === ctx.tenantId)
          : undefined;
        if (channel === 'email') {
          const email = contact?.email || String((ctx.variables.contact as any)?.email || '');
          if (!email) return { ok: false, error: 'Contact email is missing.' };
          const tokenRes = await resolveTenantGoogleAccessToken(ctx.tenantId);
          if (!tokenRes.token) return { ok: false, error: 'Gmail offline access is not connected.' };
          await sendGmailEmail({ accessToken: tokenRes.token, to: email, subject: page.title, bodyText: body });
        } else {
          const phone = String(contact?.phone || ctx.variables.contactPhone || '').replace(/\D+/g, '');
          if (!phone) return { ok: false, error: 'Contact phone is missing.' };
          if (!isLiveSocketConnected(ctx.tenantId)) return { ok: false, error: 'WhatsApp is not currently connected.' };
          await sendLiveWhatsAppMessage(ctx.tenantId, `${phone}@s.whatsapp.net`, body);
        }
        recordCalendarLog({
          tenantId: ctx.tenantId,
          category: 'booking',
          status: 'ok',
          message: `Workflow sent booking link (${channel}) for "${page.title}".`,
          entityId: page.id,
        });
        return { ok: true, output: { bookingUrl: url, channel } };
      },
    },
    {
      ...baseMeta,
      id: 'calendar.create_followup_task',
      displayName: 'Calendar: Create Follow-up Task',
      description: 'Creates a CRM task linked to the appointment contact.',
      inputFields: [
        { key: 'title', label: 'Task Title', type: 'string', required: true },
        { key: 'dueHoursFromNow', label: 'Due In (hours)', type: 'number', required: false, defaultValue: 24 },
      ],
      outputSchema: [
        { key: 'taskId', label: 'Task ID', type: 'string' },
      ],
      execute: (p, ctx) => {
        const title = String(p.title || 'Follow up on appointment').trim();
        if (ctx.testMode) return { ok: true, simulated: true, output: { taskId: 'tsk_sim' } };
        const hours = Math.max(1, Number(p.dueHoursFromNow || 24));
        const task: Task = {
          id: `tsk_${crypto.randomBytes(5).toString('hex')}`,
          tenantId: ctx.tenantId,
          contactId: ctx.contactId,
          title,
          dueAt: new Date(Date.now() + hours * 3600_000).toISOString(),
          status: 'open',
        };
        ctx.store.tasks.unshift(task);
        ctx.saveStore();
        return { ok: true, output: { taskId: task.id } };
      },
    },
  ];
}
