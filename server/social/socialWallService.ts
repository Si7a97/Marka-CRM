import fs from 'node:fs';
import path from 'node:path';
import type {
  SocialCommentCapabilities,
  SocialPlatform,
  SocialWallPost,
  SocialWallPostStatus,
  UnifiedSocialComment,
} from '../../src/types.ts';
import {
  listInstagramLoginCommentsPaginated,
  listInstagramLoginMedia,
} from './instagramLoginAdapter.ts';
import {
  listFacebookPagePosts,
  listInstagramMedia,
  listMetaCommentsPaginated,
  MetaApiError,
} from './metaAdapter.ts';
import { listTikTokVideos } from './tiktokAdapter.ts';
import {
  listYouTubeChannelVideos,
  listYouTubeCommentThreads,
  YouTubeApiError,
} from './youtubeAdapter.ts';
import {
  decryptSocialToken,
  listCachedUnifiedComments,
  listContentItems,
  listPublishedPosts,
  listSocialAccounts,
  upsertUnifiedComments,
  type SocialAccountRecord,
} from './socialStore.ts';
import { getMetaConfig, META_GRAPH_BASE } from './socialConfig.ts';
import { getFile as getLegacyStorageFile } from '../storage/storageStore.ts';
import { readStorageFileBuffer } from '../storage/driveSyncWorker.ts';

function hasGrantedScope(account: SocialAccountRecord, scope: string): boolean {
  return account.permissions.some((p) => p.scope === scope && p.granted);
}

function isSafeHttpUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.startsWith('/api/v1/social/media/') ||
    trimmed.startsWith('/api/v1/storage/signed/') ||
    trimmed.startsWith('/api/v1/drive/preview/') ||
    trimmed.startsWith('/api/v1/drive/thumbnail/')
  ) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return trimmed;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function buildCommentCapabilities(
  platform: SocialPlatform,
  account: SocialAccountRecord
): SocialCommentCapabilities {
  if (platform === 'youtube') {
    const hasForceSsl =
      hasGrantedScope(account, 'https://www.googleapis.com/auth/youtube.force-ssl') ||
      (account.scope || '').includes('youtube.force-ssl');
    const missingScopeReason =
      'Requires Google OAuth scope "youtube.force-ssl". Reconnect this YouTube channel with comment management permissions.';
    return {
      list: hasForceSsl
        ? { supported: true }
        : {
            supported: true,
            reason:
              'Public comment threads can be read; held-for-review moderation and posting replies require youtube.force-ssl.',
          },
      reply: hasForceSsl
        ? { supported: true }
        : { supported: false, reason: missingScopeReason, requiredScope: 'https://www.googleapis.com/auth/youtube.force-ssl' },
      createTopLevel: hasForceSsl
        ? { supported: true }
        : { supported: false, reason: missingScopeReason, requiredScope: 'https://www.googleapis.com/auth/youtube.force-ssl' },
      moderate: hasForceSsl
        ? { supported: true }
        : { supported: false, reason: missingScopeReason, requiredScope: 'https://www.googleapis.com/auth/youtube.force-ssl' },
      like: {
        supported: false,
        reason: 'YouTube Data API v3 does not provide an endpoint to like comments.',
      },
    };
  }

  if (platform === 'facebook') {
    const canManage =
      hasGrantedScope(account, 'pages_manage_engagement') ||
      account.permissions.length === 0;
    const missingReason =
      'Requires Meta permission "pages_manage_engagement" to reply, post, or like comments.';
    return {
      list: { supported: true },
      reply: canManage
        ? { supported: true }
        : { supported: false, reason: missingReason, requiredScope: 'pages_manage_engagement' },
      createTopLevel: canManage
        ? { supported: true }
        : { supported: false, reason: missingReason, requiredScope: 'pages_manage_engagement' },
      moderate: {
        supported: false,
        reason: 'Facebook Page comment moderation queues are managed directly in Meta Business Suite.',
      },
      like: canManage
        ? { supported: true }
        : { supported: false, reason: missingReason, requiredScope: 'pages_manage_engagement' },
    };
  }

  if (platform === 'instagram') {
    const isIgLogin = account.accountType === 'instagram_login';
    const requiredScope = isIgLogin
      ? 'instagram_business_manage_comments'
      : 'instagram_manage_comments';
    const canManage =
      hasGrantedScope(account, requiredScope) ||
      account.permissions.length === 0;
    return {
      list: canManage
        ? { supported: true }
        : {
            supported: false,
            reason: `Requires Instagram permission "${requiredScope}" to read comments.`,
            requiredScope,
          },
      reply: canManage
        ? { supported: true }
        : {
            supported: false,
            reason: `Requires Instagram permission "${requiredScope}" to reply to comments.`,
            requiredScope,
          },
      createTopLevel: {
        supported: false,
        reason: 'Instagram Graph API supports replying to existing comments, not creating top-level comments on media.',
      },
      moderate: {
        supported: false,
        reason: 'Instagram held-for-review moderation queues are managed inside Instagram.',
      },
      like: {
        supported: false,
        reason: 'Instagram Graph API does not expose an endpoint to like comments.',
      },
    };
  }

  // TikTok
  return {
    list: {
      supported: false,
      reason: 'TikTok Login Kit and Display API do not expose public endpoints for reading or managing video comments.',
    },
    reply: {
      supported: false,
      reason: 'TikTok does not expose comment reply APIs for standard Login Kit / Business apps.',
    },
    createTopLevel: {
      supported: false,
      reason: 'TikTok does not expose comment creation APIs.',
    },
    moderate: {
      supported: false,
      reason: 'TikTok comment moderation is only available natively inside TikTok.',
    },
    like: {
      supported: false,
      reason: 'TikTok does not expose comment liking APIs.',
    },
  };
}

