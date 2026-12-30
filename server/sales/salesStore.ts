import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  SalesInvoice,
  SalesLineItem,
  SalesPaymentRecord,
  SalesProduct,
  SalesQuote,
} from '../../src/types.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import { resolvePersistencePaths } from '../persistence.ts';

const META_SALES_KEY = 'marka_sales_v1';

interface PersistedSalesState {
  version: 1;
  products: SalesProduct[];
  quotes: SalesQuote[];
  invoices: SalesInvoice[];
  payments: SalesPaymentRecord[];
  counters: Record<string, { quote: number; invoice: number }>;
  processedWebhookKeys: Record<string, string>;
}

const DEFAULT_STATE: PersistedSalesState = {
  version: 1,
  products: [],
  quotes: [],
  invoices: [],
  payments: [],
  counters: {},
  processedWebhookKeys: {},
};

let state: PersistedSalesState = structuredClone(DEFAULT_STATE);
let hydrated = false;
let pendingWrite: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function getJsonFallbackPath(): string {
  const paths = resolvePersistencePaths();
  return path.join(path.dirname(paths.storeFile), 'sales_meta.json');
}

export async function hydrateSalesStore(): Promise<void> {
  if (hydrated) return;
  try {
    let saved: Partial<PersistedSalesState> | null = null;
    if (isPostgresConfigured()) {
      saved = await getAppMeta<PersistedSalesState>(META_SALES_KEY);
    } else {
      const file = getJsonFallbackPath();
      if (fs.existsSync(file)) {
        saved = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<PersistedSalesState>;
      }
    }
    if (saved && typeof saved === 'object') {
      state = {
        version: 1,
        products: Array.isArray(saved.products) ? saved.products : [],
        quotes: Array.isArray(saved.quotes) ? saved.quotes : [],
        invoices: Array.isArray(saved.invoices) ? saved.invoices : [],
        payments: Array.isArray(saved.payments) ? saved.payments : [],
        counters: saved.counters && typeof saved.counters === 'object' ? saved.counters : {},
        processedWebhookKeys:
          saved.processedWebhookKeys && typeof saved.processedWebhookKeys === 'object'
            ? saved.processedWebhookKeys
            : {},
      };
    }
    hydrated = true;
  } catch (err) {
    console.warn('[SalesStore] Hydration warning:', err instanceof Error ? err.message : err);
    hydrated = true;
  }
}

async function persistNow(): Promise<void> {
  try {
    const snapshot = structuredClone(state);
    // Prune processed webhook keys beyond 5000 oldest entries
    const keys = Object.entries(snapshot.processedWebhookKeys);
    if (keys.length > 5000) {
      keys.sort((a, b) => b[1].localeCompare(a[1]));
      snapshot.processedWebhookKeys = Object.fromEntries(keys.slice(0, 5000));
    }
    if (isPostgresConfigured()) {
      await saveAppMeta(META_SALES_KEY, snapshot);
    } else {
      const file = getJsonFallbackPath();
      const dir = path.dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf-8');
      fs.renameSync(tmp, file);
    }
  } catch (err) {
    console.warn('[SalesStore] Persist warning:', err instanceof Error ? err.message : err);
  }
}

function schedulePersist(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    pendingWrite = persistNow().finally(() => {
      pendingWrite = null;
    });
  }, 150);
  if (typeof flushTimer.unref === 'function') flushTimer.unref();
}

export async function flushSalesStore(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
    await persistNow();
  }
  if (pendingWrite) await pendingWrite;
}

