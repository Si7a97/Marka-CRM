import crypto from 'node:crypto';
import type {
  AIAgent,
  AIAgentHealthEntry,
  AIAutoReplyJob,
  AIHealthResponse,
  AIOperationalStatus,
  AppStoreData,
  Contact,
  Conversation,
  GroupReplyQuoteTarget,
  Message,
  WhatsAppSessionStatus,
} from '../../src/types.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import { resolveConversationAIStatus } from '../outgoingDispatcher.ts';
import {
  getAIStoreLastPersistError,
  getAgentRuntimeConfig,
  isAIEngineStoreHydrated,
  listAIExecutionLogs,
  listTenantProviders,
} from './aiStore.ts';
import { getGroupLiveReplySummary, isGroupLiveReplyHydrated } from './groupLiveReply.ts';
import { isAgentEligibleForChannel } from './conversationEngine.ts';

const META_AUTO_REPLY_QUEUE = 'autorebh_ai_autoreply_queue_v1';
const MAX_STORED_JOBS = 1500;
const MAX_IDEMPOTENCY_KEYS = 5000;
const DEFAULT_LEASE_MS = 600_000;
const DEFAULT_MAX_ATTEMPTS = 3;

const instanceId = `aiw_${crypto.randomBytes(6).toString('hex')}`;

interface TenantQueueTelemetry {
  lastReceivedEventAt?: string;
  lastSuccessfulExecutionAt?: string;
  lastError?: string;
  lastErrorAt?: string;
}

export interface PersistedAIAutoReplyQueueState {
  jobs: AIAutoReplyJob[];
  idempotency: Record<string, { status: string; jobId: string; at: string }>;
  nextSequences: Record<string, number>;
  tenantTelemetry: Record<string, TenantQueueTelemetry>;
}

const state: PersistedAIAutoReplyQueueState = {
  jobs: [],
  idempotency: {},
  nextSequences: {},
  tenantTelemetry: {},
};

let hydrated = false;
let recoveredJobsOnBoot = 0;
let lastSweepAt: string | undefined;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistInFlight: Promise<void> | null = null;
let persistDirty = false;
let drainPromise: Promise<void> | null = null;
let lastPersistError: string | null = null;

// Optional storage adapter override for deterministic unit tests (without requiring real Postgres)
let storageAdapter: {
  load: () => Promise<PersistedAIAutoReplyQueueState | null>;
  save: (snapshot: PersistedAIAutoReplyQueueState) => Promise<void>;
} | null = null;

export function setAIAutoReplyQueueStorageAdapterForTests(
  adapter: {
    load: () => Promise<PersistedAIAutoReplyQueueState | null>;
    save: (snapshot: PersistedAIAutoReplyQueueState) => Promise<void>;
  } | null
): void {
  storageAdapter = adapter;
}

function canPersist(): boolean {
  return Boolean(storageAdapter) || isPostgresConfigured();
}

function cloneSnapshot(): PersistedAIAutoReplyQueueState {
  return {
    jobs: state.jobs.map((j) => ({ ...j })),
    idempotency: { ...state.idempotency },
    nextSequences: { ...state.nextSequences },
    tenantTelemetry: Object.fromEntries(
      Object.entries(state.tenantTelemetry).map(([k, v]) => [k, { ...v }])
    ),
  };
}

function trimStateBounds(): void {
  if (state.jobs.length > MAX_STORED_JOBS) {
    const active = state.jobs.filter((j) => j.status === 'pending' || j.status === 'processing');
    const finished = state.jobs
      .filter((j) => j.status !== 'pending' && j.status !== 'processing')
      .slice(-(MAX_STORED_JOBS - Math.min(active.length, MAX_STORED_JOBS)));
    state.jobs = [...finished, ...active].slice(-MAX_STORED_JOBS);
  }
  const keys = Object.keys(state.idempotency);
  if (keys.length > MAX_IDEMPOTENCY_KEYS) {
    const sorted = keys.sort(
      (a, b) => Date.parse(state.idempotency[a].at) - Date.parse(state.idempotency[b].at)
    );
    const removeCount = keys.length - MAX_IDEMPOTENCY_KEYS;
    for (let i = 0; i < removeCount; i++) {
      delete state.idempotency[sorted[i]];
    }
  }
}

