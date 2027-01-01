import type { Express, NextFunction, Request, Response } from 'express';
import type {
  AppStoreData,
  AuthenticatedContext,
  SubscriptionPlanId,
  SubscriptionStatus,
} from '../../src/types.ts';
import {
  assignOrUpdateTenantSubscription,
  checkDowngradeCompatibility,
  extendTenantSubscription,
  getTenantEntitlementSnapshot,
  listAllPlanConfigs,
  reactivateTenantSubscription,
  suspendTenantSubscription,
  updatePlanDisplayPricing,
  updateTenantSubscriptionNote,
} from './entitlementService.ts';
import { SUBSCRIPTION_PLAN_ORDER } from './subscriptionConfig.ts';
import { listSubscriptionAuditLogs } from './subscriptionStore.ts';

export interface SubscriptionRouteDeps {
  app: Express;
  requireAuth: (req: Request, res: Response, next: NextFunction) => void;
  storeGetter: () => AppStoreData;
  storeSaver: () => void;
  auditLogger: (
    tenantId: string,
    actorName: string,
    action: string,
    entityType: string,
    entityId: string
  ) => unknown;
}

function isPlatformSubscriptionAdmin(auth: AuthenticatedContext | undefined): boolean {
  if (!auth) return false;
  return (
    auth.platformScope === 'platform' &&
    (auth.actorRole === 'owner' || auth.actorRole === 'owner_admin')
  );
}

function canAccessSubscriptionTenant(auth: AuthenticatedContext, tenantId: string): boolean {
  if (auth.actorRole === 'owner') return true;
  if (auth.actorRole === 'owner_admin') {
    return auth.allowedTenantIds.includes(tenantId);
  }
  return false;
}

function requirePlatformSubscriptionAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!isPlatformSubscriptionAdmin(req.auth)) {
    res.status(403).json({
      error: 'Forbidden: Only MARKA platform administrators can manage workspace subscriptions.',
      code: 'PLATFORM_ADMIN_REQUIRED',
    });
    return;
  }
  next();
}

function requireSubscriptionTenantAccess(req: Request, res: Response, next: NextFunction): void {
  const auth = req.auth;
  const tenantId = String(req.params.tenantId || '').trim();
  if (!auth || !tenantId || !canAccessSubscriptionTenant(auth, tenantId)) {
    res.status(403).json({
      error: 'Forbidden: you do not have access to this workspace.',
      code: 'TENANT_ACCESS_REQUIRED',
    });
    return;
  }
  next();
}

function parsePlanId(raw: unknown): SubscriptionPlanId | null {
  const norm = String(raw || '').trim().toLowerCase();
  if ((SUBSCRIPTION_PLAN_ORDER as string[]).includes(norm)) {
    return norm as SubscriptionPlanId;
  }
  return null;
}

