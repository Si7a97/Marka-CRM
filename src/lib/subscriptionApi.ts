import type {
  DowngradeCompatibilityReport,
  SubscriptionAuditLogEntry,
  SubscriptionEntitlementSnapshot,
  SubscriptionPlanConfig,
  SubscriptionPlanId,
  SubscriptionStatus,
} from '../types.ts';
import { getAuthToken } from './api.ts';

async function subRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'Marka-SPA',
    ...((options.headers as Record<string, string> | undefined) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`/api/v1${path}`, {
    ...options,
    credentials: 'same-origin',
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const subscriptionApi = {
  // Customer read-only endpoint
  getCurrentSubscription: () =>
    subRequest<{
      snapshot: SubscriptionEntitlementSnapshot;
      plans: SubscriptionPlanConfig[];
      readOnly: boolean;
    }>('/subscriptions/current'),

  // Platform Admin endpoints (owner / owner_admin only)
  getAdminOverview: () =>
    subRequest<{
      plans: SubscriptionPlanConfig[];
      workspaces: SubscriptionEntitlementSnapshot[];
      auditLogs: SubscriptionAuditLogEntry[];
    }>('/admin/subscriptions/overview'),

  getTenantDetails: (tenantId: string) =>
    subRequest<{
      snapshot: SubscriptionEntitlementSnapshot;
      auditLogs: SubscriptionAuditLogEntry[];
    }>(`/admin/subscriptions/tenants/${encodeURIComponent(tenantId)}`),

  checkDowngradeCompatibility: (tenantId: string, planId: SubscriptionPlanId) =>
    subRequest<{ compatibility: DowngradeCompatibilityReport }>(
      `/admin/subscriptions/tenants/${encodeURIComponent(tenantId)}/downgrade-check`,
      {
        method: 'POST',
        body: JSON.stringify({ planId }),
      }
    ),

  assignTenantSubscription: (
    tenantId: string,
    body: {
      planId: SubscriptionPlanId;
      startDate: string;
      expirationDate: string;
      status?: SubscriptionStatus;
      note?: string;
      confirmed: true;
    }
  ) =>
    subRequest<{
      snapshot: SubscriptionEntitlementSnapshot;
      compatibility: DowngradeCompatibilityReport;
      auditEntry: SubscriptionAuditLogEntry;
    }>(`/admin/subscriptions/tenants/${encodeURIComponent(tenantId)}/assign`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateSubscriptionDates: (
    tenantId: string,
    body: { startDate: string; expirationDate: string; note?: string; confirmed: true }
  ) =>
    subRequest<{
      snapshot: SubscriptionEntitlementSnapshot;
      compatibility: DowngradeCompatibilityReport;
      auditEntry: SubscriptionAuditLogEntry;
    }>(`/admin/subscriptions/tenants/${encodeURIComponent(tenantId)}/dates`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  extendTenantSubscription: (
    tenantId: string,
    body: { newExpirationDate?: string; extendDays?: number; note?: string; confirmed: true }
  ) =>
    subRequest<{
      snapshot: SubscriptionEntitlementSnapshot;
      auditEntry: SubscriptionAuditLogEntry;
    }>(`/admin/subscriptions/tenants/${encodeURIComponent(tenantId)}/extend`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  suspendTenantSubscription: (tenantId: string, body: { note?: string; confirmed: true }) =>
    subRequest<{
      snapshot: SubscriptionEntitlementSnapshot;
      auditEntry: SubscriptionAuditLogEntry;
    }>(`/admin/subscriptions/tenants/${encodeURIComponent(tenantId)}/suspend`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  reactivateTenantSubscription: (
    tenantId: string,
    body: { expirationDate?: string; note?: string; confirmed: true }
  ) =>
    subRequest<{
      snapshot: SubscriptionEntitlementSnapshot;
      auditEntry: SubscriptionAuditLogEntry;
    }>(`/admin/subscriptions/tenants/${encodeURIComponent(tenantId)}/reactivate`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateNote: (tenantId: string, note: string) =>
    subRequest<{
      snapshot: SubscriptionEntitlementSnapshot;
      auditEntry: SubscriptionAuditLogEntry;
    }>(`/admin/subscriptions/tenants/${encodeURIComponent(tenantId)}/note`, {
      method: 'PATCH',
      body: JSON.stringify({ note }),
    }),

  updatePlanPricing: (
    planId: SubscriptionPlanId,
    body: { usdPriceMonthly?: number; egpPriceMonthly?: number; note?: string; confirmed: true }
  ) =>
    subRequest<{ plan: SubscriptionPlanConfig; plans: SubscriptionPlanConfig[] }>(
      `/admin/subscriptions/plans/${encodeURIComponent(planId)}/pricing`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      }
    ),

  getAuditLogs: (tenantId?: string) =>
    subRequest<{ auditLogs: SubscriptionAuditLogEntry[] }>(
      `/admin/subscriptions/audit-logs${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`
    ),
};
