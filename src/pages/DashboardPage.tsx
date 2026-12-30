import { useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowUpRight, Calendar, Clock, Infinity as InfinityIcon, Layers } from 'lucide-react';
import type { DashboardSummary, SubscriptionEntitlementSnapshot, Tenant } from '../types.ts';
import { getPlanActionLimit, getSubscriptionPlanSpec } from '../lib/aiCatalog.ts';
import { subscriptionApi } from '../lib/subscriptionApi.ts';
import { formatCurrency } from '../lib/format.ts';
import { t, type Lang, type PageKey } from '../lib/i18n.ts';
import { Avatar } from '../components/Avatar.tsx';

interface DashboardPageProps {
  summary: DashboardSummary | null;
  loading: boolean;
  currency: string;
  tenant?: Tenant;
  lang: Lang;
  onNavigate: (page: PageKey) => void;
}

export function DashboardPage({
  summary,
  loading,
  currency,
  tenant,
  lang,
  onNavigate,
}: DashboardPageProps) {
  const isAr = lang === 'ar';
  const [subSnapshot, setSubSnapshot] = useState<SubscriptionEntitlementSnapshot | null>(null);

  useEffect(() => {
    if (!tenant?.id) {
      setSubSnapshot(null);
      return;
    }
    let cancelled = false;
    subscriptionApi
      .getCurrentSubscription()
      .then((res) => {
        if (!cancelled) setSubSnapshot(res.snapshot);
      })
      .catch(() => {
        if (!cancelled) setSubSnapshot(null);
      });
    return () => {
      cancelled = true;
    };
  }, [tenant?.id, tenant?.plan]);

  if (loading || !summary) {
    return (
      <div className="p-6 max-w-[1360px] mx-auto space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="ar-surface rounded-xl h-24 animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="ar-surface rounded-xl h-80 lg:col-span-2 animate-pulse" />
          <div className="ar-surface rounded-xl h-80 animate-pulse" />
        </div>
      </div>
    );
  }

  const kpis = [
    {
      label: t('totalContacts', lang),
      value: summary.totalContacts.toLocaleString(),
      detail: `${summary.newLeads} ${t('newLeads', lang).toLowerCase()}`,
      target: 'contacts' as PageKey,
    },
    {
      label: t('activeConversations', lang),
      value: summary.activeConversations.toLocaleString(),
      detail: `${summary.unassignedConversations} ${t('unassigned', lang).toLowerCase()}`,
      target: 'private_inbox' as PageKey,
    },
    {
      label: t('openPipeline', lang),
      value: formatCurrency(summary.openPipelineValue, currency),
      detail: `${summary.openOpportunities} open deals · ${summary.conversionRate}% win rate`,
      target: 'opportunities' as PageKey,
    },
    {
      label: t('wonRevenue', lang),
      value: formatCurrency(summary.wonRevenue, currency),
      detail: `${summary.wonOpportunities} closed won`,
      target: 'opportunities' as PageKey,
    },
  ];

  const opsMetrics = [
    {
      label: t('workflowSuccess', lang),
      value: `${summary.workflowSuccessRate}%`,
      sub: `${summary.activeWorkflows} active workflows`,
    },
    {
      label: t('aiResolution', lang),
      value: `${summary.aiResolutionRate}%`,
      sub: `${summary.aiRequests.toLocaleString()} AI runs`,
    },
    {
      label: 'WhatsApp Messages Today',
      value: summary.session.messagesToday.toLocaleString(),
      sub: `${summary.session.status} · ${summary.session.library}`,
    },
    {
      label: 'AI Quota Used',
      value: `${Math.round((summary.usage.aiRequestsThisMonth / Math.max(summary.usage.aiRequestsLimit, 1)) * 100)}%`,
      sub: (
        <span dir="ltr" className="inline-block">
          {`${summary.usage.aiRequestsThisMonth.toLocaleString()} / ${summary.usage.aiRequestsLimit.toLocaleString()}`}
        </span>
      ),
    },
  ];

  return (
    <div className="p-4 sm:p-6 max-w-[1360px] mx-auto space-y-6">
      {/* Primary KPI row */}
      <section className="ar-surface rounded-xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x rtl:lg:divide-x-reverse overflow-hidden" style={{ borderColor: 'var(--ar-border)', boxShadow: 'var(--ar-shadow-ink)' }}>
        {kpis.map((item, idx) => (
          <button
            key={item.label}
            onClick={() => onNavigate(item.target)}
            className="text-start p-5 transition-colors hover:bg-black/[0.015] dark:hover:bg-white/[0.02] cursor-pointer group relative"
            style={{ borderColor: 'var(--ar-border-subtle)' }}
          >
            <span
              aria-hidden="true"
              className="absolute top-0 start-0 h-1 w-full"
              style={{ backgroundColor: idx === 0 ? 'var(--marka-red)' : idx === 3 ? 'var(--ar-text)' : 'var(--marka-mustard)' }}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                {item.label}
              </span>
              <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" style={{ color: 'var(--ar-accent)' }} />
            </div>
            <div className="font-display font-bold text-2xl sm:text-[28px] tracking-tight mt-2 tabular-nums" style={{ color: 'var(--ar-text)' }}>
              {item.value}
            </div>
            <div className="text-xs mt-1.5 tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>
              {item.detail}
            </div>
          </button>
        ))}
      </section>

      {/* Main charts split */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
        <div className="ar-surface rounded-xl p-5 lg:col-span-2 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <div>
              <span className="ar-accent-stripe mb-1.5" />
              <h2 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                {t('messageVolume', lang)}
              </h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                Private inbox, group inbox, and AI-assisted threads
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 rounded-full" style={{ backgroundColor: 'var(--ar-chart-1)' }} />
                Private
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 rounded-full" style={{ backgroundColor: 'var(--ar-chart-2)' }} />
                Group
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 rounded-full" style={{ backgroundColor: 'var(--ar-chart-3)' }} />
                AI Assisted
              </span>
            </div>
          </div>

          <div dir="ltr" className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={summary.volumeSeries} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                <defs>
                  <linearGradient id="arPrivateFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--ar-chart-1)" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="var(--ar-chart-1)" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="arGroupFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--ar-chart-2)" stopOpacity={0.14} />
                    <stop offset="95%" stopColor="var(--ar-chart-2)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--ar-border-subtle)" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: 'var(--ar-text-muted)' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: 'var(--ar-text-muted)' }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--ar-surface)',
                    borderColor: 'var(--ar-border)',
                    borderRadius: 8,
                    fontSize: 12,
                    color: 'var(--ar-text)',
                  }}
                />
                <Area type="monotone" dataKey="private" stroke="var(--ar-chart-1)" strokeWidth={2} fill="url(#arPrivateFill)" name="Private" />
                <Area type="monotone" dataKey="group" stroke="var(--ar-chart-2)" strokeWidth={1.75} fill="url(#arGroupFill)" name="Group" />
                <Area type="monotone" dataKey="aiHandled" stroke="var(--ar-chart-3)" strokeWidth={1.5} strokeDasharray="4 3" fill="none" name="AI Assisted" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="ar-surface rounded-xl p-5 flex flex-col">
          <div className="mb-4">
            <span className="ar-accent-stripe mb-1.5" />
            <h2 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
              {t('pipelineOverview', lang)}
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
              Value distributed by current stage
            </p>
          </div>
          <div dir="ltr" className="h-[220px] w-full flex-1">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.stageSeries} layout="vertical" margin={{ top: 0, right: 16, left: 6, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--ar-border-subtle)" horizontal={false} />
                <XAxis type="number" hide />
                <YAxis
                  type="category"
                  dataKey="stage"
                  width={92}
                  tick={{ fontSize: 11, fill: 'var(--ar-text-secondary)' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  formatter={(v) => [formatCurrency(Number(v || 0), currency), 'Value']}
                  contentStyle={{
                    backgroundColor: 'var(--ar-surface)',
                    borderColor: 'var(--ar-border)',
                    borderRadius: 8,
                    fontSize: 12,
                    color: 'var(--ar-text)',
                  }}
                />
                <Bar dataKey="value" fill="var(--ar-primary)" radius={[0, 4, 4, 0]} barSize={18} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <button
            onClick={() => onNavigate('opportunities')}
            className="text-xs font-medium mt-3 self-start hover:underline cursor-pointer"
            style={{ color: 'var(--ar-primary-ink)' }}
          >
            Open pipeline board
          </button>
        </div>
      </section>

      {/* Secondary operational metrics strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {opsMetrics.map((m) => (
          <div key={m.label} className="ar-surface rounded-xl px-4 py-3.5">
            <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              {m.label}
            </div>
            <div className="font-mono font-semibold text-lg mt-1 tabular-nums" style={{ color: 'var(--ar-text)' }}>
              {m.value}
            </div>
            <div className="text-[11px] mt-0.5 tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>
              {m.sub}
            </div>
          </div>
        ))}
      </section>

      {/* Plan, Dates & Quota Usage (Read-only — no subscription monetary amounts) */}
      {tenant && (() => {
        const planSpec = subSnapshot?.plan || getSubscriptionPlanSpec(tenant.plan, tenant.aiActionLimit);
        const actionLimit = subSnapshot?.plan.limits.aiActions || getPlanActionLimit(tenant.plan, tenant.aiActionLimit);
        const locale = isAr ? 'ar-EG' : 'en-US';
        const fmtDate = (iso?: string) => {
          if (!iso) return null;
          const ms = Date.parse(iso);
          if (!Number.isFinite(ms)) return null;
          return new Date(ms).toLocaleDateString(locale, {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
          });
        };
        const startDate = fmtDate(subSnapshot?.subscription.startDate || tenant.createdAt);
        const expirationDate = fmtDate(subSnapshot?.subscription.expirationDate);
        const effectiveStatus = subSnapshot?.effectiveStatus || (tenant.status === 'active' ? 'ACTIVE' : 'SUSPENDED');
        const statusLabel =
          effectiveStatus === 'ACTIVE'
            ? isAr ? 'نشط' : 'Active'
            : effectiveStatus === 'EXPIRED'
              ? isAr ? 'منتهي' : 'Expired'
              : isAr ? 'معلق' : 'Suspended';
        const statusColor =
          effectiveStatus === 'ACTIVE'
            ? 'var(--ar-success)'
            : effectiveStatus === 'EXPIRED'
              ? 'var(--ar-warning)'
              : 'var(--ar-danger)';

        const usageItems = subSnapshot
          ? [
              {
                label: isAr ? 'أعضاء الفريق' : 'Team Members',
                used: subSnapshot.usage.teamMembers.used,
                limit: subSnapshot.usage.teamMembers.limit,
              },
              {
                label: isAr ? 'الأتمتة النشطة' : 'Active Workflows',
                used: subSnapshot.usage.activeWorkflows.used,
                limit: subSnapshot.usage.activeWorkflows.limit,
              },
              {
                label: isAr ? 'التنفيذات الشهرية' : 'Monthly Executions',
                used: subSnapshot.usage.monthlyExecutions.used,
                limit: subSnapshot.usage.monthlyExecutions.limit,
              },
              {
                label: isAr ? 'حسابات التواصل' : 'Social Accounts',
                used: subSnapshot.usage.connectedSocialAccounts.used,
                limit: subSnapshot.usage.connectedSocialAccounts.limit,
              },
              {
                label: isAr ? 'مسارات المبيعات وصفحات الحجز' : 'Pipelines & Bookings',
                used: subSnapshot.usage.pipelines.used + subSnapshot.usage.bookingPages.used,
                limit: subSnapshot.usage.pipelines.limit + subSnapshot.usage.bookingPages.limit,
              },
            ]
          : [
              {
                label: isAr ? 'أعضاء الفريق' : 'Team Members',
                used: summary.usage.usersCount,
                limit: summary.usage.usersLimit,
              },
              {
                label: isAr ? 'الأتمتة النشطة' : 'Active Workflows',
                used: summary.usage.activeWorkflows,
                limit: summary.usage.workflowsLimit,
              },
              {
                label: isAr ? 'التنفيذات الشهرية' : 'Monthly Executions',
                used: summary.usage.messagesThisMonth,
                limit: summary.usage.messagesLimit,
              },
              {
                label: isAr ? 'إجراءات الذكاء' : 'AI Actions',
                used: actionLimit,
                limit: actionLimit,
              },
              {
                label: isAr ? 'كلمات تعليمات AI' : 'AI Prompt Words',
                used: 0,
                limit: planSpec.limits.aiSystemPromptWords,
              },
            ];

        return (
          <section className="ar-surface rounded-xl p-5 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b pb-4" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="flex items-start gap-3">
                <div
                  className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-primary)' }}
                >
                  <Layers className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'الباقة والاستهلاك' : 'Plan & Usage'}
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 mt-0.5">
                    <h2 className="font-display font-bold text-base" style={{ color: 'var(--ar-text)' }}>
                      {planSpec.name}
                    </h2>
                    <span className="text-xs font-medium" style={{ color: statusColor }}>
                      {statusLabel}
                    </span>
                    <span className="text-xs tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>
                      · {isAr ? `${actionLimit} إجراء ذكاء / وكيل` : `${actionLimit} AI actions / agent`}
                      {' · '}
                      {isAr
                        ? `${planSpec.limits.aiSystemPromptWords.toLocaleString()} كلمة`
                        : `${planSpec.limits.aiSystemPromptWords.toLocaleString()} prompt words`}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                {startDate && (
                  <div className="flex items-center gap-1.5 tabular-nums">
                    <Calendar className="w-3.5 h-3.5" style={{ color: 'var(--ar-text-muted)' }} />
                    <span style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'بداية الاشتراك:' : 'Started:'}
                    </span>
                    <span className="font-medium" style={{ color: 'var(--ar-text)' }}>
                      {startDate}
                    </span>
                  </div>
                )}
                {expirationDate && (
                  <div className="flex items-center gap-1.5 tabular-nums">
                    <Clock className="w-3.5 h-3.5" style={{ color: subSnapshot?.isExpired ? 'var(--ar-warning)' : 'var(--ar-text-muted)' }} />
                    <span style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'ينتهي:' : 'Expires:'}
                    </span>
                    <span className="font-medium" style={{ color: subSnapshot?.isExpired ? 'var(--ar-warning)' : 'var(--ar-text)' }}>
                      {expirationDate}
                    </span>
                  </div>
                )}
                <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--ar-success)' }}>
                  <InfinityIcon className="w-3.5 h-3.5" />
                  <span>{isAr ? 'جهات الاتصال والتخزين والرسائل غير محدودة' : 'Contacts, Storage & Messages Unlimited'}</span>
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              {usageItems.map((item) => {
                const safeLimit = Math.max(item.limit, 1);
                const pct = Math.min(100, Math.round((item.used / safeLimit) * 100));
                const barColor =
                  pct >= 90 ? 'var(--ar-danger)' : pct >= 70 ? 'var(--ar-warning)' : 'var(--ar-primary)';
                return (
                  <div key={item.label} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span style={{ color: 'var(--ar-text-secondary)' }}>{item.label}</span>
                      <span className="font-mono font-semibold tabular-nums" style={{ color: 'var(--ar-text)' }}>
                        {pct}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${pct}%`, backgroundColor: barColor }}
                      />
                    </div>
                    <div className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                      {item.used.toLocaleString()} / {item.limit.toLocaleString()}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })()}

      {/* Team Activity & Top Detected Intents */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="ar-surface rounded-xl overflow-hidden lg:col-span-2">
          <div className="px-5 py-4 border-b flex items-center justify-between" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="flex items-center gap-2">
              <span className="ar-accent-stripe" />
              <h2 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                {t('teamActivity', lang)}
              </h2>
            </div>
            <span className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              {summary.teamActivity.length} members
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-[11px] font-medium" style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-muted)' }}>
                  <th className="text-start px-5 py-2.5 font-medium">Member</th>
                  <th className="text-start px-4 py-2.5 font-medium">Role</th>
                  <th className="text-end px-4 py-2.5 font-medium">Active</th>
                  <th className="text-end px-4 py-2.5 font-medium">Avg Response</th>
                  <th className="text-end px-5 py-2.5 font-medium">Resolved</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {summary.teamActivity.map((member) => (
                  <tr key={member.id} className="hover:bg-black/[0.015] dark:hover:bg-white/[0.02]">
                    <td className="px-5 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={member.name} src={member.avatarUrl} size="sm" />
                        <span className="font-medium text-[13px]" style={{ color: 'var(--ar-text)' }}>
                          {member.name}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                      {member.role}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-text)' }}>
                      {member.activeConversations}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>
                      {(Number(member.avgResponseMinutes) || 0).toFixed(1)}m
                    </td>
                    <td className="px-5 py-2.5 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-text)' }}>
                      {member.resolvedCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="ar-surface rounded-xl p-5 flex flex-col">
          <h2 className="font-display font-semibold text-sm mb-4" style={{ color: 'var(--ar-text)' }}>
            {t('detectedIntents', lang)}
          </h2>
          {summary.intentBreakdown.length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              Intents will appear here as messages are analyzed.
            </p>
          ) : (
            <div className="space-y-3.5">
              {summary.intentBreakdown.map((item) => {
                const max = Math.max(...summary.intentBreakdown.map((x) => x.count), 1);
                const pct = Math.round((item.count / max) * 100);
                return (
                  <div key={item.intent}>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                        {item.intent}
                      </span>
                      <span className="font-mono tabular-nums ms-2" style={{ color: 'var(--ar-text-muted)' }}>
                        {item.count}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${pct}%`, backgroundColor: 'var(--ar-primary)' }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <button
            onClick={() => onNavigate('ai_agents')}
            className="text-xs font-medium mt-auto pt-4 self-start hover:underline cursor-pointer"
            style={{ color: 'var(--ar-primary-ink)' }}
          >
            Configure AI qualification rules
          </button>
        </div>
      </section>
    </div>
  );
}
