import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AIAgent, AppStoreData, Conversation, Message } from '../src/types.ts';
import { createSeedData } from '../server/seed.ts';
import { createCrmApp } from '../server/createApp.ts';
import {
  buildAIHealthResponse,
  enqueueAIAutoReplyJob,
  flushAIAutoReplyQueue,
  hydrateAIAutoReplyQueue,
  processDueAIAutoReplyJobs,
  resetAIAutoReplyQueueForTests,
  setAIAutoReplyQueueStorageAdapterForTests,
  type PersistedAIAutoReplyQueueState,
} from '../server/ai/aiPersistenceQueue.ts';
import {
  createAIProviderRecord,
  resetAIStoreForTests,
  setAgentRuntimeConfig,
} from '../server/ai/aiStore.ts';
import {
  resetAIConversationGuardsForTests,
  selectActiveAgent,
} from '../server/ai/conversationEngine.ts';
import { resolveConversationAIStatus } from '../server/outgoingDispatcher.ts';

function makeInMemoryPersistedAdapter() {
  let saved: PersistedAIAutoReplyQueueState | null = null;
  let saveCount = 0;
  return {
    adapter: {
      load: async () => (saved ? structuredClone(saved) : null),
      save: async (snapshot: PersistedAIAutoReplyQueueState) => {
        saved = structuredClone(snapshot);
        saveCount += 1;
      },
    },
    getSaved: () => (saved ? structuredClone(saved) : null),
    getSaveCount: () => saveCount,
    seedSaved: (next: PersistedAIAutoReplyQueueState | null) => {
      saved = next ? structuredClone(next) : null;
    },
  };
}

function makeConversation(tenantId: string, id: string, overrides?: Partial<Conversation>): Conversation {
  const now = new Date().toISOString();
  return {
    id,
    tenantId,
    contactId: `c_${id}`,
    type: 'private',
    subject: 'Test Customer',
    externalChatId: `1555000${id.slice(-4)}@s.whatsapp.net`,
    unreadCount: 1,
    status: 'open',
    aiEnabled: true,
    aiStatus: 'active',
    aiPausedByHuman: false,
    inboundSequence: 1,
    tags: [],
    lastMessagePreview: 'Hello',
    lastMessageAt: now,
    ...overrides,
  };
}

function makeMessage(tenantId: string, conversationId: string, id: string, content = 'Hi, price?'): Message {
  return {
    id,
    tenantId,
    conversationId,
    senderType: 'contact',
    senderName: 'Test Customer',
    content,
    messageType: 'text',
    status: 'delivered',
    externalMessageId: `ext_${id}`,
    createdAt: new Date().toISOString(),
  };
}

function setupTwoTenantStore(): { store: AppStoreData; t1: string; t2: string; a1: AIAgent; a2: AIAgent } {
  const store = createSeedData();
  const t1 = store.tenants[0].id;
  let t2 = store.tenants[1]?.id;
  if (!t2) {
    t2 = 'tenant_two';
    store.tenants.push({ ...store.tenants[0], id: t2, name: 'Second Business', slug: 'second-biz' });
  }
  const makeAgent = (tenantId: string, id: string, name: string): AIAgent => ({
    id,
    tenantId,
    name,
    description: 'Persistent agent',
    provider: 'OpenAI',
    model: 'gpt-4o-mini',
    systemPrompt: 'Be helpful.',
    responseLanguage: 'Auto (Match Customer)',
    confidenceThreshold: 0.75,
    handoffRules: 'Escalate complaints.',
    groupPolicy: 'mention_only',
    allowedActions: [],
    operatingSchedule: '24/7',
    status: 'active',
    totalRuns: 0,
    resolutionRate: 0,
    handoffs: 0,
  });

  const a1 = makeAgent(t1, 'ag_t1', 'Tenant 1 Agent');
  const a2 = makeAgent(t2, 'ag_t2', 'Tenant 2 Agent');
  store.aiAgents = [a1, a2];
  store.conversations = [makeConversation(t1, 'conv_t1'), makeConversation(t2, 'conv_t2')];
  store.sessions = [
    {
      id: 'sess_t1',
      tenantId: t1,
      displayName: 'T1 Phone',
      phoneNumber: '+15551110001',
      library: 'Baileys',
      workerId: 'test_worker',
      credentialsEncrypted: true,
      credentialEncryptionStatus: 'encrypted',
      status: 'Connected',
      messagesToday: 0,
      reconnectAttempts: 0,
      lastSeenAt: new Date().toISOString(),
    },
    {
      id: 'sess_t2',
      tenantId: t2,
      displayName: 'T2 Phone',
      phoneNumber: '+15552220002',
      library: 'Baileys',
      workerId: 'test_worker',
      credentialsEncrypted: true,
      credentialEncryptionStatus: 'encrypted',
      status: 'Connected',
      messagesToday: 0,
      reconnectAttempts: 0,
      lastSeenAt: new Date().toISOString(),
    },
  ];
  setAgentRuntimeConfig(t1, a1.id, { enabledChannels: ['whatsapp_private', 'whatsapp_group'], autoReplyEnabled: true });
  setAgentRuntimeConfig(t2, a2.id, { enabledChannels: ['whatsapp_private', 'whatsapp_group'], autoReplyEnabled: true });
  return { store, t1, t2, a1, a2 };
}

