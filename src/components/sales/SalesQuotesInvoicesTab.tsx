import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRightCircle,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  FileText,
  Plus,
  Printer,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Contact,
  Opportunity,
  SalesInvoice,
  SalesPaymentMethod,
  SalesProduct,
  SalesQuote,
} from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { salesApi } from '../../lib/salesApi.ts';
import { formatCurrency } from '../../lib/format.ts';

interface SalesQuotesInvoicesTabProps {
  mode: 'quotes' | 'invoices';
  contacts: Contact[];
  opportunities: Opportunity[];
  currency: string;
  lang: Lang;
  onToast?: (msg: string, tone?: 'ok' | 'err') => void;
}

interface DraftLine {
  productId?: string;
  name: string;
  quantity: number;
  unitPrice: number;
  taxRate?: number;
}

const STATUS_BADGE: Record<string, { bg: string; fg: string }> = {
  draft: { bg: 'rgba(100,116,139,0.14)', fg: '#475569' },
  sent: { bg: 'rgba(59,130,246,0.14)', fg: '#2563eb' },
  accepted: { bg: 'rgba(16,185,129,0.14)', fg: '#059669' },
  converted: { bg: 'rgba(139,92,246,0.14)', fg: '#7c3aed' },
  rejected: { bg: 'rgba(239,68,68,0.14)', fg: '#dc2626' },
  expired: { bg: 'rgba(245,158,11,0.14)', fg: '#d97706' },
  partially_paid: { bg: 'rgba(245,158,11,0.14)', fg: '#d97706' },
  paid: { bg: 'rgba(16,185,129,0.14)', fg: '#059669' },
  overdue: { bg: 'rgba(239,68,68,0.14)', fg: '#dc2626' },
  void: { bg: 'rgba(100,116,139,0.14)', fg: '#64748b' },
};

