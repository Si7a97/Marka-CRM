import { YOUTUBE_ANALYTICS_BASE, YOUTUBE_API_BASE, YOUTUBE_UPLOAD_BASE } from './socialConfig.ts';

/**
 * Official YouTube Data API v3 & YouTube Analytics API v2 adapter.
 *
 * Supported official endpoints:
 * - Channels:        GET  https://www.googleapis.com/youtube/v3/channels
 * - Playlist items:  GET  https://www.googleapis.com/youtube/v3/playlistItems
 * - Videos:          GET  https://www.googleapis.com/youtube/v3/videos
 * - Categories:      GET  https://www.googleapis.com/youtube/v3/videoCategories
 * - Resumable upload:POST https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status
 * - Thumbnail:       POST https://www.googleapis.com/upload/youtube/v3/thumbnails/set
 * - Comment threads: GET/POST https://www.googleapis.com/youtube/v3/commentThreads
 * - Comment replies: GET/POST https://www.googleapis.com/youtube/v3/comments
 * - Moderation:      POST https://www.googleapis.com/youtube/v3/comments/setModerationStatus
 * - Analytics:       GET  https://youtubeanalytics.googleapis.com/v2/reports
 *
 * Note: YouTube Data API v3 does NOT support liking comments or direct messaging.
 * Those capabilities are never simulated.
 */

export class YouTubeApiError extends Error {
  status: number;
  reason?: string;
  isRetryable: boolean;

  constructor(message: string, status: number, reason?: string) {
    super(message);
    this.name = 'YouTubeApiError';
    this.status = status;
    this.reason = reason;
    this.isRetryable =
      status === 429 ||
      status === 500 ||
      status === 502 ||
      status === 503 ||
      status === 504 ||
      reason === 'backendError' ||
      reason === 'rateLimitExceeded';
  }
}

interface GoogleApiErrorEnvelope {
  error?: {
    code?: number;
    message?: string;
    errors?: Array<{ reason?: string; message?: string; domain?: string }>;
  };
}

function parseGoogleError(json: GoogleApiErrorEnvelope, status: number, fallback: string): YouTubeApiError {
  const err = json?.error;
  const firstReason = err?.errors?.[0]?.reason;
  const msg = err?.message || err?.errors?.[0]?.message || fallback;
  return new YouTubeApiError(msg, status, firstReason);
}

export function isYouTubeAuthError(err: unknown): boolean {
  if (err instanceof YouTubeApiError) {
    return (
      err.status === 401 ||
      err.reason === 'authError' ||
      err.reason === 'invalidCredentials' ||
      err.reason === 'unauthorized'
    );
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /invalid_grant|unauthorized|invalid credentials|token has been expired or revoked/i.test(msg);
}

export function isYouTubeScopeError(err: unknown): boolean {
  if (err instanceof YouTubeApiError) {
    return (
      err.status === 403 &&
      (err.reason === 'insufficientPermissions' ||
        err.reason === 'forbidden' ||
        /insufficient authentication scopes|insufficient permission/i.test(err.message))
    );
  }
  return false;
}

async function ytFetchJson<T>(
  url: string,
  accessToken: string,
  init: RequestInit = {},
  fetchFn: typeof fetch = fetch
): Promise<T> {
  const res = await fetchFn(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let json: unknown = {};
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { error: { message: text.slice(0, 300) } };
    }
  }
  if (!res.ok) {
    throw parseGoogleError(
      json as GoogleApiErrorEnvelope,
      res.status,
      `YouTube API request failed (HTTP ${res.status}).`
    );
  }
  return json as T;
}

export interface YouTubeChannelProfile {
  channelId: string;
  title: string;
  description?: string;
  customUrl?: string;
  avatarUrl?: string;
  uploadsPlaylistId?: string;
  subscriberCount?: number;
  videoCount?: number;
  viewCount?: number;
  country?: string;
}

