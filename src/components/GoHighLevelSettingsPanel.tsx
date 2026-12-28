import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unlink,
  XCircle,
} from 'lucide-react';
import { ghlApi, type GhlPublicLocation, type GhlStatusPayload } from '../lib/ghlApi.ts';
import type { Lang } from '../lib/i18n.ts';
import { GhlWorkflowsSection } from './GhlWorkflowsSection.tsx';

interface GoHighLevelSettingsPanelProps {
  tenantId: string;
  lang: Lang;
  initialLocationId?: string;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const REQUIRED_SCOPES = [
  'conversations/message.write',
  'conversations.readonly',
  'contacts.readonly',
  'contacts.write',
  'locations.readonly',
] as const;

function formatTimestamp(iso: string | undefined, isAr: boolean): string {
  if (!iso) return isAr ? 'غير متوفر' : '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(isAr ? 'ar-EG' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function getLocationStatusMeta(status: GhlPublicLocation['status'], isAr: boolean) {
  switch (status) {
    case 'connected':
      return {
        label: isAr ? 'متصل' : 'Connected',
        color: 'var(--ar-success)',
        bg: 'var(--ar-success-soft)',
      };
    case 'needs_reauth':
      return {
        label: isAr ? 'يتطلب إعادة مصادقة' : 'Needs Re-auth',
        color: 'var(--ar-warning)',
        bg: 'var(--ar-warning-soft)',
      };
    case 'error':
      return {
        label: isAr ? 'خطأ في الاتصال' : 'Error',
        color: 'var(--ar-danger)',
        bg: 'var(--ar-danger-soft)',
      };
    default:
      return {
        label: isAr ? 'غير مرتبط' : 'Disconnected',
        color: 'var(--ar-text-muted)',
        bg: 'var(--ar-surface-muted)',
      };
  }
}

export function GoHighLevelSettingsPanel({
  tenantId,
  lang,
  initialLocationId,
  onToast,
}: GoHighLevelSettingsPanelProps) {
  const isAr = lang === 'ar';

  const [status, setStatus] = useState<GhlStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedLocationId, setSelectedLocationId] = useState<string | undefined>(initialLocationId);

