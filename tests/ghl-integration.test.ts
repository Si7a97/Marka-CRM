import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createAuthService } from '../server/auth.ts';
import {
  buildAuthorizeUrl,
  createOAuthState,
  ensureFreshAccessToken,
  exchangeCodeForLocation,
  refreshLocationTokens,
  verifyOAuthState,
} from '../server/ghl/ghlOAuth.ts';
import {
  getDecryptedAccessToken,
  getDecryptedAgencyAccessToken,
  getInstallation,
  getLocation,
  linkLocationToTenant,
  resetGhlStoreForTests,
  toPublicLocation,
  unlinkLocationFromTenant,
  upsertLocationConnection,
  upsertParticipantMapping,
  getGhlStoreCounts,
} from '../server/ghl/ghlStore.ts';
import {
  handleGhlAppLifecycleWebhook,
  parseProviderOutboundPayload,
  verifyGhlWebhookSignature,
} from '../server/ghl/ghlWebhooks.ts';
import {
  describeNativeGhlSupport,
  resolveMappedConversationForGhlContact,
  syncMessageToGhlNative,
} from '../server/ghl/ghlSync.ts';
import { registerGhlRoutes } from '../server/ghl/ghlRoutes.ts';
import { createGhlClient, type GhlClient } from '../server/ghl/ghlClient.ts';
import type { EnqueueOutgoingInput, EnqueueOutgoingResult } from '../server/outgoingDispatcher.ts';
import type { AppStoreData, Conversation, Message, Tenant, WhatsAppSession } from '../src/types.ts';

const TEST_STATE_SECRET = 'test-ghl-state-secret-0123456789abcdef';
const TEST_ENCRYPTION_KEY = 'b'.repeat(64);

function makeTenant(id: string): Tenant {
  return {
    id,
    name: `Tenant ${id}`,
    slug: id,
    industry: 'SaaS',
    status: 'active',
    plan: 'Growth',
    timezone: 'Africa/Cairo',
    currency: 'EGP',
    createdAt: new Date().toISOString(),
  };
}

function makeSession(tenantId: string): WhatsAppSession {
  return {
    id: `wa_${tenantId}`,
    tenantId,
    phoneNumber: '+201001112233',
    displayName: 'Test Biz',
    status: 'Connected',
    library: 'Baileys',
    workerId: `worker-${tenantId}`,
    credentialsEncrypted: true,
    lastSeenAt: new Date().toISOString(),
    messagesToday: 0,
    reconnectAttempts: 0,
    isLiveSession: true,
  };
}

function makeGroupConversation(tenantId: string, id: string): Conversation {
  return {
    id,
    tenantId,
    externalChatId: '120363000000000001@g.us',
    type: 'group',
    subject: 'VIP Clients Group',
    participantCount: 12,
    status: 'open',
    tags: [],
    unreadCount: 2,
    aiEnabled: true,
    aiPausedByHuman: false,
    aiStatus: 'active',
    lastMessagePreview: 'Hello group',
    lastMessageAt: new Date().toISOString(),
  };
}

function makePrivateConversation(tenantId: string, id: string): Conversation {
  return {
    id,
    tenantId,
    externalChatId: '201009998877@s.whatsapp.net',
    type: 'private',
    subject: 'Customer One',
    status: 'open',
    tags: [],
    unreadCount: 0,
    aiEnabled: false,
    aiPausedByHuman: false,
    aiStatus: 'disabled',
    lastMessagePreview: 'Hi',
    lastMessageAt: new Date().toISOString(),
  };
}

function makeMessage(overrides: Partial<Message> & { id: string; conversationId: string }): Message {
  return {
    tenantId: 't_a',
    externalMessageId: `ext_${overrides.id}`,
    senderName: 'Ahmed Hassan',
    senderType: 'contact',
    messageType: 'text',
    content: 'Hello',
    status: 'delivered',
    createdAt: new Date().toISOString(),
    ...overrides,
  } as Message;
}

function makeStore(): AppStoreData {
  return {
    tenants: [makeTenant('t_a'), makeTenant('t_b')],
    users: [],
    sessions: [makeSession('t_a'), makeSession('t_b')],
    tags: [],
    customFields: [],
    contacts: [],
    conversations: [
      makeGroupConversation('t_a', 'cv_group_a'),
      makePrivateConversation('t_a', 'cv_priv_a'),
      makeGroupConversation('t_b', 'cv_group_b'),
    ],
    messages: [
      makeMessage({
        id: 'm_g1',
        conversationId: 'cv_group_a',
        content: 'Hello from Ahmed',
        senderName: 'Ahmed Hassan',
        senderJid: '201001112233@s.whatsapp.net',
      }),
      makeMessage({
        id: 'm_g2',
        conversationId: 'cv_group_a',
        content: 'LID participant message',
        senderName: 'Sara (LID)',
        senderJid: '9988776655@lid',
      }),
      makeMessage({
        id: 'm_p1',
        conversationId: 'cv_priv_a',
        content: 'Private hello',
        senderName: 'Customer One',
        senderJid: '201009998877@s.whatsapp.net',
      }),
    ],
    outgoingQueue: [],
    notes: [],
    pipelines: [],
    opportunities: [],
    tasks: [],
    workflows: [],
    executions: [],
    aiAgents: [],
    knowledgeDocs: [],
    auditLogs: [],
    authUsers: [],
    authSessions: [],
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function makeFakeGhlClient(calls: Array<{ url: string; body?: string }> = []): GhlClient {
  const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ url, body });
    if (url.endsWith('/oauth/token')) {
      const params = new URLSearchParams(body || '');
      if (params.get('grant_type') === 'authorization_code') {
        return jsonResponse({
          access_token: 'ghl-access-token-1',
          refresh_token: 'ghl-refresh-token-1',
          expires_in: 86400,
          scope: 'conversations/message.write conversations.readonly contacts.readonly contacts.write',
          userType: 'Location',
          locationId: 'loc_alpha',
          companyId: 'comp_1',
          userId: 'user_ghl_1',
        });
      }
      if (params.get('grant_type') === 'refresh_token') {
        if (params.get('refresh_token') === 'ghl-refresh-token-1') {
          return jsonResponse({
            access_token: 'ghl-access-token-2',
            refresh_token: 'ghl-refresh-token-2',
            expires_in: 86400,
            locationId: 'loc_alpha',
          });
        }
        return jsonResponse({ message: 'invalid_grant' }, 400);
      }
    }
    if (url.includes('/locations/loc_alpha')) {
      return jsonResponse({ location: { id: 'loc_alpha', name: 'Alpha Agency Sub', companyId: 'comp_1' } });
    }
    if (url.includes('/conversations/messages/inbound')) {
      return jsonResponse({ success: true, conversationId: 'ghl_conv_1', messageId: 'ghl_msg_1' });
    }
    if (url.includes('/contacts/')) {
      return jsonResponse({ contact: { id: 'ghl_contact_1', name: 'Ahmed Hassan', phone: '+201001112233' } });
    }
    return jsonResponse({ message: 'not found' }, 404);
  };
  return createGhlClient({
    fetchImpl: fetchImpl as unknown as typeof fetch,
    config: {
      clientId: 'client_id_test',
      clientSecret: 'client_secret_test',
      redirectUri: 'https://app.autorebh.test/api/v1/ghl/oauth/callback',
      versionId: '',
      scopes: 'conversations/message.write conversations.readonly contacts.readonly contacts.write',
      webhookPublicKeyPem: '',
      stateSecret: TEST_STATE_SECRET,
      conversationProviderId: 'provider_test_1',
      apiBase: 'https://services.leadconnectorhq.com',
      authUrl: 'https://marketplace.gohighlevel.com/v2/oauth/chooselocation',
      apiVersion: '2021-07-28',
    },
  });
}