export async function likeFacebookComment(
  commentId: string,
  pageAccessToken: string,
  fetchFn: typeof fetch = fetch
): Promise<{ success: boolean }> {
  const version = getMetaConfig().graphVersion;
  const url = `${META_GRAPH_BASE}/${version}/${encodeURIComponent(commentId)}/likes`;
  const body = new URLSearchParams({ access_token: pageAccessToken });
  const resp = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const text = await resp.text();
  let json: { success?: boolean; error?: { message?: string; code?: number; error_subcode?: number; type?: string } };
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }
  if (!resp.ok || json.error) {
    throw new MetaApiError(
      json.error?.message || `Facebook comment like failed (HTTP ${resp.status}).`,
      resp.status,
      json.error?.code,
      json.error?.error_subcode
    );
  }
  return { success: Boolean(json.success ?? true) };
}

export interface SocialWallQueryParams {
  tenantId: string;
  platform?: SocialPlatform;
  accountId?: string;
  status?: SocialWallPostStatus;
  from?: string;
  to?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface SocialWallFeedResult {
  posts: SocialWallPost[];
  total: number;
  hasMore: boolean;
  accountErrors: Array<{
    accountId: string;
    accountName: string;
    platform: SocialPlatform;
    error: string;
  }>;
}

export async function fetchSocialWallFeed(
  params: SocialWallQueryParams,
  deps: {
    ensureFreshTikTokToken: (account: SocialAccountRecord) => Promise<string>;
    ensureFreshYouTubeToken: (account: SocialAccountRecord) => Promise<string>;
    fetchFn?: typeof fetch;
  }
): Promise<SocialWallFeedResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const allAccounts = listSocialAccounts(params.tenantId);
  const accountsById = new Map(allAccounts.map((a) => [a.id, a]));

  const targetAccounts = allAccounts.filter((acc) => {
    if (params.platform && acc.platform !== params.platform) return false;
    if (params.accountId && acc.id !== params.accountId) return false;
    if (acc.enabled === false) return false;
    if (acc.status !== 'connected' || !acc.accessTokenEnc) return false;
    if (acc.accountType === 'tiktok_advertiser') return false;
    return true;
  });

  const wallPosts: SocialWallPost[] = [];
  const seenKeys = new Set<string>();
  const accountErrors: SocialWallFeedResult['accountErrors'] = [];

