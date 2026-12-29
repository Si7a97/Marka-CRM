import crypto from 'node:crypto';
import net from 'node:net';
import { getGhlConfig } from './ghlConfig.ts';
import { ensureFreshAccessToken } from './ghlOAuth.ts';
import {
  deleteTriggerSubscription,
  getDecryptedWorkflowSigningSecret,
  getLocation,
  getWorkflowConfig,
  isWebhookProcessed,
  listLocationsForTenant,
  listTriggerSubscriptions,
  markWebhookProcessed,
  recordWorkflowDelivery,
  upsertTriggerSubscription,
  type GhlTriggerFilter,
} from './ghlStore.ts';
import { isGroupJid } from '../contactIdentity.ts';
import { isWhatsAppGroupConversation } from './ghlSync.ts';
import { setConversationAIStatus, type OutgoingDispatcher } from '../outgoingDispatcher.ts';
import type { AppStoreData, Conversation, GroupPolicy } from '../../src/types.ts';

/**
 * GoHighLevel Native Workflows & AI Bridge for Marka CRM WhatsApp Groups.
 *
 * Verified capabilities:
 *  - Native Marketplace Custom Triggers: GHL sends CREATED/UPDATED/DELETED
 *    subscriptions with a `targetUrl` under
 *    `https://services.leadconnectorhq.com/workflows-marketplace/triggers/execute/...`.
 *  - Native Marketplace Custom Actions: GHL POSTs `{ data, extras, meta }` to
 *    `/api/v1/ghl/workflows/actions/execute`.
 *  - Webhook-based fallback: Per-location HMAC-SHA256 signed outbound webhooks
 *    compatible with GHL's built-in "Inbound Webhook" workflow trigger, plus
 *    location-scoped action tokens compatible with GHL's "Webhook" action.
 *  - GHL Conversation AI does NOT support external multi-participant WhatsApp
 *    group channels directly. Instead, workflows use GHL's native "GPT Powered
 *    by OpenAI" action triggered by Marka CRM group events, and return the
 *    generated reply through `autorebh_reply_to_group` or `/api/v1/ghl/ai/reply`.
 *
 * WhatsApp groups are NEVER converted into fake contacts or native GHL Conversations.
 */

export const GHL_WORKFLOW_TRIGGERS = [
  {
    key: 'autorebh_group_message_received',
    name: 'Incoming Group Message',
    description: 'Fires when a contact sends a new live message in any connected WhatsApp group.',
    mode: 'native_custom_trigger_and_webhook',
    filters: ['groupId', 'groupName', 'senderName', 'senderJid', 'messageType', 'messageText', 'aiStatus'],
  },
  {
    key: 'autorebh_group_joined',
    name: 'New Group Joined / Added',
    description: 'Fires when a new WhatsApp group is joined or discovered during live sync.',
    mode: 'native_custom_trigger_and_webhook',
    filters: ['groupId', 'groupName'],
  },
  {
    key: 'autorebh_group_message_keyword',
    name: 'Group Message Contains Keyword',
    description: 'Fires when an incoming WhatsApp group message contains one or more configured keywords or phrases.',
    mode: 'native_custom_trigger_and_webhook',
    filters: ['keyword', 'groupId', 'groupName', 'senderName', 'messageType'],
  },
  {
    key: 'autorebh_specific_group_message',
    name: 'Specific Group Received Message',
    description: 'Fires when a message arrives in a specific selected WhatsApp group (by Group ID or name).',
    mode: 'native_custom_trigger_and_webhook',
    filters: ['groupId', 'groupName', 'senderName', 'messageType', 'messageText'],
  },
  {
    key: 'autorebh_group_ai_reply_completed',
    name: 'AI Group Reply Completed',
    description: 'Fires after Marka CRM or a GHL AI workflow finishes processing a WhatsApp group reply.',
    mode: 'native_custom_trigger_and_webhook',
    filters: ['groupId', 'groupName', 'aiStatus', 'senderName'],
  },
  {
    key: 'autorebh_group_message_condition',
    name: 'Group Message Contains Matching Condition',
    description: 'Fires when an incoming group message matches custom filter conditions (sender, type, text, keyword, AI status).',
    mode: 'native_custom_trigger_and_webhook',
    filters: ['groupId', 'groupName', 'senderName', 'senderJid', 'messageText', 'messageType', 'keyword', 'aiStatus'],
  },
] as const;

export const GHL_WORKFLOW_ACTIONS = [
  {
    key: 'autorebh_send_group_message',
    name: 'Send WhatsApp Group Message',
    description: 'Send a text message to a connected WhatsApp group without creating a fake contact.',
    fields: ['groupId', 'message'],
  },
  {
    key: 'autorebh_reply_to_group',
    name: 'Reply to a Specific Group',
    description: 'Reply to a WhatsApp group message (supports quoted replyToMessageId and GHL AI correlationId).',
    fields: ['groupId', 'message', 'replyToMessageId', 'correlationId', 'source'],
  },
  {
    key: 'autorebh_send_to_selected_groups',
    name: 'Send Message to Selected Groups',
    description: 'Broadcast a message to multiple selected WhatsApp groups (capped at 25 groups per run).',
    fields: ['groupIds', 'message'],
  },
  {
    key: 'autorebh_set_group_ai_enabled',
    name: 'Enable / Disable Group AI',
    description: 'Turn Marka CRM AI replies on or off for a specific WhatsApp group.',
    fields: ['groupId', 'enabled'],
  },
  {
    key: 'autorebh_change_group_ai_mode',
    name: 'Change Group AI Mode',
    description: 'Set conversation AI state (active, paused, disabled, human_handover) and optional agent groupPolicy.',
    fields: ['groupId', 'mode', 'groupPolicy'],
  },
  {
    key: 'autorebh_assign_group_ai_agent',
    name: 'Assign Group to an AI Agent',
    description: 'Bind a specific WhatsApp group to an active Marka CRM AI Agent belonging to the same workspace.',
    fields: ['groupId', 'agentId'],
  },
] as const;