export function computeLineTotals(
  rawItems: Array<{
    id?: string;
    productId?: string;
    name?: string;
    description?: string;
    quantity?: number;
    unitPrice?: number;
    taxRate?: number;
  }>,
  discountAmount = 0
): {
  items: SalesLineItem[];
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  total: number;
} {
  const items: SalesLineItem[] = [];
  let subtotal = 0;
  let taxAmount = 0;
  for (const raw of rawItems || []) {
    const name = String(raw?.name || '').trim().slice(0, 200);
    if (!name) continue;
    const quantity = Math.max(0.01, Math.min(1_000_000, Number(raw.quantity) || 1));
    const unitPrice = Math.max(0, Math.min(100_000_000, Number(raw.unitPrice) || 0));
    const taxRate = Math.max(0, Math.min(100, Number(raw.taxRate) || 0));
    const lineSub = roundMoney(quantity * unitPrice);
    const lineTax = roundMoney(lineSub * (taxRate / 100));
    subtotal = roundMoney(subtotal + lineSub);
    taxAmount = roundMoney(taxAmount + lineTax);
    items.push({
      id: raw.id ? String(raw.id) : `li_${crypto.randomBytes(4).toString('hex')}`,
      productId: raw.productId ? String(raw.productId) : undefined,
      name,
      description: raw.description ? String(raw.description).trim().slice(0, 500) : undefined,
      quantity,
      unitPrice,
      taxRate: taxRate || undefined,
      total: roundMoney(lineSub + lineTax),
    });
  }
  const safeDiscount = roundMoney(Math.max(0, Math.min(subtotal, Number(discountAmount) || 0)));
  const total = roundMoney(Math.max(0, subtotal - safeDiscount + taxAmount));
  return { items, subtotal, discountAmount: safeDiscount, taxAmount, total };
}

