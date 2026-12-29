import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { createCrmApp } from '../server/createApp.ts';
import { executeAIAction } from '../server/ai/actionRegistry.ts';
import { getAgentRuntimeConfig, setAgentRuntimeConfig } from '../server/ai/aiStore.ts';
import {
  isAgentEligibleForChannel,
  resolveConversationChannel,
  runConversationAIPipeline,
} from '../server/ai/conversationEngine.ts';
import { setConversationAIStatus } from '../server/outgoingDispatcher.ts';
import { subscribeRealtime, type RealtimeEvent } from '../server/realtime.ts';
import type { AppStoreData } from '../src/types.ts';

function makeStore(): AppStoreData {
  return {
    tenants: [
      {
        id: 't_redesign',
        name: 'Redesign Co',
        slug: 'redesign-co',
        industry: 'SaaS',
        plan: 'Starter Plan',
        aiActionLimit: 5,
        status: 'active',
        timezone: 'UTC',
        currency: 'USD',
        createdAt: new Date().toISOString(),
      },
    ],
    contacts: [
      {
        id: 'ct_1',
        tenantId: 't_redesign',
        name: 'Sara',
        phone: '+201001112233',
        email: 'sara@example.com',
        source: 'WhatsApp',
        tags: [],
        whatsappId: '201001112233@s.whatsapp.net',
        createdAt: new Date().toISOString(),
        lastActivityAt: new Date().toISOString(),
        customFields: {},
      },
    ],
    conversations: [
      {
        id: 'cv_wa_priv',
        tenantId: 't_redesign',
        contactId: 'ct_1',
        externalChatId: '201001112233@s.whatsapp.net',
        type: 'private',
        subject: 'Sara',
        status: 'open',
        platform: 'whatsapp',
        unreadCount: 1,
        lastMessagePreview: 'Hello',
        lastMessageAt: new Date().toISOString(),
        tags: [],
        aiEnabled: true,
        aiPausedByHuman: false,
        aiStatus: 'active',
      },
      {
        id: 'cv_fb',
        tenantId: 't_redesign',
        contactId: 'ct_1',
        externalChatId: 'facebook:page1:psid1',
        type: 'private',
        subject: 'Sara FB',
        status: 'open',
        platform: 'facebook',
        unreadCount: 1,
        lastMessagePreview: 'Hi FB',
        lastMessageAt: new Date().toISOString(),
        tags: [],
        aiEnabled: true,
        aiPausedByHuman: false,
        aiStatus: 'active',
      },
    ],
    messages: [],
    notes: [],
    tasks: [],
    pipelines: [],
    opportunities: [],
    tags: [],
    customFields: [],
    snippets: [],
    workflows: [],
    aiProviders: [],
    aiAgents: [],
    knowledgeDocs: [],
    sessions: [],
    users: [],
    executions: [],
    auditLogs: [],
  };
}

