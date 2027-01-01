import crypto from 'node:crypto';
import type {
  AIActionCategory,
  AIActionDefinitionPublic,
  AIActionExecutionRecord,
  AIActionParameterSchema,
  AIAgent,
  AppStoreData,
  Contact,
  Conversation,
  Opportunity,
  Task,
} from '../../src/types.ts';
import { setConversationAIStatus, type OutgoingDispatcher } from '../outgoingDispatcher.ts';
import { publishRealtimeEvent } from '../realtime.ts';
import { publishEvent } from '../eventRegistry.ts';
import {
  getAgentRuntimeConfig,
  getTenantActionOverride,
  recordAIActionExecution,
} from './aiStore.ts';
import { retrieveKnowledgeContext } from './kbRetriever.ts';
import type { ChatToolDefinition } from './providerAdapters.ts';

export interface AIActionContext {
  store: AppStoreData;
  tenantId: string;
  agent: AIAgent;
  conversation?: Conversation;
  contact?: Contact;
  userPermissions?: string[];
  saveStore: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
  outgoingDispatcher?: OutgoingDispatcher;
  /** When true, conversation.transfer_human defers flipping aiStatus to 'human_handover' until the AI handover reply is dispatched. */
  deferHandoverStatus?: boolean;
}

export interface AIActionHandlerResult {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

interface InternalAIAction {
  id: string;
  internalName: string;
  displayName: string;
  description: string;
  category: AIActionCategory;
  inputSchema: AIActionParameterSchema;
  requiredParameters: string[];
  requiredPermissions: string[];
  defaultEnabled: boolean;
  available: boolean;
  unavailableReason?: string;
  sensitive?: boolean;
  tenantScope: 'global' | 'tenant';
  execute: (args: Record<string, unknown>, ctx: AIActionContext) => Promise<AIActionHandlerResult> | AIActionHandlerResult;
}

const idempotencyCache = new Map<string, { expiresAt: number; result: AIActionHandlerResult }>();

function safeToolName(actionId: string): string {
  return actionId.replace(/\./g, '_');
}

function validateArgs(
  schema: AIActionParameterSchema,
  args: Record<string, unknown>
): { valid: boolean; error?: string; sanitized: Record<string, unknown> } {
  const sanitized: Record<string, unknown> = {};
  const forbiddenKeys = new Set(['tenantId', 'tenant_id', 'role', 'permissions', '__proto__', 'constructor', 'prototype']);

  for (const key of Object.keys(args || {})) {
    if (forbiddenKeys.has(key)) {
      return { valid: false, error: `Parameter "${key}" is forbidden (cannot override tenant or role boundaries).`, sanitized: {} };
    }
    if (schema.properties[key]) {
      sanitized[key] = args[key];
    }
  }

  for (const reqKey of schema.required || []) {
    const val = sanitized[reqKey];
    if (val === undefined || val === null || (typeof val === 'string' && !val.trim())) {
      return { valid: false, error: `Missing required parameter: ${reqKey}`, sanitized: {} };
    }
  }

  for (const [k, def] of Object.entries(schema.properties)) {
    const val = sanitized[k];
    if (val === undefined || val === null) continue;
    if (def.type === 'number' && typeof val !== 'number') {
      const n = Number(val);
      if (!Number.isFinite(n)) return { valid: false, error: `Parameter "${k}" must be a number.`, sanitized: {} };
      sanitized[k] = n;
    }
    if (def.type === 'string' && typeof val !== 'string') sanitized[k] = String(val);
    if (def.enum && def.enum.length > 0 && !def.enum.includes(String(sanitized[k]))) {
      return { valid: false, error: `Parameter "${k}" must be one of: ${def.enum.join(', ')}`, sanitized: {} };
    }
  }

  return { valid: true, sanitized };
}

const REGISTRY: InternalAIAction[] = [
  // === A. CONTACT ACTIONS ===
  {
    id: 'contact.find',
    internalName: 'contact_find',
    displayName: 'Find Contact',
    description: 'Search CRM contacts in the current tenant by name, phone, or email.',
    category: 'Contacts',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Name, phone, or email to search for' },
      },
      required: ['query'],
    },
    requiredParameters: ['query'],
    requiredPermissions: ['contacts:read'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      const q = String(args.query).toLowerCase().trim();
      const matches = ctx.store.contacts
        .filter((c) => c.tenantId === ctx.tenantId)
        .filter(
          (c) =>
            c.name.toLowerCase().includes(q) ||
            (c.phone || '').toLowerCase().includes(q) ||
            (c.email || '').toLowerCase().includes(q)
        )
        .slice(0, 5)
        .map((c) => ({ id: c.id, name: c.name, phone: c.phone, email: c.email, tags: c.tags, company: c.company }));
      return { ok: true, data: { count: matches.length, contacts: matches } };
    },
  },
  {
    id: 'contact.get',
    internalName: 'contact_get',
    displayName: 'Retrieve Contact Information',
    description: 'Get details for the active conversation contact or a specific contact ID.',
    category: 'Contacts',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'Optional contact ID (defaults to current conversation contact)' },
      },
    },
    requiredParameters: [],
    requiredPermissions: ['contacts:read'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      const targetId = args.contactId ? String(args.contactId) : ctx.contact?.id;
      const c = targetId
        ? ctx.store.contacts.find((x) => x.id === targetId && x.tenantId === ctx.tenantId)
        : ctx.contact;
      if (!c) return { ok: false, error: 'Contact not found in this tenant.' };
      return {
        ok: true,
        data: {
          id: c.id,
          name: c.name,
          phone: c.phone,
          email: c.email,
          company: c.company,
          city: c.city,
          tags: c.tags,
          leadStatus: c.leadStatus,
          customFields: c.customFields,
        },
      };
    },
  },
  {
    id: 'contact.create',
    internalName: 'contact_create',
    displayName: 'Create Contact',
    description: 'Create a new CRM contact inside the active tenant.',
    category: 'Contacts',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Full contact name' },
        phone: { type: 'string', description: 'Phone number' },
        email: { type: 'string', description: 'Email address' },
        company: { type: 'string', description: 'Company name' },
      },
      required: ['name'],
    },
    requiredParameters: ['name'],
    requiredPermissions: ['contacts:write'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      const now = new Date().toISOString();
      const contact: Contact = {
        id: `c_ai_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        tenantId: ctx.tenantId,
        name: String(args.name).trim(),
        phone: args.phone ? String(args.phone).trim() : '',
        whatsappId: args.phone ? `${String(args.phone).replace(/[^\d]/g, '')}@s.whatsapp.net` : '',
        email: args.email ? String(args.email).trim() : undefined,
        company: args.company ? String(args.company).trim() : undefined,
        leadStatus: 'new',
        source: `AI Agent (${ctx.agent.name})`,
        tags: ['New Lead'],
        customFields: {},
        createdAt: now,
        lastActivityAt: now,
      };
      ctx.store.contacts.unshift(contact);
      ctx.auditLogger(ctx.tenantId, ctx.agent.name, `AI created contact ${contact.name}`, 'contact', contact.id);
      ctx.saveStore();
      return { ok: true, data: { contactId: contact.id, name: contact.name } };
    },
  },
  {
    id: 'contact.update',
    internalName: 'contact_update',
    displayName: 'Update Contact / Field',
    description: 'Update standard profile fields on the current contact.',
    category: 'Contacts',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'Optional contact ID' },
        email: { type: 'string', description: 'Email address' },
        company: { type: 'string', description: 'Company name' },
        city: { type: 'string', description: 'City' },
        budget: { type: 'string', description: 'Budget note' },
        notes: { type: 'string', description: 'Profile notes' },
      },
    },
    requiredParameters: [],
    requiredPermissions: ['contacts:write'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      const targetId = args.contactId ? String(args.contactId) : ctx.contact?.id;
      const c = targetId
        ? ctx.store.contacts.find((x) => x.id === targetId && x.tenantId === ctx.tenantId)
        : ctx.contact;
      if (!c) return { ok: false, error: 'Contact not found.' };
      const updated: string[] = [];
      for (const k of ['email', 'company', 'city', 'budget', 'notes'] as const) {
        if (typeof args[k] === 'string' && args[k].trim()) {
          c[k] = String(args[k]).trim();
          updated.push(k);
        }
      }
      c.lastActivityAt = new Date().toISOString();
      ctx.saveStore();
      return { ok: true, data: { contactId: c.id, updatedFields: updated } };
    },
  },
  {
    id: 'contact.add_tag',
    internalName: 'contact_add_tag',
    displayName: 'Add Tag to Contact',
    description: 'Attach a tag to the current or specified contact.',
    category: 'Contacts',
    inputSchema: {
      type: 'object',
      properties: {
        tag: { type: 'string', description: 'Tag name to add' },
        contactId: { type: 'string', description: 'Optional contact ID' },
      },
      required: ['tag'],
    },
    requiredParameters: ['tag'],
    requiredPermissions: ['contacts:write'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      const targetId = args.contactId ? String(args.contactId) : ctx.contact?.id;
      const c = targetId
        ? ctx.store.contacts.find((x) => x.id === targetId && x.tenantId === ctx.tenantId)
        : ctx.contact;
      if (!c) return { ok: false, error: 'Contact not found.' };
      const tag = String(args.tag).trim();
      if (!c.tags.includes(tag)) {
        c.tags = [...c.tags, tag];
        if (ctx.conversation && ctx.conversation.contactId === c.id) {
          ctx.conversation.tags = [...c.tags];
        }
        ctx.auditLogger(ctx.tenantId, ctx.agent.name, `AI added tag "${tag}" to ${c.name}`, 'contact', c.id);
        ctx.saveStore();
      }
      return { ok: true, data: { contactId: c.id, tags: c.tags } };
    },
  },
  {
    id: 'contact.remove_tag',
    internalName: 'contact_remove_tag',
    displayName: 'Remove Tag from Contact',
    description: 'Remove a tag from the current or specified contact.',
    category: 'Contacts',
    inputSchema: {
      type: 'object',
      properties: {
        tag: { type: 'string', description: 'Tag name to remove' },
        contactId: { type: 'string', description: 'Optional contact ID' },
      },
      required: ['tag'],
    },
    requiredParameters: ['tag'],
    requiredPermissions: ['contacts:write'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      const targetId = args.contactId ? String(args.contactId) : ctx.contact?.id;
      const c = targetId
        ? ctx.store.contacts.find((x) => x.id === targetId && x.tenantId === ctx.tenantId)
        : ctx.contact;
      if (!c) return { ok: false, error: 'Contact not found.' };
      const tag = String(args.tag).trim();
      c.tags = c.tags.filter((t) => t.toLowerCase() !== tag.toLowerCase());
      if (ctx.conversation && ctx.conversation.contactId === c.id) {
        ctx.conversation.tags = [...c.tags];
      }
      ctx.saveStore();
      return { ok: true, data: { contactId: c.id, tags: c.tags } };
    },
  },
  {
    id: 'contact.add_note',
    internalName: 'contact_add_note',
    displayName: 'Add Note to Contact',
    description: 'Append an internal note to the contact record.',
    category: 'Contacts',
    inputSchema: {
      type: 'object',
      properties: {
        note: { type: 'string', description: 'Note content' },
      },
      required: ['note'],
    },
    requiredParameters: ['note'],
    requiredPermissions: ['contacts:write'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      if (!ctx.conversation) return { ok: false, error: 'No active conversation context for note.' };
      const note = {
        id: `n_ai_${Date.now()}`,
        tenantId: ctx.tenantId,
        conversationId: ctx.conversation.id,
        userId: ctx.agent.id,
        userName: `${ctx.agent.name} (AI)`,
        content: String(args.note).trim(),
        createdAt: new Date().toISOString(),
      };
      ctx.store.notes.unshift(note);
      ctx.saveStore();
      return { ok: true, data: { noteId: note.id } };
    },
  },

  // === B. CONVERSATION ACTIONS ===
  {
    id: 'conversation.assign',
    internalName: 'conversation_assign',
    displayName: 'Assign Conversation',
    description: 'Assign the current conversation to a team member in this workspace.',
    category: 'Conversations',
    inputSchema: {
      type: 'object',
      properties: {
        userId: { type: 'string', description: 'Workspace team user ID' },
      },
      required: ['userId'],
    },
    requiredParameters: ['userId'],
    requiredPermissions: ['conversations:update'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      if (!ctx.conversation) return { ok: false, error: 'No active conversation.' };
      const user = ctx.store.users.find((u) => u.id === String(args.userId) && u.tenantId === ctx.tenantId);
      if (!user) return { ok: false, error: 'Target user not found in this tenant.' };
      ctx.conversation.assignedUserId = user.id;
      ctx.saveStore();
      return { ok: true, data: { conversationId: ctx.conversation.id, assignedUserId: user.id, assignedName: user.name } };
    },
  },
  {
    id: 'conversation.transfer_human',
    internalName: 'conversation_transfer_human',
    displayName: 'Transfer to Human Agent',
    description: 'Pause AI replies on the conversation and escalate to a human team member.',
    category: 'Conversations',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Reason for escalation' },
        assignUserId: { type: 'string', description: 'Optional user ID to assign' },
      },
      required: ['reason'],
    },
    requiredParameters: ['reason'],
    requiredPermissions: ['conversations:update'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      if (!ctx.conversation) return { ok: false, error: 'No active conversation.' };
      const reason = String(args.reason || 'Escalated by AI handover rule').trim();
      const now = new Date().toISOString();
      // 1. Source of truth: aiStatus = 'human_handover' (stops automatic AI replies).
      // When invoked mid-turn from conversationEngine with a reply pending dispatch, defer
      // flipping aiStatus until after the handover message is enqueued/sent so the AI does
      // not cancel its own handover message.
      if (!ctx.deferHandoverStatus) {
        setConversationAIStatus(ctx.conversation, 'human_handover');
      }
      // 2. Preserve reason in conversation record
      ctx.conversation.lastHandoverReason = reason;
      ctx.conversation.lastHandoverAt = now;
      // 3. Apply human_handover tag idempotently for classification & filtering
      if (!Array.isArray(ctx.conversation.tags)) ctx.conversation.tags = [];
      if (!ctx.conversation.tags.includes('human_handover')) {
        ctx.conversation.tags = [...ctx.conversation.tags, 'human_handover'];
      }
      if (ctx.contact) {
        if (!Array.isArray(ctx.contact.tags)) ctx.contact.tags = [];
        if (!ctx.contact.tags.includes('human_handover')) {
          ctx.contact.tags = [...ctx.contact.tags, 'human_handover'];
        }
      }
      if (args.assignUserId) {
        const u = ctx.store.users.find((x) => x.id === String(args.assignUserId) && x.tenantId === ctx.tenantId);
        if (u) ctx.conversation.assignedUserId = u.id;
      }
      ctx.agent.handoffs += 1;
      // 4. Preserve reason in conversation log / notes
      ctx.store.notes.unshift({
        id: `n_ho_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        tenantId: ctx.tenantId,
        conversationId: ctx.conversation.id,
        userId: ctx.agent.id,
        userName: `${ctx.agent.name} (AI)`,
        content: `Escalated to human: ${reason}`,
        createdAt: now,
      });
      ctx.auditLogger(ctx.tenantId, ctx.agent.name, `AI escalated conversation (${reason})`, 'conversation', ctx.conversation.id);
      ctx.saveStore();
      // 5. Make visible immediately in inbox & notify team members via existing realtime bus
      publishRealtimeEvent({
        tenantId: ctx.tenantId,
        type: 'conversation.updated',
        payload: {
          conversationId: ctx.conversation.id,
          conversation: ctx.conversation,
          aiStatus: ctx.deferHandoverStatus ? ctx.conversation.aiStatus : 'human_handover',
          reason,
        },
      });
      publishRealtimeEvent({
        tenantId: ctx.tenantId,
        type: 'notification.handover',
        payload: {
          conversationId: ctx.conversation.id,
          subject: ctx.conversation.subject,
          agentId: ctx.agent.id,
          agentName: ctx.agent.name,
          assignedUserId: ctx.conversation.assignedUserId,
          reason,
          at: now,
        },
      });
      try {
        publishEvent(
          ctx.store,
          {
            eventName: 'conversation.human_handover',
            tenantId: ctx.tenantId,
            idempotencyKey: `handover:${ctx.conversation.id}:${now}`,
            source: 'ai',
            origin: 'automation',
            payload: {
              conversationId: ctx.conversation.id,
              contactId: ctx.contact?.id || ctx.conversation.contactId || '',
              platform: ctx.conversation.platform || 'whatsapp',
              reason,
            },
          },
          { saveStore: ctx.saveStore }
        );
      } catch {
        // non-blocking
      }
      return {
        ok: true,
        data: {
          conversationId: ctx.conversation.id,
          aiStatus: 'human_handover',
          handoverDeferred: Boolean(ctx.deferHandoverStatus),
          tag: 'human_handover',
          reason,
        },
      };
    },
  },
  {
    id: 'conversation.close',
    internalName: 'conversation_close',
    displayName: 'Close / Resolve Conversation',
    description: 'Mark the current conversation as resolved.',
    category: 'Conversations',
    inputSchema: { type: 'object', properties: {} },
    requiredParameters: [],
    requiredPermissions: ['conversations:update'],
    defaultEnabled: false,
    available: true,
    tenantScope: 'global',
    execute: (_args, ctx) => {
      if (!ctx.conversation) return { ok: false, error: 'No active conversation.' };
      ctx.conversation.status = 'resolved';
      ctx.saveStore();
      return { ok: true, data: { conversationId: ctx.conversation.id, status: 'resolved' } };
    },
  },
  {
    id: 'conversation.reopen',
    internalName: 'conversation_reopen',
    displayName: 'Reopen Conversation',
    description: 'Reopen a resolved conversation.',
    category: 'Conversations',
    inputSchema: { type: 'object', properties: {} },
    requiredParameters: [],
    requiredPermissions: ['conversations:update'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (_args, ctx) => {
      if (!ctx.conversation) return { ok: false, error: 'No active conversation.' };
      ctx.conversation.status = 'open';
      ctx.saveStore();
      return { ok: true, data: { conversationId: ctx.conversation.id, status: 'open' } };
    },
  },

  // === C. COMMUNICATION ACTIONS ===
  {
    id: 'communication.send_whatsapp',
    internalName: 'communication_send_whatsapp',
    displayName: 'Send WhatsApp Message',
    description: 'Send a WhatsApp reply through the centralized outgoing dispatcher.',
    category: 'Communication',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Message text to send' },
      },
      required: ['message'],
    },
    requiredParameters: ['message'],
    requiredPermissions: ['messages:send'],
    defaultEnabled: false,
    available: true,
    sensitive: true,
    tenantScope: 'global',
    execute: async (args, ctx) => {
      if (!ctx.conversation || !ctx.outgoingDispatcher) {
        return { ok: false, error: 'Outgoing dispatcher or conversation unavailable.' };
      }
      const res = await ctx.outgoingDispatcher.enqueueAndWait({
        tenantId: ctx.tenantId,
        conversationId: ctx.conversation.id,
        content: String(args.message).trim(),
        origin: 'ai',
        senderType: 'ai',
        senderId: ctx.agent.id,
        senderName: ctx.agent.name,
      });
      return {
        ok: !res.cancelled && !res.deliveryError,
        data: { messageId: res.message.id, status: res.message.status, cancelled: res.cancelled },
        error: res.deliveryError,
      };
    },
  },

  // === D. OPPORTUNITIES & SALES ===
  {
    id: 'opportunity.create',
    internalName: 'opportunity_create',
    displayName: 'Create Opportunity',
    description: 'Create a sales opportunity in the workspace pipeline.',
    category: 'Opportunities & Sales',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Deal title' },
        value: { type: 'number', description: 'Estimated deal value' },
        pipelineId: { type: 'string', description: 'Optional pipeline ID' },
        stageId: { type: 'string', description: 'Optional stage ID' },
        notes: { type: 'string', description: 'Deal notes' },
      },
      required: ['title'],
    },
    requiredParameters: ['title'],
    requiredPermissions: ['opportunities:write'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      const pipeline = args.pipelineId
        ? ctx.store.pipelines.find((p) => p.id === String(args.pipelineId) && p.tenantId === ctx.tenantId)
        : ctx.store.pipelines.find((p) => p.tenantId === ctx.tenantId && p.status !== 'archived') ||
          ctx.store.pipelines.find((p) => p.tenantId === ctx.tenantId);
      if (!pipeline || pipeline.stages.length === 0) {
        return { ok: false, error: 'No pipeline configured in this workspace.' };
      }
      const fallbackStage = pipeline.stages.find((s) => s.status !== 'archived') || pipeline.stages[0];
      const stageId = args.stageId && pipeline.stages.some((s) => s.id === String(args.stageId))
        ? String(args.stageId)
        : fallbackStage.id;
      const now = new Date().toISOString();
      const opp: Opportunity = {
        id: `opp_ai_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        tenantId: ctx.tenantId,
        contactId: ctx.contact?.id || '',
        pipelineId: pipeline.id,
        stageId,
        title: String(args.title).trim(),
        value: Number(args.value || 0),
        status: 'open',
        expectedCloseDate: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
        notes: args.notes ? String(args.notes).trim() : undefined,
        createdAt: now,
        updatedAt: now,
      };
      ctx.store.opportunities.unshift(opp);
      ctx.auditLogger(ctx.tenantId, ctx.agent.name, `AI created opportunity "${opp.title}"`, 'opportunity', opp.id);
      ctx.saveStore();
      return { ok: true, data: { opportunityId: opp.id, title: opp.title, value: opp.value, stageId } };
    },
  },
  {
    id: 'opportunity.move_stage',
    internalName: 'opportunity_move_stage',
    displayName: 'Move Opportunity Stage',
    description: 'Move an existing opportunity to another stage inside the same tenant pipeline.',
    category: 'Opportunities & Sales',
    inputSchema: {
      type: 'object',
      properties: {
        opportunityId: { type: 'string', description: 'Opportunity ID' },
        stageId: { type: 'string', description: 'Target stage ID' },
      },
      required: ['opportunityId', 'stageId'],
    },
    requiredParameters: ['opportunityId', 'stageId'],
    requiredPermissions: ['opportunities:write'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      const opp = ctx.store.opportunities.find((o) => o.id === String(args.opportunityId) && o.tenantId === ctx.tenantId);
      if (!opp) return { ok: false, error: 'Opportunity not found in this tenant.' };
      const pipe = ctx.store.pipelines.find((p) => p.id === opp.pipelineId && p.tenantId === ctx.tenantId);
      if (!pipe || !pipe.stages.some((s) => s.id === String(args.stageId))) {
        return { ok: false, error: 'Target stage does not exist in opportunity pipeline.' };
      }
      opp.stageId = String(args.stageId);
      opp.updatedAt = new Date().toISOString();
      ctx.saveStore();
      return { ok: true, data: { opportunityId: opp.id, stageId: opp.stageId } };
    },
  },
  {
    id: 'opportunity.get_pipelines',
    internalName: 'opportunity_get_pipelines',
    displayName: 'Retrieve Pipeline Information',
    description: 'List sales pipelines and stages available in the current workspace.',
    category: 'Opportunities & Sales',
    inputSchema: { type: 'object', properties: {} },
    requiredParameters: [],
    requiredPermissions: ['opportunities:read'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (_args, ctx) => {
      const pipes = ctx.store.pipelines
        .filter((p) => p.tenantId === ctx.tenantId)
        .map((p) => ({ id: p.id, name: p.name, stages: p.stages.map((s) => ({ id: s.id, name: s.name })) }));
      return { ok: true, data: { pipelines: pipes } };
    },
  },

  // === E. TASK ACTIONS ===
  {
    id: 'task.create',
    internalName: 'task_create',
    displayName: 'Create Follow-Up Task',
    description: 'Create a follow-up task linked to the current contact.',
    category: 'Tasks',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Task title' },
        priority: { type: 'string', description: 'Priority level', enum: ['low', 'medium', 'high'] },
        dueDate: { type: 'string', description: 'ISO date string' },
      },
      required: ['title'],
    },
    requiredParameters: ['title'],
    requiredPermissions: ['contacts:write'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      const defaultUser = ctx.store.users.find((u) => u.tenantId === ctx.tenantId);
      const task: Task = {
        id: `tsk_ai_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        tenantId: ctx.tenantId,
        contactId: ctx.contact?.id,
        title: String(args.title).trim(),
        dueAt: args.dueDate ? String(args.dueDate) : new Date(Date.now() + 86_400_000).toISOString(),
        assignedUserId: ctx.conversation?.assignedUserId || defaultUser?.id || undefined,
        status: 'open',
      };
      ctx.store.tasks.unshift(task);
      ctx.saveStore();
      return { ok: true, data: { taskId: task.id, title: task.title, dueAt: task.dueAt } };
    },
  },

  // === F. AI & INFORMATION ACTIONS ===
  {
    id: 'ai.search_kb',
    internalName: 'ai_search_kb',
    displayName: 'Search Knowledge Base',
    description: 'Search the agent-authorized business Knowledge Base for factual answers.',
    category: 'AI & Information',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
      },
      required: ['query'],
    },
    requiredParameters: ['query'],
    requiredPermissions: ['ai:use'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      const cfg = getAgentRuntimeConfig(ctx.tenantId, ctx.agent.id);
      const res = retrieveKnowledgeContext({
        tenantId: ctx.tenantId,
        query: String(args.query),
        docs: ctx.store.knowledgeDocs,
        authorizedDocIds: cfg.knowledgeDocIds,
        forceSearch: true,
      });
      return {
        ok: true,
        data: { status: res.status, sources: res.sources, context: res.contextText || 'No matching knowledge found.' },
      };
    },
  },
  {
    id: 'ai.classify_intent',
    internalName: 'ai_classify_intent',
    displayName: 'Classify Customer Intent',
    description: 'Tag the active conversation with the detected customer intent.',
    category: 'AI & Information',
    inputSchema: {
      type: 'object',
      properties: {
        intent: { type: 'string', description: 'Detected customer intent label' },
      },
      required: ['intent'],
    },
    requiredParameters: ['intent'],
    requiredPermissions: ['ai:use'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      if (ctx.conversation) {
        ctx.conversation.lastIntent = String(args.intent).trim();
        ctx.saveStore();
      }
      return { ok: true, data: { intent: String(args.intent).trim() } };
    },
  },
  {
    id: 'ai.qualify_lead',
    internalName: 'ai_qualify_lead',
    displayName: 'Qualify Lead',
    description: 'Update the lead status based on qualification criteria.',
    category: 'AI & Information',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Qualified lead status', enum: ['new', 'contacted', 'qualified', 'customer', 'lost'] },
        reason: { type: 'string', description: 'Qualification summary' },
      },
      required: ['status'],
    },
    requiredParameters: ['status'],
    requiredPermissions: ['contacts:write'],
    defaultEnabled: true,
    available: true,
    tenantScope: 'global',
    execute: (args, ctx) => {
      if (!ctx.contact) return { ok: false, error: 'No contact linked to conversation.' };
      ctx.contact.leadStatus = String(args.status) as Contact['leadStatus'];
      ctx.contact.lastActivityAt = new Date().toISOString();
      ctx.saveStore();
      return { ok: true, data: { contactId: ctx.contact.id, leadStatus: ctx.contact.leadStatus } };
    },
  },

  // === G. APPOINTMENTS & EXTERNAL INTEGRATIONS (honestly gated!) ===
  {
    id: 'google.calendar.check_availability',
    internalName: 'google_calendar_check_availability',
    displayName: 'Check Google Calendar Availability',
    description: 'Requires active server-side Google Calendar OAuth token. Not yet connected for server execution.',
    category: 'Appointments',
    inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD' } }, required: ['date'] },
    requiredParameters: ['date'],
    requiredPermissions: ['ai:use'],
    defaultEnabled: false,
    available: false,
    unavailableReason: 'Google Calendar OAuth tokens are browser-scoped in this environment; server-side AI booking requires offline OAuth token sync.',
    tenantScope: 'global',
    execute: () => ({ ok: false, error: 'Google Calendar server-side token is not configured.' }),
  },
  {
    id: 'google.gmail.send',
    internalName: 'google_gmail_send',
    displayName: 'Send Email via Gmail',
    description: 'Requires active server-side Gmail OAuth token. Not yet connected for autonomous server execution.',
    category: 'Integrations',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email' },
        subject: { type: 'string', description: 'Email subject' },
        body: { type: 'string', description: 'Email body' },
      },
      required: ['to', 'subject', 'body'],
    },
    requiredParameters: ['to', 'subject', 'body'],
    requiredPermissions: ['ai:use'],
    defaultEnabled: false,
    available: false,
    unavailableReason: 'Gmail server-side OAuth credentials are not configured for autonomous AI sends.',
    sensitive: true,
    tenantScope: 'global',
    execute: () => ({ ok: false, error: 'Gmail server-side token is not configured.' }),
  },
];

