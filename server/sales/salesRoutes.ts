import crypto from 'node:crypto';
import express, { type Express, type Request, type Response } from 'express';
import { hasPermission, type AuthService } from '../auth.ts';
import { publishEvent } from '../eventRegistry.ts';
import { publishRealtimeEvent } from '../realtime.ts';
import type {
  AppStoreData,
  SalesInvoice,
  SalesPaymentMethod,
  SalesPaymentRecord,
  SalesProduct,
  SalesQuote,
  SalesRevenueOverview,
} from '../../src/types.ts';
import {
  computeLineTotals,
  deleteSalesInvoice,
  deleteSalesProduct,
  deleteSalesQuote,
  findInvoiceByQuoteId,
  getSalesInvoice,
  getSalesProduct,
  getSalesQuote,
  hasProcessedWebhookKey,
  listAllSalesInvoices,
  listSalesInvoices,
  listSalesPayments,
  listSalesProducts,
  listSalesQuotes,
  markProcessedWebhookKey,
  nextInvoiceNumber,
  nextQuoteNumber,
  recalcInvoiceTotalsFromPayments,
  roundMoney,
  saveSalesInvoice,
  saveSalesPayment,
  saveSalesProduct,
  saveSalesQuote,
} from './salesStore.ts';
import {
  createStripeCheckoutSession,
  isStripeConfigured,
  verifyStripeWebhookSignature,
} from './paymentService.ts';
import {
  addActivityLog,
  addTeamNotification,
  isInvoiceOverdueNotified,
  markInvoiceOverdueNotified,
} from '../team/teamStore.ts';

export interface SalesRoutesDeps {
  authService: AuthService;
  storeGetter: () => AppStoreData;
  storeSaver: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return escapeHtml(s);
  return '';
}

function getBaseUrl(req: Request): string {
  const envUrl = (process.env.PUBLIC_APP_URL || process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl) return envUrl;
  const host = req.get('host') || 'localhost:3000';
  const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
  return `${proto}://${host}`;
}

function renderDocumentHtml(opts: {
  kind: 'Quote' | 'Invoice';
  number: string;
  title: string;
  status: string;
  companyName: string;
  contactName: string;
  contactEmail?: string;
  contactPhone?: string;
  dateLabel: string;
  dateValue?: string;
  currency: string;
  items: Array<{ name: string; description?: string; quantity: number; unitPrice: number; taxRate?: number; total: number }>;
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  total: number;
  amountPaid?: number;
  amountDue?: number;
  notes?: string;
  paymentLinkUrl?: string;
}): string {
  const fmt = (n: number) => `${escapeHtml(opts.currency)} ${Number(n || 0).toFixed(2)}`;
  const rows = opts.items
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;">
          <div style="font-weight:600;color:#111827;">${escapeHtml(item.name)}</div>
          ${item.description ? `<div style="font-size:12px;color:#6b7280;margin-top:2px;">${escapeHtml(item.description)}</div>` : ''}
        </td>
        <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${escapeHtml(item.quantity)}</td>
        <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${fmt(item.unitPrice)}</td>
        <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${item.taxRate ? `${escapeHtml(item.taxRate)}%` : '—'}</td>
        <td style="padding:10px 8px;border-bottom:1px solid #e5e7eb;text-align:right;font-weight:600;">${fmt(item.total)}</td>
      </tr>`
    )
    .join('');

  const safePayLink = safeHref(opts.paymentLinkUrl);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(opts.kind)} ${escapeHtml(opts.number)} — ${escapeHtml(opts.companyName)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color:#111827; background:#f8fafc; margin:0; padding:24px; }
  .sheet { max-width:780px; margin:0 auto; background:#ffffff; border:1px solid #e2e8f0; border-radius:12px; padding:32px; }
  .print-bar { max-width:780px; margin:0 auto 12px; display:flex; justify-content:flex-end; gap:8px; }
  .btn { background:#0f172a; color:#fff; border:none; border-radius:8px; padding:8px 16px; font-size:13px; cursor:pointer; text-decoration:none; display:inline-block; }
  table { width:100%; border-collapse:collapse; margin-top:20px; font-size:14px; }
  th { text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:#64748b; padding:8px; border-bottom:2px solid #e2e8f0; }
  .totals { margin-top:16px; margin-left:auto; max-width:300px; font-size:14px; }
  .totals-row { display:flex; justify-content:space-between; padding:6px 0; }
  .totals-grand { border-top:2px solid #0f172a; margin-top:6px; padding-top:10px; font-weight:700; font-size:16px; }
  @media print { .print-bar { display:none; } body { background:#fff; padding:0; } .sheet { border:none; padding:16px; } }
</style>
</head>
<body>
  <div class="print-bar">
    ${safePayLink ? `<a class="btn" style="background:#059669;" href="${safePayLink}" target="_blank" rel="noopener noreferrer">Pay Online</a>` : ''}
    <button class="btn" onclick="window.print()">Print / Save PDF</button>
  </div>
  <div class="sheet">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;border-bottom:1px solid #e5e7eb;padding-bottom:20px;">
      <div>
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#64748b;">${escapeHtml(opts.companyName)}</div>
        <h1 style="margin:4px 0 0;font-size:26px;">${escapeHtml(opts.kind)} ${escapeHtml(opts.number)}</h1>
        <div style="margin-top:4px;color:#475569;font-size:14px;">${escapeHtml(opts.title)}</div>
      </div>
      <div style="text-align:right;">
        <div style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;background:#f1f5f9;color:#0f172a;text-transform:capitalize;">${escapeHtml(opts.status.replace(/_/g, ' '))}</div>
        ${opts.dateValue ? `<div style="margin-top:8px;font-size:12px;color:#64748b;">${escapeHtml(opts.dateLabel)}: <strong>${escapeHtml(opts.dateValue.slice(0, 10))}</strong></div>` : ''}
      </div>
    </div>
    <div style="margin-top:20px;font-size:14px;">
      <div style="font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#64748b;">Bill To</div>
      <div style="font-weight:600;margin-top:4px;">${escapeHtml(opts.contactName)}</div>
      ${opts.contactEmail ? `<div style="color:#475569;">${escapeHtml(opts.contactEmail)}</div>` : ''}
      ${opts.contactPhone ? `<div style="color:#475569;">${escapeHtml(opts.contactPhone)}</div>` : ''}
    </div>
    <table>
      <thead>
        <tr>
          <th>Item</th>
          <th style="text-align:right;">Qty</th>
          <th style="text-align:right;">Unit Price</th>
          <th style="text-align:right;">Tax</th>
          <th style="text-align:right;">Total</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="totals">
      <div class="totals-row"><span>Subtotal</span><span>${fmt(opts.subtotal)}</span></div>
      ${opts.discountAmount > 0 ? `<div class="totals-row"><span>Discount</span><span>-${fmt(opts.discountAmount)}</span></div>` : ''}
      ${opts.taxAmount > 0 ? `<div class="totals-row"><span>Tax</span><span>${fmt(opts.taxAmount)}</span></div>` : ''}
      <div class="totals-row totals-grand"><span>Total</span><span>${fmt(opts.total)}</span></div>
      ${typeof opts.amountPaid === 'number' && opts.kind === 'Invoice' ? `<div class="totals-row" style="color:#059669;"><span>Amount Paid</span><span>${fmt(opts.amountPaid)}</span></div>` : ''}
      ${typeof opts.amountDue === 'number' && opts.kind === 'Invoice' ? `<div class="totals-row" style="font-weight:700;"><span>Amount Due</span><span>${fmt(opts.amountDue)}</span></div>` : ''}
    </div>
    ${opts.notes ? `<div style="margin-top:28px;padding-top:16px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569;white-space:pre-wrap;"><strong>Notes:</strong>\n${escapeHtml(opts.notes)}</div>` : ''}
  </div>
</body>
</html>`;
}