export function registerSubscriptionRoutes(deps: SubscriptionRouteDeps): void {
  const { app, requireAuth, storeGetter, storeSaver, auditLogger } = deps;

  // ==================== CUSTOMER READ-ONLY SUBSCRIPTION ENDPOINT ====================
  // Strictly read-only, scoped to authenticated tenantId. Zero self-service write/checkout routes exist.
  app.get('/api/v1/subscriptions/current', requireAuth, (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const snapshot = getTenantEntitlementSnapshot(store, auth.tenantId);
    res.json({
      snapshot,
      plans: listAllPlanConfigs(),
      readOnly: true,
    });
  });

  // ==================== PLATFORM ADMIN SUBSCRIPTION MANAGEMENT ENDPOINTS ====================
  app.get(
    '/api/v1/admin/subscriptions/overview',
    requireAuth,
    requirePlatformSubscriptionAdmin,
    (req, res) => {
      const auth = req.auth!;
      const store = storeGetter();
      const visibleTenants = (store.tenants || []).filter((t) =>
        canAccessSubscriptionTenant(auth, t.id)
      );
      const allowedSet = new Set(visibleTenants.map((t) => t.id));
      const snapshots = visibleTenants.map((t) => getTenantEntitlementSnapshot(store, t.id));
      const rawLogs = listSubscriptionAuditLogs({ limit: 150 });
      const auditLogs =
        auth.actorRole === 'owner'
          ? rawLogs
          : rawLogs.filter((entry) => !entry.tenantId || allowedSet.has(entry.tenantId));
      res.json({
        plans: listAllPlanConfigs(),
        workspaces: snapshots,
        auditLogs,
      });
    }
  );

  app.get(
    '/api/v1/admin/subscriptions/tenants/:tenantId',
    requireAuth,
    requirePlatformSubscriptionAdmin,
    requireSubscriptionTenantAccess,
    (req, res) => {
      const store = storeGetter();
      const tenant = store.tenants.find((t) => t.id === req.params.tenantId);
      if (!tenant) return res.status(404).json({ error: 'Workspace not found.' });
      res.json({
        snapshot: getTenantEntitlementSnapshot(store, tenant.id),
        auditLogs: listSubscriptionAuditLogs({ tenantId: tenant.id, limit: 100 }),
      });
    }
  );

  app.post(
    '/api/v1/admin/subscriptions/tenants/:tenantId/downgrade-check',
    requireAuth,
    requirePlatformSubscriptionAdmin,
    requireSubscriptionTenantAccess,
    (req, res) => {
      const store = storeGetter();
      const tenant = store.tenants.find((t) => t.id === req.params.tenantId);
      if (!tenant) return res.status(404).json({ error: 'Workspace not found.' });
      const planId = parsePlanId(req.body?.planId);
      if (!planId) return res.status(400).json({ error: 'Invalid planId. Must be starter, pro, or ultra.' });
      res.json({
        compatibility: checkDowngradeCompatibility(store, tenant.id, planId),
      });
    }
  );

  app.post(
    '/api/v1/admin/subscriptions/tenants/:tenantId/assign',
    requireAuth,
    requirePlatformSubscriptionAdmin,
    requireSubscriptionTenantAccess,
    (req, res) => {
      const auth = req.auth!;
      const store = storeGetter();
      const body = (req.body || {}) as {
        planId?: string;
        startDate?: string;
        expirationDate?: string;
        status?: SubscriptionStatus;
        note?: string;
        confirmed?: boolean;
      };

      if (body.confirmed !== true) {
        return res.status(400).json({
          error: 'Explicit administrator confirmation is required before saving subscription changes.',
          code: 'CONFIRMATION_REQUIRED',
        });
      }

      const planId = parsePlanId(body.planId);
      if (!planId) {
        return res.status(400).json({ error: 'Invalid planId. Must be starter, pro, or ultra.' });
      }
      if (!body.startDate || !body.expirationDate) {
        return res.status(400).json({ error: 'startDate and expirationDate are required.' });
      }

      try {
        const result = assignOrUpdateTenantSubscription(
          store,
          req.params.tenantId,
          {
            planId,
            startDate: body.startDate,
            expirationDate: body.expirationDate,
            status: body.status,
            note: body.note,
          },
          { userId: auth.id, name: auth.name, role: auth.actorRole }
        );
        storeSaver();
        auditLogger(
          req.params.tenantId,
          auth.name,
          `Assigned ${result.snapshot.plan.name} subscription (${result.snapshot.effectiveStatus}) until ${result.snapshot.subscription.expirationDate.slice(0, 10)}`,
          'subscription',
          req.params.tenantId
        );
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to assign subscription.' });
      }
    }
  );

  app.patch(
    '/api/v1/admin/subscriptions/tenants/:tenantId/dates',
    requireAuth,
    requirePlatformSubscriptionAdmin,
    requireSubscriptionTenantAccess,
    (req, res) => {
      const auth = req.auth!;
      const store = storeGetter();
      const body = (req.body || {}) as {
        startDate?: string;
        expirationDate?: string;
        note?: string;
        confirmed?: boolean;
      };
      if (body.confirmed !== true) {
        return res.status(400).json({
          error: 'Explicit administrator confirmation is required before modifying subscription dates.',
          code: 'CONFIRMATION_REQUIRED',
        });
      }
      const existingSnapshot = getTenantEntitlementSnapshot(store, req.params.tenantId);
      try {
        const result = assignOrUpdateTenantSubscription(
          store,
          req.params.tenantId,
          {
            planId: existingSnapshot.plan.id,
            startDate: body.startDate || existingSnapshot.subscription.startDate,
            expirationDate: body.expirationDate || existingSnapshot.subscription.expirationDate,
            status: existingSnapshot.subscription.status,
            note: body.note,
          },
          { userId: auth.id, name: auth.name, role: auth.actorRole }
        );
        storeSaver();
        auditLogger(
          req.params.tenantId,
          auth.name,
          `Updated subscription dates (${result.snapshot.subscription.startDate.slice(0, 10)} -> ${result.snapshot.subscription.expirationDate.slice(0, 10)})`,
          'subscription',
          req.params.tenantId
        );
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update subscription dates.' });
      }
    }
  );

  app.post(
    '/api/v1/admin/subscriptions/tenants/:tenantId/extend',
    requireAuth,
    requirePlatformSubscriptionAdmin,
    requireSubscriptionTenantAccess,
    (req, res) => {
      const auth = req.auth!;
      const store = storeGetter();
      const body = (req.body || {}) as {
        newExpirationDate?: string;
        extendDays?: number;
        note?: string;
        confirmed?: boolean;
      };
      if (body.confirmed !== true) {
        return res.status(400).json({
          error: 'Explicit administrator confirmation is required to extend a subscription.',
          code: 'CONFIRMATION_REQUIRED',
        });
      }
      try {
        const result = extendTenantSubscription(
          store,
          req.params.tenantId,
          {
            newExpirationDate: body.newExpirationDate,
            extendDays: body.extendDays,
            note: body.note,
          },
          { userId: auth.id, name: auth.name, role: auth.actorRole }
        );
        storeSaver();
        auditLogger(
          req.params.tenantId,
          auth.name,
          `Extended subscription expiration to ${result.snapshot.subscription.expirationDate.slice(0, 10)}`,
          'subscription',
          req.params.tenantId
        );
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to extend subscription.' });
      }
    }
  );

  app.post(
    '/api/v1/admin/subscriptions/tenants/:tenantId/suspend',
    requireAuth,
    requirePlatformSubscriptionAdmin,
    requireSubscriptionTenantAccess,
    (req, res) => {
      const auth = req.auth!;
      const store = storeGetter();
      const body = (req.body || {}) as { note?: string; confirmed?: boolean };
      if (body.confirmed !== true) {
        return res.status(400).json({
          error: 'Explicit administrator confirmation is required to suspend a subscription.',
          code: 'CONFIRMATION_REQUIRED',
        });
      }
      try {
        const result = suspendTenantSubscription(
          store,
          req.params.tenantId,
          body.note,
          { userId: auth.id, name: auth.name, role: auth.actorRole }
        );
        storeSaver();
        auditLogger(req.params.tenantId, auth.name, 'Suspended workspace subscription', 'subscription', req.params.tenantId);
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to suspend subscription.' });
      }
    }
  );

  app.post(
    '/api/v1/admin/subscriptions/tenants/:tenantId/reactivate',
    requireAuth,
    requirePlatformSubscriptionAdmin,
    requireSubscriptionTenantAccess,
    (req, res) => {
      const auth = req.auth!;
      const store = storeGetter();
      const body = (req.body || {}) as {
        expirationDate?: string;
        note?: string;
        confirmed?: boolean;
      };
      if (body.confirmed !== true) {
        return res.status(400).json({
          error: 'Explicit administrator confirmation is required to reactivate a subscription.',
          code: 'CONFIRMATION_REQUIRED',
        });
      }
      try {
        const result = reactivateTenantSubscription(
          store,
          req.params.tenantId,
          { expirationDate: body.expirationDate, note: body.note },
          { userId: auth.id, name: auth.name, role: auth.actorRole }
        );
        storeSaver();
        auditLogger(req.params.tenantId, auth.name, 'Reactivated workspace subscription', 'subscription', req.params.tenantId);
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to reactivate subscription.' });
      }
    }
  );

  app.patch(
    '/api/v1/admin/subscriptions/tenants/:tenantId/note',
    requireAuth,
    requirePlatformSubscriptionAdmin,
    requireSubscriptionTenantAccess,
    (req, res) => {
      const auth = req.auth!;
      const store = storeGetter();
      const note = String(req.body?.note ?? '');
      try {
        const result = updateTenantSubscriptionNote(store, req.params.tenantId, note, {
          userId: auth.id,
          name: auth.name,
          role: auth.actorRole,
        });
        storeSaver();
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save note.' });
      }
    }
  );

  app.patch(
    '/api/v1/admin/subscriptions/plans/:planId/pricing',
    requireAuth,
    requirePlatformSubscriptionAdmin,
    (req, res) => {
      const auth = req.auth!;
      const planId = parsePlanId(req.params.planId);
      if (!planId) return res.status(400).json({ error: 'Invalid planId.' });
      const body = (req.body || {}) as {
        usdPriceMonthly?: number;
        egpPriceMonthly?: number;
        note?: string;
        confirmed?: boolean;
      };
      if (body.confirmed !== true) {
        return res.status(400).json({
          error: 'Explicit administrator confirmation is required before updating plan display pricing.',
          code: 'CONFIRMATION_REQUIRED',
        });
      }
      try {
        const plan = updatePlanDisplayPricing(
          planId,
          {
            usdPriceMonthly: body.usdPriceMonthly,
            egpPriceMonthly: body.egpPriceMonthly,
            note: body.note,
          },
          { userId: auth.id, name: auth.name, role: auth.actorRole }
        );
        res.json({ plan, plans: listAllPlanConfigs() });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update plan pricing.' });
      }
    }
  );

  app.get(
    '/api/v1/admin/subscriptions/audit-logs',
    requireAuth,
    requirePlatformSubscriptionAdmin,
    (req, res) => {
      const auth = req.auth!;
      const tenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId : undefined;
      if (tenantId && !canAccessSubscriptionTenant(auth, tenantId)) {
        return res.status(403).json({
          error: 'Forbidden: you do not have access to this workspace.',
          code: 'TENANT_ACCESS_REQUIRED',
        });
      }
      const limit = Number(req.query.limit) || 150;
      const rawLogs = listSubscriptionAuditLogs({ tenantId, limit });
      const auditLogs =
        auth.actorRole === 'owner'
          ? rawLogs
          : rawLogs.filter((entry) => !entry.tenantId || auth.allowedTenantIds.includes(entry.tenantId));
      res.json({ auditLogs });
    }
  );
}