export async function listYouTubeChannels(
  accessToken: string,
  fetchFn: typeof fetch = fetch
): Promise<YouTubeChannelProfile[]> {
  const url = `${YOUTUBE_API_BASE}/channels?part=snippet,statistics,contentDetails&mine=true&maxResults=50`;
  const data = await ytFetchJson<{
    items?: Array<{
      id: string;
      snippet?: {
        title?: string;
        description?: string;
        customUrl?: string;
        country?: string;
        thumbnails?: { high?: { url?: string }; medium?: { url?: string }; default?: { url?: string } };
      };
      statistics?: {
        subscriberCount?: string;
        videoCount?: string;
        viewCount?: string;
      };
      contentDetails?: {
        relatedPlaylists?: { uploads?: string };
      };
    }>;
  }>(url, accessToken, { method: 'GET' }, fetchFn);

  return (data.items || []).map((ch) => ({
    channelId: ch.id,
    title: ch.snippet?.title || `YouTube Channel ${ch.id}`,
    description: ch.snippet?.description,
    customUrl: ch.snippet?.customUrl?.replace(/^@/, ''),
    avatarUrl:
      ch.snippet?.thumbnails?.high?.url ||
      ch.snippet?.thumbnails?.medium?.url ||
      ch.snippet?.thumbnails?.default?.url,
    uploadsPlaylistId: ch.contentDetails?.relatedPlaylists?.uploads,
    subscriberCount:
      ch.statistics?.subscriberCount !== undefined ? Number(ch.statistics.subscriberCount) : undefined,
    videoCount: ch.statistics?.videoCount !== undefined ? Number(ch.statistics.videoCount) : undefined,
    viewCount: ch.statistics?.viewCount !== undefined ? Number(ch.statistics.viewCount) : undefined,
    country: ch.snippet?.country,
  }));
}

export interface YouTubeVideoSummary {
  id: string;
  title: string;
  description?: string;
  caption?: string;
  mediaUrl?: string;
  thumbnailUrl?: string;
  permalink: string;
  mediaType: 'VIDEO';
  createdAt?: string;
  publishedAt?: string;
  publishAt?: string;
  privacyStatus?: string;
  uploadStatus?: string;
  processingStatus?: string;
  tags?: string[];
  categoryId?: string;
  duration?: string;
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
}

export async function listYouTubeChannelVideos(
  accessToken: string,
  uploadsPlaylistId: string,
  maxResults = 18,
  pageToken?: string,
  fetchFn: typeof fetch = fetch
): Promise<{ videos: YouTubeVideoSummary[]; nextPageToken?: string }> {
  const limit = Math.min(Math.max(maxResults, 1), 50);
  const plParams = new URLSearchParams({
    part: 'snippet,contentDetails,status',
    playlistId: uploadsPlaylistId,
    maxResults: String(limit),
  });
  if (pageToken) plParams.set('pageToken', pageToken);

  let plData: {
    nextPageToken?: string;
    items?: Array<{
      contentDetails?: { videoId?: string; videoPublishedAt?: string };
      snippet?: {
        title?: string;
        description?: string;
        publishedAt?: string;
        resourceId?: { videoId?: string };
        thumbnails?: { maxres?: { url?: string }; high?: { url?: string }; medium?: { url?: string }; default?: { url?: string } };
      };
      status?: { privacyStatus?: string };
    }>;
  };
  try {
    plData = await ytFetchJson(
      `${YOUTUBE_API_BASE}/playlistItems?${plParams.toString()}`,
      accessToken,
      { method: 'GET' },
      fetchFn
    );
  } catch (err) {
    // Channels with zero uploads return playlistNotFound (404) from YouTube API
    if (err instanceof YouTubeApiError && (err.status === 404 || err.reason === 'playlistNotFound')) {
      return { videos: [] };
    }
    throw err;
  }

  const videoIds = (plData.items || [])
    .map((item) => item.contentDetails?.videoId || item.snippet?.resourceId?.videoId)
    .filter((id): id is string => Boolean(id));

  if (videoIds.length === 0) {
    return { videos: [], nextPageToken: plData.nextPageToken };
  }

  const vidParams = new URLSearchParams({
    part: 'snippet,statistics,status,contentDetails,processingDetails',
    id: videoIds.join(','),
    maxResults: String(videoIds.length),
  });
  const vidData = await ytFetchJson<{
    items?: Array<{
      id: string;
      snippet?: {
        title?: string;
        description?: string;
        publishedAt?: string;
        tags?: string[];
        categoryId?: string;
        thumbnails?: { maxres?: { url?: string }; high?: { url?: string }; medium?: { url?: string }; default?: { url?: string } };
      };
      statistics?: {
        viewCount?: string;
        likeCount?: string;
        commentCount?: string;
      };
      status?: {
        privacyStatus?: string;
        publishAt?: string;
        uploadStatus?: string;
      };
      contentDetails?: { duration?: string };
      processingDetails?: { processingStatus?: string };
    }>;
  }>(`${YOUTUBE_API_BASE}/videos?${vidParams.toString()}`, accessToken, { method: 'GET' }, fetchFn);

  const byId = new Map((vidData.items || []).map((v) => [v.id, v]));
  const videos: YouTubeVideoSummary[] = [];

  for (const id of videoIds) {
    const v = byId.get(id);
    if (!v) continue;
    const thumb =
      v.snippet?.thumbnails?.maxres?.url ||
      v.snippet?.thumbnails?.high?.url ||
      v.snippet?.thumbnails?.medium?.url ||
      v.snippet?.thumbnails?.default?.url;
    const title = v.snippet?.title || 'Untitled Video';
    const description = v.snippet?.description || '';
    videos.push({
      id: v.id,
      title,
      description,
      caption: description ? `${title}\n${description}` : title,
      mediaUrl: thumb,
      thumbnailUrl: thumb,
      permalink: `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`,
      mediaType: 'VIDEO',
      createdAt: v.snippet?.publishedAt,
      publishedAt: v.snippet?.publishedAt,
      publishAt: v.status?.publishAt,
      privacyStatus: v.status?.privacyStatus,
      uploadStatus: v.status?.uploadStatus,
      processingStatus: v.processingDetails?.processingStatus,
      tags: v.snippet?.tags,
      categoryId: v.snippet?.categoryId,
      duration: v.contentDetails?.duration,
      viewCount: v.statistics?.viewCount !== undefined ? Number(v.statistics.viewCount) : undefined,
      likeCount: v.statistics?.likeCount !== undefined ? Number(v.statistics.likeCount) : undefined,
      commentCount: v.statistics?.commentCount !== undefined ? Number(v.statistics.commentCount) : undefined,
    });
  }

  return { videos, nextPageToken: plData.nextPageToken };
}

