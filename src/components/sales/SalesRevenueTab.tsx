import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, DollarSign, TrendingUp, Users, Wallet } from 'lucide-react';
import type { SalesRevenueOverview } from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { salesApi } from '../../lib/salesApi.ts';
import { formatCurrency } from '../../lib/format.ts';

interface SalesRevenueTabProps {
  currency: string;
  lang: Lang;
  onToast?: (msg: string, tone?: 'ok' | 'err') => void;
}

export function SalesRevenueTab({ currency, lang, onToast }: SalesRevenueTabProps) {
  const isAr = lang === 'ar';
  const [data, setData] = useState<SalesRevenueOverview | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await salesApi.getRevenueOverview();
      setData(res.overview);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to load revenue metrics.', 'err');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading || !data) {
    return (
      <div className="py-16 text-center text-sm" style={{ color: 'var(--ar-text-muted)' }}>
        {isAr ? 'جاري تحميل تحليلات الإيرادات...' : 'Loading revenue analytics...'}
      </div>
    );
  }

  const cur = data.currency || currency;
  const maxBar = Math.max(1, ...data.revenueOverTime.map((d) => Math.max(d.collected, d.invoiced, d.wonDeals)));

  const cards = [
    { label: isAr ? 'الإيرادات المحصّلة' : 'Collected Revenue', val: formatCurrency(data.collectedRevenue, cur), icon: Wallet, color: '#059669' },
    { label: isAr ? 'إجمالي المبيعات' : 'Total Sales', val: formatCurrency(data.totalSales, cur), icon: DollarSign, color: 'var(--ar-primary)' },
    { label: isAr ? 'قيمة الفرص المفتوحة' : 'Open Pipeline', val: formatCurrency(data.openPipelineValue, cur), icon: TrendingUp, color: '#2563eb' },
    { label: isAr ? 'فواتير غير مدفوعة' : 'Outstanding Invoices', val: formatCurrency(data.outstandingInvoicesAmount, cur), sub: `${data.outstandingInvoicesCount} (${data.overdueInvoicesCount} ${isAr ? 'متأخرة' : 'overdue'})`, icon: AlertTriangle, color: '#d97706' },
  ];

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <div key={c.label} className="rounded-xl border p-4" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}>
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{c.label}</span>
                <Icon size={16} style={{ color: c.color }} />
              </div>
              <div className="text-xl font-bold mt-2" style={{ color: 'var(--ar-text)' }}>{c.val}</div>
              {c.sub && <div className="text-[11px] mt-1" style={{ color: 'var(--ar-text-muted)' }}>{c.sub}</div>}
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-xl border p-4" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}>
          <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'معدل التحويل' : 'Win Conversion Rate'}</div>
          <div className="text-lg font-bold mt-1" style={{ color: 'var(--ar-text)' }}>{data.conversionRate}%</div>
          <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{data.wonOpportunitiesCount} {isAr ? 'ناجحة' : 'won'} / {data.lostOpportunitiesCount} {isAr ? 'خاسرة' : 'lost'}</div>
        </div>
        <div className="rounded-xl border p-4" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}>
          <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'متوسط قيمة الصفقة' : 'Average Deal Value'}</div>
          <div className="text-lg font-bold mt-1" style={{ color: 'var(--ar-text)' }}>{formatCurrency(data.averageDealValue, cur)}</div>
        </div>
        <div className="rounded-xl border p-4" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}>
          <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الإيرادات المتوقعة' : 'Expected Revenue'}</div>
          <div className="text-lg font-bold mt-1" style={{ color: 'var(--ar-text)' }}>{formatCurrency(data.expectedRevenue, cur)}</div>
          <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
            {data.stripeConfigured ? (isAr ? 'بوابة Stripe مفعّلة' : 'Stripe live checkout enabled') : isAr ? 'الدفع اليدوي مفعّل (Stripe غير مهيأ)' : 'Manual payments active (Stripe not configured)'}
          </div>
        </div>
      </div>

      {/* 14-day revenue bar chart */}
      <div className="rounded-xl border p-4" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>{isAr ? 'الإيرادات خلال آخر 14 يوماً' : 'Revenue Over Last 14 Days'}</h3>
          <div className="flex items-center gap-3 text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" />{isAr ? 'محصّل' : 'Collected'}</span>
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-blue-500 inline-block" />{isAr ? 'فواتير' : 'Invoiced'}</span>
          </div>
        </div>
        <div className="flex items-end gap-1.5 h-36">
          {data.revenueOverTime.map((pt) => (
            <div key={pt.date} className="flex-1 flex flex-col items-center gap-1 h-full justify-end" title={`${pt.date}: ${formatCurrency(pt.collected, cur)} / ${formatCurrency(pt.invoiced, cur)}`}>
              <div className="w-full flex items-end justify-center gap-0.5 h-28">
                <div className="w-1/2 rounded-t bg-emerald-500/80 transition-all" style={{ height: `${Math.max(pt.collected > 0 ? 6 : 0, (pt.collected / maxBar) * 100)}%` }} />
                <div className="w-1/2 rounded-t bg-blue-500/70 transition-all" style={{ height: `${Math.max(pt.invoiced > 0 ? 6 : 0, (pt.invoiced / maxBar) * 100)}%` }} />
              </div>
              <span className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>{pt.date.slice(5)}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Breakdown tables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border p-4" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}>
          <h3 className="text-sm font-semibold mb-3" style={{ color: 'var(--ar-text)' }}>{isAr ? 'الإيرادات حسب المصدر' : 'Revenue by Source'}</h3>
          {data.revenueBySource.length === 0 ? (
            <div className="text-xs py-6 text-center" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'لا توجد صفقات ناجحة بعد.' : 'No won deals recorded yet.'}</div>
          ) : (
            <div className="space-y-2">
              {data.revenueBySource.map((s) => (
                <div key={s.source} className="flex items-center justify-between text-sm">
                  <span style={{ color: 'var(--ar-text)' }}>{s.source} <span className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>({s.count})</span></span>
                  <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>{formatCurrency(s.revenue, cur)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border p-4" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}>
          <h3 className="text-sm font-semibold mb-3 flex items-center gap-1.5" style={{ color: 'var(--ar-text)' }}>
            <Users size={14} /> {isAr ? 'الإيرادات حسب عضو الفريق' : 'Revenue by Team Member'}
          </h3>
          {data.revenueByMember.length === 0 ? (
            <div className="text-xs py-6 text-center" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'لا توجد بيانات بعد.' : 'No member data yet.'}</div>
          ) : (
            <div className="space-y-2">
              {data.revenueByMember.map((m) => (
                <div key={m.userId} className="flex items-center justify-between text-sm">
                  <span style={{ color: 'var(--ar-text)' }}>{m.name}</span>
                  <div className="text-end">
                    <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>{formatCurrency(m.collected, cur)}</span>
                    <span className="text-[11px] ms-2" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'صفقات:' : 'Won:'} {formatCurrency(m.wonRevenue, cur)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