  const [connecting, setConnecting] = useState(false);
  const [pendingAuthUrl, setPendingAuthUrl] = useState<string | null>(null);
  const [busyLocationId, setBusyLocationId] = useState<string | null>(null);
  const [confirmUnlinkId, setConfirmUnlinkId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadStatus = useCallback(
    async (opts?: { locationId?: string; silent?: boolean }) => {
      if (opts?.silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await ghlApi.getStatus(opts?.locationId);
        setStatus(res);
      } catch (err) {
        const msg = err instanceof Error ? err.message : isAr ? 'تعذر تحميل حالة GoHighLevel.' : 'Failed to load GoHighLevel status.';
        setError(msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isAr]
  );

  useEffect(() => {
    setSelectedLocationId(initialLocationId);
  }, [initialLocationId]);

  useEffect(() => {
    void loadStatus({ locationId: selectedLocationId });
  }, [tenantId, selectedLocationId, loadStatus]);

  async function copyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      onToast(isAr ? 'تعذر النسخ إلى الحافظة.' : 'Unable to copy to clipboard.', 'err');
    }
  }

  async function handleConnect() {
    setConnecting(true);
    setError(null);
    setPendingAuthUrl(null);
    try {
      const res = await ghlApi.getAuthorizeUrl('settings');
      const isEmbedded = (() => {
        try {
          return window.self !== window.top;
        } catch {
          return true;
        }
      })();
      if (isEmbedded) {
        // GoHighLevel OAuth blocks framing; reveal a direct anchor link for safe new-tab authorization.
        setPendingAuthUrl(res.url);
      } else {
        window.location.assign(res.url);
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : isAr
            ? 'إعدادات GoHighLevel OAuth غير مكتملة على السيرفر.'
            : 'GoHighLevel OAuth is not configured on the server.';
      setError(msg);
      onToast(msg, 'err');
    } finally {
      setConnecting(false);
    }
  }

  async function handleLinkLocation(locationId: string) {
    setBusyLocationId(locationId);
    setError(null);
    try {
      await ghlApi.linkLocation(locationId);
      setSelectedLocationId(locationId);
      onToast(isAr ? 'تم ربط موقع GoHighLevel بنجاح.' : 'GoHighLevel location connected to this workspace.');
      await loadStatus({ locationId, silent: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : isAr ? 'تعذر ربط الموقع.' : 'Failed to connect location.';
      setError(msg);
      onToast(msg, 'err');
    } finally {
      setBusyLocationId(null);
    }
  }

  async function handleUnlinkLocation(locationId: string) {
    setBusyLocationId(locationId);
    setError(null);
    try {
      await ghlApi.unlinkLocation(locationId);
      setConfirmUnlinkId(null);
      if (selectedLocationId === locationId) {
        setSelectedLocationId(undefined);
      }
      onToast(
        isAr
          ? 'تم فصل موقع GoHighLevel بأمان. يمكنك إعادة ربطه في أي وقت.'
          : 'GoHighLevel location disconnected safely. You can reconnect it anytime.'
      );
      await loadStatus({ locationId: undefined, silent: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : isAr ? 'تعذر فصل الموقع.' : 'Failed to disconnect location.';
      setError(msg);
      onToast(msg, 'err');
    } finally {
      setBusyLocationId(null);
    }
  }

  async function handleRefreshToken(locationId: string) {
    setBusyLocationId(locationId);
    setError(null);
    try {
      await ghlApi.refreshLocation(locationId);
      onToast(isAr ? 'تم تحديث صلاحية الاتصال بنجاح.' : 'GoHighLevel token refreshed successfully.');
      await loadStatus({ locationId: selectedLocationId || locationId, silent: true });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : isAr ? 'تعذر تحديث الاتصال.' : 'Failed to refresh GoHighLevel token.';
      setError(msg);
      onToast(msg, 'err');
    } finally {
      setBusyLocationId(null);
    }
  }

  if (loading && !status) {
    return (
      <div className="ar-surface rounded-xl p-8 flex items-center justify-center gap-2.5 text-sm" style={{ color: 'var(--ar-text-muted)' }}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isAr ? 'جاري تحميل حالة تكامل GoHighLevel...' : 'Loading GoHighLevel integration status...'}</span>
      </div>
    );
  }

  const activeLocation = status?.activeLocation || null;
  const linkedLocations = status?.locations || [];
  const availableLocations = (status?.availableLocations || []).filter(
    (loc) => !linkedLocations.some((linked) => linked.locationId === loc.locationId)
  );
  const pendingLocation = status?.pendingLocation || null;
  const canManage = Boolean(status?.canManage);
  const config = status?.config;
  const missingScopes = config?.missingScopes || [];
  const configuredScopes = (config?.scopes || '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const issues = config?.issues || [];
  const isConnected = Boolean(activeLocation && activeLocation.status === 'connected');
  const activeMeta = activeLocation
    ? getLocationStatusMeta(activeLocation.status, isAr)
    : getLocationStatusMeta('unlinked', isAr);

  const healthChecks = [
    {
      key: 'oauth',
      label: isAr ? 'إعداد OAuth' : 'OAuth Configuration',
      ok: Boolean(config?.oauthConfigured),
      detail: config?.oauthConfigured
        ? isAr
          ? 'معرف العميل والمفتاح السري ورابط الإرجاع مضبوطة.'
          : 'Client ID, secret, and HTTPS redirect URI are configured.'
        : isAr
          ? 'يجب ضبط GHL_CLIENT_ID و GHL_CLIENT_SECRET و GHL_REDIRECT_URI على السيرفر.'
          : 'Set GHL_CLIENT_ID, GHL_CLIENT_SECRET, and GHL_REDIRECT_URI on the server.',
    },
    {
      key: 'webhook',
      label: isAr ? 'التحقق من Webhook' : 'Webhook Signature Verification',
      ok: Boolean(config?.webhookReady),
      detail: config?.webhookReady
        ? isAr
          ? 'المفتاح العام صالح للتحقق من توقيعات GoHighLevel.'
          : 'Valid Ed25519/RSA public key PEM is active for webhook verification.'
        : isAr
          ? 'أضف المفتاح العام الصحيح في GHL_WEBHOOK_PUBLIC_KEY (صيغة PEM).'
          : 'Configure a valid Ed25519/RSA PEM public key in GHL_WEBHOOK_PUBLIC_KEY.',
    },
    {
      key: 'state',
      label: isAr ? 'توقيع حالة OAuth' : 'OAuth State Signing',
      ok: Boolean(config?.stateSecretConfigured),
      detail: config?.stateSecretConfigured
        ? isAr
          ? 'حماية CSRF لحالة OAuth مفعلة.'
          : 'HMAC state signing secret is configured.'
        : isAr
          ? 'اضبط GHL_STATE_SECRET أو AUTH_SESSION_SECRET.'
          : 'Configure GHL_STATE_SECRET or AUTH_SESSION_SECRET.',
    },
    {
      key: 'encryption',
      label: isAr ? 'تشفير التوكنات' : 'Token Encryption at Rest',
      ok: Boolean(config?.tokenEncryptionReady),
      detail: config?.tokenEncryptionReady
        ? isAr
          ? 'يتم حفظ التوكنات مشفرة (AES-256-GCM).'
          : 'Access and refresh tokens are encrypted with AES-256-GCM.'
        : isAr
          ? 'اضبط GHL_TOKEN_ENCRYPTION_KEY أو WA_AUTH_ENCRYPTION_KEY.'
          : 'Configure GHL_TOKEN_ENCRYPTION_KEY or WA_AUTH_ENCRYPTION_KEY.',
    },
    {
      key: 'scopes',
      label: isAr ? 'صلاحيات OAuth المطلوبة' : 'Required OAuth Scopes',
      ok: missingScopes.length === 0,
      detail:
        missingScopes.length === 0
          ? isAr
            ? `جميع الصلاحيات المطلوبة (${REQUIRED_SCOPES.length}) مفعلة.`
            : `All ${REQUIRED_SCOPES.length} required scopes are configured.`
          : isAr
            ? `صلاحيات مفقودة: ${missingScopes.join(', ')}`
            : `Missing scopes: ${missingScopes.join(', ')}`,
    },
    {
      key: 'provider',
      label: isAr ? 'مزود المحادثات (1:1 اختياري)' : 'Conversation Provider (Optional 1:1)',
      ok: Boolean(config?.conversationProviderConfigured),
      optional: true,
      detail: config?.conversationProviderConfigured
        ? isAr
          ? 'تم ضبط GHL_CONVERSATION_PROVIDER_ID لمزامنة محادثات 1:1.'
          : 'GHL_CONVERSATION_PROVIDER_ID is configured for 1:1 conversation sync.'
        : isAr
          ? 'اختياري: مطلوب فقط لمزامنة المحادثات الفردية داخل GoHighLevel.'
          : 'Optional: only required for native 1:1 Conversation Provider sync.',
    },
  ];

  return (
    <div className="space-y-5">
      {/* Error Banner */}
      {error && (
        <div
          className="rounded-xl p-3.5 border flex items-start gap-2.5 text-xs"
          style={{
            backgroundColor: 'var(--ar-danger-soft)',
            borderColor: 'var(--ar-danger)',
            color: 'var(--ar-danger)',
          }}
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0 leading-relaxed">{error}</div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-xs font-medium underline cursor-pointer shrink-0"
          >
            {isAr ? 'إغلاق' : 'Dismiss'}
          </button>
        </div>
      )}

      {/* Pending OAuth Link Banner (iframe-safe continuation without window.open) */}
      {pendingAuthUrl && (
        <div
          className="rounded-xl p-4 border flex flex-wrap items-center justify-between gap-3"
          style={{
            backgroundColor: 'var(--ar-info-soft)',
            borderColor: 'var(--ar-info)',
            color: 'var(--ar-info)',
          }}
        >
          <div className="text-xs leading-relaxed">
            <div className="font-semibold">
              {isAr ? 'جاهز لإكمال المصادقة في GoHighLevel' : 'Ready to authorize in GoHighLevel'}
            </div>
            <div className="mt-0.5 opacity-90">
              {isAr
                ? 'اضغط على الرابط التالي لفتح صفحة مصادقة GoHighLevel في تبويب جديد، ثم عد واضغط تحديث الحالة.'
                : 'Open GoHighLevel authorization in a new tab using the link below, then return here and click Refresh Status.'}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={pendingAuthUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ar-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{isAr ? 'فتح صفحة المصادقة' : 'Continue to GoHighLevel'}</span>
            </a>
            <button
              type="button"
              onClick={() => setPendingAuthUrl(null)}
              className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
            >
              {isAr ? 'إخفاء' : 'Hide'}
            </button>
          </div>
        </div>
      )}

      {/* 1. Connection Status Card */}
      <section className="ar-surface rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div
              className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
              style={{ backgroundColor: activeMeta.bg, color: activeMeta.color }}
            >
              <Link2 className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                  GoHighLevel
                </h3>
                <span
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-semibold"
                  style={{ backgroundColor: activeMeta.bg, color: activeMeta.color }}
                >
                  <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: activeMeta.color }} />
                  {activeMeta.label}
                </span>
              </div>
              <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isConnected
                  ? isAr
                    ? 'حساب GoHighLevel مرتبط بهذه المساحة ومستعد لاستقبال الويب هوك ومزامنة جهات الاتصال.'
                    : 'Your GoHighLevel location is linked to this workspace for OAuth, contact mapping, and Group Inbox access.'
                  : isAr
                    ? 'اربط موقع GoHighLevel عبر OAuth الرسمي لتفعيل صندوق الجروبات ومزامنة جهات الاتصال.'
                    : 'Connect a GoHighLevel location using the official OAuth flow to enable contact mapping and the embedded Group Inbox.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void loadStatus({ locationId: selectedLocationId, silent: true })}
              className="ar-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{isAr ? 'تحديث الحالة' : 'Refresh Status'}</span>
            </button>
            {canManage && (
              <button
                type="button"
                disabled={connecting || !config?.oauthConfigured}
                onClick={() => void handleConnect()}
                title={
                  !config?.oauthConfigured
                    ? isAr
                      ? 'إعدادات OAuth غير مكتملة على السيرفر'
                      : 'OAuth environment variables are not configured on the server'
                    : undefined
                }
                className="ar-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
              >
                {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                <span>
                  {activeLocation
                    ? isAr
                      ? 'إعادة ربط / إضافة موقع'
                      : 'Reconnect / Connect Location'
                    : isAr
                      ? 'ربط GoHighLevel'
                      : 'Connect GoHighLevel'}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Summary Metrics Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-lg p-3.5 border" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'الموقع النشط' : 'Active Location'}
            </div>
            <div className="text-sm font-semibold mt-1 truncate" style={{ color: 'var(--ar-text)' }}>
              {activeLocation?.locationName || activeLocation?.locationId || (isAr ? 'غير متصل' : 'Not connected')}
            </div>
            {activeLocation && (
              <div className="mt-1 flex items-center gap-1.5">
                <span className="text-[11px] font-mono truncate" style={{ color: 'var(--ar-text-secondary)' }}>
                  {activeLocation.locationId}
                </span>
                <button
                  type="button"
                  onClick={() => void copyText('active-loc', activeLocation.locationId)}
                  className="p-0.5 rounded cursor-pointer hover:opacity-80"
                  style={{ color: 'var(--ar-text-muted)' }}
                  aria-label={isAr ? 'نسخ معرف الموقع' : 'Copy location ID'}
                >
                  {copiedKey === 'active-loc' ? <Check className="w-3 h-3" style={{ color: 'var(--ar-success)' }} /> : <Copy className="w-3 h-3" />}
                </button>
              </div>
            )}
          </div>

          <div className="rounded-lg p-3.5 border" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'جاهزية OAuth' : 'OAuth Readiness'}
            </div>
            <div className="text-sm font-semibold mt-1 flex items-center gap-1.5" style={{ color: config?.oauthConfigured ? 'var(--ar-success)' : 'var(--ar-danger)' }}>
              {config?.oauthConfigured ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
              <span>{config?.oauthConfigured ? (isAr ? 'جاهز' : 'Ready') : isAr ? 'غير مهيأ' : 'Not configured'}</span>
            </div>
            <div className="text-[11px] mt-1" style={{ color: 'var(--ar-text-muted)' }}>
              {config?.tokenEncryptionReady
                ? isAr
                  ? 'تشفير التوكنات مفعل'
                  : 'AES-256-GCM encryption active'
                : isAr
                  ? 'مفتاح التشفير مفقود'
                  : 'Encryption key missing'}
            </div>
          </div>

          <div className="rounded-lg p-3.5 border" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'جاهزية Webhook' : 'Webhook Readiness'}
            </div>
            <div className="text-sm font-semibold mt-1 flex items-center gap-1.5" style={{ color: config?.webhookReady ? 'var(--ar-success)' : 'var(--ar-warning)' }}>
              {config?.webhookReady ? <ShieldCheck className="w-4 h-4 shrink-0" /> : <ShieldAlert className="w-4 h-4 shrink-0" />}
              <span>{config?.webhookReady ? (isAr ? 'موثق وجاهز' : 'Verified & Ready') : isAr ? 'غير مكتمل' : 'Action required'}</span>
            </div>
            <div className="text-[11px] mt-1" style={{ color: 'var(--ar-text-muted)' }}>
              {config?.webhookReady
                ? isAr
                  ? 'توقيع Ed25519/RSA مفعل'
                  : 'Ed25519/RSA signature verification on'
                : isAr
                  ? 'تحقق من GHL_WEBHOOK_PUBLIC_KEY'
                  : 'Check GHL_WEBHOOK_PUBLIC_KEY'}
            </div>
          </div>

          <div className="rounded-lg p-3.5 border" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'جلسة واتساب' : 'WhatsApp Link'}
            </div>
            <div className="text-sm font-semibold mt-1 flex items-center gap-1.5" style={{ color: status?.whatsapp.connected ? 'var(--ar-success)' : 'var(--ar-warning)' }}>
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: status?.whatsapp.connected ? 'var(--ar-success)' : 'var(--ar-warning)' }} />
              <span>{status?.whatsapp.connected ? (isAr ? 'متصل' : 'Connected') : status?.whatsapp.status || 'Disconnected'}</span>
            </div>
            <div className="text-[11px] mt-1 font-mono truncate" style={{ color: 'var(--ar-text-muted)' }}>
              {status?.whatsapp.phoneNumber || (isAr ? 'لا يوجد رقم مرتبط' : 'No phone linked')}
            </div>
          </div>
        </div>

        {!canManage && (
          <div className="text-xs rounded-lg p-3 border" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}>
            {isAr
              ? 'صلاحية settings:manage مطلوبة لربط أو فصل مواقع GoHighLevel.'
              : 'The settings:manage permission is required to connect or disconnect GoHighLevel locations.'}
          </div>
        )}
      </section>

      {/* 2. Pending Location from OAuth / Query */}
      {pendingLocation && canManage && (
        <section
          className="rounded-xl p-4 sm:p-5 border flex flex-wrap items-center justify-between gap-4"
          style={{
            backgroundColor: 'var(--ar-warning-soft)',
            borderColor: 'var(--ar-warning)',
          }}
        >
          <div>
            <div className="text-xs font-semibold" style={{ color: 'var(--ar-warning)' }}>
              {isAr ? 'موقع GoHighLevel بانتظار الربط بهذه المساحة' : 'GoHighLevel Location Ready to Link'}
            </div>
            <div className="text-sm font-semibold mt-1" style={{ color: 'var(--ar-text)' }}>
              {pendingLocation.locationName || pendingLocation.locationId}
            </div>
            <div className="text-xs font-mono mt-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
              {pendingLocation.locationId}
            </div>
          </div>
          <button
            type="button"
            disabled={busyLocationId === pendingLocation.locationId}
            onClick={() => void handleLinkLocation(pendingLocation.locationId)}
            className="ar-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
          >
            {busyLocationId === pendingLocation.locationId ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Link2 className="w-3.5 h-3.5" />
            )}
            <span>{isAr ? 'ربط هذا الموقع' : 'Link This Location'}</span>
          </button>
        </section>
      )}

      {/* 3. Location Management */}
      <section className="ar-surface rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'إدارة المواقع (Locations)' : 'Location Management'}
            </h4>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'استعرض المواقع المرتبطة والمتاحة، واختر الموقع النشط أو افصله بأمان.'
                : 'View linked and available GoHighLevel locations, select your active location, refresh tokens, or disconnect safely.'}
            </p>
          </div>
          {activeLocation && (
            <a
              href={`/ghl?location_id=${encodeURIComponent(activeLocation.locationId)}`}
              className="ar-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{isAr ? 'فتح صندوق الجروبات' : 'Open Group Inbox'}</span>
            </a>
          )}
        </div>

        {/* Linked locations */}
        <div className="space-y-2.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? `المواقع المرتبطة (${linkedLocations.length})` : `Linked Locations (${linkedLocations.length})`}
          </div>

          {linkedLocations.length === 0 ? (
            <div
              className="rounded-lg p-5 border border-dashed text-center space-y-2"
              style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
            >
              <Building2 className="w-5 h-5 mx-auto" style={{ color: 'var(--ar-text-muted)' }} />
              <div className="text-xs font-medium" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'لا توجد مواقع GoHighLevel مرتبطة حالياً' : 'No GoHighLevel locations linked yet'}
              </div>
              <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'اضغط "ربط GoHighLevel" بالأعلى لبدء المصادقة الرسمية.'
                  : 'Click "Connect GoHighLevel" above to authorize and link a location.'}
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {linkedLocations.map((loc) => {
                const meta = getLocationStatusMeta(loc.status, isAr);
                const isActive = activeLocation?.locationId === loc.locationId;
                const isBusy = busyLocationId === loc.locationId;
                const isConfirmingUnlink = confirmUnlinkId === loc.locationId;

                return (
                  <div
                    key={loc.locationId}
                    className="rounded-lg p-4 border space-y-3"
                    style={{
                      backgroundColor: 'var(--ar-surface)',
                      borderColor: isActive ? 'var(--ar-primary)' : 'var(--ar-border)',
                    }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                            {loc.locationName || (isAr ? 'موقع GoHighLevel' : 'GoHighLevel Location')}
                          </span>
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold"
                            style={{ backgroundColor: meta.bg, color: meta.color }}
                          >
                            {meta.label}
                          </span>
                          {isActive && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold"
                              style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                            >
                              {isAr ? 'الموقع النشط' : 'Active'}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]" style={{ color: 'var(--ar-text-secondary)' }}>
                          <span className="font-mono">ID: {loc.locationId}</span>
                          {loc.linkedAt && (
                            <span>
                              {isAr ? 'تاريخ الربط:' : 'Linked:'} {formatTimestamp(loc.linkedAt, isAr)}
                            </span>
                          )}
                          {loc.tokenExpiresAt && (
                            <span>
                              {isAr ? 'انتهاء التوكن:' : 'Token expires:'} {formatTimestamp(loc.tokenExpiresAt, isAr)}
                            </span>
                          )}
                        </div>
                        {loc.lastError && (
                          <div className="text-xs flex items-start gap-1.5 pt-1" style={{ color: 'var(--ar-danger)' }}>
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span>{loc.lastError}</span>
                          </div>
                        )}
                      </div>

                      {canManage && (
                        <div className="flex flex-wrap items-center gap-2">
                          {!isActive && loc.status !== 'unlinked' && (
                            <button
                              type="button"
                              onClick={() => setSelectedLocationId(loc.locationId)}
                              className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                            >
                              {isAr ? 'تعيين كنشط' : 'Set Active'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRefreshToken(loc.locationId)}
                            className="ar-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
                          >
                            {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                            <span>{isAr ? 'تحديث التوكن' : 'Refresh Token'}</span>
                          </button>
                          {(loc.status === 'needs_reauth' || loc.status === 'error') && (
                            <button
                              type="button"
                              disabled={connecting || !config?.oauthConfigured}
                              onClick={() => void handleConnect()}
                              className="ar-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
                            >
                              <Link2 className="w-3 h-3" />
                              <span>{isAr ? 'إعادة المصادقة' : 'Reconnect'}</span>
                            </button>
                          )}
                          {!isConfirmingUnlink ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmUnlinkId(loc.locationId)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer disabled:opacity-60"
                              style={{
                                borderColor: 'var(--ar-danger)',
                                color: 'var(--ar-danger)',
                                backgroundColor: 'transparent',
                              }}
                            >
                              <Unlink className="w-3 h-3" />
                              <span>{isAr ? 'فصل' : 'Disconnect'}</span>
                            </button>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleUnlinkLocation(loc.locationId)}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-60"
                                style={{ backgroundColor: 'var(--ar-danger)', color: '#ffffff' }}
                              >
                                {isAr ? 'تأكيد الفصل' : 'Confirm Disconnect'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmUnlinkId(null)}
                                className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                              >
                                {isAr ? 'إلغاء' : 'Cancel'}
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Available unowned locations */}
        {canManage && availableLocations.length > 0 && (
          <div className="space-y-2.5 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? `مواقع متاحة للربط (${availableLocations.length})` : `Available Locations (${availableLocations.length})`}
            </div>
            <div className="space-y-2">
              {availableLocations.map((loc) => {
                const isBusy = busyLocationId === loc.locationId;
                return (
                  <div
                    key={loc.locationId}
                    className="rounded-lg p-3.5 border flex flex-wrap items-center justify-between gap-3"
                    style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                        {loc.locationName || (isAr ? 'موقع غير مرتبط' : 'Unlinked Location')}
                      </div>
                      <div className="text-[11px] font-mono" style={{ color: 'var(--ar-text-secondary)' }}>
                        ID: {loc.locationId}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleLinkLocation(loc.locationId)}
                      className="ar-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
                    >
                      {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                      <span>{isAr ? 'ربط بهذه المساحة' : 'Connect to Workspace'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* 4. Integration Health & Diagnostics */}
      <section className="ar-surface rounded-xl p-5 sm:p-6 space-y-4">
        <div>
          <h4 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'صحة التكامل وإعدادات الخادم' : 'Integration Health'}
          </h4>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'ملخص آمن لإعدادات السيرفر والصلاحيات. لا يتم عرض أي مفاتيح سرية أو توكنات في المتصفح.'
              : 'Safe runtime summary of OAuth configuration, scopes, and webhook verification. Client secrets, tokens, and encryption keys are never exposed.'}
          </p>
        </div>

        {/* Redirect URI */}
        <div
          className="rounded-lg p-3.5 border flex flex-wrap items-center justify-between gap-2"
          style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
        >
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'رابط الإرجاع (Redirect URI)' : 'Configured Redirect URI'}
            </div>
            <div className="text-xs font-mono mt-0.5 break-all" style={{ color: 'var(--ar-text)' }}>
              {config?.redirectUri || (isAr ? 'غير مضبوط (GHL_REDIRECT_URI)' : 'Not configured (GHL_REDIRECT_URI)')}
            </div>
          </div>
          {config?.redirectUri && (
            <button
              type="button"
              onClick={() => void copyText('redirect-uri', config.redirectUri)}
              className="ar-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium cursor-pointer shrink-0"
            >
              {copiedKey === 'redirect-uri' ? <Check className="w-3 h-3" style={{ color: 'var(--ar-success)' }} /> : <Copy className="w-3 h-3" />}
              <span>{copiedKey === 'redirect-uri' ? (isAr ? 'تم النسخ' : 'Copied') : isAr ? 'نسخ' : 'Copy'}</span>
            </button>
          )}
        </div>

        {/* Check Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {healthChecks.map((check) => {
            const color = check.ok
              ? 'var(--ar-success)'
              : check.optional
                ? 'var(--ar-text-muted)'
                : 'var(--ar-warning)';
            return (
              <div
                key={check.key}
                className="rounded-lg p-3.5 border flex items-start gap-2.5"
                style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface)' }}
              >
                {check.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" style={{ color }} />
                ) : check.optional ? (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color }} />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color }} />
                )}
                <div className="min-w-0">
                  <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                    {check.label}
                  </div>
                  <div className="text-[11px] mt-0.5 leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                    {check.detail}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Scopes Matrix */}
        <div className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'الصلاحيات (OAuth Scopes)' : 'OAuth Scopes'}
          </div>
          <div className="flex flex-wrap gap-2">
            {REQUIRED_SCOPES.map((scope) => {
              const missing = missingScopes.includes(scope);
              return (
                <span
                  key={scope}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-mono border"
                  style={{
                    backgroundColor: missing ? 'var(--ar-danger-soft)' : 'var(--ar-success-soft)',
                    borderColor: missing ? 'var(--ar-danger)' : 'transparent',
                    color: missing ? 'var(--ar-danger)' : 'var(--ar-success)',
                  }}
                >
                  {missing ? <XCircle className="w-3 h-3" /> : <Check className="w-3 h-3" />}
                  {scope}
                </span>
              );
            })}
            {configuredScopes
              .filter((s) => !(REQUIRED_SCOPES as readonly string[]).includes(s))
              .map((extra) => (
                <span
                  key={extra}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-mono border"
                  style={{
                    backgroundColor: 'var(--ar-surface-muted)',
                    borderColor: 'var(--ar-border)',
                    color: 'var(--ar-text-secondary)',
                  }}
                >
                  {extra}
                </span>
              ))}
          </div>
        </div>

        {/* Actionable Configuration Issues */}
        {issues.length > 0 && (
          <div
            className="rounded-lg p-4 border space-y-2"
            style={{ backgroundColor: 'var(--ar-warning-soft)', borderColor: 'var(--ar-warning)' }}
          >
            <div className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--ar-warning)' }}>
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {isAr
                  ? `مشاكل إعداد تحتاج إلى مراجعة (${issues.length})`
                  : `Configuration Issues (${issues.length})`}
              </span>
            </div>
            <ul className="space-y-1.5 text-xs list-disc list-inside" style={{ color: 'var(--ar-text)' }}>
              {issues.map((issue, idx) => (
                <li key={idx} className="leading-relaxed">
                  {issue}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Native group limitation note from backend */}
        {status?.nativeConversations && !status.nativeConversations.groupSupported && (
          <div
            className="rounded-lg p-3.5 border text-xs leading-relaxed"
            style={{
              backgroundColor: 'var(--ar-surface-muted)',
              borderColor: 'var(--ar-border-subtle)',
              color: 'var(--ar-text-secondary)',
            }}
          >
            <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'ملاحظة حول محادثات المجموعات: ' : 'WhatsApp Groups Note: '}
            </span>
            {status.nativeConversations.reason}
          </div>
        )}
      </section>

      {activeLocation && (
        <GhlWorkflowsSection
          locationId={activeLocation.locationId}
          canManage={canManage}
          lang={lang}
          onToast={onToast}
        />
      )}
    </div>
  );
}
