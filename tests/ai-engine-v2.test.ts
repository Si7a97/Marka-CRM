import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  createAIProviderRecord,
  listTenantProviders,
  resolveProviderCredentials,
  setAgentRuntimeConfig,
  setTenantActionOverride,
  listAIExecutionLogs,
  listAIActionExecutions,
  backupAndMigrateLegacyAgentActions,
  getLegacyBackup,
  resetAIStoreForTests,
} from '../server/ai/aiStore.ts';
import {
  discoverModelsFromProvider,
  executeChatCompletion,
  testProviderConnection,
  validateSafeProviderUrl,
  verifyAndDiscoverModels,
} from '../server/ai/providerAdapters.ts';
import { assignCostTiers } from '../src/lib/aiModelPricing.ts';
import { isCasualMessage, retrieveKnowledgeContext } from '../server/ai/kbRetriever.ts';
import {
  executeAIAction,
  listRegisteredAIActions,
  resetActionRegistryGuardsForTests,
} from '../server/ai/actionRegistry.ts';
import {
  runConversationAIPipeline,
  resetAIConversationGuardsForTests,
} from '../server/ai/conversationEngine.ts';
import type { AIAgent, AppStoreData, Contact, Conversation, KnowledgeDocument, Message } from '../src/types.ts';

function makeBaseStore(): AppStoreData {
  const now = new Date().toISOString();
  return {
    tenants: [
      {
        id: 't1',
        name: 'AutoRebh Shop',
        slug: 'autorebh-shop',
        plan: 'Growth',
        status: 'active',
        createdAt: now,
      } as any,
      {
        id: 't2',
        name: 'Other Tenant',
        slug: 'other-tenant',
        plan: 'Starter',
        status: 'active',
        createdAt: now,
      } as any,
    ],
    accountAdmins: [],
    users: [],
    sessions: [],
    whatsappSessions: [],
    tags: [],
    customFields: [],
    contacts: [
      {
        id: 'c1',
        tenantId: 't1',
        name: 'أحمد محمود',
        phone: '+201001112223',
        email: 'ahmed@example.com',
        tags: ['vip'],
        source: 'WhatsApp',
        whatsappId: '201001112223@s.whatsapp.net',
        customFields: {},
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      } as unknown as Contact,
      {
        id: 'c_other',
        tenantId: 't2',
        name: 'Secret Other Contact',
        phone: '+201009998887',
        tags: [],
        source: 'WhatsApp',
        whatsappId: '201009998887@s.whatsapp.net',
        customFields: {},
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      } as unknown as Contact,
    ],
    conversations: [
      {
        id: 'conv1',
        tenantId: 't1',
        contactId: 'c1',
        type: 'private',
        subject: 'أحمد محمود',
        status: 'open',
        aiEnabled: true,
        aiStatus: 'active',
        unreadCount: 1,
        inboundSequence: 1,
        lastInboundMessageId: 'm_in_1',
        lastMessageAt: now,
      } as unknown as Conversation,
    ],
    messages: [
      {
        id: 'm_in_1',
        tenantId: 't1',
        conversationId: 'conv1',
        externalMessageId: 'ext_m_in_1',
        messageType: 'text',
        senderType: 'contact',
        senderName: 'أحمد محمود',
        content: 'كم سعر باقة Growth؟',
        direction: 'inbound',
        status: 'received',
        createdAt: now,
      } as unknown as Message,
    ],
    notes: [],
    snippets: [],
    pipelines: [
      {
        id: 'pipe1',
        tenantId: 't1',
        name: 'Sales',
        stages: [
          { id: 's1', name: 'New Lead', order: 0 },
          { id: 's2', name: 'Qualified', order: 1 },
        ],
      } as any,
    ],
    opportunities: [],
    tasks: [],
    workflows: [],
    executions: [],
    aiProviders: [],
    aiAgents: [
      {
        id: 'ag1',
        tenantId: 't1',
        name: 'Sales Assistant',
        status: 'active',
        provider: 'OpenAI',
        model: 'gpt-4o-mini',
        systemPrompt: 'أنت مساعد مبيعات ودود ومباشر.',
        handoffRules: 'حوّل للموظف إذا طلب العميل التحدث مع شخص حقيقي أو كان غاضباً.',
        responseLanguage: 'Auto (Match Customer)',
        confidenceThreshold: 0.75,
        groupPolicy: 'disabled',
        allowedActions: ['Send Reply', 'Qualify Lead'],
        description: 'Sales assistant',
        operatingSchedule: '24/7',
        totalRuns: 0,
        handoffs: 0,
        resolutionRate: 0,
      } as unknown as AIAgent,
    ],
    knowledgeDocs: [
      {
        id: 'kb1',
        tenantId: 't1',
        name: 'Pricing Plans',
        sourceType: 'FAQ',
        content: 'باقة Growth سعرها 49 دولار شهرياً وتشمل 5 مستخدمين وربط واتساب كامل وقاعدة معرفة.',
        chunksCount: 1,
        processingStatus: 'ready',
        updatedAt: now,
      } as unknown as KnowledgeDocument,
      {
        id: 'kb2',
        tenantId: 't1',
        name: 'Refund Policy',
        sourceType: 'Document',
        content: 'سياسة الاسترجاع: يمكنك استرجاع المبلغ خلال 14 يوماً من الاشتراك الأول دون أسئلة.',
        chunksCount: 1,
        processingStatus: 'ready',
        updatedAt: now,
      } as unknown as KnowledgeDocument,
      {
        id: 'kb_other',
        tenantId: 't2',
        name: 'Other Tenant Pricing',
        sourceType: 'FAQ',
        content: 'Secret price 9999 USD for tenant t2 only.',
        chunksCount: 1,
        processingStatus: 'ready',
        updatedAt: now,
      } as unknown as KnowledgeDocument,
    ],
    auditLogs: [],
    outgoingQueue: [],
    meta: {},
  } as unknown as AppStoreData;
}

