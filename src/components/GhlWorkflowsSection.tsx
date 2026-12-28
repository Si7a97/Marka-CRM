import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Loader2,
  Send,
  Workflow,
  RefreshCw,
} from 'lucide-react';
import {
  ghlApi,
  type GhlWorkflowCatalog,
  type GhlWorkflowDelivery,
  type GhlWorkflowSubscription,
  type GhlWorkflowWebhookConfig,
} from '../lib/ghlApi.ts';
import type { Lang } from '../lib/i18n.ts';

interface GhlWorkflowsSectionProps {
  locationId: string;
  canManage: boolean;
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function GhlWorkflowsSection({ locationId, canManage, lang, onToast }: GhlWorkflowsSectionProps) {
  const isAr = lang === 'ar';
  const [catalog, setCatalog] = useState<GhlWorkflowCatalog | null>(null);
  const [config, setConfig] = useState<GhlWorkflowWebhookConfig | null>(null);
  const [subscriptions, setSubscriptions] = useState<GhlWorkflowSubscription[]>([]);
  const [deliveries, setDeliveries] = useState<GhlWorkflowDelivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);

  const [webhookUrl, setWebhookUrl] = useState('');
  const [outboundEnabled, setOutboundEnabled] = useState(false);
  const [enabledEvents, setEnabledEvents] = useState<string[]>([]);
  const [revealedActionToken, setRevealedActionToken] = useState<string | null>(null);
  const [revealedSigningSecret, setRevealedSigningSecret] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const cat = await ghlApi.getWorkflowCatalog();
      setCatalog(cat);
      if (canManage) {
        const [cfgRes, subRes, delRes] = await Promise.all([
          ghlApi.getWorkflowWebhookConfig(locationId),
          ghlApi.getWorkflowSubscriptions(locationId),
          ghlApi.getWorkflowDeliveries(locationId, 15),
        ]);
        setConfig(cfgRes.config);
        setWebhookUrl(cfgRes.config.outboundWebhookUrl || '');
        setOutboundEnabled(Boolean(cfgRes.config.outboundEnabled));
        setEnabledEvents(cfgRes.config.enabledEvents || []);
        setSubscriptions(subRes.subscriptions);
        setDeliveries(delRes.deliveries);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : isAr ? 'تعذر تحميل إعدادات الأتمتة.' : 'Failed to load workflow settings.', 'err');
    } finally {
      setLoading(false);
    }
  }, [canManage, isAr, locationId, onToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function copy(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      onToast(isAr ? 'تعذر النسخ.' : 'Copy failed.', 'err');
    }
  }

  function toggleEvent(eventKey: string) {
    setEnabledEvents((prev) =>
      prev.includes(eventKey) ? prev.filter((k) => k !== eventKey) : [...prev, eventKey]
    );
  }

  async function handleSaveWebhook(rotateSigningSecret = false) {
    setSaving(true);
    try {
      const res = await ghlApi.saveWorkflowWebhookConfig({
        locationId,
        outboundWebhookUrl: webhookUrl.trim(),
        outboundEnabled,
        enabledEvents,
        rotateSigningSecret,
      });
      setConfig(res.config);
      if (res.outboundSigningSecret) setRevealedSigningSecret(res.outboundSigningSecret);
      onToast(isAr ? 'تم حفظ إعدادات Webhook للأتمتة.' : 'Workflow webhook settings saved.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : isAr ? 'تعذر الحفظ.' : 'Failed to save.', 'err');
    } finally {
      setSaving(false);
    }
  }

  async function handleRotateToken() {
    setRotatingToken(true);
    try {
      const res = await ghlApi.rotateWorkflowActionToken(locationId);
      setConfig(res.config);
      setRevealedActionToken(res.actionToken);
      onToast(isAr ? 'تم إنشاء رمز إجراءات جديد (انسخه الآن).' : 'New action token generated. Copy it now.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : isAr ? 'تعذر إنشاء الرمز.' : 'Failed to rotate token.', 'err');
    } finally {
      setRotatingToken(false);
    }
  }

  async function handleTestTrigger() {
    setTesting(true);
    try {
      const res = await ghlApi.sendWorkflowTestTrigger(locationId, 'autorebh_group_message_received');
      onToast(
        isAr
          ? `تم الإرسال التجريبي (Triggers: ${res.marketplaceSent}, Webhooks: ${res.webhooksSent}, فشل: ${res.failed})`
          : `Test sent (triggers: ${res.marketplaceSent}, webhooks: ${res.webhooksSent}, failed: ${res.failed}).`
      );
      const delRes = await ghlApi.getWorkflowDeliveries(locationId, 15);
      setDeliveries(delRes.deliveries);
    } catch (err) {
      onToast(err instanceof Error ? err.message : isAr ? 'فشل الاختبار.' : 'Test failed.', 'err');
    } finally {
      setTesting(false);
    }
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  if (loading && !catalog) {
    return (
      <section className="ar-surface rounded-xl p-6 flex items-center gap-2 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isAr ? 'جاري تحميل إعدادات Workflows و AI...' : 'Loading Workflows & AI bridge...'}</span>
      </section>
    );
  }

  return (
    <section className="ar-surface rounded-xl p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
            <Workflow className="w-4 h-4" style={{ color: 'var(--ar-accent)' }} />
            <span>{isAr ? 'أتمتة المجموعات وربط GHL Workflows & AI' : 'WhatsApp Group Workflows & AI Bridge'}</span>
          </h3>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'تبقى مجموعات واتساب داخل صندوق MARKA المدمج (بدون تحويلها لجهات اتصال). استخدم الأحداث والإجراءات التالية داخل GHL Workflows وخطوة GPT Powered by OpenAI.'
              : 'WhatsApp groups remain in the dedicated embedded Group Inbox (never fake contacts). Connect them to GHL Workflows and the native "GPT Powered by OpenAI" action using the endpoints below.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors"
          style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{isAr ? 'تحديث' : 'Refresh'}</span>
        </button>
      </div>

      {/* Endpoint Copy List */}
      {catalog && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {[
            { key: 'sub', label: isAr ? 'رابط اشتراك المشغلات (Marketplace Triggers)' : 'Trigger Subscription URL', val: `${origin}${catalog.endpoints.triggerSubscribe}` },
            { key: 'act', label: isAr ? 'رابط تنفيذ الإجراءات (Marketplace Actions)' : 'Action Execution URL', val: `${origin}${catalog.endpoints.actionExecute}` },
            { key: 'ai', label: isAr ? 'رابط رد الذكاء الاصطناعي (GHL AI Reply Bridge)' : 'GHL AI Reply Bridge URL', val: `${origin}${catalog.endpoints.aiReply}` },
            { key: 'embed', label: isAr ? 'رابط صندوق المجموعات المدمج (Custom Page)' : 'Embedded Group Inbox URL', val: `${origin}${catalog.endpoints.embeddedGroupInbox}` },
          ].map((item) => (
            <div key={item.key} className="rounded-lg p-3 border space-y-1" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}>
              <div className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>{item.label}</div>
              <div className="flex items-center justify-between gap-2">
                <code className="text-[11px] font-mono truncate" style={{ color: 'var(--ar-text)' }}>{item.val}</code>
                <button
                  type="button"
                  onClick={() => void copy(item.key, item.val)}
                  className="shrink-0 p-1 rounded hover:opacity-80"
                  style={{ color: 'var(--ar-text-secondary)' }}
                  title={isAr ? 'نسخ' : 'Copy'}
                >
                  {copiedKey === item.key ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Action Token Rotation (for standard GHL Webhook action & GPT Workflow bridge) */}
      {canManage && (
        <div className="rounded-lg p-4 border space-y-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--ar-text)' }}>
                <KeyRound className="w-3.5 h-3.5" />
                <span>{isAr ? 'رمز مصادقة إجراءات GHL (X-MARKA-Action-Token)' : 'Action Auth Token (X-MARKA-Action-Token)'}</span>
              </div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                {config?.actionTokenConfigured
                  ? isAr
                    ? `مفعل (${config.actionTokenHint || 'محفوظ مشفرًا'}).`
                    : `Configured (${config.actionTokenHint || 'stored as SHA-256 hash'}).`
                  : isAr
                    ? 'غير مُنشأ بعد. أنشئه لاستخدام إجراءات Webhook العادية وجسر GPT من GHL.'
                    : 'Not generated yet. Generate one to authorize GHL Webhook / GPT reply steps.'}
              </div>
            </div>
            <button
              type="button"
              disabled={rotatingToken}
              onClick={() => void handleRotateToken()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border"
              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            >
              {rotatingToken ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
              <span>{config?.actionTokenConfigured ? (isAr ? 'تدوير الرمز' : 'Rotate Token') : isAr ? 'إنشاء رمز' : 'Generate Token'}</span>
            </button>
          </div>
          {revealedActionToken && (
            <div className="rounded p-2.5 border flex items-center justify-between gap-2 text-[11px] font-mono" style={{ backgroundColor: 'var(--ar-warning-soft)', borderColor: 'var(--ar-warning)', color: 'var(--ar-text)' }}>
              <span className="truncate">{revealedActionToken}</span>
              <button type="button" onClick={() => void copy('act_tok', revealedActionToken)} className="shrink-0 underline">
                {copiedKey === 'act_tok' ? (isAr ? 'تم النسخ' : 'Copied') : isAr ? 'نسخ (يظهر مرة واحدة)' : 'Copy (shown once)'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Outbound Signed Webhook Bridge */}
      {canManage && (
        <div className="rounded-lg p-4 border space-y-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'جسر الأحداث إلى GHL Inbound Webhook (بديل فوري)' : 'Signed Outbound Webhook (for GHL Inbound Webhook Trigger)'}
            </div>
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text-secondary)' }}>
              <input
                type="checkbox"
                checked={outboundEnabled}
                onChange={(e) => setOutboundEnabled(e.target.checked)}
              />
              <span>{isAr ? 'تفعيل' : 'Enabled'}</span>
            </label>
          </div>
          <input
            type="url"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder="https://services.leadconnectorhq.com/hooks/..."
            className="w-full px-3 py-2 rounded-lg text-xs border font-mono"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          />
          {catalog && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {catalog.triggers.map((t) => (
                <label key={t.key} className="flex items-start gap-2 text-[11px] cursor-pointer p-1.5 rounded" style={{ color: 'var(--ar-text-secondary)' }}>
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={enabledEvents.includes(t.key)}
                    onChange={() => toggleEvent(t.key)}
                  />
                  <span>
                    <strong style={{ color: 'var(--ar-text)' }}>{t.name}</strong>
                    <span className="block opacity-75">{t.key}</span>
                  </span>
                </label>
              ))}
            </div>
          )}
          {revealedSigningSecret && (
            <div className="rounded p-2.5 border flex items-center justify-between gap-2 text-[11px] font-mono" style={{ backgroundColor: 'var(--ar-warning-soft)', borderColor: 'var(--ar-warning)', color: 'var(--ar-text)' }}>
              <span className="truncate">{revealedSigningSecret}</span>
              <button type="button" onClick={() => void copy('wh_sec', revealedSigningSecret)} className="shrink-0 underline">
                {copiedKey === 'wh_sec' ? (isAr ? 'تم النسخ' : 'Copied') : isAr ? 'نسخ سر التوقيع' : 'Copy signing secret'}
              </button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveWebhook(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--ar-accent)' }}
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{isAr ? 'حفظ الإعدادات' : 'Save Webhook'}</span>
            </button>
            <button
              type="button"
              disabled={testing}
              onClick={() => void handleTestTrigger()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border"
              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            >
              {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>{isAr ? 'إرسال حدث تجريبي' : 'Send Test Event'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Active Subscriptions & Recent Deliveries */}
      {canManage && (subscriptions.length > 0 || deliveries.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? `اشتراكات GHL النشطة (${subscriptions.length})` : `Active Trigger Subscriptions (${subscriptions.length})`}
            </div>
            {subscriptions.length === 0 ? (
              <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'لا توجد اشتراكات Marketplace مسجلة بعد.' : 'No native trigger subscriptions registered yet.'}
              </div>
            ) : (
              <div className="space-y-1.5">
                {subscriptions.map((s) => (
                  <div key={s.id} className="rounded-lg p-2.5 border text-[11px] flex items-center justify-between" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                    <span className="font-mono" style={{ color: 'var(--ar-text)' }}>{s.triggerKey}</span>
                    <span style={{ color: 'var(--ar-text-muted)' }}>{s.filters.length} {isAr ? 'فلاتر' : 'filters'}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? `آخر عمليات الإرسال (${deliveries.length})` : `Recent Deliveries (${deliveries.length})`}
            </div>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {deliveries.slice(0, 8).map((d) => (
                <div key={d.id} className="rounded-lg p-2 border text-[11px] flex items-center justify-between gap-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  <span className="font-mono truncate" style={{ color: 'var(--ar-text)' }}>{d.eventKey}</span>
                  <span
                    className="shrink-0 font-medium"
                    style={{
                      color:
                        d.status === 'delivered'
                          ? 'var(--ar-success)'
                          : d.status === 'failed'
                            ? 'var(--ar-danger)'
                            : 'var(--ar-text-muted)',
                    }}
                  >
                    {d.status}{d.httpStatus ? ` (${d.httpStatus})` : ''}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
