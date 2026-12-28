import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createOutgoingDispatcher } from '../server/outgoingDispatcher.ts';
import {
  getRealtimeEventsSince,
  publishRealtimeEvent,
  resetRealtimeForTests,
  subscribeRealtime,
} from '../server/realtime.ts';
import {
  applyStatusPatch,
  mergeOptimisticMessages,
  upsertMessage,
  type OptimisticMessage,
} from '../src/lib/chatState.ts';
import type {
  AIAgent,
  AppStoreData,
  Conversation,
  Message,
  Tenant,
  WhatsAppSession,
} from '../src/types.ts';

function makeTenant(id = 't_test'): Tenant {
  return {
    id,
    name: 'Test Workspace',
    slug: id,
    industry: 'SaaS',
    status: 'active',
    plan: 'Growth',
    timezone: 'Africa/Cairo',
    currency: 'EGP',
    createdAt: new Date().toISOString(),
  };
}

function makeSession(overrides: Partial<WhatsAppSession> = {}): WhatsAppSession {
  return {
    id: 'wa_test',
    tenantId: 't_test',
    phoneNumber: '+201001112233',
    displayName: 'Test Biz',
    status: 'Connected',
    library: 'Baileys',
    workerId: 'worker-t_test-01',
    credentialsEncrypted: true,
    lastSeenAt: new Date().toISOString(),
    messagesToday: 0,
    reconnectAttempts: 0,
    isLiveSession: true,
    ...overrides,
  };
}

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'cv_1',
    tenantId: 't_test',
    externalChatId: '201009998877@s.whatsapp.net',
    type: 'private',
    subject: 'Customer One',
    status: 'open',
    tags: [],
    unreadCount: 0,
    aiEnabled: true,
    aiPausedByHuman: false,
    aiStatus: 'active',
    inboundSequence: 1,
    lastInboundMessageId: 'm_in_1',
    lastMessagePreview: 'Hello',
    lastMessageAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeAgent(overrides: Partial<AIAgent> = {}): AIAgent {
  return {
    id: 'ai_1',
    tenantId: 't_test',
    name: 'AutoRebh AI',
    description: 'Sales bot',
    provider: 'Google Gemini',
    model: 'gemini-2.5-flash',
    systemPrompt: 'Help customers.',
    responseLanguage: 'Auto (Match Customer)',
    confidenceThreshold: 0.7,
    handoffRules: 'Hand off when unsure',
    groupPolicy: 'mention_only',
    allowedActions: [],
    operatingSchedule: '24/7',
    status: 'active',
    totalRuns: 0,
    resolutionRate: 90,
    handoffs: 0,
    ...overrides,
  };
}

function makeStore(conversations: Conversation[] = [makeConversation()]): AppStoreData {
  return {
    tenants: [makeTenant('t_test'), makeTenant('t_other')],
    users: [],
    sessions: [makeSession()],
    tags: [],
    customFields: [],
    contacts: [],
    conversations,
    messages: [],
    outgoingQueue: [],
    notes: [],
    pipelines: [],
    opportunities: [],
    tasks: [],
    workflows: [],
    executions: [],
    aiAgents: [makeAgent()],
    knowledgeDocs: [],
    auditLogs: [],
  };
}

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'm_1',
    tenantId: 't_test',
    conversationId: 'cv_1',
    externalMessageId: 'ext_1',
    senderName: 'Customer One',
    senderType: 'contact',
    messageType: 'text',
    content: 'Hello there',
    status: 'delivered',
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

type TransportResult = {
  sent: boolean;
  status: string;
  outcome: string;
  retryable: boolean;
  messageId?: string;
  error?: string;
};

function makeDispatcherWithTransport(
  sendImpl: (tid: string, jid: string, content: string) => Promise<TransportResult>,
  store: AppStoreData = makeStore()
) {
  const dispatcher = createOutgoingDispatcher({
    getStore: () => store,
    saveStore: () => undefined,
    addAuditLog: () => ({}),
    transportSend: (tid, jid, content) => sendImpl(tid, jid, content) as never,
    isTenantConnected: () => true,
    getTenantSessionStatus: () => 'Connected',
  });
  return { store, dispatcher };
}

