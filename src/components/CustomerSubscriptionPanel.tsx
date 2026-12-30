import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  Infinity as InfinityIcon,
  Layers,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import type {
  SubscriptionEntitlementSnapshot,
  SubscriptionResourceKey,
} from '../types.ts';
import type { Lang } from '../lib/i18n.ts';
import { subscriptionApi } from '../lib/subscriptionApi.ts';

interface CustomerSubscriptionPanelProps {
  tenantId: string;
  lang: Lang;
  onToast?: (msg: string, tone?: 'ok' | 'err') => void;
}

const METERED_ITEMS: Array<{
  key: SubscriptionResourceKey;
  labelEn: string;
  labelAr: string;
}> = [
  { key: 'teamMembers', labelEn: 'Team Members', labelAr: 'أعضاء الفريق' },
  { key: 'activeWorkflows', labelEn: 'Active Automation Workflows', labelAr: 'مسارات الأتمتة النشطة' },
  { key: 'monthlyExecutions', labelEn: 'Monthly Automation Executions', labelAr: 'التنفيذات الشهرية للأتمتة' },
  { key: 'connectedSocialAccounts', labelEn: 'Connected Social Accounts', labelAr: 'حسابات التواصل المتصلة' },
  { key: 'pipelines', labelEn: 'Sales Pipelines', labelAr: 'مسارات المبيعات (Pipelines)' },
  { key: 'bookingPages', labelEn: 'Booking Pages', labelAr: 'صفحات الحجز' },
  { key: 'aiSystemPromptWords', labelEn: 'AI System Prompt Words', labelAr: 'كلمات تعليمات الذكاء الاصطناعي' },
  { key: 'aiActions', labelEn: 'AI Actions per Agent', labelAr: 'إجراءات الذكاء الاصطناعي' },
];