  const registerPost = (post: SocialWallPost) => {
    const dedupeKey = `${post.platform}::${post.accountId}::${post.nativePostId}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    wallPosts.push(post);
  };

  // 1. Live posts from connected accounts (skip live API calls if caller strictly asked for scheduled/failed)
  const shouldFetchLive = !params.status || params.status === 'published' || params.status === 'processing';
  if (shouldFetchLive && targetAccounts.length > 0) {
    const perAccountLimit = Math.min(Math.max(params.limit || 20, 10), 25);
    const settled = await Promise.allSettled(
      targetAccounts.map(async (account) => {
        const capabilities = buildCommentCapabilities(account.platform, account);
        const token = decryptSocialToken(account.accessTokenEnc!);

        if (account.platform === 'facebook') {
          const fbPosts = await listFacebookPagePosts(account.providerAccountId, token, perAccountLimit, fetchFn);
          return fbPosts.map((p): SocialWallPost => ({
            id: `wall_fb_${account.id}_${p.id}`,
            tenantId: account.tenantId,
            platform: 'facebook',
            accountId: account.id,
            accountName: account.accountName,
            accountUsername: account.username,
            accountAvatarUrl: isSafeHttpUrl(account.avatarUrl),
            nativePostId: p.id,
            caption: p.caption || '',
            mediaType: p.mediaUrl ? 'image' : 'text',
            mediaUrl: isSafeHttpUrl(p.mediaUrl),
            thumbnailUrl: isSafeHttpUrl(p.mediaUrl),
            permalink: isSafeHttpUrl(p.permalink),
            status: 'published',
            publishedAt: p.createdAt || new Date().toISOString(),
            metrics: {
              ...(typeof p.likeCount === 'number' ? { likes: p.likeCount } : {}),
              ...(typeof p.commentCount === 'number' ? { comments: p.commentCount } : {}),
              ...(typeof p.shareCount === 'number' ? { shares: p.shareCount } : {}),
            },
            commentCount: p.commentCount,
            commentCapabilities: capabilities,
            source: 'live',
          }));
        }

        if (account.platform === 'instagram') {
          const igMedia =
            account.accountType === 'instagram_login'
              ? await listInstagramLoginMedia(token, perAccountLimit, fetchFn)
              : await listInstagramMedia(account.providerAccountId, token, perAccountLimit, fetchFn);
          return igMedia.map((m): SocialWallPost => {
            const isVideo = m.mediaType === 'VIDEO' || m.mediaType === 'REELS';
            return {
              id: `wall_ig_${account.id}_${m.id}`,
              tenantId: account.tenantId,
              platform: 'instagram',
              accountId: account.id,
              accountName: account.accountName,
              accountUsername: account.username,
              accountAvatarUrl: isSafeHttpUrl(account.avatarUrl),
              nativePostId: m.id,
              caption: m.caption || '',
              mediaType: isVideo ? 'video' : m.mediaType === 'CAROUSEL_ALBUM' ? 'carousel' : 'image',
              mediaUrl: isSafeHttpUrl(m.mediaUrl),
              thumbnailUrl: isSafeHttpUrl(m.mediaUrl),
              permalink: isSafeHttpUrl(m.permalink),
              status: 'published',
              publishedAt: m.createdAt || new Date().toISOString(),
              metrics: {
                ...(typeof m.likeCount === 'number' ? { likes: m.likeCount } : {}),
                ...(typeof m.commentCount === 'number' ? { comments: m.commentCount } : {}),
              },
              commentCount: m.commentCount,
              commentCapabilities: capabilities,
              source: 'live',
            };
          });
        }

        if (account.platform === 'tiktok') {
          const ttToken = await deps.ensureFreshTikTokToken(account);
          const videos = await listTikTokVideos(ttToken, perAccountLimit, fetchFn);
          return videos.map((v): SocialWallPost => ({
            id: `wall_tt_${account.id}_${v.id}`,
            tenantId: account.tenantId,
            platform: 'tiktok',
            accountId: account.id,
            accountName: account.accountName,
            accountUsername: account.username,
            accountAvatarUrl: isSafeHttpUrl(account.avatarUrl),
            nativePostId: v.id,
            caption: v.caption || '',
            mediaType: 'video',
            thumbnailUrl: isSafeHttpUrl(v.mediaUrl),
            permalink: isSafeHttpUrl(v.permalink),
            status: 'published',
            publishedAt: v.createdAt || new Date().toISOString(),
            metrics: {
              ...(typeof v.viewCount === 'number' ? { views: v.viewCount } : {}),
              ...(typeof v.likeCount === 'number' ? { likes: v.likeCount } : {}),
              ...(typeof v.commentCount === 'number' ? { comments: v.commentCount } : {}),
              ...(typeof v.shareCount === 'number' ? { shares: v.shareCount } : {}),
            },
            commentCount: v.commentCount,
            commentCapabilities: capabilities,
            source: 'live',
          }));
        }

        // YouTube
        const ytToken = await deps.ensureFreshYouTubeToken(account);
        const uploadsPlaylistId =
          account.providerIdentifiers.uploadsPlaylistId ||
          (account.providerAccountId.startsWith('UC') ? `UU${account.providerAccountId.slice(2)}` : '');
        if (!uploadsPlaylistId) {
          return [];
        }
        const ytRes = await listYouTubeChannelVideos(ytToken, uploadsPlaylistId, perAccountLimit, undefined, fetchFn);
        return ytRes.videos.map((v): SocialWallPost => {
          const status: SocialWallPostStatus =
            v.publishAt && new Date(v.publishAt).getTime() > Date.now()
              ? 'scheduled'
              : v.uploadStatus && v.uploadStatus !== 'processed' && v.uploadStatus !== 'uploaded'
                ? 'processing'
                : 'published';
          return {
            id: `wall_yt_${account.id}_${v.id}`,
            tenantId: account.tenantId,
            platform: 'youtube',
            accountId: account.id,
            accountName: account.accountName,
            accountUsername: account.username,
            accountAvatarUrl: isSafeHttpUrl(account.avatarUrl),
            nativePostId: v.id,
            title: v.title,
            caption: v.description || '',
            mediaType: 'video',
            thumbnailUrl: isSafeHttpUrl(v.thumbnailUrl),
            permalink: isSafeHttpUrl(v.permalink),
            status,
            publishedAt: v.publishAt || v.publishedAt || new Date().toISOString(),
            scheduledFor: v.publishAt,
            privacyStatus: v.privacyStatus,
            metrics: {
              ...(typeof v.viewCount === 'number' ? { views: v.viewCount } : {}),
              ...(typeof v.likeCount === 'number' ? { likes: v.likeCount } : {}),
              ...(typeof v.commentCount === 'number' ? { comments: v.commentCount } : {}),
            },
            commentCount: v.commentCount,
            commentCapabilities: capabilities,
            source: 'live',
          };
        });
      })
    );

    settled.forEach((res, idx) => {
      const account = targetAccounts[idx];
      if (res.status === 'fulfilled') {
        for (const post of res.value) {
          registerPost(post);
        }
      } else {
        accountErrors.push({
          accountId: account.id,
          accountName: account.accountName,
          platform: account.platform,
          error: res.reason instanceof Error ? res.reason.message : 'Failed to load account posts.',
        });
      }
    });
  }

  // 2. Scheduled & failed items from Content Calendar (`SocialContentItemRecord`)
  const contentItems = listContentItems(params.tenantId, {
    statuses: ['scheduled', 'failed', 'partial', 'publishing', 'published'],
    platform: params.platform,
    limit: 150,
  });
  for (const item of contentItems) {
    for (const target of item.targets) {
      if (params.platform && target.platform !== params.platform) continue;
      if (params.accountId && target.accountId !== params.accountId) continue;
      const account = accountsById.get(target.accountId);
      const nativePostId = target.externalPostId || `${item.id}_${target.accountId}`;
      const mappedStatus: SocialWallPostStatus =
        target.status === 'published'
          ? 'published'
          : target.status === 'failed'
            ? 'failed'
            : item.status === 'scheduled'
              ? 'scheduled'
              : item.status === 'publishing'
                ? 'processing'
                : 'failed';
      const firstMedia = item.media[0];
      const capabilities = account
        ? buildCommentCapabilities(target.platform, account)
        : {
            list: { supported: false, reason: 'Account is no longer connected.' },
            reply: { supported: false, reason: 'Account is no longer connected.' },
            createTopLevel: { supported: false, reason: 'Account is no longer connected.' },
            moderate: { supported: false, reason: 'Account is no longer connected.' },
            like: { supported: false, reason: 'Account is no longer connected.' },
          };
      registerPost({
        id: `wall_cnt_${item.id}_${target.accountId}`,
        tenantId: item.tenantId,
        platform: target.platform,
        accountId: target.accountId,
        accountName: account?.accountName || target.accountName,
        accountUsername: account?.username,
        accountAvatarUrl: isSafeHttpUrl(account?.avatarUrl),
        nativePostId,
        title: target.youtubeTitle || item.youtubeTitle,
        caption: (target.captionOverride ?? target.youtubeDescription ?? item.caption ?? '').trim(),
        mediaType:
          firstMedia?.type === 'video'
            ? 'video'
            : item.media.length > 1
              ? 'carousel'
              : firstMedia?.type === 'image'
                ? 'image'
                : item.link
                  ? 'link'
                  : 'text',
        mediaUrl: isSafeHttpUrl(firstMedia?.previewUrl || firstMedia?.url),
        thumbnailUrl: isSafeHttpUrl(
          target.youtubeThumbnailUrl || item.youtubeThumbnailUrl || firstMedia?.previewUrl || firstMedia?.url
        ),
        permalink: isSafeHttpUrl(target.permalink),
        status: mappedStatus,
        publishedAt: target.publishedAt || item.scheduledFor || item.updatedAt || item.createdAt,
        scheduledFor: item.scheduledFor,
        error: target.error,
        privacyStatus: target.youtubePrivacyStatus || item.youtubePrivacyStatus,
        metrics: {},
        commentCapabilities: target.externalPostId
          ? capabilities
          : {
              list: { supported: false, reason: 'Comments become available once the post is published.' },
              reply: { supported: false, reason: 'Comments become available once the post is published.' },
              createTopLevel: { supported: false, reason: 'Comments become available once the post is published.' },
              moderate: { supported: false, reason: 'Comments become available once the post is published.' },
              like: { supported: false, reason: 'Comments become available once the post is published.' },
            },
        source: 'crm_record',
      });
    }
  }

  // 3. Direct published / failed history (`listPublishedPosts`) not already covered by live or content items
  const history = listPublishedPosts(params.tenantId, 120);
  for (const h of history) {
    if (params.platform && h.platform !== params.platform) continue;
    if (params.accountId && h.accountId !== params.accountId) continue;
    const account = accountsById.get(h.accountId);
    const nativePostId = h.externalPostId || h.id;
    const capabilities = account
      ? buildCommentCapabilities(h.platform, account)
      : {
          list: { supported: false, reason: 'Account is disconnected.' },
          reply: { supported: false, reason: 'Account is disconnected.' },
          createTopLevel: { supported: false, reason: 'Account is disconnected.' },
          moderate: { supported: false, reason: 'Account is disconnected.' },
          like: { supported: false, reason: 'Account is disconnected.' },
        };
    registerPost({
      id: `wall_hist_${h.id}`,
      tenantId: h.tenantId,
      platform: h.platform,
      accountId: h.accountId,
      accountName: account?.accountName || h.accountName,
      accountUsername: account?.username,
      accountAvatarUrl: isSafeHttpUrl(account?.avatarUrl),
      nativePostId,
      caption: h.caption || '',
      mediaType: h.mediaType,
      mediaUrl: isSafeHttpUrl(h.mediaUrl),
      thumbnailUrl: isSafeHttpUrl(h.mediaUrl),
      permalink: isSafeHttpUrl(h.permalink),
      status: h.status === 'failed' ? 'failed' : 'published',
      publishedAt: h.createdAt,
      error: h.error,
      metrics: {},
      commentCapabilities: h.externalPostId
        ? capabilities
        : {
            list: { supported: false, reason: 'Post failed before receiving a native platform ID.' },
            reply: { supported: false, reason: 'Post failed before receiving a native platform ID.' },
            createTopLevel: { supported: false, reason: 'Post failed before receiving a native platform ID.' },
            moderate: { supported: false, reason: 'Post failed before receiving a native platform ID.' },
            like: { supported: false, reason: 'Post failed before receiving a native platform ID.' },
          },
      source: 'crm_record',
    });
  }

  // Apply filters (status, date range, search query)
  const fromMs = params.from ? new Date(params.from).getTime() : NaN;
  const toMs = params.to ? new Date(params.to).getTime() : NaN;
  const qNorm = (params.q || '').trim().toLowerCase();

  const filtered = wallPosts
    .filter((post) => {
      if (params.platform && post.platform !== params.platform) return false;
      if (params.accountId && post.accountId !== params.accountId) return false;
      if (params.status && post.status !== params.status) return false;
      const postTs = new Date(post.publishedAt).getTime();
      if (Number.isFinite(fromMs) && Number.isFinite(postTs) && postTs < fromMs) return false;
      if (Number.isFinite(toMs) && Number.isFinite(postTs) && postTs > toMs) return false;
      if (qNorm) {
        const hay = `${post.title || ''} ${post.caption || ''} ${post.accountName || ''} ${post.accountUsername || ''}`.toLowerCase();
        if (!hay.includes(qNorm)) return false;
      }
      return true;
    })
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());

  const offset = Math.max(0, Number(params.offset) || 0);
  const limit = Math.min(Math.max(Number(params.limit) || 20, 1), 60);
  const page = filtered.slice(offset, offset + limit);

  return {
    posts: page,
    total: filtered.length,
    hasMore: offset + page.length < filtered.length,
    accountErrors,
  };
}

export async function fetchUnifiedCommentsForPost(
  params: {
    account: SocialAccountRecord;
    postId: string;
    pageToken?: string;
    limit?: number;
    moderationStatus?: 'published' | 'heldForReview';
  },
  deps: {
    ensureFreshYouTubeToken: (account: SocialAccountRecord) => Promise<string>;
    fetchFn?: typeof fetch;
  }
): Promise<{
  comments: UnifiedSocialComment[];
  nextPageToken?: string;
  capabilities: SocialCommentCapabilities;
  moderationView: 'published' | 'heldForReview';
}> {
  const { account, postId, pageToken } = params;
  const limit = Math.min(Math.max(params.limit || 20, 1), 50);
  const moderationView = params.moderationStatus === 'heldForReview' ? 'heldForReview' : 'published';
  const capabilities = buildCommentCapabilities(account.platform, account);
  const fetchFn = deps.fetchFn ?? fetch;

  if (account.platform === 'tiktok') {
    return {
      comments: [],
      capabilities,
      moderationView: 'published',
    };
  }

  if (!account.accessTokenEnc || account.status === 'disconnected') {
    throw new Error('Connected account token is missing or disconnected.');
  }

  const nowIso = new Date().toISOString();

  if (account.platform === 'youtube') {
    const token = await deps.ensureFreshYouTubeToken(account);
    const result = await listYouTubeCommentThreads(
      token,
      postId,
      {
        maxResults: limit,
        pageToken,
        moderationStatus: moderationView === 'heldForReview' ? 'heldForReview' : undefined,
      },
      fetchFn
    );

    const normalized: UnifiedSocialComment[] = result.comments.map((top) => {
      const isBizTop = Boolean(top.authorChannelId && top.authorChannelId === account.providerAccountId);
      const replyList: UnifiedSocialComment[] = (top.replies || []).map((r) => {
        const isBizReply = Boolean(r.authorChannelId && r.authorChannelId === account.providerAccountId);
        return {
          id: `cmt_yt_${account.id}_${r.id}`,
          tenantId: account.tenantId,
          platform: 'youtube',
          accountId: account.id,
          nativePostId: postId,
          nativeCommentId: r.id,
          parentCommentId: top.id,
          author: {
            id: r.authorChannelId,
            name: r.authorDisplayName,
            avatarUrl: isSafeHttpUrl(r.authorProfileImageUrl),
            profileUrl: isSafeHttpUrl(r.authorChannelUrl),
            isBusinessAccount: isBizReply,
          },
          text: r.text,
          timestamp: r.publishedAt,
          updatedAt: r.updatedAt,
          likeCount: r.likeCount,
          isBusinessAccount: isBizReply,
          moderationStatus: r.moderationStatus || moderationView,
          replyCapability: { supported: false, reason: 'Reply to the parent YouTube thread to add another reply.' },
          actions: {
            canReply: false,
            canLike: false,
            likeUnsupportedReason: capabilities.like.reason,
            canModerate: capabilities.moderate.supported,
          },
          syncedAt: nowIso,
        };
      });

      return {
        id: `cmt_yt_${account.id}_${top.id}`,
        tenantId: account.tenantId,
        platform: 'youtube',
        accountId: account.id,
        nativePostId: postId,
        nativeCommentId: top.id,
        author: {
          id: top.authorChannelId,
          name: top.authorDisplayName,
          avatarUrl: isSafeHttpUrl(top.authorProfileImageUrl),
          profileUrl: isSafeHttpUrl(top.authorChannelUrl),
          isBusinessAccount: isBizTop,
        },
        text: top.text,
        timestamp: top.publishedAt,
        updatedAt: top.updatedAt,
        likeCount: top.likeCount,
        replyCount: top.totalReplyCount,
        isBusinessAccount: isBizTop,
        moderationStatus: top.moderationStatus || moderationView,
        replies: replyList,
        replyCapability: top.canReply
          ? capabilities.reply
          : { supported: false, reason: 'Replies are disabled on this YouTube comment thread.' },
        actions: {
          canReply: Boolean(top.canReply && capabilities.reply.supported),
          canLike: false,
          likeUnsupportedReason: capabilities.like.reason,
          canModerate: capabilities.moderate.supported,
        },
        syncedAt: nowIso,
      };
    });

    if (normalized.length > 0) {
      upsertUnifiedComments(normalized);
    }

    return {
      comments: normalized,
      nextPageToken: result.nextPageToken,
      capabilities,
      moderationView,
    };
  }

  const token = decryptSocialToken(account.accessTokenEnc);

  if (account.platform === 'instagram' && account.accountType === 'instagram_login') {
    const result = await listInstagramLoginCommentsPaginated(postId, token, { limit, after: pageToken }, fetchFn);
    const normalized: UnifiedSocialComment[] = result.comments.map((c) => {
      const isBiz = Boolean(
        account.username && c.authorName && c.authorName.toLowerCase() === account.username.toLowerCase()
      );
      const replies: UnifiedSocialComment[] = (c.replies || []).map((r) => {
        const isBizReply = Boolean(
          account.username && r.authorName && r.authorName.toLowerCase() === account.username.toLowerCase()
        );
        return {
          id: `cmt_ig_${account.id}_${r.id}`,
          tenantId: account.tenantId,
          platform: 'instagram',
          accountId: account.id,
          nativePostId: postId,
          nativeCommentId: r.id,
          parentCommentId: c.id,
          author: {
            id: r.authorId,
            name: r.authorName || 'Instagram User',
            username: r.authorName,
            isBusinessAccount: isBizReply,
          },
          text: r.text,
          timestamp: r.createdAt || nowIso,
          likeCount: r.likeCount,
          isBusinessAccount: isBizReply,
          moderationStatus: r.isHidden ? 'hidden' : 'published',
          replyCapability: capabilities.reply,
          actions: {
            canReply: capabilities.reply.supported,
            canLike: false,
            likeUnsupportedReason: capabilities.like.reason,
            canModerate: false,
          },
          syncedAt: nowIso,
        };
      });
      return {
        id: `cmt_ig_${account.id}_${c.id}`,
        tenantId: account.tenantId,
        platform: 'instagram',
        accountId: account.id,
        nativePostId: postId,
        nativeCommentId: c.id,
        author: {
          id: c.authorId,
          name: c.authorName || 'Instagram User',
          username: c.authorName,
          isBusinessAccount: isBiz,
        },
        text: c.text,
        timestamp: c.createdAt || nowIso,
        likeCount: c.likeCount,
        replyCount: replies.length,
        isBusinessAccount: isBiz,
        moderationStatus: c.isHidden ? 'hidden' : 'published',
        replies,
        replyCapability: capabilities.reply,
        actions: {
          canReply: capabilities.reply.supported,
          canLike: false,
          likeUnsupportedReason: capabilities.like.reason,
          canModerate: false,
        },
        syncedAt: nowIso,
      };
    });
    if (normalized.length > 0) upsertUnifiedComments(normalized);
    return {
      comments: normalized,
      nextPageToken: result.nextCursor,
      capabilities,
      moderationView: 'published',
    };
  }

  // Facebook Page or Legacy Instagram Graph API
  const result = await listMetaCommentsPaginated(
    postId,
    token,
    account.platform,
    { limit, after: pageToken },
    fetchFn
  );
  const normalized: UnifiedSocialComment[] = result.comments.map((c) => {
    const isBiz = Boolean(
      (c.authorId && c.authorId === account.providerAccountId) ||
        (account.username && c.authorName && c.authorName.toLowerCase() === account.username.toLowerCase())
    );
    const replies: UnifiedSocialComment[] = (c.replies || []).map((r) => {
      const isBizReply = Boolean(
        (r.authorId && r.authorId === account.providerAccountId) ||
          (account.username && r.authorName && r.authorName.toLowerCase() === account.username.toLowerCase())
      );
      return {
        id: `cmt_${account.platform}_${account.id}_${r.id}`,
        tenantId: account.tenantId,
        platform: account.platform,
        accountId: account.id,
        nativePostId: postId,
        nativeCommentId: r.id,
        parentCommentId: c.id,
        author: {
          id: r.authorId,
          name: r.authorName || (account.platform === 'instagram' ? 'Instagram User' : 'Facebook User'),
          ...(account.platform === 'instagram' ? { username: r.authorName } : {}),
          isBusinessAccount: isBizReply,
        },
        text: r.text,
        timestamp: r.createdAt || nowIso,
        likeCount: r.likeCount,
        isBusinessAccount: isBizReply,
        moderationStatus: r.isHidden ? 'hidden' : 'published',
        replyCapability: capabilities.reply,
        actions: {
          canReply: capabilities.reply.supported,
          canLike: capabilities.like.supported,
          ...(capabilities.like.reason ? { likeUnsupportedReason: capabilities.like.reason } : {}),
          canModerate: false,
        },
        syncedAt: nowIso,
      };
    });

    return {
      id: `cmt_${account.platform}_${account.id}_${c.id}`,
      tenantId: account.tenantId,
      platform: account.platform,
      accountId: account.id,
      nativePostId: postId,
      nativeCommentId: c.id,
      author: {
        id: c.authorId,
        name: c.authorName || (account.platform === 'instagram' ? 'Instagram User' : 'Facebook User'),
        ...(account.platform === 'instagram' ? { username: c.authorName } : {}),
        isBusinessAccount: isBiz,
      },
      text: c.text,
      timestamp: c.createdAt || nowIso,
      likeCount: c.likeCount,
      replyCount: replies.length,
      isBusinessAccount: isBiz,
      moderationStatus: c.isHidden ? 'hidden' : 'published',
      replies,
      replyCapability: capabilities.reply,
      actions: {
        canReply: capabilities.reply.supported,
        canLike: capabilities.like.supported,
        ...(capabilities.like.reason ? { likeUnsupportedReason: capabilities.like.reason } : {}),
        canModerate: false,
      },
      syncedAt: nowIso,
    };
  });

  if (normalized.length > 0) upsertUnifiedComments(normalized);

  return {
    comments: normalized,
    nextPageToken: result.nextCursor,
    capabilities,
    moderationView: 'published',
  };
}

export function getCachedCommentsForPost(
  tenantId: string,
  accountId: string,
  postId: string
): UnifiedSocialComment[] {
  return listCachedUnifiedComments(tenantId, accountId, postId);
}

/**
 * Safely reads media bytes either from tenant-scoped local social media storage or from a validated public HTTPS URL.
 */
export async function resolveMediaBytesForUpload(params: {
  tenantId: string;
  mediaBaseDir: string;
  storageKey?: string;
  url?: string;
  dataBase64?: string;
  mimeType?: string;
  maxBytes: number;
  isValidPublicUrl: (u: string) => boolean;
  fetchFn?: typeof fetch;
}): Promise<{ buffer: Buffer; mimeType: string }> {
  const fetchFn = params.fetchFn ?? fetch;

  if (params.dataBase64 && params.dataBase64.trim()) {
    const dataUrlMatch = /^data:([^;]+);base64,/i.exec(params.dataBase64.trim());
    const detectedMime = dataUrlMatch?.[1]?.toLowerCase();
    const stripped = params.dataBase64.replace(/^data:[^;]+;base64,/i, '').trim();
    const buffer = Buffer.from(stripped, 'base64');
    if (buffer.length === 0) throw new Error('Uploaded file payload is empty.');
    if (buffer.length > params.maxBytes) {
      throw new Error(`File exceeds maximum upload limit (${Math.round(params.maxBytes / (1024 * 1024))} MB).`);
    }
    return { buffer, mimeType: (params.mimeType || detectedMime || 'video/mp4').split(';')[0].trim().toLowerCase() };
  }

  // Resolve local social media storage path (either explicit storageKey or /api/v1/social/media/:tenantId/:storageKey URL)
  let localKey = params.storageKey?.trim();
  if (!localKey && params.url) {
    const match = /\/api\/v1\/social\/media\/([^/?#]+)\/([^/?#]+)/.exec(params.url);
    if (match) {
      const urlTenant = decodeURIComponent(match[1]);
      if (urlTenant !== params.tenantId) {
        throw new Error('Forbidden: media asset belongs to another workspace.');
      }
      localKey = decodeURIComponent(match[2]);
    }
  }

  if (localKey) {
    if (!/^[a-zA-Z0-9_-]+\.[a-z0-9]{1,8}$/i.test(localKey)) {
      throw new Error('Invalid local media storageKey.');
    }
    const tenantDir = path.resolve(params.mediaBaseDir, params.tenantId);
    const resolved = path.resolve(tenantDir, path.basename(localKey));
    if (!resolved.startsWith(tenantDir + path.sep)) {
      throw new Error('Forbidden: invalid media path.');
    }
    if (!fs.existsSync(resolved)) {
      throw new Error('Uploaded media file was not found on server storage.');
    }
    const stat = fs.statSync(resolved);
    if (stat.size > params.maxBytes) {
      throw new Error(`File exceeds maximum upload limit (${Math.round(params.maxBytes / (1024 * 1024))} MB).`);
    }
    const buffer = fs.readFileSync(resolved);
    const ext = path.extname(localKey).replace(/^\./, '').toLowerCase();
    const extMimeMap: Record<string, string> = {
      mp4: 'video/mp4',
      mov: 'video/quicktime',
      webm: 'video/webm',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
    };
    return { buffer, mimeType: params.mimeType || extMimeMap[ext] || 'video/mp4' };
  }

  // Backward-compatible legacy MARKA storage file resolution (/api/v1/storage/signed/:fileId)
  if (params.url && params.url.includes('/api/v1/storage/signed/')) {
    const legacyMatch = /\/api\/v1\/storage\/signed\/([^/?#]+)/.exec(params.url);
    if (legacyMatch) {
      const fileId = decodeURIComponent(legacyMatch[1]);
      const rec = getLegacyStorageFile(params.tenantId, fileId);
      if (!rec) {
        throw new Error('Legacy storage file was not found in this workspace.');
      }
      if (rec.sizeBytes > params.maxBytes) {
        throw new Error(`File exceeds maximum upload limit (${Math.round(params.maxBytes / (1024 * 1024))} MB).`);
      }
      const buffer = await readStorageFileBuffer(rec);
      if (!buffer || buffer.length === 0) {
        throw new Error('Legacy storage file binary is unavailable.');
      }
      return { buffer, mimeType: params.mimeType || rec.mimeType || 'video/mp4' };
    }
  }

  if (params.url) {
    if (!params.isValidPublicUrl(params.url)) {
      throw new Error('Media URL must be a valid public HTTP/HTTPS URL.');
    }
    const resp = await fetchFn(params.url);
    if (!resp.ok) {
      throw new Error(`Unable to fetch media from URL (HTTP ${resp.status}).`);
    }
    const arrBuf = await resp.arrayBuffer();
    const buffer = Buffer.from(arrBuf);
    if (buffer.length === 0) throw new Error('Fetched media file is empty.');
    if (buffer.length > params.maxBytes) {
      throw new Error(`Fetched media exceeds maximum upload limit (${Math.round(params.maxBytes / (1024 * 1024))} MB).`);
    }
    const contentType = (resp.headers.get('content-type') || params.mimeType || 'video/mp4')
      .split(';')[0]
      .trim()
      .toLowerCase();
    return { buffer, mimeType: contentType };
  }

  throw new Error('Provide a video file (base64, uploaded storageKey, or public HTTPS video URL).');
}

export function isYouTubeError(err: unknown): err is YouTubeApiError {
  return err instanceof YouTubeApiError;
}
