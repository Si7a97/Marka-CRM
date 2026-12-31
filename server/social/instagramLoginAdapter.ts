import { getInstagramLoginConfig, INSTAGRAM_GRAPH_BASE } from './socialConfig.ts';
import {
  MetaApiError,
  parseMetaConversationGraphResponse,
  type MetaAttachmentType,
  type MetaPulledConversation,
} from './metaAdapter.ts';

/**
 * Dedicated adapter for the official "Instagram API with Instagram Login".
 *
 * Strictly calls `https://graph.instagram.com` using Instagram User Access Tokens.
 * Never depends on Facebook Pages, `/me/accounts`, or `graph.facebook.com`.
 */

async function igFetchJson<T>(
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
      data?.error?.message || `Instagram Login API error (HTTP ${res.status})`,
      res.status,
      data?.error?.code,
      data?.error?.error_subcode
    );
  }
  return data;
}

function igUrl(path: string, params: Record<string, string | number | undefined> = {}): string {
  const version = getInstagramLoginConfig().graphVersion;
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${INSTAGRAM_GRAPH_BASE}/${version}${cleanPath}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  }
  return url.toString();
}

export interface InstagramLoginProfile {
  /** Professional IG account ID used in webhooks (`entry[].id`). */
  userId: string;
  /** App-scoped IG user ID returned as `id` by graph.instagram.com/me. */
  appScopedId: string;
  username?: string;
  name?: string;
  accountType?: string;
  profilePictureUrl?: string;
  mediaCount?: number;
  followersCount?: number;
  followsCount?: number;
}

export async function getInstagramLoginProfile(
  accessToken: string,
  fetchFn: typeof fetch = fetch
): Promise<InstagramLoginProfile> {
  const url = igUrl('/me', {
    fields: 'id,user_id,username,name,account_type,profile_picture_url,media_count,followers_count,follows_count',
    access_token: accessToken,
  });
  const data = await igFetchJson<{
    id?: string;
    user_id?: string;
    username?: string;
    name?: string;
    account_type?: string;
    profile_picture_url?: string;
    media_count?: number;
    followers_count?: number;
    follows_count?: number;
  }>(url, { method: 'GET' }, fetchFn);

  const appScopedId = String(data.id || data.user_id || '');
  const userId = String(data.user_id || data.id || '');
  if (!userId) {
    throw new MetaApiError('Instagram Login profile did not return a user ID.', 400);
  }

  return {
    userId,
    appScopedId,
    username: data.username,
    name: data.name || data.username,
    accountType: data.account_type,
    profilePictureUrl: data.profile_picture_url,
    mediaCount: typeof data.media_count === 'number' ? data.media_count : undefined,
    followersCount: typeof data.followers_count === 'number' ? data.followers_count : undefined,
    followsCount: typeof data.follows_count === 'number' ? data.follows_count : undefined,
  };
}

export interface InstagramLoginMediaItem {
  id: string;
  caption?: string;
  mediaUrl?: string;
  permalink?: string;
  mediaType?: string;
  createdAt?: string;
  likeCount?: number;
  commentCount?: number;
}

