import crypto from 'node:crypto';
import type {
  AppStoreData,
  Appointment,
  AppointmentReminder,
  ReminderChannel,
} from '../../src/types.ts';
import { formatDateInZone, formatTimeInZone } from './availabilityEngine.ts';
import {
  findReminderByDedupeKey,
  getAppointment,
  getCalendar,
  listReminders,
  recordCalendarLog,
  saveReminder,
} from './calendarStore.ts';
import { resolveTenantGoogleAccessToken, sendGmailEmail } from './googleWorkspaceService.ts';
import { isLiveSocketConnected, sendLiveWhatsAppMessage } from '../whatsapp.ts';
import { decryptSocialToken, listSocialAccounts } from '../social/socialStore.ts';
import { sendFacebookMessage, sendInstagramMessage } from '../social/metaAdapter.ts';
import { sendInstagramLoginMessage } from '../social/instagramLoginAdapter.ts';

/**
 * Durable appointment reminder scheduler.
 *
 * - Persists reminders in `calendar_ecosystem_v1` (`app_meta`) so they survive server restarts.
 * - Automatically cancels or reschedules pending reminders when an appointment changes.
 * - Deduplicates via deterministic `dedupeKey` (`aptId:channel:offset:scheduledIso`).
 * - Retries transient failures up to `maxAttempts` (default 3) with exponential backoff.
 * - Dispatches via WhatsApp, Email (Gmail), Facebook Messenger, or Instagram DM
 *   only when the channel is genuinely connected and recipient identifier exists.
 */

export const DEFAULT_REMINDER_OFFSETS = [1440, 60]; // 24h & 1h before appointment

export function formatReminderLabel(offsetMinutes: number): string {
  if (offsetMinutes >= 1440 && offsetMinutes % 1440 === 0) {
    const d = offsetMinutes / 1440;
    return d === 1 ? '24 hours before' : `${d} days before`;
  }
  if (offsetMinutes >= 60 && offsetMinutes % 60 === 0) {
    const h = offsetMinutes / 60;
    return h === 1 ? '1 hour before' : `${h} hours before`;
  }
  return `${offsetMinutes} minutes before`;
}

export function buildReminderMessageText(apt: Appointment, calendarName: string, offsetMinutes: number): string {
  const start = new Date(apt.startTime);
  const dateStr = formatDateInZone(start, apt.timezone || 'UTC');
  const timeStr = formatTimeInZone(start, apt.timezone || 'UTC');
  const lines = [
    `Reminder: Your appointment "${apt.title}" is coming up (${formatReminderLabel(offsetMinutes)}).`,
    `Calendar: ${calendarName}`,
    `Date: ${dateStr}`,
    `Time: ${timeStr} (${apt.timezone || 'UTC'})`,
  ];
  if (apt.meetLink) lines.push(`Meeting Link: ${apt.meetLink}`);
  else if (apt.location) lines.push(`Location: ${apt.location}`);
  if (apt.rescheduleUrl) lines.push(`Reschedule: ${apt.rescheduleUrl}`);
  if (apt.cancelUrl) lines.push(`Cancel: ${apt.cancelUrl}`);
  return lines.join('\n');
}