export function runOverdueInvoiceSweep(deps: Pick<SalesRoutesDeps, 'storeGetter' | 'storeSaver'>): number {
  const now = Date.now();
  const todayIso = new Date(now).toISOString().slice(0, 10);
  let transitioned = 0;
  const store = deps.storeGetter();

  for (const inv of listAllSalesInvoices()) {
    if (inv.status !== 'sent' && inv.status !== 'partially_paid') continue;
    if (!inv.dueDate) continue;
    const dueMs = Date.parse(inv.dueDate);
    if (!Number.isFinite(dueMs) || dueMs >= now) continue;
    if (inv.amountDue <= 0) continue;

    inv.status = 'overdue';
    inv.updatedAt = new Date().toISOString();
    saveSalesInvoice(inv);
    transitioned += 1;

    if (!isInvoiceOverdueNotified(inv.id, inv.dueDate)) {
      markInvoiceOverdueNotified(inv.id, inv.dueDate);
      publishEvent(
        store,
        {
          eventName: 'invoice.overdue',
          tenantId: inv.tenantId,
          idempotencyKey: `invoice_overdue:${inv.id}:${todayIso}`,
          source: 'crm',
          origin: 'system',
          payload: {
            invoiceId: inv.id,
            invoiceNumber: inv.invoiceNumber,
            contactId: inv.contactId,
            contactName: inv.contactName,
            opportunityId: inv.opportunityId,
            amountDue: inv.amountDue,
            currency: inv.currency,
            dueDate: inv.dueDate,
          },
        },
        { saveStore: deps.storeSaver }
      );
      if (inv.assignedUserId) {
        addTeamNotification({
          id: `ntf_${crypto.randomBytes(6).toString('hex')}`,
          tenantId: inv.tenantId,
          userId: inv.assignedUserId,
          type: 'invoice_overdue',
          title: `Invoice Overdue: ${inv.invoiceNumber}`,
          message: `${inv.contactName} has ${inv.currency} ${inv.amountDue.toFixed(2)} overdue.`,
          entityType: 'invoice',
          entityId: inv.id,
          createdAt: new Date().toISOString(),
        });
      }
      publishRealtimeEvent({ tenantId: inv.tenantId, type: 'resync', payload: { resource: 'sales' } });
    }
  }
  return transitioned;
}

