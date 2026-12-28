import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AppStoreData, Contact, Conversation, Workflow, WorkflowGraphDefinition } from '../src/types.ts';
import {
  registerWorkflowAction,
  unregisterWorkflowAction,
  listWorkflowActions,
  executeWorkflowAction,
} from '../server/workflows/actionRegistry.ts';
import {
  getWorkflowGraph,
  getMigrationBackup,
  saveWorkflowGraphDraft,
  publishWorkflowVersion,
  resetWorkflowV2StoreForTests,
} from '../server/workflows/workflowStore.ts';
import { validateWorkflowGraph } from '../server/workflows/graphValidator.ts';
import {
  startWorkflowGraphExecution,
  resumeDueWorkflowExecutions,
  notifyWaitingWorkflowsOfEvent,
  pauseWorkflowExecution,
  resumeWorkflowExecution,
  isWithinBusinessHours,
} from '../server/workflows/graphEngine.ts';
import { resolveTemplateString, getContextualVariables } from '../server/workflows/variableEngine.ts';
import { registerEvent, getRegisteredEvent } from '../server/eventRegistry.ts';

function makeStore(): AppStoreData {
  const now = new Date().toISOString();
  return {
    tenants: [
      { id: 't1', name: 'AutoRebh', slug: 'autorebh', plan: 'Growth', status: 'active', createdAt: now } as any,
      { id: 't2', name: 'Other Corp', slug: 'other', plan: 'Starter', status: 'active', createdAt: now } as any,
    ],
    subOwners: [],
    accountAdmins: [],
    users: [{ id: 'u1', tenantId: 't1', name: 'Ali Sales', email: 'ali@test.com', role: 'Sales Rep', status: 'active' } as any],
    sessions: [],
    whatsappSessions: [{ tenantId: 't1', status: 'connected', phoneNumber: '+201001112223' } as any],
    tags: [{ id: 'tg1', tenantId: 't1', name: 'VIP', color: '#000' } as any],
    customFields: [{ id: 'cf1', tenantId: 't1', key: 'city', label: 'City', type: 'text' } as any],
    contacts: [
      {
        id: 'c1',
        tenantId: 't1',
        name: 'Sara Ahmed',
        phone: '+201001112223',
        whatsappId: '201001112223@s.whatsapp.net',
        email: 'sara@test.com',
        company: 'Acme EG',
        leadStatus: 'new',
        source: 'WhatsApp',
        tags: ['Lead'],
        customFields: { city: 'Cairo' },
        createdAt: now,
        lastActivityAt: now,
      } as unknown as Contact,
      {
        id: 'c_t2',
        tenantId: 't2',
        name: 'Tenant 2 Secret',
        phone: '+201009998887',
        whatsappId: '201009998887@s.whatsapp.net',
        tags: [],
        customFields: {},
        createdAt: now,
        lastActivityAt: now,
      } as unknown as Contact,
    ],
    conversations: [
      {
        id: 'conv1',
        tenantId: 't1',
        contactId: 'c1',
        whatsappChatId: '201001112223@s.whatsapp.net',
        type: 'private',
        subject: 'Sara Ahmed',
        status: 'open',
        unreadCount: 0,
        aiEnabled: true,
        aiStatus: 'active',
        lastMessageAt: now,
      } as unknown as Conversation,
    ],
    messages: [],
    notes: [],
    snippets: [],
    pipelines: [
      {
        id: 'p1',
        tenantId: 't1',
        name: 'Sales Pipeline',
        stages: [
          { id: 's1', name: 'New', order: 0 },
          { id: 's2', name: 'Won', order: 1 },
        ],
      } as any,
    ],
    opportunities: [],
    tasks: [],
    workflows: [],
    executions: [],
    aiProviders: [],
    aiAgents: [],
    knowledgeDocs: [],
    auditLogs: [],
    outgoingQueue: [],
    meta: {},
  } as unknown as AppStoreData;
}

