import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it, beforeEach, afterEach } from 'node:test';
import express from 'express';
import { createAuthService } from '../server/auth.ts';
import { registerSocialRoutes } from '../server/social/socialRoutes.ts';
import { resetSocialOAuthStatesForTests } from '../server/social/socialOAuth.ts';
import {
  decryptSocialToken,
  encryptSocialToken,
  listCachedUnifiedComments,
  listSocialAccounts,
  resetSocialStoreForTests,
  saveSocialAccount,
} from '../server/social/socialStore.ts';
import type { AppStoreData } from '../src/types.ts';

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  bodyBytes?: number;
}

function makeEmptyStore(): AppStoreData {
  const now = new Date().toISOString();
  return {
    tenants: [
      {
        id: 't_main',
        name: 'Marka HQ',
        slug: 'marka-hq',
        status: 'active',
        industry: 'Agency',
        currency: 'USD',
        timezone: 'UTC',
        plan: 'pro',
        createdAt: now,
      },
      {
        id: 't_other',
        name: 'Other Workspace',
        slug: 'other-ws',
        status: 'active',
        industry: 'Agency',
        currency: 'USD',
        timezone: 'UTC',
        plan: 'pro',
        createdAt: now,
      },
    ],
    users: [],
    sessions: [],
    tags: [],
    customFields: [],
    contacts: [],
    conversations: [],
    messages: [],
    notes: [],
    pipelines: [],
    opportunities: [],
    tasks: [],
    workflows: [],
    executions: [],
    aiAgents: [],
    knowledgeDocs: [],
    auditLogs: [],
  };
}

function extractCookieValue(setCookieHeaders: string[], name: string): string | null {
  for (const h of setCookieHeaders) {
    const first = h.split(';')[0] || '';
    const idx = first.indexOf('=');
    if (idx > 0 && first.slice(0, idx).trim() === name) {
      return first.slice(idx + 1).trim();
    }
  }
  return null;
}