export function SalesQuotesInvoicesTab({
  mode,
  contacts,
  opportunities,
  currency,
  lang,
  onToast,
}: SalesQuotesInvoicesTabProps) {
  const isAr = lang === 'ar';
  const [quotes, setQuotes] = useState<SalesQuote[]>([]);
  const [invoices, setInvoices] = useState<SalesInvoice[]>([]);
  const [products, setProducts] = useState<SalesProduct[]>([]);
  const [stripeConfigured, setStripeConfigured] = useState(false);
  const [loading, setLoading] = useState(true);

  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [contactId, setContactId] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [opportunityId, setOpportunityId] = useState('');
  const [discountAmount, setDiscountAmount] = useState('0');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([{ name: '', quantity: 1, unitPrice: 0 }]);
  const [saving, setSaving] = useState(false);

  // Payment modal
  const [payInvoice, setPayInvoice] = useState<SalesInvoice | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<SalesPaymentMethod>('manual_bank');
  const [payRef, setPayRef] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [prodRes, docRes] = await Promise.all([
        salesApi.listProducts({ activeOnly: true }),
        mode === 'quotes' ? salesApi.listQuotes() : salesApi.listInvoices(),
      ]);
      setProducts(prodRes.products);
      if (mode === 'quotes' && 'quotes' in docRes) {
        setQuotes(docRes.quotes);
      } else if ('invoices' in docRes) {
        setInvoices(docRes.invoices);
        setStripeConfigured(docRes.stripeConfigured);
      }
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to load records.', 'err');
    } finally {
      setLoading(false);
    }
  }, [mode, onToast]);

  useEffect(() => {
    void load();
  }, [load]);

  function selectContact(id: string) {
    setContactId(id);
    const c = contacts.find((x) => x.id === id);
    if (c) {
      setContactName(c.name);
      setContactEmail(c.email || '');
    }
  }

  function addCatalogLine(prodId: string) {
    const p = products.find((x) => x.id === prodId);
    if (!p) return;
    setLines((prev) => [...prev, { productId: p.id, name: p.name, quantity: 1, unitPrice: p.price, taxRate: p.taxRate }]);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const validLines = lines.filter((l) => l.name.trim());
    if (!contactName.trim() || validLines.length === 0) return;
    setSaving(true);
    try {
      const payload = {
        title: title.trim() || (mode === 'quotes' ? 'Price Quote' : 'Invoice'),
        contactId: contactId || undefined,
        contactName: contactName.trim(),
        contactEmail: contactEmail.trim() || undefined,
        opportunityId: opportunityId || undefined,
        currency,
        discountAmount: Number(discountAmount) || 0,
        notes: notes.trim() || undefined,
        items: validLines.map((l, idx) => ({
          id: `li_${idx}`,
          productId: l.productId,
          name: l.name.trim(),
          quantity: Number(l.quantity) || 1,
          unitPrice: Number(l.unitPrice) || 0,
          taxRate: l.taxRate,
          total: (Number(l.quantity) || 1) * (Number(l.unitPrice) || 0),
        })),
      };
      if (mode === 'quotes') {
        await salesApi.createQuote(payload);
        onToast?.(isAr ? 'تم إنشاء عرض السعر.' : 'Quote created.', 'ok');
      } else {
        await salesApi.createInvoice(payload);
        onToast?.(isAr ? 'تم إنشاء الفاتورة.' : 'Invoice created.', 'ok');
      }
      setCreateOpen(false);
      setTitle('');
      setNotes('');
      setDiscountAmount('0');
      setLines([{ name: '', quantity: 1, unitPrice: 0 }]);
      await load();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Save failed.', 'err');
    } finally {
      setSaving(false);
    }
  }

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payInvoice) return;
    const amt = Number(payAmount) || 0;
    if (amt <= 0) return;
    setSaving(true);
    try {
      await salesApi.recordPayment(payInvoice.id, {
        amount: amt,
        method: payMethod,
        reference: payRef.trim() || undefined,
      });
      onToast?.(isAr ? 'تم تسجيل الدفعة.' : 'Payment recorded.', 'ok');
      setPayInvoice(null);
      setPayAmount('');
      setPayRef('');
      await load();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Payment recording failed.', 'err');
    } finally {
      setSaving(false);
    }
  }

  async function handleConvert(q: SalesQuote) {
    try {
      const res = await salesApi.convertQuoteToInvoice(q.id);
      onToast?.(
        res.alreadyConverted
          ? isAr ? `تم التحويل مسبقاً إلى ${res.invoice.invoiceNumber}` : `Already converted to ${res.invoice.invoiceNumber}`
          : isAr ? `تم التحويل إلى فاتورة ${res.invoice.invoiceNumber}` : `Converted to invoice ${res.invoice.invoiceNumber}`,
        'ok'
      );
      await load();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Conversion failed.', 'err');
    }
  }

  async function handlePaymentLink(inv: SalesInvoice) {
    try {
      const res = await salesApi.createPaymentLink(inv.id);
      onToast?.(isAr ? 'تم إنشاء رابط الدفع.' : 'Payment link created.', 'ok');
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(res.paymentLinkUrl).catch(() => undefined);
      }
      await load();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Unable to create payment link.', 'err');
    }
  }

  const list = mode === 'quotes' ? quotes : invoices;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
          {mode === 'invoices' && !stripeConfigured
            ? isAr
              ? 'الدفع اليدوي مفعّل. أضف مفاتيح Stripe لتمكين روابط الدفع الإلكتروني والتحقق التلقائي.'
              : 'Manual payment recording active. Configure Stripe keys to enable live checkout links.'
            : isAr
              ? 'أنشئ مستندات احترافية قابلة للطباعة وتحويلها بضغطة واحدة.'
              : 'Create clean, printable documents with one-click conversion and payment tracking.'}
        </div>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium text-white cursor-pointer"
          style={{ backgroundColor: 'var(--ar-primary)' }}
        >
          <Plus size={15} />
          {mode === 'quotes' ? (isAr ? 'عرض سعر جديد' : 'New Quote') : isAr ? 'فاتورة جديدة' : 'New Invoice'}
        </button>
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm" style={{ color: 'var(--ar-text-muted)' }}>
          {isAr ? 'جاري التحميل...' : 'Loading...'}
        </div>
      ) : list.length === 0 ? (
        <div
          className="rounded-xl border p-12 text-center space-y-2"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
        >
          <FileText size={28} className="mx-auto opacity-50" />
          <div className="text-sm font-medium">
            {mode === 'quotes'
              ? isAr ? 'لا توجد عروض أسعار بعد' : 'No quotes yet'
              : isAr ? 'لا توجد فواتير بعد' : 'No invoices yet'}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border overflow-x-auto" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-xs" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)', backgroundColor: 'var(--ar-surface-muted)' }}>
                <th className="text-start p-3">#</th>
                <th className="text-start p-3">{isAr ? 'العميل' : 'Customer'}</th>
                <th className="text-start p-3">{isAr ? 'العنوان' : 'Title'}</th>
                <th className="text-start p-3">{isAr ? 'الحالة' : 'Status'}</th>
                <th className="text-end p-3">{isAr ? 'الإجمالي' : 'Total'}</th>
                {mode === 'invoices' && <th className="text-end p-3">{isAr ? 'المتبقي' : 'Due'}</th>}
                <th className="text-end p-3">{isAr ? 'إجراءات' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody>
              {mode === 'quotes'
                ? quotes.map((q) => {
                    const st = STATUS_BADGE[q.status] || STATUS_BADGE.draft;
                    return (
                      <tr key={q.id} className="border-b last:border-b-0" style={{ borderColor: 'var(--ar-border)' }}>
                        <td className="p-3 font-mono text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>{q.quoteNumber}</td>
                        <td className="p-3" style={{ color: 'var(--ar-text)' }}>{q.contactName}</td>
                        <td className="p-3" style={{ color: 'var(--ar-text-muted)' }}>{q.title}</td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium capitalize" style={{ backgroundColor: st.bg, color: st.fg }}>
                            {q.status}
                          </span>
                        </td>
                        <td className="p-3 text-end font-semibold" style={{ color: 'var(--ar-text)' }}>{formatCurrency(q.total, q.currency)}</td>
                        <td className="p-3">
                          <div className="flex items-center justify-end gap-1">
                            {q.status !== 'accepted' && q.status !== 'converted' && (
                              <button
                                type="button"
                                title={isAr ? 'تحديد كمقبول' : 'Mark accepted'}
                                onClick={() => void salesApi.updateQuote(q.id, { status: 'accepted' }).then(load)}
                                className="p-1.5 rounded-lg text-emerald-600 cursor-pointer"
                              >
                                <CheckCircle2 size={14} />
                              </button>
                            )}
                            <button
                              type="button"
                              title={isAr ? 'تحويل إلى فاتورة' : 'Convert to invoice'}
                              onClick={() => void handleConvert(q)}
                              className="p-1.5 rounded-lg text-blue-600 cursor-pointer"
                            >
                              <ArrowRightCircle size={14} />
                            </button>
                            <button
                              type="button"
                              title={isAr ? 'نسخ' : 'Duplicate'}
                              onClick={() => void salesApi.duplicateQuote(q.id).then(load)}
                              className="p-1.5 rounded-lg cursor-pointer"
                              style={{ color: 'var(--ar-text-muted)' }}
                            >
                              <Copy size={14} />
                            </button>
                            <a
                              href={salesApi.quotePrintUrl(q.id)}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={isAr ? 'طباعة / PDF' : 'Print / Save PDF'}
                              className="p-1.5 rounded-lg"
                              style={{ color: 'var(--ar-text-muted)' }}
                            >
                              <Printer size={14} />
                            </a>
                            <button
                              type="button"
                              onClick={() => void salesApi.deleteQuote(q.id).then(load)}
                              className="p-1.5 rounded-lg text-rose-500 cursor-pointer"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                : invoices.map((inv) => {
                    const st = STATUS_BADGE[inv.status] || STATUS_BADGE.draft;
                    return (
                      <tr key={inv.id} className="border-b last:border-b-0" style={{ borderColor: 'var(--ar-border)' }}>
                        <td className="p-3 font-mono text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>{inv.invoiceNumber}</td>
                        <td className="p-3" style={{ color: 'var(--ar-text)' }}>{inv.contactName}</td>
                        <td className="p-3" style={{ color: 'var(--ar-text-muted)' }}>{inv.title}</td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium capitalize" style={{ backgroundColor: st.bg, color: st.fg }}>
                            {inv.status.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="p-3 text-end font-semibold" style={{ color: 'var(--ar-text)' }}>{formatCurrency(inv.total, inv.currency)}</td>
                        <td className="p-3 text-end font-semibold" style={{ color: inv.amountDue > 0 ? '#d97706' : '#059669' }}>
                          {formatCurrency(inv.amountDue, inv.currency)}
                        </td>
                        <td className="p-3">
                          <div className="flex items-center justify-end gap-1">
                            {inv.status !== 'paid' && inv.status !== 'void' && (
                              <button
                                type="button"
                                title={isAr ? 'تسجيل دفعة' : 'Record manual payment'}
                                onClick={() => {
                                  setPayInvoice(inv);
                                  setPayAmount(String(inv.amountDue || inv.total));
                                }}
                                className="p-1.5 rounded-lg text-emerald-600 cursor-pointer"
                              >
                                <CreditCard size={14} />
                              </button>
                            )}
                            {stripeConfigured && inv.status !== 'paid' && inv.status !== 'void' && (
                              <button
                                type="button"
                                title={isAr ? 'إنشاء رابط دفع Stripe' : 'Generate Stripe payment link'}
                                onClick={() => void handlePaymentLink(inv)}
                                className="p-1.5 rounded-lg text-blue-600 cursor-pointer"
                              >
                                <ExternalLink size={14} />
                              </button>
                            )}
                            <a
                              href={salesApi.invoicePrintUrl(inv.id)}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={isAr ? 'طباعة / PDF' : 'Print / Save PDF'}
                              className="p-1.5 rounded-lg"
                              style={{ color: 'var(--ar-text-muted)' }}
                            >
                              <Printer size={14} />
                            </a>
                            <button
                              type="button"
                              onClick={() => void salesApi.deleteInvoice(inv.id).then(load)}
                              className="p-1.5 rounded-lg text-rose-500 cursor-pointer"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
            </tbody>
          </table>
        </div>
      )}

      {/* Create Quote / Invoice Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto">
          <form
            onSubmit={handleCreate}
            className="w-full max-w-2xl rounded-2xl border p-5 space-y-4 shadow-xl my-8"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold" style={{ color: 'var(--ar-text)' }}>
                {mode === 'quotes' ? (isAr ? 'إنشاء عرض سعر' : 'Create Quote') : isAr ? 'إنشاء فاتورة' : 'Create Invoice'}
              </h3>
              <button type="button" onClick={() => setCreateOpen(false)} className="p-1 rounded-lg cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                <X size={16} />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'العنوان' : 'Title'}</label>
                <input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder={mode === 'quotes' ? 'e.g. Q1 Marketing Package' : 'e.g. Monthly Retainer'} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'اختر جهة اتصال (اختياري)' : 'Select Contact (optional)'}</label>
                <select value={contactId} onChange={(e) => selectContact(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                  <option value="">—</option>
                  {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'اسم العميل' : 'Customer Name'}</label>
                <input required value={contactName} onChange={(e) => setContactName(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'البريد الإلكتروني' : 'Email'}</label>
                <input type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div className="sm:col-span-2">
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الفرصة البيعية المرتبطة' : 'Linked Opportunity (optional)'}</label>
                <select value={opportunityId} onChange={(e) => setOpportunityId(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                  <option value="">—</option>
                  {opportunities.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                </select>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>{isAr ? 'البنود' : 'Line Items'}</span>
                <div className="flex items-center gap-2">
                  {products.length > 0 && (
                    <select
                      value=""
                      onChange={(e) => {
                        if (e.target.value) addCatalogLine(e.target.value);
                      }}
                      className="px-2 py-1 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    >
                      <option value="">{isAr ? '+ من الكتالوج' : '+ From catalog'}</option>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({formatCurrency(p.price, p.currency)})</option>)}
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={() => setLines((p) => [...p, { name: '', quantity: 1, unitPrice: 0 }])}
                    className="px-2 py-1 rounded-lg border text-xs cursor-pointer"
                    style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  >
                    + {isAr ? 'بند' : 'Row'}
                  </button>
                </div>
              </div>
              {lines.map((line, i) => (
                <div key={i} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    required
                    value={line.name}
                    onChange={(e) => setLines((p) => p.map((x, idx) => idx === i ? { ...x, name: e.target.value } : x))}
                    placeholder={isAr ? 'اسم البند' : 'Item description'}
                    className="col-span-6 px-2.5 py-1.5 rounded-lg border text-xs"
                    style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={line.quantity}
                    onChange={(e) => setLines((p) => p.map((x, idx) => idx === i ? { ...x, quantity: Number(e.target.value) || 1 } : x))}
                    className="col-span-2 px-2 py-1.5 rounded-lg border text-xs"
                    style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={line.unitPrice}
                    onChange={(e) => setLines((p) => p.map((x, idx) => idx === i ? { ...x, unitPrice: Number(e.target.value) || 0 } : x))}
                    className="col-span-3 px-2 py-1.5 rounded-lg border text-xs"
                    style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                  <button
                    type="button"
                    onClick={() => setLines((p) => p.length > 1 ? p.filter((_, idx) => idx !== i) : p)}
                    className="col-span-1 p-1 text-rose-500 cursor-pointer"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الخصم' : 'Discount'}</label>
                <input type="number" min="0" step="0.01" value={discountAmount} onChange={(e) => setDiscountAmount(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'ملاحظات' : 'Notes'}</label>
                <input value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCreateOpen(false)} className="px-3.5 py-2 rounded-lg border text-sm cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>{isAr ? 'إلغاء' : 'Cancel'}</button>
              <button type="submit" disabled={saving} className="px-4 py-2 rounded-lg text-sm font-medium text-white cursor-pointer" style={{ backgroundColor: 'var(--ar-primary)' }}>{saving ? '...' : isAr ? 'حفظ' : 'Save'}</button>
            </div>
          </form>
        </div>
      )}

      {/* Manual Payment Modal */}
      {payInvoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleRecordPayment}
            className="w-full max-w-md rounded-2xl border p-5 space-y-4 shadow-xl"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? `تسجيل دفعة — ${payInvoice.invoiceNumber}` : `Record Payment — ${payInvoice.invoiceNumber}`}
              </h3>
              <button type="button" onClick={() => setPayInvoice(null)} className="p-1 rounded-lg cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}><X size={16} /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'المبلغ' : 'Amount'}</label>
                <input required type="number" step="0.01" min="0.01" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'طريقة الدفع' : 'Payment Method'}</label>
                <select value={payMethod} onChange={(e) => setPayMethod(e.target.value as SalesPaymentMethod)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                  <option value="manual_bank">{isAr ? 'تحويل بنكي' : 'Bank Transfer'}</option>
                  <option value="manual_cash">{isAr ? 'نقدي' : 'Cash'}</option>
                  <option value="manual_card">{isAr ? 'جهاز بطاقة' : 'Card Terminal'}</option>
                  <option value="other">{isAr ? 'أخرى' : 'Other'}</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'رقم المرجع (اختياري)' : 'Reference (optional)'}</label>
                <input value={payRef} onChange={(e) => setPayRef(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPayInvoice(null)} className="px-3.5 py-2 rounded-lg border text-sm cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>{isAr ? 'إلغاء' : 'Cancel'}</button>
              <button type="submit" disabled={saving} className="px-4 py-2 rounded-lg text-sm font-medium text-white bg-emerald-600 cursor-pointer">{saving ? '...' : isAr ? 'تأكيد الدفعة' : 'Record Payment'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
