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
});