function buildMockProviderFetch(
  calls: RecordedCall[],
  opts?: { failChunkOnce?: boolean; failFacebookWall?: boolean }
): typeof fetch {
  let chunkRetryInjected = false;
  let lastInitMetadata: Record<string, unknown> | null = null;

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
    }
    const bodyStr = typeof init?.body === 'string' ? init.body : undefined;
    const bodyBytes =
      init?.body instanceof Uint8Array || Buffer.isBuffer(init?.body) ? init.body.byteLength : undefined;
    calls.push({ url, method, headers, body: bodyStr, bodyBytes });

    // Google OAuth token exchange & refresh
    if (url === 'https://oauth2.googleapis.com/token') {
      const params = new URLSearchParams(bodyStr || '');
      const grantType = params.get('grant_type');
      if (grantType === 'refresh_token') {
        return new Response(
          JSON.stringify({
            access_token: 'yt_refreshed_access_tok',
            expires_in: 3600,
            scope: 'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/yt-analytics.readonly',
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const code = params.get('code');
      const isMulti = code === 'yt_code_multi';
      return new Response(
        JSON.stringify({
          access_token: isMulti ? 'yt_access_multi' : 'yt_access_single',
          refresh_token: isMulti ? 'yt_refresh_multi' : 'yt_refresh_single',
          expires_in: 3600,
          scope: isMulti
            ? 'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.force-ssl'
            : 'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/yt-analytics.readonly',
          token_type: 'Bearer',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Google OAuth token revocation
    if (url.startsWith('https://oauth2.googleapis.com/revoke')) {
      return new Response('', { status: 200 });
    }

    // YouTube channels list
    if (url.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
      const auth = headers['authorization'] || '';
      if (auth.includes('yt_access_multi')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'UC_BRAND_1',
                snippet: {
                  title: 'Marka Main Channel',
                  customUrl: '@markamain',
                  thumbnails: { high: { url: 'https://cdn.example.com/yt1.jpg' } },
                },
                statistics: { subscriberCount: '12400', videoCount: '42', viewCount: '500000' },
                contentDetails: { relatedPlaylists: { uploads: 'UU_BRAND_1' } },
              },
              {
                id: 'UC_BRAND_2',
                snippet: {
                  title: 'Marka Academy',
                  customUrl: '@markaacademy',
                  thumbnails: { high: { url: 'https://cdn.example.com/yt2.jpg' } },
                },
                statistics: { subscriberCount: '3100', videoCount: '18', viewCount: '89000' },
                contentDetails: { relatedPlaylists: { uploads: 'UU_BRAND_2' } },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'UC_SINGLE_1',
              snippet: {
                title: 'Marka Official',
                customUrl: '@markaofficial',
                thumbnails: { high: { url: 'https://cdn.example.com/yt_single.jpg' } },
              },
              statistics: { subscriberCount: '9500', videoCount: '30', viewCount: '250000' },
              contentDetails: { relatedPlaylists: { uploads: 'UU_SINGLE_1' } },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // YouTube video categories
    if (url.startsWith('https://www.googleapis.com/youtube/v3/videoCategories')) {
      return new Response(
        JSON.stringify({
          items: [
            { id: '22', snippet: { title: 'People & Blogs', assignable: true } },
            { id: '28', snippet: { title: 'Science & Technology', assignable: true } },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // YouTube playlistItems (uploads)
    if (url.startsWith('https://www.googleapis.com/youtube/v3/playlistItems')) {
      return new Response(
        JSON.stringify({
          items: [{ contentDetails: { videoId: 'yt_vid_101' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // YouTube videos list (metadata + processing status)
    if (url.startsWith('https://www.googleapis.com/youtube/v3/videos')) {
      if (url.includes('id=yt_vid_uploaded_99')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'yt_vid_uploaded_99',
                status: { uploadStatus: 'processed', privacyStatus: 'private' },
                processingDetails: { processingStatus: 'succeeded' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'yt_vid_101',
              snippet: {
                title: 'Marka CRM Demo Walkthrough',
                description: 'Complete YouTube demo for CRM teams',
                publishedAt: '2026-12-30T10:00:00.000Z',
                thumbnails: { high: { url: 'https://cdn.example.com/thumb101.jpg' } },
              },
              status: { privacyStatus: 'public', uploadStatus: 'processed' },
              statistics: { viewCount: '4200', likeCount: '310', commentCount: '12' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // YouTube Resumable Upload Init
    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos') && method === 'POST') {
      lastInitMetadata = bodyStr ? JSON.parse(bodyStr) : null;
      return new Response('', {
        status: 200,
        headers: {
          Location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=resumable_sess_1',
        },
      });
    }

    // YouTube Resumable Upload Chunks & Status Probe
    if (url === 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=resumable_sess_1' && method === 'PUT') {
      const contentRange = headers['content-range'] || '';
      // Offset recovery probe
      if (contentRange.startsWith('bytes */')) {
        return new Response('', { status: 308, headers: { Range: 'bytes=0-262143' } });
      }
      // Inject one transient 503 on second chunk to verify retry + offset recovery
      if (opts?.failChunkOnce && !chunkRetryInjected && contentRange.startsWith('bytes 262144-')) {
        chunkRetryInjected = true;
        return new Response('Transient Backend Error', { status: 503 });
      }
      // Multi-chunk: if chunk does not reach total-1, return 308 Resume Incomplete
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange);
      if (m) {
        const end = Number(m[2]);
        const total = Number(m[3]);
        if (end < total - 1) {
          return new Response('', { status: 308, headers: { Range: `bytes=0-${end}` } });
        }
      }
      const statusMeta = (lastInitMetadata?.status as { privacyStatus?: string; publishAt?: string } | undefined) || {};
      return new Response(
        JSON.stringify({
          id: 'yt_vid_uploaded_99',
          status: {
            uploadStatus: 'uploaded',
            privacyStatus: statusMeta.privacyStatus || 'private',
            publishAt: statusMeta.publishAt,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // YouTube Thumbnail Upload
    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/thumbnails/set')) {
      return new Response(
        JSON.stringify({
          items: [{ high: { url: 'https://cdn.example.com/custom_thumb_99.jpg' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // YouTube Analytics API
    if (url.startsWith('https://youtubeanalytics.googleapis.com/v2/reports')) {
      return new Response(
        JSON.stringify({
          columnHeaders: [
            { name: 'views' },
            { name: 'estimatedMinutesWatched' },
            { name: 'likes' },
            { name: 'comments' },
            { name: 'subscribersGained' },
          ],
          rows: [[8500, 14200, 620, 48, 115]],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // YouTube Comment Threads list & create
    if (url.startsWith('https://www.googleapis.com/youtube/v3/commentThreads')) {
      if (method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'UgzThreadNew1',
            snippet: { topLevelComment: { id: 'UgzTopNew1' } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const isHeld = url.includes('moderationStatus=heldForReview');
      return new Response(
        JSON.stringify({
          nextPageToken: isHeld ? undefined : 'yt_page_2',
          items: [
            {
              id: isHeld ? 'yt_thread_held_1' : 'yt_thread_1',
              snippet: {
                canReply: true,
                totalReplyCount: isHeld ? 0 : 1,
                topLevelComment: {
                  id: isHeld ? 'yt_cmt_held_1' : 'yt_cmt_1',
                  snippet: {
                    authorDisplayName: isHeld ? 'Pending Reviewer' : 'Sara Viewer',
                    authorChannelId: { value: 'UC_VIEWER_1' },
                    authorProfileImageUrl: 'https://cdn.example.com/sara.jpg',
                    authorChannelUrl: 'https://www.youtube.com/channel/UC_VIEWER_1',
                    textOriginal: isHeld ? 'Needs moderation check' : 'Love this YouTube CRM demo!',
                    likeCount: 5,
                    publishedAt: '2026-12-30T11:00:00.000Z',
                    moderationStatus: isHeld ? 'heldForReview' : 'published',
                  },
                },
              },
              replies: isHeld
                ? undefined
                : {
                    comments: [
                      {
                        id: 'yt_reply_1',
                        snippet: {
                          authorDisplayName: 'Marka Official',
                          authorChannelId: { value: 'UC_SINGLE_1' },
                          textOriginal: 'Thanks Sara!',
                          likeCount: 2,
                          publishedAt: '2026-12-30T11:15:00.000Z',
                        },
                      },
                    ],
                  },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // YouTube Comments reply & moderation
    if (url.startsWith('https://www.googleapis.com/youtube/v3/comments/setModerationStatus')) {
      return new Response(null, { status: 204 });
    }
    if (url.startsWith('https://www.googleapis.com/youtube/v3/comments') && method === 'POST') {
      return new Response(JSON.stringify({ id: 'yt_reply_created_77' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Facebook Graph API: Page posts, comments, comment reply, comment like
    if (/^https:\/\/graph\.facebook\.com\/v\d+\.\d+\/fb_page_1\/posts/.test(url)) {
      if (opts?.failFacebookWall) {
        return new Response(
          JSON.stringify({ error: { message: 'Session expired', code: 190 } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'fb_post_1',
              message: 'Hello from Marka Facebook Page!',
              created_time: '2026-12-30T12:00:00.000Z',
              permalink_url: 'https://www.facebook.com/marka/posts/1',
              full_picture: 'https://cdn.example.com/fb1.jpg',
              likes: { summary: { total_count: 44 } },
              comments: { summary: { total_count: 3 } },
              shares: { count: 7 },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (/^https:\/\/graph\.facebook\.com\/v\d+\.\d+\/fb_post_1\/comments/.test(url)) {
      if (method === 'POST') {
        return new Response(JSON.stringify({ id: 'fb_cmt_new_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'fb_cmt_1',
              message: 'Great Facebook update!',
              created_time: '2026-12-30T12:10:00.000Z',
              from: { id: 'fb_user_9', name: 'Ahmed Customer' },
              like_count: 3,
              comments: { data: [] },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (/^https:\/\/graph\.facebook\.com\/v\d+\.\d+\/fb_cmt_1\/likes/.test(url) && method === 'POST') {
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Instagram Graph API: media & comments
    if (/^https:\/\/graph\.facebook\.com\/v\d+\.\d+\/ig_biz_1\/media/.test(url)) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'ig_media_1',
              caption: 'Behind the scenes on Instagram',
              media_type: 'IMAGE',
              media_url: 'https://cdn.example.com/ig1.jpg',
              permalink: 'https://www.instagram.com/p/ig1/',
              timestamp: '2026-12-30T09:00:00.000Z',
              like_count: 120,
              comments_count: 4,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (/^https:\/\/graph\.facebook\.com\/v\d+\.\d+\/ig_media_1\/comments/.test(url)) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'ig_cmt_1',
              text: 'Awesome photo!',
              timestamp: '2026-12-30T09:15:00.000Z',
              username: 'insta_fan',
              like_count: 1,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // TikTok video list
    if (url.startsWith('https://open.tiktokapis.com/v2/video/list/')) {
      return new Response(
        JSON.stringify({
          error: { code: 'ok', message: '' },
          data: {
            videos: [
              {
                id: 'tt_vid_1',
                title: 'Quick TikTok CRM Tip',
                video_description: 'Automate your followups in 30s',
                cover_image_url: 'https://cdn.example.com/tt1.jpg',
                share_url: 'https://www.tiktok.com/@marka/video/1',
                create_time: Math.floor(new Date('2026-12-30T08:00:00.000Z').getTime() / 1000),
                view_count: 9800,
                like_count: 540,
                comment_count: 21,
                share_count: 33,
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: `Unhandled mock URL: ${method} ${url}` }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

describe('YouTube Integration & Unified Social Wall', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let server: ReturnType<express.Express['listen']> | null = null;
  let baseUrl = '';
  let adminToken = '';
  let otherTenantToken = '';
  let calls: RecordedCall[] = [];

  async function bootApp(mockOpts?: { failChunkOnce?: boolean; failFacebookWall?: boolean }) {
    calls = [];
    const store = makeEmptyStore();
    const authService = createAuthService({
      getStore: () => store,
      saveStore: () => {},
      sessionSecret: 'test-session-secret-0123456789abcdef',
      bootstrapSecret: 'test-bootstrap-secret-0123456789',
    });
    const adminUser = {
      id: 'u_admin',
      tenantId: 't_main',
      allowedTenantIds: ['t_main'],
      name: 'Owner Admin',
      email: 'owner@marka.test',
      passwordHash: 'x',
      role: 'Owner' as const,
      hierarchyRole: 'owner' as const,
      platformScope: 'platform' as const,
      status: 'active' as const,
      createdAt: new Date().toISOString(),
    };
    const otherUser = {
      id: 'u_other',
      tenantId: 't_other',
      allowedTenantIds: ['t_other'],
      name: 'Other Admin',
      email: 'other@marka.test',
      passwordHash: 'x',
      role: 'Admin' as const,
      hierarchyRole: 'business_admin' as const,
      platformScope: 'business' as const,
      status: 'active' as const,
      createdAt: new Date().toISOString(),
    };
    store.authUsers = [adminUser, otherUser] as unknown as AppStoreData['authUsers'];
    const s1 = authService.createSessionForUser(adminUser as never, 't_main');
    const s2 = authService.createSessionForUser(otherUser as never, 't_other');
    adminToken = s1.token;
    otherTenantToken = s2.token;

    const app = express();
    app.use((req, res, next) => {
      if (/^\/api\/v1\/social\/accounts\/[^/]+\/youtube\/upload$/.test(req.path)) return next();
      return express.json({ limit: '10mb' })(req, res, next);
    });
    registerSocialRoutes(app, {
      authService,
      storeGetter: () => store,
      storeSaver: () => {},
      auditLogger: () => {},
      fetchFn: buildMockProviderFetch(calls, mockOpts),
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server!.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  }

  beforeEach(async () => {
    resetSocialStoreForTests();
    resetSocialOAuthStatesForTests();
    for (const k of [
      'WA_AUTH_ENCRYPTION_KEY',
      'SOCIAL_TOKEN_ENCRYPTION_KEY',
      'YOUTUBE_CLIENT_ID',
      'YOUTUBE_CLIENT_SECRET',
      'YOUTUBE_REDIRECT_URI',
      'APP_URL',
    ]) {
      savedEnv[k] = process.env[k];
    }
    const encKey = crypto.randomBytes(32).toString('hex');
    process.env.WA_AUTH_ENCRYPTION_KEY = encKey;
    process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = encKey;
    process.env.YOUTUBE_CLIENT_ID = 'yt_client_id_test';
    process.env.YOUTUBE_CLIENT_SECRET = 'yt_client_secret_test';
    process.env.APP_URL = 'https://marka.it.com';
    delete process.env.YOUTUBE_REDIRECT_URI;
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('connects single YouTube channel via Google OAuth PKCE S256, refreshes token, and revokes on disconnect', async () => {
    await bootApp();

    // 1. Start YouTube OAuth
    const startRes = await fetch(`${baseUrl}/api/v1/social/oauth/start/youtube`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(startRes.status, 200);
    const startJson = (await startRes.json()) as { url: string; redirectUri: string };
    assert.equal(startJson.redirectUri, 'https://marka.it.com/api/v1/social/oauth/callback/youtube');
    const authUrl = new URL(startJson.url);
    assert.equal(authUrl.host, 'accounts.google.com');
    assert.equal(authUrl.searchParams.get('access_type'), 'offline');
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(authUrl.searchParams.get('code_challenge'));
    const state = authUrl.searchParams.get('state')!;
    const nonce = extractCookieValue(startRes.headers.getSetCookie(), 'marka_social_oauth_nonce');
    assert.ok(nonce);

    // 2. Reject callback when CSRF nonce cookie is missing
    const badCb = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/youtube?code=yt_code_single&state=${encodeURIComponent(state)}`
    );
    assert.equal(badCb.status, 400);

    // 3. Complete callback with valid state + nonce cookie
    const startRes2 = await fetch(`${baseUrl}/api/v1/social/oauth/start/youtube`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const startJson2 = (await startRes2.json()) as { url: string };
    const state2 = new URL(startJson2.url).searchParams.get('state')!;
    const nonce2 = extractCookieValue(startRes2.headers.getSetCookie(), 'marka_social_oauth_nonce')!;

    const cbRes = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/youtube?code=yt_code_single&state=${encodeURIComponent(state2)}`,
      { headers: { Cookie: `marka_social_oauth_nonce=${nonce2}` } }
    );
    assert.equal(cbRes.status, 200);
    const cbHtml = await cbRes.text();
    assert.match(cbHtml, /SOCIAL_OAUTH_SUCCESS/);

    const accounts = listSocialAccounts('t_main');
    assert.equal(accounts.length, 1);
    const ytAcc = accounts[0];
    assert.equal(ytAcc.platform, 'youtube');
    assert.equal(ytAcc.accountType, 'youtube_channel');
    assert.equal(ytAcc.providerAccountId, 'UC_SINGLE_1');
    assert.equal(decryptSocialToken(ytAcc.accessTokenEnc!), 'yt_access_single');
    assert.equal(decryptSocialToken(ytAcc.refreshTokenEnc!), 'yt_refresh_single');

    // 4. Refresh token
    const refreshRes = await fetch(`${baseUrl}/api/v1/social/accounts/${ytAcc.id}/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(refreshRes.status, 200);
    assert.equal(decryptSocialToken(listSocialAccounts('t_main')[0].accessTokenEnc!), 'yt_refreshed_access_tok');

    // 5. Disconnect revokes token with Google
    const discRes = await fetch(`${baseUrl}/api/v1/social/accounts/${ytAcc.id}/disconnect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(discRes.status, 200);
    const discJson = (await discRes.json()) as { disconnected: boolean; revokedRemotely: boolean };
    assert.equal(discJson.disconnected, true);
    assert.equal(discJson.revokedRemotely, true);
    assert.ok(calls.some((c) => c.url.startsWith('https://oauth2.googleapis.com/revoke')));
  });

  it('supports multi-channel YouTube selection and confirmation', async () => {
    await bootApp();
    const startRes = await fetch(`${baseUrl}/api/v1/social/oauth/start/youtube`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const state = new URL(((await startRes.json()) as { url: string }).url).searchParams.get('state')!;
    const nonce = extractCookieValue(startRes.headers.getSetCookie(), 'marka_social_oauth_nonce')!;

    const cbRes = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/youtube?code=yt_code_multi&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: `marka_social_oauth_nonce=${nonce}` } }
    );
    assert.equal(cbRes.status, 200);
    const html = await cbRes.text();
    const selMatch = /"pendingSelectionId":"([^"]+)"/.exec(html);
    assert.ok(selMatch, 'Expected pendingSelectionId in callback HTML');
    const selectionId = selMatch[1];

    const selRes = await fetch(`${baseUrl}/api/v1/social/oauth/selection/${selectionId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(selRes.status, 200);
    const selData = (await selRes.json()) as { candidates: Array<{ candidateId: string }> };
    assert.equal(selData.candidates.length, 2);

    const confirmRes = await fetch(`${baseUrl}/api/v1/social/oauth/selection/${selectionId}/confirm`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ selectedIds: ['UC_BRAND_1', 'UC_BRAND_2'] }),
    });
    assert.equal(confirmRes.status, 200);
    const confirmed = (await confirmRes.json()) as { connectedCount: number };
    assert.equal(confirmed.connectedCount, 2);
    assert.equal(listSocialAccounts('t_main').length, 2);
  });

  it('performs resumable YouTube chunked upload with 503 retry recovery, native scheduling (publishAt -> private), thumbnail, processing poll, and analytics', async () => {
    await bootApp({ failChunkOnce: true });
    const now = new Date().toISOString();
    saveSocialAccount({
      id: 'soc_yt_upload_1',
      tenantId: 't_main',
      platform: 'youtube',
      providerAccountId: 'UC_SINGLE_1',
      accountName: 'Marka Official',
      username: '@markaofficial',
      accountType: 'youtube_channel',
      status: 'connected',
      enabled: true,
      permissions: [
        { scope: 'https://www.googleapis.com/auth/youtube.readonly', label: 'Read', granted: true },
        { scope: 'https://www.googleapis.com/auth/youtube.upload', label: 'Upload', granted: true },
        { scope: 'https://www.googleapis.com/auth/youtube.force-ssl', label: 'Comments', granted: true },
        { scope: 'https://www.googleapis.com/auth/yt-analytics.readonly', label: 'Analytics', granted: true },
      ],
      accessTokenEnc: encryptSocialToken('yt_access_single'),
      refreshTokenEnc: encryptSocialToken('yt_refresh_single'),
      tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      refreshSupported: true,
      scope: 'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/yt-analytics.readonly',
      providerIdentifiers: { channelId: 'UC_SINGLE_1', uploadsPlaylistId: 'UU_SINGLE_1' },
      connectedAt: now,
      connectedBy: 'Owner Admin',
    });

    // 300KB buffer -> forces 2 chunks (256KB + 44KB) + triggers 503 retry recovery on chunk 2
    const videoBuf = Buffer.alloc(300 * 1024, 0x41);
    const thumbBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const futureIso = new Date(Date.now() + 2 * 3600_000).toISOString();

    const uploadRes = await fetch(`${baseUrl}/api/v1/social/accounts/soc_yt_upload_1/youtube/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Scheduled Launch Video',
        description: 'Official launch video',
        tags: ['marka', 'launch'],
        categoryId: '28',
        privacyStatus: 'public', // Must be forced to 'private' when publishAt is set!
        publishAt: futureIso,
        videoBase64: videoBuf.toString('base64'),
        mimeType: 'video/mp4',
        chunkSizeBytes: 256 * 1024,
        thumbnailBase64: thumbBuf.toString('base64'),
        thumbnailMimeType: 'image/jpeg',
      }),
    });
    assert.equal(uploadRes.status, 201);
    const upJson = (await uploadRes.json()) as {
      job: { id: string; videoId: string; privacyStatus: string; status: string; progressPercent: number; thumbnailUrl?: string };
    };
    assert.equal(upJson.job.videoId, 'yt_vid_uploaded_99');
    assert.equal(upJson.job.privacyStatus, 'private');
    assert.equal(upJson.job.status, 'scheduled');
    assert.equal(upJson.job.progressPercent, 100);
    assert.equal(upJson.job.thumbnailUrl, 'https://cdn.example.com/custom_thumb_99.jpg');

    // Verify 503 offset recovery probe (`bytes */total`) occurred
    assert.ok(calls.some((c) => c.headers['content-range'] === `bytes */${videoBuf.length}`));

    // Poll upload job status
    const pollRes = await fetch(`${baseUrl}/api/v1/social/youtube/uploads/${upJson.job.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(pollRes.status, 200);
    const pollJson = (await pollRes.json()) as { job: { processingStatus?: string } };
    assert.equal(pollJson.job.processingStatus, 'succeeded');

    // Analytics endpoint returns 28d metrics when yt-analytics.readonly is granted
    const insightsRes = await fetch(`${baseUrl}/api/v1/social/accounts/soc_yt_upload_1/insights`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(insightsRes.status, 200);
    const insightsJson = (await insightsRes.json()) as { metrics: Array<{ name: string; value: number | null }> };
    assert.ok(insightsJson.metrics.some((m) => m.name === 'views_28d' && m.value === 8500));
  });

  it('aggregates Unified Social Wall across FB/IG/TikTok/YouTube, filters accurately, isolates per-account failures, and enforces Unified Comments rules', async () => {
    await bootApp();
    const now = new Date().toISOString();
    const exp = new Date(Date.now() + 3600_000).toISOString();

    saveSocialAccount({
      id: 'soc_fb_1',
      tenantId: 't_main',
      platform: 'facebook',
      providerAccountId: 'fb_page_1',
      accountName: 'Marka FB',
      accountType: 'facebook_page',
      status: 'connected',
      enabled: true,
      permissions: [{ scope: 'pages_manage_engagement', label: 'Engage', granted: true }],
      accessTokenEnc: encryptSocialToken('fb_tok'),
      refreshSupported: false,
      scope: 'pages_manage_engagement',
      providerIdentifiers: {},
      connectedAt: now,
      connectedBy: 'Owner Admin',
    });
    saveSocialAccount({
      id: 'soc_ig_1',
      tenantId: 't_main',
      platform: 'instagram',
      providerAccountId: 'ig_biz_1',
      accountName: 'Marka IG',
      username: 'marka_ig',
      accountType: 'instagram_business',
      status: 'connected',
      enabled: true,
      permissions: [{ scope: 'instagram_manage_comments', label: 'Comments', granted: true }],
      accessTokenEnc: encryptSocialToken('ig_tok'),
      refreshSupported: false,
      scope: 'instagram_manage_comments',
      providerIdentifiers: {},
      connectedAt: now,
      connectedBy: 'Owner Admin',
    });
    saveSocialAccount({
      id: 'soc_tt_1',
      tenantId: 't_main',
      platform: 'tiktok',
      providerAccountId: 'tt_open_1',
      accountName: 'Marka TikTok',
      username: 'marka_tt',
      accountType: 'tiktok_user',
      status: 'connected',
      enabled: true,
      permissions: [{ scope: 'video.list', label: 'Videos', granted: true }],
      accessTokenEnc: encryptSocialToken('tt_tok'),
      tokenExpiresAt: exp,
      refreshSupported: false,
      scope: 'video.list',
      providerIdentifiers: {},
      connectedAt: now,
      connectedBy: 'Owner Admin',
    });
    saveSocialAccount({
      id: 'soc_yt_1',
      tenantId: 't_main',
      platform: 'youtube',
      providerAccountId: 'UC_SINGLE_1',
      accountName: 'Marka Official',
      username: '@markaofficial',
      accountType: 'youtube_channel',
      status: 'connected',
      enabled: true,
      permissions: [
        { scope: 'https://www.googleapis.com/auth/youtube.readonly', label: 'Read', granted: true },
        { scope: 'https://www.googleapis.com/auth/youtube.force-ssl', label: 'Comments', granted: true },
      ],
      accessTokenEnc: encryptSocialToken('yt_access_single'),
      tokenExpiresAt: exp,
      refreshSupported: false,
      scope: 'https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.force-ssl',
      providerIdentifiers: { channelId: 'UC_SINGLE_1', uploadsPlaylistId: 'UU_SINGLE_1' },
      connectedAt: now,
      connectedBy: 'Owner Admin',
    });

    // 1. Unified Social Wall returns all 4 platforms sorted newest-first
    const wallRes = await fetch(`${baseUrl}/api/v1/social/wall`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(wallRes.status, 200);
    const wall = (await wallRes.json()) as {
      posts: Array<{ platform: string; nativePostId: string; commentCapabilities: { like: { supported: boolean } } }>;
      total: number;
    };
    assert.equal(wall.total, 4);
    assert.deepEqual(
      wall.posts.map((p) => p.platform),
      ['facebook', 'youtube', 'instagram', 'tiktok']
    );

    // 2. Platform + search filters
    const ytOnly = await fetch(`${baseUrl}/api/v1/social/wall?platform=youtube&q=Walkthrough`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const ytOnlyJson = (await ytOnly.json()) as { posts: Array<{ nativePostId: string }> };
    assert.equal(ytOnlyJson.posts.length, 1);
    assert.equal(ytOnlyJson.posts[0].nativePostId, 'yt_vid_101');

    // 3. Tenant isolation: other tenant sees 0 posts
    const otherWall = await fetch(`${baseUrl}/api/v1/social/wall`, {
      headers: { Authorization: `Bearer ${otherTenantToken}` },
    });
    const otherWallJson = (await otherWall.json()) as { posts: unknown[] };
    assert.equal(otherWallJson.posts.length, 0);

    // 4. YouTube Unified Comments (published + nested reply + business-account highlight + caching deduplication)
    const ytCmtsRes = await fetch(
      `${baseUrl}/api/v1/social/wall/comments?accountId=soc_yt_1&postId=yt_vid_101`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    assert.equal(ytCmtsRes.status, 200);
    const ytCmts = (await ytCmtsRes.json()) as {
      comments: Array<{
        nativeCommentId: string;
        actions: { canLike: boolean; canReply: boolean; canModerate: boolean };
        replies?: Array<{ isBusinessAccount?: boolean }>;
      }>;
      nextPageToken?: string;
    };
    assert.equal(ytCmts.comments.length, 1);
    assert.equal(ytCmts.nextPageToken, 'yt_page_2');
    assert.equal(ytCmts.comments[0].actions.canLike, false);
    assert.equal(ytCmts.comments[0].actions.canReply, true);
    assert.equal(ytCmts.comments[0].actions.canModerate, true);
    assert.equal(ytCmts.comments[0].replies?.[0]?.isBusinessAccount, true);

    // Fetch again -> store remains deduplicated (1 top-level + 1 nested reply = 2, not 4)
    await fetch(`${baseUrl}/api/v1/social/wall/comments?accountId=soc_yt_1&postId=yt_vid_101`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(listCachedUnifiedComments('t_main', 'soc_yt_1', 'yt_vid_101').length, 2);

    // 5. YouTube heldForReview + approve moderation
    const heldRes = await fetch(
      `${baseUrl}/api/v1/social/wall/comments?accountId=soc_yt_1&postId=yt_vid_101&moderationStatus=heldForReview`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    assert.equal(heldRes.status, 200);
    const heldJson = (await heldRes.json()) as { comments: Array<{ nativeCommentId: string; moderationStatus: string }> };
    assert.equal(heldJson.comments[0].moderationStatus, 'heldForReview');

    const approveRes = await fetch(`${baseUrl}/api/v1/social/wall/comments/yt_cmt_held_1/moderate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'soc_yt_1', action: 'approve' }),
    });
    assert.equal(approveRes.status, 200);

    // 6. YouTube comment reply & top-level comment creation
    const ytReplyRes = await fetch(`${baseUrl}/api/v1/social/wall/comments/reply`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'soc_yt_1', postId: 'yt_vid_101', commentId: 'yt_cmt_1', text: 'Thank you!' }),
    });
    assert.equal(ytReplyRes.status, 201);

    const ytCreateRes = await fetch(`${baseUrl}/api/v1/social/wall/comments/create`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'soc_yt_1', postId: 'yt_vid_101', text: 'Pinned update!' }),
    });
    assert.equal(ytCreateRes.status, 201);

    // 7. STRICTLY REJECT unsupported comment liking on YouTube and Instagram, ALLOW on Facebook
    const ytLikeRes = await fetch(`${baseUrl}/api/v1/social/wall/comments/yt_cmt_1/moderate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'soc_yt_1', action: 'like' }),
    });
    assert.equal(ytLikeRes.status, 400);

    const igLikeRes = await fetch(`${baseUrl}/api/v1/social/wall/comments/ig_cmt_1/moderate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'soc_ig_1', action: 'like' }),
    });
    assert.equal(igLikeRes.status, 400);

    const fbLikeRes = await fetch(`${baseUrl}/api/v1/social/wall/comments/fb_cmt_1/moderate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'soc_fb_1', action: 'like' }),
    });
    assert.equal(fbLikeRes.status, 200);

    // 8. TikTok comments honestly report unsupported without simulating data
    const ttCmtsRes = await fetch(
      `${baseUrl}/api/v1/social/wall/comments?accountId=soc_tt_1&postId=tt_vid_1`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    assert.equal(ttCmtsRes.status, 200);
    const ttCmts = (await ttCmtsRes.json()) as {
      comments: unknown[];
      capabilities: { list: { supported: boolean }; like: { supported: boolean } };
    };
    assert.equal(ttCmts.comments.length, 0);
    assert.equal(ttCmts.capabilities.list.supported, false);
    assert.equal(ttCmts.capabilities.like.supported, false);

    // 9. Cross-tenant comment read is blocked with 404
    const crossTenantCmt = await fetch(
      `${baseUrl}/api/v1/social/wall/comments?accountId=soc_yt_1&postId=yt_vid_101`,
      { headers: { Authorization: `Bearer ${otherTenantToken}` } }
    );
    assert.equal(crossTenantCmt.status, 404);
  });

  it('isolates per-account Social Wall errors so healthy platforms still render', async () => {
    await bootApp({ failFacebookWall: true });
    const now = new Date().toISOString();
    const exp = new Date(Date.now() + 3600_000).toISOString();

    saveSocialAccount({
      id: 'soc_fb_fail',
      tenantId: 't_main',
      platform: 'facebook',
      providerAccountId: 'fb_page_1',
      accountName: 'Expired FB Page',
      accountType: 'facebook_page',
      status: 'connected',
      enabled: true,
      permissions: [],
      accessTokenEnc: encryptSocialToken('fb_expired'),
      refreshSupported: false,
      scope: '',
      providerIdentifiers: {},
      connectedAt: now,
      connectedBy: 'Owner Admin',
    });
    saveSocialAccount({
      id: 'soc_yt_ok',
      tenantId: 't_main',
      platform: 'youtube',
      providerAccountId: 'UC_SINGLE_1',
      accountName: 'Healthy YouTube',
      accountType: 'youtube_channel',
      status: 'connected',
      enabled: true,
      permissions: [{ scope: 'https://www.googleapis.com/auth/youtube.readonly', label: 'Read', granted: true }],
      accessTokenEnc: encryptSocialToken('yt_access_single'),
      tokenExpiresAt: exp,
      refreshSupported: false,
      scope: 'https://www.googleapis.com/auth/youtube.readonly',
      providerIdentifiers: { channelId: 'UC_SINGLE_1', uploadsPlaylistId: 'UU_SINGLE_1' },
      connectedAt: now,
      connectedBy: 'Owner Admin',
    });

    const wallRes = await fetch(`${baseUrl}/api/v1/social/wall`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(wallRes.status, 200);
    const wall = (await wallRes.json()) as {
      posts: Array<{ platform: string }>;
      accountErrors: Array<{ accountId: string; platform: string }>;
    };
    assert.equal(wall.posts.length, 1);
    assert.equal(wall.posts[0].platform, 'youtube');
    assert.equal(wall.accountErrors.length, 1);
    assert.equal(wall.accountErrors[0].accountId, 'soc_fb_fail');
  });
});
