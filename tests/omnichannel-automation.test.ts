import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AppStoreData, Contact, Conversation } from '../src/types.ts';
import {
  listWorkflowActions,
  executeWorkflowAction,
  enrichWorkflowActionsForTenant,
  listWorkflowConnectedAccounts,
  registerWorkflowAction,
  unregisterWorkflowAction,
  resetActionRuntimeGuards,
} from '../server/workflows/actionRegistry.ts';
import { buildRuntimeVariableContext, getContextualVariables, resolveTemplateString } from '../server/workflows/variableEngine.ts';
import { listRegisteredEvents, publishEvent } from '../server/eventRegistry.ts';
import {
  encryptSocialToken,
  resetSocialStoreForTests,
  saveSocialAccount,
} from '../server/social/socialStore.ts';
import { parseMetaWebhookPayload } from '../server/social/metaAdapter.ts';

process.env.SOCIAL_TOKEN_ENCRYPTION_KEY =
  process.env.SOCIAL_TOKEN_ENCRYPTION_KEY || 'test-social-encryption-key-0123456789abcdef';

function makeStore(): AppStoreData {
  const now = new Date().toISOString();
  return {
    tenants: [
      { id: 't1', name: 'Tenant One', slug: 't1', plan: 'growth', status: 'active', industry: 'Retail', currency: 'USD', timezone: 'UTC', createdAt: now },
      { id: 't2', name: 'Tenant Two', slug: 't2', plan: 'starter', status: 'active', industry: 'Services', currency: 'USD', timezone: 'UTC', createdAt: now },
    ],
    users: [
      {
        id: 'u1',
        tenantId: 't1',
        name: 'Omar Agent',
        email: 'omar@marka.it.com',
        role: 'agent',
        status: 'active',
        createdAt: now,
      } as any,
    ],
    sessions: [
      {
        id: 'wa_s1',
        tenantId: 't1',
        phoneNumber: '+201001112223',
        status: 'CONNECTED',
        createdAt: now,
        updatedAt: now,
      } as any,
    ],
    tags: [{ id: 'tg1', tenantId: 't1', name: 'VIP', color: '#000' } as any],
    customFields: [],
    contacts: [
      {
        id: 'c1',
        tenantId: 't1',
        name: 'Laila Hassan',
        phone: '+201001112223',
        email: 'laila@example.com',
        tags: ['Lead'],
        leadStatus: 'new',
        source: 'instagram',
        assignedUserId: 'u1',
        customFields: {},
        createdAt: now,
        lastActivityAt: now,
      } as unknown as Contact,
    ],
    conversations: [
      {
        id: 'conv_ig_1',
        tenantId: 't1',
        contactId: 'c1',
        externalChatId: 'instagram:ig_100:igsid_999',
        type: 'private',
        subject: 'Laila Hassan',
        status: 'open',
        tags: [],
        unreadCount: 0,
        aiEnabled: true,
        aiPausedByHuman: false,
        assignedUserId: 'u1',
        platform: 'instagram',
        providerAccountId: 'acc_ig_t1',
        providerConversationId: 'instagram:ig_100:igsid_999',
        lastMessagePreview: 'Hi',
        lastMessageAt: now,
      } as unknown as Conversation,
    ],
    messages: [],
    notes: [],
    pipelines: [],
    opportunities: [
      {
        id: 'opp1',
        tenantId: 't1',
        contactId: 'c1',
        title: 'VIP Bundle',
        value: 2500,
        pipelineId: 'p1',
        stageId: 's1',
        status: 'open',
        assignedUserId: 'u1',
        createdAt: now,
      } as any,
    ],
    tasks: [],
    workflows: [],
    executions: [],
    aiAgents: [],
    knowledgeDocs: [],
    auditLogs: [],
  };
}