describe('AI Engine v2 — Providers & Model Discovery', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetAIStoreForTests();
    resetActionRegistryGuardsForTests();
    resetAIConversationGuardsForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('encrypts API key at rest and never exposes raw key in public responses', () => {
    const rawKey = 'sk-live-super-secret-1234567890abcdef';
    const created = createAIProviderRecord('t1', {
      name: 'OpenAI Prod',
      adapterType: 'openai_compatible',
      apiKey: rawKey,
      isDefault: true,
    });

    assert.equal(created.hasApiKey, true);
    assert.ok(!created.maskedApiKey.includes(rawKey));
    assert.ok(!JSON.stringify(created).includes(rawKey));
    assert.ok(!JSON.stringify(listTenantProviders('t1')).includes(rawKey));

    // Tenant isolation
    assert.equal(listTenantProviders('t2').length, 0);

    // Server-side decryption works only for owning tenant
    const resolved = resolveProviderCredentials('t1', created.id);
    assert.equal(resolved?.credentials.apiKey, rawKey);
    assert.equal(resolveProviderCredentials('t2', created.id), null);
  });

  it('blocks SSRF metadata URLs in custom provider base URL', () => {
    assert.throws(() => validateSafeProviderUrl('http://169.254.169.254/latest/meta-data/'));
    assert.throws(() => validateSafeProviderUrl('http://metadata.google.internal/computeMetadata/v1/'));
    assert.throws(() => validateSafeProviderUrl('ftp://example.com/v1'));
    const ok = validateSafeProviderUrl('https://api.openai.com/v1');
    assert.equal(ok.hostname, 'api.openai.com');
  });

  it('discovers real models dynamically from OpenAI-compatible & Gemini APIs with honest capability flags', async () => {
    globalThis.fetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('api.openai.com/v1/models')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'gpt-custom-chat', owned_by: 'openai' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (s.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: 'models/gemini-live-test',
                displayName: 'Gemini Live Test',
                inputTokenLimit: 128000,
                supportedGenerationMethods: ['generateContent'],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const openaiDisc = await discoverModelsFromProvider({
      adapterType: 'openai_compatible',
      apiKey: 'sk-test-1234',
      baseUrl: 'https://api.openai.com',
    });
    assert.equal(openaiDisc.supportsDiscovery, true);
    assert.equal(openaiDisc.models.length, 1);
    assert.equal(openaiDisc.models[0].id, 'gpt-custom-chat');
    // Unexposed capabilities must be honestly marked 'unknown'
    assert.equal(openaiDisc.models[0].capabilities.toolCalling, 'unknown');
    assert.equal(openaiDisc.models[0].capabilities.vision, 'unknown');

    const gemDisc = await discoverModelsFromProvider({
      adapterType: 'google_gemini',
      apiKey: 'gem-test-1234',
    });
    assert.equal(gemDisc.supportsDiscovery, true);
    assert.equal(gemDisc.models[0].id, 'gemini-live-test');
    assert.equal(gemDisc.models[0].capabilities.contextWindow, 128000);
  });

  it('normalizes provider errors: auth_error, model_unavailable, rate_limit', async () => {
    const cases: Array<[number, string]> = [
      [401, 'auth_error'],
      [404, 'model_unavailable'],
      [429, 'rate_limit'],
    ];

    for (const [status, expected] of cases) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: { message: `Simulated ${status}` } }), {
          status,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch;

      await assert.rejects(
        () =>
          executeChatCompletion(
            { adapterType: 'openai_compatible', apiKey: 'sk-test' },
            { model: 'fake-model', messages: [{ role: 'user', content: 'hi' }], timeoutMs: 2000 }
          ),
        (err: any) => err.category === expected
      );
    }
  });
});

describe('AI Engine v2 — KB Retrieval & Legacy Backup', () => {
  beforeEach(() => {
    resetAIStoreForTests();
  });

  it('skips KB retrieval on casual Arabic and English greetings', () => {
    const store = makeBaseStore();
    assert.equal(isCasualMessage('مرحبا'), true);
    assert.equal(isCasualMessage('السلام عليكم'), true);
    assert.equal(isCasualMessage('hello'), true);
    assert.equal(isCasualMessage('كم سعر باقة Growth؟'), false);

    const casual = retrieveKnowledgeContext({
      tenantId: 't1',
      query: 'السلام عليكم',
      docs: store.knowledgeDocs,
    });
    assert.equal(casual.status, 'skipped_casual');
    assert.equal(casual.sources.length, 0);
  });

  it('retrieves ranked tenant-isolated KB sources and filters unrelated docs', () => {
    const store = makeBaseStore();
    const hit = retrieveKnowledgeContext({
      tenantId: 't1',
      query: 'كم سعر باقة Growth وما هي سياسة الاسترجاع؟',
      docs: store.knowledgeDocs,
    });
    assert.equal(hit.status, 'hit');
    assert.ok(hit.sources.includes('Pricing Plans'));
    assert.ok(hit.sources.includes('Refund Policy'));
    assert.ok(!hit.sources.includes('Other Tenant Pricing'));

    const miss = retrieveKnowledgeContext({
      tenantId: 't1',
      query: 'xyzunknownquantumwidget999',
      docs: store.knowledgeDocs,
    });
    assert.equal(miss.status, 'no_match');
    assert.equal(miss.sources.length, 0);
  });

  it('creates safe legacy backup of old agent action labels before migration', () => {
    const store = makeBaseStore();
    backupAndMigrateLegacyAgentActions(store.aiAgents);
    const backup = getLegacyBackup();
    assert.ok(backup);
    assert.equal(backup!.agents.length, 1);
    assert.deepEqual(backup!.agents[0].legacyAllowedActions, ['Send Reply', 'Qualify Lead']);
  });
});

