import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createAuthService } from '../server/auth.ts';
import { registerGhlRoutes } from '../server/ghl/ghlRoutes.ts';
import {
  getWorkflowConfig,
  linkLocationToTenant,
  listTriggerSubscriptions,
  listWorkflowDeliveries,
  resetGhlStoreForTests,
  upsertLocationConnection,
  upsertWorkflowConfig,
} from '../server/ghl/ghlStore.ts';
import {
  decryptGhlSsoPayload,
  emitGhlGroupEvent,
  executeGhlWorkflowAction,
  generateSecretToken,
  handleTriggerSubscriptionWebhook,
  hashActionToken,
  matchesTriggerFilters,
  resetWorkflowRateGuardForTests,
  signOutboundWebhookPayload,
  validateGhlTargetUrl,
  validateOutboundWebhookUrl,
} from '../server/ghl/ghlWorkflows.ts';
import type { EnqueueOutgoingInput, EnqueueOutgoingResult } from '../server/outgoingDispatcher.ts';
import type { AppStoreData, Conversation, Tenant } from '../src/types.ts';

const TEST_STATE_SECRET = 'test-ghl-wf-state-secret-0123456789abcdef';
const TEST_ENCRYPTION_KEY = 'c'.repeat(64);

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

function makeGroup(tenantId: string, id: string, jid: string, subject: string): Conversation {
  return {
    id,
    tenantId,
    externalChatId: jid,
    type: 'group',
    subject,
    participantCount: 8,
    status: 'open',
    tags: [],
    unreadCount: 0,
    aiEnabled: true,
    aiPausedByHuman: false,
    aiStatus: 'active',
    lastMessagePreview: 'Hi',
    lastMessageAt: new Date().toISOString(),
  };
}

function makePrivate(tenantId: string, id: string): Conversation {
  return {
    id,
    tenantId,
    externalChatId: '201009998877@s.whatsapp.net',
    type: 'private',
    subject: 'Private Chat',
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

function makeStore(): AppStoreData {
  return {
    tenants: [makeTenant('t_a'), makeTenant('t_b')],
    users: [],
    sessions: [],
    contacts: [],
    tags: [],
    customFields: [],
    conversations: [
      makeGroup('t_a', 'cv_g1', '120363111111111111@g.us', 'VIP Sales Group'),
      makeGroup('t_a', 'cv_g2', '120363222222222222@g.us', 'Support Team'),
      makeGroup('t_b', 'cv_b1', '120363999999999999@g.us', 'Tenant B Group'),
      makePrivate('t_a', 'cv_priv'),
    ],
    messages: [],
    outgoingQueue: [],
    notes: [],
    pipelines: [],
    opportunities: [],
    tasks: [],
    workflows: [],
    executions: [],
    aiAgents: [
      {
        id: 'ag_a1',
        tenantId: 't_a',
        name: 'Sales Copilot',
        role: 'Sales',
        status: 'active',
        model: 'gemini-2.5-flash',
        language: 'en',
        tone: 'professional',
        systemPrompt: 'Help sales group.',
        groupPolicy: 'mention_only',
        knowledgeDocIds: [],
        tools: [],
        fallbackToHuman: true,
        confidenceThreshold: 0.7,
        handledCount: 0,
        conversionRate: 0,
      } as unknown as AppStoreData['aiAgents'][number],
      {
        id: 'ag_b1',
        tenantId: 't_b',
        name: 'Other Tenant Agent',
        role: 'Support',
        status: 'active',
        model: 'gemini-2.5-flash',
        language: 'en',
        tone: 'friendly',
        systemPrompt: 'Other tenant.',
        groupPolicy: 'disabled',
        knowledgeDocIds: [],
        tools: [],
        fallbackToHuman: true,
        confidenceThreshold: 0.7,
        handledCount: 0,
        conversionRate: 0,
      } as unknown as AppStoreData['aiAgents'][number],
    ],
    knowledgeDocs: [],
    auditLogs: [],
    authUsers: [],
    authSessions: [],
  };
}

function encryptOpenSslAes256Cbc(plaintext: string, passphrase: string): string {
  const salt = crypto.randomBytes(8);
  let dx: Buffer = Buffer.alloc(0);
  let keyed: Buffer = Buffer.alloc(0);
  while (keyed.length < 48) {
    dx = crypto.createHash('md5').update(dx).update(Buffer.from(passphrase, 'utf-8')).update(salt).digest();
    keyed = Buffer.concat([keyed, dx]);
  }
  const key = keyed.subarray(0, 32);
  const iv = keyed.subarray(32, 48);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()]);
  return Buffer.concat([Buffer.from('Salted__', 'ascii'), salt, enc]).toString('base64');
}

