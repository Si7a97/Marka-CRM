import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlink,
  X,
  XCircle,
} from 'lucide-react';
import type { SocialAccountPublic, SocialPlatform, SocialSyncLogRecord, SocialWebhookEventRecord } from '../types.ts';
import type { Lang } from '../lib/i18n.ts';
import {
  socialApi,
  type ExtendedSocialOverview,
  type SocialOAuthFlow,
  type SocialOAuthSelectionPayload,
} from '../lib/socialApi.ts';
import { PlatformIcon } from './PlatformBadge.tsx';

interface SocialMediaSettingsPanelProps {
  tenantId: string;
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onOpenSocialWorkspace?: () => void;
}

const PLATFORM_ORDER: SocialPlatform[] = ['facebook', 'instagram', 'tiktok', 'youtube'];

const PLATFORM_ACCENT: Record<SocialPlatform, string> = {
  facebook: '#1877F2',
  instagram: '#E1306C',
  tiktok: '#111111',
  youtube: '#FF0000',
};

function formatDate(iso: string | undefined, isAr: boolean): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(isAr ? 'ar-EG' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

export function SocialMediaSettingsPanel({
  tenantId,
  lang,
  onToast,
  onOpenSocialWorkspace,
}: SocialMediaSettingsPanelProps) {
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
  const [expandedPermsAccountId, setExpandedPermsAccountId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [pendingSelection, setPendingSelection] = useState<SocialOAuthSelectionPayload | null>(null);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>([]);
  const [selectionSearch, setSelectionSearch] = useState('');
  const [confirmingSelection, setConfirmingSelection] = useState(false);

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
      setError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر تحميل إعدادات التواصل الاجتماعي.'
            : 'Failed to load social media settings.'
      );
    } finally {
      setLoading(false);
    }
  }, [isAr]);

  useEffect(() => {
    void loadData();
  }, [tenantId, loadData]);

  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as {
        type?: string;
        platform?: SocialPlatform;
        connectedCount?: number;
        pendingSelectionId?: string;
        pendingCount?: number;
        error?: string;
      };
      if (!data?.type) return;
      if (data.type === 'SOCIAL_OAUTH_SUCCESS') {
        setConnecting(null);
        if (data.pendingSelectionId) {
          try {
            const sel = await socialApi.getOAuthSelection(data.pendingSelectionId);
            const preselected = sel.candidates
              .filter((c) => c.alreadyConnected && c.existingEnabled !== false)
              .map((c) => c.candidateId);
            setSelectedCandidateIds(
              preselected.length > 0
                ? preselected
                : sel.candidates.length === 1
                  ? [sel.candidates[0].candidateId]
                  : []
            );
            setSelectionSearch('');
            setPendingSelection(sel);
          } catch (err) {
            onToast(
              err instanceof Error
                ? err.message
                : isAr
                  ? 'تعذر تحميل قائمة الصفحات المكتشفة.'
                  : 'Failed to load discovered pages.',
              'err'
            );
          }
          return;
        }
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
    const handler = (event: MessageEvent) => {
      void onMessage(event);
    };
    window.addEventListener('message', handler);
    return () => {
      window.removeEventListener('message', handler);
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
      } else if (platform === 'tiktok_advertiser') {
        const parsed = new URL(res.url);
        const cb = (parsed.searchParams.get('redirect_uri') || '').trim().replace(/\/+$/, '');
        if (
          parsed.host !== 'business-api.tiktok.com' ||
          !cb.endsWith('/api/v1/social/oauth/callback/tiktok_advertiser')
        ) {
          throw new Error(
            isAr
              ? 'تم إيقاف الربط لأن رابط التفويض لا يطابق مسار TikTok Advertiser.'
              : 'Blocked unexpected OAuth redirect: TikTok Advertiser must use business-api.tiktok.com with /callback/tiktok_advertiser.'
          );
        }
      } else if (platform === 'tiktok_account_holder') {
        const parsed = new URL(res.url);
        const cb = (parsed.searchParams.get('redirect_uri') || '').trim().replace(/\/+$/, '');
        if (
          parsed.host !== 'www.tiktok.com' ||
          !cb.endsWith('/api/v1/social/oauth/callback/tiktok_account_holder')
        ) {
          throw new Error(
            isAr
              ? 'تم إيقاف الربط لأن رابط التفويض لا يطابق مسار TikTok Account Holder.'
              : 'Blocked unexpected OAuth redirect: TikTok Account Holder must use www.tiktok.com with /callback/tiktok_account_holder.'
          );
        }
      }
      const popup = window.open(res.url, `marka_oauth_${platform}`, 'width=640,height=720');
      if (!popup) {
        setConnecting(null);
        onToast(
          isAr
            ? 'تم حظر النافذة المنبثقة. الرجاء السماح بالنوافذ المنبثقة والمحاولة مجدداً.'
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

  const handleToggleEnabled = async (account: SocialAccountPublic) => {
    const nextEnabled = account.enabled === false;
    setBusyAccountId(account.id);
    try {
      const res = await socialApi.toggleAccount(account.id, nextEnabled);
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              accounts: prev.accounts.map((a) => (a.id === account.id ? res.account : a)),
            }
          : prev
      );
      onToast(
        nextEnabled
          ? isAr
            ? `تم تفعيل ${account.accountName} داخل النظام.`
            : `${account.accountName} enabled in CRM.`
          : isAr
            ? `تم تعطيل ${account.accountName} مؤقتاً دون حذف الاتصال أو الرموز.`
            : `${account.accountName} disabled in CRM (tokens preserved).`
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update account state.', 'err');
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleAccountAction = async (
    account: SocialAccountPublic,
    action: 'refresh' | 'sync' | 'subscribe' | 'disconnect' | 'remove'
  ) => {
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
      } else if (action === 'remove') {
        await socialApi.removeAccount(account.id);
        setConfirmRemoveId(null);
        if (expandedPermsAccountId === account.id) setExpandedPermsAccountId(null);
        onToast(isAr ? `تم حذف "${account.accountName}" نهائياً من النظام.` : `Removed "${account.accountName}" from CRM.`);
      } else {
        await socialApi.disconnectAccount(account.id);
        if (expandedPermsAccountId === account.id) setExpandedPermsAccountId(null);
        onToast(isAr ? 'تم فصل الحساب وحذف الرموز المشفرة.' : 'Account disconnected and encrypted tokens cleared.');
      }
      await loadData(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Action failed.', 'err');
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleConfirmSelection = async () => {
    if (!pendingSelection) return;
    if (selectedCandidateIds.length === 0) {
      onToast(isAr ? 'اختر صفحة واحدة على الأقل لتفعيلها.' : 'Select at least one page to activate.', 'err');
      return;
    }
    setConfirmingSelection(true);
    try {
      const res = await socialApi.confirmOAuthSelection(pendingSelection.selectionId, selectedCandidateIds);
      setPendingSelection(null);
      setSelectedCandidateIds([]);
      onToast(
        isAr
          ? `تم إضافة وتفعيل ${res.connectedCount} صفحة بنجاح في MARKA CRM.`
          : `Activated ${res.connectedCount} selected page(s) in MARKA CRM.`
      );
      await loadData(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to activate selected pages.', 'err');
    } finally {
      setConfirmingSelection(false);
    }
  };

  if (loading && !overview) {
    return (
      <div
        className="ar-surface rounded-xl p-8 flex items-center justify-center gap-2 text-sm"
        style={{ color: 'var(--ar-text-muted)' }}
      >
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
          <button
            type="button"
            onClick={() => void loadData()}
            className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
          >
            {isAr ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      </div>
    );
  }

  const canManageConnections = Boolean(overview.canManageConnections);
  const platformInfo = overview.platforms.find((p) => p.platform === activePlatform)!;
  const platformAccounts = overview.accounts.filter((a) => a.platform === activePlatform);
  const displayCallbackUrl =
    activePlatform === 'instagram'
      ? `${window.location.origin}${overview.instagramLoginCallbackPath || '/api/v1/social/oauth/callback/instagram_login'}`
      : `${window.location.origin}${overview.callbackPaths[activePlatform]}`;
  const displayTikTokAdvertiserCallbackUrl = `${window.location.origin}${overview.tiktokAdvertiserCallbackPath || '/api/v1/social/oauth/callback/tiktok_advertiser'}`;
  const displayTikTokAccountHolderCallbackUrl = `${window.location.origin}${overview.tiktokAccountHolderCallbackPath || '/api/v1/social/oauth/callback/tiktok_account_holder'}`;
  const displayWebhookUrl =
    activePlatform === 'tiktok'
      ? `${window.location.origin}/api/v1/webhooks/social/tiktok`
      : `${window.location.origin}/api/v1/webhooks/social/meta`;

  const statusMeta = (status: SocialAccountPublic['status']) => {
    if (status === 'connected')
      return {
        label: isAr ? 'متصل' : 'Connected',
        color: 'var(--ar-success)',
        bg: 'var(--ar-success-soft)',
        Icon: CheckCircle2,
      };
    if (status === 'needs_reauth')
      return {
        label: isAr ? 'يتطلب إعادة ربط' : 'Needs Re-auth',
        color: 'var(--ar-warning)',
        bg: 'var(--ar-warning-soft)',
        Icon: AlertTriangle,
      };
    if (status === 'error')
      return {
        label: isAr ? 'خطأ' : 'Error',
        color: 'var(--ar-danger)',
        bg: 'var(--ar-danger-soft)',
        Icon: XCircle,
      };
    return {
      label: isAr ? 'غير متصل' : 'Disconnected',
      color: 'var(--ar-text-muted)',
      bg: 'var(--ar-surface-muted)',
      Icon: Unlink,
    };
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
        text: isAr
          ? `تنتهي صلاحية الرمز خلال ${daysLeft} يوم`
          : `Token expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`,
      };
    }
    return null;
  };

  return (
    <div className="space-y-4">
      {/* Header Banner: Connection-only Settings + Shortcut to Management */}
      <div className="ar-surface rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-base font-bold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'ربط حسابات التواصل الاجتماعي' : 'Social Account Connections'}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
            {isAr
              ? 'اربط صفحات وحسابات Facebook وInstagram وTikTok، واختر الصفحات المفعلة داخل النظام. للنشر والجدولة وإدارة المحتوى استخدم تبويب Social Media.'
              : 'Connect Facebook Pages, Instagram, and TikTok accounts via OAuth and toggle which ones are enabled in CRM. Use the Social Media workspace for publishing, drafts, and scheduling.'}
          </p>
        </div>
        {onOpenSocialWorkspace && (
          <button
            type="button"
            onClick={onOpenSocialWorkspace}
            className="ar-btn-secondary px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <span>{isAr ? 'فتح إدارة المحتوى والنشر' : 'Open Social Media Management'}</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {!canManageConnections && (
        <div
          className="rounded-xl p-3.5 border flex items-start gap-2.5 text-xs"
          style={{
            backgroundColor: 'var(--ar-warning-soft)',
            borderColor: 'var(--ar-border)',
            color: 'var(--ar-text)',
          }}
        >
          <Lock className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--ar-warning)' }} />
          <div>
            <div className="font-semibold" style={{ color: 'var(--ar-warning)' }}>
              {isAr ? 'للقراءة فقط — محصور على أدمن البزنس' : 'Read-Only — Business Admin Only'}
            </div>
            <p className="mt-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? 'إضافة صفحات التواصل الاجتماعي أو تفعيلها أو فصلها أو حذفها في حسابات الشركات المضافة محصورة على أدمن البزنس الخاص بها فقط، بينما يتحكم الأونر في صفحات شركة الأونر الرئيسية بالكامل.'
                : 'Adding, toggling, disconnecting, or removing Social Media pages inside client businesses is strictly restricted to that workspace’s Business Admin. The Owner has full control inside the Owner HQ workspace.'}
            </p>
          </div>
        </div>
      )}

      {/* 3-Platform Connection Overview Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {PLATFORM_ORDER.map((p) => {
          const info = overview.platforms.find((x) => x.platform === p)!;
          const accs = overview.accounts.filter((a) => a.platform === p);
          const connectedCount = accs.filter((a) => a.status === 'connected').length;
          const enabledCount = accs.filter((a) => a.status === 'connected' && a.enabled !== false).length;
          const needsReauthCount = accs.filter((a) => a.status === 'needs_reauth' || a.status === 'error').length;
          const isSelected = activePlatform === p && subView === 'overview';
          const effectiveConfigured = p === 'instagram' ? Boolean(overview.instagramLoginConfigured) : info.configured;
          const connectFlow: SocialOAuthFlow = p === 'instagram' ? 'instagram_login' : p;
          const canConnect =
            canManageConnections && effectiveConfigured && overview.encryptionConfigured && connecting !== connectFlow;
          return (
            <div
              key={p}
              onClick={() => {
                setActivePlatform(p);
                setSubView('overview');
                setExpandedPermsAccountId(null);
              }}
              className="ar-surface rounded-xl p-4 space-y-3 cursor-pointer transition-colors"
              style={
                isSelected
                  ? { borderColor: 'var(--ar-primary)', boxShadow: '0 0 0 1px var(--ar-primary)' }
                  : undefined
              }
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
                    <div
                      className="text-[11px] font-medium mt-0.5"
                      style={{
                        color:
                          needsReauthCount > 0
                            ? 'var(--ar-warning)'
                            : connectedCount > 0
                              ? 'var(--ar-success)'
                              : effectiveConfigured
                                ? 'var(--ar-text-muted)'
                                : 'var(--ar-warning)',
                      }}
                    >
                      {needsReauthCount > 0
                        ? isAr
                          ? `${needsReauthCount} يتطلب إعادة ربط`
                          : `${needsReauthCount} needs re-auth`
                        : connectedCount > 0
                          ? isAr
                            ? `${enabledCount}/${connectedCount} مفعل`
                            : `${enabledCount}/${connectedCount} enabled`
                          : effectiveConfigured
                            ? isAr
                              ? 'جاهز للربط'
                              : 'Ready to connect'
                            : isAr
                              ? 'مفاتيح API ناقصة'
                              : 'Config required'}
                    </div>
                  </div>
                </div>
                <span
                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0"
                  style={{
                    backgroundColor: info.capabilities.directMessages
                      ? 'var(--ar-success-soft)'
                      : 'var(--ar-surface-muted)',
                    color: info.capabilities.directMessages ? 'var(--ar-success)' : 'var(--ar-text-muted)',
                  }}
                >
                  {info.capabilities.directMessages
                    ? isAr
                      ? 'رسائل مباشرة'
                      : 'DM Ready'
                    : isAr
                      ? 'بدون DM رسمي'
                      : 'No DM API'}
                </span>
              </div>

              <div className="text-[11px] leading-relaxed line-clamp-2" style={{ color: 'var(--ar-text-secondary)' }}>
                {p === 'facebook'
                  ? isAr
                    ? 'صفحات فيسبوك ورسائل Messenger وإعدادات Webhook.'
                    : 'Facebook Pages, Messenger DM connection, and webhooks.'
                  : p === 'instagram'
                    ? isAr
                      ? 'ربط مستقل عبر Instagram Login الرسمي بدون الحاجة لصفحة فيسبوك.'
                      : 'Independent Instagram Login (www.instagram.com/oauth/authorize) — no Facebook Page required.'
                    : isAr
                      ? 'ربط الحساب الرسمي عبر TikTok Login Kit.'
                      : 'Official TikTok Login Kit & account authorization.'}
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
                  {connecting === connectFlow ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <ExternalLink className="w-3 h-3" />
                  )}
                  <span>
                    {needsReauthCount > 0
                      ? isAr
                        ? 'إعادة الربط'
                        : 'Reconnect'
                      : connectedCount > 0
                        ? isAr
                          ? 'إضافة حساب'
                          : 'Add Account'
                        : isAr
                          ? 'ربط الآن'
                          : 'Connect'}
                  </span>
                </button>
                <span
                  className="text-[10px] font-medium"
                  style={{ color: isSelected ? 'var(--ar-primary-ink)' : 'var(--ar-text-muted)' }}
                >
                  {isSelected ? (isAr ? 'مُحدد' : 'Viewing') : isAr ? 'عرض' : 'View'}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Platform Tabs & Logs Switcher */}
      <div className="ar-surface rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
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
                  setExpandedPermsAccountId(null);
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
                  <span
                    className="font-mono text-[10px] px-1.5 rounded"
                    style={{ backgroundColor: 'var(--ar-success-soft)', color: 'var(--ar-success)' }}
                  >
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
            style={
              subView === 'logs'
                ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }
                : undefined
            }
          >
            {isAr ? 'سجل المزامنة' : 'Sync Logs'}
          </button>
          <button
            type="button"
            onClick={() => setSubView(subView === 'webhooks' ? 'overview' : 'webhooks')}
            className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
            style={
              subView === 'webhooks'
                ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }
                : undefined
            }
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
          <div
            className="px-4 py-3 border-b text-xs font-semibold"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            {isAr ? 'سجل عمليات المزامنة والربط' : 'Social Sync & OAuth Logs'}
          </div>
          {logs.length === 0 ? (
            <div className="p-6 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لا توجد سجلات بعد.' : 'No sync logs recorded yet.'}
            </div>
          ) : (
            <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              {logs.map((l) => (
                <div
                  key={l.id}
                  className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-3 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-semibold uppercase text-[10px]" style={{ color: PLATFORM_ACCENT[l.platform] }}>
                      {l.platform}
                    </span>
                    <span className="font-mono text-[11px]" dir="ltr" style={{ color: 'var(--ar-text-secondary)' }}>
                      {l.action}
                    </span>
                    <span className="truncate" style={{ color: 'var(--ar-text)' }}>
                      {l.message}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                      style={{
                        backgroundColor:
                          l.status === 'ok'
                            ? 'var(--ar-success-soft)'
                            : l.status === 'failed'
                              ? 'var(--ar-danger-soft)'
                              : 'var(--ar-warning-soft)',
                        color:
                          l.status === 'ok'
                            ? 'var(--ar-success)'
                            : l.status === 'failed'
                              ? 'var(--ar-danger)'
                              : 'var(--ar-warning)',
                      }}
                    >
                      {l.status}
                    </span>
                    <span className="font-mono text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {formatDate(l.createdAt, isAr)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subView === 'webhooks' && (
        <div className="ar-surface rounded-xl overflow-hidden">
          <div
            className="px-4 py-3 border-b text-xs font-semibold"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            {isAr ? 'أحداث Webhook الموقّعة' : 'Verified Webhook Events'}
          </div>
          {webhookEvents.length === 0 ? (
            <div className="p-6 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لم تصل أحداث Webhook بعد.' : 'No verified webhook events received yet.'}
            </div>
          ) : (
            <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              {webhookEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-3 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span
                      className="font-semibold uppercase text-[10px]"
                      style={{ color: PLATFORM_ACCENT[ev.platform] }}
                    >
                      {ev.platform}
                    </span>
                    <span className="font-mono text-[11px]" dir="ltr" style={{ color: 'var(--ar-text)' }}>
                      {ev.eventType}
                    </span>
                    <span className="truncate font-mono text-[10px]" dir="ltr" style={{ color: 'var(--ar-text-muted)' }}>
                      {ev.providerEventId}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className="text-[10px] font-semibold"
                      style={{ color: ev.status === 'processed' ? 'var(--ar-success)' : 'var(--ar-text-muted)' }}
                    >
                      {ev.status}
                    </span>
                    <span className="font-mono text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {formatDate(ev.receivedAt, isAr)}
                    </span>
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
                          activePlatform === 'instagram'
                            ? Boolean(overview.instagramLoginConfigured)
                            : platformInfo.configured
                        )
                          ? 'var(--ar-success-soft)'
                          : 'var(--ar-warning-soft)',
                        color: (
                          activePlatform === 'instagram'
                            ? Boolean(overview.instagramLoginConfigured)
                            : platformInfo.configured
                        )
                          ? 'var(--ar-success)'
                          : 'var(--ar-warning)',
                      }}
                    >
                      {(activePlatform === 'instagram'
                        ? Boolean(overview.instagramLoginConfigured)
                        : platformInfo.configured) ? (
                        <ShieldCheck className="w-3 h-3" />
                      ) : (
                        <ShieldAlert className="w-3 h-3" />
                      )}
                      {(activePlatform === 'instagram'
                        ? Boolean(overview.instagramLoginConfigured)
                        : platformInfo.configured)
                        ? isAr
                          ? 'بيانات التطبيق مهيأة'
                          : 'App Credentials Ready'
                        : isAr
                          ? 'بانتظار مفاتيح API'
                          : 'Credentials Missing'}
                    </span>
                  </div>
                  <p
                    dir={activePlatform === 'instagram' && isAr ? 'rtl' : 'ltr'}
                    className="text-xs mt-1 text-start"
                    style={{ color: 'var(--ar-text-secondary)' }}
                  >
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
                    !canManageConnections ||
                    !(activePlatform === 'instagram'
                      ? Boolean(overview.instagramLoginConfigured)
                      : platformInfo.configured) ||
                    !overview.encryptionConfigured ||
                    connecting !== null
                  }
                  onClick={() =>
                    void handleConnect(activePlatform === 'instagram' ? 'instagram_login' : activePlatform)
                  }
                  className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {connecting === (activePlatform === 'instagram' ? 'instagram_login' : activePlatform) ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ExternalLink className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {activePlatform === 'instagram'
                      ? isAr
                        ? 'ربط Instagram (مستقل)'
                        : 'Connect Instagram'
                      : isAr
                        ? `ربط ${platformInfo.label} عبر OAuth`
                        : `Connect ${platformInfo.label}`}
                  </span>
                </button>
                {activePlatform === 'instagram' && (
                  <button
                    type="button"
                    disabled={
                      !canManageConnections || !platformInfo.configured || !overview.encryptionConfigured || connecting !== null
                    }
                    onClick={() => void handleConnect('instagram')}
                    className="ar-btn-secondary px-3 py-2 rounded-lg text-[11px] font-medium flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>{isAr ? 'عبر Facebook (القديم)' : 'Via Facebook (Legacy)'}</span>
                  </button>
                )}
                {activePlatform === 'tiktok' && (
                  <>
                    <button
                      type="button"
                      disabled={
                        !canManageConnections ||
                        !overview.tiktokBusinessConfigured ||
                        !overview.encryptionConfigured ||
                        connecting !== null
                      }
                      onClick={() => void handleConnect('tiktok_advertiser')}
                      className="ar-btn-secondary px-3 py-2 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {connecting === 'tiktok_advertiser' ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <ExternalLink className="w-3 h-3" />
                      )}
                      <span>{isAr ? 'ربط مُعلن TikTok Business' : 'Connect Advertiser'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={
                        !canManageConnections ||
                        !overview.tiktokBusinessConfigured ||
                        !overview.encryptionConfigured ||
                        connecting !== null
                      }
                      onClick={() => void handleConnect('tiktok_account_holder')}
                      className="ar-btn-secondary px-3 py-2 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {connecting === 'tiktok_account_holder' ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <ExternalLink className="w-3 h-3" />
                      )}
                      <span>{isAr ? 'ربط حساب TikTok Business العضوي' : 'Connect Account Holder'}</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {(!overview.encryptionConfigured ||
              (activePlatform === 'instagram'
                ? (overview.instagramLoginMissingConfig || []).length > 0
                : platformInfo.missingConfig.length > 0)) && (
              <div
                className="rounded-lg p-3 border text-xs space-y-1.5"
                style={{
                  backgroundColor: 'var(--ar-warning-soft)',
                  borderColor: 'var(--ar-border)',
                  color: 'var(--ar-text)',
                }}
              >
                <div className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--ar-warning)' }}>
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>
                    {isAr
                      ? 'متطلبات الربط الخارجي غير مكتملة على الخادم:'
                      : 'External server configuration required before connecting:'}
                  </span>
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
                    <span
                      key={key}
                      className="px-1.5 py-0.5 rounded bg-[var(--ar-surface)] border border-[var(--ar-border)] break-all"
                    >
                      {key}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Official Callback & Webhook URLs */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
              {[
                {
                  key: 'cb',
                  label:
                    activePlatform === 'tiktok'
                      ? isAr
                        ? 'رابط OAuth Callback (Login Kit v2)'
                        : 'OAuth Redirect URI (Login Kit v2)'
                      : isAr
                        ? 'رابط OAuth Callback'
                        : 'OAuth Redirect URI',
                  value: displayCallbackUrl,
                },
                ...(activePlatform === 'tiktok'
                  ? [
                      {
                        key: 'tt_adv_cb',
                        label: isAr
                          ? 'رابط TikTok Advertiser Redirect URL (v1.3)'
                          : 'TikTok Advertiser Redirect URL (v1.3)',
                        value: displayTikTokAdvertiserCallbackUrl,
                      },
                      {
                        key: 'tt_holder_cb',
                        label: isAr
                          ? 'رابط TikTok Account Holder Redirect URL (v1.3)'
                          : 'TikTok Account Holder Redirect URL (v1.3)',
                        value: displayTikTokAccountHolderCallbackUrl,
                      },
                    ]
                  : []),
                { key: 'wh', label: isAr ? 'رابط Webhook الموقّع' : 'Signed Webhook URL', value: displayWebhookUrl },
              ].map((item) => (
                <div
                  key={item.key}
                  className="rounded-lg p-2.5 border"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
                >
                  <div
                    className="text-[10px] font-semibold uppercase tracking-wide mb-1"
                    style={{ color: 'var(--ar-text-muted)' }}
                  >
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
                      {copiedKey === item.key ? (
                        <Check className="w-3.5 h-3.5 text-[var(--ar-success)]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-[var(--ar-text-muted)]" />
                      )}
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {activePlatform === 'tiktok' && (overview.tiktokBusinessMissingConfig || []).length > 0 && (
              <div
                className="rounded-lg p-3 border text-xs space-y-1.5"
                style={{
                  backgroundColor: 'var(--ar-surface-muted)',
                  borderColor: 'var(--ar-border-subtle)',
                  color: 'var(--ar-text)',
                }}
              >
                <div className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--ar-text-secondary)' }}>
                  <ShieldAlert className="w-3.5 h-3.5" style={{ color: 'var(--ar-warning)' }} />
                  <span>
                    {isAr
                      ? 'لتفعيل مساري TikTok for Business (Advertiser & Account Holder)، أضف المتغيرات التالية على الخادم:'
                      : 'To enable TikTok for Business (Advertiser & Account Holder) flows, configure on the server:'}
                  </span>
                </div>
                <div className="font-mono text-[11px] flex flex-wrap gap-1.5" dir="ltr">
                  {(overview.tiktokBusinessMissingConfig || []).map((key) => (
                    <span
                      key={key}
                      className="px-1.5 py-0.5 rounded bg-[var(--ar-surface)] border border-[var(--ar-border)] break-all"
                    >
                      {key}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Connected & Discovered Accounts with CRM Enable/Disable Toggle */}
          <div className="ar-surface rounded-xl overflow-hidden">
            <div
              className="px-5 py-3 border-b flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--ar-border)' }}
            >
              <div>
                <h4 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? `حسابات وصفحات ${platformInfo.label}` : `Connected ${platformInfo.label} Accounts & Pages`}
                </h4>
                <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'فعّل أو عطّل ظهور كل صفحة/حساب داخل النظام دون حذف الاتصال أو إلغاء الرموز.'
                    : 'Enable or disable which connected pages/accounts are active in CRM without revoking tokens.'}
                </p>
              </div>
              <span className="font-mono text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {platformAccounts.length}
              </span>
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
                  const isEnabled = acc.enabled !== false;
                  const showPerms = expandedPermsAccountId === acc.id;
                  return (
                    <div key={acc.id} className="p-4 space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          {acc.avatarUrl ? (
                            <img
                              src={acc.avatarUrl}
                              alt={acc.accountName}
                              referrerPolicy="no-referrer"
                              className={`w-10 h-10 rounded-full object-cover shrink-0 ${isEnabled ? '' : 'opacity-50'}`}
                            />
                          ) : (
                            <span
                              className={`w-10 h-10 rounded-full flex items-center justify-center text-white shrink-0 ${isEnabled ? '' : 'opacity-50'}`}
                              style={{ backgroundColor: PLATFORM_ACCENT[acc.platform] }}
                            >
                              <PlatformIcon platform={acc.platform} className="w-4 h-4" />
                            </span>
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                                {acc.accountName}
                              </span>
                              <span
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold"
                                style={{ backgroundColor: sm.bg, color: sm.color }}
                              >
                                <sm.Icon className="w-3 h-3" />
                                {sm.label}
                              </span>
                              {!isEnabled && (
                                <span
                                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                                  style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}
                                >
                                  {isAr ? 'معطّل في CRM' : 'Disabled in CRM'}
                                </span>
                              )}
                              {acc.platform === 'instagram' && (
                                <span
                                  className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                                  style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                                >
                                  {acc.accountType === 'instagram_login'
                                    ? isAr
                                      ? 'Instagram Login (مستقل)'
                                      : 'Instagram Login'
                                    : isAr
                                      ? 'عبر Facebook'
                                      : 'via Facebook'}
                                </span>
                              )}
                              {acc.platform === 'tiktok' && (
                                <span
                                  className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                                  style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                                >
                                  {acc.accountType === 'tiktok_advertiser'
                                    ? isAr
                                      ? 'Advertiser API (v1.3)'
                                      : 'Advertiser API'
                                    : acc.accountType === 'tiktok_business_account'
                                      ? isAr
                                        ? 'TikTok Account Holder (v1.3)'
                                        : 'Account Holder (v1.3)'
                                      : isAr
                                        ? 'Login Kit v2'
                                        : 'Login Kit v2'}
                                </span>
                              )}
                              {acc.platform === 'youtube' && (
                                <span
                                  className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                                  style={{ backgroundColor: 'rgba(255,0,0,0.12)', color: '#FF0000' }}
                                >
                                  {isAr ? 'قناة YouTube' : 'YouTube Channel'}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                              {acc.username ? `${acc.username.startsWith('@') ? acc.username : `@${acc.username}`} · ` : ''}ID: {acc.providerAccountId}
                              {acc.providerIdentifiers?.linkedPageName
                                ? ` · Page: ${acc.providerIdentifiers.linkedPageName}`
                                : ''}
                              {acc.platform === 'youtube' && acc.providerIdentifiers?.subscriberCount
                                ? ` · ${Number(acc.providerIdentifiers.subscriberCount).toLocaleString()} ${isAr ? 'مشترك' : 'subs'}`
                                : ''}
                              {acc.platform === 'youtube' && acc.providerIdentifiers?.videoCount
                                ? ` · ${Number(acc.providerIdentifiers.videoCount).toLocaleString()} ${isAr ? 'فيديو' : 'videos'}`
                                : ''}
                              {acc.lastSyncAt ? ` · ${formatDate(acc.lastSyncAt, isAr)}` : ''}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[10px]">
                              {acc.platform !== 'tiktok' && acc.platform !== 'youtube' && (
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
                                    ? isAr
                                      ? 'Webhook مُفعّل'
                                      : 'Webhook Subscribed'
                                    : isAr
                                      ? 'Webhook غير مؤكد'
                                      : 'Webhook Pending'}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => setExpandedPermsAccountId(showPerms ? null : acc.id)}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-medium cursor-pointer"
                                style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
                              >
                                <span>
                                  {isAr
                                    ? `الصلاحيات: ${acc.permissions.filter((p) => p.granted).length}/${acc.permissions.length}`
                                    : `Scopes: ${acc.permissions.filter((p) => p.granted).length}/${acc.permissions.length}`}
                                </span>
                                {showPerms ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                              </button>
                              {(() => {
                                const expNotice = getExpiryNotice(acc.tokenExpiresAt);
                                if (!expNotice) return null;
                                return (
                                  <span
                                    className="px-1.5 py-0.5 rounded font-medium"
                                    style={{
                                      backgroundColor:
                                        expNotice.tone === 'danger' ? 'var(--ar-danger-soft)' : 'var(--ar-warning-soft)',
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

                        {canManageConnections && (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {acc.status !== 'disconnected' && (
                              <label
                                className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer select-none px-2 py-1 rounded-lg border"
                                style={{
                                  borderColor: 'var(--ar-border)',
                                  backgroundColor: 'var(--ar-surface-muted)',
                                  color: 'var(--ar-text)',
                                }}
                              >
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={isEnabled}
                                  disabled={isBusy}
                                  onClick={() => void handleToggleEnabled(acc)}
                                  className="relative inline-flex h-5 w-9 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50"
                                  style={{
                                    backgroundColor: isEnabled ? 'var(--ar-success)' : 'var(--ar-border)',
                                  }}
                                >
                                  <span
                                    className="inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform"
                                    style={{
                                      transform: isEnabled
                                        ? isAr
                                          ? 'translateX(-18px)'
                                          : 'translateX(18px)'
                                        : isAr
                                          ? 'translateX(-3px)'
                                          : 'translateX(3px)',
                                    }}
                                  />
                                </button>
                                <span className="text-[11px]">
                                  {isEnabled ? (isAr ? 'مفعّل' : 'Enabled') : isAr ? 'معطّل' : 'Disabled'}
                                </span>
                              </label>
                            )}

                            {acc.platform !== 'tiktok' && acc.platform !== 'youtube' && acc.status === 'connected' && (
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
                                    acc.accountType === 'instagram_login'
                                      ? 'instagram_login'
                                      : acc.accountType === 'tiktok_advertiser'
                                        ? 'tiktok_advertiser'
                                        : acc.accountType === 'tiktok_business_account'
                                          ? 'tiktok_account_holder'
                                          : acc.platform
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
                            {acc.status !== 'disconnected' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleAccountAction(acc, 'disconnect')}
                                className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                              >
                                {isAr ? 'فصل' : 'Disconnect'}
                              </button>
                            )}
                            {confirmRemoveId === acc.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleAccountAction(acc, 'remove')}
                                  className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-white cursor-pointer"
                                  style={{ backgroundColor: 'var(--ar-danger)' }}
                                >
                                  {isAr ? 'تأكيد الحذف' : 'Confirm Remove'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmRemoveId(null)}
                                  className="ar-btn-secondary px-2 py-1.5 rounded-lg text-xs cursor-pointer"
                                >
                                  {isAr ? 'إلغاء' : 'Cancel'}
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmRemoveId(acc.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer"
                                style={{ borderColor: 'var(--ar-danger)', color: 'var(--ar-danger)' }}
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>{isAr ? 'حذف' : 'Remove'}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {showPerms && (
                        <div
                          className="rounded-lg p-3 border grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs"
                          style={{
                            borderColor: 'var(--ar-border-subtle)',
                            backgroundColor: 'var(--ar-surface-muted)',
                          }}
                        >
                          {acc.permissions.map((perm) => (
                            <div key={perm.scope} className="flex items-center justify-between gap-2">
                              <code dir="ltr" className="font-mono text-[11px] truncate" style={{ color: 'var(--ar-text)' }}>
                                {perm.scope}
                              </code>
                              <span
                                className="text-[10px] font-semibold shrink-0"
                                style={{ color: perm.granted ? 'var(--ar-success)' : 'var(--ar-text-muted)' }}
                              >
                                {perm.granted ? (isAr ? 'ممنوحة' : 'Granted') : isAr ? 'غير ممنوحة' : 'Missing'}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Official Capabilities & Scopes Matrix */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="ar-surface rounded-xl p-5 space-y-3">
              <h4 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'القدرات الرسمية المدعومة' : 'Official API Capabilities'}
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                {(
                  [
                    ['authentication', isAr ? 'المصادقة OAuth' : 'OAuth Auth'],
                    ['webhooks', 'Webhooks'],
                    ['directMessages', isAr ? 'الرسائل المباشرة' : 'Direct Messages'],
                    ['comments', isAr ? 'التعليقات' : 'Comments'],
                    ['publishing', isAr ? 'النشر' : 'Publishing'],
                    ['insights', isAr ? 'الإحصاءات' : 'Insights'],
                  ] as const
                ).map(([key, label]) => {
                  const ok = platformInfo.capabilities[key];
                  return (
                    <div
                      key={key}
                      className="rounded-lg p-2.5 border flex items-center justify-between"
                      style={{
                        borderColor: 'var(--ar-border-subtle)',
                        backgroundColor: 'var(--ar-surface-muted)',
                      }}
                    >
                      <span style={{ color: 'var(--ar-text-secondary)' }}>{label}</span>
                      {ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[var(--ar-success)]" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-[var(--ar-text-muted)]" />
                      )}
                    </div>
                  );
                })}
              </div>
              <ul
                dir="ltr"
                className="space-y-1 text-[11px] list-disc ps-4 text-start"
                style={{ color: 'var(--ar-text-muted)' }}
              >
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
                    <div
                      key={sc.scope}
                      className="flex items-center justify-between gap-2 text-xs py-1 border-b"
                      style={{ borderColor: 'var(--ar-border-subtle)' }}
                    >
                      <div className="min-w-0" dir="ltr">
                        <code className="font-mono text-[11px]" style={{ color: 'var(--ar-text)' }}>
                          {sc.scope}
                        </code>
                        <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                          {sc.label}
                        </div>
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

      {/* Selective Page Activation Modal (Business Admin chooses ONLY specific Meta pages to keep active) */}
      {pendingSelection && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div
            className="ar-surface rounded-2xl w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden border shadow-xl"
            style={{ borderColor: 'var(--ar-border)' }}
          >
            <div
              className="px-5 py-4 border-b flex items-center justify-between gap-3"
              style={{ borderColor: 'var(--ar-border)' }}
            >
              <div>
                <h3 className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
                  {isAr
                    ? 'اختر الصفحات المطلوب تفعيلها في النظام'
                    : 'Select Pages to Activate in MARKA CRM'}
                </h3>
                <p className="text-[11px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'الصفحات المختارة فقط هي التي سيتم ربطها وتفعيلها على الأبلكيشن.'
                    : 'Only the checked pages/accounts will be connected and active in MARKA CRM.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPendingSelection(null);
                  setSelectedCandidateIds([]);
                }}
                className="p-1.5 rounded-lg hover:bg-[var(--ar-surface-muted)] cursor-pointer"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 overflow-y-auto flex-1">
              {pendingSelection.candidates.length > 4 && (
                <div className="relative">
                  <Search
                    className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3"
                    style={{ color: 'var(--ar-text-muted)' }}
                  />
                  <input
                    value={selectionSearch}
                    onChange={(e) => setSelectionSearch(e.target.value)}
                    placeholder={isAr ? 'ابحث باسم الصفحة...' : 'Search pages...'}
                    className="ar-input w-full rounded-lg ps-8 pe-3 py-1.5 text-xs"
                  />
                </div>
              )}

              <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                <span>
                  {isAr
                    ? `تم اختيار ${selectedCandidateIds.length} من ${pendingSelection.candidates.length}`
                    : `${selectedCandidateIds.length} of ${pendingSelection.candidates.length} selected`}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedCandidateIds(pendingSelection.candidates.map((c) => c.candidateId))
                    }
                    className="hover:underline cursor-pointer"
                    style={{ color: 'var(--ar-primary-ink)' }}
                  >
                    {isAr ? 'تحديد الكل' : 'Select All'}
                  </button>
                  <span>·</span>
                  <button
                    type="button"
                    onClick={() => setSelectedCandidateIds([])}
                    className="hover:underline cursor-pointer"
                    style={{ color: 'var(--ar-text-secondary)' }}
                  >
                    {isAr ? 'إلغاء الكل' : 'Clear'}
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                {pendingSelection.candidates
                  .filter((c) => {
                    const q = selectionSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      c.accountName.toLowerCase().includes(q) ||
                      (c.username || '').toLowerCase().includes(q) ||
                      c.providerAccountId.toLowerCase().includes(q)
                    );
                  })
                  .map((cand) => {
                    const checked = selectedCandidateIds.includes(cand.candidateId);
                    return (
                      <label
                        key={cand.candidateId}
                        className="flex items-center justify-between gap-3 p-3 rounded-xl border cursor-pointer transition-colors"
                        style={{
                          borderColor: checked ? 'var(--ar-primary)' : 'var(--ar-border-subtle)',
                          backgroundColor: checked ? 'var(--ar-primary-soft)' : 'var(--ar-surface-muted)',
                        }}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedCandidateIds((prev) =>
                                prev.includes(cand.candidateId)
                                  ? prev.filter((id) => id !== cand.candidateId)
                                  : [...prev, cand.candidateId]
                              )
                            }
                            className="w-4 h-4 accent-[var(--ar-primary)] shrink-0 cursor-pointer"
                          />
                          {cand.avatarUrl ? (
                            <img
                              src={cand.avatarUrl}
                              alt={cand.accountName}
                              referrerPolicy="no-referrer"
                              className="w-8 h-8 rounded-full object-cover shrink-0"
                            />
                          ) : (
                            <span
                              className="w-8 h-8 rounded-full flex items-center justify-center text-white shrink-0"
                              style={{ backgroundColor: PLATFORM_ACCENT[pendingSelection.platform] }}
                            >
                              <PlatformIcon platform={pendingSelection.platform} className="w-4 h-4" />
                            </span>
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                              {cand.accountName}
                            </div>
                            <div className="text-[11px] font-mono truncate" style={{ color: 'var(--ar-text-muted)' }}>
                              {cand.username ? `@${cand.username} · ` : ''}ID: {cand.providerAccountId}
                              {cand.linkedPageName && cand.linkedPageName !== cand.accountName
                                ? ` · ${cand.linkedPageName}`
                                : ''}
                            </div>
                          </div>
                        </div>
                        {cand.alreadyConnected && (
                          <span
                            className="text-[10px] font-semibold px-2 py-0.5 rounded shrink-0"
                            style={{ backgroundColor: 'var(--ar-success-soft)', color: 'var(--ar-success)' }}
                          >
                            {isAr ? 'متصل حالياً' : 'Active'}
                          </span>
                        )}
                      </label>
                    );
                  })}
              </div>
            </div>

            <div
              className="px-5 py-3.5 border-t flex items-center justify-end gap-2"
              style={{ borderColor: 'var(--ar-border)' }}
            >
              <button
                type="button"
                disabled={confirmingSelection}
                onClick={() => {
                  setPendingSelection(null);
                  setSelectedCandidateIds([]);
                }}
                className="ar-btn-secondary px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={confirmingSelection || selectedCandidateIds.length === 0}
                onClick={() => void handleConfirmSelection()}
                className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {confirmingSelection && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {isAr
                    ? `تفعيل الصفحات المختارة (${selectedCandidateIds.length})`
                    : `Activate Selected Pages (${selectedCandidateIds.length})`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
