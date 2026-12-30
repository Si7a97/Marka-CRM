import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  CreditCard,
  Megaphone,
  MessageSquare,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { Lang } from '../lib/i18n.ts';
import {
  broadcastNotificationSync,
  formatMuteRemaining,
  isMuteActive,
  notificationsApi,
  subscribeNotificationCrossTabSync,
} from '../lib/notificationsApi.ts';
import { subscribeRealtimeEvents } from '../lib/realtime.ts';
import type {
  NotificationCategory,
  NotificationMutePreset,
  NotificationPreferences,
  UnifiedNotification,
} from '../types.ts';

interface NotificationBellProps {
  tenantId: string;
  userId: string;
  lang: Lang;
  unreadCount: number;
  onUnreadCountChange: (count: number) => void;
  onOpenNotificationsPage: () => void;
  onNavigateFromNotification: (notification: UnifiedNotification) => void;
}

function playNotificationChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.09);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.24);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
    osc.onended = () => {
      ctx.close().catch(() => undefined);
    };
  } catch {
    // ignore autoplay / audio context restrictions
  }
}

export function formatRelativeNotificationTime(iso: string, lang: Lang): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return lang === 'ar' ? 'الآن' : 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return lang === 'ar' ? `منذ ${diffMin} د` : `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return lang === 'ar' ? `منذ ${diffHr} س` : `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return lang === 'ar' ? `منذ ${diffDay} ي` : `${diffDay}d ago`;
  try {
    return new Date(ts).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US', {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '';
  }
}

export function getCategoryVisual(category: NotificationCategory) {
  switch (category) {
    case 'business':
      return { icon: MessageSquare, color: 'var(--ar-primary)', bg: 'var(--ar-primary-soft)' };
    case 'team':
      return { icon: Users, color: 'var(--ar-accent)', bg: 'var(--ar-primary-soft)' };
    case 'billing':
      return { icon: CreditCard, color: 'var(--ar-warning)', bg: 'var(--ar-surface-muted)' };
    case 'updates':
      return { icon: Megaphone, color: 'var(--ar-success)', bg: 'var(--ar-surface-muted)' };
    case 'system':
    default:
      return { icon: AlertTriangle, color: 'var(--ar-danger)', bg: 'var(--ar-danger-soft)' };
  }
}