function doSaveNow(): Promise<void> {
  if (!canPersist()) return Promise.resolve();
  if (persistInFlight) {
    persistDirty = true;
    return persistInFlight;
  }
  persistDirty = false;
  trimStateBounds();
  const snapshot = cloneSnapshot();
  const saveOp = storageAdapter
    ? storageAdapter.save(snapshot)
    : saveAppMeta(META_AUTO_REPLY_QUEUE, snapshot);
  const p = saveOp
    .then(() => {
      lastPersistError = null;
    })
    .catch((err) => {
      lastPersistError = err instanceof Error ? err.message : String(err);
      console.warn('[AIAutoReplyQueue] Persist warning:', lastPersistError);
    })
    .finally(() => {
      persistInFlight = null;
      if (persistDirty) {
        schedulePersist(false);
      }
    });
  persistInFlight = p;
  return p;
}

function schedulePersist(immediate = false): void {
  if (!canPersist()) return;
  if (immediate) {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    void doSaveNow();
    return;
  }
  if (!persistTimer) {
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void doSaveNow();
    }, 100);
    if (typeof persistTimer.unref === 'function') persistTimer.unref();
  }
}

export async function flushAIAutoReplyQueue(): Promise<void> {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
    persistDirty = true;
  }
  if (!canPersist()) return;
  if (persistInFlight) await persistInFlight;
  if (persistDirty) await doSaveNow();
}

export function getAIAutoReplyWorkerInstanceId(): string {
  return instanceId;
}

export function isAIAutoReplyQueueHydrated(): boolean {
  return hydrated || !canPersist();
}

export async function hydrateAIAutoReplyQueue(): Promise<{ recovered: number }> {
  if (!canPersist()) {
    hydrated = true;
    return { recovered: 0 };
  }
  try {
    const saved = storageAdapter
      ? await storageAdapter.load()
      : await getAppMeta<PersistedAIAutoReplyQueueState>(META_AUTO_REPLY_QUEUE);
    if (saved && typeof saved === 'object') {
      state.jobs = Array.isArray(saved.jobs) ? saved.jobs : [];
      state.idempotency =
        saved.idempotency && typeof saved.idempotency === 'object' ? saved.idempotency : {};
      state.nextSequences =
        saved.nextSequences && typeof saved.nextSequences === 'object' ? saved.nextSequences : {};
      state.tenantTelemetry =
        saved.tenantTelemetry && typeof saved.tenantTelemetry === 'object'
          ? saved.tenantTelemetry
          : {};

      // Restart recovery: safely return orphaned processing jobs back to pending
      // (persistent idempotency + outgoingDispatcher idempotency prevent duplicate replies)
      const nowIso = new Date().toISOString();
      let recovered = 0;
      for (const job of state.jobs) {
        if (job.status === 'processing') {
          const alreadyDone = state.idempotency[job.idempotencyKey]?.status === 'completed';
          if (alreadyDone) {
            job.status = 'completed';
            job.completedAt = nowIso;
          } else {
            job.status = 'pending';
            job.leaseOwner = undefined;
            job.leaseExpiresAt = undefined;
            job.nextRunAt = nowIso;
            recovered += 1;
          }
          job.updatedAt = nowIso;
        }
      }
      recoveredJobsOnBoot = recovered;
      if (recovered > 0) {
        schedulePersist(true);
        console.info(`[AIAutoReplyQueue] Recovered ${recovered} pending job(s) after restart.`);
      }
    }
    hydrated = true;
    return { recovered: recoveredJobsOnBoot };
  } catch (err) {
    lastPersistError = err instanceof Error ? err.message : String(err);
    console.warn('[AIAutoReplyQueue] Hydration warning:', lastPersistError);
    return { recovered: 0 };
  }
}

export function recordTenantAIEventReceived(tenantId: string, atIso = new Date().toISOString()): void {
  if (!state.tenantTelemetry[tenantId]) {
    state.tenantTelemetry[tenantId] = {};
  }
  state.tenantTelemetry[tenantId].lastReceivedEventAt = atIso;
  schedulePersist(false);
}