export const GHL_AI_CAPABILITY_MATRIX = {
  embeddedGroupInbox: {
    status: 'supported_native',
    mechanism: 'Marketplace Custom Page iframe (/ghl?location_id={{location.id}}) + optional SSO decryption',
  },
  nativeWorkflowTriggers: {
    status: 'supported_marketplace_module',
    mechanism: 'Modules → Workflows → Triggers (requires workflows.readonly scope & Marketplace module setup)',
    fallback: 'Per-location HMAC-SHA256 signed Outbound Webhook → GHL Inbound Webhook trigger',
  },
  nativeWorkflowActions: {
    status: 'supported_marketplace_module',
    mechanism: 'Modules → Workflows → Actions → POST /api/v1/ghl/workflows/actions/execute',
    fallback: 'GHL Webhook action with location-scoped X-Marka-Action-Token',
  },
  conversationAiDirectGroups: {
    status: 'unsupported_by_ghl',
    reason: 'HighLevel Conversation AI is strictly contact-scoped (1:1). It does not accept external group JIDs or multi-participant group contexts.',
  },
  workflowAiBridge: {
    status: 'supported_recommended',
    mechanism: 'Marka CRM Group Trigger → GHL "GPT Powered by OpenAI" workflow action → Marka CRM "Reply to a Specific Group" / POST /api/v1/ghl/ai/reply',
  },
} as const;

const VALID_TRIGGER_KEYS = new Set<string>(GHL_WORKFLOW_TRIGGERS.map((t) => t.key));
const VALID_AI_MODES = new Set(['active', 'paused', 'disabled', 'human_handover']);
const VALID_GROUP_POLICIES = new Set<GroupPolicy>([
  'disabled',
  'monitor_only',
  'mention_only',
  'direct_question',
  'live_reply',
]);

const MAX_BROADCAST_GROUPS = 25;
const AUTOMATION_LOOP_WINDOW_MS = 60_000;
const AUTOMATION_MAX_PER_WINDOW = 20;
const automationRateMap = new Map<string, number[]>();

export function resetWorkflowRateGuardForTests(): void {
  automationRateMap.clear();
}

// ==================== SSRF & URL VALIDATION ====================

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0'
  ) {
    return true;
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4) {
    const parts = host.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (ipVer === 6) {
    if (host === '::1' || host === '::') return true;
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true;
    if (host.startsWith('::ffff:')) {
      return isPrivateOrBlockedHost(host.slice(7));
    }
  }
  return false;
}

export function validateGhlTargetUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: 'Invalid trigger targetUrl.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Trigger targetUrl must use HTTPS.' };
  }
  const allowedHost = new URL(getGhlConfig().apiBase).hostname.toLowerCase();
  if (parsed.hostname.toLowerCase() !== allowedHost && parsed.hostname.toLowerCase() !== 'services.leadconnectorhq.com') {
    return { ok: false, error: 'Trigger targetUrl host is not an official LeadConnector endpoint.' };
  }
  if (!parsed.pathname.startsWith('/workflows-marketplace/triggers/execute/')) {
    return { ok: false, error: 'Trigger targetUrl path must target /workflows-marketplace/triggers/execute/.' };
  }
  return { ok: true, url: parsed.toString() };
}

export function validateOutboundWebhookUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { ok: false, error: 'Enter a valid HTTPS webhook URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Outbound webhook URL must use HTTPS.' };
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    return { ok: false, error: 'Outbound webhook URL cannot target localhost or private network addresses.' };
  }
  return { ok: true, url: parsed.toString() };
}

// ==================== ACTION TOKEN & SIGNATURE HELPERS ====================

export function hashActionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf-8').digest('hex');
}

export function generateSecretToken(prefix = 'arghl'): string {
  return `${prefix}_${crypto.randomBytes(24).toString('base64url')}`;
}

export function verifyActionToken(locationId: string, providedToken: string | undefined): boolean {
  if (!providedToken || !locationId) return false;
  const cfg = getWorkflowConfig(locationId);
  if (!cfg?.actionTokenHash) return false;
  const actualHash = Buffer.from(hashActionToken(providedToken.trim()), 'hex');
  const expectedHash = Buffer.from(cfg.actionTokenHash, 'hex');
  if (actualHash.length !== expectedHash.length) return false;
  return crypto.timingSafeEqual(actualHash, expectedHash);
}

