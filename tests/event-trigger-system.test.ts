import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it, beforeEach } from 'node:test';
import type { AppStoreData, Workflow } from '../src/types.ts';
import {
  evaluateConditionGroup,
  getByJsonPath,
  inferPayloadSchema,
  setByJsonPath,
} from '../server/conditionEngine.ts';
import {
  TRIGGER_LIBRARY_CATEGORIES,
  detectMessageContentSignals,
  evaluateWorkflowSteps,
  listRegisteredEvents,
  publishEvent,
  registerEvent,
  removeTenantCustomEvent,
  resetEventRuntimeGuards,
} from '../server/eventRegistry.ts';
import {
  createWebhookTrigger,
  handleWebhookTriggerDelivery,
  listWebhookTriggers,
  resetWebhookTriggersForTests,
  rotateWebhookSecret,
} from '../server/webhookTriggers.ts';

function makeStore(workflows: Workflow[] = []): AppStoreData {
  return {
    tenants: [
      { id: 't_a', name: 'Tenant A', plan: 'Growth', status: 'active', currency: 'EGP', timezone: 'Africa/Cairo', usersCount: 1, messagesThisMonth: 0, aiRequestsThisMonth: 0, createdAt: '' },
      { id: 't_b', name: 'Tenant B', plan: 'Growth', status: 'active', currency: 'EGP', timezone: 'Africa/Cairo', usersCount: 1, messagesThisMonth: 0, aiRequestsThisMonth: 0, createdAt: '' },
    ] as any,
    users: [],
    sessions: [],
    tags: [],
    customFields: [],
    contacts: [],
    conversations: [],
    messages: [],
    notes: [],
    pipelines: [],
    opportunities: [],
    tasks: [],
    workflows,
    executions: [],
    aiAgents: [],
    knowledgeDocs: [],
    auditLogs: [],
  };
}

function makeWorkflow(overrides: Partial<Workflow> & { id: string; tenantId: string; triggerConfig?: Record<string, any> }): Workflow {
  const triggerConfig = overrides.triggerConfig || { eventType: overrides.triggerType || 'message.incoming.received' };
  return {
    id: overrides.id,
    tenantId: overrides.tenantId,
    name: overrides.name || `WF ${overrides.id}`,
    description: 'Test workflow',
    status: overrides.status || 'active',
    version: 1,
    triggerType: overrides.triggerType || String(triggerConfig.eventType || 'message.incoming.received'),
    settings: {
      maxRetries: 2,
      retryBackoffSeconds: 5,
      backoffStrategy: 'fixed',
      stepTimeoutSeconds: 15,
      rateLimitPerMinute: 60,
      idempotencyWindowSeconds: 300,
      concurrencyLimit: 5,
      allowReentry: true,
      reentryCooldownSeconds: 0,
      timezone: 'Africa/Cairo',
      activeWindowEnabled: false,
      activeWindowStart: '09:00',
      activeWindowEnd: '21:00',
      activeDays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu'],
      deadLetterQueueEnabled: false,
      errorFallbackAction: 'notify_admin',
      ...(overrides.settings || {}),
    },
    nodes: overrides.nodes || [
      {
        id: 'n_trig',
        kind: 'trigger',
        label: 'Trigger',
        subtitle: '',
        enabled: true,
        config: triggerConfig,
      },
      {
        id: 'n_act',
        kind: 'action',
        label: 'Add Tag',
        subtitle: '',
        enabled: true,
        config: { actionType: 'add_tag', tag: 'Matched' },
      },
    ],
    runsTotal: 0,
    runsSuccess: 0,
    runsFailed: 0,
    createdAt: new Date().toISOString(),
  };
}

