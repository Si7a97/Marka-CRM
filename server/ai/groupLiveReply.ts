import crypto from 'node:crypto';
import type {
  AIAgent,
  AppStoreData,
  Conversation,
  GroupLiveReplyConfig,
  GroupLiveReplyJob,
  GroupLiveReplyLogRecord,
  GroupPolicy,
  GroupReplyQuoteTarget,
  Message,
  MessageType,
} from '../../src/types.ts';
import type { OutgoingDispatcher } from '../outgoingDispatcher.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import { DEFAULT_LIVE_REPLY_CONFIG, getAgentRuntimeConfig } from './aiStore.ts';

const META_GROUP_LIVE_REPLY = 'autorebh_group_live_reply_v1';
const MAX_STORED_JOBS = 1000;
const MAX_STORED_LOGS = 500;
const MAX_IDEMPOTENCY_KEYS = 4000;

export const ALLOWED_GROUP_POLICIES: GroupPolicy[] = [
  'disabled',
  'monitor_only',
  'mention_only',
  'direct_question',
  'live_reply',
];

export interface PersistedGroupLiveReplyState {
  jobs: GroupLiveReplyJob[];
  logs: GroupLiveReplyLogRecord[];
  idempotency: Record<string, { status: string; jobId: string; at: string }>;
  groupStates: Record<
    string,
    {
      nextSequence: number;
      responseTimestampsMs: number[];
      lastResponseAtMs: number;
      cooldownUntilMs: number;
    }
  >;
}

const state: PersistedGroupLiveReplyState = {
  jobs: [],
  logs: [],
  idempotency: {},
  groupStates: {},
};

const activeInFlightByGroup = new Map<string, number>();
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistInFlight: Promise<void> | null = null;
let persistDirty = false;
let hydrated = false;
let lastSweepAt: string | undefined;

function doSaveNow(): Promise<void> {
  if (!isPostgresConfigured()) return Promise.resolve();
  if (persistInFlight) {
    persistDirty = true;
    return persistInFlight;
  }
  persistDirty = false;
  trimStateBounds();
  const snapshot = {
    jobs: state.jobs,
    logs: state.logs,
    idempotency: state.idempotency,
    groupStates: state.groupStates,
  };
  const p = saveAppMeta(META_GROUP_LIVE_REPLY, snapshot)
    .catch((err) => {
      console.warn('[GroupLiveReply] Persist warning:', err instanceof Error ? err.message : err);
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
  if (!isPostgresConfigured()) return;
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
    }, 120);
    if (typeof persistTimer.unref === 'function') persistTimer.unref();
  }
}

export async function flushGroupLiveReplyStore(): Promise<void> {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
    persistDirty = true;
  }
  if (!isPostgresConfigured()) return;
  if (persistInFlight) await persistInFlight;
  if (persistDirty) await doSaveNow();
}

function trimStateBounds(): void {
  if (state.jobs.length > MAX_STORED_JOBS) {
    // Never evict pending or processing jobs
    const active = state.jobs.filter((j) => j.status === 'pending' || j.status === 'processing');
    const finished = state.jobs
      .filter((j) => j.status !== 'pending' && j.status !== 'processing')
      .slice(-(MAX_STORED_JOBS - Math.min(active.length, MAX_STORED_JOBS)));
    state.jobs = [...finished, ...active].slice(-MAX_STORED_JOBS);
  }
  if (state.logs.length > MAX_STORED_LOGS) {
    state.logs = state.logs.slice(0, MAX_STORED_LOGS);
  }
  const idempKeys = Object.keys(state.idempotency);
  if (idempKeys.length > MAX_IDEMPOTENCY_KEYS) {
    const sorted = idempKeys.sort(
      (a, b) => Date.parse(state.idempotency[a].at) - Date.parse(state.idempotency[b].at)
    );
    const removeCount = idempKeys.length - MAX_IDEMPOTENCY_KEYS;
    for (let i = 0; i < removeCount; i++) {
      delete state.idempotency[sorted[i]];
    }
  }
}

