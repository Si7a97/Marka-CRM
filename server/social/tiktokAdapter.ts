import crypto from 'node:crypto';
import { TIKTOK_API_BASE, TIKTOK_BUSINESS_API_BASE } from './socialConfig.ts';

/**
 * Official TikTok API v2 adapter (Login Kit + Display API + Content Posting API).
 *
 * Documentation references:
 * - Login Kit Web:         https://developers.tiktok.com/doc/login-kit-web
 * - Display API User Info: https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info
 * - Video List API:        https://developers.tiktok.com/doc/tiktok-api-v2-video-list
 * - Content Posting API:
 *   - Creator Info:        https://developers.tiktok.com/doc/content-posting-api-reference-query-creator-info
 *   - Video Direct Post:   https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
 *   - Photo Post:          https://developers.tiktok.com/doc/content-posting-api-reference-photo-post
 *   - Status Fetch:        https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status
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

export type TikTokPrivacyLevel =
  | 'PUBLIC_TO_EVERYONE'
  | 'MUTUAL_FOLLOW_FRIENDS'
  | 'FOLLOWER_OF_CREATOR'
  | 'SELF_ONLY';

export interface TikTokUserProfile {
  openId: string;
  unionId?: string;
  displayName: string;
  username?: string;
  avatarUrl?: string;
  bioDescription?: string;
  profileDeepLink?: string;
  isVerified?: boolean;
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

export interface TikTokCreatorInfo {
  creatorAvatarUrl?: string;
  creatorUsername?: string;
  creatorNickname?: string;
  privacyLevelOptions: TikTokPrivacyLevel[];
  commentDisabled?: boolean;
  duetDisabled?: boolean;
  stitchDisabled?: boolean;
  maxVideoPostDurationSec?: number;
}

export interface TikTokPublishStatus {
  status: string;
  failReason?: string;
  publiclyAvailablePostIds: string[];
  uploadedBytes?: number;
}

export function formatTikTokError(err: unknown): string {
  if (!(err instanceof TikTokApiError)) {
    return err instanceof Error ? err.message : 'TikTok request failed.';
  }
  const code = (err.code || '').toLowerCase();
  if (code === 'unaudited_client_can_only_post_to_private_accounts') {
    return 'TikTok app is not yet audited for public direct posting. Use privacy "SELF_ONLY" or Inbox Draft mode until TikTok approves your Content Posting API audit.';
  }
  if (code === 'url_ownership_unverified') {
    return 'TikTok rejected the media URL because its domain/URL prefix is not verified in TikTok Developer Portal → Manage Apps → Content Posting API → URL properties.';
  }
  if (code === 'scope_not_authorized' || code === 'scope_permission_missed') {
    return `Missing required TikTok scope (${err.message}). Enable the product/scope in TikTok Developer Portal and reconnect this account.`;
  }
  if (code === 'access_token_invalid') {
    return 'TikTok access token is expired or revoked. Refresh or reconnect this account.';
  }
  if (code === 'picture_size_check_failed' || code === 'invalid_file_upload') {
    return `TikTok media validation failed (${err.message}). Photos must be JPEG or WebP (PNG/HEIC are rejected).`;
  }
  if (code === 'spam_risk_too_many_pending_share') {
    return 'TikTok rejected the request because there are too many pending draft uploads for this creator. Open the TikTok app to review pending drafts.';
  }
  if (code === 'rate_limit_exceeded') {
    return 'TikTok API rate limit exceeded. Wait a moment and retry.';
  }
  return err.code ? `${err.message} (${err.code})` : err.message;
}

function buildTikTokUserInfoFields(grantedScopes?: string[]): string {
  const basic = ['open_id', 'union_id', 'avatar_url', 'display_name'];
  const profile = ['username', 'bio_description', 'profile_deep_link', 'is_verified'];
  const stats = ['follower_count', 'following_count', 'likes_count', 'video_count'];

  if (!grantedScopes || grantedScopes.length === 0) {
    return [...basic, ...profile, ...stats].join(',');
  }
  const set = new Set(grantedScopes.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const fields = [...basic];
  if (set.has('user.info.profile')) fields.push(...profile);
  if (set.has('user.info.stats')) fields.push(...stats);
  return fields.join(',');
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
  return json.data ?? (json as unknown as T);
}

/**
 * Fetches TikTok user profile strictly matching granted scopes.
 * Automatically falls back to `user.info.basic` fields if optional profile/stats
 * scopes are rejected with `scope_not_authorized` / `scope_permission_missed`.
 */