describe('AI Engine v2 — Centralized Action Registry', () => {
  beforeEach(() => {
    resetAIStoreForTests();
    resetActionRegistryGuardsForTests();
  });

  it('executes real CRM actions with strict RBAC, param validation, tenant isolation & idempotency', async () => {
    const store = makeBaseStore();
    const agent = store.aiAgents[0];
    setAgentRuntimeConfig('t1', agent.id, {
      enabledActionIds: [
        'contact.find',
        'contact.add_tag',
        'task.create',
        'opportunity.create',
        'google.calendar.check_availability',
      ],
    });
    const ctx = {
      store,
      tenantId: 't1',
      agent,
      contact: store.contacts[0],
      conversation: store.conversations[0],
      userPermissions: ['*'],
      saveStore: () => {},
      auditLogger: () => {},
    };

    // Real find (cannot see t2 contact)
    const found = await executeAIAction('contact.find', { query: 'Secret' }, ctx);
    assert.equal(found.status, 'succeeded');
    assert.equal((found.result?.contacts as unknown[]).length, 0);

    // Real add_tag
    const tagged = await executeAIAction('contact.add_tag', { contactId: 'c1', tag: 'hot-lead' }, ctx, {
      idempotencyKey: 'tag_once_1',
    });
    assert.equal(tagged.status, 'succeeded');
    assert.ok(store.contacts[0].tags.includes('hot-lead'));

    // Duplicate idempotency prevented
    const dup = await executeAIAction('contact.add_tag', { contactId: 'c1', tag: 'hot-lead' }, ctx, {
      idempotencyKey: 'tag_once_1',
    });
    assert.equal(dup.status, 'duplicate');

    // Forbidden tenant override rejected
    const badOverride = await executeAIAction(
      'contact.add_tag',
      { contactId: 'c1', tag: 'evil', tenantId: 't2' },
      ctx
    );
    assert.equal(badOverride.status, 'rejected');

    // Cross-tenant contact modification rejected
    const crossTenant = await executeAIAction(
      'contact.add_tag',
      { contactId: 'c_other', tag: 'hacked' },
      ctx
    );
    assert.equal(crossTenant.status, 'failed');

    // Unconfigured Google Calendar honestly rejected as unavailable
    const cal = await executeAIAction(
      'google.calendar.check_availability',
      { date: '2026-12-30' },
      ctx
    );
    assert.equal(cal.status, 'rejected');
    const actionsList = listRegisteredAIActions('t1');
    const gcal = actionsList.find((a) => a.id === 'google.calendar.check_availability');
    assert.equal(gcal?.available, false);

    // Real task.create
    const taskRes = await executeAIAction('task.create', { title: 'Follow up with Ahmed' }, ctx);
    assert.equal(taskRes.status, 'succeeded');
    assert.equal(store.tasks.length, 1);

    // Disabled globally check
    setTenantActionOverride('t1', 'task.create', { enabled: false });
    const disabledRes = await executeAIAction('task.create', { title: 'Should fail' }, ctx);
    assert.equal(disabledRes.status, 'rejected');

    // Audit history captured
    assert.ok(listAIActionExecutions('t1').length >= 5);
  });
});

