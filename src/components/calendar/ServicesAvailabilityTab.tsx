import { useEffect, useState } from 'react';
import { Clock, Loader2, Plus, Save, Trash2, Users } from 'lucide-react';
import { calendarApi } from '../../lib/calendarApi.ts';
import type { Lang } from '../../lib/i18n.ts';
import type {
  BookingService,
  CalendarAvailability,
  CalendarTeamMember,
  MarkaCalendar,
  ReminderChannel,
  TeamUser,
} from '../../types.ts';

const DAY_LABELS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_LABELS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export function ServicesTab({
  lang,
  services,
  calendars,
  onRefresh,
  onToast,
}: {
  lang: Lang;
  services: BookingService[];
  calendars: MarkaCalendar[];
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}) {
  const isAr = lang === 'ar';
  const [name, setName] = useState('');
  const [calendarId, setCalendarId] = useState(calendars[0]?.id || '');
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [bufferBeforeMinutes, setBufferBeforeMinutes] = useState(0);
  const [bufferAfterMinutes, setBufferAfterMinutes] = useState(10);
  const [price, setPrice] = useState('');
  const [locationType, setLocationType] = useState<BookingService['locationType']>('google_meet');
  const [reminderChannels, setReminderChannels] = useState<ReminderChannel[]>(['whatsapp', 'email']);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!calendarId && calendars[0]?.id) setCalendarId(calendars[0].id);
  }, [calendars, calendarId]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !calendarId) return;
    setBusy(true);
    try {
      await calendarApi.createService({
        calendarId,
        name: name.trim(),
        durationMinutes,
        bufferBeforeMinutes,
        bufferAfterMinutes,
        price: price ? Number(price) : undefined,
        currency: 'USD',
        locationType,
        reminderOffsetsMinutes: [1440, 60],
        reminderChannels,
        active: true,
      });
      setName('');
      setPrice('');
      onToast(isAr ? 'تمت إضافة الخدمة.' : 'Service created.', 'ok');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to create service.', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggle(svc: BookingService) {
    try {
      await calendarApi.updateService(svc.id, { active: !svc.active });
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'err');
    }
  }

  async function handleDelete(id: string) {
    try {
      await calendarApi.deleteService(id);
      onToast(isAr ? 'تم حذف الخدمة.' : 'Service deleted.', 'ok');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    }
  }

  return (
    <div className="space-y-5">
      <form onSubmit={handleCreate} className="ar-card rounded-xl p-5 space-y-3">
        <h3 className="text-lg font-display">{isAr ? 'إضافة خدمة / نوع اجتماع' : 'Add Service / Appointment Type'}</h3>
        <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
          <input
            type="text"
            required
            placeholder={isAr ? 'اسم الخدمة (مثال: استشارة)' : 'Service name'}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="ar-input sm:col-span-2 rounded-lg px-3 py-2 text-sm"
          />
          <select
            value={calendarId}
            onChange={(e) => setCalendarId(e.target.value)}
            className="ar-input rounded-lg px-2.5 py-2 text-sm"
          >
            {calendars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <input
            type="number"
            min={5}
            max={480}
            value={durationMinutes}
            onChange={(e) => setDurationMinutes(Number(e.target.value))}
            placeholder="Min"
            className="ar-input rounded-lg px-3 py-2 text-sm tabular-nums"
          />
          <select
            value={locationType}
            onChange={(e) => setLocationType(e.target.value as BookingService['locationType'])}
            className="ar-input rounded-lg px-2.5 py-2 text-sm"
          >
            <option value="google_meet">Google Meet</option>
            <option value="online">Online</option>
            <option value="phone">Phone</option>
            <option value="in_person">In person</option>
            <option value="custom">Custom</option>
          </select>
          <input
            type="number"
            min={0}
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder={isAr ? 'السعر' : 'Price'}
            className="ar-input rounded-lg px-3 py-2 text-sm tabular-nums"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex items-center gap-1.5">
              <span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'قبل:' : 'Buffer before:'}</span>
              <input
                type="number"
                min={0}
                value={bufferBeforeMinutes}
                onChange={(e) => setBufferBeforeMinutes(Number(e.target.value))}
                className="ar-input w-16 rounded px-2 py-1 text-xs tabular-nums"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'بعد:' : 'after:'}</span>
              <input
                type="number"
                min={0}
                value={bufferAfterMinutes}
                onChange={(e) => setBufferAfterMinutes(Number(e.target.value))}
                className="ar-input w-16 rounded px-2 py-1 text-xs tabular-nums"
              />
            </label>
            {(['whatsapp', 'email', 'facebook', 'instagram'] as ReminderChannel[]).map((ch) => (
              <label key={ch} className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reminderChannels.includes(ch)}
                  onChange={(e) =>
                    setReminderChannels((prev) =>
                      e.target.checked ? [...prev, ch] : prev.filter((x) => x !== ch)
                    )
                  }
                />
                <span className="capitalize">{ch}</span>
              </label>
            ))}
          </div>
          <button
            type="submit"
            disabled={busy}
            className="ar-btn-primary rounded-lg px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{isAr ? 'إضافة خدمة' : 'Add Service'}</span>
          </button>
        </div>
      </form>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {services.map((svc) => (
          <div key={svc.id} className="ar-card rounded-xl p-4 flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: svc.color }} />
                <span className="text-sm font-semibold">{svc.name}</span>
              </div>
              <div className="text-xs tabular-nums flex flex-wrap items-center gap-2" style={{ color: 'var(--ar-text-secondary)' }}>
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3 h-3" /> {svc.durationMinutes}m
                </span>
                <span>· {svc.locationType.replace('_', ' ')}</span>
                {typeof svc.price === 'number' && svc.price > 0 && <span>· {svc.price} {svc.currency || 'USD'}</span>}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'التذكيرات:' : 'Reminders:'} {svc.reminderChannels.join(', ') || '—'}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleToggle(svc)}
                className="ar-btn-secondary rounded-lg px-2.5 py-1 text-[11px] cursor-pointer"
              >
                {svc.active ? (isAr ? 'مفعل' : 'Active') : isAr ? 'متوقف' : 'Paused'}
              </button>
              <button
                type="button"
                onClick={() => handleDelete(svc.id)}
                className="p-1.5 cursor-pointer"
                style={{ color: 'var(--ar-accent)' }}
                aria-label="Delete service"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AvailabilityTab({
  lang,
  calendars,
  onToast,
}: {
  lang: Lang;
  calendars: MarkaCalendar[];
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}) {
  const isAr = lang === 'ar';
  const [selectedCalId, setSelectedCalId] = useState(calendars[0]?.id || '');
  const [avail, setAvail] = useState<CalendarAvailability | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [blockDate, setBlockDate] = useState('');
  const [blockReason, setBlockReason] = useState('');

  useEffect(() => {
    if (!selectedCalId && calendars[0]?.id) setSelectedCalId(calendars[0].id);
  }, [calendars, selectedCalId]);

  useEffect(() => {
    if (!selectedCalId) return;
    setLoading(true);
    calendarApi
      .getAvailability(selectedCalId)
      .then((res) => setAvail(res.availability))
      .catch(() => setAvail(null))
      .finally(() => setLoading(false));
  }, [selectedCalId]);

  async function handleSave() {
    if (!avail || !selectedCalId) return;
    setSaving(true);
    try {
      const res = await calendarApi.saveAvailability(selectedCalId, avail);
      setAvail(res.availability);
      onToast(isAr ? 'تم حفظ أوقات العمل.' : 'Availability saved.', 'ok');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Save failed.', 'err');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="text-xl font-display">{isAr ? 'أوقات العمل والإتاحة' : 'Working Hours & Availability'}</h2>
          <select
            value={selectedCalId}
            onChange={(e) => setSelectedCalId(e.target.value)}
            className="ar-input rounded-lg px-3 py-1.5 text-xs"
          >
            {calendars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <button
          type="button"
          disabled={saving || !avail}
          onClick={handleSave}
          className="ar-btn-primary rounded-lg px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
          <span>{isAr ? 'حفظ الإتاحة' : 'Save Availability'}</span>
        </button>
      </div>

      {loading || !avail ? (
        <div className="ar-card rounded-xl p-10 text-center">
          <Loader2 className="w-5 h-5 animate-spin mx-auto" style={{ color: 'var(--ar-primary)' }} />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 ar-card rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-semibold">{isAr ? 'الجدول الأسبوعي' : 'Weekly Hours'}</h3>
            {avail.weeklyRules.map((rule, idx) => (
              <div
                key={rule.dayOfWeek}
                className="flex flex-wrap items-center gap-3 py-2 border-b last:border-b-0 text-xs"
                style={{ borderColor: 'var(--ar-border)' }}
              >
                <label className="w-28 flex items-center gap-2 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    onChange={(e) => {
                      const next = [...avail.weeklyRules];
                      next[idx] = { ...rule, enabled: e.target.checked };
                      setAvail({ ...avail, weeklyRules: next });
                    }}
                  />
                  <span>{(isAr ? DAY_LABELS_AR : DAY_LABELS_EN)[rule.dayOfWeek]}</span>
                </label>
                {rule.enabled ? (
                  <>
                    <input
                      type="time"
                      value={rule.start}
                      onChange={(e) => {
                        const next = [...avail.weeklyRules];
                        next[idx] = { ...rule, start: e.target.value };
                        setAvail({ ...avail, weeklyRules: next });
                      }}
                      className="ar-input rounded px-2 py-1 text-xs tabular-nums"
                    />
                    <span>—</span>
                    <input
                      type="time"
                      value={rule.end}
                      onChange={(e) => {
                        const next = [...avail.weeklyRules];
                        next[idx] = { ...rule, end: e.target.value };
                        setAvail({ ...avail, weeklyRules: next });
                      }}
                      className="ar-input rounded px-2 py-1 text-xs tabular-nums"
                    />
                  </>
                ) : (
                  <span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'إجازة' : 'Unavailable'}</span>
                )}
              </div>
            ))}
          </div>

          <div className="space-y-4">
            <div className="ar-card rounded-xl p-5 space-y-3 text-xs">
              <h3 className="text-sm font-semibold">{isAr ? 'قواعد الحجز' : 'Scheduling Rules'}</h3>
              <div>
                <label className="block mb-1" style={{ color: 'var(--ar-text-muted)' }}>Timezone</label>
                <input
                  type="text"
                  value={avail.timezone}
                  onChange={(e) => setAvail({ ...avail, timezone: e.target.value })}
                  className="ar-input w-full rounded px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block mb-1" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'إشعار مسبق (د)' : 'Min Notice (m)'}</label>
                  <input
                    type="number"
                    min={0}
                    value={avail.minNoticeMinutes}
                    onChange={(e) => setAvail({ ...avail, minNoticeMinutes: Number(e.target.value) })}
                    className="ar-input w-full rounded px-2.5 py-1.5 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block mb-1" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'أقصى مدى (يوم)' : 'Max Days'}</label>
                  <input
                    type="number"
                    min={1}
                    value={avail.maxAdvanceDays}
                    onChange={(e) => setAvail({ ...avail, maxAdvanceDays: Number(e.target.value) })}
                    className="ar-input w-full rounded px-2.5 py-1.5 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block mb-1" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الحد اليومي' : 'Daily Limit'}</label>
                  <input
                    type="number"
                    min={0}
                    value={avail.dailyBookingLimit}
                    onChange={(e) => setAvail({ ...avail, dailyBookingLimit: Number(e.target.value) })}
                    className="ar-input w-full rounded px-2.5 py-1.5 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block mb-1" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الفاصل (د)' : 'Slot Step (m)'}</label>
                  <input
                    type="number"
                    min={5}
                    value={avail.slotIntervalMinutes}
                    onChange={(e) => setAvail({ ...avail, slotIntervalMinutes: Number(e.target.value) })}
                    className="ar-input w-full rounded px-2.5 py-1.5 text-xs tabular-nums"
                  />
                </div>
              </div>
            </div>

            <div className="ar-card rounded-xl p-5 space-y-3 text-xs">
              <h3 className="text-sm font-semibold">{isAr ? 'أيام محظورة / إجازات' : 'Blocked Dates'}</h3>
              <div className="flex gap-2">
                <input
                  type="date"
                  value={blockDate}
                  onChange={(e) => setBlockDate(e.target.value)}
                  className="ar-input rounded px-2 py-1 text-xs flex-1"
                />
                <input
                  type="text"
                  value={blockReason}
                  onChange={(e) => setBlockReason(e.target.value)}
                  placeholder={isAr ? 'السبب' : 'Reason'}
                  className="ar-input rounded px-2 py-1 text-xs flex-1"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!blockDate) return;
                    setAvail({
                      ...avail,
                      dateOverrides: [
                        ...avail.dateOverrides.filter((o) => o.date !== blockDate),
                        { date: blockDate, blocked: true, reason: blockReason.trim() || undefined },
                      ],
                    });
                    setBlockDate('');
                    setBlockReason('');
                  }}
                  className="ar-btn-secondary rounded px-2.5 py-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="space-y-1">
                {avail.dateOverrides.map((ov) => (
                  <div key={ov.date} className="flex items-center justify-between py-1">
                    <span className="tabular-nums">
                      {ov.date} {ov.reason ? `· ${ov.reason}` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setAvail({
                          ...avail,
                          dateOverrides: avail.dateOverrides.filter((x) => x.date !== ov.date),
                        })
                      }
                      className="cursor-pointer"
                      style={{ color: 'var(--ar-accent)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function TeamCalendarsTab({
  lang,
  members,
  calendars,
  users,
  onRefresh,
  onToast,
}: {
  lang: Lang;
  members: CalendarTeamMember[];
  calendars: MarkaCalendar[];
  users: TeamUser[];
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}) {
  const isAr = lang === 'ar';
  const [calendarId, setCalendarId] = useState(calendars[0]?.id || '');
  const [userId, setUserId] = useState(users[0]?.id || '');
  const [googleCalendarId, setGoogleCalendarId] = useState('');

  useEffect(() => {
    if (!calendarId && calendars[0]?.id) setCalendarId(calendars[0].id);
  }, [calendars, calendarId]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const u = users.find((x) => x.id === userId);
    if (!calendarId || !u) return;
    try {
      await calendarApi.saveTeamMember({
        calendarId,
        userId: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        googleCalendarId: googleCalendarId.trim() || undefined,
        active: true,
        weight: 1,
      });
      setGoogleCalendarId('');
      onToast(isAr ? 'تمت إضافة العضو للتقويم.' : 'Team member assigned to calendar.', 'ok');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to assign member.', 'err');
    }
  }

  async function handleRemove(id: string) {
    try {
      await calendarApi.deleteTeamMember(id);
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Remove failed.', 'err');
    }
  }

  return (
    <div className="space-y-5">
      <form onSubmit={handleAdd} className="ar-card rounded-xl p-5 space-y-3">
        <h3 className="text-lg font-display flex items-center gap-2">
          <Users className="w-4 h-4" />
          <span>{isAr ? 'ربط أعضاء الفريق بالتقاويم (Round-Robin Ready)' : 'Team Calendars (Round-Robin Ready)'}</span>
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <select
            value={calendarId}
            onChange={(e) => setCalendarId(e.target.value)}
            className="ar-input rounded-lg px-3 py-2 text-sm"
          >
            {calendars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            className="ar-input rounded-lg px-3 py-2 text-sm"
          >
            {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
          </select>
          <input
            type="text"
            value={googleCalendarId}
            onChange={(e) => setGoogleCalendarId(e.target.value)}
            placeholder="Google Calendar ID (optional)"
            dir="ltr"
            className="ar-input rounded-lg px-3 py-2 text-sm"
          />
          <button
            type="submit"
            className="ar-btn-primary rounded-lg px-4 py-2 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{isAr ? 'ربط العضو' : 'Assign'}</span>
          </button>
        </div>
      </form>

      <div className="ar-card rounded-xl overflow-hidden">
        {members.length === 0 ? (
          <p className="p-8 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'لم يتم ربط أعضاء بعد.' : 'No team members assigned to calendars yet.'}
          </p>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--ar-border)' }}>
            {members.map((m) => (
              <div key={m.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-semibold">{m.name}</div>
                  <div style={{ color: 'var(--ar-text-muted)' }}>
                    {m.email} · {calendars.find((c) => c.id === m.calendarId)?.name || m.calendarId}
                    {m.googleCalendarId ? ` · Google: ${m.googleCalendarId}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemove(m.id)}
                  className="p-1.5 cursor-pointer"
                  style={{ color: 'var(--ar-accent)' }}
                  aria-label="Remove"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
