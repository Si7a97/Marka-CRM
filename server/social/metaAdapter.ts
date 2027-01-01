import crypto from 'node:crypto';
import { getMetaConfig, META_GRAPH_BASE } from './socialConfig.ts';

/**
 * Official Meta Graph API adapter for Facebook Pages & Instagram Professional accounts.
 *
 * Documentation references:
 * - Pages API:           https://developers.facebook.com/docs/pages-api
 * - Messenger Platform:  https://developers.facebook.com/docs/messenger-platform
 * - Instagram Platform:  https://developers.facebook.com/docs/instagram-platform
 * - Webhooks security:   https://developers.facebook.com/docs/graph-api/webhooks/getting-started
 */

export class MetaApiError extends Error {
  status: number;
  code?: number;
  subcode?: number;

  constructor(message: string, status: number, code?: number, subcode?: number) {
    super(message);
    this.name = 'MetaApiError';
    this.status = status;
    this.code = code;
    this.subcode = subcode;
  }
}

export interface DiscoveredInstagramAccount {
  id: string;
  username?: string;
  name?: string;
  profilePictureUrl?: string;
}

export interface DiscoveredFacebookPage {
  id: string;
  name: string;
  username?: string;
  accessToken: string;
  avatarUrl?: string;
  tasks: string[];
  instagramBusinessAccount?: DiscoveredInstagramAccount;
}

async function metaFetchJson<T>(
  url: string,
  init?: RequestInit,
  fetchFn: typeof fetch = fetch
): Promise<T> {
  const res = await fetchFn(url, init);
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: { message?: string; code?: number; error_subcode?: number };
  };
  if (!res.ok || data?.error) {
    throw new MetaApiError(
      data?.error?.message || `Meta Graph API error (HTTP ${res.status})`,
      res.status,
      data?.error?.code,
      data?.error?.error_subcode
    );
  }
  return data;
}

function graphUrl(path: string, params: Record<string, string | number | undefined>): string {
  const version = getMetaConfig().graphVersion;
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${META_GRAPH_BASE}/${version}${cleanPath}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  }
  return url.toString();
}

export async function fetchGrantedMetaPermissions(
  userAccessToken: string,
  fetchFn: typeof fetch = fetch
): Promise<string[]> {
  const url = graphUrl('/me/permissions', { access_token: userAccessToken });
  const data = await metaFetchJson<{ data?: Array<{ permission: string; status: string }> }>(
    url,
    { method: 'GET' },
    fetchFn
  );
  return (data.data || []).filter((p) => p.status === 'granted').map((p) => p.permission);
}

export async function discoverFacebookPages(
  userAccessToken: string,
  fetchFn: typeof fetch = fetch
): Promise<DiscoveredFacebookPage[]> {
  const url = graphUrl('/me/accounts', {
    fields:
      'id,name,username,access_token,picture{url},tasks,instagram_business_account{id,username,name,profile_picture_url}',
    limit: 100,
    access_token: userAccessToken,
  });
  const data = await metaFetchJson<{
    data?: Array<{
      id: string;
      name: string;
      username?: string;
      access_token: string;
      picture?: { data?: { url?: string } };
      tasks?: string[];
      instagram_business_account?: {
        id: string;
        username?: string;
        name?: string;
        profile_picture_url?: string;
      };
    }>;
  }>(url, { method: 'GET' }, fetchFn);

  return (data.data || [])
    .filter((p) => p.id && p.access_token)
    .map((p) => ({
      id: p.id,
      name: p.name || `Page ${p.id}`,
      username: p.username,
      accessToken: p.access_token,
      avatarUrl: p.picture?.data?.url,
      tasks: Array.isArray(p.tasks) ? p.tasks : [],
      instagramBusinessAccount: p.instagram_business_account?.id
        ? {
            id: p.instagram_business_account.id,
            username: p.instagram_business_account.username,
            name: p.instagram_business_account.name,
            profilePictureUrl: p.instagram_business_account.profile_picture_url,
          }
        : undefined,
    }));
}

export async function verifyMetaTokenInfo(
  accessToken: string,
  nodeId: string,
  fields = 'id,name,username',
  fetchFn: typeof fetch = fetch
): Promise<{ id: string; name?: string; username?: string }> {
  const url = graphUrl(`/${encodeURIComponent(nodeId)}`, { fields, access_token: accessToken });
  return metaFetchJson<{ id: string; name?: string; username?: string }>(url, { method: 'GET' }, fetchFn);
}

export async function subscribePageWebhooks(
  pageId: string,
  pageAccessToken: string,
  fields: string[] = ['messages', 'messaging_postbacks', 'message_deliveries', 'message_reads', 'feed'],
  fetchFn: typeof fetch = fetch
): Promise<{ success: boolean }> {
  const url = graphUrl(`/${encodeURIComponent(pageId)}/subscribed_apps`, {
    access_token: pageAccessToken,
    subscribed_fields: fields.join(','),
  });
  return metaFetchJson<{ success: boolean }>(url, { method: 'POST' }, fetchFn);
}

export interface MetaSenderProfile {
  name?: string;
  username?: string;
  avatarUrl?: string;
}

/** Best-effort Graph API lookup for Messenger PSID or Instagram IGSID profile metadata. */
export async function fetchMetaSenderProfile(
  platform: 'facebook' | 'instagram',
  senderExternalId: string,
  pageAccessToken: string,
  fetchFn: typeof fetch = fetch
): Promise<MetaSenderProfile | null> {
  if (!senderExternalId || !pageAccessToken) return null;
  const fields =
    platform === 'instagram'
      ? 'name,username,profile_pic'
      : 'first_name,last_name,name,profile_pic';
  const url = graphUrl(`/${encodeURIComponent(senderExternalId)}`, {
    fields,
    access_token: pageAccessToken,
  });
  try {
    const data = await metaFetchJson<{
      name?: string;
      first_name?: string;
      last_name?: string;
      username?: string;
      profile_pic?: string;
    }>(url, { method: 'GET' }, fetchFn);
    const fullName =
      data.name?.trim() ||
      [data.first_name, data.last_name].filter(Boolean).join(' ').trim() ||
      data.username?.trim();
    if (!fullName && !data.username && !data.profile_pic) return null;
    return {
      name: fullName || undefined,
      username: data.username?.trim() || undefined,
      avatarUrl: data.profile_pic?.trim() || undefined,
    };
  } catch {
    return null;
  }
}

export function formatMetaMessagingError(err: unknown, platform: 'facebook' | 'instagram'): string {
  if (err instanceof MetaApiError) {
    if (err.code === 190) {
      return `${platform === 'instagram' ? 'Instagram' : 'Facebook'} authorization expired or was revoked. Reconnect this account in Social Media settings.`;
    }
    if (err.code === 10 || err.subcode === 2018278) {
      return `Cannot send outside Meta's standard 24-hour messaging window until the customer sends a new message.`;
    }
    if (err.code === 551) {
      return `This recipient is currently unavailable or cannot receive messages from this account.`;
    }
    if (err.code === 200 || err.code === 230 || err.status === 403) {
      return `Missing required Meta messaging permission (${platform === 'instagram' ? 'instagram_manage_messages' : 'pages_messaging'}). Ensure App Review is approved and reconnect.`;
    }
    return err.message;
  }
  return err instanceof Error ? err.message : `Failed to send ${platform} message.`;
}