describe('AI Engine v2 — Conversation Runtime Pipeline', () => {
  beforeEach(() => {
    resetAIStoreForTests();
    resetActionRegistryGuardsForTests();
    resetAIConversationGuardsForTests();
  });

  it('dispatches reply via outgoingDispatcher, deduplicates inbound events, respects handover & logs execution', async () => {
    const store = makeBaseStore();
    const provider = createAIProviderRecord('t1', {
      name: 'Primary',
      adapterType: 'openai_compatible',
      apiKey: 'sk-primary-test',
      defaultModel: 'gpt-primary',
      isDefault: true,
    });
    setAgentRuntimeConfig('t1', 'ag1', {
      providerId: provider.id,
      model: 'gpt-primary',
      enabledChannels: ['whatsapp_private', 'crm'],
      autoReplyEnabled: true,
      enabledActionIds: ['contact.add_tag'],
      stopAfterHandover: true,
    });

    const dispatchedPayloads: Array<{ content: string; idempotencyKey?: string }> = [];
    const mockDispatcher: any = {
      enqueueAndWait: async (p: any) => {
        dispatchedPayloads.push({ content: p.content, idempotencyKey: p.idempotencyKey });
        const msgId = `out_${dispatchedPayloads.length}`;
        store.messages.push({
          id: msgId,
          tenantId: p.tenantId,
          conversationId: p.conversationId,
          externalMessageId: `ext_${msgId}`,
          messageType: 'text',
          senderType: 'ai',
          senderName: p.senderName,
          content: p.content,
          direction: 'outbound',
          status: 'sent',
          createdAt: new Date().toISOString(),
        } as unknown as Message);
        return { message: { id: msgId }, cancelled: false };
      },
    };

    const run1 = await runConversationAIPipeline({
      store,
      tenantId: 't1',
      agent: store.aiAgents[0],
      conversation: store.conversations[0],
      dispatchReply: true,
      idempotencyKey: 'wa_ai:m_in_1',
      userPermissions: ['*'],
      saveStore: () => {},
      auditLogger: () => {},
      outgoingDispatcher: mockDispatcher,
      completionOverride: async () => ({
        text: 'سعر باقة Growth هو 49 دولار شهرياً وتشمل 5 مستخدمين وقاعدة معرفة.',
        toolCalls: [],
        model: 'gpt-primary',
        finishReason: 'stop',
        latencyMs: 42,
        tokenUsage: { promptTokens: 120, completionTokens: 25, totalTokens: 145 },
      }),
    });

    assert.equal(run1.log.status, 'completed');
    assert.equal(run1.log.kbRetrievalStatus, 'hit');
    assert.ok(run1.kbSources.includes('Pricing Plans'));
    assert.equal(dispatchedPayloads.length, 1);
    assert.equal(run1.log.tokenUsage?.totalTokens, 145);

    // Duplicate inbound guard
    const runDup = await runConversationAIPipeline({
      store,
      tenantId: 't1',
      agent: store.aiAgents[0],
      conversation: store.conversations[0],
      dispatchReply: true,
      idempotencyKey: 'wa_ai:m_in_1',
      userPermissions: ['*'],
      saveStore: () => {},
      auditLogger: () => {},
      outgoingDispatcher: mockDispatcher,
      completionOverride: async () => {
        throw new Error('Should not be called on duplicate!');
      },
    });
    assert.equal(runDup.skipped, true);
    assert.equal(dispatchedPayloads.length, 1);

    // Respect human_handover state
    store.conversations[0].aiStatus = 'human_handover';
    const runHandover = await runConversationAIPipeline({
      store,
      tenantId: 't1',
      agent: store.aiAgents[0],
      conversation: store.conversations[0],
      dispatchReply: true,
      idempotencyKey: 'wa_ai:m_in_2',
      userPermissions: ['*'],
      saveStore: () => {},
      auditLogger: () => {},
      outgoingDispatcher: mockDispatcher,
    });
    assert.equal(runHandover.skipped, true);
    assert.equal(dispatchedPayloads.length, 1);

    assert.ok(listAIExecutionLogs('t1').length >= 2);
  });

  it('uses explicit fallback ONLY when configured, and fails cleanly when unconfigured', async () => {
    const store = makeBaseStore();
    const p1 = createAIProviderRecord('t1', {
      name: 'Primary',
      adapterType: 'openai_compatible',
      apiKey: 'sk-1',
      defaultModel: 'm1',
      isDefault: true,
    });
    const p2 = createAIProviderRecord('t1', {
      name: 'Backup',
      adapterType: 'openai_compatible',
      apiKey: 'sk-2',
      defaultModel: 'm2',
    });

    // Without fallback configured -> strict controlled failure
    setAgentRuntimeConfig('t1', 'ag1', { providerId: p1.id, model: 'm1' });
    const failRun = await runConversationAIPipeline({
      store,
      tenantId: 't1',
      agent: store.aiAgents[0],
      userMessageOverride: 'مرحبا',
      dispatchReply: false,
      userPermissions: ['*'],
      saveStore: () => {},
      auditLogger: () => {},
      completionOverride: async () => {
        const err: any = new Error('Primary down');
        err.category = 'timeout';
        throw err;
      },
    });
    assert.equal(failRun.log.status, 'failed');
    assert.equal(failRun.log.errorCategory, 'timeout');
    assert.equal(failRun.log.usedFallback, undefined);

    // With explicit fallback configured -> uses fallback and flags usedFallback=true
    setAgentRuntimeConfig('t1', 'ag1', {
      providerId: p1.id,
      model: 'm1',
      fallbackProviderId: p2.id,
      fallbackModel: 'm2',
    });
    const fbRun = await runConversationAIPipeline({
      store,
      tenantId: 't1',
      agent: store.aiAgents[0],
      userMessageOverride: 'مرحبا',
      dispatchReply: false,
      userPermissions: ['*'],
      saveStore: () => {},
      auditLogger: () => {},
      completionOverride: async (creds) => {
        if (creds.apiKey === 'sk-1') {
          const err: any = new Error('Primary down');
          err.category = 'timeout';
          throw err;
        }
        return { text: 'أهلاً بك! كيف أساعدك؟', toolCalls: [], model: 'm2', finishReason: 'stop', latencyMs: 35 };
      },
    });
    assert.equal(fbRun.log.status, 'completed');
    assert.equal(fbRun.log.usedFallback, true);
    assert.equal(fbRun.log.model, 'm2');
  });
});

