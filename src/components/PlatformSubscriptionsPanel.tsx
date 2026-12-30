import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  History,
  Loader2,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Search,
  ShieldAlert,
  Sliders,
  X,
} from 'lucide-react';
import type {
  ActiveActor,
  DowngradeCompatibilityReport,
  SubscriptionAuditLogEntry,
  SubscriptionEntitlementSnapshot,
  SubscriptionPlanConfig,
  SubscriptionPlanId,
  SubscriptionResourceKey,
  SubscriptionStatus,
} from '../types.ts';
import type { Lang } from '../lib/i18n.ts';
import { subscriptionApi } from '../lib/subscriptionApi.ts';

interface PlatformSubscriptionsPanelProps {
  activeActor: ActiveActor;
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onReloadWorkspace?: () => Promise<void>;
}

type PendingConfirmationAction =
  | {
      kind: 'assign';
      tenantId: string;
      workspaceName: string;
      previousPlan: SubscriptionPlanId;
      newPlan: SubscriptionPlanId;
      startDate: string;
      expirationDate: string;
      status?: SubscriptionStatus;
      note: string;
      compatibility?: DowngradeCompatibilityReport | null;
    }
  | {
      kind: 'extend';
      tenantId: string;
      workspaceName: string;
      previousPlan: SubscriptionPlanId;
      newPlan: SubscriptionPlanId;
      startDate: string;
      expirationDate: string;
      extendDays?: number;
      note: string;
    }
  | {
      kind: 'suspend';
      tenantId: string;
      workspaceName: string;
      previousPlan: SubscriptionPlanId;
      newPlan: SubscriptionPlanId;
      startDate: string;
      expirationDate: string;
      note: string;
    }
  | {
      kind: 'reactivate';
      tenantId: string;
      workspaceName: string;
      previousPlan: SubscriptionPlanId;
      newPlan: SubscriptionPlanId;
      startDate: string;
      expirationDate: string;
      note: string;
    }
  | {
      kind: 'pricing';
      planId: SubscriptionPlanId;
      planName: string;
      usdPriceMonthly: number;
      egpPriceMonthly: number;
      note: string;
    };

const RESOURCE_LABELS: Record<SubscriptionResourceKey, { en: string; ar: string }> = {
  teamMembers: { en: 'Team Members', ar: 'أعضاء الفريق' },
  activeWorkflows: { en: 'Active Workflows', ar: 'الأتمتة النشطة' },
  monthlyExecutions: { en: 'Monthly Executions', ar: 'التنفيذات الشهرية' },
  connectedSocialAccounts: { en: 'Social Accounts', ar: 'حسابات التواصل' },
  pipelines: { en: 'Pipelines', ar: 'مسارات المبيعات' },
  bookingPages: { en: 'Booking Pages', ar: 'صفحات الحجز' },
  aiSystemPromptWords: { en: 'AI Prompt Words', ar: 'كلمات تعليمات AI' },
  aiActions: { en: 'AI Actions / Agent', ar: 'إجراءات الـ AI' },
};

function toDateInputValue(iso?: string): string {
  if (!iso) return new Date().toISOString().slice(0, 10);
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return new Date().toISOString().slice(0, 10);
  return new Date(parsed).toISOString().slice(0, 10);
}