describe('GoHighLevel Marketplace integration — OAuth, state & token storage', () => {
  beforeEach(() => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    process.env.GHL_CLIENT_ID = 'client_id_test';
    process.env.GHL_CLIENT_SECRET = 'client_secret_test';
    process.env.GHL_REDIRECT_URI = 'https://app.autorebh.test/api/v1/ghl/oauth/callback';
    delete process.env.GHL_VERSION_ID;
    delete process.env.GHL_SCOPES;
    delete process.env.GHL_WEBHOOK_PUBLIC_KEY;
  });

  it('1. OAuth state is signed, tenant-bound and rejects tampering/expiry', () => {
    const state = createOAuthState({ tenantId: 't_a', userId: 'u_1' }, TEST_STATE_SECRET);
    const ok = verifyOAuthState(state, TEST_STATE_SECRET);
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.payload.tenantId, 't_a');
      assert.equal(ok.payload.userId, 'u_1');
    }
    assert.equal(verifyOAuthState(`${state}x`, TEST_STATE_SECRET).ok, false);
    assert.equal(verifyOAuthState('not-a-state', TEST_STATE_SECRET).ok, false);
    assert.equal(verifyOAuthState(undefined, TEST_STATE_SECRET).ok, false);
    // Signed with a different secret must fail
    assert.equal(verifyOAuthState(state, 'another-secret-0123456789abcdefgh').ok, false);

    // Expired state (hand-crafted with the same secret)
    const secret = TEST_STATE_SECRET;
    const body = Buffer.from(JSON.stringify({ tenantId: 't_a', userId: 'u_1', nonce: 'n', exp: Date.now() - 1000 })).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    const expired = verifyOAuthState(`${body}.${sig}`, secret);
    assert.equal(expired.ok, false);
    if (!expired.ok) assert.match(expired.error, /expired/i);
  });

  it('2. authorize URL uses /v2/oauth/chooselocation, includes version_id when set, and preserves configured scopes and state', () => {
    const builtWithoutVersion = buildAuthorizeUrl('signed-state');
    assert.equal(builtWithoutVersion.ok, true);
    if (!builtWithoutVersion.ok) return;
    const urlWithoutVersion = new URL(builtWithoutVersion.url);
    assert.equal(urlWithoutVersion.origin + urlWithoutVersion.pathname, 'https://marketplace.gohighlevel.com/v2/oauth/chooselocation');
    assert.equal(urlWithoutVersion.searchParams.get('response_type'), 'code');
    assert.equal(urlWithoutVersion.searchParams.get('client_id'), 'client_id_test');
    assert.equal(urlWithoutVersion.searchParams.get('state'), 'signed-state');
    assert.equal(urlWithoutVersion.searchParams.get('redirect_uri'), 'https://app.autorebh.test/api/v1/ghl/oauth/callback');
    assert.equal(urlWithoutVersion.searchParams.has('version_id'), false);
    assert.equal(
      urlWithoutVersion.searchParams.get('scope'),
      'conversations/message.write conversations.readonly contacts.readonly contacts.write locations.readonly'
    );

    process.env.GHL_VERSION_ID = '6b30d5d75b360f38455dfaf4';
    process.env.GHL_SCOPES = 'locations.readonly contacts.readonly';
    const builtWithVersion = buildAuthorizeUrl('signed-state-v2');
    assert.equal(builtWithVersion.ok, true);
    if (!builtWithVersion.ok) return;
    const urlWithVersion = new URL(builtWithVersion.url);
    assert.equal(urlWithVersion.origin + urlWithVersion.pathname, 'https://marketplace.gohighlevel.com/v2/oauth/chooselocation');
    assert.equal(urlWithVersion.searchParams.get('version_id'), '6b30d5d75b360f38455dfaf4');
    assert.equal(urlWithVersion.searchParams.get('scope'), 'locations.readonly contacts.readonly');
    assert.equal(urlWithVersion.searchParams.get('state'), 'signed-state-v2');
    assert.equal(urlWithVersion.searchParams.get('client_id'), 'client_id_test');
    assert.equal(urlWithVersion.searchParams.get('redirect_uri'), 'https://app.autorebh.test/api/v1/ghl/oauth/callback');
  });

  it('3. code exchange encrypts tokens at rest and never exposes them in the public location', async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    const client = makeFakeGhlClient(calls);
    const result = await exchangeCodeForLocation(
      { code: 'auth_code_1', redirectUri: 'https://app.autorebh.test/api/v1/ghl/oauth/callback' },
      client
    );
    assert.equal(result.status, 'connected');
    if (result.status !== 'connected') return;
    assert.equal(result.location.locationId, 'loc_alpha');
    assert.equal(result.location.status, 'connected');
    assert.equal(result.location.companyId, 'comp_1');
    assert.equal(result.location.locationName, 'Alpha Agency Sub');

    const stored = getLocation('loc_alpha')!;
    assert.ok(stored.accessTokenEnc);
    assert.notEqual(stored.accessTokenEnc, 'ghl-access-token-1');
    assert.ok(!String(stored.accessTokenEnc).includes('ghl-access-token-1'));
    assert.equal(getDecryptedAccessToken('loc_alpha'), 'ghl-access-token-1');

    const pub = JSON.stringify(toPublicLocation(stored));
    assert.ok(!pub.includes('ghl-access-token'));
    assert.ok(!pub.includes('ghl-refresh-token'));
    assert.ok(!pub.includes('accessTokenEnc'));
  });

  it('4. refresh rotates tokens, and an invalid refresh token marks the location needs_reauth', async () => {
    const client = makeFakeGhlClient();
    await exchangeCodeForLocation({ code: 'auth_code_1', redirectUri: 'https://x.test/cb' }, client);

    const refreshed = await refreshLocationTokens('loc_alpha', client);
    assert.equal(refreshed.ok, true);
    assert.equal(getDecryptedAccessToken('loc_alpha'), 'ghl-access-token-2');

    // Corrupt the stored refresh token so the fake server rejects it
    upsertLocationConnection({ locationId: 'loc_alpha', refreshToken: 'wrong-refresh-token' });
    const failed = await refreshLocationTokens('loc_alpha', client);
    assert.equal(failed.ok, false);
    assert.equal(getLocation('loc_alpha')?.status, 'needs_reauth');
  });

  it('5. ensureFreshAccessToken refreshes when the token is close to expiry', async () => {
    const client = makeFakeGhlClient();
    upsertLocationConnection({
      locationId: 'loc_alpha',
      accessToken: 'ghl-access-token-1',
      refreshToken: 'ghl-refresh-token-1',
      expiresInSeconds: 10, // inside the 60s skew window
    });
    const token = await ensureFreshAccessToken('loc_alpha', { client });
    assert.equal(token.ok, true);
    if (token.ok) assert.equal(token.accessToken, 'ghl-access-token-2');
  });

  it('5b. concurrent refreshes for one location share a single rotating-token exchange', async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    const client = makeFakeGhlClient(calls);
    upsertLocationConnection({
      locationId: 'loc_alpha',
      accessToken: 'ghl-access-token-1',
      refreshToken: 'ghl-refresh-token-1',
      expiresInSeconds: 10,
    });
    const [a, b, c] = await Promise.all([
      ensureFreshAccessToken('loc_alpha', { client }),
      ensureFreshAccessToken('loc_alpha', { client }),
      ensureFreshAccessToken('loc_alpha', { client }),
    ]);
    assert.equal(a.ok && b.ok && c.ok, true);
    const refreshCalls = calls.filter((x) => x.url.endsWith('/oauth/token') && String(x.body || '').includes('refresh_token'));
    assert.equal(refreshCalls.length, 1, 'refresh tokens rotate on use, so only one exchange may run');
    assert.equal(getLocation('loc_alpha')?.status, 'connected');
  });
});