describe('Chat performance & real-time delivery', () => {
  const disposables: Array<{ dispose: () => void }> = [];

  afterEach(() => {
    while (disposables.length > 0) disposables.pop()?.dispose();
    resetRealtimeForTests();
  });

  it('1. publishes tenant-scoped events and isolates subscribers per tenant', () => {
    const seenA: number[] = [];
    const seenB: number[] = [];
    const unsubA = subscribeRealtime('t_a', (e) => seenA.push(e.seq));
    const unsubB = subscribeRealtime('t_b', (e) => seenB.push(e.seq));

    publishRealtimeEvent({ tenantId: 't_a', type: 'message.created', payload: { foo: 1 } });
    publishRealtimeEvent({ tenantId: 't_b', type: 'message.created', payload: { foo: 2 } });
    publishRealtimeEvent({ tenantId: 't_a', type: 'message.status', payload: { bar: 3 } });

    assert.deepEqual(seenA, [1, 2]);
    assert.deepEqual(seenB, [1]);
    assert.equal(getRealtimeEventsSince('t_a', 0).events.length, 2);
    assert.equal(getRealtimeEventsSince('t_b', 0).events.length, 1);
    assert.equal(getRealtimeEventsSince('t_a', 1).events.length, 1);
    unsubA();
    unsubB();
  });

  it('2. reports overflow instead of silently dropping events on reconnect', () => {
    for (let i = 0; i < 505; i += 1) {
      publishRealtimeEvent({ tenantId: 't_a', type: 'message.created', payload: { i } });
    }
    const replay = getRealtimeEventsSince('t_a', 1);
    assert.equal(replay.overflow, true);
    assert.equal(replay.cursor, 505);
  });

  it('3. a throwing subscriber never breaks publishing or other subscribers', () => {
    const seen: number[] = [];
    subscribeRealtime('t_a', () => {
      throw new Error('broken socket');
    });
    subscribeRealtime('t_a', (e) => seen.push(e.seq));
    const event = publishRealtimeEvent({ tenantId: 't_a', type: 'message.status', payload: {} });
    assert.ok(event);
    assert.deepEqual(seen, [1]);
  });

  it('4. optimistic rows merge with server messages and reconcile by idempotencyKey', () => {
    const pending: OptimisticMessage[] = [
      {
        localId: 'local_k1',
        conversationId: 'cv_1',
        idempotencyKey: 'k1',
        senderName: 'Agent',
        content: 'Hi from agent',
        createdAt: '2026-01-01T00:00:00.000Z',
        status: 'queued',
      },
    ];
    const serverBefore: Message[] = [makeMessage({ id: 'm_0', createdAt: '2025-12-31T23:59:00.000Z' })];
    const merged = mergeOptimisticMessages(serverBefore, pending, 'cv_1');
    assert.equal(merged.length, 2);
    assert.equal(merged[1].id, 'local_k1');
    assert.equal(merged[1].status, 'queued');

    const confirmed = makeMessage({
      id: 'm_server_1',
      idempotencyKey: 'k1',
      content: 'Hi from agent',
      status: 'sent',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const nextServer = upsertMessage(serverBefore, confirmed);
    const mergedAfter = mergeOptimisticMessages(nextServer, pending, 'cv_1');
    assert.equal(mergedAfter.filter((m) => m.content === 'Hi from agent').length, 1);
    assert.equal(mergedAfter.find((m) => m.content === 'Hi from agent')?.id, 'm_server_1');
  });

  it('5. status patches never regress delivered/read and accept honest failure', () => {
    const base: Message[] = [makeMessage({ id: 'm_1', status: 'delivered' })];
    const regressed = applyStatusPatch(base, { messageId: 'm_1', status: 'sent' });
    assert.equal(regressed[0].status, 'delivered');

    const failed = applyStatusPatch(base, { messageId: 'm_1', status: 'failed', deliveryError: 'socket closed' });
    assert.equal(failed[0].status, 'failed');
    assert.equal(failed[0].deliveryError, 'socket closed');

    const read = applyStatusPatch(failed, {
      messageId: 'm_1',
      status: 'read',
      readAt: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(read[0].status, 'read');
    assert.equal(read[0].readAt, '2026-01-01T00:00:00.000Z');
  });

  it('6. outgoing send is accepted before the provider write completes and pushes message.created', async () => {
    let releaseSend!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const { store, dispatcher } = makeDispatcherWithTransport(async () => {
      await gate;
      return { sent: true, status: 'sent', outcome: 'sent', retryable: false, messageId: 'wa_1' };
    });
    disposables.push(dispatcher);

    const events: Array<{ type: string; status?: string }> = [];
    subscribeRealtime('t_test', (e) => {
      if (e.type === 'message.created') events.push({ type: e.type });
      if (e.type === 'message.status') events.push({ type: e.type, status: String(e.payload.status) });
    });

    const t0 = Date.now();
    const accepted = dispatcher.enqueueOutgoingMessage({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Immediate reply',
      origin: 'human',
      senderType: 'agent',
      senderName: 'Agent',
      idempotencyKey: 'opt_key_1',
    });
    const acceptMs = Date.now() - t0;
    assert.equal(accepted.queueEntry.status, 'queued');
    assert.equal(store.messages.length, 1);
    assert.ok(acceptMs < 200, `acceptance must not wait for Baileys (took ${acceptMs}ms)`);
    assert.equal(events[0]?.type, 'message.created');

    releaseSend();
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(events.some((e) => e.type === 'message.status' && e.status === 'sent'));
    assert.equal(store.messages[0].status, 'sent');
  });

  it('7. manual retry reuses the same message row and key (no duplicate)', async () => {
    let attempt = 0;
    const { store, dispatcher } = makeDispatcherWithTransport(async () => {
      attempt += 1;
      if (attempt === 1) {
        return { sent: false, status: 'failed', outcome: 'definitive_failed', retryable: false, error: 'invalid jid' };
      }
      return { sent: true, status: 'sent', outcome: 'sent', retryable: false, messageId: `wa_${attempt}` };
    });
    disposables.push(dispatcher);

    const first = dispatcher.enqueueOutgoingMessage({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Retry me',
      origin: 'human',
      senderType: 'agent',
      senderName: 'Agent',
      idempotencyKey: 'retry_key_1',
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(store.messages[0].status, 'failed');

    const retried = dispatcher.retryFailedEntry('t_test', first.message.id);
    assert.equal(retried.ok, true);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(store.messages.length, 1, 'retry must not create a duplicate message');
    assert.equal(store.outgoingQueue?.length, 1);
    assert.equal(store.messages[0].status, 'sent');
  });

  it('8. concurrent conversations proceed independently while one conversation stays FIFO', async () => {
    const { store, dispatcher } = makeDispatcherWithTransport(async (_tid, _jid, content) => {
      await new Promise((r) => setTimeout(r, content === 'slow' ? 80 : 10));
      return { sent: true, status: 'sent', outcome: 'sent', retryable: false, messageId: `wa_${content}` };
    });
    store.conversations.push(
      makeConversation({
        id: 'cv_2',
        externalChatId: '201007776655@s.whatsapp.net',
        lastMessageAt: new Date().toISOString(),
      })
    );
    disposables.push(dispatcher);

    dispatcher.enqueueOutgoingMessage({ tenantId: 't_test', conversationId: 'cv_1', content: 'slow', origin: 'human', senderType: 'agent', senderName: 'Agent', idempotencyKey: 'k_slow' });
    dispatcher.enqueueOutgoingMessage({ tenantId: 't_test', conversationId: 'cv_1', content: 'second', origin: 'human', senderType: 'agent', senderName: 'Agent', idempotencyKey: 'k_second' });
    dispatcher.enqueueOutgoingMessage({ tenantId: 't_test', conversationId: 'cv_2', content: 'other', origin: 'human', senderType: 'agent', senderName: 'Agent', idempotencyKey: 'k_other' });

    await new Promise((r) => setTimeout(r, 30));
    const byContent = (c: string) => store.messages.find((m) => m.content === c)!;
    assert.equal(byContent('other').status, 'sent', 'other conversation must not wait behind the slow one');
    assert.equal(byContent('second').status, 'queued', 'same conversation must stay behind its FIFO head');

    await new Promise((r) => setTimeout(r, 140));
    assert.equal(byContent('slow').status, 'sent');
    assert.equal(byContent('second').status, 'sent');
  });
});
