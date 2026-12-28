import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  buildGroupConversationContext,
  enqueueGroupLiveReplyJob,
  evaluateGroupMessagePolicy,
  isValidGroupPolicy,
  listGroupLiveReplyJobs,
  listGroupLiveReplyLogs,
  processDueGroupLiveReplyJobs,
  resetGroupLiveReplyStoreForTests,
  snapshotAndRestoreGroupLiveReplyForTests,
} from '../server/ai/groupLiveReply.ts';
import { resetAIConversationGuardsForTests, runConversationAIPipeline } from '../server/ai/conversationEngine.ts';
import { setAgentRuntimeConfig } from '../server/ai/aiStore.ts';
import { createOutgoingDispatcher } from '../server/outgoingDispatcher.ts';
import { createCrmApp } from '../server/createApp.ts';
import type { AIAgent, AppStoreData, Conversation, Message } from '../src/types.ts';
import type { ChatCompletionRequest, ChatCompletionResponse } from '../server/ai/providerAdapters.ts';

function makeStore(): AppStoreData {
  const now = new Date().toISOString();
  return {
    tenants: [
      {
        id: 't_one',
        name: 'Alpha Store',
        slug: 'alpha-store',
        industry: 'Retail',
        plan: 'Growth',
        status: 'active',
        currency: 'EGP',
        timezone: 'Africa/Cairo',
        aiActionLimit: 10,
        createdAt: now,
      },
      {
        id: 't_two',
        name: 'Beta Store',
        slug: 'beta-store',
        industry: 'Retail',
        plan: 'Growth',
        status: 'active',
        currency: 'EGP',
        timezone: 'Africa/Cairo',
        aiActionLimit: 10,
        createdAt: now,
      },
    ],
    users: [],
    sessions: [
      {
        id: 'wa_one',
        tenantId: 't_one',
        phoneNumber: '+201001112233',
        displayName: 'Alpha WA',
        status: 'Connected',
        library: 'Baileys',
        workerId: 'w-1',
        credentialsEncrypted: true,
        lastSeenAt: now,
        messagesToday: 0,
        reconnectAttempts: 0,
        isLiveSession: true,
      },
      {
        id: 'wa_two',
        tenantId: 't_two',
        phoneNumber: '+201009998877',
        displayName: 'Beta WA',
        status: 'Connected',
        library: 'Baileys',
        workerId: 'w-2',
        credentialsEncrypted: true,
        lastSeenAt: now,
        messagesToday: 0,
        reconnectAttempts: 0,
        isLiveSession: true,
      },
    ],
    tags: [],
    customFields: [],
    contacts: [
      {
        id: 'c_priv',
        tenantId: 't_one',
        name: 'Private VIP',
        phone: '+201222333444',
        tags: ['PRIVATE_SECRET_TAG'],
        leadStatus: 'qualified',
        source: 'WhatsApp',
        whatsappId: '201222333444@s.whatsapp.net',
        customFields: {},
        lastActivityAt: now,
        createdAt: now,
      },
    ],
    conversations: [
      {
        id: 'cv_grp_1',
        tenantId: 't_one',
        externalChatId: '120363001@g.us',
        type: 'group',
        subject: 'Alpha Sales Group',
        status: 'open',
        tags: [],
        unreadCount: 0,
        aiEnabled: true,
        aiPausedByHuman: false,
        lastMessagePreview: '',
        lastMessageAt: now,
      },
      {
        id: 'cv_priv_1',
        tenantId: 't_one',
        externalChatId: '201222333444@s.whatsapp.net',
        type: 'private',
        contactId: 'c_priv',
        subject: 'Private VIP',
        status: 'open',
        tags: [],
        unreadCount: 0,
        aiEnabled: true,
        aiPausedByHuman: false,
        lastMessagePreview: '',
        lastMessageAt: now,
      },
      {
        id: 'cv_grp_2',
        tenantId: 't_two',
        externalChatId: '120363002@g.us',
        type: 'group',
        subject: 'Beta Team Group',
        status: 'open',
        tags: [],
        unreadCount: 0,
        aiEnabled: true,
        aiPausedByHuman: false,
        lastMessagePreview: '',
        lastMessageAt: now,
      },
    ],
    messages: [],
    notes: [],
    pipelines: [],
    opportunities: [],
    tasks: [],
    workflows: [],
    executions: [],
    aiProviders: [],
    aiAgents: [
      {
        id: 'ag_one',
        tenantId: 't_one',
        name: 'Nora Assistant',
        description: 'Live Reply Agent',
        provider: 'Google Gemini',
        model: 'gemini-helium',
        systemPrompt: 'You are Nora, a helpful Arabic and English sales assistant.',
        responseLanguage: 'Auto (Match Customer)',
        confidenceThreshold: 0.7,
        handoffRules: 'Hand off complaints.',
        groupPolicy: 'live_reply',
        allowedActions: ['ai.search_kb'],
        operatingSchedule: '24/7',
        status: 'active',
        totalRuns: 0,
        resolutionRate: 0,
        handoffs: 0,
      },
      {
        id: 'ag_two',
        tenantId: 't_two',
        name: 'Beta Bot',
        description: 'Beta Mention Agent',
        provider: 'Google Gemini',
        model: 'gemini-helium',
        systemPrompt: 'You are Beta Bot.',
        responseLanguage: 'English',
        confidenceThreshold: 0.7,
        handoffRules: 'Escalate billing.',
        groupPolicy: 'mention_only',
        allowedActions: [],
        operatingSchedule: '24/7',
        status: 'active',
        totalRuns: 0,
        resolutionRate: 0,
        handoffs: 0,
      },
    ],
    knowledgeDocs: [
      {
        id: 'kb_one',
        tenantId: 't_one',
        name: 'Alpha Pricing',
        sourceType: 'FAQ',
        content: 'The Pro plan costs 990 EGP per month and includes unlimited WhatsApp team seats.',
        chunksCount: 1,
        processingStatus: 'indexed',
        updatedAt: now,
      },
    ],
    auditLogs: [],
  };
}