// ==================== MESSAGING (24-HOUR WINDOW) ====================

export type MetaAttachmentType = 'image' | 'video' | 'audio' | 'file';

export interface MetaOutboundAttachment {
  type: MetaAttachmentType;
  url: string;
}

export async function sendFacebookMessage(
  pageAccessToken: string,
  recipientPsid: string,
  text: string,
  fetchFn: typeof fetch = fetch,
  attachment?: MetaOutboundAttachment
): Promise<{ recipientId?: string; messageId?: string }> {
  const url = graphUrl('/me/messages', { access_token: pageAccessToken });
  const messagePayload = attachment
    ? {
        attachment: {
          type: attachment.type,
          payload: { url: attachment.url, is_reusable: true },
        },
      }
    : { text };
  const data = await metaFetchJson<{ recipient_id?: string; message_id?: string }>(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient: { id: recipientPsid },
        messaging_type: 'RESPONSE',
        message: messagePayload,
      }),
    },
    fetchFn
  );
  // If both attachment and caption text are provided, follow up with the text message.
  if (attachment && text.trim()) {
    await metaFetchJson<{ recipient_id?: string; message_id?: string }>(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: { id: recipientPsid },
          messaging_type: 'RESPONSE',
          message: { text: text.trim() },
        }),
      },
      fetchFn
    ).catch(() => undefined);
  }
  return { recipientId: data.recipient_id, messageId: data.message_id };
}

export async function sendInstagramMessage(
  pageAccessToken: string,
  igAccountId: string,
  recipientIgsid: string,
  text: string,
  fetchFn: typeof fetch = fetch,
  attachment?: MetaOutboundAttachment
): Promise<{ recipientId?: string; messageId?: string }> {
  const url = graphUrl(`/${encodeURIComponent(igAccountId)}/messages`, { access_token: pageAccessToken });
  const messagePayload = attachment
    ? {
        attachment: {
          type: attachment.type,
          payload: { url: attachment.url },
        },
      }
    : { text };
  const data = await metaFetchJson<{ recipient_id?: string; message_id?: string }>(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient: { id: recipientIgsid },
        message: messagePayload,
      }),
    },
    fetchFn
  );
  if (attachment && text.trim()) {
    await metaFetchJson<{ recipient_id?: string; message_id?: string }>(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: { id: recipientIgsid },
          message: { text: text.trim() },
        }),
      },
      fetchFn
    ).catch(() => undefined);
  }
  return { recipientId: data.recipient_id, messageId: data.message_id };
}

// ==================== PUBLISHING & CONTENT ====================

export interface SocialPostSummary {
  id: string;
  caption?: string;
  mediaUrl?: string;
  permalink?: string;
  mediaType?: string;
  createdAt?: string;
  likeCount?: number;
  commentCount?: number;
  shareCount?: number;
}

export async function listFacebookPagePosts(
  pageId: string,
  pageAccessToken: string,
  limit = 15,
  fetchFn: typeof fetch = fetch
): Promise<SocialPostSummary[]> {
  type FbPostRaw = {
    id: string;
    message?: string;
    created_time?: string;
    permalink_url?: string;
    full_picture?: string;
    shares?: { count?: number };
    likes?: { summary?: { total_count?: number } };
    comments?: { summary?: { total_count?: number } };
  };
  let data: { data?: FbPostRaw[] };
  try {
    const richUrl = graphUrl(`/${encodeURIComponent(pageId)}/posts`, {
      fields: 'id,message,created_time,permalink_url,full_picture,shares,likes.summary(true),comments.summary(true)',
      limit,
      access_token: pageAccessToken,
    });
    data = await metaFetchJson<{ data?: FbPostRaw[] }>(richUrl, { method: 'GET' }, fetchFn);
  } catch {
    const fallbackUrl = graphUrl(`/${encodeURIComponent(pageId)}/posts`, {
      fields: 'id,message,created_time,permalink_url,full_picture',
      limit,
      access_token: pageAccessToken,
    });
    data = await metaFetchJson<{ data?: FbPostRaw[] }>(fallbackUrl, { method: 'GET' }, fetchFn);
  }

  return (data.data || []).map((p) => ({
    id: p.id,
    caption: p.message,
    mediaUrl: p.full_picture,
    permalink: p.permalink_url,
    mediaType: p.full_picture ? 'IMAGE' : 'TEXT',
    createdAt: p.created_time,
    likeCount: p.likes?.summary?.total_count,
    commentCount: p.comments?.summary?.total_count,
    shareCount: p.shares?.count,
  }));
}

export async function publishFacebookPagePost(
  pageId: string,
  pageAccessToken: string,
  input: {
    message?: string;
    imageUrl?: string;
    imageBuffer?: Buffer;
    imageMimeType?: string;
    imageFileName?: string;
    link?: string;
  },
  fetchFn: typeof fetch = fetch
): Promise<{ id: string }> {
  if (input.imageBuffer && input.imageBuffer.length > 0) {
    const url = graphUrl(`/${encodeURIComponent(pageId)}/photos`, { access_token: pageAccessToken });
    const form = new FormData();
    form.append(
      'source',
      new Blob([new Uint8Array(input.imageBuffer)], { type: input.imageMimeType || 'image/jpeg' }),
      input.imageFileName || 'photo.jpg'
    );
    if (input.message) form.append('caption', input.message);
    const data = await metaFetchJson<{ id: string; post_id?: string }>(
      url,
      { method: 'POST', body: form },
      fetchFn
    );
    return { id: data.post_id || data.id };
  }
  if (input.imageUrl) {
    const url = graphUrl(`/${encodeURIComponent(pageId)}/photos`, { access_token: pageAccessToken });
    const data = await metaFetchJson<{ id: string; post_id?: string }>(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: input.imageUrl,
          caption: input.message || '',
        }),
      },
      fetchFn
    );
    return { id: data.post_id || data.id };
  }
  const url = graphUrl(`/${encodeURIComponent(pageId)}/feed`, { access_token: pageAccessToken });
  return metaFetchJson<{ id: string }>(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: input.message || '',
        ...(input.link ? { link: input.link } : {}),
      }),
    },
    fetchFn
  );
}

export async function publishFacebookPageVideo(
  pageId: string,
  pageAccessToken: string,
  input: { videoUrl: string; description?: string },
  fetchFn: typeof fetch = fetch
): Promise<{ id: string }> {
  const url = graphUrl(`/${encodeURIComponent(pageId)}/videos`, { access_token: pageAccessToken });
  return metaFetchJson<{ id: string }>(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file_url: input.videoUrl,
        ...(input.description ? { description: input.description } : {}),
      }),
    },
    fetchFn
  );
}

export type MetaChunkReader = (start: number, endInclusive: number) => Promise<Buffer>;

/**
 * Official Facebook Graph Video API 3-phase resumable video upload
 * (`upload_phase=start` → `upload_phase=transfer` → `upload_phase=finish`).
 * Streams bounded chunks directly from Google Drive without permanent disk storage or full-file RAM buffering.
 */