describe('AI Persistence & Background Execution Lifecycle', () => {
  let backing: ReturnType<typeof makeInMemoryPersistedAdapter>;
  let savedEnv: Record<string, string | undefined> = {};
  const ENV_KEYS = ['SQL_HOST', 'SQL_USER', 'SQL_PASSWORD', 'SQL_DB_NAME', 'SQL_INSTANCE_CONNECTION_NAME', 'DATABASE_URL'];

  beforeEach(() => {
    savedEnv = {};
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    resetAIAutoReplyQueueForTests();
    resetAIStoreForTests();
    resetAIConversationGuardsForTests();
    backing = makeInMemoryPersistedAdapter();
    setAIAutoReplyQueueStorageAdapterForTests(backing.adapter);
  });

  afterEach(() => {
    setAIAutoReplyQueueStorageAdapterForTests(null);
    resetAIAutoReplyQueueForTests();
    resetAIStoreForTests();
    resetAIConversationGuardsForTests();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it('1. Active AI continues processing when no frontend client/session is attached', async () => {
    const { store, t1, a1 } = setupTwoTenantStore();
    await hydrateAIAutoReplyQueue();
    const conv = store.conversations[0];
    const msg = makeMessage(t1, conv.id, 'm_no_ui', 'Are you open?');
    const sent: string[] = [];

    const enq = enqueueAIAutoReplyJob({
      tenantId: t1,
      sessionId: 'sess_t1',
      agent: a1,
      conversation: conv,
      channel: 'whatsapp_private',
      message: msg,
    });
    assert.equal(enq.enqueued, true);

    const summary = await processDueAIAutoReplyJobs({
      store,
      isTenantConnected: () => true,
      executeJob: async ({ job }) => {
        sent.push(job.externalMessageId);
        return { outgoingMessageId: `out_${job.id}` };
      },
    });
    assert.equal(summary.completed, 1);
    assert.deepEqual(sent, ['ext_m_no_ui']);
  });

  it('2. Logging out via POST /api/v1/auth/logout never deactivates AI or blocks processing', async () => {
    const { store, t1, a1 } = setupTwoTenantStore();
    await hydrateAIAutoReplyQueue();
    const created = createCrmApp({
      getStore: () => store,
      saveStore: () => {},
      addAuditLog: () => ({}),
      sessionSecret: 'test-session-secret-0123456789abcdef',
      bootstrapSecret: 'test-bootstrap-secret-0123456789abcdef',
      nodeEnv: 'test',
    });
    const server = http.createServer(created.app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const setupRes = await fetch(`${base}/api/v1/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupSecret: 'test-bootstrap-secret-0123456789abcdef',
          companyName: 'AI Persist Co',
          name: 'Test Owner',
          email: 'owner@ai-persistence.test',
          password: 'StrongPassword123!',
        }),
      });
      assert.equal(setupRes.status, 201);
      const setupJson = (await setupRes.json()) as { token: string };
      const authHeaders = { Authorization: `Bearer ${setupJson.token}` };

      // Health endpoint responds with structured operational status while authenticated
      const healthRes = await fetch(`${base}/api/v1/ai/v2/health`, { headers: authHeaders });
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { workerHealth: { instanceId: string } };
      assert.ok(healthJson.workerHealth.instanceId);

      // Explicitly log out
      const logoutRes = await fetch(`${base}/api/v1/auth/logout`, {
        method: 'POST',
        headers: authHeaders,
      });
      assert.equal(logoutRes.status, 200);

      // Verify session is truly revoked
      const postLogoutHealth = await fetch(`${base}/api/v1/ai/v2/health`, { headers: authHeaders });
      assert.equal(postLogoutHealth.status, 401);

      // Agent must remain active after logout
      assert.equal(store.aiAgents.find((a) => a.id === a1.id)?.status, 'active');

      const conv = store.conversations[0];
      const enq = enqueueAIAutoReplyJob({
        tenantId: t1,
        agent: a1,
        conversation: conv,
        channel: 'whatsapp_private',
        message: makeMessage(t1, conv.id, 'm_after_logout'),
      });
      assert.equal(enq.enqueued, true);

      let executed = 0;
      const summary = await processDueAIAutoReplyJobs({
        store,
        isTenantConnected: () => true,
        executeJob: async () => {
          executed += 1;
          return { outgoingMessageId: 'out_after_logout' };
        },
      });
      assert.equal(summary.completed, 1);
      assert.equal(executed, 1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('3. Restart recovery hydrates persisted active AI jobs and resumes execution automatically', async () => {
    const { store, t1, a1 } = setupTwoTenantStore();
    await hydrateAIAutoReplyQueue();
    const conv = store.conversations[0];

    enqueueAIAutoReplyJob({
      tenantId: t1,
      agent: a1,
      conversation: conv,
      channel: 'whatsapp_private',
      message: makeMessage(t1, conv.id, 'm_before_restart'),
    });
    await flushAIAutoReplyQueue();
    assert.ok(backing.getSaved()?.jobs.length === 1);

    // Simulate full backend restart (wipe all in-memory state)
    resetAIAutoReplyQueueForTests();
    const rehydrated = await hydrateAIAutoReplyQueue();
    assert.equal(rehydrated.recovered, 0);

    const processed: string[] = [];
    const summary = await processDueAIAutoReplyJobs({
      store,
      isTenantConnected: () => true,
      executeJob: async ({ job }) => {
        processed.push(job.externalMessageId);
        return { outgoingMessageId: 'out_after_restart' };
      },
    });
    assert.equal(summary.completed, 1);
    assert.deepEqual(processed, ['ext_m_before_restart']);
  });

  it('4. Incoming event with zero active auth sessions still enqueues and executes durably', async () => {
    const { store, t1, a1 } = setupTwoTenantStore();
    store.authSessions = [];
    await hydrateAIAutoReplyQueue();
    const conv = store.conversations[0];
    const picked = selectActiveAgent(store, t1, 'whatsapp_private');
    assert.equal(picked?.id, a1.id);

    const enq = enqueueAIAutoReplyJob({
      tenantId: t1,
      agent: picked!,
      conversation: conv,
      channel: 'whatsapp_private',
      message: makeMessage(t1, conv.id, 'm_no_auth'),
    });
    assert.equal(enq.enqueued, true);

    const summary = await processDueAIAutoReplyJobs({
      store,
      isTenantConnected: () => true,
      executeJob: async () => ({ outgoingMessageId: 'out_no_auth' }),
    });
    assert.equal(summary.completed, 1);
  });

  it('5. Explicitly disabling AI stops both new enqueues and previously queued jobs', async () => {
    const { store, t1, a1 } = setupTwoTenantStore();
    await hydrateAIAutoReplyQueue();
    const conv = store.conversations[0];

    enqueueAIAutoReplyJob({
      tenantId: t1,
      agent: a1,
      conversation: conv,
      channel: 'whatsapp_private',
      message: makeMessage(t1, conv.id, 'm_queued_then_disabled'),
    });

    // User explicitly disables the AI agent
    a1.status = 'disabled';
    assert.equal(resolveConversationAIStatus(conv, a1), 'disabled');
    assert.equal(selectActiveAgent(store, t1, 'whatsapp_private'), undefined);

    const enqAfter = enqueueAIAutoReplyJob({
      tenantId: t1,
      agent: a1,
      conversation: conv,
      channel: 'whatsapp_private',
      message: makeMessage(t1, conv.id, 'm_after_disable'),
    });
    assert.equal(enqAfter.enqueued, false);
    assert.equal(enqAfter.reason, 'agent_disabled');

    let executed = 0;
    const summary = await processDueAIAutoReplyJobs({
      store,
      isTenantConnected: () => true,
      executeJob: async () => {
        executed += 1;
        return { outgoingMessageId: 'should_not_send' };
      },
    });
    assert.equal(executed, 0);
    assert.equal(summary.skipped, 1);
  });

  it('6. Paused AI does not enqueue or process events', async () => {
    const { store, t1, a1 } = setupTwoTenantStore();
    a1.status = 'paused';
    await hydrateAIAutoReplyQueue();
    const conv = store.conversations[0];

    assert.equal(resolveConversationAIStatus(conv, a1), 'paused');
    assert.equal(selectActiveAgent(store, t1, 'whatsapp_private'), undefined);

    const enq = enqueueAIAutoReplyJob({
      tenantId: t1,
      agent: a1,
      conversation: conv,
      channel: 'whatsapp_private',
      message: makeMessage(t1, conv.id, 'm_paused'),
    });
    assert.equal(enq.enqueued, false);
    assert.equal(enq.reason, 'agent_paused');
  });

  it('7. Multiple tenants remain strictly isolated when one tenant disables or queues AI', async () => {
    const { store, t1, t2, a1, a2 } = setupTwoTenantStore();
    await hydrateAIAutoReplyQueue();
    const conv1 = store.conversations.find((c) => c.tenantId === t1)!;
    const conv2 = store.conversations.find((c) => c.tenantId === t2)!;

    enqueueAIAutoReplyJob({
      tenantId: t1,
      agent: a1,
      conversation: conv1,
      channel: 'whatsapp_private',
      message: makeMessage(t1, conv1.id, 'm_t1'),
    });
    enqueueAIAutoReplyJob({
      tenantId: t2,
      agent: a2,
      conversation: conv2,
      channel: 'whatsapp_private',
      message: makeMessage(t2, conv2.id, 'm_t2'),
    });

    // Disable only Tenant 1
    a1.status = 'disabled';
    const executedTenants: string[] = [];
    const summary = await processDueAIAutoReplyJobs({
      store,
      isTenantConnected: () => true,
      executeJob: async ({ job }) => {
        executedTenants.push(job.tenantId);
        return { outgoingMessageId: `out_${job.id}` };
      },
    });
    assert.equal(summary.skipped, 1);
    assert.equal(summary.completed, 1);
    assert.deepEqual(executedTenants, [t2]);
  });

  it('8. Interrupted processing jobs recover safely without duplicate replies via persistent idempotency', async () => {
    const { store, t1, a1 } = setupTwoTenantStore();
    await hydrateAIAutoReplyQueue();
    const conv = store.conversations[0];
    const msgA = makeMessage(t1, conv.id, 'm_interrupted');
    const msgB = makeMessage(t1, conv.id, 'm_already_done');

    const enqA = enqueueAIAutoReplyJob({
      tenantId: t1,
      agent: a1,
      conversation: conv,
      channel: 'whatsapp_private',
      message: msgA,
      idempotencyKey: 'wa_ai:t1:interrupted',
    });
    const enqB = enqueueAIAutoReplyJob({
      tenantId: t1,
      agent: a1,
      conversation: conv,
      channel: 'whatsapp_private',
      message: msgB,
      idempotencyKey: 'wa_ai:t1:already_done',
    });
    await flushAIAutoReplyQueue();

    // Simulate crash mid-flight: both were 'processing', but msgB already committed idempotency 'completed'
    const crashed = backing.getSaved()!;
    for (const j of crashed.jobs) {
      j.status = 'processing';
      j.leaseOwner = 'dead_instance';
      j.leaseExpiresAt = new Date(Date.now() - 1000).toISOString();
    }
    crashed.idempotency[enqB.job!.idempotencyKey] = {
      status: 'completed',
      jobId: enqB.job!.id,
      at: new Date().toISOString(),
    };
    backing.seedSaved(crashed);

    resetAIAutoReplyQueueForTests();
    const rec = await hydrateAIAutoReplyQueue();
    assert.equal(rec.recovered, 1);

    const ran: string[] = [];
    const summary = await processDueAIAutoReplyJobs({
      store,
      isTenantConnected: () => true,
      executeJob: async ({ job }) => {
        ran.push(job.externalMessageId);
        return { outgoingMessageId: `out_${job.id}` };
      },
    });
    assert.equal(summary.completed, 1);
    assert.deepEqual(ran, [msgA.externalMessageId]);

    // Re-enqueuing the same event after restart must be rejected by persistent idempotency
    const dup = enqueueAIAutoReplyJob({
      tenantId: t1,
      agent: a1,
      conversation: conv,
      channel: 'whatsapp_private',
      message: msgB,
      idempotencyKey: 'wa_ai:t1:already_done',
    });
    assert.equal(dup.enqueued, false);
    assert.equal(dup.reason, 'duplicate_event');
    assert.equal(enqA.job?.externalMessageId, 'ext_m_interrupted');
  });

  it('9. Graceful shutdown flush preserves pending work and honest health detects broken provider/disconnected WA', async () => {
    const { store, t1, a1 } = setupTwoTenantStore();
    await hydrateAIAutoReplyQueue();
    const conv = store.conversations[0];

    // No provider configured yet -> health MUST honestly report 'error', NOT 'active'
    const healthMissingProvider = buildAIHealthResponse({
      store,
      tenantId: t1,
      whatsappConnected: true,
      whatsappSessionStatus: 'Connected',
    });
    assert.equal(healthMissingProvider.agents[0].effectiveStatus, 'error');
    assert.ok(healthMissingProvider.agents[0].issues.length > 0);

    // Add valid enabled provider with key -> active when WA connected
    const prov = createAIProviderRecord(t1, {
      name: 'Test OpenAI',
      adapterType: 'openai_compatible',
      providerLabel: 'OpenAI',
      apiKey: 'sk-test-1234567890abcdef',
      status: 'connected',
      isDefault: true,
      defaultModel: 'gpt-4o-mini',
    });
    setAgentRuntimeConfig(t1, a1.id, {
      providerId: prov.id,
      model: 'gpt-4o-mini',
      enabledChannels: ['whatsapp_private'],
      autoReplyEnabled: true,
    });

    const healthOk = buildAIHealthResponse({
      store,
      tenantId: t1,
      whatsappConnected: true,
      whatsappSessionStatus: 'Connected',
    });
    assert.equal(healthOk.agents[0].effectiveStatus, 'active');

    // Enqueue and simulate graceful shutdown flush before Cloud Run kills instance
    enqueueAIAutoReplyJob({
      tenantId: t1,
      agent: a1,
      conversation: conv,
      channel: 'whatsapp_private',
      message: makeMessage(t1, conv.id, 'm_shutdown'),
    });
    await flushAIAutoReplyQueue();
    const persisted = backing.getSaved();
    assert.equal(persisted?.jobs.filter((j) => j.status === 'pending').length, 1);

    // On next instance boot, if WA is disconnected, job is deferred (not lost!)
    resetAIAutoReplyQueueForTests();
    await hydrateAIAutoReplyQueue();
    const deferredSummary = await processDueAIAutoReplyJobs({
      store,
      isTenantConnected: () => false,
      executeJob: async () => ({ outgoingMessageId: 'should_wait' }),
    });
    assert.equal(deferredSummary.deferred, 1);
    assert.equal(deferredSummary.failed, 0);

    // Health honestly shows error when WA is disconnected
    const healthDisconnected = buildAIHealthResponse({
      store,
      tenantId: t1,
      whatsappConnected: false,
      whatsappSessionStatus: 'Disconnected',
    });
    assert.equal(healthDisconnected.agents[0].effectiveStatus, 'error');
  });
});