export interface YouTubeVideoCategory {
  id: string;
  title: string;
  assignable: boolean;
}

export async function listYouTubeVideoCategories(
  accessToken: string,
  regionCode = 'US',
  fetchFn: typeof fetch = fetch
): Promise<YouTubeVideoCategory[]> {
  const url = `${YOUTUBE_API_BASE}/videoCategories?part=snippet&regionCode=${encodeURIComponent(regionCode)}`;
  const data = await ytFetchJson<{
    items?: Array<{ id: string; snippet?: { title?: string; assignable?: boolean } }>;
  }>(url, accessToken, { method: 'GET' }, fetchFn);

  return (data.items || [])
    .filter((item) => item.snippet?.assignable !== false)
    .map((item) => ({
      id: item.id,
      title: item.snippet?.title || `Category ${item.id}`,
      assignable: item.snippet?.assignable !== false,
    }));
}

export type YouTubeChunkReader = (start: number, endInclusive: number) => Promise<Buffer>;

export interface YouTubeStreamUploadInput {
  totalBytes: number;
  readChunk: YouTubeChunkReader;
  mimeType: string;
  title: string;
  description?: string;
  tags?: string[];
  categoryId?: string;
  privacyStatus?: 'public' | 'unlisted' | 'private';
  /** ISO-8601 UTC timestamp for scheduled publishing. Requires privacyStatus='private' per YouTube API. */
  publishAt?: string;
  madeForKids?: boolean;
  chunkSizeBytes?: number;
  maxRetriesPerChunk?: number;
  retryBaseDelayMs?: number;
}

export interface YouTubeUploadInput {
  videoBuffer: Buffer;
  mimeType: string;
  title: string;
  description?: string;
  tags?: string[];
  categoryId?: string;
  privacyStatus?: 'public' | 'unlisted' | 'private';
  /** ISO-8601 UTC timestamp for scheduled publishing. Requires privacyStatus='private' per YouTube API. */
  publishAt?: string;
  madeForKids?: boolean;
  chunkSizeBytes?: number;
  maxRetriesPerChunk?: number;
  retryBaseDelayMs?: number;
}

export interface YouTubeUploadProgressEvent {
  bytesUploaded: number;
  totalBytes: number;
  percent: number;
  retries: number;
}

export interface YouTubeUploadResult {
  videoId: string;
  permalink: string;
  title: string;
  privacyStatus: string;
  publishAt?: string;
  uploadStatus?: string;
  retries: number;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRangeEnd(rangeHeader: string | null): number | null {
  if (!rangeHeader) return null;
  const match = rangeHeader.match(/bytes=\d+-(\d+)/i);
  if (!match) return null;
  const end = Number(match[1]);
  return Number.isFinite(end) ? end + 1 : null;
}

/**
 * Official YouTube Data API v3 Resumable Video Upload powered by a bounded byte-range reader.
 * Keeps server RAM flat (one chunk at a time) even for multi-gigabyte videos streamed from Google Drive.
 *
 * 1. Initiates a resumable upload session (`uploadType=resumable&part=snippet,status`)
 * 2. Streams 256KB-aligned chunks with `Content-Range` headers
 * 3. Handles HTTP 308 (Resume Incomplete), queries committed offset on transient 5xx/429/network failures,
 *    and retries cleanly with exponential backoff.
 * 4. Enforces YouTube's scheduling rule: if `publishAt` is set, `privacyStatus` must be `'private'`.
 */
export async function uploadYouTubeVideoFromChunkReader(
  accessToken: string,
  input: YouTubeStreamUploadInput,
  onProgress?: (ev: YouTubeUploadProgressEvent) => void,
  fetchFn: typeof fetch = fetch
): Promise<YouTubeUploadResult> {
  const totalBytes = input.totalBytes;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    throw new YouTubeApiError('Video file payload is empty.', 400, 'invalidRequest');
  }

