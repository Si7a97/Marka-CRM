import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { describe, it, beforeEach, afterEach } from 'node:test';
import { createCrmApp } from '../server/createApp.ts';
import { isEncryptedEnvelope } from '../server/credentialCrypto.ts';
import { createSeedData } from '../server/seed.ts';
import {
  decryptSocialToken,
  encryptSocialToken,
  findSocialAccountById,
  flushSocialStore,
  getMessageSourcesForConversation,
  getSocialPersistenceStatus,
  hydrateSocialStore,
  isSocialStoreHydrated,
  isWebhookEventProcessed,
  listContactIdentities,
  listSocialAccounts,
  listSyncLogs,
  listWebhookEvents,
  markWebhookEventProcessed,
  pushSyncLog,
  recordWebhookEvent,
  resetSocialStoreForTests,
  saveSocialAccount,
  setMessageSource,
  setSocialMetaAdapterForTests,
  SOCIAL_APP_META_KEY,
  toPublicSocialAccount,
  upsertContactIdentity,
} from '../server/social/socialStore.ts';

function createFakeAppMetaBackend() {
  const rows = new Map<string, string>();
  let saveCalls = 0;
  let loadCalls = 0;
  let failNextLoad: Error | null = null;
  let failNextSave: Error | null = null;
  let saveDelayMs = 0;

  return {
    rows,
    get saveCalls() {
      return saveCalls;
    },
    get loadCalls() {
      return loadCalls;
    },
    setFailNextLoad(err: Error | null) {
      failNextLoad = err;
    },
    setFailNextSave(err: Error | null) {
      failNextSave = err;
    },
    setSaveDelayMs(ms: number) {
      saveDelayMs = ms;
    },
    adapter: {
      isConfigured: () => true,
      load: async (key: string) => {
        loadCalls += 1;
        if (failNextLoad) {
          const err = failNextLoad;
          failNextLoad = null;
          throw err;
        }
        const raw = rows.get(key);
        return raw ? JSON.parse(raw) : null;
      },
      save: async (key: string, value: unknown) => {
        saveCalls += 1;
        if (saveDelayMs > 0) {
          await new Promise((r) => setTimeout(r, saveDelayMs));
        }
        if (failNextSave) {
          const err = failNextSave;
          failNextSave = null;
          throw err;
        }
        rows.set(key, JSON.stringify(value));
      },
    },
  };
}

