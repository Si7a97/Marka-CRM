import crypto from 'node:crypto';
import type { SalesInvoice } from '../../src/types.ts';

/**
 * Provider-independent payment service.
 * - Supports verified manual payments (cash, bank transfer, card terminal).
 * - Supports real Stripe Checkout Sessions when STRIPE_SECRET_KEY is configured.
 * - NEVER marks an invoice paid from browser redirects; only verified webhooks
 *   (HMAC-SHA256 timing-safe verification) or explicit authorized manual records confirm payment.
 */

export function isStripeConfigured(): boolean {
  return Boolean((process.env.STRIPE_SECRET_KEY || '').trim());
}

export function isStripeWebhookConfigured(): boolean {
  return Boolean((process.env.STRIPE_WEBHOOK_SECRET || '').trim());
}

export function verifyStripeWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secretOverride?: string
): { ok: boolean; reason?: string } {
  const secret = (secretOverride ?? process.env.STRIPE_WEBHOOK_SECRET ?? '').trim();
  if (!secret) {
    return { ok: false, reason: 'STRIPE_WEBHOOK_SECRET is not configured.' };
  }
  if (!signatureHeader || typeof signatureHeader !== 'string') {
    return { ok: false, reason: 'Missing Stripe-Signature header.' };
  }
  const parts = signatureHeader.split(',').map((s) => s.trim());
  let timestamp = '';
  const signatures: string[] = [];
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx);
    const val = part.slice(idx + 1);
    if (key === 't') timestamp = val;
    if (key === 'v1') signatures.push(val);
  }
  if (!timestamp || signatures.length === 0) {
    return { ok: false, reason: 'Malformed Stripe-Signature header.' };
  }
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || Math.abs(Math.floor(Date.now() / 1000) - tsNum) > 300) {
    return { ok: false, reason: 'Stripe webhook timestamp is outside tolerance window.' };
  }
  const payload = `${timestamp}.${rawBody.toString('utf8')}`;
  const expectedHex = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  for (const sig of signatures) {
    try {
      const candidate = Buffer.from(sig, 'hex');
      if (candidate.length === expectedBuf.length && crypto.timingSafeEqual(candidate, expectedBuf)) {
        return { ok: true };
      }
    } catch {
      // continue checking remaining v1 signatures
    }
  }
  return { ok: false, reason: 'Invalid Stripe webhook signature.' };
}

export interface CheckoutLinkResult {
  ok: boolean;
  provider: 'stripe';
  url?: string;
  sessionId?: string;
  error?: string;
}

export async function createStripeCheckoutSession(params: {
  invoice: SalesInvoice;
  successUrl: string;
  cancelUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<CheckoutLinkResult> {
  const secretKey = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!secretKey) {
    return {
      ok: false,
      provider: 'stripe',
      error: 'Stripe is not configured on this server (missing STRIPE_SECRET_KEY). You can still record verified manual payments.',
    };
  }
  const amountCents = Math.round(Math.max(0, Number(params.invoice.amountDue || params.invoice.total)) * 100);
  if (amountCents < 50) {
    return {
      ok: false,
      provider: 'stripe',
      error: 'Invoice amount due must be at least 0.50 in currency units to create a payment link.',
    };
  }
  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('success_url', params.successUrl);
  form.set('cancel_url', params.cancelUrl);
  form.set('client_reference_id', params.invoice.id);
  form.set('metadata[tenantId]', params.invoice.tenantId);
  form.set('metadata[invoiceId]', params.invoice.id);
  form.set('metadata[invoiceNumber]', params.invoice.invoiceNumber);
  if (params.invoice.contactEmail) {
    form.set('customer_email', params.invoice.contactEmail);
  }
  form.set('line_items[0][quantity]', '1');
  form.set('line_items[0][price_data][currency]', (params.invoice.currency || 'USD').toLowerCase());
  form.set('line_items[0][price_data][unit_amount]', String(amountCents));
  form.set('line_items[0][price_data][product_data][name]', `${params.invoice.invoiceNumber} — ${params.invoice.title}`.slice(0, 120));

  const fetchFn = params.fetchImpl || fetch;
  try {
    const resp = await fetchFn('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
    const data = (await resp.json()) as { id?: string; url?: string; error?: { message?: string } };
    if (!resp.ok || !data?.url || !data?.id) {
      return {
        ok: false,
        provider: 'stripe',
        error: data?.error?.message || `Stripe returned HTTP ${resp.status}.`,
      };
    }
    return {
      ok: true,
      provider: 'stripe',
      url: data.url,
      sessionId: data.id,
    };
  } catch (err) {
    return {
      ok: false,
      provider: 'stripe',
      error: err instanceof Error ? err.message : 'Unable to reach Stripe API.',
    };
  }
}