export function signOutboundWebhookPayload(rawBody: string, secret: string, timestamp: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

// ==================== GHL MARKETPLACE SSO DECRYPTION ====================

const SSO_REPLAY_DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const SSO_REPLAY_MAX_ENTRIES = 10_000;
const ssoReplayCache = new Map<string, number>();

function pruneSsoReplayCache(now = Date.now()): void {
  for (const [key, expiresAt] of ssoReplayCache.entries()) {
    if (expiresAt <= now) ssoReplayCache.delete(key);
  }
  if (ssoReplayCache.size > SSO_REPLAY_MAX_ENTRIES) {
    const excess = ssoReplayCache.size - SSO_REPLAY_MAX_ENTRIES;
    let removed = 0;
    for (const key of ssoReplayCache.keys()) {
      ssoReplayCache.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

/**
 * Marks a raw encrypted GHL SSO payload hash as consumed for single-use
 * exchange/bind flows to prevent replay attacks without storing raw payloads.
 * Returns `true` if accepted (first use), `false` if already replayed.
 */
export function consumeSsoReplayKey(encryptedData: string, ttlMs = SSO_REPLAY_DEFAULT_TTL_MS): boolean {
  const now = Date.now();
  pruneSsoReplayCache(now);
  const digest = crypto.createHash('sha256').update(encryptedData).digest('hex');
  const existing = ssoReplayCache.get(digest);
  if (existing && existing > now) return false;
  ssoReplayCache.set(digest, now + ttlMs);
  return true;
}

export function resetSsoReplayCacheForTests(): void {
  ssoReplayCache.clear();
}

function normalizeEpochMs(value: number): number {
  return value < 1e12 ? value * 1000 : value;
}

/**
 * Decrypts GoHighLevel Marketplace Custom Page SSO user context encrypted with
 * AES-256-CBC and OpenSSL EVP_BytesToKey (MD5) derivation using `GHL_APP_SSO_KEY`.
 */
export function decryptGhlSsoPayload(
  encryptedData: string,
  ssoKey: string = getGhlConfig().ssoKey || ''
):
  | {
      ok: true;
      context: {
        userId?: string;
        companyId?: string;
        activeLocation?: string;
        role?: string;
        type?: string;
        email?: string;
        userName?: string;
      };
    }
  | { ok: false; status: number; error: string } {
  if (!ssoKey) {
    return { ok: false, status: 503, error: 'GHL_APP_SSO_KEY is not configured on the server.' };
  }
  if (!encryptedData || typeof encryptedData !== 'string') {
    return { ok: false, status: 400, error: 'encryptedData is required.' };
  }
  try {
    const buffer = Buffer.from(encryptedData, 'base64');
    if (buffer.length < 17 || buffer.subarray(0, 8).toString('ascii') !== 'Salted__') {
      return { ok: false, status: 400, error: 'Invalid SSO payload format.' };
    }
    const salt = buffer.subarray(8, 16);
    const ciphertext = buffer.subarray(16);
    let dx: Buffer = Buffer.alloc(0);
    let keyed: Buffer = Buffer.alloc(0);
    while (keyed.length < 48) {
      dx = crypto
        .createHash('md5')
        .update(dx)
        .update(Buffer.from(ssoKey, 'utf-8'))
        .update(salt)
        .digest();
      keyed = Buffer.concat([keyed, dx]);
    }
    const key = keyed.subarray(0, 32);
    const iv = keyed.subarray(32, 48);
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf-8');
    const parsed = JSON.parse(decrypted) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'Invalid SSO payload format.' };
    }
    const now = Date.now();
    if (typeof parsed.exp === 'number' && Number.isFinite(parsed.exp)) {
      if (normalizeEpochMs(parsed.exp) <= now) {
        return { ok: false, status: 401, error: 'GoHighLevel SSO context has expired.' };
      }
    }
    if (typeof parsed.iat === 'number' && Number.isFinite(parsed.iat)) {
      const iatMs = normalizeEpochMs(parsed.iat);
      if (iatMs > now + 5 * 60_000 || now - iatMs > 15 * 60_000) {
        return { ok: false, status: 401, error: 'GoHighLevel SSO context timestamp is outside the valid window.' };
      }
    }
    return {
      ok: true,
      context: {
        userId: typeof parsed.userId === 'string' && parsed.userId.trim() ? parsed.userId.trim() : undefined,
        companyId: typeof parsed.companyId === 'string' && parsed.companyId.trim() ? parsed.companyId.trim() : undefined,
        activeLocation:
          typeof parsed.activeLocation === 'string' && parsed.activeLocation.trim()
            ? parsed.activeLocation.trim()
            : typeof parsed.locationId === 'string' && parsed.locationId.trim()
              ? parsed.locationId.trim()
              : undefined,
        role: typeof parsed.role === 'string' && parsed.role.trim() ? parsed.role.trim() : undefined,
        type: typeof parsed.type === 'string' && parsed.type.trim() ? parsed.type.trim() : undefined,
        email: typeof parsed.email === 'string' && parsed.email.trim() ? parsed.email.trim().toLowerCase() : undefined,
        userName: typeof parsed.userName === 'string' && parsed.userName.trim() ? parsed.userName.trim() : undefined,
      },
    };
  } catch {
    return { ok: false, status: 401, error: 'Unable to decrypt GoHighLevel SSO context.' };
  }
}

// ==================== TRIGGER FILTER EVALUATION ====================

export interface GhlGroupEventData {
  eventId: string;
  eventKey: (typeof GHL_WORKFLOW_TRIGGERS)[number]['key'];
  tenantId: string;
  conversationId: string;
  groupId: string;
  groupName: string;
  senderName?: string;
  senderJid?: string;
  senderPhone?: string;
  messageId?: string;
  externalMessageId?: string;
  messageText?: string;
  messageType?: string;
  replyToMessageId?: string;
  aiStatus?: string;
  aiSource?: 'autorebh' | 'ghl_workflow_ai';
  groupContext?: string;
  isFromAutomation?: boolean;
  timestamp: string;
}

function getFilterFieldValue(field: string, event: GhlGroupEventData): string {
  switch (field) {
    case 'groupId':
    case 'group_id':
    case 'externalChatId':
      return event.groupId || event.conversationId || '';
    case 'conversationId':
      return event.conversationId || '';
    case 'groupName':
    case 'group_name':
    case 'subject':
      return event.groupName || '';
    case 'senderName':
    case 'sender_name':
    case 'sender':
      return event.senderName || '';
    case 'senderJid':
    case 'sender_jid':
      return event.senderJid || '';
    case 'messageText':
    case 'message_text':
    case 'message':
    case 'keyword':
      return event.messageText || '';
    case 'messageType':
    case 'message_type':
      return event.messageType || '';
    case 'aiStatus':
    case 'ai_status':
      return event.aiStatus || '';
    default:
      return '';
  }
}

export function matchesTriggerFilters(filters: GhlTriggerFilter[], event: GhlGroupEventData): boolean {
  if (!Array.isArray(filters) || filters.length === 0) return true;
  for (const f of filters) {
    if (!f || typeof f.field !== 'string') continue;
    const field = f.field.trim();
    const op = String(f.operator || '==').trim().toLowerCase();
    const rawActual =
      field === 'groupId' || field === 'group_id'
        ? [event.groupId, event.conversationId].filter(Boolean)
        : [getFilterFieldValue(field, event)];
    const expectedValues = Array.isArray(f.value)
      ? f.value.map((v) => String(v ?? '').trim()).filter(Boolean)
      : typeof f.value === 'string' && field === 'keyword'
        ? f.value.split(',').map((v) => v.trim()).filter(Boolean)
        : [String(f.value ?? '').trim()];

    if (op === 'exists' || op === 'is_not_empty') {
      if (!rawActual.some((v) => v.trim().length > 0)) return false;
      continue;
    }
    if (op === 'not_exists' || op === 'is_empty') {
      if (rawActual.some((v) => v.trim().length > 0)) return false;
      continue;
    }

    const actualLower = rawActual.map((v) => v.toLowerCase());
    const expectedLower = expectedValues.map((v) => v.toLowerCase());

    let matched = false;
    if (op === '==' || op === 'eq' || op === 'equals') {
      matched = expectedLower.some((exp) => actualLower.includes(exp));
    } else if (op === '!=' || op === 'neq' || op === 'not_equals') {
      matched = expectedLower.every((exp) => !actualLower.includes(exp));
    } else if (op === 'contains' || op === 'includes') {
      matched = expectedLower.some((exp) => exp && actualLower.some((act) => act.includes(exp)));
    } else if (op === 'not_contains' || op === 'excludes') {
      matched = expectedLower.every((exp) => !exp || actualLower.every((act) => !act.includes(exp)));
    } else if (op === 'starts_with') {
      matched = expectedLower.some((exp) => exp && actualLower.some((act) => act.startsWith(exp)));
    } else if (op === 'ends_with') {
      matched = expectedLower.some((exp) => exp && actualLower.some((act) => act.endsWith(exp)));
    } else if (op === 'in') {
      matched = expectedLower.some((exp) => actualLower.includes(exp));
    } else if (op === 'not_in') {
      matched = expectedLower.every((exp) => !actualLower.includes(exp));
    } else {
      // Unknown operator defaults to safe non-match rather than firing unwanted workflows.
      matched = false;
    }
    if (!matched) return false;
  }
  return true;
}

// ==================== TRIGGER SUBSCRIPTION WEBHOOK ====================

export function handleTriggerSubscriptionWebhook(payload: Record<string, unknown>): {
  ok: boolean;
  status: number;
  action?: 'created' | 'updated' | 'deleted';
  subscriptionId?: string;
  error?: string;
} {
  const triggerData = (payload.triggerData || payload.field || {}) as Record<string, unknown>;
  const meta = (payload.meta || {}) as Record<string, unknown>;
  const extras = (payload.extras || {}) as Record<string, unknown>;

  const subscriptionId = String(triggerData.id || '').trim();
  const triggerKey = String(triggerData.key || meta.key || '').trim();
  const eventType = String(triggerData.eventType || '').trim().toUpperCase();
  const locationId = String(extras.locationId || payload.locationId || '').trim();
  const companyId = typeof extras.companyId === 'string' ? extras.companyId.trim() : undefined;
  const workflowId = typeof extras.workflowId === 'string' ? extras.workflowId.trim() : undefined;
  const version = typeof meta.version === 'string' ? meta.version.trim() : undefined;

  if (!subscriptionId || !triggerKey || !locationId) {
    return { ok: false, status: 400, error: 'Missing triggerData.id, trigger key, or extras.locationId.' };
  }
  if (!VALID_TRIGGER_KEYS.has(triggerKey)) {
    return { ok: false, status: 400, error: `Unknown Marka CRM trigger key: ${triggerKey}` };
  }
  if (eventType === 'DELETED') {
    deleteTriggerSubscription(subscriptionId, locationId, triggerKey);
    return { ok: true, status: 200, action: 'deleted', subscriptionId };
  }
  const location = getLocation(locationId);
  if (!location || !location.tenantId || location.status === 'unlinked') {
    return { ok: false, status: 422, error: 'GoHighLevel location is not linked to a Marka CRM workspace.' };
  }
  const rawTargetUrl = String(triggerData.targetUrl || '').trim();
  const validUrl = validateGhlTargetUrl(rawTargetUrl);
  if (!validUrl.ok) {
    return { ok: false, status: 400, error: validUrl.error };
  }
  const filters = Array.isArray(triggerData.filters) ? (triggerData.filters as GhlTriggerFilter[]) : [];
  upsertTriggerSubscription({
    id: subscriptionId,
    triggerKey,
    locationId,
    tenantId: location.tenantId,
    companyId,
    workflowId,
    targetUrl: validUrl.url,
    filters,
    version,
  });
  return {
    ok: true,
    status: 200,
    action: eventType === 'UPDATED' ? 'updated' : 'created',
    subscriptionId,
  };
}

// ==================== OUTBOUND DISPATCH WITH RETRY ====================

async function postWithRetry(
  url: string,
  headers: Record<string, string>,
  body: string,
  fetchImpl: typeof fetch,
  maxAttempts = 3
): Promise<{ ok: boolean; status?: number; attempts: number; error?: string }> {
  let lastStatus: number | undefined;
  let lastError: string | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const res = await fetchImpl(url, { method: 'POST', headers, body, signal: controller.signal });
      lastStatus = res.status;
      if (res.ok) return { ok: true, status: res.status, attempts: attempt };
      lastError = `HTTP ${res.status}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        return { ok: false, status: res.status, attempts: attempt, error: lastError };
      }
    } catch (err) {
      lastError = err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'network_error';
    } finally {
      clearTimeout(timer);
    }
    if (attempt < maxAttempts) {
      const delayMs = Math.min(2_000, 150 * Math.pow(2, attempt - 1));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return { ok: false, status: lastStatus, attempts: maxAttempts, error: lastError };
}

function buildWorkflowEventPayload(event: GhlGroupEventData, locationId: string, triggerKey: string) {
  return {
    eventId: event.eventId,
    triggerKey,
    eventType: event.eventKey,
    locationId,
    tenantId: event.tenantId,
    channel: 'whatsapp_group',
    isGroup: true,
    isFromAutomation: Boolean(event.isFromAutomation),
    conversationId: event.conversationId,
    groupId: event.groupId,
    groupName: event.groupName,
    senderName: event.senderName || '',
    senderJid: event.senderJid || '',
    senderPhone: event.senderPhone || '',
    messageId: event.messageId || '',
    externalMessageId: event.externalMessageId || '',
    messageText: event.messageText || '',
    messageType: event.messageType || 'text',
    replyToMessageId: event.replyToMessageId || '',
    aiStatus: event.aiStatus || '',
    aiSource: event.aiSource || '',
    groupContext: event.groupContext || '',
    timestamp: event.timestamp,
  };
}

/**
 * Emits an AutoRebh WhatsApp group event to:
 *  1. Matching native GHL Marketplace Custom Trigger subscriptions
 *  2. Configured per-location HMAC-SHA256 signed outbound webhooks
 *
 * Strictly skips outbound automation messages to guarantee zero workflow loops.
 */
export async function emitGhlGroupEvent(
  event: GhlGroupEventData,
  options: { fetchImpl?: typeof fetch; maxRetries?: number } = {}
): Promise<{ marketplaceSent: number; webhooksSent: number; failed: number }> {
  const result = { marketplaceSent: 0, webhooksSent: 0, failed: 0 };
  if (event.isFromAutomation) return result;
  if (!isGroupJid(event.groupId)) return result;

  const fetchImpl = options.fetchImpl || fetch;
  const maxRetries = options.maxRetries ?? 3;
  const locations = listLocationsForTenant(event.tenantId).filter((l) => l.status === 'connected');
  if (locations.length === 0) return result;

  // Fan out logical incoming message to conditional trigger keys as well.
  const candidateKeys: string[] = [event.eventKey];
  if (event.eventKey === 'autorebh_group_message_received') {
    candidateKeys.push(
      'autorebh_group_message_keyword',
      'autorebh_specific_group_message',
      'autorebh_group_message_condition'
    );
  }

  for (const loc of locations) {
    // 1. Native Marketplace Custom Trigger subscriptions
    const subs = listTriggerSubscriptions(event.tenantId, loc.locationId).filter((s) =>
      candidateKeys.includes(s.triggerKey)
    );
    for (const sub of subs) {
      if (!matchesTriggerFilters(sub.filters, event)) continue;
      const dedupeKey = `wf_trig:${sub.id}:${event.eventId}`;
      if (isWebhookProcessed(dedupeKey)) {
        recordWorkflowDelivery({
          tenantId: event.tenantId,
          locationId: loc.locationId,
          targetType: 'marketplace_trigger',
          eventKey: sub.triggerKey,
          eventId: event.eventId,
          groupId: event.groupId,
          status: 'duplicate',
          attempts: 0,
        });
        continue;
      }
      const validUrl = validateGhlTargetUrl(sub.targetUrl);
      if (!validUrl.ok) {
        result.failed += 1;
        recordWorkflowDelivery({
          tenantId: event.tenantId,
          locationId: loc.locationId,
          targetType: 'marketplace_trigger',
          eventKey: sub.triggerKey,
          eventId: event.eventId,
          groupId: event.groupId,
          status: 'failed',
          attempts: 0,
          error: validUrl.error,
        });
        continue;
      }
      const token = await ensureFreshAccessToken(loc.locationId);
      if (!token.ok) {
        result.failed += 1;
        recordWorkflowDelivery({
          tenantId: event.tenantId,
          locationId: loc.locationId,
          targetType: 'marketplace_trigger',
          eventKey: sub.triggerKey,
          eventId: event.eventId,
          groupId: event.groupId,
          status: 'failed',
          attempts: 0,
          error: 'location_token_unavailable',
        });
        continue;
      }
      const body = JSON.stringify({
        data: buildWorkflowEventPayload(event, loc.locationId, sub.triggerKey),
        meta: { key: sub.triggerKey, subscriptionId: sub.id },
        extras: { locationId: loc.locationId, workflowId: sub.workflowId, companyId: sub.companyId || loc.companyId },
      });
      const delivery = await postWithRetry(
        validUrl.url,
        {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token.accessToken}`,
          Version: getGhlConfig().apiVersion,
          'X-AutoRebh-Event-Id': event.eventId,
        },
        body,
        fetchImpl,
        maxRetries
      );
      if (delivery.ok) {
        markWebhookProcessed(dedupeKey, 24 * 60 * 60 * 1000);
        result.marketplaceSent += 1;
      } else {
        result.failed += 1;
      }
      recordWorkflowDelivery({
        tenantId: event.tenantId,
        locationId: loc.locationId,
        targetType: 'marketplace_trigger',
        eventKey: sub.triggerKey,
        eventId: event.eventId,
        groupId: event.groupId,
        status: delivery.ok ? 'delivered' : 'failed',
        httpStatus: delivery.status,
        attempts: delivery.attempts,
        error: delivery.error,
      });
    }

    // 2. Per-location HMAC-SHA256 signed Outbound Webhook (for GHL Inbound Webhook workflows)
    const wfCfg = getWorkflowConfig(loc.locationId);
    if (!wfCfg || !wfCfg.outboundEnabled || !wfCfg.outboundWebhookUrl) continue;
    if (wfCfg.enabledEvents.length > 0 && !wfCfg.enabledEvents.includes(event.eventKey)) continue;
    const validHook = validateOutboundWebhookUrl(wfCfg.outboundWebhookUrl);
    if (!validHook.ok) {
      result.failed += 1;
      recordWorkflowDelivery({
        tenantId: event.tenantId,
        locationId: loc.locationId,
        targetType: 'outbound_webhook',
        eventKey: event.eventKey,
        eventId: event.eventId,
        groupId: event.groupId,
        status: 'failed',
        attempts: 0,
        error: validHook.error,
      });
      continue;
    }
    const dedupeKey = `wf_hook:${loc.locationId}:${event.eventId}`;
    if (isWebhookProcessed(dedupeKey)) continue;
    const rawBody = JSON.stringify(buildWorkflowEventPayload(event, loc.locationId, event.eventKey));
    const ts = String(Math.floor(Date.now() / 1000));
    const signingSecret = getDecryptedWorkflowSigningSecret(loc.locationId);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-AutoRebh-Event': event.eventKey,
      'X-AutoRebh-Event-Id': event.eventId,
      'X-AutoRebh-Timestamp': ts,
    };
    if (signingSecret) {
      headers['X-AutoRebh-Signature'] = `sha256=${signOutboundWebhookPayload(rawBody, signingSecret, ts)}`;
    }
    const delivery = await postWithRetry(validHook.url, headers, rawBody, fetchImpl, maxRetries);
    if (delivery.ok) {
      markWebhookProcessed(dedupeKey, 24 * 60 * 60 * 1000);
      result.webhooksSent += 1;
    } else {
      result.failed += 1;
    }
    recordWorkflowDelivery({
      tenantId: event.tenantId,
      locationId: loc.locationId,
      targetType: 'outbound_webhook',
      eventKey: event.eventKey,
      eventId: event.eventId,
      groupId: event.groupId,
      status: delivery.ok ? 'delivered' : 'failed',
      httpStatus: delivery.status,
      attempts: delivery.attempts,
      error: delivery.error,
    });
  }

  return result;
}

