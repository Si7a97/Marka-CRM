import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AIAgent, DashboardSummary, Workflow } from '../types.ts';
import { formatCurrency } from '../lib/format.ts';
import type { Lang } from '../lib/i18n.ts';

interface AnalyticsPageProps {
  summary: DashboardSummary | null;
  workflows: Workflow[];
  agents: AIAgent[];
  currency: string;
  lang?: Lang;
}

export function AnalyticsPage({ summary, workflows, agents, currency, lang = 'en' }: AnalyticsPageProps) {
  const isAr = lang === 'ar';
  const [tab, setTab] = useState<'sales' | 'team' | 'automation' | 'ai'>('sales');

  if (!summary) {
    return (
      <div className="p-6 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
        {isAr ? 'جاري تحميل التحليلات...' : 'Loading analytics...'}
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 max-w-[1360px] mx-auto space-y-6">
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg w-fit" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
        {(
          [
            ['sales', isAr ? 'المبيعات' : 'Sales'],
            ['team', isAr ? 'الفريق' : 'Team'],
            ['automation', isAr ? 'الأتمتة' : 'Automation'],
            ['ai', isAr ? 'استخدام الذكاء الاصطناعي' : 'AI Usage'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className="px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer"
            style={
              tab === key
                ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                : { color: 'var(--ar-text-muted)' }
            }
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'sales' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              [isAr ? 'إجمالي العملاء' : 'Total Leads', summary.totalContacts.toLocaleString()],
              [isAr ? 'قيمة الفرص المفتوحة' : 'Open Pipeline Value', formatCurrency(summary.openPipelineValue, currency)],
              [isAr ? 'الإيرادات المغلقة' : 'Won Revenue', formatCurrency(summary.wonRevenue, currency)],
              [isAr ? 'معدل التحويل' : 'Conversion Rate', `${summary.conversionRate}%`],
            ].map(([label, val]) => (
              <div key={label} className="ar-surface rounded-xl p-5">
                <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>{label}</div>
                <div className="font-display font-bold text-2xl mt-1.5 tabular-nums" style={{ color: 'var(--ar-text)' }}>{val}</div>
              </div>
            ))}
          </div>

          <div className="ar-surface rounded-xl p-5">
            <h3 className="font-display font-semibold text-sm mb-4" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'قيمة الفرص حسب المرحلة' : 'Pipeline Value by Stage'}
            </h3>
            <div dir="ltr" className="h-[280px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={summary.stageSeries} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--ar-border-subtle)" vertical={false} />
                  <XAxis dataKey="stage" tick={{ fontSize: 11, fill: 'var(--ar-text-muted)' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: 'var(--ar-text-muted)' }} axisLine={false} tickLine={false} />
                  <Tooltip
                    formatter={(v) => [formatCurrency(Number(v || 0), currency), 'Pipeline Value']}
                    contentStyle={{
                      backgroundColor: 'var(--ar-surface)',
                      borderColor: 'var(--ar-border)',
                      borderRadius: 8,
                      fontSize: 12,
                      color: 'var(--ar-text)',
                    }}
                  />
                  <Bar dataKey="value" fill="var(--ar-primary)" radius={[4, 4, 0, 0]} maxBarSize={56} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {tab === 'team' && (
        <div className="ar-surface rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-[11px] font-medium" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                  <th className="text-start px-5 py-3 font-medium">Agent</th>
                  <th className="text-start px-4 py-3 font-medium">Role</th>
                  <th className="text-end px-4 py-3 font-medium">Open Chats</th>
                  <th className="text-end px-4 py-3 font-medium">Avg First Response</th>
                  <th className="text-end px-5 py-3 font-medium">Resolved</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {summary.teamActivity.map((u) => (
                  <tr key={u.id}>
                    <td className="px-5 py-3 font-medium text-[13px]" style={{ color: 'var(--ar-text)' }}>{u.name}</td>
                    <td className="px-4 py-3 text-xs" style={{ color: 'var(--ar-text-secondary)' }}>{u.role}</td>
                    <td className="px-4 py-3 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-text)' }}>{u.activeConversations}</td>
                    <td className="px-4 py-3 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>{(Number(u.avgResponseMinutes) || 0).toFixed(1)} min</td>
                    <td className="px-5 py-3 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-text)' }}>{u.resolvedCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'automation' && (
        <div className="ar-surface rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-[11px] font-medium" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                  <th className="text-start px-5 py-3 font-medium">Workflow</th>
                  <th className="text-start px-4 py-3 font-medium">Status</th>
                  <th className="text-end px-4 py-3 font-medium">Total Runs</th>
                  <th className="text-end px-4 py-3 font-medium">Succeeded</th>
                  <th className="text-end px-4 py-3 font-medium">Failed</th>
                  <th className="text-end px-5 py-3 font-medium">Success Rate</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {workflows.map((wf) => {
                  const pct = wf.runsTotal > 0 ? Math.round((wf.runsSuccess / wf.runsTotal) * 100) : 100;
                  return (
                    <tr key={wf.id}>
                      <td className="px-5 py-3 font-medium text-[13px]" style={{ color: 'var(--ar-text)' }}>{wf.name}</td>
                      <td className="px-4 py-3 text-xs" style={{ color: wf.status === 'active' ? 'var(--ar-success)' : 'var(--ar-text-muted)' }}>{wf.status}</td>
                      <td className="px-4 py-3 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-text)' }}>{wf.runsTotal}</td>
                      <td className="px-4 py-3 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-success)' }}>{wf.runsSuccess}</td>
                      <td className="px-4 py-3 text-end font-mono text-xs tabular-nums" style={{ color: wf.runsFailed > 0 ? 'var(--ar-danger)' : 'var(--ar-text-muted)' }}>{wf.runsFailed}</td>
                      <td className="px-5 py-3 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-text)' }}>{pct}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'ai' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="ar-surface rounded-xl p-5">
              <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>Total AI Runs</div>
              <div className="font-display font-bold text-2xl mt-1.5 tabular-nums" style={{ color: 'var(--ar-text)' }}>
                {summary.aiRequests.toLocaleString()}
              </div>
            </div>
            <div className="ar-surface rounded-xl p-5">
              <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>Estimated Tokens</div>
              <div className="font-display font-bold text-2xl mt-1.5 tabular-nums" style={{ color: 'var(--ar-text)' }}>
                {summary.usage.aiTokensUsed.toLocaleString()}
              </div>
            </div>
            <div className="ar-surface rounded-xl p-5">
              <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>Avg Resolution Rate</div>
              <div className="font-display font-bold text-2xl mt-1.5 tabular-nums" style={{ color: 'var(--ar-text)' }}>
                {summary.aiResolutionRate}%
              </div>
            </div>
          </div>

          <div className="ar-surface rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-[11px] font-medium" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                    <th className="text-start px-5 py-3 font-medium">Agent</th>
                    <th className="text-start px-4 py-3 font-medium">Model</th>
                    <th className="text-end px-4 py-3 font-medium">Total Runs</th>
                    <th className="text-end px-4 py-3 font-medium">Human Handoffs</th>
                    <th className="text-end px-5 py-3 font-medium">Resolution Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  {agents.map((ag) => (
                    <tr key={ag.id}>
                      <td className="px-5 py-3 font-medium text-[13px]" style={{ color: 'var(--ar-text)' }}>{ag.name}</td>
                      <td className="px-4 py-3 font-mono text-xs" style={{ color: 'var(--ar-text-secondary)' }}>{ag.model}</td>
                      <td className="px-4 py-3 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-text)' }}>{ag.totalRuns}</td>
                      <td className="px-4 py-3 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>{ag.handoffs}</td>
                      <td className="px-5 py-3 text-end font-mono text-xs tabular-nums" style={{ color: 'var(--ar-text)' }}>{ag.resolutionRate}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
