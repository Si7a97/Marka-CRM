import fs from 'node:fs';
import path from 'node:path';
import type {
  SubscriptionAuditLogEntry,
  SubscriptionPlanId,
  TenantSubscriptionRecord,
} from '../../src/types.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import { resolvePersistencePaths } from '../persistence.ts';
import type { PlanPricingOverride } from './subscriptionConfig.ts';

const META_SUBSCRIPTIONS_KEY = 'marka_subscriptions_v1';
const MAX_AUDIT_LOGS = 2000;
const MAX_DEDUPE_KEYS_PER_TENANT = 1500;
const MAX_QUEUED_PER_TENANT = 500;

export interface TenantExecutionCycleUsage {
  cycleKey: string;
  count: number;
  countedKeys: string[];
  updatedAt: string;
}

export interface QueuedAutomationRunRecord {
  id: string;
  tenantId: string;
  eventType: string;
  payload: Record<string, unknown>;
  reason: 'monthly_limit_reached' | 'subscription_expired' | 'subscription_suspended';
  enqueuedAt: string;
}

export interface PersistedSubscriptionState {
  version: 1;
  planPricingOverrides: Partial<Record<SubscriptionPlanId, PlanPricingOverride>>;
  subscriptions: Record<string, TenantSubscriptionRecord>;
  executionUsage: Record<string, TenantExecutionCycleUsage>;
  queuedAutomations: Record<string, QueuedAutomationRunRecord[]>;
  auditLogs: SubscriptionAuditLogEntry[];
  notifiedKeys: Record<string, string>;
}

const DEFAULT_STATE: PersistedSubscriptionState = {
  version: 1,
  planPricingOverrides: {},
  subscriptions: {},
  executionUsage: {},
  queuedAutomations: {},
  auditLogs: [],
  notifiedKeys: {},
};

let state: PersistedSubscriptionState = structuredClone(DEFAULT_STATE);
let hydrated = false;
let pendingWrite: Promise<void> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function getJsonFallbackPath(): string {
  const paths = resolvePersistencePaths();
  return path.join(path.dirname(paths.storeFile), 'subscriptions_meta.json');
}

export async function hydrateSubscriptionStore(): Promise<void> {
  if (hydrated) return;
  try {
    let saved: Partial<PersistedSubscriptionState> | null = null;
    if (isPostgresConfigured()) {
      saved = await getAppMeta<PersistedSubscriptionState>(META_SUBSCRIPTIONS_KEY);
    } else {
      const file = getJsonFallbackPath();
      if (fs.existsSync(file)) {
        saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<PersistedSubscriptionState>;
      }
    }
    if (saved && typeof saved === 'object') {
      state = {
        version: 1,
        planPricingOverrides: saved.planPricingOverrides || {},
        subscriptions: saved.subscriptions || {},
        executionUsage: saved.executionUsage || {},
        queuedAutomations: saved.queuedAutomations || {},
        auditLogs: Array.isArray(saved.auditLogs) ? saved.auditLogs.slice(0, MAX_AUDIT_LOGS) : [],
        notifiedKeys: saved.notifiedKeys || {},
      };
    }
    hydrated = true;
  } catch (err) {
    console.warn('[SubscriptionStore] Hydration warning:', err);
    hydrated = true;
  }
}

async function persistNow(): Promise<void> {
  const snapshot: PersistedSubscriptionState = {
    version: 1,
    planPricingOverrides: state.planPricingOverrides,
    subscriptions: state.subscriptions,
    executionUsage: state.executionUsage,
    queuedAutomations: state.queuedAutomations,
    auditLogs: state.auditLogs.slice(0, MAX_AUDIT_LOGS),
    notifiedKeys: state.notifiedKeys,
  };
  if (isPostgresConfigured()) {
    await saveAppMeta(META_SUBSCRIPTIONS_KEY, snapshot);
  } else {
    const file = getJsonFallbackPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(snapshot), 'utf8');
  }
}

export function scheduleSubscriptionPersist(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    pendingWrite = persistNow().catch((err) => {
      console.warn('[SubscriptionStore] Persist warning:', err);
    });
  }, 150);
}

export async function flushSubscriptionStore(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingWrite) {
    await pendingWrite.catch(() => {});
  }
  await persistNow().catch((err) => {
    console.warn('[SubscriptionStore] Flush warning:', err);
  });
}

export function getSubscriptionState(): PersistedSubscriptionState {
  return state;
}

export function appendSubscriptionAuditLog(entry: SubscriptionAuditLogEntry): void {
  state.auditLogs.unshift(entry);
  if (state.auditLogs.length > MAX_AUDIT_LOGS) {
    state.auditLogs = state.auditLogs.slice(0, MAX_AUDIT_LOGS);
  }
  scheduleSubscriptionPersist();
}

export function listSubscriptionAuditLogs(filters?: {
  tenantId?: string;
  limit?: number;
}): SubscriptionAuditLogEntry[] {
  const tenantId = filters?.tenantId?.trim();
  const limit = Math.min(500, Math.max(1, Number(filters?.limit) || 100));
  const filtered = tenantId
    ? state.auditLogs.filter((l) => l.tenantId === tenantId)
    : state.auditLogs;
  return filtered.slice(0, limit);
}

export function trimCycleCountedKeys(usage: TenantExecutionCycleUsage): void {
  if (usage.countedKeys.length > MAX_DEDUPE_KEYS_PER_TENANT) {
    usage.countedKeys = usage.countedKeys.slice(-MAX_DEDUPE_KEYS_PER_TENANT);
  }
}

export function enqueueTenantAutomation(item: QueuedAutomationRunRecord): void {
  if (!state.queuedAutomations[item.tenantId]) {
    state.queuedAutomations[item.tenantId] = [];
  }
  const q = state.queuedAutomations[item.tenantId];
  q.push(item);
  if (q.length > MAX_QUEUED_PER_TENANT) {
    state.queuedAutomations[item.tenantId] = q.slice(-MAX_QUEUED_PER_TENANT);
  }
  scheduleSubscriptionPersist();
}

export function popQueuedTenantAutomations(tenantId: string, maxItems = 50): QueuedAutomationRunRecord[] {
  const q = state.queuedAutomations[tenantId];
  if (!Array.isArray(q) || q.length === 0) return [];
  const popped = q.splice(0, maxItems);
  if (q.length === 0) {
    delete state.queuedAutomations[tenantId];
  }
  scheduleSubscriptionPersist();
  return popped;
}

export function getQueuedTenantAutomationCount(tenantId: string): number {
  return state.queuedAutomations[tenantId]?.length || 0;
}

export function resetSubscriptionStoreForTests(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  state = structuredClone(DEFAULT_STATE);
  hydrated = true;
}
