import crypto from 'node:crypto';
import { countWords } from '../../src/lib/aiCatalog.ts';
import type {
  AppStoreData,
  DowngradeCompatibilityItem,
  DowngradeCompatibilityReport,
  SubscriptionAuditLogEntry,
  SubscriptionAuditOperationType,
  SubscriptionEntitlementSnapshot,
  SubscriptionPlanConfig,
  SubscriptionPlanId,
  SubscriptionResourceKey,
  SubscriptionResourceMetric,
  SubscriptionStatus,
  SubscriptionUsageSummary,
  Tenant,
  TenantSubscriptionRecord,
} from '../../src/types.ts';
import { getAgentRuntimeConfig, getTenantActionOverride } from '../ai/aiStore.ts';
import { listRegisteredAIActions } from '../ai/actionRegistry.ts';
import { listBookingPages } from '../calendar/calendarStore.ts';
import { resolveTenantAdmins } from '../notifications/notificationRouter.ts';
import { createNotification } from '../notifications/notificationStore.ts';
import { listSocialAccounts } from '../social/socialStore.ts';
import {
  buildEffectivePlanConfig,
  computeBillingCycleWindow,
  normalizeSubscriptionPlanId,
  SUBSCRIPTION_PLAN_ORDER,
  SUBSCRIPTION_RESOURCE_META,
  UNLIMITED_PLAN_FEATURES,
} from './subscriptionConfig.ts';
import {
  appendSubscriptionAuditLog,
  enqueueTenantAutomation,
  getQueuedTenantAutomationCount,
  getSubscriptionState,
  popQueuedTenantAutomations,
  scheduleSubscriptionPersist,
  trimCycleCountedKeys,
  type QueuedAutomationRunRecord,
} from './subscriptionStore.ts';

export interface EntitlementCheckResult {
  allowed: boolean;
  statusCode: number;
  code?: 'SUBSCRIPTION_EXPIRED' | 'SUBSCRIPTION_SUSPENDED' | 'PLAN_LIMIT_REACHED';
  resource: SubscriptionResourceKey;
  used: number;
  limit: number;
  remaining: number;
  planId: SubscriptionPlanId;
  planName: string;
  subscriptionStatus: SubscriptionStatus;
  message?: string;
}

export interface ConsumeExecutionResult {
  allowed: boolean;
  deduplicated?: boolean;
  queued?: boolean;
  reason?: string;
  used: number;
  limit: number;
  cycleKey: string;
}

function addDaysIso(baseIso: string, days: number): string {
  const baseMs = Date.parse(baseIso);
  const start = Number.isFinite(baseMs) ? baseMs : Date.now();
  return new Date(start + days * 24 * 60 * 60 * 1000).toISOString();
}

function buildMetric(used: number, limit: number): SubscriptionResourceMetric {
  const safeUsed = Math.max(0, Math.round(used));
  const safeLimit = Math.max(0, Math.round(limit));
  const overLimit = safeUsed > safeLimit;
  return {
    used: safeUsed,
    limit: safeLimit,
    remaining: Math.max(0, safeLimit - safeUsed),
    overLimit,
    overBy: overLimit ? safeUsed - safeLimit : 0,
  };
}

function notifyTenantAdminsOnce(
  store: AppStoreData,
  tenantId: string,
  dedupeSuffix: string,
  input: {
    eventType: string;
    priority: 'normal' | 'high' | 'urgent';
    important: boolean;
    title: string;
    message: string;
  }
): void {
  const state = getSubscriptionState();
  const trackKey = `${tenantId}::${dedupeSuffix}`;
  if (state.notifiedKeys[trackKey]) return;
  state.notifiedKeys[trackKey] = new Date().toISOString();
  scheduleSubscriptionPersist();

  const admins = resolveTenantAdmins(store, tenantId);
  for (const admin of admins) {
    createNotification({
      tenantId,
      userId: admin.id,
      recipientEmail: admin.email,
      store,
      eventType: input.eventType,
      sourceModule: 'billing',
      category: 'billing',
      priority: input.priority,
      important: input.important,
      title: input.title,
      message: input.message,
      entityType: 'subscription',
      entityId: tenantId,
      actionPage: 'settings',
      actionUrl: '/settings?tab=subscription',
      dedupeKey: `sub:${trackKey}`,
      dedupeTtlMs: 24 * 60 * 60 * 1000,
    });
  }
}

export function listAllPlanConfigs(): SubscriptionPlanConfig[] {
  const state = getSubscriptionState();
  return SUBSCRIPTION_PLAN_ORDER.map((id) => buildEffectivePlanConfig(id, state.planPricingOverrides));
}

export function getEffectivePlanConfig(planId: SubscriptionPlanId): SubscriptionPlanConfig {
  const state = getSubscriptionState();
  return buildEffectivePlanConfig(planId, state.planPricingOverrides);
}