describe('Omnichannel Automation Expansion', () => {
  beforeEach(() => {
    resetSocialStoreForTests();
    resetActionRuntimeGuards();
  });

  it('registers triggers and actions across all required platform categories with honest availability', () => {
    const actions = listWorkflowActions();
    const actionCategories = new Set(actions.map((a) => a.category));
    for (const cat of [
      'WhatsApp Private',
      'WhatsApp Groups',
      'Facebook Pages',
      'Facebook Messenger',
      'Instagram',
      'TikTok',
    ]) {
      assert.ok(actionCategories.has(cat as any), `Missing action category: ${cat}`);
    }

    const { events } = listRegisteredEvents({ tenantId: 't1' });
    const eventCategories = new Set(events.map((e) => e.category));
    for (const cat of [
      'WhatsApp Private',
      'WhatsApp Groups',
      'Facebook Pages',
      'Facebook Messenger',
      'Instagram',
      'TikTok',
      'CRM',
    ]) {
      assert.ok(eventCategories.has(cat as any), `Missing trigger category: ${cat}`);
    }

    const igLike = actions.find((a) => a.id === 'instagram.like_comment');
    assert.equal(igLike?.availability, 'unsupported');

    const ttPerf = events.find((e) => e.eventId === 'tiktok.video_performance_event');
    assert.equal(ttPerf?.available, false);
    assert.equal(ttPerf?.availabilityStatus, 'unsupported');
  });

  it('strictly blocks unapproved TikTok DM and comment moderation actions even outside dry-run', async () => {
    const store = makeStore();
    for (const id of ['tiktok.send_dm', 'tiktok.reply_comment', 'tiktok.hide_comment', 'tiktok.delete_comment']) {
      const res = await executeWorkflowAction(
        id,
        { recipientOpenId: 'open_1', commentId: 'cmt_1', message: 'Hello' },
        {
          store,
          tenantId: 't1',
          workflowId: 'wf_tt',
          executionId: 'exec_tt',
          userPermissions: ['*'],
          variables: {},
          testMode: false,
          saveStore: () => {},
          auditLogger: () => {},
        }
      );
      assert.equal(res.ok, false, `${id} must stay blocked`);
      assert.match(res.error || '', /blocked|approval|disabled|not available/i);
    }
  });

  it('enforces tenant isolation, real scope evaluation, and zero secret exposure in connected accounts', () => {
    const store = makeStore();
    saveSocialAccount({
      id: 'acc_ig_t1',
      tenantId: 't1',
      platform: 'instagram',
      accountType: 'instagram_login',
      providerAccountId: 'ig_100',
      accountName: 'Tenant1 IG Shop',
      scope: 'instagram_business_basic',
      permissions: [{ scope: 'instagram_business_basic', label: 'Instagram Business Basic', granted: true }],
      accessTokenEnc: encryptSocialToken('SECRET_TOKEN_T1'),
      refreshSupported: false,
      providerIdentifiers: { igUserId: 'ig_100' },
      status: 'connected',
      enabled: true,
      connectedAt: new Date().toISOString(),
    });
    saveSocialAccount({
      id: 'acc_fb_t2',
      tenantId: 't2',
      platform: 'facebook',
      accountType: 'facebook_page',
      providerAccountId: 'fb_200',
      accountName: 'Tenant2 Secret Page',
      scope: 'pages_messaging,pages_manage_posts',
      permissions: [
        { scope: 'pages_messaging', label: 'Pages Messaging', granted: true },
        { scope: 'pages_manage_posts', label: 'Pages Manage Posts', granted: true },
      ],
      accessTokenEnc: encryptSocialToken('SECRET_TOKEN_T2'),
      refreshSupported: false,
      providerIdentifiers: { pageId: 'fb_200' },
      status: 'connected',
      enabled: true,
      connectedAt: new Date().toISOString(),
    });

    const t1Accounts = listWorkflowConnectedAccounts(store, 't1');
    assert.ok(t1Accounts.some((a) => a.id === 'acc_ig_t1'));
    assert.ok(!t1Accounts.some((a) => a.id === 'acc_fb_t2'), 'Must never leak another tenant social account');
    assert.equal(JSON.stringify(t1Accounts).includes('SECRET_TOKEN'), false, 'Must never expose encrypted tokens');

    const enrichedT1 = enrichWorkflowActionsForTenant(listWorkflowActions(), 't1', store);
    const fbPost = enrichedT1.find((a) => a.id === 'facebook.publish_post');
    assert.equal(fbPost?.availability, 'disconnected', 't1 has no connected Facebook Page');

    const igDm = enrichedT1.find((a) => a.id === 'instagram.send_dm');
    assert.equal(
      igDm?.availability,
      'requires_approval',
      'IG account lacking messaging scope must report requires_approval'
    );
  });

  it('executes Facebook Messenger & Instagram DM actions against real adapters using tenant-scoped credentials', async () => {
    const store = makeStore();
    saveSocialAccount({
      id: 'acc_ig_live',
      tenantId: 't1',
      platform: 'instagram',
      accountType: 'instagram_login',
      providerAccountId: 'ig_live_1',
      accountName: 'Live IG Shop',
      scope: 'instagram_business_basic,instagram_business_manage_messages',
      permissions: [{ scope: 'instagram_business_manage_messages', label: 'IG Manage Messages', granted: true }],
      accessTokenEnc: encryptSocialToken('IG_TOKEN_ABC'),
      refreshSupported: false,
      providerIdentifiers: { igUserId: 'ig_live_1' },
      status: 'connected',
      enabled: true,
      connectedAt: new Date().toISOString(),
    });

    const calledUrls: string[] = [];
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      calledUrls.push(String(input));
      return new Response(JSON.stringify({ message_id: 'ig_msg_live_1', recipient_id: 'igsid_999' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const res = await executeWorkflowAction(
      'instagram.send_dm',
      { accountId: 'acc_ig_live', recipientIgsid: 'igsid_999', message: 'Hello {{contact.first_name}}!' },
      {
        store,
        tenantId: 't1',
        workflowId: 'wf_ig',
        executionId: 'ex_ig',
        contactId: 'c1',
        conversationId: 'conv_ig_1',
        userPermissions: ['messages:send'],
        variables: buildRuntimeVariableContext({
          store,
          tenantId: 't1',
          workflow: { id: 'wf_ig', name: 'IG Test' } as any,
          executionId: 'ex_ig',
          triggerEvent: 'instagram.dm_received',
          triggerPayload: { platform: 'instagram', commentId: 'cmt_55' },
          contactId: 'c1',
          conversationId: 'conv_ig_1',
        }),
        testMode: false,
        saveStore: () => {},
        auditLogger: () => {},
        httpFetchOverride: mockFetch,
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.output?.message_id, 'ig_msg_live_1');
    assert.ok(calledUrls[0]?.includes('graph.instagram.com'), 'IG Login account should call graph.instagram.com');
    assert.equal(store.messages.length, 1);
    assert.equal(store.messages[0].content, 'Hello Laila!');
  });

  it('parses Meta story reply, story mention, and comment webhook payloads', () => {
    const parsed = parseMetaWebhookPayload({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_1',
          time: 1735400000,
          messaging: [
            {
              sender: { id: 'cust_1' },
              recipient: { id: 'ig_biz_1' },
              timestamp: 1735400000000,
              message: {
                mid: 'm_story_1',
                text: 'Price?',
                reply_to: { story: { id: 'story_77' } },
              },
            },
          ],
          changes: [
            {
              field: 'comments',
              value: {
                comment_id: 'cmt_99',
                media: { id: 'media_44' },
                text: 'Interested!',
                from: { id: 'u_2', username: 'buyer_2' },
              },
            },
          ],
        },
      ],
    });

    const msgEv = parsed.find((e) => e.kind === 'message');
    assert.equal(msgEv?.isStoryReply, true);
    assert.equal(msgEv?.storyId, 'story_77');

    const cmtEv = parsed.find((e) => e.kind === 'comment');
    assert.equal(cmtEv?.commentId, 'cmt_99');
    assert.equal(cmtEv?.postId, 'media_44');
  });

  it('resolves assigned_user.*, social.*, and contextual workflow variables', () => {
    const store = makeStore();
    const varsList = getContextualVariables({ store, tenantId: 't1' });
    assert.ok(varsList.some((v) => v.path === 'assigned_user.name'));
    assert.ok(varsList.some((v) => v.path === 'social.comment_id'));

    const runtime = buildRuntimeVariableContext({
      store,
      tenantId: 't1',
      workflow: { id: 'wf_v', name: 'Vars WF' } as any,
      executionId: 'exec_v',
      triggerEvent: 'instagram.comment_created',
      triggerPayload: {
        platform: 'instagram',
        accountId: 'acc_1',
        accountName: 'Shop IG',
        commentId: 'cmt_321',
        postId: 'post_654',
      },
      contactId: 'c1',
      conversationId: 'conv_ig_1',
      actionOutputs: { step_1: { reply_id: 'rep_11' } },
    });

    assert.equal(
      resolveTemplateString('Agent {{assigned_user.name}} replying to {{social.comment_id}} -> {{action.step_1.reply_id}} / {{steps.step_1.reply_id}}', runtime),
      'Agent Omar Agent replying to cmt_321 -> rep_11 / rep_11'
    );
  });

  it('applies exponential retry backoff for transient failures and enforces idempotency dedupe', async () => {
    const store = makeStore();
    let attempts = 0;
    registerWorkflowAction({
      id: 'test.flaky_action',
      displayName: 'Test Flaky',
      category: 'CRM',
      description: 'Test retry',
      inputFields: [],
      outputSchema: [],
      requiredPermissions: [],
      tenantScope: 'tenant',
      retryPolicy: { maxRetries: 2, backoffSeconds: 1 },
      idempotencyPolicy: 'optional',
      errorHandling: 'error_branch',
      availability: 'implemented',
      execute: () => {
        attempts += 1;
        if (attempts < 3) return { ok: false, error: 'Temporary 503 network error' };
        return { ok: true, output: { attempts } };
      },
    });

    try {
      const res = await executeWorkflowAction(
        'test.flaky_action',
        {},
        {
          store,
          tenantId: 't1',
          workflowId: 'wf_r',
          executionId: 'ex_r',
          userPermissions: ['*'],
          variables: {},
          testMode: false,
          saveStore: () => {},
          auditLogger: () => {},
        },
        { backoffOverrideMs: 5 }
      );
      assert.equal(res.ok, true);
      assert.equal(attempts, 3);
    } finally {
      unregisterWorkflowAction('test.flaky_action');
    }

    const first = publishEvent(store, {
      eventName: 'instagram.dm_received',
      tenantId: 't1',
      idempotencyKey: 'dedupe_123',
      source: 'instagram',
      origin: 'customer',
      payload: { messageText: 'hi' },
    });
    const second = publishEvent(store, {
      eventName: 'instagram.dm_received',
      tenantId: 't1',
      idempotencyKey: 'dedupe_123',
      source: 'instagram',
      origin: 'customer',
      payload: { messageText: 'hi' },
    });
    assert.equal(first.deduplicated, false);
    assert.equal(second.deduplicated, true);
  });
});