function makeMsg(overrides: Partial<Message>): Message {
  return {
    id: `m_${Math.random().toString(36).slice(2, 8)}`,
    tenantId: 't_one',
    conversationId: 'cv_grp_1',
    externalMessageId: `ext_${Math.random().toString(36).slice(2, 8)}`,
    senderName: 'Ahmed',
    senderJid: '201011112222@s.whatsapp.net',
    senderType: 'contact',
    messageType: 'text',
    content: 'Hello everyone',
    status: 'delivered',
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

afterEach(() => {
  resetGroupLiveReplyStoreForTests();
  resetAIConversationGuardsForTests();
});

describe('WhatsApp Group Policy: Live Reply (Full Suite)', () => {
  it('1. validates all 5 policies independently and rejects invalid values', () => {
    assert.equal(isValidGroupPolicy('disabled'), true);
    assert.equal(isValidGroupPolicy('monitor_only'), true);
    assert.equal(isValidGroupPolicy('mention_only'), true);
    assert.equal(isValidGroupPolicy('direct_question'), true);
    assert.equal(isValidGroupPolicy('live_reply'), true);
    assert.equal(isValidGroupPolicy('auto_spam'), false);

    const base = {
      externalChatId: '120363001@g.us',
      messageType: 'text' as const,
      senderType: 'contact' as const,
      senderJid: '201011112222@s.whatsapp.net',
      ownAccountJid: '201001112233@s.whatsapp.net',
      agentName: 'Nora Assistant',
    };

    // Disabled & Monitor Only never reply
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'disabled', text: 'Can you help? @Nora' }).qualified, false);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'monitor_only', text: 'Can you help? @Nora' }).qualified, false);

    // Mention Only ignores ordinary text/questions, replies on JID mention or reply-to-bot
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'mention_only', text: 'How much is Pro?' }).qualified, false);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'mention_only', text: 'Hi', mentionedJids: ['201001112233@s.whatsapp.net'] }).qualified, true);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'mention_only', text: 'Thanks', quotedFromMe: true }).qualified, true);

    // Direct Question ignores ordinary statements, replies on question mark or intent
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'direct_question', text: 'Great meeting today.' }).qualified, false);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'direct_question', text: 'How much is Pro plan?' }).qualified, true);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'direct_question', text: 'بكام الباقة' }).qualified, true);

    // Live Reply qualifies ordinary text, greeting, statement, image caption, voice transcription — NO mention/question needed!
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'live_reply', text: 'Great meeting today.' }).qualified, true);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'live_reply', text: 'اهلا يا شباب' }).qualified, true);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'live_reply', messageType: 'image', text: 'Invoice photo', hasMedia: true }).qualified, true);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'live_reply', messageType: 'voice', text: '', transcription: 'Please confirm delivery tomorrow' }).qualified, true);

    // Guards against self-replies, AI loops, status broadcasts, non-group, and protocol events
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'live_reply', senderType: 'ai', text: 'My own reply' }).qualified, false);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'live_reply', senderJid: '201001112233@s.whatsapp.net', text: 'Self message' }).qualified, false);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'live_reply', externalChatId: 'status@broadcast', text: 'Status update' }).qualified, false);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'live_reply', externalChatId: '201222333444@s.whatsapp.net', text: 'Private DM' }).qualified, false);
    assert.equal(evaluateGroupMessagePolicy({ ...base, policy: 'live_reply', text: '', hasMedia: false }).qualified, false);
  });

  it('2. builds separate per-group sender-attributed context with reply-to threading and never leaks private chats', () => {
    const store = makeStore();
    const grp = store.conversations[0];
    store.messages.push(
      makeMsg({ conversationId: 'cv_priv_1', content: 'PRIVATE_SECRET_MESSAGE', senderName: 'Private VIP' }),
      makeMsg({
        externalMessageId: 'ext_m1',
        senderName: 'Ahmed',
        senderJid: '201011111111@s.whatsapp.net',
        content: 'I want the Pro plan',
        createdAt: '2026-12-26T10:00:00.000Z',
      }),
      makeMsg({
        externalMessageId: 'ext_m2',
        senderName: 'Sara',
        senderJid: '201022222222@s.whatsapp.net',
        content: 'Does it include WhatsApp?',
        replyToMessageId: 'ext_m1',
        quotedMessageContent: 'I want the Pro plan',
        quotedSenderJid: '201011111111@s.whatsapp.net',
        createdAt: '2026-12-26T10:01:00.000Z',
      })
    );

    const ctx = buildGroupConversationContext({
      tenantId: 't_one',
      conversation: grp,
      messages: store.messages,
      maxMessages: 10,
      currentMessage: {
        externalMessageId: 'ext_m2',
        senderJid: '201022222222@s.whatsapp.net',
        senderName: 'Sara',
        messageType: 'text',
        text: 'Does it include WhatsApp?',
        replyToMessageId: 'ext_m1',
        quotedMessageContent: 'I want the Pro plan',
        quotedSenderJid: '201011111111@s.whatsapp.net',
        timestamp: '2026-12-26T10:01:00.000Z',
      },
    });

    assert.match(ctx.groupContextSummary, /120363001@g\.us/);
    assert.match(ctx.groupContextSummary, /Alpha Sales Group/);
    const joined = ctx.recentHistoryLines.join('\n');
    assert.match(joined, /Ahmed/);
    assert.match(joined, /Sara/);
    assert.match(joined, /replying to Ahmed: "I want the Pro plan"/);
    assert.ok(!joined.includes('PRIVATE_SECRET_MESSAGE'), 'Group context must NEVER include private conversations');
  });

  it('3. Live Reply handles ordinary text, greeting, KB question, image caption, voice transcription, and quotes original message through outgoingDispatcher', async () => {
    const store = makeStore();
    const agent = store.aiAgents[0];
    const grp = store.conversations[0];
    setAgentRuntimeConfig('t_one', agent.id, {
      enabledChannels: ['whatsapp_private', 'whatsapp_group'],
      autoReplyEnabled: true,
      liveReplyConfig: {
        maxResponsesPerMinute: 20,
        minDelayBetweenResponsesMs: 0,
        maxConcurrentPerGroup: 1,
        maxGroupContextMessages: 20,
        maxProcessingDurationMs: 10_000,
        cooldownSeconds: 0,
        quoteOriginalMessage: true,
      },
    });

    const sentQuotes: Array<{ jid: string; quotedId?: string; text: string }> = [];
    const seenPrompts: Array<{ sys: string; user: string }> = [];
    const dispatcher = createOutgoingDispatcher({
      getStore: () => store,
      saveStore: () => undefined,
      transportSend: async (_tid, jid, content, hooks) => {
        sentQuotes.push({ jid, quotedId: hooks?.quoted?.externalMessageId, text: content });
        return { sent: true, status: 'sent', messageId: `wa_out_${sentQuotes.length}` };
      },
      isTenantConnected: () => true,
      getTenantSessionStatus: () => 'Connected',
    });

    const completionOverride = async (_creds: unknown, req: ChatCompletionRequest): Promise<ChatCompletionResponse> => {
      const sys = req.messages[0]?.content || '';
      const usr = req.messages[req.messages.length - 1]?.content || '';
      seenPrompts.push({ sys, user: usr });
      return { text: `AI reply to: ${usr.slice(0, 60)}`, toolCalls: [], latencyMs: 12, model: 'gemini-helium', tokenUsage: { totalTokens: 40 } };
    };

    const scenarios: Array<{ id: string; msg: Message; expectedKbStatus: string }> = [
      { id: 'greet_1', msg: makeMsg({ externalMessageId: 'greet_1', senderName: 'Omar', content: 'اهلا' }), expectedKbStatus: 'skipped_casual' },
      { id: 'stmt_1', msg: makeMsg({ externalMessageId: 'stmt_1', senderName: 'Mona', content: 'I really like the new dashboard layout' }), expectedKbStatus: 'no_match' },
      { id: 'kb_1', msg: makeMsg({ externalMessageId: 'kb_1', senderName: 'Karim', content: 'What is the price of the Pro plan?' }), expectedKbStatus: 'hit' },
      { id: 'img_1', msg: makeMsg({ externalMessageId: 'img_1', senderName: 'Heba', messageType: 'image', content: 'Check this receipt photo please' }), expectedKbStatus: 'no_match' },
      { id: 'voice_1', msg: makeMsg({ externalMessageId: 'voice_1', senderName: 'Youssef', messageType: 'voice', content: '', transcription: 'Can I upgrade to Pro plan tomorrow?' }), expectedKbStatus: 'hit' },
    ];

    for (const sc of scenarios) {
      store.messages.push(sc.msg);
      const res = await runConversationAIPipeline({
        store,
        tenantId: 't_one',
        agent,
        conversation: grp,
        userMessageOverride: sc.msg.transcription || sc.msg.content,
        dispatchReply: true,
        idempotencyKey: `glr:${sc.id}`,
        sessionId: 'wa_one',
        currentMessageMeta: {
          externalMessageId: sc.id,
          senderJid: sc.msg.senderJid,
          senderName: sc.msg.senderName,
          senderType: 'contact',
          messageType: sc.msg.messageType,
          text: sc.msg.content,
          transcription: sc.msg.transcription,
          hasMedia: sc.msg.messageType !== 'text',
          timestamp: sc.msg.createdAt,
        },
        quotedTarget: {
          externalMessageId: sc.id,
          remoteJid: grp.externalChatId!,
          participantJid: sc.msg.senderJid,
          text: sc.msg.content || sc.msg.transcription || '',
          fromMe: false,
        },
        saveStore: () => undefined,
        auditLogger: () => undefined,
        outgoingDispatcher: dispatcher,
        completionOverride: completionOverride as never,
      });

      assert.equal(res.skipped, undefined, `Scenario ${sc.id} must NOT be skipped in Live Reply mode`);
      assert.equal(res.log.kbRetrievalStatus, sc.expectedKbStatus, `Scenario ${sc.id} KB retrieval status mismatch`);
      assert.equal(res.log.groupPolicy, 'live_reply');
      assert.ok(res.dispatched?.messageId);
    }

    assert.equal(sentQuotes.length, 5);
    assert.deepEqual(
      sentQuotes.map((q) => q.quotedId),
      ['greet_1', 'stmt_1', 'kb_1', 'img_1', 'voice_1'],
      'Each Live Reply must quote the exact incoming WhatsApp message ID'
    );
    // KB fact must have been injected for the pricing question and voice transcription
    assert.match(seenPrompts[2].sys, /990 EGP/);
    assert.match(seenPrompts[4].sys, /990 EGP/);
    // Private contact secret MUST NOT leak into group prompt
    assert.ok(!seenPrompts[2].sys.includes('PRIVATE_SECRET_TAG'));
    // Execution logs recorded
    const glrLogs = listGroupLiveReplyLogs('t_one');
    assert.equal(glrLogs.length, 5);
  });

  it('4. durable queue handles duplicates, rapid bursts, rate limits, Cloud Run restarts, and temporary WhatsApp disconnects', async () => {
    const store = makeStore();
    const agent = store.aiAgents[0];
    const grp = store.conversations[0];
    setAgentRuntimeConfig('t_one', agent.id, {
      liveReplyConfig: {
        maxResponsesPerMinute: 2, // Strict limit to test deferral!
        minDelayBetweenResponsesMs: 0,
        maxConcurrentPerGroup: 1,
        maxGroupContextMessages: 10,
        maxProcessingDurationMs: 10_000,
        cooldownSeconds: 0,
        quoteOriginalMessage: true,
      },
    });

    const m1 = makeMsg({ externalMessageId: 'burst_1', senderName: 'Ali', content: 'First message' });
    const m2 = makeMsg({ externalMessageId: 'burst_2', senderName: 'Mona', content: 'Second message' });
    const m3 = makeMsg({ externalMessageId: 'burst_3', senderName: 'Tarek', content: 'Third message' });

    const r1 = enqueueGroupLiveReplyJob({ tenantId: 't_one', sessionId: 'wa_one', agent, conversation: grp, message: m1 });
    const r1Dup = enqueueGroupLiveReplyJob({ tenantId: 't_one', sessionId: 'wa_one', agent, conversation: grp, message: m1 });
    const r2 = enqueueGroupLiveReplyJob({ tenantId: 't_one', sessionId: 'wa_one', agent, conversation: grp, message: m2 });
    const r3 = enqueueGroupLiveReplyJob({ tenantId: 't_one', sessionId: 'wa_one', agent, conversation: grp, message: m3 });

    assert.equal(r1.enqueued, true);
    assert.equal(r1Dup.enqueued, false);
    assert.equal(r1Dup.duplicate, true, 'Duplicate incoming event must NOT create a second job');
    assert.equal(r2.enqueued, true);
    assert.equal(r3.enqueued, true);

    const executedOrder: string[] = [];
    let connected = false; // Simulate temporary WhatsApp disconnect first!

    const runnerDeps = {
      store,
      saveStore: () => undefined,
      auditLogger: () => undefined,
      isTenantConnected: () => connected,
      executeJob: async ({ job }: { job: { externalMessageId: string } }) => {
        executedOrder.push(job.externalMessageId);
        return { reply: 'ok', outgoingStatus: 'sent', totalDurationMs: 5 };
      },
    };

    // While disconnected, jobs remain pending (never dropped!)
    const discSummary = await processDueGroupLiveReplyJobs(runnerDeps, { tenantId: 't_one' });
    assert.equal(discSummary.completed, 0);
    assert.equal(listGroupLiveReplyJobs('t_one', 'pending').length, 3);

    // Simulate Cloud Run restart while jobs are pending -> jobs remain intact and ready!
    snapshotAndRestoreGroupLiveReplyForTests();
    for (const j of listGroupLiveReplyJobs('t_one', 'pending')) {
      j.nextRunAt = new Date(Date.now() - 1000).toISOString();
    }

    // Reconnect and drain: rate limit = 2/min allows 2 jobs and keeps the 3rd durably pending!
    connected = true;
    await processDueGroupLiveReplyJobs(runnerDeps, { tenantId: 't_one' });
    await processDueGroupLiveReplyJobs(runnerDeps, { tenantId: 't_one' });
    const thirdPass = await processDueGroupLiveReplyJobs(runnerDeps, { tenantId: 't_one' });

    assert.deepEqual(executedOrder, ['burst_1', 'burst_2'], 'Must respect FIFO ordering and rate limit = 2/min');
    assert.equal(thirdPass.deferred >= 1, true, '3rd job must stay durably deferred instead of being dropped');
    assert.equal(listGroupLiveReplyJobs('t_one', 'pending').length, 1);
    assert.equal(listGroupLiveReplyJobs('t_two').length, 0, 'Tenant jobs must stay strictly isolated');
  });

  it('5. rapid group replies are NOT cancelled by outgoingDispatcher private-inbox stale watermark', async () => {
    const store = makeStore();
    const grp = store.conversations[0];
    grp.inboundSequence = 5;
    grp.lastInboundMessageId = 'latest_inbound_5';

    const sent: string[] = [];
    const dispatcher = createOutgoingDispatcher({
      getStore: () => store,
      saveStore: () => undefined,
      transportSend: async (_tid, _jid, content) => {
        sent.push(content);
        return { sent: true, status: 'sent', messageId: `wa_${sent.length}` };
      },
      isTenantConnected: () => true,
      getTenantSessionStatus: () => 'Connected',
    });

    const res = await dispatcher.enqueueAndWait({
      tenantId: 't_one',
      conversationId: grp.id,
      content: 'Reply to earlier group message #3',
      origin: 'ai',
      senderType: 'ai',
      senderName: 'Nora',
      expectedInboundSequence: 3, // Older than current inboundSequence (5) — must STILL send in groups!
      triggerInboundMessageId: 'older_inbound_3',
      quotedMessageId: 'older_inbound_3',
    });

    assert.equal(res.cancelled, false);
    assert.deepEqual(sent, ['Reply to earlier group message #3']);

    // Private inbox STILL cancels stale AI replies as regression safeguard
    const priv = store.conversations[1];
    priv.inboundSequence = 5;
    priv.lastInboundMessageId = 'priv_5';
    const privRes = await dispatcher.enqueueAndWait({
      tenantId: 't_one',
      conversationId: priv.id,
      content: 'Stale private reply',
      origin: 'ai',
      senderType: 'ai',
      senderName: 'Nora',
      expectedInboundSequence: 3,
      triggerInboundMessageId: 'priv_3',
    });
    assert.equal(privRes.cancelled, true, 'Private conversation stale watermark regression must remain intact');
  });

  it('6. HTTP API saves live_reply, preserves existing policies, validates invalid policy, and serves tenant-scoped logs', async () => {
    const store = makeStore();
    const { app } = createCrmApp({
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => ({}),
      sessionSecret: 'test-session-secret-0123456789abcdef',
      bootstrapSecret: 'test-bootstrap-secret-0123456789abcdef',
      nodeEnv: 'test',
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}/api/v1`;

    try {
      const setup = await fetch(`${base}/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupSecret: 'test-bootstrap-secret-0123456789abcdef',
          companyName: 'Live Reply Co',
          name: 'Admin',
          email: 'admin@livereply.test',
          password: 'StrongPassword123!',
        }),
      });
      assert.equal(setup.status, 201);
      const { token } = (await setup.json()) as { token: string };
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

      // Create an agent with live_reply
      const createRes = await fetch(`${base}/ai/agents`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Group Live Bot', groupPolicy: 'live_reply' }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as { agent: AIAgent };
      assert.equal(created.agent.groupPolicy, 'live_reply');

      // Invalid policy rejected with 400
      const badPatch = await fetch(`${base}/ai/agents/${created.agent.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ groupPolicy: 'invalid_policy' }),
      });
      assert.equal(badPatch.status, 400);

      // Save liveReplyConfig via runtime-config
      const cfgRes = await fetch(`${base}/ai/v2/agents/${created.agent.id}/runtime-config`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          enabledChannels: ['whatsapp_private', 'whatsapp_group'],
          liveReplyConfig: {
            maxResponsesPerMinute: 6,
            minDelayBetweenResponsesMs: 2500,
            maxConcurrentPerGroup: 1,
            maxGroupContextMessages: 16,
            maxProcessingDurationMs: 20000,
            cooldownSeconds: 5,
            quoteOriginalMessage: true,
          },
        }),
      });
      assert.equal(cfgRes.status, 200);
      const cfgData = (await cfgRes.json()) as { config: { liveReplyConfig: { maxResponsesPerMinute: number } } };
      assert.equal(cfgData.config.liveReplyConfig.maxResponsesPerMinute, 6);

      // Tenant-scoped logs and jobs endpoints return 200
      const logsRes = await fetch(`${base}/ai/v2/group-live-reply/logs`, { headers });
      const jobsRes = await fetch(`${base}/ai/v2/group-live-reply/jobs`, { headers });
      assert.equal(logsRes.status, 200);
      assert.equal(jobsRes.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