describe('GoHighLevel Marketplace integration — locations, webhooks, sync & native limits', () => {
  beforeEach(() => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    process.env.GHL_CONVERSATION_PROVIDER_ID = 'provider_test_1';
    delete process.env.GHL_WEBHOOK_PUBLIC_KEY;
  });

  it('6. a location can be linked to exactly one tenant; cross-tenant linking is rejected', async () => {
    await exchangeCodeForLocation({ code: 'c', redirectUri: 'https://x/cb' }, makeFakeGhlClient());
    const linkA = linkLocationToTenant({ locationId: 'loc_alpha', tenantId: 't_a', linkedBy: 'u_a' });
    assert.equal(linkA.ok, true);

    const again = linkLocationToTenant({ locationId: 'loc_alpha', tenantId: 't_a' });
    assert.equal(again.ok, true);

    const linkB = linkLocationToTenant({ locationId: 'loc_alpha', tenantId: 't_b' });
    assert.equal(linkB.ok, false);
    if (!linkB.ok) assert.equal(linkB.code, 'CONFLICT');

    assert.equal(unlinkLocationFromTenant('loc_alpha', 't_b'), false);
    assert.equal(unlinkLocationFromTenant('loc_alpha', 't_a'), true);
    assert.equal(getLocation('loc_alpha')?.tenantId, undefined);

    // A second tenant's OAuth exchange must not overwrite a linked location's
    // tokens before the conflict is detected.
    resetGhlStoreForTests();
    const client = makeFakeGhlClient();
    await exchangeCodeForLocation({ code: 'c', redirectUri: 'https://x/cb' }, client);
    linkLocationToTenant({ locationId: 'loc_alpha', tenantId: 't_a' });
    await refreshLocationTokens('loc_alpha', client);
    assert.equal(getDecryptedAccessToken('loc_alpha'), 'ghl-access-token-2');
    await assert.rejects(
      () => exchangeCodeForLocation({ code: 'c', redirectUri: 'https://x/cb', tenantId: 't_b' }, client),
      /already linked to another workspace/
    );
    assert.equal(getDecryptedAccessToken('loc_alpha'), 'ghl-access-token-2');
  });

  it('7. app lifecycle webhooks track install/uninstall and revoke location tokens on uninstall', async () => {
    await exchangeCodeForLocation({ code: 'c', redirectUri: 'https://x/cb' }, makeFakeGhlClient());
    linkLocationToTenant({ locationId: 'loc_alpha', tenantId: 't_a' });

    const installed = handleGhlAppLifecycleWebhook({ type: 'INSTALL', companyId: 'comp_1', companyName: 'Alpha Co' });
    assert.equal(installed.handled, true);
    assert.equal(installed.type, 'INSTALL');

    const uninstalled = handleGhlAppLifecycleWebhook({ type: 'UNINSTALL', companyId: 'comp_1' });
    assert.equal(uninstalled.handled, true);
    assert.equal(uninstalled.unlinkedTenantId, 't_a');

    const loc = getLocation('loc_alpha')!;
    assert.equal(loc.status, 'unlinked');
    assert.equal(loc.tenantId, undefined);
    assert.equal(loc.accessTokenEnc, undefined);
    assert.equal(loc.refreshTokenEnc, undefined);

    // Location-level UNINSTALL payloads contain only locationId (no companyId).
    resetGhlStoreForTests();
    await exchangeCodeForLocation({ code: 'c', redirectUri: 'https://x/cb' }, makeFakeGhlClient());
    linkLocationToTenant({ locationId: 'loc_alpha', tenantId: 't_a' });
    const locInstall = handleGhlAppLifecycleWebhook({ type: 'INSTALL', locationId: 'loc_alpha' });
    assert.equal(locInstall.handled, true);
    const locUninstall = handleGhlAppLifecycleWebhook({ type: 'UNINSTALL', locationId: 'loc_alpha' });
    assert.equal(locUninstall.handled, true);
    assert.equal(locUninstall.unlinkedTenantId, 't_a');
    assert.equal(getLocation('loc_alpha')?.status, 'unlinked');

    assert.equal(handleGhlAppLifecycleWebhook({ type: 'SOMETHING_ELSE' }).handled, false);
    assert.equal(handleGhlAppLifecycleWebhook({ type: 'INSTALL' }).handled, false);
  });

  it('8. webhook signature verification (Ed25519) accepts valid signatures, pinned key rotation and rejects tampering', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const payload = Buffer.from(JSON.stringify({ type: 'INSTALL', companyId: 'comp_1' }));
    const sig = crypto.sign(null, payload, privateKey).toString('base64');

    assert.equal(verifyGhlWebhookSignature(payload, sig, pem).ok, true);
    assert.equal(verifyGhlWebhookSignature(payload, sig, '').ok, false);
    assert.equal(verifyGhlWebhookSignature(payload, undefined, pem).ok, false);
    assert.equal(verifyGhlWebhookSignature(Buffer.from('{"tampered":true}'), sig, pem).ok, false);
    assert.equal(verifyGhlWebhookSignature(payload, Buffer.from('bad').toString('base64'), pem).ok, false);

    // Two PEM blocks (rotation): the signature is valid with the second key.
    const other = crypto.generateKeyPairSync('ed25519');
    const otherPem = other.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const sig2 = crypto.sign(null, payload, other.privateKey).toString('base64');
    assert.equal(verifyGhlWebhookSignature(payload, sig2, `${pem}\n${otherPem}`).ok, true);
    assert.equal(verifyGhlWebhookSignature(payload, sig, `${pem}\n${otherPem}`).ok, true);
  });

  it('9. provider outbound payload parsing requires locationId and message', () => {
    const bad = parseProviderOutboundPayload({ message: 'hi' });
    assert.equal(bad.ok, false);
    const ok = parseProviderOutboundPayload({
      locationId: 'loc_alpha',
      contactId: 'ghl_contact_1',
      message: 'Hello from GHL',
      messageId: 'ghl_msg_9',
    });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.value.locationId, 'loc_alpha');
      assert.equal(ok.value.contactId, 'ghl_contact_1');
      assert.equal(ok.value.message, 'Hello from GHL');
    }
  });

  it('10. native GoHighLevel conversations refuse WhatsApp groups and never fake them', () => {
    const groupConv = makeGroupConversation('t_a', 'cv_group_a');
    const privateConv = makePrivateConversation('t_a', 'cv_priv_a');
    assert.equal(describeNativeGhlSupport(groupConv).supported, false);
    assert.equal(describeNativeGhlSupport(privateConv).supported, true);

    const store = makeStore();
    upsertParticipantMapping({
      tenantId: 't_a',
      locationId: 'loc_alpha',
      conversationId: 'cv_group_a',
      participantJid: '201001112233@s.whatsapp.net',
      ghlContactId: 'ghl_contact_1',
    });
    const resolved = resolveMappedConversationForGhlContact({
      store,
      tenantId: 't_a',
      locationId: 'loc_alpha',
      ghlContactId: 'ghl_contact_1',
    });
    assert.equal(resolved.ok, false);
    if (!resolved.ok) assert.match(resolved.error, /groups are not mapped/i);
  });

  it('11. syncMessageToGhlNative marks groups unsupported and syncs a mapped 1:1 message exactly once', async () => {
    const store = makeStore();
    await exchangeCodeForLocation({ code: 'c', redirectUri: 'https://x/cb' }, makeFakeGhlClient());

    const groupSync = await syncMessageToGhlNative({
      store,
      tenantId: 't_a',
      locationId: 'loc_alpha',
      messageId: 'm_g1',
    });
    assert.equal(groupSync.status, 'unsupported');

    upsertParticipantMapping({
      tenantId: 't_a',
      locationId: 'loc_alpha',
      conversationId: 'cv_priv_a',
      participantJid: '201009998877@s.whatsapp.net',
      ghlContactId: 'ghl_contact_1',
    });

    const calls: Array<{ url: string; body?: string }> = [];
    const client = makeFakeGhlClient(calls);
    const first = await syncMessageToGhlNative({
      store,
      tenantId: 't_a',
      locationId: 'loc_alpha',
      messageId: 'm_p1',
      client,
    });
    assert.equal(first.status, 'synced');
    assert.equal(first.ghlMessageId, 'ghl_msg_1');
    const inboundCall = calls.find((c) => c.url.includes('/conversations/messages/inbound'));
    assert.ok(inboundCall?.body);
    const body = JSON.parse(inboundCall!.body!) as Record<string, unknown>;
    assert.equal(body.contactId, 'ghl_contact_1');
    assert.equal(body.type, 'Custom');
    assert.equal(body.direction, 'inbound');
    assert.equal(body.altId, 'm_p1');

    const second = await syncMessageToGhlNative({
      store,
      tenantId: 't_a',
      locationId: 'loc_alpha',
      messageId: 'm_p1',
      client,
    });
    assert.equal(second.status, 'duplicate');
  });
});