describe('Social Media PostgreSQL / app_meta Persistence Readiness', () => {
  const origWaKey = process.env.WA_AUTH_ENCRYPTION_KEY;
  const origSocialKey = process.env.SOCIAL_TOKEN_ENCRYPTION_KEY;
  const testEncryptionKey = crypto.randomBytes(32).toString('hex');

  beforeEach(() => {
    resetSocialStoreForTests();
    process.env.WA_AUTH_ENCRYPTION_KEY = testEncryptionKey;
    delete process.env.SOCIAL_TOKEN_ENCRYPTION_KEY;
  });

  afterEach(() => {
    resetSocialStoreForTests();
    if (origWaKey === undefined) delete process.env.WA_AUTH_ENCRYPTION_KEY;
    else process.env.WA_AUTH_ENCRYPTION_KEY = origWaKey;
    if (origSocialKey === undefined) delete process.env.SOCIAL_TOKEN_ENCRYPTION_KEY;
    else process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = origSocialKey;
  });

  it('persists encrypted tokens, identities, message sources, webhook events, dedupe keys, and sync logs across simulated restarts via app_meta', async () => {
    const backend = createFakeAppMetaBackend();
    setSocialMetaAdapterForTests(backend.adapter);
    await hydrateSocialStore();
    assert.equal(isSocialStoreHydrated(), true);

    const now = new Date().toISOString();
    const rawAccessToken = 'EAAG_LIVE_SECRET_ACCESS_TOKEN_SHOULD_NOT_APPEAR';
    const rawUserToken = 'EAAG_LIVE_SECRET_USER_TOKEN_SHOULD_NOT_APPEAR';
    const rawRefreshToken = 'TT_REFRESH_SECRET_SHOULD_NOT_APPEAR';

    saveSocialAccount({
      id: 'soc_fb_t1',
      tenantId: 't_alpha',
      platform: 'facebook',
      providerAccountId: 'page_1001',
      accountName: 'Alpha Page',
      accountType: 'facebook_page',
      status: 'connected',
      permissions: [{ scope: 'pages_show_list', label: 'List Pages', granted: true, grantedAt: now }],
      userTokenEnc: encryptSocialToken(rawUserToken),
      accessTokenEnc: encryptSocialToken(rawAccessToken),
      refreshTokenEnc: encryptSocialToken(rawRefreshToken),
      refreshSupported: true,
      scope: 'pages_show_list',
      providerIdentifiers: { pageId: 'page_1001' },
      connectedAt: now,
    });

    upsertContactIdentity({
      tenantId: 't_alpha',
      contactId: 'c_1',
      platform: 'facebook',
      externalId: 'psid_alpha_1',
      displayName: 'Sara Alpha',
      sourceAccountId: 'soc_fb_t1',
      linkedBy: 'webhook',
    });

    setMessageSource({
      tenantId: 't_alpha',
      messageId: 'm_fb_1',
      conversationId: 'cv_fb_1',
      platform: 'facebook',
      providerAccountId: 'page_1001',
      providerConversationId: 'facebook:page_1001:psid_alpha_1',
      providerMessageId: 'mid.fb.001',
      senderExternalId: 'psid_alpha_1',
      senderName: 'Sara Alpha',
      sentAt: now,
      messageType: 'text',
      direction: 'inbound',
    });

    markWebhookEventProcessed('facebook:page_1001:mid.fb.001');
    recordWebhookEvent({
      tenantId: 't_alpha',
      platform: 'facebook',
      eventType: 'message',
      providerEventId: 'mid.fb.001',
      status: 'processed',
      detail: 'Ingested inbound DM',
    });
    pushSyncLog({
      tenantId: 't_alpha',
      accountId: 'soc_fb_t1',
      platform: 'facebook',
      action: 'oauth_connect',
      status: 'ok',
      message: 'Connected 1 Facebook Page.',
    });

    await flushSocialStore();

    // Confirm raw app_meta payload stores ONLY AES-256-GCM envelopes, never plaintext secrets
    const rawMeta = backend.rows.get(SOCIAL_APP_META_KEY);
    assert.ok(rawMeta, 'social_integration_v1 must be saved in app_meta');
    assert.equal(rawMeta.includes(rawAccessToken), false);
    assert.equal(rawMeta.includes(rawUserToken), false);
    assert.equal(rawMeta.includes(rawRefreshToken), false);
    const parsedMeta = JSON.parse(rawMeta);
    assert.equal(isEncryptedEnvelope(JSON.parse(parsedMeta.accounts.soc_fb_t1.accessTokenEnc)), true);
    assert.equal(isEncryptedEnvelope(JSON.parse(parsedMeta.accounts.soc_fb_t1.userTokenEnc)), true);
    assert.equal(isEncryptedEnvelope(JSON.parse(parsedMeta.accounts.soc_fb_t1.refreshTokenEnc)), true);

    // Simulate full container restart / fresh process hydration
    resetSocialStoreForTests();
    assert.equal(isSocialStoreHydrated(), false);
    assert.equal(listSocialAccounts('t_alpha').length, 0);

    setSocialMetaAdapterForTests(backend.adapter);
    await hydrateSocialStore();
    assert.equal(isSocialStoreHydrated(), true);

    const reloadedAccount = findSocialAccountById('soc_fb_t1');
    assert.ok(reloadedAccount, 'Account must survive restart');
    assert.equal(decryptSocialToken(reloadedAccount.accessTokenEnc!), rawAccessToken);
    assert.equal(decryptSocialToken(reloadedAccount.userTokenEnc!), rawUserToken);
    assert.equal(decryptSocialToken(reloadedAccount.refreshTokenEnc!), rawRefreshToken);

    // Public projection must never leak encrypted token envelopes
    const publicJson = JSON.stringify(toPublicSocialAccount(reloadedAccount));
    assert.equal(publicJson.includes('accessTokenEnc'), false);
    assert.equal(publicJson.includes('userTokenEnc'), false);
    assert.equal(publicJson.includes('refreshTokenEnc'), false);

    // Identities, message sources, webhook events, dedupe keys, sync logs survive restart
    assert.equal(listContactIdentities('t_alpha', 'c_1').length, 1);
    assert.equal(getMessageSourcesForConversation('t_alpha', 'cv_fb_1').m_fb_1?.platform, 'facebook');
    assert.equal(isWebhookEventProcessed('facebook:page_1001:mid.fb.001'), true);
    assert.equal(listWebhookEvents('t_alpha').length, 1);
    assert.equal(listSyncLogs('t_alpha').length, 1);

    // Tenant isolation must hold strictly after reload
    assert.equal(listSocialAccounts('t_beta').length, 0);
    assert.equal(listContactIdentities('t_beta').length, 0);
    assert.equal(Object.keys(getMessageSourcesForConversation('t_beta', 'cv_fb_1')).length, 0);
    assert.equal(listWebhookEvents('t_beta').length, 0);
    assert.equal(listSyncLogs('t_beta').length, 0);
  });

  it('refuses to overwrite persisted app_meta when hydration fails transiently, and recovers cleanly on retry', async () => {
    const backend = createFakeAppMetaBackend();
    setSocialMetaAdapterForTests(backend.adapter);
    await hydrateSocialStore();

    const now = new Date().toISOString();
    saveSocialAccount({
      id: 'soc_existing',
      tenantId: 't_alpha',
      platform: 'instagram',
      providerAccountId: 'ig_9001',
      accountName: 'Existing IG',
      accountType: 'instagram_business',
      status: 'connected',
      permissions: [],
      accessTokenEnc: encryptSocialToken('IG_SECRET_TOKEN'),
      refreshSupported: false,
      scope: '',
      providerIdentifiers: { igUserId: 'ig_9001' },
      connectedAt: now,
    });
    await flushSocialStore();
    const savesBeforeRestart = backend.saveCalls;

    // Simulate restart where Cloud SQL is temporarily unavailable during wake-up
    resetSocialStoreForTests();
    backend.setFailNextLoad(new Error('Cloud SQL waking up'));
    setSocialMetaAdapterForTests(backend.adapter);
    await hydrateSocialStore();

    assert.equal(isSocialStoreHydrated(), false);
    const failedStatus = getSocialPersistenceStatus();
    assert.match(failedStatus.lastHydrateError || '', /waking up/i);

    // Mutation occurring before successful hydration MUST NOT wipe app_meta
    pushSyncLog({
      tenantId: 't_alpha',
      platform: 'instagram',
      action: 'sync',
      status: 'failed',
      message: 'Transient failure',
    });
    await flushSocialStore();
    assert.equal(backend.saveCalls, savesBeforeRestart, 'Must not overwrite app_meta while unhydrated');
    assert.equal(getSocialPersistenceStatus().skippedPersistWhileUnhydrated, true);

    // Retry hydration once DB responds — existing account is intact
    await hydrateSocialStore();
    assert.equal(isSocialStoreHydrated(), true);
    assert.equal(getSocialPersistenceStatus().lastHydrateError, null);
    assert.ok(findSocialAccountById('soc_existing'));
    assert.equal(decryptSocialToken(findSocialAccountById('soc_existing')!.accessTokenEnc!), 'IG_SECRET_TOKEN');
  });

  it('deduplicates concurrent hydrate calls and awaits queued writes during flushSocialStore', async () => {
    const backend = createFakeAppMetaBackend();
    backend.setSaveDelayMs(40);
    setSocialMetaAdapterForTests(backend.adapter);

    await Promise.all([hydrateSocialStore(), hydrateSocialStore(), hydrateSocialStore()]);
    assert.equal(backend.loadCalls, 1, 'Concurrent hydrateSocialStore calls must share one load');

    pushSyncLog({
      tenantId: 't_alpha',
      platform: 'tiktok',
      action: 'sync',
      status: 'ok',
      message: 'First log',
    });
    pushSyncLog({
      tenantId: 't_alpha',
      platform: 'tiktok',
      action: 'sync',
      status: 'ok',
      message: 'Second log',
    });
    assert.equal(backend.rows.has(SOCIAL_APP_META_KEY), false, 'Save is still in flight before flush');
    await flushSocialStore();
    const persisted = JSON.parse(backend.rows.get(SOCIAL_APP_META_KEY) || '{}');
    assert.equal(persisted.syncLogs.length, 2, 'flushSocialStore must await all queued writes');
  });

  it('infers Facebook/Instagram conversation platform after PostgreSQL reload strips conv.platform', async () => {
    const store = createSeedData();
    const tenantId = store.tenants[0].id;
    const now = new Date().toISOString();
    const contact = store.contacts.find((c) => c.tenantId === tenantId)!;

    // Simulate a conversation reloaded from PostgreSQL (no platform column in SQL table)
    const reloadedConvId = 'cv_pg_reloaded_fb';
    store.conversations.push({
      id: reloadedConvId,
      tenantId,
      externalChatId: 'facebook:page_1001:psid_reloaded',
      type: 'private',
      contactId: contact.id,
      subject: contact.name,
      status: 'open',
      tags: ['facebook'],
      unreadCount: 0,
      aiEnabled: false,
      aiPausedByHuman: false,
      lastMessagePreview: 'Hello from Messenger',
      lastMessageAt: now,
    });
    contact.phone = '';
    contact.whatsappId = '';

    saveSocialAccount({
      id: 'soc_fb_reload',
      tenantId,
      platform: 'facebook',
      providerAccountId: 'page_1001',
      accountName: 'Reloaded Page',
      accountType: 'facebook_page',
      status: 'connected',
      permissions: [],
      accessTokenEnc: encryptSocialToken('FB_TOKEN'),
      refreshSupported: false,
      scope: '',
      providerIdentifiers: { pageId: 'page_1001' },
      connectedAt: now,
    });
    upsertContactIdentity({
      tenantId,
      contactId: contact.id,
      platform: 'facebook',
      externalId: 'psid_reloaded',
      sourceAccountId: 'soc_fb_reload',
      linkedBy: 'webhook',
    });
    setMessageSource({
      tenantId,
      messageId: 'm_reloaded_1',
      conversationId: reloadedConvId,
      platform: 'facebook',
      providerAccountId: 'page_1001',
      providerConversationId: 'facebook:page_1001:psid_reloaded',
      providerMessageId: 'mid.reloaded.1',
      senderExternalId: 'psid_reloaded',
      senderName: contact.name,
      sentAt: now,
      messageType: 'text',
      direction: 'inbound',
    });

    const { app } = createCrmApp({
      getStore: () => store,
      saveStore: () => undefined,
      sessionSecret: 'test-session-secret-0123456789abcdef',
      bootstrapSecret: 'test-bootstrap-secret-0123456789abcdef',
    });
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    try {
      const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const setup = await fetch(`${baseUrl}/api/v1/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Test Owner',
          email: 'owner@pgready.test',
          password: 'TestPassword123!',
          setupSecret: 'test-bootstrap-secret-0123456789abcdef',
          tenantId,
        }),
      }).then((r) => r.json()) as { token: string };

      const res = await fetch(`${baseUrl}/api/v1/conversations/${reloadedConvId}/channels`, {
        headers: { Authorization: `Bearer ${setup.token}`, 'x-tenant-id': tenantId },
      });
      assert.equal(res.status, 200);
      const body = await res.json() as {
        conversationPlatform: string;
        channels: Array<{ platform: string; eligible: boolean; isConversationDefault: boolean }>;
        messageSources: Record<string, { platform: string }>;
      };
      assert.equal(body.conversationPlatform, 'facebook');
      const waChannel = body.channels.find((c) => c.platform === 'whatsapp');
      const fbChannel = body.channels.find((c) => c.platform === 'facebook');
      assert.equal(waChannel?.eligible, false, 'facebook:* externalChatId must never be treated as WhatsApp target');
      assert.equal(waChannel?.isConversationDefault, false);
      assert.equal(fbChannel?.eligible, true);
      assert.equal(fbChannel?.isConversationDefault, true);
      assert.equal(body.messageSources.m_reloaded_1?.platform, 'facebook');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
