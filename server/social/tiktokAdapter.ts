import crypto from 'node:crypto';
import { TIKTOK_API_BASE } from './socialConfig.ts';

/**
 * Official TikTok API v2 adapter (Login Kit + Display API + Content Posting API).
 *
 * Documentation references:
 * - Login Kit Web:         https://developers.tiktok.com/doc/login-kit-web
 * - Display API User Info: https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info
 * - Video List API:        https://developers.tiktok.com/doc/tiktok-api-v2-video-list
 * - Content Posting API:   https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
 *
 * TikTok does NOT expose direct messaging (inbox) or comment reply management via
 * Login Kit / Display API. Those capabilities are explicitly declined — never simulated.
 */

export class TikTokApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'TikTokApiError';
    this.status = status;
    this.code = code;
  }
}

export interface TikTokUserProfile {
  openId: string;
  unionId?: string;
  displayName: string;
  username?: string;
  avatarUrl?: string;
  followerCount?: number;
  followingCount?: number;
  likesCount?: number;
  videoCount?: number;
}

export interface TikTokVideoSummary {
  id: string;
  caption?: string;
  mediaUrl?: string;
  permalink?: string;
  mediaType: 'VIDEO';
  createdAt?: string;
  likeCount?: number;
  commentCount?: number;
  viewCount?: number;
  shareCount?: number;
}

async function tiktokFetchJson<T>(
  url: string,
  init: RequestInit,
  fetchFn: typeof fetch = fetch
): Promise<T> {
  const res = await fetchFn(url, init);
  const json = (await res.json().catch(() => ({}))) as {
    data?: T;
    error?: { code?: string; message?: string };
  };
  if (!res.ok || (json.error?.code && json.error.code !== 'ok')) {
    throw new TikTokApiError(
      json.error?.message || `TikTok API error (HTTP ${res.status})`,
      res.status,
      json.error?.code
    );
  }
  return (json.data ?? (json as unknown as T));
}

export async function getTikTokUserInfo(
  accessToken: string,
  fetchFn: typeof fetch = fetch
): Promise<TikTokUserProfile> {
  const fields =
    'open_id,union_id,avatar_url,display_name,username,follower_count,following_count,likes_count,video_count';
  const data = await tiktokFetchJson<{
    user?: {
      open_id?: string;
      union_id?: string;
      avatar_url?: string;
      display_name?: string;
      username?: string;
      follower_count?: number;
      following_count?: number;
      likes_count?: number;
      video_count?: number;
    };
  }>(
    `${TIKTOK_API_BASE}/v2/user/info/?fields=${encodeURIComponent(fields)}`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    },
    fetchFn
  );

  const u = data.user || {};
  if (!u.open_id) {
    throw new TikTokApiError('TikTok user profile did not return an open_id.', 502);
  }
  return {
    openId: u.open_id,
    unionId: u.union_id,
    displayName: u.display_name || u.username || `TikTok ${u.open_id.slice(0, 8)}`,
    username: u.username,
    avatarUrl: u.avatar_url,
    followerCount: u.follower_count,
    followingCount: u.following_count,
    likesCount: u.likes_count,
    videoCount: u.video_count,
  };
}

export async function listTikTokVideos(
  accessToken: string,
  maxCount = 15,
  fetchFn: typeof fetch = fetch
): Promise<TikTokVideoSummary[]> {
  const fields = 'id,title,video_description,cover_image_url,share_url,create_time,like_count,comment_count,view_count,share_count';
  const data = await tiktokFetchJson<{
    videos?: Array<{
      id: string;
      title?: string;
      video_description?: string;
      cover_image_url?: string;
      share_url?: string;
      create_time?: number;
      like_count?: number;
      comment_count?: number;
      view_count?: number;
      share_count?: number;
    }>;
  }>(
    `${TIKTOK_API_BASE}/v2/video/list/?fields=${encodeURIComponent(fields)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ max_count: Math.min(Math.max(maxCount, 1), 20) }),
    },
    fetchFn
  );

  return (data.videos || []).map((v) => ({
    id: v.id,
    caption: v.title || v.video_description,
    mediaUrl: v.cover_image_url,
    permalink: v.share_url,
    mediaType: 'VIDEO',
    createdAt: v.create_time ? new Date(v.create_time * 1000).toISOString() : undefined,
    likeCount: v.like_count,
    commentCount: v.comment_count,
    viewCount: v.view_count,
    shareCount: v.share_count,
  }));
}

/**
 * Initiates a video publish from a verified HTTPS URL using TikTok Content Posting API v2.
 * Requires the `video.publish` (direct post) or `video.upload` (inbox draft) scope and app audit.
 */
export async function initTikTokVideoPublish(
  accessToken: string,
  input: { videoUrl: string; title?: string; privacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY'; mode?: 'direct' | 'draft' },
  fetchFn: typeof fetch = fetch
): Promise<{ publishId: string }> {
  const endpoint =
    input.mode === 'draft'
      ? `${TIKTOK_API_BASE}/v2/post/publish/inbox/video/init/`
      : `${TIKTOK_API_BASE}/v2/post/publish/video/init/`;

  const body =
    input.mode === 'draft'
      ? { source_info: { source: 'PULL_FROM_URL', video_url: input.videoUrl } }
      : {
          post_info: {
            title: (input.title || '').slice(0, 150),
            privacy_level: input.privacyLevel || 'SELF_ONLY',
          },
          source_info: {
            source: 'PULL_FROM_URL',
            video_url: input.videoUrl,
          },
        };

  const data = await tiktokFetchJson<{ publish_id?: string }>(
    endpoint,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify(body),
    },
    fetchFn
  );

  if (!data.publish_id) {
    throw new TikTokApiError('TikTok did not return a publish_id.', 502);
  }
  return { publishId: data.publish_id };
}

/**
 * Constant-time HMAC-SHA256 verification of TikTok's TikTok-Signature header (`t=<ts>,s=<hex>`).
 */
export function verifyTikTokWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  clientSecret: string | undefined,
  maxAgeSeconds = 300
): boolean {
  if (!signatureHeader || !clientSecret) return false;
  const parts: Record<string, string> = {};
  for (const seg of signatureHeader.split(',')) {
    const eq = seg.indexOf('=');
    if (eq === -1) continue;
    parts[seg.slice(0, eq).trim()] = seg.slice(eq + 1).trim();
  }
  const timestamp = parts['t'];
  const signature = parts['s'];
  if (!timestamp || !signature || !/^\d+$/.test(timestamp) || !/^[0-9a-fA-F]{64}$/.test(signature)) {
    return false;
  }
  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (age > maxAgeSeconds) return false;

  const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const signedPayload = `${timestamp}.${bodyStr}`;
  const expectedBuf = crypto.createHmac('sha256', clientSecret).update(signedPayload, 'utf8').digest();
  const providedBuf = Buffer.from(signature, 'hex');
  return expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);
}
