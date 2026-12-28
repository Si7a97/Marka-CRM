import { getAuthToken } from './api.ts';
import type { Conversation, Message } from '../types.ts';

/**
 * Typed client for the GoHighLevel embedded Group Inbox.
 * Uses the same session token/cookie as the main app (no GHL tokens ever reach the browser).
 */

async function ghlRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'AutoRebh-SPA',
    ...((options.headers as Record<string, string> | undefined) || {}),
  };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`/api/v1${path}`, { ...options, credentials: 'same-origin', headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = new Error(String(data.error || `Request failed (${res.status})`)) as Error & {
      code?: string;
      status?: number;
      locationLinked?: boolean;
      activeLocation?: string;
    };
    err.status = res.status;
    if (typeof data.code === 'string') err.code = data.code;
    if (typeof data.locationLinked === 'boolean') err.locationLinked = data.locationLinked;
    if (typeof data.activeLocation === 'string') err.activeLocation = data.activeLocation;
    throw err;
  }
  return data as T;
}

export interface GhlPublicLocation {
  locationId: string;
  companyId?: string;
  locationName?: string;
  tenantId?: string;
  status: 'connected' | 'needs_reauth' | 'unlinked' | 'error';
  scope?: string;
  tokenExpiresAt?: string;
  lastError?: string;
  lastRefreshAt?: string;
  lastVerifiedAt?: string;
  connectedAt?: string;
  linkedAt?: string;
  updatedAt?: string;
}

export interface GhlStatusPayload {
  config: {
    oauthConfigured: boolean;
    redirectUri: string;
    versionIdConfigured?: boolean;
    scopes: string;
    missingScopes?: string[];
    webhookReady: boolean;
    conversationProviderConfigured: boolean;
    ssoConfigured?: boolean;
    stateSecretConfigured: boolean;
    tokenEncryptionReady?: boolean;
    issues?: string[];
  };
  locations: GhlPublicLocation[];
  availableLocations?: GhlPublicLocation[];
  activeLocation: GhlPublicLocation | null;
  pendingLocation?: GhlPublicLocation | null;
  locationLinked: boolean;
  canManage: boolean;
  whatsapp: { connected: boolean; status: string; phoneNumber: string | null };
  nativeConversations: { groupSupported: boolean; reason: string };
}

export interface GhlGroupSummary {
  id: string;
  subject: string;
  avatarUrl: string | null;
  lastMessagePreview: string;
  lastMessageAt: string;
  unreadCount: number;
  participantCount: number;
  status: Conversation['status'];
  aiEnabled: boolean;
  aiPausedByHuman: boolean;
  externalChatId: string;
}

export interface GhlGroupParticipant {
  jid: string;
  name: string;
  phone?: string;
  isLid: boolean;
  messageCount: number;
  lastMessageAt?: string;
  mapping: { id: string; locationId: string; ghlContactId: string; ghlContactName?: string } | null;
}

export interface GhlGroupDetail {
  conversation: GhlGroupSummary;
  participants: GhlGroupParticipant[];
  mappings: Array<Record<string, unknown>>;
  ai: { enabled: boolean; pausedByHuman: boolean; status: string | null };
  locationId: string | null;
  nativeSync: { supported: boolean; reason?: string };
}

export interface GhlContactResult {
  id: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  email?: string;
}