export async function publishFacebookPageVideoResumable(
  pageId: string,
  pageAccessToken: string,
  input: {
    totalBytes: number;
    mimeType: string;
    fileName?: string;
    description?: string;
    readChunk: MetaChunkReader;
    maxChunkBytes?: number;
  },
  fetchFn: typeof fetch = fetch
): Promise<{ id: string }> {
  const totalBytes = input.totalBytes;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    throw new MetaApiError('Video file payload is empty.', 400);
  }

  const version = getMetaConfig().graphVersion;
  const videoEndpoint = `https://graph-video.facebook.com/${version}/${encodeURIComponent(pageId)}/videos`;

  // Phase 1: start
  const startForm = new URLSearchParams({
    access_token: pageAccessToken,
    upload_phase: 'start',
    file_size: String(totalBytes),
  });
  const startData = await metaFetchJson<{
    upload_session_id?: string;
    video_id?: string;
    start_offset?: string;
    end_offset?: string;
  }>(
    videoEndpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: startForm.toString(),
    },
    fetchFn
  );

  if (!startData.upload_session_id) {
    throw new MetaApiError('Facebook resumable video start did not return upload_session_id.', 502);
  }

  const uploadSessionId = startData.upload_session_id;
  const maxChunkBytes = Math.min(Math.max(input.maxChunkBytes ?? 8 * 1024 * 1024, 1024 * 1024), 16 * 1024 * 1024);
  let startOffset = Number(startData.start_offset || 0);
  let endOffset = Number(startData.end_offset || Math.min(totalBytes, maxChunkBytes));
  let guardLoops = 0;
  const maxLoops = Math.ceil(totalBytes / (512 * 1024)) + 32;

  // Phase 2: transfer
  while (startOffset < totalBytes && startOffset < endOffset) {
    guardLoops += 1;
    if (guardLoops > maxLoops) {
      throw new MetaApiError('Facebook resumable video transfer exceeded expected chunk iterations.', 502);
    }
    const chunkEndExclusive = Math.min(endOffset, startOffset + maxChunkBytes, totalBytes);
    const chunk = await input.readChunk(startOffset, chunkEndExclusive - 1);
    if (!chunk || chunk.length === 0) {
      throw new MetaApiError('Failed to read video chunk from source storage.', 502);
    }

    const form = new FormData();
    form.set('access_token', pageAccessToken);
    form.set('upload_phase', 'transfer');
    form.set('upload_session_id', uploadSessionId);
    form.set('start_offset', String(startOffset));
    const blob = new Blob([new Uint8Array(chunk)], { type: input.mimeType || 'video/mp4' });
    form.set('video_file_chunk', blob, input.fileName || 'video.mp4');

    const transferData = await metaFetchJson<{ start_offset?: string; end_offset?: string }>(
      videoEndpoint,
      {
        method: 'POST',
        body: form,
      },
      fetchFn
    );

    const nextStart = Number(transferData.start_offset ?? chunkEndExclusive);
    const nextEnd = Number(transferData.end_offset ?? totalBytes);
    if (!Number.isFinite(nextStart) || nextStart <= startOffset) {
      if (nextStart >= totalBytes) break;
      throw new MetaApiError('Facebook resumable video transfer did not advance byte offset.', 502);
    }
    startOffset = nextStart;
    endOffset = Number.isFinite(nextEnd) ? nextEnd : totalBytes;
  }

  // Phase 3: finish
  const finishForm = new URLSearchParams({
    access_token: pageAccessToken,
    upload_phase: 'finish',
    upload_session_id: uploadSessionId,
    ...(input.description ? { description: input.description } : {}),
  });
  const finishData = await metaFetchJson<{ success?: boolean; id?: string }>(
    videoEndpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: finishForm.toString(),
    },
    fetchFn
  );

  const videoId = finishData.id || startData.video_id;
  if (!videoId) {
    throw new MetaApiError('Facebook resumable video finish completed without returning a video ID.', 502);
  }
  return { id: videoId };
}

export async function publishFacebookPageMultiPhoto(
  pageId: string,
  pageAccessToken: string,
  input: {
    imageUrls?: string[];
    imageFiles?: Array<{ buffer: Buffer; mimeType?: string; fileName?: string }>;
    message?: string;
  },
  fetchFn: typeof fetch = fetch
): Promise<{ id: string }> {
  const files = input.imageFiles && input.imageFiles.length > 0 ? input.imageFiles.slice(0, 10) : [];
  const urls = input.imageUrls && input.imageUrls.length > 0 ? input.imageUrls.slice(0, 10) : [];
  if (files.length === 0 && urls.length === 0) {
    throw new Error('At least one image is required.');
  }
  if (files.length === 1 && urls.length === 0) {
    return publishFacebookPagePost(
      pageId,
      pageAccessToken,
      {
        message: input.message,
        imageBuffer: files[0].buffer,
        imageMimeType: files[0].mimeType,
        imageFileName: files[0].fileName,
      },
      fetchFn
    );
  }
  if (urls.length === 1 && files.length === 0) {
    return publishFacebookPagePost(
      pageId,
      pageAccessToken,
      { message: input.message, imageUrl: urls[0] },
      fetchFn
    );
  }
  const uploadedIds: string[] = [];
  if (files.length > 0) {
    for (const f of files) {
      const uploadUrl = graphUrl(`/${encodeURIComponent(pageId)}/photos`, { access_token: pageAccessToken });
      const form = new FormData();
      form.append(
        'source',
        new Blob([new Uint8Array(f.buffer)], { type: f.mimeType || 'image/jpeg' }),
        f.fileName || 'photo.jpg'
      );
      form.append('published', 'false');
      const uploaded = await metaFetchJson<{ id: string }>(
        uploadUrl,
        { method: 'POST', body: form },
        fetchFn
      );
      uploadedIds.push(uploaded.id);
    }
  } else {
    for (const imgUrl of urls) {
      const uploadUrl = graphUrl(`/${encodeURIComponent(pageId)}/photos`, { access_token: pageAccessToken });
      const uploaded = await metaFetchJson<{ id: string }>(
        uploadUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: imgUrl, published: false }),
        },
        fetchFn
      );
      uploadedIds.push(uploaded.id);
    }
  }
  const feedUrl = graphUrl(`/${encodeURIComponent(pageId)}/feed`, { access_token: pageAccessToken });
  return metaFetchJson<{ id: string }>(
    feedUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: input.message || '',
        attached_media: uploadedIds.map((media_fbid) => ({ media_fbid })),
      }),
    },
    fetchFn
  );
}

export async function updateFacebookPagePost(
  postId: string,
  pageAccessToken: string,
  message: string,
  fetchFn: typeof fetch = fetch
): Promise<{ success: boolean }> {
  const url = graphUrl(`/${encodeURIComponent(postId)}`, { access_token: pageAccessToken });
  const data = await metaFetchJson<{ success?: boolean }>(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    },
    fetchFn
  );
  return { success: data.success !== false };
}

export async function deleteFacebookPagePost(
  postId: string,
  pageAccessToken: string,
  fetchFn: typeof fetch = fetch
): Promise<{ success: boolean }> {
  const url = graphUrl(`/${encodeURIComponent(postId)}`, { access_token: pageAccessToken });
  const data = await metaFetchJson<{ success?: boolean }>(url, { method: 'DELETE' }, fetchFn);
  return { success: data.success !== false };
}

