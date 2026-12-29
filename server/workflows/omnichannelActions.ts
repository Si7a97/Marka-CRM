import crypto from 'node:crypto';
import type {
  AppStoreData,
  Message,
  MessageSourceMetadata,
  WorkflowActionAvailability,
  WorkflowActionDefinitionPublic,
  WorkflowActionFieldSpec,
  WorkflowConnectedAccountSummary,
} from '../../src/types.ts';
import { setConversationAIStatus } from '../outgoingDispatcher.ts';
import { validateSafeProviderUrl } from '../ai/providerAdapters.ts';
import { isLiveSocketConnected, sendLiveWhatsAppMessage, sendLiveWhatsAppSpecialMessage } from '../whatsapp.ts';
import {
  listSocialAccounts,
  findSocialAccountById,
  setMessageSource,
  decryptSocialToken,
  type SocialAccountRecord,
} from '../social/socialStore.ts';
import {
  formatMetaMessagingError,
  publishFacebookPageMultiPhoto,
  publishFacebookPagePost,
  publishFacebookPageVideo,
  publishInstagramContainerMedia,
  replyToMetaComment,
  sendFacebookMessage,
  sendInstagramMessage,
  sendMetaPrivateCommentReply,
  setFacebookObjectLike,
  setMetaCommentHidden,
  type MetaAttachmentType,
} from '../social/metaAdapter.ts';
import {
  formatInstagramLoginError,
  publishInstagramLoginMedia,
  replyToInstagramLoginComment,
  sendInstagramLoginMessage,
  sendInstagramLoginPrivateCommentReply,
  setInstagramLoginCommentHidden,
} from '../social/instagramLoginAdapter.ts';
import {
  formatTikTokError,
  initTikTokPhotoPublish,
  initTikTokVideoPublish,
  listTikTokVideos,
  type TikTokPrivacyLevel,
} from '../social/tiktokAdapter.ts';
import { publishRealtimeEvent } from '../realtime.ts';
import type { RegisteredWorkflowAction, WorkflowActionExecContext, WorkflowActionResult } from './actionRegistry.ts';

function isInstagramLoginAccount(account: SocialAccountRecord): boolean {
  return account.accountType === 'instagram_login';
}

function getGrantedScopeSet(account: SocialAccountRecord): Set<string> {
  const fromScope = String(account.scope || '')
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const fromPerms = (account.permissions || [])
    .filter((p: { granted?: boolean; scope: string }) => p.granted)
    .map((p: { granted?: boolean; scope: string }) => p.scope.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...fromScope, ...fromPerms]);
}

function accountSatisfiesScopes(account: SocialAccountRecord, requiredAnyOf?: string[]): boolean {
  if (!requiredAnyOf || requiredAnyOf.length === 0) return true;
  const granted = getGrantedScopeSet(account);
  if (granted.size === 0) return false;
  return requiredAnyOf.some((s) => granted.has(s.toLowerCase()));
}

function resolveTenantSocialAccount(
  ctx: WorkflowActionExecContext,
  platform: 'facebook' | 'instagram' | 'tiktok',
  accountIdRaw: unknown,
  requiredAnyScopes?: string[]
): { account?: SocialAccountRecord; token?: string; error?: string } {
  const accountId = String(accountIdRaw || '').trim();
  const candidates = listSocialAccounts(ctx.tenantId).filter(
    (a) => a.platform === platform && a.enabled !== false && a.status === 'connected'
  );

  let account: SocialAccountRecord | undefined;
  if (accountId) {
    const picked = findSocialAccountById(accountId);
    if (!picked || picked.tenantId !== ctx.tenantId) {
      return { error: `Selected ${platform} account was not found in this workspace.` };
    }
    if (picked.platform !== platform) {
      return { error: `Selected account belongs to ${picked.platform}, expected ${platform}.` };
    }
    if (picked.enabled === false || picked.status !== 'connected') {
      return { error: `${picked.accountName} is currently disconnected or disabled.` };
    }
    account = picked;
  } else {
    const conv = ctx.conversationId
      ? ctx.store.conversations.find((c) => c.id === ctx.conversationId && c.tenantId === ctx.tenantId)
      : undefined;
    if (conv?.providerAccountId) {
      account = candidates.find((a) => a.id === conv.providerAccountId || a.providerAccountId === conv.providerAccountId);
    }
    if (!account) {
      account = candidates.find((a) => accountSatisfiesScopes(a, requiredAnyScopes)) || candidates[0];
    }
  }

  if (!account) {
    return { error: `No connected ${platform} account is available in this workspace. Connect one in Social Media settings.` };
  }
  if (!account.accessTokenEnc) {
    return { error: `${account.accountName} is missing an active access token. Reconnect this account.` };
  }
  if (requiredAnyScopes && requiredAnyScopes.length > 0 && !accountSatisfiesScopes(account, requiredAnyScopes)) {
    return {
      error: `${account.accountName} is missing required permission scope (${requiredAnyScopes.join(' or ')}). Reconnect and grant the permission.`,
    };
  }
  return { account, token: decryptSocialToken(account.accessTokenEnc) };
}

function recordOutboundSocialMessage(
  ctx: WorkflowActionExecContext,
  account: SocialAccountRecord,
  recipientExternalId: string,
  text: string,
  providerMessageId: string,
  attachment?: { type: 'image' | 'video' | 'audio' | 'document'; url: string }
): Message {
  const providerConvId = `${account.platform}:${account.providerAccountId}:${recipientExternalId}`;
  let conv = ctx.store.conversations.find(
    (c) =>
      c.tenantId === ctx.tenantId &&
      ((c.platform === account.platform && c.providerConversationId === providerConvId) ||
        c.externalChatId === providerConvId)
  );
  const nowIso = new Date().toISOString();
  if (!conv) {
    conv = {
      id: `cv_${crypto.randomBytes(6).toString('hex')}`,
      tenantId: ctx.tenantId,
      externalChatId: providerConvId,
      type: 'private',
      contactId: ctx.contactId || '',
      subject: recipientExternalId,
      status: 'open',
      tags: [account.platform],
      unreadCount: 0,
      aiEnabled: false,
      aiPausedByHuman: false,
      lastMessagePreview: '',
      lastMessageAt: nowIso,
      platform: account.platform,
      providerAccountId: account.id,
      providerConversationId: providerConvId,
    };
    ctx.store.conversations.unshift(conv);
  }
  const msgId = `m_${crypto.randomBytes(6).toString('hex')}`;
  const msg: Message = {
    id: msgId,
    tenantId: ctx.tenantId,
    conversationId: conv.id,
    externalMessageId: providerMessageId,
    senderName: 'Automation',
    senderType: 'agent',
    messageType: attachment?.type || 'text',
    content: text,
    media: attachment
      ? {
          id: `smed_${msgId}`,
          url: attachment.url,
          mimeType:
            attachment.type === 'image'
              ? 'image/jpeg'
              : attachment.type === 'video'
                ? 'video/mp4'
                : attachment.type === 'audio'
                  ? 'audio/mpeg'
                  : 'application/octet-stream',
          fileName: attachment.type,
          status: 'available',
        }
      : undefined,
    status: 'sent',
    sentAt: nowIso,
    createdAt: nowIso,
    platform: account.platform,
  };
  ctx.store.messages.push(msg);
  conv.lastMessagePreview = (text || `[${attachment?.type || 'message'}]`).slice(0, 140);
  conv.lastMessageAt = nowIso;
  ctx.saveStore();

  const sourceMeta: MessageSourceMetadata = {
    tenantId: ctx.tenantId,
    messageId: msgId,
    conversationId: conv.id,
    platform: account.platform,
    providerAccountId: account.providerAccountId,
    providerConversationId: providerConvId,
    providerMessageId,
    senderExternalId: account.providerAccountId,
    senderName: 'Automation',
    sentAt: nowIso,
    messageType: msg.messageType,
    direction: 'outbound',
    mediaMetadata: attachment ? { mediaUrl: attachment.url, mediaType: attachment.type } : undefined,
  };
  setMessageSource(sourceMeta);

  try {
    publishRealtimeEvent({
      tenantId: ctx.tenantId,
      type: 'message.created',
      payload: {
        conversationId: conv.id,
        conversationType: conv.type,
        messageId: msgId,
        platform: account.platform,
        message: msg,
        conversation: conv,
        messageSource: sourceMeta,
      },
    });
    publishRealtimeEvent({
      tenantId: ctx.tenantId,
      type: 'conversation.updated',
      payload: { conversationId: conv.id, platform: account.platform, conversation: conv },
    });
  } catch {
    // best-effort realtime
  }
  return msg;
}

async function fetchPublicMediaBuffer(rawUrl: string, fetchImpl: typeof fetch = fetch): Promise<{ buffer: Buffer; mimeType: string }> {
  const safeUrl = validateSafeProviderUrl(rawUrl.trim());
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetchImpl(safeUrl.toString(), { method: 'GET', signal: ctrl.signal });
    if (!res.ok) {
      throw new Error(`Failed to fetch media URL (HTTP ${res.status}).`);
    }
    const mimeType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
    const arr = await res.arrayBuffer();
    if (arr.byteLength === 0) throw new Error('Downloaded media file is empty.');
    if (arr.byteLength > 16 * 1024 * 1024) throw new Error('Media file exceeds the 16 MB automation limit.');
    return { buffer: Buffer.from(arr), mimeType };
  } finally {
    clearTimeout(timer);
  }
}