  const effectivePrivacy: 'public' | 'unlisted' | 'private' = input.publishAt
    ? 'private'
    : input.privacyStatus || 'private';

  const metadata = {
    snippet: {
      title: input.title.trim().slice(0, 100),
      description: (input.description || '').slice(0, 5000),
      ...(input.tags && input.tags.length > 0 ? { tags: input.tags.slice(0, 30) } : {}),
      categoryId: input.categoryId || '22',
    },
    status: {
      privacyStatus: effectivePrivacy,
      ...(input.publishAt ? { publishAt: input.publishAt } : {}),
      selfDeclaredMadeForKids: Boolean(input.madeForKids),
    },
  };

  // Step 1: Initiate resumable upload session
  const initUrl = `${YOUTUBE_UPLOAD_BASE}/videos?uploadType=resumable&part=snippet,status`;
  const initRes = await fetchFn(initUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(totalBytes),
      'X-Upload-Content-Type': input.mimeType || 'video/mp4',
    },
    body: JSON.stringify(metadata),
  });

  if (!initRes.ok) {
    const errText = await initRes.text().catch(() => '');
    let errJson: GoogleApiErrorEnvelope = {};
    try {
      errJson = JSON.parse(errText) as GoogleApiErrorEnvelope;
    } catch {
      errJson = { error: { message: errText || `Upload init failed (HTTP ${initRes.status})` } };
    }
    throw parseGoogleError(errJson, initRes.status, `YouTube resumable upload init failed (HTTP ${initRes.status}).`);
  }

  const uploadSessionUri = initRes.headers.get('location') || initRes.headers.get('Location');
  if (!uploadSessionUri) {
    throw new YouTubeApiError('YouTube upload init succeeded but did not return a resumable session Location header.', 500);
  }

  // Step 2: Stream 256KB-aligned chunks (default 8MB for streaming) with retryable failure recovery
  const chunkMultiple = 256 * 1024;
  const rawChunkSize = input.chunkSizeBytes ?? 8 * 1024 * 1024;
  const chunkSize = Math.max(chunkMultiple, Math.floor(rawChunkSize / chunkMultiple) * chunkMultiple);
  const maxRetries = input.maxRetriesPerChunk ?? 3;
  const baseDelayMs = input.retryBaseDelayMs ?? 400;

  let offset = 0;
  let totalRetries = 0;

  onProgress?.({ bytesUploaded: 0, totalBytes, percent: 0, retries: 0 });

  while (offset < totalBytes) {
    const end = Math.min(offset + chunkSize, totalBytes);
    const chunk = await input.readChunk(offset, end - 1);
    if (!chunk || chunk.length === 0) {
      throw new YouTubeApiError('Failed to read video chunk from source storage.', 502, 'chunkReadFailed');
    }
    const actualEnd = offset + chunk.length;
    const contentRange = `bytes ${offset}-${actualEnd - 1}/${totalBytes}`;

    let chunkAttempt = 0;
    let chunkDone = false;

    while (!chunkDone) {
      let res: Response | null = null;
      let networkErr: Error | null = null;
      try {
        res = await fetchFn(uploadSessionUri, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': input.mimeType || 'video/mp4',
            'Content-Length': String(chunk.length),
            'Content-Range': contentRange,
          },
          body: new Uint8Array(chunk),
        });
      } catch (err) {
        networkErr = err instanceof Error ? err : new Error(String(err));
      }

      if (res && (res.status === 200 || res.status === 201)) {
        const json = (await res.json().catch(() => ({}))) as {
          id?: string;
          snippet?: { title?: string };
          status?: { privacyStatus?: string; publishAt?: string; uploadStatus?: string };
        };
        if (!json.id) {
          throw new YouTubeApiError('YouTube completed upload without returning a video ID.', 500);
        }
        onProgress?.({ bytesUploaded: totalBytes, totalBytes, percent: 100, retries: totalRetries });
        return {
          videoId: json.id,
          permalink: `https://www.youtube.com/watch?v=${encodeURIComponent(json.id)}`,
          title: json.snippet?.title || metadata.snippet.title,
          privacyStatus: json.status?.privacyStatus || effectivePrivacy,
          publishAt: json.status?.publishAt || input.publishAt,
          uploadStatus: json.status?.uploadStatus || 'uploaded',
          retries: totalRetries,
        };
      }

      if (res && res.status === 308) {
        const serverOffset = parseRangeEnd(res.headers.get('range') || res.headers.get('Range'));
        offset = serverOffset !== null ? Math.min(serverOffset, totalBytes) : actualEnd;
        onProgress?.({
          bytesUploaded: offset,
          totalBytes,
          percent: Math.min(99, Math.round((offset / totalBytes) * 100)),
          retries: totalRetries,
        });
        chunkDone = true;
        continue;
      }

      const retryableStatus = res ? res.status === 429 || res.status >= 500 : true;
      if (retryableStatus && chunkAttempt < maxRetries) {
        chunkAttempt += 1;
        totalRetries += 1;
        await sleep(baseDelayMs * Math.pow(2, chunkAttempt - 1));

        // Probe server for last committed byte offset per YouTube resumable upload protocol
        try {
          const probe = await fetchFn(uploadSessionUri, {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Length': '0',
              'Content-Range': `bytes */${totalBytes}`,
            },
          });
          if (probe.status === 308) {
            const committed = parseRangeEnd(probe.headers.get('range') || probe.headers.get('Range'));
            if (committed !== null && committed > offset) {
              offset = Math.min(committed, totalBytes);
              onProgress?.({
                bytesUploaded: offset,
                totalBytes,
                percent: Math.min(99, Math.round((offset / totalBytes) * 100)),
                retries: totalRetries,
              });
              chunkDone = true;
              continue;
            }
          }
        } catch {
          // Retry same chunk if probe also encountered transient network error
        }
        continue;
      }

      if (networkErr) {
        throw new YouTubeApiError(`YouTube resumable upload network failure: ${networkErr.message}`, 503, 'networkError');
      }
      const errText = await res!.text().catch(() => '');
      let errJson: GoogleApiErrorEnvelope = {};
      try {
        errJson = JSON.parse(errText) as GoogleApiErrorEnvelope;
      } catch {
        errJson = { error: { message: errText || `Upload failed (HTTP ${res!.status})` } };
      }
      throw parseGoogleError(errJson, res!.status, `YouTube upload failed (HTTP ${res!.status}).`);
    }
  }

  throw new YouTubeApiError('YouTube resumable upload reached EOF without final video response.', 500);
}

