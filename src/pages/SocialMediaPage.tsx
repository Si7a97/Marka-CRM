import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileEdit,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  Trash2,
  Video,
  X,
  XCircle,
} from 'lucide-react';
import type {
  SocialAccountPublic,
  SocialContentItemRecord,
  SocialPlatform,
  SocialPublishedPostRecord,
} from '../types.ts';
import type { Lang, PageKey } from '../lib/i18n.ts';
import {
  socialApi,
  type ExtendedSocialOverview,
  type SocialInsightItem,
  type SocialPostItem,
} from '../lib/socialApi.ts';
import { PlatformIcon } from '../components/PlatformBadge.tsx';
import { SocialPostComposer } from '../components/SocialPostComposer.tsx';
import { SocialContentCalendar } from '../components/social/SocialContentCalendar.tsx';

interface SocialMediaPageProps {
  tenantId: string;
  lang: Lang;
  onNavigate: (page: PageKey) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

type WorkspaceTab = 'overview' | 'posts' | 'calendar' | 'drafts' | 'scheduled' | 'history' | 'compose';
type PlatformFilter = 'all' | SocialPlatform;

const PLATFORM_ACCENT: Record<SocialPlatform, string> = {
  facebook: '#1877F2',
  instagram: '#E1306C',
  tiktok: '#111111',
  youtube: '#FF0000',
};

const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  youtube: 'YouTube',
};

function formatDate(iso: string | undefined, isAr: boolean, tz?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return d.toLocaleString(isAr ? 'ar-EG' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(tz ? { timeZone: tz } : {}),
    });
  } catch {
    return d.toLocaleString(isAr ? 'ar-EG' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' });
  }
}

function getAccountTypeLabel(acc: SocialAccountPublic, isAr: boolean): string {
  if (acc.accountType === 'instagram_login') {
    return isAr ? 'Instagram Login (مستقل)' : 'Instagram Login';
  }
  if (acc.accountType === 'instagram_business') {
    return isAr ? 'Instagram (عبر Facebook)' : 'Instagram (via Facebook)';
  }
  if (acc.accountType === 'facebook_page') {
    return isAr ? 'صفحة Facebook' : 'Facebook Page';
  }
  if (acc.accountType === 'youtube_channel' || acc.platform === 'youtube') {
    return isAr ? 'قناة YouTube' : 'YouTube Channel';
  }
  return 'TikTok';
}