function resolveWhatsAppTargetChat(ctx: WorkflowActionExecContext, overrideJid: unknown, requireGroup = false) {
  const rawJid = String(overrideJid || '').trim();
  if (rawJid) {
    if (requireGroup && !rawJid.endsWith('@g.us')) {
      return { error: 'Target JID must be a WhatsApp group JID ending in @g.us.' };
    }
    return { jid: rawJid, conv: ctx.store.conversations.find((c) => c.tenantId === ctx.tenantId && c.externalChatId === rawJid) };
  }
  const conv = ctx.conversationId
    ? ctx.store.conversations.find((c) => c.id === ctx.conversationId && c.tenantId === ctx.tenantId)
    : ctx.contactId
      ? ctx.store.conversations.find((c) => c.contactId === ctx.contactId && c.tenantId === ctx.tenantId && (!requireGroup || c.type === 'group'))
      : undefined;
  if (!conv?.externalChatId) {
    return { error: requireGroup ? 'No target WhatsApp group conversation found.' : 'No target WhatsApp conversation found.' };
  }
  if (requireGroup && conv.type !== 'group' && !conv.externalChatId.endsWith('@g.us')) {
    return { error: 'This action only runs on WhatsApp group conversations.' };
  }
  return { jid: conv.externalChatId, conv };
}

function socialAccountField(platform: 'facebook' | 'instagram' | 'tiktok', label: string): WorkflowActionFieldSpec {
  return {
    key: 'accountId',
    label,
    type: 'select',
    dynamicSource: 'social_accounts',
    accountPlatform: platform,
    description: `Choose a connected ${platform} account from this workspace. Leave blank to use the conversation/default account.`,
  };
}

function normalizeMetaAttachmentType(raw: unknown): MetaAttachmentType {
  const v = String(raw || 'image').toLowerCase();
  if (v === 'video') return 'video';
  if (v === 'audio') return 'audio';
  if (v === 'file' || v === 'document') return 'file';
  return 'image';
}

export function listWorkflowConnectedAccounts(store: AppStoreData, tenantId: string): WorkflowConnectedAccountSummary[] {
  const out: WorkflowConnectedAccountSummary[] = [];
  const waSession = store.sessions.find((s) => s.tenantId === tenantId);
  if (waSession) {
    out.push({
      id: waSession.id || `wa_${tenantId}`,
      platform: 'whatsapp',
      accountName: waSession.phoneNumber ? `WhatsApp (${waSession.phoneNumber})` : 'WhatsApp Business Session',
      accountType: 'baileys_session',
      status: isLiveSocketConnected(tenantId) ? 'connected' : waSession.status.toLowerCase(),
      enabled: true,
      grantedScopes: isLiveSocketConnected(tenantId) ? ['whatsapp:send', 'whatsapp:media', 'whatsapp:groups'] : [],
    });
  }
  for (const acc of listSocialAccounts(tenantId)) {
    out.push({
      id: acc.id,
      platform: acc.platform,
      accountName: acc.accountName,
      username: acc.username,
      accountType: acc.accountType,
      status: acc.status,
      enabled: acc.enabled !== false,
      grantedScopes: Array.from(getGrantedScopeSet(acc)),
      avatarUrl: acc.avatarUrl,
    });
  }
  return out;
}

/**
 * Enriches action catalog entries with live tenant-scoped connection & permission status
 * WITHOUT mutating the underlying registry definitions.
 */
export function enrichWorkflowActionsForTenant(
  actions: WorkflowActionDefinitionPublic[],
  tenantId: string,
  store: AppStoreData
): WorkflowActionDefinitionPublic[] {
  const accounts = listSocialAccounts(tenantId);
  const waLive = isLiveSocketConnected(tenantId);
  const waSession = store.sessions.find((s) => s.tenantId === tenantId);

  return actions.map((action) => {
    const baseAvailability: WorkflowActionAvailability = action.baseAvailability || action.availability;
    if (baseAvailability === 'requires_approval' || baseAvailability === 'unsupported') {
      return { ...action, baseAvailability, availability: baseAvailability };
    }
    if (!action.accountPlatform) {
      return { ...action, baseAvailability };
    }

    if (action.accountPlatform === 'whatsapp') {
      if (!waLive) {
        return {
          ...action,
          baseAvailability,
          connectedAccountCount: waSession ? 1 : 0,
          eligibleAccountCount: 0,
          availability: waSession ? 'temporarily_unavailable' : 'disconnected',
          unavailableReason: waSession
            ? 'WhatsApp session is currently disconnected. Reconnect in WhatsApp settings to run this action.'
            : 'No WhatsApp session is linked to this workspace yet.',
        };
      }
      return {
        ...action,
        baseAvailability,
        connectedAccountCount: 1,
        eligibleAccountCount: 1,
        availability: baseAvailability,
      };
    }

    const platformAccounts = accounts.filter(
      (a) => a.platform === action.accountPlatform && a.enabled !== false && a.status === 'connected'
    );
    const eligibleAccounts = platformAccounts.filter((a) =>
      accountSatisfiesScopes(a, action.requiredScopes)
    );

    if (platformAccounts.length === 0) {
      return {
        ...action,
        baseAvailability,
        connectedAccountCount: 0,
        eligibleAccountCount: 0,
        availability: 'disconnected',
        unavailableReason: `No connected ${action.accountPlatform} account in this workspace. Connect one in Social Media settings.`,
      };
    }

    if (action.requiredScopes && action.requiredScopes.length > 0 && eligibleAccounts.length === 0) {
      return {
        ...action,
        baseAvailability,
        connectedAccountCount: platformAccounts.length,
        eligibleAccountCount: 0,
        availability: 'requires_approval',
        requiresApproval: true,
        approvalNote: `Connected ${action.accountPlatform} account(s) lack required permission: ${action.requiredScopes.join(' or ')}.`,
        unavailableReason: `Missing required scope (${action.requiredScopes.join(' or ')}) on connected ${action.accountPlatform} account(s).`,
      };
    }

    return {
      ...action,
      baseAvailability,
      connectedAccountCount: platformAccounts.length,
      eligibleAccountCount: eligibleAccounts.length,
      availability: baseAvailability,
    };
  });
}

function makeMediaSenderAction(
  id: string,
  displayName: string,
  mediaKind: 'image' | 'video' | 'document' | 'audio' | 'voice' | 'sticker',
  description: string
): RegisteredWorkflowAction {
  return {
    id,
    displayName,
    category: 'WhatsApp Private',
    platform: 'whatsapp_private',
    accountPlatform: 'whatsapp',
    description,
    inputFields: [
      { key: 'mediaUrl', label: 'Public HTTPS Media URL', type: 'url', required: true, supportsVariables: true },
      ...(mediaKind === 'image' || mediaKind === 'video' || mediaKind === 'document'
        ? [{ key: 'caption', label: 'Caption', type: 'text' as const, supportsVariables: true }]
        : []),
      ...(mediaKind === 'document'
        ? [{ key: 'fileName', label: 'File Name', type: 'string' as const, defaultValue: 'document.pdf', supportsVariables: true }]
        : []),
      { key: 'chatJid', label: 'Target Chat JID (optional)', type: 'string', supportsVariables: true },
    ],
    outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
    requiredPermissions: ['messages:send'],
    tenantScope: 'tenant',
    retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
    idempotencyPolicy: 'required',
    errorHandling: 'error_branch',
    availability: 'implemented',
    execute: async (p, ctx) => {
      const target = resolveWhatsAppTargetChat(ctx, p.chatJid);
      if (target.error || !target.jid) return { ok: false, error: target.error || 'Missing WhatsApp chat target.' };
      const rawUrl = String(p.mediaUrl || '').trim();
      if (!rawUrl) return { ok: false, error: 'Media URL is required.' };
      if (ctx.testMode) {
        return { ok: true, simulated: true, output: { message_id: `sim_wa_${mediaKind}`, target: target.jid, mediaUrl: rawUrl } };
      }
      const { buffer, mimeType } = await fetchPublicMediaBuffer(rawUrl, ctx.httpFetchOverride || fetch);
      const caption = p.caption ? String(p.caption) : undefined;
      const payload =
        mediaKind === 'image'
          ? { image: buffer, caption, mimetype: mimeType }
          : mediaKind === 'video'
            ? { video: buffer, caption, mimetype: mimeType }
            : mediaKind === 'audio'
              ? { audio: buffer, mimetype: mimeType || 'audio/mpeg', ptt: false }
              : mediaKind === 'voice'
                ? { audio: buffer, mimetype: mimeType || 'audio/ogg; codecs=opus', ptt: true }
                : mediaKind === 'sticker'
                  ? { sticker: buffer, mimetype: mimeType || 'image/webp' }
                  : { document: buffer, fileName: String(p.fileName || 'document'), caption, mimetype: mimeType };
      const sent = await sendLiveWhatsAppSpecialMessage(ctx.tenantId, target.jid, payload);
      if (!sent.sent) return { ok: false, error: sent.error || `Failed to send WhatsApp ${mediaKind}.` };
      return { ok: true, output: { message_id: sent.messageId || '', target: target.jid } };
    },
  };
}