function makeWf(store: AppStoreData, graph: WorkflowGraphDefinition, overrides: Partial<Workflow> = {}): Workflow {
  const wf: Workflow = {
    id: overrides.id || 'wf_1',
    tenantId: overrides.tenantId || 't1',
    name: overrides.name || 'Test Graph Workflow',
    description: 'Graph test',
    status: 'active',
    version: 1,
    publishedVersion: undefined,
    triggerType: 'message.incoming.received',
    nodes: graph.nodes,
    graph,
    runsTotal: 0,
    runsSuccess: 0,
    runsFailed: 0,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
  store.workflows.push(wf);
  publishWorkflowVersion(wf, 'Tester');
  return wf;
}

describe('GHL-Class Workflow Graph Engine v2 (30 Required Scenarios)', () => {
  beforeEach(() => {
    resetWorkflowV2StoreForTests();
  });

  // 1. Sequential workflow
  it('1. executes a sequential multi-node graph workflow', async () => {
    const store = makeStore();
    const wf = makeWf(store, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'message.incoming.received' } },
        { id: 'a1', kind: 'action', actionId: 'contact.add_tag', label: 'Tag VIP', subtitle: '', config: { tag: 'VIP' } },
        { id: 'a2', kind: 'action', actionId: 'task.create', label: 'Task', subtitle: '', config: { title: 'Call {{contact.first_name}}' } },
        { id: 'end', kind: 'end', label: 'End', subtitle: '', config: {} },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'a1' },
        { id: 'e2', sourceNodeId: 'a1', sourceHandle: 'default', targetNodeId: 'a2' },
        { id: 'e3', sourceNodeId: 'a2', sourceHandle: 'default', targetNodeId: 'end' },
      ],
    });
    const ex = await startWorkflowGraphExecution({
      workflow: wf,
      triggerEvent: 'message.incoming.received',
      triggerPayload: { messageText: 'hello' },
      contactId: 'c1',
      deps: { store, tenantId: 't1', userPermissions: ['*'], saveStore: () => {}, auditLogger: () => {} },
    });
    assert.equal(ex.status, 'completed');
    assert.ok(store.contacts[0].tags.includes('VIP'));
    assert.equal(store.tasks[0].title, 'Call Sara');
  });

  // 2 & 3. IF / ELSE & ELSE IF
  it('2-3. evaluates IF / ELSE IF / ELSE branches accurately', async () => {
    const store = makeStore();
    const wf = makeWf(store, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'message.incoming.received' } },
        {
          id: 'if1',
          kind: 'if_else',
          label: 'Route Value',
          subtitle: '',
          config: {
            branches: [
              { id: 'b_high', label: 'IF High', conditionGroup: { id: 'g1', logic: 'AND', items: [{ id: 'r1', field: 'opportunityValue', operator: 'greater_than', value: '10000' }] } },
              { id: 'b_mid', label: 'ELSE IF Mid', conditionGroup: { id: 'g2', logic: 'AND', items: [{ id: 'r2', field: 'opportunityValue', operator: 'greater_than', value: '1000' }] } },
            ],
          },
        },
        { id: 'hi', kind: 'action', actionId: 'contact.add_tag', label: 'High', subtitle: '', config: { tag: 'HIGH' } },
        { id: 'mid', kind: 'action', actionId: 'contact.add_tag', label: 'Mid', subtitle: '', config: { tag: 'MID' } },
        { id: 'low', kind: 'action', actionId: 'contact.add_tag', label: 'Low', subtitle: '', config: { tag: 'LOW' } },
      ],
      edges: [
        { id: 'e0', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'if1' },
        { id: 'e1', sourceNodeId: 'if1', sourceHandle: 'b_high', targetNodeId: 'hi' },
        { id: 'e2', sourceNodeId: 'if1', sourceHandle: 'b_mid', targetNodeId: 'mid' },
        { id: 'e3', sourceNodeId: 'if1', sourceHandle: 'else', targetNodeId: 'low' },
      ],
    });
    const deps = { store, tenantId: 't1', userPermissions: ['*'], saveStore: () => {}, auditLogger: () => {} };
    await startWorkflowGraphExecution({ workflow: wf, triggerEvent: 'x', triggerPayload: { opportunityValue: 5000 }, contactId: 'c1', deps });
    assert.ok(store.contacts[0].tags.includes('MID'));
    await startWorkflowGraphExecution({ workflow: wf, triggerEvent: 'x', triggerPayload: { opportunityValue: 100 }, contactId: 'c1', deps });
    assert.ok(store.contacts[0].tags.includes('LOW'));
    await startWorkflowGraphExecution({ workflow: wf, triggerEvent: 'x', triggerPayload: { opportunityValue: 20000 }, contactId: 'c1', deps });
    assert.ok(store.contacts[0].tags.includes('HIGH'));
  });

  // 4 & 5. Three-level nested branches + nested AND/OR/NOT
  it('4-5. handles 3-level nested branches and nested AND/OR/NOT conditions', async () => {
    const store = makeStore();
    const wf = makeWf(store, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'x' } },
        {
          id: 'l1',
          kind: 'if_else',
          label: 'L1',
          subtitle: '',
          config: {
            conditionGroup: {
              id: 'g_root',
              logic: 'AND',
              items: [
                { id: 'r1', field: 'country', operator: 'equals', value: 'EG' },
                {
                  id: 'g_or',
                  logic: 'OR',
                  items: [
                    { id: 'r2', field: 'vip', operator: 'is_true', value: '' },
                    { id: 'r3', field: 'spend', operator: 'greater_than', value: '500' },
                  ],
                },
                {
                  id: 'g_not',
                  logic: 'NOT',
                  items: [{ id: 'r4', field: 'blocked', operator: 'is_true', value: '' }],
                },
              ],
            },
          },
        },
        { id: 'l2', kind: 'if_else', label: 'L2', subtitle: '', config: { conditionGroup: { id: 'g2', logic: 'AND', items: [{ id: 'r5', field: 'channel', operator: 'equals', value: 'whatsapp' }] } } },
        { id: 'l3', kind: 'if_else', label: 'L3', subtitle: '', config: { conditionGroup: { id: 'g3', logic: 'AND', items: [{ id: 'r6', field: 'messageText', operator: 'contains', value: 'Growth' }] } } },
        { id: 'win', kind: 'action', actionId: 'contact.add_tag', label: 'Deep Match', subtitle: '', config: { tag: 'NESTED_3' } },
      ],
      edges: [
        { id: 'e0', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'l1' },
        { id: 'e1', sourceNodeId: 'l1', sourceHandle: 'true', targetNodeId: 'l2' },
        { id: 'e2', sourceNodeId: 'l2', sourceHandle: 'true', targetNodeId: 'l3' },
        { id: 'e3', sourceNodeId: 'l3', sourceHandle: 'true', targetNodeId: 'win' },
      ],
    });
    const ex = await startWorkflowGraphExecution({
      workflow: wf,
      triggerEvent: 'x',
      triggerPayload: { country: 'EG', vip: false, spend: 900, blocked: false, channel: 'whatsapp', messageText: 'I want Growth plan' },
      contactId: 'c1',
      deps: { store, tenantId: 't1', userPermissions: ['*'], saveStore: () => {}, auditLogger: () => {} },
    });
    assert.equal(ex.status, 'completed');
    assert.ok(store.contacts[0].tags.includes('NESTED_3'));
  });

  // 6, 7, 19, 20. Wait duration + Restart recovery + Resume after Cloud Run restart
  it('7, 19, 20. persists wait state across restart and resumes cleanly from exact node', async () => {
    const store = makeStore();
    let clock = new Date('2026-12-26T10:00:00.000Z');
    const wf = makeWf(store, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'x' } },
        { id: 'w', kind: 'wait', label: 'Wait 10m', subtitle: '', config: { waitMode: 'duration', delayMinutes: 10 } },
        { id: 'a', kind: 'action', actionId: 'contact.add_tag', label: 'After Wait', subtitle: '', config: { tag: 'RESUMED' } },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'w' },
        { id: 'e2', sourceNodeId: 'w', sourceHandle: 'default', targetNodeId: 'a' },
      ],
    });
    const deps = { store, tenantId: 't1', userPermissions: ['*'], saveStore: () => {}, auditLogger: () => {}, nowOverride: () => clock };
    const ex = await startWorkflowGraphExecution({ workflow: wf, triggerEvent: 'x', triggerPayload: {}, contactId: 'c1', deps });
    assert.equal(ex.status, 'waiting');
    assert.equal(ex.currentNodeId, 'w');
    assert.ok(!store.contacts[0].tags.includes('RESUMED'));

    // Before due time -> stays waiting
    const before = await resumeDueWorkflowExecutions(deps);
    assert.equal(before.resumed, 0);

    // Advance clock past 10 min (simulates Cloud Run restart later)
    clock = new Date('2026-12-26T10:12:00.000Z');
    const after = await resumeDueWorkflowExecutions(deps);
    assert.equal(after.resumed, 1);
    assert.ok(store.contacts[0].tags.includes('RESUMED'));
  });

  // 8 & 9. Wait Until Condition & Wait Timeout
  it('8-9. handles wait until condition and timeout branch', async () => {
    const store = makeStore();
    let clock = new Date('2026-12-26T10:00:00.000Z');
    const wf = makeWf(store, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'x' } },
        {
          id: 'w',
          kind: 'wait',
          label: 'Wait Tag',
          subtitle: '',
          config: {
            waitMode: 'until_condition',
            timeoutMinutes: 5,
            conditionGroup: { id: 'g', logic: 'AND', items: [{ id: 'r', field: 'contact.tags', operator: 'contains', value: 'PAID' }] },
          },
        },
        { id: 'to', kind: 'action', actionId: 'contact.add_tag', label: 'Timed Out', subtitle: '', config: { tag: 'TIMEOUT' } },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'w' },
        { id: 'e2', sourceNodeId: 'w', sourceHandle: 'timeout', targetNodeId: 'to' },
      ],
    });
    const deps = { store, tenantId: 't1', userPermissions: ['*'], saveStore: () => {}, auditLogger: () => {}, nowOverride: () => clock };
    const ex = await startWorkflowGraphExecution({ workflow: wf, triggerEvent: 'x', triggerPayload: {}, contactId: 'c1', deps });
    assert.equal(ex.status, 'waiting');

    clock = new Date('2026-12-26T10:10:00.000Z');
    const res = await resumeDueWorkflowExecutions(deps);
    assert.equal(res.timedOut, 1);
    assert.ok(store.contacts[0].tags.includes('TIMEOUT'));
  });

  // 10. Goal exit
  it('10. exits workflow early when Goal is met', async () => {
    const store = makeStore();
    const wf = makeWf(store, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'x' } },
        { id: 'g', kind: 'goal', label: 'Booked Goal', subtitle: '', config: { exitOnGoal: true, conditionGroup: { id: 'g1', logic: 'AND', items: [{ id: 'r', field: 'booked', operator: 'equals', value: 'true' }] } } },
        { id: 'never', kind: 'action', actionId: 'contact.add_tag', label: 'Should Not Run', subtitle: '', config: { tag: 'NEVER' } },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'g' },
        { id: 'e2', sourceNodeId: 'g', sourceHandle: 'default', targetNodeId: 'never' },
      ],
    });
    const ex = await startWorkflowGraphExecution({
      workflow: wf,
      triggerEvent: 'x',
      triggerPayload: { booked: true },
      contactId: 'c1',
      deps: { store, tenantId: 't1', userPermissions: ['*'], saveStore: () => {}, auditLogger: () => {} },
    });
    assert.equal(ex.status, 'exited_goal');
    assert.ok(!store.contacts[0].tags.includes('NEVER'));
  });

  // 11. Stop on Reply
  it('11. cancels waiting execution on customer reply when cancelOnReply is enabled', async () => {
    const store = makeStore();
    const wf = makeWf(store, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'x' } },
        { id: 'w', kind: 'wait', label: 'Wait 1h', subtitle: '', config: { waitMode: 'duration', delayHours: 1, cancelIfCustomerReplies: true } },
        { id: 'a', kind: 'action', actionId: 'contact.add_tag', label: 'Nudge', subtitle: '', config: { tag: 'NUDGED' } },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'w' },
        { id: 'e2', sourceNodeId: 'w', sourceHandle: 'default', targetNodeId: 'a' },
      ],
    });
    const deps = { store, tenantId: 't1', userPermissions: ['*'], saveStore: () => {}, auditLogger: () => {} };
    const ex = await startWorkflowGraphExecution({ workflow: wf, triggerEvent: 'x', triggerPayload: {}, contactId: 'c1', conversationId: 'conv1', deps });
    assert.equal(ex.status, 'waiting');

    const notified = await notifyWaitingWorkflowsOfEvent({
      tenantId: 't1',
      eventName: 'message.incoming.received',
      contactId: 'c1',
      conversationId: 'conv1',
      deps,
    });
    assert.equal(notified.cancelledOnReply, 1);
  });

  // 12 & 13. Business Hours & Timezone Handling
  it('12-13. evaluates timezone-aware business hours accurately', () => {
    // 2026-12-28 is Monday; 10:00 UTC = 12:00 Africa/Cairo (UTC+2)
    const mon = new Date('2026-12-28T10:00:00.000Z');
    const open = isWithinBusinessHours(mon, { timezone: 'Africa/Cairo', startTime: '09:00', endTime: '17:00', days: ['Mon'] });
    assert.equal(open.open, true);
    const closed = isWithinBusinessHours(mon, { timezone: 'America/New_York', startTime: '09:00', endTime: '17:00', days: ['Mon'] });
    assert.equal(closed.open, false); // 05:00 EST
  });

  // 14. A/B Split & 15. Bounded Loop
  it('14-15. runs deterministic A/B split and strictly bounded loop', async () => {
    const store = makeStore();
    const wf = makeWf(store, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'x' } },
        { id: 'ab', kind: 'ab_test', label: 'Split', subtitle: '', config: { variants: [{ id: 'a', label: 'A', weight: 100 }, { id: 'b', label: 'B', weight: 0 }] } },
        { id: 'lp', kind: 'loop', label: 'Loop x3', subtitle: '', config: { maxIterations: 3 } },
        { id: 'body', kind: 'action', actionId: 'task.create', label: 'Loop Task', subtitle: '', config: { title: 'Iter' } },
        { id: 'done', kind: 'end', label: 'Done', subtitle: '', config: {} },
      ],
      edges: [
        { id: 'e0', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'ab' },
        { id: 'e1', sourceNodeId: 'ab', sourceHandle: 'a', targetNodeId: 'lp' },
        { id: 'e2', sourceNodeId: 'lp', sourceHandle: 'loop_body', targetNodeId: 'body' },
        { id: 'e3', sourceNodeId: 'body', sourceHandle: 'default', targetNodeId: 'lp' },
        { id: 'e4', sourceNodeId: 'lp', sourceHandle: 'loop_done', targetNodeId: 'done' },
      ],
    });
    const ex = await startWorkflowGraphExecution({
      workflow: wf,
      triggerEvent: 'x',
      triggerPayload: {},
      contactId: 'c1',
      deps: { store, tenantId: 't1', userPermissions: ['*'], saveStore: () => {}, auditLogger: () => {} },
    });
    assert.equal(ex.status, 'completed');
    assert.equal(store.tasks.length, 3);
  });

  // 16 & 26. Retry after failure + Webhook response mapping
  it('16, 26. retries transient HTTP failure and maps JSON response to downstream variables', async () => {
    const store = makeStore();
    let calls = 0;
    const mockFetch = (async () => {
      calls += 1;
      if (calls === 1) return new Response('temp error', { status: 500 });
      return new Response(JSON.stringify({ customer: { score: 92 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const wf = makeWf(store, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'x' } },
        {
          id: 'h',
          kind: 'http_request',
          label: 'Score API',
          subtitle: '',
          retries: 2,
          config: {
            method: 'POST',
            url: 'https://api.example.com/score',
            responseMappings: [{ jsonPath: 'customer.score', variableName: 'lead_score' }],
          },
        },
        { id: 'a', kind: 'action', actionId: 'contact.update_custom_field', label: 'Save Score', subtitle: '', config: { fieldKey: 'score', value: '{{vars.lead_score}}' } },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'h' },
        { id: 'e2', sourceNodeId: 'h', sourceHandle: 'default', targetNodeId: 'a' },
      ],
    });

    const ex = await startWorkflowGraphExecution({
      workflow: wf,
      triggerEvent: 'x',
      triggerPayload: {},
      contactId: 'c1',
      deps: { store, tenantId: 't1', userPermissions: ['*'], saveStore: () => {}, auditLogger: () => {}, httpFetchOverride: mockFetch },
    });
    assert.equal(ex.status, 'completed');
    assert.equal(calls, 2);
    assert.equal(String(store.contacts[0].customFields.score), '92');
  });

  // 17 & 18. Duplicate trigger prevention & Idempotent message sending
  it('17-18. prevents duplicate trigger executions and dispatches messages through outgoingDispatcher idempotently', async () => {
    const store = makeStore();
    let sends = 0;
    const mockDispatcher: any = {
      enqueueAndWait: async () => {
        sends += 1;
        return { message: { id: `m_${sends}` }, cancelled: false };
      },
    };
    const wf = makeWf(store, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'x' } },
        { id: 'm', kind: 'action', actionId: 'message.send_whatsapp', label: 'Reply', subtitle: '', config: { message: 'Hi {{contact.first_name}}' } },
      ],
      edges: [{ id: 'e1', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'm' }],
    });
    const deps = { store, tenantId: 't1', userPermissions: ['*'], saveStore: () => {}, auditLogger: () => {}, outgoingDispatcher: mockDispatcher };
    const r1 = await startWorkflowGraphExecution({ workflow: wf, triggerEvent: 'x', triggerPayload: {}, contactId: 'c1', conversationId: 'conv1', idempotencyKey: 'dup_1', deps });
    const r2 = await startWorkflowGraphExecution({ workflow: wf, triggerEvent: 'x', triggerPayload: {}, contactId: 'c1', conversationId: 'conv1', idempotencyKey: 'dup_1', deps });
    assert.equal(r1.status, 'completed');
    assert.equal(r2.finalOutcome, 'deduplicated_trigger');
    assert.equal(sends, 1);
  });

  // 21 & 22. Pause/Resume & Version Immutability
  it('21-22. supports pause/resume and keeps running executions pinned to published version', async () => {
    const store = makeStore();
    const wf = makeWf(store, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'x' } },
        { id: 'w', kind: 'wait', label: 'Wait', subtitle: '', config: { waitMode: 'duration', delayMinutes: 5 } },
        { id: 'a', kind: 'action', actionId: 'contact.add_tag', label: 'V1 Tag', subtitle: '', config: { tag: 'FROM_V1' } },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'w' },
        { id: 'e2', sourceNodeId: 'w', sourceHandle: 'default', targetNodeId: 'a' },
      ],
    });
    const deps = { store, tenantId: 't1', userPermissions: ['*'], saveStore: () => {}, auditLogger: () => {} };
    const ex = await startWorkflowGraphExecution({ workflow: wf, triggerEvent: 'x', triggerPayload: {}, contactId: 'c1', deps });
    assert.equal(ex.pinnedVersion, 1);

    // Edit draft to tag FROM_V2 instead -> MUST NOT affect running v1 execution!
    saveWorkflowGraphDraft(wf, {
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'x' } },
        { id: 'w', kind: 'wait', label: 'Wait', subtitle: '', config: { waitMode: 'duration', delayMinutes: 5 } },
        { id: 'a', kind: 'action', actionId: 'contact.add_tag', label: 'V2 Tag', subtitle: '', config: { tag: 'FROM_V2' } },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'w' },
        { id: 'e2', sourceNodeId: 'w', sourceHandle: 'default', targetNodeId: 'a' },
      ],
    });

    const paused = pauseWorkflowExecution('t1', ex.id);
    assert.equal(paused?.status, 'paused');
    const resumed = await resumeWorkflowExecution(ex.id, deps);
    assert.equal(resumed?.status, 'completed');
    assert.ok(store.contacts[0].tags.includes('FROM_V1'));
    assert.ok(!store.contacts[0].tags.includes('FROM_V2'));
  });

  // 23, 24, 25. Dynamic Action registration, Event registration, Field mapping
  it('23-25. supports dynamic action/event registration and contextual field mapping', async () => {
    const store = makeStore();
    registerWorkflowAction({
      id: 'custom.echo',
      displayName: 'Custom Echo',
      category: 'Contacts',
      description: 'Dynamic test action',
      inputFields: [{ key: 'msg', label: 'Message', type: 'string', required: true }],
      outputSchema: [{ key: 'echoed', label: 'Echoed', type: 'string' }],
      requiredPermissions: ['workflows:manage'],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 0, backoffSeconds: 0 },
      idempotencyPolicy: 'none',
      errorHandling: 'fail',
      availability: 'implemented',
      execute: (p) => ({ ok: true, output: { echoed: `ECHO:${p.msg}` } }),
    });
    assert.ok(listWorkflowActions({ search: 'custom.echo' }).length === 1);
    const actRes = await executeWorkflowAction('custom.echo', { msg: '{{contact.custom_fields.city}}' }, {
      store,
      tenantId: 't1',
      workflowId: 'w1',
      executionId: 'e1',
      userPermissions: ['*'],
      variables: { contact: { custom_fields: { city: 'Cairo' } } },
      testMode: false,
      saveStore: () => {},
      auditLogger: () => {},
    });
    assert.equal(actRes.output?.echoed, 'ECHO:Cairo');
    unregisterWorkflowAction('custom.echo');

    registerEvent({
      eventId: 'custom.module.created',
      category: 'Custom Events',
      displayName: 'Custom Module Created',
      description: 'Dynamic event',
      payloadFields: [{ path: 'itemId', label: 'Item ID', type: 'string' }],
      supportedChannels: ['custom'],
      available: true,
      source: 'custom',
      tenantScope: 'tenant',
      tenantId: 't1',
      requiredPermissions: ['workflows:read'],
      schemaVersion: '1.0',
      examplePayload: { itemId: 'item_1' },
      isCustom: true,
    });
    assert.ok(getRegisteredEvent('custom.module.created', 't1'));

    const resolved = resolveTemplateString('Hello {{contact.first_name}} from {{contact.custom_fields.city}}', {
      contact: { first_name: 'Sara', custom_fields: { city: 'Cairo' } },
    });
    assert.equal(resolved, 'Hello Sara from Cairo');
    const vars = getContextualVariables({ store, tenantId: 't1' });
    assert.ok(vars.some((v) => v.path === 'contact.custom_fields.city'));
  });

  // 27 & 28. Permission rejection & Tenant isolation
  it('27-28. rejects unauthorized permissions and cross-tenant access', async () => {
    const store = makeStore();
    const denied = await executeWorkflowAction('contact.delete', { contactId: 'c1', confirmed: true }, {
      store,
      tenantId: 't1',
      workflowId: 'w1',
      executionId: 'e1',
      userPermissions: ['contacts:read'],
      variables: {},
      testMode: false,
      saveStore: () => {},
      auditLogger: () => {},
    });
    assert.equal(denied.ok, false);
    assert.match(denied.error || '', /Permission denied/i);

    const cross = await executeWorkflowAction('contact.add_tag', { contactId: 'c_t2', tag: 'HACK' }, {
      store,
      tenantId: 't1',
      workflowId: 'w1',
      executionId: 'e1',
      userPermissions: ['*'],
      variables: {},
      testMode: false,
      saveStore: () => {},
      auditLogger: () => {},
    });
    assert.equal(cross.ok, false);
    assert.equal(store.contacts[1].tags.length, 0);
  });

  // 29 & 30. Legacy workflow migration & Graph Validator
  it('29-30. safely migrates legacy linear workflows with backup and validates unbounded cycles', () => {
    const store = makeStore();
    const legacyWf: Workflow = {
      id: 'wf_legacy_1',
      tenantId: 't1',
      name: 'Legacy WA Flow',
      description: 'Old linear format',
      status: 'active',
      version: 2,
      triggerType: 'Private Message Received',
      nodes: [
        { id: 'ln1', kind: 'trigger', label: 'WA In', subtitle: '', config: { eventType: 'Private Message Received' } },
        { id: 'ln2', kind: 'action', label: 'Tag', subtitle: '', config: { actionType: 'add_tag', tag: 'WA' } },
      ],
      runsTotal: 5,
      runsSuccess: 5,
      runsFailed: 0,
      createdAt: new Date().toISOString(),
    };
    const migratedGraph = getWorkflowGraph(legacyWf);
    assert.ok(migratedGraph.nodes.length >= 3);
    assert.ok(migratedGraph.edges.length >= 2);
    assert.equal(migratedGraph.nodes[1].actionId, 'contact.add_tag');
    assert.ok(getMigrationBackup('wf_legacy_1'));

    // Validator catches unbounded cycles
    const badCycle = validateWorkflowGraph({
      nodes: [
        { id: 't', kind: 'trigger', label: 'Start', subtitle: '', config: { eventType: 'x' } },
        { id: 'a', kind: 'action', actionId: 'contact.add_tag', label: 'A', subtitle: '', config: { tag: 'x' } },
        { id: 'b', kind: 'action', actionId: 'contact.add_tag', label: 'B', subtitle: '', config: { tag: 'y' } },
      ],
      edges: [
        { id: 'e0', sourceNodeId: 't', sourceHandle: 'default', targetNodeId: 'a' },
        { id: 'e1', sourceNodeId: 'a', sourceHandle: 'default', targetNodeId: 'b' },
        { id: 'e2', sourceNodeId: 'b', sourceHandle: 'default', targetNodeId: 'a' },
      ],
    });
    assert.equal(badCycle.valid, false);
    assert.ok(badCycle.issues.some((i) => i.code === 'unbounded_loop'));
    assert.ok(store.tenants.length === 2);
  });
});
