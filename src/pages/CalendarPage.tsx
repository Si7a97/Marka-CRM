import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Video,
  X,
} from 'lucide-react';
import { calendarApi, type GoogleStatusPayload } from '../lib/calendarApi.ts';
import type { Lang } from '../lib/i18n.ts';
import { BookingPagesTab } from '../components/calendar/BookingPagesTab.tsx';
import { CalendarSettingsTab } from '../components/calendar/CalendarSettingsTab.tsx';
import {
  AvailabilityTab,
  ServicesTab,
  TeamCalendarsTab,
} from '../components/calendar/ServicesAvailabilityTab.tsx';
import type {
  Appointment,
  AppointmentReminder,
  AppointmentStatus,
  BookingPage,
  BookingService,
  CalendarEcosystemOverview,
  CalendarExternalEvent,
  CalendarTeamMember,
  CalendarWebhookChannel,
  Contact,
  GoogleCalendarSummaryItem,
  MarkaCalendar,
  TeamUser,
} from '../types.ts';

type CalendarSubView =
  | 'overview'
  | 'calendar'
  | 'appointments'
  | 'booking_pages'
  | 'services'
  | 'availability'
  | 'team'
  | 'settings';

type GridMode = 'day' | 'week' | 'month' | 'agenda';

interface CalendarPageProps {
  tenantId: string;
  contacts: Contact[];
  users: TeamUser[];
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onOpenGoogleSettings?: () => void;
  onOpenContact?: (contactId: string) => void;
}

const STATUS_COLORS: Record<AppointmentStatus, string> = {
  pending: '#A86A00',
  confirmed: '#1E7B4B',
  rescheduled: '#2A4FA8',
  completed: '#1E7B4B',
  cancelled: '#E8432E',
  no_show: '#76728A',
};