/**
 * Official YouTube Data API v3 Resumable Video Upload from an in-memory Buffer.
 */
export async function uploadYouTubeVideoResumable(
  accessToken: string,
  input: YouTubeUploadInput,
  onProgress?: (ev: YouTubeUploadProgressEvent) => void,
  fetchFn: typeof fetch = fetch
): Promise<YouTubeUploadResult> {
  return uploadYouTubeVideoFromChunkReader(
    accessToken,
    {
      totalBytes: input.videoBuffer.length,
      readChunk: async (start, endInclusive) => input.videoBuffer.subarray(start, endInclusive + 1),
      mimeType: input.mimeType,
      title: input.title,
      description: input.description,
      tags: input.tags,
      categoryId: input.categoryId,
      privacyStatus: input.privacyStatus,
      publishAt: input.publishAt,
      madeForKids: input.madeForKids,
      chunkSizeBytes: input.chunkSizeBytes ?? 4 * 1024 * 1024,
      maxRetriesPerChunk: input.maxRetriesPerChunk,
      retryBaseDelayMs: input.retryBaseDelayMs,
    },
    onProgress,
    fetchFn
  );
}

/**
 * Sets a custom thumbnail for a YouTube video (`thumbnails.set`).
 * Note: YouTube requires the channel to be phone-verified for custom thumbnails.
 */
export async function setYouTubeVideoThumbnail(
  accessToken: string,
  videoId: string,
  imageBuffer: Buffer,
  mimeType: string,
  fetchFn: typeof fetch = fetch
): Promise<{ applied: boolean; thumbnailUrl?: string }> {
  const url = `${YOUTUBE_UPLOAD_BASE}/thumbnails/set?videoId=${encodeURIComponent(videoId)}`;
  const data = await ytFetchJson<{
    items?: Array<{ high?: { url?: string }; default?: { url?: string } }>;
  }>(
    url,
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': mimeType || 'image/jpeg' },
      body: new Uint8Array(imageBuffer),
    },
    fetchFn
  );
  return {
    applied: true,
    thumbnailUrl: data.items?.[0]?.high?.url || data.items?.[0]?.default?.url,
  };
}

export interface YouTubeVideoProcessingInfo {
  videoId: string;
  uploadStatus?: string;
  privacyStatus?: string;
  publishAt?: string;
  rejectionReason?: string;
  failureReason?: string;
  processingStatus?: string;
  partsTotal?: number;
  partsProcessed?: number;
  timeLeftMs?: number;
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
}

