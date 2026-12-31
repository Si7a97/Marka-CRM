import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it, beforeEach, afterEach } from 'node:test';
import express from 'express';
import { createAuthService } from '../server/auth.ts';
import { registerSocialRoutes } from '../server/social/socialRoutes.ts';
import {
  buildTikTokAdvertiserAuthorizeUrl,
  buildTikTokAccountHolderAuthorizeUrl,
  resetSocialOAuthStatesForTests,
} from '../server/social/socialOAuth.ts';
import {
  decryptSocialToken,
  listSocialAccounts,
  resetSocialStoreForTests,
} from '../server/social/socialStore.ts';
import type { AppStoreData } from '../src/types.ts';

interface RecordedFetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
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

function buildMockTikTokFetch(calls: RecordedFetchCall[]): typeof fetch {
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
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ url, method, headers, body });

    // 1. TikTok for Business Advertiser token exchange
    if (url === 'https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/') {
      const parsed = JSON.parse(body || '{}') as { app_id?: string; secret?: string; auth_code?: string };
      if (parsed.auth_code === 'adv_code_multi') {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'OK',
            data: {
              access_token: 'tt_adv_access_multi_secret',
              advertiser_ids: ['7000000000000001', '7000000000000002'],
              scope: [1, 2],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'OK',
          data: {
            access_token: 'tt_adv_access_single_secret',
            advertiser_ids: ['7000000000000099'],
            scope: [1],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // 2. TikTok for Business Advertiser list lookup
    if (url.startsWith('https://business-api.tiktok.com/open_api/v1.3/oauth2/advertiser/get/')) {
      const tok = headers['access-token'];
      if (tok === 'tt_adv_access_multi_secret') {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'OK',
            data: {
              list: [
                { advertiser_id: '7000000000000001', advertiser_name: 'Marka Ads Egypt' },
                { advertiser_id: '7000000000000002', advertiser_name: 'Marka Ads KSA' },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'OK',
          data: {
            list: [{ advertiser_id: '7000000000000099', advertiser_name: 'Marka Primary Ad Account' }],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // 3. TikTok Account Holder (Organic Business API) token exchange
    if (url === 'https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/') {
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'OK',
          data: {
            access_token: 'tt_holder_access_secret_1',
            refresh_token: 'tt_holder_refresh_secret_1',
            expires_in: 86400,
            refresh_token_expires_in: 31536000,
            open_id: 'shared_tt_open_id_123',
            scope: 'user.info.basic,user.info.username,user.info.stats,video.list',
            token_type: 'Bearer',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // 4. TikTok Account Holder refresh token
    if (url === 'https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/refresh_token/') {
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'OK',
          data: {
            access_token: 'tt_holder_access_secret_2',
            refresh_token: 'tt_holder_refresh_secret_2',
            expires_in: 86400,
            refresh_token_expires_in: 31536000,
            open_id: 'shared_tt_open_id_123',
            scope: 'user.info.basic,user.info.username,user.info.stats,video.list',
            token_type: 'Bearer',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // 5. TikTok Account Holder business profile lookup
    if (url.startsWith('https://business-api.tiktok.com/open_api/v1.3/business/get/')) {
      return new Response(
        JSON.stringify({
          code: 0,
          message: 'OK',
          data: {
            display_name: 'Marka Organic Brand',
            username: 'marka.organic',
            profile_image: 'https://cdn.example.com/marka-organic.png',
            followers_count: 15200,
            following_count: 140,
            likes_count: 98000,
            videos_count: 64,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // 6. Existing TikTok Login Kit v2 token exchange
    if (url === 'https://open.tiktokapis.com/v2/oauth/token/') {
      return new Response(
        JSON.stringify({
          access_token: 'tt_login_kit_access_secret',
          refresh_token: 'tt_login_kit_refresh_secret',
          expires_in: 86400,
          refresh_expires_in: 31536000,
          open_id: 'shared_tt_open_id_123',
          scope: 'user.info.basic,user.info.profile',
          token_type: 'Bearer',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // 7. Existing TikTok Login Kit v2 user profile
    if (url.startsWith('https://open.tiktokapis.com/v2/user/info/')) {
      return new Response(
        JSON.stringify({
          data: {
            user: {
              open_id: 'shared_tt_open_id_123',
              display_name: 'Marka Login Kit Account',
              username: 'marka.loginkit',
              avatar_url: 'https://cdn.example.com/marka-lk.png',
            },
          },
          error: { code: 'ok', message: '' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: `Unexpected mock URL: ${url}` }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

describe('TikTok for Business Dual OAuth (Advertiser + Account Holder) & Login Kit Preservation', () => {
  let savedEnv: Record<string, string | undefined>;
  let server: ReturnType<express.Express['listen']> | null = null;
  let baseUrl = '';
  let authToken = '';
  let fetchCalls: RecordedFetchCall[] = [];

  beforeEach(async () => {
    savedEnv = {
      APP_URL: process.env.APP_URL,
      WA_AUTH_ENCRYPTION_KEY: process.env.WA_AUTH_ENCRYPTION_KEY,
      TIKTOK_CLIENT_KEY: process.env.TIKTOK_CLIENT_KEY,
      TIKTOK_CLIENT_SECRET: process.env.TIKTOK_CLIENT_SECRET,
      TIKTOK_REDIRECT_URI: process.env.TIKTOK_REDIRECT_URI,
      TIKTOK_BUSINESS_APP_ID: process.env.TIKTOK_BUSINESS_APP_ID,
      TIKTOK_BUSINESS_APP_SECRET: process.env.TIKTOK_BUSINESS_APP_SECRET,
      TIKTOK_ADVERTISER_REDIRECT_URI: process.env.TIKTOK_ADVERTISER_REDIRECT_URI,
      TIKTOK_ACCOUNT_HOLDER_REDIRECT_URI: process.env.TIKTOK_ACCOUNT_HOLDER_REDIRECT_URI,
    };

    resetSocialStoreForTests();
    resetSocialOAuthStatesForTests();
    fetchCalls = [];

    process.env.APP_URL = 'https://marka.it.com';
    process.env.WA_AUTH_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.TIKTOK_CLIENT_KEY = 'lk_client_key_existing';
    process.env.TIKTOK_CLIENT_SECRET = 'lk_client_secret_existing_0123456789';
    delete process.env.TIKTOK_REDIRECT_URI;
    process.env.TIKTOK_BUSINESS_APP_ID = '7555111222333444';
    process.env.TIKTOK_BUSINESS_APP_SECRET = 'tt_biz_secret_0123456789abcdef';
    delete process.env.TIKTOK_ADVERTISER_REDIRECT_URI;
    delete process.env.TIKTOK_ACCOUNT_HOLDER_REDIRECT_URI;

    const store = makeEmptyStore();
    const authService = createAuthService({
      getStore: () => store,
      saveStore: () => {},
      sessionSecret: 'test-session-secret-0123456789abcdef',
      bootstrapSecret: 'test-bootstrap-secret-0123456789',
    });
    const claimed = authService.claimInitialRootOwner({
      name: 'Marka Admin',
      email: 'admin@marka.it.com',
      password: 'StrongPassword123!',
      setupSecret: 'test-bootstrap-secret-0123456789',
      defaultTenantId: 't_main',
      allTenantIds: ['t_main'],
    });
    authToken = claimed.token;

    const app = express();
    app.use(express.json());
    registerSocialRoutes(app, {
      authService,
      storeGetter: () => store,
      storeSaver: () => {},
      auditLogger: () => {},
      fetchFn: buildMockTikTokFetch(fetchCalls),
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server!.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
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

  it('exposes exact distinct production redirect URIs in /api/v1/social/overview', async () => {
    const res = await fetch(`${baseUrl}/api/v1/social/overview`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.tiktokBusinessConfigured, true);
    assert.equal(body.tiktokAdvertiserCallbackPath, '/api/v1/social/oauth/callback/tiktok_advertiser');
    assert.equal(
      body.tiktokAdvertiserRedirectUri,
      'https://marka.it.com/api/v1/social/oauth/callback/tiktok_advertiser'
    );
    assert.equal(body.tiktokAccountHolderCallbackPath, '/api/v1/social/oauth/callback/tiktok_account_holder');
    assert.equal(
      body.tiktokAccountHolderRedirectUri,
      'https://marka.it.com/api/v1/social/oauth/callback/tiktok_account_holder'
    );
    const redirectUris = body.redirectUris as Record<string, string>;
    assert.equal(redirectUris.tiktok, 'https://marka.it.com/api/v1/social/oauth/callback/tiktok');
  });

  it('completes TikTok Advertiser OAuth via /open_api/v1.3/oauth2/access_token/ and enforces advertiser guards', async () => {
    const startRes = await fetch(`${baseUrl}/api/v1/social/oauth/start/tiktok_advertiser`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(startRes.status, 200);
    const setCookies = startRes.headers.getSetCookie();
    const nonce = extractCookieValue(setCookies, 'marka_social_oauth_nonce');
    assert.ok(nonce, 'Expected browser-bound OAuth nonce cookie');
    assert.ok(
      setCookies.some((c) => /HttpOnly/i.test(c) && /SameSite=None/i.test(c) && /Secure/i.test(c)),
      'Nonce cookie must be HttpOnly; Secure; SameSite=None'
    );

    const startJson = (await startRes.json()) as { url: string; redirectUri: string; flow: string };
    assert.equal(startJson.flow, 'tiktok_advertiser');
    assert.equal(startJson.redirectUri, 'https://marka.it.com/api/v1/social/oauth/callback/tiktok_advertiser');
    const authUrl = new URL(startJson.url);
    assert.equal(authUrl.origin, 'https://business-api.tiktok.com');
    assert.equal(authUrl.pathname, '/portal/auth');
    assert.equal(authUrl.searchParams.get('app_id'), '7555111222333444');
    assert.equal(
      authUrl.searchParams.get('redirect_uri'),
      'https://marka.it.com/api/v1/social/oauth/callback/tiktok_advertiser'
    );
    const state = authUrl.searchParams.get('state')!;
    assert.ok(state);

    // Callback with trailing slash + auth_code query param (TikTok Business standard)
    const cbRes = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/tiktok_advertiser/?auth_code=adv_code_single&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: `marka_social_oauth_nonce=${nonce}` } }
    );
    assert.equal(cbRes.status, 200);
    const cbHtml = await cbRes.text();
    assert.ok(cbHtml.includes('SOCIAL_OAUTH_SUCCESS'), 'Callback should emit success postMessage');
    assert.ok(!cbHtml.includes('tt_adv_access_single_secret'), 'Callback HTML must never leak access tokens');

    // Verify exact token exchange endpoint and JSON payload
    const tokenCall = fetchCalls.find(
      (c) => c.url === 'https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/'
    );
    assert.ok(tokenCall, 'Must call /open_api/v1.3/oauth2/access_token/');
    assert.equal(tokenCall.method, 'POST');
    assert.deepEqual(JSON.parse(tokenCall.body || '{}'), {
      app_id: '7555111222333444',
      secret: 'tt_biz_secret_0123456789abcdef',
      auth_code: 'adv_code_single',
    });

    const accounts = listSocialAccounts('t_main');
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].accountType, 'tiktok_advertiser');
    assert.equal(accounts[0].providerAccountId, '7000000000000099');
    assert.equal(accounts[0].accountName, 'Marka Primary Ad Account');
    assert.ok(accounts[0].accessTokenEnc && !accounts[0].accessTokenEnc.includes('tt_adv_access_single_secret'));
    assert.equal(decryptSocialToken(accounts[0].accessTokenEnc), 'tt_adv_access_single_secret');

    // Refresh & sync work for tiktok_advertiser
    const refRes = await fetch(`${baseUrl}/api/v1/social/accounts/${accounts[0].id}/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(refRes.status, 200);

    const syncRes = await fetch(`${baseUrl}/api/v1/social/accounts/${accounts[0].id}/sync`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(syncRes.status, 200);

    // Creator endpoints cleanly reject advertiser Marketing API accounts
    const postsRes = await fetch(`${baseUrl}/api/v1/social/accounts/${accounts[0].id}/posts`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(postsRes.status, 400);
    const creatorRes = await fetch(`${baseUrl}/api/v1/social/accounts/${accounts[0].id}/tiktok/creator-info`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(creatorRes.status, 400);
  });

  it('supports multi-advertiser selection confirmation via /api/v1/social/oauth/selection/:id/confirm', async () => {
    const startRes = await fetch(`${baseUrl}/api/v1/social/oauth/start/tiktok_advertiser`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const nonce = extractCookieValue(startRes.headers.getSetCookie(), 'marka_social_oauth_nonce')!;
    const { url } = (await startRes.json()) as { url: string };
    const state = new URL(url).searchParams.get('state')!;

    const cbRes = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/tiktok_advertiser?auth_code=adv_code_multi&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: `marka_social_oauth_nonce=${nonce}` } }
    );
    assert.equal(cbRes.status, 200);
    const html = await cbRes.text();
    const match = html.match(/"pendingSelectionId":"([^"]+)"/);
    assert.ok(match && match[1], 'Expected pendingSelectionId for multiple advertisers');
    const selectionId = match[1];

    const selRes = await fetch(`${baseUrl}/api/v1/social/oauth/selection/${selectionId}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(selRes.status, 200);
    const selJson = (await selRes.json()) as { candidates: Array<{ candidateId: string; accountType: string }> };
    assert.equal(selJson.candidates.length, 2);
    assert.equal(selJson.candidates[0].accountType, 'tiktok_advertiser');

    const confirmRes = await fetch(`${baseUrl}/api/v1/social/oauth/selection/${selectionId}/confirm`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ selectedIds: [selJson.candidates[0].candidateId] }),
    });
    assert.equal(confirmRes.status, 200);
    const confirmJson = (await confirmRes.json()) as { connectedCount: number; accounts: Array<{ accountName: string }> };
    assert.equal(confirmJson.connectedCount, 1);
    assert.equal(confirmJson.accounts[0].accountName, 'Marka Ads Egypt');
  });

  it('completes TikTok Account Holder OAuth via /open_api/v1.3/tt_user/oauth2/token/ and refreshes via /tt_user/oauth2/refresh_token/', async () => {
    const startRes = await fetch(`${baseUrl}/api/v1/social/oauth/start/tiktok_account_holder`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(startRes.status, 200);
    const nonce = extractCookieValue(startRes.headers.getSetCookie(), 'marka_social_oauth_nonce')!;
    const startJson = (await startRes.json()) as { url: string; redirectUri: string; flow: string };
    assert.equal(startJson.flow, 'tiktok_account_holder');
    assert.equal(startJson.redirectUri, 'https://marka.it.com/api/v1/social/oauth/callback/tiktok_account_holder');
    const authUrl = new URL(startJson.url);
    assert.equal(authUrl.origin, 'https://www.tiktok.com');
    assert.equal(authUrl.pathname, '/v2/auth/authorize/');
    assert.equal(authUrl.searchParams.get('client_key'), '7555111222333444');
    assert.equal(
      authUrl.searchParams.get('redirect_uri'),
      'https://marka.it.com/api/v1/social/oauth/callback/tiktok_account_holder'
    );
    const state = authUrl.searchParams.get('state')!;

    const cbRes = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/tiktok_account_holder?code=holder_code_abc&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: `marka_social_oauth_nonce=${nonce}` } }
    );
    assert.equal(cbRes.status, 200);
    const html = await cbRes.text();
    assert.ok(html.includes('SOCIAL_OAUTH_SUCCESS'));

    // Verify exact Account Holder token exchange endpoint and JSON payload
    const tokenCall = fetchCalls.find(
      (c) => c.url === 'https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/'
    );
    assert.ok(tokenCall, 'Must call /open_api/v1.3/tt_user/oauth2/token/');
    assert.equal(tokenCall.method, 'POST');
    assert.deepEqual(JSON.parse(tokenCall.body || '{}'), {
      client_id: '7555111222333444',
      client_secret: 'tt_biz_secret_0123456789abcdef',
      grant_type: 'authorization_code',
      auth_code: 'holder_code_abc',
      redirect_uri: 'https://marka.it.com/api/v1/social/oauth/callback/tiktok_account_holder',
    });

    const accounts = listSocialAccounts('t_main');
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].accountType, 'tiktok_business_account');
    assert.equal(accounts[0].accountName, 'Marka Organic Brand');
    assert.equal(accounts[0].username, 'marka.organic');
    assert.equal(decryptSocialToken(accounts[0].accessTokenEnc!), 'tt_holder_access_secret_1');
    assert.equal(decryptSocialToken(accounts[0].refreshTokenEnc!), 'tt_holder_refresh_secret_1');

    // Refresh uses /open_api/v1.3/tt_user/oauth2/refresh_token/
    const refreshRes = await fetch(`${baseUrl}/api/v1/social/accounts/${accounts[0].id}/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(refreshRes.status, 200);
    const refreshCall = fetchCalls.find(
      (c) => c.url === 'https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/refresh_token/'
    );
    assert.ok(refreshCall, 'Must call /open_api/v1.3/tt_user/oauth2/refresh_token/');
    assert.equal(decryptSocialToken(listSocialAccounts('t_main')[0].accessTokenEnc!), 'tt_holder_access_secret_2');

    // Sync uses /open_api/v1.3/business/get/
    const syncRes = await fetch(`${baseUrl}/api/v1/social/accounts/${accounts[0].id}/sync`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(syncRes.status, 200);
  });

  it('preserves existing Login Kit v2 flow and stores Advertiser, Account Holder, and Login Kit tokens separately', async () => {
    // 1. Existing Login Kit v2
    const lkStart = await fetch(`${baseUrl}/api/v1/social/oauth/start/tiktok`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(lkStart.status, 200);
    const lkNonce = extractCookieValue(lkStart.headers.getSetCookie(), 'marka_social_oauth_nonce')!;
    const lkUrl = new URL(((await lkStart.json()) as { url: string }).url);
    assert.equal(lkUrl.searchParams.get('client_key'), 'lk_client_key_existing');
    assert.ok(lkUrl.searchParams.get('code_challenge'), 'Login Kit v2 must still send PKCE code_challenge');
    assert.equal(lkUrl.searchParams.get('redirect_uri'), 'https://marka.it.com/api/v1/social/oauth/callback/tiktok');

    const lkCb = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/tiktok?code=lk_code_1&state=${encodeURIComponent(lkUrl.searchParams.get('state')!)}`,
      { headers: { Cookie: `marka_social_oauth_nonce=${lkNonce}` } }
    );
    assert.equal(lkCb.status, 200);
    assert.ok((await lkCb.text()).includes('SOCIAL_OAUTH_SUCCESS'));

    // 2. TikTok Account Holder (returns SAME open_id 'shared_tt_open_id_123')
    const holderStart = await fetch(`${baseUrl}/api/v1/social/oauth/start/tiktok_account_holder`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const holderNonce = extractCookieValue(holderStart.headers.getSetCookie(), 'marka_social_oauth_nonce')!;
    const holderState = new URL(((await holderStart.json()) as { url: string }).url).searchParams.get('state')!;
    const holderCb = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/tiktok_account_holder?code=holder_code_1&state=${encodeURIComponent(holderState)}`,
      { headers: { Cookie: `marka_social_oauth_nonce=${holderNonce}` } }
    );
    assert.equal(holderCb.status, 200);

    // 3. TikTok Advertiser
    const advStart = await fetch(`${baseUrl}/api/v1/social/oauth/start/tiktok_advertiser`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const advNonce = extractCookieValue(advStart.headers.getSetCookie(), 'marka_social_oauth_nonce')!;
    const advState = new URL(((await advStart.json()) as { url: string }).url).searchParams.get('state')!;
    const advCb = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/tiktok_advertiser?auth_code=adv_code_single&state=${encodeURIComponent(advState)}`,
      { headers: { Cookie: `marka_social_oauth_nonce=${advNonce}` } }
    );
    assert.equal(advCb.status, 200);

    // All three accounts coexist separately with distinct encrypted tokens
    const all = listSocialAccounts('t_main');
    assert.equal(all.length, 3);
    const byType = new Map(all.map((a) => [a.accountType, a]));
    assert.equal(decryptSocialToken(byType.get('tiktok_user')!.accessTokenEnc!), 'tt_login_kit_access_secret');
    assert.equal(decryptSocialToken(byType.get('tiktok_business_account')!.accessTokenEnc!), 'tt_holder_access_secret_1');
    assert.equal(decryptSocialToken(byType.get('tiktok_advertiser')!.accessTokenEnc!), 'tt_adv_access_single_secret');
    assert.ok(fetchCalls.some((c) => c.url === 'https://open.tiktokapis.com/v2/oauth/token/'));
  });

  it('prevents CSRF, cross-flow state replay, tampered state, and redirect URI collisions', async () => {
    const advStart = await fetch(`${baseUrl}/api/v1/social/oauth/start/tiktok_advertiser`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const advNonce = extractCookieValue(advStart.headers.getSetCookie(), 'marka_social_oauth_nonce')!;
    const advState = new URL(((await advStart.json()) as { url: string }).url).searchParams.get('state')!;

    // Missing nonce cookie -> rejected (400)
    const missingCookie = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/tiktok_advertiser?auth_code=x&state=${encodeURIComponent(advState)}`
    );
    assert.equal(missingCookie.status, 400);
    assert.ok((await missingCookie.text()).includes('SOCIAL_OAUTH_ERROR'));

    // Cross-flow attack: Advertiser state sent to Account Holder callback -> rejected (400)
    const crossFlow = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/tiktok_account_holder?code=x&state=${encodeURIComponent(advState)}`,
      { headers: { Cookie: `marka_social_oauth_nonce=${advNonce}` } }
    );
    assert.equal(crossFlow.status, 400);
    assert.ok((await crossFlow.text()).includes('SOCIAL_OAUTH_ERROR'));

    // Tampered state -> rejected (400)
    const tampered = await fetch(
      `${baseUrl}/api/v1/social/oauth/callback/tiktok_advertiser?auth_code=x&state=${encodeURIComponent(advState + 'tamper')}`,
      { headers: { Cookie: `marka_social_oauth_nonce=${advNonce}` } }
    );
    assert.equal(tampered.status, 400);

    // Zero token exchange requests were made for rejected callbacks
    assert.equal(fetchCalls.length, 0);

    // Misconfigured redirect URI collision guard
    process.env.TIKTOK_ADVERTISER_REDIRECT_URI = 'https://marka.it.com/api/v1/social/oauth/callback/tiktok';
    const advCollision = buildTikTokAdvertiserAuthorizeUrl('dummy_state');
    assert.equal(advCollision.ok, false);
    if (!advCollision.ok) {
      assert.match(advCollision.error, /separate from Login Kit/);
    }
    delete process.env.TIKTOK_ADVERTISER_REDIRECT_URI;

    process.env.TIKTOK_ACCOUNT_HOLDER_REDIRECT_URI =
      'https://marka.it.com/api/v1/social/oauth/callback/tiktok_advertiser';
    const holderCollision = buildTikTokAccountHolderAuthorizeUrl('dummy_state');
    assert.equal(holderCollision.ok, false);
    if (!holderCollision.ok) {
      assert.match(holderCollision.error, /separate from Login Kit/);
    }
  });
});
