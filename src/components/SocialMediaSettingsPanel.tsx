import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Unlink,
  XCircle,
} from 'lucide-react';
import type { SocialAccountPublic, SocialPlatform, SocialSyncLogRecord, SocialWebhookEventRecord } from '../types.ts';
import type { Lang } from '../lib/i18n.ts';
import {
  socialApi,
  type ExtendedSocialOverview,
  type SocialCommentItem,
  type SocialInsightItem,
  type SocialOAuthFlow,
  type SocialPostItem,
} from '../lib/socialApi.ts';
import { PlatformIcon } from './PlatformBadge.tsx';

interface SocialMediaSettingsPanelProps {
  tenantId: string;
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const PLATFORM_ORDER: SocialPlatform[] = ['facebook', 'instagram', 'tiktok'];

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

export function SocialMediaSettingsPanel({ tenantId, lang, onToast }: SocialMediaSettingsPanelProps) {
  const isAr = lang === 'ar';

  const [activePlatform, setActivePlatform] = useState<SocialPlatform>('facebook');
  const [subView, setSubView] = useState<'overview' | 'logs' | 'webhooks'>('overview');
  const [overview, setOverview] = useState<ExtendedSocialOverview | null>(null);
  const [logs, setLogs] = useState<SocialSyncLogRecord[]>([]);
  const [webhookEvents, setWebhookEvents] = useState<SocialWebhookEventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<SocialOAuthFlow | null>(null);
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Account inspector state
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'posts' | 'publish' | 'insights' | 'comments'>('posts');
  const [posts, setPosts] = useState<SocialPostItem[]>([]);
  const [insights, setInsights] = useState<SocialInsightItem[]>([]);
  const [insightsNote, setInsightsNote] = useState<string | null>(null);
  const [comments, setComments] = useState<SocialCommentItem[]>([]);
  const [commentsObjectId, setCommentsObjectId] = useState('');
  const [commentReplyMap, setCommentReplyMap] = useState<Record<string, string>>({});
  const [inspectorLoading, setInspectorLoading] = useState(false);

  // Publish form
  const [pubText, setPubText] = useState('');
  const [pubMediaUrl, setPubMediaUrl] = useState('');
  const [pubMode, setPubMode] = useState<'direct' | 'draft'>('draft');
  const [publishing, setPublishing] = useState(false);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [ov, lg, wh] = await Promise.all([
        socialApi.getOverview(),
        socialApi.getLogs(40).catch(() => ({ logs: [] })),
        socialApi.getWebhookEvents(40).catch(() => ({ events: [] })),
      ]);
      setOverview(ov);
      setLogs(lg.logs);
      setWebhookEvents(wh.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'تعذر تحميل إعدادات التواصل الاجتماعي.' : 'Failed to load social media settings.');
    } finally {
      setLoading(false);
    }
  }, [isAr]);

  useEffect(() => {
    void loadData();
  }, [tenantId, loadData]);

  // Listen for same-origin popup completion events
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

  const handleConnect = async (platform: SocialOAuthFlow) => {
    setConnecting(platform);
    try {
      const res = await socialApi.startOAuth(platform);
      if (platform === 'instagram_login') {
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
      const popup = window.open(res.url, `marka_oauth_${platform}`, 'width=640,height=720');
      if (!popup) {
        setConnecting(null);
        onToast(
          isAr ? 'تم حظر النافذة المنبثقة. الرجاء السماح بالنوافذ المنبثقة والمحاولة مجدداً.' : 'Popup was blocked. Allow popups for this site and try again.',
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

  const handleAccountAction = async (account: SocialAccountPublic, action: 'refresh' | 'sync' | 'subscribe' | 'disconnect') => {
    setBusyAccountId(account.id);
    try {
      if (action === 'refresh') {
        await socialApi.refreshAccount(account.id);
        onToast(isAr ? 'تم تحديث/التحقق من الرمز.' : 'Account token refreshed/verified.');
      } else if (action === 'sync') {
        await socialApi.syncAccount(account.id);
        onToast(isAr ? 'تمت مزامنة الحساب.' : 'Account synced.');
      } else if (action === 'subscribe') {
        const res = await socialApi.subscribeAccountWebhooks(account.id);
        onToast(
          res.subscribed
            ? isAr
              ? 'تم تفعيل اشتراك Webhook للصفحة بنجاح.'
              : 'Page webhook subscription confirmed.'
            : isAr
              ? 'لم يؤكد Meta تفعيل الاشتراك.'
              : 'Meta did not confirm webhook subscription.',
          res.subscribed ? 'ok' : 'err'
        );
      } else {
        await socialApi.disconnectAccount(account.id);
        if (selectedAccountId === account.id) setSelectedAccountId(null);
        onToast(isAr ? 'تم فصل الحساب وحذف الرموز المشفرة.' : 'Account disconnected and encrypted tokens cleared.');
      }
      await loadData(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Action failed.', 'err');
    } finally {
      setBusyAccountId(null);
    }
  };

  const loadInspectorData = useCallback(async (account: SocialAccountPublic, tab: 'posts' | 'publish' | 'insights' | 'comments') => {
    if (tab === 'publish' || tab === 'comments') return;
    setInspectorLoading(true);
    if (tab === 'posts') setPosts([]);
    if (tab === 'insights') {
      setInsights([]);
      setInsightsNote(null);
    }
    try {
      if (tab === 'posts') {
        const res = await socialApi.getPosts(account.id, 12);
        setPosts(res.posts);
      } else if (tab === 'insights') {
        const res = await socialApi.getInsights(account.id);
        setInsights(res.metrics);
        setInsightsNote(res.note || null);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load account data.', 'err');
    } finally {
      setInspectorLoading(false);
    }
  }, [onToast]);

  const handlePublish = async (account: SocialAccountPublic) => {
    setPublishing(true);
    try {
      if (account.platform === 'facebook') {
        await socialApi.publishPost(account.id, {
          message: pubText.trim() || undefined,
          imageUrl: pubMediaUrl.trim() || undefined,
        });
      } else if (account.platform === 'instagram') {
        await socialApi.publishPost(account.id, {
          caption: pubText.trim() || undefined,
          imageUrl: pubMediaUrl.trim(),
        });
      } else {
        await socialApi.publishPost(account.id, {
          caption: pubText.trim() || undefined,
          videoUrl: pubMediaUrl.trim(),
          mode: pubMode,
        });
      }
      setPubText('');
      setPubMediaUrl('');
      onToast(isAr ? 'تم إرسال المنشور بنجاح عبر الواجهة الرسمية.' : 'Published via official API.');
      await loadData(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Publish failed.', 'err');
    } finally {
      setPublishing(false);
    }
  };

  const handleFetchComments = async (account: SocialAccountPublic) => {
    if (!commentsObjectId.trim()) return;
    setInspectorLoading(true);
    try {
      const res = await socialApi.getComments(account.id, commentsObjectId.trim());
      setComments(res.comments);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load comments.', 'err');
    } finally {
      setInspectorLoading(false);
    }
  };

  const handleReplyComment = async (account: SocialAccountPublic, commentId: string) => {
    const text = (commentReplyMap[commentId] || '').trim();
    if (!text) return;
    try {
      await socialApi.replyComment(account.id, commentId, text);
      setCommentReplyMap((prev) => ({ ...prev, [commentId]: '' }));
      onToast(isAr ? 'تم إرسال الرد على التعليق.' : 'Reply posted to comment.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Reply failed.', 'err');
    }
  };

  if (loading && !overview) {
    return (
      <div className="ar-surface rounded-xl p-8 flex items-center justify-center gap-2 text-sm" style={{ color: 'var(--ar-text-muted)' }}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isAr ? 'جاري تحميل إعدادات التواصل الاجتماعي...' : 'Loading social media settings...'}</span>
      </div>
    );
  }

  if (error || !overview) {
    return (
      <div className="ar-surface rounded-xl p-6 flex items-start gap-3">
        <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--ar-danger)' }} />
        <div className="space-y-2">
          <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
            {error || (isAr ? 'تعذر تحميل البيانات.' : 'Unable to load data.')}
          </div>
          <button type="button" onClick={() => void loadData()} className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer">
            {isAr ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      </div>
    );
  }

  const platformInfo = overview.platforms.find((p) => p.platform === activePlatform)!;
  const platformAccounts = overview.accounts.filter((a) => a.platform === activePlatform);
  const selectedAccount = platformAccounts.find((a) => a.id === selectedAccountId) || null;
  const displayCallbackUrl =
    activePlatform === 'instagram'
      ? `${window.location.origin}${overview.instagramLoginCallbackPath || '/api/v1/social/oauth/callback/instagram_login'}`
      : `${window.location.origin}${overview.callbackPaths[activePlatform]}`;
  const displayWebhookUrl =
    activePlatform === 'tiktok'
      ? `${window.location.origin}/api/v1/webhooks/social/tiktok`
      : `${window.location.origin}/api/v1/webhooks/social/meta`;

  const statusMeta = (status: SocialAccountPublic['status']) => {
    if (status === 'connected') return { label: isAr ? 'متصل' : 'Connected', color: 'var(--ar-success)', bg: 'var(--ar-success-soft)', Icon: CheckCircle2 };
    if (status === 'needs_reauth') return { label: isAr ? 'يتطلب إعادة ربط' : 'Needs Re-auth', color: 'var(--ar-warning)', bg: 'var(--ar-warning-soft)', Icon: AlertTriangle };
    if (status === 'error') return { label: isAr ? 'خطأ' : 'Error', color: 'var(--ar-danger)', bg: 'var(--ar-danger-soft)', Icon: XCircle };
    return { label: isAr ? 'غير متصل' : 'Disconnected', color: 'var(--ar-text-muted)', bg: 'var(--ar-surface-muted)', Icon: Unlink };
  };

  const getExpiryNotice = (tokenExpiresAt?: string) => {
    if (!tokenExpiresAt) return null;
    const ms = new Date(tokenExpiresAt).getTime();
    if (!Number.isFinite(ms)) return null;
    const daysLeft = Math.ceil((ms - Date.now()) / 86_400_000);
    if (daysLeft <= 0) {
      return {
        tone: 'danger' as const,
        text: isAr ? 'انتهت صلاحية الرمز — يتطلب إعادة الربط' : 'Token expired — reconnect required',
      };
    }
    if (daysLeft <= 7) {
      return {
        tone: 'warning' as const,
        text: isAr ? `تنتهي صلاحية الرمز خلال ${daysLeft} يوم` : `Token expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`,
      };
    }
    return null;
  };

  return (
    <div className="space-y-4">
      {/* 3-Platform Connection Overview Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {PLATFORM_ORDER.map((p) => {
          const info = overview.platforms.find((x) => x.platform === p)!;
          const accs = overview.accounts.filter((a) => a.platform === p);
          const connectedCount = accs.filter((a) => a.status === 'connected').length;
          const needsReauthCount = accs.filter((a) => a.status === 'needs_reauth' || a.status === 'error').length;
          const isSelected = activePlatform === p && subView === 'overview';
          const effectiveConfigured = p === 'instagram' ? Boolean(overview.instagramLoginConfigured) : info.configured;
          const connectFlow: SocialOAuthFlow = p === 'instagram' ? 'instagram_login' : p;
          const canConnect = overview.canManage && effectiveConfigured && overview.encryptionConfigured && connecting !== connectFlow;
          return (
            <div
              key={p}
              onClick={() => {
                setActivePlatform(p);
                setSubView('overview');
                setSelectedAccountId(null);
                setPosts([]);
                setInsights([]);
                setComments([]);
              }}
              className="ar-surface rounded-xl p-4 space-y-3 cursor-pointer transition-colors"
              style={isSelected ? { borderColor: 'var(--ar-primary)', boxShadow: '0 0 0 1px var(--ar-primary)' } : undefined}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-white shrink-0"
                    style={{ backgroundColor: PLATFORM_ACCENT[p] }}
                  >
                    <PlatformIcon platform={p} className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-bold truncate" style={{ color: 'var(--ar-text)' }}>
                      {info.label}
                    </div>
                    <div className="text-[11px] font-medium mt-0.5" style={{
                      color:
                        needsReauthCount > 0
                          ? 'var(--ar-warning)'
                          : connectedCount > 0
                            ? 'var(--ar-success)'
                            : effectiveConfigured
                              ? 'var(--ar-text-muted)'
                              : 'var(--ar-warning)',
                    }}>
                      {needsReauthCount > 0
                        ? isAr ? `${needsReauthCount} يتطلب إعادة ربط` : `${needsReauthCount} needs re-auth`
                        : connectedCount > 0
                          ? isAr ? `${connectedCount} متصل` : `${connectedCount} connected`
                          : effectiveConfigured
                            ? isAr ? 'جاهز للربط' : 'Ready to connect'
                            : isAr ? 'مفاتيح API ناقصة' : 'Config required'}
                    </div>
                  </div>
                </div>
                <span
                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0"
                  style={{
                    backgroundColor: info.capabilities.directMessages ? 'var(--ar-success-soft)' : 'var(--ar-surface-muted)',
                    color: info.capabilities.directMessages ? 'var(--ar-success)' : 'var(--ar-text-muted)',
                  }}
                >
                  {info.capabilities.directMessages
                    ? isAr ? 'رسائل مباشرة' : 'DM Ready'
                    : isAr ? 'بدون DM رسمي' : 'No DM API'}
                </span>
              </div>

              <div className="text-[11px] leading-relaxed line-clamp-2" style={{ color: 'var(--ar-text-secondary)' }}>
                {p === 'facebook'
                  ? isAr ? 'صفحات فيسبوك ورسائل Messenger وتعليقات الصفحة.' : 'Facebook Pages, Messenger DMs, comments, and webhooks.'
                  : p === 'instagram'
                    ? isAr
                      ? 'ربط مستقل عبر Instagram Login الرسمي (www.instagram.com/oauth/authorize) بدون الحاجة لصفحة فيسبوك.'
                      : 'Independent Instagram Login (www.instagram.com/oauth/authorize) — no Facebook Page required.'
                    : isAr ? 'ربط الحساب الرسمي وعرض الملف والفيديوهات فقط (لا يتوفر API للرسائل).' : 'Official Login Kit & video data only (no DM API exposed).'}
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={!canConnect}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleConnect(connectFlow);
                  }}
                  className="ar-btn-primary px-3 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {connecting === connectFlow ? <Loader2 className="w-3 h-3 animate-spin" /> : <ExternalLink className="w-3 h-3" />}
                  <span>
                    {needsReauthCount > 0
                      ? isAr ? 'إعادة الربط' : 'Reconnect'
                      : connectedCount > 0
                        ? isAr ? 'إضافة حساب' : 'Add Account'
                        : isAr ? 'ربط الآن' : 'Connect'}
                  </span>
                </button>
                <span className="text-[10px] font-medium" style={{ color: isSelected ? 'var(--ar-primary-ink)' : 'var(--ar-text-muted)' }}>
                  {isSelected ? (isAr ? 'مُحدد' : 'Viewing') : isAr ? 'إدارة' : 'Manage'}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Header bar with platform tabs & log switcher */}
      <div className="ar-surface rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {PLATFORM_ORDER.map((p) => {
            const info = overview.platforms.find((x) => x.platform === p)!;
            const count = overview.accounts.filter((a) => a.platform === p && a.status === 'connected').length;
            const active = activePlatform === p && subView === 'overview';
            return (
              <button
                key={p}
                type="button"
                onClick={() => {
                  setActivePlatform(p);
                  setSubView('overview');
                  setSelectedAccountId(null);
                  setPosts([]);
                  setInsights([]);
                  setComments([]);
                }}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border transition-colors"
                style={{
                  backgroundColor: active ? 'var(--ar-surface-muted)' : 'transparent',
                  borderColor: active ? 'var(--ar-border)' : 'transparent',
                  color: 'var(--ar-text)',
                }}
              >
                <span
                  className="inline-flex items-center justify-center w-4 h-4 rounded-full text-white"
                  style={{ backgroundColor: PLATFORM_ACCENT[p] }}
                >
                  <PlatformIcon platform={p} className="w-2.5 h-2.5" />
                </span>
                <span>{info.label}</span>
                {count > 0 && (
                  <span className="font-mono text-[10px] px-1.5 rounded" style={{ backgroundColor: 'var(--ar-success-soft)', color: 'var(--ar-success)' }}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubView(subView === 'logs' ? 'overview' : 'logs')}
            className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
            style={subView === 'logs' ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' } : undefined}
          >
            {isAr ? 'سجل المزامنة' : 'Sync Logs'}
          </button>
          <button
            type="button"
            onClick={() => setSubView(subView === 'webhooks' ? 'overview' : 'webhooks')}
            className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
            style={subView === 'webhooks' ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' } : undefined}
          >
            {isAr ? 'أحداث Webhook' : 'Webhooks'}
          </button>
          <button
            type="button"
            onClick={() => void loadData(true)}
            title={isAr ? 'تحديث' : 'Refresh'}
            className="ar-btn-secondary p-1.5 rounded-lg cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {subView === 'logs' && (
        <div className="ar-surface rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b text-xs font-semibold" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
            {isAr ? 'سجل عمليات المزامنة والربط' : 'Social Sync & OAuth Logs'}
          </div>
          {logs.length === 0 ? (
            <div className="p-6 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لا توجد سجلات بعد.' : 'No sync logs recorded yet.'}
            </div>
          ) : (
            <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              {logs.map((l) => (
                <div key={l.id} className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-semibold uppercase text-[10px]" style={{ color: PLATFORM_ACCENT[l.platform] }}>
                      {l.platform}
                    </span>
                    <span className="font-mono text-[11px]" dir="ltr" style={{ color: 'var(--ar-text-secondary)' }}>{l.action}</span>
                    <span className="truncate" style={{ color: 'var(--ar-text)' }}>{l.message}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                      style={{
                        backgroundColor: l.status === 'ok' ? 'var(--ar-success-soft)' : l.status === 'failed' ? 'var(--ar-danger-soft)' : 'var(--ar-warning-soft)',
                        color: l.status === 'ok' ? 'var(--ar-success)' : l.status === 'failed' ? 'var(--ar-danger)' : 'var(--ar-warning)',
                      }}
                    >
                      {l.status}
                    </span>
                    <span className="font-mono text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>{formatDate(l.createdAt, isAr)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subView === 'webhooks' && (
        <div className="ar-surface rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b text-xs font-semibold" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
            {isAr ? 'أحداث Webhook الموقّعة' : 'Verified Webhook Events'}
          </div>
          {webhookEvents.length === 0 ? (
            <div className="p-6 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لم تصل أحداث Webhook بعد.' : 'No verified webhook events received yet.'}
            </div>
          ) : (
            <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              {webhookEvents.map((ev) => (
                <div key={ev.id} className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-3 text-xs">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-semibold uppercase text-[10px]" style={{ color: PLATFORM_ACCENT[ev.platform] }}>
                      {ev.platform}
                    </span>
                    <span className="font-mono text-[11px]" dir="ltr" style={{ color: 'var(--ar-text)' }}>{ev.eventType}</span>
                    <span className="truncate font-mono text-[10px]" dir="ltr" style={{ color: 'var(--ar-text-muted)' }}>{ev.providerEventId}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[10px] font-semibold" style={{ color: ev.status === 'processed' ? 'var(--ar-success)' : 'var(--ar-text-muted)' }}>
                      {ev.status}
                    </span>
                    <span className="font-mono text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>{formatDate(ev.receivedAt, isAr)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subView === 'overview' && (
        <>
          {/* Platform Configuration & Connect Card */}
          <div className="ar-surface rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
              <div className="flex items-start gap-3">
                <span
                  className="inline-flex items-center justify-center w-10 h-10 rounded-xl text-white shrink-0"
                  style={{ backgroundColor: PLATFORM_ACCENT[activePlatform] }}
                >
                  <PlatformIcon platform={activePlatform} className="w-5 h-5" />
                </span>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-bold" style={{ color: 'var(--ar-text)' }}>
                      {platformInfo.label}
                    </h3>
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold"
                      style={{
                        backgroundColor: (
                          activePlatform === 'instagram' ? Boolean(overview.instagramLoginConfigured) : platformInfo.configured
                        ) ? 'var(--ar-success-soft)' : 'var(--ar-warning-soft)',
                        color: (
                          activePlatform === 'instagram' ? Boolean(overview.instagramLoginConfigured) : platformInfo.configured
                        ) ? 'var(--ar-success)' : 'var(--ar-warning)',
                      }}
                    >
                      {(activePlatform === 'instagram' ? Boolean(overview.instagramLoginConfigured) : platformInfo.configured)
                        ? <ShieldCheck className="w-3 h-3" />
                        : <ShieldAlert className="w-3 h-3" />}
                      {(activePlatform === 'instagram' ? Boolean(overview.instagramLoginConfigured) : platformInfo.configured)
                        ? isAr ? 'بيانات التطبيق مهيأة' : 'App Credentials Ready'
                        : isAr ? 'بانتظار مفاتيح API' : 'Credentials Missing'}
                    </span>
                  </div>
                  <p dir={activePlatform === 'instagram' && isAr ? 'rtl' : 'ltr'} className="text-xs mt-1 text-start" style={{ color: 'var(--ar-text-secondary)' }}>
                    {activePlatform === 'instagram'
                      ? isAr
                        ? 'ربط مستقل عبر Instagram Login الرسمي (www.instagram.com/oauth/authorize) بدون الاعتماد على صفحة Facebook.'
                        : 'Independent Instagram Login (www.instagram.com/oauth/authorize) — no Facebook Page required.'
                      : platformInfo.description}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={
                    !overview.canManage ||
                    !(activePlatform === 'instagram' ? Boolean(overview.instagramLoginConfigured) : platformInfo.configured) ||
                    !overview.encryptionConfigured ||
                    connecting !== null
                  }
                  onClick={() => void handleConnect(activePlatform === 'instagram' ? 'instagram_login' : activePlatform)}
                  className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {connecting === (activePlatform === 'instagram' ? 'instagram_login' : activePlatform) ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ExternalLink className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {activePlatform === 'instagram'
                      ? isAr ? 'ربط Instagram (مستقل)' : 'Connect Instagram'
                      : isAr ? `ربط ${platformInfo.label} عبر OAuth` : `Connect ${platformInfo.label}`}
                  </span>
                </button>
                {activePlatform === 'instagram' && (
                  <button
                    type="button"
                    disabled={!overview.canManage || !platformInfo.configured || !overview.encryptionConfigured || connecting !== null}
                    onClick={() => void handleConnect('instagram')}
                    className="ar-btn-secondary px-3 py-2 rounded-lg text-[11px] font-medium flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>{isAr ? 'عبر Facebook (القديم)' : 'Via Facebook (Legacy)'}</span>
                  </button>
                )}
              </div>
            </div>

            {(!overview.encryptionConfigured ||
              (activePlatform === 'instagram'
                ? (overview.instagramLoginMissingConfig || []).length > 0
                : platformInfo.missingConfig.length > 0)) && (
              <div className="rounded-lg p-3 border text-xs space-y-1.5" style={{ backgroundColor: 'var(--ar-warning-soft)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                <div className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--ar-warning)' }}>
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>{isAr ? 'متطلبات الربط الخارجي غير مكتملة على الخادم:' : 'External server configuration required before connecting:'}</span>
                </div>
                <div className="font-mono text-[11px] flex flex-wrap gap-1.5" dir="ltr">
                  {!overview.encryptionConfigured && (
                    <span className="px-1.5 py-0.5 rounded bg-[var(--ar-surface)] border border-[var(--ar-border)] break-all">
                      SOCIAL_TOKEN_ENCRYPTION_KEY / WA_AUTH_ENCRYPTION_KEY
                    </span>
                  )}
                  {(activePlatform === 'instagram'
                    ? overview.instagramLoginMissingConfig || []
                    : platformInfo.missingConfig
                  ).map((key) => (
                    <span key={key} className="px-1.5 py-0.5 rounded bg-[var(--ar-surface)] border border-[var(--ar-border)] break-all">
                      {key}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Official Callback & Webhook URLs */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
              {[
                { key: 'cb', label: isAr ? 'رابط OAuth Callback' : 'OAuth Redirect URI', value: displayCallbackUrl },
                { key: 'wh', label: isAr ? 'رابط Webhook الموقّع' : 'Signed Webhook URL', value: displayWebhookUrl },
              ].map((item) => (
                <div key={item.key} className="rounded-lg p-2.5 border" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}>
                  <div className="text-[10px] font-semibold uppercase tracking-wide mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                    {item.label}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <code dir="ltr" className="text-[11px] font-mono truncate text-start" style={{ color: 'var(--ar-text)' }}>
                      {item.value}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopy(item.key, item.value)}
                      className="p-1 rounded hover:bg-[var(--ar-surface)] cursor-pointer shrink-0"
                      title={isAr ? 'نسخ' : 'Copy'}
                    >
                      {copiedKey === item.key ? <Check className="w-3.5 h-3.5 text-[var(--ar-success)]" /> : <Copy className="w-3.5 h-3.5 text-[var(--ar-text-muted)]" />}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Connected Accounts */}
          <div className="ar-surface rounded-xl overflow-hidden">
            <div className="px-5 py-3 border-b flex items-center justify-between" style={{ borderColor: 'var(--ar-border)' }}>
              <h4 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? `حسابات ${platformInfo.label} المرتبطة` : `Connected ${platformInfo.label} Accounts`}
              </h4>
              <span className="font-mono text-xs" style={{ color: 'var(--ar-text-muted)' }}>{platformAccounts.length}</span>
            </div>
            {platformAccounts.length === 0 ? (
              <div className="p-6 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? `لا توجد حسابات ${platformInfo.label} مرتبطة بعد. لا يتم محاكاة أي اتصالات وهمية.`
                  : `No ${platformInfo.label} accounts connected yet. Real OAuth credentials are required — connections are never simulated.`}
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {platformAccounts.map((acc) => {
                  const sm = statusMeta(acc.status);
                  const isBusy = busyAccountId === acc.id;
                  const isSelected = selectedAccountId === acc.id;
                  return (
                    <div key={acc.id} className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        {acc.avatarUrl ? (
                          <img src={acc.avatarUrl} alt={acc.accountName} referrerPolicy="no-referrer" className="w-10 h-10 rounded-full object-cover shrink-0" />
                        ) : (
                          <span className="w-10 h-10 rounded-full flex items-center justify-center text-white shrink-0" style={{ backgroundColor: PLATFORM_ACCENT[acc.platform] }}>
                            <PlatformIcon platform={acc.platform} className="w-4 h-4" />
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                              {acc.accountName}
                            </span>
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold" style={{ backgroundColor: sm.bg, color: sm.color }}>
                              <sm.Icon className="w-3 h-3" />
                              {sm.label}
                            </span>
                            {acc.platform === 'instagram' && (
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                                style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                              >
                                {acc.accountType === 'instagram_login'
                                  ? isAr ? 'Instagram Login (مستقل)' : 'Instagram Login'
                                  : isAr ? 'عبر Facebook' : 'via Facebook'}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                            {acc.username ? `@${acc.username} · ` : ''}ID: {acc.providerAccountId}
                            {acc.providerIdentifiers?.linkedPageName ? ` · Page: ${acc.providerIdentifiers.linkedPageName}` : ''}
                            {acc.lastSyncAt ? ` · ${formatDate(acc.lastSyncAt, isAr)}` : ''}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[10px]">
                            {acc.platform !== 'tiktok' && (
                              <span
                                className="px-1.5 py-0.5 rounded font-medium"
                                style={{
                                  backgroundColor:
                                    acc.providerIdentifiers?.webhookSubscribed === 'true'
                                      ? 'var(--ar-success-soft)'
                                      : 'var(--ar-surface-muted)',
                                  color:
                                    acc.providerIdentifiers?.webhookSubscribed === 'true'
                                      ? 'var(--ar-success)'
                                      : 'var(--ar-text-muted)',
                                }}
                              >
                                {acc.providerIdentifiers?.webhookSubscribed === 'true'
                                  ? isAr ? 'Webhook مُفعّل' : 'Webhook Subscribed'
                                  : isAr ? 'Webhook غير مؤكد' : 'Webhook Pending'}
                              </span>
                            )}
                            <span
                              className="px-1.5 py-0.5 rounded font-medium"
                              style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
                            >
                              {isAr
                                ? `الصلاحيات: ${acc.permissions.filter((p) => p.granted).length}/${acc.permissions.length}`
                                : `Scopes: ${acc.permissions.filter((p) => p.granted).length}/${acc.permissions.length}`}
                            </span>
                            {(() => {
                              const expNotice = getExpiryNotice(acc.tokenExpiresAt);
                              if (!expNotice) return null;
                              return (
                                <span
                                  className="px-1.5 py-0.5 rounded font-medium"
                                  style={{
                                    backgroundColor: expNotice.tone === 'danger' ? 'var(--ar-danger-soft)' : 'var(--ar-warning-soft)',
                                    color: expNotice.tone === 'danger' ? 'var(--ar-danger)' : 'var(--ar-warning)',
                                  }}
                                >
                                  {expNotice.text}
                                </span>
                              );
                            })()}
                          </div>
                          {acc.lastError && (
                            <div className="text-[11px] mt-1" style={{ color: 'var(--ar-danger)' }}>
                              {acc.lastError}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            const nextId = isSelected ? null : acc.id;
                            setSelectedAccountId(nextId);
                            setInspectorTab('posts');
                            setPosts([]);
                            setInsights([]);
                            setInsightsNote(null);
                            setComments([]);
                            setCommentsObjectId('');
                            setCommentReplyMap({});
                            if (nextId) void loadInspectorData(acc, 'posts');
                          }}
                          className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                        >
                          {isSelected ? (isAr ? 'إخفاء' : 'Hide') : (isAr ? 'إدارة' : 'Manage')}
                        </button>
                        {overview.canManage && (
                          <>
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
                            {acc.status === 'needs_reauth' && (
                              <button
                                type="button"
                                disabled={connecting !== null}
                                onClick={() =>
                                  void handleConnect(
                                    acc.accountType === 'instagram_login' ? 'instagram_login' : acc.platform
                                  )
                                }
                                className="ar-btn-primary px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                              >
                                {isAr ? 'إعادة الربط' : 'Reconnect'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAccountAction(acc, 'refresh')}
                              className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                            >
                              {isAr ? 'تحديث الرمز' : 'Refresh'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAccountAction(acc, 'sync')}
                              className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                            >
                              {isAr ? 'مزامنة' : 'Sync'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAccountAction(acc, 'disconnect')}
                              className="px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer"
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

          {/* Account Inspector (Posts / Publish / Insights / Comments) */}
          {selectedAccount && (
            <div className="ar-surface rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--ar-border)' }}>
                <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {selectedAccount.accountName}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {([
                    ['posts', isAr ? 'المحتوى' : 'Content', ImageIcon],
                    ['publish', isAr ? 'نشر' : 'Publish', Send],
                    ['insights', isAr ? 'الإحصاءات' : 'Insights', BarChart3],
                    ['comments', isAr ? 'التعليقات' : 'Comments', MessageSquare],
                  ] as const).map(([key, label, Icon]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setInspectorTab(key);
                        void loadInspectorData(selectedAccount, key);
                      }}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer"
                      style={{
                        backgroundColor: inspectorTab === key ? 'var(--ar-primary-soft)' : 'transparent',
                        color: inspectorTab === key ? 'var(--ar-primary-ink)' : 'var(--ar-text-secondary)',
                      }}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {inspectorTab === 'posts' && (
                inspectorLoading ? (
                  <div className="py-6 flex justify-center"><Loader2 className="w-4 h-4 animate-spin" /></div>
                ) : posts.length === 0 ? (
                  <div className="text-xs py-4 text-center" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'لا توجد منشورات أو لا تتوفر صلاحية القراءة.' : 'No posts returned yet (ensure read scope is granted).'}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {posts.map((p) => (
                      <div key={p.id} className="rounded-lg border p-3 space-y-1.5 text-xs" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}>
                        {p.mediaUrl && <img src={p.mediaUrl} alt="" referrerPolicy="no-referrer" className="w-full h-28 object-cover rounded" />}
                        <div className="line-clamp-2" style={{ color: 'var(--ar-text)' }}>{p.caption || p.id}</div>
                        <div className="font-mono text-[10px] flex items-center justify-between" style={{ color: 'var(--ar-text-muted)' }}>
                          <span>ID: {p.id.slice(-8)}</span>
                          {p.permalink && (
                            <a href={p.permalink} target="_blank" rel="noreferrer" className="underline">
                              {isAr ? 'عرض' : 'Open'}
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )
              )}

              {inspectorTab === 'publish' && (
                <div className="space-y-3 max-w-xl">
                  <textarea
                    rows={3}
                    value={pubText}
                    onChange={(e) => setPubText(e.target.value)}
                    placeholder={
                      selectedAccount.platform === 'facebook'
                        ? isAr ? 'نص المنشور...' : 'Post text...'
                        : selectedAccount.platform === 'instagram'
                          ? isAr ? 'وصف الصورة (Caption)...' : 'Caption...'
                          : isAr ? 'عنوان الفيديو...' : 'Video title...'
                    }
                    className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                  <input
                    type="url"
                    value={pubMediaUrl}
                    onChange={(e) => setPubMediaUrl(e.target.value)}
                    placeholder={
                      selectedAccount.platform === 'tiktok'
                        ? isAr ? 'رابط فيديو HTTPS عام (مطلوب لـ TikTok PULL_FROM_URL)' : 'Public HTTPS video URL (required for TikTok PULL_FROM_URL)'
                        : selectedAccount.platform === 'instagram'
                          ? isAr ? 'رابط صورة HTTPS عام (مطلوب لـ Instagram)' : 'Public HTTPS image URL (required for Instagram)'
                          : isAr ? 'رابط صورة HTTPS اختياري' : 'Optional public HTTPS image URL'
                    }
                    className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono"
                  />
                  {selectedAccount.platform === 'tiktok' && (
                    <div className="flex items-center gap-3 text-xs">
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="radio" checked={pubMode === 'draft'} onChange={() => setPubMode('draft')} />
                        <span>{isAr ? 'مسودة (video.upload)' : 'Inbox draft (video.upload)'}</span>
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer">
                        <input type="radio" checked={pubMode === 'direct'} onChange={() => setPubMode('direct')} />
                        <span>{isAr ? 'نشر مباشر (video.publish)' : 'Direct post (video.publish)'}</span>
                      </label>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={publishing || !overview.canManage}
                    onClick={() => void handlePublish(selectedAccount)}
                    className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    <span>{isAr ? 'نشر الآن' : 'Publish Now'}</span>
                  </button>
                </div>
              )}

              {inspectorTab === 'insights' && (
                inspectorLoading ? (
                  <div className="py-6 flex justify-center"><Loader2 className="w-4 h-4 animate-spin" /></div>
                ) : (
                  <div className="space-y-3">
                    {insightsNote && (
                      <div className="text-xs rounded-lg p-2.5 border" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-secondary)' }}>
                        {insightsNote}
                      </div>
                    )}
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      {insights.map((m) => (
                        <div key={m.name} className="rounded-lg p-3 border" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}>
                          <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{m.title || m.name}</div>
                          <div className="text-lg font-bold font-mono tabular-nums mt-1" style={{ color: 'var(--ar-text)' }}>
                            {m.value === null ? '—' : m.value}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              )}

              {inspectorTab === 'comments' && (
                selectedAccount.platform === 'tiktok' ? (
                  <div className="rounded-lg p-3 border text-xs flex items-start gap-2" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-secondary)' }}>
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--ar-warning)' }} />
                    <span>
                      {isAr
                        ? 'واجهة TikTok Login Kit / Display API الرسمية لا توفر إدارة التعليقات أو الرد عليها. لا تتم محاكاة هذه الميزة.'
                        : 'Official TikTok Login Kit / Display API does not expose comment reading or replies. This capability is not simulated.'}
                    </span>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <input
                        type="text"
                        value={commentsObjectId}
                        onChange={(e) => setCommentsObjectId(e.target.value)}
                        placeholder={isAr ? 'أدخل معرّف المنشور / الوسائط (Post/Media ID)' : 'Enter Post / Media ID'}
                        className="ar-input flex-1 rounded-lg px-3 py-1.5 text-xs font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => void handleFetchComments(selectedAccount)}
                        className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                      >
                        {isAr ? 'جلب التعليقات' : 'Load Comments'}
                      </button>
                    </div>
                    {inspectorLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : comments.length === 0 ? (
                      <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                        {isAr ? 'لا توجد تعليقات محملة.' : 'No comments loaded.'}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {comments.map((c) => (
                          <div key={c.id} className="rounded-lg border p-3 space-y-2 text-xs" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}>
                            <div className="flex items-center justify-between">
                              <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>{c.authorName || c.authorId || 'User'}</span>
                              <span className="font-mono text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>{formatDate(c.createdAt, isAr)}</span>
                            </div>
                            <p style={{ color: 'var(--ar-text-secondary)' }}>{c.text}</p>
                            {overview.canManage && (
                              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                                <input
                                  type="text"
                                  value={commentReplyMap[c.id] || ''}
                                  onChange={(e) => setCommentReplyMap((prev) => ({ ...prev, [c.id]: e.target.value }))}
                                  placeholder={isAr ? 'اكتب رداً...' : 'Write a reply...'}
                                  className="ar-input flex-1 rounded px-2.5 py-1 text-xs"
                                />
                                <button
                                  type="button"
                                  onClick={() => void handleReplyComment(selectedAccount, c.id)}
                                  className="ar-btn-primary px-2.5 py-1 rounded text-xs font-medium cursor-pointer"
                                >
                                  {isAr ? 'رد' : 'Reply'}
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              )}
            </div>
          )}

          {/* Official Capabilities & Scopes Matrix */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="ar-surface rounded-xl p-5 space-y-3">
              <h4 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'القدرات الرسمية المدعومة' : 'Official API Capabilities'}
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                {([
                  ['authentication', isAr ? 'المصادقة OAuth' : 'OAuth Auth'],
                  ['webhooks', 'Webhooks'],
                  ['directMessages', isAr ? 'الرسائل المباشرة' : 'Direct Messages'],
                  ['comments', isAr ? 'التعليقات' : 'Comments'],
                  ['publishing', isAr ? 'النشر' : 'Publishing'],
                  ['insights', isAr ? 'الإحصاءات' : 'Insights'],
                ] as const).map(([key, label]) => {
                  const ok = platformInfo.capabilities[key];
                  return (
                    <div key={key} className="rounded-lg p-2.5 border flex items-center justify-between" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}>
                      <span style={{ color: 'var(--ar-text-secondary)' }}>{label}</span>
                      {ok ? <CheckCircle2 className="w-3.5 h-3.5 text-[var(--ar-success)]" /> : <XCircle className="w-3.5 h-3.5 text-[var(--ar-text-muted)]" />}
                    </div>
                  );
                })}
              </div>
              <ul dir="ltr" className="space-y-1 text-[11px] list-disc ps-4 text-start" style={{ color: 'var(--ar-text-muted)' }}>
                {platformInfo.capabilities.notes.map((note, idx) => (
                  <li key={idx}>{note}</li>
                ))}
              </ul>
            </div>

            <div className="ar-surface rounded-xl p-5 space-y-3">
              <h4 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'الصلاحيات والموافقات المطلوبة' : 'Scopes & App Review Requirements'}
              </h4>
              <div className="space-y-1.5 max-h-60 overflow-y-auto pe-1">
                {platformInfo.scopes.map((sc) => {
                  const req = sc.requirement || (sc.requiresAppReview ? 'app_review' : 'standard');
                  const badgeLabel =
                    req === 'business_verification'
                      ? isAr
                        ? 'توثيق النشاط'
                        : 'Business Verification'
                      : req === 'app_review'
                        ? isAr
                          ? 'مراجعة التطبيق'
                          : 'App Review'
                        : isAr
                          ? 'قياسي'
                          : 'Standard';
                  return (
                    <div key={sc.scope} className="flex items-center justify-between gap-2 text-xs py-1 border-b" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                      <div className="min-w-0" dir="ltr">
                        <code className="font-mono text-[11px]" style={{ color: 'var(--ar-text)' }}>{sc.scope}</code>
                        <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{sc.label}</div>
                      </div>
                      <span
                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0"
                        style={{
                          backgroundColor: req === 'standard' ? 'var(--ar-success-soft)' : 'var(--ar-warning-soft)',
                          color: req === 'standard' ? 'var(--ar-success)' : 'var(--ar-warning)',
                        }}
                      >
                        {badgeLabel}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
