import crypto from 'crypto';
import type { WAMessageUpdate } from '@whiskeysockets/baileys';
import { addAuditLog, getStore, saveStore } from './store.ts';
import type {
  AIAgent,
  AppStoreData,
  Conversation,
  ConversationAIStatus,
  Message,
  MessageMedia,
  MessageType,
  OutgoingFailureCategory,
  OutgoingMessageStatus,
  OutgoingOrigin,
  OutgoingQueueEntry,
  WhatsAppSessionStatus,
} from '../src/types.ts';
import type { SendLiveMessageResult } from './whatsapp.ts';
import { markOutgoingStage } from './whatsappHealth.ts';
import { publishRealtimeEvent } from './realtime.ts';
import { publishEvent } from './eventRegistry.ts';

export interface EnqueueOutgoingInput {
  tenantId: string;
  conversationId: string;
  content: string;
  messageType?: MessageType;
  media?: MessageMedia;
  origin: OutgoingOrigin;
  senderType?: 'agent' | 'ai';
  senderId?: string;
  senderName: string;
  quotedMessageContent?: string;
  quotedMessageId?: string;
  quotedSenderJid?: string;
  quotedFromMe?: boolean;
  quotedMessageText?: string;
  idempotencyKey?: string;
  workflowId?: string;
  workflowExecutionId?: string;
  expectedInboundSequence?: number;
  triggerInboundMessageId?: string;
  completeHandoverAfterSend?: boolean;
  aiConfidence?: number;
  detectedIntent?: string;
  maxAttempts?: number;
}

export interface EnqueueOutgoingResult {
  queueEntry: OutgoingQueueEntry;
  message: Message;
  conversation: Conversation;
  deduplicated: boolean;
  cancelled: boolean;
  deliveryError?: string;
}

export interface OutgoingQueueRecoverySummary {
  recoveredQueued: number;
  resolvedUncertain: number;
  promotedSent: number;
}

export interface OutgoingDispatcherDeps {
  getStore?: () => AppStoreData;
  saveStore?: () => void;
  addAuditLog?: (tenantId: string, userName: string, action: string, entityType: string, entityId: string) => unknown;
  transportSend: (
    tenantId: string,
    externalChatId: string,
    content: string,
    hooks?: {
      beforeWrite?: () => void;
      messageType?: MessageType;
      media?: MessageMedia;
      quoted?: {
        externalMessageId: string;
        remoteJid: string;
        participantJid?: string;
        text?: string;
        fromMe?: boolean;
      };
    }
  ) => Promise<SendLiveMessageResult>;
  isTenantConnected: (tenantId: string) => boolean;
  getTenantSessionStatus: (tenantId: string) => WhatsAppSessionStatus | undefined;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  maxConcurrentConversationsPerTenant?: number;
  log?: (level: 'info' | 'warn' | 'error', event: string, meta: Record<string, unknown>) => void;
}

const STATUS_RANK: Record<OutgoingMessageStatus, number> = {
  queued: 0,
  processing: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: 1,
  cancelled: 5,
};

export function resolveConversationAIStatus(
  conv: Conversation,
  agent?: AIAgent
): ConversationAIStatus {
  if (conv.aiStatus === 'human_handover' || conv.aiStatus === 'paused' || conv.aiStatus === 'disabled') {
    return conv.aiStatus;
  }
  if (conv.aiPausedByHuman) {
    return 'human_handover';
  }
  if (!conv.aiEnabled) {
    return 'disabled';
  }
  if (agent && agent.status === 'disabled') {
    return 'disabled';
  }
  if (agent && agent.status === 'paused') {
    return 'paused';
  }
  return 'active';
}

export function setConversationAIStatus(conv: Conversation, status: ConversationAIStatus): void {
  conv.aiStatus = status;
  if (status === 'active') {
    conv.aiEnabled = true;
    conv.aiPausedByHuman = false;
  } else if (status === 'human_handover') {
    conv.aiEnabled = false;
    conv.aiPausedByHuman = true;
  } else if (status === 'paused') {
    conv.aiEnabled = false;
    conv.aiPausedByHuman = false;
  } else {
    conv.aiEnabled = false;
    conv.aiPausedByHuman = false;
  }
}

export function canSendAIForConversation(
  conv: Conversation,
  agent?: AIAgent
): { allowed: true } | { allowed: false; aiStatus: ConversationAIStatus; reason: string } {
  const aiStatus = resolveConversationAIStatus(conv, agent);
  if (aiStatus === 'active') {
    return { allowed: true };
  }
  return {
    allowed: false,
    aiStatus,
    reason:
      aiStatus === 'human_handover'
        ? 'AI reply cancelled because human agent handover is active.'
        : aiStatus === 'paused'
          ? 'AI reply cancelled because AI is paused.'
          : 'AI reply cancelled because AI is disabled for this conversation.',
  };
}

function appendQueueEvent(
  entry: OutgoingQueueEntry,
  status: OutgoingMessageStatus,
  detail: string,
  at = new Date().toISOString()
) {
  entry.events.push({ at, status, detail });
  if (entry.events.length > 25) {
    entry.events.splice(0, entry.events.length - 25);
  }
}