export function ensureTenantSubscription(
  store: AppStoreData,
  tenantId: string,
  options?: { nowMs?: number }
): TenantSubscriptionRecord {
  const state = getSubscriptionState();
  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const tenant = store.tenants.find((t) => t.id === tenantId);
  let record = state.subscriptions[tenantId];

  if (!record) {
    const planId = normalizeSubscriptionPlanId(tenant?.plan, tenant?.aiActionLimit);
    const startDate =
      tenant?.createdAt && Number.isFinite(Date.parse(tenant.createdAt))
        ? tenant.createdAt
        : nowIso;
    // Newly bootstrapped legacy workspaces start with an active 30-day cycle from today unless suspended.
    const expirationDate = addDaysIso(nowIso, 30);
    const initialStatus: SubscriptionStatus =
      tenant?.status === 'suspended' ? 'SUSPENDED' : 'ACTIVE';

    record = {
      tenantId,
      planId,
      status: initialStatus,
      startDate,
      expirationDate,
      assignedByName: 'System Default',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    state.subscriptions[tenantId] = record;

    if (tenant) {
      const plan = getEffectivePlanConfig(planId);
      tenant.plan = plan.name;
      tenant.aiActionLimit = plan.limits.aiActions as 5 | 10 | 20;
    }

    appendSubscriptionAuditLog({
      id: `sublog_${nowMs}_${crypto.randomBytes(3).toString('hex')}`,
      operationType: 'initial_setup',
      tenantId,
      workspaceName: tenant?.name || tenantId,
      newPlan: planId,
      newStatus: initialStatus,
      startDate,
      expirationDate,
      adminUserId: 'system',
      adminName: 'System Initialization',
      adminRole: 'system',
      note: 'Initialized workspace subscription from existing tenant record',
      timestamp: nowIso,
    });
    scheduleSubscriptionPersist();
  }

  // Automatic expiration check (never deletes or resets workspace data)
  const expMs = Date.parse(record.expirationDate);
  if (
    record.status === 'ACTIVE' &&
    Number.isFinite(expMs) &&
    nowMs > expMs
  ) {
    record.status = 'EXPIRED';
    record.updatedAt = nowIso;
    scheduleSubscriptionPersist();

    appendSubscriptionAuditLog({
      id: `sublog_${nowMs}_${crypto.randomBytes(3).toString('hex')}`,
      operationType: 'auto_expire',
      tenantId,
      workspaceName: tenant?.name || tenantId,
      previousPlan: record.planId,
      newPlan: record.planId,
      previousStatus: 'ACTIVE',
      newStatus: 'EXPIRED',
      startDate: record.startDate,
      expirationDate: record.expirationDate,
      adminUserId: 'system',
      adminName: 'Subscription Scheduler',
      adminRole: 'system',
      note: 'Subscription reached expiration date',
      timestamp: nowIso,
    });

    notifyTenantAdminsOnce(store, tenantId, `expired:${record.expirationDate.slice(0, 10)}`, {
      eventType: 'subscription.expired',
      priority: 'urgent',
      important: true,
      title: 'Subscription Expired',
      message: `Your ${getEffectivePlanConfig(record.planId).name} workspace subscription expired on ${record.expirationDate.slice(0, 10)}. Existing data is preserved safely. Contact MARKA administration to renew.`,
    });
  }

  return record;
}

export function getEffectiveStatus(
  record: TenantSubscriptionRecord,
  nowMs = Date.now()
): SubscriptionStatus {
  if (record.status === 'SUSPENDED') return 'SUSPENDED';
  const expMs = Date.parse(record.expirationDate);
  if (record.status === 'EXPIRED' || (Number.isFinite(expMs) && nowMs > expMs)) {
    return 'EXPIRED';
  }
  return 'ACTIVE';
}

export function countTenantTeamMembersUsed(store: AppStoreData, tenantId: string, nowMs = Date.now()): number {
  const countedEmails = new Set<string>();
  const countedUserIds = new Set<string>();

  for (const u of store.users || []) {
    if (u.tenantId !== tenantId) continue;
    if (u.status === 'active') {
      countedUserIds.add(u.id);
      if (u.email) countedEmails.add(u.email.trim().toLowerCase());
    }
  }

  // Valid, non-expired, non-revoked pending invitations occupy a seat without double-counting an already active member
  for (const inv of store.userInvitations || []) {
    if (inv.tenantId !== tenantId) continue;
    if (inv.status !== 'pending') continue;
    const expMs = Date.parse(inv.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) continue;
    const emailKey = (inv.email || '').trim().toLowerCase();
    if (countedUserIds.has(inv.userId) || (emailKey && countedEmails.has(emailKey))) continue;
    countedUserIds.add(inv.userId);
    if (emailKey) countedEmails.add(emailKey);
  }

  // Also include business-scoped account admins belonging to this tenant if not already counted
  for (const admin of store.accountAdmins || []) {
    if (admin.scopeType !== 'business' || admin.scopeId !== tenantId) continue;
    if (admin.status !== 'active') continue;
    const emailKey = (admin.email || '').trim().toLowerCase();
    if (emailKey && countedEmails.has(emailKey)) continue;
    if (emailKey) countedEmails.add(emailKey);
    else countedUserIds.add(admin.id);
  }

  return Math.max(countedUserIds.size, countedEmails.size);
}

export function countTenantConnectedSocialAccounts(tenantId: string): number {
  const accounts = listSocialAccounts(tenantId);
  const unique = new Set<string>();
  for (const acc of accounts) {
    if (acc.status === 'disconnected' || acc.enabled === false) continue;
    unique.add(`${acc.platform}::${acc.providerAccountId}`);
  }
  return unique.size;
}

export function getAgentConfiguredActionCount(
  tenantId: string,
  agent: { id: string; allowedActions?: string[] }
): number {
  const legacyCount = Array.isArray(agent.allowedActions) ? agent.allowedActions.length : 0;
  try {
    const cfg = getAgentRuntimeConfig(tenantId, agent.id);
    const customCount = Array.isArray(cfg.customActions)
      ? cfg.customActions.filter((c) => c && c.enabled !== false).length
      : 0;
    const enabledIdsCount = Array.isArray(cfg.enabledActionIds) ? cfg.enabledActionIds.length : 0;
    return Math.max(legacyCount, customCount, enabledIdsCount);
  } catch {
    return legacyCount;
  }
}

function getOrSyncExecutionCycleRecord(tenantId: string, startDateIso: string, nowMs = Date.now()) {
  const state = getSubscriptionState();
  const cycle = computeBillingCycleWindow(startDateIso, nowMs);
  let rec = state.executionUsage[tenantId];
  if (!rec || rec.cycleKey !== cycle.cycleKey) {
    rec = {
      cycleKey: cycle.cycleKey,
      count: 0,
      countedKeys: [],
      updatedAt: new Date(nowMs).toISOString(),
    };
    state.executionUsage[tenantId] = rec;
    scheduleSubscriptionPersist();
  }
  return { cycle, rec };
}

export function getUsageSummary(
  store: AppStoreData,
  tenantId: string,
  planOverride?: SubscriptionPlanConfig,
  nowMs = Date.now()
): SubscriptionUsageSummary {
  const record = ensureTenantSubscription(store, tenantId, { nowMs });
  const plan = planOverride || getEffectivePlanConfig(record.planId);
  const { cycle, rec } = getOrSyncExecutionCycleRecord(tenantId, record.startDate, nowMs);

  const teamMembersUsed = countTenantTeamMembersUsed(store, tenantId, nowMs);
  const activeWorkflowsUsed = (store.workflows || []).filter(
    (w) => w.tenantId === tenantId && w.status === 'active'
  ).length;
  const connectedSocialUsed = countTenantConnectedSocialAccounts(tenantId);
  const pipelinesUsed = (store.pipelines || []).filter((p) => p.tenantId === tenantId).length;
  const bookingPagesUsed = listBookingPages(tenantId).length;

  const tenantAgents = (store.aiAgents || []).filter((a) => a.tenantId === tenantId);
  const maxPromptWordsUsed = tenantAgents.reduce(
    (max, agent) => Math.max(max, countWords(agent.systemPrompt || '')),
    0
  );
  const maxAgentActionsUsed = tenantAgents.reduce(
    (max, agent) => Math.max(max, getAgentConfiguredActionCount(tenantId, agent)),
    0
  );
  // Also factor global registered action overrides if higher
  let globalEnabledActions = 0;
  try {
    const registered = listRegisteredAIActions(tenantId);
    globalEnabledActions = registered.filter((a) => {
      const ov = getTenantActionOverride(tenantId, a.id);
      return ov ? ov.enabled : false;
    }).length;
  } catch {
    globalEnabledActions = 0;
  }

  return {
    teamMembers: buildMetric(teamMembersUsed, plan.limits.teamMembers),
    activeWorkflows: buildMetric(activeWorkflowsUsed, plan.limits.activeWorkflows),
    monthlyExecutions: buildMetric(rec.count, plan.limits.monthlyExecutions),
    connectedSocialAccounts: buildMetric(connectedSocialUsed, plan.limits.connectedSocialAccounts),
    pipelines: buildMetric(pipelinesUsed, plan.limits.pipelines),
    bookingPages: buildMetric(bookingPagesUsed, plan.limits.bookingPages),
    aiSystemPromptWords: buildMetric(maxPromptWordsUsed, plan.limits.aiSystemPromptWords),
    aiActions: buildMetric(Math.max(maxAgentActionsUsed, globalEnabledActions), plan.limits.aiActions),
    cycle: {
      cycleKey: cycle.cycleKey,
      cycleStart: cycle.cycleStart,
      cycleEnd: cycle.cycleEnd,
      queuedAutomations: getQueuedTenantAutomationCount(tenantId),
    },
  };
}

export function getTenantEntitlementSnapshot(
  store: AppStoreData,
  tenantId: string,
  nowMs = Date.now()
): SubscriptionEntitlementSnapshot {
  const tenant = store.tenants.find((t) => t.id === tenantId);
  const subscription = ensureTenantSubscription(store, tenantId, { nowMs });
  const plan = getEffectivePlanConfig(subscription.planId);
  const effectiveStatus = getEffectiveStatus(subscription, nowMs);
  const usage = getUsageSummary(store, tenantId, plan, nowMs);

  const resourceKeys: SubscriptionResourceKey[] = [
    'teamMembers',
    'activeWorkflows',
    'monthlyExecutions',
    'connectedSocialAccounts',
    'pipelines',
    'bookingPages',
    'aiSystemPromptWords',
    'aiActions',
  ];
  const overLimitResources = resourceKeys.filter((key) => usage[key].overLimit);

  const expMs = Date.parse(subscription.expirationDate);
  const daysRemaining = Number.isFinite(expMs)
    ? Math.max(0, Math.ceil((expMs - nowMs) / (24 * 60 * 60 * 1000)))
    : 0;

  return {
    tenantId,
    workspaceName: tenant?.name,
    plan,
    subscription: { ...subscription, status: effectiveStatus },
    effectiveStatus,
    isExpired: effectiveStatus === 'EXPIRED',
    isSuspended: effectiveStatus === 'SUSPENDED',
    isActive: effectiveStatus === 'ACTIVE',
    daysRemaining,
    usage,
    overLimitResources,
    hasOverLimit: overLimitResources.length > 0,
    unlimitedFeatures: UNLIMITED_PLAN_FEATURES,
  };
}

export function canConsumeResource(
  store: AppStoreData,
  tenantId: string,
  resource: SubscriptionResourceKey,
  options?: { increment?: number; absoluteValue?: number; previousValue?: number }
): EntitlementCheckResult {
  const snapshot = getTenantEntitlementSnapshot(store, tenantId);
  const metric = snapshot.usage[resource];
  const planName = snapshot.plan.name;
  const planId = snapshot.plan.id;

  if (snapshot.isSuspended) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'SUBSCRIPTION_SUSPENDED',
      resource,
      used: metric.used,
      limit: metric.limit,
      remaining: 0,
      planId,
      planName,
      subscriptionStatus: 'SUSPENDED',
      message: 'This workspace subscription is currently suspended. Contact MARKA administration to reactivate access.',
    };
  }

  if (snapshot.isExpired) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'SUBSCRIPTION_EXPIRED',
      resource,
      used: metric.used,
      limit: metric.limit,
      remaining: 0,
      planId,
      planName,
      subscriptionStatus: 'EXPIRED',
      message: 'Your subscription has expired. Existing data is preserved safely. Contact MARKA administration to renew.',
    };
  }

  const limit = metric.limit;
  if (typeof options?.absoluteValue === 'number') {
    const abs = Math.max(0, options.absoluteValue);
    const prev = typeof options.previousValue === 'number' ? Math.max(0, options.previousValue) : undefined;
    // Allow keeping or reducing an existing post-downgrade over-limit value, block exceeding or growing above limit
    const allowed = abs <= limit || (prev !== undefined && abs <= prev);
    if (!allowed) {
      const label = SUBSCRIPTION_RESOURCE_META[resource].labelEn;
      return {
        allowed: false,
        statusCode: 403,
        code: 'PLAN_LIMIT_REACHED',
        resource,
        used: abs,
        limit,
        remaining: Math.max(0, limit - metric.used),
        planId,
        planName,
        subscriptionStatus: snapshot.effectiveStatus,
        message: `${label} limit reached (${abs.toLocaleString()} / ${limit.toLocaleString()}) on the ${planName} plan.`,
      };
    }
    return {
      allowed: true,
      statusCode: 200,
      resource,
      used: abs,
      limit,
      remaining: Math.max(0, limit - abs),
      planId,
      planName,
      subscriptionStatus: snapshot.effectiveStatus,
    };
  }

  const increment = Math.max(1, options?.increment ?? 1);
  if (metric.used + increment > limit) {
    const label = SUBSCRIPTION_RESOURCE_META[resource].labelEn;
    return {
      allowed: false,
      statusCode: 403,
      code: 'PLAN_LIMIT_REACHED',
      resource,
      used: metric.used,
      limit,
      remaining: metric.remaining,
      planId,
      planName,
      subscriptionStatus: snapshot.effectiveStatus,
      message: `${label} limit reached (${metric.used.toLocaleString()} / ${limit.toLocaleString()}) on the ${planName} plan. Contact MARKA administration to upgrade.`,
    };
  }

  return {
    allowed: true,
    statusCode: 200,
    resource,
    used: metric.used,
    limit,
    remaining: metric.remaining,
    planId,
    planName,
    subscriptionStatus: snapshot.effectiveStatus,
  };
}