export async function listInstagramMedia(
  igAccountId: string,
  pageAccessToken: string,
  limit = 15,
  fetchFn: typeof fetch = fetch
): Promise<SocialPostSummary[]> {
  const url = graphUrl(`/${encodeURIComponent(igAccountId)}/media`, {
    fields: 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count',
    limit,
    access_token: pageAccessToken,
  });
  const data = await metaFetchJson<{
    data?: Array<{
      id: string;
      caption?: string;
      media_type?: string;
      media_url?: string;
      thumbnail_url?: string;
      permalink?: string;
      timestamp?: string;
      like_count?: number;
      comments_count?: number;
    }>;
  }>(url, { method: 'GET' }, fetchFn);

  return (data.data || []).map((m) => ({
    id: m.id,
    caption: m.caption,
    mediaUrl: m.thumbnail_url || m.media_url,
    permalink: m.permalink,
    mediaType: m.media_type,
    createdAt: m.timestamp,
    likeCount: m.like_count,
    commentCount: m.comments_count,
  }));
}

/** Official two-step Instagram Content Publishing API: container → media_publish. */
export async function publishInstagramMedia(
  igAccountId: string,
  pageAccessToken: string,
  input: { imageUrl: string; caption?: string },
  fetchFn: typeof fetch = fetch
): Promise<{ id: string; containerId: string }> {
  const containerUrl = graphUrl(`/${encodeURIComponent(igAccountId)}/media`, { access_token: pageAccessToken });
  const container = await metaFetchJson<{ id: string }>(
    containerUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image_url: input.imageUrl,
        caption: input.caption || '',
      }),
    },
    fetchFn
  );

  const publishUrl = graphUrl(`/${encodeURIComponent(igAccountId)}/media_publish`, {
    access_token: pageAccessToken,
  });
  const published = await metaFetchJson<{ id: string }>(
    publishUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ creation_id: container.id }),
    },
    fetchFn
  );

  return { id: published.id, containerId: container.id };
}

// ==================== COMMENTS & REPLIES ====================

export interface SocialCommentSummary {
  id: string;
  objectId: string;
  authorName?: string;
  authorId?: string;
  text: string;
  createdAt?: string;
}

export interface MetaThreadedCommentSummary extends SocialCommentSummary {
  likeCount?: number;
  isHidden?: boolean;
  parentId?: string;
  replies: MetaThreadedCommentSummary[];
}

export async function listMetaCommentsPaginated(
  objectId: string,
  pageAccessToken: string,
  platform: 'facebook' | 'instagram',
  options: { limit?: number; after?: string } = {},
  fetchFn: typeof fetch = fetch
): Promise<{ comments: MetaThreadedCommentSummary[]; nextCursor?: string }> {
  const limit = options.limit ?? 25;
  const fields =
    platform === 'facebook'
      ? 'id,message,created_time,from{id,name},like_count,is_hidden,comments.limit(10){id,message,created_time,from{id,name},like_count,is_hidden}'
      : 'id,text,timestamp,username,from{id,username},like_count,hidden,replies.limit(10){id,text,timestamp,username,from{id,username},like_count,hidden}';

  type RawMetaComment = {
    id: string;
    message?: string;
    text?: string;
    created_time?: string;
    timestamp?: string;
    username?: string;
    from?: { id?: string; name?: string; username?: string };
    like_count?: number;
    is_hidden?: boolean;
    hidden?: boolean;
    comments?: { data?: RawMetaComment[] };
    replies?: { data?: RawMetaComment[] };
  };

  let data: { data?: RawMetaComment[]; paging?: { cursors?: { after?: string }; next?: string } };
  try {
    const url = graphUrl(`/${encodeURIComponent(objectId)}/comments`, {
      fields,
      limit,
      ...(options.after ? { after: options.after } : {}),
      access_token: pageAccessToken,
    });
    data = await metaFetchJson(url, { method: 'GET' }, fetchFn);
  } catch (err) {
    // Fallback to basic fields if nested replies edge is restricted for a specific post
    if (err instanceof MetaApiError && (err.code === 100 || err.status === 400)) {
      const basicFields =
        platform === 'facebook' ? 'id,message,created_time,from{id,name}' : 'id,text,timestamp,username,from{id,username}';
      const url = graphUrl(`/${encodeURIComponent(objectId)}/comments`, {
        fields: basicFields,
        limit,
        ...(options.after ? { after: options.after } : {}),
        access_token: pageAccessToken,
      });
      data = await metaFetchJson(url, { method: 'GET' }, fetchFn);
    } else {
      throw err;
    }
  }

  const mapNode = (c: RawMetaComment, parentId?: string): MetaThreadedCommentSummary => {
    const rawReplies = platform === 'facebook' ? c.comments?.data || [] : c.replies?.data || [];
    return {
      id: c.id,
      objectId,
      parentId,
      authorId: c.from?.id,
      authorName: c.from?.name || c.from?.username || c.username,
      text: c.message || c.text || '',
      createdAt: c.created_time || c.timestamp,
      likeCount: typeof c.like_count === 'number' ? c.like_count : undefined,
      isHidden: Boolean(c.is_hidden || c.hidden),
      replies: parentId ? [] : rawReplies.map((r) => mapNode(r, c.id)),
    };
  };

  return {
    comments: (data.data || []).map((c) => mapNode(c)),
    nextCursor: data.paging?.next ? data.paging?.cursors?.after : undefined,
  };
}

export async function listMetaComments(
  objectId: string,
  pageAccessToken: string,
  platform: 'facebook' | 'instagram',
  limit = 25,
  fetchFn: typeof fetch = fetch
): Promise<SocialCommentSummary[]> {
  const result = await listMetaCommentsPaginated(objectId, pageAccessToken, platform, { limit }, fetchFn);
  return result.comments;
}

export async function createFacebookTopLevelComment(
  postId: string,
  pageAccessToken: string,
  message: string,
  fetchFn: typeof fetch = fetch
): Promise<{ id: string }> {
  const url = graphUrl(`/${encodeURIComponent(postId)}/comments`, { access_token: pageAccessToken });
  return metaFetchJson<{ id: string }>(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    },
    fetchFn
  );
}

export async function replyToMetaComment(
  commentId: string,
  pageAccessToken: string,
  platform: 'facebook' | 'instagram',
  message: string,
  fetchFn: typeof fetch = fetch
): Promise<{ id: string }> {
  if (platform === 'instagram') {
    const url = graphUrl(`/${encodeURIComponent(commentId)}/replies`, { access_token: pageAccessToken });
    return metaFetchJson<{ id: string }>(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      },
      fetchFn
    );
  }
  const url = graphUrl(`/${encodeURIComponent(commentId)}/comments`, { access_token: pageAccessToken });
  return metaFetchJson<{ id: string }>(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    },
    fetchFn
  );
}

/**
 * Official Meta Graph API comment visibility toggle:
 * - Facebook Page comments use `is_hidden` (requires `pages_manage_engagement`).
 * - Instagram comments use `hide` (requires `instagram_manage_comments`).
 */
export async function setMetaCommentHidden(
  commentId: string,
  pageAccessToken: string,
  platform: 'facebook' | 'instagram',
  hidden: boolean,
  fetchFn: typeof fetch = fetch
): Promise<{ success: boolean }> {
  const url = graphUrl(`/${encodeURIComponent(commentId)}`, { access_token: pageAccessToken });
  const body = platform === 'instagram' ? { hide: hidden } : { is_hidden: hidden };
  const data = await metaFetchJson<{ success?: boolean }>(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    fetchFn
  );
  return { success: data.success !== false };
}