export async function hydrateGroupLiveReplyStore(): Promise<void> {
  if (!isPostgresConfigured()) {
    hydrated = true;
    return;
  }
  try {
    const saved = await getAppMeta<PersistedGroupLiveReplyState>(META_GROUP_LIVE_REPLY);
    if (saved && typeof saved === 'object') {
      state.jobs = Array.isArray(saved.jobs) ? saved.jobs : [];
      state.logs = Array.isArray(saved.logs) ? saved.logs : [];
      state.idempotency = saved.idempotency && typeof saved.idempotency === 'object' ? saved.idempotency : {};
      state.groupStates = saved.groupStates && typeof saved.groupStates === 'object' ? saved.groupStates : {};

      // Cloud Run crash/restart recovery: move orphaned 'processing' jobs safely back to 'pending'
      let recovered = 0;
      const nowIso = new Date().toISOString();
      for (const job of state.jobs) {
        if (job.status === 'processing') {
          job.status = 'pending';
          job.nextRunAt = nowIso;
          job.updatedAt = nowIso;
          recovered += 1;
        }
      }
      if (recovered > 0) {
        schedulePersist(true);
        console.log(`[GroupLiveReply] Recovered ${recovered} pending job(s) after restart.`);
      }
    }
    hydrated = true;
  } catch (err) {
    console.warn('[GroupLiveReply] Hydration warning:', err instanceof Error ? err.message : err);
  }
}

export function isGroupLiveReplyHydrated(): boolean {
  return hydrated;
}

export function getGroupLiveReplySummary(tenantId: string): {
  pendingJobs: number;
  processingJobs: number;
  failedJobs: number;
  lastSweepAt?: string;
} {
  let pendingJobs = 0;
  let processingJobs = 0;
  let failedJobs = 0;
  for (const j of state.jobs) {
    if (j.tenantId !== tenantId) continue;
    if (j.status === 'pending') pendingJobs += 1;
    else if (j.status === 'processing') processingJobs += 1;
    else if (j.status === 'failed') failedJobs += 1;
  }
  return { pendingJobs, processingJobs, failedJobs, lastSweepAt };
}

export function isValidGroupPolicy(value: unknown): value is GroupPolicy {
  return typeof value === 'string' && (ALLOWED_GROUP_POLICIES as string[]).includes(value);
}

function getGroupStateKey(tenantId: string, conversationId: string): string {
  return `${tenantId}:${conversationId}`;
}

function getOrCreateGroupState(tenantId: string, conversationId: string) {
  const key = getGroupStateKey(tenantId, conversationId);
  if (!state.groupStates[key]) {
    state.groupStates[key] = {
      nextSequence: 1,
      responseTimestampsMs: [],
      lastResponseAtMs: 0,
      cooldownUntilMs: 0,
    };
  }
  return state.groupStates[key];
}

function makeIdempotencyKey(tenantId: string, sessionId: string, externalMessageId: string): string {
  return `${tenantId}:${sessionId}:${externalMessageId}`;
}

function normalizePhoneDigits(raw?: string): string {
  return String(raw || '').replace(/[^\d]/g, '');
}

function normalizeJidUser(jid?: string): string {
  if (!jid) return '';
  const at = jid.indexOf('@');
  const left = at >= 0 ? jid.slice(0, at) : jid;
  return left.split(':')[0].replace(/[^\d]/g, '');
}

const QUESTION_STARTERS_EN_RE =
  /^\s*(what|how|why|when|where|who|which|whose|can\s+you|could\s+you|would\s+you|do\s+you|does|is\s+there|are\s+you|will\s+you|how\s+much|price|cost)\b/i;

const QUESTION_STARTERS_AR_RE =
  /^\s*(ايه|إيه|ازاي|إزاي|ليه|فين|امتى|إمتى|مين|كام|بكام|هل|ممكن|عايز|عاوز|عندكم|متوفر|سعر|تكلفه|تكلفة|تفاصيل)(?:\s|$|[؟?!.,،])/;

export interface EvaluateGroupPolicyInput {
  policy: GroupPolicy;
  externalChatId?: string;
  messageType: MessageType;
  senderType: Message['senderType'];
  senderJid?: string;
  ownAccountJid?: string;
  ownPhoneNumber?: string;
  agentName?: string;
  text: string;
  transcription?: string;
  hasMedia?: boolean;
  mentionedJids?: string[];
  quotedFromMe?: boolean;
}

export interface GroupPolicyDecision {
  qualified: boolean;
  reason: string;
}

/**
 * Evaluates all 5 WhatsApp Group Policies cleanly and deterministically.
 */