export function consumeMonthlyExecutionQuota(
  store: AppStoreData,
  tenantId: string,
  dedupeRunKey?: string
): ConsumeExecutionResult {
  const nowMs = Date.now();
  const record = ensureTenantSubscription(store, tenantId, { nowMs });
  const plan = getEffectivePlanConfig(record.planId);
  const effectiveStatus = getEffectiveStatus(record, nowMs);
  const { cycle, rec } = getOrSyncExecutionCycleRecord(tenantId, record.startDate, nowMs);
  const limit = plan.limits.monthlyExecutions;

  if (effectiveStatus === 'SUSPENDED') {
    return {
      allowed: false,
      reason: 'subscription_suspended',
      used: rec.count,
      limit,
      cycleKey: cycle.cycleKey,
    };
  }

  if (effectiveStatus === 'EXPIRED') {
    return {
      allowed: false,
      reason: 'subscription_expired',
      used: rec.count,
      limit,
      cycleKey: cycle.cycleKey,
    };
  }

  if (dedupeRunKey && rec.countedKeys.includes(dedupeRunKey)) {
    return {
      allowed: true,
      deduplicated: true,
      used: rec.count,
      limit,
      cycleKey: cycle.cycleKey,
    };
  }

  if (rec.count >= limit) {
    notifyTenantAdminsOnce(store, tenantId, `exec_limit:${cycle.cycleKey}`, {
      eventType: 'subscription.monthly_executions_limit',
      priority: 'high',
      important: true,
      title: 'Monthly Automation Execution Limit Reached',
      message: `Your ${plan.name} plan reached ${rec.count.toLocaleString()} / ${limit.toLocaleString()} monthly automation executions. Incoming webhooks and events are queued safely until your cycle resets on ${cycle.cycleEnd.slice(0, 10)} or your plan is upgraded.`,
    });
    return {
      allowed: false,
      reason: 'monthly_limit_reached',
      used: rec.count,
      limit,
      cycleKey: cycle.cycleKey,
    };
  }

  rec.count += 1;
  rec.updatedAt = new Date(nowMs).toISOString();
  if (dedupeRunKey) {
    rec.countedKeys.push(dedupeRunKey);
    trimCycleCountedKeys(rec);
  }
  scheduleSubscriptionPersist();

  return {
    allowed: true,
    used: rec.count,
    limit,
    cycleKey: cycle.cycleKey,
  };
}

