import assert from 'node:assert/strict';
import http from 'node:http';
import { afterEach, describe, it } from 'node:test';
import { createCrmApp } from '../server/createApp.ts';
import { computeBillingCycleWindow } from '../server/subscriptions/subscriptionConfig.ts';
import {
  assignOrUpdateTenantSubscription,
  canConsumeResource,
  checkDowngradeCompatibility,
  consumeMonthlyExecutionQuota,
  ensureTenantSubscription,
  getTenantEntitlementSnapshot,
  updatePlanDisplayPricing,
} from '../server/subscriptions/entitlementService.ts';
import { resetSubscriptionStoreForTests } from '../server/subscriptions/subscriptionStore.ts';
import { resetAIStoreForTests } from '../server/ai/aiStore.ts';
import { resetCalendarStoreForTests } from '../server/calendar/calendarStore.ts';
import { resetSocialStoreForTests } from '../server/social/socialStore.ts';
import { resetNotificationStoreForTests } from '../server/notifications/notificationStore.ts';
import type { AppStoreData, Tenant } from '../src/types.ts';

const TEST_BOOTSTRAP_SECRET = 'sub-test-bootstrap-secret-0123456789';

function makeTenant(id: string, name: string, plan = 'Starter'): Tenant {
  return {
    id,
    name,
    slug: id,
    industry: 'SaaS',
    status: 'active',
    plan,
    aiActionLimit: plan.toLowerCase() === 'ultra' ? 20 : plan.toLowerCase() === 'pro' ? 10 : 5,
    timezone: 'Africa/Cairo',
    currency: 'EGP',
    createdAt: '2026-01-31T10:00:00.000Z',
    isOwnerCompany: id === 't_alpha',
  };
}

function buildTestStore(): AppStoreData {
  const now = new Date().toISOString();
  return {
    ownerProfile: {
      id: 'owner_root',
      name: 'Root Owner',
      email: 'owner@marka.test',
      phone: '+201000000001',
      phoneLocked: true,
      updatedAt: now,
    },
    accountAdmins: [],
    tenants: [
      makeTenant('t_alpha', 'Alpha HQ', 'Ultra'),
      makeTenant('t_beta', 'Beta Client', 'Starter'),
    ],
    users: [
      {
        id: 'u_alpha_owner',
        tenantId: 't_alpha',
        name: 'Root Owner',
        email: 'owner@marka.test',
        role: 'Owner',
        title: 'Root Owner',
        status: 'active',
        activeConversations: 0,
        avgResponseMinutes: 1,
      },
      {
        id: 'u_beta_admin',
        tenantId: 't_beta',
        name: 'Beta Admin',
        email: 'admin@beta.test',
        role: 'Admin',
        title: 'Business Admin',
        status: 'active',
        activeConversations: 0,
        avgResponseMinutes: 2,
      },
    ],
    sessions: [],
    tags: [],
    customFields: [],
    contacts: [],
    conversations: [],
    messages: [],
    notes: [],
    pipelines: [
      {
        id: 'pipe_beta_1',
        tenantId: 't_beta',
        name: 'Default Pipeline',
        stages: [{ id: 'st_1', name: 'New', position: 0, probability: 20 }],
      },
    ],
    opportunities: [],
    tasks: [],
    workflows: [],
    executions: [],
    aiProviders: [],
    aiAgents: [
      {
        id: 'agent_beta_1',
        tenantId: 't_beta',
        name: 'Beta Agent',
        description: 'Test agent',
        provider: 'Google Gemini',
        status: 'active',
        systemPrompt: 'Hello world',
        responseLanguage: 'Auto (Match Customer)',
        confidenceThreshold: 0.7,
        handoffRules: '',
        groupPolicy: 'mention_only',
        allowedActions: [],
        operatingSchedule: '24/7',
        model: 'gemini-2.5-flash',
        totalRuns: 0,
        resolutionRate: 100,
        handoffs: 0,
      },
    ],
    knowledgeDocs: [],
    auditLogs: [],
  };
}

