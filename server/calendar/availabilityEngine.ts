import type {
  Appointment,
  AvailableTimeSlot,
  CalendarAvailability,
  CalendarExternalEvent,
  DayAvailabilityRule,
} from '../../src/types.ts';

/**
 * Timezone-aware availability calculation engine + in-process transactional booking lock.
 *
 * Prevents double booking by combining:
 * - Weekly working hours & breaks
 * - Date overrides / blocked dates / holidays
 * - Service duration + buffer before/after
 * - Minimum notice & maximum advance booking days
 * - Daily booking limit
 * - Existing native MARKA appointments (excluding cancelled / no_show)
 * - Synced Google Calendar busy events (excluding cancelled & transparent events)
 */

const bookingLocks = new Map<string, Promise<unknown>>();

export async function withBookingLock<T>(
  tenantId: string,
  calendarId: string,
  fn: () => Promise<T> | T
): Promise<T> {
  const key = `${tenantId}:${calendarId}`;
  const prev = bookingLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  bookingLocks.set(key, prev.then(() => gate, () => gate));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (bookingLocks.get(key) === gate) {
      bookingLocks.delete(key);
    }
  }
}

function safeTimeZone(tz?: string): string {
  if (!tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

function getTzParts(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dayOfWeek: number;
} {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = dtf.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const hr = Number(map.hour);
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: hr === 24 ? 0 : hr,
    minute: Number(map.minute),
    second: Number(map.second),
    dayOfWeek: weekdayMap[map.weekday] ?? 0,
  };
}

/**
 * Converts a wall-clock date/time (`YYYY-MM-DD`, `HH:mm`) in `timeZone` into a UTC `Date`.
 */
export function zonedDateTimeToUtc(dateStr: string, timeStr: string, timeZoneRaw: string): Date {
  const tz = safeTimeZone(timeZoneRaw);
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const guessUtcMs = Date.UTC(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0);
  const asTz = getTzParts(new Date(guessUtcMs), tz);
  const tzWallAsUtcMs = Date.UTC(asTz.year, asTz.month - 1, asTz.day, asTz.hour, asTz.minute, asTz.second);
  const offsetMs = tzWallAsUtcMs - guessUtcMs;
  const firstPass = guessUtcMs - offsetMs;
  // Second pass handles DST transitions cleanly
  const verify = getTzParts(new Date(firstPass), tz);
  const verifyWallAsUtcMs = Date.UTC(
    verify.year,
    verify.month - 1,
    verify.day,
    verify.hour,
    verify.minute,
    verify.second
  );
  const finalOffsetMs = verifyWallAsUtcMs - firstPass;
  return new Date(guessUtcMs - finalOffsetMs);
}

export function formatTimeInZone(date: Date, timeZoneRaw: string, locale = 'en-US'): string {
  const tz = safeTimeZone(timeZoneRaw);
  return new Intl.DateTimeFormat(locale, {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function formatDateInZone(date: Date, timeZoneRaw: string, locale = 'en-US'): string {
  const tz = safeTimeZone(timeZoneRaw);
  return new Intl.DateTimeFormat(locale, {
    timeZone: tz,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function parseMinutes(hhmm: string): number {
  const [h, m] = (hhmm || '00:00').split(':').map(Number);
  return Math.max(0, Math.min(24 * 60, (h || 0) * 60 + (m || 0)));
}

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export interface BusyInterval {
  startMs: number;
  endMs: number;
}

export function collectBusyIntervals(params: {
  appointments: Appointment[];
  externalEvents: CalendarExternalEvent[];
  excludeAppointmentId?: string;
}): BusyInterval[] {
  const busy: BusyInterval[] = [];
  for (const apt of params.appointments) {
    if (apt.id === params.excludeAppointmentId) continue;
    if (apt.status === 'cancelled' || apt.status === 'no_show') continue;
    const s = Date.parse(apt.startTime);
    const e = Date.parse(apt.endTime);
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
      busy.push({ startMs: s, endMs: e });
    }
  }
  for (const ev of params.externalEvents) {
    if (ev.status === 'cancelled' || ev.transparency === 'transparent') continue;
    if (ev.originAppointmentId && ev.originAppointmentId === params.excludeAppointmentId) continue;
    const s = Date.parse(ev.startTime);
    const e = Date.parse(ev.endTime);
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
      busy.push({ startMs: s, endMs: e });
    }
  }
  return busy;
}

export function computeAvailableSlots(params: {
  dateStr: string; // YYYY-MM-DD in availability timezone
  displayTimezone?: string;
  availability: CalendarAvailability;
  durationMinutes: number;
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
  appointments: Appointment[];
  externalEvents: CalendarExternalEvent[];
  excludeAppointmentId?: string;
  now?: Date;
  locale?: string;
}): AvailableTimeSlot[] {
  const {
    dateStr,
    availability,
    durationMinutes,
    bufferBeforeMinutes = 0,
    bufferAfterMinutes = 0,
    appointments,
    externalEvents,
    excludeAppointmentId,
    now = new Date(),
    locale = 'en-US',
  } = params;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return [];
  const ruleTz = safeTimeZone(availability.timezone);
  const displayTz = safeTimeZone(params.displayTimezone || ruleTz);
  const duration = Math.max(5, Math.min(480, Math.floor(durationMinutes || 30)));
  const interval = Math.max(5, Math.min(240, Math.floor(availability.slotIntervalMinutes || 30)));
  const bufBeforeMs = Math.max(0, bufferBeforeMinutes) * 60_000;
  const bufAfterMs = Math.max(0, bufferAfterMinutes) * 60_000;

  // Check daily booking limit first
  if (availability.dailyBookingLimit > 0) {
    const dayStartMs = zonedDateTimeToUtc(dateStr, '00:00', ruleTz).getTime();
    const dayEndMs = dayStartMs + 24 * 60 * 60_000;
    const countForDay = appointments.filter((a) => {
      if (a.id === excludeAppointmentId) return false;
      if (a.status === 'cancelled' || a.status === 'no_show') return false;
      const t = Date.parse(a.startTime);
      return t >= dayStartMs && t < dayEndMs;
    }).length;
    if (countForDay >= availability.dailyBookingLimit) {
      return [];
    }
  }

  // Max advance days check
  const noonTarget = zonedDateTimeToUtc(dateStr, '12:00', ruleTz).getTime();
  const minNoticeMs = now.getTime() + Math.max(0, availability.minNoticeMinutes) * 60_000;
  if (availability.maxAdvanceDays > 0) {
    const maxAllowedMs = now.getTime() + availability.maxAdvanceDays * 24 * 60 * 60_000;
    if (zonedDateTimeToUtc(dateStr, '00:00', ruleTz).getTime() > maxAllowedMs) {
      return [];
    }
  }

  // Determine day rules (override takes precedence over weekly rule)
  const override = (availability.dateOverrides || []).find((o) => o.date === dateStr);
  if (override?.blocked) return [];

  const targetDayOfWeek = getTzParts(new Date(noonTarget), ruleTz).dayOfWeek;
  const weekly: DayAvailabilityRule | undefined = (availability.weeklyRules || []).find(
    (r) => r.dayOfWeek === targetDayOfWeek
  );

  if (!override && (!weekly || !weekly.enabled)) return [];

  const startMin = parseMinutes(override?.start || weekly?.start || '09:00');
  const endMin = parseMinutes(override?.end || weekly?.end || '17:00');
  if (endMin <= startMin + 4) return [];

  const breaks = (override?.breaks ?? weekly?.breaks ?? []).map((b) => ({
    startMin: parseMinutes(b.start),
    endMin: parseMinutes(b.end),
  }));

  const busy = collectBusyIntervals({
    appointments,
    externalEvents,
    excludeAppointmentId,
  });

  const slots: AvailableTimeSlot[] = [];
  for (let m = startMin; m + duration <= endMin; m += interval) {
    const slotEndMin = m + duration;
    // Skip slots overlapping any break
    if (breaks.some((br) => intervalsOverlap(m, slotEndMin, br.startMin, br.endMin))) {
      continue;
    }
    const hh = String(Math.floor(m / 60)).padStart(2, '0');
    const mm = String(m % 60).padStart(2, '0');
    const startDate = zonedDateTimeToUtc(dateStr, `${hh}:${mm}`, ruleTz);
    const startMs = startDate.getTime();
    const endMs = startMs + duration * 60_000;

    if (startMs < minNoticeMs) continue;

    // Check conflicts including buffers
    const blockedStart = startMs - bufBeforeMs;
    const blockedEnd = endMs + bufAfterMs;
    if (busy.some((b) => intervalsOverlap(blockedStart, blockedEnd, b.startMs, b.endMs))) {
      continue;
    }

    slots.push({
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      label: formatTimeInZone(new Date(startMs), displayTz, locale),
    });
  }

  return slots;
}

export function isSlotBookable(params: {
  startTimeIso: string;
  endTimeIso: string;
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
  availability?: CalendarAvailability | null;
  appointments: Appointment[];
  externalEvents: CalendarExternalEvent[];
  excludeAppointmentId?: string;
  assignedUserId?: string;
  enforceAvailabilityRules?: boolean;
  enforceNoticeAndWindow?: boolean;
  now?: Date;
}): { ok: boolean; reason?: string } {
  const {
    startTimeIso,
    endTimeIso,
    bufferBeforeMinutes = 0,
    bufferAfterMinutes = 0,
    availability,
    appointments,
    externalEvents,
    excludeAppointmentId,
    assignedUserId,
    enforceAvailabilityRules = true,
    enforceNoticeAndWindow = true,
    now = new Date(),
  } = params;

  const startMs = Date.parse(startTimeIso);
  const endMs = Date.parse(endTimeIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { ok: false, reason: 'Invalid start or end time.' };
  }

  // Optional member-level scoping for team calendars
  const relevantAppointments = assignedUserId
    ? appointments.filter((a) => !a.assignedUserId || a.assignedUserId === assignedUserId)
    : appointments;

  if (availability && enforceAvailabilityRules) {
    const tz = safeTimeZone(availability.timezone);
    const startParts = getTzParts(new Date(startMs), tz);
    const endParts = getTzParts(new Date(endMs), tz);
    const dateStr = `${startParts.year}-${String(startParts.month).padStart(2, '0')}-${String(startParts.day).padStart(2, '0')}`;
    const endDateStr = `${endParts.year}-${String(endParts.month).padStart(2, '0')}-${String(endParts.day).padStart(2, '0')}`;

    if (endDateStr !== dateStr && !(endParts.hour === 0 && endParts.minute === 0)) {
      return { ok: false, reason: 'Selected time slot must fall within a single working day.' };
    }

    if (enforceNoticeAndWindow) {
      const minNoticeMs = now.getTime() + Math.max(0, availability.minNoticeMinutes || 0) * 60_000;
      if (startMs < minNoticeMs) {
        return { ok: false, reason: 'This time slot does not meet the minimum booking notice period.' };
      }
      if (availability.maxAdvanceDays > 0) {
        const maxAllowedMs = now.getTime() + availability.maxAdvanceDays * 24 * 60 * 60_000;
        if (zonedDateTimeToUtc(dateStr, '00:00', tz).getTime() > maxAllowedMs) {
          return { ok: false, reason: 'This date is beyond the maximum advance booking window.' };
        }
      }
    }

    const override = (availability.dateOverrides || []).find((o) => o.date === dateStr);
    if (override?.blocked) {
      return { ok: false, reason: override.reason || 'This date is unavailable for bookings.' };
    }

    const weekly: DayAvailabilityRule | undefined = (availability.weeklyRules || []).find(
      (r) => r.dayOfWeek === startParts.dayOfWeek
    );
    if (!override && (!weekly || !weekly.enabled)) {
      return { ok: false, reason: 'Selected day is outside configured working days.' };
    }

    const workStartMin = parseMinutes(override?.start || weekly?.start || '09:00');
    const workEndMin = parseMinutes(override?.end || weekly?.end || '17:00');
    const slotStartMin = startParts.hour * 60 + startParts.minute;
    const slotEndMin =
      endDateStr !== dateStr && endParts.hour === 0 && endParts.minute === 0
        ? 24 * 60
        : endParts.hour * 60 + endParts.minute;

    if (slotStartMin < workStartMin || slotEndMin > workEndMin) {
      return { ok: false, reason: 'Selected time slot is outside configured working hours.' };
    }

    const breaks = (override?.breaks ?? weekly?.breaks ?? []).map((br) => ({
      startMin: parseMinutes(br.start),
      endMin: parseMinutes(br.end),
    }));
    if (breaks.some((br) => intervalsOverlap(slotStartMin, slotEndMin, br.startMin, br.endMin))) {
      return { ok: false, reason: 'Selected time slot overlaps a configured break.' };
    }
  }

  const bufBeforeMs = Math.max(0, bufferBeforeMinutes) * 60_000;
  const bufAfterMs = Math.max(0, bufferAfterMinutes) * 60_000;
  const busy = collectBusyIntervals({
    appointments: relevantAppointments,
    externalEvents,
    excludeAppointmentId,
  });

  if (busy.some((b) => intervalsOverlap(startMs - bufBeforeMs, endMs + bufAfterMs, b.startMs, b.endMs))) {
    return { ok: false, reason: 'This time slot is no longer available. Please choose another slot.' };
  }

  if (availability && availability.dailyBookingLimit > 0) {
    const tz = safeTimeZone(availability.timezone);
    const p = getTzParts(new Date(startMs), tz);
    const dateStr = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
    const dayStartMs = zonedDateTimeToUtc(dateStr, '00:00', tz).getTime();
    const dayEndMs = dayStartMs + 24 * 60 * 60_000;
    const dayCount = relevantAppointments.filter((a) => {
      if (a.id === excludeAppointmentId) return false;
      if (a.status === 'cancelled' || a.status === 'no_show') return false;
      const t = Date.parse(a.startTime);
      return t >= dayStartMs && t < dayEndMs;
    }).length;
    if (dayCount >= availability.dailyBookingLimit) {
      return { ok: false, reason: 'Daily booking limit reached for this date.' };
    }
  }

  return { ok: true };
}

export interface RoundRobinCandidate {
  userId: string;
  active: boolean;
  weight?: number;
}

/**
 * Selects the next eligible & available team member in round-robin order.
 * Must be invoked inside `withBookingLock(tenantId, calendarId, ...)`.
 */
export function selectRoundRobinMember<T extends RoundRobinCandidate>(params: {
  members: T[];
  lastAssignedUserId?: string;
  authorizedUserIds?: Set<string>;
  startTimeIso: string;
  endTimeIso: string;
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
  defaultAvailability?: CalendarAvailability | null;
  memberAvailabilityByUserId?: Record<string, CalendarAvailability | undefined>;
  appointments: Appointment[];
  externalEvents: CalendarExternalEvent[];
  excludeAppointmentId?: string;
  enforceAvailabilityRules?: boolean;
  enforceNoticeAndWindow?: boolean;
  now?: Date;
}): { member: T; nextCursorUserId: string } | null {
  const eligible = params.members.filter((m) => {
    if (!m.active || !m.userId) return false;
    if (params.authorizedUserIds && !params.authorizedUserIds.has(m.userId)) return false;
    return true;
  });
  if (eligible.length === 0) return null;

  const startIdx = params.lastAssignedUserId
    ? (eligible.findIndex((m) => m.userId === params.lastAssignedUserId) + 1) % eligible.length
    : 0;

  for (let offset = 0; offset < eligible.length; offset++) {
    const member = eligible[(startIdx + offset) % eligible.length];
    const memberAvail = params.memberAvailabilityByUserId?.[member.userId] ?? params.defaultAvailability;
    const memberCheck = isSlotBookable({
      startTimeIso: params.startTimeIso,
      endTimeIso: params.endTimeIso,
      bufferBeforeMinutes: params.bufferBeforeMinutes,
      bufferAfterMinutes: params.bufferAfterMinutes,
      availability: memberAvail,
      appointments: params.appointments,
      externalEvents: params.externalEvents,
      excludeAppointmentId: params.excludeAppointmentId,
      assignedUserId: member.userId,
      enforceAvailabilityRules: params.enforceAvailabilityRules,
      enforceNoticeAndWindow: params.enforceNoticeAndWindow,
      now: params.now,
    });
    if (memberCheck.ok) {
      return { member, nextCursorUserId: member.userId };
    }
  }
  return null;
}