export function recordTenantAIExecutionSuccess(tenantId: string, atIso = new Date().toISOString()): void {
  if (!state.tenantTelemetry[tenantId]) {
    state.tenantTelemetry[tenantId] = {};
  }
  state.tenantTelemetry[tenantId].lastSuccessfulExecutionAt = atIso;
  schedulePersist(false);
}

export function recordTenantAIError(tenantId: string, errorMessage: string, atIso = new Date().toISOString()): void {
  if (!state.tenantTelemetry[tenantId]) {
    state.tenantTelemetry[tenantId] = {};
  }
  state.tenantTelemetry[tenantId].lastError = errorMessage.slice(0, 400);
  state.tenantTelemetry[tenantId].lastErrorAt = atIso;
  schedulePersist(false);
}

export interface EnqueueAIAutoReplyInput {
  tenantId: string;
  sessionId?: string;
  agent: AIAgent;
  conversation: Conversation;
  contact?: Contact;
  channel: 'whatsapp_private' | 'whatsapp_group';
  message: Message;
  idempotencyKey?: string;
  quotedTarget?: GroupReplyQuoteTarget;
  ownAccountJid?: string;
  ownPhoneNumber?: string;
  maxAttempts?: number;
}

export function enqueueAIAutoReplyJob(input: EnqueueAIAutoReplyInput): {
  enqueued: boolean;
  reason?: string;
  job?: AIAutoReplyJob;
} {
  const nowIso = new Date().toISOString();
  recordTenantAIEventReceived(input.tenantId, nowIso);

  if (!isAgentEligibleForChannel(input.tenantId, input.agent, input.channel)) {
    return {
      enqueued: false,
      reason:
        input.agent.status === 'disabled'
          ? 'agent_disabled'
          : input.agent.status === 'paused'
            ? 'agent_paused'
            : 'agent_channel_disabled',
    };
  }

  const aiStatus = resolveConversationAIStatus(input.conversation, input.agent);
  if (aiStatus !== 'active') {
    return { enqueued: false, reason: `conversation_ai_${aiStatus}` };
  }

  const idempotencyKey =
    input.idempotencyKey ||
    `wa_ai:${input.tenantId}:${input.conversation.id}:${input.message.externalMessageId || input.message.id}`;

  const existingIdemp = state.idempotency[idempotencyKey];
  if (existingIdemp) {
    const existingJob = state.jobs.find((j) => j.id === existingIdemp.jobId);
    return { enqueued: false, reason: 'duplicate_event', job: existingJob };
  }

  const convKey = `${input.tenantId}:${input.conversation.id}`;
  const seq = (state.nextSequences[convKey] || 0) + 1;
  state.nextSequences[convKey] = seq;

  const job: AIAutoReplyJob = {
    id: `aijob_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    tenantId: input.tenantId,
    sessionId: input.sessionId,
    agentId: input.agent.id,
    conversationId: input.conversation.id,
    contactId: input.contact?.id,
    channel: input.channel,
    messageId: input.message.id,
    externalMessageId: input.message.externalMessageId || input.message.id,
    idempotencyKey,
    senderJid: input.message.senderJid,
    senderName: input.message.senderName || 'Customer',
    senderType: input.message.senderType,
    messageType: input.message.messageType,
    content: input.message.content || '',
    transcription: input.message.transcription,
    hasMedia: Boolean(input.message.media),
    replyToMessageId: input.message.replyToMessageId,
    quotedMessageContent: input.message.quotedMessageContent,
    quotedSenderJid: input.message.quotedSenderJid,
    quotedFromMe: input.message.quotedFromMe,
    mentionedJids: input.message.mentionedJids,
    quotedTarget: input.quotedTarget,
    ownAccountJid: input.ownAccountJid,
    ownPhoneNumber: input.ownPhoneNumber,
    sequenceNumber: seq,
    status: 'pending',
    attempts: 0,
    maxAttempts: Math.max(1, Math.min(6, input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)),
    nextRunAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  state.jobs.push(job);
  state.idempotency[idempotencyKey] = { status: 'queued', jobId: job.id, at: nowIso };
  schedulePersist(true);
  return { enqueued: true, job };
}

export function listAIAutoReplyJobs(
  tenantId: string,
  status?: AIAutoReplyJob['status'],
  limit = 100
): AIAutoReplyJob[] {
  return state.jobs
    .filter((j) => j.tenantId === tenantId && (!status || j.status === status))
    .slice(-Math.min(200, Math.max(1, limit)))
    .reverse();
}

export interface ProcessAIAutoReplyRunnerDeps {
  store: AppStoreData;
  isTenantConnected?: (tenantId: string) => boolean;
  executeJob: (params: {
    job: AIAutoReplyJob;
    agent: AIAgent;
    conversation: Conversation;
    contact?: Contact;
  }) => Promise<{
    outgoingMessageId?: string;
    skipped?: boolean;
    skipReason?: string;
    error?: string;
    retryable?: boolean;
  }>;
}

export interface ProcessAIAutoReplySummary {
  processed: number;
  completed: number;
  deferred: number;
  skipped: number;
  failed: number;
  retried: number;
}

/**
 * Drains due durable AI Auto-Reply jobs in strict per-conversation FIFO order.
 * Enforces:
 * - Active agent status & channel eligibility at execution time (pause/disable stops queued jobs immediately)
 * - Persistent idempotency & lease expiry recovery (prevents duplicate replies across restarts/workers)
 * - Tenant isolation (jobs only resolve conversations/contacts/agents matching job.tenantId)
 * - WhatsApp socket readiness (defers while disconnected instead of dropping events)
 */
export async function processDueAIAutoReplyJobs(
  deps: ProcessAIAutoReplyRunnerDeps,
  options: { tenantId?: string; maxJobs?: number; leaseMs?: number } = {}
): Promise<ProcessAIAutoReplySummary> {
  const summary: ProcessAIAutoReplySummary = {
    processed: 0,
    completed: 0,
    deferred: 0,
    skipped: 0,
    failed: 0,
    retried: 0,
  };

  if (drainPromise) {
    await drainPromise;
    return summary;
  }

  const run = async () => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    const maxJobs = options.maxJobs ?? 20;
    lastSweepAt = nowIso;

    // Recover any expired leases before selecting due jobs
    let leaseRecovered = false;
    for (const j of state.jobs) {
      if (j.status === 'processing' && j.leaseExpiresAt && Date.parse(j.leaseExpiresAt) <= nowMs) {
        if (state.idempotency[j.idempotencyKey]?.status === 'completed') {
          j.status = 'completed';
          j.completedAt = nowIso;
        } else {
          j.status = 'pending';
          j.leaseOwner = undefined;
          j.leaseExpiresAt = undefined;
          j.nextRunAt = nowIso;
        }
        j.updatedAt = nowIso;
        leaseRecovered = true;
      }
    }
    if (leaseRecovered) {
      schedulePersist(true);
    }

    const due = state.jobs
      .filter(
        (j) =>
          j.status === 'pending' &&
          (!options.tenantId || j.tenantId === options.tenantId) &&
          Date.parse(j.nextRunAt) <= nowMs
      )
      .sort((a, b) => a.sequenceNumber - b.sequenceNumber || Date.parse(a.createdAt) - Date.parse(b.createdAt));

    // Only one earliest job per conversation at a time for FIFO ordering
    const seenConvs = new Set<string>();
    const candidates: AIAutoReplyJob[] = [];
    for (const j of due) {
      const key = `${j.tenantId}:${j.conversationId}`;
      if (seenConvs.has(key)) continue;
      seenConvs.add(key);
      candidates.push(j);
      if (candidates.length >= maxJobs) break;
    }

    for (const job of candidates) {
      if (state.idempotency[job.idempotencyKey]?.status === 'completed') {
        job.status = 'completed';
        job.skipReason = 'already_completed_idempotent';
        job.completedAt = new Date().toISOString();
        job.updatedAt = job.completedAt;
        schedulePersist(true);
        summary.skipped += 1;
        summary.processed += 1;
        continue;
      }

      const conv = deps.store.conversations.find(
        (c) => c.id === job.conversationId && c.tenantId === job.tenantId
      );
      const agent = deps.store.aiAgents.find(
        (a) => a.id === job.agentId && a.tenantId === job.tenantId
      );
      const contact = job.contactId
        ? deps.store.contacts.find((c) => c.id === job.contactId && c.tenantId === job.tenantId)
        : conv?.contactId
          ? deps.store.contacts.find((c) => c.id === conv.contactId && c.tenantId === job.tenantId)
          : undefined;

      if (!conv || !agent || !isAgentEligibleForChannel(job.tenantId, agent, job.channel)) {
        job.status = 'skipped';
        job.skipReason = !conv
          ? 'conversation_missing'
          : !agent
            ? 'agent_missing'
            : agent.status === 'disabled'
              ? 'agent_disabled'
              : agent.status === 'paused'
                ? 'agent_paused'
                : 'agent_channel_disabled';
        job.updatedAt = new Date().toISOString();
        job.completedAt = job.updatedAt;
        state.idempotency[job.idempotencyKey] = {
          status: 'skipped',
          jobId: job.id,
          at: job.updatedAt,
        };
        schedulePersist(true);
        summary.skipped += 1;
        summary.processed += 1;
        continue;
      }

      const aiStatus = resolveConversationAIStatus(conv, agent);
      if (aiStatus !== 'active') {
        job.status = 'skipped';
        job.skipReason = `conversation_ai_${aiStatus}`;
        job.updatedAt = new Date().toISOString();
        job.completedAt = job.updatedAt;
        state.idempotency[job.idempotencyKey] = {
          status: 'skipped',
          jobId: job.id,
          at: job.updatedAt,
        };
        schedulePersist(true);
        summary.skipped += 1;
        summary.processed += 1;
        continue;
      }

      if (deps.isTenantConnected && !deps.isTenantConnected(job.tenantId)) {
        job.nextRunAt = new Date(Date.now() + 5_000).toISOString();
        job.lastError = 'WhatsApp session disconnected; waiting for reconnection.';
        job.updatedAt = new Date().toISOString();
        schedulePersist(false);
        summary.deferred += 1;
        continue;
      }

      const leaseStart = Date.now();
      job.status = 'processing';
      job.attempts += 1;
      job.leaseOwner = instanceId;
      job.leaseExpiresAt = new Date(leaseStart + leaseMs).toISOString();
      job.updatedAt = new Date(leaseStart).toISOString();
      schedulePersist(true);

      try {
        const result = await deps.executeJob({ job, agent, conversation: conv, contact });
        const endIso = new Date().toISOString();
        job.leaseOwner = undefined;
        job.leaseExpiresAt = undefined;
        job.updatedAt = endIso;

        if (result.skipped) {
          job.status = 'skipped';
          job.skipReason = result.skipReason;
          job.completedAt = endIso;
          state.idempotency[job.idempotencyKey] = { status: 'skipped', jobId: job.id, at: endIso };
          summary.skipped += 1;
        } else if (result.error) {
          job.lastError = result.error;
          recordTenantAIError(job.tenantId, result.error, endIso);
          const shouldRetryJob = result.retryable !== false && job.attempts < job.maxAttempts;
          if (shouldRetryJob) {
            job.status = 'pending';
            job.nextRunAt = new Date(
              Date.now() + Math.min(30_000, 1_500 * Math.pow(2, job.attempts - 1))
            ).toISOString();
            summary.retried += 1;
          } else {
            job.status = 'failed';
            job.completedAt = endIso;
            state.idempotency[job.idempotencyKey] = { status: 'failed', jobId: job.id, at: endIso };
            summary.failed += 1;
          }
        } else {
          job.status = 'completed';
          job.outgoingMessageId = result.outgoingMessageId;
          job.lastError = undefined;
          job.completedAt = endIso;
          state.idempotency[job.idempotencyKey] = {
            status: 'completed',
            jobId: job.id,
            at: endIso,
          };
          recordTenantAIExecutionSuccess(job.tenantId, endIso);
          summary.completed += 1;
        }
        summary.processed += 1;
        schedulePersist(true);
      } catch (err) {
        const endIso = new Date().toISOString();
        const msg = err instanceof Error ? err.message : String(err || 'AI job execution failed.');
        job.leaseOwner = undefined;
        job.leaseExpiresAt = undefined;
        job.lastError = msg;
        job.updatedAt = endIso;
        recordTenantAIError(job.tenantId, msg, endIso);
        if (job.attempts < job.maxAttempts) {
          job.status = 'pending';
          job.nextRunAt = new Date(
            Date.now() + Math.min(30_000, 1_500 * Math.pow(2, job.attempts - 1))
          ).toISOString();
          summary.retried += 1;
        } else {
          job.status = 'failed';
          job.completedAt = endIso;
          state.idempotency[job.idempotencyKey] = { status: 'failed', jobId: job.id, at: endIso };
          summary.failed += 1;
        }
        summary.processed += 1;
        schedulePersist(true);
      }
    }
  };

  drainPromise = run().finally(() => {
    drainPromise = null;
  });
  await drainPromise;
  return summary;
}

export function isCloudRunRuntime(): boolean {
  return Boolean((process.env.K_SERVICE || '').trim() || (process.env.K_REVISION || '').trim());
}

/**
 * Computes honest server-side operational health per agent and tenant.
 * Never reports 'active' when provider credentials, hydration, or persistence are broken.
 */
export function buildAIHealthResponse(params: {
  store: AppStoreData;
  tenantId: string;
  whatsappConnected: boolean;
  whatsappSessionStatus?: WhatsAppSessionStatus;
}): AIHealthResponse {
  const { store, tenantId, whatsappConnected, whatsappSessionStatus } = params;
  const tenantAgents = store.aiAgents.filter((a) => a.tenantId === tenantId);
  const providers = listTenantProviders(tenantId);
  const execLogs = listAIExecutionLogs(tenantId, 100);
  const glr = getGroupLiveReplySummary(tenantId);
  const telemetry = state.tenantTelemetry[tenantId] || {};
  const aiStoreHydrated = isAIEngineStoreHydrated();
  const queueHydrated = isAIAutoReplyQueueHydrated();
  const glrHydrated = isGroupLiveReplyHydrated();
  const dbPersistErr = getAIStoreLastPersistError() || lastPersistError;

  let pendingJobs = 0;
  let processingJobs = 0;
  let completedJobs = 0;
  let skippedJobs = 0;
  let failedJobs = 0;
  for (const j of state.jobs) {
    if (j.tenantId !== tenantId) continue;
    if (j.status === 'pending') pendingJobs += 1;
    else if (j.status === 'processing') processingJobs += 1;
    else if (j.status === 'completed') completedJobs += 1;
    else if (j.status === 'skipped') skippedJobs += 1;
    else if (j.status === 'failed') failedJobs += 1;
  }

  const agents: AIAgentHealthEntry[] = tenantAgents.map((agent) => {
    const cfg = getAgentRuntimeConfig(tenantId, agent.id);
    const provider =
      providers.find((p) => p.id === (cfg.providerId || agent.providerId)) ||
      providers.find((p) => p.isDefault && p.enabled) ||
      providers.find((p) => p.enabled);

    const providerReady = Boolean(
      provider &&
        provider.enabled &&
        provider.hasApiKey &&
        provider.status !== 'error' &&
        provider.status !== 'disabled'
    );

    const issues: string[] = [];
    if (!aiStoreHydrated || !queueHydrated) {
      issues.push('AI runtime storage is still hydrating.');
    }
    if (dbPersistErr) {
      issues.push(`Persistence error: ${dbPersistErr}`);
    }

    let agentPending = 0;
    let agentProcessing = 0;
    let agentFailed = 0;
    for (const j of state.jobs) {
      if (j.tenantId !== tenantId || j.agentId !== agent.id) continue;
      if (j.status === 'pending') agentPending += 1;
      else if (j.status === 'processing') agentProcessing += 1;
      else if (j.status === 'failed') agentFailed += 1;
    }

    const agentLogs = execLogs.filter((l) => l.agentId === agent.id);
    const lastSuccessLog = agentLogs.find((l) => l.status === 'completed' || l.status === 'handed_off');
    const latestFailedLog = agentLogs[0]?.status === 'failed' ? agentLogs[0] : undefined;

    let effectiveStatus: AIOperationalStatus = agent.status;
    if (agent.status === 'active') {
      if (!cfg.autoReplyEnabled) {
        effectiveStatus = 'paused';
        issues.push('Auto-reply is turned off in agent runtime settings.');
      } else if (!provider) {
        effectiveStatus = 'error';
        issues.push('No enabled AI provider is assigned.');
      } else if (!provider.hasApiKey) {
        effectiveStatus = 'error';
        issues.push(`AI provider "${provider.name}" is missing an API key.`);
      } else if (provider.status === 'error' || provider.status === 'disabled') {
        effectiveStatus = 'error';
        issues.push(provider.lastError || `AI provider "${provider.name}" status is ${provider.status}.`);
      } else if (!aiStoreHydrated || !queueHydrated || Boolean(dbPersistErr)) {
        effectiveStatus = 'error';
      } else if (!whatsappConnected && cfg.enabledChannels.some((c) => c === 'whatsapp_private' || c === 'whatsapp_group')) {
        effectiveStatus = 'error';
        issues.push('WhatsApp session is disconnected; queued replies are waiting for reconnection.');
      }
      if (latestFailedLog?.errorMessage && !issues.includes(latestFailedLog.errorMessage)) {
        issues.push(latestFailedLog.errorMessage);
      }
    }

    return {
      agentId: agent.id,
      agentName: agent.name,
      persistedStatus: agent.status,
      effectiveStatus,
      autoReplyEnabled: cfg.autoReplyEnabled,
      enabledChannels: cfg.enabledChannels,
      groupPolicy: agent.groupPolicy,
      providerReady,
      providerStatus: provider?.status,
      model: cfg.model || agent.model || provider?.defaultModel,
      issues,
      lastSuccessfulExecutionAt: lastSuccessLog?.createdAt || telemetry.lastSuccessfulExecutionAt,
      lastReceivedEventAt: telemetry.lastReceivedEventAt,
      lastError: latestFailedLog?.errorMessage || telemetry.lastError,
      pendingJobs: agentPending,
      processingJobs: agentProcessing,
      failedJobs: agentFailed,
      totalRuns: agent.totalRuns,
    };
  });

  let overallStatus: AIOperationalStatus = 'disabled';
  if (agents.some((a) => a.effectiveStatus === 'active')) overallStatus = 'active';
  else if (agents.some((a) => a.effectiveStatus === 'error')) overallStatus = 'error';
  else if (agents.some((a) => a.effectiveStatus === 'paused')) overallStatus = 'paused';

  const onCloudRun = isCloudRunRuntime();
  const alwaysOnFlag = process.env.AI_ALWAYS_ON_WORKER === 'true';
  const alwaysOnGuaranteed = onCloudRun ? alwaysOnFlag : true;

  return {
    tenantId,
    overallStatus,
    workerHealth: {
      instanceId,
      aiStoreHydrated,
      autoReplyQueueHydrated: queueHydrated,
      groupLiveReplyHydrated: glrHydrated,
      lastSweepAt: lastSweepAt || glr.lastSweepAt,
      recoveredJobsOnBoot,
      whatsappConnected,
      whatsappSessionStatus,
    },
    hosting: {
      runtime: onCloudRun ? 'Google Cloud Run' : 'Node.js Server',
      alwaysOnGuaranteed,
      warning:
        onCloudRun && !alwaysOnFlag
          ? 'Standard Cloud Run throttles CPU and can scale to zero when no HTTP requests arrive. To guarantee uninterrupted 24/7 background AI and live WhatsApp socket execution, configure min-instances=1 with CPU always allocated (or a dedicated persistent worker service).'
          : undefined,
    },
    queueSummary: {
      pendingJobs,
      processingJobs,
      completedJobs,
      skippedJobs,
      failedJobs,
      groupPendingJobs: glr.pendingJobs,
      groupProcessingJobs: glr.processingJobs,
      groupFailedJobs: glr.failedJobs,
    },
    lastReceivedEventAt: telemetry.lastReceivedEventAt,
    lastSuccessfulExecutionAt:
      telemetry.lastSuccessfulExecutionAt ||
      execLogs.find((l) => l.status === 'completed' || l.status === 'handed_off')?.createdAt,
    lastError: dbPersistErr || telemetry.lastError,
    agents,
  };
}

export function resetAIAutoReplyQueueForTests(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  state.jobs = [];
  state.idempotency = {};
  state.nextSequences = {};
  state.tenantTelemetry = {};
  hydrated = false;
  recoveredJobsOnBoot = 0;
  lastSweepAt = undefined;
  lastPersistError = null;
  persistInFlight = null;
  persistDirty = false;
  drainPromise = null;
}

export function getAIAutoReplyQueueSnapshotForTests(): PersistedAIAutoReplyQueueState {
  return cloneSnapshot();
}
