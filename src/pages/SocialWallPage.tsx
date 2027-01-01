import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  Heart,
  Loader2,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Share2,
  Upload,
} from 'lucide-react';
import type {
  SocialAccountPublic,
  SocialPlatform,
  SocialWallPost,
  SocialWallPostStatus,
} from '../types.ts';
import type { Lang, PageKey } from '../lib/i18n.ts';
import { socialApi } from '../lib/socialApi.ts';
import { PlatformIcon } from '../components/PlatformBadge.tsx';
import { ExpandableCommentThread } from '../components/social/ExpandableCommentThread.tsx';
import { YouTubeUploadModal } from '../components/social/YouTubeUploadModal.tsx';

interface SocialWallPageProps {
  tenantId: string;
  lang: Lang;
  onNavigate: (page: PageKey) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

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

function isSafeDisplayUrl(raw?: string): boolean {
  if (!raw) return false;
  if (raw.startsWith('/api/v1/social/media/') || raw.startsWith('/api/v1/storage/signed/')) return true;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function formatWallDate(iso: string | undefined, isAr: boolean): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(isAr ? 'ar-EG' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function formatCompactNumber(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return val.toLocaleString();
}

export function SocialWallPage({ tenantId, lang, onNavigate, onToast }: SocialWallPageProps) {
  const isAr = lang === 'ar';

  const [accounts, setAccounts] = useState<SocialAccountPublic[]>([]);
  const [canManage, setCanManage] = useState(true);

  const [posts, setPosts] = useState<SocialWallPost[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [accountErrors, setAccountErrors] = useState<
    Array<{ accountId: string; accountName: string; platform: SocialPlatform; error: string }>
  >([]);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [platformFilter, setPlatformFilter] = useState<'all' | SocialPlatform>('all');
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | SocialWallPostStatus>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  // Expandable inline comments per post
  const [expandedPostIds, setExpandedPostIds] = useState<Record<string, boolean>>({});
  const [expandedCaptions, setExpandedCaptions] = useState<Record<string, boolean>>({});
  const [failedAvatars, setFailedAvatars] = useState<Record<string, boolean>>({});
  const [failedPreviews, setFailedPreviews] = useState<Record<string, boolean>>({});
  const [showYouTubeUpload, setShowYouTubeUpload] = useState(false);

  // Debounce search input
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Load connected accounts overview
  useEffect(() => {
    let cancelled = false;
    socialApi
      .getOverview()
      .then((ov) => {
        if (cancelled) return;
        setAccounts(ov.accounts);
        setCanManage(Boolean(ov.canManage));
      })
      .catch(() => {
        // non-fatal, wall endpoint still loads
      });
    return () => {
      cancelled = true;
    };
  }, [tenantId]);

  const connectedAccounts = useMemo(
    () => accounts.filter((a) => a.status === 'connected' && a.enabled !== false && a.accountType !== 'tiktok_advertiser'),
    [accounts]
  );

  const youtubeAccounts = useMemo(
    () => connectedAccounts.filter((a) => a.platform === 'youtube'),
    [connectedAccounts]
  );

  const accountsForDropdown = useMemo(() => {
    if (platformFilter === 'all') return connectedAccounts;
    return connectedAccounts.filter((a) => a.platform === platformFilter);
  }, [connectedAccounts, platformFilter]);

  useEffect(() => {
    if (accountFilter !== 'all' && !accountsForDropdown.some((a) => a.id === accountFilter)) {
      setAccountFilter('all');
    }
  }, [accountsForDropdown, accountFilter]);

  const fetchWall = useCallback(
    async (opts?: { offset?: number; append?: boolean }) => {
      if (opts?.append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await socialApi.getSocialWall({
          platform: platformFilter === 'all' ? undefined : platformFilter,
          accountId: accountFilter === 'all' ? undefined : accountFilter,
          status: statusFilter === 'all' ? undefined : statusFilter,
          from: dateFrom ? new Date(dateFrom).toISOString() : undefined,
          to: dateTo ? new Date(`${dateTo}T23:59:59.999Z`).toISOString() : undefined,
          q: debouncedQuery || undefined,
          limit: 20,
          offset: opts?.offset || 0,
        });
        setTotal(res.total);
        setHasMore(res.hasMore);
        setAccountErrors(res.accountErrors || []);
        setPosts((prev) => (opts?.append ? [...prev, ...res.posts] : res.posts));
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : isAr
              ? 'تعذر تحميل حائط التواصل الاجتماعي.'
              : 'Failed to load Social Wall.'
        );
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [platformFilter, accountFilter, statusFilter, dateFrom, dateTo, debouncedQuery, isAr]
  );

  useEffect(() => {
    void fetchWall({ offset: 0, append: false });
  }, [tenantId, fetchWall]);

  const toggleComments = (postId: string) => {
    setExpandedPostIds((prev) => ({ ...prev, [postId]: !prev[postId] }));
  };

  const handleCommentCountDelta = (postId: string, delta: number) => {
    setPosts((prev) =>
      prev.map((p) => {
        if (p.id !== postId) return p;
        const nextCount = Math.max(0, (p.commentCount ?? p.metrics.comments ?? 0) + delta);
        return {
          ...p,
          commentCount: nextCount,
          metrics: { ...p.metrics, comments: nextCount },
        };
      })
    );
  };

  const statusMeta = (status: SocialWallPostStatus) => {
    if (status === 'published') {
      return { color: 'var(--ar-success)', label: isAr ? 'منشور' : 'Published' };
    }
    if (status === 'scheduled') {
      return { color: 'var(--ar-primary-ink)', label: isAr ? 'مجدول' : 'Scheduled' };
    }
    if (status === 'processing') {
      return { color: 'var(--ar-warning)', label: isAr ? 'قيد المعالجة' : 'Processing' };
    }
    return { color: 'var(--ar-danger)', label: isAr ? 'فشل' : 'Failed' };
  };

  return (
    <div className="p-4 sm:p-6 max-w-[1160px] mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'حائط التواصل الموحّد' : 'Unified Social Wall'}
          </h1>
          <p className="text-xs mt-1" style={{ color: 'var(--ar-text-secondary)' }}>
            {isAr
              ? 'جميع منشوراتك وفيديوهاتك عبر Facebook وInstagram وTikTok وYouTube مع التعليقات والردود في مكان واحد.'
              : 'All published, scheduled, and recent posts across Facebook, Instagram, TikTok, and YouTube with inline comments.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchWall({ offset: 0, append: false })}
            disabled={loading}
            className="ar-btn-secondary p-2 rounded-lg cursor-pointer"
            title={isAr ? 'تحديث الحائط' : 'Refresh Wall'}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {youtubeAccounts.length > 0 && canManage && (
            <button
              type="button"
              onClick={() => setShowYouTubeUpload(true)}
              className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" style={{ color: '#FF0000' }} />
              <span>{isAr ? 'رفع فيديو YouTube' : 'Upload YouTube Video'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>{isAr ? 'ربط القنوات' : 'Channels'}</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('social')}
            className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{isAr ? 'إنشاء منشور' : 'Compose'}</span>
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div
        className="ar-surface rounded-xl p-3.5 space-y-3 border"
        style={{ borderColor: 'var(--ar-border)' }}
      >
        {/* Platform Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['all', 'facebook', 'instagram', 'tiktok', 'youtube'] as const).map((p) => {
              const active = platformFilter === p;
              const count =
                p === 'all'
                  ? connectedAccounts.length
                  : connectedAccounts.filter((a) => a.platform === p).length;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPlatformFilter(p)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--ar-primary-soft)' : 'transparent',
                    borderColor: active ? 'var(--ar-primary)' : 'var(--ar-border-subtle)',
                    color: active ? 'var(--ar-primary-ink)' : 'var(--ar-text-secondary)',
                  }}
                >
                  {p !== 'all' && (
                    <span
                      className="w-4 h-4 rounded-full flex items-center justify-center text-white shrink-0"
                      style={{ backgroundColor: PLATFORM_ACCENT[p] }}
                    >
                      <PlatformIcon platform={p} className="w-2.5 h-2.5" />
                    </span>
                  )}
                  <span>{p === 'all' ? (isAr ? 'الكل' : 'All Platforms') : PLATFORM_LABELS[p]}</span>
                  <span className="font-mono text-[10px] opacity-75 tabular-nums">({count})</span>
                </button>
              );
            })}
          </div>

          <span className="text-xs font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? `${total} منشور` : `${total} post${total === 1 ? '' : 's'}`}
          </span>
        </div>

        {/* Secondary Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <div className="relative lg:col-span-2">
            <Search
              className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
              style={{ color: 'var(--ar-text-muted)' }}
            />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={isAr ? 'بحث في العناوين أو النصوص أو الحسابات...' : 'Search captions, titles, or accounts...'}
              className="ar-input w-full rounded-lg ps-8 pe-3 py-1.5 text-xs"
            />
          </div>

          <select
            value={accountFilter}
            onChange={(e) => setAccountFilter(e.target.value)}
            className="ar-input rounded-lg px-2.5 py-1.5 text-xs"
          >
            <option value="all">{isAr ? 'كل الحسابات المتصلة' : 'All Connected Accounts'}</option>
            {accountsForDropdown.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.accountName} ({PLATFORM_LABELS[acc.platform]})
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | SocialWallPostStatus)}
            className="ar-input rounded-lg px-2.5 py-1.5 text-xs"
          >
            <option value="all">{isAr ? 'كل الحالات' : 'All Statuses'}</option>
            <option value="published">{isAr ? 'منشور' : 'Published'}</option>
            <option value="scheduled">{isAr ? 'مجدول' : 'Scheduled'}</option>
            <option value="processing">{isAr ? 'قيد المعالجة' : 'Processing'}</option>
            <option value="failed">{isAr ? 'فشل' : 'Failed'}</option>
          </select>

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="ar-input w-1/2 rounded-lg px-2 py-1.5 text-[11px]"
              title={isAr ? 'من تاريخ' : 'From date'}
            />
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="ar-input w-1/2 rounded-lg px-2 py-1.5 text-[11px]"
              title={isAr ? 'إلى تاريخ' : 'To date'}
            />
          </div>
        </div>
      </div>

      {/* Non-blocking per-account sync warnings */}
      {accountErrors.length > 0 && (
        <div
          className="rounded-xl p-3.5 border flex items-start gap-2.5 text-xs"
          style={{
            backgroundColor: 'var(--ar-warning-soft)',
            borderColor: 'var(--ar-warning)',
            color: 'var(--ar-text)',
          }}
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--ar-warning)' }} />
          <div className="space-y-1">
            <div className="font-semibold">
              {isAr
                ? 'تعذر جلب المنشورات الحية من بعض الحسابات:'
                : 'Some connected accounts could not be refreshed:'}
            </div>
            <ul className="space-y-0.5 text-[11px]" style={{ color: 'var(--ar-text-secondary)' }}>
              {accountErrors.map((ae) => (
                <li key={ae.accountId}>
                  <strong>
                    {ae.accountName} ({PLATFORM_LABELS[ae.platform]})
                  </strong>
                  : {ae.error}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Feed Content */}
      {loading ? (
        <div className="max-w-3xl mx-auto space-y-4">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="ar-surface rounded-2xl p-5 border animate-pulse space-y-3"
              style={{ borderColor: 'var(--ar-border)' }}
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full" style={{ backgroundColor: 'var(--ar-surface-muted)' }} />
                <div className="space-y-1.5 flex-1">
                  <div className="h-3 w-40 rounded" style={{ backgroundColor: 'var(--ar-surface-muted)' }} />
                  <div className="h-2.5 w-28 rounded" style={{ backgroundColor: 'var(--ar-surface-muted)' }} />
                </div>
              </div>
              <div className="h-44 rounded-xl" style={{ backgroundColor: 'var(--ar-surface-muted)' }} />
              <div className="h-3 w-3/4 rounded" style={{ backgroundColor: 'var(--ar-surface-muted)' }} />
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="max-w-3xl mx-auto">
          <div
            className="ar-surface rounded-xl p-6 border flex items-start gap-3"
            style={{ borderColor: 'var(--ar-danger)' }}
          >
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--ar-danger)' }} />
            <div className="space-y-2">
              <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                {error}
              </div>
              <button
                type="button"
                onClick={() => void fetchWall({ offset: 0, append: false })}
                className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
              >
                {isAr ? 'إعادة المحاولة' : 'Retry'}
              </button>
            </div>
          </div>
        </div>
      ) : posts.length === 0 ? (
        <div className="max-w-3xl mx-auto">
          <div
            className="ar-surface rounded-2xl p-10 border text-center space-y-3"
            style={{ borderColor: 'var(--ar-border)' }}
          >
            <div
              className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center"
              style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
            >
              <Share2 className="w-5 h-5" />
            </div>
            <div className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
              {connectedAccounts.length === 0
                ? isAr
                  ? 'لا توجد قنوات تواصل اجتماعي مربوطة بعد'
                  : 'No Social Channels Connected Yet'
                : isAr
                  ? 'لا توجد منشورات تطابق الفلاتر الحالية'
                  : 'No Posts Match Your Filters'}
            </div>
            <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--ar-text-muted)' }}>
              {connectedAccounts.length === 0
                ? isAr
                  ? 'اربط صفحات Facebook أو حسابات Instagram أو TikTok أو قنوات YouTube من الإعدادات لعرض جميع منشوراتك والتفاعل مع التعليقات.'
                  : 'Connect Facebook Pages, Instagram, TikTok, or YouTube channels in Settings to aggregate your posts and manage comments here.'
                : isAr
                  ? 'جرّب توسيع نطاق التاريخ أو مسح البحث أو نشر محتوى جديد.'
                  : 'Try clearing search filters, expanding the date range, or publishing a new post.'}
            </p>
            <div className="pt-1 flex items-center justify-center gap-2">
              {connectedAccounts.length === 0 ? (
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  {isAr ? 'الانتقال إلى إعدادات القنوات' : 'Connect Social Channels'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setPlatformFilter('all');
                    setAccountFilter('all');
                    setStatusFilter('all');
                    setDateFrom('');
                    setDateTo('');
                    setSearchInput('');
                  }}
                  className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  {isAr ? 'إعادة ضبط الفلاتر' : 'Reset Filters'}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* Vertical Editorial Single-Column Feed */
        <div className="max-w-3xl mx-auto space-y-5">
          {posts.map((post) => {
            const isCommentsOpen = Boolean(expandedPostIds[post.id]);
            const isCaptionExpanded = Boolean(expandedCaptions[post.id]);
            const st = statusMeta(post.status);
            const previewImg = isSafeDisplayUrl(post.thumbnailUrl)
              ? post.thumbnailUrl
              : isSafeDisplayUrl(post.mediaUrl) && post.mediaType !== 'video'
                ? post.mediaUrl
                : undefined;
            const captionText = (post.caption || '').trim();
            const isLongCaption = captionText.length > 260;
            const commentsCountDisplay = post.commentCount ?? post.metrics.comments;

            return (
              <article
                key={post.id}
                className="ar-surface rounded-2xl border overflow-hidden transition-shadow"
                style={{ borderColor: 'var(--ar-border)' }}
              >
                {/* Card Header */}
                <div className="px-4 sm:px-5 pt-4 pb-3 flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="relative shrink-0">
                      {isSafeDisplayUrl(post.accountAvatarUrl) && !failedAvatars[post.id] ? (
                        <img
                          src={post.accountAvatarUrl}
                          alt={post.accountName}
                          className="w-10 h-10 rounded-full object-cover border"
                          style={{ borderColor: 'var(--ar-border)' }}
                          loading="lazy"
                          onError={() => setFailedAvatars((prev) => ({ ...prev, [post.id]: true }))}
                        />
                      ) : (
                        <div
                          className="w-10 h-10 rounded-full flex items-center justify-center text-white font-bold text-sm"
                          style={{ backgroundColor: PLATFORM_ACCENT[post.platform] }}
                        >
                          <PlatformIcon platform={post.platform} className="w-4 h-4" />
                        </div>
                      )}
                      <span
                        className="absolute -bottom-0.5 -end-0.5 w-4 h-4 rounded-full flex items-center justify-center text-white border-[1.5px]"
                        style={{
                          backgroundColor: PLATFORM_ACCENT[post.platform],
                          borderColor: 'var(--ar-surface)',
                        }}
                        title={PLATFORM_LABELS[post.platform]}
                      >
                        <PlatformIcon platform={post.platform} className="w-2.5 h-2.5" />
                      </span>
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-bold truncate" style={{ color: 'var(--ar-text)' }}>
                          {post.accountName}
                        </span>
                        {post.accountUsername && (
                          <span className="text-xs truncate" style={{ color: 'var(--ar-text-muted)' }}>
                            {post.accountUsername.startsWith('@')
                              ? post.accountUsername
                              : `@${post.accountUsername}`}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                        <span>{PLATFORM_LABELS[post.platform]}</span>
                        <span>·</span>
                        <span className="tabular-nums">{formatWallDate(post.publishedAt, isAr)}</span>
                        <span>·</span>
                        <span className="font-semibold" style={{ color: st.color }}>
                          {st.label}
                        </span>
                        {post.privacyStatus && (
                          <>
                            <span>·</span>
                            <span className="capitalize">{post.privacyStatus}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {isSafeDisplayUrl(post.permalink) && (
                    <a
                      href={post.permalink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-2 rounded-lg border shrink-0 transition-colors hover:opacity-80"
                      style={{
                        borderColor: 'var(--ar-border)',
                        color: 'var(--ar-text-secondary)',
                      }}
                      title={isAr ? 'فتح المنشور الأصلي' : 'Open native post'}
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>

                {/* Scheduled Banner */}
                {post.status === 'scheduled' && post.scheduledFor && (
                  <div
                    className="mx-4 sm:mx-5 mb-3 px-3 py-2 rounded-lg text-xs flex items-center gap-2"
                    style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                  >
                    <CalendarClock className="w-3.5 h-3.5 shrink-0" />
                    <span className="tabular-nums">
                      {isAr
                        ? `مجدول للنشر في ${formatWallDate(post.scheduledFor, isAr)}`
                        : `Scheduled for ${formatWallDate(post.scheduledFor, isAr)}`}
                    </span>
                  </div>
                )}

                {/* Failed Error Notice */}
                {post.status === 'failed' && post.error && (
                  <div
                    className="mx-4 sm:mx-5 mb-3 px-3 py-2 rounded-lg text-xs flex items-start gap-2"
                    style={{ backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{post.error}</span>
                  </div>
                )}

                {/* Title & Caption */}
                {(post.title || captionText) && (
                  <div className="px-4 sm:px-5 pb-3 space-y-1.5">
                    {post.title && (
                      <h3 className="text-sm font-bold leading-snug" style={{ color: 'var(--ar-text)' }}>
                        {post.title}
                      </h3>
                    )}
                    {captionText && captionText !== post.title && (
                      <div className="text-xs leading-relaxed whitespace-pre-wrap break-words" style={{ color: 'var(--ar-text-secondary)' }}>
                        {isLongCaption && !isCaptionExpanded ? `${captionText.slice(0, 260)}…` : captionText}
                        {isLongCaption && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedCaptions((prev) => ({ ...prev, [post.id]: !prev[post.id] }))
                            }
                            className="ms-1.5 font-semibold hover:underline cursor-pointer"
                            style={{ color: 'var(--ar-primary-ink)' }}
                          >
                            {isCaptionExpanded
                              ? isAr
                                ? 'عرض أقل'
                                : 'Show less'
                              : isAr
                                ? 'قراءة المزيد'
                                : 'Read more'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Media Preview */}
                {previewImg && !failedPreviews[post.id] && (
                  <div
                    className="relative w-full overflow-hidden border-y"
                    style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: '#0E0D1A' }}
                  >
                    <img
                      src={previewImg}
                      alt={post.title || post.accountName}
                      className="w-full max-h-[420px] object-contain mx-auto"
                      loading="lazy"
                      onError={() => setFailedPreviews((prev) => ({ ...prev, [post.id]: true }))}
                    />
                    {post.mediaType === 'video' && (
                      <div
                        className="absolute inset-0 flex items-center justify-center pointer-events-none"
                        style={{ background: 'linear-gradient(180deg, transparent 55%, rgba(0,0,0,0.45) 100%)' }}
                      >
                        <span
                          className="w-12 h-12 rounded-full flex items-center justify-center text-white shadow-lg"
                          style={{ backgroundColor: 'rgba(28, 27, 46, 0.82)', border: '1.5px solid rgba(255,255,255,0.28)' }}
                        >
                          <Play className="w-5 h-5 fill-current ms-0.5" />
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Engagement Metrics + Comments Toggle Footer */}
                <div className="px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-4 text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                    {typeof post.metrics.views === 'number' && (
                      <span className="inline-flex items-center gap-1.5 tabular-nums" title={isAr ? 'المشاهدات' : 'Views'}>
                        <Eye className="w-3.5 h-3.5 opacity-75" />
                        <span className="font-medium">{formatCompactNumber(post.metrics.views)}</span>
                      </span>
                    )}
                    {typeof post.metrics.likes === 'number' && (
                      <span className="inline-flex items-center gap-1.5 tabular-nums" title={isAr ? 'الإعجابات' : 'Likes'}>
                        <Heart className="w-3.5 h-3.5 opacity-75" />
                        <span className="font-medium">{formatCompactNumber(post.metrics.likes)}</span>
                      </span>
                    )}
                    {typeof post.metrics.shares === 'number' && (
                      <span className="inline-flex items-center gap-1.5 tabular-nums" title={isAr ? 'المشاركات' : 'Shares'}>
                        <Share2 className="w-3.5 h-3.5 opacity-75" />
                        <span className="font-medium">{formatCompactNumber(post.metrics.shares)}</span>
                      </span>
                    )}
                    {typeof post.metrics.views !== 'number' &&
                      typeof post.metrics.likes !== 'number' &&
                      typeof post.metrics.shares !== 'number' && (
                        <span className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                          {isAr ? 'إحصائيات التفاعل غير متاحة لهذا السجل' : 'Engagement totals unavailable'}
                        </span>
                      )}
                  </div>

                  {/* Expandable Comments Button */}
                  <button
                    type="button"
                    onClick={() => toggleComments(post.id)}
                    aria-expanded={isCommentsOpen}
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border transition-colors"
                    style={{
                      backgroundColor: isCommentsOpen ? 'var(--ar-primary-soft)' : 'var(--ar-surface-muted)',
                      borderColor: isCommentsOpen ? 'var(--ar-primary)' : 'var(--ar-border)',
                      color: isCommentsOpen ? 'var(--ar-primary-ink)' : 'var(--ar-text)',
                    }}
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>{isAr ? 'التعليقات' : 'Comments'}</span>
                    {typeof commentsCountDisplay === 'number' && (
                      <span className="font-mono tabular-nums text-[11px] opacity-85">
                        ({formatCompactNumber(commentsCountDisplay)})
                      </span>
                    )}
                    {isCommentsOpen ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                {/* Inline Expandable Comment Thread */}
                {isCommentsOpen && (
                  <ExpandableCommentThread
                    post={post}
                    lang={lang}
                    canManage={canManage}
                    onToast={onToast}
                    onCommentCountDelta={handleCommentCountDelta}
                  />
                )}
              </article>
            );
          })}

          {hasMore && (
            <div className="pt-2 flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void fetchWall({ offset: posts.length, append: true })}
                className="ar-btn-secondary px-5 py-2.5 rounded-xl text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isAr ? 'تحميل المزيد من المنشورات' : 'Load More Posts'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {showYouTubeUpload && youtubeAccounts.length > 0 && (
        <YouTubeUploadModal
          youtubeAccounts={youtubeAccounts}
          lang={lang}
          onClose={() => setShowYouTubeUpload(false)}
          onUploaded={() => {
            void fetchWall({ offset: 0, append: false });
          }}
          onToast={onToast}
        />
      )}
    </div>
  );
}
