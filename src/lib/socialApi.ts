import { getAuthToken } from './api.ts';
import type {
  CommunicationPlatform,
  Contact,
  ContactCommunicationIdentity,
  Conversation,
  Message,
  MessageSourceMetadata,
  SocialAccountPublic,
  SocialContentItemRecord,
  SocialContentStatus,
  SocialMediaAttachment,
  SocialOverviewPayload,
  SocialPlatform,
  SocialPlatformScopeInfo,
  SocialPlatformCapabilities,
  SocialPublishedPostRecord,
  SocialSyncLogRecord,
  SocialWebhookEventRecord,
} from '../types.ts';

export type SocialOAuthFlow =
  | SocialPlatform
  | 'instagram_login'
  | 'tiktok_advertiser'
  | 'tiktok_account_holder';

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
  instagramLoginConfigured?: boolean;
  instagramLoginMissingConfig?: string[];
  instagramLoginRedirectUri?: string;
  instagramLoginCallbackPath?: string;
  instagramLoginScopes?: SocialPlatformScopeInfo[];
  instagramLoginCapabilities?: SocialPlatformCapabilities;
  instagramLoginWebhookConfigured?: boolean;
  tiktokBusinessConfigured?: boolean;
  tiktokBusinessMissingConfig?: string[];
  tiktokAdvertiserCallbackPath?: string;
  tiktokAdvertiserRedirectUri?: string;
  tiktokAccountHolderCallbackPath?: string;
  tiktokAccountHolderRedirectUri?: string;
  tiktokAdvertiserScopes?: SocialPlatformScopeInfo[];
  tiktokAccountHolderScopes?: SocialPlatformScopeInfo[];
}

export interface SocialOAuthCandidate {
  candidateId: string;
  providerAccountId: string;
  accountName: string;
  username?: string;
  accountType: string;
  avatarUrl?: string;
  alreadyConnected: boolean;
  existingEnabled?: boolean;
  linkedPageName?: string;
}

export interface SocialOAuthSelectionPayload {
  selectionId: string;
  platform: SocialPlatform;
  flow: SocialOAuthFlow;
  candidates: SocialOAuthCandidate[];
}

export interface MultiPublishResultItem {
  accountId: string;
  accountName: string;
  platform: SocialPlatform;
  accountType: string;
  ok: boolean;
  id?: string;
  permalink?: string;
  error?: string;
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

  startOAuth: (platform: SocialOAuthFlow, minimal = false) =>
    socialRequest<{ platform: SocialPlatform; flow?: SocialOAuthFlow; url: string; redirectUri: string }>(
      `/social/oauth/start/${platform}${minimal ? '?minimal=true' : ''}`,
      { method: 'POST' }
    ),

  getOAuthSelection: (selectionId: string) =>
    socialRequest<SocialOAuthSelectionPayload>(`/social/oauth/selection/${encodeURIComponent(selectionId)}`),

