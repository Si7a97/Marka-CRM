import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Webhook,
} from 'lucide-react';
import { calendarApi, type GoogleStatusPayload } from '../../lib/calendarApi.ts';
import type { Lang } from '../../lib/i18n.ts';
import type {
  Appointment,
  CalendarSyncLog,
  CalendarWebhookChannel,
  GoogleCalendarSummaryItem,
  GoogleSyncDirection,
  MarkaCalendar,
} from '../../types.ts';

interface CalendarSettingsTabProps {
  lang: Lang;
  calendars: MarkaCalendar[];
  googleCalendars: GoogleCalendarSummaryItem[];
  googleStatus: GoogleStatusPayload | null;
  webhookChannels: CalendarWebhookChannel[];
  conflicts: Appointment[];
  logs: CalendarSyncLog[];
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onOpenGoogleSettings?: () => void;
}

const COLORS = ['#F4B731', '#E8432E', '#2A4FA8', '#1E7B4B', '#76728A', '#1C1B2E'];

export function CalendarSettingsTab({
  lang,
  calendars,
  googleCalendars,
  googleStatus,
  webhookChannels,
  conflicts,
  logs,
  onRefresh,
  onToast,
  onOpenGoogleSettings,
}: CalendarSettingsTabProps) {
  const isAr = lang === 'ar';
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState('Africa/Cairo');
  const [color, setColor] = useState('#F4B731');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function handleCreateCalendar(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      await calendarApi.createCalendar({ name: name.trim(), timezone, color });
      setName('');
      onToast(isAr ? 'تم إنشاء التقويم بنجاح.' : 'Calendar created.', 'ok');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to create calendar.', 'err');
    } finally {
      setCreating(false);
    }
  }

  async function handleUpdateCalendar(id: string, patch: Partial<MarkaCalendar>) {
    setBusyId(id);
    try {
      await calendarApi.updateCalendar(id, patch);
      onToast(isAr ? 'تم حفظ إعدادات التقويم.' : 'Calendar settings updated.', 'ok');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSync(id: string, fullResync = false) {
    setBusyId(id);
    try {
      const res = await calendarApi.syncCalendar(id, { fullResync });
      const msg = isAr
        ? `تمت المزامنة: سحب ${res.pulled} · رفع ${res.pushed}${res.conflicts ? ` · تعارضات ${res.conflicts}` : ''}`
        : `Synced: pulled ${res.pulled} · pushed ${res.pushed}${res.conflicts ? ` · conflicts ${res.conflicts}` : ''}`;
      onToast(msg, res.errors.length > 0 ? 'err' : 'ok');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Sync failed.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  async function handleWatch(id: string) {
    setBusyId(id);
    try {
      await calendarApi.enableCalendarWatch(id);
      onToast(isAr ? 'تم تفعيل قناة إشعارات Google Webhook.' : 'Google Calendar watch webhook enabled.', 'ok');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not enable watch webhook.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteCalendar(id: string) {
    setBusyId(id);
    try {
      await calendarApi.deleteCalendar(id);
      onToast(isAr ? 'تم حذف التقويم.' : 'Calendar deleted.', 'ok');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  async function handleResolveConflict(aptId: string, choice: 'keep_local' | 'keep_remote') {
    setBusyId(aptId);
    try {
      await calendarApi.updateAppointment(aptId, { resolveConflict: choice });
      onToast(
        choice === 'keep_local'
          ? isAr ? 'تم اعتماد نسخة MARKA.' : 'Kept MARKA version.'
          : isAr ? 'تم اعتماد نسخة Google.' : 'Kept Google version.',
        'ok'
      );
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to resolve conflict.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  const activeGoogleConn = googleStatus?.effectiveConnection || googleStatus?.connection || null;

  return (
    <div className="space-y-6">
      {/* Google Connection & Webhook Overview */}
      <div className="ar-card rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-lg font-display">
            {isAr ? 'ربط Google Calendar والمزامنة الثنائية' : 'Google Calendar Bidirectional Sync'}
          </h3>
          <p className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
            {activeGoogleConn?.status === 'connected'
              ? `${activeGoogleConn.email || 'Google'} · ${
                  activeGoogleConn.authMode === 'offline_oauth'
                    ? isAr ? 'اتصال موحّد بمزامنة خلفية دائمة (Offline OAuth)' : 'Unified account · offline background sync enabled'
                    : isAr ? 'اتصال موحّد (جلسة متصفح تفاعلية)' : 'Unified account · interactive browser session'
                }`
              : isAr
                ? 'لم يتم ربط حساب Google بعد. افتح الإعدادات ← التكاملات ← حساب Google الموحّد.'
                : 'Google Account is not connected yet. Connect once under Settings → Integrations → Google Account.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {googleStatus?.webhookUrl && (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(googleStatus.webhookUrl);
                onToast(isAr ? 'تم نسخ رابط Webhook.' : 'Webhook URL copied.', 'ok');
              }}
              className="ar-btn-secondary rounded-lg px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>{isAr ? 'نسخ رابط Webhook' : 'Copy Webhook URL'}</span>
            </button>
          )}
          {onOpenGoogleSettings && (
            <button
              type="button"
              onClick={onOpenGoogleSettings}
              className="ar-btn-primary rounded-lg px-3.5 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{isAr ? 'حساب Google الموحّد' : 'Google Account Settings'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Create New Native Calendar */}
      <form onSubmit={handleCreateCalendar} className="ar-card rounded-xl p-5 space-y-3">
        <h3 className="text-base font-display">{isAr ? 'إنشاء تقويم جديد' : 'Create Calendar'}</h3>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div className="sm:col-span-2">
            <label className="block text-xs mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr ? 'اسم التقويم' : 'Calendar name'}
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isAr ? 'مثال: اجتماعات المبيعات' : 'e.g. Sales Discovery'}
              className="ar-input w-full rounded-lg px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr ? 'المنطقة الزمنية' : 'Timezone'}
            </label>
            <select
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="ar-input w-full rounded-lg px-3 py-2 text-sm"
            >
              <option value="Africa/Cairo">Africa/Cairo</option>
              <option value="Asia/Riyadh">Asia/Riyadh</option>
              <option value="Asia/Dubai">Asia/Dubai</option>
              <option value="Europe/London">Europe/London</option>
              <option value="America/New_York">America/New_York</option>
              <option value="UTC">UTC</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1">
              {COLORS.slice(0, 4).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  className="w-6 h-6 rounded-full border-2 cursor-pointer"
                  style={{
                    backgroundColor: c,
                    borderColor: color === c ? 'var(--ar-text)' : 'transparent',
                  }}
                  aria-label={c}
                />
              ))}
            </div>
            <button
              type="submit"
              disabled={creating}
              className="ar-btn-primary rounded-lg px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isAr ? 'إضافة' : 'Add'}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Calendars Mapping List */}
      <div className="space-y-3">
        {calendars.map((cal) => {
          const isBusy = busyId === cal.id;
          const activeChannel = webhookChannels.find((ch) => ch.calendarId === cal.id && ch.active);
          return (
            <div key={cal.id} className="ar-card rounded-xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: cal.color }} />
                  <div>
                    <div className="text-sm font-semibold">
                      {cal.name} {cal.isDefault ? <span className="text-[11px] font-normal" style={{ color: 'var(--ar-text-muted)' }}>({isAr ? 'افتراضي' : 'Default'})</span> : null}
                    </div>
                    <div className="text-xs tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                      {cal.timezone} · {cal.lastSyncAt ? `${isAr ? 'آخر مزامنة:' : 'Last sync:'} ${new Date(cal.lastSyncAt).toLocaleString()}` : isAr ? 'لم تتم المزامنة بعد' : 'Not synced yet'}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleSync(cal.id, false)}
                    className="ar-btn-secondary rounded-lg px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    <span>{isAr ? 'مزامنة الآن' : 'Sync Now'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleSync(cal.id, true)}
                    className="ar-btn-secondary rounded-lg px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50"
                  >
                    {isAr ? 'إعادة مزامنة كاملة' : 'Full Resync'}
                  </button>
                  <button
                    type="button"
                    disabled={isBusy || !cal.googleCalendarId}
                    onClick={() => handleWatch(cal.id)}
                    className="ar-btn-secondary rounded-lg px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Webhook className="w-3.5 h-3.5" />
                    <span>{activeChannel ? (isAr ? 'تجديد Webhook' : 'Renew Watch') : isAr ? 'تفعيل Webhook' : 'Enable Watch'}</span>
                  </button>
                  {!cal.isDefault && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDeleteCalendar(cal.id)}
                      className="p-1.5 rounded-lg cursor-pointer hover:opacity-75"
                      style={{ color: 'var(--ar-accent)' }}
                      aria-label="Delete calendar"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t" style={{ borderColor: 'var(--ar-border)' }}>
                <div>
                  <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'تقويم Google المرتبط' : 'Mapped Google Calendar'}
                  </label>
                  <select
                    value={cal.googleCalendarId || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      const match = googleCalendars.find((g) => g.id === val);
                      void handleUpdateCalendar(cal.id, {
                        googleCalendarId: val || undefined,
                        googleCalendarSummary: match?.summary,
                        syncEnabled: Boolean(val),
                        syncDirection: val && cal.syncDirection === 'none' ? 'bidirectional' : cal.syncDirection,
                      });
                    }}
                    className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                  >
                    <option value="">{isAr ? '— غير مربوط —' : '— Not linked —'}</option>
                    {cal.googleCalendarId && !googleCalendars.some((g) => g.id === cal.googleCalendarId) && (
                      <option value={cal.googleCalendarId}>
                        {cal.googleCalendarSummary || cal.googleCalendarId}
                      </option>
                    )}
                    {googleCalendars.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.summary} {g.primary ? '(Primary)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'اتجاه المزامنة' : 'Sync Direction'}
                  </label>
                  <select
                    value={cal.syncDirection}
                    onChange={(e) =>
                      void handleUpdateCalendar(cal.id, {
                        syncDirection: e.target.value as GoogleSyncDirection,
                        syncEnabled: e.target.value !== 'none',
                      })
                    }
                    className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                  >
                    <option value="none">{isAr ? 'متوقف' : 'Off'}</option>
                    <option value="read_only">{isAr ? 'قراءة من Google فقط' : 'Read-only (Google → MARKA)'}</option>
                    <option value="write_only">{isAr ? 'كتابة إلى Google فقط' : 'Write-only (MARKA → Google)'}</option>
                    <option value="bidirectional">{isAr ? 'مزامنة ثنائية الاتجاه' : 'Bidirectional (Two-way)'}</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <div className="text-xs flex items-center gap-1.5 pb-1.5" style={{ color: cal.lastSyncStatus === 'error' ? 'var(--ar-accent)' : cal.lastSyncStatus === 'conflict' ? 'var(--ar-warning)' : 'var(--ar-success)' }}>
                    {cal.lastSyncStatus === 'error' || cal.lastSyncStatus === 'conflict' ? (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="truncate">
                      {cal.lastSyncError || (activeChannel ? `Watch expires ${new Date(activeChannel.expiration).toLocaleDateString()}` : cal.lastSyncStatus || 'idle')}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Conflicts List */}
      {conflicts.length > 0 && (
        <div className="ar-card rounded-xl p-5 space-y-3">
          <h3 className="text-base font-display flex items-center gap-2" style={{ color: 'var(--ar-accent)' }}>
            <AlertTriangle className="w-4 h-4" />
            <span>{isAr ? `تعارضات المزامنة (${conflicts.length})` : `Sync Conflicts (${conflicts.length})`}</span>
          </h3>
          <div className="space-y-2">
            {conflicts.map((apt) => (
              <div
                key={apt.id}
                className="rounded-lg border p-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
              >
                <div>
                  <div className="font-semibold">{apt.title}</div>
                  <div style={{ color: 'var(--ar-text-secondary)' }}>
                    {apt.conflictDetails?.reason || 'Both MARKA and Google Calendar modified this event.'}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleResolveConflict(apt.id, 'keep_local')}
                    className="ar-btn-primary rounded-lg px-3 py-1.5 font-semibold cursor-pointer"
                  >
                    {isAr ? 'اعتماد MARKA' : 'Keep MARKA'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleResolveConflict(apt.id, 'keep_remote')}
                    className="ar-btn-secondary rounded-lg px-3 py-1.5 cursor-pointer"
                  >
                    {isAr ? 'اعتماد Google' : 'Keep Google'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Sync Logs */}
      <div className="ar-card rounded-xl p-5 space-y-3">
        <h3 className="text-base font-display">{isAr ? 'سجل المزامنة والتذكيرات' : 'Recent Sync & Reminder Logs'}</h3>
        {logs.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'لا توجد سجلات بعد.' : 'No sync logs recorded yet.'}
          </p>
        ) : (
          <div className="divide-y max-h-72 overflow-y-auto" style={{ borderColor: 'var(--ar-border)' }}>
            {logs.slice(0, 40).map((log) => (
              <div key={log.id} className="py-2 flex items-start justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <span
                    className="font-mono uppercase text-[10px] font-semibold me-2"
                    style={{
                      color:
                        log.status === 'error'
                          ? 'var(--ar-accent)'
                          : log.status === 'conflict'
                            ? 'var(--ar-warning)'
                            : log.status === 'skipped'
                              ? 'var(--ar-text-muted)'
                              : 'var(--ar-success)',
                    }}
                  >
                    [{log.category}:{log.status}]
                  </span>
                  <span>{log.message}</span>
                </div>
                <span className="font-mono text-[10px] shrink-0 tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                  {new Date(log.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
