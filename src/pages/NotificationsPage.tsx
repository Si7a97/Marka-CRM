import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Megaphone,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { Lang, PageKey } from '../lib/i18n.ts';
import {
  broadcastNotificationSync,
  formatMuteRemaining,
  isMuteActive,
  notificationsApi,
  subscribeNotificationCrossTabSync,
  type NotificationRecipientsPayload,
  type PlatformAnnouncementTargetsPayload,
} from '../lib/notificationsApi.ts';
import { subscribeRealtimeEvents } from '../lib/realtime.ts';
import {
  formatRelativeNotificationTime,
  getCategoryVisual,
} from '../components/NotificationBell.tsx';
import type {
  AuthenticatedContext,
  NotificationAnnouncement,
  NotificationCategory,
  NotificationCounts,
  NotificationFilterKey,
  NotificationMutePreset,
  NotificationPreferences,
  NotificationPriority,
  OwnerAnnouncementTargetType,
  PlatformAnnouncementTargetType,
  UnifiedNotification,
} from '../types.ts';

type CenterTab = 'inbox' | 'owner_announcements' | 'platform_announcements' | 'preferences';

interface NotificationsPageProps {
  tenantId: string;
  currentUser: AuthenticatedContext;
  lang: Lang;
  onUnreadCountChange: (count: number) => void;
  onNavigateFromNotification: (notification: UnifiedNotification) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const FILTER_DEFS: Array<{ key: NotificationFilterKey; en: string; ar: string }> = [
  { key: 'all', en: 'All', ar: 'الكل' },
  { key: 'unread', en: 'Unread', ar: 'غير مقروء' },
  { key: 'read', en: 'Read', ar: 'مقروء' },
  { key: 'important', en: 'Important', ar: 'مهم' },
  { key: 'business', en: 'Business', ar: 'الأعمال' },
  { key: 'team', en: 'Team', ar: 'الفريق' },
  { key: 'system', en: 'System', ar: 'النظام' },
  { key: 'billing', en: 'Billing', ar: 'الفواتير' },
  { key: 'updates', en: 'Updates', ar: 'التحديثات' },
];

const CATEGORY_DEFS: Array<{ key: NotificationCategory; en: string; ar: string; descEn: string; descAr: string }> = [
  {
    key: 'business',
    en: 'Business',
    ar: 'الأعمال',
    descEn: 'Conversations, contacts, sales, calendar & social updates',
    descAr: 'المحادثات، جهات الاتصال، المبيعات، التقويم والسوشيال ميديا',
  },
  {
    key: 'team',
    en: 'Team',
    ar: 'الفريق',
    descEn: 'Task assignments, deadlines, completions & @mentions',
    descAr: 'تعيين المهام، المواعيد النهائية، الإنجاز والإشارات @mentions',
  },
  {
    key: 'system',
    en: 'System',
    ar: 'النظام',
    descEn: 'Workflow failures, paused automations, token errors & alerts',
    descAr: 'أخطاء الأتمتة، انتهاء التوكنات وتنبيهات النظام المهمة',
  },
  {
    key: 'billing',
    en: 'Billing',
    ar: 'الفواتير والاشتراك',
    descEn: 'Renewals, overdue invoices, payments & plan changes',
    descAr: 'التجديدات، الفواتير المتأخرة، المدفوعات وتغيير الباقات',
  },
  {
    key: 'updates',
    en: 'Updates',
    ar: 'التحديثات والإعلانات',
    descEn: 'Owner announcements, product updates & maintenance notices',
    descAr: 'إعلانات الإدارة، تحديثات المنصة وإشعارات الصيانة',
  },
];

const ACTION_PAGE_OPTIONS: Array<{ value: string; en: string; ar: string }> = [
  { value: '', en: 'None', ar: 'بدون رابط صفحة' },
  { value: 'dashboard', en: 'Dashboard', ar: 'لوحة التحكم' },
  { value: 'inbox', en: 'Conversations', ar: 'المحادثات' },
  { value: 'contacts', en: 'Contacts', ar: 'جهات الاتصال' },
  { value: 'opportunities', en: 'Opportunities / Sales', ar: 'الفرص البيعية' },
  { value: 'calendar', en: 'Calendar', ar: 'التقويم' },
  { value: 'team', en: 'Team & Tasks', ar: 'الفريق والمهام' },
  { value: 'social', en: 'Social Media', ar: 'السوشيال ميديا' },
  { value: 'automation', en: 'Automation', ar: 'الأتمتة' },
  { value: 'settings', en: 'Settings', ar: 'الإعدادات' },
];

const EMPTY_COUNTS: NotificationCounts = {
  all: 0,
  unread: 0,
  read: 0,
  important: 0,
  business: 0,
  team: 0,
  system: 0,
  billing: 0,
  updates: 0,
};

const PRIORITY_STYLES: Record<NotificationPriority, { bg: string; color: string; en: string; ar: string }> = {
  low: { bg: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)', en: 'Low', ar: 'منخفضة' },
  normal: { bg: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)', en: 'Normal', ar: 'عادية' },
  high: { bg: 'var(--ar-surface-muted)', color: 'var(--ar-warning)', en: 'High', ar: 'عالية' },
  urgent: { bg: 'var(--ar-danger-soft)', color: 'var(--ar-danger)', en: 'Urgent', ar: 'عاجلة' },
};

const PAGE_SIZE = 15;

export function NotificationsPage({
  tenantId,
  currentUser,
  lang,
  onUnreadCountChange,
  onNavigateFromNotification,
  onToast,
}: NotificationsPageProps) {
  const isAr = lang === 'ar';
  const isPlatformSuperAdmin = Boolean(
    currentUser.platformScope === 'platform' &&
      (currentUser.hierarchyRole === 'root_owner' || currentUser.hierarchyRole === 'owner_admin')
  );
  const canSendOwnerAnnouncements = Boolean(
    isPlatformSuperAdmin ||
      currentUser.hierarchyRole === 'business_admin' ||
      currentUser.actorRole === 'owner' ||
      currentUser.actorRole === 'owner_admin' ||
      currentUser.actorRole === 'business_admin'
  );

  const [tab, setTab] = useState<CenterTab>('inbox');

  // Inbox state
  const [filter, setFilter] = useState<NotificationFilterKey>('all');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<NotificationCounts>(EMPTY_COUNTS);
  const [items, setItems] = useState<UnifiedNotification[]>([]);
  const [loading, setLoading] = useState(false);

  // Preferences & Temporary Mute state
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [prefsSaving, setPrefsSaving] = useState(false);
  const [muteBusy, setMuteBusy] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const isMuted = isMuteActive(prefs, nowTick);
  const muteRemaining = isMuted ? formatMuteRemaining(prefs, lang, nowTick) : '';

  // Owner announcements state
  const [ownerRecipients, setOwnerRecipients] = useState<NotificationRecipientsPayload>({
    users: [],
    roles: [],
    teams: [],
  });
  const [ownerAnnouncements, setOwnerAnnouncements] = useState<NotificationAnnouncement[]>([]);
  const [ownerTargetType, setOwnerTargetType] = useState<OwnerAnnouncementTargetType>('all_users');
  const [ownerTargetIds, setOwnerTargetIds] = useState<string[]>([]);
  const [ownerTitle, setOwnerTitle] = useState('');
  const [ownerMessage, setOwnerMessage] = useState('');
  const [ownerCategory, setOwnerCategory] = useState<NotificationCategory>('updates');
  const [ownerPriority, setOwnerPriority] = useState<NotificationPriority>('normal');
  const [ownerActionPage, setOwnerActionPage] = useState('');
  const [ownerActionUrl, setOwnerActionUrl] = useState('');
  const [ownerScheduledFor, setOwnerScheduledFor] = useState('');
  const [ownerSubmitting, setOwnerSubmitting] = useState(false);

  // Platform announcements state
  const [platformTargets, setPlatformTargets] = useState<PlatformAnnouncementTargetsPayload>({
    tenants: [],
    plans: [],
    users: [],
  });
  const [platformAnnouncements, setPlatformAnnouncements] = useState<NotificationAnnouncement[]>([]);
  const [platformTargetType, setPlatformTargetType] = useState<PlatformAnnouncementTargetType>('all_tenants');
  const [platformTargetIds, setPlatformTargetIds] = useState<string[]>([]);
  const [platformTitle, setPlatformTitle] = useState('');
  const [platformMessage, setPlatformMessage] = useState('');
  const [platformCategory, setPlatformCategory] = useState<NotificationCategory>('updates');
  const [platformPriority, setPlatformPriority] = useState<NotificationPriority>('normal');
  const [platformActionPage, setPlatformActionPage] = useState('');
  const [platformActionUrl, setPlatformActionUrl] = useState('');
  const [platformScheduledFor, setPlatformScheduledFor] = useState('');
  const [platformSubmitting, setPlatformSubmitting] = useState(false);

  const loadInbox = useCallback(async () => {
    setLoading(true);
    try {
      const res = await notificationsApi.list({
        filter,
        search: appliedSearch,
        page,
        pageSize: PAGE_SIZE,
      });
      setItems(res.items);
      setTotal(res.total);
      setTotalPages(Math.max(1, res.totalPages));
      setCounts(res.counts);
      onUnreadCountChange(res.unreadCount);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load notifications.', 'err');
    } finally {
      setLoading(false);
    }
  }, [filter, appliedSearch, page, onUnreadCountChange, onToast]);

  const loadPreferences = useCallback(async () => {
    try {
      const res = await notificationsApi.getPreferences();
      setPrefs(res.preferences);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load preferences.', 'err');
    }
  }, [onToast]);

  const loadOwnerSection = useCallback(async () => {
    if (!canSendOwnerAnnouncements) return;
    try {
      const [rec, list] = await Promise.all([
        notificationsApi.getOwnerRecipients(),
        notificationsApi.listOwnerAnnouncements(),
      ]);
      setOwnerRecipients(rec);
      setOwnerAnnouncements(list.announcements);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load announcements.', 'err');
    }
  }, [canSendOwnerAnnouncements, onToast]);

  const loadPlatformSection = useCallback(async () => {
    if (!isPlatformSuperAdmin) return;
    try {
      const [targets, list] = await Promise.all([
        notificationsApi.getPlatformTargets(),
        notificationsApi.listPlatformAnnouncements(),
      ]);
      setPlatformTargets(targets);
      setPlatformAnnouncements(list.announcements);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load platform broadcasts.', 'err');
    }
  }, [isPlatformSuperAdmin, onToast]);

  useEffect(() => {
    void loadInbox();
    void loadPreferences();
  }, [tenantId, loadInbox, loadPreferences]);

  useEffect(() => {
    if (tab === 'preferences') void loadPreferences();
    if (tab === 'owner_announcements') void loadOwnerSection();
    if (tab === 'platform_announcements') void loadPlatformSection();
  }, [tab, tenantId, loadPreferences, loadOwnerSection, loadPlatformSection]);

  // Countdown tick for timed mute auto-expiry
  useEffect(() => {
    if (!prefs?.mutedUntil || prefs?.muteIndefinite) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      const untilMs = Date.parse(prefs.mutedUntil || '');
      if (Number.isFinite(untilMs) && untilMs <= now) {
        setPrefs((prev) => (prev ? { ...prev, mutedUntil: null, muteIndefinite: false } : prev));
        void loadPreferences();
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [prefs?.mutedUntil, prefs?.muteIndefinite, loadPreferences]);

  // Debounce search
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedSearch(searchInput.trim());
      setPage(1);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Realtime sync
  useEffect(() => {
    return subscribeRealtimeEvents((event) => {
      if (event.tenantId !== tenantId) return;
      if (event.type === 'notification.created' || event.type === 'notification.updated' || event.type === 'resync') {
        const payload = event.payload as
          | { userId?: string; muteChanged?: boolean; mutedUntil?: string | null; muteIndefinite?: boolean }
          | undefined;
        if (payload?.userId && payload.userId !== currentUser.id) return;
        if (payload?.muteChanged) {
          setPrefs((prev) =>
            prev
              ? {
                  ...prev,
                  mutedUntil: payload.mutedUntil ?? null,
                  muteIndefinite: Boolean(payload.muteIndefinite),
                }
              : prev
          );
          setNowTick(Date.now());
        }
        if (event.type === 'resync') {
          void loadPreferences();
        }
        void loadInbox();
      }
    });
  }, [tenantId, currentUser.id, loadInbox, loadPreferences]);

  useEffect(() => {
    return subscribeNotificationCrossTabSync((payload) => {
      if (payload.reason === 'mute_changed') {
        void loadPreferences();
      }
      void loadInbox();
    });
  }, [loadInbox, loadPreferences]);

  const handleToggleRead = async (n: UnifiedNotification) => {
    try {
      const res = await notificationsApi.setRead(n.id, !n.readAt);
      onUnreadCountChange(res.unreadCount);
      broadcastNotificationSync('toggle_read', res.unreadCount);
      await loadInbox();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'err');
    }
  };

  const handleDismiss = async (n: UnifiedNotification) => {
    try {
      const res = await notificationsApi.dismiss(n.id);
      onUnreadCountChange(res.unreadCount);
      broadcastNotificationSync('dismiss', res.unreadCount);
      await loadInbox();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Dismiss failed.', 'err');
    }
  };

  const handleMarkAllRead = async () => {
    try {
      const res = await notificationsApi.markAllRead(filter === 'all' || filter === 'unread' ? undefined : filter);
      onUnreadCountChange(res.unreadCount);
      broadcastNotificationSync('read_all', res.unreadCount);
      onToast(
        isAr
          ? `تم تحديد ${res.marked} إشعار كمقروء.`
          : `Marked ${res.marked} notification(s) as read.`
      );
      await loadInbox();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to mark all as read.', 'err');
    }
  };

  const handleSavePrefs = async () => {
    if (!prefs) return;
    setPrefsSaving(true);
    try {
      const res = await notificationsApi.savePreferences(prefs);
      setPrefs(res.preferences);
      setNowTick(Date.now());
      broadcastNotificationSync('mute_changed');
      onToast(isAr ? 'تم حفظ تفضيلات الإشعارات.' : 'Notification preferences saved.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save preferences.', 'err');
    } finally {
      setPrefsSaving(false);
    }
  };

  const handleSetMute = async (preset: NotificationMutePreset) => {
    setMuteBusy(true);
    try {
      const res = await notificationsApi.setMute(preset);
      setPrefs(res.preferences);
      setNowTick(Date.now());
      onUnreadCountChange(res.unreadCount);
      broadcastNotificationSync('mute_changed', res.unreadCount);
      if (preset === 'off') {
        onToast(isAr ? 'تم إلغاء كتم الإشعارات واستعادة التنبيهات.' : 'Notifications unmuted.');
      } else {
        const label = formatMuteRemaining(res.preferences, lang);
        onToast(
          isAr
            ? `تم كتم الإشعارات مؤقتاً (${label}).`
            : `Notifications muted (${label}).`
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update mute status.', 'err');
    } finally {
      setMuteBusy(false);
    }
  };

  const toggleTargetId = (list: string[], id: string, single: boolean): string[] => {
    if (single) return [id];
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  };

  const handleSendOwnerAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerTitle.trim() || !ownerMessage.trim()) {
      onToast(isAr ? 'العنوان والرسالة مطلوبان.' : 'Title and message are required.', 'err');
      return;
    }
    if (ownerTargetType !== 'all_users' && ownerTargetIds.length === 0) {
      onToast(isAr ? 'اختر مستلماً واحداً على الأقل.' : 'Select at least one recipient.', 'err');
      return;
    }
    setOwnerSubmitting(true);
    try {
      const res = await notificationsApi.createOwnerAnnouncement({
        title: ownerTitle.trim(),
        message: ownerMessage.trim(),
        category: ownerCategory,
        priority: ownerPriority,
        targetType: ownerTargetType,
        targetIds: ownerTargetType === 'all_users' ? [] : ownerTargetIds,
        actionPage: ownerActionPage || undefined,
        actionUrl: ownerActionUrl.trim() || undefined,
        scheduledFor: ownerScheduledFor ? new Date(ownerScheduledFor).toISOString() : undefined,
      });
      setOwnerTitle('');
      setOwnerMessage('');
      setOwnerTargetIds([]);
      setOwnerActionPage('');
      setOwnerActionUrl('');
      setOwnerScheduledFor('');
      onToast(
        res.announcement.status === 'scheduled'
          ? isAr ? 'تمت جدولة الإعلان بنجاح.' : 'Announcement scheduled.'
          : isAr
            ? `تم إرسال الإعلان إلى ${res.announcement.recipientCount} مستخدم.`
            : `Announcement sent to ${res.announcement.recipientCount} recipient(s).`
      );
      await Promise.all([loadOwnerSection(), loadInbox()]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send announcement.', 'err');
    } finally {
      setOwnerSubmitting(false);
    }
  };

  const handleCancelOwnerAnnouncement = async (id: string) => {
    try {
      await notificationsApi.cancelOwnerAnnouncement(id);
      onToast(isAr ? 'تم إلغاء الإعلان المجدول.' : 'Scheduled announcement cancelled.');
      await loadOwnerSection();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to cancel.', 'err');
    }
  };

  const handleSendPlatformAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!platformTitle.trim() || !platformMessage.trim()) {
      onToast(isAr ? 'العنوان والرسالة مطلوبان.' : 'Title and message are required.', 'err');
      return;
    }
    if (platformTargetType !== 'all_tenants' && platformTargetIds.length === 0) {
      onToast(isAr ? 'اختر شركة أو باقة أو مستخدماً واحداً على الأقل.' : 'Select at least one target.', 'err');
      return;
    }
    setPlatformSubmitting(true);
    try {
      const res = await notificationsApi.createPlatformAnnouncement({
        title: platformTitle.trim(),
        message: platformMessage.trim(),
        category: platformCategory,
        priority: platformPriority,
        targetType: platformTargetType,
        targetIds: platformTargetType === 'all_tenants' ? [] : platformTargetIds,
        actionPage: platformActionPage || undefined,
        actionUrl: platformActionUrl.trim() || undefined,
        scheduledFor: platformScheduledFor ? new Date(platformScheduledFor).toISOString() : undefined,
      });
      setPlatformTitle('');
      setPlatformMessage('');
      setPlatformTargetIds([]);
      setPlatformActionPage('');
      setPlatformActionUrl('');
      setPlatformScheduledFor('');
      onToast(
        res.announcement.status === 'scheduled'
          ? isAr ? 'تمت جدولة إعلان المنصة بنجاح.' : 'Platform broadcast scheduled.'
          : isAr
            ? `تم بث الإعلان إلى ${res.announcement.recipientCount} مستخدم.`
            : `Platform broadcast sent to ${res.announcement.recipientCount} recipient(s).`
      );
      await Promise.all([loadPlatformSection(), loadInbox()]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send broadcast.', 'err');
    } finally {
      setPlatformSubmitting(false);
    }
  };

  const handleCancelPlatformAnnouncement = async (id: string) => {
    try {
      await notificationsApi.cancelPlatformAnnouncement(id);
      onToast(isAr ? 'تم إلغاء بث المنصة المجدول.' : 'Scheduled platform broadcast cancelled.');
      await loadPlatformSection();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to cancel.', 'err');
    }
  };

  const openNotificationRecord = async (n: UnifiedNotification) => {
    if (!n.readAt) {
      try {
        const res = await notificationsApi.setRead(n.id, true);
        onUnreadCountChange(res.unreadCount);
        broadcastNotificationSync('read_click', res.unreadCount);
      } catch {
        // ignore
      }
    }
    onNavigateFromNotification(n);
  };

  const tabs: Array<{ id: CenterTab; label: string; icon: typeof Bell; visible: boolean }> = [
    { id: 'inbox', label: isAr ? 'صندوق الإشعارات' : 'Inbox', icon: Bell, visible: true },
    {
      id: 'owner_announcements',
      label: isAr ? 'إعلانات الشركة' : 'Owner Announcements',
      icon: Megaphone,
      visible: canSendOwnerAnnouncements,
    },
    {
      id: 'platform_announcements',
      label: isAr ? 'إعلانات المنصة' : 'Platform Broadcasts',
      icon: ShieldAlert,
      visible: isPlatformSuperAdmin,
    },
    {
      id: 'preferences',
      label: isAr ? 'التفضيلات' : 'Preferences',
      icon: SlidersHorizontal,
      visible: true,
    },
  ];

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold tracking-tight" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'مركز الإشعارات الموحد' : 'Unified Notification Center'}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'إدارة تنبيهات المحادثات والمبيعات والتقويم والفريق والفواتير والإعلانات في مكان واحد.'
              : 'Track conversations, sales, calendar, team, billing, automation, and announcements in one place.'}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {tab === 'inbox' && (
            <>
              <button
                type="button"
                onClick={() => void loadInbox()}
                className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>{isAr ? 'تحديث' : 'Refresh'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleMarkAllRead()}
                disabled={counts.unread === 0}
                className="ar-btn-primary px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>{isAr ? 'تحديد الكل كمقروء' : 'Mark all read'}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b pb-2.5" style={{ borderColor: 'var(--ar-border-subtle)' }}>
        {tabs
          .filter((item) => item.visible)
          .map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--ar-primary-soft)',
                        color: 'var(--ar-primary-ink)',
                        boxShadow: '2px 2px 0 var(--marka-red)',
                      }
                    : {
                        backgroundColor: 'transparent',
                        color: 'var(--ar-text-secondary)',
                      }
                }
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
                {item.id === 'inbox' && counts.unread > 0 && (
                  <span
                    className="ms-1 text-[10px] font-mono font-bold tabular-nums px-1.5 py-0.5 rounded"
                    style={{ backgroundColor: 'var(--marka-red, var(--ar-danger))', color: '#ffffff' }}
                  >
                    {counts.unread}
                  </span>
                )}
              </button>
            );
          })}
      </div>

      {/* ==================== TAB 1: INBOX ==================== */}
      {tab === 'inbox' && (
        <div className="space-y-4">
          {isMuted && (
            <div
              className="ar-card p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border"
              style={{ borderColor: 'var(--ar-warning)', backgroundColor: 'var(--ar-surface-muted)' }}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <BellOff className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-warning)' }} />
                <div className="min-w-0">
                  <div className="text-xs font-semibold" style={{ color: 'var(--ar-warning)' }}>
                    {isAr
                      ? `الإشعارات مكتومة مؤقتاً (${muteRemaining})`
                      : `Notifications are muted (${muteRemaining})`}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr
                      ? 'يتم كتم الصوت والتنبيهات المنبثقة فقط؛ جميع الإشعارات ما زالت تُحفظ هنا وتبقى أعداد غير المقروء محدّثة.'
                      : 'Sounds and popups are suppressed. All notifications continue to be saved and unread counts remain updated.'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={muteBusy}
                onClick={() => void handleSetMute('off')}
                className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-50"
              >
                {isAr ? 'إلغاء الكتم الآن' : 'Unmute now'}
              </button>
            </div>
          )}

          {/* Filter Chips & Search */}
          <div className="ar-card p-3.5 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1.5">
                {FILTER_DEFS.map((f) => {
                  const active = filter === f.key;
                  const count = counts[f.key] ?? 0;
                  return (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => {
                        setFilter(f.key);
                        setPage(1);
                      }}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-medium border flex items-center gap-1.5 cursor-pointer transition-colors"
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--ar-primary-soft)',
                              borderColor: 'var(--ar-primary)',
                              color: 'var(--ar-primary-ink)',
                            }
                          : {
                              backgroundColor: 'var(--ar-surface)',
                              borderColor: 'var(--ar-border-subtle)',
                              color: 'var(--ar-text-secondary)',
                            }
                      }
                    >
                      <span>{isAr ? f.ar : f.en}</span>
                      <span className="text-[10px] font-mono tabular-nums opacity-75">{count}</span>
                    </button>
                  );
                })}
              </div>

              <div className="relative w-full md:w-64 shrink-0">
                <Search
                  className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
                  style={{ color: 'var(--ar-text-muted)' }}
                />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={isAr ? 'ابحث في الإشعارات...' : 'Search notifications...'}
                  className="ar-input w-full ps-8 pe-8 py-2 rounded-lg text-xs"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => setSearchInput('')}
                    className="absolute top-1/2 -translate-y-1/2 end-2.5 p-0.5 cursor-pointer"
                    style={{ color: 'var(--ar-text-muted)' }}
                    aria-label="Clear search"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* List */}
          <div className="ar-card overflow-hidden">
            {loading && items.length === 0 ? (
              <div className="py-16 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'جاري تحميل الإشعارات...' : 'Loading notifications...'}
              </div>
            ) : items.length === 0 ? (
              <div className="py-16 px-4 text-center space-y-2">
                <Bell className="w-8 h-8 mx-auto opacity-35" style={{ color: 'var(--ar-text-muted)' }} />
                <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'لا توجد إشعارات مطابقة' : 'No notifications found'}
                </div>
                <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                  {appliedSearch
                    ? isAr
                      ? 'جرّب تعديل كلمة البحث أو اختيار فلتر آخر.'
                      : 'Try adjusting your search or switching filters.'
                    : isAr
                      ? 'كل شيء محدّث حالياً.'
                      : 'You are completely caught up.'}
                </div>
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {items.map((n) => {
                  const vis = getCategoryVisual(n.category);
                  const Icon = vis.icon;
                  const isUnread = !n.readAt;
                  const pStyle = PRIORITY_STYLES[n.priority] || PRIORITY_STYLES.normal;
                  return (
                    <div
                      key={n.id}
                      onClick={() => void openNotificationRecord(n)}
                      className="p-4 flex items-start gap-3 cursor-pointer transition-colors hover:opacity-95"
                      style={{
                        backgroundColor: isUnread ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                      }}
                    >
                      <div
                        className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5 border"
                        style={{
                          backgroundColor: vis.bg,
                          borderColor: 'var(--ar-border-subtle)',
                          color: vis.color,
                        }}
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {isUnread && (
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: 'var(--marka-red, var(--ar-primary))' }}
                              />
                            )}
                            <span
                              className={`text-sm leading-snug truncate ${isUnread ? 'font-bold' : 'font-semibold'}`}
                              style={{ color: 'var(--ar-text)' }}
                            >
                              {n.title}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono tabular-nums shrink-0" style={{ color: 'var(--ar-text-muted)' }}>
                            {formatRelativeNotificationTime(n.createdAt, lang)}
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                          {n.message}
                        </p>
                        <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
                            <span
                              className="px-2 py-0.5 rounded uppercase"
                              style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
                            >
                              {n.sourceModule}
                            </span>
                            <span
                              className="px-2 py-0.5 rounded"
                              style={{ backgroundColor: pStyle.bg, color: pStyle.color }}
                            >
                              {isAr ? pStyle.ar : pStyle.en}
                            </span>
                            {n.important && (
                              <span
                                className="px-2 py-0.5 rounded"
                                style={{ backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}
                              >
                                {isAr ? 'مهم' : 'Important'}
                              </span>
                            )}
                            {n.isAnnouncement && (
                              <span
                                className="px-2 py-0.5 rounded"
                                style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-primary-ink)' }}
                              >
                                {n.announcementScope === 'platform'
                                  ? isAr ? 'إعلان المنصة' : 'Platform Broadcast'
                                  : isAr ? 'إعلان الإدارة' : 'Owner Announcement'}
                              </span>
                            )}
                            {n.actorName && (
                              <span style={{ color: 'var(--ar-text-muted)' }}>· {n.actorName}</span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            {(n.actionPage || n.actionUrl) && (
                              <span
                                className="text-[11px] font-medium flex items-center gap-1 me-1"
                                style={{ color: 'var(--ar-primary-ink)' }}
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>{isAr ? 'فتح السجل' : 'Open'}</span>
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleToggleRead(n);
                              }}
                              className="ar-btn-secondary px-2 py-1 rounded text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                              <span>
                                {isUnread
                                  ? isAr ? 'كمقروء' : 'Read'
                                  : isAr ? 'غير مقروء' : 'Unread'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDismiss(n);
                              }}
                              className="ar-btn-secondary px-2 py-1 rounded text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                              style={{ color: 'var(--ar-danger)' }}
                              title={isAr ? 'إخفاء' : 'Dismiss'}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Pagination */}
            {totalPages > 1 && (
              <div
                className="px-4 py-3 border-t flex items-center justify-between gap-2 text-xs"
                style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
              >
                <span style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? `الصفحة ${page} من ${totalPages} (${total} إشعار)`
                    : `Page ${page} of ${totalPages} (${total} total)`}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="ar-btn-secondary px-2.5 py-1.5 rounded-md flex items-center gap-1 cursor-pointer disabled:opacity-40"
                  >
                    {isAr ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
                    <span>{isAr ? 'السابق' : 'Prev'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="ar-btn-secondary px-2.5 py-1.5 rounded-md flex items-center gap-1 cursor-pointer disabled:opacity-40"
                  >
                    <span>{isAr ? 'التالي' : 'Next'}</span>
                    {isAr ? <ChevronLeft className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 2: OWNER ANNOUNCEMENTS ==================== */}
      {tab === 'owner_announcements' && canSendOwnerAnnouncements && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form onSubmit={handleSendOwnerAnnouncement} className="lg:col-span-7 ar-card p-5 space-y-4">
            <div>
              <h3 className="font-display text-base font-bold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'إرسال إعلان داخل الشركة' : 'Send Tenant Announcement'}
              </h3>
              <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'يمكنك مخاطبة موظف معين أو مجموعة موظفين أو فريق أو دور وظيفي أو كل أعضاء الشركة النشطين.'
                  : 'Target a specific user, multiple users, a team, a role, or all active users inside this workspace.'}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'نوع المستلمين' : 'Target Audience'}
                </label>
                <select
                  value={ownerTargetType}
                  onChange={(e) => {
                    setOwnerTargetType(e.target.value as OwnerAnnouncementTargetType);
                    setOwnerTargetIds([]);
                  }}
                  className="ar-input w-full px-3 py-2 rounded-lg text-xs"
                >
                  <option value="all_users">{isAr ? 'جميع المستخدمين النشطين' : 'All active users'}</option>
                  <option value="user">{isAr ? 'مستخدم واحد' : 'Single user'}</option>
                  <option value="users">{isAr ? 'عدة مستخدمين' : 'Multiple users'}</option>
                  <option value="role">{isAr ? 'حسب الدور (Role)' : 'By role'}</option>
                  <option value="team">{isAr ? 'حسب الفريق / المسمى' : 'By team / department'}</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'جدولة الإرسال (اختياري)' : 'Schedule Delivery (optional)'}
                </label>
                <input
                  type="datetime-local"
                  value={ownerScheduledFor}
                  onChange={(e) => setOwnerScheduledFor(e.target.value)}
                  className="ar-input w-full px-3 py-2 rounded-lg text-xs"
                />
              </div>
            </div>

            {/* Dynamic target selector */}
            {ownerTargetType !== 'all_users' && (
              <div className="p-3 rounded-lg border space-y-2" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}>
                <div className="text-[11px] font-semibold" style={{ color: 'var(--ar-text-secondary)' }}>
                  {ownerTargetType === 'user'
                    ? isAr ? 'اختر مستخدماً:' : 'Select user:'
                    : ownerTargetType === 'users'
                      ? isAr ? 'اختر المستخدمين:' : 'Select users:'
                      : ownerTargetType === 'role'
                        ? isAr ? 'اختر الأدوار:' : 'Select roles:'
                        : isAr ? 'اختر الفرق:' : 'Select teams:'}
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
                  {(ownerTargetType === 'user' || ownerTargetType === 'users') &&
                    ownerRecipients.users.map((u) => {
                      const selected = ownerTargetIds.includes(u.id);
                      return (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() =>
                            setOwnerTargetIds((prev) => toggleTargetId(prev, u.id, ownerTargetType === 'user'))
                          }
                          className="px-2.5 py-1 rounded-md text-xs border cursor-pointer"
                          style={
                            selected
                              ? {
                                  backgroundColor: 'var(--ar-primary-soft)',
                                  borderColor: 'var(--ar-primary)',
                                  color: 'var(--ar-primary-ink)',
                                }
                              : {
                                  backgroundColor: 'var(--ar-surface)',
                                  borderColor: 'var(--ar-border-subtle)',
                                  color: 'var(--ar-text-secondary)',
                                }
                          }
                        >
                          {u.name}
                        </button>
                      );
                    })}
                  {ownerTargetType === 'role' &&
                    ownerRecipients.roles.map((r) => {
                      const selected = ownerTargetIds.includes(r);
                      return (
                        <button
                          key={r}
                          type="button"
                          onClick={() => setOwnerTargetIds((prev) => toggleTargetId(prev, r, false))}
                          className="px-2.5 py-1 rounded-md text-xs border cursor-pointer"
                          style={
                            selected
                              ? {
                                  backgroundColor: 'var(--ar-primary-soft)',
                                  borderColor: 'var(--ar-primary)',
                                  color: 'var(--ar-primary-ink)',
                                }
                              : {
                                  backgroundColor: 'var(--ar-surface)',
                                  borderColor: 'var(--ar-border-subtle)',
                                  color: 'var(--ar-text-secondary)',
                                }
                          }
                        >
                          {r}
                        </button>
                      );
                    })}
                  {ownerTargetType === 'team' &&
                    ownerRecipients.teams.map((tm) => {
                      const selected = ownerTargetIds.includes(tm);
                      return (
                        <button
                          key={tm}
                          type="button"
                          onClick={() => setOwnerTargetIds((prev) => toggleTargetId(prev, tm, false))}
                          className="px-2.5 py-1 rounded-md text-xs border cursor-pointer"
                          style={
                            selected
                              ? {
                                  backgroundColor: 'var(--ar-primary-soft)',
                                  borderColor: 'var(--ar-primary)',
                                  color: 'var(--ar-primary-ink)',
                                }
                              : {
                                  backgroundColor: 'var(--ar-surface)',
                                  borderColor: 'var(--ar-border-subtle)',
                                  color: 'var(--ar-text-secondary)',
                                }
                          }
                        >
                          {tm}
                        </button>
                      );
                    })}
                </div>
              </div>
            )}

            <div>
              <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'العنوان' : 'Title'}
              </label>
              <input
                type="text"
                value={ownerTitle}
                onChange={(e) => setOwnerTitle(e.target.value)}
                maxLength={180}
                placeholder={isAr ? 'مثال: اجتماع الفريق الأسبوعي' : 'e.g., Weekly Team Sync Reminder'}
                className="ar-input w-full px-3 py-2 rounded-lg text-xs"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'نص الرسالة' : 'Message'}
              </label>
              <textarea
                value={ownerMessage}
                onChange={(e) => setOwnerMessage(e.target.value)}
                rows={4}
                maxLength={1000}
                placeholder={isAr ? 'اكتب تفاصيل الإعلان هنا...' : 'Write announcement details...'}
                className="ar-input w-full px-3 py-2 rounded-lg text-xs resize-y"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'التصنيف' : 'Category'}
                </label>
                <select
                  value={ownerCategory}
                  onChange={(e) => setOwnerCategory(e.target.value as NotificationCategory)}
                  className="ar-input w-full px-3 py-2 rounded-lg text-xs"
                >
                  {CATEGORY_DEFS.map((c) => (
                    <option key={c.key} value={c.key}>
                      {isAr ? c.ar : c.en}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'الأولوية' : 'Priority'}
                </label>
                <select
                  value={ownerPriority}
                  onChange={(e) => setOwnerPriority(e.target.value as NotificationPriority)}
                  className="ar-input w-full px-3 py-2 rounded-lg text-xs"
                >
                  <option value="low">{isAr ? 'منخفضة' : 'Low'}</option>
                  <option value="normal">{isAr ? 'عادية' : 'Normal'}</option>
                  <option value="high">{isAr ? 'عالية' : 'High'}</option>
                  <option value="urgent">{isAr ? 'عاجلة' : 'Urgent'}</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'صفحة الإجراء (اختياري)' : 'Action Page (optional)'}
                </label>
                <select
                  value={ownerActionPage}
                  onChange={(e) => setOwnerActionPage(e.target.value)}
                  className="ar-input w-full px-3 py-2 rounded-lg text-xs"
                >
                  {ACTION_PAGE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {isAr ? opt.ar : opt.en}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'رابط خارجي أو داخلي (اختياري)' : 'Action URL (optional)'}
              </label>
              <input
                type="text"
                value={ownerActionUrl}
                onChange={(e) => setOwnerActionUrl(e.target.value)}
                placeholder="https://..."
                dir="ltr"
                className="ar-input w-full px-3 py-2 rounded-lg text-xs"
              />
            </div>

            <button
              type="submit"
              disabled={ownerSubmitting}
              className="ar-btn-primary px-4 py-2.5 rounded-lg text-xs font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {ownerScheduledFor ? <Clock className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
              <span>
                {ownerSubmitting
                  ? isAr ? 'جاري التنفيذ...' : 'Sending...'
                  : ownerScheduledFor
                    ? isAr ? 'جدولة الإعلان' : 'Schedule Announcement'
                    : isAr ? 'إرسال الآن' : 'Send Now'}
              </span>
            </button>
          </form>

          {/* Owner Announcements History */}
          <div className="lg:col-span-5 ar-card p-5 space-y-3">
            <h3 className="font-display text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'سجل الإعلانات المرسلة والمجدولة' : 'Recent Tenant Announcements'}
            </h3>
            {ownerAnnouncements.length === 0 ? (
              <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'لم يتم إرسال أي إعلانات بعد.' : 'No announcements sent yet.'}
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[520px] overflow-y-auto">
                {ownerAnnouncements.map((a) => (
                  <div
                    key={a.id}
                    className="p-3 rounded-lg border space-y-1.5"
                    style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                        {a.title}
                      </span>
                      <span
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded uppercase shrink-0"
                        style={{
                          backgroundColor:
                            a.status === 'sent'
                              ? 'var(--ar-primary-soft)'
                              : a.status === 'scheduled'
                                ? 'var(--ar-surface)'
                                : 'var(--ar-danger-soft)',
                          color:
                            a.status === 'cancelled'
                              ? 'var(--ar-danger)'
                              : a.status === 'scheduled'
                                ? 'var(--ar-warning)'
                                : 'var(--ar-primary-ink)',
                        }}
                      >
                        {a.status}
                      </span>
                    </div>
                    <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                      {a.message}
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                      <span>
                        {a.targetType} · {a.recipientCount} {isAr ? 'مستلم' : 'recipients'}
                      </span>
                      <span>
                        {a.status === 'scheduled' && a.scheduledFor
                          ? new Date(a.scheduledFor).toLocaleString(isAr ? 'ar-EG' : 'en-US')
                          : formatRelativeNotificationTime(a.sentAt || a.createdAt, lang)}
                      </span>
                    </div>
                    {a.status === 'scheduled' && (
                      <button
                        type="button"
                        onClick={() => void handleCancelOwnerAnnouncement(a.id)}
                        className="text-[11px] font-semibold cursor-pointer hover:underline"
                        style={{ color: 'var(--ar-danger)' }}
                      >
                        {isAr ? 'إلغاء الجدولة' : 'Cancel scheduled'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 3: PLATFORM SUPER-ADMIN BROADCASTS ==================== */}
      {tab === 'platform_announcements' && isPlatformSuperAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form onSubmit={handleSendPlatformAnnouncement} className="lg:col-span-7 ar-card p-5 space-y-4">
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--ar-danger)' }} />
              <div>
                <h3 className="font-display text-base font-bold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'بث إعلان عام من إدارة المنصة (Super Admin)' : 'Platform-Wide Broadcast (Super Admin Only)'}
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'مخصص للتحديثات، المزايا الجديدة، الصيانة، أو تنبيهات الأمان عبر جميع الشركات أو باقات محددة.'
                    : 'Broadcast updates, new features, maintenance windows, or security notices across all tenants, selected tenants, users, or subscription plans.'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'نطاق الاستهداف' : 'Broadcast Target'}
                </label>
                <select
                  value={platformTargetType}
                  onChange={(e) => {
                    setPlatformTargetType(e.target.value as PlatformAnnouncementTargetType);
                    setPlatformTargetIds([]);
                  }}
                  className="ar-input w-full px-3 py-2 rounded-lg text-xs"
                >
                  <option value="all_tenants">{isAr ? 'جميع الشركات والمستخدمين' : 'All tenants & users'}</option>
                  <option value="tenants">{isAr ? 'شركات محددة' : 'Selected tenants'}</option>
                  <option value="plans">{isAr ? 'حسب باقة الاشتراك' : 'By subscription plan'}</option>
                  <option value="users">{isAr ? 'مستخدمون محددون' : 'Selected users'}</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'جدولة البث (اختياري)' : 'Schedule Broadcast (optional)'}
                </label>
                <input
                  type="datetime-local"
                  value={platformScheduledFor}
                  onChange={(e) => setPlatformScheduledFor(e.target.value)}
                  className="ar-input w-full px-3 py-2 rounded-lg text-xs"
                />
              </div>
            </div>

            {platformTargetType !== 'all_tenants' && (
              <div className="p-3 rounded-lg border space-y-2" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}>
                <div className="flex flex-wrap gap-1.5 max-h-44 overflow-y-auto">
                  {platformTargetType === 'tenants' &&
                    platformTargets.tenants.map((t) => {
                      const selected = platformTargetIds.includes(t.id);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setPlatformTargetIds((prev) => toggleTargetId(prev, t.id, false))}
                          className="px-2.5 py-1 rounded-md text-xs border cursor-pointer"
                          style={
                            selected
                              ? {
                                  backgroundColor: 'var(--ar-primary-soft)',
                                  borderColor: 'var(--ar-primary)',
                                  color: 'var(--ar-primary-ink)',
                                }
                              : {
                                  backgroundColor: 'var(--ar-surface)',
                                  borderColor: 'var(--ar-border-subtle)',
                                  color: 'var(--ar-text-secondary)',
                                }
                          }
                        >
                          {t.name} ({t.plan})
                        </button>
                      );
                    })}
                  {platformTargetType === 'plans' &&
                    platformTargets.plans.map((p) => {
                      const selected = platformTargetIds.includes(p);
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() => setPlatformTargetIds((prev) => toggleTargetId(prev, p, false))}
                          className="px-2.5 py-1 rounded-md text-xs border cursor-pointer uppercase"
                          style={
                            selected
                              ? {
                                  backgroundColor: 'var(--ar-primary-soft)',
                                  borderColor: 'var(--ar-primary)',
                                  color: 'var(--ar-primary-ink)',
                                }
                              : {
                                  backgroundColor: 'var(--ar-surface)',
                                  borderColor: 'var(--ar-border-subtle)',
                                  color: 'var(--ar-text-secondary)',
                                }
                          }
                        >
                          {p}
                        </button>
                      );
                    })}
                  {platformTargetType === 'users' &&
                    platformTargets.users.map((u) => {
                      const selected = platformTargetIds.includes(u.id);
                      return (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => setPlatformTargetIds((prev) => toggleTargetId(prev, u.id, false))}
                          className="px-2.5 py-1 rounded-md text-xs border cursor-pointer"
                          style={
                            selected
                              ? {
                                  backgroundColor: 'var(--ar-primary-soft)',
                                  borderColor: 'var(--ar-primary)',
                                  color: 'var(--ar-primary-ink)',
                                }
                              : {
                                  backgroundColor: 'var(--ar-surface)',
                                  borderColor: 'var(--ar-border-subtle)',
                                  color: 'var(--ar-text-secondary)',
                                }
                          }
                        >
                          {u.name} · {u.email}
                        </button>
                      );
                    })}
                </div>
              </div>
            )}

            <div>
              <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'عنوان الإعلان' : 'Title'}
              </label>
              <input
                type="text"
                value={platformTitle}
                onChange={(e) => setPlatformTitle(e.target.value)}
                maxLength={180}
                placeholder={isAr ? 'مثال: تحديث جديد أو صيانة مجدولة' : 'e.g., Scheduled Maintenance Window'}
                className="ar-input w-full px-3 py-2 rounded-lg text-xs"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'الرسالة' : 'Message'}
              </label>
              <textarea
                value={platformMessage}
                onChange={(e) => setPlatformMessage(e.target.value)}
                rows={4}
                maxLength={1000}
                placeholder={isAr ? 'اكتب محتوى إعلان المنصة...' : 'Write platform broadcast details...'}
                className="ar-input w-full px-3 py-2 rounded-lg text-xs resize-y"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'التصنيف' : 'Category'}
                </label>
                <select
                  value={platformCategory}
                  onChange={(e) => setPlatformCategory(e.target.value as NotificationCategory)}
                  className="ar-input w-full px-3 py-2 rounded-lg text-xs"
                >
                  {CATEGORY_DEFS.map((c) => (
                    <option key={c.key} value={c.key}>
                      {isAr ? c.ar : c.en}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'الأولوية' : 'Priority'}
                </label>
                <select
                  value={platformPriority}
                  onChange={(e) => setPlatformPriority(e.target.value as NotificationPriority)}
                  className="ar-input w-full px-3 py-2 rounded-lg text-xs"
                >
                  <option value="low">{isAr ? 'منخفضة' : 'Low'}</option>
                  <option value="normal">{isAr ? 'عادية' : 'Normal'}</option>
                  <option value="high">{isAr ? 'عالية' : 'High'}</option>
                  <option value="urgent">{isAr ? 'عاجلة' : 'Urgent'}</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'صفحة الإجراء (اختياري)' : 'Action Page (optional)'}
                </label>
                <select
                  value={platformActionPage}
                  onChange={(e) => setPlatformActionPage(e.target.value)}
                  className="ar-input w-full px-3 py-2 rounded-lg text-xs"
                >
                  {ACTION_PAGE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {isAr ? opt.ar : opt.en}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'رابط خارجي (اختياري)' : 'Action URL (optional)'}
              </label>
              <input
                type="text"
                value={platformActionUrl}
                onChange={(e) => setPlatformActionUrl(e.target.value)}
                placeholder="https://..."
                dir="ltr"
                className="ar-input w-full px-3 py-2 rounded-lg text-xs"
              />
            </div>

            <button
              type="submit"
              disabled={platformSubmitting}
              className="ar-btn-primary px-4 py-2.5 rounded-lg text-xs font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {platformScheduledFor ? <Clock className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
              <span>
                {platformSubmitting
                  ? isAr ? 'جاري البث...' : 'Broadcasting...'
                  : platformScheduledFor
                    ? isAr ? 'جدولة بث المنصة' : 'Schedule Broadcast'
                    : isAr ? 'بث الإعلان الآن' : 'Broadcast Now'}
              </span>
            </button>
          </form>

          {/* Platform history */}
          <div className="lg:col-span-5 ar-card p-5 space-y-3">
            <h3 className="font-display text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'سجل إعلانات المنصة' : 'Platform Broadcast History'}
            </h3>
            {platformAnnouncements.length === 0 ? (
              <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'لا توجد إعلانات منصة بعد.' : 'No platform broadcasts yet.'}
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[520px] overflow-y-auto">
                {platformAnnouncements.map((a) => (
                  <div
                    key={a.id}
                    className="p-3 rounded-lg border space-y-1.5"
                    style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                        {a.title}
                      </span>
                      <span
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded uppercase shrink-0"
                        style={{
                          backgroundColor:
                            a.status === 'sent'
                              ? 'var(--ar-primary-soft)'
                              : a.status === 'scheduled'
                                ? 'var(--ar-surface)'
                                : 'var(--ar-danger-soft)',
                          color:
                            a.status === 'cancelled'
                              ? 'var(--ar-danger)'
                              : a.status === 'scheduled'
                                ? 'var(--ar-warning)'
                                : 'var(--ar-primary-ink)',
                        }}
                      >
                        {a.status}
                      </span>
                    </div>
                    <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                      {a.message}
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                      <span>
                        {a.targetType} · {a.recipientCount} {isAr ? 'مستلم' : 'recipients'}
                      </span>
                      <span>
                        {a.status === 'scheduled' && a.scheduledFor
                          ? new Date(a.scheduledFor).toLocaleString(isAr ? 'ar-EG' : 'en-US')
                          : formatRelativeNotificationTime(a.sentAt || a.createdAt, lang)}
                      </span>
                    </div>
                    {a.status === 'scheduled' && (
                      <button
                        type="button"
                        onClick={() => void handleCancelPlatformAnnouncement(a.id)}
                        className="text-[11px] font-semibold cursor-pointer hover:underline"
                        style={{ color: 'var(--ar-danger)' }}
                      >
                        {isAr ? 'إلغاء الجدولة' : 'Cancel scheduled'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 4: PREFERENCES ==================== */}
      {tab === 'preferences' && (
        <div className="ar-card p-5 space-y-5 max-w-3xl">
          <div>
            <h3 className="font-display text-base font-bold" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'تفضيلات الإشعارات وساعات الهدوء' : 'Notification Preferences & Quiet Hours'}
            </h3>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'تحكم في طريقة وصول التنبيهات داخل التطبيق وعبر البريد الإلكتروني والصوت. إشعارات البريد تستخدم مزوّد البريد المربوط في الخادم إن وجد.'
                : 'Control in-app, email, and sound alerts per category. Email delivery uses the server-configured email provider.'}
            </p>
          </div>

          {!prefs ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'جاري تحميل التفضيلات...' : 'Loading preferences...'}
            </div>
          ) : (
            <>
              {/* Temporary Mute (Do Not Disturb) — separate from Quiet Hours */}
              <div
                className="p-4 rounded-lg border space-y-3"
                style={{
                  borderColor: isMuted ? 'var(--ar-warning)' : 'var(--ar-border-subtle)',
                  backgroundColor: 'var(--ar-surface-muted)',
                }}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-start gap-2.5">
                    <BellOff
                      className="w-4 h-4 shrink-0 mt-0.5"
                      style={{ color: isMuted ? 'var(--ar-warning)' : 'var(--ar-text-muted)' }}
                    />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold" style={{ color: 'var(--ar-text)' }}>
                          {isAr ? 'كتم الإشعارات المؤقت (عدم الإزعاج)' : 'Mute Notifications (Do Not Disturb)'}
                        </span>
                        <span
                          className="text-[10px] font-semibold px-2 py-0.5 rounded"
                          style={
                            isMuted
                              ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-warning)' }
                              : { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }
                          }
                        >
                          {isMuted
                            ? isAr
                              ? `مفعّل · ${muteRemaining}`
                              : `Active · ${muteRemaining}`
                            : isAr
                              ? 'غير مفعّل'
                              : 'Inactive'}
                        </span>
                      </div>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                        {isAr
                          ? 'يُحفظ هذا الإعداد على الخادم ويُطبَّق على جميع أجهزتك وجلساتك. تُحفظ كل الإشعارات وتبقى أعداد غير المقروء محدّثة، وتُستثنى تنبيهات الأمان والحساب الحرجة.'
                          : 'Synced across all your devices and browser sessions. All notifications stay saved with live unread counts; critical security and account notices remain preserved. Separate from Quiet Hours.'}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      { preset: '1h', en: 'Mute for 1 hour', ar: 'كتم لمدة ساعة' },
                      { preset: '8h', en: 'Mute for 8 hours', ar: 'كتم لمدة 8 ساعات' },
                      { preset: '20h', en: 'Mute for 20 hours', ar: 'كتم لمدة 20 ساعة' },
                      { preset: 'indefinite', en: 'Mute until manually re-enabled', ar: 'كتم حتى إعادة التفعيل يدوياً' },
                    ] as const
                  ).map((opt) => {
                    const activeIndefinite = opt.preset === 'indefinite' && Boolean(prefs.muteIndefinite);
                    return (
                      <button
                        key={opt.preset}
                        type="button"
                        disabled={muteBusy}
                        onClick={() => void handleSetMute(opt.preset)}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors disabled:opacity-50"
                        style={
                          activeIndefinite
                            ? {
                                borderColor: 'var(--ar-warning)',
                                backgroundColor: 'var(--ar-surface)',
                                color: 'var(--ar-warning)',
                              }
                            : {
                                borderColor: 'var(--ar-border)',
                                backgroundColor: 'var(--ar-surface)',
                                color: 'var(--ar-text)',
                              }
                        }
                      >
                        {isAr ? opt.ar : opt.en}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    disabled={muteBusy || !isMuted}
                    onClick={() => void handleSetMute('off')}
                    className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-40"
                  >
                    {isAr ? 'إلغاء الكتم الآن' : 'Unmute now'}
                  </button>
                </div>

                {isMuted && !prefs.muteIndefinite && prefs.mutedUntil && (
                  <div className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr
                      ? `تُستعاد الإشعارات تلقائياً في: ${new Date(prefs.mutedUntil).toLocaleString('ar-EG')}`
                      : `Automatically restores at: ${new Date(prefs.mutedUntil).toLocaleString('en-US')}`}
                  </div>
                )}
              </div>

              {/* Global toggles */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label
                  className="p-3 rounded-lg border flex items-center justify-between gap-2 cursor-pointer"
                  style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
                >
                  <span className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'داخل التطبيق' : 'In-App Alerts'}
                  </span>
                  <input
                    type="checkbox"
                    checked={prefs.inAppEnabled}
                    onChange={(e) => setPrefs({ ...prefs, inAppEnabled: e.target.checked })}
                    className="w-4 h-4 accent-[var(--ar-primary)]"
                  />
                </label>

                <label
                  className="p-3 rounded-lg border flex items-center justify-between gap-2 cursor-pointer"
                  style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
                >
                  <span className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'البريد الإلكتروني' : 'Email Alerts'}
                  </span>
                  <input
                    type="checkbox"
                    checked={prefs.emailEnabled}
                    onChange={(e) => setPrefs({ ...prefs, emailEnabled: e.target.checked })}
                    className="w-4 h-4 accent-[var(--ar-primary)]"
                  />
                </label>

                <label
                  className="p-3 rounded-lg border flex items-center justify-between gap-2 cursor-pointer"
                  style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
                >
                  <span className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'صوت التنبيه' : 'Notification Sound'}
                  </span>
                  <input
                    type="checkbox"
                    checked={prefs.soundEnabled}
                    onChange={(e) => setPrefs({ ...prefs, soundEnabled: e.target.checked })}
                    className="w-4 h-4 accent-[var(--ar-primary)]"
                  />
                </label>
              </div>

              {/* Per-category matrix */}
              <div className="border rounded-lg overflow-hidden" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                <div
                  className="grid grid-cols-12 px-4 py-2.5 text-[11px] font-semibold uppercase"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}
                >
                  <div className="col-span-8">{isAr ? 'التصنيف' : 'Category'}</div>
                  <div className="col-span-2 text-center">{isAr ? 'تطبيق' : 'In-App'}</div>
                  <div className="col-span-2 text-center">{isAr ? 'بريد' : 'Email'}</div>
                </div>
                <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  {CATEGORY_DEFS.map((c) => {
                    const catPref = prefs.categories[c.key] || { inApp: true, email: false };
                    return (
                      <div key={c.key} className="grid grid-cols-12 items-center px-4 py-3 gap-2">
                        <div className="col-span-8 min-w-0">
                          <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                            {isAr ? c.ar : c.en}
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                            {isAr ? c.descAr : c.descEn}
                          </div>
                        </div>
                        <div className="col-span-2 flex justify-center">
                          <input
                            type="checkbox"
                            disabled={!prefs.inAppEnabled}
                            checked={catPref.inApp}
                            onChange={(e) =>
                              setPrefs({
                                ...prefs,
                                categories: {
                                  ...prefs.categories,
                                  [c.key]: { ...catPref, inApp: e.target.checked },
                                },
                              })
                            }
                            className="w-4 h-4 accent-[var(--ar-primary)] disabled:opacity-40"
                          />
                        </div>
                        <div className="col-span-2 flex justify-center">
                          <input
                            type="checkbox"
                            disabled={!prefs.emailEnabled}
                            checked={catPref.email}
                            onChange={(e) =>
                              setPrefs({
                                ...prefs,
                                categories: {
                                  ...prefs.categories,
                                  [c.key]: { ...catPref, email: e.target.checked },
                                },
                              })
                            }
                            className="w-4 h-4 accent-[var(--ar-primary)] disabled:opacity-40"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Quiet hours */}
              <div
                className="p-4 rounded-lg border space-y-3"
                style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
              >
                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'ساعات الهدوء (Quiet Hours)' : 'Quiet Hours'}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr
                        ? 'إيقاف رسائل البريد غير العاجلة أثناء أوقات الراحة (تُحفظ الإشعارات داخل الصندوق).'
                        : 'Suppress non-urgent email alerts during quiet hours. Urgent alerts and in-app records still appear.'}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={prefs.quietHoursEnabled}
                    onChange={(e) => setPrefs({ ...prefs, quietHoursEnabled: e.target.checked })}
                    className="w-4 h-4 accent-[var(--ar-primary)]"
                  />
                </label>

                {prefs.quietHoursEnabled && (
                  <div className="grid grid-cols-2 gap-3 max-w-xs">
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                        {isAr ? 'من' : 'Start'}
                      </label>
                      <input
                        type="time"
                        value={prefs.quietHoursStart}
                        onChange={(e) => setPrefs({ ...prefs, quietHoursStart: e.target.value })}
                        className="ar-input w-full px-2.5 py-1.5 rounded-lg text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                        {isAr ? 'إلى' : 'End'}
                      </label>
                      <input
                        type="time"
                        value={prefs.quietHoursEnd}
                        onChange={(e) => setPrefs({ ...prefs, quietHoursEnd: e.target.value })}
                        className="ar-input w-full px-2.5 py-1.5 rounded-lg text-xs"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div>
                <button
                  type="button"
                  disabled={prefsSaving}
                  onClick={() => void handleSavePrefs()}
                  className="ar-btn-primary px-5 py-2.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {prefsSaving
                    ? isAr ? 'جاري الحفظ...' : 'Saving...'
                    : isAr ? 'حفظ التفضيلات' : 'Save Preferences'}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export type NotificationNavTarget = PageKey;