  confirmOAuthSelection: (selectionId: string, selectedIds: string[]) =>
    socialRequest<{ connectedCount: number; accounts: SocialAccountPublic[] }>(
      `/social/oauth/selection/${encodeURIComponent(selectionId)}/confirm`,
      { method: 'POST', body: JSON.stringify({ selectedIds }) }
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

  syncInbox: (opts?: { quick?: boolean }) =>
    socialRequest<{
      ok: boolean;
      accountsSynced: number;
      conversationsSynced: number;
      messagesSynced: number;
      errors: Array<{ accountId: string; accountName: string; platform: string; error: string }>;
    }>('/social/sync-inbox', {
      method: 'POST',
      body: JSON.stringify({ quick: Boolean(opts?.quick) }),
    }),

  toggleAccount: (id: string, enabled: boolean) =>
    socialRequest<{ account: SocialAccountPublic }>(`/social/accounts/${encodeURIComponent(id)}/toggle`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),

  disconnectAccount: (id: string) =>
    socialRequest<{ account: SocialAccountPublic | null; disconnected: boolean }>(
      `/social/accounts/${encodeURIComponent(id)}/disconnect`,
      { method: 'POST' }
    ),

  removeAccount: (id: string) =>
    socialRequest<{ deleted: boolean; id: string }>(`/social/accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  subscribeAccountWebhooks: (id: string) =>
    socialRequest<{ account: SocialAccountPublic; subscribed: boolean }>(
      `/social/accounts/${encodeURIComponent(id)}/webhook-subscribe`,
      { method: 'POST' }
    ),

  uploadMedia: (body: { fileName: string; mimeType: string; dataBase64: string }) =>
    socialRequest<{ attachment: SocialMediaAttachment }>('/social/media/upload', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getPosts: (id: string, limit = 12) =>
    socialRequest<{ platform: SocialPlatform; posts: SocialPostItem[] }>(
      `/social/accounts/${encodeURIComponent(id)}/posts?limit=${limit}`
    ),

  updatePost: (accountId: string, postId: string, message: string) =>
    socialRequest<{ updated: boolean; id: string; message: string }>(
      `/social/accounts/${encodeURIComponent(accountId)}/posts/${encodeURIComponent(postId)}`,
      { method: 'PATCH', body: JSON.stringify({ message }) }
    ),

  deletePost: (accountId: string, postId: string) =>
    socialRequest<{ deleted: boolean; id: string }>(
      `/social/accounts/${encodeURIComponent(accountId)}/posts/${encodeURIComponent(postId)}`,
      { method: 'DELETE' }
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
    socialRequest<{ published: boolean; platform: SocialPlatform; id: string; permalink?: string }>(
      `/social/accounts/${encodeURIComponent(id)}/publish`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  publishMulti: (body: {
    accountIds: string[];
    message?: string;
    caption?: string;
    imageUrl?: string;
    videoUrl?: string;
    link?: string;
    mode?: 'direct' | 'draft';
    privacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
  }) =>
    socialRequest<{ results: MultiPublishResultItem[]; okCount: number; failCount: number }>(
      '/social/publish-multi',
      { method: 'POST', body: JSON.stringify(body) }
    ),

  getPublishedPosts: (limit = 100) =>
    socialRequest<{ posts: SocialPublishedPostRecord[] }>(`/social/published-posts?limit=${limit}`),

  listContent: (params?: { status?: SocialContentStatus | SocialContentStatus[]; platform?: SocialPlatform; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.status) {
      qs.set('status', Array.isArray(params.status) ? params.status.join(',') : params.status);
    }
    if (params?.platform) qs.set('platform', params.platform);
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return socialRequest<{ items: SocialContentItemRecord[] }>(`/social/content${q ? `?${q}` : ''}`);
  },

  createContent: (body: {
    action: 'draft' | 'schedule' | 'publish_now';
    caption?: string;
    link?: string;
    media?: SocialMediaAttachment[];
    targets: Array<{
      accountId: string;
      captionOverride?: string;
      linkOverride?: string;
      tiktokMode?: 'direct' | 'draft';
      tiktokPrivacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
    }>;
    scheduledFor?: string;
    timezone?: string;
    tiktokMode?: 'direct' | 'draft';
    tiktokPrivacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
  }) =>
    socialRequest<{ item: SocialContentItemRecord }>('/social/content', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateContent: (
    id: string,
    body: {
      caption?: string;
      link?: string | null;
      media?: SocialMediaAttachment[];
      targets?: Array<{
        accountId: string;
        captionOverride?: string;
        linkOverride?: string;
        tiktokMode?: 'direct' | 'draft';
        tiktokPrivacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
      }>;
      status?: 'draft' | 'scheduled';
      scheduledFor?: string | null;
      timezone?: string;
      tiktokMode?: 'direct' | 'draft';
      tiktokPrivacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
    }
  ) =>
    socialRequest<{ item: SocialContentItemRecord }>(`/social/content/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteContent: (id: string) =>
    socialRequest<{ deleted: boolean; id: string }>(`/social/content/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  duplicateContent: (id: string) =>
    socialRequest<{ item: SocialContentItemRecord }>(`/social/content/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
    }),

  publishContentNow: (id: string) =>
    socialRequest<{ item: SocialContentItemRecord }>(`/social/content/${encodeURIComponent(id)}/publish-now`, {
      method: 'POST',
    }),

  retryContentFailed: (id: string) =>
    socialRequest<{ item: SocialContentItemRecord }>(`/social/content/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
    }),

  getInsights: (id: string) =>
    socialRequest<{ platform: SocialPlatform; metrics: SocialInsightItem[]; note?: string }>(
      `/social/accounts/${encodeURIComponent(id)}/insights`
    ),

  getTikTokCreatorInfo: (id: string) =>
    socialRequest<{
      creatorInfo: {
        creatorAvatarUrl?: string;
        creatorUsername?: string;
        creatorNickname?: string;
        privacyLevelOptions: Array<'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'FOLLOWER_OF_CREATOR' | 'SELF_ONLY'>;
        commentDisabled?: boolean;
        duetDisabled?: boolean;
        stitchDisabled?: boolean;
        maxVideoPostDurationSec?: number;
      };
    }>(`/social/accounts/${encodeURIComponent(id)}/tiktok/creator-info`),

  getTikTokPublishStatus: (id: string, publishId: string) =>
    socialRequest<{
      publishId: string;
      status: string;
      failReason?: string;
      publiclyAvailablePostIds: string[];
      uploadedBytes?: number;
    }>(`/social/accounts/${encodeURIComponent(id)}/tiktok/publish-status?publishId=${encodeURIComponent(publishId)}`),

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