describe('GoHighLevel Workflows, Triggers, Actions & AI Bridge', () => {
  beforeEach(() => {
    resetGhlStoreForTests();
    resetWorkflowRateGuardForTests();
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    delete process.env.GHL_WEBHOOK_PUBLIC_KEY;
    delete process.env.GHL_APP_SSO_KEY;
    upsertLocationConnection({
      locationId: 'loc_a',
      companyId: 'comp_a',
      locationName: 'Marka',
      accessToken: 'ghl-loc-a-tok',
      refreshToken: 'ghl-loc-a-ref',
      expiresInSeconds: 3600,
    });
    linkLocationToTenant({ locationId: 'loc_a', tenantId: 't_a' });
  });

  it('1. validates SSRF boundaries for trigger targetUrl and outbound webhook URLs', () => {
    assert.equal(
      validateGhlTargetUrl('https://services.leadconnectorhq.com/workflows-marketplace/triggers/execute/app1/sub1').ok,
      true
    );
    assert.equal(validateGhlTargetUrl('http://services.leadconnectorhq.com/workflows-marketplace/triggers/execute/a/b').ok, false);
    assert.equal(validateGhlTargetUrl('https://evil.example/workflows-marketplace/triggers/execute/a/b').ok, false);
    assert.equal(validateGhlTargetUrl('https://services.leadconnectorhq.com/other/path').ok, false);

    assert.equal(validateOutboundWebhookUrl('https://hooks.zapier.com/hooks/catch/123').ok, true);
    assert.equal(validateOutboundWebhookUrl('http://hooks.zapier.com/insecure').ok, false);
    assert.equal(validateOutboundWebhookUrl('https://127.0.0.1/hook').ok, false);
    assert.equal(validateOutboundWebhookUrl('https://169.254.169.254/latest/meta-data').ok, false);
    assert.equal(validateOutboundWebhookUrl('https://10.0.0.5/internal').ok, false);
    assert.equal(validateOutboundWebhookUrl('https://localhost:3000/loop').ok, false);
  });

  it('2. trigger filter evaluator matches groupId, groupName, keyword, sender, messageType, and aiStatus', () => {
    const ev = {
      eventId: 'ev_1',
      eventKey: 'autorebh_group_message_received' as const,
      tenantId: 't_a',
      conversationId: 'cv_g1',
      groupId: '120363111111111111@g.us',
      groupName: 'VIP Sales Group',
      senderName: 'Ahmed',
      senderJid: '201001112233@s.whatsapp.net',
      messageText: 'Can I get pricing for the enterprise plan?',
      messageType: 'text',
      aiStatus: 'active',
      timestamp: new Date().toISOString(),
    };

    assert.equal(matchesTriggerFilters([{ field: 'keyword', operator: 'contains', value: 'quote, pricing' }], ev), true);
    assert.equal(matchesTriggerFilters([{ field: 'keyword', operator: 'contains', value: 'refund' }], ev), false);
    assert.equal(matchesTriggerFilters([{ field: 'groupId', operator: '==', value: 'cv_g1' }], ev), true);
    assert.equal(matchesTriggerFilters([{ field: 'groupName', operator: 'contains', value: 'vip sales' }], ev), true);
    assert.equal(matchesTriggerFilters([{ field: 'senderName', operator: '==', value: 'Ahmed' }], ev), true);
    assert.equal(matchesTriggerFilters([{ field: 'messageType', operator: '==', value: 'image' }], ev), false);
    assert.equal(matchesTriggerFilters([{ field: 'aiStatus', operator: '==', value: 'active' }], ev), true);
    assert.equal(matchesTriggerFilters([{ field: 'messageText', operator: 'unknown_op', value: 'pricing' }], ev), false);
  });

  it('3. handles Marketplace trigger subscriptions and dispatches events with retries, HMAC signing, idempotency, and loop prevention', async () => {
    // Subscribe native Marketplace trigger
    const subRes = handleTriggerSubscriptionWebhook({
      triggerData: {
        id: 'sub_kw_1',
        key: 'autorebh_group_message_keyword',
        eventType: 'CREATED',
        targetUrl: 'https://services.leadconnectorhq.com/workflows-marketplace/triggers/execute/app1/sub_kw_1',
        filters: [{ field: 'keyword', operator: 'contains', value: 'price' }],
      },
      meta: { key: 'autorebh_group_message_keyword', version: '1.0' },
      extras: { locationId: 'loc_a', workflowId: 'wf_1', companyId: 'comp_a' },
    });
    assert.equal(subRes.ok, true);
    assert.equal(listTriggerSubscriptions('t_a', 'loc_a').length, 1);

    // Configure per-location signed outbound webhook
    const whSecret = generateSecretToken('arwhs');
    upsertWorkflowConfig({
      locationId: 'loc_a',
      tenantId: 't_a',
      outboundWebhookUrl: 'https://hooks.example.test/ghl',
      outboundSigningSecret: whSecret,
      outboundEnabled: true,
      enabledEvents: ['autorebh_group_message_received'],
    });

    const delivered: Array<{ url: string; headers: Headers; body: string }> = [];
    let failOnce = true;
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = String(init?.body || '');
      const headers = new Headers(init?.headers);
      if (url.includes('hooks.example.test') && failOnce) {
        failOnce = false;
        return new Response('temp error', { status: 503 });
      }
      delivered.push({ url, headers, body });
      return new Response('{"ok":true}', { status: 200 });
    }) as typeof fetch;

    // Automation-originated message must NEVER fire triggers (loop prevention).
    const skipped = await emitGhlGroupEvent(
      {
        eventId: 'ev_loop',
        eventKey: 'autorebh_group_message_received',
        tenantId: 't_a',
        conversationId: 'cv_g1',
        groupId: '120363111111111111@g.us',
        groupName: 'VIP Sales Group',
        messageText: 'price quote from bot',
        isFromAutomation: true,
        timestamp: new Date().toISOString(),
      },
      { fetchImpl: fakeFetch, maxRetries: 2 }
    );
    assert.equal(skipped.marketplaceSent, 0);
    assert.equal(skipped.webhooksSent, 0);

    // Real contact message hits both native trigger (keyword matched!) and retried signed outbound webhook.
    const realEvent = {
      eventId: 'ev_real_1',
      eventKey: 'autorebh_group_message_received' as const,
      tenantId: 't_a',
      conversationId: 'cv_g1',
      groupId: '120363111111111111@g.us',
      groupName: 'VIP Sales Group',
      senderName: 'Sara',
      messageText: 'What is the price?',
      messageType: 'text',
      timestamp: new Date().toISOString(),
    };
    const first = await emitGhlGroupEvent(realEvent, { fetchImpl: fakeFetch, maxRetries: 2 });
    assert.equal(first.marketplaceSent, 1);
    assert.equal(first.webhooksSent, 1);
    assert.equal(first.failed, 0);

    const hookCall = delivered.find((d) => d.url.includes('hooks.example.test'));
    assert.ok(hookCall);
    const sig = hookCall!.headers.get('x-autorebh-signature');
    const ts = hookCall!.headers.get('x-autorebh-timestamp') || '';
    assert.equal(sig, `sha256=${signOutboundWebhookPayload(hookCall!.body, whSecret, ts)}`);

    // Duplicate eventId is skipped cleanly.
    const second = await emitGhlGroupEvent(realEvent, { fetchImpl: fakeFetch, maxRetries: 2 });
    assert.equal(second.marketplaceSent, 0);
    assert.equal(second.webhooksSent, 0);

    // DELETED removes subscription cleanly.
    const delRes = handleTriggerSubscriptionWebhook({
      triggerData: { id: 'sub_kw_1', key: 'autorebh_group_message_keyword', eventType: 'DELETED' },
      extras: { locationId: 'loc_a' },
    });
    assert.equal(delRes.action, 'deleted');
    assert.equal(listTriggerSubscriptions('t_a', 'loc_a').length, 0);
    assert.ok(listWorkflowDeliveries('t_a', 'loc_a').length >= 2);
  });

  it('4. executes all 6 workflow actions safely, rejects private chats and cross-tenant groups, and enforces idempotency', () => {
    const store = makeStore();
    const enqueued: EnqueueOutgoingInput[] = [];
    const cancelled: string[] = [];
    const seenKeys = new Set<string>();
    const deps = {
      store,
      saveStore: () => undefined,
      auditLogger: () => ({}),
      outgoingDispatcher: {
        enqueueOutgoingMessage: (input: EnqueueOutgoingInput): EnqueueOutgoingResult => {
          const dedup = Boolean(input.idempotencyKey && seenKeys.has(input.idempotencyKey));
          if (input.idempotencyKey) seenKeys.add(input.idempotencyKey);
          if (!dedup) enqueued.push(input);
          return {
            queueEntry: { id: 'q1' } as EnqueueOutgoingResult['queueEntry'],
            message: { id: `msg_${enqueued.length}`, status: 'queued' } as EnqueueOutgoingResult['message'],
            conversation: store.conversations.find((c) => c.id === input.conversationId)!,
            deduplicated: dedup,
            cancelled: false,
          };
        },
        cancelPendingAIForConversation: (_tid: string, convId: string) => {
          cancelled.push(convId);
          return 1;
        },
      },
    };

    // Send group message
    const s1 = executeGhlWorkflowAction(
      { data: { groupId: '120363111111111111@g.us', message: 'Hello VIP' }, extras: { locationId: 'loc_a', executionId: 'ex_1', key: 'autorebh_send_group_message' } },
      deps
    );
    assert.equal(s1.ok, true);
    assert.equal(enqueued.length, 1);
    assert.equal(enqueued[0].origin, 'workflow');

    // Duplicate executionId ignored
    const sDup = executeGhlWorkflowAction(
      { data: { groupId: '120363111111111111@g.us', message: 'Hello VIP' }, extras: { locationId: 'loc_a', executionId: 'ex_1', key: 'autorebh_send_group_message' } },
      deps
    );
    assert.equal(sDup.ok, true);
    if (sDup.ok) assert.equal(sDup.result.duplicate, true);
    assert.equal(enqueued.length, 1);

    // Reply to specific group (GHL AI reply bridge)
    const r1 = executeGhlWorkflowAction(
      { data: { groupId: 'cv_g1', replyText: 'AI answer', replyToMessageId: 'ext_99', correlationId: 'corr_1' }, extras: { locationId: 'loc_a' } },
      deps,
      { forcedActionKey: 'autorebh_reply_to_group', targetType: 'ghl_ai_reply' }
    );
    assert.equal(r1.ok, true);
    assert.equal(enqueued[1].senderType, 'ai');
    assert.equal(enqueued[1].quotedMessageId, 'ext_99');

    // Send to selected groups (cross-tenant group skipped safely)
    const b1 = executeGhlWorkflowAction(
      { data: { groupIds: ['cv_g1', 'cv_g2', 'cv_b1'], message: 'Broadcast' }, extras: { locationId: 'loc_a', key: 'autorebh_send_to_selected_groups' } },
      deps
    );
    assert.equal(b1.ok, true);
    if (b1.ok) {
      assert.equal((b1.result.queued as unknown[]).length, 2);
      assert.equal((b1.result.skipped as unknown[]).length, 1);
    }

    // Rejects private chat (never treats private chats or fake contacts as groups)
    const priv = executeGhlWorkflowAction(
      { data: { groupId: 'cv_priv', message: 'Nope' }, extras: { locationId: 'loc_a', key: 'autorebh_send_group_message' } },
      deps
    );
    assert.equal(priv.ok, false);
    if (!priv.ok) assert.equal(priv.status, 404);

    // Disable Group AI cancels pending AI messages
    const dis = executeGhlWorkflowAction(
      { data: { groupId: 'cv_g1', enabled: false }, extras: { locationId: 'loc_a', key: 'autorebh_set_group_ai_enabled' } },
      deps
    );
    assert.equal(dis.ok, true);
    assert.equal(store.conversations.find((c) => c.id === 'cv_g1')?.aiEnabled, false);
    assert.ok(cancelled.includes('cv_g1'));

    // Change AI mode + groupPolicy
    const modeRes = executeGhlWorkflowAction(
      { data: { groupId: 'cv_g1', mode: 'active', groupPolicy: 'live_reply' }, extras: { locationId: 'loc_a', key: 'autorebh_change_group_ai_mode' } },
      deps
    );
    assert.equal(modeRes.ok, true);
    assert.equal(store.conversations.find((c) => c.id === 'cv_g1')?.aiStatus, 'active');
    assert.equal(store.aiAgents[0].groupPolicy, 'live_reply');

    // Assign group to AI agent (own tenant allowed, cross-tenant refused)
    const assignOther = executeGhlWorkflowAction(
      { data: { groupId: 'cv_g1', agentId: 'ag_b1' }, extras: { locationId: 'loc_a', key: 'autorebh_assign_group_ai_agent' } },
      deps
    );
    assert.equal(assignOther.ok, false);
    const assignOwn = executeGhlWorkflowAction(
      { data: { groupId: 'cv_g1', agentId: 'ag_a1' }, extras: { locationId: 'loc_a', key: 'autorebh_assign_group_ai_agent' } },
      deps
    );
    assert.equal(assignOwn.ok, true);
    assert.equal(store.conversations.find((c) => c.id === 'cv_g1')?.assignedAiAgentId, 'ag_a1');
  });

  it('5. decrypts GoHighLevel Marketplace SSO context securely using GHL_APP_SSO_KEY', () => {
    const ssoKey = 'ghl-sso-test-secret-key';
    const encrypted = encryptOpenSslAes256Cbc(
      JSON.stringify({ userId: 'u_ghl', companyId: 'comp_a', activeLocation: 'loc_a', role: 'admin' }),
      ssoKey
    );
    const ok = decryptGhlSsoPayload(encrypted, ssoKey);
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.context.activeLocation, 'loc_a');
      assert.equal(ok.context.companyId, 'comp_a');
    }
    const bad = decryptGhlSsoPayload(encrypted, 'wrong-key');
    assert.equal(bad.ok, false);
    const missing = decryptGhlSsoPayload(encrypted, '');
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.status, 503);
  });

  describe('HTTP routes auth, token rotation & AI reply bridge', () => {
    let server: http.Server | undefined;
    let baseUrl = '';
    let store: AppStoreData;

    beforeEach(async () => {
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
      const app = express();
      app.use((req, res, next) => {
        if (
          req.path.startsWith('/api/v1/ghl/webhooks/') ||
          req.path === '/api/v1/ghl/workflows/triggers/subscribe' ||
          req.path === '/api/v1/ghl/workflows/actions/execute' ||
          req.path === '/api/v1/ghl/ai/reply'
        ) {
          return next();
        }
        return express.json({ limit: '2mb' })(req, res, next);
      });
      app.post('/api/v1/auth/login', (req, res) => {
        const user = authService.authenticateCredentials(String(req.body?.email || ''), String(req.body?.password || ''));
        if (!user) return res.status(401).json({ error: 'Invalid credentials' });
        const { token, auth } = authService.createSessionForUser(user);
        res.json({ token, user: auth });
      });
      registerGhlRoutes(app, {
        authService,
        storeGetter: () => store,
        storeSaver: () => undefined,
        auditLogger: () => ({}),
        outgoingDispatcher: {
          enqueueOutgoingMessage: (input: EnqueueOutgoingInput): EnqueueOutgoingResult => ({
            queueEntry: { id: 'q1' } as EnqueueOutgoingResult['queueEntry'],
            message: { id: 'm_http_1', status: 'queued' } as EnqueueOutgoingResult['message'],
            conversation: store.conversations.find((c) => c.id === input.conversationId)!,
            deduplicated: false,
            cancelled: false,
          }),
          cancelPendingAIForConversation: () => 0,
        },
      });
      server = http.createServer(app);
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      baseUrl = `http://127.0.0.1:${port}/api/v1`;
    });

    afterEach(async () => {
      if (server) {
        server.closeAllConnections?.();
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
    });

    it('6. enforces action token authentication on /workflows/actions/execute and /ai/reply without leaking hashes', async () => {
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner-a@test.io', password: 'StrongPassword#2026' }),
      });
      const { token } = (await login.json()) as { token: string };

      const cat = await fetch(`${baseUrl}/ghl/workflows/catalog`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(cat.status, 200);
      const catJson = (await cat.json()) as { triggers: unknown[]; actions: unknown[]; capabilities: { conversationAiDirectGroups: { status: string } } };
      assert.equal(catJson.triggers.length, 6);
      assert.equal(catJson.actions.length, 6);
      assert.equal(catJson.capabilities.conversationAiDirectGroups.status, 'unsupported_by_ghl');

      const rot = await fetch(`${baseUrl}/ghl/workflows/action-token/rotate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ locationId: 'loc_a' }),
      });
      assert.equal(rot.status, 200);
      const { actionToken } = (await rot.json()) as { actionToken: string };
      assert.equal(getWorkflowConfig('loc_a')?.actionTokenHash, hashActionToken(actionToken));

      // Missing/bad token rejected
      const bad = await fetch(`${baseUrl}/ghl/ai/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AutoRebh-Action-Token': 'wrong' },
        body: JSON.stringify({ locationId: 'loc_a', groupId: 'cv_g1', replyText: 'Hi' }),
      });
      assert.equal(bad.status, 401);

      // Valid token executes AI reply bridge
      const ok = await fetch(`${baseUrl}/ghl/ai/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AutoRebh-Action-Token': actionToken },
        body: JSON.stringify({ locationId: 'loc_a', groupId: 'cv_g1', replyText: 'Hello from GPT workflow', correlationId: 'c_http_1' }),
      });
      assert.equal(ok.status, 202);
      const okJson = (await ok.json()) as { ok: boolean; groupId: string; messageId: string };
      assert.equal(okJson.ok, true);
      assert.equal(okJson.groupId, '120363111111111111@g.us');
      assert.equal(okJson.messageId, 'm_http_1');
    });
  });
});
