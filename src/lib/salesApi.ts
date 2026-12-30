import { getAuthToken } from './api.ts';
import type {
  SalesInvoice,
  SalesPaymentMethod,
  SalesPaymentRecord,
  SalesProduct,
  SalesQuote,
  SalesRevenueOverview,
} from '../types.ts';

async function salesRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'Marka-SPA',
    ...((options.headers as Record<string, string> | undefined) || {}),
  };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`/api/v1/sales${path}`, { ...options, credentials: 'same-origin', headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.error || `Request failed (${res.status})`));
  }
  return data as T;
}

export const salesApi = {
  // Products
  listProducts: (params?: { activeOnly?: boolean; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.activeOnly) qs.set('activeOnly', 'true');
    if (params?.search) qs.set('search', params.search);
    return salesRequest<{ products: SalesProduct[] }>(`/products${qs.toString() ? `?${qs}` : ''}`);
  },
  createProduct: (body: Partial<SalesProduct> & { syncToKnowledgeBase?: boolean }) =>
    salesRequest<{ product: SalesProduct }>('/products', { method: 'POST', body: JSON.stringify(body) }),
  updateProduct: (id: string, body: Partial<SalesProduct> & { syncToKnowledgeBase?: boolean }) =>
    salesRequest<{ product: SalesProduct }>(`/products/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteProduct: (id: string) =>
    salesRequest<{ deleted: boolean }>(`/products/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Quotes
  listQuotes: (params?: { status?: string; opportunityId?: string; contactId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.opportunityId) qs.set('opportunityId', params.opportunityId);
    if (params?.contactId) qs.set('contactId', params.contactId);
    return salesRequest<{ quotes: SalesQuote[] }>(`/quotes${qs.toString() ? `?${qs}` : ''}`);
  },
  createQuote: (body: Partial<SalesQuote>) =>
    salesRequest<{ quote: SalesQuote }>('/quotes', { method: 'POST', body: JSON.stringify(body) }),
  updateQuote: (id: string, body: Partial<SalesQuote>) =>
    salesRequest<{ quote: SalesQuote }>(`/quotes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  duplicateQuote: (id: string) =>
    salesRequest<{ quote: SalesQuote }>(`/quotes/${encodeURIComponent(id)}/duplicate`, { method: 'POST' }),
  convertQuoteToInvoice: (id: string) =>
    salesRequest<{ invoice: SalesInvoice; quote: SalesQuote; alreadyConverted?: boolean }>(
      `/quotes/${encodeURIComponent(id)}/convert-to-invoice`,
      { method: 'POST' }
    ),
  deleteQuote: (id: string) =>
    salesRequest<{ deleted: boolean }>(`/quotes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  quotePrintUrl: (id: string) => `/api/v1/sales/quotes/${encodeURIComponent(id)}/print`,

  // Invoices
  listInvoices: (params?: { status?: string; opportunityId?: string; contactId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.opportunityId) qs.set('opportunityId', params.opportunityId);
    if (params?.contactId) qs.set('contactId', params.contactId);
    return salesRequest<{ invoices: SalesInvoice[]; payments: SalesPaymentRecord[]; stripeConfigured: boolean }>(
      `/invoices${qs.toString() ? `?${qs}` : ''}`
    );
  },
  createInvoice: (body: Partial<SalesInvoice>) =>
    salesRequest<{ invoice: SalesInvoice }>('/invoices', { method: 'POST', body: JSON.stringify(body) }),
  updateInvoice: (id: string, body: Partial<SalesInvoice>) =>
    salesRequest<{ invoice: SalesInvoice }>(`/invoices/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  recordPayment: (
    invoiceId: string,
    body: { amount: number; method: SalesPaymentMethod; reference?: string; notes?: string }
  ) =>
    salesRequest<{ payment: SalesPaymentRecord; invoice: SalesInvoice }>(
      `/invoices/${encodeURIComponent(invoiceId)}/payments`,
      { method: 'POST', body: JSON.stringify(body) }
    ),
  createPaymentLink: (invoiceId: string) =>
    salesRequest<{ paymentLinkUrl: string; invoice: SalesInvoice }>(
      `/invoices/${encodeURIComponent(invoiceId)}/payment-link`,
      { method: 'POST' }
    ),
  deleteInvoice: (id: string) =>
    salesRequest<{ deleted: boolean }>(`/invoices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  invoicePrintUrl: (id: string) => `/api/v1/sales/invoices/${encodeURIComponent(id)}/print`,

  // Revenue
  getRevenueOverview: () => salesRequest<{ overview: SalesRevenueOverview }>('/revenue'),
};