/**
 * Official Facebook Graph API Page comment/object like (requires `pages_manage_engagement`).
 * Note: Instagram Graph API does not expose comment liking.
 */
export async function setFacebookObjectLike(
  objectId: string,
  pageAccessToken: string,
  like: boolean,
  fetchFn: typeof fetch = fetch
): Promise<{ success: boolean }> {
  const url = graphUrl(`/${encodeURIComponent(objectId)}/likes`, { access_token: pageAccessToken });
  const data = await metaFetchJson<{ success?: boolean }>(
    url,
    { method: like ? 'POST' : 'DELETE' },
    fetchFn
  );
  return { success: data.success !== false };
}

/**
 * Official Meta Private Reply to a Facebook Page or Instagram comment.
 * Meta allows one private reply within 7 days of the comment creation.
 */
export async function sendMetaPrivateCommentReply(
  pageOrIgId: string,
  commentId: string,
  pageAccessToken: string,
  platform: 'facebook' | 'instagram',
  message: string,
  fetchFn: typeof fetch = fetch
): Promise<{ recipientId?: string; messageId?: string }> {
  const targetPath =
    platform === 'instagram'
      ? `/${encodeURIComponent(pageOrIgId)}/messages`
      : `/${encodeURIComponent(pageOrIgId)}/messages`;
  const url = graphUrl(targetPath, { access_token: pageAccessToken });
  const data = await metaFetchJson<{ recipient_id?: string; message_id?: string }>(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient: { comment_id: commentId },
        ...(platform === 'facebook' ? { messaging_type: 'RESPONSE' } : {}),
        message: { text: message },
      }),
    },
    fetchFn
  );
  return { recipientId: data.recipient_id, messageId: data.message_id };
}

/**
 * Official Instagram Content Publishing API container creator supporting IMAGE, REELS/VIDEO, and STORIES.
 */
export async function publishInstagramContainerMedia(
  igAccountId: string,
  pageAccessToken: string,
  input: {
    mediaType: 'IMAGE' | 'REELS' | 'STORIES';
    imageUrl?: string;
    videoUrl?: string;
    caption?: string;
  },
  fetchFn: typeof fetch = fetch
): Promise<{ id: string; containerId: string }> {
  const payload: Record<string, unknown> = {};
  if (input.mediaType === 'IMAGE') {
    if (!input.imageUrl) throw new MetaApiError('Instagram image publishing requires a public imageUrl.', 400);
    payload.image_url = input.imageUrl;
    if (input.caption) payload.caption = input.caption;
  } else if (input.mediaType === 'REELS') {
    if (!input.videoUrl) throw new MetaApiError('Instagram Reel/Video publishing requires a public videoUrl.', 400);
    payload.media_type = 'REELS';
    payload.video_url = input.videoUrl;
    if (input.caption) payload.caption = input.caption;
  } else {
    payload.media_type = 'STORIES';
    if (input.videoUrl) payload.video_url = input.videoUrl;
    else if (input.imageUrl) payload.image_url = input.imageUrl;
    else throw new MetaApiError('Instagram Story publishing requires a public imageUrl or videoUrl.', 400);
  }

  const containerUrl = graphUrl(`/${encodeURIComponent(igAccountId)}/media`, { access_token: pageAccessToken });
  const container = await metaFetchJson<{ id: string }>(
    containerUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    fetchFn
  );

  // Brief processing wait for video/reel containers before publishing
  if (input.videoUrl || input.mediaType === 'REELS') {
    for (let i = 0; i < 12; i++) {
      const statusUrl = graphUrl(`/${encodeURIComponent(container.id)}`, {
        fields: 'status_code',
        access_token: pageAccessToken,
      });
      const st = await metaFetchJson<{ status_code?: string }>(statusUrl, { method: 'GET' }, fetchFn).catch(() => ({
        status_code: 'FINISHED',
      }));
      const code = String(st.status_code || '').toUpperCase();
      if (!code || code === 'FINISHED' || code === 'PUBLISHED') break;
      if (code === 'ERROR' || code === 'EXPIRED') {
        throw new MetaApiError(`Instagram media container processing failed (${code}).`, 400);
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  const publishUrl = graphUrl(`/${encodeURIComponent(igAccountId)}/media_publish`, {
    access_token: pageAccessToken,
  });
  const published = await metaFetchJson<{ id: string }>(
    publishUrl,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ creation_id: container.id }),
    },
    fetchFn
  );
  return { id: published.id, containerId: container.id };
}

// ==================== INSIGHTS ====================

export interface SocialInsightMetric {
  name: string;
  title?: string;
  period?: string;
  value: number | string | null;
}

export interface SocialInsightsResult {
  metrics: SocialInsightMetric[];
  unsupportedMetrics: string[];
  note?: string;
}

interface InsightMetricDef {
  name: string;
  title: string;
  period: string;
  metricType?: 'total_value';
}

// Supported Facebook Page Insights metrics for Meta Graph API v23.0+.
// Deprecated metrics (page_impressions_unique, page_impressions, page_fans,
// page_engaged_users) trigger "(#100) The value must be a valid insights metric"
// globally and fail the entire batch request.
export const FACEBOOK_PAGE_INSIGHT_METRICS: ReadonlyArray<InsightMetricDef> = [
  { name: 'page_total_media_view_unique', title: 'Unique Media Views', period: 'day' },
  { name: 'page_media_view', title: 'Media Views', period: 'day' },
  { name: 'page_post_engagements', title: 'Post Engagements', period: 'day' },
  { name: 'page_follows', title: 'Page Followers', period: 'day' },
];

// Supported Instagram Graph API metrics for v22.0+/v23.0+ (replaces deprecated
// impressions and profile_views metrics).
export const INSTAGRAM_GRAPH_INSIGHT_METRICS: ReadonlyArray<InsightMetricDef> = [
  { name: 'reach', title: 'Reach', period: 'day', metricType: 'total_value' },
  { name: 'views', title: 'Views', period: 'day', metricType: 'total_value' },
  { name: 'accounts_engaged', title: 'Accounts Engaged', period: 'day', metricType: 'total_value' },
  { name: 'profile_links_taps', title: 'Profile Link Taps', period: 'day', metricType: 'total_value' },
];

interface MetaInsightsApiResponse {
  data?: Array<{
    name: string;
    title?: string;
    period?: string;
    total_value?: { value?: number | string | Record<string, unknown> };
    values?: Array<{ value?: number | string | Record<string, unknown> }>;
  }>;
}

function isInvalidInsightMetricError(err: unknown): boolean {
  if (!(err instanceof MetaApiError)) return false;
  return (
    err.code === 100 &&
    /valid insights metric|unsupported metric|deprecated|does not exist|not supported|invalid metric|\bmetric\b/i.test(
      err.message
    )
  );
}

function isMetaInsightsPermissionError(err: unknown): boolean {
  if (!(err instanceof MetaApiError)) return false;
  return (
    err.code === 10 ||
    err.code === 200 ||
    err.code === 230 ||
    err.status === 403 ||
    /permission|requires|not authorized|capability/i.test(err.message)
  );
}

