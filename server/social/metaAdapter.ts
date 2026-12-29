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
}

export async function listFacebookPagePosts(
  pageId: string,
  pageAccessToken: string,
  limit = 15,
  fetchFn: typeof fetch = fetch
): Promise<SocialPostSummary[]> {
  const url = graphUrl(`/${encodeURIComponent(pageId)}/posts`, {
    fields: 'id,message,created_time,permalink_url,full_picture',
    limit,
    access_token: pageAccessToken,
  });
  const data = await metaFetchJson<{
    data?: Array<{
      id: string;
      message?: string;
      created_time?: string;
      permalink_url?: string;
      full_picture?: string;
    }>;
  }>(url, { method: 'GET' }, fetchFn);

  return (data.data || []).map((p) => ({
    id: p.id,
    caption: p.message,
    mediaUrl: p.full_picture,
    permalink: p.permalink_url,
    mediaType: p.full_picture ? 'IMAGE' : 'TEXT',
    createdAt: p.created_time,
  }));
}

export async function publishFacebookPagePost(
  pageId: string,
  pageAccessToken: string,
  input: { message?: string; imageUrl?: string; link?: string },
  fetchFn: typeof fetch = fetch
): Promise<{ id: string }> {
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

export async function publishFacebookPageMultiPhoto(
  pageId: string,
  pageAccessToken: string,
  input: { imageUrls: string[]; message?: string },
  fetchFn: typeof fetch = fetch
): Promise<{ id: string }> {
  if (input.imageUrls.length === 0) {
    throw new Error('At least one image URL is required.');
  }
  if (input.imageUrls.length === 1) {
    return publishFacebookPagePost(
      pageId,
      pageAccessToken,
      { message: input.message, imageUrl: input.imageUrls[0] },
      fetchFn
    );
  }
  const uploadedIds: string[] = [];
  for (const imgUrl of input.imageUrls.slice(0, 10)) {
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

export async function listMetaComments(
  objectId: string,
  pageAccessToken: string,
  platform: 'facebook' | 'instagram',
  limit = 25,
  fetchFn: typeof fetch = fetch
): Promise<SocialCommentSummary[]> {
  const fields = platform === 'facebook' ? 'id,message,created_time,from{id,name}' : 'id,text,timestamp,username,from{id,username}';
  const url = graphUrl(`/${encodeURIComponent(objectId)}/comments`, {
    fields,
    limit,
    access_token: pageAccessToken,
  });
  const data = await metaFetchJson<{
    data?: Array<{
      id: string;
      message?: string;
      text?: string;
      created_time?: string;
      timestamp?: string;
      username?: string;
      from?: { id?: string; name?: string; username?: string };
    }>;
  }>(url, { method: 'GET' }, fetchFn);

  return (data.data || []).map((c) => ({
    id: c.id,
    objectId,
    authorId: c.from?.id,
    authorName: c.from?.name || c.from?.username || c.username,
    text: c.message || c.text || '',
    createdAt: c.created_time || c.timestamp,
  }));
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
  mids?: string[];
  watermark?: number;
}

export function parseMetaWebhookPayload(payload: unknown): ParsedMetaWebhookEvent[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as {
    object?: string;
    entry?: Array<{
      id?: string;
      time?: number;
      messaging?: Array<{
        sender?: { id?: string };
        recipient?: { id?: string };
        timestamp?: number;
        message?: {
          mid?: string;
          text?: string;
          is_echo?: boolean;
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
      }>;
      changes?: Array<{
        field?: string;
        value?: {
          item?: string;
          comment_id?: string;
          post_id?: string;
          media_id?: string;
          id?: string;
          message?: string;
          text?: string;
          from?: { id?: string; name?: string; username?: string };
          created_time?: number;
        };
      }>;
    }>;
  };

  const platform: 'facebook' | 'instagram' | null =
    root.object === 'instagram' ? 'instagram' : root.object === 'page' ? 'facebook' : null;
  if (!platform || !Array.isArray(root.entry)) return [];

  const events: ParsedMetaWebhookEvent[] = [];

  for (const entry of root.entry) {
    const entryId = String(entry.id || '');
    if (!entryId) continue;

    if (Array.isArray(entry.messaging)) {
      for (const m of entry.messaging) {
        const senderId = m.sender?.id || '';
        const recipientId = m.recipient?.id || '';
        const ts = m.timestamp ? new Date(m.timestamp).toISOString() : new Date().toISOString();

        if (m.delivery && (Array.isArray(m.delivery.mids) || typeof m.delivery.watermark === 'number')) {
          const evKey = m.delivery.mids?.length
            ? m.delivery.mids.join(',')
            : String(m.delivery.watermark || m.timestamp || Date.now());
          events.push({
            platform,
            kind: 'delivery',
            providerAccountId: entryId,
            providerEventId: `delivery:${senderId}:${evKey}`,
            senderExternalId: senderId || undefined,
            recipientExternalId: recipientId || undefined,
            mids: Array.isArray(m.delivery.mids) ? m.delivery.mids.filter(Boolean) : undefined,
            watermark: typeof m.delivery.watermark === 'number' ? m.delivery.watermark : undefined,
            timestamp: ts,
          });
          continue;
        }

        if (m.read && typeof m.read.watermark === 'number') {
          events.push({
            platform,
            kind: 'read',
            providerAccountId: entryId,
            providerEventId: `read:${senderId}:${m.read.watermark}`,
            senderExternalId: senderId || undefined,
            recipientExternalId: recipientId || undefined,
            watermark: m.read.watermark,
            timestamp: ts,
          });
          continue;
        }

        if (m.postback && (m.postback.title || m.postback.payload)) {
          const pid = m.postback.mid || `${entryId}:${senderId}:${m.timestamp || Date.now()}`;
          events.push({
            platform,
            kind: 'postback',
            providerAccountId: entryId,
            providerEventId: `postback:${pid}`,
            senderExternalId: senderId || undefined,
            recipientExternalId: recipientId || undefined,
            text: m.postback.title || m.postback.payload || '',
            timestamp: ts,
          });
          continue;
        }

        if (!m.message) continue;
        const mid = m.message.mid || `${entryId}:${senderId}:${m.timestamp || Date.now()}`;
        const firstAtt = m.message.attachments?.[0];
        let mediaType: ParsedMetaWebhookEvent['mediaType'];
        let mimeType: string | undefined;
        if (firstAtt?.type === 'image') {
          mediaType = 'image';
          mimeType = 'image/jpeg';
        } else if (firstAtt?.type === 'video') {
          mediaType = 'video';
          mimeType = 'video/mp4';
        } else if (firstAtt?.type === 'audio') {
          mediaType = 'audio';
          mimeType = 'audio/mpeg';
        } else if (firstAtt?.type === 'file') {
          mediaType = 'document';
          mimeType = 'application/octet-stream';
        }

        events.push({
          platform,
          kind: 'message',
          providerAccountId: entryId,
          providerEventId: `msg:${mid}`,
          senderExternalId: senderId || undefined,
          recipientExternalId: recipientId || undefined,
          text: m.message.text || (firstAtt ? '' : ''),
          mediaUrl: firstAtt?.payload?.url,
          mediaType,
          mimeType,
          fileName: firstAtt?.payload?.title || undefined,
          timestamp: ts,
          isEcho: Boolean(m.message.is_echo),
        });
      }
    }

    if (Array.isArray(entry.changes)) {
      for (const ch of entry.changes) {
        const val = ch.value || {};
        const field = ch.field || 'change';
        const isComment = field === 'comments' || val.item === 'comment';
        const evId =
          val.comment_id ||
          val.id ||
          val.post_id ||
          val.media_id ||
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
          senderExternalId: val.from?.id,
          senderName: val.from?.name || val.from?.username,
          text: val.message || val.text,
          timestamp: val.created_time ? new Date(val.created_time * 1000).toISOString() : new Date().toISOString(),
          rawField: field,
        });
      }
    }
  }

  return events;
}