export const ghlApi = {
  getStatus: (locationId?: string) =>
    ghlRequest<GhlStatusPayload>(`/ghl/status${locationId ? `?locationId=${encodeURIComponent(locationId)}` : ''}`),
  getAuthorizeUrl: (returnTo?: 'settings' | 'inbox') =>
    ghlRequest<{ url: string }>(
      `/ghl/oauth/authorize-url${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`
    ),
  linkLocation: (locationId: string) =>
    ghlRequest<{ location: GhlPublicLocation }>(`/ghl/locations/${encodeURIComponent(locationId)}/link`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  unlinkLocation: (locationId: string) =>
    ghlRequest<{ ok: boolean }>(`/ghl/locations/${encodeURIComponent(locationId)}/unlink`, { method: 'POST' }),
  refreshLocation: (locationId: string) =>
    ghlRequest<{ ok: boolean }>(`/ghl/locations/${encodeURIComponent(locationId)}/refresh`, { method: 'POST' }),
  getGroups: (locationId?: string) =>
    ghlRequest<{
      groups: GhlGroupSummary[];
      whatsapp: { connected: boolean; status: string; phoneNumber: string | null };
      locationId: string | null;
      locationLinked: boolean;
    }>(`/ghl/groups${locationId ? `?locationId=${encodeURIComponent(locationId)}` : ''}`),
  getGroupDetail: (conversationId: string, locationId?: string) =>
    ghlRequest<GhlGroupDetail>(
      `/ghl/groups/${encodeURIComponent(conversationId)}${locationId ? `?locationId=${encodeURIComponent(locationId)}` : ''}`
    ),
  getGroupMessages: (conversationId: string, limit = 60) =>
    ghlRequest<{
      conversation: Conversation;
      messages: Message[];
      notes: unknown[];
      hasMore?: boolean;
      nextCursor?: string | null;
    }>(`/conversations/${encodeURIComponent(conversationId)}/messages?limit=${limit}`),
  markGroupRead: (conversationId: string) =>
    ghlRequest<{ ok: boolean }>(`/conversations/${encodeURIComponent(conversationId)}/read`),
  searchContacts: (locationId: string, q: string) =>
    ghlRequest<{ contacts: GhlContactResult[] }>(
      `/ghl/contacts/search?locationId=${encodeURIComponent(locationId)}&q=${encodeURIComponent(q)}`
    ),
  mapParticipant: (body: {
    locationId: string;
    conversationId: string;
    participantJid: string;
    ghlContactId?: string;
    createContact?: boolean;
    firstName?: string;
    lastName?: string;
    phone?: string;
    email?: string;
  }) =>
    ghlRequest<{ mapping: Record<string, unknown> }>('/ghl/participants/map', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  unmapParticipant: (mappingId: string) =>
    ghlRequest<{ deleted: boolean }>(`/ghl/participants/map/${encodeURIComponent(mappingId)}`, { method: 'DELETE' }),
  updateConversation: (conversationId: string, body: Partial<Conversation>) =>
    ghlRequest<{ conversation: Conversation }>(`/conversations/${encodeURIComponent(conversationId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  syncMessageNative: (locationId: string, messageId: string) =>
    ghlRequest<{ status: string; error?: string }>('/ghl/sync/message', {
      method: 'POST',
      body: JSON.stringify({ locationId, messageId }),
    }),
  getWorkflowCatalog: () =>
    ghlRequest<GhlWorkflowCatalog>('/ghl/workflows/catalog'),
  getWorkflowSubscriptions: (locationId?: string) =>
    ghlRequest<{ subscriptions: GhlWorkflowSubscription[] }>(
      `/ghl/workflows/subscriptions${locationId ? `?locationId=${encodeURIComponent(locationId)}` : ''}`
    ),
  getWorkflowWebhookConfig: (locationId: string) =>
    ghlRequest<{ config: GhlWorkflowWebhookConfig }>(
      `/ghl/workflows/webhook-config?locationId=${encodeURIComponent(locationId)}`
    ),
  saveWorkflowWebhookConfig: (body: {
    locationId: string;
    outboundWebhookUrl?: string;
    outboundEnabled?: boolean;
    enabledEvents?: string[];
    rotateSigningSecret?: boolean;
  }) =>
    ghlRequest<{ config: GhlWorkflowWebhookConfig; outboundSigningSecret?: string }>(
      '/ghl/workflows/webhook-config',
      { method: 'PUT', body: JSON.stringify(body) }
    ),
  rotateWorkflowActionToken: (locationId: string) =>
    ghlRequest<{ actionToken: string; config: GhlWorkflowWebhookConfig }>(
      '/ghl/workflows/action-token/rotate',
      { method: 'POST', body: JSON.stringify({ locationId }) }
    ),
  getWorkflowDeliveries: (locationId?: string, limit = 25) =>
    ghlRequest<{ deliveries: GhlWorkflowDelivery[] }>(
      `/ghl/workflows/deliveries?limit=${limit}${locationId ? `&locationId=${encodeURIComponent(locationId)}` : ''}`
    ),
  sendWorkflowTestTrigger: (locationId: string, eventKey: string) =>
    ghlRequest<{ ok: boolean; eventKey: string; marketplaceSent: number; webhooksSent: number; failed: number }>(
      '/ghl/workflows/test-trigger',
      { method: 'POST', body: JSON.stringify({ locationId, eventKey }) }
    ),
  decryptSsoContext: (encryptedData: string) =>
    ghlRequest<{ context: { activeLocation: string | null; companyId: string | null; role: string | null; locationLinked: boolean } }>(
      '/ghl/sso/decrypt',
      { method: 'POST', body: JSON.stringify({ encryptedData }) }
    ),
  exchangeSsoSession: (encryptedData: string) =>
    ghlRequest<{
      authenticated: true;
      token: string;
      locationId: string;
      user: { id: string; tenantId: string; role: string; name: string; email: string };
    }>('/ghl/sso/exchange', {
      method: 'POST',
      body: JSON.stringify({ encryptedData }),
    }),
  bindSsoUser: (encryptedData: string) =>
    ghlRequest<{ ok: true; binding: { id: string; locationId: string; createdAt: string; updatedAt: string } }>(
      '/ghl/sso/bind',
      { method: 'POST', body: JSON.stringify({ encryptedData }) }
    ),
  listSsoBindings: (locationId?: string) =>
    ghlRequest<{
      bindings: Array<{ id: string; locationId: string; autoRebhUserId: string; createdAt: string; updatedAt: string; lastUsedAt: string | null }>;
    }>(`/ghl/sso/bindings${locationId ? `?locationId=${encodeURIComponent(locationId)}` : ''}`),
  deleteSsoBinding: (bindingId: string) =>
    ghlRequest<{ deleted: boolean }>(`/ghl/sso/bindings/${encodeURIComponent(bindingId)}`, { method: 'DELETE' }),
};

export interface GhlWorkflowCatalog {
  triggers: Array<{ key: string; name: string; description: string; mode: string; filters: string[] }>;
  actions: Array<{ key: string; name: string; description: string; fields: string[] }>;
  capabilities: Record<string, { status: string; mechanism?: string; fallback?: string; reason?: string }>;
  endpoints: {
    triggerSubscribe: string;
    actionExecute: string;
    aiReply: string;
    ssoDecrypt: string;
    embeddedGroupInbox: string;
  };
  aiAgents: Array<{ id: string; name: string; status: string; groupPolicy: string }>;
}

export interface GhlWorkflowSubscription {
  id: string;
  triggerKey: string;
  locationId: string;
  workflowId?: string;
  filters: Array<{ field: string; operator: string; value: unknown }>;
  version?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GhlWorkflowWebhookConfig {
  locationId: string;
  outboundEnabled: boolean;
  outboundWebhookUrl: string;
  outboundSigningSecretConfigured: boolean;
  outboundSigningSecretHint: string | null;
  enabledEvents: string[];
  actionTokenConfigured: boolean;
  actionTokenHint: string | null;
  updatedAt: string | null;
}

export interface GhlWorkflowDelivery {
  id: string;
  targetType: 'marketplace_trigger' | 'outbound_webhook' | 'workflow_action' | 'ghl_ai_reply';
  eventKey: string;
  eventId: string;
  groupId?: string;
  status: 'delivered' | 'failed' | 'skipped' | 'duplicate';
  httpStatus?: number;
  attempts: number;
  error?: string;
  createdAt: string;
}