function normalizeInsightValue(raw: unknown): number | string | null {
  if (typeof raw === 'number' || typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') return JSON.stringify(raw);
  return null;
}

function normalizeInsightRows(
  rows: MetaInsightsApiResponse['data'],
  defs: ReadonlyArray<InsightMetricDef>,
  fallbackPeriod: string
): SocialInsightMetric[] {
  const titleByName = new Map(defs.map((d) => [d.name, d.title]));
  return (rows || []).map((m) => {
    const latest =
      m.total_value?.value !== undefined
        ? m.total_value.value
        : m.values?.[m.values.length - 1]?.value;
    return {
      name: m.name,
      title: m.title || titleByName.get(m.name) || m.name.replace(/_/g, ' '),
      period: m.period || fallbackPeriod,
      value: normalizeInsightValue(latest),
    };
  });
}

async function fetchFacebookPageCountersFallback(
  pageId: string,
  pageAccessToken: string,
  fetchFn: typeof fetch
): Promise<SocialInsightMetric[]> {
  try {
    const url = graphUrl(`/${encodeURIComponent(pageId)}`, {
      fields: 'followers_count,fan_count',
      access_token: pageAccessToken,
    });
    const profile = await metaFetchJson<{
      followers_count?: number;
      fan_count?: number;
    }>(url, { method: 'GET' }, fetchFn);

    const metrics: SocialInsightMetric[] = [];
    if (typeof profile.followers_count === 'number') {
      metrics.push({
        name: 'followers_count',
        title: 'Followers',
        period: 'lifetime',
        value: profile.followers_count,
      });
    }
    if (typeof profile.fan_count === 'number') {
      metrics.push({
        name: 'fan_count',
        title: 'Page Likes',
        period: 'lifetime',
        value: profile.fan_count,
      });
    }
    return metrics;
  } catch {
    return [];
  }
}

export async function getMetaInsightsWithFallback(
  nodeId: string,
  pageAccessToken: string,
  platform: 'facebook' | 'instagram',
  fetchFn: typeof fetch = fetch
): Promise<SocialInsightsResult> {
  const defs =
    platform === 'facebook'
      ? FACEBOOK_PAGE_INSIGHT_METRICS
      : INSTAGRAM_GRAPH_INSIGHT_METRICS;
  const period = defs[0]?.period || 'day';
  const metricType = defs.every((d) => d.metricType === 'total_value') ? 'total_value' : undefined;

  // Attempt single batch request first using current valid metrics.
  try {
    const url = graphUrl(`/${encodeURIComponent(nodeId)}/insights`, {
      metric: defs.map((d) => d.name).join(','),
      period,
      ...(metricType ? { metric_type: metricType } : {}),
      access_token: pageAccessToken,
    });
    const data = await metaFetchJson<MetaInsightsApiResponse>(url, { method: 'GET' }, fetchFn);
    return {
      metrics: normalizeInsightRows(data.data, defs, period),
      unsupportedMetrics: [],
    };
  } catch (batchErr) {
    if (!isInvalidInsightMetricError(batchErr)) {
      throw batchErr;
    }

    // Retry each metric individually so unsupported metrics never fail the whole refresh.
    const collected: SocialInsightMetric[] = [];
    const unsupportedMetrics: string[] = [];
    let firstPermErr: MetaApiError | null = null;
    let firstOtherErr: unknown = null;

    for (const def of defs) {
      try {
        const url = graphUrl(`/${encodeURIComponent(nodeId)}/insights`, {
          metric: def.name,
          period: def.period,
          ...(def.metricType ? { metric_type: def.metricType } : {}),
          access_token: pageAccessToken,
        });
        const single = await metaFetchJson<MetaInsightsApiResponse>(url, { method: 'GET' }, fetchFn);
        const rows = normalizeInsightRows(single.data, [def], def.period);
        collected.push(...rows);
      } catch (singleErr) {
        if (isInvalidInsightMetricError(singleErr)) {
          unsupportedMetrics.push(def.name);
        } else if (isMetaInsightsPermissionError(singleErr)) {
          if (!firstPermErr && singleErr instanceof MetaApiError) firstPermErr = singleErr;
        } else if (!firstOtherErr) {
          firstOtherErr = singleErr;
        }
      }
    }

    if (collected.length > 0) {
      return {
        metrics: collected,
        unsupportedMetrics,
        note:
          unsupportedMetrics.length > 0
            ? `Some metrics are not supported by this Meta Page/API version and were skipped: ${unsupportedMetrics.join(', ')}.`
            : undefined,
      };
    }

    if (firstPermErr) {
      throw firstPermErr;
    }

    // If all insights metrics were rejected as unsupported for a Facebook Page,
    // fall back to real Page node counters (never fabricated values).
    if (platform === 'facebook' && unsupportedMetrics.length > 0) {
      const counters = await fetchFacebookPageCountersFallback(nodeId, pageAccessToken, fetchFn);
      if (counters.length > 0) {
        return {
          metrics: counters,
          unsupportedMetrics,
          note: `Page Insights metrics unavailable for this API version (${unsupportedMetrics.join(', ')}). Showing live Page totals.`,
        };
      }
    }

    if (firstOtherErr) {
      throw firstOtherErr;
    }

    return {
      metrics: [],
      unsupportedMetrics,
      note:
        unsupportedMetrics.length > 0
          ? `No supported insights metrics were returned by Meta (skipped: ${unsupportedMetrics.join(', ')}).`
          : undefined,
    };
  }
}

export async function getMetaInsights(
  nodeId: string,
  pageAccessToken: string,
  platform: 'facebook' | 'instagram',
  fetchFn: typeof fetch = fetch
): Promise<SocialInsightMetric[]> {
  const result = await getMetaInsightsWithFallback(nodeId, pageAccessToken, platform, fetchFn);
  return result.metrics;
}

// ==================== WEBHOOK SIGNATURE & PARSING ====================

/**
 * Constant-time HMAC-SHA256 verification of Meta's X-Hub-Signature-256 header.
 * Returns false if rawBody, signature header, or appSecret is missing or invalid.
 */
export function verifyMetaWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  appSecret: string | undefined
): boolean {
  if (!signatureHeader || !appSecret) return false;
  if (!signatureHeader.startsWith('sha256=')) return false;
  const providedHex = signatureHeader.slice('sha256='.length).trim();
  if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) return false;

  const expectedBuf = crypto.createHmac('sha256', appSecret).update(rawBody).digest();
  const providedBuf = Buffer.from(providedHex, 'hex');
  return expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export interface MetaPulledConversationMessage {
  id: string;
  text: string;
  createdAt: string;
  senderId?: string;
  senderName?: string;
  isOutbound: boolean;
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'audio' | 'document';
  mimeType?: string;
  fileName?: string;
}

export interface MetaPulledConversation {
  id: string;
  updatedAt: string;
  partnerId?: string;
  partnerName?: string;
  partnerUsername?: string;
  messages: MetaPulledConversationMessage[];
}

export function normalizeWebhookTimestamp(rawTs: unknown): string {
  if (typeof rawTs === 'number' && Number.isFinite(rawTs) && rawTs > 0) {
    const ms = rawTs < 1e12 ? rawTs * 1000 : rawTs;
    return new Date(ms).toISOString();
  }
  if (typeof rawTs === 'string') {
    const trimmed = rawTs.trim();
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num) && num > 0) {
        const ms = num < 1e12 ? num * 1000 : num;
        return new Date(ms).toISOString();
      }
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date().toISOString();
}