describe('Universal Event-Driven Trigger System (All 14 Acceptance Checks)', () => {
  beforeEach(() => {
    resetEventRuntimeGuards();
    resetWebhookTriggersForTests();
  });

  it('1. Dynamically registers a custom module event and discovers it in the Trigger Library', () => {
    const customEventId = 'inventory.stock_low';
    const def = registerEvent({
      eventId: customEventId,
      category: 'Custom Events',
      displayName: 'Low Inventory Alert',
      description: 'Triggered when SKU stock falls below threshold.',
      payloadFields: [],
      supportedChannels: ['custom'],
      available: true,
      source: 'inventory_module',
      tenantScope: 'tenant',
      tenantId: 't_a',
      requiredPermissions: ['workflows:read'],
      examplePayload: { sku: 'SKU-100', stock: 3, warehouse: { code: 'CAI-1' } },
      isCustom: true,
    });

    assert.equal(def.eventId, customEventId);
    assert.ok(def.payloadFields.some((f) => f.path === 'warehouse.code' && f.type === 'string'));
    assert.ok(def.payloadFields.some((f) => f.path === 'stock' && f.type === 'number'));

    // Visible in tenant A
    const listA = listRegisteredEvents({ tenantId: 't_a', category: 'Custom Events' });
    assert.ok(listA.events.some((e) => e.eventId === customEventId));

    // Isolated from tenant B
    const listB = listRegisteredEvents({ tenantId: 't_b', category: 'Custom Events' });
    assert.ok(!listB.events.some((e) => e.eventId === customEventId));

    // All 17 categories exist
    assert.equal(TRIGGER_LIBRARY_CATEGORIES.length, 17);

    removeTenantCustomEvent('t_a', customEventId);
  });

  it('2-6. Filters messages by channel, direction, type, keyword/content, and sender type', () => {
    const wf = makeWorkflow({
      id: 'wf_msg',
      tenantId: 't_a',
      triggerConfig: {
        eventType: 'message.incoming.received',
        channel: 'whatsapp_private',
        senderTypeFilter: 'customer',
        keywordFilter: 'سعر',
        matchMode: 'contains',
        conditionGroup: {
          id: 'g1',
          logic: 'AND',
          items: [
            { id: 'r1', field: 'direction', operator: 'equals', value: 'incoming' },
            { id: 'r2', field: 'messageType', operator: 'equals', value: 'text' },
            { id: 'r3', field: 'hasUrl', operator: 'equals', value: 'true' },
          ],
        },
      },
    });
    const store = makeStore([wf]);

    // Wrong channel (group) -> skipped
    const rGroup = publishEvent(store, {
      eventName: 'message.incoming.received',
      tenantId: 't_a',
      payload: {
        channel: 'whatsapp_group',
        direction: 'incoming',
        senderType: 'customer',
        messageType: 'text',
        messageText: 'كم سعر الباقة https://example.com',
      },
    });
    assert.equal(rGroup.executedWorkflows.length, 0);

    // Wrong sender (employee) -> skipped
    const rEmp = publishEvent(store, {
      eventName: 'message.incoming.received',
      tenantId: 't_a',
      payload: {
        channel: 'whatsapp_private',
        direction: 'incoming',
        senderType: 'employee',
        messageType: 'text',
        messageText: 'كم سعر الباقة https://example.com',
      },
    });
    assert.equal(rEmp.executedWorkflows.length, 0);

    // Wrong message type (image) -> skipped
    const rImg = publishEvent(store, {
      eventName: 'message.incoming.received',
      tenantId: 't_a',
      payload: {
        channel: 'whatsapp_private',
        direction: 'incoming',
        senderType: 'customer',
        messageType: 'image',
        messageText: 'كم سعر الباقة https://example.com',
      },
    });
    assert.equal(rImg.executedWorkflows.length, 0);

    // Exact match -> executes
    const rOk = publishEvent(store, {
      eventName: 'message.incoming.received',
      tenantId: 't_a',
      payload: {
        channel: 'whatsapp_private',
        direction: 'incoming',
        senderType: 'customer',
        messageType: 'text',
        messageText: 'كم سعر الباقة https://example.com',
      },
    });
    assert.equal(rOk.executedWorkflows.length, 1);

    // Content signal extraction check
    const sig = detectMessageContentSignals('Email me at sales@acme.com or call +201001112233 for 5 items https://acme.com');
    assert.equal(sig.hasEmail, true);
    assert.equal(sig.hasPhone, true);
    assert.equal(sig.hasUrl, true);
    assert.equal(sig.hasNumber, true);
    assert.equal(sig.language, 'en');
  });

  it('7. Evaluates nested AND / OR / NOT conditions via one unified engine (Trigger + Condition nodes)', () => {
    const nestedGroup = {
      id: 'root',
      logic: 'AND' as const,
      items: [
        {
          id: 'or_grp',
          logic: 'OR' as const,
          items: [
            { id: 'r_tag', field: 'tags', operator: 'array_contains' as const, value: 'VIP' },
            { id: 'r_val', field: 'opportunityValue', operator: 'gte' as const, value: '15000' },
          ],
        },
        {
          id: 'not_grp',
          logic: 'NOT' as const,
          items: [
            { id: 'r_spam', field: 'messageText', operator: 'matches_regex' as const, value: 'spam|lottery' },
          ],
        },
      ],
    };

    const passRes = evaluateConditionGroup(nestedGroup, {
      tags: ['New Lead'],
      opportunityValue: 20000,
      messageText: 'Need a quote please',
    });
    assert.equal(passRes.passed, true);

    const failSpam = evaluateConditionGroup(nestedGroup, {
      tags: ['VIP'],
      opportunityValue: 50000,
      messageText: 'You won the lottery!',
    });
    assert.equal(failSpam.passed, false);

    // Same engine inside workflow step evaluator
    const wf = makeWorkflow({
      id: 'wf_cond',
      tenantId: 't_a',
      nodes: [
        { id: 't', kind: 'trigger', label: 'T', subtitle: '', enabled: true, config: { eventType: 'message.incoming.received' } },
        { id: 'c', kind: 'condition', label: 'Nested Check', subtitle: '', enabled: true, config: { conditionGroup: nestedGroup, onFalseAction: 'stop' } },
      ],
    });
    const sim = evaluateWorkflowSteps(wf, { tags: ['VIP'], opportunityValue: 1000, messageText: 'Hi' });
    assert.equal(sim.steps[1].output?.matched, true);
  });

  it('8. Secures Custom Webhook Triggers (one-time secret, HMAC, replay protection, schema validation, malformed JSON)', () => {
    const store = makeStore([
      makeWorkflow({
        id: 'wf_wh',
        tenantId: 't_a',
        triggerConfig: {
          eventType: 'webhook.received',
          conditionGroup: {
            id: 'g_wh',
            logic: 'AND',
            items: [{ id: 'r_tot', field: 'orderTotal', operator: 'gte', value: '500' }],
          },
        },
      }),
    ]);

    const { trigger, secretOnce } = createWebhookTrigger('t_a', {
      name: 'Shopify Orders',
      authMode: 'hmac',
      replayWindowSeconds: 300,
      requiredFields: ['order.id', 'order.total'],
      fieldMappings: [{ sourcePath: 'order.total', targetField: 'orderTotal' }],
    });

    // Secret must NEVER appear on list queries
    const listed = listWebhookTriggers('t_a');
    assert.equal(listed.length, 1);
    assert.equal((listed[0] as any).secret, undefined);
    assert.equal((listed[0] as any).encryptedSecret, undefined);
    assert.equal(listed[0].hasSecret, true);

    const sign = (ts: string, body: string, secret: string) =>
      `sha256=${crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;

    const nowSec = String(Math.floor(Date.now() / 1000));
    const validBody = JSON.stringify({ order: { id: 'ORD-1', total: 1200 }, tenantId: 't_b' }); // spoofed tenantId ignored!

    // Invalid signature -> 401
    const badSig = handleWebhookTriggerDelivery(store, {
      webhookKey: trigger.webhookKey,
      rawBody: validBody,
      headers: { 'x-webhook-timestamp': nowSec, 'x-webhook-signature': 'sha256=deadbeef', 'x-webhook-nonce': 'n0' },
      sourceIp: '127.0.0.1',
    });
    assert.equal(badSig.httpStatus, 401);

    // Stale timestamp (replay attack) -> 401
    const oldSec = String(Math.floor(Date.now() / 1000) - 900);
    const stale = handleWebhookTriggerDelivery(store, {
      webhookKey: trigger.webhookKey,
      rawBody: validBody,
      headers: { 'x-webhook-timestamp': oldSec, 'x-webhook-signature': sign(oldSec, validBody, secretOnce) },
      sourceIp: '127.0.0.1',
    });
    assert.equal(stale.httpStatus, 401);

    // Malformed JSON -> 400
    const badJson = '{broken';
    const malformed = handleWebhookTriggerDelivery(store, {
      webhookKey: trigger.webhookKey,
      rawBody: badJson,
      headers: { 'x-webhook-timestamp': nowSec, 'x-webhook-signature': sign(nowSec, badJson, secretOnce) },
      sourceIp: '127.0.0.1',
    });
    assert.equal(malformed.httpStatus, 400);

    // Missing required field -> 400
    const missingBody = JSON.stringify({ order: { id: 'ORD-2' } });
    const missingRes = handleWebhookTriggerDelivery(store, {
      webhookKey: trigger.webhookKey,
      rawBody: missingBody,
      headers: { 'x-webhook-timestamp': nowSec, 'x-webhook-signature': sign(nowSec, missingBody, secretOnce) },
      sourceIp: '127.0.0.1',
    });
    assert.equal(missingRes.httpStatus, 400);

    // Valid signed delivery -> 200 and strictly runs under tenant t_a (ignores spoofed tenantId t_b!)
    const okRes = handleWebhookTriggerDelivery(store, {
      webhookKey: trigger.webhookKey,
      rawBody: validBody,
      headers: { 'x-webhook-timestamp': nowSec, 'x-webhook-signature': sign(nowSec, validBody, secretOnce), 'x-webhook-nonce': 'nonce_1' },
      sourceIp: '127.0.0.1',
    });
    assert.equal(okRes.httpStatus, 200);
    assert.equal(okRes.body.executedWorkflows, 1);
    assert.equal(store.executions[0].tenantId, 't_a');

    // Duplicate nonce -> 409 replay blocked
    const dupNonce = handleWebhookTriggerDelivery(store, {
      webhookKey: trigger.webhookKey,
      rawBody: validBody,
      headers: { 'x-webhook-timestamp': nowSec, 'x-webhook-signature': sign(nowSec, validBody, secretOnce), 'x-webhook-nonce': 'nonce_1' },
      sourceIp: '127.0.0.1',
    });
    assert.equal(dupNonce.httpStatus, 409);

    // Rotating secret invalidates old secret
    const rotated = rotateWebhookSecret('t_a', trigger.id);
    assert.ok(rotated && rotated.secretOnce !== secretOnce);
  });

  it('9. Supports nested custom JSON path conditions and blocks prototype pollution', () => {
    const payload = { customer: { tier: 'gold', stats: { orders: 7 } } };
    assert.equal(getByJsonPath(payload, 'customer.stats.orders'), 7);
    assert.equal(getByJsonPath(payload, '__proto__.polluted'), undefined);

    const target: Record<string, unknown> = {};
    assert.equal(setByJsonPath(target, '__proto__.polluted', true), false);
    assert.equal(({} as any).polluted, undefined);
    const schema = inferPayloadSchema(payload, 'custom');
    assert.ok(schema.some((f) => f.path === 'customer.stats.orders' && f.type === 'number'));
  });

  it('10-12. Deduplicates duplicate events, isolates tenants, and prevents outbound self-trigger loops', () => {
    const wfA = makeWorkflow({ id: 'wf_a', tenantId: 't_a', triggerConfig: { eventType: 'message.incoming.received' } });
    const wfB = makeWorkflow({ id: 'wf_b', tenantId: 't_b', triggerConfig: { eventType: 'message.incoming.received' } });
    const wfLoopSafe = makeWorkflow({ id: 'wf_loop', tenantId: 't_a', triggerConfig: { eventType: 'message.outgoing.automation_sent' } });
    const store = makeStore([wfA, wfB, wfLoopSafe]);

    // First delivery runs ONLY tenant A workflow
    const first = publishEvent(store, {
      eventName: 'message.incoming.received',
      tenantId: 't_a',
      idempotencyKey: 'dup_123',
      origin: 'customer',
      payload: { messageText: 'Hello' },
    });
    assert.equal(first.deduplicated, false);
    assert.deepEqual(first.executedWorkflows.map((w) => w.workflowId), ['wf_a']);

    // Duplicate delivery skipped
    const second = publishEvent(store, {
      eventName: 'message.incoming.received',
      tenantId: 't_a',
      idempotencyKey: 'dup_123',
      origin: 'customer',
      payload: { messageText: 'Hello' },
    });
    assert.equal(second.deduplicated, true);
    assert.equal(second.executedWorkflows.length, 0);

    // Outbound automation event blocked by loop guard
    const loopRes = publishEvent(store, {
      eventName: 'message.outgoing.automation_sent',
      tenantId: 't_a',
      origin: 'workflow',
      payload: { messageText: 'Auto reply' },
    });
    assert.equal(loopRes.executedWorkflows.length, 0);
    assert.equal(loopRes.skippedWorkflows[0]?.reason, 'loop_prevention_automation_origin');
  });

  it('13. Honestly marks unconfigured connectors unavailable (never falsely advertises)', () => {
    const all = listRegisteredEvents({ tenantId: 't_a' }).events;
    const metaEv = all.find((e) => e.category === 'Meta');
    const tiktokEv = all.find((e) => e.category === 'TikTok');
    const ghlEv = all.find((e) => e.category === 'GoHighLevel');
    assert.equal(metaEv?.available, false);
    assert.equal(tiktokEv?.available, false);
    assert.equal(ghlEv?.available, false);
  });

  it('14. Preserves full backward compatibility with legacy WhatsApp workflows', () => {
    const legacyPrivate = makeWorkflow({
      id: 'wf_leg_priv',
      tenantId: 't_a',
      triggerType: 'Private Message Received',
      triggerConfig: { eventType: 'Private Message Received' },
    });
    const legacyGroup = makeWorkflow({
      id: 'wf_leg_grp',
      tenantId: 't_a',
      triggerType: 'Group Message Received',
      triggerConfig: { eventType: 'Group Message Received' },
    });
    const legacyStage = makeWorkflow({
      id: 'wf_leg_stage',
      tenantId: 't_a',
      triggerType: 'Pipeline Stage Changed',
      triggerConfig: { eventType: 'Pipeline Stage Changed' },
    });
    const store = makeStore([legacyPrivate, legacyGroup, legacyStage]);

    const privRes = publishEvent(store, {
      eventName: 'message.incoming.received',
      tenantId: 't_a',
      payload: { channel: 'whatsapp_private', messageText: 'Hi' },
    });
    assert.deepEqual(privRes.executedWorkflows.map((w) => w.workflowId), ['wf_leg_priv']);

    const grpRes = publishEvent(store, {
      eventName: 'message.incoming.received',
      tenantId: 't_a',
      payload: { channel: 'whatsapp_group', messageText: 'Hi group' },
    });
    assert.deepEqual(grpRes.executedWorkflows.map((w) => w.workflowId), ['wf_leg_grp']);

    const stageRes = publishEvent(store, {
      eventName: 'opportunity.stage_changed',
      tenantId: 't_a',
      payload: { stageId: 'st_proposal', opportunityValue: 9000 },
    });
    assert.deepEqual(stageRes.executedWorkflows.map((w) => w.workflowId), ['wf_leg_stage']);
  });
});