async function startTestServer(store: AppStoreData) {
  resetSubscriptionStoreForTests();
  resetAIStoreForTests();
  resetCalendarStoreForTests();
  resetSocialStoreForTests();
  resetNotificationStoreForTests();

  const { app, authService, stopBackgroundWorkers } = createCrmApp({
    getStore: () => store,
    saveStore: () => {},
    bootstrapSecret: TEST_BOOTSTRAP_SECRET,
    sessionSecret: 'sub-test-session-secret-0123456789',
    nodeEnv: 'test',
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function req(path: string, opts: RequestInit = {}, token?: string) {
    const res = await fetch(`${baseUrl}${path}`, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...((opts.headers as Record<string, string> | undefined) || {}),
      },
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body: body as Record<string, any> };
  }

  // Bootstrap Root Owner
  const setupRes = await req('/api/v1/auth/setup', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Root Owner',
      email: 'owner@marka.test',
      password: 'StrongPassword123!',
      setupSecret: TEST_BOOTSTRAP_SECRET,
      tenantId: 't_alpha',
    }),
  });
  assert.equal(setupRes.status, 201);
  const ownerToken = String(setupRes.body.token);

  // Register Beta Admin auth account strictly scoped to t_beta and sign in
  authService.registerAuthUser({
    email: 'admin@beta.test',
    name: 'Beta Admin',
    password: 'BetaPassword123!',
    role: 'Admin',
    actorRole: 'business_user',
    tenantId: 't_beta',
    allowedTenantIds: ['t_beta'],
    platformScope: 'tenant',
  });
  const betaLoginRes = await req('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'admin@beta.test',
      password: 'BetaPassword123!',
      tenantId: 't_beta',
    }),
  });
  assert.equal(betaLoginRes.status, 200);
  const betaToken = String(betaLoginRes.body.token);

  return {
    baseUrl,
    ownerToken,
    betaToken,
    req,
    close: async () => {
      stopBackgroundWorkers();
      resetSubscriptionStoreForTests();
      resetNotificationStoreForTests();
      resetAIStoreForTests();
      resetCalendarStoreForTests();
      resetSocialStoreForTests();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('Manual SaaS Subscription & Entitlements System', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
    resetSubscriptionStoreForTests();
  });

  it('computes clamped monthly anniversary billing cycles across month boundaries', () => {
    // Jan 31 anchor -> Feb 2026 (non-leap) clamps to Feb 28
    const febCycle = computeBillingCycleWindow(
      '2026-01-31T12:00:00.000Z',
      Date.parse('2026-02-28T15:00:00.000Z')
    );
    assert.equal(febCycle.cycleKey, '2026-02-28');
    assert.equal(febCycle.cycleEnd.slice(0, 10), '2026-03-31');

    // Mar 30 restores anchor day 31 in March (Feb 28 cycle ended Mar 31)
    const marCycle = computeBillingCycleWindow(
      '2026-01-31T12:00:00.000Z',
      Date.parse('2026-04-02T10:00:00.000Z')
    );
    assert.equal(marCycle.cycleKey, '2026-03-31');
    assert.equal(marCycle.cycleEnd.slice(0, 10), '2026-04-30');
  });

  it('enforces independent USD/EGP display pricing without auto-conversion', () => {
    resetSubscriptionStoreForTests();
    const updated = updatePlanDisplayPricing(
      'starter',
      { usdPriceMonthly: 25, note: 'Adjusted USD display price only' },
      { userId: 'owner', name: 'Root Owner', role: 'owner' }
    );
    assert.equal(updated.usdPriceMonthly, 25);
    assert.equal(updated.egpPriceMonthly, 1000);
  });

  it('handles automatic expiration, downgrade warnings, and idempotent monthly executions', () => {
    resetSubscriptionStoreForTests();
    const store = buildTestStore();
    // Seed Beta tenant with 2 workflows and a long prompt (~2500 words) while on Pro
    const nowIso = new Date().toISOString();
    const futureIso = new Date(Date.now() + 30 * 86400_000).toISOString();
    assignOrUpdateTenantSubscription(
      store,
      't_beta',
      { planId: 'pro', startDate: nowIso, expirationDate: futureIso },
      { userId: 'owner', name: 'Root Owner', role: 'owner' }
    );
    for (let i = 0; i < 6; i++) {
      store.workflows.push({
        id: `wf_${i}`,
        tenantId: 't_beta',
        name: `Flow ${i}`,
        description: '',
        status: 'active',
        version: 1,
        triggerType: 'contact.created',
        nodes: [],
        runsTotal: 0,
        runsSuccess: 0,
        runsFailed: 0,
        createdAt: nowIso,
      });
    }
    store.aiAgents[0].systemPrompt = Array.from({ length: 2400 }, () => 'word').join(' ');

    const compat = checkDowngradeCompatibility(store, 't_beta', 'starter');
    assert.equal(compat.compatible, false);
    assert.ok(compat.warnings.some((w) => w.resource === 'activeWorkflows' && w.currentUsed === 6 && w.targetLimit === 5));
    assert.ok(compat.warnings.some((w) => w.resource === 'aiSystemPromptWords' && w.currentUsed === 2400 && w.targetLimit === 2000));

    // Apply downgrade -> existing data is preserved, new prompt expansion blocked, reduction allowed
    assignOrUpdateTenantSubscription(
      store,
      't_beta',
      { planId: 'starter', startDate: nowIso, expirationDate: futureIso },
      { userId: 'owner', name: 'Root Owner', role: 'owner' }
    );
    assert.equal(store.workflows.length, 6);
    assert.equal(canConsumeResource(store, 't_beta', 'activeWorkflows').allowed, false);
    assert.equal(
      canConsumeResource(store, 't_beta', 'aiSystemPromptWords', {
        absoluteValue: 2300,
        previousValue: 2400,
      }).allowed,
      true
    );
    assert.equal(
      canConsumeResource(store, 't_beta', 'aiSystemPromptWords', {
        absoluteValue: 2500,
        previousValue: 2400,
      }).allowed,
      false
    );

    // Monthly execution deduplication
    const firstRun = consumeMonthlyExecutionQuota(store, 't_beta', 'run_dedupe_1');
    const dupRun = consumeMonthlyExecutionQuota(store, 't_beta', 'run_dedupe_1');
    assert.equal(firstRun.allowed, true);
    assert.equal(firstRun.used, 1);
    assert.equal(dupRun.allowed, true);
    assert.equal(dupRun.deduplicated, true);
    assert.equal(dupRun.used, 1);

    // Past expiration automatically transitions to EXPIRED without wiping data
    const pastEnd = new Date(Date.now() - 86400_000).toISOString();
    const pastStart = new Date(Date.now() - 31 * 86400_000).toISOString();
    assignOrUpdateTenantSubscription(
      store,
      't_beta',
      { planId: 'starter', startDate: pastStart, expirationDate: pastEnd },
      { userId: 'owner', name: 'Root Owner', role: 'owner' }
    );
    const snap = getTenantEntitlementSnapshot(store, 't_beta');
    assert.equal(snap.effectiveStatus, 'EXPIRED');
    assert.equal(snap.isExpired, true);
    assert.equal(canConsumeResource(store, 't_beta', 'pipelines').code, 'SUBSCRIPTION_EXPIRED');
    assert.equal(store.workflows.length, 6);
  });

  it('enforces platform-admin RBAC, confirmation dialog requirement, read-only customer access, and endpoint limits over HTTP', async () => {
    const store = buildTestStore();
    const srv = await startTestServer(store);
    cleanups.push(srv.close);

    // Ensure Beta starts cleanly on Starter with future expiration
    ensureTenantSubscription(store, 't_beta');

    // 1. Customer read-only endpoint works; self-service checkout/admin endpoints do not exist / reject with 403
    const custSub = await srv.req('/api/v1/subscriptions/current', {}, srv.betaToken);
    assert.equal(custSub.status, 200);
    assert.equal(custSub.body.readOnly, true);
    assert.equal(custSub.body.snapshot.plan.id, 'starter');

    const fakeCheckout = await srv.req('/api/v1/subscriptions/checkout', { method: 'POST', body: '{}' }, srv.betaToken);
    assert.equal(fakeCheckout.status, 404);

    const adminForbidden = await srv.req('/api/v1/admin/subscriptions/overview', {}, srv.betaToken);
    assert.equal(adminForbidden.status, 403);

    const mutateForbidden = await srv.req(
      '/api/v1/admin/subscriptions/tenants/t_beta/assign',
      {
        method: 'POST',
        body: JSON.stringify({
          planId: 'ultra',
          startDate: new Date().toISOString(),
          expirationDate: new Date(Date.now() + 30 * 86400_000).toISOString(),
          confirmed: true,
        }),
      },
      srv.betaToken
    );
    assert.equal(mutateForbidden.status, 403);

    // 2. Owner mutation without confirmed: true is rejected
    const unconfirmed = await srv.req(
      '/api/v1/admin/subscriptions/tenants/t_beta/assign',
      {
        method: 'POST',
        body: JSON.stringify({
          planId: 'pro',
          startDate: new Date().toISOString(),
          expirationDate: new Date(Date.now() + 30 * 86400_000).toISOString(),
        }),
      },
      srv.ownerToken
    );
    assert.equal(unconfirmed.status, 400);
    assert.equal(unconfirmed.body.code, 'CONFIRMATION_REQUIRED');

    // 3. Enforce Starter limits on Beta workspace (Starter: 3 team members, 1 pipeline, 1 booking page, 2000 AI words)
    // Pipelines: Beta already has 1 pipeline -> creating a 2nd must be blocked (must switch owner context to t_beta)
    await srv.req('/api/v1/auth/switch-tenant', { method: 'POST', body: JSON.stringify({ tenantId: 't_beta' }) }, srv.ownerToken);

    const blockedPipeline = await srv.req(
      '/api/v1/pipelines',
      { method: 'POST', body: JSON.stringify({ name: 'Second Pipeline' }) },
      srv.ownerToken
    );
    assert.equal(blockedPipeline.status, 403);
    assert.equal(blockedPipeline.body.code, 'PLAN_LIMIT_REACHED');

    // Booking Pages: create 1 allowed, 2nd blocked on Starter
    const bp1 = await srv.req(
      '/api/v1/booking-pages',
      { method: 'POST', body: JSON.stringify({ title: 'First Booking Page' }) },
      srv.ownerToken
    );
    assert.equal(bp1.status, 201);
    const bp2 = await srv.req(
      '/api/v1/booking-pages',
      { method: 'POST', body: JSON.stringify({ title: 'Second Booking Page' }) },
      srv.ownerToken
    );
    assert.equal(bp2.status, 403);
    assert.equal(bp2.body.code, 'PLAN_LIMIT_REACHED');

    // AI System Prompt: 2,500 words rejected on Starter (limit 2,000)
    const overPrompt = Array.from({ length: 2500 }, () => 'prompt').join(' ');
    const blockedPrompt = await srv.req(
      '/api/v1/ai/agents/agent_beta_1',
      { method: 'PATCH', body: JSON.stringify({ systemPrompt: overPrompt }) },
      srv.ownerToken
    );
    assert.equal(blockedPrompt.status, 403);
    assert.equal(blockedPrompt.body.code, 'PLAN_LIMIT_REACHED');

    // Unlimited Contacts: adding contacts succeeds cleanly on Starter
    const contactRes = await srv.req(
      '/api/v1/contacts',
      { method: 'POST', body: JSON.stringify({ name: 'Unlimited Contact', phone: '+201099998888' }) },
      srv.ownerToken
    );
    assert.equal(contactRes.status, 201);

    // 4. Platform admin upgrades Beta to Pro (confirmed: true) -> blocked resources immediately unlock!
    const upgradeRes = await srv.req(
      '/api/v1/admin/subscriptions/tenants/t_beta/assign',
      {
        method: 'POST',
        body: JSON.stringify({
          planId: 'pro',
          startDate: new Date().toISOString(),
          expirationDate: new Date(Date.now() + 30 * 86400_000).toISOString(),
          note: 'Manual upgrade after bank transfer verification',
          confirmed: true,
        }),
      },
      srv.ownerToken
    );
    assert.equal(upgradeRes.status, 200);
    assert.equal(upgradeRes.body.snapshot.plan.id, 'pro');

    const unlockedPipeline = await srv.req(
      '/api/v1/pipelines',
      { method: 'POST', body: JSON.stringify({ name: 'Second Pipeline' }) },
      srv.ownerToken
    );
    assert.equal(unlockedPipeline.status, 201);

    const unlockedPrompt = await srv.req(
      '/api/v1/ai/agents/agent_beta_1',
      { method: 'PATCH', body: JSON.stringify({ systemPrompt: overPrompt }) },
      srv.ownerToken
    );
    assert.equal(unlockedPrompt.status, 200);
  });
});