async function startTestServer(store: AppStoreData) {
  const { app } = createCrmApp({
    getStore: () => store,
    saveStore: () => {},
    addAuditLog: (tenantId, userName, action, entityType, entityId) => {
      store.auditLogs.push({
        id: `aud_${Date.now()}_${Math.random()}`,
        tenantId,
        userName,
        action,
        entityType,
        entityId,
        createdAt: new Date().toISOString(),
      });
    },
    sessionSecret: 'test_secret_value_for_ai_agent_redesign_123456',
    bootstrapSecret: 'bootstrap_redesign_secret_0123456789',
    nodeEnv: 'test',
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const setupRes = await fetch(`${baseUrl}/api/v1/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Owner',
      email: 'owner@redesign.test',
      password: 'StrongPassword!123',
      setupSecret: 'bootstrap_redesign_secret_0123456789',
      companyName: 'Redesign Co',
    }),
  });
  const setupJson = (await setupRes.json()) as { token: string; user: { tenantId: string } };
  assert.equal(setupRes.status, 201, `setup failed: ${JSON.stringify(setupJson)}`);
  return {
    baseUrl,
    token: setupJson.token,
    tenantId: setupJson.user?.tenantId || 't_redesign',
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

describe('AI Agent Configuration Redesign', () => {
  it('defaults new agents to empty actions, live_reply, and enforces plan action & 500-word handover limits via API', async () => {
    const store = makeStore();
    const srv = await startTestServer(store);
    try {
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${srv.token}`,
      };

      // 1. Create new agent without specifying allowedActions or groupPolicy
      const createRes = await fetch(`${srv.baseUrl}/api/v1/ai/agents`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Unified Agent' }),
      });
      const createJson = (await createRes.json()) as { agent: { id: string; allowedActions: string[]; groupPolicy: string; handoffRules: string } };
      assert.equal(createRes.status, 201);
      assert.deepEqual(createJson.agent.allowedActions, []);
      assert.equal(createJson.agent.groupPolicy, 'live_reply');
      assert.equal(createJson.agent.handoffRules, '');

      const agentId = createJson.agent.id;

      // 2. Saving a completely blank disabled custom action succeeds
      const blankRes = await fetch(`${srv.baseUrl}/api/v1/ai/v2/agents/${agentId}/runtime-config`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          customActions: [
            {
              id: 'act_blank',
              name: '',
              description: '',
              enabled: false,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
          temperature: 0.9,
          maxOutputTokens: 123,
          timeoutMs: 9999,
        }),
      });
      const blankJson = (await blankRes.json()) as { config: { customActions: unknown[]; temperature?: number; maxOutputTokens?: number; timeoutMs?: number } };
      assert.equal(blankRes.status, 200);
      assert.equal(blankJson.config.customActions.length, 1);
      // Deprecated overrides stripped on PATCH
      assert.equal(blankJson.config.temperature, undefined);
      assert.equal(blankJson.config.maxOutputTokens, undefined);
      assert.equal(blankJson.config.timeoutMs, undefined);

      // 3. Enabling a custom action without name or instructions fails with 400
      const invalidEnableRes = await fetch(`${srv.baseUrl}/api/v1/ai/v2/agents/${agentId}/runtime-config`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          customActions: [
            {
              id: 'act_bad',
              name: '',
              description: '',
              enabled: true,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        }),
      });
      assert.equal(invalidEnableRes.status, 400);

      // 4. Exceeding Starter plan limit (5 actions) returns 400
      const sixActions = Array.from({ length: 6 }, (_, i) => ({
        id: `act_${i}`,
        name: `Action ${i}`,
        description: '',
        instructions: 'Run step',
        enabled: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }));
      const overLimitRes = await fetch(`${srv.baseUrl}/api/v1/ai/v2/agents/${agentId}/runtime-config`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ customActions: sixActions }),
      });
      assert.equal(overLimitRes.status, 400);

      // 5. Handover rules exceeding 500 words return 400
      const longRule = Array.from({ length: 501 }, () => 'word').join(' ');
      const overHandoverRes = await fetch(`${srv.baseUrl}/api/v1/ai/v2/agents/${agentId}/runtime-config`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ handoffRulesList: [longRule] }),
      });
      assert.equal(overHandoverRes.status, 400);

      // 6. Valid handover rules sync to legacy agent.handoffRules
      const validHandoverRes = await fetch(`${srv.baseUrl}/api/v1/ai/v2/agents/${agentId}/runtime-config`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ handoffRulesList: ['Escalate refunds', 'Escalate legal complaints'] }),
      });
      const validHandoverJson = (await validHandoverRes.json()) as {
        config: { handoffRulesList: string[] };
        agent: { handoffRules: string };
      };
      assert.equal(validHandoverRes.status, 200);
      assert.deepEqual(validHandoverJson.config.handoffRulesList, [
        'Escalate refunds',
        'Escalate legal complaints',
      ]);
      assert.equal(validHandoverJson.agent.handoffRules, 'Escalate refunds\nEscalate legal complaints');
    } finally {
      await srv.close();
    }
  });

  it('skips AI replies when a platform channel is disabled and omits temperature/maxOutputTokens overrides', async () => {
    const store = makeStore();
    store.aiAgents.push({
      id: 'ag_ch',
      tenantId: 't_redesign',
      name: 'Channel Agent',
      description: '',
      provider: 'OpenAI',
      model: 'gpt-4o-mini',
      systemPrompt: 'Be helpful.',
      responseLanguage: 'English',
      confidenceThreshold: 0.7,
      handoffRules: '',
      groupPolicy: 'live_reply',
      allowedActions: [],
      operatingSchedule: '24/7',
      status: 'active',
      totalRuns: 0,
      resolutionRate: 0,
      handoffs: 0,
    });
    setAgentRuntimeConfig('t_redesign', 'ag_ch', {
      enabledChannels: ['whatsapp_private'],
      autoReplyEnabled: true,
      customActions: [],
    });

    assert.equal(resolveConversationChannel(store.conversations[1]), 'facebook_messenger');
    assert.equal(isAgentEligibleForChannel('t_redesign', store.aiAgents[0], 'facebook_messenger'), false);
    assert.equal(isAgentEligibleForChannel('t_redesign', store.aiAgents[0], 'whatsapp_private'), true);

    let aiCalled = false;
    const skippedRes = await runConversationAIPipeline({
      store,
      tenantId: 't_redesign',
      agent: store.aiAgents[0],
      conversation: store.conversations[1],
      userMessageOverride: 'Hello from Facebook',
      dispatchReply: true,
      saveStore: () => {},
      auditLogger: () => {},
      completionOverride: async () => {
        aiCalled = true;
        return { text: 'Should not run', toolCalls: [], latencyMs: 10, model: 'gpt-4o-mini' };
      },
    });
    assert.equal(skippedRes.skipped, true);
    assert.equal(aiCalled, false);

    // On enabled channel, temperature and maxOutputTokens must be undefined (use model defaults)
    let capturedTemp: number | undefined = -1;
    let capturedMaxTokens: number | undefined = -1;
    await runConversationAIPipeline({
      store,
      tenantId: 't_redesign',
      agent: store.aiAgents[0],
      conversation: store.conversations[0],
      userMessageOverride: 'Hello',
      dispatchReply: false,
      saveStore: () => {},
      auditLogger: () => {},
      completionOverride: async (_creds, req) => {
        capturedTemp = req.temperature;
        capturedMaxTokens = req.maxOutputTokens;
        return { text: 'Hi there!', toolCalls: [], latencyMs: 10, model: req.model };
      },
    });
    assert.equal(capturedTemp, undefined);
    assert.equal(capturedMaxTokens, undefined);
  });

  it('executes full human handover workflow: stops AI, tags idempotently, preserves reason, emits notification, and allows resume', async () => {
    const store = makeStore();
    store.aiAgents.push({
      id: 'ag_ho',
      tenantId: 't_redesign',
      name: 'Handover Agent',
      description: '',
      provider: 'OpenAI',
      model: 'gpt-4o-mini',
      systemPrompt: 'Support bot',
      responseLanguage: 'English',
      confidenceThreshold: 0.7,
      handoffRules: 'Transfer refund requests',
      groupPolicy: 'live_reply',
      allowedActions: [],
      operatingSchedule: '24/7',
      status: 'active',
      totalRuns: 0,
      resolutionRate: 0,
      handoffs: 0,
    });
    setAgentRuntimeConfig('t_redesign', 'ag_ho', {
      enabledChannels: ['whatsapp_private'],
      autoReplyEnabled: true,
      handoffRulesList: ['Transfer refund requests'],
      enabledActionIds: ['conversation.transfer_human'],
    });
    const cfg = getAgentRuntimeConfig('t_redesign', 'ag_ho');
    assert.deepEqual(cfg.handoffRulesList, ['Transfer refund requests']);

    const emitted: RealtimeEvent[] = [];
    const unsubscribe = subscribeRealtime('t_redesign', (ev) => {
      emitted.push(ev);
    });
    try {
      const conv = store.conversations[0];
      const contact = store.contacts[0];
      const res = await executeAIAction(
        'conversation.transfer_human',
        { reason: 'Customer requested a refund' },
        {
          store,
          tenantId: 't_redesign',
          agent: store.aiAgents[0],
          conversation: conv,
          contact,
          saveStore: () => {},
          auditLogger: () => {},
        }
      );
      assert.equal(res.status, 'succeeded', `expected handover succeeded, got ${res.status}: ${res.error}`);
      assert.equal(conv.aiStatus, 'human_handover');
      assert.equal(conv.lastHandoverReason, 'Customer requested a refund');
      assert.ok(conv.lastHandoverAt);
      assert.ok(conv.tags?.includes('human_handover'));
      assert.ok(contact.tags.includes('human_handover'));
      assert.ok(store.notes.some((n) => n.content.includes('Customer requested a refund')));
      assert.ok(emitted.some((e) => e.type === 'notification.handover'));
      assert.ok(emitted.some((e) => e.type === 'conversation.updated'));

      // Re-running handover keeps tag idempotent (no duplicate)
      await executeAIAction(
        'conversation.transfer_human',
        { reason: 'Customer requested a refund' },
        {
          store,
          tenantId: 't_redesign',
          agent: store.aiAgents[0],
          conversation: conv,
          contact,
          saveStore: () => {},
          auditLogger: () => {},
        }
      );
      assert.equal(conv.tags?.filter((t) => t === 'human_handover').length, 1);
      assert.equal(contact.tags.filter((t) => t === 'human_handover').length, 1);

      // Authorized staff can resume AI replies
      setConversationAIStatus(conv, 'active');
      assert.equal(conv.aiStatus, 'active');
    } finally {
      unsubscribe();
    }
  });
});