export function NotificationBell({
  tenantId,
  userId,
  lang,
  unreadCount,
  onUnreadCountChange,
  onOpenNotificationsPage,
  onNavigateFromNotification,
}: NotificationBellProps) {
  const isAr = lang === 'ar';
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<UnifiedNotification[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [muteState, setMuteState] = useState<Pick<NotificationPreferences, 'mutedUntil' | 'muteIndefinite'>>({
    mutedUntil: null,
    muteIndefinite: false,
  });
  const [muteBusy, setMuteBusy] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const containerRef = useRef<HTMLDivElement | null>(null);
  const soundEnabledRef = useRef(true);
  const muteStateRef = useRef(muteState);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    muteStateRef.current = muteState;
  }, [muteState]);

  const muted = isMuteActive(muteState, nowTick);
  const remainingLabel = muted ? formatMuteRemaining(muteState, lang, nowTick) : '';

  const refreshUnread = useCallback(async () => {
    if (!tenantId || !userId) return;
    try {
      const res = await notificationsApi.getUnreadCount();
      onUnreadCountChange(res.unreadCount);
    } catch {
      // silent background failure
    }
  }, [tenantId, userId, onUnreadCountChange]);

  const loadLatest = useCallback(async () => {
    if (!tenantId || !userId) return;
    setLoading(true);
    try {
      const res = await notificationsApi.list({ filter: 'all', page: 1, pageSize: 8 });
      setItems(res.items);
      onUnreadCountChange(res.unreadCount);
    } catch {
      // keep previous list
    } finally {
      setLoading(false);
    }
  }, [tenantId, userId, onUnreadCountChange]);

  const loadPreferences = useCallback(async () => {
    if (!tenantId || !userId) return;
    try {
      const res = await notificationsApi.getPreferences();
      setSoundEnabled(res.preferences.soundEnabled !== false);
      setMuteState({
        mutedUntil: res.preferences.mutedUntil ?? null,
        muteIndefinite: Boolean(res.preferences.muteIndefinite),
      });
      setNowTick(Date.now());
    } catch {
      // silent background failure
    }
  }, [tenantId, userId]);

  // Load initial unread count & server preferences (including mute state)
  useEffect(() => {
    if (!tenantId || !userId) return;
    void refreshUnread();
    void loadPreferences();
  }, [tenantId, userId, refreshUnread, loadPreferences]);

  // Countdown tick while a timed mute is active (auto-restores UI immediately at expiry)
  useEffect(() => {
    if (!muteState.mutedUntil || muteState.muteIndefinite) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      const untilMs = Date.parse(muteState.mutedUntil || '');
      if (Number.isFinite(untilMs) && untilMs <= now) {
        setMuteState({ mutedUntil: null, muteIndefinite: false });
        void loadPreferences();
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [muteState.mutedUntil, muteState.muteIndefinite, loadPreferences]);

  // Subscribe to realtime SSE events for instant bell & cross-device mute updates
  useEffect(() => {
    if (!tenantId || !userId) return;
    return subscribeRealtimeEvents((event) => {
      if (event.tenantId !== tenantId) return;
      if (event.type === 'notification.created') {
        const payload = event.payload as
          | {
              notification?: UnifiedNotification;
              userId?: string;
              unreadCount?: number;
              sound?: boolean;
              muted?: boolean;
              critical?: boolean;
            }
          | undefined;
        if (payload?.userId && payload.userId !== userId) return;
        if (payload?.notification && payload.notification.userId !== userId) return;

        if (typeof payload?.unreadCount === 'number') {
          onUnreadCountChange(payload.unreadCount);
        } else {
          void refreshUnread();
        }
        if (payload?.notification) {
          setItems((prev) => {
            const exists = prev.some((x) => x.id === payload.notification!.id);
            if (exists) return prev;
            return [payload.notification!, ...prev].slice(0, 8);
          });
        } else if (open) {
          void loadLatest();
        }
        const locallyMuted = isMuteActive(muteStateRef.current);
        const allowSound = payload?.critical
          ? soundEnabledRef.current && payload?.sound !== false
          : !locallyMuted && !payload?.muted && soundEnabledRef.current && payload?.sound !== false;
        if (allowSound) {
          playNotificationChime();
        }
      } else if (event.type === 'notification.updated') {
        const payload = event.payload as
          | {
              userId?: string;
              unreadCount?: number;
              muteChanged?: boolean;
              mutedUntil?: string | null;
              muteIndefinite?: boolean;
            }
          | undefined;
        if (payload?.userId && payload.userId !== userId) return;
        if (typeof payload?.unreadCount === 'number') {
          onUnreadCountChange(payload.unreadCount);
        } else {
          void refreshUnread();
        }
        if (payload?.muteChanged) {
          setMuteState({
            mutedUntil: payload.mutedUntil ?? null,
            muteIndefinite: Boolean(payload.muteIndefinite),
          });
          setNowTick(Date.now());
        }
        if (open) void loadLatest();
      } else if (event.type === 'resync') {
        void refreshUnread();
        void loadPreferences();
        if (open) void loadLatest();
      }
    });
  }, [tenantId, userId, open, loadLatest, refreshUnread, loadPreferences, onUnreadCountChange]);

  // Cross-tab sync
  useEffect(() => {
    return subscribeNotificationCrossTabSync((payload) => {
      if (typeof payload.unreadCount === 'number') {
        onUnreadCountChange(payload.unreadCount);
      } else {
        void refreshUnread();
      }
      if (payload.reason === 'mute_changed') {
        void loadPreferences();
      }
      if (open) void loadLatest();
    });
  }, [open, loadLatest, refreshUnread, loadPreferences, onUnreadCountChange]);

  // Outside click & Escape close
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleToggleOpen = () => {
    const next = !open;
    setOpen(next);
    if (next) {
      setNowTick(Date.now());
      void loadLatest();
      void loadPreferences();
    }
  };

  const handleSetMute = async (preset: NotificationMutePreset) => {
    setMuteBusy(true);
    try {
      const res = await notificationsApi.setMute(preset);
      setMuteState({
        mutedUntil: res.preferences.mutedUntil ?? null,
        muteIndefinite: Boolean(res.preferences.muteIndefinite),
      });
      setNowTick(Date.now());
      onUnreadCountChange(res.unreadCount);
      broadcastNotificationSync('mute_changed', res.unreadCount);
    } catch {
      // keep current state on network failure
    } finally {
      setMuteBusy(false);
    }
  };

  const handleMarkRead = async (n: UnifiedNotification, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const res = await notificationsApi.setRead(n.id, !n.readAt);
      setItems((prev) => prev.map((x) => (x.id === n.id ? res.notification : x)));
      onUnreadCountChange(res.unreadCount);
      broadcastNotificationSync('toggle_read', res.unreadCount);
    } catch {
      // ignore
    }
  };

  const handleDismiss = async (n: UnifiedNotification, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const res = await notificationsApi.dismiss(n.id);
      setItems((prev) => prev.filter((x) => x.id !== n.id));
      onUnreadCountChange(res.unreadCount);
      broadcastNotificationSync('dismiss', res.unreadCount);
    } catch {
      // ignore
    }
  };

  const handleMarkAllRead = async () => {
    try {
      const res = await notificationsApi.markAllRead();
      const now = new Date().toISOString();
      setItems((prev) => prev.map((x) => (x.readAt ? x : { ...x, readAt: now })));
      onUnreadCountChange(res.unreadCount);
      broadcastNotificationSync('read_all', res.unreadCount);
    } catch {
      // ignore
    }
  };

  const handleItemClick = async (n: UnifiedNotification) => {
    if (!n.readAt) {
      try {
        const res = await notificationsApi.setRead(n.id, true);
        setItems((prev) => prev.map((x) => (x.id === n.id ? res.notification : x)));
        onUnreadCountChange(res.unreadCount);
        broadcastNotificationSync('read_click', res.unreadCount);
      } catch {
        // ignore
      }
    }
    setOpen(false);
    onNavigateFromNotification(n);
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={handleToggleOpen}
        aria-label={isAr ? 'الإشعارات' : 'Notifications'}
        title={
          muted
            ? isAr
              ? `الإشعارات مكتومة (${remainingLabel})`
              : `Notifications muted (${remainingLabel})`
            : isAr
              ? 'مركز الإشعارات'
              : 'Notification Center'
        }
        className="relative h-9 w-9 rounded-lg flex items-center justify-center border transition-colors cursor-pointer"
        style={{
          backgroundColor: open
            ? 'var(--ar-primary-soft)'
            : muted
              ? 'var(--ar-surface-muted)'
              : 'var(--ar-surface)',
          borderColor: open ? 'var(--ar-primary)' : muted ? 'var(--ar-warning)' : 'var(--ar-border)',
          color: open ? 'var(--ar-primary-ink)' : muted ? 'var(--ar-warning)' : 'var(--ar-text)',
        }}
      >
        {muted ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
        {unreadCount > 0 && (
          <span
            className="absolute -top-1.5 -end-1.5 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-mono font-bold tabular-nums flex items-center justify-center border"
            style={{
              backgroundColor: 'var(--marka-red, var(--ar-danger))',
              borderColor: 'var(--ar-surface)',
              color: '#ffffff',
            }}
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          className="absolute top-11 end-0 z-50 w-[340px] sm:w-[390px] rounded-xl border-[1.5px] overflow-hidden"
          style={{
            backgroundColor: 'var(--ar-surface)',
            borderColor: 'var(--ar-text)',
            boxShadow: '5px 5px 0 var(--marka-red)',
          }}
        >
          {/* Header */}
          <div
            className="px-4 py-3 flex items-center justify-between gap-2 border-b"
            style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              {muted ? (
                <BellOff className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-warning)' }} />
              ) : (
                <Bell className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-primary)' }} />
              )}
              <span className="font-display font-semibold text-sm truncate" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'الإشعارات' : 'Notifications'}
              </span>
              {unreadCount > 0 && (
                <span
                  className="text-[11px] font-mono font-semibold tabular-nums px-1.5 py-0.5 rounded"
                  style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                >
                  {unreadCount}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  className="text-[11px] font-medium px-2 py-1 rounded-md flex items-center gap-1 cursor-pointer hover:opacity-80"
                  style={{ color: 'var(--ar-primary-ink)', backgroundColor: 'var(--ar-primary-soft)' }}
                  title={isAr ? 'تحديد الكل كمقروء' : 'Mark all as read'}
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span>{isAr ? 'قراءة الكل' : 'Mark all'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 rounded hover:opacity-70 cursor-pointer"
                style={{ color: 'var(--ar-text-muted)' }}
                aria-label="Close"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Temporary Mute (Do Not Disturb) Bar */}
          <div
            className="px-3.5 py-2.5 border-b space-y-2"
            style={{
              borderColor: 'var(--ar-border-subtle)',
              backgroundColor: muted ? 'var(--ar-surface-muted)' : 'var(--ar-surface)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <BellOff
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: muted ? 'var(--ar-warning)' : 'var(--ar-text-muted)' }}
                />
                <span className="text-[11px] font-semibold truncate" style={{ color: muted ? 'var(--ar-warning)' : 'var(--ar-text-secondary)' }}>
                  {muted
                    ? isAr
                      ? `مكتومة · ${remainingLabel}`
                      : `Muted · ${remainingLabel}`
                    : isAr
                      ? 'كتم الإشعارات (عدم الإزعاج)'
                      : 'Mute Notifications (DND)'}
                </span>
              </div>
              {muted && (
                <button
                  type="button"
                  disabled={muteBusy}
                  onClick={() => void handleSetMute('off')}
                  className="text-[10px] font-semibold px-2 py-0.5 rounded border cursor-pointer shrink-0 disabled:opacity-50"
                  style={{
                    borderColor: 'var(--ar-primary)',
                    backgroundColor: 'var(--ar-primary-soft)',
                    color: 'var(--ar-primary-ink)',
                  }}
                >
                  {isAr ? 'إلغاء الكتم' : 'Unmute now'}
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1">
              {(
                [
                  { preset: '1h', en: '1h', ar: 'ساعة' },
                  { preset: '8h', en: '8h', ar: '8 ساعات' },
                  { preset: '20h', en: '20h', ar: '20 ساعة' },
                  { preset: 'indefinite', en: 'Until unmuted', ar: 'حتى الإلغاء' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.preset}
                  type="button"
                  disabled={muteBusy}
                  onClick={() => void handleSetMute(opt.preset)}
                  className="text-[10px] font-medium px-2 py-1 rounded border cursor-pointer transition-colors disabled:opacity-50"
                  style={
                    opt.preset === 'indefinite' && muteState.muteIndefinite
                      ? {
                          borderColor: 'var(--ar-warning)',
                          backgroundColor: 'var(--ar-surface-muted)',
                          color: 'var(--ar-warning)',
                        }
                      : {
                          borderColor: 'var(--ar-border-subtle)',
                          backgroundColor: 'var(--ar-surface)',
                          color: 'var(--ar-text-secondary)',
                        }
                  }
                >
                  {isAr ? opt.ar : opt.en}
                </button>
              ))}
            </div>
          </div>

          {/* List */}
          <div className="max-h-[380px] overflow-y-auto divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            {loading && items.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'جاري تحميل الإشعارات...' : 'Loading notifications...'}
              </div>
            ) : items.length === 0 ? (
              <div className="px-4 py-10 text-center space-y-1.5">
                <Sparkles className="w-6 h-6 mx-auto opacity-50" style={{ color: 'var(--ar-text-muted)' }} />
                <div className="text-xs font-medium" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'لا توجد إشعارات حالياً' : 'You are all caught up'}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'ستظهر هنا تحديثات المحادثات والمبيعات والتقويم والفريق.'
                    : 'Updates from conversations, sales, calendar, and team appear here.'}
                </div>
              </div>
            ) : (
              items.map((n) => {
                const vis = getCategoryVisual(n.category);
                const Icon = vis.icon;
                const isUnread = !n.readAt;
                return (
                  <div
                    key={n.id}
                    onClick={() => void handleItemClick(n)}
                    className="group px-3.5 py-2.5 flex items-start gap-2.5 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: isUnread ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                    }}
                  >
                    <div
                      className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
                      style={{ backgroundColor: vis.bg, color: vis.color }}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div
                          className={`text-xs leading-snug line-clamp-1 ${isUnread ? 'font-semibold' : 'font-medium'}`}
                          style={{ color: 'var(--ar-text)' }}
                        >
                          {n.title}
                        </div>
                        <span className="text-[10px] shrink-0 tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                          {formatRelativeNotificationTime(n.createdAt, lang)}
                        </span>
                      </div>
                      <p className="text-[11px] leading-relaxed line-clamp-2 mt-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
                        {n.message}
                      </p>
                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          {n.important && (
                            <span
                              className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}
                            >
                              {isAr ? 'مهم' : 'Important'}
                            </span>
                          )}
                          {n.isAnnouncement && (
                            <span
                              className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                              style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
                            >
                              {n.announcementScope === 'platform'
                                ? isAr ? 'إعلان المنصة' : 'Platform'
                                : isAr ? 'إعلان' : 'Announcement'}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 opacity-80 group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={(e) => void handleMarkRead(n, e)}
                            className="p-1 rounded hover:opacity-80 cursor-pointer"
                            style={{ color: 'var(--ar-text-muted)' }}
                            title={
                              isUnread
                                ? isAr ? 'تحديد كمقروء' : 'Mark as read'
                                : isAr ? 'تحديد كغير مقروء' : 'Mark as unread'
                            }
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => void handleDismiss(n, e)}
                            className="p-1 rounded hover:opacity-80 cursor-pointer"
                            style={{ color: 'var(--ar-text-muted)' }}
                            title={isAr ? 'إخفاء' : 'Dismiss'}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Footer */}
          <div
            className="px-3.5 py-2.5 border-t flex items-center justify-between gap-2"
            style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
          >
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenNotificationsPage();
              }}
              className="ar-btn-primary w-full py-1.5 px-3 rounded-lg text-xs font-semibold cursor-pointer"
            >
              {isAr ? 'عرض مركز الإشعارات الكامل' : 'Open Notification Center'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