// ==================== REGISTRY API ====================

export function listRegisteredAIActions(tenantId: string): AIActionDefinitionPublic[] {
  return REGISTRY.map((a) => {
    const override = getTenantActionOverride(tenantId, a.id);
    return {
      id: a.id,
      internalName: a.internalName,
      displayName: a.displayName,
      description: a.description,
      category: a.category,
      inputSchema: a.inputSchema,
      requiredParameters: a.requiredParameters,
      requiredPermissions: a.requiredPermissions,
      enabled: a.available && (override ? override.enabled : a.defaultEnabled),
      available: a.available,
      unavailableReason: a.unavailableReason,
      sensitive: a.sensitive,
      tenantScope: a.tenantScope,
      config: override?.config,
    };
  });
}

export function getToolDefinitionsForAgent(
  tenantId: string,
  agentId: string,
  options?: { includeHandoverTool?: boolean }
): ChatToolDefinition[] {
  const cfg = getAgentRuntimeConfig(tenantId, agentId);
  const allowedSet = new Set(cfg.enabledActionIds || []);
  for (const ca of cfg.customActions || []) {
    if (ca.enabled && ca.actionType) {
      allowedSet.add(ca.actionType);
    }
  }
  if (options?.includeHandoverTool) {
    allowedSet.add('conversation.transfer_human');
  }
  return listRegisteredAIActions(tenantId)
    .filter((a) => a.available && a.enabled && allowedSet.has(a.id))
    .map((a) => ({
      name: safeToolName(a.id),
      description: a.description,
      parameters: a.inputSchema,
    }));
}