function addDaysToInputDate(dateInput: string, days: number): string {
  const base = Date.parse(`${dateInput}T00:00:00.000Z`);
  const safeBase = Number.isFinite(base) ? base : Date.now();
  return new Date(safeBase + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function PlatformSubscriptionsPanel({
  activeActor,
  lang,
  onToast,
  onReloadWorkspace,
}: PlatformSubscriptionsPanelProps) {
  const isAr = lang === 'ar';
  const [loading, setLoading] = useState(true);
  const [plans, setPlans] = useState<SubscriptionPlanConfig[]>([]);
  const [workspaces, setWorkspaces] = useState<SubscriptionEntitlementSnapshot[]>([]);
  const [auditLogs, setAuditLogs] = useState<SubscriptionAuditLogEntry[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | SubscriptionStatus | 'over_limit'>('all');
  const [viewMode, setViewMode] = useState<'workspaces' | 'pricing' | 'audit'>('workspaces');

  // Selected workspace drawer
  const [selectedTenantId, setSelectedTenantId] = useState<string | null>(null);
  const [editPlanId, setEditPlanId] = useState<SubscriptionPlanId>('starter');
  const [editStartDate, setEditStartDate] = useState('');
  const [editExpDate, setEditExpDate] = useState('');
  const [editNote, setEditNote] = useState('');
  const [compatibility, setCompatibility] = useState<DowngradeCompatibilityReport | null>(null);
  const [checkingCompat, setCheckingCompat] = useState(false);

  // Plan pricing editor state
  const [pricingDrafts, setPricingDrafts] = useState<
    Record<SubscriptionPlanId, { usd: string; egp: string }>
  >({
    starter: { usd: '20', egp: '1000' },
    pro: { usd: '40', egp: '2000' },
    ultra: { usd: '70', egp: '3500' },
  });

  // Confirmation modal
  const [pendingAction, setPendingAction] = useState<PendingConfirmationAction | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await subscriptionApi.getAdminOverview();
      setPlans(res.plans || []);
      setWorkspaces(res.workspaces || []);
      setAuditLogs(res.auditLogs || []);

      const nextDrafts: Record<SubscriptionPlanId, { usd: string; egp: string }> = {
        starter: { usd: '20', egp: '1000' },
        pro: { usd: '40', egp: '2000' },
        ultra: { usd: '70', egp: '3500' },
      };
      for (const p of res.plans || []) {
        nextDrafts[p.id] = {
          usd: String(p.usdPriceMonthly),
          egp: String(p.egpPriceMonthly),
        };
      }
      setPricingDrafts(nextDrafts);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load subscription overview.', 'err');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const selectedWorkspace = useMemo(
    () => workspaces.find((w) => w.tenantId === selectedTenantId) || null,
    [workspaces, selectedTenantId]
  );

  const openManageWorkspace = useCallback((ws: SubscriptionEntitlementSnapshot) => {
    setSelectedTenantId(ws.tenantId);
    setEditPlanId(ws.plan.id);
    setEditStartDate(toDateInputValue(ws.subscription.startDate));
    setEditExpDate(toDateInputValue(ws.subscription.expirationDate));
    setEditNote(ws.subscription.adminNotes || '');
    setCompatibility(null);
  }, []);

  useEffect(() => {
    if (!selectedWorkspace || editPlanId === selectedWorkspace.plan.id) {
      setCompatibility(null);
      return;
    }
    let cancelled = false;
    setCheckingCompat(true);
    subscriptionApi
      .checkDowngradeCompatibility(selectedWorkspace.tenantId, editPlanId)
      .then((res) => {
        if (!cancelled) setCompatibility(res.compatibility);
      })
      .catch(() => {
        if (!cancelled) setCompatibility(null);
      })
      .finally(() => {
        if (!cancelled) setCheckingCompat(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedWorkspace, editPlanId]);

  const filteredWorkspaces = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return workspaces.filter((ws) => {
      if (statusFilter === 'over_limit' && !ws.hasOverLimit) return false;
      if (
        statusFilter !== 'all' &&
        statusFilter !== 'over_limit' &&
        ws.effectiveStatus !== statusFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        (ws.workspaceName || ws.tenantId).toLowerCase().includes(q) ||
        ws.plan.name.toLowerCase().includes(q) ||
        ws.tenantId.toLowerCase().includes(q)
      );
    });
  }, [workspaces, searchQuery, statusFilter]);

  const stats = useMemo(() => {
    let active = 0;
    let expired = 0;
    let suspended = 0;
    let overLimit = 0;
    for (const w of workspaces) {
      if (w.effectiveStatus === 'ACTIVE') active += 1;
      else if (w.effectiveStatus === 'EXPIRED') expired += 1;
      else if (w.effectiveStatus === 'SUSPENDED') suspended += 1;
      if (w.hasOverLimit) overLimit += 1;
    }
    return { total: workspaces.length, active, expired, suspended, overLimit };
  }, [workspaces]);

  async function executeConfirmedAction() {
    if (!pendingAction) return;
    setSubmitting(true);
    try {
      if (pendingAction.kind === 'assign') {
        await subscriptionApi.assignTenantSubscription(pendingAction.tenantId, {
          planId: pendingAction.newPlan,
          startDate: `${pendingAction.startDate}T00:00:00.000Z`,
          expirationDate: `${pendingAction.expirationDate}T23:59:59.000Z`,
          status: pendingAction.status,
          note: pendingAction.note,
          confirmed: true,
        });
        onToast(
          isAr
            ? `تم تأكيد وحفظ اشتراك "${pendingAction.workspaceName}".`
            : `Confirmed and updated subscription for "${pendingAction.workspaceName}".`
        );
      } else if (pendingAction.kind === 'extend') {
        await subscriptionApi.extendTenantSubscription(pendingAction.tenantId, {
          newExpirationDate: `${pendingAction.expirationDate}T23:59:59.000Z`,
          extendDays: pendingAction.extendDays,
          note: pendingAction.note,
          confirmed: true,
        });
        onToast(
          isAr
            ? `تم تمديد اشتراك "${pendingAction.workspaceName}".`
            : `Extended subscription for "${pendingAction.workspaceName}".`
        );
      } else if (pendingAction.kind === 'suspend') {
        await subscriptionApi.suspendTenantSubscription(pendingAction.tenantId, {
          note: pendingAction.note,
          confirmed: true,
        });
        onToast(
          isAr
            ? `تم تعليق اشتراك "${pendingAction.workspaceName}".`
            : `Suspended subscription for "${pendingAction.workspaceName}".`
        );
      } else if (pendingAction.kind === 'reactivate') {
        await subscriptionApi.reactivateTenantSubscription(pendingAction.tenantId, {
          expirationDate: `${pendingAction.expirationDate}T23:59:59.000Z`,
          note: pendingAction.note,
          confirmed: true,
        });
        onToast(
          isAr
            ? `تمت إعادة تفعيل اشتراك "${pendingAction.workspaceName}".`
            : `Reactivated subscription for "${pendingAction.workspaceName}".`
        );
      } else if (pendingAction.kind === 'pricing') {
        await subscriptionApi.updatePlanPricing(pendingAction.planId, {
          usdPriceMonthly: pendingAction.usdPriceMonthly,
          egpPriceMonthly: pendingAction.egpPriceMonthly,
          note: pendingAction.note,
          confirmed: true,
        });
        onToast(
          isAr
            ? `تم تحديث أسعار عرض باقة ${pendingAction.planName}.`
            : `Updated display pricing for ${pendingAction.planName}.`
        );
      }
      setPendingAction(null);
      await loadOverview();
      await onReloadWorkspace?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Subscription update failed.', 'err');
    } finally {
      setSubmitting(false);
    }
  }

  function statusBadgeStyle(status: SubscriptionStatus) {
    if (status === 'ACTIVE') {
      return {
        backgroundColor: 'var(--ar-success-soft)',
        color: 'var(--ar-success)',
      };
    }
    if (status === 'EXPIRED') {
      return {
        backgroundColor: 'var(--ar-warning-soft)',
        color: 'var(--ar-warning)',
      };
    }
    return {
      backgroundColor: 'var(--ar-danger-soft)',
      color: 'var(--ar-danger)',
    };
  }

  if (loading && workspaces.length === 0) {
    return (
      <div className="ar-surface rounded-xl p-10 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isAr ? 'جاري تحميل اشتراكات المنصة...' : 'Loading platform subscriptions...'}</span>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header & Sub-tabs */}
      <div className="ar-surface rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'إدارة الاشتراكات اليدوية والباقات' : 'Manual Subscription Administration'}
            </h2>
            <p className="text-xs mt-1" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'تعيين الباقات وتواريخ البداية والانتهاء والتمديد والتعليق يتم يدوياً بواسطة إدارة المنصة بعد التحقق من الدفع الخارجي.'
                : 'Assign Starter, Pro, or Ultra plans, manage start/expiration dates, extend, suspend, or reactivate workspaces manually after external payment verification.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="ar-btn-secondary flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{isAr ? 'تحديث' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="rounded-lg border p-3" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'إجمالي مساحات العمل' : 'Workspaces'}
            </div>
            <div className="font-mono font-semibold text-lg mt-0.5 tabular-nums" style={{ color: 'var(--ar-text)' }}>
              {stats.total}
            </div>
          </div>
          <div className="rounded-lg border p-3" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'نشط' : 'Active'}
            </div>
            <div className="font-mono font-semibold text-lg mt-0.5 tabular-nums" style={{ color: 'var(--ar-success)' }}>
              {stats.active}
            </div>
          </div>
          <div className="rounded-lg border p-3" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'منتهي الصلاحية' : 'Expired'}
            </div>
            <div className="font-mono font-semibold text-lg mt-0.5 tabular-nums" style={{ color: 'var(--ar-warning)' }}>
              {stats.expired}
            </div>
          </div>
          <div className="rounded-lg border p-3" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'معلق' : 'Suspended'}
            </div>
            <div className="font-mono font-semibold text-lg mt-0.5 tabular-nums" style={{ color: 'var(--ar-danger)' }}>
              {stats.suspended}
            </div>
          </div>
          <div className="rounded-lg border p-3" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'متجاوز للحدود' : 'Over Limit'}
            </div>
            <div className="font-mono font-semibold text-lg mt-0.5 tabular-nums" style={{ color: stats.overLimit > 0 ? 'var(--ar-warning)' : 'var(--ar-text)' }}>
              {stats.overLimit}
            </div>
          </div>
        </div>

        {/* Sub-view Switcher */}
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg w-fit" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
          <button
            type="button"
            onClick={() => setViewMode('workspaces')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
            style={viewMode === 'workspaces' ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' } : { color: 'var(--ar-text-muted)' }}
          >
            <CreditCard className="w-3.5 h-3.5" />
            <span>{isAr ? 'اشتراكات الشركات' : 'Workspace Subscriptions'}</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('pricing')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
            style={viewMode === 'pricing' ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' } : { color: 'var(--ar-text-muted)' }}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>{isAr ? 'الباقات والأسعار' : 'Plans & Pricing'}</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('audit')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
            style={viewMode === 'audit' ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' } : { color: 'var(--ar-text-muted)' }}
          >
            <History className="w-3.5 h-3.5" />
            <span>{isAr ? `سجل التغييرات (${auditLogs.length})` : `Audit Log (${auditLogs.length})`}</span>
          </button>
        </div>
      </div>

      {/* VIEW 1: WORKSPACE SUBSCRIPTIONS TABLE */}
      {viewMode === 'workspaces' && (
        <div className="ar-surface rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--ar-text-muted)' }} />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isAr ? 'ابحث باسم الشركة أو الباقة...' : 'Search workspace or plan...'}
                className="ar-input w-full rounded-lg ps-8 pe-3 py-2 text-xs"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 'ACTIVE', 'EXPIRED', 'SUSPENDED', 'over_limit'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer"
                  style={
                    statusFilter === st
                      ? { backgroundColor: 'var(--ar-primary-soft)', borderColor: 'var(--ar-primary)', color: 'var(--ar-primary-ink)' }
                      : { borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }
                  }
                >
                  {st === 'all'
                    ? isAr ? 'الكل' : 'All'
                    : st === 'over_limit'
                      ? isAr ? 'متجاوز للحد' : 'Over Limit'
                      : st}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-start" style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-muted)' }}>
                  <th className="py-2.5 pe-3 font-medium text-start">{isAr ? 'مساحة العمل' : 'Workspace'}</th>
                  <th className="py-2.5 px-3 font-medium text-start">{isAr ? 'الباقة' : 'Plan'}</th>
                  <th className="py-2.5 px-3 font-medium text-start">{isAr ? 'الحالة' : 'Status'}</th>
                  <th className="py-2.5 px-3 font-medium text-start">{isAr ? 'تاريخ البداية' : 'Start Date'}</th>
                  <th className="py-2.5 px-3 font-medium text-start">{isAr ? 'تاريخ الانتهاء' : 'Expiration'}</th>
                  <th className="py-2.5 px-3 font-medium text-start">{isAr ? 'الاستهلاك' : 'Usage Snapshot'}</th>
                  <th className="py-2.5 ps-3 font-medium text-end">{isAr ? 'إدارة' : 'Manage'}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {filteredWorkspaces.map((ws) => (
                  <tr key={ws.tenantId} className="hover:opacity-95">
                    <td className="py-3 pe-3">
                      <div className="font-semibold" style={{ color: 'var(--ar-text)' }}>
                        {ws.workspaceName || ws.tenantId}
                      </div>
                      <div className="text-[11px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                        {ws.tenantId}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className="inline-flex items-center px-2 py-0.5 rounded-md font-semibold text-[11px]"
                        style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text)' }}
                      >
                        {ws.plan.name}
                      </span>
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="inline-flex items-center px-2 py-0.5 rounded-md font-semibold text-[11px]"
                          style={statusBadgeStyle(ws.effectiveStatus)}
                        >
                          {ws.effectiveStatus}
                        </span>
                        {ws.hasOverLimit && (
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium"
                            style={{ backgroundColor: 'var(--ar-warning-soft)', color: 'var(--ar-warning)' }}
                          >
                            <AlertTriangle className="w-3 h-3" />
                            {isAr ? 'تجاوز' : 'Over'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>
                      {toDateInputValue(ws.subscription.startDate)}
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums">
                      <div style={{ color: ws.isExpired ? 'var(--ar-warning)' : 'var(--ar-text)' }}>
                        {toDateInputValue(ws.subscription.expirationDate)}
                      </div>
                      <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                        {ws.isExpired
                          ? isAr ? 'منتهي' : 'Expired'
                          : isAr ? `${ws.daysRemaining} يوم متبقي` : `${ws.daysRemaining}d left`}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="text-[11px] font-mono tabular-nums space-y-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
                        <div>
                          {isAr ? 'الفريق' : 'Team'}: {ws.usage.teamMembers.used}/{ws.usage.teamMembers.limit} · {isAr ? 'الأتمتة' : 'Flows'}: {ws.usage.activeWorkflows.used}/{ws.usage.activeWorkflows.limit}
                        </div>
                        <div>
                          {isAr ? 'التنفيذ' : 'Runs'}: {ws.usage.monthlyExecutions.used.toLocaleString()}/{ws.usage.monthlyExecutions.limit.toLocaleString()} · {isAr ? 'التواصل' : 'Social'}: {ws.usage.connectedSocialAccounts.used}/{ws.usage.connectedSocialAccounts.limit}
                        </div>
                      </div>
                    </td>
                    <td className="py-3 ps-3 text-end">
                      <button
                        type="button"
                        onClick={() => openManageWorkspace(ws)}
                        className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                      >
                        {isAr ? 'إدارة الاشتراك' : 'Manage'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* VIEW 2: OFFICIAL PLANS & INDEPENDENT DISPLAY PRICING */}
      {viewMode === 'pricing' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {plans.map((p) => {
            const draft = pricingDrafts[p.id] || {
              usd: String(p.usdPriceMonthly),
              egp: String(p.egpPriceMonthly),
            };
            return (
              <div key={p.id} className="ar-surface rounded-xl p-5 flex flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-display font-bold text-base" style={{ color: 'var(--ar-text)' }}>
                        {p.name}
                      </h3>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                        {isAr ? p.descriptionAr : p.descriptionEn}
                      </p>
                    </div>
                  </div>

                  {/* Independent USD & EGP Display Price Fields */}
                  <div className="grid grid-cols-2 gap-2.5 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                    <div>
                      <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                        {isAr ? 'سعر العرض بالدولار (USD)' : 'USD Display Price (/mo)'}
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="1"
                        value={draft.usd}
                        onChange={(e) =>
                          setPricingDrafts((prev) => ({
                            ...prev,
                            [p.id]: { ...draft, usd: e.target.value },
                          }))
                        }
                        className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                        {isAr ? 'سعر العرض بالجنيه (EGP)' : 'EGP Display Price (/mo)'}
                      </label>
                      <input
                        type="number"
                        min={0}
                        step="1"
                        value={draft.egp}
                        onChange={(e) =>
                          setPricingDrafts((prev) => ({
                            ...prev,
                            [p.id]: { ...draft, egp: e.target.value },
                          }))
                        }
                        className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs font-mono"
                      />
                    </div>
                  </div>

                  <div className="text-[11px] space-y-1.5 pt-2 border-t font-mono tabular-nums" style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-secondary)' }}>
                    <div className="flex justify-between"><span>{RESOURCE_LABELS.teamMembers[isAr ? 'ar' : 'en']}</span><strong>{p.limits.teamMembers}</strong></div>
                    <div className="flex justify-between"><span>{RESOURCE_LABELS.activeWorkflows[isAr ? 'ar' : 'en']}</span><strong>{p.limits.activeWorkflows}</strong></div>
                    <div className="flex justify-between"><span>{RESOURCE_LABELS.monthlyExecutions[isAr ? 'ar' : 'en']}</span><strong>{p.limits.monthlyExecutions.toLocaleString()}</strong></div>
                    <div className="flex justify-between"><span>{RESOURCE_LABELS.connectedSocialAccounts[isAr ? 'ar' : 'en']}</span><strong>{p.limits.connectedSocialAccounts}</strong></div>
                    <div className="flex justify-between"><span>{RESOURCE_LABELS.pipelines[isAr ? 'ar' : 'en']}</span><strong>{p.limits.pipelines}</strong></div>
                    <div className="flex justify-between"><span>{RESOURCE_LABELS.bookingPages[isAr ? 'ar' : 'en']}</span><strong>{p.limits.bookingPages}</strong></div>
                    <div className="flex justify-between"><span>{RESOURCE_LABELS.aiSystemPromptWords[isAr ? 'ar' : 'en']}</span><strong>{p.limits.aiSystemPromptWords.toLocaleString()}</strong></div>
                    <div className="flex justify-between"><span>{RESOURCE_LABELS.aiActions[isAr ? 'ar' : 'en']}</span><strong>{p.limits.aiActions}</strong></div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const usdVal = Number(draft.usd);
                    const egpVal = Number(draft.egp);
                    if (!Number.isFinite(usdVal) || usdVal < 0 || !Number.isFinite(egpVal) || egpVal < 0) {
                      onToast(isAr ? 'أدخل أسعاراً صحيحة غير سالبة.' : 'Enter valid non-negative prices.', 'err');
                      return;
                    }
                    setPendingAction({
                      kind: 'pricing',
                      planId: p.id,
                      planName: p.name,
                      usdPriceMonthly: usdVal,
                      egpPriceMonthly: egpVal,
                      note: `Update display prices independently to $${usdVal}/mo and ${egpVal} EGP/mo`,
                    });
                  }}
                  className="ar-btn-secondary w-full py-2 rounded-lg text-xs font-medium cursor-pointer"
                >
                  {isAr ? 'حفظ أسعار العرض (مستقلة)' : 'Save Display Prices'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* VIEW 3: AUDIT LOG */}
      {viewMode === 'audit' && (
        <div className="ar-surface rounded-xl p-5 space-y-3">
          <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'سجل تدقيق الاشتراكات الإداري' : 'Subscription Administration Audit Log'}
          </h3>
          {auditLogs.length === 0 ? (
            <div className="text-xs py-6 text-center" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لا توجد سجلات حتى الآن.' : 'No subscription audit entries recorded yet.'}
            </div>
          ) : (
            <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              {auditLogs.map((log) => (
                <div key={log.id} className="py-3 flex flex-wrap items-start justify-between gap-2 text-xs">
                  <div>
                    <div className="font-medium" style={{ color: 'var(--ar-text)' }}>
                      {log.workspaceName} · <span className="font-mono text-[11px]">{log.operationType}</span>
                    </div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
                      {log.previousPlan && log.newPlan && log.previousPlan !== log.newPlan
                        ? `${log.previousPlan.toUpperCase()} → ${log.newPlan.toUpperCase()} · `
                        : log.newPlan
                          ? `${log.newPlan.toUpperCase()} · `
                          : ''}
                      {log.previousStatus && log.newStatus && log.previousStatus !== log.newStatus
                        ? `${log.previousStatus} → ${log.newStatus} · `
                        : ''}
                      {log.note || ''}
                    </div>
                    <div className="text-[10px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'بواسطة:' : 'By:'} {log.adminName} ({log.adminRole})
                    </div>
                  </div>
                  <div className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                    {new Date(log.timestamp).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* MANAGE WORKSPACE MODAL / DRAWER */}
      {selectedWorkspace && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div
            className="ar-surface rounded-2xl w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6 space-y-5 shadow-2xl border"
            style={{ borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-start justify-between gap-3 border-b pb-4" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-display font-bold text-base" style={{ color: 'var(--ar-text)' }}>
                    {selectedWorkspace.workspaceName || selectedWorkspace.tenantId}
                  </h3>
                  <span
                    className="px-2 py-0.5 rounded-md text-[11px] font-semibold"
                    style={statusBadgeStyle(selectedWorkspace.effectiveStatus)}
                  >
                    {selectedWorkspace.effectiveStatus}
                  </span>
                </div>
                <p className="text-xs mt-0.5 font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                  {selectedWorkspace.tenantId} · {isAr ? 'الباقة الحالية:' : 'Current Plan:'} {selectedWorkspace.plan.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTenantId(null)}
                className="p-1.5 rounded-lg hover:opacity-75 cursor-pointer"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Plan & Dates Editor */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'تعيين الباقة' : 'Assign Subscription Plan'}
                </label>
                <select
                  value={editPlanId}
                  onChange={(e) => setEditPlanId(e.target.value as SubscriptionPlanId)}
                  className="ar-input w-full rounded-lg px-3 py-2 text-xs font-medium"
                >
                  {plans.map((pl) => (
                    <option key={pl.id} value={pl.id}>
                      {pl.name} (${pl.usdPriceMonthly}/mo · {pl.egpPriceMonthly.toLocaleString()} EGP)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'تاريخ البداية' : 'Start Date'}
                </label>
                <input
                  type="date"
                  value={editStartDate}
                  onChange={(e) => setEditStartDate(e.target.value)}
                  className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'تاريخ الانتهاء' : 'Expiration Date'}
                </label>
                <input
                  type="date"
                  value={editExpDate}
                  onChange={(e) => setEditExpDate(e.target.value)}
                  className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono"
                />
              </div>
            </div>

            {/* Downgrade Compatibility Warnings */}
            {checkingCompat && (
              <div className="text-xs flex items-center gap-2" style={{ color: 'var(--ar-text-muted)' }}>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{isAr ? 'جاري فحص توافق الاستهلاك الحالي مع الباقة المختارة...' : 'Checking compatibility against current workspace usage...'}</span>
              </div>
            )}
            {compatibility && !compatibility.compatible && (
              <div
                className="rounded-xl p-4 border space-y-2"
                style={{ backgroundColor: 'var(--ar-warning-soft)', borderColor: 'var(--ar-warning)' }}
              >
                <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--ar-warning)' }}>
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    {isAr
                      ? 'تنبيه الترقية العكسية (Downgrade): مساحة العمل تتجاوز حدود الباقة الجديدة'
                      : 'Downgrade Compatibility Warning: Existing resources exceed the target plan'}
                  </span>
                </div>
                <p className="text-[11px]" style={{ color: 'var(--ar-text)' }}>
                  {isAr
                    ? 'لن يتم حذف أي بيانات حالية، لكن سيتم منع إضافة موارد جديدة تتجاوز الحدود حتى يتم تقليل الاستهلاك أو ترقية الباقة.'
                    : 'No existing data will be deleted or truncated. New creation in over-limit categories will remain blocked until usage fits within limits.'}
                </p>
                <ul className="space-y-1 text-xs font-mono tabular-nums" style={{ color: 'var(--ar-text)' }}>
                  {compatibility.warnings.map((w) => (
                    <li key={w.resource}>
                      • {isAr ? w.labelAr : w.labelEn}: {w.currentUsed.toLocaleString()} / {w.targetLimit.toLocaleString()} (+{w.overBy.toLocaleString()} over)
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Admin Notes */}
            <div>
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'ملاحظات الإدارة / مرجع الدفع الخارجي' : 'Internal Admin Note / External Payment Reference'}
              </label>
              <textarea
                rows={2}
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                placeholder={isAr ? 'مثال: تم تأكيد التحويل البنكي لشهر يناير...' : 'e.g., Bank transfer verified externally, Ref #INV-2026...'}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>

            {/* Action Buttons Row */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setPendingAction({
                      kind: 'extend',
                      tenantId: selectedWorkspace.tenantId,
                      workspaceName: selectedWorkspace.workspaceName || selectedWorkspace.tenantId,
                      previousPlan: selectedWorkspace.plan.id,
                      newPlan: selectedWorkspace.plan.id,
                      startDate: toDateInputValue(selectedWorkspace.subscription.startDate),
                      expirationDate: addDaysToInputDate(
                        toDateInputValue(selectedWorkspace.subscription.expirationDate),
                        30
                      ),
                      extendDays: 30,
                      note: editNote || 'Extended +30 days after payment verification',
                    })
                  }
                  className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer flex items-center gap-1"
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>{isAr ? 'تمديد +30 يوم' : 'Extend +30d'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setPendingAction({
                      kind: 'extend',
                      tenantId: selectedWorkspace.tenantId,
                      workspaceName: selectedWorkspace.workspaceName || selectedWorkspace.tenantId,
                      previousPlan: selectedWorkspace.plan.id,
                      newPlan: selectedWorkspace.plan.id,
                      startDate: toDateInputValue(selectedWorkspace.subscription.startDate),
                      expirationDate: addDaysToInputDate(
                        toDateInputValue(selectedWorkspace.subscription.expirationDate),
                        365
                      ),
                      extendDays: 365,
                      note: editNote || 'Extended +1 year after payment verification',
                    })
                  }
                  className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer flex items-center gap-1"
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <span>{isAr ? 'تمديد +سنة' : 'Extend +1yr'}</span>
                </button>
                {selectedWorkspace.isSuspended ? (
                  <button
                    type="button"
                    onClick={() =>
                      setPendingAction({
                        kind: 'reactivate',
                        tenantId: selectedWorkspace.tenantId,
                        workspaceName: selectedWorkspace.workspaceName || selectedWorkspace.tenantId,
                        previousPlan: selectedWorkspace.plan.id,
                        newPlan: editPlanId,
                        startDate: editStartDate,
                        expirationDate: editExpDate,
                        note: editNote || 'Reactivated by platform administrator',
                      })
                    }
                    className="px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer flex items-center gap-1"
                    style={{ backgroundColor: 'var(--ar-success-soft)', color: 'var(--ar-success)' }}
                  >
                    <PlayCircle className="w-3.5 h-3.5" />
                    <span>{isAr ? 'إعادة تفعيل' : 'Reactivate'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      setPendingAction({
                        kind: 'suspend',
                        tenantId: selectedWorkspace.tenantId,
                        workspaceName: selectedWorkspace.workspaceName || selectedWorkspace.tenantId,
                        previousPlan: selectedWorkspace.plan.id,
                        newPlan: selectedWorkspace.plan.id,
                        startDate: editStartDate,
                        expirationDate: editExpDate,
                        note: editNote || 'Suspended by platform administrator',
                      })
                    }
                    className="px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer flex items-center gap-1"
                    style={{ backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}
                  >
                    <PauseCircle className="w-3.5 h-3.5" />
                    <span>{isAr ? 'تعليق الاشتراك' : 'Suspend'}</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() =>
                  setPendingAction({
                    kind: 'assign',
                    tenantId: selectedWorkspace.tenantId,
                    workspaceName: selectedWorkspace.workspaceName || selectedWorkspace.tenantId,
                    previousPlan: selectedWorkspace.plan.id,
                    newPlan: editPlanId,
                    startDate: editStartDate,
                    expirationDate: editExpDate,
                    status: selectedWorkspace.isSuspended ? 'SUSPENDED' : 'ACTIVE',
                    note: editNote,
                    compatibility,
                  })
                }
                className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{isAr ? 'مراجعة وتأكيد الحفظ' : 'Review & Confirm Changes'}</span>
              </button>
            </div>

            {/* Live Metered Usage Grid */}
            <div className="pt-2 border-t space-y-2.5" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <h4 className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'الاستهلاك الفعلي الحالي في مساحة العمل' : 'Current Workspace Resource Usage'}
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {(Object.keys(RESOURCE_LABELS) as SubscriptionResourceKey[]).map((key) => {
                  const metric = selectedWorkspace.usage[key];
                  const pct = Math.min(100, Math.round((metric.used / Math.max(1, metric.limit)) * 100));
                  return (
                    <div key={key} className="rounded-lg border p-2.5 space-y-1.5" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                      <div className="text-[10px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                        {RESOURCE_LABELS[key][isAr ? 'ar' : 'en']}
                      </div>
                      <div className="font-mono text-xs font-semibold tabular-nums" style={{ color: metric.overLimit ? 'var(--ar-warning)' : 'var(--ar-text)' }}>
                        {metric.used.toLocaleString()} / {metric.limit.toLocaleString()}
                      </div>
                      <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${pct}%`,
                            backgroundColor: metric.overLimit ? 'var(--ar-warning)' : pct >= 85 ? 'var(--ar-danger)' : 'var(--ar-primary)',
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MANDATORY CONFIRMATION MODAL */}
      {pendingAction && (
        <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="ar-surface rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl border" style={{ borderColor: 'var(--ar-border)' }}>
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}>
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <h4 className="font-display font-bold text-sm" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'تأكيد تعديل الاشتراك الإداري' : 'Confirm Subscription Change'}
                </h4>
                <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'لن يتم تطبيق أي تغيير قبل التأكيد الصريح من مسؤول المنصة.'
                    : 'Please verify these manual subscription details before saving.'}
                </p>
              </div>
            </div>

            {pendingAction.kind === 'pricing' ? (
              <div className="rounded-xl border p-3.5 text-xs space-y-1.5" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}>
                <div className="flex justify-between"><span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الباقة:' : 'Plan:'}</span><strong>{pendingAction.planName}</strong></div>
                <div className="flex justify-between"><span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'السعر بالدولار:' : 'USD Display:'}</span><strong className="font-mono">${pendingAction.usdPriceMonthly}/mo</strong></div>
                <div className="flex justify-between"><span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'السعر بالجنيه:' : 'EGP Display:'}</span><strong className="font-mono">{pendingAction.egpPriceMonthly.toLocaleString()} EGP/mo</strong></div>
                <div className="flex justify-between"><span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'المسؤول:' : 'Admin:'}</span><strong>{activeActor.name}</strong></div>
              </div>
            ) : (
              <div className="rounded-xl border p-3.5 text-xs space-y-1.5" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}>
                <div className="flex justify-between gap-2"><span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'مساحة العمل:' : 'Workspace:'}</span><strong>{pendingAction.workspaceName}</strong></div>
                <div className="flex justify-between gap-2"><span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الباقة السابقة:' : 'Previous Plan:'}</span><span className="font-mono uppercase">{pendingAction.previousPlan}</span></div>
                <div className="flex justify-between gap-2"><span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الباقة الجديدة:' : 'New Plan:'}</span><strong className="font-mono uppercase">{pendingAction.newPlan}</strong></div>
                <div className="flex justify-between gap-2"><span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'تاريخ البداية:' : 'Start Date:'}</span><strong className="font-mono">{pendingAction.startDate}</strong></div>
                <div className="flex justify-between gap-2"><span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'تاريخ الانتهاء:' : 'Expiration Date:'}</span><strong className="font-mono">{pendingAction.expirationDate}</strong></div>
                <div className="flex justify-between gap-2"><span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'المسؤول:' : 'Administrator:'}</span><strong>{activeActor.name}</strong></div>
                {pendingAction.note && (
                  <div className="pt-1.5 border-t text-[11px]" style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-secondary)' }}>
                    {pendingAction.note}
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setPendingAction(null)}
                className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void executeConfirmedAction()}
                className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer flex items-center gap-1.5 disabled:opacity-60"
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isAr ? 'تأكيد وتطبيق التغيير' : 'Confirm & Apply'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