export function createOutgoingDispatcher(deps: OutgoingDispatcherDeps) {
  const storeGetter = deps.getStore || getStore;
  const storeSaver = deps.saveStore || saveStore;
  const maxAttemptsDefault = deps.maxRetries ?? 3;
  const retryBaseDelayMs = deps.retryBaseDelayMs ?? 1000;
  const retryMaxDelayMs = deps.retryMaxDelayMs ?? 15_000;
  const maxConcurrentConversationsPerTenant = Math.max(1, deps.maxConcurrentConversationsPerTenant ?? 4);
  const logger =
    deps.log ||
    ((level, event, meta) => {
      const line = JSON.stringify({ scope: 'OutgoingDispatcher', event, ...meta });
      if (level === 'error') console.error(line);
      else if (level === 'warn') console.warn(line);
      else console.info(line);
    });

  // Keep the existing "message.outgoing.*" workflow event names firing at the
  // historically observed moments (provider settled / early definitive failure).
  // Because the HTTP layer may no longer wait for provider settlement, the
  // dispatcher owns these events and de-duplicates by queue entry id.
  const emittedOutgoingWorkflowEvents = new Set<string>();
  let suppressSettlementEvents = false;

  function buildOutgoingEventPayload(store: AppStoreData, entry: OutgoingQueueEntry, msg: Message): Record<string, unknown> {
    const conv = store.conversations.find((c) => c.tenantId === entry.tenantId && c.id === entry.conversationId);
    const outOrigin = entry.origin === 'workflow' ? 'automation' : entry.origin === 'ai' ? 'ai' : 'employee';
    return {
      messageId: msg.id,
      messageText: msg.content,
      messageType: msg.messageType,
      direction: 'outgoing',
      senderType: outOrigin,
      senderId: entry.senderId,
      senderName: msg.senderName,
      channel: conv?.type === 'group' ? 'whatsapp_group' : 'whatsapp_private',
      conversationId: entry.conversationId,
      conversationStatus: conv?.status,
      contactId: conv?.contactId,
      contactName: conv?.subject,
      deliveryStatus: msg.status,
      failureReason: entry.lastError || entry.cancelReason || undefined,
    };
  }

  function emitOutgoingWorkflowEventsForSent(store: AppStoreData, entry: OutgoingQueueEntry): void {
    try {
      const dedupeKey = `${entry.tenantId}:${entry.id}:sent`;
      if (emittedOutgoingWorkflowEvents.has(dedupeKey)) return;
      emittedOutgoingWorkflowEvents.add(dedupeKey);
      if (emittedOutgoingWorkflowEvents.size > 2000) {
        const oldest = emittedOutgoingWorkflowEvents.values().next().value;
        if (oldest) emittedOutgoingWorkflowEvents.delete(oldest);
      }
      const msg = store.messages.find((m) => m.tenantId === entry.tenantId && m.id === entry.messageId);
      if (!msg) return;
      const outOrigin = entry.origin === 'workflow' ? 'automation' : entry.origin === 'ai' ? 'ai' : 'employee';
      publishEvent(store, {
        eventName:
          outOrigin === 'ai'
            ? 'message.outgoing.ai_sent'
            : outOrigin === 'automation'
              ? 'message.outgoing.automation_sent'
              : 'message.outgoing.employee_sent',
        tenantId: entry.tenantId,
        source: 'outgoing_dispatcher',
        origin: outOrigin === 'automation' ? 'workflow' : outOrigin,
        payload: buildOutgoingEventPayload(store, entry, msg),
      });
    } catch {
      // Never let workflow event publishing disturb message delivery.
    }
  }

  function emitOutgoingFailedEvent(store: AppStoreData, entry: OutgoingQueueEntry): void {
    try {
      const dedupeKey = `${entry.tenantId}:${entry.id}:failed`;
      if (emittedOutgoingWorkflowEvents.has(dedupeKey)) return;
      emittedOutgoingWorkflowEvents.add(dedupeKey);
      const msg = store.messages.find((m) => m.tenantId === entry.tenantId && m.id === entry.messageId);
      if (!msg) return;
      const outOrigin = entry.origin === 'workflow' ? 'automation' : entry.origin === 'ai' ? 'ai' : 'employee';
      publishEvent(store, {
        eventName: 'message.outgoing.failed',
        tenantId: entry.tenantId,
        source: 'outgoing_dispatcher',
        origin: outOrigin === 'automation' ? 'workflow' : outOrigin,
        payload: buildOutgoingEventPayload(store, entry, msg),
      });
    } catch {
      // best-effort
    }
  }

  // Strict per-tenant single sender coordinator state
  const activeTenantPumps = new Set<string>();
  const tenantRepumpRequested = new Set<string>();
  const inFlightConversations = new Map<string, Set<string>>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const settleWaiters = new Map<string, Array<(res: EnqueueOutgoingResult) => void>>();

  function ensureQueueArray(store: AppStoreData): OutgoingQueueEntry[] {
    if (!Array.isArray(store.outgoingQueue)) {
      store.outgoingQueue = [];
    }
    return store.outgoingQueue;
  }

  function getInFlightSet(tenantId: string): Set<string> {
    let set = inFlightConversations.get(tenantId);
    if (!set) {
      set = new Set();
      inFlightConversations.set(tenantId, set);
    }
    return set;
  }

  function clearRetryTimer(entryId: string) {
    const timer = retryTimers.get(entryId);
    if (timer) {
      clearTimeout(timer);
      retryTimers.delete(entryId);
    }
  }

  function findActiveAgent(store: AppStoreData, tenantId: string): AIAgent | undefined {
    const tenantAgents = store.aiAgents.filter((a) => a.tenantId === tenantId);
    return tenantAgents.find((a) => a.status === 'active') || tenantAgents[0];
  }

  function mapOutgoingStatusToMediaProcessingState(
    status: OutgoingMessageStatus
  ): NonNullable<MessageMedia['processingState']> {
    if (status === 'queued') return 'queued';
    if (status === 'processing') return 'sending';
    if (status === 'sent') return 'sent';
    if (status === 'delivered' || status === 'read') return 'delivered';
    return 'failed';
  }

  function resolveConversationType(
    store: AppStoreData,
    tenantId: string,
    conversationId: string
  ): 'private' | 'group' {
    const conv = store.conversations.find((c) => c.tenantId === tenantId && c.id === conversationId);
    return conv?.type === 'group' ? 'group' : 'private';
  }

  /**
   * Best-effort real-time status fan-out. Never throws into the dispatcher.
   * Only status/timing metadata is emitted — no message body leaves here.
   */
  function emitOutgoingStatus(store: AppStoreData, entry: OutgoingQueueEntry): void {
    try {
      const msg = store.messages.find((m) => m.tenantId === entry.tenantId && m.id === entry.messageId);
      if (!msg) return;
      const conversationType = resolveConversationType(store, entry.tenantId, entry.conversationId);
      publishRealtimeEvent({
        tenantId: entry.tenantId,
        type: 'message.status',
        payload: {
          messageId: entry.messageId,
          conversationId: entry.conversationId,
          conversationType,
          channel: conversationType === 'group' ? 'whatsapp_group' : 'whatsapp_private',
          status: entry.status,
          deliveryError: entry.lastError || entry.cancelReason || undefined,
          attempts: entry.attempts,
          sentAt: entry.sentAt,
          deliveredAt: entry.deliveredAt,
          readAt: entry.readAt,
          failedAt: entry.failedAt,
          cancelledAt: entry.cancelledAt,
          externalMessageId: entry.externalMessageId,
          mediaProcessingState: msg.media?.processingState,
          mediaErrorReason: msg.media?.errorReason,
        },
      });
    } catch {
      // Real-time delivery is best-effort and must never affect message processing.
    }
  }

  function syncMessageFromEntry(store: AppStoreData, entry: OutgoingQueueEntry): Message | undefined {
    const msg = store.messages.find((m) => m.tenantId === entry.tenantId && m.id === entry.messageId);
    if (!msg) return undefined;
    msg.status = entry.status;
    msg.attempts = entry.attempts;
    msg.uncertainOutcome = entry.uncertainOutcome || undefined;
    msg.deliveryError = entry.lastError || entry.cancelReason || undefined;
    msg.queuedAt = entry.queuedAt;
    msg.sentAt = entry.sentAt;
    msg.deliveredAt = entry.deliveredAt;
    msg.readAt = entry.readAt;
    msg.failedAt = entry.failedAt;
    msg.cancelledAt = entry.cancelledAt;
    if (entry.externalMessageId) {
      msg.externalMessageId = entry.externalMessageId;
    }
    const nextMediaState = mapOutgoingStatusToMediaProcessingState(entry.status);
    if (entry.media) {
      entry.media.processingState = nextMediaState;
      if (entry.status === 'failed' || entry.status === 'cancelled') {
        entry.media.errorReason = entry.lastError || entry.cancelReason || entry.media.errorReason;
      }
    }
    if (msg.media) {
      msg.media.processingState = nextMediaState;
      if (entry.status === 'failed' || entry.status === 'cancelled') {
        msg.media.errorReason = entry.lastError || entry.cancelReason || msg.media.errorReason;
      }
    }
    emitOutgoingStatus(store, entry);
    if (suppressSettlementEvents) return msg;
    if (entry.status === 'sent') {
      emitOutgoingWorkflowEventsForSent(store, entry);
    } else if (entry.status === 'failed' || entry.status === 'cancelled') {
      emitOutgoingFailedEvent(store, entry);
    }
    return msg;
  }

  function notifyWaiters(entry: OutgoingQueueEntry) {
    const waiters = settleWaiters.get(entry.id);
    if (!waiters || waiters.length === 0) return;
    settleWaiters.delete(entry.id);
    const store = storeGetter();
    const conv = store.conversations.find((c) => c.tenantId === entry.tenantId && c.id === entry.conversationId)!;
    const msg =
      store.messages.find((m) => m.tenantId === entry.tenantId && m.id === entry.messageId) ||
      syncMessageFromEntry(store, entry)!;
    const payload: EnqueueOutgoingResult = {
      queueEntry: entry,
      message: msg,
      conversation: conv,
      deduplicated: false,
      cancelled: entry.status === 'cancelled',
      deliveryError: entry.status === 'failed' || entry.status === 'cancelled' ? entry.lastError || entry.cancelReason : undefined,
    };
    for (const resolve of waiters) {
      resolve(payload);
    }
  }

  function markEntryCancelled(
    store: AppStoreData,
    entry: OutgoingQueueEntry,
    reason: string,
    detail: string,
    category: OutgoingFailureCategory = 'ai_guard_cancelled'
  ) {
    clearRetryTimer(entry.id);
    const now = new Date().toISOString();
    entry.status = 'cancelled';
    entry.cancelReason = reason;
    entry.failureCategory = category;
    entry.cancelledAt = now;
    entry.nextRetryAt = undefined;
    appendQueueEvent(entry, 'cancelled', detail, now);
    syncMessageFromEntry(store, entry);
    logger('info', 'message_cancelled', {
      tenantId: entry.tenantId,
      conversationId: entry.conversationId,
      queueEntryId: entry.id,
      messageId: entry.messageId,
      origin: entry.origin,
      reason,
    });
    notifyWaiters(entry);
  }

  function cancelPendingAIForConversation(
    tenantId: string,
    conversationId: string,
    reason: string,
    detail: string,
    onlyBelowSequence?: number
  ): number {
    const store = storeGetter();
    const queue = ensureQueueArray(store);
    let cancelledCount = 0;
    for (const entry of queue) {
      if (
        entry.tenantId === tenantId &&
        entry.conversationId === conversationId &&
        entry.origin === 'ai' &&
        entry.status === 'queued'
      ) {
        if (
          onlyBelowSequence !== undefined &&
          entry.expectedInboundSequence !== undefined &&
          entry.expectedInboundSequence >= onlyBelowSequence
        ) {
          continue;
        }
        markEntryCancelled(store, entry, reason, detail, 'ai_guard_cancelled');
        cancelledCount += 1;
      }
    }
    if (cancelledCount > 0) {
      storeSaver();
    }
    return cancelledCount;
  }

  function handleInboundMessage(params: {
    tenantId: string;
    conversationId: string;
    inboundMessageId: string;
    createdAt?: string;
  }): { inboundSequence: number; cancelledAIEntries: number } {
    const store = storeGetter();
    const conv = store.conversations.find(
      (c) => c.tenantId === params.tenantId && c.id === params.conversationId
    );
    if (!conv) return { inboundSequence: 0, cancelledAIEntries: 0 };

    conv.inboundSequence = (conv.inboundSequence || 0) + 1;
    conv.lastInboundMessageId = params.inboundMessageId;
    conv.lastInboundAt = params.createdAt || new Date().toISOString();

    const cancelledAIEntries = cancelPendingAIForConversation(
      params.tenantId,
      params.conversationId,
      'stale_newer_inbound',
      `Cancelled due to newer inbound message (${params.inboundMessageId}) at sequence ${conv.inboundSequence}.`,
      conv.inboundSequence
    );

    storeSaver();
    return { inboundSequence: conv.inboundSequence, cancelledAIEntries };
  }

  function checkAIValidity(store: AppStoreData, conv: Conversation, entry: Pick<OutgoingQueueEntry, 'origin' | 'expectedInboundSequence' | 'triggerInboundMessageId'>): {
    valid: true;
  } | {
    valid: false;
    reason: string;
    detail: string;
  } {
    if (entry.origin !== 'ai') return { valid: true };
    const agent = findActiveAgent(store, conv.tenantId);
    const guard = canSendAIForConversation(conv, agent);
    if (!guard.allowed) {
      return {
        valid: false,
        reason: `ai_status_${guard.aiStatus}`,
        detail: guard.reason,
      };
    }
    const currentSeq = conv.inboundSequence || 0;
    if (conv.type !== 'group' && entry.expectedInboundSequence !== undefined && entry.expectedInboundSequence < currentSeq) {
      return {
        valid: false,
        reason: 'stale_newer_inbound',
        detail: `Cancelled stale AI reply: conversation inbound sequence advanced (${entry.expectedInboundSequence} -> ${currentSeq}).`,
      };
    }
    if (
      conv.type !== 'group' &&
      entry.triggerInboundMessageId &&
      conv.lastInboundMessageId &&
      entry.triggerInboundMessageId !== conv.lastInboundMessageId
    ) {
      return {
        valid: false,
        reason: 'stale_newer_inbound',
        detail: 'Cancelled stale AI reply: a newer inbound customer message arrived.',
      };
    }
    return { valid: true };
  }

  function scheduleRetryTimer(entry: OutgoingQueueEntry, delayMs: number) {
    clearRetryTimer(entry.id);
    const timer = setTimeout(() => {
      retryTimers.delete(entry.id);
      const store = storeGetter();
      const latest = ensureQueueArray(store).find((e) => e.id === entry.id);
      if (latest && latest.status === 'queued') {
        latest.nextRetryAt = undefined;
        storeSaver();
        kickTenantPump(latest.tenantId);
      }
    }, delayMs);
    retryTimers.set(entry.id, timer);
  }

  function finalizeDeferredHandover(store: AppStoreData, conv: Conversation, entry: OutgoingQueueEntry): void {
    if (!entry.completeHandoverAfterSend) return;
    if (conv.aiStatus === 'human_handover') return;
    setConversationAIStatus(conv, 'human_handover');
    try {
      publishRealtimeEvent({
        tenantId: entry.tenantId,
        type: 'conversation.updated',
        payload: {
          conversationId: conv.id,
          conversation: conv,
          aiStatus: 'human_handover',
          reason: conv.lastHandoverReason || 'handover_message_settled',
        },
      });
    } catch {
      // best-effort realtime update
    }
    void store;
  }

  async function processEntry(entry: OutgoingQueueEntry): Promise<void> {
    const store = storeGetter();
    const conv = store.conversations.find((c) => c.tenantId === entry.tenantId && c.id === entry.conversationId);
    if (!conv) {
      markEntryCancelled(store, entry, 'conversation_missing', 'Conversation no longer exists.', 'definitive_failure');
      storeSaver();
      return;
    }

    // Re-validate conversation AI state & inbound watermark inside serialized per-conversation turn
    const aiCheck = checkAIValidity(store, conv, entry);
    if (!aiCheck.valid) {
      markEntryCancelled(store, entry, aiCheck.reason, aiCheck.detail, 'ai_guard_cancelled');
      finalizeDeferredHandover(store, conv, entry);
      storeSaver();
      return;
    }

    const sessionStatus = deps.getTenantSessionStatus(entry.tenantId);
    const isConnected = deps.isTenantConnected(entry.tenantId);

    if (!isConnected) {
      // Transient reconnect / connecting window -> keep safely queued for onSessionOpen or bounded retry
      if (sessionStatus === 'Reconnecting' || sessionStatus === 'Connecting') {
        if (entry.attempts >= entry.maxAttempts) {
          const now = new Date().toISOString();
          entry.status = 'failed';
          entry.failureCategory = 'pre_send_transient';
          entry.failedAt = now;
          entry.lastError = 'WhatsApp session did not reconnect within retry budget.';
          appendQueueEvent(entry, 'failed', entry.lastError, now);
          syncMessageFromEntry(store, entry);
          storeSaver();
          notifyWaiters(entry);
          return;
        }
        entry.attempts += 1;
        const delayMs = Math.min(retryMaxDelayMs, retryBaseDelayMs * Math.pow(2, entry.attempts - 1));
        const now = new Date().toISOString();
        entry.status = 'queued';
        entry.failureCategory = 'pre_send_transient';
        entry.lastError = `Session ${sessionStatus.toLowerCase()}; retrying (${entry.attempts}/${entry.maxAttempts}).`;
        entry.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
        appendQueueEvent(entry, 'queued', entry.lastError, now);
        syncMessageFromEntry(store, entry);
        storeSaver();
        scheduleRetryTimer(entry, delayMs);
        return;
      }

      // Definitively disconnected / logged out / no live socket -> honest pre-send failure
      const now = new Date().toISOString();
      entry.attempts += 1;
      entry.status = 'failed';
      entry.dispatchAttempted = false;
      entry.uncertainOutcome = false;
      entry.failureCategory = 'definitive_failure';
      entry.failedAt = now;
      entry.lastAttemptAt = now;
      entry.lastError =
        'WhatsApp socket is not connected. Reconnect or link the company WhatsApp session before sending.';
      appendQueueEvent(entry, 'failed', entry.lastError, now);
      finalizeDeferredHandover(store, conv, entry);
      syncMessageFromEntry(store, entry);
      storeSaver();
      logger('warn', 'message_pre_send_disconnected', {
        tenantId: entry.tenantId,
        conversationId: entry.conversationId,
        queueEntryId: entry.id,
        sessionStatus: sessionStatus || 'unknown',
      });
      notifyWaiters(entry);
      return;
    }

    // Transition to 'processing' and persist before calling sock.sendMessage
    const startedAt = new Date().toISOString();
    entry.status = 'processing';
    entry.attempts += 1;
    entry.processingStartedAt = startedAt;
    entry.lastAttemptAt = startedAt;
    entry.nextRetryAt = undefined;
    entry.dispatchAttempted = false;
    appendQueueEvent(entry, 'processing', `Attempt ${entry.attempts}/${entry.maxAttempts} started.`, startedAt);
    syncMessageFromEntry(store, entry);
    storeSaver();

    markOutgoingStage(entry.tenantId, entry.id, 'dispatcherStarted', {
      messageType: entry.messageType,
      hasMedia: Boolean(entry.media),
    });

    // Final AI & handover check immediately prior to socket write
    const preWriteAICheck = checkAIValidity(store, conv, entry);
    if (!preWriteAICheck.valid) {
      markEntryCancelled(store, entry, preWriteAICheck.reason, preWriteAICheck.detail, 'ai_guard_cancelled');
      finalizeDeferredHandover(store, conv, entry);
      storeSaver();
      return;
    }

    markOutgoingStage(entry.tenantId, entry.id, 'sendStarted', {
      messageType: entry.messageType,
      hasMedia: Boolean(entry.media),
    });

    const sendRes = await deps.transportSend(entry.tenantId, entry.externalChatId, entry.content, {
      beforeWrite: () => {
        entry.dispatchAttempted = true;
        storeSaver();
      },
      messageType: entry.messageType,
      media: entry.media,
      quoted:
        entry.quotedMessageId && entry.externalChatId
          ? {
              externalMessageId: entry.quotedMessageId,
              remoteJid: entry.externalChatId,
              participantJid: entry.quotedSenderJid,
              text: entry.quotedMessageText || entry.quotedMessageContent || '',
              fromMe: Boolean(entry.quotedFromMe),
            }
          : undefined,
    });

    const finishedAt = new Date().toISOString();

    if (sendRes.sent && sendRes.messageId) {
      markOutgoingStage(entry.tenantId, entry.id, 'sendCompleted', {
        messageType: entry.messageType,
        hasMedia: Boolean(entry.media),
      });
      entry.status = 'sent';
      entry.sentAt = finishedAt;
      entry.externalMessageId = sendRes.messageId;
      entry.uncertainOutcome = false;
      entry.failureCategory = undefined;
      entry.lastError = undefined;
      entry.nextRetryAt = undefined;
      appendQueueEvent(entry, 'sent', `Accepted by WhatsApp socket (${sendRes.messageId}).`, finishedAt);

      syncMessageFromEntry(store, entry);
      conv.lastMessagePreview =
        conv.type === 'group' && entry.senderType !== 'agent'
          ? `${entry.senderName.split(' ')[0]}: ${entry.content}`
          : entry.content;
      conv.lastMessageAt = finishedAt;

      const session = store.sessions.find((s) => s.tenantId === entry.tenantId);
      if (session) {
        session.messagesToday += 1;
      }

      finalizeDeferredHandover(store, conv, entry);
      storeSaver();
      logger('info', 'message_sent', {
        tenantId: entry.tenantId,
        conversationId: entry.conversationId,
        queueEntryId: entry.id,
        messageId: entry.messageId,
        externalMessageId: sendRes.messageId,
        origin: entry.origin,
        attempts: entry.attempts,
      });
      notifyWaiters(entry);
      return;
    }

    // Uncertain outcome: NEVER blindly retry!
    if (sendRes.outcome === 'uncertain') {
      entry.status = 'failed';
      entry.uncertainOutcome = true;
      entry.failureCategory = 'uncertain_delivery';
      entry.failedAt = finishedAt;
      entry.nextRetryAt = undefined;
      entry.lastError =
        sendRes.error ||
        'Delivery outcome unknown (connection interrupted during write). Not retried automatically to prevent duplicate messages.';
      appendQueueEvent(entry, 'failed', `Uncertain delivery outcome: ${entry.lastError}`, finishedAt);
      finalizeDeferredHandover(store, conv, entry);
      syncMessageFromEntry(store, entry);
      storeSaver();
      logger('warn', 'message_uncertain_outcome', {
        tenantId: entry.tenantId,
        conversationId: entry.conversationId,
        queueEntryId: entry.id,
        messageId: entry.messageId,
        attempts: entry.attempts,
        error: entry.lastError,
      });
      notifyWaiters(entry);
      return;
    }

    // Explicit pre-send transient failure: safe to retry with bounded exponential backoff
    if (sendRes.outcome === 'pre_send_failed' && sendRes.retryable) {
      if (entry.attempts < entry.maxAttempts) {
        const delayMs = Math.min(retryMaxDelayMs, retryBaseDelayMs * Math.pow(2, entry.attempts - 1));
        entry.dispatchAttempted = false;
        entry.status = 'queued';
        entry.failureCategory = 'pre_send_transient';
        entry.lastError = `${sendRes.error || 'Pre-send transient failure'} (retry ${entry.attempts}/${entry.maxAttempts} scheduled)`;
        entry.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
        appendQueueEvent(entry, 'queued', entry.lastError, finishedAt);
        syncMessageFromEntry(store, entry);
        storeSaver();
        logger('warn', 'message_retry_scheduled', {
          tenantId: entry.tenantId,
          conversationId: entry.conversationId,
          queueEntryId: entry.id,
          attempts: entry.attempts,
          maxAttempts: entry.maxAttempts,
          delayMs,
        });
        scheduleRetryTimer(entry, delayMs);
        return;
      }

      entry.status = 'failed';
      entry.dispatchAttempted = false;
      entry.failureCategory = 'pre_send_transient';
      entry.failedAt = finishedAt;
      entry.nextRetryAt = undefined;
      entry.lastError = `${sendRes.error || 'Send failed'} (max retries ${entry.maxAttempts} reached)`;
      appendQueueEvent(entry, 'failed', entry.lastError, finishedAt);
      finalizeDeferredHandover(store, conv, entry);
      syncMessageFromEntry(store, entry);
      storeSaver();
      logger('error', 'message_failed_retries_exhausted', {
        tenantId: entry.tenantId,
        conversationId: entry.conversationId,
        queueEntryId: entry.id,
        attempts: entry.attempts,
      });
      notifyWaiters(entry);
      return;
    }

    // Definitive non-retryable failure (invalid JID, protocol error, 400/403/404)
    entry.status = 'failed';
    entry.uncertainOutcome = false;
    entry.failureCategory = 'definitive_failure';
    entry.failedAt = finishedAt;
    entry.nextRetryAt = undefined;
    entry.lastError = sendRes.error || 'WhatsApp rejected the outgoing message.';
    appendQueueEvent(entry, 'failed', entry.lastError, finishedAt);
    finalizeDeferredHandover(store, conv, entry);
    syncMessageFromEntry(store, entry);
    storeSaver();
    logger('error', 'message_definitive_failure', {
      tenantId: entry.tenantId,
      conversationId: entry.conversationId,
      queueEntryId: entry.id,
      error: entry.lastError,
    });
    notifyWaiters(entry);
  }

  function pumpTenant(tenantId: string): void {
    if (activeTenantPumps.has(tenantId)) {
      tenantRepumpRequested.add(tenantId);
      return;
    }

    activeTenantPumps.add(tenantId);
    try {
      do {
        tenantRepumpRequested.delete(tenantId);
        const store = storeGetter();
        const queue = ensureQueueArray(store);
        const inFlightSet = getInFlightSet(tenantId);
        const seenConversations = new Set<string>();
        const nowMs = Date.now();

        // Any conversation with an active processing entry in store is locked for FIFO ordering
        for (const e of queue) {
          if (e.tenantId === tenantId && e.status === 'processing') {
            seenConversations.add(e.conversationId);
          }
        }
        for (const convId of inFlightSet) {
          seenConversations.add(convId);
        }

        // Collect only the FIFO head item per unlocked conversation
        const readyHeads: OutgoingQueueEntry[] = [];
        for (const entry of queue) {
          if (entry.tenantId !== tenantId || entry.status !== 'queued') continue;
          if (seenConversations.has(entry.conversationId)) continue;

          // Mark conversation seen immediately so later messages in SAME conversation stay strictly behind this head
          seenConversations.add(entry.conversationId);

          if (entry.nextRetryAt && Date.parse(entry.nextRetryAt) > nowMs) {
            continue;
          }

          readyHeads.push(entry);
        }

        const availableSlots = Math.max(0, maxConcurrentConversationsPerTenant - inFlightSet.size);
        const batch = readyHeads.slice(0, availableSlots);

        for (const entry of batch) {
          inFlightSet.add(entry.conversationId);
          Promise.resolve()
            .then(() => processEntry(entry))
            .catch((err) => {
              logger('error', 'dispatcher_unexpected_error', {
                tenantId,
                queueEntryId: entry.id,
                error: err instanceof Error ? err.message : String(err),
              });
            })
            .finally(() => {
              inFlightSet.delete(entry.conversationId);
              kickTenantPump(tenantId);
            });
        }
      } while (tenantRepumpRequested.has(tenantId));
    } finally {
      activeTenantPumps.delete(tenantId);
    }
  }

  function kickTenantPump(tenantId: string) {
    pumpTenant(tenantId);
  }

  function enqueueOutgoingMessage(input: EnqueueOutgoingInput): EnqueueOutgoingResult {
    const store = storeGetter();
    const queue = ensureQueueArray(store);
    const conv = store.conversations.find(
      (c) => c.tenantId === input.tenantId && c.id === input.conversationId
    );
    if (!conv) {
      throw new Error('Conversation not found.');
    }
    const content = input.content?.trim();
    if (!content) {
      throw new Error('Message content is required.');
    }

    const idempotencyKey =
      input.idempotencyKey?.trim() || `idemp_${input.conversationId}_${crypto.randomUUID()}`;

    // Idempotency deduplication check
    const existingEntry = queue.find(
      (e) => e.tenantId === input.tenantId && e.idempotencyKey === idempotencyKey
    );
    if (existingEntry) {
      const existingMsg =
        store.messages.find((m) => m.tenantId === input.tenantId && m.id === existingEntry.messageId) ||
        syncMessageFromEntry(store, existingEntry)!;
      logger('info', 'duplicate_request_deduplicated', {
        tenantId: input.tenantId,
        conversationId: conv.id,
        queueEntryId: existingEntry.id,
        idempotencyKey,
      });
      return {
        queueEntry: existingEntry,
        message: existingMsg,
        conversation: conv,
        deduplicated: true,
        cancelled: existingEntry.status === 'cancelled',
        deliveryError: existingEntry.lastError || existingEntry.cancelReason,
      };
    }

    const effectiveSenderType: 'agent' | 'ai' =
      input.senderType || (input.origin === 'ai' ? 'ai' : 'agent');

    // Human takeover synchronously transitions conversation and cancels pending queued AI replies
    if (input.origin === 'human' && effectiveSenderType === 'agent') {
      setConversationAIStatus(conv, 'human_handover');
      cancelPendingAIForConversation(
        input.tenantId,
        conv.id,
        'human_handover',
        'Cancelled queued AI response because human agent took over the conversation.'
      );
    }

    const now = new Date().toISOString();
    const queueEntryId = `outq_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const messageId = `m_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;

    const initialMedia: MessageMedia | undefined = input.media
      ? {
          ...input.media,
          processingState: 'queued',
        }
      : undefined;

    const entry: OutgoingQueueEntry = {
      id: queueEntryId,
      tenantId: input.tenantId,
      conversationId: conv.id,
      externalChatId: conv.externalChatId || '',
      messageId,
      idempotencyKey,
      origin: input.origin,
      senderType: effectiveSenderType,
      senderId: input.senderId || undefined,
      senderName: input.senderName,
      content,
      messageType: input.messageType || 'text',
      media: initialMedia,
      quotedMessageContent: input.quotedMessageContent || undefined,
      quotedMessageId: input.quotedMessageId || undefined,
      quotedSenderJid: input.quotedSenderJid || undefined,
      quotedFromMe: input.quotedFromMe,
      quotedMessageText: input.quotedMessageText || undefined,
      workflowId: input.workflowId,
      workflowExecutionId: input.workflowExecutionId,
      status: 'queued',
      attempts: 0,
      maxAttempts: Math.max(1, input.maxAttempts ?? maxAttemptsDefault),
      dispatchAttempted: false,
      uncertainOutcome: false,
      expectedInboundSequence: input.expectedInboundSequence ?? conv.inboundSequence ?? 0,
      triggerInboundMessageId: input.triggerInboundMessageId,
      completeHandoverAfterSend: input.completeHandoverAfterSend,
      aiConfidence: input.aiConfidence,
      detectedIntent: input.detectedIntent,
      queuedAt: now,
      events: [{ at: now, status: 'queued', detail: `Queued via centralized dispatcher (${input.origin}).` }],
    };

    // Validate AI status & watermark right at enqueue so cancelled AI entries never enter active send path
    const aiCheck = checkAIValidity(store, conv, entry);
    if (!aiCheck.valid) {
      entry.status = 'cancelled';
      entry.cancelReason = aiCheck.reason;
      entry.failureCategory = 'ai_guard_cancelled';
      entry.cancelledAt = now;
      if (entry.media) {
        entry.media.processingState = 'failed';
        entry.media.errorReason = aiCheck.detail;
      }
      finalizeDeferredHandover(store, conv, entry);
      appendQueueEvent(entry, 'cancelled', aiCheck.detail, now);
    }

    const msg: Message = {
      id: messageId,
      tenantId: input.tenantId,
      conversationId: conv.id,
      externalMessageId: `local_${queueEntryId}`,
      queueEntryId: entry.id,
      idempotencyKey,
      senderId: entry.senderId,
      senderName: entry.senderName,
      senderType: effectiveSenderType,
      messageType: input.messageType || 'text',
      content,
      media: entry.media ? { ...entry.media } : undefined,
      quotedMessageContent: entry.quotedMessageContent,
      replyToMessageId: entry.quotedMessageId,
      quotedSenderJid: entry.quotedSenderJid,
      quotedFromMe: entry.quotedFromMe,
      status: entry.status,
      attempts: 0,
      deliveryError: entry.cancelReason ? aiCheck.valid ? undefined : aiCheck.detail : undefined,
      queuedAt: now,
      cancelledAt: entry.cancelledAt,
      createdAt: now,
      aiConfidence: entry.aiConfidence,
      detectedIntent: entry.detectedIntent,
    };

    queue.push(entry);
    store.messages.push(msg);

    if (entry.status !== 'cancelled') {
      conv.lastMessagePreview =
        conv.type === 'group' && msg.senderType !== 'agent'
          ? `${msg.senderName.split(' ')[0]}: ${msg.content}`
          : msg.content;
      conv.lastMessageAt = now;
      if (msg.senderType === 'agent' || msg.senderType === 'ai') {
        conv.unreadCount = 0;
      }
    }

    storeSaver();
    logger('info', entry.status === 'cancelled' ? 'ai_enqueue_blocked' : 'message_queued', {
      tenantId: input.tenantId,
      conversationId: conv.id,
      queueEntryId: entry.id,
      messageId: msg.id,
      origin: entry.origin,
      status: entry.status,
    });

    if (entry.status === 'queued') {
      markOutgoingStage(input.tenantId, queueEntryId, 'requestReceived', {
      messageType: entry.messageType,
      hasMedia: Boolean(entry.media),
    });
    markOutgoingStage(input.tenantId, queueEntryId, 'enqueued', {
      messageType: entry.messageType,
      hasMedia: Boolean(entry.media),
    });

    kickTenantPump(input.tenantId);
    }

    // Real-time fan-out so the sender's optimistic row reconciles immediately and
    // other open clients see the new message without waiting for the provider write.
    try {
      publishRealtimeEvent({
        tenantId: input.tenantId,
        type: 'message.created',
        payload: {
          message: msg,
          conversation: conv,
          conversationType: conv.type,
          channel: conv.type === 'group' ? 'whatsapp_group' : 'whatsapp_private',
          origin: entry.origin,
        },
      });
    } catch {
      // best-effort
    }

    if (entry.status === 'cancelled') {
      emitOutgoingFailedEvent(store, entry);
    }

    return {
      queueEntry: entry,
      message: msg,
      conversation: conv,
      deduplicated: false,
      cancelled: entry.status === 'cancelled',
      deliveryError: msg.deliveryError,
    };
  }

  /**
   * Manual, agent-initiated retry of a failed outgoing message.
   * Re-uses the existing message row and queue entry (no duplicate message),
   * and refuses to blindly resend messages whose delivery outcome is unknown.
   */
  function retryFailedEntry(
    tenantId: string,
    messageId: string
  ):
    | { ok: true; message: Message; queueEntry: OutgoingQueueEntry }
    | { ok: false; error: string } {
    const store = storeGetter();
    const queue = ensureQueueArray(store);
    const entry = queue.find((e) => e.tenantId === tenantId && e.messageId === messageId);
    if (!entry) {
      return { ok: false, error: 'No delivery attempt exists for this message.' };
    }
    if (entry.status !== 'failed' && entry.status !== 'cancelled') {
      return { ok: false, error: 'Only failed or cancelled messages can be retried.' };
    }
    if (entry.uncertainOutcome) {
      return {
        ok: false,
        error:
          'Delivery outcome is unknown. Verify on the linked WhatsApp phone before resending to avoid duplicates.',
      };
    }
    if (entry.origin === 'ai') {
      const conv = store.conversations.find((c) => c.tenantId === tenantId && c.id === entry.conversationId);
      if (conv) {
        const guard = canSendAIForConversation(conv, findActiveAgent(store, tenantId));
        if (!guard.allowed) {
          return { ok: false, error: guard.reason };
        }
      }
    }

    const now = new Date().toISOString();
    entry.status = 'queued';
    entry.attempts = 0;
    entry.nextRetryAt = undefined;
    entry.lastError = undefined;
    entry.failureCategory = undefined;
    entry.failedAt = undefined;
    entry.cancelledAt = undefined;
    entry.cancelReason = undefined;
    appendQueueEvent(entry, 'queued', 'Manual retry requested by agent.', now);
    const msg = syncMessageFromEntry(store, entry);
    storeSaver();
    kickTenantPump(tenantId);
    if (!msg) {
      return { ok: false, error: 'Message record could not be loaded for retry.' };
    }
    return { ok: true, message: msg, queueEntry: entry };
  }

  async function enqueueAndWait(
    input: EnqueueOutgoingInput,
    waitMs = 4000
  ): Promise<EnqueueOutgoingResult> {
    const initial = enqueueOutgoingMessage(input);
    if (initial.deduplicated || initial.cancelled) {
      return initial;
    }
    const curStatus = initial.queueEntry.status;
    if (curStatus === 'sent' || curStatus === 'delivered' || curStatus === 'read' || curStatus === 'failed' || curStatus === 'cancelled') {
      return initial;
    }

    return new Promise<EnqueueOutgoingResult>((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        const list = settleWaiters.get(initial.queueEntry.id);
        if (list) {
          const next = list.filter((fn) => fn !== waiter);
          if (next.length > 0) settleWaiters.set(initial.queueEntry.id, next);
          else settleWaiters.delete(initial.queueEntry.id);
        }
        const store = storeGetter();
        const conv = store.conversations.find((c) => c.id === initial.conversation.id) || initial.conversation;
        const msg = store.messages.find((m) => m.id === initial.message.id) || initial.message;
        const entry =
          ensureQueueArray(store).find((e) => e.id === initial.queueEntry.id) || initial.queueEntry;
        resolve({
          queueEntry: entry,
          message: msg,
          conversation: conv,
          deduplicated: false,
          cancelled: entry.status === 'cancelled',
          deliveryError: entry.lastError || entry.cancelReason,
        });
      }, waitMs);

      const waiter = (res: EnqueueOutgoingResult) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(res);
      };

      const existing = settleWaiters.get(initial.queueEntry.id) || [];
      existing.push(waiter);
      settleWaiters.set(initial.queueEntry.id, existing);
    });
  }

  function applyMessageStatusUpdates(tenantId: string, updates: WAMessageUpdate[]): number {
    const store = storeGetter();
    const queue = ensureQueueArray(store);
    let updatedCount = 0;

    for (const upd of updates) {
      const updatedBefore = updatedCount;
      const extId = upd.key?.id;
      const rawStatus = upd.update?.status;
      if (!extId || typeof rawStatus !== 'number') continue;

      let mappedStatus: OutgoingMessageStatus | null = null;
      if (rawStatus === 0) mappedStatus = 'failed';
      else if (rawStatus === 2) mappedStatus = 'sent';
      else if (rawStatus === 3) mappedStatus = 'delivered';
      else if (rawStatus === 4 || rawStatus === 5) mappedStatus = 'read';

      if (!mappedStatus) continue;
      const now = new Date().toISOString();

      const matchingEntries = queue.filter(
        (e) => e.tenantId === tenantId && e.externalMessageId === extId
      );
      const matchingMessages = store.messages.filter(
        (m) => m.tenantId === tenantId && m.externalMessageId === extId
      );

      for (const entry of matchingEntries) {
        if (mappedStatus === 'failed') {
          if (entry.status !== 'delivered' && entry.status !== 'read' && entry.status !== 'failed') {
            entry.status = 'failed';
            entry.failedAt = now;
            entry.lastError = entry.lastError || 'WhatsApp returned delivery error ACK (0).';
            appendQueueEvent(entry, 'failed', 'WhatsApp ACK ERROR (0).', now);
            updatedCount += 1;
          }
        } else {
          const canAdvance =
            entry.status === 'processing' ||
            (entry.status === 'failed' && entry.uncertainOutcome) ||
            STATUS_RANK[mappedStatus] > STATUS_RANK[entry.status];
          if (canAdvance) {
            entry.status = mappedStatus;
            entry.uncertainOutcome = false;
            entry.lastError = undefined;
            if (!entry.sentAt) entry.sentAt = now;
            if ((mappedStatus === 'delivered' || mappedStatus === 'read') && !entry.deliveredAt) {
              entry.deliveredAt = now;
            }
            if (mappedStatus === 'read' && !entry.readAt) {
              entry.readAt = now;
            }
            appendQueueEvent(entry, mappedStatus, `WhatsApp ACK status=${rawStatus} (${mappedStatus}).`, now);
            if (mappedStatus === 'delivered' || mappedStatus === 'read') {
              markOutgoingStage(tenantId, entry.id, 'ackReceived', {
                messageType: entry.messageType,
                hasMedia: Boolean(entry.media),
              });
            }
            updatedCount += 1;
          }
        }
        syncMessageFromEntry(store, entry);
      }

      for (const msg of matchingMessages) {
        if (mappedStatus === 'failed') {
          if (msg.status !== 'delivered' && msg.status !== 'read' && msg.status !== 'failed') {
            msg.status = 'failed';
            msg.failedAt = now;
            msg.deliveryError = msg.deliveryError || 'WhatsApp returned delivery error ACK (0).';
            if (msg.media) {
              msg.media.processingState = 'failed';
              msg.media.errorReason = msg.deliveryError;
            }
            updatedCount += 1;
          }
        } else if (
          msg.status === 'processing' ||
          (msg.status === 'failed' && msg.uncertainOutcome) ||
          STATUS_RANK[mappedStatus] > STATUS_RANK[msg.status]
        ) {
          msg.status = mappedStatus;
          msg.uncertainOutcome = undefined;
          msg.deliveryError = undefined;
          if (!msg.sentAt) msg.sentAt = now;
          if ((mappedStatus === 'delivered' || mappedStatus === 'read') && !msg.deliveredAt) {
            msg.deliveredAt = now;
          }
          if (mappedStatus === 'read' && !msg.readAt) {
            msg.readAt = now;
          }
          if (msg.media) {
            msg.media.processingState = mapOutgoingStatusToMediaProcessingState(mappedStatus);
            msg.media.errorReason = undefined;
          }
          updatedCount += 1;
        }
      }

      if (updatedCount > updatedBefore) {
        logger('info', 'ack_updated', {
          tenantId,
          externalMessageId: extId,
          waStatusCode: rawStatus,
          mappedStatus,
        });
        for (const msg of matchingMessages) {
          try {
            const conversationType = resolveConversationType(store, tenantId, msg.conversationId);
            publishRealtimeEvent({
              tenantId,
              type: 'message.status',
              payload: {
                messageId: msg.id,
                conversationId: msg.conversationId,
                conversationType,
                channel: conversationType === 'group' ? 'whatsapp_group' : 'whatsapp_private',
                status: msg.status,
                deliveryError: msg.deliveryError,
                sentAt: msg.sentAt,
                deliveredAt: msg.deliveredAt,
                readAt: msg.readAt,
                failedAt: msg.failedAt,
                externalMessageId: msg.externalMessageId,
                mediaProcessingState: msg.media?.processingState,
                mediaErrorReason: msg.media?.errorReason,
              },
            });
          } catch {
            // best-effort
          }
        }
      }
    }

    if (updatedCount > 0) {
      storeSaver();
    }
    return updatedCount;
  }

  function reconcileOutboundEcho(
    tenantId: string,
    externalChatId: string,
    externalMessageId: string,
    content: string
  ): boolean {
    const store = storeGetter();
    const queue = ensureQueueArray(store);
    const trimmed = content.trim();

    // 1. Exact externalMessageId match on existing message or queue entry
    const byIdMsg = store.messages.find(
      (m) => m.tenantId === tenantId && m.externalMessageId === externalMessageId
    );
    const byIdQueue = queue.find(
      (e) => e.tenantId === tenantId && e.externalMessageId === externalMessageId
    );
    if (byIdMsg || byIdQueue) {
      return true;
    }

    // 2. Crash-recovery echo reconciliation: match an uncertain-outcome / processing entry with same chat & text
    const now = Date.now();
    const matchingUncertain = queue.find(
      (e) =>
        e.tenantId === tenantId &&
        e.externalChatId === externalChatId &&
        !e.externalMessageId &&
        e.content.trim() === trimmed &&
        (e.status === 'processing' || (e.status === 'failed' && e.uncertainOutcome)) &&
        now - Date.parse(e.processingStartedAt || e.queuedAt) < 10 * 60_000
    );

    if (matchingUncertain) {
      const iso = new Date().toISOString();
      matchingUncertain.externalMessageId = externalMessageId;
      matchingUncertain.status = 'sent';
      matchingUncertain.uncertainOutcome = false;
      matchingUncertain.lastError = undefined;
      matchingUncertain.failureCategory = undefined;
      if (!matchingUncertain.sentAt) matchingUncertain.sentAt = iso;
      appendQueueEvent(matchingUncertain, 'sent', `Reconciled via WhatsApp echo (${externalMessageId}).`, iso);
      syncMessageFromEntry(store, matchingUncertain);
      storeSaver();
      logger('info', 'echo_reconciled_uncertain', {
        tenantId,
        queueEntryId: matchingUncertain.id,
        externalMessageId,
      });
      return true;
    }

    return false;
  }

  function onSessionOpen(tenantId: string): void {
    const store = storeGetter();
    const queue = ensureQueueArray(store);
    let woken = 0;
    for (const entry of queue) {
      if (entry.tenantId === tenantId && entry.status === 'queued' && entry.nextRetryAt) {
        clearRetryTimer(entry.id);
        entry.nextRetryAt = undefined;
        woken += 1;
      }
    }
    if (woken > 0) {
      storeSaver();
    }
    logger('info', 'session_open_pump', { tenantId, wokenQueuedEntries: woken });
    kickTenantPump(tenantId);
  }

  function recoverOutgoingQueues(): OutgoingQueueRecoverySummary {
    const store = storeGetter();
    const queue = ensureQueueArray(store);
    let recoveredQueued = 0;
    let resolvedUncertain = 0;
    let promotedSent = 0;
    const now = new Date().toISOString();
    const tenantsWithQueued = new Set<string>();

    // Boot recovery must never re-fire outgoing workflow events for historical entries.
    suppressSettlementEvents = true;
    try {
    for (const entry of queue) {
      if (entry.status === 'processing') {
        if (entry.externalMessageId) {
          entry.status = 'sent';
          entry.sentAt = entry.sentAt || now;
          entry.uncertainOutcome = false;
          entry.lastError = undefined;
          appendQueueEvent(entry, 'sent', 'Recovered already-accepted message ID on startup.', now);
          syncMessageFromEntry(store, entry);
          promotedSent += 1;
        } else if (entry.dispatchAttempted) {
          // Process crashed mid-send without confirmed WhatsApp message ID: NEVER blindly resend!
          entry.status = 'failed';
          entry.uncertainOutcome = true;
          entry.failureCategory = 'uncertain_delivery';
          entry.failedAt = now;
          entry.lastError =
            'Server restarted while message send was in progress; outcome is unknown so it was not resent automatically.';
          appendQueueEvent(entry, 'failed', 'Marked uncertain on startup recovery without blind retry.', now);
          syncMessageFromEntry(store, entry);
          resolvedUncertain += 1;
        } else {
          // Crashed before write was attempted: safe to re-queue
          entry.status = 'queued';
          entry.nextRetryAt = undefined;
          appendQueueEvent(entry, 'queued', 'Re-queued on startup (interrupted prior to socket write).', now);
          syncMessageFromEntry(store, entry);
          recoveredQueued += 1;
          tenantsWithQueued.add(entry.tenantId);
        }
      } else if (entry.status === 'queued') {
        entry.nextRetryAt = undefined;
        syncMessageFromEntry(store, entry);
        recoveredQueued += 1;
        tenantsWithQueued.add(entry.tenantId);
      }
    }

    storeSaver();
    logger('info', 'startup_queue_recovery', {
      recoveredQueued,
      resolvedUncertain,
      promotedSent,
    });

    for (const tenantId of tenantsWithQueued) {
      if (deps.isTenantConnected(tenantId)) {
        kickTenantPump(tenantId);
      }
    }

    return { recoveredQueued, resolvedUncertain, promotedSent };
    } finally {
      suppressSettlementEvents = false;
    }
  }

  function getTenantQueueSnapshot(tenantId: string): OutgoingQueueEntry[] {
    const store = storeGetter();
    return ensureQueueArray(store).filter((e) => e.tenantId === tenantId);
  }

  function getTenantQueueStats(tenantId: string) {
    const entries = getTenantQueueSnapshot(tenantId);
    const nowMs = Date.now();
    let depth = 0;
    let processingCount = 0;
    let failedCount = 0;
    let uncertainCount = 0;
    let oldestPendingAgeMs: number | null = null;
    for (const e of entries) {
      if (e.status === 'queued') {
        depth += 1;
        const age = Math.max(0, nowMs - Date.parse(e.queuedAt));
        if (Number.isFinite(age) && (oldestPendingAgeMs === null || age > oldestPendingAgeMs)) {
          oldestPendingAgeMs = age;
        }
      } else if (e.status === 'processing') {
        processingCount += 1;
        const age = Math.max(0, nowMs - Date.parse(e.processingStartedAt || e.queuedAt));
        if (Number.isFinite(age) && (oldestPendingAgeMs === null || age > oldestPendingAgeMs)) {
          oldestPendingAgeMs = age;
        }
      } else if (e.status === 'failed') {
        failedCount += 1;
        if (e.uncertainOutcome) uncertainCount += 1;
      }
    }
    return { depth, oldestPendingAgeMs, processingCount, failedCount, uncertainCount };
  }

  function dispose(): void {
    for (const timer of retryTimers.values()) {
      clearTimeout(timer);
    }
    retryTimers.clear();
    settleWaiters.clear();
    inFlightConversations.clear();
    activeTenantPumps.clear();
    tenantRepumpRequested.clear();
  }

  return {
    enqueueOutgoingMessage,
    enqueueAndWait,
    retryFailedEntry,
    kickTenantPump,
    onSessionOpen,
    handleInboundMessage,
    cancelPendingAIForConversation,
    applyMessageStatusUpdates,
    reconcileOutboundEcho,
    recoverOutgoingQueues,
    getTenantQueueSnapshot,
    getTenantQueueStats,
    dispose,
  };
}

export type OutgoingDispatcher = ReturnType<typeof createOutgoingDispatcher>;