function isoDateKey(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

function addDays(base: Date, delta: number): Date {
  const d = new Date(base);
  d.setDate(d.getDate() + delta);
  return d;
}

export function CalendarPage({
  tenantId,
  contacts,
  users,
  lang,
  onToast,
  onOpenGoogleSettings,
  onOpenContact,
}: CalendarPageProps) {
  const isAr = lang === 'ar';
  const [subView, setSubView] = useState<CalendarSubView>('overview');
  const [loading, setLoading] = useState(true);

  const [overview, setOverview] = useState<CalendarEcosystemOverview | null>(null);
  const [calendars, setCalendars] = useState<MarkaCalendar[]>([]);
  const [webhookChannels, setWebhookChannels] = useState<CalendarWebhookChannel[]>([]);
  const [googleCalendars, setGoogleCalendars] = useState<GoogleCalendarSummaryItem[]>([]);
  const [googleStatus, setGoogleStatus] = useState<GoogleStatusPayload | null>(null);
  const [services, setServices] = useState<BookingService[]>([]);
  const [pages, setPages] = useState<BookingPage[]>([]);
  const [team, setTeam] = useState<CalendarTeamMember[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [externalEvents, setExternalEvents] = useState<CalendarExternalEvent[]>([]);
  const [reminders, setReminders] = useState<AppointmentReminder[]>([]);

  // Calendar grid & filters
  const [gridMode, setGridMode] = useState<GridMode>('month');
  const [cursorDate, setCursorDate] = useState(() => new Date());
  const [search, setSearch] = useState('');
  const [filterCalendarId, setFilterCalendarId] = useState('');
  const [filterStatus, setFilterStatus] = useState('');

  // Create/Edit Appointment modal
  const [showAptModal, setShowAptModal] = useState(false);
  const [editingApt, setEditingApt] = useState<Partial<Appointment> & { createMeetLink?: boolean } | null>(null);
  const [savingApt, setSavingApt] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, cals, svcs, pgs, tm, apts, gStat] = await Promise.all([
        calendarApi.getOverview(),
        calendarApi.listCalendars(),
        calendarApi.listServices(),
        calendarApi.listBookingPages(),
        calendarApi.listTeam(),
        calendarApi.listAppointments(),
        calendarApi.getGoogleStatus().catch(() => null),
      ]);
      setOverview(ov);
      setCalendars(cals.calendars || []);
      setWebhookChannels(cals.webhookChannels || []);
      setServices(svcs.services || []);
      setPages(pgs.pages || []);
      setTeam(tm.members || []);
      setAppointments(apts.appointments || []);
      setExternalEvents(apts.externalEvents || []);
      setReminders(apts.reminders || []);
      setGoogleStatus(gStat);

      if (gStat?.connection?.status === 'connected') {
        calendarApi
          .listGoogleCalendars()
          .then((res) => setGoogleCalendars(res.calendars || []))
          .catch(() => setGoogleCalendars([]));
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load calendar workspace.', 'err');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadAll();
  }, [tenantId, loadAll]);

  const filteredAppointments = useMemo(() => {
    const q = search.trim().toLowerCase();
    return appointments.filter((a) => {
      if (filterCalendarId && a.calendarId !== filterCalendarId) return false;
      if (filterStatus && a.status !== filterStatus) return false;
      if (q) {
        const hay = `${a.title} ${a.attendeeName} ${a.attendeeEmail || ''} ${a.attendeePhone || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [appointments, filterCalendarId, filterStatus, search]);

  const conflictAppointments = useMemo(
    () => appointments.filter((a) => a.syncStatus === 'conflict'),
    [appointments]
  );

  function openNewAppointmentModal(defaultDate?: Date) {
    const start = defaultDate ? new Date(defaultDate) : new Date(Date.now() + 3600_000);
    start.setMinutes(0, 0, 0);
    const end = new Date(start.getTime() + 30 * 60_000);
    setEditingApt({
      calendarId: calendars[0]?.id || '',
      title: '',
      attendeeName: '',
      attendeeEmail: '',
      attendeePhone: '',
      startTime: start.toISOString().slice(0, 16),
      endTime: end.toISOString().slice(0, 16),
      timezone: calendars[0]?.timezone || 'Africa/Cairo',
      status: 'confirmed',
      createMeetLink: true,
    });
    setShowAptModal(true);
  }

  async function handleSaveAppointment(e: React.FormEvent) {
    e.preventDefault();
    if (!editingApt?.title?.trim() || !editingApt.startTime) return;
    setSavingApt(true);
    try {
      const startIso = new Date(editingApt.startTime).toISOString();
      const endIso = editingApt.endTime
        ? new Date(editingApt.endTime).toISOString()
        : new Date(new Date(startIso).getTime() + 30 * 60_000).toISOString();
      if (editingApt.id) {
        await calendarApi.updateAppointment(editingApt.id, {
          ...editingApt,
          startTime: startIso,
          endTime: endIso,
        });
        onToast(isAr ? 'تم تحديث الموعد.' : 'Appointment updated.', 'ok');
      } else {
        await calendarApi.createAppointment({
          ...editingApt,
          startTime: startIso,
          endTime: endIso,
        });
        onToast(isAr ? 'تم إنشاء الموعد.' : 'Appointment created.', 'ok');
      }
      setShowAptModal(false);
      setEditingApt(null);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save appointment.', 'err');
    } finally {
      setSavingApt(false);
    }
  }

  async function handleQuickStatus(id: string, status: AppointmentStatus) {
    try {
      await calendarApi.updateAppointment(id, { status });
      onToast(isAr ? 'تم تحديث الحالة.' : 'Status updated.', 'ok');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'err');
    }
  }

  async function handleResolveConflict(id: string, choice: 'keep_local' | 'keep_remote') {
    try {
      await calendarApi.updateAppointment(id, { resolveConflict: choice });
      onToast(isAr ? 'تم حل التعارض.' : 'Conflict resolved.', 'ok');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed.', 'err');
    }
  }

  const tabs: Array<{ key: CalendarSubView; label: string }> = [
    { key: 'overview', label: isAr ? 'نظرة عامة' : 'Overview' },
    { key: 'calendar', label: isAr ? 'التقويم' : 'Calendar' },
    { key: 'appointments', label: isAr ? 'المواعيد' : 'Appointments' },
    { key: 'booking_pages', label: isAr ? 'صفحات الحجز' : 'Booking Pages' },
    { key: 'services', label: isAr ? 'الخدمات' : 'Services' },
    { key: 'availability', label: isAr ? 'أوقات العمل' : 'Availability' },
    { key: 'team', label: isAr ? 'الفريق' : 'Team' },
    { key: 'settings', label: isAr ? 'الإعدادات' : 'Settings' },
  ];

  // Calendar Grid Helpers
  const monthDays = useMemo(() => {
    const first = new Date(cursorDate.getFullYear(), cursorDate.getMonth(), 1);
    const startOffset = first.getDay();
    const start = addDays(first, -startOffset);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [cursorDate]);

  const weekDays = useMemo(() => {
    const start = addDays(cursorDate, -cursorDate.getDay());
    return Array.from({ length: 7 }, (_, i) => addDays(start, i));
  }, [cursorDate]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-display">
            {isAr ? 'التقويم وحجز المواعيد' : 'Calendar & Booking'}
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
            {isAr
              ? 'إدارة المواعيد وصفحات الحجز والمزامنة الثنائية مع Google Calendar.'
              : 'Native scheduling, public booking pages, reminders, and bidirectional Google Calendar sync.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="ar-btn-secondary rounded-lg px-3 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{isAr ? 'تحديث' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={() => openNewAppointmentModal()}
            className="ar-btn-primary rounded-lg px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{isAr ? 'موعد جديد' : 'New Appointment'}</span>
          </button>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex items-center gap-1 overflow-x-auto border-b pb-2" style={{ borderColor: 'var(--ar-border)' }}>
        {tabs.map((tab) => {
          const active = subView === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setSubView(tab.key)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors"
              style={
                active
                  ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }
                  : { color: 'var(--ar-text-secondary)' }
              }
            >
              {tab.label}
              {tab.key === 'settings' && conflictAppointments.length > 0 ? ` (${conflictAppointments.length})` : ''}
            </button>
          );
        })}
      </div>

      {loading && !overview ? (
        <div className="ar-card rounded-xl p-14 flex items-center justify-center">
          <Loader2 className="w-6 h-6 animate-spin" style={{ color: 'var(--ar-primary)' }} />
        </div>
      ) : (
        <>
          {/* 1. OVERVIEW */}
          {subView === 'overview' && overview && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                {[
                  { label: isAr ? 'مواعيد اليوم' : 'Today', value: overview.todayCount },
                  { label: isAr ? 'قادمة' : 'Upcoming', value: overview.upcomingCount },
                  { label: isAr ? 'بانتظار التأكيد' : 'Pending', value: overview.pendingCount },
                  { label: isAr ? 'مكتملة' : 'Completed', value: overview.completedCount },
                  { label: isAr ? 'ملغاة' : 'Cancelled', value: overview.cancelledCount },
                  { label: isAr ? 'لم يحضر' : 'No-show', value: overview.noShowCount },
                  { label: isAr ? 'صفحات الحجز' : 'Active Pages', value: overview.activeBookingPages },
                  { label: isAr ? 'تعارضات المزامنة' : 'Conflicts', value: overview.conflictCount, alert: overview.conflictCount > 0 },
                ].map((kpi) => (
                  <div key={kpi.label} className="ar-card rounded-xl p-4">
                    <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {kpi.label}
                    </div>
                    <div
                      className="text-2xl font-display tabular-nums mt-1"
                      style={{ color: kpi.alert ? 'var(--ar-accent)' : 'var(--ar-text)' }}
                    >
                      {kpi.value}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                <div className="lg:col-span-2 ar-card rounded-xl p-5 space-y-3">
                  <h3 className="text-lg font-display">{isAr ? 'المواعيد القادمة' : 'Upcoming Appointments'}</h3>
                  {overview.upcomingAppointments.length === 0 ? (
                    <p className="text-xs py-6 text-center" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'لا توجد مواعيد قادمة حالياً.' : 'No upcoming appointments scheduled.'}
                    </p>
                  ) : (
                    <div className="divide-y" style={{ borderColor: 'var(--ar-border)' }}>
                      {overview.upcomingAppointments.slice(0, 8).map((apt) => (
                        <div key={apt.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0">
                            <div className="font-semibold truncate">{apt.title}</div>
                            <div className="truncate" style={{ color: 'var(--ar-text-secondary)' }}>
                              {apt.attendeeName} · {new Date(apt.startTime).toLocaleString()}
                            </div>
                          </div>
                          <span
                            className="text-[11px] font-semibold uppercase shrink-0"
                            style={{ color: STATUS_COLORS[apt.status] }}
                          >
                            {apt.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="ar-card rounded-xl p-5 space-y-4 text-xs">
                  <div className="space-y-1">
                    <h3 className="text-lg font-display">{isAr ? 'حالة التكامل' : 'Google Status'}</h3>
                    <p style={{ color: overview.connection?.status === 'connected' ? 'var(--ar-success)' : 'var(--ar-text-muted)' }}>
                      {overview.connection?.status === 'connected'
                        ? `${isAr ? 'متصل:' : 'Connected:'} ${overview.connection.email || 'Google'}`
                        : isAr ? 'غير متصل' : 'Not connected'}
                    </p>
                    <p className="tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr ? 'التقاويم المتزامنة:' : 'Synced calendars:'} {overview.syncedCalendarsCount}
                    </p>
                    <p className="tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr ? 'تذكيرات معلقة:' : 'Pending reminders:'} {overview.pendingRemindersCount}
                    </p>
                  </div>
                  {onOpenGoogleSettings && (
                    <button
                      type="button"
                      onClick={onOpenGoogleSettings}
                      className="ar-btn-secondary w-full rounded-lg px-3 py-2 text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>{isAr ? 'إدارة اتصال Google' : 'Manage Google Connection'}</span>
                    </button>
                  )}
                  <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--ar-border)' }}>
                    <div className="font-semibold">{isAr ? 'آخر النشاطات' : 'Recent Activity'}</div>
                    {overview.recentLogs.slice(0, 5).map((log) => (
                      <div key={log.id} className="truncate" style={{ color: 'var(--ar-text-secondary)' }}>
                        • {log.message}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 2. CALENDAR VIEW (Day / Week / Month / Agenda) */}
          {subView === 'calendar' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setCursorDate((d) =>
                        gridMode === 'month'
                          ? new Date(d.getFullYear(), d.getMonth() - 1, 1)
                          : addDays(d, gridMode === 'week' ? -7 : -1)
                      )
                    }
                    className="ar-btn-secondary p-1.5 rounded-lg cursor-pointer"
                    aria-label="Previous"
                  >
                    {isAr ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
                  </button>
                  <span className="text-sm font-semibold min-w-[140px] text-center">
                    {cursorDate.toLocaleDateString(isAr ? 'ar-EG' : 'en-US', {
                      month: 'long',
                      year: 'numeric',
                      ...(gridMode === 'day' ? { day: 'numeric' } : {}),
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setCursorDate((d) =>
                        gridMode === 'month'
                          ? new Date(d.getFullYear(), d.getMonth() + 1, 1)
                          : addDays(d, gridMode === 'week' ? 7 : 1)
                      )
                    }
                    className="ar-btn-secondary p-1.5 rounded-lg cursor-pointer"
                    aria-label="Next"
                  >
                    {isAr ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCursorDate(new Date())}
                    className="ar-btn-secondary rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
                  >
                    {isAr ? 'اليوم' : 'Today'}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={filterCalendarId}
                    onChange={(e) => setFilterCalendarId(e.target.value)}
                    className="ar-input rounded-lg px-2.5 py-1.5 text-xs"
                  >
                    <option value="">{isAr ? 'كل التقاويم' : 'All Calendars'}</option>
                    {calendars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  <div className="flex rounded-lg border overflow-hidden" style={{ borderColor: 'var(--ar-border)' }}>
                    {(['day', 'week', 'month', 'agenda'] as GridMode[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setGridMode(m)}
                        className="px-2.5 py-1.5 text-xs capitalize cursor-pointer"
                        style={
                          gridMode === m
                            ? { backgroundColor: 'var(--ar-primary)', color: '#1C1B2E', fontWeight: 600 }
                            : { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text-secondary)' }
                        }
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {gridMode === 'month' && (
                <div className="ar-card rounded-xl overflow-hidden">
                  <div className="grid grid-cols-7 border-b text-[11px] font-semibold" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}>
                    {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                      <div key={d} className="px-2 py-2 text-center">{d}</div>
                    ))}
                  </div>
                  <div className="grid grid-cols-7 divide-x divide-y" style={{ borderColor: 'var(--ar-border)' }}>
                    {monthDays.map((day) => {
                      const key = day.toISOString().slice(0, 10);
                      const isCurrentMonth = day.getMonth() === cursorDate.getMonth();
                      const dayApts = filteredAppointments.filter((a) => isoDateKey(a.startTime) === key);
                      const dayExt = externalEvents.filter((ev) => isoDateKey(ev.startTime) === key);
                      return (
                        <div
                          key={key}
                          onClick={() => openNewAppointmentModal(day)}
                          className="min-h-[96px] p-1.5 cursor-pointer hover:opacity-90 space-y-1"
                          style={{ opacity: isCurrentMonth ? 1 : 0.45 }}
                        >
                          <div className="text-[11px] font-mono tabular-nums font-medium">{day.getDate()}</div>
                          {dayApts.slice(0, 2).map((a) => (
                            <div
                              key={a.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingApt({
                                  ...a,
                                  startTime: new Date(a.startTime).toISOString().slice(0, 16),
                                  endTime: new Date(a.endTime).toISOString().slice(0, 16),
                                });
                                setShowAptModal(true);
                              }}
                              className="text-[10px] rounded px-1.5 py-0.5 truncate font-medium text-[#1C1B2E]"
                              style={{ backgroundColor: 'var(--ar-primary)' }}
                            >
                              {a.title}
                            </div>
                          ))}
                          {dayExt.slice(0, 1).map((ev) => (
                            <div
                              key={ev.id}
                              className="text-[10px] rounded px-1.5 py-0.5 truncate border"
                              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                            >
                              G: {ev.summary}
                            </div>
                          ))}
                          {dayApts.length + dayExt.length > 3 && (
                            <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                              +{dayApts.length + dayExt.length - 3} more
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {(gridMode === 'week' || gridMode === 'day') && (
                <div className={`grid gap-3 ${gridMode === 'week' ? 'grid-cols-1 md:grid-cols-7' : 'grid-cols-1'}`}>
                  {(gridMode === 'week' ? weekDays : [cursorDate]).map((day) => {
                    const key = day.toISOString().slice(0, 10);
                    const dayApts = filteredAppointments.filter((a) => isoDateKey(a.startTime) === key);
                    const dayExt = externalEvents.filter((ev) => isoDateKey(ev.startTime) === key);
                    return (
                      <div key={key} className="ar-card rounded-xl p-3 space-y-2 min-h-[160px]">
                        <div className="flex items-center justify-between text-xs font-semibold border-b pb-1.5" style={{ borderColor: 'var(--ar-border)' }}>
                          <span>{day.toLocaleDateString(isAr ? 'ar-EG' : 'en-US', { weekday: 'short', day: 'numeric' })}</span>
                          <button
                            type="button"
                            onClick={() => openNewAppointmentModal(day)}
                            className="cursor-pointer opacity-70 hover:opacity-100"
                            aria-label="Add appointment"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        {dayApts.map((a) => (
                          <div
                            key={a.id}
                            onClick={() => {
                              setEditingApt({
                                ...a,
                                startTime: new Date(a.startTime).toISOString().slice(0, 16),
                                endTime: new Date(a.endTime).toISOString().slice(0, 16),
                              });
                              setShowAptModal(true);
                            }}
                            className="rounded-lg p-2 text-[11px] cursor-pointer space-y-0.5"
                            style={{ backgroundColor: 'var(--ar-primary-soft)' }}
                          >
                            <div className="font-semibold truncate">{a.title}</div>
                            <div className="font-mono tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>
                              {new Date(a.startTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </div>
                          </div>
                        ))}
                        {dayExt.map((ev) => (
                          <div
                            key={ev.id}
                            className="rounded-lg border p-2 text-[11px]"
                            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                          >
                            Google: {ev.summary}
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}

              {gridMode === 'agenda' && (
                <div className="ar-card rounded-xl divide-y" style={{ borderColor: 'var(--ar-border)' }}>
                  {filteredAppointments.length === 0 ? (
                    <p className="p-8 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'لا توجد مواعيد مطابقة.' : 'No matching appointments.'}
                    </p>
                  ) : (
                    filteredAppointments.map((a) => (
                      <div key={a.id} className="p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div className="space-y-0.5">
                          <div className="font-semibold text-sm">{a.title}</div>
                          <div style={{ color: 'var(--ar-text-secondary)' }}>
                            {a.attendeeName} · {new Date(a.startTime).toLocaleString()} ({a.timezone})
                          </div>
                        </div>
                        <span className="font-semibold uppercase text-[11px]" style={{ color: STATUS_COLORS[a.status] }}>
                          {a.status}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          {/* 3. APPOINTMENTS TABLE */}
          {subView === 'appointments' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--ar-text-muted)' }} />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={isAr ? 'بحث بالاسم أو العنوان...' : 'Search appointments...'}
                    className="ar-input w-full rounded-lg ps-8 pe-3 py-2 text-xs"
                  />
                </div>
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="ar-input rounded-lg px-3 py-2 text-xs"
                >
                  <option value="">{isAr ? 'كل الحالات' : 'All Statuses'}</option>
                  {(['pending', 'confirmed', 'rescheduled', 'completed', 'cancelled', 'no_show'] as AppointmentStatus[]).map((st) => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                </select>
              </div>

              <div className="ar-card rounded-xl overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-start" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}>
                      <th className="py-2.5 px-4 text-start">{isAr ? 'الموعد' : 'Appointment'}</th>
                      <th className="py-2.5 px-4 text-start">{isAr ? 'الحضور' : 'Attendee'}</th>
                      <th className="py-2.5 px-4 text-start">{isAr ? 'التوقيت' : 'When'}</th>
                      <th className="py-2.5 px-4 text-start">{isAr ? 'الحالة' : 'Status'}</th>
                      <th className="py-2.5 px-4 text-start">{isAr ? 'المزامنة' : 'Sync'}</th>
                      <th className="py-2.5 px-4 text-end">{isAr ? 'إجراءات' : 'Actions'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--ar-border)' }}>
                    {filteredAppointments.map((apt) => {
                      const aptReminders = reminders.filter((r) => r.appointmentId === apt.id);
                      return (
                        <tr key={apt.id}>
                          <td className="py-3 px-4">
                            <div className="font-semibold">{apt.title}</div>
                            {apt.meetLink && (
                              <a
                                href={apt.meetLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] underline mt-0.5"
                                style={{ color: 'var(--ar-accent)' }}
                              >
                                <Video className="w-3 h-3" /> Meet
                              </a>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-medium">
                              {apt.contactId && onOpenContact ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenContact(apt.contactId!)}
                                  className="underline cursor-pointer"
                                >
                                  {apt.attendeeName}
                                </button>
                              ) : (
                                apt.attendeeName
                              )}
                            </div>
                            <div style={{ color: 'var(--ar-text-muted)' }}>
                              {apt.attendeeEmail || apt.attendeePhone || '—'}
                            </div>
                          </td>
                          <td className="py-3 px-4 tabular-nums whitespace-nowrap">
                            <div>{new Date(apt.startTime).toLocaleString()}</div>
                            <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                              {aptReminders.length} {isAr ? 'تذكير' : 'reminders'}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <select
                              value={apt.status}
                              onChange={(e) => void handleQuickStatus(apt.id, e.target.value as AppointmentStatus)}
                              className="ar-input rounded px-2 py-1 text-[11px]"
                            >
                              {(['pending', 'confirmed', 'rescheduled', 'completed', 'cancelled', 'no_show'] as AppointmentStatus[]).map((st) => (
                                <option key={st} value={st}>{st}</option>
                              ))}
                            </select>
                          </td>
                          <td className="py-3 px-4">
                            {apt.syncStatus === 'conflict' ? (
                              <div className="flex flex-col gap-1">
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold" style={{ color: 'var(--ar-accent)' }}>
                                  <AlertTriangle className="w-3 h-3" /> conflict
                                </span>
                                <div className="flex gap-1">
                                  <button type="button" onClick={() => handleResolveConflict(apt.id, 'keep_local')} className="underline text-[10px] cursor-pointer">MARKA</button>
                                  <button type="button" onClick={() => handleResolveConflict(apt.id, 'keep_remote')} className="underline text-[10px] cursor-pointer">Google</button>
                                </div>
                              </div>
                            ) : (
                              <span style={{ color: 'var(--ar-text-muted)' }}>{apt.syncStatus}</span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-end whitespace-nowrap space-x-1">
                            {apt.publicManageUrl && (
                              <button
                                type="button"
                                onClick={() => {
                                  void navigator.clipboard.writeText(`${window.location.origin}${apt.publicManageUrl}`);
                                  onToast(isAr ? 'تم نسخ رابط الإدارة.' : 'Manage link copied.', 'ok');
                                }}
                                className="ar-btn-secondary rounded px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Copy className="w-3 h-3" /> Link
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setEditingApt({
                                  ...apt,
                                  startTime: new Date(apt.startTime).toISOString().slice(0, 16),
                                  endTime: new Date(apt.endTime).toISOString().slice(0, 16),
                                });
                                setShowAptModal(true);
                              }}
                              className="ar-btn-secondary rounded px-2 py-1 text-[11px] cursor-pointer"
                            >
                              {isAr ? 'تعديل' : 'Edit'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 4. BOOKING PAGES */}
          {subView === 'booking_pages' && (
            <BookingPagesTab
              lang={lang}
              pages={pages}
              calendars={calendars}
              services={services}
              onRefresh={loadAll}
              onToast={onToast}
            />
          )}

          {/* 5. SERVICES */}
          {subView === 'services' && (
            <ServicesTab
              lang={lang}
              services={services}
              calendars={calendars}
              onRefresh={loadAll}
              onToast={onToast}
            />
          )}

          {/* 6. AVAILABILITY */}
          {subView === 'availability' && (
            <AvailabilityTab lang={lang} calendars={calendars} onToast={onToast} />
          )}

          {/* 7. TEAM CALENDARS */}
          {subView === 'team' && (
            <TeamCalendarsTab
              lang={lang}
              members={team}
              calendars={calendars}
              users={users}
              onRefresh={loadAll}
              onToast={onToast}
            />
          )}

          {/* 8. CALENDAR SETTINGS */}
          {subView === 'settings' && (
            <CalendarSettingsTab
              lang={lang}
              calendars={calendars}
              googleCalendars={googleCalendars}
              googleStatus={googleStatus}
              webhookChannels={webhookChannels}
              conflicts={conflictAppointments}
              logs={overview?.recentLogs || []}
              onRefresh={loadAll}
              onToast={onToast}
              onOpenGoogleSettings={onOpenGoogleSettings}
            />
          )}
        </>
      )}

      {/* Create / Edit Appointment Modal */}
      {showAptModal && editingApt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <form
            onSubmit={handleSaveAppointment}
            className="ar-card rounded-2xl w-full max-w-lg p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-display flex items-center gap-2">
                <CalendarIcon className="w-5 h-5" style={{ color: 'var(--ar-primary)' }} />
                <span>{editingApt.id ? (isAr ? 'تعديل الموعد' : 'Edit Appointment') : isAr ? 'موعد جديد' : 'New Appointment'}</span>
              </h3>
              <button type="button" onClick={() => setShowAptModal(false)} className="cursor-pointer p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block mb-1">{isAr ? 'العنوان *' : 'Title *'}</label>
                <input
                  type="text"
                  required
                  value={editingApt.title || ''}
                  onChange={(e) => setEditingApt({ ...editingApt, title: e.target.value })}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1">{isAr ? 'التقويم' : 'Calendar'}</label>
                  <select
                    value={editingApt.calendarId || ''}
                    onChange={(e) => setEditingApt({ ...editingApt, calendarId: e.target.value })}
                    className="ar-input w-full rounded-lg px-2.5 py-2 text-xs"
                  >
                    {calendars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block mb-1">{isAr ? 'جهة اتصال CRM' : 'Link CRM Contact'}</label>
                  <select
                    value={editingApt.contactId || ''}
                    onChange={(e) => {
                      const c = contacts.find((x) => x.id === e.target.value);
                      setEditingApt({
                        ...editingApt,
                        contactId: e.target.value || undefined,
                        attendeeName: c?.name || editingApt.attendeeName,
                        attendeeEmail: c?.email || editingApt.attendeeEmail,
                        attendeePhone: c?.phone || editingApt.attendeePhone,
                      });
                    }}
                    className="ar-input w-full rounded-lg px-2.5 py-2 text-xs"
                  >
                    <option value="">{isAr ? '— اختياري —' : '— Optional —'}</option>
                    {contacts.slice(0, 100).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1">{isAr ? 'البداية *' : 'Start *'}</label>
                  <input
                    type="datetime-local"
                    required
                    value={editingApt.startTime || ''}
                    onChange={(e) => setEditingApt({ ...editingApt, startTime: e.target.value })}
                    className="ar-input w-full rounded-lg px-2.5 py-2 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block mb-1">{isAr ? 'النهاية *' : 'End *'}</label>
                  <input
                    type="datetime-local"
                    required
                    value={editingApt.endTime || ''}
                    onChange={(e) => setEditingApt({ ...editingApt, endTime: e.target.value })}
                    className="ar-input w-full rounded-lg px-2.5 py-2 text-xs tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1">{isAr ? 'اسم الضيف *' : 'Attendee Name *'}</label>
                  <input
                    type="text"
                    required
                    value={editingApt.attendeeName || ''}
                    onChange={(e) => setEditingApt({ ...editingApt, attendeeName: e.target.value })}
                    className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block mb-1">{isAr ? 'البريد الإلكتروني' : 'Email'}</label>
                  <input
                    type="email"
                    value={editingApt.attendeeEmail || ''}
                    onChange={(e) => setEditingApt({ ...editingApt, attendeeEmail: e.target.value })}
                    className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block mb-1">{isAr ? 'الهاتف' : 'Phone'}</label>
                <input
                  type="tel"
                  dir="ltr"
                  value={editingApt.attendeePhone || ''}
                  onChange={(e) => setEditingApt({ ...editingApt, attendeePhone: e.target.value })}
                  className="ar-input w-full rounded-lg px-3 py-2 text-xs tabular-nums"
                />
              </div>

              {!editingApt.id && (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editingApt.createMeetLink !== false}
                    onChange={(e) => setEditingApt({ ...editingApt, createMeetLink: e.target.checked })}
                  />
                  <span>{isAr ? 'إنشاء رابط Google Meet تلقائياً (عند ربط Google)' : 'Auto-create Google Meet link (when Google is connected)'}</span>
                </label>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAptModal(false)}
                className="ar-btn-secondary rounded-lg px-4 py-2 text-xs cursor-pointer"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={savingApt}
                className="ar-btn-primary rounded-lg px-5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {savingApt && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isAr ? 'حفظ الموعد' : 'Save Appointment'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
