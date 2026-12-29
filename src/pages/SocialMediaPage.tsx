import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Inbox,
  LayoutGrid,
  Link2,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Unlink,
  Video,
  X,
  XCircle,
} from 'lucide-react';
import type {
  SocialAccountPublic,
  SocialPlatform,
  SocialPublishedPostRecord,
  SocialSyncLogRecord,
  SocialWebhookEventRecord,
} from '../types.ts';
import type { Lang, PageKey } from '../lib/i18n.ts';
import {
  socialApi,
  type ExtendedSocialOverview,
  type MultiPublishResultItem,
  type SocialCommentItem,
  type SocialInsightItem,
  type SocialOAuthFlow,
  type SocialPostItem,
} from '../lib/socialApi.ts';
import { PlatformIcon } from '../components/PlatformBadge.tsx';

interface SocialMediaPageProps {
  tenantId: string;
  lang: Lang;
  onNavigate: (page: PageKey) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

type CenterTab = 'overview' | 'accounts' | 'publishing' | 'published' | 'comments';

const PLATFORM_ACCENT: Record<SocialPlatform, string> = {
  facebook: '#1877F2',
  instagram: '#E1306C',
  tiktok: '#111111',
};

function formatDate(iso: string | undefined, isAr: boolean): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(isAr ? 'ar-EG' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' });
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
  return 'TikTok';
}

function getExpiryNotice(tokenExpiresAt: string | undefined, isAr: boolean) {
  if (!tokenExpiresAt) return null;
  const ms = new Date(tokenExpiresAt).getTime();
  if (!Number.isFinite(ms)) return null;
  const daysLeft = Math.ceil((ms - Date.now()) / 86_400_000);
  if (daysLeft <= 0) {
    return {
      tone: 'danger' as const,
      text: isAr ? 'انتهت صلاحية الرمز' : 'Token expired',
    };
  }
  if (daysLeft <= 7) {
    return {
      tone: 'warning' as const,
      text: isAr ? `ينتهي خلال ${daysLeft} يوم` : `Expires in ${daysLeft}d`,
    };
  }
  return {
    tone: 'ok' as const,
    text: isAr ? `صالح (${daysLeft} يوم)` : `Valid (${daysLeft}d)`,
  };
}

function statusMeta(status: SocialAccountPublic['status'], isAr: boolean) {
  if (status === 'connected') {
    return {
      label: isAr ? 'متصل' : 'Connected',
      color: 'var(--ar-success)',
      bg: 'var(--ar-success-soft)',
      Icon: CheckCircle2,
    };
  }
  if (status === 'needs_reauth') {
    return {
      label: isAr ? 'يتطلب إعادة ربط' : 'Needs Re-auth',
      color: 'var(--ar-warning)',
      bg: 'var(--ar-warning-soft)',
      Icon: AlertTriangle,
    };
  }
  if (status === 'error') {
    return {
      label: isAr ? 'خطأ' : 'Error',
      color: 'var(--ar-danger)',
      bg: 'var(--ar-danger-soft)',
      Icon: XCircle,
    };
  }
  return {
    label: isAr ? 'غير متصل' : 'Disconnected',
    color: 'var(--ar-text-muted)',
    bg: 'var(--ar-surface-muted)',
    Icon: Unlink,
  };
}

export function SocialMediaPage({ tenantId, lang, onNavigate, onToast }: SocialMediaPageProps) {
  const isAr = lang === 'ar';

  const [tab, setTab] = useState<CenterTab>('overview');
  const [overview, setOverview] = useState<ExtendedSocialOverview | null>(null);
  const [logs, setLogs] = useState<SocialSyncLogRecord[]>([]);
  const [webhookEvents, setWebhookEvents] = useState<SocialWebhookEventRecord[]>([]);
  const [publishedPosts, setPublishedPosts] = useState<SocialPublishedPostRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [connecting, setConnecting] = useState<SocialOAuthFlow | null>(null);
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const [showLegacyIgOption, setShowLegacyIgOption] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState<SocialAccountPublic | null>(null);
  const [managingAccount, setManagingAccount] = useState<SocialAccountPublic | null>(null);
  const [manageInsights, setManageInsights] = useState<SocialInsightItem[]>([]);
  const [manageInsightsNote, setManageInsightsNote] = useState<string | null>(null);
  const [manageInsightsLoading, setManageInsightsLoading] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Publishing composer state
  const [pubCaption, setPubCaption] = useState('');
  const [pubMediaType, setPubMediaType] = useState<'image' | 'video' | 'link' | 'text'>('image');
  const [pubMediaUrl, setPubMediaUrl] = useState('');
  const [pubLinkUrl, setPubLinkUrl] = useState('');
  const [pubTikTokMode, setPubTikTokMode] = useState<'draft' | 'direct'>('draft');
  const [pubTikTokPrivacy, setPubTikTokPrivacy] = useState<'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY'>('SELF_ONLY');
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [publishResults, setPublishResults] = useState<MultiPublishResultItem[] | null>(null);

  // Published Posts filter & detail modal
  const [postStatusFilter, setPostStatusFilter] = useState<'all' | 'published' | 'failed'>('all');
  const [postPlatformFilter, setPostPlatformFilter] = useState<'all' | SocialPlatform>('all');
  const [detailPost, setDetailPost] = useState<SocialPublishedPostRecord | null>(null);
  const [liveFeedAccountId, setLiveFeedAccountId] = useState<string>('');
  const [liveFeedPosts, setLiveFeedPosts] = useState<SocialPostItem[]>([]);
  const [liveFeedLoading, setLiveFeedLoading] = useState(false);

  // Comments & Inbox state
  const [commentAccountId, setCommentAccountId] = useState<string>('');
  const [commentAccountPosts, setCommentAccountPosts] = useState<SocialPostItem[]>([]);
  const [selectedCommentPostId, setSelectedCommentPostId] = useState<string>('');
  const [comments, setComments] = useState<SocialCommentItem[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyingId, setReplyingId] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [ov, lg, wh, pub] = await Promise.all([
        socialApi.getOverview(),
        socialApi.getLogs(40).catch(() => ({ logs: [] })),
        socialApi.getWebhookEvents(40).catch(() => ({ events: [] })),
        socialApi.getPublishedPosts(120).catch(() => ({ posts: [] })),
      ]);
      setOverview(ov);
      setLogs(lg.logs);
      setWebhookEvents(wh.events);
      setPublishedPosts(pub.posts);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر تحميل مركز السوشيال ميديا.'
            : 'Failed to load Social Media Center.'
      );
    } finally {
      setLoading(false);
    }
  }, [isAr]);

  useEffect(() => {
    void loadData();
  }, [tenantId, loadData]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as { type?: string; platform?: SocialPlatform; connectedCount?: number; error?: string };
      if (!data?.type) return;
      if (data.type === 'SOCIAL_OAUTH_SUCCESS') {
        setConnecting(null);
        onToast(
          isAr
            ? `تم ربط ${data.connectedCount || 1} حساب بنجاح.`
            : `Connected ${data.connectedCount || 1} account(s) successfully.`
        );
        void loadData(true);
      } else if (data.type === 'SOCIAL_OAUTH_ERROR') {
        setConnecting(null);
        onToast(data.error || (isAr ? 'فشل الربط.' : 'Connection failed.'), 'err');
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
    };
  }, [isAr, loadData, onToast]);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      onToast(isAr ? 'تعذر النسخ.' : 'Copy failed.', 'err');
    }
  };

  const handleConnect = async (flow: SocialOAuthFlow) => {
    setConnecting(flow);
    try {
      const res = await socialApi.startOAuth(flow);
      if (flow === 'instagram_login') {
        const parsed = new URL(res.url);
        const cb = (parsed.searchParams.get('redirect_uri') || '').trim().replace(/\/+$/, '');
        if (
          parsed.host !== 'www.instagram.com' ||
          parsed.pathname !== '/oauth/authorize' ||
          cb.endsWith('/api/v1/social/oauth/callback/instagram')
        ) {
          throw new Error(
            isAr
              ? 'تم إيقاف الربط لأن الخادم أعاد رابط OAuth غير صحيح لمسار Instagram Login.'
              : 'Blocked unexpected OAuth redirect: Instagram Login must use www.instagram.com/oauth/authorize with /callback/instagram_login.'
          );
        }
      }
      const popup = window.open(res.url, `marka_oauth_${flow}`, 'width=640,height=740');
      if (!popup) {
        setConnecting(null);
        onToast(
          isAr
            ? 'تم حظر النافذة المنبثقة. اسمح بالنوافذ المنبثقة لهذا الموقع وحاول مجدداً.'
            : 'Popup was blocked. Allow popups for this site and try again.',
          'err'
        );
        return;
      }
      popupRef.current = popup;
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = window.setInterval(() => {
        if (popup.closed) {
          if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
          setConnecting(null);
          void loadData(true);
        }
      }, 600);
    } catch (err) {
      setConnecting(null);
      onToast(err instanceof Error ? err.message : 'OAuth start failed.', 'err');
    }
  };

  const handleAccountAction = async (
    account: SocialAccountPublic,
    action: 'refresh' | 'sync' | 'subscribe' | 'disconnect'
  ) => {
    setBusyAccountId(account.id);
    try {
      if (action === 'refresh') {
        await socialApi.refreshAccount(account.id);
        onToast(isAr ? 'تم تحديث/التحقق من الرمز.' : 'Token refreshed/verified.');
      } else if (action === 'sync') {
        await socialApi.syncAccount(account.id);
        onToast(isAr ? 'تمت مزامنة الحساب.' : 'Account synced.');
      } else if (action === 'subscribe') {
        const res = await socialApi.subscribeAccountWebhooks(account.id);
        onToast(
          res.subscribed
            ? isAr
              ? 'تم تفعيل اشتراك Webhook بنجاح.'
              : 'Webhook subscription confirmed.'
            : isAr
              ? 'لم يؤكد المزوّد تفعيل الاشتراك.'
              : 'Provider did not confirm webhook subscription.',
          res.subscribed ? 'ok' : 'err'
        );
      } else {
        await socialApi.disconnectAccount(account.id);
        setConfirmDisconnect(null);
        if (managingAccount?.id === account.id) setManagingAccount(null);
        onToast(isAr ? 'تم فصل الحساب وحذف الرموز المشفرة.' : 'Account disconnected and tokens cleared.');
      }
      await loadData(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Action failed.', 'err');
    } finally {
      setBusyAccountId(null);
    }
  };

  const openManageModal = async (account: SocialAccountPublic) => {
    setManagingAccount(account);
    setManageInsights([]);
    setManageInsightsNote(null);
    if (account.status === 'connected') {
      setManageInsightsLoading(true);
      try {
        const res = await socialApi.getInsights(account.id);
        setManageInsights(res.metrics);
        setManageInsightsNote(res.note || null);
      } catch (err) {
        setManageInsightsNote(err instanceof Error ? err.message : isAr ? 'تعذر جلب الإحصاءات.' : 'Unable to load insights.');
      } finally {
        setManageInsightsLoading(false);
      }
    }
  };

  const connectedAccounts = useMemo(
    () => (overview?.accounts || []).filter((a) => a.status === 'connected'),
    [overview]
  );

  const commentEligibleAccounts = useMemo(
    () => connectedAccounts.filter((a) => a.platform !== 'tiktok'),
    [connectedAccounts]
  );

  const stats = useMemo(() => {
    const all = overview?.accounts || [];
    const connected = all.filter((a) => a.status === 'connected');
    return {
      totalConnected: connected.length,
      facebook: connected.filter((a) => a.platform === 'facebook').length,
      instagram: connected.filter((a) => a.platform === 'instagram').length,
      instagramLogin: connected.filter((a) => a.accountType === 'instagram_login').length,
      instagramLegacy: connected.filter((a) => a.accountType === 'instagram_business').length,
      tiktok: connected.filter((a) => a.platform === 'tiktok').length,
    };
  }, [overview]);

  const filteredPublished = useMemo(() => {
    return publishedPosts.filter((p) => {
      if (postStatusFilter !== 'all' && p.status !== postStatusFilter) return false;
      if (postPlatformFilter !== 'all' && p.platform !== postPlatformFilter) return false;
      return true;
    });
  }, [publishedPosts, postStatusFilter, postPlatformFilter]);

  const handleToggleAccountSelection = (id: string) => {
    setSelectedAccountIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const getAccountMediaWarning = (acc: SocialAccountPublic): string | null => {
    if (acc.platform === 'tiktok' && pubMediaType !== 'video' && pubMediaType !== 'image') {
      return isAr
        ? 'TikTok يدعم نشر الفيديو أو الصور (JPEG/WebP) برابط HTTPS على نطاق موثق'
        : 'TikTok supports HTTPS video or JPEG/WebP photo URLs on a verified domain';
    }
    if (acc.accountType === 'instagram_business' && pubMediaType !== 'image') {
      return isAr
        ? 'إنستغرام (عبر Facebook) يدعم رابط صورة عام فقط هنا'
        : 'Legacy Instagram (FB) requires a public image URL';
    }
    if (acc.accountType === 'instagram_login' && pubMediaType !== 'image' && pubMediaType !== 'video') {
      return isAr
        ? 'إنستغرام يتطلب صورة أو فيديو برابط عام'
        : 'Instagram requires a public image or video URL';
    }
    return null;
  };

  const handlePublishMulti = async () => {
    if (selectedAccountIds.length === 0) {
      onToast(isAr ? 'اختر حساباً واحداً على الأقل للنشر.' : 'Select at least one account.', 'err');
      return;
    }
    if (pubMediaType === 'image' && !pubMediaUrl.trim()) {
      onToast(isAr ? 'أدخل رابط الصورة العام (HTTPS).' : 'Enter a public HTTPS image URL.', 'err');
      return;
    }
    if (pubMediaType === 'video' && !pubMediaUrl.trim()) {
      onToast(isAr ? 'أدخل رابط الفيديو العام (HTTPS).' : 'Enter a public HTTPS video URL.', 'err');
      return;
    }
    if (pubMediaType === 'text' && !pubCaption.trim()) {
      onToast(isAr ? 'اكتب نص المنشور.' : 'Write a post caption.', 'err');
      return;
    }

    setPublishing(true);
    setPublishResults(null);
    try {
      const res = await socialApi.publishMulti({
        accountIds: selectedAccountIds,
        caption: pubCaption.trim() || undefined,
        imageUrl: pubMediaType === 'image' ? pubMediaUrl.trim() : undefined,
        videoUrl: pubMediaType === 'video' ? pubMediaUrl.trim() : undefined,
        link: pubMediaType === 'link' ? pubLinkUrl.trim() : undefined,
        mode: pubTikTokMode,
        privacyLevel: pubTikTokPrivacy,
      });
      setPublishResults(res.results);
      if (res.okCount > 0) {
        onToast(
          isAr
            ? `تم النشر على ${res.okCount} حساب${res.failCount > 0 ? ` وفشل ${res.failCount}` : ''}.`
            : `Published to ${res.okCount} account(s)${res.failCount > 0 ? `, ${res.failCount} failed` : ''}.`
        );
      } else {
        onToast(isAr ? 'فشل النشر على جميع الحسابات المحددة.' : 'Publishing failed for all selected accounts.', 'err');
      }
      await loadData(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Publishing failed.', 'err');
    } finally {
      setPublishing(false);
    }
  };

  const handleLoadLiveFeed = async (accountId: string) => {
    setLiveFeedAccountId(accountId);
    setLiveFeedPosts([]);
    if (!accountId) return;
    setLiveFeedLoading(true);
    try {
      const res = await socialApi.getPosts(accountId, 12);
      setLiveFeedPosts(res.posts);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load live feed.', 'err');
    } finally {
      setLiveFeedLoading(false);
    }
  };

  const handleLoadAccountPostsForComments = async (accountId: string) => {
    setCommentAccountId(accountId);
    setSelectedCommentPostId('');
    setComments([]);
    setCommentAccountPosts([]);
    if (!accountId) return;
    setCommentsLoading(true);
    try {
      const res = await socialApi.getPosts(accountId, 12);
      setCommentAccountPosts(res.posts);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load posts.', 'err');
    } finally {
      setCommentsLoading(false);
    }
  };

  const handleLoadComments = async (accountId: string, objectId: string) => {
    setSelectedCommentPostId(objectId);
    setComments([]);
    if (!accountId || !objectId) return;
    setCommentsLoading(true);
    try {
      const res = await socialApi.getComments(accountId, objectId);
      setComments(res.comments);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load comments.', 'err');
    } finally {
      setCommentsLoading(false);
    }
  };

  const handleReplyComment = async (commentId: string) => {
    const text = (replyDrafts[commentId] || '').trim();
    if (!commentAccountId || !text) return;
    setReplyingId(commentId);
    try {
      await socialApi.replyComment(commentAccountId, commentId, text);
      setReplyDrafts((prev) => ({ ...prev, [commentId]: '' }));
      onToast(isAr ? 'تم إرسال الرد على التعليق.' : 'Reply posted.');
      if (selectedCommentPostId) {
        await handleLoadComments(commentAccountId, selectedCommentPostId);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Reply failed.', 'err');
    } finally {
      setReplyingId(null);
    }
  };

  if (loading && !overview) {
    return (
      <div className="p-6 flex items-center justify-center gap-2 text-sm" style={{ color: 'var(--ar-text-muted)' }}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isAr ? 'جاري تحميل مركز السوشيال ميديا...' : 'Loading Social Media Center...'}</span>
      </div>
    );
  }

  if (error || !overview) {
    return (
      <div className="p-6">
        <div className="ar-surface rounded-xl p-6 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--ar-danger)' }} />
          <div className="space-y-2">
            <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
              {error || (isAr ? 'تعذر تحميل البيانات.' : 'Unable to load Social Media data.')}
            </div>
            <button
              type="button"
              onClick={() => void loadData()}
              className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
            >
              {isAr ? 'إعادة المحاولة' : 'Retry'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const fbInfo = overview.platforms.find((p) => p.platform === 'facebook')!;
  const igLegacyInfo = overview.platforms.find((p) => p.platform === 'instagram')!;
  const ttInfo = overview.platforms.find((p) => p.platform === 'tiktok')!;
  const igLoginReady = Boolean(overview.instagramLoginConfigured);
  const igLoginMissing = overview.instagramLoginMissingConfig || [];
  const canManage = overview.canManage;

  const tabs: Array<{ id: CenterTab; label: string; icon: typeof LayoutGrid }> = [
    { id: 'overview', label: isAr ? 'نظرة عامة' : 'Overview', icon: LayoutGrid },
    { id: 'accounts', label: isAr ? 'الحسابات' : 'Accounts', icon: Link2 },
    { id: 'publishing', label: isAr ? 'النشر' : 'Publishing', icon: Send },
    { id: 'published', label: isAr ? 'المنشورات' : 'Published Posts', icon: ImageIcon },
    { id: 'comments', label: isAr ? 'التعليقات والرسائل' : 'Comments & Inbox', icon: MessageSquare },
  ];

  const previewAccount =
    connectedAccounts.find((a) => selectedAccountIds.includes(a.id)) || connectedAccounts[0] || null;

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-[1440px] mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'مركز إدارة السوشيال ميديا' : 'Social Media Center'}
          </h1>
          <p className="text-xs mt-1" style={{ color: 'var(--ar-text-secondary)' }}>
            {isAr
              ? 'إدارة صفحات فيسبوك وحسابات إنستغرام (Instagram Login المستقل والربط القديم عبر فيسبوك) وحسابات تيك توك والنشر الموحد.'
              : 'Manage Facebook Pages, Instagram accounts (independent Instagram Login & legacy Facebook-linked), TikTok, and unified publishing.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('inbox')}
            className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <Inbox className="w-3.5 h-3.5" />
            <span>{isAr ? 'صندوق المحادثات الموحد' : 'Unified Inbox'}</span>
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => setTab('publishing')}
              className="ar-btn-primary px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isAr ? 'منشور جديد' : 'New Post'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadData(true)}
            title={isAr ? 'تحديث' : 'Refresh'}
            className="ar-btn-secondary p-2 rounded-lg cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Sub Navigation Tabs */}
      <div className="ar-surface rounded-xl p-1.5 flex flex-wrap gap-1">
        {tabs.map(({ id, label, icon: Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className="flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer transition-colors"
              style={
                active
                  ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }
                  : { color: 'var(--ar-text-secondary)' }
              }
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
              {id === 'accounts' && (
                <span className="font-mono text-[10px] opacity-80">{stats.totalConnected}</span>
              )}
              {id === 'published' && publishedPosts.length > 0 && (
                <span className="font-mono text-[10px] opacity-80">{publishedPosts.length}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Read-only notice */}
      {!canManage && (
        <div
          className="rounded-lg px-4 py-2.5 border text-xs flex items-center gap-2"
          style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
        >
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>
            {isAr
              ? 'وضع القراءة فقط: لا تملك صلاحية settings:manage لربط الحسابات أو فصلها أو النشر.'
              : 'Read-only access: settings:manage permission is required to connect, disconnect, or publish.'}
          </span>
        </div>
      )}

      {/* ==================== TAB 1: OVERVIEW ==================== */}
      {tab === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { label: isAr ? 'إجمالي المتصل' : 'Total Connected', value: stats.totalConnected, accent: 'var(--ar-primary)' },
              { label: 'Facebook', value: stats.facebook, accent: PLATFORM_ACCENT.facebook },
              {
                label: 'Instagram',
                value: stats.instagram,
                accent: PLATFORM_ACCENT.instagram,
                sub:
                  stats.instagram > 0
                    ? isAr
                      ? `${stats.instagramLogin} مستقل · ${stats.instagramLegacy} عبر FB`
                      : `${stats.instagramLogin} IG Login · ${stats.instagramLegacy} FB-linked`
                    : undefined,
              },
              { label: 'TikTok', value: stats.tiktok, accent: PLATFORM_ACCENT.tiktok },
            ].map((card) => (
              <div key={card.label} className="ar-surface rounded-xl p-4 space-y-1">
                <div className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {card.label}
                </div>
                <div className="text-2xl font-bold font-mono tabular-nums" style={{ color: card.accent }}>
                  {card.value}
                </div>
                {card.sub && (
                  <div className="text-[10px]" style={{ color: 'var(--ar-text-secondary)' }}>
                    {card.sub}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Connected Accounts Summary */}
            <div className="ar-surface rounded-xl overflow-hidden lg:col-span-2">
              <div className="px-4 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--ar-border)' }}>
                <span className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'حالة الحسابات المتصلة' : 'Connected Accounts Status'}
                </span>
                <button
                  type="button"
                  onClick={() => setTab('accounts')}
                  className="text-xs font-semibold cursor-pointer"
                  style={{ color: 'var(--ar-primary)' }}
                >
                  {isAr ? 'إدارة الكل' : 'Manage All'}
                </button>
              </div>
              {overview.accounts.length === 0 ? (
                <div className="p-8 text-center space-y-3">
                  <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr
                      ? 'لا توجد حسابات مرتبطة بعد. ابدأ بربط Facebook أو Instagram Login أو TikTok.'
                      : 'No social accounts connected yet. Connect Facebook, Instagram Login, or TikTok to get started.'}
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => setTab('accounts')}
                      className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                    >
                      {isAr ? 'ربط حساب الآن' : 'Connect Account'}
                    </button>
                  )}
                </div>
              ) : (
                <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  {overview.accounts.slice(0, 8).map((acc) => {
                    const sm = statusMeta(acc.status, isAr);
                    const exp = getExpiryNotice(acc.tokenExpiresAt, isAr);
                    return (
                      <div key={acc.id} className="px-4 py-3 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          {acc.avatarUrl ? (
                            <img
                              src={acc.avatarUrl}
                              alt={acc.accountName}
                              referrerPolicy="no-referrer"
                              className="w-8 h-8 rounded-full object-cover shrink-0"
                            />
                          ) : (
                            <span
                              className="w-8 h-8 rounded-full flex items-center justify-center text-white shrink-0"
                              style={{ backgroundColor: PLATFORM_ACCENT[acc.platform] }}
                            >
                              <PlatformIcon platform={acc.platform} className="w-4 h-4" />
                            </span>
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                              {acc.accountName}
                            </div>
                            <div className="text-[11px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                              {getAccountTypeLabel(acc, isAr)}
                              {acc.username ? ` · @${acc.username}` : ''}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {exp && (
                            <span
                              className="hidden sm:inline text-[10px] px-1.5 py-0.5 rounded font-medium"
                              style={{
                                backgroundColor:
                                  exp.tone === 'danger'
                                    ? 'var(--ar-danger-soft)'
                                    : exp.tone === 'warning'
                                      ? 'var(--ar-warning-soft)'
                                      : 'var(--ar-surface-muted)',
                                color:
                                  exp.tone === 'danger'
                                    ? 'var(--ar-danger)'
                                    : exp.tone === 'warning'
                                      ? 'var(--ar-warning)'
                                      : 'var(--ar-text-secondary)',
                              }}
                            >
                              {exp.text}
                            </span>
                          )}
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold"
                            style={{ backgroundColor: sm.bg, color: sm.color }}
                          >
                            <sm.Icon className="w-3 h-3" />
                            {sm.label}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Recent Activity & Quick Actions */}
            <div className="space-y-4">
              <div className="ar-surface rounded-xl p-4 space-y-2.5">
                <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'اختصارات سريعة' : 'Quick Actions'}
                </div>
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => setTab('accounts')}
                    className="ar-btn-secondary w-full px-3 py-2 rounded-lg text-xs font-medium flex items-center justify-between cursor-pointer"
                  >
                    <span>{isAr ? 'ربط وإدارة الحسابات' : 'Connect & Manage Accounts'}</span>
                    <Link2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('publishing')}
                    className="ar-btn-secondary w-full px-3 py-2 rounded-lg text-xs font-medium flex items-center justify-between cursor-pointer"
                  >
                    <span>{isAr ? 'إنشاء ونشر منشور' : 'Compose & Publish Post'}</span>
                    <Send className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('comments')}
                    className="ar-btn-secondary w-full px-3 py-2 rounded-lg text-xs font-medium flex items-center justify-between cursor-pointer"
                  >
                    <span>{isAr ? 'متابعة التعليقات' : 'Review Comments'}</span>
                    <MessageSquare className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="ar-surface rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b text-sm font-semibold" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                  {isAr ? 'آخر المنشورات' : 'Recent Posts'}
                </div>
                {publishedPosts.length === 0 ? (
                  <div className="p-4 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'لا توجد منشورات مسجلة بعد.' : 'No posts published yet.'}
                  </div>
                ) : (
                  <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                    {publishedPosts.slice(0, 4).map((p) => (
                      <div
                        key={p.id}
                        onClick={() => setDetailPost(p)}
                        className="px-4 py-2.5 flex items-center justify-between gap-2 cursor-pointer hover:bg-[var(--ar-surface-muted)]"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                            {p.caption || p.mediaUrl || p.link || `(${p.mediaType})`}
                          </div>
                          <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                            {p.accountName} · {formatDate(p.createdAt, isAr)}
                          </div>
                        </div>
                        <span
                          className="text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0"
                          style={{
                            backgroundColor: p.status === 'published' ? 'var(--ar-success-soft)' : 'var(--ar-danger-soft)',
                            color: p.status === 'published' ? 'var(--ar-success)' : 'var(--ar-danger)',
                          }}
                        >
                          {p.status === 'published' ? (isAr ? 'منشور' : 'Published') : isAr ? 'فشل' : 'Failed'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Recent Sync & Webhook Logs */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="ar-surface rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b text-xs font-semibold" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                {isAr ? 'آخر أنشطة المزامنة' : 'Recent Sync Activity'}
              </div>
              {logs.length === 0 ? (
                <div className="p-5 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'لا توجد سجلات بعد.' : 'No sync activity yet.'}
                </div>
              ) : (
                <div className="divide-y max-h-[260px] overflow-y-auto" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  {logs.slice(0, 12).map((l) => (
                    <div key={l.id} className="px-4 py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0 truncate">
                        <span className="font-semibold uppercase text-[10px] me-2" style={{ color: PLATFORM_ACCENT[l.platform] }}>
                          {l.platform}
                        </span>
                        <span style={{ color: 'var(--ar-text)' }}>{l.message}</span>
                      </div>
                      <span
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0"
                        style={{
                          backgroundColor: l.status === 'ok' ? 'var(--ar-success-soft)' : l.status === 'failed' ? 'var(--ar-danger-soft)' : 'var(--ar-warning-soft)',
                          color: l.status === 'ok' ? 'var(--ar-success)' : l.status === 'failed' ? 'var(--ar-danger)' : 'var(--ar-warning)',
                        }}
                      >
                        {l.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="ar-surface rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b text-xs font-semibold" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                {isAr ? 'أحدث أحداث Webhook' : 'Recent Webhook Events'}
              </div>
              {webhookEvents.length === 0 ? (
                <div className="p-5 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'لم تصل أحداث Webhook بعد.' : 'No webhook events received yet.'}
                </div>
              ) : (
                <div className="divide-y max-h-[260px] overflow-y-auto" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  {webhookEvents.slice(0, 12).map((ev) => (
                    <div key={ev.id} className="px-4 py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0 truncate">
                        <span className="font-semibold uppercase text-[10px] me-2" style={{ color: PLATFORM_ACCENT[ev.platform] }}>
                          {ev.platform}
                        </span>
                        <span className="font-mono text-[11px]" style={{ color: 'var(--ar-text)' }}>{ev.eventType}</span>
                        {ev.detail && (
                          <span className="text-[10px] ms-2" style={{ color: 'var(--ar-text-muted)' }}>{ev.detail}</span>
                        )}
                      </div>
                      <span className="text-[10px] shrink-0" style={{ color: ev.status === 'processed' ? 'var(--ar-success)' : 'var(--ar-text-muted)' }}>
                        {ev.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 2: ACCOUNTS ==================== */}
      {tab === 'accounts' && (
        <div className="space-y-4">
          {/* Connect Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Facebook Card */}
            <div className="ar-surface rounded-xl p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="w-9 h-9 rounded-lg flex items-center justify-center text-white shrink-0" style={{ backgroundColor: PLATFORM_ACCENT.facebook }}>
                    <PlatformIcon platform="facebook" className="w-4 h-4" />
                  </span>
                  <div>
                    <div className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>Facebook Pages</div>
                    <div className="text-[11px]" style={{ color: fbInfo.configured ? 'var(--ar-success)' : 'var(--ar-warning)' }}>
                      {fbInfo.configured ? (isAr ? 'مهيأ للربط' : 'Ready') : isAr ? 'مفاتيح API ناقصة' : 'Config missing'}
                    </div>
                  </div>
                </div>
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'ربط صفحات فيسبوك عبر Facebook OAuth لرسائل Messenger والتعليقات والنشر والإحصاءات.'
                  : 'Connect Facebook Pages via Facebook OAuth for Messenger DMs, comments, publishing, and insights.'}
              </p>
              {canManage && (
                <button
                  type="button"
                  disabled={!fbInfo.configured || !overview.encryptionConfigured || connecting !== null}
                  onClick={() => void handleConnect('facebook')}
                  className="ar-btn-primary w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {connecting === 'facebook' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ExternalLink className="w-3.5 h-3.5" />}
                  <span>{isAr ? 'ربط Facebook' : 'Connect Facebook'}</span>
                </button>
              )}
              {!fbInfo.configured && fbInfo.missingConfig.length > 0 && (
                <div className="text-[10px] font-mono break-all" dir="ltr" style={{ color: 'var(--ar-warning)' }}>
                  {fbInfo.missingConfig.join(', ')}
                </div>
              )}
            </div>

            {/* New Independent Instagram Login Card */}
            <div className="ar-surface rounded-xl p-4 space-y-3" style={{ borderColor: 'var(--ar-primary)' }}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="w-9 h-9 rounded-lg flex items-center justify-center text-white shrink-0" style={{ backgroundColor: PLATFORM_ACCENT.instagram }}>
                    <PlatformIcon platform="instagram" className="w-4 h-4" />
                  </span>
                  <div>
                    <div className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>Instagram</div>
                    <div className="text-[11px]" style={{ color: igLoginReady ? 'var(--ar-success)' : 'var(--ar-warning)' }}>
                      {igLoginReady
                        ? isAr ? 'Instagram Login جاهز' : 'Instagram Login Ready'
                        : isAr ? 'مفاتيح IG Login ناقصة' : 'IG Login config missing'}
                    </div>
                  </div>
                </div>
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'ربط مستقل عبر Instagram Login الرسمي (graph.instagram.com) بدون الحاجة لصفحة فيسبوك.'
                  : 'Independent official Instagram Login (graph.instagram.com) — no Facebook Page required.'}
              </p>
              {canManage && (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    disabled={!igLoginReady || !overview.encryptionConfigured || connecting !== null}
                    onClick={() => void handleConnect('instagram_login')}
                    className="ar-btn-primary w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {connecting === 'instagram_login' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ExternalLink className="w-3.5 h-3.5" />}
                    <span>{isAr ? 'ربط Instagram' : 'Connect Instagram'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowLegacyIgOption((v) => !v)}
                    className="w-full text-[10px] font-medium cursor-pointer text-center py-0.5"
                    style={{ color: 'var(--ar-text-muted)' }}
                  >
                    {showLegacyIgOption
                      ? isAr ? 'إخفاء الربط القديم عبر Facebook' : 'Hide legacy Facebook-linked option'
                      : isAr ? 'ربط Instagram قديم عبر صفحة Facebook؟' : 'Need legacy Facebook Page IG login?'}
                  </button>
                  {showLegacyIgOption && (
                    <button
                      type="button"
                      disabled={!igLegacyInfo.configured || !overview.encryptionConfigured || connecting !== null}
                      onClick={() => void handleConnect('instagram')}
                      className="ar-btn-secondary w-full px-3 py-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {connecting === 'instagram' ? <Loader2 className="w-3 h-3 animate-spin" /> : <ExternalLink className="w-3 h-3" />}
                      <span>{isAr ? 'Instagram عبر Facebook (القديم)' : 'Instagram via Facebook (Legacy)'}</span>
                    </button>
                  )}
                </div>
              )}
              {!igLoginReady && igLoginMissing.length > 0 && (
                <div className="text-[10px] font-mono break-all" dir="ltr" style={{ color: 'var(--ar-warning)' }}>
                  {igLoginMissing.join(', ')}
                </div>
              )}
            </div>

            {/* TikTok Card */}
            <div className="ar-surface rounded-xl p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="w-9 h-9 rounded-lg flex items-center justify-center text-white shrink-0" style={{ backgroundColor: PLATFORM_ACCENT.tiktok }}>
                    <PlatformIcon platform="tiktok" className="w-4 h-4" />
                  </span>
                  <div>
                    <div className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>TikTok</div>
                    <div className="text-[11px]" style={{ color: ttInfo.configured ? 'var(--ar-success)' : 'var(--ar-warning)' }}>
                      {ttInfo.configured ? (isAr ? 'مهيأ للربط' : 'Ready') : isAr ? 'مفاتيح API ناقصة' : 'Config missing'}
                    </div>
                  </div>
                </div>
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'ربط حساب TikTok الرسمي لعرض الملف والفيديوهات ونشر الفيديو فقط (لا يتوفر API للرسائل أو التعليقات).'
                  : 'Official Login Kit & video publishing only (no official DM or comments API exposed).'}
              </p>
              {canManage && (
                <button
                  type="button"
                  disabled={!ttInfo.configured || !overview.encryptionConfigured || connecting !== null}
                  onClick={() => void handleConnect('tiktok')}
                  className="ar-btn-primary w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {connecting === 'tiktok' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ExternalLink className="w-3.5 h-3.5" />}
                  <span>{isAr ? 'ربط TikTok' : 'Connect TikTok'}</span>
                </button>
              )}
              {!ttInfo.configured && ttInfo.missingConfig.length > 0 && (
                <div className="text-[10px] font-mono break-all" dir="ltr" style={{ color: 'var(--ar-warning)' }}>
                  {ttInfo.missingConfig.join(', ')}
                </div>
              )}
            </div>
          </div>

          {/* Connected Accounts Grid */}
          <div className="ar-surface rounded-xl overflow-hidden">
            <div className="px-5 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--ar-border)' }}>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'الحسابات المرتبطة' : 'Connected Accounts'}
              </h2>
              <span className="font-mono text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {overview.accounts.length}
              </span>
            </div>

            {overview.accounts.length === 0 ? (
              <div className="p-8 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'لا توجد حسابات مرتبطة حالياً.'
                  : 'No connected accounts yet.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 p-4">
                {overview.accounts.map((acc) => {
                  const sm = statusMeta(acc.status, isAr);
                  const exp = getExpiryNotice(acc.tokenExpiresAt, isAr);
                  const isBusy = busyAccountId === acc.id;
                  const grantedCount = acc.permissions.filter((p) => p.granted).length;
                  const reconnectFlow: SocialOAuthFlow =
                    acc.accountType === 'instagram_login' ? 'instagram_login' : acc.platform;

                  return (
                    <div
                      key={acc.id}
                      className="rounded-xl border p-4 space-y-3"
                      style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface)' }}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          {acc.avatarUrl ? (
                            <img
                              src={acc.avatarUrl}
                              alt={acc.accountName}
                              referrerPolicy="no-referrer"
                              className="w-11 h-11 rounded-full object-cover shrink-0"
                            />
                          ) : (
                            <span
                              className="w-11 h-11 rounded-full flex items-center justify-center text-white shrink-0"
                              style={{ backgroundColor: PLATFORM_ACCENT[acc.platform] }}
                            >
                              <PlatformIcon platform={acc.platform} className="w-5 h-5" />
                            </span>
                          )}
                          <div className="min-w-0">
                            <div className="text-sm font-bold truncate" style={{ color: 'var(--ar-text)' }}>
                              {acc.accountName}
                            </div>
                            <div className="text-[11px] font-mono truncate" style={{ color: 'var(--ar-text-muted)' }}>
                              {acc.username ? `@${acc.username} · ` : ''}ID: {acc.providerAccountId}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[10px]">
                              <span
                                className="px-1.5 py-0.5 rounded font-semibold"
                                style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                              >
                                {getAccountTypeLabel(acc, isAr)}
                              </span>
                              <span
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-semibold"
                                style={{ backgroundColor: sm.bg, color: sm.color }}
                              >
                                <sm.Icon className="w-3 h-3" />
                                {sm.label}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px]" style={{ color: 'var(--ar-text-secondary)' }}>
                        <span>
                          {isAr
                            ? `الصلاحيات: ${grantedCount}/${acc.permissions.length}`
                            : `Scopes: ${grantedCount}/${acc.permissions.length}`}
                        </span>
                        <span>·</span>
                        <span>
                          {isAr ? 'آخر مزامنة:' : 'Last sync:'} {formatDate(acc.lastSyncAt, isAr)}
                        </span>
                        {exp && (
                          <>
                            <span>·</span>
                            <span
                              style={{
                                color:
                                  exp.tone === 'danger'
                                    ? 'var(--ar-danger)'
                                    : exp.tone === 'warning'
                                      ? 'var(--ar-warning)'
                                      : 'var(--ar-success)',
                              }}
                            >
                              {exp.text}
                            </span>
                          </>
                        )}
                      </div>

                      {acc.providerIdentifiers?.linkedPageName && (
                        <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                          {isAr ? 'صفحة فيسبوك المرتبطة:' : 'Linked Facebook Page:'} {acc.providerIdentifiers.linkedPageName}
                        </div>
                      )}

                      {acc.lastError && (
                        <div className="text-[11px] rounded-md px-2.5 py-1.5" style={{ backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}>
                          {acc.lastError}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                        <button
                          type="button"
                          onClick={() => void openManageModal(acc)}
                          className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                        >
                          {isAr ? 'إدارة' : 'Manage'}
                        </button>
                        {canManage && (
                          <>
                            <button
                              type="button"
                              disabled={connecting !== null}
                              onClick={() => void handleConnect(reconnectFlow)}
                              className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                            >
                              {isAr ? 'إعادة الربط' : 'Reconnect'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAccountAction(acc, 'refresh')}
                              className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                            >
                              {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : isAr ? 'تحديث الرمز' : 'Refresh'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAccountAction(acc, 'sync')}
                              className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                            >
                              {isAr ? 'مزامنة' : 'Sync'}
                            </button>
                            {acc.platform !== 'tiktok' && acc.status === 'connected' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleAccountAction(acc, 'subscribe')}
                                className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                              >
                                {isAr ? 'تفعيل Webhook' : 'Subscribe Webhook'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDisconnect(acc)}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ms-auto"
                              style={{ borderColor: 'var(--ar-danger)', color: 'var(--ar-danger)' }}
                            >
                              {isAr ? 'فصل' : 'Disconnect'}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Exact OAuth Callback & Webhook URLs */}
          <div className="ar-surface rounded-xl p-4 space-y-3">
            <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'روابط OAuth Callback و Webhook' : 'OAuth Callback & Webhook URLs'}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {[
                { key: 'cb_fb', label: 'Facebook OAuth Callback', value: `${window.location.origin}${overview.callbackPaths.facebook}` },
                {
                  key: 'cb_igl',
                  label: 'Instagram Login Callback (New)',
                  value: `${window.location.origin}${overview.instagramLoginCallbackPath || '/api/v1/social/oauth/callback/instagram_login'}`,
                },
                { key: 'cb_ig', label: 'Instagram via Facebook Callback (Legacy)', value: `${window.location.origin}${overview.callbackPaths.instagram}` },
                { key: 'cb_tt', label: 'TikTok OAuth Callback', value: `${window.location.origin}${overview.callbackPaths.tiktok}` },
                { key: 'wh_meta', label: 'Meta / Instagram Webhook URL', value: `${window.location.origin}/api/v1/webhooks/social/meta` },
                { key: 'wh_tt', label: 'TikTok Webhook URL', value: `${window.location.origin}/api/v1/webhooks/social/tiktok` },
              ].map((item) => (
                <div
                  key={item.key}
                  className="rounded-lg p-2.5 border flex items-center justify-between gap-2"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
                >
                  <div className="min-w-0">
                    <div className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
                      {item.label}
                    </div>
                    <code dir="ltr" className="text-[11px] font-mono block truncate text-start mt-0.5" style={{ color: 'var(--ar-text)' }}>
                      {item.value}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy(item.key, item.value)}
                    className="p-1.5 rounded hover:bg-[var(--ar-surface)] cursor-pointer shrink-0"
                  >
                    {copiedKey === item.key ? (
                      <Check className="w-3.5 h-3.5" style={{ color: 'var(--ar-success)' }} />
                    ) : (
                      <Copy className="w-3.5 h-3.5" style={{ color: 'var(--ar-text-muted)' }} />
                    )}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 3: PUBLISHING ==================== */}
      {tab === 'publishing' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="ar-surface rounded-xl p-5 space-y-4 lg:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'إنشاء منشور جديد' : 'Compose New Post'}
              </h2>
              <span className="text-[11px] inline-flex items-center gap-1" style={{ color: 'var(--ar-text-muted)' }}>
                <Clock className="w-3.5 h-3.5" />
                {isAr ? 'نشر فوري عبر API الرسمي' : 'Live publish via official APIs'}
              </span>
            </div>

            {/* Media Type Selector */}
            <div className="flex flex-wrap gap-1.5">
              {([
                ['image', isAr ? 'صورة' : 'Image', ImageIcon],
                ['video', isAr ? 'فيديو / Reel' : 'Video / Reel', Video],
                ['link', isAr ? 'رابط (Facebook)' : 'Link (Facebook)', Link2],
                ['text', isAr ? 'نص (Facebook)' : 'Text (Facebook)', Send],
              ] as const).map(([type, label, Icon]) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setPubMediaType(type)}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 border cursor-pointer"
                  style={{
                    backgroundColor: pubMediaType === type ? 'var(--ar-primary-soft)' : 'transparent',
                    borderColor: pubMediaType === type ? 'var(--ar-primary)' : 'var(--ar-border)',
                    color: pubMediaType === type ? 'var(--ar-primary-ink)' : 'var(--ar-text-secondary)',
                  }}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {/* Caption */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'نص المنشور (Caption)' : 'Caption / Message'}
              </label>
              <textarea
                rows={4}
                value={pubCaption}
                onChange={(e) => setPubCaption(e.target.value)}
                placeholder={isAr ? 'اكتب محتوى المنشور هنا...' : 'Write your post caption here...'}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs resize-y"
              />
            </div>

            {/* Media URL / Link URL */}
            {(pubMediaType === 'image' || pubMediaType === 'video') && (
              <div className="space-y-1.5">
                <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {pubMediaType === 'image'
                    ? isAr ? 'رابط الصورة العام (HTTPS)' : 'Public Image URL (HTTPS)'
                    : isAr ? 'رابط الفيديو العام (HTTPS)' : 'Public Video URL (HTTPS)'}
                </label>
                <input
                  type="url"
                  dir="ltr"
                  value={pubMediaUrl}
                  onChange={(e) => setPubMediaUrl(e.target.value)}
                  placeholder={pubMediaType === 'image' ? 'https://example.com/photo.jpg' : 'https://example.com/video.mp4'}
                  className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono"
                />
                <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'تتطلب واجهات Meta وTikTok الرسمية رابط HTTPS عاماً يمكن لخوادم المنصة تحميله مباشرة (ملفات المرفقات الداخلية المحمية بتسجيل الدخول غير مدعومة للنشر المباشر).'
                    : 'Official Meta and TikTok APIs require a publicly reachable HTTPS URL so the platform can fetch the media directly.'}
                </p>
              </div>
            )}

            {pubMediaType === 'link' && (
              <div className="space-y-1.5">
                <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'رابط الصفحة (URL)' : 'Link URL'}
                </label>
                <input
                  type="url"
                  dir="ltr"
                  value={pubLinkUrl}
                  onChange={(e) => setPubLinkUrl(e.target.value)}
                  placeholder="https://example.com/article"
                  className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono"
                />
              </div>
            )}

            {/* Account Selector */}
            <div className="space-y-2">
              <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'اختر الحسابات المستهدفة' : 'Target Accounts'}
              </div>
              {connectedAccounts.length === 0 ? (
                <div className="rounded-lg border p-4 text-xs" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'لا توجد حسابات متصلة. انتقل إلى تبويب الحسابات لربط حساب.'
                    : 'No connected accounts available. Connect an account in the Accounts tab first.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {connectedAccounts.map((acc) => {
                    const checked = selectedAccountIds.includes(acc.id);
                    const warning = getAccountMediaWarning(acc);
                    return (
                      <label
                        key={acc.id}
                        className="rounded-lg border p-2.5 flex items-start gap-2.5 cursor-pointer"
                        style={{
                          borderColor: checked ? 'var(--ar-primary)' : 'var(--ar-border)',
                          backgroundColor: checked ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleAccountSelection(acc.id)}
                          className="mt-0.5 cursor-pointer"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="w-4 h-4 rounded-full inline-flex items-center justify-center text-white shrink-0"
                              style={{ backgroundColor: PLATFORM_ACCENT[acc.platform] }}
                            >
                              <PlatformIcon platform={acc.platform} className="w-2.5 h-2.5" />
                            </span>
                            <span className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                              {acc.accountName}
                            </span>
                          </div>
                          <div className="text-[10px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                            {getAccountTypeLabel(acc, isAr)}
                          </div>
                          {warning && (
                            <div className="text-[10px] mt-1" style={{ color: 'var(--ar-warning)' }}>
                              {warning}
                            </div>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {/* TikTok Options if selected */}
            {connectedAccounts.some((a) => selectedAccountIds.includes(a.id) && a.platform === 'tiktok') && (
              <div className="space-y-2.5 rounded-lg p-3 border" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'وضع نشر TikTok' : 'TikTok Publish Mode'}
                    </label>
                    <select
                      value={pubTikTokMode}
                      onChange={(e) => setPubTikTokMode(e.target.value as 'draft' | 'direct')}
                      className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                    >
                      <option value="draft">{isAr ? 'مسودة في Inbox (Draft)' : 'Inbox Draft'}</option>
                      <option value="direct">{isAr ? 'نشر مباشر (Direct Post)' : 'Direct Post'}</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'خصوصية TikTok' : 'TikTok Privacy'}
                    </label>
                    <select
                      value={pubTikTokPrivacy}
                      onChange={(e) => setPubTikTokPrivacy(e.target.value as typeof pubTikTokPrivacy)}
                      className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                    >
                      <option value="SELF_ONLY">Self Only</option>
                      <option value="MUTUAL_FOLLOW_FRIENDS">Friends</option>
                      <option value="PUBLIC_TO_EVERYONE">Public</option>
                    </select>
                  </div>
                </div>
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr
                    ? 'متطلبات TikTok: رابط الوسائط يجب أن يكون HTTPS على نطاق موثّق في TikTok Developer Portal، والصور بصيغة JPEG/WebP فقط (يُرفض PNG/HEIC). قبل اجتياز مراجعة Content Posting API يُسمح فقط بالنشر الخاص (Self Only) أو المسودة.'
                    : 'TikTok requirements: media URLs must be HTTPS on a domain verified in TikTok Developer Portal; photos must be JPEG/WebP only (PNG/HEIC rejected). Unaudited apps can only post as SELF_ONLY or Draft.'}
                </p>
              </div>
            )}

            {/* Honest scheduling note */}
            <div
              className="rounded-lg px-3 py-2 border text-[11px] flex items-center gap-2"
              style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
            >
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>
                {isAr
                  ? 'الجدولة الزمنية غير مفعلة على الخادم حالياً — يتم النشر الآن مباشرةً عبر واجهات المنصات الرسمية فقط.'
                  : 'Scheduled posting is not backed by a server job yet — posts are published immediately via official APIs.'}
              </span>
            </div>

            {canManage && (
              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  disabled={publishing || selectedAccountIds.length === 0}
                  onClick={() => void handlePublishMulti()}
                  className="ar-btn-primary px-5 py-2.5 rounded-lg text-xs font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>
                    {isAr
                      ? `نشر الآن (${selectedAccountIds.length})`
                      : `Publish Now (${selectedAccountIds.length})`}
                  </span>
                </button>
              </div>
            )}

            {/* Publish Results */}
            {publishResults && (
              <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--ar-border)' }}>
                <div className="px-3 py-2 border-b text-xs font-semibold" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text)' }}>
                  {isAr ? 'نتائج النشر' : 'Publishing Results'}
                </div>
                <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  {publishResults.map((r) => (
                    <div key={r.accountId} className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold" style={{ color: 'var(--ar-text)' }}>{r.accountName}</div>
                        <div className="text-[11px]" style={{ color: r.ok ? 'var(--ar-success)' : 'var(--ar-danger)' }}>
                          {r.ok ? (r.id ? `ID: ${r.id}` : isAr ? 'تم النشر' : 'Published') : r.error}
                        </div>
                      </div>
                      {r.ok && r.permalink && (
                        <a
                          href={r.permalink}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[11px] font-semibold inline-flex items-center gap-1 shrink-0"
                          style={{ color: 'var(--ar-primary)' }}
                        >
                          <ExternalLink className="w-3 h-3" />
                          {isAr ? 'فتح' : 'View'}
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Live Preview Card */}
          <div className="ar-surface rounded-xl p-4 space-y-3 h-fit">
            <div className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'معاينة المنشور' : 'Live Preview'}
            </div>
            <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--ar-border)' }}>
              <div className="p-3 flex items-center gap-2.5 border-b" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                <span
                  className="w-8 h-8 rounded-full flex items-center justify-center text-white shrink-0"
                  style={{ backgroundColor: previewAccount ? PLATFORM_ACCENT[previewAccount.platform] : 'var(--ar-primary)' }}
                >
                  {previewAccount ? (
                    <PlatformIcon platform={previewAccount.platform} className="w-4 h-4" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-bold truncate" style={{ color: 'var(--ar-text)' }}>
                    {previewAccount?.accountName || (isAr ? 'اسم الحساب' : 'Account Name')}
                  </div>
                  <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                    {previewAccount ? getAccountTypeLabel(previewAccount, isAr) : isAr ? 'الآن' : 'Just now'}
                  </div>
                </div>
              </div>
              {pubMediaType === 'image' && pubMediaUrl.trim() && (
                <div className="aspect-square bg-[var(--ar-surface-muted)] overflow-hidden">
                  <img
                    src={pubMediaUrl.trim()}
                    alt="preview"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                  />
                </div>
              )}
              {pubMediaType === 'video' && pubMediaUrl.trim() && (
                <div className="p-6 flex flex-col items-center justify-center gap-1.5 text-center" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                  <Video className="w-6 h-6" style={{ color: 'var(--ar-text-muted)' }} />
                  <span className="text-[10px] font-mono break-all" style={{ color: 'var(--ar-text-secondary)' }}>
                    {pubMediaUrl.trim()}
                  </span>
                </div>
              )}
              <div className="p-3 space-y-1.5">
                <p className="text-xs whitespace-pre-wrap break-words" style={{ color: 'var(--ar-text)' }}>
                  {pubCaption.trim() || (isAr ? 'سيظهر نص المنشور هنا...' : 'Your caption preview will appear here...')}
                </p>
                {pubMediaType === 'link' && pubLinkUrl.trim() && (
                  <div className="text-[11px] font-mono truncate" style={{ color: 'var(--ar-primary)' }}>
                    {pubLinkUrl.trim()}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 4: PUBLISHED POSTS ==================== */}
      {tab === 'published' && (
        <div className="space-y-4">
          <div className="ar-surface rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {(['all', 'published', 'failed'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setPostStatusFilter(st)}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border"
                  style={{
                    backgroundColor: postStatusFilter === st ? 'var(--ar-primary-soft)' : 'transparent',
                    borderColor: postStatusFilter === st ? 'var(--ar-primary)' : 'var(--ar-border)',
                    color: postStatusFilter === st ? 'var(--ar-primary-ink)' : 'var(--ar-text-secondary)',
                  }}
                >
                  {st === 'all' ? (isAr ? 'الكل' : 'All') : st === 'published' ? (isAr ? 'منشور' : 'Published') : isAr ? 'فشل' : 'Failed'}
                </button>
              ))}
              <select
                value={postPlatformFilter}
                onChange={(e) => setPostPlatformFilter(e.target.value as typeof postPlatformFilter)}
                className="ar-input rounded-lg px-2.5 py-1.5 text-xs"
              >
                <option value="all">{isAr ? 'كل المنصات' : 'All Platforms'}</option>
                <option value="facebook">Facebook</option>
                <option value="instagram">Instagram</option>
                <option value="tiktok">TikTok</option>
              </select>
            </div>

            {connectedAccounts.length > 0 && (
              <div className="flex items-center gap-2">
                <select
                  value={liveFeedAccountId}
                  onChange={(e) => void handleLoadLiveFeed(e.target.value)}
                  className="ar-input rounded-lg px-2.5 py-1.5 text-xs"
                >
                  <option value="">{isAr ? 'عرض منشورات الحساب المباشرة...' : 'Fetch live account feed...'}</option>
                  {connectedAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.accountName} ({getAccountTypeLabel(a, isAr)})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Live Account Feed if selected */}
          {liveFeedAccountId && (
            <div className="ar-surface rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'المنشورات المباشرة من المنصة' : 'Live Feed from Provider'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setLiveFeedAccountId('');
                    setLiveFeedPosts([]);
                  }}
                  className="text-[11px] cursor-pointer"
                  style={{ color: 'var(--ar-text-muted)' }}
                >
                  {isAr ? 'إغلاق' : 'Close'}
                </button>
              </div>
              {liveFeedLoading ? (
                <div className="py-6 flex justify-center"><Loader2 className="w-4 h-4 animate-spin" /></div>
              ) : liveFeedPosts.length === 0 ? (
                <div className="py-4 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'لا توجد منشورات أو الصلاحية غير متوفرة.' : 'No posts returned or permission missing.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {liveFeedPosts.map((item) => (
                    <div key={item.id} className="rounded-lg border overflow-hidden flex flex-col" style={{ borderColor: 'var(--ar-border)' }}>
                      {item.mediaUrl && (
                        <img src={item.mediaUrl} alt="" referrerPolicy="no-referrer" className="w-full h-36 object-cover bg-[var(--ar-surface-muted)]" />
                      )}
                      <div className="p-2.5 flex-1 flex flex-col justify-between gap-2">
                        <p className="text-[11px] line-clamp-2" style={{ color: 'var(--ar-text)' }}>
                          {item.caption || item.mediaType || item.id}
                        </p>
                        <div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                          <span>{formatDate(item.createdAt, isAr)}</span>
                          {item.permalink && (
                            <a href={item.permalink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5" style={{ color: 'var(--ar-primary)' }}>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Persisted Publishing History */}
          {filteredPublished.length === 0 ? (
            <div className="ar-surface rounded-xl p-8 text-center space-y-2">
              <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'لا توجد منشورات مطابقة في سجل النشر.' : 'No matching posts in publishing history yet.'}
              </div>
              {canManage && (
                <button
                  type="button"
                  onClick={() => setTab('publishing')}
                  className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  {isAr ? 'إنشاء أول منشور' : 'Publish First Post'}
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredPublished.map((p) => (
                <div
                  key={p.id}
                  onClick={() => setDetailPost(p)}
                  className="ar-surface rounded-xl overflow-hidden cursor-pointer flex flex-col transition-colors hover:border-[var(--ar-primary)]"
                >
                  {p.mediaType === 'image' && p.mediaUrl ? (
                    <img
                      src={p.mediaUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="w-full h-40 object-cover bg-[var(--ar-surface-muted)]"
                    />
                  ) : (
                    <div className="w-full h-24 flex items-center justify-center" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                      {p.mediaType === 'video' ? (
                        <Video className="w-6 h-6" style={{ color: 'var(--ar-text-muted)' }} />
                      ) : (
                        <PlatformIcon platform={p.platform} className="w-6 h-6" />
                      )}
                    </div>
                  )}
                  <div className="p-3.5 space-y-2 flex-1 flex flex-col justify-between">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                          {p.accountName}
                        </span>
                        <span
                          className="text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0"
                          style={{
                            backgroundColor: p.status === 'published' ? 'var(--ar-success-soft)' : 'var(--ar-danger-soft)',
                            color: p.status === 'published' ? 'var(--ar-success)' : 'var(--ar-danger)',
                          }}
                        >
                          {p.status === 'published' ? (isAr ? 'منشور' : 'Published') : isAr ? 'فشل' : 'Failed'}
                        </span>
                      </div>
                      <p className="text-xs line-clamp-2" style={{ color: 'var(--ar-text-secondary)' }}>
                        {p.caption || p.link || p.mediaUrl || `(${p.mediaType})`}
                      </p>
                      {p.error && (
                        <div className="text-[10px] line-clamp-2" style={{ color: 'var(--ar-danger)' }}>
                          {p.error}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center justify-between text-[10px] pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-muted)' }}>
                      <span>{formatDate(p.createdAt, isAr)}</span>
                      <span className="uppercase font-semibold" style={{ color: PLATFORM_ACCENT[p.platform] }}>
                        {p.platform}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 5: COMMENTS & INBOX ==================== */}
      {tab === 'comments' && (
        <div className="space-y-4">
          <div className="ar-surface rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <div className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'الرسائل الخاصة موحدة داخل Inbox' : 'Direct Messages Live in Unified Inbox'}
              </div>
              <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'رسائل WhatsApp وFacebook Messenger وInstagram DMs (القديم والمستقل) تُدار من صندوق المحادثات الموحد دون تكرار.'
                  : 'WhatsApp, Facebook Messenger, and Instagram DMs (both legacy and Instagram Login) are managed in the existing Unified Inbox.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('inbox')}
              className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 shrink-0 cursor-pointer"
            >
              <Inbox className="w-3.5 h-3.5" />
              <span>{isAr ? 'فتح المحادثات' : 'Open Conversations'}</span>
            </button>
          </div>

          <div className="ar-surface rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'إدارة تعليقات المنشورات' : 'Post Comments Manager'}
                </h2>
                <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'يدعم Facebook Pages وInstagram Login وInstagram المرتبط بفيسبوك. (TikTok لا يوفر API رسمياً للتعليقات).'
                    : 'Supports Facebook Pages, Instagram Login, and legacy Facebook-linked Instagram. (TikTok does not expose a comments API).'}
                </p>
              </div>
              <select
                value={commentAccountId}
                onChange={(e) => void handleLoadAccountPostsForComments(e.target.value)}
                className="ar-input rounded-lg px-3 py-2 text-xs min-w-[240px]"
              >
                <option value="">{isAr ? 'اختر حساباً...' : 'Select an account...'}</option>
                {commentEligibleAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.accountName} — {getAccountTypeLabel(a, isAr)}
                  </option>
                ))}
              </select>
            </div>

            {commentAccountId && (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="space-y-2 lg:col-span-1">
                  <div className="text-xs font-semibold" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'اختر منشوراً لعرض تعليقاته' : 'Select a post'}
                  </div>
                  {commentsLoading && commentAccountPosts.length === 0 ? (
                    <div className="py-6 flex justify-center"><Loader2 className="w-4 h-4 animate-spin" /></div>
                  ) : commentAccountPosts.length === 0 ? (
                    <div className="text-xs p-3 rounded-lg border" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'لا توجد منشورات متاحة.' : 'No posts returned.'}
                    </div>
                  ) : (
                    <div className="space-y-1.5 max-h-[420px] overflow-y-auto">
                      {commentAccountPosts.map((post) => {
                        const active = selectedCommentPostId === post.id;
                        return (
                          <button
                            key={post.id}
                            type="button"
                            onClick={() => void handleLoadComments(commentAccountId, post.id)}
                            className="w-full text-start p-2.5 rounded-lg border cursor-pointer transition-colors"
                            style={{
                              borderColor: active ? 'var(--ar-primary)' : 'var(--ar-border)',
                              backgroundColor: active ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                            }}
                          >
                            <div className="text-xs font-medium line-clamp-2" style={{ color: 'var(--ar-text)' }}>
                              {post.caption || post.mediaType || post.id}
                            </div>
                            <div className="text-[10px] mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                              {formatDate(post.createdAt, isAr)}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="lg:col-span-2 space-y-3">
                  <div className="text-xs font-semibold" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'التعليقات' : 'Comments'}
                  </div>
                  {!selectedCommentPostId ? (
                    <div className="p-8 text-xs text-center rounded-lg border" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'اختر منشوراً من القائمة لعرض التعليقات والرد عليها.' : 'Select a post to read and reply to comments.'}
                    </div>
                  ) : commentsLoading ? (
                    <div className="py-8 flex justify-center"><Loader2 className="w-4 h-4 animate-spin" /></div>
                  ) : comments.length === 0 ? (
                    <div className="p-8 text-xs text-center rounded-lg border" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'لا توجد تعليقات على هذا المنشور.' : 'No comments on this post.'}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {comments.map((c) => (
                        <div key={c.id} className="rounded-lg border p-3 space-y-2" style={{ borderColor: 'var(--ar-border)' }}>
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>
                              {c.authorName || (isAr ? 'مستخدم' : 'User')}
                            </span>
                            <span style={{ color: 'var(--ar-text-muted)' }}>{formatDate(c.createdAt, isAr)}</span>
                          </div>
                          <p className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>{c.text}</p>
                          {canManage && (
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={replyDrafts[c.id] || ''}
                                onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))}
                                placeholder={isAr ? 'اكتب رداً...' : 'Write a reply...'}
                                className="ar-input flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                              />
                              <button
                                type="button"
                                disabled={replyingId === c.id || !(replyDrafts[c.id] || '').trim()}
                                onClick={() => void handleReplyComment(c.id)}
                                className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
                              >
                                {replyingId === c.id ? <Loader2 className="w-3 h-3 animate-spin" /> : isAr ? 'رد' : 'Reply'}
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== DISCONNECT CONFIRM MODAL ==================== */}
      {confirmDisconnect && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="ar-surface rounded-xl p-5 max-w-sm w-full space-y-4">
            <div className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'تأكيد فصل الحساب' : 'Confirm Disconnect'}
            </div>
            <p className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? `هل تريد فصل "${confirmDisconnect.accountName}" (${getAccountTypeLabel(confirmDisconnect, isAr)}) وحذف الرموز المشفرة؟ لن يؤثر ذلك على أي حسابات أخرى.`
                : `Disconnect "${confirmDisconnect.accountName}" (${getAccountTypeLabel(confirmDisconnect, isAr)}) and clear its encrypted tokens? Other accounts will not be affected.`}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDisconnect(null)}
                className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={busyAccountId === confirmDisconnect.id}
                onClick={() => void handleAccountAction(confirmDisconnect, 'disconnect')}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white cursor-pointer"
                style={{ backgroundColor: 'var(--ar-danger)' }}
              >
                {busyAccountId === confirmDisconnect.id ? <Loader2 className="w-3 h-3 animate-spin" /> : isAr ? 'فصل الآن' : 'Disconnect'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MANAGE ACCOUNT MODAL ==================== */}
      {managingAccount && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="ar-surface rounded-xl max-w-lg w-full max-h-[85vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
                  {managingAccount.accountName}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {getAccountTypeLabel(managingAccount, isAr)} · ID: {managingAccount.providerAccountId}
                </div>
              </div>
              <button type="button" onClick={() => setManagingAccount(null)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'الصلاحيات الممنوحة' : 'Permissions'}
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                {managingAccount.permissions.map((perm) => (
                  <div
                    key={perm.scope}
                    className="flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded-lg border"
                    style={{ borderColor: 'var(--ar-border-subtle)' }}
                  >
                    <span className="font-mono" dir="ltr" style={{ color: 'var(--ar-text)' }}>{perm.scope}</span>
                    <span style={{ color: perm.granted ? 'var(--ar-success)' : 'var(--ar-text-muted)' }}>
                      {perm.granted ? (isAr ? 'ممنوحة' : 'Granted') : isAr ? 'غير ممنوحة' : 'Missing'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                <BarChart3 className="w-3.5 h-3.5" />
                <span>{isAr ? 'الإحصاءات' : 'Insights'}</span>
              </div>
              {manageInsightsLoading ? (
                <div className="py-4 flex justify-center"><Loader2 className="w-4 h-4 animate-spin" /></div>
              ) : (
                <>
                  {manageInsightsNote && (
                    <div className="text-[11px] rounded-md px-2.5 py-1.5" style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}>
                      {manageInsightsNote}
                    </div>
                  )}
                  {manageInsights.length > 0 && (
                    <div className="grid grid-cols-2 gap-2">
                      {manageInsights.map((m) => (
                        <div key={m.name} className="rounded-lg border p-2.5" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                          <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>{m.title || m.name}</div>
                          <div className="text-base font-bold font-mono" style={{ color: 'var(--ar-text)' }}>
                            {m.value ?? '—'}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== PUBLISHED POST DETAIL MODAL ==================== */}
      {detailPost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="ar-surface rounded-xl max-w-md w-full p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'تفاصيل المنشور' : 'Post Details'}
              </div>
              <button type="button" onClick={() => setDetailPost(null)} className="p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            {detailPost.mediaType === 'image' && detailPost.mediaUrl && (
              <img src={detailPost.mediaUrl} alt="" referrerPolicy="no-referrer" className="w-full max-h-64 object-cover rounded-lg" />
            )}
            <div className="text-xs space-y-1.5" style={{ color: 'var(--ar-text-secondary)' }}>
              <div><strong>{isAr ? 'الحساب:' : 'Account:'}</strong> {detailPost.accountName}</div>
              <div><strong>{isAr ? 'المنصة:' : 'Platform:'}</strong> {detailPost.platform} ({detailPost.accountType})</div>
              <div><strong>{isAr ? 'الحالة:' : 'Status:'}</strong> {detailPost.status}</div>
              <div><strong>{isAr ? 'الوقت:' : 'Created:'}</strong> {formatDate(detailPost.createdAt, isAr)}</div>
              {detailPost.externalPostId && <div><strong>ID:</strong> <code dir="ltr">{detailPost.externalPostId}</code></div>}
              {detailPost.caption && <p className="pt-1 whitespace-pre-wrap" style={{ color: 'var(--ar-text)' }}>{detailPost.caption}</p>}
              {detailPost.error && (
                <div className="p-2 rounded-md" style={{ backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}>
                  {detailPost.error}
                </div>
              )}
            </div>
            {detailPost.permalink && (
              <a
                href={detailPost.permalink}
                target="_blank"
                rel="noreferrer"
                className="ar-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{isAr ? 'فتح المنشور' : 'Open Post'}</span>
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