export function scheduleRemindersForAppointment(apt: Appointment): AppointmentReminder[] {
  if (apt.status === 'cancelled' || apt.status === 'completed' || apt.status === 'no_show') {
    cancelRemindersForAppointment(apt.tenantId, apt.id);
    return [];
  }

  const startMs = Date.parse(apt.startTime);
  if (!Number.isFinite(startMs)) return [];

  const offsets = Array.isArray(apt.reminderOffsetsMinutes) && apt.reminderOffsetsMinutes.length > 0
    ? Array.from(new Set(apt.reminderOffsetsMinutes.filter((n) => Number.isFinite(n) && n > 0)))
    : DEFAULT_REMINDER_OFFSETS;

  const channels: ReminderChannel[] =
    Array.isArray(apt.reminderChannels) && apt.reminderChannels.length > 0
      ? Array.from(new Set(apt.reminderChannels))
      : ['email', 'whatsapp'];

  const cal = getCalendar(apt.tenantId, apt.calendarId);
  const calName = cal?.name || 'MARKA Calendar';
  const nowMs = Date.now();
  const created: AppointmentReminder[] = [];

  for (const offset of offsets) {
    const scheduledMs = startMs - offset * 60_000;
    if (scheduledMs <= nowMs - 60_000) continue; // skip already-passed reminders
    const scheduledFor = new Date(scheduledMs).toISOString();

    for (const channel of channels) {
      const dedupeKey = `${apt.id}:${channel}:${offset}:${scheduledFor}`;
      if (findReminderByDedupeKey(dedupeKey)) continue;

      const reminder: AppointmentReminder = {
        id: `rem_${crypto.randomBytes(6).toString('hex')}`,
        tenantId: apt.tenantId,
        appointmentId: apt.id,
        channel,
        offsetMinutes: offset,
        scheduledFor,
        status: 'pending',
        attempts: 0,
        maxAttempts: 3,
        dedupeKey,
        messagePreview: buildReminderMessageText(apt, calName, offset),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      saveReminder(reminder);
      created.push(reminder);
    }
  }
  return created;
}

export function cancelRemindersForAppointment(tenantId: string, appointmentId: string): number {
  const pending = listReminders(tenantId, { appointmentId, status: 'pending' });
  const nowIso = new Date().toISOString();
  for (const r of pending) {
    saveReminder({ ...r, status: 'cancelled', updatedAt: nowIso });
  }
  return pending.length;
}

export function rescheduleRemindersForAppointment(apt: Appointment): AppointmentReminder[] {
  cancelRemindersForAppointment(apt.tenantId, apt.id);
  return scheduleRemindersForAppointment(apt);
}

export interface ProcessDueRemindersResult {
  processed: number;
  sent: number;
  failed: number;
  skipped: number;
}

export async function processDueReminders(params: {
  storeGetter: () => AppStoreData;
  nowIso?: string;
  fetchImpl?: typeof fetch;
  onReminderDueEvent?: (tenantId: string, payload: Record<string, unknown>) => void;
}): Promise<ProcessDueRemindersResult> {
  const nowIso = params.nowIso || new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const store = params.storeGetter();

  const due = listReminders(undefined, { status: 'pending' }).filter(
    (r) => Date.parse(r.scheduledFor) <= nowMs
  );

  let processed = 0;
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const rem of due) {
    processed += 1;
    const apt = getAppointment(rem.tenantId, rem.appointmentId);
    if (!apt || apt.status === 'cancelled' || apt.status === 'completed' || apt.status === 'no_show') {
      saveReminder({ ...rem, status: 'cancelled', updatedAt: nowIso });
      skipped += 1;
      continue;
    }

    const cal = getCalendar(rem.tenantId, apt.calendarId);
    const calName = cal?.name || 'MARKA Calendar';
    const text = buildReminderMessageText(apt, calName, rem.offsetMinutes);

    params.onReminderDueEvent?.(rem.tenantId, {
      appointmentId: apt.id,
      calendarId: apt.calendarId,
      reminderId: rem.id,
      channel: rem.channel,
      offsetMinutes: rem.offsetMinutes,
      title: apt.title,
      startTime: apt.startTime,
      attendeeEmail: apt.attendeeEmail,
      attendeePhone: apt.attendeePhone,
      contactId: apt.contactId,
    });

    try {
      const contact = apt.contactId
        ? store.contacts.find((c) => c.tenantId === rem.tenantId && c.id === apt.contactId)
        : undefined;

      if (rem.channel === 'email') {
        const toEmail = (apt.attendeeEmail || contact?.email || '').trim();
        if (!toEmail) {
          saveReminder({
            ...rem,
            status: 'skipped',
            lastError: 'Attendee email address is missing.',
            updatedAt: nowIso,
          });
          recordCalendarLog({
            tenantId: rem.tenantId,
            category: 'reminder',
            status: 'skipped',
            message: `Skipped email reminder for "${apt.title}": missing email address.`,
            entityId: apt.id,
          });
          skipped += 1;
          continue;
        }
        const tokenRes = await resolveTenantGoogleAccessToken(rem.tenantId, undefined, params.fetchImpl);
        if (!tokenRes.token) {
          saveReminder({
            ...rem,
            status: 'skipped',
            lastError: 'Gmail offline access is not connected for background reminders.',
            updatedAt: nowIso,
          });
          recordCalendarLog({
            tenantId: rem.tenantId,
            category: 'reminder',
            status: 'skipped',
            message: `Skipped email reminder for "${apt.title}": Gmail offline token not connected.`,
            entityId: apt.id,
          });
          skipped += 1;
          continue;
        }
        await sendGmailEmail({
          accessToken: tokenRes.token,
          to: toEmail,
          subject: `Reminder: ${apt.title}`,
          bodyText: text,
          fetchImpl: params.fetchImpl,
        });
      } else if (rem.channel === 'whatsapp') {
        const phone = (apt.attendeePhone || contact?.phone || '').replace(/\D+/g, '');
        if (!phone) {
          saveReminder({
            ...rem,
            status: 'skipped',
            lastError: 'Attendee phone number is missing.',
            updatedAt: nowIso,
          });
          skipped += 1;
          continue;
        }
        if (!isLiveSocketConnected(rem.tenantId)) {
          saveReminder({
            ...rem,
            status: 'skipped',
            lastError: 'WhatsApp session is not connected.',
            updatedAt: nowIso,
          });
          recordCalendarLog({
            tenantId: rem.tenantId,
            category: 'reminder',
            status: 'skipped',
            message: `Skipped WhatsApp reminder for "${apt.title}": WhatsApp disconnected.`,
            entityId: apt.id,
          });
          skipped += 1;
          continue;
        }
        await sendLiveWhatsAppMessage(rem.tenantId, `${phone}@s.whatsapp.net`, text);
      } else if (rem.channel === 'facebook' || rem.channel === 'instagram') {
        const conv = apt.conversationId
          ? store.conversations.find((c) => c.tenantId === rem.tenantId && c.id === apt.conversationId)
          : store.conversations.find(
              (c) => c.tenantId === rem.tenantId && c.contactId === apt.contactId && c.platform === rem.channel
            );
        if (!conv?.providerAccountId || !conv.externalChatId) {
          saveReminder({
            ...rem,
            status: 'skipped',
            lastError: `No linked ${rem.channel} conversation found for this attendee.`,
            updatedAt: nowIso,
          });
          skipped += 1;
          continue;
        }
        const account = listSocialAccounts(rem.tenantId).find(
          (a) => a.id === conv.providerAccountId && a.platform === rem.channel && a.status === 'connected'
        );
        if (!account?.accessTokenEnc) {
          saveReminder({
            ...rem,
            status: 'skipped',
            lastError: `Connected ${rem.channel} account unavailable.`,
            updatedAt: nowIso,
          });
          skipped += 1;
          continue;
        }
        const recipientId = conv.externalChatId.split(':').pop() || '';
        const token = decryptSocialToken(account.accessTokenEnc);
        if (rem.channel === 'facebook') {
          await sendFacebookMessage(token, recipientId, text);
        } else if (account.accountType === 'instagram_login') {
          await sendInstagramLoginMessage(token, recipientId, text);
        } else {
          await sendInstagramMessage(token, account.providerAccountId, recipientId, text);
        }
      }

      saveReminder({
        ...rem,
        status: 'sent',
        attempts: rem.attempts + 1,
        sentAt: nowIso,
        lastError: undefined,
        messagePreview: text,
        updatedAt: nowIso,
      });
      recordCalendarLog({
        tenantId: rem.tenantId,
        category: 'reminder',
        status: 'ok',
        message: `Sent ${rem.channel} reminder for "${apt.title}".`,
        entityId: apt.id,
      });
      sent += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to deliver reminder.';
      const nextAttempts = rem.attempts + 1;
      const terminal = nextAttempts >= rem.maxAttempts;
      const backoffMs = Math.min(30 * 60_000, 60_000 * Math.pow(2, nextAttempts - 1));
      saveReminder({
        ...rem,
        status: terminal ? 'failed' : 'pending',
        attempts: nextAttempts,
        lastError: msg,
        scheduledFor: terminal ? rem.scheduledFor : new Date(nowMs + backoffMs).toISOString(),
        updatedAt: nowIso,
      });
      recordCalendarLog({
        tenantId: rem.tenantId,
        category: 'reminder',
        status: 'error',
        message: `Reminder failed (${rem.channel}) for "${apt.title}": ${msg}`,
        entityId: apt.id,
      });
      failed += 1;
    }
  }

  return { processed, sent, failed, skipped };
}