describe('AI Engine v2 — Working Model Verification & 1-5 Cost Tiers', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('verifies which models actually work on the key, filters non-chat, and scores cost tiers 1..5', async () => {
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const s = String(url);
      if (s.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'gpt-4.1-nano', owned_by: 'openai' },
              { id: 'gpt-4o-mini', owned_by: 'openai' },
              { id: 'gpt-4o', owned_by: 'openai' },
              { id: 'o1', owned_by: 'openai' },
              { id: 'gpt-retired-404', owned_by: 'openai' },
              { id: 'text-embedding-3-small', owned_by: 'openai' },
              { id: 'whisper-1', owned_by: 'openai' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (s.endsWith('/v1/chat/completions')) {
        const body = JSON.parse(String(init?.body || '{}'));
        if (body.model === 'gpt-retired-404') {
          return new Response(JSON.stringify({ error: { message: 'model_not_found' } }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            id: 'cmp_1',
            model: body.model,
            choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const probe = await verifyAndDiscoverModels({
      adapterType: 'openai_compatible',
      apiKey: 'sk-test-valid',
      baseUrl: 'https://api.openai.com/v1',
    });

    assert.equal(probe.ok, true);
    assert.equal(probe.totalDiscovered, 7);
    assert.equal(probe.chatModelsCount, 5);
    assert.equal(probe.workingModelsCount, 4);

    const byId = new Map(probe.models.map((m) => [m.id, m]));
    assert.equal(byId.get('gpt-4.1-nano')?.working, true);
    assert.equal(byId.get('gpt-4.1-nano')?.availabilityStatus, 'working');
    assert.equal(byId.get('gpt-4.1-nano')?.costTier, 1);

    assert.equal(byId.get('o1')?.working, true);
    assert.equal(byId.get('o1')?.costTier, 5);

    assert.ok((byId.get('gpt-4o')?.costTier || 0) > (byId.get('gpt-4.1-nano')?.costTier || 0));
    assert.ok((byId.get('gpt-4o')?.costTier || 0) < (byId.get('o1')?.costTier || 6));

    assert.equal(byId.get('gpt-retired-404')?.working, false);
    assert.equal(byId.get('gpt-retired-404')?.availabilityStatus, 'unavailable');
    assert.equal(byId.get('text-embedding-3-small')?.availabilityStatus, 'non_chat');
    assert.equal(byId.get('whisper-1')?.availabilityStatus, 'non_chat');

    const conn = await testProviderConnection({
      adapterType: 'openai_compatible',
      apiKey: 'sk-test-valid',
    });
    assert.equal(conn.workingModelsCount, 4);
  });

  it('uses provider API pricing (e.g. OpenRouter) when exposed and scores 1..5 cleanly', () => {
    const now = new Date().toISOString();
    const priced = assignCostTiers([
      {
        id: 'vendor/ultra-cheap',
        displayName: 'Ultra Cheap',
        capabilities: { chat: true, streaming: true, toolCalling: 'unknown', vision: 'unknown', structuredOutput: 'unknown' },
        source: 'discovered',
        discoveredAt: now,
        inputCostPer1MUsd: 0.05,
        outputCostPer1MUsd: 0.1,
        estimatedCostPer1MUsd: 0.08,
        pricingSource: 'provider_api',
      },
      {
        id: 'vendor/mid-model',
        displayName: 'Mid Model',
        capabilities: { chat: true, streaming: true, toolCalling: 'unknown', vision: 'unknown', structuredOutput: 'unknown' },
        source: 'discovered',
        discoveredAt: now,
        inputCostPer1MUsd: 1.0,
        outputCostPer1MUsd: 3.0,
        estimatedCostPer1MUsd: 2.2,
        pricingSource: 'provider_api',
      },
      {
        id: 'vendor/top-tier',
        displayName: 'Top Tier',
        capabilities: { chat: true, streaming: true, toolCalling: 'unknown', vision: 'unknown', structuredOutput: 'unknown' },
        source: 'discovered',
        discoveredAt: now,
        inputCostPer1MUsd: 20.0,
        outputCostPer1MUsd: 60.0,
        estimatedCostPer1MUsd: 44.0,
        pricingSource: 'provider_api',
      },
    ]);

    assert.equal(priced[0].costTier, 1);
    assert.equal(priced[1].costTier, 3);
    assert.equal(priced[2].costTier, 5);
  });

  it('auto-infers provider & model defaults and probes large catalogs in a single fast wave', async () => {
    const { inferProviderFromApiKey, getRecommendedModelDefaults } = await import('../src/lib/aiModelPricing.ts');

    const gem = inferProviderFromApiKey('AIzaSyTest12345');
    assert.equal(gem?.adapterType, 'google_gemini');
    assert.equal(gem?.name, 'Google Gemini');

    const ant = inferProviderFromApiKey('sk-ant-api03-test');
    assert.equal(ant?.adapterType, 'anthropic');

    const or = inferProviderFromApiKey('sk-or-v1-test');
    assert.equal(or?.adapterType, 'openai_compatible');
    assert.equal(or?.baseUrl, 'https://openrouter.ai/api/v1');

    const o1Defaults = getRecommendedModelDefaults('o1');
    assert.equal(o1Defaults.timeoutMs, 55_000);
    assert.equal(o1Defaults.maxOutputTokens, 2048);

    const flashDefaults = getRecommendedModelDefaults('gemini-2.5-flash');
    assert.equal(flashDefaults.timeoutMs, 35_000);

    // Simulate a large catalog (> 6 chat models) and ensure at most 5 completion probes run
    let probeCallCount = 0;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const s = String(url);
      if (s.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({
            data: Array.from({ length: 12 }, (_, idx) => ({
              id: `gpt-4o-candidate-${idx}`,
              owned_by: 'openai',
            })),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (s.endsWith('/v1/chat/completions')) {
        probeCallCount += 1;
        const body = JSON.parse(String(init?.body || '{}'));
        return new Response(
          JSON.stringify({
            id: 'cmp_fast',
            model: body.model,
            choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const fastProbe = await verifyAndDiscoverModels({
      adapterType: 'openai_compatible',
      apiKey: 'sk-large-catalog-key',
      baseUrl: 'https://api.openai.com/v1',
    });

    assert.equal(fastProbe.ok, true);
    assert.ok(probeCallCount >= 1 && probeCallCount <= 5, `expected <= 5 probes, got ${probeCallCount}`);
    assert.equal(fastProbe.workingModelsCount, 12);
  });

  it('sanitizes dirty keys, detects AQ. keys, supports Bearer fallback & /models-disabled proxies, and auto-detects custom proxy protocol', async () => {
    const { sanitizeApiKey, inferProviderFromApiKey } = await import('../src/lib/aiModelPricing.ts');

    assert.equal(sanitizeApiKey('  "Bearer \u200Bsk-ant-api03-clean123\uFEFF"\n '), 'sk-ant-api03-clean123');
    assert.equal(sanitizeApiKey("x-api-key: 'sk-proxy-999'"), 'sk-proxy-999');

    const aqGem = inferProviderFromApiKey('  AQ.Ab8RN6L9_testKey123  ');
    assert.equal(aqGem?.adapterType, 'google_gemini');

    // Case 1: Anthropic proxy/token that rejects GET /v1/models (401) and requires Authorization: Bearer on POST /v1/messages
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const s = String(url);
      const headers = (init?.headers || {}) as Record<string, string>;
      if (s === 'https://api.mwapi.dev/v1/models') {
        return new Response(JSON.stringify({ error: { message: 'models endpoint disabled' } }), { status: 404 });
      }
      if (s === 'https://api.mwapi.dev/v1/messages') {
        if (headers.Authorization === 'Bearer sk-ant-proxy-valid') {
          return new Response(
            JSON.stringify({
              content: [{ type: 'text', text: 'ok' }],
              stop_reason: 'end_turn',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ error: { message: 'invalid x-api-key' } }), { status: 401 });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const anthropicProxyRes = await verifyAndDiscoverModels({
      adapterType: 'anthropic',
      apiKey: 'Bearer "sk-ant-proxy-valid"\u200B',
      baseUrl: 'https://api.mwapi.dev', // without /v1 — must normalize to /v1
    });
    assert.equal(anthropicProxyRes.ok, true);
    assert.ok(anthropicProxyRes.workingModelsCount >= 1);

    // Case 2: User entered custom proxy URL with adapterType='anthropic', but proxy speaks OpenAI-compatible wire format
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const s = String(url);
      const headers = (init?.headers || {}) as Record<string, string>;
      if (s === 'https://relay.example.com/v1/models') {
        if (headers.Authorization === 'Bearer sk-ant-relay-openai') {
          return new Response(
            JSON.stringify({
              data: [{ id: 'claude-3-5-sonnet-20241022', owned_by: 'anthropic' }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ error: { message: 'Bearer token required' } }), { status: 401 });
      }
      if (s === 'https://relay.example.com/v1/chat/completions') {
        return new Response(
          JSON.stringify({
            id: 'cmp_relay',
            model: 'claude-3-5-sonnet-20241022',
            choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: { message: 'use /v1/chat/completions' } }), { status: 404 });
    }) as typeof fetch;

    const autoSwitched = await verifyAndDiscoverModels({
      adapterType: 'anthropic',
      apiKey: 'sk-ant-relay-openai',
      baseUrl: 'https://relay.example.com',
    });
    assert.equal(autoSwitched.ok, true);
    assert.equal(autoSwitched.detectedAdapterType, 'openai_compatible');
    assert.equal(autoSwitched.workingModelsCount, 1);
  });

  it('lifts legacy 25s timeout for large prompts/tools and does not double-retry multi-second timeouts', async () => {
    const store = makeBaseStore();
    const provider = createAIProviderRecord('t1', {
      name: 'Timeout Test Provider',
      adapterType: 'openai_compatible',
      apiKey: 'sk-timeout-test',
      defaultModel: 'gpt-4o-mini',
      isDefault: true,
      timeoutMs: 25_000,
    });

    // Simulate legacy agent saved with 25_000ms and a >4500-char prompt
    store.aiAgents[0].systemPrompt = 'تعليمات مفصلة للوكيل. '.repeat(350);
    setAgentRuntimeConfig('t1', 'ag1', {
      providerId: provider.id,
      model: 'gpt-4o-mini',
      timeoutMs: 25_000,
      enabledActionIds: ['opportunity.create', 'task.create', 'ai.search_kb', 'ai.qualify_lead', 'ai.classify_intent', 'opportunity.move_stage'],
    });

    let seenSyncTimeout = 0;
    await runConversationAIPipeline({
      store,
      tenantId: 't1',
      agent: store.aiAgents[0],
      saveStore: () => {},
      auditLogger: () => {},
      userMessageOverride: 'ما هي الباقات والأسعار المتاحة؟',
      dispatchReply: false,
      completionOverride: async (_creds, req) => {
        seenSyncTimeout = req.timeoutMs || 0;
        return { text: 'الأسعار تبدأ من 49 دولار.', toolCalls: [], latencyMs: 50, model: req.model };
      },
    });
    assert.ok(seenSyncTimeout >= 50_000 && seenSyncTimeout <= 52_000, `expected 50000..52000ms sync timeout, got ${seenSyncTimeout}`);

    // Now test dispatchReply: true with an explicit 95_000ms timeout (capped at 90_000ms for WhatsApp)
    setAgentRuntimeConfig('t1', 'ag1', {
      providerId: provider.id,
      model: 'gpt-4o-mini',
      timeoutMs: 95_000,
    });
    let seenAsyncTimeout: number | undefined = 999;
    await runConversationAIPipeline({
      store,
      tenantId: 't1',
      agent: store.aiAgents[0],
      conversation: store.conversations[0],
      saveStore: () => {},
      auditLogger: () => {},
      userMessageOverride: 'ما هي الباقات؟',
      dispatchReply: true,
      completionOverride: async (_creds, req) => {
        seenAsyncTimeout = req.timeoutMs;
        return { text: 'الأسعار تبدأ من 49 دولار.', toolCalls: [], latencyMs: 50, model: req.model };
      },
    });
    assert.equal(seenAsyncTimeout, undefined, 'conversation pipeline must leave timeout open');

    // Ensure executeChatCompletion retries up to 4 times on transient 5xx/network errors without imposing artificial timeouts
    let attempts = 0;
    let sawSignal: AbortSignal | null | undefined;
    globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
      attempts += 1;
      sawSignal = init?.signal;
      return new Response('temporary server error', { status: 503 });
    }) as typeof fetch;

    await assert.rejects(
      () =>
        executeChatCompletion(
          { adapterType: 'openai_compatible', apiKey: 'sk-timeout-test' },
          {
            model: 'gpt-4o-mini',
            messages: [{ role: 'user', content: 'hi' }],
          }
        ),
      (err: any) => err.statusCode === 503
    );
    assert.equal(attempts, 4, 'transient 503 should retry up to 4 attempts');
    assert.equal(sawSignal, undefined, 'fetch must not attach a forced timeout abort signal');
  });

  it('omits temperature, top_p, and top_k across all models and probes so each provider uses its own default', async () => {
    const sentBodies: Array<{ url: string; body: Record<string, unknown> }> = [];

    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      const s = String(url);
      if (init?.body) {
        sentBodies.push({ url: s, body: JSON.parse(String(init.body)) });
      }
      if (s.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'claude-haiku-5-5', owned_by: 'anthropic' },
              { id: 'claude-sonnet-4-20250514', owned_by: 'anthropic' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (s.endsWith('/v1/messages')) {
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: 'ok' }],
            stop_reason: 'end_turn',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (s.endsWith('/v1/chat/completions')) {
        return new Response(
          JSON.stringify({
            id: 'cmp_haiku',
            model: 'claude-haiku-5-5',
            choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    // 1. Anthropic direct completion for Haiku 5.5 variants (even if caller passes temperature, topP, topK)
    for (const haikuVariant of [
      'claude-haiku-5-5',
      'claude-haiku-5.5',
      'claude-haiku-5-5-20260401',
      'anthropic/claude-haiku-5-5',
    ]) {
      sentBodies.length = 0;
      await executeChatCompletion(
        { adapterType: 'anthropic', apiKey: 'sk-ant-test-123' },
        {
          model: haikuVariant,
          messages: [{ role: 'user', content: 'مرحبا' }],
          temperature: 0.3,
          topP: 0.9,
          topK: 40,
        }
      );
      assert.equal(sentBodies.length, 1);
      const payload = sentBodies[0].body;
      assert.equal('temperature' in payload, false, `${haikuVariant} must not include temperature`);
      assert.equal('top_p' in payload, false, `${haikuVariant} must not include top_p`);
      assert.equal('top_k' in payload, false, `${haikuVariant} must not include top_k`);
    }

    // 2. OpenAI-compatible adapter calling Haiku 5.5 (must also omit temperature, top_p, top_k)
    sentBodies.length = 0;
    await executeChatCompletion(
      { adapterType: 'openai_compatible', apiKey: 'sk-proxy-123', baseUrl: 'https://openrouter.ai/api/v1' },
      {
        model: 'anthropic/claude-haiku-5-5',
        messages: [{ role: 'user', content: 'hi' }],
        temperature: 0.3,
        topP: 0.9,
      }
    );
    assert.equal(sentBodies.length, 1);
    assert.equal('temperature' in sentBodies[0].body, false);
    assert.equal('top_p' in sentBodies[0].body, false);
    assert.equal('top_k' in sentBodies[0].body, false);

    // 3. Key discovery/probe pass must NOT inject temperature: 0 on claude-haiku-5-5, while keeping it on sonnet-4
    sentBodies.length = 0;
    await verifyAndDiscoverModels(
      {
        adapterType: 'anthropic',
        apiKey: 'sk-ant-probe-123',
      },
      { maxProbeModels: 5 }
    );
    const haikuProbe = sentBodies.find((b) => b.body.model === 'claude-3-5-haiku-20241022');
    const sonnetProbe = sentBodies.find((b) => b.body.model === 'claude-sonnet-4-20250514');
    assert.ok(haikuProbe, 'expected probe call for mapped claude-3-5-haiku-20241022');
    assert.equal('temperature' in haikuProbe!.body, false, 'Haiku 5.5 probe must omit temperature');
    assert.equal('top_p' in haikuProbe!.body, false);
    assert.equal('top_k' in haikuProbe!.body, false);
    assert.ok(sonnetProbe, 'expected probe call for claude-sonnet-4');
    assert.equal('temperature' in sonnetProbe!.body, false, 'Probes must leave temperature automatic per provider');

    // 4. All models leave temperature, top_p, and top_k automatic per provider
    sentBodies.length = 0;
    await executeChatCompletion(
      { adapterType: 'anthropic', apiKey: 'sk-ant-test-123' },
      {
        model: 'claude-haiku-4-5-20251001',
        messages: [{ role: 'user', content: 'hi' }],
        temperature: 0.3,
      }
    );
    assert.equal('temperature' in sentBodies[0].body, false);

    sentBodies.length = 0;
    await executeChatCompletion(
      { adapterType: 'openai_compatible', apiKey: 'sk-openai-123' },
      {
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'hi' }],
        temperature: 0.25,
      }
    );
    assert.equal('temperature' in sentBodies[0].body, false);

    // 5. Conversation pipeline does not inject provider/agent default temperature into Haiku 5.5 request
    const store = makeBaseStore();
    const antProvider = createAIProviderRecord('t1', {
      name: 'Anthropic Prod',
      adapterType: 'anthropic',
      apiKey: 'sk-ant-prod-123',
      defaultModel: 'claude-haiku-5-5',
      temperature: 0.3,
      isDefault: true,
    });
    setAgentRuntimeConfig('t1', 'ag1', {
      providerId: antProvider.id,
      model: 'claude-haiku-5-5',
      temperature: 0.7,
    });
    sentBodies.length = 0;
    await runConversationAIPipeline({
      store,
      tenantId: 't1',
      agent: store.aiAgents[0],
      saveStore: () => {},
      auditLogger: () => {},
      userMessageOverride: 'مرحبا',
      dispatchReply: false,
    });
    assert.equal(sentBodies.length, 1);
    assert.equal('temperature' in sentBodies[0].body, false);
    assert.equal('top_p' in sentBodies[0].body, false);
    assert.equal('top_k' in sentBodies[0].body, false);
  });

  it('handles Anthropic Claude Haiku 5.5 model routing mapping and allows retry after AI failure without duplicate_inbound_event', async () => {
    resetAIConversationGuardsForTests();
    const store = makeBaseStore();
    const antProvider = createAIProviderRecord('t_retry', {
      name: 'Anthropic Retry Test',
      adapterType: 'anthropic',
      apiKey: 'sk-ant-test-123',
      defaultModel: 'claude-haiku-5-5',
      isDefault: true,
    });
    setAgentRuntimeConfig('t_retry', 'ag_retry', {
      providerId: antProvider.id,
      model: 'claude-haiku-5-5',
    });

    let attemptCount = 0;
    const mockCompletion: typeof executeChatCompletion = async (creds, req) => {
      attemptCount += 1;
      assert.equal(req.model, 'claude-haiku-5-5');
      if (attemptCount === 1) {
        throw { status: 404, message: 'Model "claude-haiku-5-5" is not supported by any configured account in this group.' };
      }
      return {
        text: 'Success after retry',
        latencyMs: 12,
        model: req.model,
        tokenUsage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
        toolCalls: [],
      };
    };

    const idempotencyKey = 'msg_idemp_fail_retry_1';

    // First attempt fails with 404 provider error
    const firstRun = await runConversationAIPipeline({
      store,
      tenantId: 't_retry',
      agent: store.aiAgents[0],
      saveStore: () => {},
      auditLogger: () => {},
      userMessageOverride: 'Hello',
      idempotencyKey,
      completionOverride: mockCompletion,
      dispatchReply: false,
    });
    assert.equal(firstRun.log.status, 'failed');
    assert.match(firstRun.log.errorMessage || '', /not supported/);

    // Second attempt (retry with same idempotencyKey) must succeed and NOT be blocked by duplicate_inbound_event
    const retryRun = await runConversationAIPipeline({
      store,
      tenantId: 't_retry',
      agent: store.aiAgents[0],
      saveStore: () => {},
      auditLogger: () => {},
      userMessageOverride: 'Hello',
      idempotencyKey,
      completionOverride: mockCompletion,
      dispatchReply: false,
    });
    assert.equal(retryRun.skipReason, undefined);
    assert.equal(retryRun.log.status, 'completed');
    assert.equal(retryRun.reply, 'Success after retry');

    // Third attempt immediately after success must be correctly rejected as duplicate_inbound_event
    const duplicateRun = await runConversationAIPipeline({
      store,
      tenantId: 't_retry',
      agent: store.aiAgents[0],
      saveStore: () => {},
      auditLogger: () => {},
      userMessageOverride: 'Hello',
      idempotencyKey,
      completionOverride: mockCompletion,
      dispatchReply: false,
    });
    assert.equal(duplicateRun.skipped, true);
    assert.equal(duplicateRun.skipReason, 'duplicate_inbound_event');
  });
});