export async function getYouTubeVideoProcessingStatus(
  accessToken: string,
  videoId: string,
  fetchFn: typeof fetch = fetch
): Promise<YouTubeVideoProcessingInfo> {
  const url = `${YOUTUBE_API_BASE}/videos?part=status,processingDetails,statistics&id=${encodeURIComponent(videoId)}`;
  const data = await ytFetchJson<{
    items?: Array<{
      id: string;
      status?: {
        uploadStatus?: string;
        privacyStatus?: string;
        publishAt?: string;
        rejectionReason?: string;
        failureReason?: string;
      };
      processingDetails?: {
        processingStatus?: string;
        processingProgress?: {
          partsTotal?: string;
          partsProcessed?: string;
          timeLeftMs?: string;
        };
      };
      statistics?: {
        viewCount?: string;
        likeCount?: string;
        commentCount?: string;
      };
    }>;
  }>(url, accessToken, { method: 'GET' }, fetchFn);

  const item = data.items?.[0];
  if (!item) {
    throw new YouTubeApiError('YouTube video not found.', 404, 'videoNotFound');
  }
  return {
    videoId: item.id,
    uploadStatus: item.status?.uploadStatus,
    privacyStatus: item.status?.privacyStatus,
    publishAt: item.status?.publishAt,
    rejectionReason: item.status?.rejectionReason,
    failureReason: item.status?.failureReason,
    processingStatus: item.processingDetails?.processingStatus,
    partsTotal: item.processingDetails?.processingProgress?.partsTotal
      ? Number(item.processingDetails.processingProgress.partsTotal)
      : undefined,
    partsProcessed: item.processingDetails?.processingProgress?.partsProcessed
      ? Number(item.processingDetails.processingProgress.partsProcessed)
      : undefined,
    timeLeftMs: item.processingDetails?.processingProgress?.timeLeftMs
      ? Number(item.processingDetails.processingProgress.timeLeftMs)
      : undefined,
    viewCount: item.statistics?.viewCount !== undefined ? Number(item.statistics.viewCount) : undefined,
    likeCount: item.statistics?.likeCount !== undefined ? Number(item.statistics.likeCount) : undefined,
    commentCount: item.statistics?.commentCount !== undefined ? Number(item.statistics.commentCount) : undefined,
  };
}

export interface YouTubeAnalyticsMetric {
  name: string;
  title: string;
  period: string;
  value: number | string | null;
}

/**
 * Retrieves YouTube Analytics API v2 performance metrics (requires `yt-analytics.readonly` scope).
 */
export async function getYouTubeAnalyticsReport(
  accessToken: string,
  options: { videoId?: string; startDate?: string; endDate?: string } = {},
  fetchFn: typeof fetch = fetch
): Promise<{ metrics: YouTubeAnalyticsMetric[]; startDate: string; endDate: string }> {
  const end = options.endDate || new Date().toISOString().slice(0, 10);
  const start = options.startDate || new Date(Date.now() - 28 * 86_400_000).toISOString().slice(0, 10);

  const params = new URLSearchParams({
    ids: 'channel==MINE',
    startDate: start,
    endDate: end,
    metrics: 'views,estimatedMinutesWatched,averageViewDuration,likes,comments,shares,subscribersGained',
  });
  if (options.videoId) {
    params.set('filters', `video==${options.videoId}`);
  }

  const data = await ytFetchJson<{
    columnHeaders?: Array<{ name: string }>;
    rows?: Array<Array<number | string>>;
  }>(`${YOUTUBE_ANALYTICS_BASE}/reports?${params.toString()}`, accessToken, { method: 'GET' }, fetchFn);

  const headers = (data.columnHeaders || []).map((c) => c.name);
  const row = data.rows?.[0] || [];
  const val = (name: string): number | null => {
    const idx = headers.indexOf(name);
    if (idx < 0 || row[idx] === undefined || row[idx] === null) return null;
    const n = Number(row[idx]);
    return Number.isFinite(n) ? n : null;
  };

  const period = `${start} to ${end}`;
  return {
    startDate: start,
    endDate: end,
    metrics: [
      { name: 'views', title: 'Views (28d)', period, value: val('views') },
      { name: 'estimatedMinutesWatched', title: 'Watch Time (min)', period, value: val('estimatedMinutesWatched') },
      { name: 'averageViewDuration', title: 'Avg View Duration (sec)', period, value: val('averageViewDuration') },
      { name: 'likes', title: 'Likes (28d)', period, value: val('likes') },
      { name: 'comments', title: 'Comments (28d)', period, value: val('comments') },
      { name: 'shares', title: 'Shares (28d)', period, value: val('shares') },
      { name: 'subscribersGained', title: 'Subscribers Gained (28d)', period, value: val('subscribersGained') },
    ],
  };
}

// ==================== YOUTUBE COMMENTS & MODERATION ====================

