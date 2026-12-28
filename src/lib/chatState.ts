import type { Message } from '../types.ts';

/**
 * Pure helpers for optimistic message rendering and real-time reconciliation.
 * Kept free of React/DOM so they can be unit tested directly.
 */

export interface OptimisticMessage {
  localId: string;
  conversationId: string;
  idempotencyKey: string;
  senderName: string;
  content: string;
  createdAt: string;
  status: 'queued' | 'failed';
  error?: string;
}

export function toOptimisticRow(opt: OptimisticMessage): Message {
  return {
    id: opt.localId,
    tenantId: '',
    conversationId: opt.conversationId,
    externalMessageId: `local_${opt.localId}`,
    idempotencyKey: opt.idempotencyKey,
    senderName: opt.senderName,
    senderType: 'agent',
    messageType: 'text',
    content: opt.content,
    status: opt.status === 'failed' ? 'failed' : 'queued',
    deliveryError: opt.error,
    createdAt: opt.createdAt,
  };
}

function sortByCreatedAt(list: Message[]): Message[] {
  return [...list].sort((a, b) => {
    const ta = Date.parse(a.createdAt) || 0;
    const tb = Date.parse(b.createdAt) || 0;
    if (ta !== tb) return ta - tb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Merges server messages with still-pending optimistic rows.
 * A server message with the same idempotencyKey always wins (no duplicates).
 */
export function mergeOptimisticMessages(
  serverMessages: Message[],
  optimistic: OptimisticMessage[],
  conversationId: string | null
): Message[] {
  if (!conversationId) return serverMessages;
  const confirmedKeys = new Set<string>();
  for (const msg of serverMessages) {
    if (msg.idempotencyKey) confirmedKeys.add(msg.idempotencyKey);
  }
  const pending = optimistic.filter(
    (opt) => opt.conversationId === conversationId && !confirmedKeys.has(opt.idempotencyKey)
  );
  if (pending.length === 0) return serverMessages;
  return sortByCreatedAt([...serverMessages, ...pending.map(toOptimisticRow)]);
}

/**
 * Inserts or replaces a server-confirmed message without duplicating it
 * (matched by id, then by idempotencyKey).
 */
export function upsertMessage(list: Message[], incoming: Message): Message[] {
  const byId = list.findIndex((m) => m.id === incoming.id);
  if (byId !== -1) {
    const next = [...list];
    next[byId] = { ...next[byId], ...incoming };
    return next;
  }
  if (incoming.idempotencyKey) {
    const byKey = list.findIndex((m) => m.idempotencyKey === incoming.idempotencyKey);
    if (byKey !== -1) {
      const next = [...list];
      next[byKey] = { ...next[byKey], ...incoming };
      return next;
    }
  }
  return sortByCreatedAt([...list, incoming]);
}

export interface StatusPatch {
  messageId?: string;
  status?: string;
  deliveryError?: string;
  sentAt?: string;
  deliveredAt?: string;
  readAt?: string;
  failedAt?: string;
  cancelledAt?: string;
  attempts?: number;
  externalMessageId?: string;
  mediaProcessingState?: string;
  mediaErrorReason?: string;
}

const STATUS_RANK: Record<string, number> = {
  queued: 0,
  processing: 1,
  failed: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  cancelled: 5,
};

/**
 * Applies a real-time status patch. Status never regresses (an out-of-order
 * ACK can never move a message from delivered back to sent).
 */
export function applyStatusPatch(list: Message[], patch: StatusPatch): Message[] {
  if (!patch.messageId || !patch.status) return list;
  const idx = list.findIndex((m) => m.id === patch.messageId);
  if (idx === -1) return list;
  const current = list[idx];
  const nextStatus = patch.status as Message['status'];
  const currentRank = STATUS_RANK[current.status] ?? 0;
  const nextRank = STATUS_RANK[nextStatus] ?? 0;
  const allowRegress = nextStatus === 'failed' || nextStatus === 'cancelled';
  if (!allowRegress && nextRank < currentRank) return list;
  if (current.status === nextStatus && !patch.deliveryError && !patch.mediaProcessingState) return list;

  const updated: Message = {
    ...current,
    status: nextStatus,
    deliveryError:
      patch.deliveryError ??
      (nextStatus === 'failed' || nextStatus === 'cancelled' ? current.deliveryError : undefined),
    sentAt: patch.sentAt ?? current.sentAt,
    deliveredAt: patch.deliveredAt ?? current.deliveredAt,
    readAt: patch.readAt ?? current.readAt,
    failedAt: patch.failedAt ?? current.failedAt,
    cancelledAt: patch.cancelledAt ?? current.cancelledAt,
    attempts: typeof patch.attempts === 'number' ? patch.attempts : current.attempts,
    externalMessageId: patch.externalMessageId || current.externalMessageId,
  };
  if (current.media && patch.mediaProcessingState) {
    updated.media = {
      ...current.media,
      processingState: patch.mediaProcessingState as NonNullable<Message['media']>['processingState'],
      errorReason: patch.mediaErrorReason ?? current.media.errorReason,
    };
  }
  const next = [...list];
  next[idx] = updated;
  return next;
}

/** Builds the conversation-row preview/unread update for a newly received message. */
export function buildConversationPreviewPatch(input: {
  message: Message;
  conversationType: 'private' | 'group';
  isOpenConversation: boolean;
}): {
  lastMessagePreview: string;
  lastMessageAt: string;
  unreadIncrement: number;
} {
  const { message, conversationType, isOpenConversation } = input;
  const body =
    message.content ||
    (message.messageType === 'image'
      ? '📷 Image'
      : message.messageType === 'sticker'
        ? '🏷️ Sticker'
        : message.messageType === 'voice'
          ? '🎤 Voice note'
          : message.messageType === 'audio'
            ? '🎵 Audio'
            : message.messageType === 'video'
              ? '🎬 Video'
              : message.messageType === 'document'
                ? `📄 ${message.media?.fileName || 'Document'}`
                : '');
  const preview =
    conversationType === 'group' && message.senderType === 'contact'
      ? `${message.senderName.split(' ')[0]}: ${body}`
      : body;
  const isInbound = message.senderType === 'contact';
  return {
    lastMessagePreview: preview,
    lastMessageAt: message.createdAt,
    unreadIncrement: isInbound && !isOpenConversation ? 1 : 0,
  };
}
