import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { WAMessageStatus, type AuthenticationState, type BaileysEventMap } from '@whiskeysockets/baileys';
import { createWhatsAppManager, type SocketLike } from '../server/whatsapp.ts';
import {
  createOutgoingDispatcher,
  setConversationAIStatus,
} from '../server/outgoingDispatcher.ts';
import type {
  AIAgent,
  AppStoreData,
  Conversation,
  OutgoingQueueEntry,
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

function makeStore(params: {
  sessions?: WhatsAppSession[];
  conversations?: Conversation[];
  agents?: AIAgent[];
  outgoingQueue?: OutgoingQueueEntry[];
} = {}): AppStoreData {
  return {
    tenants: [makeTenant('t_test')],
    users: [],
    sessions: params.sessions || [makeSession()],
    tags: [],
    customFields: [],
    contacts: [],
    conversations: params.conversations || [makeConversation()],
    messages: [],
    outgoingQueue: params.outgoingQueue || [],
    notes: [],
    pipelines: [],
    opportunities: [],
    tasks: [],
    workflows: [],
    executions: [],
    aiAgents: params.agents || [makeAgent()],
    knowledgeDocs: [],
    auditLogs: [],
  };
}

type Listener<T extends keyof BaileysEventMap> = (arg: BaileysEventMap[T]) => void;

class FakeSocket {
  user: { id?: string; name?: string } | null = null;
  private listeners = new Map<keyof BaileysEventMap, Array<Listener<keyof BaileysEventMap>>>();
  sendCalls: Array<{ jid: string; text: string }> = [];
  onSend?: (jid: string, text: string) => Promise<{ key?: { id?: string | null } } | undefined>;

  ev = {
    on: <T extends keyof BaileysEventMap>(event: T, listener: (arg: BaileysEventMap[T]) => void) => {
      const list = this.listeners.get(event) || [];
      list.push(listener as Listener<keyof BaileysEventMap>);
      this.listeners.set(event, list);
    },
    removeAllListeners: (event?: keyof BaileysEventMap) => {
      if (event) this.listeners.delete(event);
      else this.listeners.clear();
    },
  };

  emit<T extends keyof BaileysEventMap>(event: T, payload: BaileysEventMap[T]) {
    for (const fn of this.listeners.get(event) || []) {
      (fn as (arg: BaileysEventMap[T]) => void)(payload);
    }
  }

  end() {
    // noop
  }

  async sendMessage(jid: string, content: { text: string }) {
    this.sendCalls.push({ jid, text: content.text });
    if (this.onSend) {
      return this.onSend(jid, content.text);
    }
    return { key: { id: `wa_msg_${this.sendCalls.length}` } };
  }

  async requestPairingCode() {
    return '1234-5678';
  }

  async groupFetchAllParticipating() {
    return {};
  }
}

describe('Phase 2 Centralized WhatsApp Outgoing Messaging Engine', () => {
  const cleanupDirs: string[] = [];
  const disposables: Array<{ dispose: () => void }> = [];

  afterEach(() => {
    while (disposables.length > 0) {
      disposables.pop()?.dispose();
    }
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('1. Concurrent agent and AI sends prevent race conditions via human handover cancellation', async () => {
    const store = makeStore();
    const sentTexts: string[] = [];

    const dispatcher = createOutgoingDispatcher({
      getStore: () => store,
      saveStore: () => undefined,
      isTenantConnected: () => true,
      getTenantSessionStatus: () => 'Connected',
      transportSend: async (_t, _jid, content, hooks) => {
        hooks?.beforeWrite?.();
        await new Promise((r) => setTimeout(r, 15));
        sentTexts.push(content);
        return { sent: true, status: 'sent', outcome: 'sent', messageId: `wa_${sentTexts.length}` };
      },
      log: () => undefined,
    });
    disposables.push(dispatcher);

    // Concurrent: AI send fires first, human send immediately follows in the same turn
    const aiPromise = dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'AI auto-reply draft',
      origin: 'ai',
      senderType: 'ai',
      senderName: 'AutoRebh AI',
      expectedInboundSequence: 1,
    });

    const humanPromise = dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Human agent taking over now',
      origin: 'human',
      senderType: 'agent',
      senderName: 'Mohamed Mahmoud',
    });

    const [aiRes, humanRes] = await Promise.all([aiPromise, humanPromise]);
    assert.equal(humanRes.message.status, 'sent');
    assert.equal(sentTexts.includes('Human agent taking over now'), true);
    assert.equal(store.conversations[0].aiStatus, 'human_handover');
    assert.equal(store.conversations[0].aiPausedByHuman, true);
    assert.equal(store.conversations[0].aiEnabled, false);

    // Even if an AI request arrives right after human takeover, it must be blocked/cancelled cleanly
    const lateAI = await dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Late AI message after takeover',
      origin: 'ai',
      senderType: 'ai',
      senderName: 'AutoRebh AI',
    });
    assert.equal(lateAI.cancelled, true);
    assert.equal(lateAI.message.status, 'cancelled');
    assert.equal(sentTexts.includes('Late AI message after takeover'), false);
    assert.ok(aiRes.message.status === 'sent' || aiRes.message.status === 'cancelled');
  });

  it('2. Preserves strict FIFO ordering within a single conversation across concurrent enqueues', async () => {
    const store = makeStore();
    const sentOrder: string[] = [];

    const dispatcher = createOutgoingDispatcher({
      getStore: () => store,
      saveStore: () => undefined,
      isTenantConnected: () => true,
      getTenantSessionStatus: () => 'Connected',
      transportSend: async (_t, _jid, content, hooks) => {
        hooks?.beforeWrite?.();
        // Deliberately make earlier messages take longer so non-FIFO callers would swap order
        const delay = content === 'First' ? 40 : content === 'Second' ? 20 : 5;
        await new Promise((r) => setTimeout(r, delay));
        sentOrder.push(content);
        return { sent: true, status: 'sent', outcome: 'sent', messageId: `wa_${sentOrder.length}` };
      },
      log: () => undefined,
    });
    disposables.push(dispatcher);

    const p1 = dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'First',
      origin: 'human',
      senderType: 'agent',
      senderName: 'Agent',
    });
    const p2 = dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Second',
      origin: 'workflow',
      senderType: 'agent',
      senderName: 'Follow-up Workflow',
    });
    const p3 = dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Third',
      origin: 'human',
      senderType: 'agent',
      senderName: 'Agent',
    });

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.deepEqual(sentOrder, ['First', 'Second', 'Third']);
    assert.equal(r1.message.status, 'sent');
    assert.equal(r2.message.status, 'sent');
    assert.equal(r3.message.status, 'sent');
  });

  it('3. Processes different conversations efficiently without head-of-line blocking', async () => {
    const convA = makeConversation({ id: 'cv_a', externalChatId: '201000000001@s.whatsapp.net' });
    const convB = makeConversation({ id: 'cv_b', externalChatId: '201000000002@s.whatsapp.net' });
    const store = makeStore({ conversations: [convA, convB] });
    const completionOrder: string[] = [];

    const dispatcher = createOutgoingDispatcher({
      getStore: () => store,
      saveStore: () => undefined,
      isTenantConnected: () => true,
      getTenantSessionStatus: () => 'Connected',
      maxConcurrentConversationsPerTenant: 2,
      transportSend: async (_t, jid, _content, hooks) => {
        hooks?.beforeWrite?.();
        const isConvA = jid === convA.externalChatId;
        await new Promise((r) => setTimeout(r, isConvA ? 90 : 10));
        completionOrder.push(jid);
        return { sent: true, status: 'sent', outcome: 'sent', messageId: `wa_${completionOrder.length}` };
      },
      log: () => undefined,
    });
    disposables.push(dispatcher);

    const pa = dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_a',
      content: 'Slow conversation A',
      origin: 'human',
      senderType: 'agent',
      senderName: 'Agent',
    });
    const pb = dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_b',
      content: 'Fast conversation B',
      origin: 'human',
      senderType: 'agent',
      senderName: 'Agent',
    });

    await Promise.all([pa, pb]);
    assert.deepEqual(completionOrder, [convB.externalChatId, convA.externalChatId]);
  });

  it('4. Prevents duplicate requests via idempotency keys and deduplicates Baileys fromMe echoes', async () => {
    const store = makeStore();
    let sendCount = 0;

    const dispatcher = createOutgoingDispatcher({
      getStore: () => store,
      saveStore: () => undefined,
      isTenantConnected: () => true,
      getTenantSessionStatus: () => 'Connected',
      transportSend: async (_t, _jid, _content, hooks) => {
        hooks?.beforeWrite?.();
        sendCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return { sent: true, status: 'sent', outcome: 'sent', messageId: 'wa_unique_100' };
      },
      log: () => undefined,
    });
    disposables.push(dispatcher);

    const [r1, r2] = await Promise.all([
      dispatcher.enqueueAndWait({
        tenantId: 't_test',
        conversationId: 'cv_1',
        content: 'Order confirmed #42',
        origin: 'human',
        senderType: 'agent',
        senderName: 'Agent',
        idempotencyKey: 'client_req_42',
      }),
      dispatcher.enqueueAndWait({
        tenantId: 't_test',
        conversationId: 'cv_1',
        content: 'Order confirmed #42',
        origin: 'human',
        senderType: 'agent',
        senderName: 'Agent',
        idempotencyKey: 'client_req_42',
      }),
    ]);

    assert.equal(sendCount, 1);
    assert.equal(r1.message.id, r2.message.id);
    assert.equal(r2.deduplicated, true);
    assert.equal(store.messages.length, 1);
    assert.equal(store.outgoingQueue?.length, 1);

    // Baileys fromMe echo for the same externalMessageId is recognized cleanly
    const isEchoDup = dispatcher.reconcileOutboundEcho(
      't_test',
      store.conversations[0].externalChatId,
      'wa_unique_100',
      'Order confirmed #42'
    );
    assert.equal(isEchoDup, true);
  });

  it('5. Blocks AI replies during human_handover, paused, and disabled states and cancels queued AI on handover', async () => {
    const store = makeStore();
    let sends = 0;

    const dispatcher = createOutgoingDispatcher({
      getStore: () => store,
      saveStore: () => undefined,
      isTenantConnected: () => true,
      getTenantSessionStatus: () => 'Connected',
      transportSend: async (_t, _jid, _content, hooks) => {
        hooks?.beforeWrite?.();
        await new Promise((r) => setTimeout(r, 30));
        sends += 1;
        return { sent: true, status: 'sent', outcome: 'sent', messageId: `wa_${sends}` };
      },
      log: () => undefined,
    });
    disposables.push(dispatcher);

    // Paused & disabled states immediately cancel AI sends
    setConversationAIStatus(store.conversations[0], 'paused');
    const pausedRes = await dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Should not send when paused',
      origin: 'ai',
      senderType: 'ai',
      senderName: 'AI',
    });
    assert.equal(pausedRes.cancelled, true);
    assert.equal(sends, 0);

    setConversationAIStatus(store.conversations[0], 'disabled');
    const disabledRes = await dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Should not send when disabled',
      origin: 'ai',
      senderType: 'ai',
      senderName: 'AI',
    });
    assert.equal(disabledRes.cancelled, true);
    assert.equal(sends, 0);

    // Re-enable AI; start human message #1 in-flight, queue AI behind it, then human #2 takes over before AI runs
    setConversationAIStatus(store.conversations[0], 'active');
    const firstMsg = dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Workflow ping',
      origin: 'workflow',
      senderType: 'agent',
      senderName: 'Workflow',
    });
    const queuedAI = dispatcher.enqueueOutgoingMessage({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Queued AI response',
      origin: 'ai',
      senderType: 'ai',
      senderName: 'AI',
      expectedInboundSequence: 1,
    });
    assert.equal(queuedAI.queueEntry.status, 'queued');

    // Human takeover while workflow message is still in flight -> cancels queued AI before it runs!
    const handoverHuman = dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Human reply cancels queued AI',
      origin: 'human',
      senderType: 'agent',
      senderName: 'Mohamed',
    });

    await Promise.all([firstMsg, handoverHuman]);
    assert.equal(queuedAI.queueEntry.status, 'cancelled');
    assert.equal(queuedAI.message.status, 'cancelled');
    assert.equal(sends, 2); // Workflow ping + Human reply only
  });

  it('6. New inbound customer message invalidates stale queued AI replies cleanly', async () => {
    const store = makeStore();
    let sends = 0;

    const dispatcher = createOutgoingDispatcher({
      getStore: () => store,
      saveStore: () => undefined,
      isTenantConnected: () => true,
      getTenantSessionStatus: () => 'Connected',
      transportSend: async (_t, _jid, _content, hooks) => {
        hooks?.beforeWrite?.();
        await new Promise((r) => setTimeout(r, 30));
        sends += 1;
        return { sent: true, status: 'sent', outcome: 'sent', messageId: `wa_${sends}` };
      },
      log: () => undefined,
    });
    disposables.push(dispatcher);

    // Occupy conversation queue head briefly with a workflow message
    const wfHead = dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Welcome note',
      origin: 'workflow',
      senderType: 'agent',
      senderName: 'Workflow',
    });

    // Queue AI reply for inboundSequence = 1 while head is processing
    const staleAI = dispatcher.enqueueOutgoingMessage({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Reply to old customer question',
      origin: 'ai',
      senderType: 'ai',
      senderName: 'AI',
      expectedInboundSequence: 1,
      triggerInboundMessageId: 'm_in_1',
    });
    assert.equal(staleAI.queueEntry.status, 'queued');

    // Newer inbound message arrives -> bumps inboundSequence to 2 and cancels queued AI
    const inboundResult = dispatcher.handleInboundMessage({
      tenantId: 't_test',
      conversationId: 'cv_1',
      inboundMessageId: 'm_in_2',
    });
    assert.equal(inboundResult.inboundSequence, 2);
    assert.equal(inboundResult.cancelledAIEntries, 1);

    await wfHead;
    assert.equal(staleAI.queueEntry.status, 'cancelled');
    assert.equal(staleAI.queueEntry.cancelReason, 'stale_newer_inbound');
    assert.equal(sends, 1);

    // Even a delayed post-LLM enqueue for sequence 1 is rejected/cancelled
    const lateStale = await dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Delayed Gemini reply for seq 1',
      origin: 'ai',
      senderType: 'ai',
      senderName: 'AI',
      expectedInboundSequence: 1,
      triggerInboundMessageId: 'm_in_1',
    });
    assert.equal(lateStale.cancelled, true);
    assert.equal(sends, 1);
  });

  it('7. Startup recovery drains persisted queued entries on session open and isolates interrupted processing without blind resend', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autorebh-p2-boot-'));
    cleanupDirs.push(tempDir);
    fs.mkdirSync(path.join(tempDir, 't_test'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 't_test', 'creds.json'),
      JSON.stringify({ noiseKey: { private: 'k' }, me: { id: '201001112233@s.whatsapp.net' }, registered: true })
    );

    const now = new Date().toISOString();
    const store = makeStore({
      sessions: [makeSession({ status: 'Connected' })],
      outgoingQueue: [
        {
          id: 'outq_uncertain_boot',
          tenantId: 't_test',
          conversationId: 'cv_1',
          externalChatId: '201009998877@s.whatsapp.net',
          messageId: 'm_uncertain_boot',
          idempotencyKey: 'k_uncertain',
          origin: 'human',
          senderType: 'agent',
          senderName: 'Agent',
          content: 'In-flight before crash',
          status: 'processing',
          attempts: 1,
          maxAttempts: 3,
          dispatchAttempted: true,
          uncertainOutcome: false,
          queuedAt: now,
          processingStartedAt: now,
          events: [],
        },
        {
          id: 'outq_queued_boot_1',
          tenantId: 't_test',
          conversationId: 'cv_1',
          externalChatId: '201009998877@s.whatsapp.net',
          messageId: 'm_queued_boot_1',
          idempotencyKey: 'k_boot_1',
          origin: 'human',
          senderType: 'agent',
          senderName: 'Agent',
          content: 'Queued surviving restart #1',
          status: 'queued',
          attempts: 0,
          maxAttempts: 3,
          dispatchAttempted: false,
          uncertainOutcome: false,
          queuedAt: now,
          events: [],
        },
        {
          id: 'outq_queued_boot_2',
          tenantId: 't_test',
          conversationId: 'cv_1',
          externalChatId: '201009998877@s.whatsapp.net',
          messageId: 'm_queued_boot_2',
          idempotencyKey: 'k_boot_2',
          origin: 'workflow',
          senderType: 'agent',
          senderName: 'Workflow',
          content: 'Queued surviving restart #2',
          status: 'queued',
          attempts: 0,
          maxAttempts: 3,
          dispatchAttempted: false,
          uncertainOutcome: false,
          queuedAt: now,
          events: [],
        },
      ],
    });
    store.messages.push(
      {
        id: 'm_uncertain_boot',
        tenantId: 't_test',
        conversationId: 'cv_1',
        externalMessageId: 'local_outq_uncertain_boot',
        senderName: 'Agent',
        senderType: 'agent',
        messageType: 'text',
        content: 'In-flight before crash',
        status: 'processing',
        createdAt: now,
      },
      {
        id: 'm_queued_boot_1',
        tenantId: 't_test',
        conversationId: 'cv_1',
        externalMessageId: 'local_outq_queued_boot_1',
        senderName: 'Agent',
        senderType: 'agent',
        messageType: 'text',
        content: 'Queued surviving restart #1',
        status: 'queued',
        createdAt: now,
      },
      {
        id: 'm_queued_boot_2',
        tenantId: 't_test',
        conversationId: 'cv_1',
        externalMessageId: 'local_outq_queued_boot_2',
        senderName: 'Workflow',
        senderType: 'agent',
        messageType: 'text',
        content: 'Queued surviving restart #2',
        status: 'queued',
        createdAt: now,
      }
    );

    const fakeSockets: FakeSocket[] = [];
    const mgr = createWhatsAppManager({
      authBaseDir: tempDir,
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => undefined,
      useAuthState: async () => ({
        state: { creds: {} as AuthenticationState['creds'], keys: {} as AuthenticationState['keys'] },
        saveCreds: async () => undefined,
      }),
      fetchVersion: async () => ({ version: [2, 3000, 1] }),
      createSocket: () => {
        const sock = new FakeSocket();
        fakeSockets.push(sock);
        setTimeout(() => {
          sock.user = { id: '201001112233@s.whatsapp.net', name: 'Test Biz' };
          sock.emit('connection.update', { connection: 'open' });
        }, 20);
        return sock as unknown as SocketLike;
      },
    });

    const dispatcher = createOutgoingDispatcher({
      getStore: () => store,
      saveStore: () => undefined,
      transportSend: (tid, jid, text, hooks) => mgr.sendLiveWhatsAppMessage(tid, jid, text, hooks),
      isTenantConnected: (tid) => mgr.isLiveSocketConnected(tid),
      getTenantSessionStatus: (tid) => store.sessions.find((s) => s.tenantId === tid)?.status,
      log: () => undefined,
    });
    disposables.push(dispatcher);
    mgr.registerSessionOpenHandler((tid) => dispatcher.onSessionOpen(tid));

    const recovery = dispatcher.recoverOutgoingQueues();
    assert.equal(recovery.resolvedUncertain, 1);
    assert.equal(recovery.recoveredQueued, 2);

    const uncertainEntry = store.outgoingQueue!.find((e) => e.id === 'outq_uncertain_boot')!;
    assert.equal(uncertainEntry.status, 'failed');
    assert.equal(uncertainEntry.uncertainOutcome, true);

    await mgr.recoverLiveWhatsAppSessions();
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(fakeSockets.length, 1);
    // Interrupted processing item was NEVER resent; only the 2 queued items drained in FIFO order
    assert.deepEqual(
      fakeSockets[0].sendCalls.map((c) => c.text),
      ['Queued surviving restart #1', 'Queued surviving restart #2']
    );
    assert.equal(store.outgoingQueue!.find((e) => e.id === 'outq_queued_boot_1')?.status, 'sent');
    assert.equal(store.outgoingQueue!.find((e) => e.id === 'outq_queued_boot_2')?.status, 'sent');
  });

  it('8. Distinguishes uncertain send outcomes (never retried) from safe pre-send transient retries', async () => {
    const store = makeStore();
    let uncertainCalls = 0;
    let preSendCalls = 0;

    const dispatcher = createOutgoingDispatcher({
      getStore: () => store,
      saveStore: () => undefined,
      isTenantConnected: () => true,
      getTenantSessionStatus: () => 'Connected',
      maxRetries: 3,
      retryBaseDelayMs: 15,
      transportSend: async (_t, _jid, content, hooks) => {
        hooks?.beforeWrite?.();
        if (content === 'Uncertain drop') {
          uncertainCalls += 1;
          return {
            sent: false,
            status: 'failed',
            outcome: 'uncertain',
            retryable: false,
            errorCode: 'UNCERTAIN_OUTCOME',
            error: 'Socket timed out after write',
          };
        }
        preSendCalls += 1;
        if (preSendCalls < 2) {
          return {
            sent: false,
            status: 'failed',
            outcome: 'pre_send_failed',
            retryable: true,
            errorCode: 'SEND_FAILED',
            error: 'Rate limit prior to dispatch',
          };
        }
        return { sent: true, status: 'sent', outcome: 'sent', messageId: 'wa_retry_ok' };
      },
      log: () => undefined,
    });
    disposables.push(dispatcher);

    const uncertainRes = await dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Uncertain drop',
      origin: 'human',
      senderType: 'agent',
      senderName: 'Agent',
    });
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(uncertainCalls, 1, 'Uncertain outcome MUST NOT be blindly retried');
    assert.equal(uncertainRes.message.status, 'failed');
    assert.equal(uncertainRes.message.uncertainOutcome, true);
    assert.equal(uncertainRes.queueEntry.failureCategory, 'uncertain_delivery');

    const retryRes = await dispatcher.enqueueAndWait(
      {
        tenantId: 't_test',
        conversationId: 'cv_1',
        content: 'Pre-send transient ok on retry',
        origin: 'human',
        senderType: 'agent',
        senderName: 'Agent',
        idempotencyKey: 'retry_safe_1',
      },
      500
    );

    assert.equal(preSendCalls, 2);
    assert.equal(retryRes.message.status, 'sent');
    assert.equal(retryRes.queueEntry.attempts, 2);
    // Retrying must NEVER create duplicate CRM messages
    assert.equal(store.messages.filter((m) => m.idempotencyKey === 'retry_safe_1').length, 1);
  });

  it('9. Maps real Baileys messages.update acknowledgements without fabricating delivered or read', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autorebh-p2-ack-'));
    cleanupDirs.push(tempDir);
    const store = makeStore();

    const sock = new FakeSocket();
    const mgr = createWhatsAppManager({
      authBaseDir: tempDir,
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => undefined,
      useAuthState: async () => ({
        state: { creds: {} as AuthenticationState['creds'], keys: {} as AuthenticationState['keys'] },
        saveCreds: async () => undefined,
      }),
      fetchVersion: async () => ({ version: [2, 3000, 1] }),
      createSocket: () => {
        setTimeout(() => {
          sock.user = { id: '201001112233@s.whatsapp.net', name: 'Test Biz' };
          sock.emit('connection.update', { connection: 'open' });
        }, 10);
        return sock as unknown as SocketLike;
      },
    });

    const dispatcher = createOutgoingDispatcher({
      getStore: () => store,
      saveStore: () => undefined,
      transportSend: (tid, jid, text, hooks) => mgr.sendLiveWhatsAppMessage(tid, jid, text, hooks),
      isTenantConnected: (tid) => mgr.isLiveSocketConnected(tid),
      getTenantSessionStatus: (tid) => store.sessions.find((s) => s.tenantId === tid)?.status,
      log: () => undefined,
    });
    disposables.push(dispatcher);
    mgr.registerMessageUpdateHandler((tid, updates) => dispatcher.applyMessageStatusUpdates(tid, updates));

    await mgr.startLiveWhatsAppSession('t_test', { resetAuth: false, reason: 'reconnect' });
    await new Promise((r) => setTimeout(r, 25));

    const sentRes = await dispatcher.enqueueAndWait({
      tenantId: 't_test',
      conversationId: 'cv_1',
      content: 'Track my delivery receipt',
      origin: 'human',
      senderType: 'agent',
      senderName: 'Agent',
    });

    // Must start strictly as 'sent', NEVER 'delivered' immediately after sock.sendMessage
    assert.equal(sentRes.message.status, 'sent');
    assert.equal(sentRes.queueEntry.status, 'sent');
    assert.equal(sentRes.message.deliveredAt, undefined);

    const extId = sentRes.message.externalMessageId;

    // Emit WhatsApp DELIVERY_ACK (3)
    sock.emit('messages.update', [
      {
        key: { id: extId, remoteJid: store.conversations[0].externalChatId, fromMe: true },
        update: { status: WAMessageStatus.DELIVERY_ACK },
      },
    ]);
    assert.equal(sentRes.message.status, 'delivered');
    assert.equal(sentRes.queueEntry.status, 'delivered');
    assert.ok(sentRes.message.deliveredAt);
    assert.equal(sentRes.message.readAt, undefined);

    // Emit WhatsApp READ (4)
    sock.emit('messages.update', [
      {
        key: { id: extId, remoteJid: store.conversations[0].externalChatId, fromMe: true },
        update: { status: WAMessageStatus.READ },
      },
    ]);
    assert.equal(sentRes.message.status, 'read');
    assert.equal(sentRes.queueEntry.status, 'read');
    assert.ok(sentRes.message.readAt);

    // Older ACK (SERVER_ACK = 2) must NEVER downgrade 'read'
    sock.emit('messages.update', [
      {
        key: { id: extId, remoteJid: store.conversations[0].externalChatId, fromMe: true },
        update: { status: WAMessageStatus.SERVER_ACK },
      },
    ]);
    assert.equal(sentRes.message.status, 'read');
  });
});