export async function listInstagramLoginMedia(
  accessToken: string,
  limit = 12,
  fetchFn: typeof fetch = fetch
): Promise<InstagramLoginMediaItem[]> {
  const url = igUrl('/me/media', {
    fields: 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count',
    limit,
    access_token: accessToken,
  });
  const data = await igFetchJson<{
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

async function waitForInstagramContainer(
  creationId: string,
  accessToken: string,
  fetchFn: typeof fetch = fetch,
  maxAttempts = 12
): Promise<void> {
  for (let i = 0; i < maxAttempts; i++) {
    const statusUrl = igUrl(`/${creationId}`, {
      fields: 'status_code,status',
      access_token: accessToken,
    });
    const status = await igFetchJson<{ status_code?: string; status?: string }>(
      statusUrl,
      { method: 'GET' },
      fetchFn
    );
    const code = String(status.status_code || '').toUpperCase();
    if (!code || code === 'FINISHED' || code === 'PUBLISHED') return;
    if (code === 'ERROR' || code === 'EXPIRED') {
      throw new MetaApiError(
        `Instagram media processing failed (${status.status || code}).`,
        400
      );
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

export async function publishInstagramLoginMedia(
  accessToken: string,
  input: { imageUrl?: string; videoUrl?: string; caption?: string; mediaType?: 'IMAGE' | 'REELS' | 'STORIES' },
  fetchFn: typeof fetch = fetch
): Promise<{ id: string; containerId: string; permalink?: string }> {
  const isStory = input.mediaType === 'STORIES';
  const isVideo = Boolean(input.videoUrl) || input.mediaType === 'REELS';
  if (!isVideo && !input.imageUrl) {
    throw new MetaApiError('Instagram publishing requires a public imageUrl or videoUrl.', 400);
  }

  const createBody = new URLSearchParams();
  if (isStory) {
    createBody.set('media_type', 'STORIES');
    if (input.videoUrl) createBody.set('video_url', input.videoUrl);
    else createBody.set('image_url', input.imageUrl!);
  } else if (isVideo) {
    createBody.set('media_type', 'REELS');
    createBody.set('video_url', input.videoUrl!);
  } else {
    createBody.set('image_url', input.imageUrl!);
  }
  if (!isStory && input.caption) createBody.set('caption', input.caption);
  createBody.set('access_token', accessToken);

  const created = await igFetchJson<{ id: string }>(
    igUrl('/me/media'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: createBody.toString(),
    },
    fetchFn
  );

  // Videos/Reels require processing before media_publish succeeds.
  if (isVideo) {
    await waitForInstagramContainer(created.id, accessToken, fetchFn);
  }

  const pubBody = new URLSearchParams();
  pubBody.set('creation_id', created.id);
  pubBody.set('access_token', accessToken);

  const published = await igFetchJson<{ id: string }>(
    igUrl('/me/media_publish'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: pubBody.toString(),
    },
    fetchFn
  );

  // Best-effort permalink lookup for Publishing History.
  let permalink: string | undefined;
  try {
    const info = await igFetchJson<{ permalink?: string }>(
      igUrl(`/${published.id}`, { fields: 'permalink', access_token: accessToken }),
      { method: 'GET' },
      fetchFn
    );
    permalink = info.permalink;
  } catch {
    permalink = undefined;
  }

  return { id: published.id, containerId: created.id, permalink };
}

export interface InstagramLoginComment {
  id: string;
  objectId: string;
  authorName?: string;
  authorId?: string;
  text: string;
  createdAt?: string;
}

export interface InstagramLoginThreadedComment extends InstagramLoginComment {
  likeCount?: number;
  isHidden?: boolean;
  parentId?: string;
  replies: InstagramLoginThreadedComment[];
}

export async function listInstagramLoginCommentsPaginated(
  mediaId: string,
  accessToken: string,
  options: { limit?: number; after?: string } = {},
  fetchFn: typeof fetch = fetch
): Promise<{ comments: InstagramLoginThreadedComment[]; nextCursor?: string }> {
  type RawIgComment = {
    id: string;
    text?: string;
    username?: string;
    timestamp?: string;
    from?: { id?: string; username?: string };
    like_count?: number;
    hidden?: boolean;
    replies?: { data?: RawIgComment[] };
  };

  let data: { data?: RawIgComment[]; paging?: { cursors?: { after?: string }; next?: string } };
  try {
    const url = igUrl(`/${mediaId}/comments`, {
      fields:
        'id,text,username,timestamp,from,like_count,hidden,replies.limit(10){id,text,username,timestamp,from,like_count,hidden}',
      limit: options.limit ?? 25,
      ...(options.after ? { after: options.after } : {}),
      access_token: accessToken,
    });
    data = await igFetchJson(url, { method: 'GET' }, fetchFn);
  } catch {
    const url = igUrl(`/${mediaId}/comments`, {
      fields: 'id,text,username,timestamp,from',
      limit: options.limit ?? 25,
      ...(options.after ? { after: options.after } : {}),
      access_token: accessToken,
    });
    data = await igFetchJson(url, { method: 'GET' }, fetchFn);
  }

  const mapNode = (c: RawIgComment, parentId?: string): InstagramLoginThreadedComment => ({
    id: c.id,
    objectId: mediaId,
    parentId,
    authorName: c.username || c.from?.username,
    authorId: c.from?.id,
    text: c.text || '',
    createdAt: c.timestamp,
    likeCount: typeof c.like_count === 'number' ? c.like_count : undefined,
    isHidden: Boolean(c.hidden),
    replies: parentId ? [] : (c.replies?.data || []).map((r) => mapNode(r, c.id)),
  });

  return {
    comments: (data.data || []).map((c) => mapNode(c)),
    nextCursor: data.paging?.next ? data.paging?.cursors?.after : undefined,
  };
}

export async function listInstagramLoginComments(
  mediaId: string,
  accessToken: string,
  limit = 25,
  fetchFn: typeof fetch = fetch
): Promise<InstagramLoginComment[]> {
  const result = await listInstagramLoginCommentsPaginated(mediaId, accessToken, { limit }, fetchFn);
  return result.comments;
}

export async function replyToInstagramLoginComment(
  commentId: string,
  accessToken: string,
  message: string,
  fetchFn: typeof fetch = fetch
): Promise<{ id: string }> {
  const body = new URLSearchParams();
  body.set('message', message);
  body.set('access_token', accessToken);

  return igFetchJson<{ id: string }>(
    igUrl(`/${commentId}/replies`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
    fetchFn
  );
}

export async function setInstagramLoginCommentHidden(
  commentId: string,
  accessToken: string,
  hide: boolean,
  fetchFn: typeof fetch = fetch
): Promise<{ success: boolean }> {
  const body = new URLSearchParams();
  body.set('hide', hide ? 'true' : 'false');
  body.set('access_token', accessToken);

  const data = await igFetchJson<{ success?: boolean }>(
    igUrl(`/${commentId}`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
    fetchFn
  );
  return { success: data.success !== false };
}

export async function sendInstagramLoginPrivateCommentReply(
  commentId: string,
  accessToken: string,
  message: string,
  fetchFn: typeof fetch = fetch
): Promise<{ messageId?: string; recipientId?: string }> {
  const res = await igFetchJson<{ message_id?: string; recipient_id?: string }>(
    igUrl('/me/messages'),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        recipient: { comment_id: commentId },
        message: { text: message },
      }),
    },
    fetchFn
  );
  return { messageId: res.message_id, recipientId: res.recipient_id };
}

export interface InstagramLoginInsightMetric {
  name: string;
  title?: string;
  period?: string;
  value: number | string | null;
}

export async function getInstagramLoginInsights(
  igUserId: string,
  accessToken: string,
  fetchFn: typeof fetch = fetch
): Promise<{ metrics: InstagramLoginInsightMetric[]; note?: string }> {
  // Prefer modern Instagram Login metrics (views, reach, accounts_engaged, profile_links_taps).
  const candidateSets: Array<{ metrics: string; period: string; metricType?: string }> = [
    { metrics: 'reach,views,accounts_engaged,profile_links_taps', period: 'day', metricType: 'total_value' },
    { metrics: 'reach,views', period: 'day' },
    { metrics: 'reach', period: 'day' },
  ];

  let lastErr: unknown;
  for (const candidate of candidateSets) {
    try {
      const url = igUrl(`/${igUserId}/insights`, {
        metric: candidate.metrics,
        period: candidate.period,
        ...(candidate.metricType ? { metric_type: candidate.metricType } : {}),
        access_token: accessToken,
      });
      const data = await igFetchJson<{
        data?: Array<{
          name: string;
          title?: string;
          period?: string;
          total_value?: { value?: number | string };
          values?: Array<{ value?: number | string }>;
        }>;
      }>(url, { method: 'GET' }, fetchFn);

      const metrics = (data.data || []).map((m) => ({
        name: m.name,
        title: m.title || m.name.replace(/_/g, ' '),
        period: m.period || candidate.period,
        value: m.total_value?.value ?? m.values?.[m.values.length - 1]?.value ?? null,
      }));
      return { metrics };
    } catch (err) {
      lastErr = err;
    }
  }

  // Fallback to real profile counters so the UI honestly reports account stats when insights are restricted.
  const profile = await getInstagramLoginProfile(accessToken, fetchFn).catch(() => null);
  if (profile) {
    const fallback: InstagramLoginInsightMetric[] = [];
    if (typeof profile.followersCount === 'number') {
      fallback.push({ name: 'followers_count', title: 'Followers', period: 'lifetime', value: profile.followersCount });
    }
    if (typeof profile.followsCount === 'number') {
      fallback.push({ name: 'follows_count', title: 'Following', period: 'lifetime', value: profile.followsCount });
    }
    if (typeof profile.mediaCount === 'number') {
      fallback.push({ name: 'media_count', title: 'Media Posts', period: 'lifetime', value: profile.mediaCount });
    }
    if (fallback.length > 0) {
      return {
        metrics: fallback,
        note: `Advanced Instagram Insights unavailable (${lastErr instanceof Error ? lastErr.message : 'permission/metric restriction'}). Showing profile totals.`,
      };
    }
  }
  throw lastErr instanceof Error ? lastErr : new MetaApiError('Instagram Login insights unavailable.', 400);
}

export async function sendInstagramLoginMessage(
  accessToken: string,
  recipientIgsid: string,
  text: string,
  fetchFn: typeof fetch = fetch,
  attachment?: { type: MetaAttachmentType; url: string }
): Promise<{ messageId?: string; recipientId?: string }> {
  const messagePayload = attachment
    ? { attachment: { type: attachment.type, payload: { url: attachment.url } } }
    : { text };

  const res = await igFetchJson<{ message_id?: string; recipient_id?: string }>(
    igUrl('/me/messages'),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        recipient: { id: recipientIgsid },
        message: messagePayload,
      }),
    },
    fetchFn
  );
  return { messageId: res.message_id, recipientId: res.recipient_id };
}

export async function fetchInstagramLoginSenderProfile(
  senderIgsid: string,
  accessToken: string,
  fetchFn: typeof fetch = fetch
): Promise<{ name?: string; username?: string; avatarUrl?: string } | null> {
  try {
    const url = igUrl(`/${senderIgsid}`, {
      fields: 'name,username,profile_pic',
      access_token: accessToken,
    });
    const data = await igFetchJson<{
      name?: string;
      username?: string;
      profile_pic?: string;
    }>(url, { method: 'GET' }, fetchFn);
    return {
      name: data.name || (data.username ? `@${data.username}` : undefined),
      username: data.username,
      avatarUrl: data.profile_pic,
    };
  } catch {
    return null;
  }
}

export async function subscribeInstagramLoginWebhooks(
  accessToken: string,
  fields: string[] = ['messages', 'comments', 'messaging_postbacks', 'messaging_seen'],
  fetchFn: typeof fetch = fetch
): Promise<{ success: boolean }> {
  const body = new URLSearchParams();
  body.set('subscribed_fields', fields.join(','));
  body.set('access_token', accessToken);
  return igFetchJson<{ success: boolean }>(
    igUrl('/me/subscribed_apps'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
    fetchFn
  );
}

export async function fetchInstagramLoginConversations(
  accessToken: string,
  ownIds: string[],
  limit = 20,
  fetchFn: typeof fetch = fetch
): Promise<MetaPulledConversation[]> {
  const url = igUrl('/me/conversations', {
    platform: 'instagram',
    fields:
      'id,updated_time,participants{id,name,username},messages.limit(20){id,message,created_time,from,to,attachments{mime_type,name,file_url,image_data,video_data}}',
    limit,
    access_token: accessToken,
  });
  const data = await igFetchJson<Parameters<typeof parseMetaConversationGraphResponse>[0]>(
    url,
    { method: 'GET' },
    fetchFn
  );
  const idSet = new Set<string>(ownIds.map((v) => String(v || '').trim()).filter(Boolean));
  return parseMetaConversationGraphResponse(data, idSet);
}

export function formatInstagramLoginError(err: unknown): string {
  if (!(err instanceof MetaApiError)) {
    return err instanceof Error ? err.message : 'Instagram Login request failed.';
  }
  const msg = err.message || '';
  if (err.code === 190 || err.status === 401) {
    return `Instagram Login token expired or revoked (${msg}). Reconnect the Instagram account.`;
  }
  if (err.code === 10 || err.code === 200 || err.code === 230 || /permission/i.test(msg)) {
    return `Instagram Login permission missing (${msg}). Verify instagram_business_* permissions and App Review status.`;
  }
  if (err.subcode === 2534022 || /24\s*hour|outside.*window/i.test(msg)) {
    return 'Cannot send message: outside the 24-hour customer messaging window.';
  }
  return msg;
}