export function evaluateGroupMessagePolicy(input: EvaluateGroupPolicyInput): GroupPolicyDecision {
  const chatId = String(input.externalChatId || '').trim().toLowerCase();
  if (!chatId || chatId === 'status@broadcast' || !chatId.endsWith('@g.us')) {
    return { qualified: false, reason: 'not_a_group_event' };
  }

  // Never respond to self, AI, agent, or system messages
  if (input.senderType !== 'contact') {
    return { qualified: false, reason: `self_or_non_human_sender:${input.senderType}` };
  }

  const ownDigits = normalizeJidUser(input.ownAccountJid) || normalizePhoneDigits(input.ownPhoneNumber);
  const senderDigits = normalizeJidUser(input.senderJid);
  if (ownDigits && senderDigits && ownDigits === senderDigits) {
    return { qualified: false, reason: 'self_account_message' };
  }

  const effectiveText = `${input.text || ''} ${input.transcription || ''}`.trim();
  const hasSupportedContent = Boolean(effectiveText || input.hasMedia);
  if (!hasSupportedContent) {
    return { qualified: false, reason: 'empty_or_protocol_event' };
  }

  if (input.policy === 'disabled') {
    return { qualified: false, reason: 'group_policy_disabled' };
  }

  if (input.policy === 'monitor_only') {
    return { qualified: false, reason: 'group_policy_monitor_only' };
  }

  if (input.policy === 'live_reply') {
    // Fifth mode: EVERY eligible human-authored group message qualifies without mention or question!
    return { qualified: true, reason: 'live_reply_all_eligible' };
  }

  // Mention detection shared by mention_only and direct_question
  const mentionedList = Array.isArray(input.mentionedJids) ? input.mentionedJids : [];
  const jidMentioned = Boolean(
    ownDigits && mentionedList.some((j) => normalizeJidUser(j) === ownDigits)
  );
  const phoneTextMentioned = Boolean(ownDigits && effectiveText.includes(`@${ownDigits}`));
  const normalizedAgent = String(input.agentName || '').trim().toLowerCase();
  const nameMentioned = Boolean(
    normalizedAgent &&
      normalizedAgent.length >= 2 &&
      (effectiveText.toLowerCase().includes(`@${normalizedAgent}`) ||
        effectiveText.toLowerCase().includes(normalizedAgent))
  );
  const repliedToBot = Boolean(input.quotedFromMe);

  if (jidMentioned || phoneTextMentioned || nameMentioned || repliedToBot) {
    return {
      qualified: true,
      reason: jidMentioned
        ? 'explicit_jid_mention'
        : repliedToBot
          ? 'reply_to_ai_message'
          : phoneTextMentioned
            ? 'phone_text_mention'
            : 'agent_name_mention',
    };
  }

  if (input.policy === 'mention_only') {
    return { qualified: false, reason: 'group_policy_mention_required' };
  }

  // direct_question mode
  const hasQuestionMark = /[?؟]/.test(effectiveText);
  const hasQuestionStarter =
    QUESTION_STARTERS_EN_RE.test(effectiveText) || QUESTION_STARTERS_AR_RE.test(effectiveText);
  if (hasQuestionMark || hasQuestionStarter) {
    return {
      qualified: true,
      reason: hasQuestionMark ? 'direct_question_mark' : 'direct_question_intent',
    };
  }

  return { qualified: false, reason: 'group_policy_not_a_direct_question' };
}

