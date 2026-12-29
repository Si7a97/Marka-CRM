import type { AppStoreData, Conversation, Message } from '../../src/types.ts';
import { createGhlClient, type GhlClient } from './ghlClient.ts';
import { getGhlConfig } from './ghlConfig.ts';
import { ensureFreshAccessToken } from './ghlOAuth.ts';
import {
  findMappingByGhlContact,
  findParticipantMapping,
  getNativeSyncRecord,
  recordNativeSync,
} from './ghlStore.ts';

/**
 * Adapter layer between Marka CRM messaging and GoHighLevel Conversations.
 *
 * IMPORTANT (verified against the official Marketplace docs):
 * HighLevel Conversation Providers are contact-scoped ("One conversationId is
 * maintained per contact") and the inbound-message API accepts only
 * conversationId/contactId — there is no group id, participant list or group
 * sender identity. Native WhatsApp GROUP conversations therefore cannot be
 * represented in GHL Conversations. Group conversations are refused here and
 * are served exclusively by the embedded Group Inbox (Custom Page).
 */

export function isWhatsAppGroupConversation(conv: Pick<Conversation, 'type' | 'externalChatId'>): boolean {
  return conv.type === 'group' || String(conv.externalChatId || '').endsWith('@g.us');
}

export function describeNativeGhlSupport(
  conv: Pick<Conversation, 'type' | 'externalChatId'>
): { supported: true } | { supported: false; reason: string } {
  if (isWhatsAppGroupConversation(conv)) {
    return {
      supported: false,
      reason:
        'GoHighLevel Conversation Providers are contact-scoped and cannot represent multi-participant WhatsApp groups. Use the embedded Marka CRM Group Inbox.',
    };
  }
  return { supported: true };
}

export interface NativeSyncResult {
  status: 'synced' | 'failed' | 'unsupported' | 'duplicate';
  ghlMessageId?: string;
  conversationId?: string;
  error?: string;
}

function syncKey(tenantId: string, locationId: string, messageId: string): string {
  return `${tenantId}:${locationId}:${messageId}`;
}

function mediaPlaceholder(msg: Message): string {
  switch (msg.messageType) {
    case 'image':
      return '📷 Image';
    case 'video':
      return '🎬 Video';
    case 'voice':
      return '🎤 Voice note';
    case 'audio':
      return '🎵 Audio';
    case 'document':
      return `📄 ${msg.media?.fileName || 'Document'}`;
    case 'sticker':
      return '🏷️ Sticker';
    default:
      return '';
  }
}

/**
 * Mirrors a single Marka CRM message into GHL Conversations for a linked
 * location. Only 1:1 conversations with an explicit participant → GHL contact
 * mapping are supported. Idempotent per (tenant, location, message).
 */
export async function syncMessageToGhlNative(params: {
  store: AppStoreData;
  tenantId: string;
  locationId: string;
  messageId: string;
  client?: GhlClient;
}): Promise<NativeSyncResult> {
  const { store, tenantId, locationId, messageId } = params;
  const key = syncKey(tenantId, locationId, messageId);
  const existing = getNativeSyncRecord(key);
  if (existing?.status === 'synced') {
    return {
      status: 'duplicate',
      ghlMessageId: existing.ghlMessageId,
      conversationId: existing.conversationId,
    };
  }

  const msg = store.messages.find((m) => m.tenantId === tenantId && m.id === messageId);
  if (!msg) return { status: 'failed', error: 'Message not found.' };
  const conv = store.conversations.find((c) => c.tenantId === tenantId && c.id === msg.conversationId);
  if (!conv) return { status: 'failed', error: 'Conversation not found.' };

  const direction: 'inbound' | 'outbound' = msg.senderType === 'contact' ? 'inbound' : 'outbound';
  const fail = (error: string, status: 'failed' | 'unsupported' = 'failed'): NativeSyncResult => {
    recordNativeSync({
      key,
      tenantId,
      locationId,
      messageId,
      conversationId: conv.id,
      direction,
      status,
      error,
      createdAt: new Date().toISOString(),
    });
    return { status, error };
  };

  const support = describeNativeGhlSupport(conv);
  if (!support.supported) return fail(support.reason, 'unsupported');

  const cfg = getGhlConfig();
  if (!cfg.conversationProviderId) {
    return fail('GHL_CONVERSATION_PROVIDER_ID is not configured. Native conversation sync is disabled.');
  }

  const participantJid = msg.senderJid || conv.externalChatId;
  const mapping =
    findParticipantMapping(tenantId, locationId, conv.id, participantJid) ||
    findParticipantMapping(tenantId, locationId, conv.id, conv.externalChatId);
  if (!mapping) return fail('No GHL contact mapping exists for this WhatsApp participant.');

  const client = params.client || createGhlClient();
  const tokenResult = await ensureFreshAccessToken(locationId, { client });
  if (!tokenResult.ok) return fail(tokenResult.error);

  const body = msg.content?.trim() || mediaPlaceholder(msg) || `[${msg.messageType}]`;
  try {
    const res = await client.addInboundMessage(
      {
        type: 'Custom',
        conversationProviderId: cfg.conversationProviderId,
        contactId: mapping.ghlContactId,
        message: body,
        direction,
        date: msg.createdAt,
        altId: msg.id,
      },
      tokenResult.accessToken
    );
    if (res.success === false) {
      return fail(res.message || 'GoHighLevel rejected the message.');
    }
    recordNativeSync({
      key,
      tenantId,
      locationId,
      messageId,
      conversationId: conv.id,
      direction,
      status: 'synced',
      ghlMessageId: res.messageId,
      createdAt: new Date().toISOString(),
    });
    return { status: 'synced', ghlMessageId: res.messageId, conversationId: res.conversationId };
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'GoHighLevel message sync failed.');
  }
}

/**
 * Resolves a GHL contact (from an outbound provider webhook) to the WhatsApp
 * conversation it is mapped to. Refuses group conversations — GHL cannot
 * represent them, and sending a group message from a contact would be wrong.
 */
export function resolveMappedConversationForGhlContact(params: {
  store: AppStoreData;
  tenantId: string;
  locationId: string;
  ghlContactId: string;
}): { ok: true; conversation: Conversation } | { ok: false; error: string } {
  const mapping = findMappingByGhlContact(params.tenantId, params.locationId, params.ghlContactId);
  if (!mapping) return { ok: false, error: 'No WhatsApp participant is mapped to this GoHighLevel contact.' };
  const conv = params.store.conversations.find(
    (c) => c.tenantId === params.tenantId && c.id === mapping.conversationId
  );
  if (!conv) return { ok: false, error: 'Mapped WhatsApp conversation no longer exists.' };
  if (isWhatsAppGroupConversation(conv)) {
    return { ok: false, error: 'WhatsApp groups are not mapped to GoHighLevel contacts.' };
  }
  return { ok: true, conversation: conv };
}