export interface YouTubeCommentItem {
  id: string;
  videoId: string;
  parentId?: string;
  authorDisplayName: string;
  authorChannelId?: string;
  authorProfileImageUrl?: string;
  authorChannelUrl?: string;
  text: string;
  publishedAt: string;
  updatedAt?: string;
  likeCount?: number;
  moderationStatus?: 'published' | 'heldForReview' | 'likelySpam' | 'rejected';
  canReply: boolean;
  totalReplyCount: number;
  replies: YouTubeCommentItem[];
}

export async function listYouTubeCommentThreads(
  accessToken: string,
  videoId: string,
  options: {
    pageToken?: string;
    maxResults?: number;
    moderationStatus?: 'published' | 'heldForReview' | 'likelySpam';
  } = {},
  fetchFn: typeof fetch = fetch
): Promise<{ comments: YouTubeCommentItem[]; nextPageToken?: string }> {
  const params = new URLSearchParams({
    part: 'snippet,replies',
    videoId,
    textFormat: 'plainText',
    order: 'time',
    maxResults: String(Math.min(Math.max(options.maxResults || 20, 1), 100)),
  });
  if (options.pageToken) params.set('pageToken', options.pageToken);
  if (options.moderationStatus && options.moderationStatus !== 'published') {
    params.set('moderationStatus', options.moderationStatus);
  }

  const data = await ytFetchJson<{
    nextPageToken?: string;
    items?: Array<{
      id: string;
      snippet?: {
        videoId?: string;
        canReply?: boolean;
        totalReplyCount?: number;
        topLevelComment?: {
          id: string;
          snippet?: {
            authorDisplayName?: string;
            authorChannelId?: { value?: string };
            authorProfileImageUrl?: string;
            authorChannelUrl?: string;
            textDisplay?: string;
            textOriginal?: string;
            publishedAt?: string;
            updatedAt?: string;
            likeCount?: number;
            moderationStatus?: 'published' | 'heldForReview' | 'likelySpam' | 'rejected';
          };
        };
      };
      replies?: {
        comments?: Array<{
          id: string;
          snippet?: {
            parentId?: string;
            authorDisplayName?: string;
            authorChannelId?: { value?: string };
            authorProfileImageUrl?: string;
            authorChannelUrl?: string;
            textDisplay?: string;
            textOriginal?: string;
            publishedAt?: string;
            updatedAt?: string;
            likeCount?: number;
            moderationStatus?: 'published' | 'heldForReview' | 'likelySpam' | 'rejected';
          };
        }>;
      };
    }>;
  }>(`${YOUTUBE_API_BASE}/commentThreads?${params.toString()}`, accessToken, { method: 'GET' }, fetchFn);

  const comments: YouTubeCommentItem[] = (data.items || [])
    .map((thread): YouTubeCommentItem | null => {
      const top = thread.snippet?.topLevelComment;
      if (!top) return null;
      const s = top.snippet || {};
      const replies: YouTubeCommentItem[] = (thread.replies?.comments || []).map((r) => {
        const rs = r.snippet || {};
        return {
          id: r.id,
          videoId: thread.snippet?.videoId || videoId,
          parentId: rs.parentId || top.id,
          authorDisplayName: rs.authorDisplayName || 'YouTube User',
          authorChannelId: rs.authorChannelId?.value,
          authorProfileImageUrl: rs.authorProfileImageUrl,
          authorChannelUrl: rs.authorChannelUrl,
          text: rs.textOriginal || rs.textDisplay || '',
          publishedAt: rs.publishedAt || new Date().toISOString(),
          updatedAt: rs.updatedAt,
          likeCount: rs.likeCount,
          moderationStatus: rs.moderationStatus || options.moderationStatus || 'published',
          canReply: false,
          totalReplyCount: 0,
          replies: [],
        };
      });
      return {
        id: top.id,
        videoId: thread.snippet?.videoId || videoId,
        authorDisplayName: s.authorDisplayName || 'YouTube User',
        authorChannelId: s.authorChannelId?.value,
        authorProfileImageUrl: s.authorProfileImageUrl,
        authorChannelUrl: s.authorChannelUrl,
        text: s.textOriginal || s.textDisplay || '',
        publishedAt: s.publishedAt || new Date().toISOString(),
        updatedAt: s.updatedAt,
        likeCount: s.likeCount,
        moderationStatus: s.moderationStatus || options.moderationStatus || 'published',
        canReply: thread.snippet?.canReply !== false,
        totalReplyCount: thread.snippet?.totalReplyCount ?? replies.length,
        replies,
      };
    })
    .filter((c): c is YouTubeCommentItem => c !== null);

  return { comments, nextPageToken: data.nextPageToken };
}