export function buildOmnichannelWorkflowActions(): RegisteredWorkflowAction[] {
  const actions: RegisteredWorkflowAction[] = [];

  // ==================== WHATSAPP MEDIA, SPECIAL & GROUP ACTIONS ====================
  actions.push(
    makeMediaSenderAction('whatsapp.send_image', 'WhatsApp: Send Image', 'image', 'Send an image from a public HTTPS URL over the live WhatsApp socket.'),
    makeMediaSenderAction('whatsapp.send_video', 'WhatsApp: Send Video', 'video', 'Send a video from a public HTTPS URL over the live WhatsApp socket.'),
    makeMediaSenderAction('whatsapp.send_document', 'WhatsApp: Send Document', 'document', 'Send a document attachment from a public HTTPS URL over the live WhatsApp socket.'),
    makeMediaSenderAction('whatsapp.send_audio', 'WhatsApp: Send Audio', 'audio', 'Send an audio file from a public HTTPS URL over the live WhatsApp socket.'),
    makeMediaSenderAction('whatsapp.send_voice_note', 'WhatsApp: Send Voice Note', 'voice', 'Send a voice note (PTT) from a public HTTPS Ogg/Opus URL over the live WhatsApp socket.'),
    makeMediaSenderAction('whatsapp.send_sticker', 'WhatsApp: Send Sticker', 'sticker', 'Send a WebP sticker over the live WhatsApp socket.'),
    {
      id: 'whatsapp.send_location',
      displayName: 'WhatsApp: Send Location',
      category: 'WhatsApp Private',
      platform: 'whatsapp_private',
      accountPlatform: 'whatsapp',
      description: 'Send a map pin (latitude/longitude) over the live WhatsApp socket.',
      inputFields: [
        { key: 'latitude', label: 'Latitude', type: 'number', required: true, supportsVariables: true },
        { key: 'longitude', label: 'Longitude', type: 'number', required: true, supportsVariables: true },
        { key: 'name', label: 'Place Name', type: 'string', supportsVariables: true },
        { key: 'address', label: 'Address', type: 'string', supportsVariables: true },
        { key: 'chatJid', label: 'Target Chat JID (optional)', type: 'string', supportsVariables: true },
      ],
      outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
      requiredPermissions: ['messages:send'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const lat = Number(p.latitude);
        const lng = Number(p.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { ok: false, error: 'Valid latitude and longitude are required.' };
        const target = resolveWhatsAppTargetChat(ctx, p.chatJid);
        if (target.error || !target.jid) return { ok: false, error: target.error || 'Missing WhatsApp chat target.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { message_id: 'sim_wa_loc', lat, lng, target: target.jid } };
        const sent = await sendLiveWhatsAppSpecialMessage(ctx.tenantId, target.jid, {
          location: {
            degreesLatitude: lat,
            degreesLongitude: lng,
            name: p.name ? String(p.name) : undefined,
            address: p.address ? String(p.address) : undefined,
          },
        });
        return sent.sent ? { ok: true, output: { message_id: sent.messageId || '' } } : { ok: false, error: sent.error };
      },
    },
    {
      id: 'whatsapp.send_contact_card',
      displayName: 'WhatsApp: Send Contact Card',
      category: 'WhatsApp Private',
      platform: 'whatsapp_private',
      accountPlatform: 'whatsapp',
      description: 'Send a vCard contact card over the live WhatsApp socket.',
      inputFields: [
        { key: 'displayName', label: 'Contact Display Name', type: 'string', required: true, supportsVariables: true },
        { key: 'phoneNumber', label: 'Phone Number', type: 'string', required: true, supportsVariables: true },
        { key: 'organization', label: 'Organization', type: 'string', supportsVariables: true },
        { key: 'chatJid', label: 'Target Chat JID (optional)', type: 'string', supportsVariables: true },
      ],
      outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
      requiredPermissions: ['messages:send'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const displayName = String(p.displayName || '').trim();
        const phone = String(p.phoneNumber || '').replace(/[^\d+]/g, '');
        if (!displayName || !phone) return { ok: false, error: 'Display name and phone number are required.' };
        const target = resolveWhatsAppTargetChat(ctx, p.chatJid);
        if (target.error || !target.jid) return { ok: false, error: target.error || 'Missing WhatsApp chat target.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { message_id: 'sim_wa_vcard', displayName, phone } };
        const org = String(p.organization || '').trim();
        const vcard = [
          'BEGIN:VCARD',
          'VERSION:3.0',
          `FN:${displayName}`,
          org ? `ORG:${org};` : '',
          `TEL;type=CELL;type=VOICE;waid=${phone.replace(/\D/g, '')}:${phone}`,
          'END:VCARD',
        ]
          .filter(Boolean)
          .join('\n');
        const sent = await sendLiveWhatsAppSpecialMessage(ctx.tenantId, target.jid, {
          contacts: { displayName, contacts: [{ vcard }] },
        });
        return sent.sent ? { ok: true, output: { message_id: sent.messageId || '' } } : { ok: false, error: sent.error };
      },
    },
    {
      id: 'whatsapp.react_message',
      displayName: 'WhatsApp: React to Message',
      category: 'WhatsApp Private',
      platform: 'whatsapp_private',
      accountPlatform: 'whatsapp',
      description: 'Send an emoji reaction to a specific WhatsApp message.',
      inputFields: [
        { key: 'emoji', label: 'Reaction Emoji', type: 'string', required: true, defaultValue: '👍' },
        { key: 'messageExternalId', label: 'Target Message External ID', type: 'string', required: true, supportsVariables: true },
        { key: 'chatJid', label: 'Target Chat JID (optional)', type: 'string', supportsVariables: true },
      ],
      outputSchema: [{ key: 'message_id', label: 'Reaction ID', type: 'string' }],
      requiredPermissions: ['messages:send'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 2 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const emoji = String(p.emoji || '').trim();
        const msgId = String(p.messageExternalId || '').trim();
        if (!emoji || !msgId) return { ok: false, error: 'Emoji and messageExternalId are required.' };
        const target = resolveWhatsAppTargetChat(ctx, p.chatJid);
        if (target.error || !target.jid) return { ok: false, error: target.error || 'Missing WhatsApp chat target.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { message_id: 'sim_wa_react', emoji, targetMessage: msgId } };
        const sent = await sendLiveWhatsAppSpecialMessage(ctx.tenantId, target.jid, {
          react: { text: emoji, key: { remoteJid: target.jid, id: msgId, fromMe: false } },
        });
        return sent.sent ? { ok: true, output: { message_id: sent.messageId || '' } } : { ok: false, error: sent.error };
      },
    },
    {
      id: 'whatsapp.reply_group',
      displayName: 'WhatsApp Group: Reply to Group',
      category: 'WhatsApp Groups',
      platform: 'whatsapp_group',
      accountPlatform: 'whatsapp',
      description: 'Send a reply message specifically to a WhatsApp group conversation.',
      inputFields: [
        { key: 'message', label: 'Reply Message', type: 'text', required: true, supportsVariables: true },
        { key: 'groupJid', label: 'Group JID (@g.us, optional)', type: 'string', supportsVariables: true },
      ],
      outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
      requiredPermissions: ['messages:send'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const message = String(p.message || '').trim();
        if (!message) return { ok: false, error: 'Group reply message is required.' };
        const target = resolveWhatsAppTargetChat(ctx, p.groupJid, true);
        if (target.error || !target.jid) return { ok: false, error: target.error || 'Missing WhatsApp group JID.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { message_id: 'sim_wa_grp', groupJid: target.jid, message } };
        if (ctx.outgoingDispatcher && target.conv) {
          const out = await ctx.outgoingDispatcher.enqueueAndWait({
            tenantId: ctx.tenantId,
            conversationId: target.conv.id,
            content: message,
            senderType: 'agent',
            senderName: 'Automation',
            origin: 'workflow',
            workflowId: ctx.workflowId,
            workflowExecutionId: ctx.executionId,
          });
          if (out.deliveryError) return { ok: false, error: out.deliveryError };
          return { ok: true, output: { message_id: out.message?.id || '' } };
        }
        const sent = await sendLiveWhatsAppMessage(ctx.tenantId, target.jid, message);
        return sent.sent ? { ok: true, output: { message_id: sent.messageId || '' } } : { ok: false, error: sent.error };
      },
    },
    {
      id: 'whatsapp.group_add_tag',
      displayName: 'WhatsApp Group: Add Conversation Tag',
      category: 'WhatsApp Groups',
      platform: 'whatsapp_group',
      description: 'Add a tag to the WhatsApp group conversation inside MARKA CRM.',
      inputFields: [{ key: 'tag', label: 'Tag Name', type: 'string', required: true, dynamicSource: 'tags', supportsVariables: true }],
      outputSchema: [{ key: 'tags', label: 'Updated Tags', type: 'array' }],
      requiredPermissions: ['conversations:update'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 1 },
      idempotencyPolicy: 'optional',
      errorHandling: 'fail',
      availability: 'implemented',
      execute: (p, ctx) => {
        const tag = String(p.tag || '').trim();
        if (!tag) return { ok: false, error: 'Tag is required.' };
        const conv = ctx.store.conversations.find((c) => c.id === ctx.conversationId && c.tenantId === ctx.tenantId);
        if (!conv) return { ok: false, error: 'Group conversation not found.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { tags: Array.from(new Set([...(conv.tags || []), tag])) } };
        if (!conv.tags.includes(tag)) {
          conv.tags = [...conv.tags, tag];
          ctx.saveStore();
        }
        return { ok: true, output: { tags: conv.tags } };
      },
    },
    {
      id: 'whatsapp.group_remove_tag',
      displayName: 'WhatsApp Group: Remove Conversation Tag',
      category: 'WhatsApp Groups',
      platform: 'whatsapp_group',
      description: 'Remove a tag from the WhatsApp group conversation inside MARKA CRM.',
      inputFields: [{ key: 'tag', label: 'Tag Name', type: 'string', required: true, dynamicSource: 'tags', supportsVariables: true }],
      outputSchema: [{ key: 'tags', label: 'Updated Tags', type: 'array' }],
      requiredPermissions: ['conversations:update'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 1 },
      idempotencyPolicy: 'optional',
      errorHandling: 'fail',
      availability: 'implemented',
      execute: (p, ctx) => {
        const tag = String(p.tag || '').trim();
        if (!tag) return { ok: false, error: 'Tag is required.' };
        const conv = ctx.store.conversations.find((c) => c.id === ctx.conversationId && c.tenantId === ctx.tenantId);
        if (!conv) return { ok: false, error: 'Group conversation not found.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { tags: (conv.tags || []).filter((t) => t !== tag) } };
        conv.tags = (conv.tags || []).filter((t) => t !== tag);
        ctx.saveStore();
        return { ok: true, output: { tags: conv.tags } };
      },
    }
  );

  // ==================== FACEBOOK MESSENGER & PAGES ====================
  actions.push(
    {
      id: 'facebook.send_messenger_text',
      displayName: 'Facebook Messenger: Send Text',
      category: 'Facebook Messenger',
      platform: 'facebook_messenger',
      accountPlatform: 'facebook',
      description: 'Send a text reply via Facebook Messenger (respects Meta 24-hour messaging window).',
      inputFields: [
        socialAccountField('facebook', 'Facebook Page Account'),
        { key: 'recipientPsid', label: 'Recipient PSID', type: 'string', required: true, supportsVariables: true },
        { key: 'message', label: 'Message Text', type: 'text', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
      requiredPermissions: ['messages:send'],
      requiredScopes: ['pages_messaging'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx): Promise<WorkflowActionResult> => {
        const recipientPsid = String(p.recipientPsid || '').trim();
        const message = String(p.message || '').trim();
        if (!recipientPsid || !message) return { ok: false, error: 'Recipient PSID and message text are required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { message_id: 'sim_fb_msg', recipientPsid, message } };
        const resolved = resolveTenantSocialAccount(ctx, 'facebook', p.accountId, ['pages_messaging']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        try {
          const sent = await sendFacebookMessage(resolved.token, recipientPsid, message, ctx.httpFetchOverride || fetch);
          const msgId = sent.messageId || `fb_${Date.now()}`;
          recordOutboundSocialMessage(ctx, resolved.account, recipientPsid, message, msgId);
          return { ok: true, output: { message_id: msgId, recipient_id: sent.recipientId || recipientPsid } };
        } catch (err) {
          return { ok: false, error: formatMetaMessagingError(err, 'facebook') };
        }
      },
    },
    {
      id: 'facebook.send_messenger_media',
      displayName: 'Facebook Messenger: Send Media',
      category: 'Facebook Messenger',
      platform: 'facebook_messenger',
      accountPlatform: 'facebook',
      description: 'Send an image, video, audio, or file attachment over Facebook Messenger.',
      inputFields: [
        socialAccountField('facebook', 'Facebook Page Account'),
        { key: 'recipientPsid', label: 'Recipient PSID', type: 'string', required: true, supportsVariables: true },
        {
          key: 'mediaType',
          label: 'Media Type',
          type: 'select',
          required: true,
          defaultValue: 'image',
          options: [
            { value: 'image', label: 'Image' },
            { value: 'video', label: 'Video' },
            { value: 'audio', label: 'Audio' },
            { value: 'file', label: 'Document / File' },
          ],
        },
        { key: 'mediaUrl', label: 'Public HTTPS Media URL', type: 'url', required: true, supportsVariables: true },
        { key: 'caption', label: 'Optional Text Message', type: 'text', supportsVariables: true },
      ],
      outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
      requiredPermissions: ['messages:send'],
      requiredScopes: ['pages_messaging'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const recipientPsid = String(p.recipientPsid || '').trim();
        const mediaUrl = String(p.mediaUrl || '').trim();
        const caption = String(p.caption || '').trim();
        if (!recipientPsid || !mediaUrl) return { ok: false, error: 'Recipient PSID and media URL are required.' };
        const attType = normalizeMetaAttachmentType(p.mediaType);
        if (ctx.testMode) return { ok: true, simulated: true, output: { message_id: 'sim_fb_media', recipientPsid, mediaUrl, attType } };
        const resolved = resolveTenantSocialAccount(ctx, 'facebook', p.accountId, ['pages_messaging']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        try {
          const sent = await sendFacebookMessage(resolved.token, recipientPsid, caption, ctx.httpFetchOverride || fetch, {
            type: attType,
            url: mediaUrl,
          });
          const msgId = sent.messageId || `fb_${Date.now()}`;
          recordOutboundSocialMessage(ctx, resolved.account, recipientPsid, caption, msgId, {
            type: attType === 'file' ? 'document' : attType,
            url: mediaUrl,
          });
          return { ok: true, output: { message_id: msgId } };
        } catch (err) {
          return { ok: false, error: formatMetaMessagingError(err, 'facebook') };
        }
      },
    },
    {
      id: 'facebook.reply_comment',
      displayName: 'Facebook Page: Reply to Comment',
      category: 'Facebook Pages',
      platform: 'facebook',
      accountPlatform: 'facebook',
      description: 'Post a public reply to a Facebook Page comment.',
      inputFields: [
        socialAccountField('facebook', 'Facebook Page Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
        { key: 'message', label: 'Reply Text', type: 'text', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'reply_id', label: 'Reply Comment ID', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['pages_manage_engagement'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const commentId = String(p.commentId || '').trim();
        const message = String(p.message || '').trim();
        if (!commentId || !message) return { ok: false, error: 'Comment ID and reply message are required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { reply_id: 'sim_fb_reply', commentId, message } };
        const resolved = resolveTenantSocialAccount(ctx, 'facebook', p.accountId, ['pages_manage_engagement']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res = await replyToMetaComment(commentId, resolved.token, 'facebook', message, ctx.httpFetchOverride || fetch);
        return { ok: true, output: { reply_id: res.id } };
      },
    },
    {
      id: 'facebook.hide_comment',
      displayName: 'Facebook Page: Hide Comment',
      category: 'Facebook Pages',
      platform: 'facebook',
      accountPlatform: 'facebook',
      description: 'Hide a Facebook Page comment from public view.',
      inputFields: [
        socialAccountField('facebook', 'Facebook Page Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'hidden', label: 'Hidden', type: 'boolean' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['pages_manage_engagement'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 2 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const commentId = String(p.commentId || '').trim();
        if (!commentId) return { ok: false, error: 'Comment ID is required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { hidden: true, commentId } };
        const resolved = resolveTenantSocialAccount(ctx, 'facebook', p.accountId, ['pages_manage_engagement']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res = await setMetaCommentHidden(commentId, resolved.token, 'facebook', true, ctx.httpFetchOverride || fetch);
        return { ok: res.success, output: { hidden: res.success } };
      },
    },
    {
      id: 'facebook.unhide_comment',
      displayName: 'Facebook Page: Unhide Comment',
      category: 'Facebook Pages',
      platform: 'facebook',
      accountPlatform: 'facebook',
      description: 'Restore visibility to a hidden Facebook Page comment.',
      inputFields: [
        socialAccountField('facebook', 'Facebook Page Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'hidden', label: 'Hidden', type: 'boolean' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['pages_manage_engagement'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 2 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const commentId = String(p.commentId || '').trim();
        if (!commentId) return { ok: false, error: 'Comment ID is required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { hidden: false, commentId } };
        const resolved = resolveTenantSocialAccount(ctx, 'facebook', p.accountId, ['pages_manage_engagement']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res = await setMetaCommentHidden(commentId, resolved.token, 'facebook', false, ctx.httpFetchOverride || fetch);
        return { ok: res.success, output: { hidden: !res.success } };
      },
    },
    {
      id: 'facebook.react_comment',
      displayName: 'Facebook Page: Like Comment',
      category: 'Facebook Pages',
      platform: 'facebook',
      accountPlatform: 'facebook',
      description: 'Like a Facebook Page comment (or remove like). Note: Graph API only supports Like on comments.',
      inputFields: [
        socialAccountField('facebook', 'Facebook Page Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
        { key: 'like', label: 'Like (false = unlike)', type: 'boolean', defaultValue: true },
      ],
      outputSchema: [{ key: 'liked', label: 'Liked', type: 'boolean' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['pages_manage_engagement'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 2 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const commentId = String(p.commentId || '').trim();
        if (!commentId) return { ok: false, error: 'Comment ID is required.' };
        const shouldLike = p.like !== false;
        if (ctx.testMode) return { ok: true, simulated: true, output: { liked: shouldLike, commentId } };
        const resolved = resolveTenantSocialAccount(ctx, 'facebook', p.accountId, ['pages_manage_engagement']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res = await setFacebookObjectLike(commentId, resolved.token, shouldLike, ctx.httpFetchOverride || fetch);
        return { ok: res.success, output: { liked: shouldLike } };
      },
    },
    {
      id: 'facebook.send_private_comment_reply',
      displayName: 'Facebook Page: Private Reply to Comment',
      category: 'Facebook Messenger',
      platform: 'facebook_messenger',
      accountPlatform: 'facebook',
      description: 'Send a private Messenger reply to a user who commented on a Page post (Meta 7-day limit, 1 reply per comment).',
      inputFields: [
        socialAccountField('facebook', 'Facebook Page Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
        { key: 'message', label: 'Private Message', type: 'text', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
      requiredPermissions: ['messages:send'],
      requiredScopes: ['pages_messaging'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 2 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const commentId = String(p.commentId || '').trim();
        const message = String(p.message || '').trim();
        if (!commentId || !message) return { ok: false, error: 'Comment ID and private message are required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { message_id: 'sim_fb_priv', commentId } };
        const resolved = resolveTenantSocialAccount(ctx, 'facebook', p.accountId, ['pages_messaging']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res = await sendMetaPrivateCommentReply(
          resolved.account.providerAccountId,
          commentId,
          resolved.token,
          'facebook',
          message,
          ctx.httpFetchOverride || fetch
        );
        return { ok: true, output: { message_id: res.messageId || '', recipient_id: res.recipientId || '' } };
      },
    },
    {
      id: 'facebook.publish_post',
      displayName: 'Facebook Page: Publish Text/Link Post',
      category: 'Facebook Pages',
      platform: 'facebook',
      accountPlatform: 'facebook',
      description: 'Publish a new post on a connected Facebook Page.',
      inputFields: [
        socialAccountField('facebook', 'Facebook Page Account'),
        { key: 'message', label: 'Post Text', type: 'text', required: true, supportsVariables: true },
        { key: 'link', label: 'Optional Link URL', type: 'url', supportsVariables: true },
      ],
      outputSchema: [{ key: 'post_id', label: 'Post ID', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['pages_manage_posts'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 3 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const message = String(p.message || '').trim();
        if (!message) return { ok: false, error: 'Post text is required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { post_id: 'sim_fb_post', message } };
        const resolved = resolveTenantSocialAccount(ctx, 'facebook', p.accountId, ['pages_manage_posts']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res = await publishFacebookPagePost(
          resolved.account.providerAccountId,
          resolved.token,
          { message, link: p.link ? String(p.link).trim() : undefined },
          ctx.httpFetchOverride || fetch
        );
        return { ok: true, output: { post_id: res.id } };
      },
    },
    {
      id: 'facebook.publish_media',
      displayName: 'Facebook Page: Publish Photo or Video',
      category: 'Facebook Pages',
      platform: 'facebook',
      accountPlatform: 'facebook',
      description: 'Publish a photo, multi-photo carousel, or video to a connected Facebook Page.',
      inputFields: [
        socialAccountField('facebook', 'Facebook Page Account'),
        {
          key: 'mediaType',
          label: 'Media Type',
          type: 'select',
          required: true,
          defaultValue: 'image',
          options: [
            { value: 'image', label: 'Single / Multi Photo' },
            { value: 'video', label: 'Video' },
          ],
        },
        { key: 'mediaUrl', label: 'Media URL (comma-separated for multiple photos)', type: 'url', required: true, supportsVariables: true },
        { key: 'message', label: 'Caption / Description', type: 'text', supportsVariables: true },
      ],
      outputSchema: [{ key: 'post_id', label: 'Post / Video ID', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['pages_manage_posts'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 3 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const urls = String(p.mediaUrl || '')
          .split(',')
          .map((u) => u.trim())
          .filter(Boolean);
        if (urls.length === 0) return { ok: false, error: 'At least one public media URL is required.' };
        const message = String(p.message || '').trim();
        if (ctx.testMode) return { ok: true, simulated: true, output: { post_id: 'sim_fb_media_post', urls } };
        const resolved = resolveTenantSocialAccount(ctx, 'facebook', p.accountId, ['pages_manage_posts']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res =
          String(p.mediaType) === 'video'
            ? await publishFacebookPageVideo(resolved.account.providerAccountId, resolved.token, { videoUrl: urls[0], description: message }, ctx.httpFetchOverride || fetch)
            : urls.length > 1
              ? await publishFacebookPageMultiPhoto(resolved.account.providerAccountId, resolved.token, { imageUrls: urls, message }, ctx.httpFetchOverride || fetch)
              : await publishFacebookPagePost(resolved.account.providerAccountId, resolved.token, { imageUrl: urls[0], message }, ctx.httpFetchOverride || fetch);
        return { ok: true, output: { post_id: res.id } };
      },
    }
  );

  // ==================== INSTAGRAM ACTIONS ====================
  const igMsgScopes = ['instagram_manage_messages', 'instagram_business_manage_messages'];
  const igCommentScopes = ['instagram_manage_comments', 'instagram_business_manage_comments'];
  const igPublishScopes = ['instagram_content_publish', 'instagram_business_content_publish'];

  actions.push(
    {
      id: 'instagram.send_dm',
      displayName: 'Instagram: Send Direct Message',
      category: 'Instagram',
      platform: 'instagram',
      accountPlatform: 'instagram',
      description: 'Send a text Direct Message through a connected Instagram Professional account (24-hour window).',
      inputFields: [
        socialAccountField('instagram', 'Instagram Account'),
        { key: 'recipientIgsid', label: 'Recipient IGSID', type: 'string', required: true, supportsVariables: true },
        { key: 'message', label: 'Message Text', type: 'text', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
      requiredPermissions: ['messages:send'],
      requiredScopes: igMsgScopes,
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const recipient = String(p.recipientIgsid || '').trim();
        const message = String(p.message || '').trim();
        if (!recipient || !message) return { ok: false, error: 'Recipient IGSID and message text are required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { message_id: 'sim_ig_dm', recipient, message } };
        const resolved = resolveTenantSocialAccount(ctx, 'instagram', p.accountId, igMsgScopes);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const useIgLogin = isInstagramLoginAccount(resolved.account);
        try {
          const sent = useIgLogin
            ? await sendInstagramLoginMessage(resolved.token, recipient, message, ctx.httpFetchOverride || fetch)
            : await sendInstagramMessage(resolved.token, resolved.account.providerAccountId, recipient, message, ctx.httpFetchOverride || fetch);
          const msgId = sent.messageId || `ig_${Date.now()}`;
          recordOutboundSocialMessage(ctx, resolved.account, recipient, message, msgId);
          return { ok: true, output: { message_id: msgId } };
        } catch (err) {
          return { ok: false, error: useIgLogin ? formatInstagramLoginError(err) : formatMetaMessagingError(err, 'instagram') };
        }
      },
    },
    {
      id: 'instagram.send_media',
      displayName: 'Instagram: Send Image / Video DM',
      category: 'Instagram',
      platform: 'instagram',
      accountPlatform: 'instagram',
      description: 'Send an image or video attachment via Instagram Direct Message.',
      inputFields: [
        socialAccountField('instagram', 'Instagram Account'),
        { key: 'recipientIgsid', label: 'Recipient IGSID', type: 'string', required: true, supportsVariables: true },
        {
          key: 'mediaType',
          label: 'Media Type',
          type: 'select',
          required: true,
          defaultValue: 'image',
          options: [
            { value: 'image', label: 'Image' },
            { value: 'video', label: 'Video' },
          ],
        },
        { key: 'mediaUrl', label: 'Public HTTPS Media URL', type: 'url', required: true, supportsVariables: true },
        { key: 'caption', label: 'Optional Follow-up Text', type: 'text', supportsVariables: true },
      ],
      outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
      requiredPermissions: ['messages:send'],
      requiredScopes: igMsgScopes,
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const recipient = String(p.recipientIgsid || '').trim();
        const mediaUrl = String(p.mediaUrl || '').trim();
        const caption = String(p.caption || '').trim();
        if (!recipient || !mediaUrl) return { ok: false, error: 'Recipient IGSID and media URL are required.' };
        const attType = normalizeMetaAttachmentType(p.mediaType);
        if (ctx.testMode) return { ok: true, simulated: true, output: { message_id: 'sim_ig_media', recipient, mediaUrl } };
        const resolved = resolveTenantSocialAccount(ctx, 'instagram', p.accountId, igMsgScopes);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const useIgLogin = isInstagramLoginAccount(resolved.account);
        try {
          const sent = useIgLogin
            ? await sendInstagramLoginMessage(resolved.token, recipient, caption, ctx.httpFetchOverride || fetch, { type: attType, url: mediaUrl })
            : await sendInstagramMessage(resolved.token, resolved.account.providerAccountId, recipient, caption, ctx.httpFetchOverride || fetch, { type: attType, url: mediaUrl });
          const msgId = sent.messageId || `ig_${Date.now()}`;
          recordOutboundSocialMessage(ctx, resolved.account, recipient, caption, msgId, {
            type: attType === 'video' ? 'video' : 'image',
            url: mediaUrl,
          });
          return { ok: true, output: { message_id: msgId } };
        } catch (err) {
          return { ok: false, error: useIgLogin ? formatInstagramLoginError(err) : formatMetaMessagingError(err, 'instagram') };
        }
      },
    },
    {
      id: 'instagram.reply_comment',
      displayName: 'Instagram: Reply to Comment',
      category: 'Instagram',
      platform: 'instagram',
      accountPlatform: 'instagram',
      description: 'Post a public reply to an Instagram media comment.',
      inputFields: [
        socialAccountField('instagram', 'Instagram Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
        { key: 'message', label: 'Reply Text', type: 'text', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'reply_id', label: 'Reply ID', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: igCommentScopes,
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const commentId = String(p.commentId || '').trim();
        const message = String(p.message || '').trim();
        if (!commentId || !message) return { ok: false, error: 'Comment ID and reply message are required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { reply_id: 'sim_ig_reply', commentId } };
        const resolved = resolveTenantSocialAccount(ctx, 'instagram', p.accountId, igCommentScopes);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res = isInstagramLoginAccount(resolved.account)
          ? await replyToInstagramLoginComment(commentId, resolved.token, message, ctx.httpFetchOverride || fetch)
          : await replyToMetaComment(commentId, resolved.token, 'instagram', message, ctx.httpFetchOverride || fetch);
        return { ok: true, output: { reply_id: res.id } };
      },
    },
    {
      id: 'instagram.hide_comment',
      displayName: 'Instagram: Hide Comment',
      category: 'Instagram',
      platform: 'instagram',
      accountPlatform: 'instagram',
      description: 'Hide a comment on an Instagram post or Reel.',
      inputFields: [
        socialAccountField('instagram', 'Instagram Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'hidden', label: 'Hidden', type: 'boolean' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: igCommentScopes,
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 2 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const commentId = String(p.commentId || '').trim();
        if (!commentId) return { ok: false, error: 'Comment ID is required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { hidden: true, commentId } };
        const resolved = resolveTenantSocialAccount(ctx, 'instagram', p.accountId, igCommentScopes);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res = isInstagramLoginAccount(resolved.account)
          ? await setInstagramLoginCommentHidden(commentId, resolved.token, true, ctx.httpFetchOverride || fetch)
          : await setMetaCommentHidden(commentId, resolved.token, 'instagram', true, ctx.httpFetchOverride || fetch);
        return { ok: res.success, output: { hidden: res.success } };
      },
    },
    {
      id: 'instagram.unhide_comment',
      displayName: 'Instagram: Unhide Comment',
      category: 'Instagram',
      platform: 'instagram',
      accountPlatform: 'instagram',
      description: 'Unhide a previously hidden Instagram comment.',
      inputFields: [
        socialAccountField('instagram', 'Instagram Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'hidden', label: 'Hidden', type: 'boolean' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: igCommentScopes,
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 2 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const commentId = String(p.commentId || '').trim();
        if (!commentId) return { ok: false, error: 'Comment ID is required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { hidden: false, commentId } };
        const resolved = resolveTenantSocialAccount(ctx, 'instagram', p.accountId, igCommentScopes);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res = isInstagramLoginAccount(resolved.account)
          ? await setInstagramLoginCommentHidden(commentId, resolved.token, false, ctx.httpFetchOverride || fetch)
          : await setMetaCommentHidden(commentId, resolved.token, 'instagram', false, ctx.httpFetchOverride || fetch);
        return { ok: res.success, output: { hidden: !res.success } };
      },
    },
    {
      id: 'instagram.like_comment',
      displayName: 'Instagram: Like Comment (Unsupported)',
      category: 'Instagram',
      platform: 'instagram',
      accountPlatform: 'instagram',
      description: 'Meta Instagram Graph API does not provide an endpoint to like comments.',
      inputFields: [],
      outputSchema: [],
      requiredPermissions: ['workflows:manage'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 0, backoffSeconds: 0 },
      idempotencyPolicy: 'none',
      errorHandling: 'error_branch',
      availability: 'unsupported',
      unavailableReason: 'Unsupported by Instagram Platform API: Meta does not expose a comment-like endpoint for Instagram accounts.',
      execute: () => ({ ok: false, error: 'Instagram Platform API does not support liking comments.' }),
    },
    {
      id: 'instagram.private_reply_comment',
      displayName: 'Instagram: Private Reply to Comment',
      category: 'Instagram',
      platform: 'instagram',
      accountPlatform: 'instagram',
      description: 'Send a private DM reply to a user who commented on an Instagram post/Reel (7-day limit, 1 reply per comment).',
      inputFields: [
        socialAccountField('instagram', 'Instagram Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
        { key: 'message', label: 'Private DM Text', type: 'text', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
      requiredPermissions: ['messages:send'],
      requiredScopes: igMsgScopes,
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 2 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const commentId = String(p.commentId || '').trim();
        const message = String(p.message || '').trim();
        if (!commentId || !message) return { ok: false, error: 'Comment ID and private DM text are required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { message_id: 'sim_ig_priv', commentId } };
        const resolved = resolveTenantSocialAccount(ctx, 'instagram', p.accountId, igMsgScopes);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res = isInstagramLoginAccount(resolved.account)
          ? await sendInstagramLoginPrivateCommentReply(commentId, resolved.token, message, ctx.httpFetchOverride || fetch)
          : await sendMetaPrivateCommentReply(resolved.account.providerAccountId, commentId, resolved.token, 'instagram', message, ctx.httpFetchOverride || fetch);
        return { ok: true, output: { message_id: res.messageId || '', recipient_id: res.recipientId || '' } };
      },
    },
    {
      id: 'instagram.publish_image',
      displayName: 'Instagram: Publish Image',
      category: 'Instagram',
      platform: 'instagram',
      accountPlatform: 'instagram',
      description: 'Publish an image post via the official two-step Instagram Content Publishing API.',
      inputFields: [
        socialAccountField('instagram', 'Instagram Account'),
        { key: 'imageUrl', label: 'Public HTTPS Image URL', type: 'url', required: true, supportsVariables: true },
        { key: 'caption', label: 'Caption', type: 'text', supportsVariables: true },
      ],
      outputSchema: [{ key: 'media_id', label: 'Published Media ID', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: igPublishScopes,
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 3 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const imageUrl = String(p.imageUrl || '').trim();
        if (!imageUrl) return { ok: false, error: 'Public HTTPS image URL is required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { media_id: 'sim_ig_img', imageUrl } };
        const resolved = resolveTenantSocialAccount(ctx, 'instagram', p.accountId, igPublishScopes);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const caption = String(p.caption || '').trim();
        const res = isInstagramLoginAccount(resolved.account)
          ? await publishInstagramLoginMedia(resolved.token, { imageUrl, caption, mediaType: 'IMAGE' }, ctx.httpFetchOverride || fetch)
          : await publishInstagramContainerMedia(resolved.account.providerAccountId, resolved.token, { mediaType: 'IMAGE', imageUrl, caption }, ctx.httpFetchOverride || fetch);
        return { ok: true, output: { media_id: res.id } };
      },
    },
    {
      id: 'instagram.publish_video',
      displayName: 'Instagram: Publish Video (Reel)',
      category: 'Instagram',
      platform: 'instagram',
      accountPlatform: 'instagram',
      description: 'Publish a video to Instagram (published as a Reel per current Meta Graph API v22+ requirements).',
      inputFields: [
        socialAccountField('instagram', 'Instagram Account'),
        { key: 'videoUrl', label: 'Public HTTPS Video URL', type: 'url', required: true, supportsVariables: true },
        { key: 'caption', label: 'Caption', type: 'text', supportsVariables: true },
      ],
      outputSchema: [{ key: 'media_id', label: 'Published Media ID', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: igPublishScopes,
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 4 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const videoUrl = String(p.videoUrl || '').trim();
        if (!videoUrl) return { ok: false, error: 'Public HTTPS video URL is required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { media_id: 'sim_ig_vid', videoUrl } };
        const resolved = resolveTenantSocialAccount(ctx, 'instagram', p.accountId, igPublishScopes);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const caption = String(p.caption || '').trim();
        const res = isInstagramLoginAccount(resolved.account)
          ? await publishInstagramLoginMedia(resolved.token, { videoUrl, caption, mediaType: 'REELS' }, ctx.httpFetchOverride || fetch)
          : await publishInstagramContainerMedia(resolved.account.providerAccountId, resolved.token, { mediaType: 'REELS', videoUrl, caption }, ctx.httpFetchOverride || fetch);
        return { ok: true, output: { media_id: res.id } };
      },
    },
    {
      id: 'instagram.publish_reel',
      displayName: 'Instagram: Publish Reel',
      category: 'Instagram',
      platform: 'instagram',
      accountPlatform: 'instagram',
      description: 'Publish an Instagram Reel from a public HTTPS video URL.',
      inputFields: [
        socialAccountField('instagram', 'Instagram Account'),
        { key: 'videoUrl', label: 'Public HTTPS Video URL', type: 'url', required: true, supportsVariables: true },
        { key: 'caption', label: 'Caption', type: 'text', supportsVariables: true },
      ],
      outputSchema: [{ key: 'media_id', label: 'Published Reel ID', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: igPublishScopes,
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 4 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const videoUrl = String(p.videoUrl || '').trim();
        if (!videoUrl) return { ok: false, error: 'Public HTTPS video URL is required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { media_id: 'sim_ig_reel', videoUrl } };
        const resolved = resolveTenantSocialAccount(ctx, 'instagram', p.accountId, igPublishScopes);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const caption = String(p.caption || '').trim();
        const res = isInstagramLoginAccount(resolved.account)
          ? await publishInstagramLoginMedia(resolved.token, { videoUrl, caption, mediaType: 'REELS' }, ctx.httpFetchOverride || fetch)
          : await publishInstagramContainerMedia(resolved.account.providerAccountId, resolved.token, { mediaType: 'REELS', videoUrl, caption }, ctx.httpFetchOverride || fetch);
        return { ok: true, output: { media_id: res.id } };
      },
    },
    {
      id: 'instagram.publish_story',
      displayName: 'Instagram: Publish Story',
      category: 'Instagram',
      platform: 'instagram',
      accountPlatform: 'instagram',
      description: 'Publish an image or video Story via Instagram Content Publishing API (Business accounts only).',
      inputFields: [
        socialAccountField('instagram', 'Instagram Account'),
        { key: 'imageUrl', label: 'Public HTTPS Image URL (optional if video set)', type: 'url', supportsVariables: true },
        { key: 'videoUrl', label: 'Public HTTPS Video URL (optional if image set)', type: 'url', supportsVariables: true },
      ],
      outputSchema: [{ key: 'media_id', label: 'Published Story ID', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: igPublishScopes,
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 4 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const imageUrl = String(p.imageUrl || '').trim() || undefined;
        const videoUrl = String(p.videoUrl || '').trim() || undefined;
        if (!imageUrl && !videoUrl) return { ok: false, error: 'Either imageUrl or videoUrl is required for an Instagram Story.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { media_id: 'sim_ig_story', imageUrl, videoUrl } };
        const resolved = resolveTenantSocialAccount(ctx, 'instagram', p.accountId, igPublishScopes);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        const res = isInstagramLoginAccount(resolved.account)
          ? await publishInstagramLoginMedia(resolved.token, { imageUrl, videoUrl, mediaType: 'STORIES' }, ctx.httpFetchOverride || fetch)
          : await publishInstagramContainerMedia(resolved.account.providerAccountId, resolved.token, { mediaType: 'STORIES', imageUrl, videoUrl }, ctx.httpFetchOverride || fetch);
        return { ok: true, output: { media_id: res.id } };
      },
    }
  );

  // ==================== TIKTOK ACTIONS ====================
  actions.push(
    {
      id: 'tiktok.send_dm',
      displayName: 'TikTok: Send Direct Message',
      category: 'TikTok',
      platform: 'tiktok',
      accountPlatform: 'tiktok',
      description: 'Send a Direct Message through TikTok Business Messaging API (blocked until TikTok approves access).',
      inputFields: [
        socialAccountField('tiktok', 'TikTok Account'),
        { key: 'recipientOpenId', label: 'Recipient Open ID', type: 'string', required: true, supportsVariables: true },
        { key: 'message', label: 'Message Text', type: 'text', required: true, supportsVariables: true },
      ],
      outputSchema: [],
      requiredPermissions: ['messages:send'],
      requiredScopes: ['message.write'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 0, backoffSeconds: 0 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'requires_approval',
      requiresApproval: true,
      approvalNote: 'Blocked pending TikTok Business Messaging API approval and approved messaging scopes.',
      unavailableReason: 'TikTok Business Messaging API access is not approved for this app yet. Outbound TikTok DMs are strictly blocked until TikTok approval and permissions are granted.',
      execute: () => ({
        ok: false,
        error: 'Blocked: TikTok Business Messaging API is not yet approved for this app. Cannot dispatch TikTok DM.',
      }),
    },
    {
      id: 'tiktok.reply_comment',
      displayName: 'TikTok: Reply to Comment',
      category: 'TikTok',
      platform: 'tiktok',
      accountPlatform: 'tiktok',
      description: 'Reply to a TikTok video comment (requires TikTok Business/Comment API approval).',
      inputFields: [
        socialAccountField('tiktok', 'TikTok Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
        { key: 'message', label: 'Reply Text', type: 'text', required: true, supportsVariables: true },
      ],
      outputSchema: [],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['video.comment.write'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 0, backoffSeconds: 0 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'requires_approval',
      requiresApproval: true,
      approvalNote: 'TikTok Login Kit / Display API do not include comment write access. Requires approved Business API.',
      unavailableReason: 'Blocked: TikTok comment reply API requires separate TikTok Business API approval.',
      execute: () => ({ ok: false, error: 'Blocked: TikTok comment replies require approved TikTok Business API access.' }),
    },
    {
      id: 'tiktok.hide_comment',
      displayName: 'TikTok: Hide Comment',
      category: 'TikTok',
      platform: 'tiktok',
      accountPlatform: 'tiktok',
      description: 'Hide a TikTok video comment (requires TikTok Business API approval).',
      inputFields: [
        socialAccountField('tiktok', 'TikTok Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
      ],
      outputSchema: [],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['video.comment.manage'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 0, backoffSeconds: 0 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'requires_approval',
      requiresApproval: true,
      approvalNote: 'Requires approved TikTok Business comment moderation API.',
      unavailableReason: 'Blocked: TikTok comment hiding requires approved TikTok Business API access.',
      execute: () => ({ ok: false, error: 'Blocked: TikTok comment moderation requires approved TikTok Business API access.' }),
    },
    {
      id: 'tiktok.delete_comment',
      displayName: 'TikTok: Delete Comment',
      category: 'TikTok',
      platform: 'tiktok',
      accountPlatform: 'tiktok',
      description: 'Delete a TikTok video comment (requires TikTok Business API approval).',
      inputFields: [
        socialAccountField('tiktok', 'TikTok Account'),
        { key: 'commentId', label: 'Comment ID', type: 'string', required: true, supportsVariables: true },
      ],
      outputSchema: [],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['video.comment.manage'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 0, backoffSeconds: 0 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'requires_approval',
      requiresApproval: true,
      approvalNote: 'Requires approved TikTok Business comment moderation API.',
      unavailableReason: 'Blocked: TikTok comment deletion requires approved TikTok Business API access.',
      execute: () => ({ ok: false, error: 'Blocked: TikTok comment deletion requires approved TikTok Business API access.' }),
    },
    {
      id: 'tiktok.publish_video',
      displayName: 'TikTok: Publish Video (Direct Post)',
      category: 'TikTok',
      platform: 'tiktok',
      accountPlatform: 'tiktok',
      description: 'Publish a video from a verified HTTPS domain via TikTok Content Posting API v2. Public posts require TikTok app audit; otherwise use SELF_ONLY.',
      inputFields: [
        socialAccountField('tiktok', 'TikTok Account'),
        { key: 'videoUrl', label: 'Verified HTTPS Video URL', type: 'url', required: true, supportsVariables: true },
        { key: 'title', label: 'Video Caption / Title', type: 'text', supportsVariables: true },
        {
          key: 'privacyLevel',
          label: 'Privacy Level',
          type: 'select',
          defaultValue: 'SELF_ONLY',
          options: [
            { value: 'SELF_ONLY', label: 'Private (SELF_ONLY — works pre-audit)' },
            { value: 'FOLLOWER_OF_CREATOR', label: 'Followers Only' },
            { value: 'MUTUAL_FOLLOW_FRIENDS', label: 'Friends Only' },
            { value: 'PUBLIC_TO_EVERYONE', label: 'Public (requires audit)' },
          ],
        },
      ],
      outputSchema: [{ key: 'publish_id', label: 'TikTok Publish ID', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['video.publish'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 3 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const videoUrl = String(p.videoUrl || '').trim();
        if (!videoUrl) return { ok: false, error: 'Verified HTTPS video URL is required.' };
        const privacyLevel = (String(p.privacyLevel || 'SELF_ONLY') as TikTokPrivacyLevel);
        if (ctx.testMode) return { ok: true, simulated: true, output: { publish_id: 'sim_tt_pub', videoUrl, privacyLevel } };
        const resolved = resolveTenantSocialAccount(ctx, 'tiktok', p.accountId, ['video.publish']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        try {
          const res = await initTikTokVideoPublish(
            resolved.token,
            { videoUrl, title: p.title ? String(p.title) : '', privacyLevel, mode: 'direct' },
            ctx.httpFetchOverride || fetch
          );
          return { ok: true, output: { publish_id: res.publishId } };
        } catch (err) {
          return { ok: false, error: formatTikTokError(err) };
        }
      },
    },
    {
      id: 'tiktok.upload_draft_video',
      displayName: 'TikTok: Upload Video to Inbox Drafts',
      category: 'TikTok',
      platform: 'tiktok',
      accountPlatform: 'tiktok',
      description: 'Upload a video from a verified HTTPS URL into the creator TikTok Inbox as a draft.',
      inputFields: [
        socialAccountField('tiktok', 'TikTok Account'),
        { key: 'videoUrl', label: 'Verified HTTPS Video URL', type: 'url', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'publish_id', label: 'TikTok Draft Publish ID', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['video.upload'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 3 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const videoUrl = String(p.videoUrl || '').trim();
        if (!videoUrl) return { ok: false, error: 'Verified HTTPS video URL is required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { publish_id: 'sim_tt_draft', videoUrl } };
        const resolved = resolveTenantSocialAccount(ctx, 'tiktok', p.accountId, ['video.upload']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        try {
          const res = await initTikTokVideoPublish(resolved.token, { videoUrl, mode: 'draft' }, ctx.httpFetchOverride || fetch);
          return { ok: true, output: { publish_id: res.publishId } };
        } catch (err) {
          return { ok: false, error: formatTikTokError(err) };
        }
      },
    },
    {
      id: 'tiktok.publish_photo',
      displayName: 'TikTok: Publish Photo Post',
      category: 'TikTok',
      platform: 'tiktok',
      accountPlatform: 'tiktok',
      description: 'Publish 1–35 JPEG/WebP images from a verified HTTPS domain via TikTok Content Posting API v2.',
      inputFields: [
        socialAccountField('tiktok', 'TikTok Account'),
        { key: 'photoUrls', label: 'JPEG/WebP HTTPS URLs (comma-separated)', type: 'text', required: true, supportsVariables: true },
        { key: 'title', label: 'Title (max 90 chars)', type: 'string', supportsVariables: true },
        { key: 'description', label: 'Description', type: 'text', supportsVariables: true },
        {
          key: 'mode',
          label: 'Publish Mode',
          type: 'select',
          defaultValue: 'draft',
          options: [
            { value: 'draft', label: 'Inbox Draft (MEDIA_UPLOAD)' },
            { value: 'direct', label: 'Direct Post (requires audit for public)' },
          ],
        },
        {
          key: 'privacyLevel',
          label: 'Privacy Level (for Direct Post)',
          type: 'select',
          defaultValue: 'SELF_ONLY',
          options: [
            { value: 'SELF_ONLY', label: 'Private (SELF_ONLY)' },
            { value: 'FOLLOWER_OF_CREATOR', label: 'Followers' },
            { value: 'PUBLIC_TO_EVERYONE', label: 'Public (requires audit)' },
          ],
        },
      ],
      outputSchema: [{ key: 'publish_id', label: 'TikTok Publish ID', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      requiredScopes: ['video.publish', 'video.upload'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 3 },
      idempotencyPolicy: 'required',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const photoUrls = String(p.photoUrls || '').split(',').map((u) => u.trim()).filter(Boolean);
        if (photoUrls.length === 0) return { ok: false, error: 'At least one HTTPS JPEG/WebP image URL is required.' };
        const mode = String(p.mode || 'draft') === 'direct' ? 'direct' : 'draft';
        if (ctx.testMode) return { ok: true, simulated: true, output: { publish_id: 'sim_tt_photo', count: photoUrls.length, mode } };
        const reqScopes = mode === 'direct' ? ['video.publish'] : ['video.upload'];
        const resolved = resolveTenantSocialAccount(ctx, 'tiktok', p.accountId, reqScopes);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        try {
          const res = await initTikTokPhotoPublish(
            resolved.token,
            {
              photoUrls,
              title: p.title ? String(p.title) : undefined,
              description: p.description ? String(p.description) : undefined,
              mode,
              privacyLevel: String(p.privacyLevel || 'SELF_ONLY') as TikTokPrivacyLevel,
            },
            ctx.httpFetchOverride || fetch
          );
          return { ok: true, output: { publish_id: res.publishId } };
        } catch (err) {
          return { ok: false, error: formatTikTokError(err) };
        }
      },
    },
    {
      id: 'tiktok.get_video_analytics',
      displayName: 'TikTok: Retrieve Video Analytics',
      category: 'TikTok',
      platform: 'tiktok',
      accountPlatform: 'tiktok',
      description: 'Fetch real views, likes, comments, and shares for the connected TikTok creator videos via Display API v2.',
      inputFields: [
        socialAccountField('tiktok', 'TikTok Account'),
        { key: 'maxCount', label: 'Max Videos (1–20)', type: 'number', defaultValue: 10 },
      ],
      outputSchema: [
        { key: 'video_count', label: 'Videos Returned', type: 'number' },
        { key: 'total_views', label: 'Total Views', type: 'number' },
        { key: 'total_likes', label: 'Total Likes', type: 'number' },
        { key: 'videos', label: 'Video Stats Array', type: 'array' },
      ],
      requiredPermissions: ['workflows:read'],
      requiredScopes: ['video.list'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
      idempotencyPolicy: 'none',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const maxCount = Math.min(20, Math.max(1, Number(p.maxCount || 10)));
        if (ctx.testMode) return { ok: true, simulated: true, output: { video_count: 0, total_views: 0, total_likes: 0, videos: [] } };
        const resolved = resolveTenantSocialAccount(ctx, 'tiktok', p.accountId, ['video.list']);
        if (!resolved.account || !resolved.token) return { ok: false, error: resolved.error };
        try {
          const videos = await listTikTokVideos(resolved.token, maxCount, ctx.httpFetchOverride || fetch);
          const totalViews = videos.reduce((sum, v) => sum + (v.viewCount || 0), 0);
          const totalLikes = videos.reduce((sum, v) => sum + (v.likeCount || 0), 0);
          return {
            ok: true,
            output: {
              video_count: videos.length,
              total_views: totalViews,
              total_likes: totalLikes,
              videos,
            },
          };
        } catch (err) {
          return { ok: false, error: formatTikTokError(err) };
        }
      },
    }
  );

  // ==================== ADDITIONAL CRM & AI CONTROLS ====================
  actions.push(
    {
      id: 'opportunity.update',
      displayName: 'CRM: Update Opportunity',
      category: 'Opportunities & Pipelines',
      platform: 'crm',
      description: 'Update an existing CRM opportunity title, value, notes, or assigned owner.',
      inputFields: [
        { key: 'opportunityId', label: 'Opportunity ID', type: 'string', supportsVariables: true },
        { key: 'title', label: 'New Title', type: 'string', supportsVariables: true },
        { key: 'value', label: 'New Value', type: 'number', supportsVariables: true },
        { key: 'assignedUserId', label: 'Assigned User', type: 'select', dynamicSource: 'users' },
        { key: 'notes', label: 'Notes', type: 'text', supportsVariables: true },
      ],
      outputSchema: [{ key: 'opportunity_id', label: 'Opportunity ID', type: 'string' }],
      requiredPermissions: ['opportunities:write'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 1 },
      idempotencyPolicy: 'optional',
      errorHandling: 'fail',
      availability: 'implemented',
      execute: (p, ctx) => {
        const oppId = String(p.opportunityId || '').trim();
        const opp = oppId
          ? ctx.store.opportunities.find((o) => o.id === oppId && o.tenantId === ctx.tenantId)
          : ctx.contactId
            ? ctx.store.opportunities.find((o) => o.contactId === ctx.contactId && o.tenantId === ctx.tenantId)
            : undefined;
        if (!opp) return { ok: false, error: 'Opportunity not found in this workspace.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { opportunity_id: opp.id } };
        if (p.title !== undefined && String(p.title).trim()) opp.title = String(p.title).trim();
        if (p.value !== undefined && Number.isFinite(Number(p.value))) opp.value = Number(p.value);
        if (p.assignedUserId !== undefined) opp.assignedUserId = String(p.assignedUserId || '') || undefined;
        if (p.notes !== undefined) opp.notes = String(p.notes);
        opp.updatedAt = new Date().toISOString();
        ctx.saveStore();
        return { ok: true, output: { opportunity_id: opp.id, value: opp.value, title: opp.title } };
      },
    },
    {
      id: 'conversation.enable_ai',
      displayName: 'CRM: Enable AI for Conversation',
      category: 'Conversations & Inbox',
      platform: 'crm',
      description: 'Re-enable the AI Agent on the active conversation.',
      inputFields: [{ key: 'conversationId', label: 'Conversation ID (optional)', type: 'string', supportsVariables: true }],
      outputSchema: [{ key: 'ai_status', label: 'AI Status', type: 'string' }],
      requiredPermissions: ['conversations:update'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 1 },
      idempotencyPolicy: 'optional',
      errorHandling: 'fail',
      availability: 'implemented',
      execute: (p, ctx) => {
        const convId = String(p.conversationId || ctx.conversationId || '').trim();
        const conv = ctx.store.conversations.find((c) => c.id === convId && c.tenantId === ctx.tenantId);
        if (!conv) return { ok: false, error: 'Conversation not found.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { ai_status: 'active', conversation_id: conv.id } };
        setConversationAIStatus(conv, 'active');
        ctx.saveStore();
        return { ok: true, output: { ai_status: 'active', conversation_id: conv.id } };
      },
    },
    {
      id: 'conversation.disable_ai',
      displayName: 'CRM: Disable AI for Conversation',
      category: 'Conversations & Inbox',
      platform: 'crm',
      description: 'Pause/disable automatic AI replies on the active conversation.',
      inputFields: [{ key: 'conversationId', label: 'Conversation ID (optional)', type: 'string', supportsVariables: true }],
      outputSchema: [{ key: 'ai_status', label: 'AI Status', type: 'string' }],
      requiredPermissions: ['conversations:update'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 1 },
      idempotencyPolicy: 'optional',
      errorHandling: 'fail',
      availability: 'implemented',
      execute: (p, ctx) => {
        const convId = String(p.conversationId || ctx.conversationId || '').trim();
        const conv = ctx.store.conversations.find((c) => c.id === convId && c.tenantId === ctx.tenantId);
        if (!conv) return { ok: false, error: 'Conversation not found.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { ai_status: 'disabled', conversation_id: conv.id } };
        setConversationAIStatus(conv, 'disabled');
        ctx.saveStore();
        return { ok: true, output: { ai_status: 'disabled', conversation_id: conv.id } };
      },
    },
    {
      id: 'ai.trigger_response',
      displayName: 'AI: Trigger Conversation Response',
      category: 'Knowledge Base & AI',
      platform: 'ai',
      description: 'Run the configured tenant AI Agent on the active conversation and optionally send the reply.',
      inputFields: [
        { key: 'conversationId', label: 'Conversation ID (optional)', type: 'string', supportsVariables: true },
        { key: 'promptOverride', label: 'Optional Instruction / Prompt', type: 'text', supportsVariables: true },
      ],
      outputSchema: [
        { key: 'reply', label: 'AI Reply Text', type: 'string' },
        { key: 'status', label: 'Execution Status', type: 'string' },
      ],
      requiredPermissions: ['ai:use'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 1, backoffSeconds: 2 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: async (p, ctx) => {
        const convId = String(p.conversationId || ctx.conversationId || '').trim();
        if (ctx.testMode) {
          return { ok: true, simulated: true, output: { status: 'simulated', reply: 'Simulated AI response preview.' } };
        }
        if (!ctx.onTriggerAIResponse) {
          return { ok: false, error: 'AI response runner is not wired into this execution context.' };
        }
        if (!convId) return { ok: false, error: 'Conversation ID is required to trigger an AI response.' };
        return ctx.onTriggerAIResponse(convId, p.promptOverride ? String(p.promptOverride) : undefined);
      },
    }
  );

  return actions;
}