export function SocialMediaPage({ tenantId, lang, onNavigate, onToast }: SocialMediaPageProps) {
  const isAr = lang === 'ar';

  const [tab, setTab] = useState<WorkspaceTab>('overview');
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>('all');
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');

  const [overview, setOverview] = useState<ExtendedSocialOverview | null>(null);
  const [contentItems, setContentItems] = useState<SocialContentItemRecord[]>([]);
  const [legacyPublished, setLegacyPublished] = useState<SocialPublishedPostRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Live account posts & insights
  const [livePosts, setLivePosts] = useState<SocialPostItem[]>([]);
  const [postsLoading, setPostsLoading] = useState(false);
  const [postsError, setPostsError] = useState<string | null>(null);

  const [insights, setInsights] = useState<SocialInsightItem[]>([]);
  const [insightsNote, setInsightsNote] = useState<string | null>(null);
  const [insightsError, setInsightsError] = useState<string | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(false);

  // Post edit / delete modal state (Facebook Pages)
  const [editingLivePost, setEditingLivePost] = useState<SocialPostItem | null>(null);
  const [editingLiveText, setEditingLiveText] = useState('');
  const [livePostBusyId, setLivePostBusyId] = useState<string | null>(null);

  // Content item action state
  const [editingContentItem, setEditingContentItem] = useState<SocialContentItemRecord | null>(null);
  const [busyContentId, setBusyContentId] = useState<string | null>(null);

  const loadWorkspace = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [ov, cnt, pub] = await Promise.all([
        socialApi.getOverview(),
        socialApi.listContent({ limit: 250 }).catch(() => ({ items: [] })),
        socialApi.getPublishedPosts(100).catch(() => ({ posts: [] })),
      ]);
      setOverview(ov);
      setContentItems(cnt.items);
      setLegacyPublished(pub.posts);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر تحميل إدارة التواصل الاجتماعي.'
            : 'Failed to load Social Media Management.'
      );
    } finally {
      setLoading(false);
    }
  }, [isAr]);

  useEffect(() => {
    void loadWorkspace();
  }, [tenantId, loadWorkspace]);

  const enabledConnectedAccounts = useMemo(
    () => (overview?.accounts || []).filter((a) => a.status === 'connected' && a.enabled !== false),
    [overview]
  );

  const disabledCount = useMemo(
    () => (overview?.accounts || []).filter((a) => a.status === 'connected' && a.enabled === false).length,
    [overview]
  );

  const filteredAccounts = useMemo(
    () =>
      platformFilter === 'all'
        ? enabledConnectedAccounts
        : enabledConnectedAccounts.filter((a) => a.platform === platformFilter),
    [enabledConnectedAccounts, platformFilter]
  );

  useEffect(() => {
    if (filteredAccounts.length === 0) {
      setSelectedAccountId('');
      return;
    }
    if (!filteredAccounts.some((a) => a.id === selectedAccountId)) {
      setSelectedAccountId(filteredAccounts[0].id);
    }
  }, [filteredAccounts, selectedAccountId]);

  const selectedAccount = useMemo(
    () => filteredAccounts.find((a) => a.id === selectedAccountId) || null,
    [filteredAccounts, selectedAccountId]
  );

  const loadAccountPosts = useCallback(async (acc: SocialAccountPublic) => {
    setPostsLoading(true);
    setPostsError(null);
    try {
      const res = await socialApi.getPosts(acc.id, 18);
      setLivePosts(res.posts);
    } catch (err) {
      setLivePosts([]);
      setPostsError(err instanceof Error ? err.message : 'Failed to load posts.');
    } finally {
      setPostsLoading(false);
    }
  }, []);

  const loadAccountInsights = useCallback(async (acc: SocialAccountPublic) => {
    setInsightsLoading(true);
    setInsightsError(null);
    setInsightsNote(null);
    try {
      const res = await socialApi.getInsights(acc.id);
      setInsights(res.metrics);
      setInsightsNote(res.note || null);
    } catch (err) {
      setInsights([]);
      setInsightsError(err instanceof Error ? err.message : 'Insights unavailable.');
    } finally {
      setInsightsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedAccount) {
      setLivePosts([]);
      setInsights([]);
      return;
    }
    if (tab === 'posts') {
      void loadAccountPosts(selectedAccount);
    } else if (tab === 'overview') {
      void loadAccountInsights(selectedAccount);
    }
  }, [tab, selectedAccount, loadAccountPosts, loadAccountInsights]);

  const matchesPlatform = useCallback(
    (item: SocialContentItemRecord) =>
      platformFilter === 'all' || item.targets.some((t) => t.platform === platformFilter),
    [platformFilter]
  );

  const drafts = useMemo(
    () => contentItems.filter((i) => i.status === 'draft' && matchesPlatform(i)),
    [contentItems, matchesPlatform]
  );
  const scheduled = useMemo(
    () =>
      contentItems
        .filter((i) => i.status === 'scheduled' && matchesPlatform(i))
        .sort((a, b) => new Date(a.scheduledFor || 0).getTime() - new Date(b.scheduledFor || 0).getTime()),
    [contentItems, matchesPlatform]
  );
  const historyItems = useMemo(
    () =>
      contentItems.filter(
        (i) =>
          (i.status === 'published' || i.status === 'partial' || i.status === 'failed' || i.status === 'publishing') &&
          matchesPlatform(i)
      ),
    [contentItems, matchesPlatform]
  );
  const filteredLegacyPublished = useMemo(
    () =>
      platformFilter === 'all'
        ? legacyPublished
        : legacyPublished.filter((p) => p.platform === platformFilter),
    [legacyPublished, platformFilter]
  );

  const handleSaveLivePostEdit = async () => {
    if (!selectedAccount || !editingLivePost) return;
    const text = editingLiveText.trim();
    if (!text) {
      onToast(isAr ? 'لا يمكن أن يكون النص فارغاً.' : 'Post text cannot be empty.', 'err');
      return;
    }
    setLivePostBusyId(editingLivePost.id);
    try {
      await socialApi.updatePost(selectedAccount.id, editingLivePost.id, text);
      setLivePosts((prev) =>
        prev.map((p) => (p.id === editingLivePost.id ? { ...p, caption: text } : p))
      );
      setEditingLivePost(null);
      setEditingLiveText('');
      onToast(isAr ? 'تم تحديث المنشور بنجاح.' : 'Post updated on Facebook.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update post.', 'err');
    } finally {
      setLivePostBusyId(null);
    }
  };

  const handleDeleteLivePost = async (post: SocialPostItem) => {
    if (!selectedAccount) return;
    setLivePostBusyId(post.id);
    try {
      await socialApi.deletePost(selectedAccount.id, post.id);
      setLivePosts((prev) => prev.filter((p) => p.id !== post.id));
      onToast(isAr ? 'تم حذف المنشور من صفحة فيسبوك.' : 'Post deleted from Facebook Page.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete post.', 'err');
    } finally {
      setLivePostBusyId(null);
    }
  };

  const handleContentAction = async (
    item: SocialContentItemRecord,
    action: 'publish_now' | 'retry' | 'delete' | 'unschedule'
  ) => {
    setBusyContentId(item.id);
    try {
      if (action === 'publish_now') {
        const res = await socialApi.publishContentNow(item.id);
        onToast(
          res.item.status === 'published'
            ? isAr
              ? 'تم النشر بنجاح.'
              : 'Published successfully.'
            : isAr
              ? 'اكتملت المحاولة مع بعض الأخطاء — راجع السجل.'
              : 'Finished with partial or failed results — check History.',
          res.item.status === 'published' ? 'ok' : 'err'
        );
      } else if (action === 'retry') {
        const res = await socialApi.retryContentFailed(item.id);
        onToast(
          res.item.status === 'published'
            ? isAr
              ? 'تمت إعادة المحاولة ونُشرت الأهداف المتبقية.'
              : 'Retry succeeded for remaining targets.'
            : isAr
              ? 'بعض الأهداف لا تزال فاشلة.'
              : 'Some targets still failed.',
          res.item.status === 'published' ? 'ok' : 'err'
        );
      } else if (action === 'unschedule') {
        await socialApi.updateContent(item.id, { status: 'draft', scheduledFor: null });
        onToast(isAr ? 'تم نقل المنشور إلى المسودات.' : 'Moved back to Drafts.');
      } else {
        await socialApi.deleteContent(item.id);
        onToast(isAr ? 'تم حذف العنصر.' : 'Item deleted.');
      }
      await loadWorkspace(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Action failed.', 'err');
    } finally {
      setBusyContentId(null);
    }
  };

  if (loading && !overview) {
    return (
      <div className="p-8 flex items-center justify-center gap-2 text-sm" style={{ color: 'var(--ar-text-muted)' }}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isAr ? 'جاري تحميل مركز إدارة التواصل الاجتماعي...' : 'Loading Social Media Management...'}</span>
      </div>
    );
  }

  if (error || !overview) {
    return (
      <div className="p-6 max-w-3xl mx-auto">
        <div className="ar-surface rounded-xl p-6 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--ar-danger)' }} />
          <div className="space-y-2">
            <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
              {error || (isAr ? 'تعذر تحميل البيانات.' : 'Unable to load Social Media workspace.')}
            </div>
            <button
              type="button"
              onClick={() => void loadWorkspace()}
              className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
            >
              {isAr ? 'إعادة المحاولة' : 'Retry'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const publishedTotalCount =
    historyItems.filter((i) => i.status === 'published').length +
    historyItems.filter((i) => i.status === 'partial').length;
  const failedTargetsCount = historyItems.reduce(
    (sum, i) => sum + i.targets.filter((t) => t.status === 'failed').length,
    0
  );

  const navTabs: Array<{ key: WorkspaceTab; label: string; icon: typeof LayoutDashboard; count?: number }> = [
    { key: 'overview', label: isAr ? 'نظرة عامة' : 'Overview', icon: LayoutDashboard },
    { key: 'posts', label: isAr ? 'منشوراتي' : 'My Posts', icon: ImageIcon },
    { key: 'calendar', label: isAr ? 'التقويم' : 'Calendar', icon: CalendarDays },
    { key: 'drafts', label: isAr ? 'المسودات' : 'Drafts', icon: FileEdit, count: drafts.length },
    { key: 'scheduled', label: isAr ? 'المجدولة' : 'Scheduled', icon: CalendarClock, count: scheduled.length },
    { key: 'history', label: isAr ? 'سجل النشر' : 'History', icon: History, count: historyItems.length },
  ];

  const statusBadgeStyle = (status: SocialContentItemRecord['status']) => {
    if (status === 'published') return { bg: 'var(--ar-success-soft)', color: 'var(--ar-success)', label: isAr ? 'منشور' : 'Published' };
    if (status === 'scheduled') return { bg: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)', label: isAr ? 'مجدول' : 'Scheduled' };
    if (status === 'publishing') return { bg: 'var(--ar-warning-soft)', color: 'var(--ar-warning)', label: isAr ? 'جاري النشر' : 'Publishing' };
    if (status === 'partial') return { bg: 'var(--ar-warning-soft)', color: 'var(--ar-warning)', label: isAr ? 'نجاح جزئي' : 'Partial' };
    if (status === 'failed') return { bg: 'var(--ar-danger-soft)', color: 'var(--ar-danger)', label: isAr ? 'فشل' : 'Failed' };
    return { bg: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)', label: isAr ? 'مسودة' : 'Draft' };
  };

  return (
    <div className="p-4 sm:p-6 max-w-[1280px] mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'إدارة التواصل الاجتماعي' : 'Social Media'}
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
            {isAr
              ? 'إدارة ونشر وجدولة المحتوى لحساباتك وصفحاتك المربوطة والمفعّلة فقط.'
              : 'Manage, publish, and schedule content strictly for your own connected and enabled accounts.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadWorkspace(true)}
            className="ar-btn-secondary p-2 rounded-lg cursor-pointer"
            title={isAr ? 'تحديث' : 'Refresh'}
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate('social_wall')}
            className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <LayoutDashboard className="w-3.5 h-3.5" />
            <span>{isAr ? 'حائط التواصل' : 'Social Wall'}</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>{isAr ? 'إعدادات الحسابات' : 'Account Settings'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingContentItem(null);
              setTab('compose');
            }}
            className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{isAr ? 'منشور جديد' : 'New Post'}</span>
          </button>
        </div>
      </div>

      {/* Platform Tabs & Account Selector */}
      <div className="ar-surface rounded-xl p-3 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1">
          {(['all', 'facebook', 'instagram', 'tiktok', 'youtube'] as PlatformFilter[]).map((p) => {
            const active = platformFilter === p;
            const count =
              p === 'all'
                ? enabledConnectedAccounts.length
                : enabledConnectedAccounts.filter((a) => a.platform === p).length;
            return (
              <button
                key={p}
                type="button"
                onClick={() => setPlatformFilter(p)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border transition-colors"
                style={{
                  backgroundColor: active ? 'var(--ar-primary-soft)' : 'transparent',
                  borderColor: active ? 'var(--ar-primary)' : 'transparent',
                  color: active ? 'var(--ar-primary-ink)' : 'var(--ar-text-secondary)',
                }}
              >
                {p !== 'all' && (
                  <span
                    className="w-4 h-4 rounded-full flex items-center justify-center text-white"
                    style={{ backgroundColor: PLATFORM_ACCENT[p] }}
                  >
                    <PlatformIcon platform={p} className="w-2.5 h-2.5" />
                  </span>
                )}
                <span>{p === 'all' ? (isAr ? 'جميع المنصات' : 'All Platforms') : PLATFORM_LABELS[p]}</span>
                <span className="font-mono text-[10px] opacity-75">({count})</span>
              </button>
            );
          })}
        </div>

        {filteredAccounts.length > 0 && (
          <div className="flex items-center gap-2">
            <label className="text-[11px] font-medium whitespace-nowrap" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'الحساب / الصفحة:' : 'Account / Page:'}
            </label>
            <select
              value={selectedAccountId}
              onChange={(e) => setSelectedAccountId(e.target.value)}
              className="ar-input rounded-lg px-2.5 py-1.5 text-xs font-medium min-w-[200px]"
            >
              {filteredAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.accountName} ({getAccountTypeLabel(acc, isAr)})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Disabled accounts subtle note */}
      {disabledCount > 0 && (
        <div className="text-[11px] flex items-center gap-1.5 px-1" style={{ color: 'var(--ar-text-muted)' }}>
          <AlertTriangle className="w-3.5 h-3.5" style={{ color: 'var(--ar-warning)' }} />
          <span>
            {isAr
              ? `يوجد ${disabledCount} حساب متصل معطّل في الإعدادات ولا يظهر هنا.`
              : `${disabledCount} connected account${disabledCount === 1 ? ' is' : 's are'} disabled in Social Media Settings and hidden from publishing.`}
          </span>
        </div>
      )}

      {/* Workspace Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b" style={{ borderColor: 'var(--ar-border)' }}>
        {navTabs.map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                setEditingContentItem(null);
                setTab(item.key);
              }}
              className="flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer -mb-px whitespace-nowrap"
              style={{
                borderColor: active ? 'var(--marka-red)' : 'transparent',
                color: active ? 'var(--ar-text)' : 'var(--ar-text-muted)',
              }}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
              {typeof item.count === 'number' && item.count > 0 && (
                <span
                  className="font-mono text-[10px] px-1.5 rounded"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
                >
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
        {tab === 'compose' && (
          <div
            className="flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 -mb-px"
            style={{ borderColor: 'var(--marka-red)', color: 'var(--ar-text)' }}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{editingContentItem ? (isAr ? 'تعديل منشور' : 'Edit Post') : isAr ? 'منشور جديد' : 'New Post'}</span>
          </div>
        )}
      </div>

      {/* Empty connected state (shown on overview/posts when no enabled accounts) */}
      {enabledConnectedAccounts.length === 0 && (tab === 'overview' || tab === 'posts') && (
        <div className="ar-surface rounded-xl p-10 text-center space-y-3">
          <BarChart3 className="w-9 h-9 mx-auto" style={{ color: 'var(--ar-text-muted)' }} />
          <div className="text-base font-bold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'لا توجد حسابات تواصل اجتماعي مفعّلة' : 'No Enabled Social Accounts Yet'}
          </div>
          <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--ar-text-secondary)' }}>
            {isAr
              ? 'اربط صفحات Facebook أو حسابات Instagram أو TikTok وفعّلها من صفحة الإعدادات لبدء إدارة منشوراتك.'
              : 'Connect and enable your Facebook Pages, Instagram, or TikTok accounts in Settings to manage posts, view insights, and schedule content.'}
          </p>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>{isAr ? 'الانتقال إلى الإعدادات' : 'Go to Settings'}</span>
          </button>
        </div>
      )}

      {/* COMPOSE */}
      {tab === 'compose' && (
        <SocialPostComposer
          key={editingContentItem?.id || 'new'}
          accounts={overview.accounts}
          lang={lang}
          canManage={overview.canManage}
          editingItem={editingContentItem}
          onCancelEdit={() => {
            setEditingContentItem(null);
            setTab('drafts');
          }}
          onSaved={(item, action) => {
            setEditingContentItem(null);
            void loadWorkspace(true);
            if (action === 'draft') {
              onToast(isAr ? 'تم حفظ المسودة.' : 'Saved to Drafts.');
              setTab('drafts');
            } else if (action === 'schedule') {
              onToast(isAr ? 'تمت جدولة المنشور على الخادم بنجاح.' : 'Post scheduled on server.');
              setTab('scheduled');
            } else {
              onToast(
                item.status === 'published'
                  ? isAr
                    ? 'تم النشر بنجاح.'
                    : 'Published to all selected accounts.'
                  : isAr
                    ? 'اكتملت المحاولة — تحقق من نتائج كل منصة في السجل.'
                    : 'Publishing finished — review per-platform results in History.',
                item.status === 'published' ? 'ok' : 'err'
              );
              setTab('history');
            }
          }}
          onToast={onToast}
        />
      )}

      {/* OVERVIEW */}
      {tab === 'overview' && enabledConnectedAccounts.length > 0 && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { label: isAr ? 'الحسابات المفعّلة' : 'Enabled Accounts', value: enabledConnectedAccounts.length },
              { label: isAr ? 'المسودات' : 'Drafts', value: drafts.length },
              { label: isAr ? 'المجدولة' : 'Scheduled Posts', value: scheduled.length },
              {
                label: isAr ? 'منشورات ناجحة / أخطاء' : 'Published / Failed Targets',
                value: `${publishedTotalCount} / ${failedTargetsCount}`,
              },
            ].map((kpi) => (
              <div key={kpi.label} className="ar-surface rounded-xl p-4">
                <div className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {kpi.label}
                </div>
                <div className="text-2xl font-bold font-mono tabular-nums mt-1" style={{ color: 'var(--ar-text)' }}>
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>

          {/* Account Performance / Insights */}
          {selectedAccount && (
            <div className="ar-surface rounded-xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="w-7 h-7 rounded-full flex items-center justify-center text-white"
                    style={{ backgroundColor: PLATFORM_ACCENT[selectedAccount.platform] }}
                  >
                    <PlatformIcon platform={selectedAccount.platform} className="w-3.5 h-3.5" />
                  </span>
                  <div>
                    <h3 className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? `أداء الحساب: ${selectedAccount.accountName}` : `Account Metrics: ${selectedAccount.accountName}`}
                    </h3>
                    <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {getAccountTypeLabel(selectedAccount, isAr)}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void loadAccountInsights(selectedAccount)}
                  className="ar-btn-secondary px-2.5 py-1 rounded-lg text-xs cursor-pointer flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{isAr ? 'تحديث' : 'Refresh'}</span>
                </button>
              </div>

              {insightsLoading ? (
                <div className="py-6 flex justify-center">
                  <Loader2 className="w-4 h-4 animate-spin" />
                </div>
              ) : insightsError ? (
                <div
                  className="rounded-lg p-3 border text-xs flex items-start gap-2"
                  style={{
                    backgroundColor: 'var(--ar-warning-soft)',
                    borderColor: 'var(--ar-border-subtle)',
                    color: 'var(--ar-text)',
                  }}
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--ar-warning)' }} />
                  <span>{insightsError}</span>
                </div>
              ) : (
                <div className="space-y-3">
                  {insightsNote && (
                    <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                      {insightsNote}
                    </div>
                  )}
                  {insights.length === 0 ? (
                    <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'لا توجد مؤشرات متاحة لهذا الحساب.' : 'No metrics returned for this account.'}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      {insights.map((m) => (
                        <div
                          key={m.name}
                          className="rounded-lg p-3 border"
                          style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
                        >
                          <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                            {m.title || m.name}
                          </div>
                          <div className="text-lg font-bold font-mono tabular-nums mt-1" style={{ color: 'var(--ar-text)' }}>
                            {m.value === null ? '—' : m.value}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Upcoming Scheduled Preview */}
          {scheduled.length > 0 && (
            <div className="ar-surface rounded-xl overflow-hidden">
              <div
                className="px-5 py-3 border-b flex items-center justify-between"
                style={{ borderColor: 'var(--ar-border)' }}
              >
                <h4 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'المنشورات المجدولة القادمة' : 'Upcoming Scheduled Posts'}
                </h4>
                <button
                  type="button"
                  onClick={() => setTab('scheduled')}
                  className="text-xs font-medium underline cursor-pointer"
                  style={{ color: 'var(--ar-primary)' }}
                >
                  {isAr ? 'عرض الكل' : 'View all'}
                </button>
              </div>
              <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {scheduled.slice(0, 3).map((item) => (
                  <div key={item.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                        {item.caption || (isAr ? '(وسائط بدون نص)' : '(Media post)')}
                      </div>
                      <div className="text-[11px] flex items-center gap-1.5 mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                        <Clock className="w-3 h-3" />
                        <span>{formatDate(item.scheduledFor, isAr, item.timezone)}</span>
                        <span>·</span>
                        <span>{item.targets.map((t) => t.accountName).join(', ')}</span>
                      </div>
                    </div>
                    <span
                      className="text-[10px] font-semibold px-2 py-0.5 rounded shrink-0"
                      style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                    >
                      {item.targets.length} {isAr ? 'حساب' : 'target(s)'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* MY POSTS (Live from customer's own account) */}
      {tab === 'posts' && selectedAccount && (
        <div className="space-y-3">
          {selectedAccount.platform !== 'facebook' && (
            <div
              className="rounded-lg px-3.5 py-2.5 border text-xs flex items-start gap-2"
              style={{
                backgroundColor: 'var(--ar-surface-muted)',
                borderColor: 'var(--ar-border-subtle)',
                color: 'var(--ar-text-secondary)',
              }}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--ar-warning)' }} />
              <span>
                {isAr
                  ? `منصة ${PLATFORM_LABELS[selectedAccount.platform]} لا تدعم تعديل أو حذف المنشورات المنشورة عبر API الرسمي. يمكنك عرض المنشورات وفتحها مباشرة في التطبيق.`
                  : `${PLATFORM_LABELS[selectedAccount.platform]} does not officially support editing or deleting published posts via API. Manage edits/deletes directly inside ${PLATFORM_LABELS[selectedAccount.platform]}.`}
              </span>
            </div>
          )}

          {postsLoading ? (
            <div className="ar-surface rounded-xl p-10 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{isAr ? 'جاري تحميل منشورات الحساب...' : 'Loading your published posts...'}</span>
            </div>
          ) : postsError ? (
            <div className="ar-surface rounded-xl p-6 text-xs flex items-start gap-2" style={{ color: 'var(--ar-danger)' }}>
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{postsError}</span>
            </div>
          ) : livePosts.length === 0 ? (
            <div className="ar-surface rounded-xl p-8 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لا توجد منشورات حديثة في هذا الحساب.' : 'No recent published posts returned for this account.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {livePosts.map((post) => {
                const isBusy = livePostBusyId === post.id;
                const canEditDelete = overview.canManage && selectedAccount.platform === 'facebook';
                return (
                  <div key={post.id} className="ar-surface rounded-xl overflow-hidden flex flex-col">
                    {post.mediaUrl ? (
                      <img
                        src={post.mediaUrl}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="w-full h-44 object-cover bg-black/5"
                      />
                    ) : (
                      <div
                        className="w-full h-24 flex items-center justify-center"
                        style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}
                      >
                        <ImageIcon className="w-6 h-6" />
                      </div>
                    )}
                    <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                      <div className="space-y-1.5">
                        <p className="text-xs leading-relaxed line-clamp-4 whitespace-pre-wrap" style={{ color: 'var(--ar-text)' }}>
                          {post.caption || (isAr ? '(بدون نص)' : '(No caption)')}
                        </p>
                        <div className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                          {formatDate(post.createdAt, isAr)}
                        </div>
                        {(typeof post.likeCount === 'number' || typeof post.commentCount === 'number') && (
                          <div className="flex items-center gap-3 text-[11px] font-mono" style={{ color: 'var(--ar-text-secondary)' }}>
                            {typeof post.likeCount === 'number' && <span>♥ {post.likeCount}</span>}
                            {typeof post.commentCount === 'number' && <span>💬 {post.commentCount}</span>}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                        {post.permalink ? (
                          <a
                            href={post.permalink}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-semibold underline"
                            style={{ color: 'var(--ar-primary)' }}
                          >
                            <span>{isAr ? 'فتح' : 'View'}</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                            {post.id.slice(-10)}
                          </span>
                        )}
                        {canEditDelete && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setEditingLivePost(post);
                                setEditingLiveText(post.caption || '');
                              }}
                              className="ar-btn-secondary px-2 py-1 rounded text-[11px] flex items-center gap-1 cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>{isAr ? 'تعديل' : 'Edit'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteLivePost(post)}
                              className="px-2 py-1 rounded text-[11px] border flex items-center gap-1 cursor-pointer"
                              style={{ borderColor: 'var(--ar-danger)', color: 'var(--ar-danger)' }}
                            >
                              {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                              <span>{isAr ? 'حذف' : 'Delete'}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Edit Facebook Live Post Modal */}
      {editingLivePost && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="ar-surface rounded-xl w-full max-w-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'تعديل منشور Facebook' : 'Edit Facebook Page Post'}
              </h3>
              <button
                type="button"
                onClick={() => setEditingLivePost(null)}
                className="p-1 cursor-pointer"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              rows={5}
              value={editingLiveText}
              onChange={(e) => setEditingLiveText(e.target.value)}
              className="ar-input w-full rounded-lg px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingLivePost(null)}
                className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={livePostBusyId === editingLivePost.id}
                onClick={() => void handleSaveLivePostEdit()}
                className="ar-btn-primary px-4 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {livePostBusyId === editingLivePost.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isAr ? 'حفظ التعديل' : 'Save Changes'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONTENT CALENDAR */}
      {tab === 'calendar' && (
        <SocialContentCalendar
          items={contentItems}
          accounts={enabledConnectedAccounts}
          lang={lang}
          onReschedule={async (item, nextIso) => {
            try {
              await socialApi.updateContent(item.id, { scheduledFor: nextIso, status: 'scheduled' });
              onToast(isAr ? 'تم إعادة جدولة المنشور.' : 'Post rescheduled.', 'ok');
              await loadWorkspace(true);
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'Failed to reschedule post.', 'err');
            }
          }}
          onDuplicate={async (item) => {
            try {
              await socialApi.duplicateContent(item.id);
              onToast(isAr ? 'تم نسخ المنشور كمسودة.' : 'Post duplicated as draft.', 'ok');
              await loadWorkspace(true);
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'Failed to duplicate post.', 'err');
            }
          }}
          onEditItem={(item) => {
            setEditingContentItem(item);
            setTab('compose');
          }}
          onCreatePost={() => {
            setEditingContentItem(null);
            setTab('compose');
          }}
        />
      )}

      {/* DRAFTS & SCHEDULED */}
      {(tab === 'drafts' || tab === 'scheduled') && (
        <div className="space-y-3">
          {(tab === 'drafts' ? drafts : scheduled).length === 0 ? (
            <div className="ar-surface rounded-xl p-10 text-center space-y-2">
              {tab === 'drafts' ? (
                <FileEdit className="w-8 h-8 mx-auto" style={{ color: 'var(--ar-text-muted)' }} />
              ) : (
                <CalendarClock className="w-8 h-8 mx-auto" style={{ color: 'var(--ar-text-muted)' }} />
              )}
              <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                {tab === 'drafts'
                  ? isAr
                    ? 'لا توجد مسودات محفوظة'
                    : 'No Saved Drafts'
                  : isAr
                    ? 'لا توجد منشورات مجدولة'
                    : 'No Scheduled Posts'}
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingContentItem(null);
                  setTab('compose');
                }}
                className="ar-btn-primary px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer mt-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isAr ? 'إنشاء منشور' : 'Create Post'}</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {(tab === 'drafts' ? drafts : scheduled).map((item) => {
                const isBusy = busyContentId === item.id;
                const badge = statusBadgeStyle(item.status);
                const firstMedia = item.media[0];
                return (
                  <div key={item.id} className="ar-surface rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0">
                      {firstMedia ? (
                        firstMedia.type === 'video' ? (
                          <div className="w-16 h-16 rounded-lg bg-black/80 text-white flex items-center justify-center shrink-0">
                            <Video className="w-5 h-5" />
                          </div>
                        ) : (
                          <img
                            src={firstMedia.previewUrl || firstMedia.url}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="w-16 h-16 rounded-lg object-cover shrink-0"
                          />
                        )
                      ) : (
                        <div
                          className="w-16 h-16 rounded-lg flex items-center justify-center shrink-0"
                          style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}
                        >
                          <FileEdit className="w-5 h-5" />
                        </div>
                      )}
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="text-[10px] font-semibold px-2 py-0.5 rounded"
                            style={{ backgroundColor: badge.bg, color: badge.color }}
                          >
                            {badge.label}
                          </span>
                          {item.scheduledFor && (
                            <span className="text-[11px] flex items-center gap-1 font-mono" style={{ color: 'var(--ar-primary-ink)' }}>
                              <Clock className="w-3 h-3" />
                              {formatDate(item.scheduledFor, isAr, item.timezone)}
                              {item.timezone ? ` (${item.timezone})` : ''}
                            </span>
                          )}
                        </div>
                        <p className="text-xs line-clamp-2 whitespace-pre-wrap" style={{ color: 'var(--ar-text)' }}>
                          {item.caption || (isAr ? '(منشور وسائط بدون نص)' : '(Media post without caption)')}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {item.targets.map((t) => (
                            <span
                              key={t.accountId}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium border"
                              style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-secondary)' }}
                            >
                              <span
                                className="w-3 h-3 rounded-full flex items-center justify-center text-white"
                                style={{ backgroundColor: PLATFORM_ACCENT[t.platform] }}
                              >
                                <PlatformIcon platform={t.platform} className="w-2 h-2" />
                              </span>
                              <span>{t.accountName}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                    {overview.canManage && (
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setEditingContentItem(item);
                            setTab('compose');
                          }}
                          className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>{isAr ? 'تعديل' : 'Edit'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            try {
                              await socialApi.duplicateContent(item.id);
                              onToast(isAr ? 'تم نسخ المنشور كمسودة.' : 'Duplicated as draft.', 'ok');
                              await loadWorkspace(true);
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : 'Failed to duplicate.', 'err');
                            }
                          }}
                          className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer"
                          title={isAr ? 'نسخ كمسودة' : 'Duplicate as draft'}
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                        {item.status === 'scheduled' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleContentAction(item, 'unschedule')}
                            className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                          >
                            {isAr ? 'إلغاء الجدولة' : 'Move to Draft'}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleContentAction(item, 'publish_now')}
                          className="ar-btn-primary px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        >
                          {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                          <span>{isAr ? 'نشر الآن' : 'Publish Now'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleContentAction(item, 'delete')}
                          className="px-2.5 py-1.5 rounded-lg text-xs border flex items-center gap-1 cursor-pointer"
                          style={{ borderColor: 'var(--ar-danger)', color: 'var(--ar-danger)' }}
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* HISTORY */}
      {tab === 'history' && (
        <div className="space-y-4">
          {historyItems.length === 0 && filteredLegacyPublished.length === 0 ? (
            <div className="ar-surface rounded-xl p-10 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لا يوجد سجل نشر حتى الآن.' : 'No publishing history yet.'}
            </div>
          ) : (
            <>
              {historyItems.map((item) => {
                const badge = statusBadgeStyle(item.status);
                const hasFailed = item.targets.some((t) => (t.status === 'failed' || t.status === 'skipped') && !t.externalPostId);
                const isBusy = busyContentId === item.id;
                return (
                  <div key={item.id} className="ar-surface rounded-xl overflow-hidden">
                    <div
                      className="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2"
                      style={{ borderColor: 'var(--ar-border-subtle)' }}
                    >
                      <div className="min-w-0 flex items-center gap-2">
                        <span
                          className="text-[10px] font-semibold px-2 py-0.5 rounded shrink-0"
                          style={{ backgroundColor: badge.bg, color: badge.color }}
                        >
                          {badge.label}
                        </span>
                        <span className="text-xs font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                          {item.caption || (isAr ? '(منشور وسائط)' : '(Media post)')}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                          {formatDate(item.completedAt || item.updatedAt, isAr)}
                        </span>
                        {overview.canManage && hasFailed && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleContentAction(item, 'retry')}
                            className="ar-btn-primary px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />}
                            <span>{isAr ? 'إعادة محاولة الفاشل' : 'Retry Failed'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                      {item.targets.map((t) => (
                        <div key={t.accountId} className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-5 h-5 rounded-full flex items-center justify-center text-white shrink-0"
                              style={{ backgroundColor: PLATFORM_ACCENT[t.platform] }}
                            >
                              <PlatformIcon platform={t.platform} className="w-2.5 h-2.5" />
                            </span>
                            <span className="font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                              {t.accountName}
                            </span>
                            {t.status === 'published' ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-semibold" style={{ color: 'var(--ar-success)' }}>
                                <CheckCircle2 className="w-3 h-3" />
                                {isAr ? 'تم النشر' : 'Published'}
                              </span>
                            ) : t.status === 'failed' ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-semibold" style={{ color: 'var(--ar-danger)' }}>
                                <XCircle className="w-3 h-3" />
                                {isAr ? 'فشل' : 'Failed'}
                              </span>
                            ) : (
                              <span className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                                {t.status}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-[11px] min-w-0">
                            {t.error && (
                              <span className="truncate max-w-md" style={{ color: 'var(--ar-danger)' }}>
                                {t.error}
                              </span>
                            )}
                            {t.permalink && (
                              <a href={t.permalink} target="_blank" rel="noreferrer" className="underline shrink-0" style={{ color: 'var(--ar-primary)' }}>
                                {isAr ? 'عرض' : 'Open'}
                              </a>
                            )}
                            {t.externalPostId && (
                              <span className="font-mono text-[10px] shrink-0" style={{ color: 'var(--ar-text-muted)' }}>
                                {t.externalPostId.slice(-10)}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}

              {filteredLegacyPublished.length > 0 && (
                <div className="ar-surface rounded-xl overflow-hidden">
                  <div className="px-4 py-3 border-b text-xs font-semibold" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                    {isAr ? 'سجل المنشورات السابقة' : 'Publishing Log'}
                  </div>
                  <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                    {filteredLegacyPublished.slice(0, 40).map((p) => (
                      <div key={p.id} className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-4 h-4 rounded-full flex items-center justify-center text-white shrink-0"
                            style={{ backgroundColor: PLATFORM_ACCENT[p.platform] }}
                          >
                            <PlatformIcon platform={p.platform} className="w-2.5 h-2.5" />
                          </span>
                          <span className="font-semibold shrink-0" style={{ color: 'var(--ar-text)' }}>
                            {p.accountName}
                          </span>
                          <span className="truncate" style={{ color: 'var(--ar-text-secondary)' }}>
                            {p.caption || p.error || p.mediaType}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className="text-[10px] font-semibold"
                            style={{ color: p.status === 'published' ? 'var(--ar-success)' : 'var(--ar-danger)' }}
                          >
                            {p.status}
                          </span>
                          <span className="font-mono text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                            {formatDate(p.createdAt, isAr)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