export async function listYouTubeCommentReplies(
  accessToken: string,
  parentId: string,
  videoId: string,
  pageToken?: string,
  maxResults = 25,
  fetchFn: typeof fetch = fetch
): Promise<{ replies: YouTubeCommentItem[]; nextPageToken?: string }> {
  const params = new URLSearchParams({
    part: 'snippet',
    parentId,
    textFormat: 'plainText',
    maxResults: String(Math.min(Math.max(maxResults, 1), 100)),
  });
  if (pageToken) params.set('pageToken', pageToken);

  const data = await ytFetchJson<{
    nextPageToken?: string;
    items?: Array<{
      id: string;
      snippet?: {
        parentId?: string;
        authorDisplayName?: string;
        authorChannelId?: { value?: string };
        authorProfileImageUrl?: string;
        authorChannelUrl?: string;
        textDisplay?: string;
        textOriginal?: string;
        publishedAt?: string;
        updatedAt?: string;
        likeCount?: number;
        moderationStatus?: 'published' | 'heldForReview' | 'likelySpam' | 'rejected';
      };
    }>;
  }>(`${YOUTUBE_API_BASE}/comments?${params.toString()}`, accessToken, { method: 'GET' }, fetchFn);

  const replies: YouTubeCommentItem[] = (data.items || []).map((r) => {
    const rs = r.snippet || {};
    return {
      id: r.id,
      videoId,
      parentId: rs.parentId || parentId,
      authorDisplayName: rs.authorDisplayName || 'YouTube User',
      authorChannelId: rs.authorChannelId?.value,
      authorProfileImageUrl: rs.authorProfileImageUrl,
      authorChannelUrl: rs.authorChannelUrl,
      text: rs.textOriginal || rs.textDisplay || '',
      publishedAt: rs.publishedAt || new Date().toISOString(),
      updatedAt: rs.updatedAt,
      likeCount: rs.likeCount,
      moderationStatus: rs.moderationStatus || 'published',
      canReply: false,
      totalReplyCount: 0,
      replies: [],
    };
  });

  return { replies, nextPageToken: data.nextPageToken };
}

export async function createYouTubeTopLevelComment(
  accessToken: string,
  videoId: string,
  textOriginal: string,
  fetchFn: typeof fetch = fetch
): Promise<{ id: string; text: string; publishedAt: string }> {
  const data = await ytFetchJson<{
    id?: string;
    snippet?: {
      topLevelComment?: {
        id?: string;
        snippet?: { textOriginal?: string; textDisplay?: string; publishedAt?: string };
      };
    };
  }>(
    `${YOUTUBE_API_BASE}/commentThreads?part=snippet`,
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        snippet: {
          videoId,
          topLevelComment: {
            snippet: { textOriginal },
          },
        },
      }),
    },
    fetchFn
  );
  const top = data.snippet?.topLevelComment;
  return {
    id: top?.id || data.id || '',
    text: top?.snippet?.textOriginal || top?.snippet?.textDisplay || textOriginal,
    publishedAt: top?.snippet?.publishedAt || new Date().toISOString(),
  };
}

export async function replyToYouTubeComment(
  accessToken: string,
  parentId: string,
  textOriginal: string,
  fetchFn: typeof fetch = fetch
): Promise<{ id: string; text: string; publishedAt: string }> {
  const data = await ytFetchJson<{
    id?: string;
    snippet?: { textOriginal?: string; textDisplay?: string; publishedAt?: string };
  }>(
    `${YOUTUBE_API_BASE}/comments?part=snippet`,
    accessToken,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        snippet: {
          parentId,
          textOriginal,
        },
      }),
    },
    fetchFn
  );
  return {
    id: data.id || '',
    text: data.snippet?.textOriginal || data.snippet?.textDisplay || textOriginal,
    publishedAt: data.snippet?.publishedAt || new Date().toISOString(),
  };
}

export async function setYouTubeCommentModerationStatus(
  accessToken: string,
  commentId: string,
  moderationStatus: 'published' | 'rejected' | 'heldForReview',
  fetchFn: typeof fetch = fetch
): Promise<{ updated: boolean }> {
  const params = new URLSearchParams({
    id: commentId,
    moderationStatus,
  });
  const res = await fetchFn(`${YOUTUBE_API_BASE}/comments/setModerationStatus?${params.toString()}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let errJson: GoogleApiErrorEnvelope = {};
    try {
      errJson = JSON.parse(text) as GoogleApiErrorEnvelope;
    } catch {
      errJson = { error: { message: text || `Moderation failed (HTTP ${res.status})` } };
    }
    throw parseGoogleError(errJson, res.status, `YouTube comment moderation failed (HTTP ${res.status}).`);
  }
  return { updated: true };
}
