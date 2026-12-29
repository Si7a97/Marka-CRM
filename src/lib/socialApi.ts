import { getAuthToken } from './api.ts';
import type {
  CommunicationPlatform,
  Contact,
  ContactCommunicationIdentity,
  Conversation,
  Message,
  MessageSourceMetadata,
  SocialAccountPublic,
  SocialOverviewPayload,
  SocialPlatform,
  SocialSyncLogRecord,
  SocialWebhookEventRecord,
} from '../types.ts';

async function socialRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'Marka-SPA',
    ...((options.headers as Record<string, string> | undefined) || {}),
  };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`/api/v1${path}`, { ...options, credentials: 'same-origin', headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = new Error(String(data.error || `Request failed (${res.status})`)) as Error & {
      status?: number;
      missingConfig?: string[];
    };
    err.status = res.status;
    if (Array.isArray(data.missingConfig)) {
      err.missingConfig = data.missingConfig.map(String);
    }
    throw err;
  }
  return data as T;
}

export interface ExtendedSocialOverview extends SocialOverviewPayload {
  callbackPaths: Record<SocialPlatform, string>;
  redirectUris: Record<SocialPlatform, string>;
  webhookUrls: { meta?: string; tiktok?: string };
}

export interface SocialPostItem {
  id: string;
  caption?: string;
  mediaUrl?: string;
  permalink?: string;
  mediaType?: string;
  createdAt?: string;
  likeCount?: number;
  commentCount?: number;
  viewCount?: number;
  shareCount?: number;
}

export interface SocialInsightItem {
  name: string;
  title?: string;
  period?: string;
  value: number | string | null;
}

export interface SocialCommentItem {
  id: string;
  objectId: string;
  authorName?: string;
  authorId?: string;
  text: string;
  createdAt?: string;
}

export interface ConversationChannelOption {
  platform: CommunicationPlatform;
  label: string;
  accountId?: string;
  accountName?: string;
  recipientExternalId?: string;
  eligible: boolean;
  reason?: string;
  isConversationDefault: boolean;
}

export interface ConversationChannelsPayload {
  conversationPlatform: CommunicationPlatform;
  channels: ConversationChannelOption[];
  messageSources: Record<string, MessageSourceMetadata>;
}

export const socialApi = {
  getOverview: () => socialRequest<ExtendedSocialOverview>('/social/overview'),

  startOAuth: (platform: SocialPlatform, minimal = false) =>
    socialRequest<{ platform: SocialPlatform; url: string; redirectUri: string }>(
      `/social/oauth/start/${platform}${minimal ? '?minimal=true' : ''}`,
      { method: 'POST' }
    ),

  getAccounts: () => socialRequest<{ accounts: SocialAccountPublic[] }>('/social/accounts'),

  refreshAccount: (id: string) =>
    socialRequest<{ account: SocialAccountPublic }>(`/social/accounts/${encodeURIComponent(id)}/refresh`, {
      method: 'POST',
    }),

  syncAccount: (id: string) =>
    socialRequest<{ account: SocialAccountPublic }>(`/social/accounts/${encodeURIComponent(id)}/sync`, {
      method: 'POST',
    }),

  disconnectAccount: (id: string) =>
    socialRequest<{ account: SocialAccountPublic | null; disconnected: boolean }>(
      `/social/accounts/${encodeURIComponent(id)}/disconnect`,
      { method: 'POST' }
    ),

  subscribeAccountWebhooks: (id: string) =>
    socialRequest<{ account: SocialAccountPublic; subscribed: boolean }>(
      `/social/accounts/${encodeURIComponent(id)}/webhook-subscribe`,
      { method: 'POST' }
    ),

  getPosts: (id: string, limit = 12) =>
    socialRequest<{ platform: SocialPlatform; posts: SocialPostItem[] }>(
      `/social/accounts/${encodeURIComponent(id)}/posts?limit=${limit}`
    ),

  publishPost: (
    id: string,
    body: {
      message?: string;
      caption?: string;
      imageUrl?: string;
      videoUrl?: string;
      link?: string;
      mode?: 'direct' | 'draft';
      privacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
    }
  ) =>
    socialRequest<{ published: boolean; platform: SocialPlatform; id: string }>(
      `/social/accounts/${encodeURIComponent(id)}/publish`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  getInsights: (id: string) =>
    socialRequest<{ platform: SocialPlatform; metrics: SocialInsightItem[]; note?: string }>(
      `/social/accounts/${encodeURIComponent(id)}/insights`
    ),

  getComments: (id: string, objectId: string) =>
    socialRequest<{ platform: SocialPlatform; comments: SocialCommentItem[] }>(
      `/social/accounts/${encodeURIComponent(id)}/comments?objectId=${encodeURIComponent(objectId)}`
    ),

  replyComment: (id: string, commentId: string, message: string) =>
    socialRequest<{ replied: boolean; id: string }>(
      `/social/accounts/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}/reply`,
      { method: 'POST', body: JSON.stringify({ message }) }
    ),

  getLogs: (limit = 50) => socialRequest<{ logs: SocialSyncLogRecord[] }>(`/social/logs?limit=${limit}`),

  getWebhookEvents: (limit = 50) =>
    socialRequest<{ events: SocialWebhookEventRecord[] }>(`/social/webhooks/events?limit=${limit}`),

  getContactIdentities: (contactId: string) =>
    socialRequest<{ identities: ContactCommunicationIdentity[] }>(
      `/contacts/${encodeURIComponent(contactId)}/identities`
    ),

  linkContactIdentity: (
    contactId: string,
    body: {
      platform: CommunicationPlatform;
      externalId: string;
      displayName?: string;
      username?: string;
      sourceAccountId?: string;
    }
  ) =>
    socialRequest<{ identity: ContactCommunicationIdentity; identities: ContactCommunicationIdentity[] }>(
      `/contacts/${encodeURIComponent(contactId)}/identities`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  unlinkContactIdentity: (contactId: string, identityId: string) =>
    socialRequest<{ deleted: boolean; identities: ContactCommunicationIdentity[] }>(
      `/contacts/${encodeURIComponent(contactId)}/identities/${encodeURIComponent(identityId)}`,
      { method: 'DELETE' }
    ),

  mergeContact: (targetContactId: string, sourceContactId: string) =>
    socialRequest<{
      merged: boolean;
      targetContact: Contact;
      identities: ContactCommunicationIdentity[];
      summary: {
        movedConversations: number;
        movedMessages: number;
        movedOpportunities: number;
        movedTasks: number;
        movedIdentities: number;
        deduplicatedIdentities: number;
      };
    }>(`/contacts/${encodeURIComponent(targetContactId)}/merge`, {
      method: 'POST',
      body: JSON.stringify({ sourceContactId }),
    }),

  getConversationChannels: (conversationId: string) =>
    socialRequest<ConversationChannelsPayload>(`/conversations/${encodeURIComponent(conversationId)}/channels`),

  sendSocialMessage: (
    conversationId: string,
    body: {
      platform: 'facebook' | 'instagram';
      accountId?: string;
      content?: string;
      attachmentUrl?: string;
      attachmentType?: 'image' | 'video' | 'audio' | 'file';
    }
  ) =>
    socialRequest<{ message: Message; conversation: Conversation; messageSource: MessageSourceMetadata }>(
      `/conversations/${encodeURIComponent(conversationId)}/social-messages`,
      { method: 'POST', body: JSON.stringify(body) }
    ),
};