export function roundMoney(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function nextQuoteNumber(tenantId: string): string {
  const cur = state.counters[tenantId] || { quote: 0, invoice: 0 };
  cur.quote += 1;
  state.counters[tenantId] = cur;
  schedulePersist();
  return `QT-${String(cur.quote).padStart(4, '0')}`;
}

export function nextInvoiceNumber(tenantId: string): string {
  const cur = state.counters[tenantId] || { quote: 0, invoice: 0 };
  cur.invoice += 1;
  state.counters[tenantId] = cur;
  schedulePersist();
  return `INV-${String(cur.invoice).padStart(4, '0')}`;
}

// ---------- Products ----------
export function listSalesProducts(tenantId: string, opts?: { activeOnly?: boolean; search?: string }): SalesProduct[] {
  const q = String(opts?.search || '').trim().toLowerCase();
  return state.products
    .filter((p) => p.tenantId === tenantId)
    .filter((p) => (!opts?.activeOnly ? true : p.active))
    .filter((p) =>
      !q
        ? true
        : p.name.toLowerCase().includes(q) ||
          (p.sku || '').toLowerCase().includes(q) ||
          (p.category || '').toLowerCase().includes(q)
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getSalesProduct(tenantId: string, id: string): SalesProduct | undefined {
  return state.products.find((p) => p.tenantId === tenantId && p.id === id);
}

export function saveSalesProduct(product: SalesProduct): SalesProduct {
  const idx = state.products.findIndex((p) => p.tenantId === product.tenantId && p.id === product.id);
  if (idx >= 0) state.products[idx] = product;
  else state.products.push(product);
  schedulePersist();
  return product;
}

export function deleteSalesProduct(tenantId: string, id: string): boolean {
  const idx = state.products.findIndex((p) => p.tenantId === tenantId && p.id === id);
  if (idx === -1) return false;
  state.products.splice(idx, 1);
  schedulePersist();
  return true;
}

// ---------- Quotes ----------
export function listSalesQuotes(tenantId: string, opts?: { status?: string; opportunityId?: string; contactId?: string }): SalesQuote[] {
  return state.quotes
    .filter((q) => q.tenantId === tenantId)
    .filter((q) => (!opts?.status || opts.status === 'all' ? true : q.status === opts.status))
    .filter((q) => (!opts?.opportunityId ? true : q.opportunityId === opts.opportunityId))
    .filter((q) => (!opts?.contactId ? true : q.contactId === opts.contactId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getSalesQuote(tenantId: string, id: string): SalesQuote | undefined {
  return state.quotes.find((q) => q.tenantId === tenantId && q.id === id);
}

export function saveSalesQuote(quote: SalesQuote): SalesQuote {
  const idx = state.quotes.findIndex((q) => q.tenantId === quote.tenantId && q.id === quote.id);
  if (idx >= 0) state.quotes[idx] = quote;
  else state.quotes.push(quote);
  schedulePersist();
  return quote;
}

export function deleteSalesQuote(tenantId: string, id: string): boolean {
  const idx = state.quotes.findIndex((q) => q.tenantId === tenantId && q.id === id);
  if (idx === -1) return false;
  state.quotes.splice(idx, 1);
  schedulePersist();
  return true;
}

// ---------- Invoices ----------
export function listSalesInvoices(tenantId: string, opts?: { status?: string; opportunityId?: string; contactId?: string }): SalesInvoice[] {
  return state.invoices
    .filter((inv) => inv.tenantId === tenantId)
    .filter((inv) => (!opts?.status || opts.status === 'all' ? true : inv.status === opts.status))
    .filter((inv) => (!opts?.opportunityId ? true : inv.opportunityId === opts.opportunityId))
    .filter((inv) => (!opts?.contactId ? true : inv.contactId === opts.contactId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function listAllSalesInvoices(): SalesInvoice[] {
  return state.invoices;
}

export function getSalesInvoice(tenantId: string, id: string): SalesInvoice | undefined {
  return state.invoices.find((inv) => inv.tenantId === tenantId && inv.id === id);
}

export function findInvoiceByQuoteId(tenantId: string, quoteId: string): SalesInvoice | undefined {
  return state.invoices.find((inv) => inv.tenantId === tenantId && inv.quoteId === quoteId);
}

export function saveSalesInvoice(invoice: SalesInvoice): SalesInvoice {
  const idx = state.invoices.findIndex((inv) => inv.tenantId === invoice.tenantId && inv.id === invoice.id);
  if (idx >= 0) state.invoices[idx] = invoice;
  else state.invoices.push(invoice);
  schedulePersist();
  return invoice;
}

export function deleteSalesInvoice(tenantId: string, id: string): boolean {
  const idx = state.invoices.findIndex((inv) => inv.tenantId === tenantId && inv.id === id);
  if (idx === -1) return false;
  state.invoices.splice(idx, 1);
  schedulePersist();
  return true;
}

// ---------- Payments ----------
export function listSalesPayments(tenantId: string, invoiceId?: string): SalesPaymentRecord[] {
  return state.payments
    .filter((p) => p.tenantId === tenantId)
    .filter((p) => (!invoiceId ? true : p.invoiceId === invoiceId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function saveSalesPayment(payment: SalesPaymentRecord): SalesPaymentRecord {
  const idx = state.payments.findIndex((p) => p.tenantId === payment.tenantId && p.id === payment.id);
  if (idx >= 0) state.payments[idx] = payment;
  else state.payments.push(payment);
  schedulePersist();
  return payment;
}

export function recalcInvoiceTotalsFromPayments(tenantId: string, invoiceId: string): SalesInvoice | undefined {
  const inv = getSalesInvoice(tenantId, invoiceId);
  if (!inv) return undefined;
  const succeeded = listSalesPayments(tenantId, invoiceId).filter((p) => p.status === 'succeeded');
  const paid = roundMoney(succeeded.reduce((acc, p) => acc + Number(p.amount || 0), 0));
  inv.amountPaid = paid;
  inv.amountDue = roundMoney(Math.max(0, inv.total - paid));
  if (inv.status !== 'void') {
    if (inv.total > 0 && inv.amountDue <= 0) {
      inv.status = 'paid';
      if (!inv.paidAt) inv.paidAt = new Date().toISOString();
    } else if (paid > 0) {
      inv.status = 'partially_paid';
    }
  }
  inv.updatedAt = new Date().toISOString();
  saveSalesInvoice(inv);
  return inv;
}

export function hasProcessedWebhookKey(key: string): boolean {
  return Boolean(state.processedWebhookKeys[key]);
}

export function markProcessedWebhookKey(key: string): void {
  state.processedWebhookKeys[key] = new Date().toISOString();
  schedulePersist();
}