// ==================== WORKFLOW ACTION & AI REPLY EXECUTION ====================

function checkAutomationRateLimit(locationId: string, conversationId: string): boolean {
  const key = `${locationId}:${conversationId}`;
  const now = Date.now();
  const timestamps = (automationRateMap.get(key) || []).filter((t) => now - t < AUTOMATION_LOOP_WINDOW_MS);
  if (timestamps.length >= AUTOMATION_MAX_PER_WINDOW) {
    automationRateMap.set(key, timestamps);
    return false;
  }
  timestamps.push(now);
  automationRateMap.set(key, timestamps);
  return true;
}

function findTenantGroup(store: AppStoreData, tenantId: string, identifier: string): Conversation | undefined {
  const clean = identifier.trim();
  if (!clean) return undefined;
  return store.conversations.find(
    (c) =>
      c.tenantId === tenantId &&
      isWhatsAppGroupConversation(c) &&
      (c.id === clean || c.externalChatId === clean)
  );
}

export interface ExecuteWorkflowActionDeps {
  store: AppStoreData;
  saveStore: () => void;
  outgoingDispatcher: Pick<OutgoingDispatcher, 'enqueueOutgoingMessage'> & {
    cancelPendingAIForConversation?: OutgoingDispatcher['cancelPendingAIForConversation'];
  };
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => unknown;
}