export async function executeAIAction(
  rawActionIdOrName: string,
  rawArgs: Record<string, unknown>,
  ctx: AIActionContext,
  options?: { idempotencyKey?: string; skipAgentAllowlistCheck?: boolean }
): Promise<AIActionExecutionRecord> {
  const started = Date.now();
  const action = REGISTRY.find(
    (a) => a.id === rawActionIdOrName || a.internalName === rawActionIdOrName || safeToolName(a.id) === rawActionIdOrName
  );

  const finalize = (
    status: AIActionExecutionRecord['status'],
    result?: Record<string, unknown>,
    error?: string
  ): AIActionExecutionRecord => {
    const rec: AIActionExecutionRecord = {
      id: `aex_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      tenantId: ctx.tenantId,
      agentId: ctx.agent.id,
      conversationId: ctx.conversation?.id,
      contactId: ctx.contact?.id,
      actionId: action?.id || rawActionIdOrName,
      actionName: action?.displayName || rawActionIdOrName,
      idempotencyKey: options?.idempotencyKey,
      input: rawArgs || {},
      status,
      result,
      error,
      durationMs: Date.now() - started,
      createdAt: new Date().toISOString(),
    };
    recordAIActionExecution(rec);
    return rec;
  };

  if (!action) {
    return finalize('rejected', undefined, `Unknown AI action: ${rawActionIdOrName}`);
  }
  if (!action.available) {
    return finalize('rejected', undefined, action.unavailableReason || 'Action unavailable.');
  }
  const override = getTenantActionOverride(ctx.tenantId, action.id);
  const globallyEnabled = override ? override.enabled : action.defaultEnabled;
  if (!globallyEnabled) {
    return finalize('rejected', undefined, `Action "${action.displayName}" is disabled for this tenant.`);
  }
  if (!options?.skipAgentAllowlistCheck) {
    const cfg = getAgentRuntimeConfig(ctx.tenantId, ctx.agent.id);
    const customAllowed = (cfg.customActions || []).some(
      (ca) => ca.enabled && ca.actionType === action.id
    );
    const hasHandoverRules =
      action.id === 'conversation.transfer_human' &&
      ((cfg.handoffRulesList && cfg.handoffRulesList.length > 0) || Boolean(ctx.agent.handoffRules?.trim()));
    if (!cfg.enabledActionIds.includes(action.id) && !customAllowed && !hasHandoverRules) {
      return finalize('rejected', undefined, `Action "${action.displayName}" is not authorized for agent "${ctx.agent.name}".`);
    }
  }
  if (ctx.userPermissions && !ctx.userPermissions.includes('*')) {
    const missing = action.requiredPermissions.find((p) => !ctx.userPermissions!.includes(p));
    if (missing) {
      return finalize('rejected', undefined, `Permission denied: missing ${missing}`);
    }
  }

  // Idempotency guard for duplicate execution prevention
  if (options?.idempotencyKey) {
    const key = `${ctx.tenantId}:${action.id}:${options.idempotencyKey}`;
    const existing = idempotencyCache.get(key);
    if (existing && existing.expiresAt > Date.now()) {
      return finalize('duplicate', existing.result.data, 'Duplicate action execution prevented.');
    }
  }

  const validation = validateArgs(action.inputSchema, rawArgs || {});
  if (!validation.valid) {
    return finalize('rejected', undefined, validation.error);
  }

  try {
    const outcome = await action.execute(validation.sanitized, ctx);
    if (options?.idempotencyKey) {
      idempotencyCache.set(`${ctx.tenantId}:${action.id}:${options.idempotencyKey}`, {
        expiresAt: Date.now() + 5 * 60_000,
        result: outcome,
      });
    }
    return outcome.ok
      ? finalize('succeeded', outcome.data)
      : finalize('failed', outcome.data, outcome.error || 'Action handler failed.');
  } catch (err) {
    return finalize('failed', undefined, err instanceof Error ? err.message : 'Action execution error.');
  }
}

export function resetActionRegistryGuardsForTests(): void {
  idempotencyCache.clear();
}