export async function getTikTokUserInfo(
  accessToken: string,
  fetchFn: typeof fetch = fetch,
  grantedScopes?: string[]
): Promise<TikTokUserProfile> {
  const fetchWithFields = (fields: string) =>
    tiktokFetchJson<{
      user?: {
        open_id?: string;
        union_id?: string;
        avatar_url?: string;
        display_name?: string;
        username?: string;
        bio_description?: string;
        profile_deep_link?: string;
        is_verified?: boolean;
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

  const requestedFields = buildTikTokUserInfoFields(grantedScopes);
  let data;
  try {
    data = await fetchWithFields(requestedFields);
  } catch (err) {
    if (
      err instanceof TikTokApiError &&
      (err.code === 'scope_permission_missed' || err.code === 'scope_not_authorized') &&
      requestedFields !== 'open_id,union_id,avatar_url,display_name'
    ) {
      data = await fetchWithFields('open_id,union_id,avatar_url,display_name');
    } else {
      throw err;
    }
  }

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
    bioDescription: u.bio_description,
    profileDeepLink: u.profile_deep_link,
    isVerified: u.is_verified,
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
 * Queries TikTok Creator Info before initializing a direct post (Content Posting API v2).
 * Requires `video.publish`.
 */
export async function queryTikTokCreatorInfo(
  accessToken: string,
  fetchFn: typeof fetch = fetch
): Promise<TikTokCreatorInfo> {
  const data = await tiktokFetchJson<{
    creator_avatar_url?: string;
    creator_username?: string;
    creator_nickname?: string;
    privacy_level_options?: TikTokPrivacyLevel[];
    comment_disabled?: boolean;
    duet_disabled?: boolean;
    stitch_disabled?: boolean;
    max_video_post_duration_sec?: number;
  }>(
    `${TIKTOK_API_BASE}/v2/post/publish/creator_info/query/`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: '{}',
    },
    fetchFn
  );

  return {
    creatorAvatarUrl: data.creator_avatar_url,
    creatorUsername: data.creator_username,
    creatorNickname: data.creator_nickname,
    privacyLevelOptions: Array.isArray(data.privacy_level_options) ? data.privacy_level_options : [],
    commentDisabled: data.comment_disabled,
    duetDisabled: data.duet_disabled,
    stitchDisabled: data.stitch_disabled,
    maxVideoPostDurationSec: data.max_video_post_duration_sec,
  };
}

/**
 * Initiates a video publish from a verified HTTPS URL using TikTok Content Posting API v2.
 * Requires the `video.publish` (direct post) or `video.upload` (inbox draft) scope and app audit for public posts.
 */
export async function initTikTokVideoPublish(
  accessToken: string,
  input: {
    videoUrl: string;
    title?: string;
    privacyLevel?: TikTokPrivacyLevel;
    mode?: 'direct' | 'draft';
  },
  fetchFn: typeof fetch = fetch
): Promise<{ publishId: string }> {
  if (!input.videoUrl.startsWith('https://')) {
    throw new TikTokApiError('TikTok PULL_FROM_URL requires a public HTTPS video URL on a verified domain.', 400);
  }
  const endpoint =
    input.mode === 'draft'
      ? `${TIKTOK_API_BASE}/v2/post/publish/inbox/video/init/`
      : `${TIKTOK_API_BASE}/v2/post/publish/video/init/`;

  const body =
    input.mode === 'draft'
      ? { source_info: { source: 'PULL_FROM_URL', video_url: input.videoUrl } }
      : {
          post_info: {
            title: (input.title || '').slice(0, 2200),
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

export type TikTokChunkReader = (start: number, endInclusive: number) => Promise<Buffer>;

/**
 * Official TikTok Content Posting API v2 chunked `FILE_UPLOAD` video publishing.
 * Streams bounded chunks directly from a byte-range reader (e.g., Google Drive `alt=media`)
 * without requiring domain-verified PULL_FROM_URL or permanent local disk storage.
 *
 * TikTok chunk specification:
 * - Videos < 5 MB: single chunk (`chunk_size = video_size`, `total_chunk_count = 1`)
 * - Videos >= 5 MB: `chunk_size` between 5 MB and 64 MB (default 10 MB),
 *   `total_chunk_count = Math.floor(video_size / chunk_size)`, with the trailing remainder
 *   merged into the final chunk (<= 128 MB per TikTok docs).
 */
export async function publishTikTokVideoFileUpload(
  accessToken: string,
  input: {
    totalBytes: number;
    mimeType: string;
    readChunk: TikTokChunkReader;
    title?: string;
    privacyLevel?: TikTokPrivacyLevel;
    mode?: 'direct' | 'draft';
    preferredChunkSizeBytes?: number;
  },
  fetchFn: typeof fetch = fetch
): Promise<{ publishId: string }> {
  const totalBytes = input.totalBytes;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    throw new TikTokApiError('Video file payload is empty.', 400, 'invalid_file_upload');
  }
  const MAX_TIKTOK_VIDEO_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB documented limit
  if (totalBytes > MAX_TIKTOK_VIDEO_BYTES) {
    throw new TikTokApiError('Video exceeds TikTok maximum video size limit (4 GB).', 400, 'invalid_file_upload');
  }

  const MIN_CHUNK = 5 * 1024 * 1024; // 5 MB
  const MAX_CHUNK = 64 * 1024 * 1024; // 64 MB
  const DEFAULT_CHUNK = 10 * 1024 * 1024; // 10 MB

  let chunkSize: number;
  let totalChunkCount: number;
  if (totalBytes < MIN_CHUNK) {
    chunkSize = totalBytes;
    totalChunkCount = 1;
  } else {
    const requested = input.preferredChunkSizeBytes ?? DEFAULT_CHUNK;
    const bounded = Math.min(Math.max(requested, MIN_CHUNK), MAX_CHUNK);
    chunkSize = Math.min(bounded, totalBytes);
    totalChunkCount = Math.max(1, Math.floor(totalBytes / chunkSize));
  }

  const endpoint =
    input.mode === 'draft'
      ? `${TIKTOK_API_BASE}/v2/post/publish/inbox/video/init/`
      : `${TIKTOK_API_BASE}/v2/post/publish/video/init/`;

  const sourceInfo = {
    source: 'FILE_UPLOAD',
    video_size: totalBytes,
    chunk_size: chunkSize,
    total_chunk_count: totalChunkCount,
  };

  const body =
    input.mode === 'draft'
      ? { source_info: sourceInfo }
      : {
          post_info: {
            title: (input.title || '').slice(0, 2200),
            privacy_level: input.privacyLevel || 'SELF_ONLY',
          },
          source_info: sourceInfo,
        };

  const initData = await tiktokFetchJson<{ publish_id?: string; upload_url?: string }>(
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

  if (!initData.publish_id || !initData.upload_url) {
    throw new TikTokApiError('TikTok FILE_UPLOAD init did not return publish_id and upload_url.', 502);
  }

  // Validate returned upload_url is HTTPS before streaming chunks
  let parsedUploadUrl: URL;
  try {
    parsedUploadUrl = new URL(initData.upload_url);
  } catch {
    throw new TikTokApiError('TikTok returned an invalid upload_url.', 502);
  }
  if (parsedUploadUrl.protocol !== 'https:') {
    throw new TikTokApiError('TikTok returned a non-HTTPS upload_url.', 502);
  }

  const contentType = (input.mimeType || 'video/mp4').split(';')[0].trim().toLowerCase();
  const safeContentType =
    contentType === 'video/mp4' || contentType === 'video/quicktime' || contentType === 'video/webm'
      ? contentType
      : 'video/mp4';

  for (let i = 0; i < totalChunkCount; i++) {
    const start = i * chunkSize;
    const isLast = i === totalChunkCount - 1;
    const endInclusive = isLast ? totalBytes - 1 : start + chunkSize - 1;
    const chunk = await input.readChunk(start, endInclusive);
    const expectedLen = endInclusive - start + 1;
    if (!chunk || chunk.length !== expectedLen) {
      throw new TikTokApiError(
        `Failed to read expected video chunk (${start}-${endInclusive}) from Google Drive.`,
        502,
        'chunk_read_failed'
      );
    }

    const putRes = await fetchFn(initData.upload_url, {
      method: 'PUT',
      headers: {
        'Content-Type': safeContentType,
        'Content-Length': String(chunk.length),
        'Content-Range': `bytes ${start}-${endInclusive}/${totalBytes}`,
      },
      body: new Uint8Array(chunk),
    });

    if (!putRes.ok && putRes.status !== 206 && putRes.status !== 201) {
      const errText = await putRes.text().catch(() => '');
      throw new TikTokApiError(
        `TikTok video chunk ${i + 1}/${totalChunkCount} upload failed (HTTP ${putRes.status})${errText ? `: ${errText.slice(0, 200)}` : ''}.`,
        putRes.status,
        'invalid_file_upload'
      );
    }
  }

  return { publishId: initData.publish_id };
}

/**
 * Initiates a photo post (1–35 JPEG/WebP images) from verified HTTPS URLs via TikTok Content Posting API v2.
 * Requires `video.publish` (DIRECT_POST) or `video.upload` (MEDIA_UPLOAD draft).
 */
export async function initTikTokPhotoPublish(
  accessToken: string,
  input: {
    photoUrls: string[];
    title?: string;
    description?: string;
    privacyLevel?: TikTokPrivacyLevel;
    mode?: 'direct' | 'draft';
    coverIndex?: number;
  },
  fetchFn: typeof fetch = fetch
): Promise<{ publishId: string }> {
  const urls = input.photoUrls.map((u) => u.trim()).filter(Boolean);
  if (urls.length === 0 || urls.length > 35) {
    throw new TikTokApiError('TikTok photo posts require between 1 and 35 JPEG/WebP image URLs.', 400);
  }
  if (urls.some((u) => !u.startsWith('https://'))) {
    throw new TikTokApiError('TikTok photo URLs must use https:// on a domain verified in TikTok Developer Portal.', 400);
  }

  const isDraft = input.mode === 'draft';
  const body = isDraft
    ? {
        media_type: 'PHOTO',
        post_mode: 'MEDIA_UPLOAD',
        post_info: {
          title: (input.title || '').slice(0, 90),
          description: (input.description || input.title || '').slice(0, 4000),
        },
        source_info: {
          source: 'PULL_FROM_URL',
          photo_cover_index: input.coverIndex ?? 0,
          photo_images: urls,
        },
      }
    : {
        media_type: 'PHOTO',
        post_mode: 'DIRECT_POST',
        post_info: {
          title: (input.title || '').slice(0, 90),
          description: (input.description || input.title || '').slice(0, 4000),
          privacy_level: input.privacyLevel || 'SELF_ONLY',
          auto_add_music: true,
        },
        source_info: {
          source: 'PULL_FROM_URL',
          photo_cover_index: input.coverIndex ?? 0,
          photo_images: urls,
        },
      };

  const data = await tiktokFetchJson<{ publish_id?: string }>(
    `${TIKTOK_API_BASE}/v2/post/publish/content/init/`,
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
    throw new TikTokApiError('TikTok did not return a publish_id for photo post.', 502);
  }
  return { publishId: data.publish_id };
}

/**
 * Fetches asynchronous publishing status for a TikTok video or photo publish_id.
 * Status values include: PROCESSING_DOWNLOAD, PROCESSING_UPLOAD, SEND_TO_AUDIT, PUBLISH_COMPLETE, FAILED.
 */
export async function getTikTokPublishStatus(
  accessToken: string,
  publishId: string,
  fetchFn: typeof fetch = fetch
): Promise<TikTokPublishStatus> {
  const data = await tiktokFetchJson<{
    status?: string;
    fail_reason?: string;
    publicaly_available_post_id?: Array<string | number>;
    uploaded_bytes?: number;
  }>(
    `${TIKTOK_API_BASE}/v2/post/publish/status/fetch/`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify({ publish_id: publishId }),
    },
    fetchFn
  );

  return {
    status: data.status || 'UNKNOWN',
    failReason: data.fail_reason || undefined,
    publiclyAvailablePostIds: Array.isArray(data.publicaly_available_post_id)
      ? data.publicaly_available_post_id.map(String)
      : [],
    uploadedBytes: typeof data.uploaded_bytes === 'number' ? data.uploaded_bytes : undefined,
  };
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

export interface TikTokBusinessAdvertiserInfo {
  advertiserId: string;
  advertiserName: string;
}

/**
 * Queries authorized advertisers for a TikTok for Business Advertiser access token.
 * GET https://business-api.tiktok.com/open_api/v1.3/oauth2/advertiser/get/
 */
export async function getTikTokBusinessAdvertisers(
  accessToken: string,
  appId: string,
  appSecret: string,
  fetchFn: typeof fetch = fetch
): Promise<TikTokBusinessAdvertiserInfo[]> {
  const url = new URL(`${TIKTOK_BUSINESS_API_BASE}/open_api/v1.3/oauth2/advertiser/get/`);
  url.searchParams.set('app_id', appId);
  url.searchParams.set('secret', appSecret);
  const res = await fetchFn(url.toString(), {
    method: 'GET',
    headers: { 'Access-Token': accessToken },
  });
  const json = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: {
      list?: Array<{ advertiser_id?: string | number; advertiser_name?: string }>;
    };
  };
  if (!res.ok || (typeof json.code === 'number' && json.code !== 0)) {
    throw new TikTokApiError(
      json.message || `TikTok Business advertiser lookup failed (HTTP ${res.status}).`,
      res.status,
      typeof json.code === 'number' ? String(json.code) : undefined
    );
  }
  return (json.data?.list || [])
    .filter((item) => item.advertiser_id !== undefined && String(item.advertiser_id).trim() !== '')
    .map((item) => {
      const id = String(item.advertiser_id).trim();
      return {
        advertiserId: id,
        advertiserName: String(item.advertiser_name || '').trim() || `TikTok Advertiser ${id}`,
      };
    });
}

/**
 * Fetches organic TikTok Account Holder profile via TikTok Business API v1.3.
 * GET https://business-api.tiktok.com/open_api/v1.3/business/get/
 */
export async function getTikTokBusinessAccountProfile(
  accessToken: string,
  businessId: string,
  fetchFn: typeof fetch = fetch
): Promise<TikTokUserProfile> {
  const fields = JSON.stringify([
    'username',
    'display_name',
    'profile_image',
    'followers_count',
    'following_count',
    'total_likes',
    'videos_count',
    'bio_description',
    'profile_deep_link',
    'is_business_account',
  ]);
  const url = new URL(`${TIKTOK_BUSINESS_API_BASE}/open_api/v1.3/business/get/`);
  url.searchParams.set('business_id', businessId);
  url.searchParams.set('fields', fields);

  const res = await fetchFn(url.toString(), {
    method: 'GET',
    headers: { 'Access-Token': accessToken },
  });
  const json = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: {
      username?: string;
      display_name?: string;
      profile_image?: string;
      followers_count?: number;
      following_count?: number;
      total_likes?: number;
      videos_count?: number;
      bio_description?: string;
      profile_deep_link?: string;
    };
  };
  if (!res.ok || (typeof json.code === 'number' && json.code !== 0)) {
    throw new TikTokApiError(
      json.message || `TikTok Business Account profile lookup failed (HTTP ${res.status}).`,
      res.status,
      typeof json.code === 'number' ? String(json.code) : undefined
    );
  }
  const d = json.data || {};
  return {
    openId: businessId,
    displayName: d.display_name || d.username || `TikTok Account ${businessId.slice(0, 8)}`,
    username: d.username,
    avatarUrl: d.profile_image,
    bioDescription: d.bio_description,
    profileDeepLink: d.profile_deep_link,
    followerCount: typeof d.followers_count === 'number' ? d.followers_count : undefined,
    followingCount: typeof d.following_count === 'number' ? d.following_count : undefined,
    likesCount: typeof d.total_likes === 'number' ? d.total_likes : undefined,
    videoCount: typeof d.videos_count === 'number' ? d.videos_count : undefined,
  };
}