export function executeGhlWorkflowAction(
  payload: Record<string, unknown>,
  deps: ExecuteWorkflowActionDeps,
  options: { forcedActionKey?: string; targetType?: 'workflow_action' | 'ghl_ai_reply' } = {}
): { ok: true; status: number; result: Record<string, unknown> } | { ok: false; status: number; error: string } {
  const data = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;
  const extras = (payload.extras && typeof payload.extras === 'object' ? payload.extras : {}) as Record<string, unknown>;
  const meta = (payload.meta && typeof payload.meta === 'object' ? payload.meta : {}) as Record<string, unknown>;

  const locationId = String(extras.locationId || data.locationId || payload.locationId || '').trim();
  const actionKey = String(
    options.forcedActionKey || meta.key || extras.key || payload.actionKey || payload.key || ''
  ).trim();
  const executionId = String(
    extras.executionId || data.executionId || data.correlationId || payload.correlationId || ''
  ).trim();
  const targetType = options.targetType || 'workflow_action';

  if (!locationId) {
    return { ok: false, status: 400, error: 'locationId is required.' };
  }
  const location = getLocation(locationId);
  if (!location || !location.tenantId || location.status === 'unlinked') {
    return { ok: false, status: 403, error: 'GoHighLevel location is not linked to a Marka CRM workspace.' };
  }
  const tenantId = location.tenantId;

  const eventId = executionId || `act_${crypto.createHash('sha256').update(`${locationId}:${actionKey}:${JSON.stringify(data)}`).digest('hex').slice(0, 16)}`;
  const dedupeKey = `wf_act:${locationId}:${actionKey}:${eventId}`;
  if (executionId && isWebhookProcessed(dedupeKey)) {
    recordWorkflowDelivery({
      tenantId,
      locationId,
      targetType,
      eventKey: actionKey || 'unknown',
      eventId,
      status: 'duplicate',
      attempts: 1,
    });
    return { ok: true, status: 200, result: { ok: true, duplicate: true, actionKey, eventId } };
  }

  const sendToGroup = (group: Conversation, message: string, opts: { replyToMessageId?: string; isAi?: boolean; idempSuffix?: string }) => {
    if (!checkAutomationRateLimit(locationId, group.id)) {
      throw new Error('Automation rate limit exceeded for this WhatsApp group (loop protection).');
    }
    const enqueued = deps.outgoingDispatcher.enqueueOutgoingMessage({
      tenantId,
      conversationId: group.id,
      content: message,
      origin: 'workflow',
      senderType: opts.isAi ? 'ai' : 'agent',
      senderName: opts.isAi ? 'GoHighLevel AI' : 'GoHighLevel Workflow',
      quotedMessageId: opts.replyToMessageId || undefined,
      idempotencyKey: `ghl_wf:${locationId}:${eventId}:${group.id}${opts.idempSuffix || ''}`,
    });
    return {
      conversationId: group.id,
      groupId: group.externalChatId,
      groupName: group.subject,
      messageId: enqueued.message.id,
      deduplicated: enqueued.deduplicated,
    };
  };

  try {
    if (actionKey === 'autorebh_send_group_message' || actionKey === 'autorebh_reply_to_group') {
      const groupIdentifier = String(data.groupId || data.conversationId || '').trim();
      const message = String(data.message || data.replyText || data.text || '').trim();
      if (!groupIdentifier || !message) {
        return { ok: false, status: 400, error: 'groupId and message are required.' };
      }
      const group = findTenantGroup(deps.store, tenantId, groupIdentifier);
      if (!group) {
        return { ok: false, status: 404, error: 'WhatsApp group not found in this workspace.' };
      }
      const replyToMessageId =
        typeof data.replyToMessageId === 'string' && data.replyToMessageId.trim()
          ? data.replyToMessageId.trim()
          : undefined;
      const isAi = targetType === 'ghl_ai_reply' || String(data.source || '').toLowerCase() === 'ghl_ai';
      const sent = sendToGroup(group, message, { replyToMessageId, isAi });
      if (executionId) markWebhookProcessed(dedupeKey, 24 * 60 * 60 * 1000);
      deps.auditLogger(
        tenantId,
        isAi ? 'GoHighLevel AI' : 'GoHighLevel Workflow',
        `Sent message to WhatsApp group ${group.subject}`,
        'conversation',
        group.id
      );
      recordWorkflowDelivery({
        tenantId,
        locationId,
        targetType,
        eventKey: actionKey,
        eventId,
        groupId: group.externalChatId,
        status: 'delivered',
        httpStatus: 202,
        attempts: 1,
      });
      return { ok: true, status: 202, result: { ok: true, actionKey, ...sent } };
    }

    if (actionKey === 'autorebh_send_to_selected_groups') {
      const message = String(data.message || data.text || '').trim();
      const rawGroups = data.groupIds;
      const groupIds = Array.isArray(rawGroups)
        ? rawGroups.map((g) => String(g || '').trim()).filter(Boolean)
        : typeof rawGroups === 'string'
          ? rawGroups.split(/[\n,;]+/).map((g) => g.trim()).filter(Boolean)
          : [];
      const uniqueIds = Array.from(new Set(groupIds));
      if (!message || uniqueIds.length === 0) {
        return { ok: false, status: 400, error: 'groupIds and message are required.' };
      }
      if (uniqueIds.length > MAX_BROADCAST_GROUPS) {
        return {
          ok: false,
          status: 400,
          error: `A single workflow step can target at most ${MAX_BROADCAST_GROUPS} WhatsApp groups.`,
        };
      }
      const queued: Array<Record<string, unknown>> = [];
      const skipped: Array<{ groupId: string; reason: string }> = [];
      for (const gid of uniqueIds) {
        const group = findTenantGroup(deps.store, tenantId, gid);
        if (!group) {
          skipped.push({ groupId: gid, reason: 'Group not found in this workspace.' });
          continue;
        }
        queued.push(sendToGroup(group, message, { idempSuffix: ':bcast' }));
      }
      if (executionId) markWebhookProcessed(dedupeKey, 24 * 60 * 60 * 1000);
      deps.auditLogger(
        tenantId,
        'GoHighLevel Workflow',
        `Broadcasted workflow message to ${queued.length} WhatsApp groups`,
        'ghl_location',
        locationId
      );
      recordWorkflowDelivery({
        tenantId,
        locationId,
        targetType,
        eventKey: actionKey,
        eventId,
        status: queued.length > 0 ? 'delivered' : 'skipped',
        httpStatus: 202,
        attempts: 1,
      });
      return { ok: true, status: 202, result: { ok: true, actionKey, queued, skipped } };
    }

    if (actionKey === 'autorebh_set_group_ai_enabled') {
      const groupIdentifier = String(data.groupId || data.conversationId || '').trim();
      const rawEnabled = data.enabled;
      const enabled =
        typeof rawEnabled === 'boolean'
          ? rawEnabled
          : String(rawEnabled).toLowerCase() === 'true' || String(rawEnabled) === '1';
      if (!groupIdentifier || (typeof rawEnabled !== 'boolean' && rawEnabled === undefined)) {
        return { ok: false, status: 400, error: 'groupId and boolean enabled are required.' };
      }
      const group = findTenantGroup(deps.store, tenantId, groupIdentifier);
      if (!group) return { ok: false, status: 404, error: 'WhatsApp group not found in this workspace.' };
      setConversationAIStatus(group, enabled ? 'active' : 'disabled');
      if (!enabled) {
        deps.outgoingDispatcher.cancelPendingAIForConversation?.(
          tenantId,
          group.id,
          'ghl_workflow_ai_disabled',
          'Cancelled queued AI message because GoHighLevel workflow disabled group AI.'
        );
      }
      deps.saveStore();
      if (executionId) markWebhookProcessed(dedupeKey, 24 * 60 * 60 * 1000);
      deps.auditLogger(
        tenantId,
        'GoHighLevel Workflow',
        `${enabled ? 'Enabled' : 'Disabled'} AI for WhatsApp group ${group.subject}`,
        'conversation',
        group.id
      );
      recordWorkflowDelivery({
        tenantId,
        locationId,
        targetType,
        eventKey: actionKey,
        eventId,
        groupId: group.externalChatId,
        status: 'delivered',
        httpStatus: 200,
        attempts: 1,
      });
      return {
        ok: true,
        status: 200,
        result: { ok: true, actionKey, conversationId: group.id, groupId: group.externalChatId, aiEnabled: group.aiEnabled, aiStatus: group.aiStatus },
      };
    }

    if (actionKey === 'autorebh_change_group_ai_mode') {
      const groupIdentifier = String(data.groupId || data.conversationId || '').trim();
      const mode = String(data.mode || data.aiStatus || '').trim();
      const groupPolicy = typeof data.groupPolicy === 'string' && data.groupPolicy.trim() ? data.groupPolicy.trim() : undefined;
      if (!groupIdentifier || !VALID_AI_MODES.has(mode)) {
        return { ok: false, status: 400, error: 'groupId and valid mode (active, paused, disabled, human_handover) are required.' };
      }
      if (groupPolicy && !VALID_GROUP_POLICIES.has(groupPolicy as GroupPolicy)) {
        return { ok: false, status: 400, error: 'Invalid groupPolicy.' };
      }
      const group = findTenantGroup(deps.store, tenantId, groupIdentifier);
      if (!group) return { ok: false, status: 404, error: 'WhatsApp group not found in this workspace.' };
      setConversationAIStatus(group, mode as 'active' | 'paused' | 'disabled' | 'human_handover');
      if (mode !== 'active') {
        deps.outgoingDispatcher.cancelPendingAIForConversation?.(
          tenantId,
          group.id,
          `ghl_workflow_mode_${mode}`,
          `Cancelled queued AI message because GoHighLevel workflow changed mode to ${mode}.`
        );
      }
      let updatedAgentId: string | undefined;
      if (groupPolicy) {
        const targetAgent =
          (group.assignedAiAgentId &&
            deps.store.aiAgents.find((a) => a.tenantId === tenantId && a.id === group.assignedAiAgentId)) ||
          deps.store.aiAgents.find((a) => a.tenantId === tenantId && a.status === 'active');
        if (targetAgent) {
          targetAgent.groupPolicy = groupPolicy as GroupPolicy;
          updatedAgentId = targetAgent.id;
        }
      }
      deps.saveStore();
      if (executionId) markWebhookProcessed(dedupeKey, 24 * 60 * 60 * 1000);
      deps.auditLogger(
        tenantId,
        'GoHighLevel Workflow',
        `Changed AI mode to ${mode} for WhatsApp group ${group.subject}`,
        'conversation',
        group.id
      );
      recordWorkflowDelivery({
        tenantId,
        locationId,
        targetType,
        eventKey: actionKey,
        eventId,
        groupId: group.externalChatId,
        status: 'delivered',
        httpStatus: 200,
        attempts: 1,
      });
      return {
        ok: true,
        status: 200,
        result: {
          ok: true,
          actionKey,
          conversationId: group.id,
          groupId: group.externalChatId,
          aiEnabled: group.aiEnabled,
          aiStatus: group.aiStatus,
          ...(updatedAgentId ? { updatedAgentId, groupPolicy } : {}),
        },
      };
    }

    if (actionKey === 'autorebh_assign_group_ai_agent') {
      const groupIdentifier = String(data.groupId || data.conversationId || '').trim();
      const agentId = String(data.agentId || '').trim();
      if (!groupIdentifier || !agentId) {
        return { ok: false, status: 400, error: 'groupId and agentId are required.' };
      }
      const group = findTenantGroup(deps.store, tenantId, groupIdentifier);
      if (!group) return { ok: false, status: 404, error: 'WhatsApp group not found in this workspace.' };
      const agent = deps.store.aiAgents.find((a) => a.tenantId === tenantId && a.id === agentId);
      if (!agent) return { ok: false, status: 404, error: 'AI agent not found in this workspace.' };
      group.assignedAiAgentId = agent.id;
      deps.saveStore();
      if (executionId) markWebhookProcessed(dedupeKey, 24 * 60 * 60 * 1000);
      deps.auditLogger(
        tenantId,
        'GoHighLevel Workflow',
        `Assigned AI agent ${agent.name} to WhatsApp group ${group.subject}`,
        'conversation',
        group.id
      );
      recordWorkflowDelivery({
        tenantId,
        locationId,
        targetType,
        eventKey: actionKey,
        eventId,
        groupId: group.externalChatId,
        status: 'delivered',
        httpStatus: 200,
        attempts: 1,
      });
      return {
        ok: true,
        status: 200,
        result: {
          ok: true,
          actionKey,
          conversationId: group.id,
          groupId: group.externalChatId,
          assignedAiAgentId: agent.id,
          assignedAiAgentName: agent.name,
        },
      };
    }

    return { ok: false, status: 400, error: `Unsupported Marka CRM workflow action key: ${actionKey || 'missing'}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Workflow action failed.';
    const isRateLimited = /rate limit/i.test(msg);
    recordWorkflowDelivery({
      tenantId,
      locationId,
      targetType,
      eventKey: actionKey || 'unknown',
      eventId,
      status: 'failed',
      httpStatus: isRateLimited ? 429 : 500,
      attempts: 1,
      error: msg,
    });
    return { ok: false, status: isRateLimited ? 429 : 500, error: msg };
  }
}