describe('GoHighLevel Marketplace integration — HTTP routes & tenant isolation', () => {
  let server: http.Server;
  let baseUrl = '';
  let store: AppStoreData;
  const enqueued: Array<Record<string, unknown>> = [];

  async function startServer(): Promise<void> {
    store = makeStore();
    const authService = createAuthService({
      getStore: () => store,
      saveStore: () => undefined,
      sessionSecret: 's'.repeat(64),
      bootstrapSecret: 'bootstrap-secret-0123456789abcdefgh',
      nodeEnv: 'test',
    });
    authService.registerAuthUser({
      email: 'owner-a@test.io',
      name: 'Owner A',
      password: 'StrongPassword#2026',
      role: 'Owner',
      actorRole: 'owner',
      tenantId: 't_a',
      allowedTenantIds: ['t_a'],
      platformScope: 'tenant',
    });
    authService.registerAuthUser({
      email: 'owner-b@test.io',
      name: 'Owner B',
      password: 'StrongPassword#2026',
      role: 'Owner',
      actorRole: 'owner',
      tenantId: 't_b',
      allowedTenantIds: ['t_b'],
      platformScope: 'tenant',
    });

    const app = express();
    app.use((req, _res, next) => {
      if (req.path.startsWith('/api/v1/ghl/webhooks/')) return next();
      return express.json({ limit: '2mb' })(req, _res, next);
    });
    // Minimal mirror of the real /api/v1/auth/login route (createApp.ts) so the
    // HTTP-level GHL tests can authenticate the same way the browser does.
    app.post('/api/v1/auth/login', (req, res) => {
      const body = (req.body || {}) as { email?: string; password?: string; tenantId?: string };
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || !body.password) {
        return res.status(400).json({ error: 'Email and password are required.' });
      }
      const user = authService.authenticateCredentials(email, String(body.password));
      if (!user) return res.status(401).json({ error: 'Invalid email or password.' });
      try {
        const { token, auth } = authService.createSessionForUser(user, body.tenantId);
        return res.json({ token, user: auth });
      } catch (err) {
        return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to sign in.' });
      }
    });
    registerGhlRoutes(app, {
      authService,
      storeGetter: () => store,
      storeSaver: () => undefined,
      auditLogger: () => ({}),
      outgoingDispatcher: {
        enqueueOutgoingMessage: (input: EnqueueOutgoingInput): EnqueueOutgoingResult => {
          enqueued.push(input as unknown as Record<string, unknown>);
          return {
            queueEntry: { id: 'q1' } as EnqueueOutgoingResult['queueEntry'],
            message: { id: 'm_new', status: 'queued' } as EnqueueOutgoingResult['message'],
            conversation: store.conversations.find((c) => c.id === input.conversationId)!,
            deduplicated: false,
            cancelled: false,
          };
        },
      },
    });

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    baseUrl = `http://127.0.0.1:${port}/api/v1`;
  }

  async function req(
    route: string,
    opts: { method?: string; token?: string; body?: unknown } = {}
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    const res = await fetch(`${baseUrl}${route}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, data };
  }

  afterEach(async () => {
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('12. group inbox API lists only the tenant\'s WhatsApp groups and keeps LID safety', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    await startServer();

    const loginA = await req('/auth/login', {
      method: 'POST',
      body: { email: 'owner-a@test.io', password: 'StrongPassword#2026' },
    });
    assert.equal(loginA.status, 200);
    const tokenA = String(loginA.data.token);
    const loginB = await req('/auth/login', {
      method: 'POST',
      body: { email: 'owner-b@test.io', password: 'StrongPassword#2026' },
    });
    const tokenB = String(loginB.data.token);

    const groupsA = await req('/ghl/groups', { token: tokenA });
    assert.equal(groupsA.status, 200);
    const listA = groupsA.data.groups as Array<{ id: string }>;
    assert.equal(listA.length, 1);
    assert.equal(listA[0].id, 'cv_group_a');

    const groupsB = await req('/ghl/groups', { token: tokenB });
    const listB = groupsB.data.groups as Array<{ id: string }>;
    assert.equal(listB.length, 1);
    assert.equal(listB[0].id, 'cv_group_b');

    // Tenant B cannot open tenant A's group
    const cross = await req('/ghl/groups/cv_group_a', { token: tokenB });
    assert.equal(cross.status, 404);

    const detail = await req('/ghl/groups/cv_group_a', { token: tokenA });
    assert.equal(detail.status, 200);
    const participants = detail.data.participants as Array<{ jid: string; phone?: string; isLid: boolean }>;
    assert.equal(participants.length, 2);
    const lid = participants.find((p) => p.jid.endsWith('@lid'))!;
    assert.equal(lid.phone, undefined, 'LID identifiers must never be turned into phone numbers');
    assert.equal(lid.isLid, true);
    const phone = participants.find((p) => p.jid.endsWith('@s.whatsapp.net'))!;
    assert.equal(phone.phone, '+201001112233');
    assert.equal((detail.data.nativeSync as { supported: boolean }).supported, false);

    const anon = await req('/ghl/groups');
    assert.equal(anon.status, 401);
  });

  it('13. participant mapping rejects a WhatsApp group JID as a contact target', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    await startServer();
    const login = await req('/auth/login', {
      method: 'POST',
      body: { email: 'owner-a@test.io', password: 'StrongPassword#2026' },
    });
    const token = String(login.data.token);

    const res = await req('/ghl/participants/map', {
      method: 'POST',
      token,
      body: {
        locationId: 'loc_alpha',
        conversationId: 'cv_group_a',
        participantJid: '120363000000000001@g.us',
        ghlContactId: 'ghl_contact_1',
      },
    });
    assert.equal(res.status, 400);
    assert.match(String(res.data.error), /group JID cannot be mapped/i);
  });

  it('14. webhooks reject unsigned requests, enqueue signed outbound once and refuse groups', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    delete process.env.GHL_ALLOW_UNVERIFIED_WEBHOOKS;
    await startServer();

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    process.env.GHL_WEBHOOK_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    await exchangeCodeForLocation({ code: 'c', redirectUri: 'https://x/cb' }, makeFakeGhlClient());
    linkLocationToTenant({ locationId: 'loc_alpha', tenantId: 't_a' });
    upsertParticipantMapping({
      tenantId: 't_a',
      locationId: 'loc_alpha',
      conversationId: 'cv_priv_a',
      participantJid: '201009998877@s.whatsapp.net',
      ghlContactId: 'ghl_contact_1',
    });

    const body = JSON.stringify({
      locationId: 'loc_alpha',
      contactId: 'ghl_contact_1',
      message: 'Reply from GoHighLevel',
      messageId: 'ghl_out_1',
    });
    const sig = crypto.sign(null, Buffer.from(body), privateKey).toString('base64');

    const unsigned = await fetch(`${baseUrl}/ghl/webhooks/conversation-provider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(unsigned.status, 401);

    enqueued.length = 0;
    const first = await fetch(`${baseUrl}/ghl/webhooks/conversation-provider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-GHL-Signature': sig },
      body,
    });
    assert.equal(first.status, 202);
    assert.equal(enqueued.length, 1);
    assert.equal(enqueued[0].conversationId, 'cv_priv_a');
    assert.equal(enqueued[0].tenantId, 't_a');
    assert.equal(enqueued[0].origin, 'human');

    // Replay: acknowledged but never re-enqueued
    const second = await fetch(`${baseUrl}/ghl/webhooks/conversation-provider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-GHL-Signature': sig },
      body,
    });
    assert.equal(second.status, 200);
    assert.equal(((await second.json()) as { duplicate?: boolean }).duplicate, true);
    assert.equal(enqueued.length, 1);

    // A group conversation can never be resolved from a GHL contact
    upsertParticipantMapping({
      tenantId: 't_a',
      locationId: 'loc_alpha',
      conversationId: 'cv_group_a',
      participantJid: '201001112233@s.whatsapp.net',
      ghlContactId: 'ghl_contact_group',
    });
    const groupBody = JSON.stringify({
      locationId: 'loc_alpha',
      contactId: 'ghl_contact_group',
      message: 'Should not reach a group',
      messageId: 'ghl_out_2',
    });
    const groupSig = crypto.sign(null, Buffer.from(groupBody), privateKey).toString('base64');
    const groupRes = await fetch(`${baseUrl}/ghl/webhooks/conversation-provider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-GHL-Signature': groupSig },
      body: groupBody,
    });
    assert.equal(groupRes.status, 422);
    assert.equal(enqueued.length, 1);

    // A failed validation (unmapped contact) must NOT poison the dedupe cache:
    // once the mapping exists, a retry with the same messageId is processed.
    const retryBody = JSON.stringify({
      locationId: 'loc_alpha',
      contactId: 'ghl_contact_retry',
      message: 'Retry after mapping',
      messageId: 'ghl_out_retry',
    });
    const retrySig = crypto.sign(null, Buffer.from(retryBody), privateKey).toString('base64');
    const beforeMap = await fetch(`${baseUrl}/ghl/webhooks/conversation-provider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-GHL-Signature': retrySig },
      body: retryBody,
    });
    assert.equal(beforeMap.status, 422);
    assert.equal(enqueued.length, 1);
    upsertParticipantMapping({
      tenantId: 't_a',
      locationId: 'loc_alpha',
      conversationId: 'cv_priv_a',
      participantJid: '201009998877@s.whatsapp.net',
      ghlContactId: 'ghl_contact_retry',
    });
    const afterMap = await fetch(`${baseUrl}/ghl/webhooks/conversation-provider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-GHL-Signature': retrySig },
      body: retryBody,
    });
    assert.equal(afterMap.status, 202);
    assert.equal(enqueued.length, 2);

    // Attachments are rejected explicitly instead of being silently dropped.
    const attachBody = JSON.stringify({
      locationId: 'loc_alpha',
      contactId: 'ghl_contact_1',
      message: 'With attachment',
      messageId: 'ghl_out_attach',
      attachments: ['https://example.com/file.png'],
    });
    const attachSig = crypto.sign(null, Buffer.from(attachBody), privateKey).toString('base64');
    const attachRes = await fetch(`${baseUrl}/ghl/webhooks/conversation-provider`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-GHL-Signature': attachSig },
      body: attachBody,
    });
    assert.equal(attachRes.status, 422);
    assert.match(String(((await attachRes.json()) as { error?: string }).error), /attachments are not supported/i);
    assert.equal(enqueued.length, 2);
  });

  it('15. location link/unlink enforces ownership and status never leaks secrets', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    await startServer();
    const loginA = await req('/auth/login', {
      method: 'POST',
      body: { email: 'owner-a@test.io', password: 'StrongPassword#2026' },
    });
    const tokenA = String(loginA.data.token);
    const loginB = await req('/auth/login', {
      method: 'POST',
      body: { email: 'owner-b@test.io', password: 'StrongPassword#2026' },
    });
    const tokenB = String(loginB.data.token);

    await exchangeCodeForLocation({ code: 'c', redirectUri: 'https://x/cb' }, makeFakeGhlClient());

    const link = await req('/ghl/locations/loc_alpha/link', { method: 'POST', token: tokenA, body: {} });
    assert.equal(link.status, 200);

    const linkB = await req('/ghl/locations/loc_alpha/link', { method: 'POST', token: tokenB, body: {} });
    assert.equal(linkB.status, 409);
    const unlinkB = await req('/ghl/locations/loc_alpha/unlink', { method: 'POST', token: tokenB, body: {} });
    assert.equal(unlinkB.status, 404);
    const refreshB = await req('/ghl/locations/loc_alpha/refresh', { method: 'POST', token: tokenB, body: {} });
    assert.equal(refreshB.status, 404);

    const statusA = await req('/ghl/status', { token: tokenA });
    assert.equal(statusA.status, 200);
    const serialized = JSON.stringify(statusA.data);
    assert.ok(!serialized.includes('ghl-access-token'));
    assert.ok(!serialized.includes('ghl-refresh-token'));
    assert.ok(!serialized.includes('client_secret_test'));
    assert.equal((statusA.data.nativeConversations as { groupSupported: boolean }).groupSupported, false);

    assert.equal(getGhlStoreCounts().locations, 1);
  });

  it('16. direct Marketplace install (no state) links only for an authenticated settings manager and never overwrites another tenant', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    process.env.GHL_CLIENT_ID = 'client_id_test';
    process.env.GHL_CLIENT_SECRET = 'client_secret_test';
    process.env.GHL_REDIRECT_URI = 'https://app.autorebh.test/api/v1/ghl/oauth/callback';
    await startServer();
    const loginA = await req('/auth/login', {
      method: 'POST',
      body: { email: 'owner-a@test.io', password: 'StrongPassword#2026' },
    });
    const tokenA = String(loginA.data.token);
    const loginB = await req('/auth/login', {
      method: 'POST',
      body: { email: 'owner-b@test.io', password: 'StrongPassword#2026' },
    });
    const tokenB = String(loginB.data.token);

    const originalFetch = globalThis.fetch;
    let tokenCounter = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.endsWith('/oauth/token')) {
        tokenCounter += 1;
        return jsonResponse({
          access_token: `ghl-access-token-${tokenCounter}`,
          refresh_token: `ghl-refresh-token-${tokenCounter}`,
          expires_in: 86400,
          scope: 'conversations/message.write conversations.readonly contacts.readonly contacts.write locations.readonly',
          userType: 'Location',
          locationId: 'loc_alpha',
          companyId: 'comp_1',
          userId: 'user_ghl_1',
        });
      }
      if (url.includes('/locations/loc_alpha')) {
        return jsonResponse({ location: { id: 'loc_alpha', name: 'Alpha Agency Sub', companyId: 'comp_1' } });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      // No state and no AutoRebh session → rejected, nothing stored.
      const anon = await originalFetch(`${baseUrl}/ghl/oauth/callback?code=direct_code`, {
        headers: { Accept: 'text/html' },
      });
      assert.equal(anon.status, 401);
      assert.equal(getLocation('loc_alpha'), undefined);

      // Signed-in settings manager → direct install links to that tenant.
      const linked = await originalFetch(`${baseUrl}/ghl/oauth/callback?code=direct_code`, {
        headers: { Authorization: `Bearer ${tokenA}`, Accept: 'text/html' },
      });
      assert.equal(linked.status, 200);
      assert.equal(getLocation('loc_alpha')?.tenantId, 't_a');
      assert.equal(getLocation('loc_alpha')?.status, 'connected');
      assert.equal(getDecryptedAccessToken('loc_alpha'), 'ghl-access-token-1');

      // Tenant B installing the same location must be rejected without
      // overwriting tenant A's stored tokens.
      const conflict = await originalFetch(`${baseUrl}/ghl/oauth/callback?code=direct_code_b`, {
        headers: { Authorization: `Bearer ${tokenB}`, Accept: 'text/html' },
      });
      assert.equal(conflict.status, 409);
      assert.equal(getLocation('loc_alpha')?.tenantId, 't_a');
      assert.equal(getDecryptedAccessToken('loc_alpha'), 'ghl-access-token-1');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('17. status does not fall back to another location; unlinked locationId is refused until linked', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    await startServer();
    const loginA = await req('/auth/login', {
      method: 'POST',
      body: { email: 'owner-a@test.io', password: 'StrongPassword#2026' },
    });
    const tokenA = String(loginA.data.token);

    // Tenant A has a linked location loc_alpha; loc_pending is connected but unowned.
    await exchangeCodeForLocation({ code: 'c', redirectUri: 'https://x/cb' }, makeFakeGhlClient());
    linkLocationToTenant({ locationId: 'loc_alpha', tenantId: 't_a' });
    upsertLocationConnection({
      locationId: 'loc_pending',
      accessToken: 'ghl-access-token-pending',
      refreshToken: 'ghl-refresh-token-pending',
      expiresInSeconds: 3600,
    });

    const statusPending = await req('/ghl/status?locationId=loc_pending', { token: tokenA });
    assert.equal(statusPending.status, 200);
    assert.equal(statusPending.data.activeLocation, null);
    assert.equal((statusPending.data.pendingLocation as { locationId?: string } | null)?.locationId, 'loc_pending');
    assert.equal(statusPending.data.locationLinked, false);
    assert.ok(!JSON.stringify(statusPending.data).includes('ghl-access-token-pending'));

    const groupsPending = await req('/ghl/groups?locationId=loc_pending', { token: tokenA });
    assert.equal(groupsPending.status, 403);

    const linkPending = await req('/ghl/locations/loc_pending/link', { method: 'POST', token: tokenA, body: {} });
    assert.equal(linkPending.status, 200);
    const statusLinked = await req('/ghl/status?locationId=loc_pending', { token: tokenA });
    assert.equal((statusLinked.data.activeLocation as { locationId?: string } | null)?.locationId, 'loc_pending');
    assert.equal(statusLinked.data.locationLinked, true);
    assert.equal(statusLinked.data.pendingLocation, null);
  });

  it('18. callback surfaces GHL OAuth error_description safely without exposing code, state, or client_secret', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    process.env.GHL_CLIENT_ID = 'client_id_test';
    process.env.GHL_CLIENT_SECRET = 'super_secret_value_12345';
    process.env.GHL_REDIRECT_URI = 'https://app.autorebh.test/api/v1/ghl/oauth/callback';
    await startServer();

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://services.leadconnectorhq.com/oauth/token')) {
        return jsonResponse(
          {
            error: 'UnAuthorized!',
            error_description: 'Authorization code not found for code_secret_987654 / super_secret_value_12345',
          },
          401
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const warnLines: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnLines.push(args.map((a) => String(a)).join(' '));
    };
    try {
      const signedState = createOAuthState({ tenantId: 't_a', userId: 'u_owner_a', returnTo: 'settings' }, TEST_STATE_SECRET);
      const res = await originalFetch(
        `${baseUrl}/ghl/oauth/callback?code=code_secret_987654&state=${encodeURIComponent(signedState)}`,
        { redirect: 'manual' }
      );
      const html = await res.text();
      assert.equal(res.status, 502);
      assert.match(html, /UnAuthorized!/);
      assert.match(html, /Authorization code not found/);
      assert.ok(!html.includes('code_secret_987654'));
      assert.ok(!html.includes('super_secret_value_12345'));
      assert.ok(!html.includes(signedState));
      const logJoined = warnLines.join('\n');
      assert.match(logJoined, /token_exchange_failed/);
      assert.match(logJoined, /Authorization code not found/);
      assert.ok(!logJoined.includes('code_secret_987654'));
      assert.ok(!logJoined.includes('super_secret_value_12345'));
      assert.ok(!logJoined.includes(signedState));
    } finally {
      console.warn = origWarn;
      globalThis.fetch = originalFetch;
    }
  });

  it('19. snake_case Location token response is normalized and logs only safe metadata', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    const infoLines: string[] = [];
    const origInfo = console.info;
    console.info = (...args: unknown[]) => {
      infoLines.push(args.map((a) => String(a)).join(' '));
    };
    const fakeClient = createGhlClient({
      fetchImpl: (async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.endsWith('/oauth/token')) {
          return jsonResponse({
            access_token: 'snake-access-secret-999',
            refresh_token: 'snake-refresh-secret-999',
            token_type: 'Bearer',
            expires_in: 3600,
            scope: 'locations.readonly contacts.readonly',
            user_type: 'Location',
            location_id: 'loc_snake_1',
            company_id: 'comp_snake_1',
            user_id: 'user_snake_1',
          });
        }
        if (u.includes('/locations/loc_snake_1')) {
          return jsonResponse({ location: { id: 'loc_snake_1', name: 'Snake Subaccount', companyId: 'comp_snake_1' } });
        }
        return jsonResponse({ message: 'not found' }, 404);
      }) as typeof fetch,
      config: {
        clientId: 'app123-clientkey',
        clientSecret: 'super-secret-client-val',
        redirectUri: 'https://app.autorebh.test/api/v1/ghl/oauth/callback',
        versionId: '',
        scopes: 'locations.readonly contacts.readonly',
        webhookPublicKeyPem: '',
        stateSecret: TEST_STATE_SECRET,
        conversationProviderId: '',
        apiBase: 'https://services.leadconnectorhq.com',
        authUrl: 'https://marketplace.gohighlevel.com/v2/oauth/chooselocation',
        apiVersion: '2021-07-28',
      },
    });
    try {
      const result = await exchangeCodeForLocation(
        { code: 'auth_code_secret_xyz', redirectUri: 'https://app.autorebh.test/api/v1/ghl/oauth/callback', tenantId: 't_a' },
        fakeClient
      );
      assert.equal(result.status, 'connected');
      if (result.status !== 'connected') return;
      assert.equal(result.location.locationId, 'loc_snake_1');
      assert.equal(result.location.companyId, 'comp_snake_1');
      assert.equal(result.location.locationName, 'Snake Subaccount');
      assert.equal(getDecryptedAccessToken('loc_snake_1'), 'snake-access-secret-999');

      const logText = infoLines.join('\n');
      assert.match(logText, /\[GHL OAuth Token\]/);
      assert.match(logText, /"hasAccessToken":true/);
      assert.match(logText, /"hasRefreshToken":true/);
      assert.match(logText, /"userType":"Location"/);
      assert.match(logText, /"locationId":"loc_snake_1"/);
      assert.match(logText, /"companyId":"comp_snake_1"/);
      assert.match(logText, /"scopeNames":\["locations\.readonly","contacts\.readonly"\]/);
      assert.ok(!logText.includes('snake-access-secret-999'));
      assert.ok(!logText.includes('snake-refresh-secret-999'));
      assert.ok(!logText.includes('auth_code_secret_xyz'));
      assert.ok(!logText.includes('super-secret-client-val'));
      assert.ok(!logText.includes('access_token'));
      assert.ok(!logText.includes('refresh_token'));
    } finally {
      console.info = origInfo;
    }
  });

  it('20. Company token with explicit requestedLocationId exchanges via POST /oauth/locationToken and enforces ownership', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    const seen: Array<{ url: string; method?: string; auth?: string; body?: string }> = [];
    const fakeClient = createGhlClient({
      fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        const headers = new Headers(init?.headers);
        seen.push({
          url: u,
          method: init?.method,
          auth: headers.get('authorization') || undefined,
          body: typeof init?.body === 'string' ? init.body : undefined,
        });
        if (u.endsWith('/oauth/token')) {
          return jsonResponse({
            access_token: 'agency-access-token-1',
            refresh_token: 'agency-refresh-token-1',
            expires_in: 86400,
            scope: 'oauth.readonly oauth.write locations.readonly',
            userType: 'Company',
            companyId: 'comp_agency_1',
          });
        }
        if (u.endsWith('/oauth/locationToken')) {
          return jsonResponse({
            access_token: 'loc-exchanged-token-1',
            refresh_token: 'loc-exchanged-refresh-1',
            expires_in: 86400,
            scope: 'locations.readonly contacts.readonly',
            userType: 'Location',
            locationId: 'loc_marka_1',
            companyId: 'comp_agency_1',
          });
        }
        if (u.includes('/locations/loc_marka_1')) {
          return jsonResponse({ location: { id: 'loc_marka_1', name: 'Marka', companyId: 'comp_agency_1' } });
        }
        return jsonResponse({ message: 'not found' }, 404);
      }) as typeof fetch,
      config: {
        clientId: 'app999-clientkey',
        clientSecret: 'client_secret_test',
        redirectUri: 'https://app.autorebh.test/api/v1/ghl/oauth/callback',
        versionId: '',
        scopes: 'oauth.readonly oauth.write locations.readonly',
        webhookPublicKeyPem: '',
        stateSecret: TEST_STATE_SECRET,
        conversationProviderId: '',
        apiBase: 'https://services.leadconnectorhq.com',
        authUrl: 'https://marketplace.gohighlevel.com/v2/oauth/chooselocation',
        apiVersion: '2021-07-28',
      },
    });

    const result = await exchangeCodeForLocation(
      {
        code: 'agency_code_1',
        redirectUri: 'https://app.autorebh.test/api/v1/ghl/oauth/callback',
        tenantId: 't_a',
        requestedLocationId: 'loc_marka_1',
      },
      fakeClient
    );
    assert.equal(result.status, 'connected');
    if (result.status !== 'connected') return;
    assert.equal(result.location.locationId, 'loc_marka_1');
    assert.equal(result.location.locationName, 'Marka');
    assert.equal(getDecryptedAccessToken('loc_marka_1'), 'loc-exchanged-token-1');

    const locCall = seen.find((c) => c.url.endsWith('/oauth/locationToken'));
    assert.ok(locCall, 'expected POST /oauth/locationToken call');
    assert.equal(locCall!.method, 'POST');
    assert.equal(locCall!.auth, 'Bearer agency-access-token-1');
    const form = new URLSearchParams(locCall!.body || '');
    assert.equal(form.get('companyId'), 'comp_agency_1');
    assert.equal(form.get('locationId'), 'loc_marka_1');

    // Link to tenant A, then verify tenant B gets 409 before locationToken overwrites stored token.
    linkLocationToTenant({ locationId: 'loc_marka_1', tenantId: 't_a' });
    const countBefore = seen.filter((c) => c.url.endsWith('/oauth/locationToken')).length;
    await assert.rejects(
      () =>
        exchangeCodeForLocation(
          {
            code: 'agency_code_2',
            redirectUri: 'https://app.autorebh.test/api/v1/ghl/oauth/callback',
            tenantId: 't_b',
            requestedLocationId: 'loc_marka_1',
          },
          fakeClient
        ),
      /already linked to another workspace/i
    );
    assert.equal(seen.filter((c) => c.url.endsWith('/oauth/locationToken')).length, countBefore);
    assert.equal(getDecryptedAccessToken('loc_marka_1'), 'loc-exchanged-token-1');
  });

  it('21. Company token without locationId discovers single installed location and auto-exchanges', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    delete process.env.GHL_APP_ID;
    const seenUrls: string[] = [];
    const fakeClient = createGhlClient({
      fetchImpl: (async (url: RequestInfo | URL) => {
        const u = String(url);
        seenUrls.push(u);
        if (u.endsWith('/oauth/token')) {
          return jsonResponse({
            access_token: 'agency-tok-single',
            refresh_token: 'agency-ref-single',
            expires_in: 86400,
            scope: 'oauth.readonly oauth.write',
            userType: 'Company',
            companyId: 'comp_single',
          });
        }
        if (u.includes('/oauth/installedLocations')) {
          return jsonResponse({
            locations: [{ _id: 'loc_only_one', name: 'Only Marka', isInstalled: true }],
          });
        }
        if (u.endsWith('/oauth/locationToken')) {
          return jsonResponse({
            access_token: 'loc-only-token',
            refresh_token: 'loc-only-refresh',
            expires_in: 86400,
            userType: 'Location',
            locationId: 'loc_only_one',
            companyId: 'comp_single',
          });
        }
        if (u.includes('/locations/loc_only_one')) {
          return jsonResponse({ location: { id: 'loc_only_one', name: 'Only Marka', companyId: 'comp_single' } });
        }
        return jsonResponse({ message: 'not found' }, 404);
      }) as typeof fetch,
      config: {
        clientId: '6b30app42-xyz987',
        clientSecret: 'client_secret_test',
        redirectUri: 'https://app.autorebh.test/api/v1/ghl/oauth/callback',
        versionId: '',
        scopes: 'oauth.readonly oauth.write',
        webhookPublicKeyPem: '',
        stateSecret: TEST_STATE_SECRET,
        conversationProviderId: '',
        apiBase: 'https://services.leadconnectorhq.com',
        authUrl: 'https://marketplace.gohighlevel.com/v2/oauth/chooselocation',
        apiVersion: '2021-07-28',
      },
    });

    const result = await exchangeCodeForLocation(
      { code: 'c_single', redirectUri: 'https://app.autorebh.test/api/v1/ghl/oauth/callback', tenantId: 't_a' },
      fakeClient
    );
    assert.equal(result.status, 'connected');
    if (result.status !== 'connected') return;
    assert.equal(result.location.locationId, 'loc_only_one');
    assert.equal(getDecryptedAccessToken('loc_only_one'), 'loc-only-token');
    const discoverUrl = seenUrls.find((u) => u.includes('/oauth/installedLocations'));
    assert.ok(discoverUrl);
    const parsed = new URL(discoverUrl!);
    assert.equal(parsed.searchParams.get('companyId'), 'comp_single');
    assert.equal(parsed.searchParams.get('appId'), '6b30app42');
    assert.equal(parsed.searchParams.get('isInstalled'), 'true');
  });

  it('22. Company token with multiple installed locations stores encrypted agency token and restricts selection to owning tenant', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    process.env.GHL_CLIENT_ID = '6b30multi-secretid';
    process.env.GHL_CLIENT_SECRET = 'client_secret_test';
    process.env.GHL_REDIRECT_URI = 'https://app.autorebh.test/api/v1/ghl/oauth/callback';
    await startServer();
    const loginA = await req('/auth/login', {
      method: 'POST',
      body: { email: 'owner-a@test.io', password: 'StrongPassword#2026' },
    });
    const tokenA = String(loginA.data.token);
    const loginB = await req('/auth/login', {
      method: 'POST',
      body: { email: 'owner-b@test.io', password: 'StrongPassword#2026' },
    });
    const tokenB = String(loginB.data.token);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      if (u.startsWith('https://services.leadconnectorhq.com')) {
        if (u.endsWith('/oauth/token')) {
          return jsonResponse({
            access_token: 'agency-multi-secret-tok',
            refresh_token: 'agency-multi-secret-ref',
            expires_in: 86400,
            scope: 'oauth.readonly oauth.write locations.readonly',
            userType: 'Company',
            companyId: 'comp_multi',
          });
        }
        if (u.includes('/oauth/installedLocations')) {
          return jsonResponse({
            items: [
              { locationId: 'loc_m1', name: 'Sub One' },
              { locationId: 'loc_m2', name: 'Sub Two' },
            ],
          });
        }
        if (u.endsWith('/oauth/locationToken')) {
          return jsonResponse({
            access_token: 'loc-m2-access-tok',
            refresh_token: 'loc-m2-refresh-tok',
            expires_in: 86400,
            scope: 'locations.readonly',
            userType: 'Location',
            locationId: 'loc_m2',
            companyId: 'comp_multi',
          });
        }
        if (u.includes('/locations/loc_m2')) {
          return jsonResponse({ location: { id: 'loc_m2', name: 'Sub Two', companyId: 'comp_multi' } });
        }
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const signedState = createOAuthState({ tenantId: 't_a', userId: 'u_owner_a', returnTo: 'settings' }, TEST_STATE_SECRET);
      const cb = await originalFetch(
        `${baseUrl}/ghl/oauth/callback?code=code_multi&state=${encodeURIComponent(signedState)}`,
        { redirect: 'manual' }
      );
      assert.equal(cb.status, 200);
      const cbHtml = await cb.text();
      assert.match(cbHtml, /ghlStatus=select_location/);
      assert.ok(!cbHtml.includes('agency-multi-secret-tok'));

      const inst = getInstallation('comp_multi');
      assert.ok(inst?.agencyAccessTokenEnc);
      assert.notEqual(inst?.agencyAccessTokenEnc, 'agency-multi-secret-tok');
      assert.equal(getDecryptedAgencyAccessToken('comp_multi', 't_a'), 'agency-multi-secret-tok');
      assert.equal(getDecryptedAgencyAccessToken('comp_multi', 't_b'), null);

      const statusA = await req('/ghl/status', { token: tokenA });
      assert.equal(statusA.status, 200);
      const statusSerialized = JSON.stringify(statusA.data);
      assert.ok(!statusSerialized.includes('agency-multi-secret-tok'));
      assert.ok(Array.isArray(statusA.data.pendingAgencyLocations));
      const pendingA = statusA.data.pendingAgencyLocations as Array<{ companyId: string; locationId: string }>;
      assert.equal(pendingA.length, 2);
      assert.deepEqual(
        pendingA.map((p) => p.locationId).sort(),
        ['loc_m1', 'loc_m2']
      );

      const statusB = await req('/ghl/status', { token: tokenB });
      assert.equal(statusB.status, 200);
      assert.deepEqual(statusB.data.pendingAgencyLocations, []);

      const connectB = await req('/ghl/company/comp_multi/locations/loc_m2/connect', {
        method: 'POST',
        token: tokenB,
        body: {},
      });
      assert.equal(connectB.status, 404);

      const connectA = await req('/ghl/company/comp_multi/locations/loc_m2/connect', {
        method: 'POST',
        token: tokenA,
        body: {},
      });
      assert.equal(connectA.status, 200);
      assert.equal((connectA.data.location as { locationId: string }).locationId, 'loc_m2');
      assert.equal(getLocation('loc_m2')?.tenantId, 't_a');
      assert.equal(getDecryptedAccessToken('loc_m2'), 'loc-m2-access-tok');
      assert.ok(!JSON.stringify(connectA.data).includes('loc-m2-access-tok'));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('23. Company token with zero installed locations fails cleanly with actionable error and no secrets', async () => {
    resetGhlStoreForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    const fakeClient = createGhlClient({
      fetchImpl: (async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.endsWith('/oauth/token')) {
          return jsonResponse({
            access_token: 'agency-empty-secret',
            refresh_token: 'agency-empty-refresh',
            expires_in: 86400,
            userType: 'Company',
            companyId: 'comp_empty',
          });
        }
        if (u.includes('/oauth/installedLocations')) {
          return jsonResponse({ locations: [] });
        }
        return jsonResponse({ message: 'not found' }, 404);
      }) as typeof fetch,
      config: {
        clientId: '6b30empty-abc',
        clientSecret: 'client_secret_test',
        redirectUri: 'https://app.autorebh.test/api/v1/ghl/oauth/callback',
        versionId: '',
        scopes: 'oauth.readonly oauth.write',
        webhookPublicKeyPem: '',
        stateSecret: TEST_STATE_SECRET,
        conversationProviderId: '',
        apiBase: 'https://services.leadconnectorhq.com',
        authUrl: 'https://marketplace.gohighlevel.com/v2/oauth/chooselocation',
        apiVersion: '2021-07-28',
      },
    });

    await assert.rejects(
      () => exchangeCodeForLocation({ code: 'c_empty', redirectUri: 'https://x/cb', tenantId: 't_a' }, fakeClient),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /Company-scoped token \(comp_empty\)/);
        assert.match(msg, /oauth\.readonly/);
        assert.ok(!msg.includes('agency-empty-secret'));
        assert.ok(!msg.includes('agency-empty-refresh'));
        return true;
      }
    );
  });
});