export function enqueueAutomationEventSafely(
  tenantId: string,
  eventType: string,
  payload: Record<string, unknown>,
  reason: QueuedAutomationRunRecord['reason']
): void {
  enqueueTenantAutomation({
    id: `qauto_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    tenantId,
    eventType,
    payload,
    reason,
    enqueuedAt: new Date().toISOString(),
  });
}

let drainHandler: ((item: QueuedAutomationRunRecord) => void) | null = null;
export function registerQueuedAutomationDrainHandler(
  handler: (item: QueuedAutomationRunRecord) => void
): void {
  drainHandler = handler;
}

export function drainQueuedAutomationsForTenant(store: AppStoreData, tenantId: string): number {
  const snapshot = getTenantEntitlementSnapshot(store, tenantId);
  if (!snapshot.isActive) return 0;
  const remaining = snapshot.usage.monthlyExecutions.remaining;
  if (remaining <= 0 || !drainHandler) return 0;
  const items = popQueuedTenantAutomations(tenantId, Math.min(remaining, 25));
  for (const item of items) {
    try {
      drainHandler(item);
    } catch (err) {
      console.warn('[SubscriptionEntitlement] Failed draining queued automation:', err);
    }
  }
  return items.length;
}

export function checkDowngradeCompatibility(
  store: AppStoreData,
  tenantId: string,
  targetPlanId: SubscriptionPlanId
): DowngradeCompatibilityReport {
  const targetPlan = getEffectivePlanConfig(targetPlanId);
  const currentUsage = getUsageSummary(store, tenantId);
  const keys: SubscriptionResourceKey[] = [
    'teamMembers',
    'activeWorkflows',
    'monthlyExecutions',
    'connectedSocialAccounts',
    'pipelines',
    'bookingPages',
    'aiSystemPromptWords',
    'aiActions',
  ];

  const warnings: DowngradeCompatibilityItem[] = [];
  for (const key of keys) {
    const used = currentUsage[key].used;
    const targetLimit = targetPlan.limits[key];
    if (used > targetLimit) {
      warnings.push({
        resource: key,
        labelEn: SUBSCRIPTION_RESOURCE_META[key].labelEn,
        labelAr: SUBSCRIPTION_RESOURCE_META[key].labelAr,
        currentUsed: used,
        targetLimit,
        overBy: used - targetLimit,
      });
    }
  }

  return {
    compatible: warnings.length === 0,
    targetPlanId,
    warnings,
  };
}

function syncTenantProjection(tenant: Tenant | undefined, record: TenantSubscriptionRecord): void {
  if (!tenant) return;
  const plan = getEffectivePlanConfig(record.planId);
  tenant.plan = plan.name;
  tenant.aiActionLimit = plan.limits.aiActions as 5 | 10 | 20;
  tenant.status = record.status === 'SUSPENDED' ? 'suspended' : 'active';
}

export interface AdminActorMeta {
  userId: string;
  name: string;
  role: string;
}

function recordAuditAndNotify(
  store: AppStoreData,
  tenant: Tenant | undefined,
  entry: Omit<SubscriptionAuditLogEntry, 'id' | 'timestamp' | 'workspaceName'>,
  notification?: {
    eventType: string;
    priority: 'normal' | 'high' | 'urgent';
    important: boolean;
    title: string;
    message: string;
  }
): SubscriptionAuditLogEntry {
  const nowIso = new Date().toISOString();
  const fullEntry: SubscriptionAuditLogEntry = {
    ...entry,
    id: `sublog_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    workspaceName: tenant?.name || entry.tenantId,
    timestamp: nowIso,
  };
  appendSubscriptionAuditLog(fullEntry);

  if (notification) {
    const admins = resolveTenantAdmins(store, entry.tenantId);
    for (const admin of admins) {
      createNotification({
        tenantId: entry.tenantId,
        userId: admin.id,
        recipientEmail: admin.email,
        store,
        eventType: notification.eventType,
        sourceModule: 'billing',
        category: 'billing',
        priority: notification.priority,
        important: notification.important,
        title: notification.title,
        message: notification.message,
        entityType: 'subscription',
        entityId: entry.tenantId,
        actionPage: 'settings',
        actionUrl: '/settings?tab=subscription',
        actorName: entry.adminName,
        dedupeKey: `sub:${fullEntry.id}:${admin.id}`,
      });
    }
  }
  return fullEntry;
}

export function assignOrUpdateTenantSubscription(
  store: AppStoreData,
  tenantId: string,
  input: {
    planId: SubscriptionPlanId;
    startDate: string;
    expirationDate: string;
    status?: SubscriptionStatus;
    note?: string;
  },
  actor: AdminActorMeta
): {
  snapshot: SubscriptionEntitlementSnapshot;
  compatibility: DowngradeCompatibilityReport;
  auditEntry: SubscriptionAuditLogEntry;
} {
  const startMs = Date.parse(input.startDate);
  const expMs = Date.parse(input.expirationDate);
  if (!Number.isFinite(startMs) || !Number.isFinite(expMs)) {
    throw new Error('Valid startDate and expirationDate are required.');
  }
  if (expMs < startMs) {
    throw new Error('Expiration date cannot be earlier than start date.');
  }

  const tenant = store.tenants.find((t) => t.id === tenantId);
  if (!tenant) {
    throw new Error('Workspace not found.');
  }

  const existing = ensureTenantSubscription(store, tenantId);
  const previousPlan = existing.planId;
  const previousStatus = getEffectiveStatus(existing);
  const compatibility = checkDowngradeCompatibility(store, tenantId, input.planId);

  const nowIso = new Date().toISOString();
  const nextStatus: SubscriptionStatus =
    input.status === 'SUSPENDED'
      ? 'SUSPENDED'
      : Date.now() > expMs
        ? 'EXPIRED'
        : 'ACTIVE';

  existing.planId = input.planId;
  existing.startDate = new Date(startMs).toISOString();
  existing.expirationDate = new Date(expMs).toISOString();
  existing.status = nextStatus;
  if (input.note !== undefined) existing.adminNotes = input.note.trim();
  existing.assignedByUserId = actor.userId;
  existing.assignedByName = actor.name;
  existing.updatedAt = nowIso;

  syncTenantProjection(tenant, existing);
  scheduleSubscriptionPersist();

  const plan = getEffectivePlanConfig(input.planId);
  const operationType: SubscriptionAuditOperationType =
    previousPlan === input.planId ? 'update_dates' : 'change_plan';

  const auditEntry = recordAuditAndNotify(
    store,
    tenant,
    {
      operationType,
      tenantId,
      previousPlan,
      newPlan: input.planId,
      previousStatus,
      newStatus: nextStatus,
      startDate: existing.startDate,
      expirationDate: existing.expirationDate,
      adminUserId: actor.userId,
      adminName: actor.name,
      adminRole: actor.role,
      note: input.note?.trim() || undefined,
    },
    {
      eventType: 'subscription.plan_changed',
      priority: compatibility.compatible ? 'normal' : 'high',
      important: true,
      title: `${plan.name} Subscription Updated`,
      message: compatibility.compatible
        ? `MARKA administration set your workspace subscription to ${plan.name} (${nextStatus}), valid until ${existing.expirationDate.slice(0, 10)}.`
        : `MARKA administration assigned your workspace to ${plan.name}. Some existing resources currently exceed the new plan limits and are preserved safely; review usage in Subscription Settings.`,
    }
  );

  drainQueuedAutomationsForTenant(store, tenantId);
  const snapshot = getTenantEntitlementSnapshot(store, tenantId);
  return { snapshot, compatibility, auditEntry };
}

export function extendTenantSubscription(
  store: AppStoreData,
  tenantId: string,
  input: { newExpirationDate?: string; extendDays?: number; note?: string },
  actor: AdminActorMeta
): { snapshot: SubscriptionEntitlementSnapshot; auditEntry: SubscriptionAuditLogEntry } {
  const tenant = store.tenants.find((t) => t.id === tenantId);
  if (!tenant) throw new Error('Workspace not found.');

  const existing = ensureTenantSubscription(store, tenantId);
  const previousStatus = getEffectiveStatus(existing);
  const currentExpMs = Date.parse(existing.expirationDate);
  const baseMs = Number.isFinite(currentExpMs) && currentExpMs > Date.now() ? currentExpMs : Date.now();

  let targetExpIso: string;
  if (input.newExpirationDate) {
    const parsed = Date.parse(input.newExpirationDate);
    if (!Number.isFinite(parsed)) throw new Error('Invalid expiration date.');
    if (parsed < Date.parse(existing.startDate)) {
      throw new Error('Expiration date cannot be earlier than start date.');
    }
    targetExpIso = new Date(parsed).toISOString();
  } else {
    const days = Math.max(1, Math.min(3650, Math.round(Number(input.extendDays) || 30)));
    targetExpIso = new Date(baseMs + days * 24 * 60 * 60 * 1000).toISOString();
  }

  existing.expirationDate = targetExpIso;
  if (existing.status === 'EXPIRED' && Date.parse(targetExpIso) >= Date.now()) {
    existing.status = 'ACTIVE';
  }
  if (input.note !== undefined) existing.adminNotes = input.note.trim();
  existing.assignedByUserId = actor.userId;
  existing.assignedByName = actor.name;
  existing.updatedAt = new Date().toISOString();

  syncTenantProjection(tenant, existing);
  scheduleSubscriptionPersist();

  const auditEntry = recordAuditAndNotify(
    store,
    tenant,
    {
      operationType: 'extend',
      tenantId,
      previousPlan: existing.planId,
      newPlan: existing.planId,
      previousStatus,
      newStatus: getEffectiveStatus(existing),
      startDate: existing.startDate,
      expirationDate: existing.expirationDate,
      adminUserId: actor.userId,
      adminName: actor.name,
      adminRole: actor.role,
      note: input.note?.trim() || undefined,
    },
    {
      eventType: 'subscription.extended',
      priority: 'normal',
      important: false,
      title: 'Subscription Extended',
      message: `Your workspace subscription has been extended through ${existing.expirationDate.slice(0, 10)}.`,
    }
  );

  drainQueuedAutomationsForTenant(store, tenantId);
  return { snapshot: getTenantEntitlementSnapshot(store, tenantId), auditEntry };
}

export function suspendTenantSubscription(
  store: AppStoreData,
  tenantId: string,
  note: string | undefined,
  actor: AdminActorMeta
): { snapshot: SubscriptionEntitlementSnapshot; auditEntry: SubscriptionAuditLogEntry } {
  const tenant = store.tenants.find((t) => t.id === tenantId);
  if (!tenant) throw new Error('Workspace not found.');

  const existing = ensureTenantSubscription(store, tenantId);
  const previousStatus = getEffectiveStatus(existing);
  existing.status = 'SUSPENDED';
  if (note !== undefined) existing.adminNotes = note.trim();
  existing.updatedAt = new Date().toISOString();

  syncTenantProjection(tenant, existing);
  scheduleSubscriptionPersist();

  const auditEntry = recordAuditAndNotify(
    store,
    tenant,
    {
      operationType: 'suspend',
      tenantId,
      previousPlan: existing.planId,
      newPlan: existing.planId,
      previousStatus,
      newStatus: 'SUSPENDED',
      startDate: existing.startDate,
      expirationDate: existing.expirationDate,
      adminUserId: actor.userId,
      adminName: actor.name,
      adminRole: actor.role,
      note: note?.trim() || undefined,
    },
    {
      eventType: 'subscription.suspended',
      priority: 'urgent',
      important: true,
      title: 'Subscription Suspended',
      message: 'This workspace subscription has been suspended by MARKA administration. Existing data remains preserved. Contact MARKA support for assistance.',
    }
  );

  return { snapshot: getTenantEntitlementSnapshot(store, tenantId), auditEntry };
}

export function reactivateTenantSubscription(
  store: AppStoreData,
  tenantId: string,
  input: { expirationDate?: string; note?: string },
  actor: AdminActorMeta
): { snapshot: SubscriptionEntitlementSnapshot; auditEntry: SubscriptionAuditLogEntry } {
  const tenant = store.tenants.find((t) => t.id === tenantId);
  if (!tenant) throw new Error('Workspace not found.');

  const existing = ensureTenantSubscription(store, tenantId);
  const previousStatus = getEffectiveStatus(existing);
  if (input.expirationDate) {
    const parsed = Date.parse(input.expirationDate);
    if (!Number.isFinite(parsed)) throw new Error('Invalid expiration date.');
    existing.expirationDate = new Date(parsed).toISOString();
  } else if (Date.parse(existing.expirationDate) <= Date.now()) {
    existing.expirationDate = addDaysIso(new Date().toISOString(), 30);
  }

  existing.status = Date.parse(existing.expirationDate) > Date.now() ? 'ACTIVE' : 'EXPIRED';
  if (input.note !== undefined) existing.adminNotes = input.note.trim();
  existing.updatedAt = new Date().toISOString();

  syncTenantProjection(tenant, existing);
  scheduleSubscriptionPersist();

  const auditEntry = recordAuditAndNotify(
    store,
    tenant,
    {
      operationType: 'reactivate',
      tenantId,
      previousPlan: existing.planId,
      newPlan: existing.planId,
      previousStatus,
      newStatus: getEffectiveStatus(existing),
      startDate: existing.startDate,
      expirationDate: existing.expirationDate,
      adminUserId: actor.userId,
      adminName: actor.name,
      adminRole: actor.role,
      note: input.note?.trim() || undefined,
    },
    {
      eventType: 'subscription.reactivated',
      priority: 'high',
      important: true,
      title: 'Subscription Reactivated',
      message: `Your workspace subscription is now active through ${existing.expirationDate.slice(0, 10)}.`,
    }
  );

  drainQueuedAutomationsForTenant(store, tenantId);
  return { snapshot: getTenantEntitlementSnapshot(store, tenantId), auditEntry };
}

export function updateTenantSubscriptionNote(
  store: AppStoreData,
  tenantId: string,
  note: string,
  actor: AdminActorMeta
): { snapshot: SubscriptionEntitlementSnapshot; auditEntry: SubscriptionAuditLogEntry } {
  const tenant = store.tenants.find((t) => t.id === tenantId);
  if (!tenant) throw new Error('Workspace not found.');
  const existing = ensureTenantSubscription(store, tenantId);
  existing.adminNotes = note.trim();
  existing.updatedAt = new Date().toISOString();
  scheduleSubscriptionPersist();

  const auditEntry = recordAuditAndNotify(store, tenant, {
    operationType: 'update_note',
    tenantId,
    previousPlan: existing.planId,
    newPlan: existing.planId,
    previousStatus: existing.status,
    newStatus: existing.status,
    startDate: existing.startDate,
    expirationDate: existing.expirationDate,
    adminUserId: actor.userId,
    adminName: actor.name,
    adminRole: actor.role,
    note: existing.adminNotes,
  });

  return { snapshot: getTenantEntitlementSnapshot(store, tenantId), auditEntry };
}

export function updatePlanDisplayPricing(
  planId: SubscriptionPlanId,
  input: { usdPriceMonthly?: number; egpPriceMonthly?: number; note?: string },
  actor: AdminActorMeta
): SubscriptionPlanConfig {
  const state = getSubscriptionState();
  const prev = buildEffectivePlanConfig(planId, state.planPricingOverrides);

  const nextUsd =
    input.usdPriceMonthly !== undefined ? Number(input.usdPriceMonthly) : prev.usdPriceMonthly;
  const nextEgp =
    input.egpPriceMonthly !== undefined ? Number(input.egpPriceMonthly) : prev.egpPriceMonthly;

  if (!Number.isFinite(nextUsd) || nextUsd < 0 || !Number.isFinite(nextEgp) || nextEgp < 0) {
    throw new Error('Plan display prices must be non-negative numbers.');
  }

  state.planPricingOverrides[planId] = {
    usdPriceMonthly: Math.round(nextUsd * 100) / 100,
    egpPriceMonthly: Math.round(nextEgp * 100) / 100,
  };
  scheduleSubscriptionPersist();

  appendSubscriptionAuditLog({
    id: `sublog_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    operationType: 'update_pricing',
    tenantId: 'platform',
    workspaceName: `Plan Pricing (${prev.name})`,
    previousPlan: planId,
    newPlan: planId,
    adminUserId: actor.userId,
    adminName: actor.name,
    adminRole: actor.role,
    note:
      input.note?.trim() ||
      `Updated ${prev.name} display prices to $${nextUsd}/month and ${nextEgp} EGP/month (independent display values)`,
    timestamp: new Date().toISOString(),
  });

  return getEffectivePlanConfig(planId);
}