export function parseMetaConversationGraphResponse(
  data: {
    data?: Array<{
      id?: string;
      updated_time?: string;
      participants?: {
        data?: Array<{ id?: string; name?: string; username?: string }>;
      };
      messages?: {
        data?: Array<{
          id?: string;
          message?: string;
          created_time?: string;
          from?: { id?: string; name?: string; username?: string };
          to?: { data?: Array<{ id?: string; name?: string; username?: string }> };
          attachments?: {
            data?: Array<{
              mime_type?: string;
              name?: string;
              file_url?: string;
              image_data?: { url?: string; preview_url?: string };
              video_data?: { url?: string };
            }>;
          };
        }>;
      };
    }>;
  },
  ownIds: Set<string>
): MetaPulledConversation[] {
  const results: MetaPulledConversation[] = [];
  for (const conv of data.data || []) {
    if (!conv.id) continue;
    const participants = conv.participants?.data || [];
    const partner = participants.find((p) => p.id && !ownIds.has(String(p.id))) || participants[0];
    let partnerId = partner?.id ? String(partner.id) : undefined;
    let partnerName = partner?.name || (partner?.username ? `@${partner.username}` : undefined);
    let partnerUsername = partner?.username;

    const msgs: MetaPulledConversationMessage[] = [];
    for (const m of conv.messages?.data || []) {
      if (!m.id) continue;
      const fromId = m.from?.id ? String(m.from.id) : undefined;
      const isOutbound = Boolean(fromId && ownIds.has(fromId));
      if (!isOutbound && fromId && !partnerId) {
        partnerId = fromId;
      }
      if (!isOutbound && !partnerName && (m.from?.name || m.from?.username)) {
        partnerName = m.from?.name || (m.from?.username ? `@${m.from.username}` : undefined);
      }
      if (!isOutbound && !partnerUsername && m.from?.username) {
        partnerUsername = m.from.username;
      }
      if (isOutbound && !partnerId && Array.isArray(m.to?.data)) {
        const toPartner = m.to!.data.find((t) => t.id && !ownIds.has(String(t.id)));
        if (toPartner?.id) {
          partnerId = String(toPartner.id);
          if (!partnerName) partnerName = toPartner.name || (toPartner.username ? `@${toPartner.username}` : undefined);
          if (!partnerUsername) partnerUsername = toPartner.username;
        }
      }

      const firstAtt = m.attachments?.data?.[0];
      const mediaUrl =
        firstAtt?.image_data?.url ||
        firstAtt?.image_data?.preview_url ||
        firstAtt?.video_data?.url ||
        firstAtt?.file_url;
      let mediaType: MetaPulledConversationMessage['mediaType'];
      if (firstAtt) {
        const mime = String(firstAtt.mime_type || '').toLowerCase();
        if (firstAtt.image_data?.url || mime.startsWith('image/')) mediaType = 'image';
        else if (firstAtt.video_data?.url || mime.startsWith('video/')) mediaType = 'video';
        else if (mime.startsWith('audio/')) mediaType = 'audio';
        else if (mediaUrl) mediaType = 'document';
      }

      const text = (m.message || '').trim() || (firstAtt && !mediaUrl ? `[${firstAtt.mime_type || 'attachment'}]` : '');
      if (!text && !mediaUrl) continue;

      msgs.push({
        id: String(m.id),
        text,
        createdAt: normalizeWebhookTimestamp(m.created_time),
        senderId: fromId,
        senderName: m.from?.name || (m.from?.username ? `@${m.from.username}` : undefined),
        isOutbound,
        mediaUrl,
        mediaType,
        mimeType: firstAtt?.mime_type,
        fileName: firstAtt?.name,
      });
    }

    msgs.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    results.push({
      id: String(conv.id),
      updatedAt: normalizeWebhookTimestamp(conv.updated_time || msgs[msgs.length - 1]?.createdAt),
      partnerId,
      partnerName,
      partnerUsername,
      messages: msgs,
    });
  }
  return results;
}

export async function fetchMetaConversations(
  nodeId: string,
  pageAccessToken: string,
  platform: 'facebook' | 'instagram',
  limit = 20,
  fetchFn: typeof fetch = fetch,
  extraOwnIds: string[] = []
): Promise<MetaPulledConversation[]> {
  const url = graphUrl(`/${encodeURIComponent(nodeId)}/conversations`, {
    ...(platform === 'instagram' ? { platform: 'instagram' } : {}),
    fields:
      'id,updated_time,participants{id,name,username},messages.limit(20){id,message,created_time,from,to,attachments{mime_type,name,file_url,image_data,video_data}}',
    limit,
    access_token: pageAccessToken,
  });
  const data = await metaFetchJson<Parameters<typeof parseMetaConversationGraphResponse>[0]>(
    url,
    { method: 'GET' },
    fetchFn
  );
  const ownIds = new Set<string>([nodeId, ...extraOwnIds].map((v) => String(v || '').trim()).filter(Boolean));
  return parseMetaConversationGraphResponse(data, ownIds);
}

export interface ParsedMetaWebhookEvent {
  platform: 'facebook' | 'instagram';
  kind: 'message' | 'comment' | 'change' | 'delivery' | 'read' | 'postback';
  providerAccountId: string;
  providerEventId: string;
  senderExternalId?: string;
  senderName?: string;
  recipientExternalId?: string;
  text?: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'audio' | 'document';
  mimeType?: string;
  fileName?: string;
  timestamp: string;
  isEcho?: boolean;
  rawField?: string;
  item?: string;
  commentId?: string;
  postId?: string;
  storyId?: string;
  isStoryReply?: boolean;
  isStoryMention?: boolean;
  mids?: string[];
  watermark?: number;
}

interface RawMetaMessagingItem {
  sender?: { id?: string; name?: string; username?: string };
  recipient?: { id?: string };
  timestamp?: number | string;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    is_unsupported?: boolean;
    reply_to?: { story?: { id?: string; url?: string } };
    attachments?: Array<{
      type?: string;
      payload?: { url?: string; title?: string };
    }>;
  };
  postback?: {
    mid?: string;
    title?: string;
    payload?: string;
  };
  delivery?: {
    mids?: string[];
    watermark?: number;
  };
  read?: {
    watermark?: number;
  };
}

function mapAttachmentInfo(firstAtt?: {
  type?: string;
  payload?: { url?: string; title?: string };
}): {
  mediaType?: ParsedMetaWebhookEvent['mediaType'];
  mimeType?: string;
  fallbackLabel?: string;
} {
  if (!firstAtt?.type) return {};
  const attType = firstAtt.type.toLowerCase();
  if (attType === 'image' || attType === 'sticker') {
    return { mediaType: 'image', mimeType: 'image/jpeg' };
  }
  if (attType === 'video' || attType === 'ig_reel' || attType === 'reel') {
    return { mediaType: 'video', mimeType: 'video/mp4' };
  }
  if (attType === 'audio') {
    return { mediaType: 'audio', mimeType: 'audio/mpeg' };
  }
  if (attType === 'file') {
    return { mediaType: 'document', mimeType: 'application/octet-stream' };
  }
  if (attType === 'story_mention' || attType === 'share' || attType === 'media_share') {
    return {
      mediaType: firstAtt.payload?.url ? 'image' : undefined,
      mimeType: firstAtt.payload?.url ? 'image/jpeg' : undefined,
      fallbackLabel: `[${attType}]`,
    };
  }
  return {
    mediaType: firstAtt.payload?.url ? 'document' : undefined,
    mimeType: firstAtt.payload?.url ? 'application/octet-stream' : undefined,
    fallbackLabel: `[${attType}]`,
  };
}