export function registerSalesRoutes(app: Express, deps: SalesRoutesDeps): void {
  const { authService, storeGetter, storeSaver, auditLogger } = deps;
  const requireAuth = authService.requireAuth;
  const requireRead = authService.requirePermission('contacts:read');
  const requireWrite = authService.requirePermission('opportunities:write');
  const requireAnalytics = authService.requirePermission('analytics:view');

  const safeEmit = (tenantId: string, eventName: string, payload: Record<string, unknown>, idempotencyKey: string) => {
    try {
      publishEvent(
        storeGetter(),
        {
          eventName,
          tenantId,
          idempotencyKey,
          source: 'crm',
          origin: 'employee',
          payload,
        },
        { saveStore: storeSaver }
      );
    } catch {
      // Do not break business transactions on workflow dispatch errors
    }
  };

  // ==================== STRIPE WEBHOOK (VERIFIED RAW BODY) ====================
  app.post(
    '/api/v1/webhooks/payments/stripe',
    express.raw({ type: '*/*', limit: '1mb' }),
    (req: Request, res: Response) => {
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : '');
      const sig = verifyStripeWebhookSignature(rawBody, req.get('stripe-signature'));
      if (!sig.ok) {
        return res.status(400).json({ error: sig.reason || 'Invalid webhook signature.' });
      }
      let event: any;
      try {
        event = JSON.parse(rawBody.toString('utf8'));
      } catch {
        return res.status(400).json({ error: 'Invalid JSON payload.' });
      }
      const eventId = String(event?.id || '').trim();
      const eventType = String(event?.type || '').trim();
      if (!eventId || hasProcessedWebhookKey(`stripe:${eventId}`)) {
        return res.status(200).json({ received: true, duplicate: true });
      }

      const obj = event?.data?.object || {};
      const tenantId = String(obj?.metadata?.tenantId || '').trim();
      const invoiceId = String(obj?.metadata?.invoiceId || obj?.client_reference_id || '').trim();

      if (tenantId && invoiceId && (eventType === 'checkout.session.completed' || eventType === 'payment_intent.succeeded')) {
        const inv = getSalesInvoice(tenantId, invoiceId);
        if (inv) {
          const amountRaw = eventType === 'checkout.session.completed' ? obj.amount_total : obj.amount_received || obj.amount;
          const amount = roundMoney((Number(amountRaw) || 0) / 100);
          if (amount > 0) {
            const payment: SalesPaymentRecord = {
              id: `pay_${crypto.randomBytes(6).toString('hex')}`,
              tenantId,
              invoiceId: inv.id,
              amount,
              currency: String(obj.currency || inv.currency || 'USD').toUpperCase(),
              method: 'stripe',
              provider: 'stripe',
              status: 'succeeded',
              externalPaymentId: String(obj.payment_intent || obj.id || eventId),
              reference: eventId,
              verifiedByWebhook: true,
              paidAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
            };
            saveSalesPayment(payment);
            recalcInvoiceTotalsFromPayments(tenantId, inv.id);
            markProcessedWebhookKey(`stripe:${eventId}`);
            safeEmit(
              tenantId,
              'payment.received',
              {
                paymentId: payment.id,
                invoiceId: inv.id,
                invoiceNumber: inv.invoiceNumber,
                contactId: inv.contactId,
                opportunityId: inv.opportunityId,
                amount: payment.amount,
                currency: payment.currency,
                provider: 'stripe',
                verifiedByWebhook: true,
              },
              `stripe_pay:${eventId}`
            );
            if (inv.assignedUserId) {
              addTeamNotification({
                id: `ntf_${crypto.randomBytes(6).toString('hex')}`,
                tenantId,
                userId: inv.assignedUserId,
                type: 'payment_received',
                title: `Payment Received: ${inv.invoiceNumber}`,
                message: `${payment.currency} ${payment.amount.toFixed(2)} verified via Stripe.`,
                entityType: 'invoice',
                entityId: inv.id,
                createdAt: new Date().toISOString(),
              });
            }
            addActivityLog({
              id: `act_${crypto.randomBytes(6).toString('hex')}`,
              tenantId,
              entityType: 'invoice',
              entityId: inv.id,
              actorName: 'Stripe Webhook',
              action: 'payment_received',
              summary: `Verified payment of ${payment.currency} ${payment.amount.toFixed(2)}.`,
              createdAt: new Date().toISOString(),
            });
            publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
          }
        }
      } else if (tenantId && invoiceId && eventType === 'payment_intent.payment_failed') {
        const inv = getSalesInvoice(tenantId, invoiceId);
        if (inv) {
          markProcessedWebhookKey(`stripe:${eventId}`);
          safeEmit(
            tenantId,
            'payment.failed',
            {
              invoiceId: inv.id,
              invoiceNumber: inv.invoiceNumber,
              contactId: inv.contactId,
              reason: String(obj?.last_payment_error?.message || 'Payment failed'),
            },
            `stripe_fail:${eventId}`
          );
        }
      } else {
        markProcessedWebhookKey(`stripe:${eventId}`);
      }

      return res.status(200).json({ received: true });
    }
  );

  // ==================== PRODUCTS & SERVICES CATALOG ====================
  app.get('/api/v1/sales/products', requireAuth, requireRead, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const products = listSalesProducts(tenantId, {
      activeOnly: req.query.activeOnly === 'true',
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
    });
    res.json({ products });
  });

  app.post('/api/v1/sales/products', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 160);
    if (!name) return res.status(400).json({ error: 'Product or service name is required.' });
    const now = new Date().toISOString();
    const tenant = storeGetter().tenants.find((t) => t.id === tenantId);
    const product: SalesProduct = {
      id: `prd_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      name,
      sku: b.sku ? String(b.sku).trim().slice(0, 80) : undefined,
      kind: b.kind === 'service' ? 'service' : 'product',
      description: b.description ? String(b.description).trim().slice(0, 1000) : undefined,
      price: roundMoney(Math.max(0, Number(b.price) || 0)),
      currency: String(b.currency || tenant?.currency || 'USD').trim().toUpperCase().slice(0, 8),
      taxRate: b.taxRate !== undefined ? Math.max(0, Math.min(100, Number(b.taxRate) || 0)) : undefined,
      category: b.category ? String(b.category).trim().slice(0, 80) : undefined,
      imageUrl: b.imageUrl ? String(b.imageUrl).trim().slice(0, 500) : undefined,
      storageFileId: b.storageFileId ? String(b.storageFileId).trim().slice(0, 120) : undefined,
      active: b.active !== false,
      createdAt: now,
      updatedAt: now,
    };

    if (b.syncToKnowledgeBase) {
      const store = storeGetter();
      const docId = `kb_prd_${product.id}`;
      const content = [
        `Product/Service: ${product.name}`,
        product.sku ? `SKU: ${product.sku}` : '',
        `Type: ${product.kind}`,
        `Price: ${product.currency} ${product.price.toFixed(2)}`,
        product.taxRate ? `Tax Rate: ${product.taxRate}%` : '',
        product.category ? `Category: ${product.category}` : '',
        `Status: ${product.active ? 'Active' : 'Inactive'}`,
        product.description ? `Description: ${product.description}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      store.knowledgeDocs.push({
        id: docId,
        tenantId,
        name: `Catalog: ${product.name}`,
        sourceType: 'Manual Text',
        content,
        chunksCount: 1,
        processingStatus: 'indexed',
        active: product.active,
        updatedAt: now,
      });
      product.linkedKnowledgeDocId = docId;
      storeSaver();
    }

    saveSalesProduct(product);
    auditLogger(tenantId, req.auth!.id, 'sales.product.created', 'sales_product', product.id);
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.status(201).json({ product });
  });

  app.patch('/api/v1/sales/products/:id', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const product = getSalesProduct(tenantId, String(req.params.id || ''));
    if (!product) return res.status(404).json({ error: 'Product not found.' });
    const b = req.body || {};
    if (typeof b.name === 'string' && b.name.trim()) product.name = b.name.trim().slice(0, 160);
    if (b.sku !== undefined) product.sku = b.sku ? String(b.sku).trim().slice(0, 80) : undefined;
    if (b.kind === 'product' || b.kind === 'service') product.kind = b.kind;
    if (b.description !== undefined) product.description = b.description ? String(b.description).trim().slice(0, 1000) : undefined;
    if (b.price !== undefined) product.price = roundMoney(Math.max(0, Number(b.price) || 0));
    if (typeof b.currency === 'string' && b.currency.trim()) product.currency = b.currency.trim().toUpperCase().slice(0, 8);
    if (b.taxRate !== undefined) product.taxRate = b.taxRate === '' || b.taxRate === null ? undefined : Math.max(0, Math.min(100, Number(b.taxRate) || 0));
    if (b.category !== undefined) product.category = b.category ? String(b.category).trim().slice(0, 80) : undefined;
    if (b.imageUrl !== undefined) product.imageUrl = b.imageUrl ? String(b.imageUrl).trim().slice(0, 500) : undefined;
    if (b.storageFileId !== undefined) product.storageFileId = b.storageFileId ? String(b.storageFileId).trim().slice(0, 120) : undefined;
    if (typeof b.active === 'boolean') product.active = b.active;
    product.updatedAt = new Date().toISOString();

    if (b.syncToKnowledgeBase || product.linkedKnowledgeDocId) {
      const store = storeGetter();
      const content = [
        `Product/Service: ${product.name}`,
        product.sku ? `SKU: ${product.sku}` : '',
        `Type: ${product.kind}`,
        `Price: ${product.currency} ${product.price.toFixed(2)}`,
        product.taxRate ? `Tax Rate: ${product.taxRate}%` : '',
        product.category ? `Category: ${product.category}` : '',
        `Status: ${product.active ? 'Active' : 'Inactive'}`,
        product.description ? `Description: ${product.description}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      const existingDoc = product.linkedKnowledgeDocId
        ? store.knowledgeDocs.find((d) => d.tenantId === tenantId && d.id === product.linkedKnowledgeDocId)
        : undefined;
      if (existingDoc) {
        existingDoc.name = `Catalog: ${product.name}`;
        existingDoc.content = content;
        existingDoc.active = product.active;
        existingDoc.updatedAt = product.updatedAt;
        storeSaver();
      } else if (b.syncToKnowledgeBase) {
        const docId = `kb_prd_${product.id}`;
        store.knowledgeDocs.push({
          id: docId,
          tenantId,
          name: `Catalog: ${product.name}`,
          sourceType: 'Manual Text',
          content,
          chunksCount: 1,
          processingStatus: 'indexed',
          active: product.active,
          updatedAt: product.updatedAt,
        });
        product.linkedKnowledgeDocId = docId;
        storeSaver();
      }
    }

    saveSalesProduct(product);
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.json({ product });
  });

  app.delete('/api/v1/sales/products/:id', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    if (!deleteSalesProduct(tenantId, String(req.params.id || ''))) {
      return res.status(404).json({ error: 'Product not found.' });
    }
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.json({ deleted: true });
  });

  // ==================== QUOTES ====================
  app.get('/api/v1/sales/quotes', requireAuth, requireRead, (req, res) => {
    const quotes = listSalesQuotes(req.auth!.tenantId, {
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      opportunityId: typeof req.query.opportunityId === 'string' ? req.query.opportunityId : undefined,
      contactId: typeof req.query.contactId === 'string' ? req.query.contactId : undefined,
    });
    res.json({ quotes });
  });

  app.post('/api/v1/sales/quotes', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const b = req.body || {};
    const title = String(b.title || 'Price Quote').trim().slice(0, 180);
    const contactName = String(b.contactName || '').trim().slice(0, 160);
    if (!contactName) return res.status(400).json({ error: 'Customer name is required.' });
    const totals = computeLineTotals(Array.isArray(b.items) ? b.items : [], Number(b.discountAmount) || 0);
    if (totals.items.length === 0) return res.status(400).json({ error: 'Add at least one line item.' });
    const tenant = storeGetter().tenants.find((t) => t.id === tenantId);
    const now = new Date().toISOString();
    const quote: SalesQuote = {
      id: `qt_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      quoteNumber: nextQuoteNumber(tenantId),
      contactId: b.contactId ? String(b.contactId) : undefined,
      contactName,
      contactEmail: b.contactEmail ? String(b.contactEmail).trim().slice(0, 180) : undefined,
      contactPhone: b.contactPhone ? String(b.contactPhone).trim().slice(0, 60) : undefined,
      opportunityId: b.opportunityId ? String(b.opportunityId) : undefined,
      assignedUserId: b.assignedUserId ? String(b.assignedUserId) : req.auth!.id,
      title,
      currency: String(b.currency || tenant?.currency || 'USD').trim().toUpperCase().slice(0, 8),
      items: totals.items,
      subtotal: totals.subtotal,
      discountAmount: totals.discountAmount,
      taxAmount: totals.taxAmount,
      total: totals.total,
      notes: b.notes ? String(b.notes).trim().slice(0, 2000) : undefined,
      validUntil: b.validUntil ? String(b.validUntil) : undefined,
      status: 'draft',
      createdByUserId: req.auth!.id,
      createdAt: now,
      updatedAt: now,
    };
    saveSalesQuote(quote);
    safeEmit(tenantId, 'quote.created', {
      quoteId: quote.id,
      quoteNumber: quote.quoteNumber,
      contactId: quote.contactId,
      opportunityId: quote.opportunityId,
      total: quote.total,
      currency: quote.currency,
    }, `quote_created:${quote.id}`);
    auditLogger(tenantId, req.auth!.id, 'sales.quote.created', 'sales_quote', quote.id);
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.status(201).json({ quote });
  });

  app.patch('/api/v1/sales/quotes/:id', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const quote = getSalesQuote(tenantId, String(req.params.id || ''));
    if (!quote) return res.status(404).json({ error: 'Quote not found.' });
    const b = req.body || {};
    const prevStatus = quote.status;
    if (typeof b.title === 'string' && b.title.trim()) quote.title = b.title.trim().slice(0, 180);
    if (typeof b.contactName === 'string' && b.contactName.trim()) quote.contactName = b.contactName.trim().slice(0, 160);
    if (b.contactEmail !== undefined) quote.contactEmail = b.contactEmail ? String(b.contactEmail).trim().slice(0, 180) : undefined;
    if (b.contactPhone !== undefined) quote.contactPhone = b.contactPhone ? String(b.contactPhone).trim().slice(0, 60) : undefined;
    if (b.notes !== undefined) quote.notes = b.notes ? String(b.notes).trim().slice(0, 2000) : undefined;
    if (b.validUntil !== undefined) quote.validUntil = b.validUntil ? String(b.validUntil) : undefined;
    if (Array.isArray(b.items)) {
      const totals = computeLineTotals(b.items, b.discountAmount !== undefined ? Number(b.discountAmount) : quote.discountAmount);
      if (totals.items.length > 0) {
        quote.items = totals.items;
        quote.subtotal = totals.subtotal;
        quote.discountAmount = totals.discountAmount;
        quote.taxAmount = totals.taxAmount;
        quote.total = totals.total;
      }
    }
    if (['draft', 'sent', 'accepted', 'rejected', 'expired'].includes(b.status) && quote.status !== 'converted') {
      quote.status = b.status;
      if (b.status === 'sent' && !quote.sentAt) quote.sentAt = new Date().toISOString();
      if (b.status === 'accepted' && !quote.acceptedAt) quote.acceptedAt = new Date().toISOString();
    }
    quote.updatedAt = new Date().toISOString();
    saveSalesQuote(quote);

    if (prevStatus !== 'accepted' && quote.status === 'accepted') {
      safeEmit(tenantId, 'quote.accepted', {
        quoteId: quote.id,
        quoteNumber: quote.quoteNumber,
        contactId: quote.contactId,
        opportunityId: quote.opportunityId,
        total: quote.total,
        currency: quote.currency,
      }, `quote_accepted:${quote.id}`);
    }
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.json({ quote });
  });

  app.post('/api/v1/sales/quotes/:id/duplicate', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const orig = getSalesQuote(tenantId, String(req.params.id || ''));
    if (!orig) return res.status(404).json({ error: 'Quote not found.' });
    const now = new Date().toISOString();
    const copy: SalesQuote = {
      ...structuredClone(orig),
      id: `qt_${crypto.randomBytes(6).toString('hex')}`,
      quoteNumber: nextQuoteNumber(tenantId),
      status: 'draft',
      convertedInvoiceId: undefined,
      sentAt: undefined,
      acceptedAt: undefined,
      createdByUserId: req.auth!.id,
      createdAt: now,
      updatedAt: now,
    };
    saveSalesQuote(copy);
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.status(201).json({ quote: copy });
  });

  app.post('/api/v1/sales/quotes/:id/convert-to-invoice', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const quote = getSalesQuote(tenantId, String(req.params.id || ''));
    if (!quote) return res.status(404).json({ error: 'Quote not found.' });
    // Strict idempotency: never create duplicate invoice for same quote
    const existing = findInvoiceByQuoteId(tenantId, quote.id);
    if (existing) {
      return res.status(200).json({ invoice: existing, quote, alreadyConverted: true });
    }
    const now = new Date().toISOString();
    const dueDate = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const invoice: SalesInvoice = {
      id: `inv_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      invoiceNumber: nextInvoiceNumber(tenantId),
      quoteId: quote.id,
      contactId: quote.contactId,
      contactName: quote.contactName,
      contactEmail: quote.contactEmail,
      contactPhone: quote.contactPhone,
      opportunityId: quote.opportunityId,
      assignedUserId: quote.assignedUserId,
      title: quote.title,
      currency: quote.currency,
      items: structuredClone(quote.items),
      subtotal: quote.subtotal,
      discountAmount: quote.discountAmount,
      taxAmount: quote.taxAmount,
      total: quote.total,
      amountPaid: 0,
      amountDue: quote.total,
      notes: quote.notes,
      dueDate,
      status: 'draft',
      createdByUserId: req.auth!.id,
      createdAt: now,
      updatedAt: now,
    };
    saveSalesInvoice(invoice);
    quote.status = 'converted';
    quote.convertedInvoiceId = invoice.id;
    quote.updatedAt = now;
    saveSalesQuote(quote);

    safeEmit(tenantId, 'invoice.created', {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      quoteId: quote.id,
      contactId: invoice.contactId,
      opportunityId: invoice.opportunityId,
      total: invoice.total,
      currency: invoice.currency,
    }, `invoice_created:${invoice.id}`);
    auditLogger(tenantId, req.auth!.id, 'sales.quote.converted', 'sales_invoice', invoice.id);
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.status(201).json({ invoice, quote });
  });

  app.get('/api/v1/sales/quotes/:id/print', requireAuth, requireRead, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const quote = getSalesQuote(tenantId, String(req.params.id || ''));
    if (!quote) return res.status(404).send('Quote not found.');
    const tenant = storeGetter().tenants.find((t) => t.id === tenantId);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'self' 'unsafe-inline';");
    res.send(
      renderDocumentHtml({
        kind: 'Quote',
        number: quote.quoteNumber,
        title: quote.title,
        status: quote.status,
        companyName: tenant?.name || 'MARKA CRM',
        contactName: quote.contactName,
        contactEmail: quote.contactEmail,
        contactPhone: quote.contactPhone,
        dateLabel: 'Valid Until',
        dateValue: quote.validUntil,
        currency: quote.currency,
        items: quote.items,
        subtotal: quote.subtotal,
        discountAmount: quote.discountAmount,
        taxAmount: quote.taxAmount,
        total: quote.total,
        notes: quote.notes,
      })
    );
  });

  app.delete('/api/v1/sales/quotes/:id', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    if (!deleteSalesQuote(tenantId, String(req.params.id || ''))) {
      return res.status(404).json({ error: 'Quote not found.' });
    }
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.json({ deleted: true });
  });

  // ==================== INVOICES & PAYMENTS ====================
  app.get('/api/v1/sales/invoices', requireAuth, requireRead, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const invoices = listSalesInvoices(tenantId, {
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      opportunityId: typeof req.query.opportunityId === 'string' ? req.query.opportunityId : undefined,
      contactId: typeof req.query.contactId === 'string' ? req.query.contactId : undefined,
    });
    const payments = listSalesPayments(tenantId);
    res.json({ invoices, payments, stripeConfigured: isStripeConfigured() });
  });

  app.post('/api/v1/sales/invoices', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const b = req.body || {};
    const title = String(b.title || 'Invoice').trim().slice(0, 180);
    const contactName = String(b.contactName || '').trim().slice(0, 160);
    if (!contactName) return res.status(400).json({ error: 'Customer name is required.' });
    const totals = computeLineTotals(Array.isArray(b.items) ? b.items : [], Number(b.discountAmount) || 0);
    if (totals.items.length === 0) return res.status(400).json({ error: 'Add at least one line item.' });
    const tenant = storeGetter().tenants.find((t) => t.id === tenantId);
    const now = new Date().toISOString();
    const invoice: SalesInvoice = {
      id: `inv_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      invoiceNumber: nextInvoiceNumber(tenantId),
      contactId: b.contactId ? String(b.contactId) : undefined,
      contactName,
      contactEmail: b.contactEmail ? String(b.contactEmail).trim().slice(0, 180) : undefined,
      contactPhone: b.contactPhone ? String(b.contactPhone).trim().slice(0, 60) : undefined,
      opportunityId: b.opportunityId ? String(b.opportunityId) : undefined,
      assignedUserId: b.assignedUserId ? String(b.assignedUserId) : req.auth!.id,
      title,
      currency: String(b.currency || tenant?.currency || 'USD').trim().toUpperCase().slice(0, 8),
      items: totals.items,
      subtotal: totals.subtotal,
      discountAmount: totals.discountAmount,
      taxAmount: totals.taxAmount,
      total: totals.total,
      amountPaid: 0,
      amountDue: totals.total,
      notes: b.notes ? String(b.notes).trim().slice(0, 2000) : undefined,
      dueDate: b.dueDate ? String(b.dueDate) : new Date(Date.now() + 7 * 86_400_000).toISOString(),
      status: b.status === 'sent' ? 'sent' : 'draft',
      sentAt: b.status === 'sent' ? now : undefined,
      createdByUserId: req.auth!.id,
      createdAt: now,
      updatedAt: now,
    };
    saveSalesInvoice(invoice);
    safeEmit(tenantId, 'invoice.created', {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      contactId: invoice.contactId,
      opportunityId: invoice.opportunityId,
      total: invoice.total,
      currency: invoice.currency,
    }, `invoice_created:${invoice.id}`);
    auditLogger(tenantId, req.auth!.id, 'sales.invoice.created', 'sales_invoice', invoice.id);
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.status(201).json({ invoice });
  });

  app.patch('/api/v1/sales/invoices/:id', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const inv = getSalesInvoice(tenantId, String(req.params.id || ''));
    if (!inv) return res.status(404).json({ error: 'Invoice not found.' });
    const b = req.body || {};
    if (typeof b.title === 'string' && b.title.trim()) inv.title = b.title.trim().slice(0, 180);
    if (b.notes !== undefined) inv.notes = b.notes ? String(b.notes).trim().slice(0, 2000) : undefined;
    if (b.dueDate !== undefined) inv.dueDate = b.dueDate ? String(b.dueDate) : undefined;
    if (b.status === 'sent' && inv.status === 'draft') {
      inv.status = 'sent';
      inv.sentAt = new Date().toISOString();
    } else if (b.status === 'void' && hasPermission(req.auth, 'settings:manage')) {
      inv.status = 'void';
    }
    inv.updatedAt = new Date().toISOString();
    saveSalesInvoice(inv);
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.json({ invoice: inv });
  });

  app.post('/api/v1/sales/invoices/:id/payments', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const inv = getSalesInvoice(tenantId, String(req.params.id || ''));
    if (!inv) return res.status(404).json({ error: 'Invoice not found.' });
    if (inv.status === 'void') return res.status(400).json({ error: 'Cannot record payment on a void invoice.' });
    const b = req.body || {};
    const amount = roundMoney(Number(b.amount) || 0);
    if (amount <= 0) return res.status(400).json({ error: 'Payment amount must be greater than 0.' });
    const allowedMethods: SalesPaymentMethod[] = ['manual_cash', 'manual_bank', 'manual_card', 'other'];
    const method: SalesPaymentMethod = allowedMethods.includes(b.method) ? b.method : 'manual_bank';
    const now = new Date().toISOString();
    const payment: SalesPaymentRecord = {
      id: `pay_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      invoiceId: inv.id,
      amount,
      currency: inv.currency,
      method,
      provider: 'manual',
      status: 'succeeded',
      reference: b.reference ? String(b.reference).trim().slice(0, 120) : undefined,
      notes: b.notes ? String(b.notes).trim().slice(0, 500) : undefined,
      verifiedByWebhook: false,
      recordedByUserId: req.auth!.id,
      paidAt: b.paidAt ? String(b.paidAt) : now,
      createdAt: now,
    };
    saveSalesPayment(payment);
    const updatedInv = recalcInvoiceTotalsFromPayments(tenantId, inv.id)!;
    safeEmit(tenantId, 'payment.received', {
      paymentId: payment.id,
      invoiceId: inv.id,
      invoiceNumber: inv.invoiceNumber,
      contactId: inv.contactId,
      opportunityId: inv.opportunityId,
      amount: payment.amount,
      currency: payment.currency,
      provider: 'manual',
      method,
    }, `manual_pay:${payment.id}`);
    auditLogger(tenantId, req.auth!.id, 'sales.payment.recorded', 'sales_invoice', inv.id);
    addActivityLog({
      id: `act_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      entityType: 'invoice',
      entityId: inv.id,
      actorUserId: req.auth!.id,
      actorName: req.auth!.name || req.auth!.id,
      action: 'payment_recorded',
      summary: `Recorded manual payment (${method}) of ${payment.currency} ${payment.amount.toFixed(2)}.`,
      createdAt: now,
    });
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.status(201).json({ payment, invoice: updatedInv });
  });

  app.post('/api/v1/sales/invoices/:id/payment-link', requireAuth, requireWrite, async (req, res) => {
    const tenantId = req.auth!.tenantId;
    const inv = getSalesInvoice(tenantId, String(req.params.id || ''));
    if (!inv) return res.status(404).json({ error: 'Invoice not found.' });
    if (inv.status === 'paid' || inv.status === 'void') {
      return res.status(400).json({ error: 'Invoice cannot generate a payment link in its current status.' });
    }
    const baseUrl = getBaseUrl(req);
    const result = await createStripeCheckoutSession({
      invoice: inv,
      successUrl: `${baseUrl}/?payment=pending_verification&invoice=${encodeURIComponent(inv.invoiceNumber)}`,
      cancelUrl: `${baseUrl}/?payment=cancelled&invoice=${encodeURIComponent(inv.invoiceNumber)}`,
    });
    if (!result.ok || !result.url) {
      return res.status(400).json({ error: result.error || 'Failed to create payment link.' });
    }
    inv.paymentLinkUrl = result.url;
    inv.paymentProvider = 'stripe';
    inv.paymentSessionId = result.sessionId;
    if (inv.status === 'draft') {
      inv.status = 'sent';
      inv.sentAt = new Date().toISOString();
    }
    inv.updatedAt = new Date().toISOString();
    saveSalesInvoice(inv);
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.json({ paymentLinkUrl: result.url, invoice: inv });
  });

  app.get('/api/v1/sales/invoices/:id/print', requireAuth, requireRead, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const inv = getSalesInvoice(tenantId, String(req.params.id || ''));
    if (!inv) return res.status(404).send('Invoice not found.');
    const tenant = storeGetter().tenants.find((t) => t.id === tenantId);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'self' 'unsafe-inline';");
    res.send(
      renderDocumentHtml({
        kind: 'Invoice',
        number: inv.invoiceNumber,
        title: inv.title,
        status: inv.status,
        companyName: tenant?.name || 'MARKA CRM',
        contactName: inv.contactName,
        contactEmail: inv.contactEmail,
        contactPhone: inv.contactPhone,
        dateLabel: 'Due Date',
        dateValue: inv.dueDate,
        currency: inv.currency,
        items: inv.items,
        subtotal: inv.subtotal,
        discountAmount: inv.discountAmount,
        taxAmount: inv.taxAmount,
        total: inv.total,
        amountPaid: inv.amountPaid,
        amountDue: inv.amountDue,
        notes: inv.notes,
        paymentLinkUrl: inv.paymentLinkUrl,
      })
    );
  });

  app.delete('/api/v1/sales/invoices/:id', requireAuth, requireWrite, (req, res) => {
    const tenantId = req.auth!.tenantId;
    if (!deleteSalesInvoice(tenantId, String(req.params.id || ''))) {
      return res.status(404).json({ error: 'Invoice not found.' });
    }
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'sales' } });
    res.json({ deleted: true });
  });

  // ==================== REVENUE DASHBOARD ====================
  app.get('/api/v1/sales/revenue', requireAuth, requireAnalytics, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const tenant = store.tenants.find((t) => t.id === tenantId);
    const currency = tenant?.currency || 'USD';
    const opps = store.opportunities.filter((o) => o.tenantId === tenantId);
    const contacts = store.contacts.filter((c) => c.tenantId === tenantId);
    const users = store.users.filter((u) => u.tenantId === tenantId);
    const invoices = listSalesInvoices(tenantId).filter((i) => i.status !== 'void');
    const payments = listSalesPayments(tenantId).filter((p) => p.status === 'succeeded');

    const wonOpps = opps.filter((o) => o.status === 'won');
    const lostOpps = opps.filter((o) => o.status === 'lost');
    const openOpps = opps.filter((o) => o.status === 'open');
    const wonValue = roundMoney(wonOpps.reduce((s, o) => s + Number(o.value || 0), 0));
    const openPipelineValue = roundMoney(openOpps.reduce((s, o) => s + Number(o.value || 0), 0));
    const collectedRevenue = roundMoney(payments.reduce((s, p) => s + Number(p.amount || 0), 0));
    const totalInvoiced = roundMoney(invoices.reduce((s, i) => s + Number(i.total || 0), 0));
    const outstanding = invoices.filter((i) => i.amountDue > 0);
    const outstandingInvoicesAmount = roundMoney(outstanding.reduce((s, i) => s + Number(i.amountDue || 0), 0));
    const overdueInvoicesCount = invoices.filter((i) => i.status === 'overdue').length;

    const closedCount = wonOpps.length + lostOpps.length;
    const conversionRate = closedCount > 0 ? Math.round((wonOpps.length / closedCount) * 1000) / 10 : 0;
    const averageDealValue = wonOpps.length > 0 ? roundMoney(wonValue / wonOpps.length) : 0;

    // 14-day revenue series
    const days: string[] = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86_400_000);
      days.push(d.toISOString().slice(0, 10));
    }
    const dayMap = new Map(days.map((date) => [date, { date, collected: 0, invoiced: 0, wonDeals: 0 }]));
    for (const p of payments) {
      const key = (p.paidAt || p.createdAt).slice(0, 10);
      const bucket = dayMap.get(key);
      if (bucket) bucket.collected = roundMoney(bucket.collected + p.amount);
    }
    for (const i of invoices) {
      const key = i.createdAt.slice(0, 10);
      const bucket = dayMap.get(key);
      if (bucket) bucket.invoiced = roundMoney(bucket.invoiced + i.total);
    }
    for (const o of wonOpps) {
      const key = o.updatedAt.slice(0, 10);
      const bucket = dayMap.get(key);
      if (bucket) bucket.wonDeals = roundMoney(bucket.wonDeals + o.value);
    }

    // Revenue by source
    const sourceMap = new Map<string, { source: string; revenue: number; count: number }>();
    for (const o of wonOpps) {
      const contact = contacts.find((c) => c.id === o.contactId);
      const src = (contact?.source || 'Direct').trim() || 'Direct';
      const entry = sourceMap.get(src) || { source: src, revenue: 0, count: 0 };
      entry.revenue = roundMoney(entry.revenue + Number(o.value || 0));
      entry.count += 1;
      sourceMap.set(src, entry);
    }

    // Revenue by team member
    const memberMap = new Map<string, { userId: string; name: string; wonRevenue: number; wonCount: number; collected: number }>();
    for (const u of users) {
      memberMap.set(u.id, { userId: u.id, name: u.name, wonRevenue: 0, wonCount: 0, collected: 0 });
    }
    for (const o of wonOpps) {
      const uid = o.assignedUserId || 'unassigned';
      const entry = memberMap.get(uid) || { userId: uid, name: 'Unassigned', wonRevenue: 0, wonCount: 0, collected: 0 };
      entry.wonRevenue = roundMoney(entry.wonRevenue + Number(o.value || 0));
      entry.wonCount += 1;
      memberMap.set(uid, entry);
    }
    for (const inv of invoices) {
      if (!inv.amountPaid) continue;
      const uid = inv.assignedUserId || 'unassigned';
      const entry = memberMap.get(uid) || { userId: uid, name: 'Unassigned', wonRevenue: 0, wonCount: 0, collected: 0 };
      entry.collected = roundMoney(entry.collected + inv.amountPaid);
      memberMap.set(uid, entry);
    }

    const overview: SalesRevenueOverview = {
      currency,
      totalSales: Math.max(wonValue, totalInvoiced),
      collectedRevenue,
      expectedRevenue: roundMoney(openPipelineValue + outstandingInvoicesAmount),
      outstandingInvoicesAmount,
      outstandingInvoicesCount: outstanding.length,
      overdueInvoicesCount,
      openPipelineValue,
      wonOpportunitiesCount: wonOpps.length,
      lostOpportunitiesCount: lostOpps.length,
      conversionRate,
      averageDealValue,
      revenueOverTime: days.map((d) => dayMap.get(d)!),
      revenueBySource: Array.from(sourceMap.values()).sort((a, b) => b.revenue - a.revenue),
      revenueByMember: Array.from(memberMap.values())
        .filter((m) => m.wonRevenue > 0 || m.collected > 0 || m.userId !== 'unassigned')
        .sort((a, b) => b.wonRevenue + b.collected - (a.wonRevenue + a.collected)),
      stripeConfigured: isStripeConfigured(),
    };
    res.json({ overview });
  });
}
