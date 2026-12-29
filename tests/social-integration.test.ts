import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it, beforeEach } from 'node:test';
import { createCrmApp } from '../server/createApp.ts';
import type { AppStoreData } from '../src/types.ts';
import {
  consumeSocialOAuthState,
  createSocialOAuthState,
  resetSocialOAuthStatesForTests,
} from '../server/social/socialOAuth.ts';
import {
  FACEBOOK_PAGE_INSIGHT_METRICS,
  getMetaInsightsWithFallback,
  INSTAGRAM_GRAPH_INSIGHT_METRICS,
  MetaApiError,
  parseMetaWebhookPayload,
  verifyMetaWebhookSignature,
} from '../server/social/metaAdapter.ts';
import { verifyTikTokWebhookSignature } from '../server/social/tiktokAdapter.ts';
import {
  encryptSocialToken,
  resetSocialStoreForTests,
  saveSocialAccount,
  toPublicSocialAccount,
} from '../server/social/socialStore.ts';

function makeEmptyStore(): AppStoreData {
  const now = new Date().toISOString();
  return {
    tenants: [
      {
        id: 't_a',
        name: 'Tenant A',
        slug: 'tenant-a',
        status: 'active',
        industry: 'Retail',
        currency: 'USD',
        timezone: 'UTC',
        plan: 'pro',
        createdAt: now,
      },
      {
        id: 't_b',
        name: 'Tenant B',
        slug: 'tenant-b',
        status: 'active',
        industry: 'Services',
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

function makeTestServer(store: AppStoreData) {
  const crm = createCrmApp({
    getStore: () => store,
    saveStore: () => {},
    sessionSecret: 'test-session-secret-0123456789abcdef',
    bootstrapSecret: 'test-bootstrap-secret-0123456789',
  });
  const server = crm.app.listen(0, '127.0.0.1');
  return { crm, server };
}

async function apiRequest(
  server: ReturnType<typeof makeTestServer>['server'],
  path: string,
  opts: {
    method?: string;
    token?: string;
    body?: unknown;
    rawBody?: string;
    headers?: Record<string, string>;
  } = {}
) {
  const addr = server.address() as { port: number };
  const headers: Record<string, string> = {
    ...(opts.rawBody !== undefined ? { 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }),
    ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    ...(opts.headers || {}),
  };
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.rawBody !== undefined ? opts.rawBody : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, data: json, raw: text };
}

describe('Social Media Integration (Security, Webhooks, Identities & Manual Merge)', () => {
  beforeEach(() => {
    resetSocialStoreForTests();
    resetSocialOAuthStatesForTests();
    process.env.WA_AUTH_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.META_APP_ID = 'meta_test_app_id';
    process.env.META_APP_SECRET = 'meta_test_app_secret_0123456789';
    process.env.META_WEBHOOK_VERIFY_TOKEN = 'meta_verify_tok_0123456789';
    process.env.TIKTOK_CLIENT_KEY = 'tt_test_key';
    process.env.TIKTOK_CLIENT_SECRET = 'tt_test_secret_0123456789';
  });

  it('validates HMAC-signed OAuth state, browser-bound nonce, platform mismatch, and single-use replay prevention', () => {
    const created = createSocialOAuthState({
      tenantId: 't_a',
      userId: 'u_1',
      userName: 'Admin',
      platform: 'facebook',
      usePkce: false,
    });

    // Wrong nonce fails
    const badNonce = consumeSocialOAuthState(created.state, 'facebook', 'wrong_nonce');
    assert.equal(badNonce.ok, false);

    // Fresh state succeeds once and rejects replay
    const second = createSocialOAuthState({
      tenantId: 't_a',
      userId: 'u_1',
      userName: 'Admin',
      platform: 'tiktok',
      usePkce: true,
    });
    assert.ok(second.codeChallenge && second.codeVerifier);

    const wrongPlatform = consumeSocialOAuthState(second.state, 'facebook', second.nonce);
    assert.equal(wrongPlatform.ok, false);

    const ok = consumeSocialOAuthState(second.state, 'tiktok', second.nonce);
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.payload.tenantId, 't_a');
      assert.equal(ok.codeVerifier, second.codeVerifier);
    }

    const replay = consumeSocialOAuthState(second.state, 'tiktok', second.nonce);
    assert.equal(replay.ok, false);
  });

  it('encrypts social tokens with AES-256-GCM and never leaks them in public account objects', () => {
    const secret = 'EAAG_SUPER_SECRET_PAGE_TOKEN';
    const enc = encryptSocialToken(secret);
    assert.ok(!enc.includes(secret));

    const record = saveSocialAccount({
      id: 'soc_fb_1',
      tenantId: 't_a',
      platform: 'facebook',
      providerAccountId: 'page_123',
      accountName: 'Marka Page',
      accountType: 'facebook_page',
      status: 'connected',
      permissions: [],
      userTokenEnc: enc,
      accessTokenEnc: enc,
      refreshSupported: false,
      scope: 'pages_show_list',
      providerIdentifiers: { pageId: 'page_123' },
      connectedAt: new Date().toISOString(),
    });

    const pub = toPublicSocialAccount(record) as unknown as Record<string, unknown>;
    assert.equal(pub.accessTokenEnc, undefined);
    assert.equal(pub.userTokenEnc, undefined);
    assert.equal(pub.refreshTokenEnc, undefined);
    assert.ok(!JSON.stringify(pub).includes(secret));
  });

  it('verifies Meta & TikTok webhook HMAC signatures strictly and parses Meta DM payloads', () => {
    const raw = JSON.stringify({
      object: 'page',
      entry: [
        {
          id: 'page_123',
          messaging: [
            {
              sender: { id: 'psid_999' },
              recipient: { id: 'page_123' },
              timestamp: 1735000000000,
              message: { mid: 'mid_abc', text: 'Hello from Messenger' },
            },
          ],
        },
      ],
    });
    const goodSig = `sha256=${crypto.createHmac('sha256', process.env.META_APP_SECRET!).update(raw).digest('hex')}`;
    assert.equal(verifyMetaWebhookSignature(raw, goodSig, process.env.META_APP_SECRET), true);
    assert.equal(verifyMetaWebhookSignature(raw, 'sha256=deadbeef', process.env.META_APP_SECRET), false);
    assert.equal(verifyMetaWebhookSignature(raw, undefined, process.env.META_APP_SECRET), false);

    const parsed = parseMetaWebhookPayload(JSON.parse(raw));
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].platform, 'facebook');
    assert.equal(parsed[0].kind, 'message');
    assert.equal(parsed[0].senderExternalId, 'psid_999');
    assert.equal(parsed[0].text, 'Hello from Messenger');

    // TikTok signature verification
    const ts = String(Math.floor(Date.now() / 1000));
    const ttBody = JSON.stringify({ event: 'video.publish.complete', user_openid: 'open_1' });
    const ttHex = crypto
      .createHmac('sha256', process.env.TIKTOK_CLIENT_SECRET!)
      .update(`${ts}.${ttBody}`)
      .digest('hex');
    assert.equal(verifyTikTokWebhookSignature(ttBody, `t=${ts},s=${ttHex}`, process.env.TIKTOK_CLIENT_SECRET), true);
    assert.equal(verifyTikTokWebhookSignature(ttBody, `t=${ts},s=00`, process.env.TIKTOK_CLIENT_SECRET), false);
  });

  it('handles signed Meta webhook verification, deduplication, inbound DM ingestion, contact merge, and tenant isolation', async () => {
    const store = makeEmptyStore();
    const { crm, server } = makeTestServer(store);
    await new Promise<void>((resolve) => server.once('listening', resolve));

    try {
      // Setup root admin in Tenant A
      const setup = await apiRequest(server, '/api/v1/auth/setup', {
        method: 'POST',
        body: {
          name: 'Root Admin',
          email: 'root@social.test',
          password: 'Password123!',
          setupSecret: 'test-bootstrap-secret-0123456789',
          tenantId: 't_a',
        },
      });
      assert.equal(setup.status, 201);
      const tokenA = (setup.data as { token: string }).token;

      // Register isolated user in Tenant B
      crm.authService.registerAuthUser({
        email: 'b@social.test',
        name: 'Tenant B User',
        password: 'Password123!',
        role: 'Admin',
        actorRole: 'business_user',
        tenantId: 't_b',
        allowedTenantIds: ['t_b'],
        platformScope: 'tenant',
      });
      const loginB = await apiRequest(server, '/api/v1/auth/login', {
        method: 'POST',
        body: { email: 'b@social.test', password: 'Password123!' },
      });
      const tokenB = (loginB.data as { token: string }).token;

      // Connect a Facebook Page in Tenant A (with encrypted token)
      saveSocialAccount({
        id: 'soc_fb_ta',
        tenantId: 't_a',
        platform: 'facebook',
        providerAccountId: 'pg_ta',
        accountName: 'Tenant A Page',
        accountType: 'facebook_page',
        status: 'connected',
        permissions: [{ scope: 'pages_messaging', label: 'Messaging', granted: true }],
        accessTokenEnc: encryptSocialToken('fake_tok_for_unit_test'),
        refreshSupported: false,
        scope: 'pages_messaging',
        providerIdentifiers: { pageId: 'pg_ta' },
        connectedAt: new Date().toISOString(),
      });

      // Verify Meta hub challenge
      const badChallenge = await apiRequest(
        server,
        '/api/v1/webhooks/social/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345'
      );
      assert.equal(badChallenge.status, 403);

      const okChallenge = await apiRequest(
        server,
        '/api/v1/webhooks/social/meta?hub.mode=subscribe&hub.verify_token=meta_verify_tok_0123456789&hub.challenge=CHAL_99'
      );
      assert.equal(okChallenge.status, 200);
      assert.equal(okChallenge.raw, 'CHAL_99');

      // Send signed incoming Messenger webhook
      const payloadStr = JSON.stringify({
        object: 'page',
        entry: [
          {
            id: 'pg_ta',
            messaging: [
              {
                sender: { id: 'psid_cust_1' },
                recipient: { id: 'pg_ta' },
                timestamp: Date.now(),
                message: { mid: 'mid_unique_1', text: 'Price please?' },
              },
            ],
          },
        ],
      });
      const sig = `sha256=${crypto.createHmac('sha256', process.env.META_APP_SECRET!).update(payloadStr).digest('hex')}`;

      const badSigRes = await apiRequest(server, '/api/v1/webhooks/social/meta', {
        method: 'POST',
        rawBody: payloadStr,
        headers: { 'X-Hub-Signature-256': 'sha256=invalid' },
      });
      assert.equal(badSigRes.status, 401);

      const wh1 = await apiRequest(server, '/api/v1/webhooks/social/meta', {
        method: 'POST',
        rawBody: payloadStr,
        headers: { 'X-Hub-Signature-256': sig },
      });
      assert.equal(wh1.status, 200);
      assert.equal((wh1.data as { processed: number }).processed, 1);

      // Replay identical event -> deduplicated
      const wh2 = await apiRequest(server, '/api/v1/webhooks/social/meta', {
        method: 'POST',
        rawBody: payloadStr,
        headers: { 'X-Hub-Signature-256': sig },
      });
      assert.equal(wh2.status, 200);
      assert.equal((wh2.data as { duplicates: number }).duplicates, 1);
      assert.equal(store.messages.length, 1);

      const fbContact = store.contacts[0];
      assert.equal(fbContact.tenantId, 't_a');
      assert.equal(fbContact.primaryPlatform, 'facebook');

      // Tenant B Admin can only see Tenant B's accounts (empty — never Tenant A's!) and gets 404 on Tenant A contacts
      const bAccounts = await apiRequest(server, '/api/v1/social/accounts', { token: tokenB });
      assert.equal(bAccounts.status, 200);
      assert.equal((bAccounts.data as { accounts: unknown[] }).accounts.length, 0);

      const bIdentities = await apiRequest(server, `/api/v1/contacts/${fbContact.id}/identities`, { token: tokenB });
      assert.equal(bIdentities.status, 404);

      // Create a WhatsApp contact in Tenant A with an opportunity and merge the Facebook duplicate into it
      const waContact = {
        id: 'ct_wa_target',
        tenantId: 't_a',
        name: 'Sara Customer',
        phone: '+201001234567',
        whatsappId: '201001234567@s.whatsapp.net',
        source: 'whatsapp',
        tags: ['vip'],
        customFields: { city: 'Cairo' },
        notes: 'Existing WhatsApp note',
        createdAt: new Date().toISOString(),
        lastActivityAt: new Date().toISOString(),
      };
      store.contacts.push(waContact);
      store.opportunities.push({
        id: 'opp_fb_1',
        tenantId: 't_a',
        title: 'FB Deal',
        value: 500,
        contactId: fbContact.id,
        pipelineId: 'p_1',
        stageId: 's_1',
        status: 'open',
        expectedCloseDate: new Date().toISOString().slice(0, 10),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      const mergeRes = await apiRequest(server, `/api/v1/contacts/${waContact.id}/merge`, {
        method: 'POST',
        token: tokenA,
        body: { sourceContactId: fbContact.id },
      });
      assert.equal(mergeRes.status, 200);
      const mergeBody = mergeRes.data as {
        merged: boolean;
        identities: Array<{ platform: string; externalId: string }>;
        summary: { movedConversations: number; movedMessages: number; movedOpportunities: number; movedIdentities: number };
      };
      assert.equal(mergeBody.merged, true);
      assert.equal(mergeBody.summary.movedConversations, 1);
      assert.equal(mergeBody.summary.movedMessages, 1);
      assert.equal(mergeBody.summary.movedOpportunities, 1);
      assert.equal(mergeBody.summary.movedIdentities, 1);
      assert.ok(mergeBody.identities.some((i) => i.platform === 'whatsapp'));
      assert.ok(mergeBody.identities.some((i) => i.platform === 'facebook' && i.externalId === 'psid_cust_1'));

      // Explicit TikTok DM attempt is honestly rejected without fallback
      const convId = store.conversations[0].id;
      const ttSend = await apiRequest(server, `/api/v1/conversations/${convId}/social-messages`, {
        method: 'POST',
        token: tokenA,
        body: { platform: 'tiktok', content: 'Hi' },
      });
      assert.equal(ttSend.status, 400);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('uses supported Facebook Page insights metrics and never sends deprecated metric names', async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      return new Response(
        JSON.stringify({
          data: [
            { name: 'page_total_media_view_unique', title: 'Unique Media Views', period: 'day', values: [{ value: 142 }] },
            { name: 'page_media_view', title: 'Media Views', period: 'day', values: [{ value: 380 }] },
            { name: 'page_post_engagements', title: 'Post Engagements', period: 'day', values: [{ value: 27 }] },
            { name: 'page_follows', title: 'Page Followers', period: 'day', values: [{ value: 910 }] },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const result = await getMetaInsightsWithFallback('12345', 'fake_token', 'facebook', mockFetch);
    assert.equal(requestedUrls.length, 1);
    const parsed = new URL(requestedUrls[0]);
    const requestedMetrics = parsed.searchParams.get('metric') || '';
    assert.equal(requestedMetrics, FACEBOOK_PAGE_INSIGHT_METRICS.map((m) => m.name).join(','));
    assert.ok(!requestedMetrics.includes('page_impressions_unique'));
    assert.ok(!requestedMetrics.includes('page_fans'));
    assert.equal(parsed.searchParams.get('period'), 'day');
    assert.equal(result.unsupportedMetrics.length, 0);
    assert.equal(result.metrics.length, 4);
    assert.equal(result.metrics[0].value, 142);
    assert.equal(result.metrics[3].value, 910);
  });

  it('retries individually on (#100) invalid metric error and returns supported metrics with note', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const parsed = new URL(String(input));
      const metric = parsed.searchParams.get('metric') || '';
      if (metric.includes(',')) {
        return new Response(
          JSON.stringify({ error: { message: '(#100) The value must be a valid insights metric', code: 100 } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (metric === 'page_total_media_view_unique') {
        return new Response(
          JSON.stringify({ error: { message: '(#100) The value must be a valid insights metric', code: 100 } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ data: [{ name: metric, period: 'day', values: [{ value: 55 }] }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const result = await getMetaInsightsWithFallback('12345', 'fake_token', 'facebook', mockFetch);
    assert.deepEqual(result.unsupportedMetrics, ['page_total_media_view_unique']);
    assert.equal(result.metrics.length, 3);
    assert.ok(result.metrics.every((m) => m.value === 55));
    assert.ok(result.note?.includes('page_total_media_view_unique'));
  });

  it('falls back to real Facebook Page followers_count/fan_count when all insights metrics return #100', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const parsed = new URL(String(input));
      if (parsed.pathname.endsWith('/insights')) {
        return new Response(
          JSON.stringify({ error: { message: '(#100) The value must be a valid insights metric', code: 100 } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ followers_count: 1204, fan_count: 980 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const result = await getMetaInsightsWithFallback('12345', 'fake_token', 'facebook', mockFetch);
    assert.equal(result.unsupportedMetrics.length, FACEBOOK_PAGE_INSIGHT_METRICS.length);
    assert.deepEqual(
      result.metrics.map((m) => ({ name: m.name, value: m.value })),
      [
        { name: 'followers_count', value: 1204 },
        { name: 'fan_count', value: 980 },
      ]
    );
    assert.ok(result.note?.includes('live Page totals'));
  });

  it('does not swallow Meta permission errors on insights', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({ error: { message: '(#200) Requires read_insights permission', code: 200 } }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );

    await assert.rejects(
      () => getMetaInsightsWithFallback('12345', 'fake_token', 'facebook', mockFetch),
      (err: unknown) => err instanceof MetaApiError && err.code === 200
    );
  });

  it('uses modern Instagram Graph insights metrics without deprecated impressions/profile_views', async () => {
    let seenUrl = '';
    const mockFetch: typeof fetch = async (input) => {
      seenUrl = String(input);
      return new Response(
        JSON.stringify({
          data: [
            { name: 'reach', title: 'Reach', period: 'day', total_value: { value: 412 } },
            { name: 'views', title: 'Views', period: 'day', total_value: { value: 789 } },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const result = await getMetaInsightsWithFallback('ig_999', 'fake_token', 'instagram', mockFetch);
    const parsed = new URL(seenUrl);
    assert.equal(parsed.searchParams.get('metric'), INSTAGRAM_GRAPH_INSIGHT_METRICS.map((m) => m.name).join(','));
    assert.equal(parsed.searchParams.get('metric_type'), 'total_value');
    assert.ok(!(parsed.searchParams.get('metric') || '').includes('impressions'));
    assert.ok(!(parsed.searchParams.get('metric') || '').includes('profile_views'));
    assert.equal(result.metrics[0].value, 412);
    assert.equal(result.metrics[1].value, 789);
  });

  it('ingests Instagram entry.changes messages webhooks and syncs FB/IG conversations via Graph API without duplicates or auto-replies', async () => {
    const store = makeEmptyStore();
    store.workflows.push({
      id: 'wf_ig_dm',
      tenantId: 't_a',
      name: 'IG DM Tagging',
      description: 'Tags IG leads on live inbound DMs',
      status: 'active',
      triggerType: 'instagram.dm_received',
      version: 1,
      runsTotal: 0,
      runsSuccess: 0,
      runsFailed: 0,
      nodes: [
        {
          id: 'n_trig',
          kind: 'trigger',
          label: 'IG DM',
          subtitle: 'Instagram DM',
          config: { triggerType: 'instagram.dm_received' },
          position: { x: 0, y: 0 },
        },
        {
          id: 'n_tag',
          kind: 'action',
          label: 'Tag IG Lead',
          subtitle: 'Add tag',
          actionId: 'add_tag',
          config: { tagName: 'ig_inbound' },
          position: { x: 200, y: 0 },
        },
      ],
      graph: {
        nodes: [
          {
            id: 'n_trig',
            kind: 'trigger',
            label: 'IG DM',
            subtitle: 'Instagram DM',
            config: { triggerType: 'instagram.dm_received' },
            position: { x: 0, y: 0 },
          },
          {
            id: 'n_tag',
            kind: 'action',
            label: 'Tag IG Lead',
            subtitle: 'Add tag',
            actionId: 'add_tag',
            config: { tagName: 'ig_inbound' },
            position: { x: 200, y: 0 },
          },
        ],
        edges: [
          {
            id: 'e_1',
            sourceNodeId: 'n_trig',
            sourceHandle: 'default',
            targetNodeId: 'n_tag',
          },
        ],
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) {
        return originalFetch(input, init);
      }
      if (url.includes('/fb_pg_900/conversations') && url.includes('platform=instagram')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'conv_ig_1',
                updated_time: new Date().toISOString(),
                participants: {
                  data: [
                    { id: 'ig_biz_901', username: 'ig_store' },
                    { id: 'ig_sender_44', username: 'nadia_ig', name: 'Nadia IG' },
                  ],
                },
                messages: {
                  data: [
                    {
                      id: 'ig_changes_mid_1',
                      message: 'Hello from IG changes webhook!',
                      from: { id: 'ig_sender_44', username: 'nadia_ig' },
                      created_time: new Date().toISOString(),
                    },
                    {
                      id: 'ig_hist_mid_2',
                      message: 'Previous IG DM question',
                      from: { id: 'ig_sender_44', username: 'nadia_ig' },
                      created_time: new Date(Date.now() - 120_000).toISOString(),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/fb_pg_900/conversations')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'conv_fb_1',
                updated_time: new Date().toISOString(),
                participants: {
                  data: [
                    { id: 'fb_pg_900', name: 'FB Store Page' },
                    { id: 'psid_hist_88', name: 'Karim FB' },
                  ],
                },
                messages: {
                  data: [
                    {
                      id: 'fb_hist_mid_1',
                      message: 'Hi from Messenger history',
                      from: { id: 'psid_hist_88', name: 'Karim FB' },
                      created_time: new Date(Date.now() - 60_000).toISOString(),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { server } = makeTestServer(store);
    await new Promise<void>((resolve) => server.once('listening', resolve));

    try {
      const setup = await apiRequest(server, '/api/v1/auth/setup', {
        method: 'POST',
        body: {
          name: 'Owner User',
          email: 'owner2@social.test',
          password: 'Password123!',
          setupSecret: 'test-bootstrap-secret-0123456789',
          tenantId: 't_a',
        },
      });
      assert.equal(setup.status, 201);
      const tokenA = (setup.data as { token: string }).token;

      saveSocialAccount({
        id: 'soc_fb_inbox',
        tenantId: 't_a',
        platform: 'facebook',
        providerAccountId: 'fb_pg_900',
        accountName: 'FB Store Page',
        accountType: 'facebook_page',
        status: 'connected',
        permissions: [{ scope: 'pages_messaging', label: 'Pages Messaging', granted: true }],
        accessTokenEnc: encryptSocialToken('fb_page_tok'),
        refreshSupported: false,
        scope: 'pages_messaging',
        providerIdentifiers: { pageId: 'fb_pg_900' },
        connectedAt: new Date().toISOString(),
      });

      saveSocialAccount({
        id: 'soc_ig_inbox',
        tenantId: 't_a',
        platform: 'instagram',
        providerAccountId: 'ig_biz_901',
        accountName: '@ig_store',
        username: 'ig_store',
        accountType: 'instagram_business',
        status: 'connected',
        permissions: [{ scope: 'instagram_manage_messages', label: 'IG Messages', granted: true }],
        accessTokenEnc: encryptSocialToken('ig_page_tok'),
        refreshSupported: false,
        scope: 'instagram_manage_messages',
        providerIdentifiers: { igUserId: 'ig_biz_901', linkedPageId: 'fb_pg_900' },
        connectedAt: new Date().toISOString(),
      });

      // Verify /api/v1/webhooks/social/instagram GET challenge works too
      const igChallenge = await apiRequest(
        server,
        '/api/v1/webhooks/social/instagram?hub.mode=subscribe&hub.verify_token=meta_verify_tok_0123456789&hub.challenge=IG_OK'
      );
      assert.equal(igChallenge.status, 200);
      assert.equal(igChallenge.raw, 'IG_OK');

      // Instagram Graph v21+ entry[].changes[] with field='messages'
      const igChangesPayload = JSON.stringify({
        object: 'instagram',
        entry: [
          {
            id: 'ig_biz_901',
            time: Math.floor(Date.now() / 1000),
            changes: [
              {
                field: 'messages',
                value: {
                  sender: { id: 'ig_sender_44' },
                  recipient: { id: 'ig_biz_901' },
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  message: {
                    mid: 'ig_changes_mid_1',
                    text: 'Hello from IG changes webhook!',
                  },
                },
              },
            ],
          },
        ],
      });
      const sig = `sha256=${crypto.createHmac('sha256', process.env.META_APP_SECRET!).update(igChangesPayload).digest('hex')}`;

      const whRes = await apiRequest(server, '/api/v1/webhooks/social/instagram', {
        method: 'POST',
        rawBody: igChangesPayload,
        headers: { 'X-Hub-Signature-256': sig },
      });
      assert.equal(whRes.status, 200);
      assert.equal((whRes.data as { processed: number }).processed, 1);
      assert.equal(store.messages.length, 1);
      assert.equal(store.messages[0].platform, 'instagram');
      assert.equal(store.messages[0].content, 'Hello from IG changes webhook!');
      assert.equal(store.executions.length, 1); // Live webhook triggers automations

      // Now test Graph API Inbox Sync (/api/v1/social/sync-inbox)
      const sync1 = await apiRequest(server, '/api/v1/social/sync-inbox', {
        method: 'POST',
        token: tokenA,
      });
      assert.equal(sync1.status, 200);
      const s1 = sync1.data as {
        ok: boolean;
        accountsSynced: number;
        conversationsSynced: number;
        messagesSynced: number;
      };
      assert.equal(s1.ok, true);
      assert.equal(s1.accountsSynced, 2);
      assert.equal(s1.conversationsSynced, 2);
      assert.equal(s1.messagesSynced, 2); // ig_changes_mid_1 deduplicated, ig_hist_mid_2 + fb_hist_mid_1 added
      assert.equal(store.messages.length, 3);
      assert.equal(store.executions.length, 1); // Historical sync MUST NOT trigger inbound automations/AI

      // Idempotent second sync adds 0 duplicate messages
      const sync2 = await apiRequest(server, '/api/v1/social/sync-inbox', {
        method: 'POST',
        token: tokenA,
      });
      assert.equal(sync2.status, 200);
      assert.equal((sync2.data as { messagesSynced: number }).messagesSynced, 0);
      assert.equal(store.messages.length, 3);
    } finally {
      globalThis.fetch = originalFetch;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