function parseMetaMessagingItem(
  platform: 'facebook' | 'instagram',
  entryId: string,
  m: RawMetaMessagingItem,
  rawField?: string
): ParsedMetaWebhookEvent | null {
  const senderId = m.sender?.id ? String(m.sender.id) : '';
  const senderName = m.sender?.name || m.sender?.username || undefined;
  const recipientId = m.recipient?.id ? String(m.recipient.id) : '';
  const ts = normalizeWebhookTimestamp(m.timestamp);

  if (m.delivery && (Array.isArray(m.delivery.mids) || typeof m.delivery.watermark === 'number')) {
    const evKey = m.delivery.mids?.length
      ? m.delivery.mids.join(',')
      : String(m.delivery.watermark || m.timestamp || Date.now());
    return {
      platform,
      kind: 'delivery',
      providerAccountId: entryId,
      providerEventId: `delivery:${senderId}:${evKey}`,
      senderExternalId: senderId || undefined,
      recipientExternalId: recipientId || undefined,
      mids: Array.isArray(m.delivery.mids) ? m.delivery.mids.filter(Boolean) : undefined,
      watermark: typeof m.delivery.watermark === 'number' ? m.delivery.watermark : undefined,
      timestamp: ts,
      rawField,
    };
  }

  if (m.read && typeof m.read.watermark === 'number') {
    return {
      platform,
      kind: 'read',
      providerAccountId: entryId,
      providerEventId: `read:${senderId}:${m.read.watermark}`,
      senderExternalId: senderId || undefined,
      recipientExternalId: recipientId || undefined,
      watermark: m.read.watermark,
      timestamp: ts,
      rawField,
    };
  }

  if (m.postback && (m.postback.title || m.postback.payload)) {
    const pid = m.postback.mid || `${entryId}:${senderId}:${m.timestamp || Date.now()}`;
    return {
      platform,
      kind: 'postback',
      providerAccountId: entryId,
      providerEventId: `postback:${pid}`,
      senderExternalId: senderId || undefined,
      senderName,
      recipientExternalId: recipientId || undefined,
      text: m.postback.title || m.postback.payload || '',
      timestamp: ts,
      rawField,
    };
  }

  if (!m.message) return null;
  const mid = m.message.mid || `${entryId}:${senderId}:${m.timestamp || Date.now()}`;
  const firstAtt = m.message.attachments?.[0];
  const attInfo = mapAttachmentInfo(firstAtt);
  const text =
    m.message.text ||
    attInfo.fallbackLabel ||
    (m.message.is_unsupported ? '[Unsupported message type]' : '');

  return {
    platform,
    kind: 'message',
    providerAccountId: entryId,
    providerEventId: `msg:${mid}`,
    senderExternalId: senderId || undefined,
    senderName,
    recipientExternalId: recipientId || undefined,
    text,
    mediaUrl: firstAtt?.payload?.url,
    mediaType: attInfo.mediaType,
    mimeType: attInfo.mimeType,
    fileName: firstAtt?.payload?.title || undefined,
    timestamp: ts,
    isEcho: Boolean(m.message.is_echo),
    storyId: m.message.reply_to?.story?.id || undefined,
    isStoryReply: Boolean(m.message.reply_to?.story),
    isStoryMention: firstAtt?.type === 'story_mention',
    rawField,
  };
}

export function parseMetaWebhookPayload(payload: unknown): ParsedMetaWebhookEvent[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as {
    object?: string;
    entry?: Array<{
      id?: string;
      time?: number | string;
      messaging?: RawMetaMessagingItem[];
      standby?: RawMetaMessagingItem[];
      changes?: Array<{
        field?: string;
        value?: Record<string, unknown>;
      }>;
    }>;
  };

  const objectName = String(root.object || '').trim().toLowerCase();
  const platform: 'facebook' | 'instagram' | null =
    objectName === 'instagram' ? 'instagram' : objectName === 'page' ? 'facebook' : null;
  if (!platform || !Array.isArray(root.entry)) return [];

  const events: ParsedMetaWebhookEvent[] = [];

  for (const entry of root.entry) {
    const entryId = String(entry.id || '').trim();
    if (!entryId) continue;

    if (Array.isArray(entry.messaging)) {
      for (const m of entry.messaging) {
        const parsed = parseMetaMessagingItem(platform, entryId, m, 'messaging');
        if (parsed) events.push(parsed);
      }
    }

    if (Array.isArray(entry.standby)) {
      for (const m of entry.standby) {
        const parsed = parseMetaMessagingItem(platform, entryId, m, 'standby');
        if (parsed) events.push(parsed);
      }
    }

    if (Array.isArray(entry.changes)) {
      for (const ch of entry.changes) {
        const val = (ch.value || {}) as Record<string, unknown>;
        const field = String(ch.field || 'change');

        // Instagram / Meta Messenger webhooks delivered inside entry[].changes[] (field: "messages", "messaging_postbacks", "messaging_seen", etc.)
        if (
          field === 'messages' ||
          field === 'messaging_postbacks' ||
          field === 'messaging_seen' ||
          field === 'messaging_handover' ||
          field === 'standby'
        ) {
          if (Array.isArray((val as { messaging?: unknown }).messaging)) {
            for (const nested of (val as { messaging: RawMetaMessagingItem[] }).messaging) {
              const parsed = parseMetaMessagingItem(platform, entryId, nested, field);
              if (parsed) events.push(parsed);
            }
            continue;
          }
          const singleItem = val as unknown as RawMetaMessagingItem;
          const parsed = parseMetaMessagingItem(platform, entryId, singleItem, field);
          if (parsed) {
            events.push(parsed);
            continue;
          }
        }

        const typedVal = val as {
          item?: string;
          comment_id?: string;
          post_id?: string;
          media_id?: string;
          media?: { id?: string };
          id?: string;
          message?: string;
          text?: string;
          from?: { id?: string; name?: string; username?: string };
          created_time?: number | string;
        };
        const isComment = field === 'comments' || typedVal.item === 'comment';
        const commentId = typedVal.comment_id || (isComment ? typedVal.id : undefined);
        const postId =
          typedVal.post_id || typedVal.media_id || typedVal.media?.id || (!isComment ? typedVal.id : undefined);
        const evId =
          typedVal.comment_id ||
          typedVal.id ||
          typedVal.post_id ||
          typedVal.media_id ||
          crypto
            .createHash('sha256')
            .update(`${entryId}:${field}:${JSON.stringify(val)}`)
            .digest('hex')
            .slice(0, 24);
        events.push({
          platform,
          kind: isComment ? 'comment' : 'change',
          providerAccountId: entryId,
          providerEventId: `${field}:${evId}`,
          senderExternalId: typedVal.from?.id,
          senderName: typedVal.from?.name || typedVal.from?.username,
          text: typedVal.message || typedVal.text,
          timestamp: normalizeWebhookTimestamp(typedVal.created_time ?? entry.time),
          rawField: field,
          item: typedVal.item,
          commentId: commentId ? String(commentId) : undefined,
          postId: postId ? String(postId) : undefined,
        });
      }
    }
  }

  return events;
}