export function CustomerSubscriptionPanel({
  tenantId,
  lang,
  onToast,
}: CustomerSubscriptionPanelProps) {
  const isAr = lang === 'ar';
  const [loading, setLoading] = useState(true);
  const [snapshot, setSnapshot] = useState<SubscriptionEntitlementSnapshot | null>(null);

  const loadSubscription = useCallback(async () => {
    setLoading(true);
    try {
      const res = await subscriptionApi.getCurrentSubscription();
      setSnapshot(res.snapshot);
    } catch (err) {
      onToast?.(
        err instanceof Error ? err.message : isAr ? 'تعذر تحميل بيانات الاشتراك.' : 'Unable to load subscription details.',
        'err'
      );
    } finally {
      setLoading(false);
    }
  }, [isAr, onToast]);

  useEffect(() => {
    void loadSubscription();
  }, [tenantId, loadSubscription]);

  if (loading && !snapshot) {
    return (
      <div className="ar-surface rounded-xl p-10 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isAr ? 'جاري تحميل تفاصيل الاشتراك...' : 'Loading workspace subscription...'}</span>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="ar-surface rounded-xl p-6 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
        {isAr ? 'تفاصيل الاشتراك غير متاحة حالياً.' : 'Subscription details are unavailable right now.'}
      </div>
    );
  }

  const statusColor =
    snapshot.effectiveStatus === 'ACTIVE'
      ? 'var(--ar-success)'
      : snapshot.effectiveStatus === 'EXPIRED'
        ? 'var(--ar-warning)'
        : 'var(--ar-danger)';
  const statusBg =
    snapshot.effectiveStatus === 'ACTIVE'
      ? 'var(--ar-success-soft)'
      : snapshot.effectiveStatus === 'EXPIRED'
        ? 'var(--ar-warning-soft)'
        : 'var(--ar-danger-soft)';
  const statusLabel =
    snapshot.effectiveStatus === 'ACTIVE'
      ? isAr ? 'نشط' : 'Active'
      : snapshot.effectiveStatus === 'EXPIRED'
        ? isAr ? 'منتهي الصلاحية' : 'Expired'
        : isAr ? 'معلق' : 'Suspended';

  const locale = isAr ? 'ar-EG' : 'en-US';
  const formatDate = (iso: string) => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
    return new Date(ms).toLocaleDateString(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  return (
    <div className="space-y-5">
      {/* Plan Header Summary (Strictly Read-Only — No Checkout/Upgrade/Payment UI) */}
      <div className="ar-surface rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b pb-4" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div className="flex items-start gap-3">
            <div
              className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
            >
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'اشتراك مساحة العمل (للقراءة فقط)' : 'Workspace Subscription (Read-Only)'}
              </div>
              <div className="flex flex-wrap items-center gap-2.5 mt-0.5">
                <h2 className="font-display font-bold text-lg" style={{ color: 'var(--ar-text)' }}>
                  {snapshot.plan.name}
                </h2>
                <span
                  className="px-2.5 py-0.5 rounded-md text-xs font-semibold"
                  style={{ backgroundColor: statusBg, color: statusColor }}
                >
                  {statusLabel}
                </span>
              </div>
              <p className="text-xs mt-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? snapshot.plan.descriptionAr : snapshot.plan.descriptionEn}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadSubscription()}
            className="ar-btn-secondary flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{isAr ? 'تحديث الاستخدام' : 'Refresh Usage'}</span>
          </button>
        </div>

        {/* Subscription Period Details */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="rounded-lg border p-3.5 flex items-center gap-3" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}>
            <Calendar className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
            <div>
              <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'تاريخ بداية الاشتراك' : 'Subscription Start'}
              </div>
              <div className="font-semibold font-mono tabular-nums mt-0.5" style={{ color: 'var(--ar-text)' }}>
                {formatDate(snapshot.subscription.startDate)}
              </div>
            </div>
          </div>
          <div className="rounded-lg border p-3.5 flex items-center gap-3" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}>
            <Clock className="w-4 h-4 shrink-0" style={{ color: snapshot.isExpired ? 'var(--ar-warning)' : 'var(--ar-text-muted)' }} />
            <div>
              <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'تاريخ انتهاء الاشتراك' : 'Expiration Date'}
              </div>
              <div className="font-semibold font-mono tabular-nums mt-0.5" style={{ color: snapshot.isExpired ? 'var(--ar-warning)' : 'var(--ar-text)' }}>
                {formatDate(snapshot.subscription.expirationDate)}
                {!snapshot.isExpired && (
                  <span className="text-[11px] font-normal ms-1.5" style={{ color: 'var(--ar-text-muted)' }}>
                    ({isAr ? `${snapshot.daysRemaining} يوم متبقي` : `${snapshot.daysRemaining}d left`})
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="rounded-lg border p-3.5 flex items-center gap-3" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}>
            <RefreshCw className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
            <div>
              <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'تجدد دورة التنفيذات' : 'Monthly Quota Resets'}
              </div>
              <div className="font-semibold font-mono tabular-nums mt-0.5" style={{ color: 'var(--ar-text)' }}>
                {formatDate(snapshot.usage.cycle.cycleEnd)}
              </div>
            </div>
          </div>
        </div>

        {/* Expired / Suspended / Over-limit Guidance Banners */}
        {(snapshot.isExpired || snapshot.isSuspended) && (
          <div
            className="rounded-xl p-4 border flex items-start gap-3"
            style={{
              backgroundColor: snapshot.isSuspended ? 'var(--ar-danger-soft)' : 'var(--ar-warning-soft)',
              borderColor: snapshot.isSuspended ? 'var(--ar-danger)' : 'var(--ar-warning)',
            }}
          >
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" style={{ color: snapshot.isSuspended ? 'var(--ar-danger)' : 'var(--ar-warning)' }} />
            <div className="text-xs space-y-1">
              <div className="font-semibold" style={{ color: 'var(--ar-text)' }}>
                {snapshot.isSuspended
                  ? isAr ? 'الاشتراك معلق مؤقتاً' : 'Workspace Subscription Suspended'
                  : isAr ? 'انتهت صلاحية الاشتراك' : 'Workspace Subscription Expired'}
              </div>
              <p style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'جميع بيانات العملاء والمحادثات والإعدادات محفوظة بأمان. لتجديد الاشتراك أو تعديل الباقة، يرجى التواصل مع إدارة MARKA مباشرة.'
                  : 'All existing contacts, conversations, and workspace configurations remain safely preserved. Please contact MARKA administration to renew or adjust your subscription.'}
              </p>
            </div>
          </div>
        )}

        {snapshot.hasOverLimit && (
          <div
            className="rounded-xl p-4 border flex items-start gap-3"
            style={{ backgroundColor: 'var(--ar-warning-soft)', borderColor: 'var(--ar-warning)' }}
          >
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--ar-warning)' }} />
            <div className="text-xs space-y-1">
              <div className="font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'بعض الموارد تتجاوز حدود الباقة الحالية' : 'Usage Exceeds Current Plan Limits'}
              </div>
              <p style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'تم الحفاظ على مواردك الحالية دون حذف. لإضافة عناصر جديدة في الفئات المميزة، يمكنك تقليل الاستخدام الحالي أو التواصل مع إدارة MARKA للترقية.'
                  : 'Existing data is preserved without deletion. New additions in flagged categories are paused until usage is reduced or MARKA administration upgrades your plan.'}
              </p>
            </div>
          </div>
        )}

        {snapshot.usage.cycle.queuedAutomations > 0 && (
          <div
            className="rounded-xl p-3.5 border text-xs flex items-center justify-between gap-2"
            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
          >
            <span style={{ color: 'var(--ar-text)' }}>
              {isAr
                ? `يوجد ${snapshot.usage.cycle.queuedAutomations} تشغيل أتمتة مؤجل في قائمة الانتظار وسيتم استئنافه تلقائياً عند تجديد الدورة أو ترقية الباقة.`
                : `${snapshot.usage.cycle.queuedAutomations} automation event(s) are safely queued and will resume automatically when your quota resets or your plan is upgraded.`}
            </span>
          </div>
        )}
      </div>

      {/* Metered Usage Progress Grid */}
      <div className="ar-surface rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'الاستهلاك مقابل حدود الباقة' : 'Usage vs Plan Limits'}
          </h3>
          <span className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'يتم تجديد أو تعديل الباقة يدوياً عن طريق إدارة MARKA'
              : 'Plan changes & renewals are managed manually by MARKA administration'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {METERED_ITEMS.map((item) => {
            const metric = snapshot.usage[item.key];
            const pct = Math.min(100, Math.round((metric.used / Math.max(1, metric.limit)) * 100));
            const barColor = metric.overLimit
              ? 'var(--ar-warning)'
              : pct >= 90
                ? 'var(--ar-danger)'
                : pct >= 75
                  ? 'var(--ar-warning)'
                  : 'var(--ar-primary)';
            return (
              <div
                key={item.key}
                className="rounded-xl border p-4 space-y-2.5"
                style={{ borderColor: metric.overLimit ? 'var(--ar-warning)' : 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? item.labelAr : item.labelEn}
                  </span>
                  <div className="flex items-center gap-2">
                    {metric.overLimit && (
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                        style={{ backgroundColor: 'var(--ar-warning-soft)', color: 'var(--ar-warning)' }}
                      >
                        {isAr ? 'متجاوز للحد' : 'Over Limit'}
                      </span>
                    )}
                    <span className="font-mono text-xs font-semibold tabular-nums" style={{ color: 'var(--ar-text)' }}>
                      {metric.used.toLocaleString()} / {metric.limit.toLocaleString()}
                    </span>
                  </div>
                </div>
                <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                  <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, backgroundColor: barColor }} />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                  <span>
                    {metric.overLimit
                      ? isAr
                        ? `زيادة بمقدار ${metric.overBy.toLocaleString()}`
                        : `${metric.overBy.toLocaleString()} over limit`
                      : isAr
                        ? `متبقي ${metric.remaining.toLocaleString()}`
                        : `${metric.remaining.toLocaleString()} remaining`}
                  </span>
                  <span>{pct}%</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Always Unlimited Features Across All MARKA Plans */}
      <div className="ar-surface rounded-xl p-6 space-y-3">
        <div className="flex items-center gap-2">
          <InfinityIcon className="w-4 h-4" style={{ color: 'var(--ar-success)' }} />
          <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'مزايا غير محدودة في جميع الباقات' : 'Always Unlimited Features'}
          </h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {snapshot.unlimitedFeatures.map((feat) => (
            <div
              key={feat.key}
              className="rounded-lg border px-3 py-2.5 flex items-center gap-2 text-xs"
              style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}
            >
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-success)' }} />
              <span style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? feat.labelAr : feat.labelEn}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