export function buildGroupConversationContext(params: {
  tenantId: string;
  conversation: Conversation;
  messages: Message[];
  maxMessages: number;
  currentMessage?: {
    externalMessageId: string;
    senderJid?: string;
    senderName: string;
    messageType: MessageType;
    text: string;
    transcription?: string;
    replyToMessageId?: string;
    quotedMessageContent?: string;
    quotedSenderJid?: string;
    timestamp: string;
  };
}): {
  groupContextSummary: string;
  recentHistoryLines: string[];
  latestUserTurn: string;
} {
  const limit = Math.max(4, Math.min(80, params.maxMessages || 24));
  // Strict per-tenant AND per-group isolation
  const groupMessages = params.messages
    .filter((m) => m.tenantId === params.tenantId && m.conversationId === params.conversation.id)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .slice(-limit);

  const byExtId = new Map<string, Message>();
  for (const m of groupMessages) {
    if (m.externalMessageId) byExtId.set(m.externalMessageId, m);
  }

  const formatLine = (m: Message): string => {
    const label = m.senderType === 'ai' ? `AI (${m.senderName})` : m.senderName || 'Member';
    const jidPart = m.senderJid ? ` | jid:${m.senderJid}` : '';
    const replyTarget = m.replyToMessageId ? byExtId.get(m.replyToMessageId) : undefined;
    const replyPart = m.quotedMessageContent
      ? ` [replying to ${replyTarget?.senderName || m.quotedSenderJid || 'previous message'}: "${m.quotedMessageContent.slice(0, 120)}"]`
      : m.replyToMessageId
        ? ` [replying to msg:${m.replyToMessageId}]`
        : '';
    const body =
      m.transcription?.trim()
        ? `[Voice transcription]: ${m.transcription.trim()}${m.content?.trim() ? ` (note: ${m.content.trim()})` : ''}`
        : m.content?.trim() || (m.messageType !== 'text' ? `[${m.messageType} message${m.media?.caption ? `: ${m.media.caption}` : ''}]` : '');
    return `[${m.createdAt}] [msg:${m.externalMessageId}] [sender:${label}${jidPart}]${replyPart}: ${body}`;
  };

  const recentHistoryLines = groupMessages.map(formatLine);
  const cur = params.currentMessage;
  let latestUserTurn = '';
  if (cur) {
    const curReplyTarget = cur.replyToMessageId ? byExtId.get(cur.replyToMessageId) : undefined;
    const replyPart = cur.quotedMessageContent
      ? ` [replying to ${curReplyTarget?.senderName || cur.quotedSenderJid || 'previous message'}: "${cur.quotedMessageContent.slice(0, 140)}"]`
      : cur.replyToMessageId
        ? ` [replying to msg:${cur.replyToMessageId}]`
        : '';
    const body = cur.transcription?.trim()
      ? `[Voice transcription]: ${cur.transcription.trim()}${cur.text?.trim() ? ` (caption: ${cur.text.trim()})` : ''}`
      : cur.text?.trim() || `[${cur.messageType} message]`;
    latestUserTurn = `[sender:${cur.senderName}${cur.senderJid ? ` | jid:${cur.senderJid}` : ''}]${replyPart}: ${body}`;
  }

  const groupContextSummary = [
    `Group ID: ${params.conversation.externalChatId || params.conversation.id}`,
    `Group Name: ${params.conversation.subject || 'WhatsApp Group'}`,
    `Active Members Context Count: ${groupMessages.length}`,
    cur ? `Current Message ID: ${cur.externalMessageId}` : '',
    cur ? `Current Sender: ${cur.senderName}${cur.senderJid ? ` (${cur.senderJid})` : ''}` : '',
    cur?.quotedMessageContent ? `Replying To: "${cur.quotedMessageContent.slice(0, 140)}"` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return { groupContextSummary, recentHistoryLines, latestUserTurn };
}

export interface GroupLiveReplyCompletedEvent {
  tenantId: string;
  conversationId: string;
  groupId?: string;
  groupName?: string;
  externalMessageId: string;
  senderJid?: string;
  senderName?: string;
  aiStatus: 'completed' | 'skipped' | 'failed' | 'handed_off';
  outgoingMessageId?: string;
}

const completedListeners = new Set<(event: GroupLiveReplyCompletedEvent) => void>();

export function registerGroupLiveReplyCompletedListener(
  listener: (event: GroupLiveReplyCompletedEvent) => void
): () => void {
  completedListeners.add(listener);
  return () => {
    completedListeners.delete(listener);
  };
}

function notifyGroupLiveReplyCompleted(event: GroupLiveReplyCompletedEvent): void {
  for (const listener of completedListeners) {
    try {
      listener(event);
    } catch {
      // Never let downstream webhook listeners interrupt AI execution.
    }
  }
}

export function recordGroupLiveReplyLog(entry: Omit<GroupLiveReplyLogRecord, 'id' | 'createdAt'>): GroupLiveReplyLogRecord {
  const full: GroupLiveReplyLogRecord = {
    ...entry,
    id: `glrlog_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    createdAt: new Date().toISOString(),
  };
  state.logs.unshift(full);
  if (state.logs.length > MAX_STORED_LOGS) state.logs.length = MAX_STORED_LOGS;
  schedulePersist();
  return full;
}

export function listGroupLiveReplyLogs(tenantId: string, limit = 100): GroupLiveReplyLogRecord[] {
  return state.logs.filter((l) => l.tenantId === tenantId).slice(0, Math.min(200, Math.max(1, limit)));
}

export function listGroupLiveReplyJobs(tenantId: string, status?: GroupLiveReplyJob['status'], limit = 100): GroupLiveReplyJob[] {
  return state.jobs
    .filter((j) => j.tenantId === tenantId && (!status || j.status === status))
    .slice(-Math.min(200, Math.max(1, limit)))
    .reverse();
}

export interface EnqueueLiveReplyInput {
  tenantId: string;
  sessionId: string;
  agent: AIAgent;
  conversation: Conversation;
  message: Message;
  config?: GroupLiveReplyConfig;
}

export function enqueueGroupLiveReplyJob(input: EnqueueLiveReplyInput): {
  enqueued: boolean;
  duplicate?: boolean;
  job?: GroupLiveReplyJob;
} {
  const idempKey = makeIdempotencyKey(input.tenantId, input.sessionId, input.message.externalMessageId);
  const existing = state.idempotency[idempKey];
  if (existing) {
    const foundJob = state.jobs.find((j) => j.id === existing.jobId);
    return { enqueued: false, duplicate: true, job: foundJob };
  }

  const gState = getOrCreateGroupState(input.tenantId, input.conversation.id);
  const seq = gState.nextSequence++;
  const nowIso = new Date().toISOString();

  const job: GroupLiveReplyJob = {
    id: `glrjob_${Date.now()}_${seq}_${crypto.randomBytes(3).toString('hex')}`,
    tenantId: input.tenantId,
    sessionId: input.sessionId,
    agentId: input.agent.id,
    conversationId: input.conversation.id,
    groupId: input.conversation.externalChatId || input.conversation.id,
    groupName: input.conversation.subject,
    messageId: input.message.id,
    externalMessageId: input.message.externalMessageId,
    senderJid: input.message.senderJid,
    senderName: input.message.senderName,
    messageType: input.message.messageType,
    content: input.message.content,
    transcription: input.message.transcription,
    replyToMessageId: input.message.replyToMessageId,
    quotedMessageContent: input.message.quotedMessageContent,
    quotedSenderJid: input.message.quotedSenderJid,
    quotedFromMe: input.message.quotedFromMe,
    mentionedJids: input.message.mentionedJids,
    sequenceNumber: seq,
    status: 'pending',
    attempts: 0,
    maxAttempts: 2,
    nextRunAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  state.jobs.push(job);
  state.idempotency[idempKey] = { status: 'queued', jobId: job.id, at: nowIso };
  schedulePersist();
  return { enqueued: true, job };
}

export interface ProcessLiveReplyRunnerDeps {
  store: AppStoreData;
  saveStore: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
  outgoingDispatcher?: OutgoingDispatcher;
  isTenantConnected?: (tenantId: string) => boolean;
  executeJob: (params: {
    job: GroupLiveReplyJob;
    agent: AIAgent;
    conversation: Conversation;
    config: GroupLiveReplyConfig;
    quotedTarget?: GroupReplyQuoteTarget;
    signal?: AbortSignal;
  }) => Promise<{
    reply: string;
    model?: string;
    kbRetrievalStatus?: string;
    actionsExecuted?: Array<{ actionId: string; status: string; durationMs: number }>;
    outgoingMessageId?: string;
    outgoingStatus?: string;
    shouldHandoff?: boolean;
    skipped?: boolean;
    skipReason?: string;
    error?: string;
    retryable?: boolean;
    totalDurationMs: number;
  }>;
}

function getEffectiveConfig(tenantId: string, agentId: string): GroupLiveReplyConfig {
  return getAgentRuntimeConfig(tenantId, agentId).liveReplyConfig || { ...DEFAULT_LIVE_REPLY_CONFIG };
}

/**
 * Computes whether a pending job can run right now under Live Reply rate/delay/cooldown/concurrency rules.
 * If deferred, returns nextRunAtMs > nowMs so the job remains durably pending (never dropped!).
 */
function checkGroupRateLimit(
  tenantId: string,
  conversationId: string,
  config: GroupLiveReplyConfig,
  nowMs: number
): { allowed: boolean; deferUntilMs?: number; reason?: string } {
  const key = getGroupStateKey(tenantId, conversationId);
  const gState = getOrCreateGroupState(tenantId, conversationId);

  const inFlight = activeInFlightByGroup.get(key) || 0;
  if (inFlight >= config.maxConcurrentPerGroup) {
    return { allowed: false, deferUntilMs: nowMs + 250, reason: 'max_concurrent_reached' };
  }

  if (gState.cooldownUntilMs > nowMs) {
    return { allowed: false, deferUntilMs: gState.cooldownUntilMs, reason: 'cooldown_active' };
  }

  if (config.minDelayBetweenResponsesMs > 0 && gState.lastResponseAtMs > 0) {
    const earliest = gState.lastResponseAtMs + config.minDelayBetweenResponsesMs;
    if (earliest > nowMs) {
      return { allowed: false, deferUntilMs: earliest, reason: 'min_delay_active' };
    }
  }

  const oneMinuteAgo = nowMs - 60_000;
  gState.responseTimestampsMs = gState.responseTimestampsMs.filter((ts) => ts > oneMinuteAgo);
  if (gState.responseTimestampsMs.length >= config.maxResponsesPerMinute) {
    const oldest = gState.responseTimestampsMs[0];
    return { allowed: false, deferUntilMs: oldest + 60_050, reason: 'rate_limit_per_minute' };
  }

  return { allowed: true };
}

function recordGroupResponseSent(tenantId: string, conversationId: string, config: GroupLiveReplyConfig, nowMs: number): void {
  const gState = getOrCreateGroupState(tenantId, conversationId);
  gState.responseTimestampsMs.push(nowMs);
  gState.lastResponseAtMs = nowMs;
  if (config.cooldownSeconds > 0) {
    gState.cooldownUntilMs = nowMs + config.cooldownSeconds * 1000;
  }
}

let drainPromise: Promise<number> | null = null;

/**
 * Drains due durable Live Reply jobs in strict FIFO order per group, respecting rate limits,
 * concurrency caps, cooldowns, WhatsApp connection availability, and processing timeouts.
 */
export async function processDueGroupLiveReplyJobs(
  deps: ProcessLiveReplyRunnerDeps,
  options: { tenantId?: string; maxJobs?: number } = {}
): Promise<{ processed: number; completed: number; deferred: number; skipped: number; failed: number }> {
  const summary = { processed: 0, completed: 0, deferred: 0, skipped: 0, failed: 0 };
  if (drainPromise) {
    await drainPromise;
    return summary;
  }

  const run = async () => {
    const maxJobs = options.maxJobs ?? 20;
    const nowMs = Date.now();

    lastSweepAt = new Date(nowMs).toISOString();
    // Sort pending jobs by strict incoming FIFO order per group
    const due = state.jobs
      .filter(
        (j) =>
          j.status === 'pending' &&
          (!options.tenantId || j.tenantId === options.tenantId) &&
          Date.parse(j.nextRunAt) <= nowMs
      )
      .sort((a, b) => a.sequenceNumber - b.sequenceNumber || Date.parse(a.createdAt) - Date.parse(b.createdAt));

    // Only pick the earliest pending job per group to preserve strict ordering
    const seenGroups = new Set<string>();
    const candidates: GroupLiveReplyJob[] = [];
    for (const job of due) {
      const gKey = getGroupStateKey(job.tenantId, job.conversationId);
      if (seenGroups.has(gKey)) continue;
      seenGroups.add(gKey);
      candidates.push(job);
      if (candidates.length >= maxJobs) break;
    }

    for (const job of candidates) {
      const conv = deps.store.conversations.find(
        (c) => c.id === job.conversationId && c.tenantId === job.tenantId
      );
      const agent = deps.store.aiAgents.find(
        (a) => a.id === job.agentId && a.tenantId === job.tenantId
      );

      if (!conv || !agent || agent.status !== 'active' || agent.groupPolicy !== 'live_reply') {
        job.status = 'skipped';
        job.skipReason = !conv
          ? 'conversation_missing'
          : !agent
            ? 'agent_missing'
            : agent.status === 'disabled'
              ? 'agent_disabled'
              : agent.status !== 'active'
                ? 'agent_paused'
                : `policy_changed_to_${agent.groupPolicy}`;
        job.updatedAt = new Date().toISOString();
        job.completedAt = job.updatedAt;
        recordGroupLiveReplyLog({
          tenantId: job.tenantId,
          sessionId: job.sessionId,
          agentId: job.agentId,
          conversationId: job.conversationId,
          groupId: job.groupId,
          groupName: job.groupName,
          externalMessageId: job.externalMessageId,
          senderJid: job.senderJid,
          senderName: job.senderName,
          activePolicy: agent?.groupPolicy || 'disabled',
          qualified: false,
          qualificationReason: job.skipReason,
          aiStatus: 'skipped',
          processingLatencyMs: 0,
        });
        summary.skipped += 1;
        summary.processed += 1;
        continue;
      }

      // If WhatsApp socket is temporarily disconnected, keep job pending until reconnected!
      if (deps.isTenantConnected && !deps.isTenantConnected(job.tenantId)) {
        job.nextRunAt = new Date(Date.now() + 5_000).toISOString();
        job.lastError = 'WhatsApp session temporarily disconnected; pending retry when reconnected.';
        job.updatedAt = new Date().toISOString();
        summary.deferred += 1;
        continue;
      }

      const config = getEffectiveConfig(job.tenantId, job.agentId);
      const rateCheck = checkGroupRateLimit(job.tenantId, job.conversationId, config, Date.now());
      if (!rateCheck.allowed) {
        job.nextRunAt = new Date(rateCheck.deferUntilMs || Date.now() + 1_000).toISOString();
        job.updatedAt = new Date().toISOString();
        summary.deferred += 1;
        continue;
      }

      const gKey = getGroupStateKey(job.tenantId, job.conversationId);
      job.status = 'processing';
      job.attempts += 1;
      job.updatedAt = new Date().toISOString();
      activeInFlightByGroup.set(gKey, (activeInFlightByGroup.get(gKey) || 0) + 1);
      schedulePersist();

      const quotedTarget: GroupReplyQuoteTarget | undefined =
        config.quoteOriginalMessage && job.groupId && job.externalMessageId
          ? {
              externalMessageId: job.externalMessageId,
              remoteJid: job.groupId,
              participantJid: job.senderJid,
              text: job.content || job.transcription || '',
              fromMe: false,
            }
          : undefined;

      const tStart = Date.now();
      let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
      const jobAbort = new AbortController();
      try {
        const result = await Promise.race([
          deps.executeJob({ job, agent, conversation: conv, config, quotedTarget, signal: jobAbort.signal }),
          new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => {
              jobAbort.abort();
              reject(new Error(`Live Reply processing exceeded maxProcessingDurationMs (${config.maxProcessingDurationMs}ms).`));
            }, config.maxProcessingDurationMs);
            if (typeof timeoutHandle.unref === 'function') timeoutHandle.unref();
          }),
        ]);

        const nowEnd = Date.now();
        job.updatedAt = new Date(nowEnd).toISOString();
        if (result.skipped) {
          job.status = 'skipped';
          job.skipReason = result.skipReason;
          job.completedAt = job.updatedAt;
          summary.skipped += 1;
        } else if (result.error) {
          const shouldRetryJob = result.retryable !== false && job.attempts < job.maxAttempts;
          if (shouldRetryJob) {
            job.status = 'pending';
            job.lastError = result.error;
            job.nextRunAt = new Date(nowEnd + Math.min(30_000, 1_500 * Math.pow(2, job.attempts - 1))).toISOString();
            summary.deferred += 1;
          } else {
            job.status = 'failed';
            job.lastError = result.error;
            job.completedAt = job.updatedAt;
            summary.failed += 1;
          }
        } else {
          job.status = 'completed';
          job.outgoingMessageId = result.outgoingMessageId;
          job.completedAt = job.updatedAt;
          recordGroupResponseSent(job.tenantId, job.conversationId, config, nowEnd);
          summary.completed += 1;
        }

        const idempKey = makeIdempotencyKey(job.tenantId, job.sessionId, job.externalMessageId);
        if (state.idempotency[idempKey]) {
          state.idempotency[idempKey].status = job.status;
          state.idempotency[idempKey].at = job.updatedAt;
        }

        recordGroupLiveReplyLog({
          tenantId: job.tenantId,
          sessionId: job.sessionId,
          agentId: job.agentId,
          conversationId: job.conversationId,
          groupId: job.groupId,
          groupName: job.groupName,
          externalMessageId: job.externalMessageId,
          senderJid: job.senderJid,
          senderName: job.senderName,
          activePolicy: 'live_reply',
          qualified: true,
          qualificationReason: 'live_reply_all_eligible',
          aiStatus: result.skipped
            ? 'skipped'
            : result.error
              ? 'failed'
              : result.shouldHandoff
                ? 'handed_off'
                : 'completed',
          model: result.model,
          kbRetrievalStatus: result.kbRetrievalStatus,
          actionsExecuted: result.actionsExecuted,
          outgoingStatus: result.outgoingStatus,
          quotedSent: Boolean(quotedTarget && !result.skipped && !result.error),
          processingLatencyMs: result.totalDurationMs || nowEnd - tStart,
          failureReason: result.error,
        });
        notifyGroupLiveReplyCompleted({
          tenantId: job.tenantId,
          conversationId: job.conversationId,
          groupId: job.groupId,
          groupName: job.groupName,
          externalMessageId: job.externalMessageId,
          senderJid: job.senderJid,
          senderName: job.senderName,
          aiStatus: result.skipped
            ? 'skipped'
            : result.error
              ? 'failed'
              : result.shouldHandoff
                ? 'handed_off'
                : 'completed',
          outgoingMessageId: result.outgoingMessageId,
        });
      } catch (err) {
        const nowErr = Date.now();
        const msg = err instanceof Error ? err.message : 'Live Reply job failed.';
        job.lastError = msg;
        job.updatedAt = new Date(nowErr).toISOString();
        if (job.attempts < job.maxAttempts) {
          job.status = 'pending';
          job.nextRunAt = new Date(nowErr + Math.min(30_000, 1_500 * Math.pow(2, job.attempts - 1))).toISOString();
          summary.deferred += 1;
        } else {
          job.status = 'failed';
          job.completedAt = job.updatedAt;
          summary.failed += 1;
        }
        recordGroupLiveReplyLog({
          tenantId: job.tenantId,
          sessionId: job.sessionId,
          agentId: job.agentId,
          conversationId: job.conversationId,
          groupId: job.groupId,
          groupName: job.groupName,
          externalMessageId: job.externalMessageId,
          senderJid: job.senderJid,
          senderName: job.senderName,
          activePolicy: 'live_reply',
          qualified: true,
          qualificationReason: 'live_reply_all_eligible',
          aiStatus: 'failed',
          processingLatencyMs: nowErr - tStart,
          failureReason: msg,
        });
        notifyGroupLiveReplyCompleted({
          tenantId: job.tenantId,
          conversationId: job.conversationId,
          groupId: job.groupId,
          groupName: job.groupName,
          externalMessageId: job.externalMessageId,
          senderJid: job.senderJid,
          senderName: job.senderName,
          aiStatus: 'failed',
        });
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        const cur = activeInFlightByGroup.get(gKey) || 1;
        if (cur <= 1) activeInFlightByGroup.delete(gKey);
        else activeInFlightByGroup.set(gKey, cur - 1);
        schedulePersist(true);
      }

      summary.processed += 1;
    }

    return candidates.length;
  };

  drainPromise = run();
  try {
    await drainPromise;
  } finally {
    drainPromise = null;
  }
  return summary;
}

export function resetGroupLiveReplyStoreForTests(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  state.jobs = [];
  state.logs = [];
  state.idempotency = {};
  state.groupStates = {};
  activeInFlightByGroup.clear();
  hydrated = false;
}

/**
 * Snapshot helper used by tests to verify restart recovery without losing pending jobs/idempotency.
 */
export function snapshotAndRestoreGroupLiveReplyForTests(): PersistedGroupLiveReplyState {
  const snapshot: PersistedGroupLiveReplyState = structuredClone(state);
  activeInFlightByGroup.clear();
  // Simulate Cloud Run restart where processing jobs return to pending
  state.jobs = snapshot.jobs.map((j) =>
    j.status === 'processing'
      ? { ...j, status: 'pending', nextRunAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
      : { ...j }
  );
  state.logs = snapshot.logs.map((l) => ({ ...l }));
  state.idempotency = structuredClone(snapshot.idempotency);
  state.groupStates = structuredClone(snapshot.groupStates);
  return state;
}
