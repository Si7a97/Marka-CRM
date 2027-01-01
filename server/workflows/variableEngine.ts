import type {
  AppStoreData,
  Workflow,
  WorkflowGraphDefinition,
  WorkflowVariableField,
} from '../../src/types.ts';
import { getByJsonPath } from '../conditionEngine.ts';
import { getWorkflowAction } from './actionRegistry.ts';

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

const SENSITIVE_KEY_PATTERN =
  /^(authorization|api[_-]?key|x-api-key|secret|token|access[_-]?token|refresh[_-]?token|password|cookie|set-cookie|bearer|private[_-]?key|client[_-]?secret)$/i;

/**
 * Redacts secret headers, tokens, API keys, and passwords from objects
 * before storing execution logs or sending trace data to the UI debugger.
 */
export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (/^Bearer\s+[A-Za-z0-9\-._~+/]+=*/i.test(value)) return 'Bearer [REDACTED]';
    if (/^sk-[A-Za-z0-9\-_]{12,}/.test(value)) return '[REDACTED_API_KEY]';
    return value;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactSensitiveData(item, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactSensitiveData(v, depth + 1);
    }
  }
  return out;
}

/**
 * Safely reads a dot-separated variable path from a runtime context.
 * Blocks prototype traversal and returns undefined for missing paths.
 */
export function resolveVariablePath(path: string, context: Record<string, unknown>): unknown {
  const cleaned = String(path || '').trim();
  if (!cleaned) return undefined;
  const parts = cleaned.split('.');
  for (const part of parts) {
    if (FORBIDDEN_SEGMENTS.has(part)) return undefined;
  }
  return getByJsonPath(context, cleaned);
}

/**
 * Resolves {{variable.path}} tokens inside a string using real runtime context.
 * Leaves unknown tokens as empty string (or keeps token when keepMissing=true).
 */
export function resolveTemplateString(
  template: string,
  context: Record<string, unknown>,
  options?: { keepMissing?: boolean }
): string {
  if (typeof template !== 'string' || !template.includes('{{')) return String(template ?? '');
  return template.replace(/\{\{\s*([a-zA-Z0-9_.\-[\]]+)\s*\}\}/g, (match, rawPath: string) => {
    const val = resolveVariablePath(rawPath, context);
    if (val === undefined || val === null) {
      return options?.keepMissing ? match : '';
    }
    if (typeof val === 'object') {
      try {
        return JSON.stringify(val);
      } catch {
        return '';
      }
    }
    return String(val);
  });
}

/**
 * Recursively resolves {{variable.path}} tokens inside action params or payloads.
 */
export function resolveTemplateValue(
  value: unknown,
  context: Record<string, unknown>,
  depth = 0
): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') return resolveTemplateString(value, context);
  if (Array.isArray(value)) return value.map((item) => resolveTemplateValue(item, context, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_SEGMENTS.has(k)) continue;
      out[k] = resolveTemplateValue(v, context, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Extracts all {{variable.path}} references from any string or config object.
 */
export function extractTemplateVariables(input: unknown, found = new Set<string>(), depth = 0): string[] {
  if (depth > 8 || input === null || input === undefined) return Array.from(found);
  if (typeof input === 'string') {
    const re = /\{\{\s*([a-zA-Z0-9_.\-[\]]+)\s*\}\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(input)) !== null) {
      found.add(m[1].trim());
    }
    return Array.from(found);
  }
  if (Array.isArray(input)) {
    for (const item of input) extractTemplateVariables(item, found, depth + 1);
    return Array.from(found);
  }
  if (typeof input === 'object') {
    for (const val of Object.values(input as Record<string, unknown>)) {
      extractTemplateVariables(val, found, depth + 1);
    }
  }
  return Array.from(found);
}

/**
 * Finds all ancestor node IDs that can reach `targetNodeId` in a directed graph.
 * Used to ensure the variable picker only exposes upstream action outputs.
 */
export function findUpstreamNodeIds(graph: WorkflowGraphDefinition, targetNodeId?: string): Set<string> {
  const result = new Set<string>();
  if (!targetNodeId) return result;
  const incoming = new Map<string, string[]>();
  for (const edge of graph.edges || []) {
    const list = incoming.get(edge.targetNodeId) || [];
    list.push(edge.sourceNodeId);
    incoming.set(edge.targetNodeId, list);
  }
  const stack = [...(incoming.get(targetNodeId) || [])];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (result.has(cur) || cur === targetNodeId) continue;
    result.add(cur);
    const parents = incoming.get(cur) || [];
    for (const p of parents) {
      if (!result.has(p)) stack.push(p);
    }
  }
  return result;
}

/**
 * Returns the contextual list of real registered CRM, trigger, and upstream action
 * variables available at `currentNodeId` inside a workflow.
 */
export function getContextualVariables(params: {
  store: AppStoreData;
  tenantId: string;
  workflow?: Workflow;
  graph?: WorkflowGraphDefinition;
  currentNodeId?: string;
}): WorkflowVariableField[] {
  const fields: WorkflowVariableField[] = [
    // Contact
    { path: 'contact.id', token: '{{contact.id}}', label: 'Contact ID', group: 'Contact', type: 'string' },
    { path: 'contact.name', token: '{{contact.name}}', label: 'Full Name', group: 'Contact', type: 'string' },
    { path: 'contact.first_name', token: '{{contact.first_name}}', label: 'First Name', group: 'Contact', type: 'string' },
    { path: 'contact.phone', token: '{{contact.phone}}', label: 'Phone Number', group: 'Contact', type: 'string' },
    { path: 'contact.email', token: '{{contact.email}}', label: 'Email Address', group: 'Contact', type: 'string' },
    { path: 'contact.company', token: '{{contact.company}}', label: 'Company', group: 'Contact', type: 'string' },
    { path: 'contact.source', token: '{{contact.source}}', label: 'Source', group: 'Contact', type: 'string' },
    { path: 'contact.lead_status', token: '{{contact.lead_status}}', label: 'Lead Status', group: 'Contact', type: 'string' },
    { path: 'contact.tags', token: '{{contact.tags}}', label: 'Tags', group: 'Contact', type: 'array' },
    { path: 'contact.assigned_user_id', token: '{{contact.assigned_user_id}}', label: 'Owner User ID', group: 'Contact', type: 'string' },

    // Conversation & Message
    { path: 'conversation.id', token: '{{conversation.id}}', label: 'Conversation ID', group: 'Conversation', type: 'string' },
    { path: 'conversation.status', token: '{{conversation.status}}', label: 'Status', group: 'Conversation', type: 'string' },
    { path: 'conversation.type', token: '{{conversation.type}}', label: 'Channel Type', group: 'Conversation', type: 'string' },
    { path: 'conversation.ai_status', token: '{{conversation.ai_status}}', label: 'AI Status', group: 'Conversation', type: 'string' },
    { path: 'conversation.assigned_user_id', token: '{{conversation.assigned_user_id}}', label: 'Assigned User ID', group: 'Conversation', type: 'string' },

    { path: 'message.id', token: '{{message.id}}', label: 'Message ID', group: 'Message', type: 'string' },
    { path: 'message.text', token: '{{message.text}}', label: 'Message Text', group: 'Message', type: 'string' },
    { path: 'message.type', token: '{{message.type}}', label: 'Message Type', group: 'Message', type: 'string' },
    { path: 'message.direction', token: '{{message.direction}}', label: 'Direction', group: 'Message', type: 'string' },
    { path: 'message.sender_name', token: '{{message.sender_name}}', label: 'Sender Name', group: 'Message', type: 'string' },
    { path: 'message.has_url', token: '{{message.has_url}}', label: 'Contains URL', group: 'Message', type: 'boolean' },
    { path: 'message.language', token: '{{message.language}}', label: 'Detected Language', group: 'Message', type: 'string' },

    // Opportunity
    { path: 'opportunity.id', token: '{{opportunity.id}}', label: 'Opportunity ID', group: 'Opportunity', type: 'string' },
    { path: 'opportunity.title', token: '{{opportunity.title}}', label: 'Title', group: 'Opportunity', type: 'string' },
    { path: 'opportunity.value', token: '{{opportunity.value}}', label: 'Value', group: 'Opportunity', type: 'number' },
    { path: 'opportunity.stage_id', token: '{{opportunity.stage_id}}', label: 'Stage ID', group: 'Opportunity', type: 'string' },
    { path: 'opportunity.pipeline_id', token: '{{opportunity.pipeline_id}}', label: 'Pipeline ID', group: 'Opportunity', type: 'string' },
    { path: 'opportunity.status', token: '{{opportunity.status}}', label: 'Status', group: 'Opportunity', type: 'string' },

    // Assigned User
    { path: 'assigned_user.id', token: '{{assigned_user.id}}', label: 'Assigned User ID', group: 'Assigned User', type: 'string' },
    { path: 'assigned_user.name', token: '{{assigned_user.name}}', label: 'Assigned User Name', group: 'Assigned User', type: 'string' },
    { path: 'assigned_user.email', token: '{{assigned_user.email}}', label: 'Assigned User Email', group: 'Assigned User', type: 'string' },
    { path: 'assigned_user.role', token: '{{assigned_user.role}}', label: 'Assigned User Role', group: 'Assigned User', type: 'string' },

    // Social / Trigger Event Details
    { path: 'social.platform', token: '{{social.platform}}', label: 'Platform', group: 'Trigger Event', type: 'string' },
    { path: 'social.account_id', token: '{{social.account_id}}', label: 'Connected Account ID', group: 'Trigger Event', type: 'string' },
    { path: 'social.account_name', token: '{{social.account_name}}', label: 'Connected Account Name', group: 'Trigger Event', type: 'string' },
    { path: 'social.comment_id', token: '{{social.comment_id}}', label: 'Comment ID', group: 'Trigger Event', type: 'string' },
    { path: 'social.post_id', token: '{{social.post_id}}', label: 'Post / Media ID', group: 'Trigger Event', type: 'string' },
    { path: 'social.video_id', token: '{{social.video_id}}', label: 'Video ID', group: 'Trigger Event', type: 'string' },
    { path: 'social.story_id', token: '{{social.story_id}}', label: 'Story ID', group: 'Trigger Event', type: 'string' },
    { path: 'social.event_field', token: '{{social.event_field}}', label: 'Webhook Event Field', group: 'Trigger Event', type: 'string' },

    // Calendar & Appointment Booking
    { path: 'booking_page.url', token: '{{booking_page.url}}', label: 'Booking Page URL', group: 'Calendar & Booking', type: 'string' },
    { path: 'appointment.id', token: '{{appointment.id}}', label: 'Appointment ID', group: 'Calendar & Booking', type: 'string' },
    { path: 'appointment.date', token: '{{appointment.date}}', label: 'Appointment Date', group: 'Calendar & Booking', type: 'string' },
    { path: 'appointment.time', token: '{{appointment.time}}', label: 'Appointment Time', group: 'Calendar & Booking', type: 'string' },
    { path: 'appointment.service', token: '{{appointment.service}}', label: 'Appointment Service', group: 'Calendar & Booking', type: 'string' },
    { path: 'appointment.status', token: '{{appointment.status}}', label: 'Appointment Status', group: 'Calendar & Booking', type: 'string' },
    { path: 'appointment.reschedule_url', token: '{{appointment.reschedule_url}}', label: 'Reschedule URL', group: 'Calendar & Booking', type: 'string' },
    { path: 'appointment.cancel_url', token: '{{appointment.cancel_url}}', label: 'Cancel URL', group: 'Calendar & Booking', type: 'string' },
    { path: 'calendar.name', token: '{{calendar.name}}', label: 'Calendar Name', group: 'Calendar & Booking', type: 'string' },

    // Storage & Files
    { path: 'file.id', token: '{{file.id}}', label: 'File ID', group: 'Storage & Files', type: 'string' },
    { path: 'file.name', token: '{{file.name}}', label: 'File Name', group: 'Storage & Files', type: 'string' },
    { path: 'file.url', token: '{{file.url}}', label: 'File URL', group: 'Storage & Files', type: 'string' },
    { path: 'file.type', token: '{{file.type}}', label: 'File Type', group: 'Storage & Files', type: 'string' },
    { path: 'file.size', token: '{{file.size}}', label: 'File Size (bytes)', group: 'Storage & Files', type: 'number' },

    // Workflow / Trigger metadata
    { path: 'workflow.id', token: '{{workflow.id}}', label: 'Workflow ID', group: 'Workflow', type: 'string' },
    { path: 'workflow.name', token: '{{workflow.name}}', label: 'Workflow Name', group: 'Workflow', type: 'string' },
    { path: 'workflow.execution_id', token: '{{workflow.execution_id}}', label: 'Execution ID', group: 'Workflow', type: 'string' },
    { path: 'workflow.trigger.event', token: '{{workflow.trigger.event}}', label: 'Trigger Event', group: 'Workflow', type: 'string' },
    { path: 'workflow.trigger.source', token: '{{workflow.trigger.source}}', label: 'Trigger Source', group: 'Workflow', type: 'string' },
    { path: 'workflow.now', token: '{{workflow.now}}', label: 'Current Timestamp', group: 'Workflow', type: 'date' },
    { path: 'loop.item', token: '{{loop.item}}', label: 'Current Loop Item', group: 'Loop', type: 'object' },
    { path: 'loop.index', token: '{{loop.index}}', label: 'Current Loop Index', group: 'Loop', type: 'number' },
    { path: 'loop.total', token: '{{loop.total}}', label: 'Loop Total Items', group: 'Loop', type: 'number' },
    { path: 'trigger.payload.driveFileId', token: '{{trigger.payload.driveFileId}}', label: 'Google Drive File ID', group: 'Google Drive', type: 'string' },
    { path: 'trigger.payload.fileName', token: '{{trigger.payload.fileName}}', label: 'Drive File Name', group: 'Google Drive', type: 'string' },
    { path: 'trigger.payload.mimeType', token: '{{trigger.payload.mimeType}}', label: 'Drive MIME Type', group: 'Google Drive', type: 'string' },
    { path: 'trigger.payload.folderId', token: '{{trigger.payload.folderId}}', label: 'Drive Folder ID', group: 'Google Drive', type: 'string' },
    { path: 'trigger.payload.webViewLink', token: '{{trigger.payload.webViewLink}}', label: 'Drive Web View Link', group: 'Google Drive', type: 'string' },
    { path: 'trigger.payload.tag', token: '{{trigger.payload.tag}}', label: 'Changed Tag Name', group: 'Tags', type: 'string' },
  ];

  // Dynamic tenant custom fields (exclude archived fields from new workflow pickers; legacy workflows still resolve stored keys at runtime)
  const customFields = (params.store.customFields || []).filter(
    (cf) => cf.tenantId === params.tenantId && cf.status !== 'archived'
  );
  for (const cf of customFields) {
    const safeKey = String(cf.key || cf.id).replace(/[^a-zA-Z0-9_]/g, '_');
    fields.push({
      path: `contact.custom_fields.${safeKey}`,
      token: `{{contact.custom_fields.${safeKey}}}`,
      label: cf.name || cf.key,
      group: 'Contact Custom Fields',
      type: cf.fieldType || 'string',
    });
  }

  // Contextual upstream action & webhook outputs
  const graph = params.graph || params.workflow?.graph;
  if (graph) {
    const upstreamIds = params.currentNodeId
      ? findUpstreamNodeIds(graph, params.currentNodeId)
      : new Set(graph.nodes.map((n) => n.id));

    for (const node of graph.nodes) {
      if (!upstreamIds.has(node.id)) continue;
      if (node.kind === 'http_request') {
        const key = String(node.config?.outputKey || node.id).replace(/[^a-zA-Z0-9_]/g, '_');
        fields.push(
          {
            path: `action.${key}.output.status`,
            token: `{{action.${key}.output.status}}`,
            label: `${node.label} — HTTP Status`,
            group: 'Upstream Outputs',
            type: 'number',
            sourceNodeId: node.id,
          },
          {
            path: `action.${key}.output.body`,
            token: `{{action.${key}.output.body}}`,
            label: `${node.label} — Response Body`,
            group: 'Upstream Outputs',
            type: 'object',
            sourceNodeId: node.id,
          }
        );
        const mappings = Array.isArray(node.config?.responseMappings) ? node.config.responseMappings : [];
        for (const m of mappings) {
          if (m?.variableName) {
            const vName = String(m.variableName).replace(/[^a-zA-Z0-9_]/g, '_');
            fields.push({
              path: `vars.${vName}`,
              token: `{{vars.${vName}}}`,
              label: `${node.label} → ${vName}`,
              group: 'Mapped Variables',
              type: 'string',
              sourceNodeId: node.id,
            });
          }
        }
      } else if (node.kind === 'action' && node.actionId) {
        const def = getWorkflowAction(node.actionId);
        if (def) {
          const slug = node.actionId.replace(/[^a-zA-Z0-9_]/g, '_');
          for (const out of def.outputSchema) {
            fields.push({
              path: `action.${slug}.output.${out.key}`,
              token: `{{action.${slug}.output.${out.key}}}`,
              label: `${node.label} — ${out.label}`,
              group: 'Upstream Outputs',
              type: out.type,
              sourceNodeId: node.id,
            });
            // Also expose node-specific handle to prevent collisions when same action is used twice
            fields.push({
              path: `nodes.${node.id}.output.${out.key}`,
              token: `{{nodes.${node.id}.output.${out.key}}}`,
              label: `${node.label} (${node.id}) — ${out.label}`,
              group: 'Node Outputs',
              type: out.type,
              sourceNodeId: node.id,
            });
          }
        }
      }
    }
  }

  return fields;
}

/**
 * Builds the runtime variable dictionary for a live/test workflow execution.
 */
export function buildRuntimeVariableContext(params: {
  store: AppStoreData;
  tenantId: string;
  workflow: Workflow;
  executionId: string;
  triggerEvent: string;
  triggerPayload: Record<string, unknown>;
  contactId?: string;
  conversationId?: string;
  actionOutputs?: Record<string, Record<string, unknown>>;
  extraVars?: Record<string, unknown>;
}): Record<string, unknown> {
  const contact = params.contactId
    ? params.store.contacts.find((c) => c.id === params.contactId && c.tenantId === params.tenantId)
    : undefined;
  const conversation = params.conversationId
    ? params.store.conversations.find((c) => c.id === params.conversationId && c.tenantId === params.tenantId)
    : undefined;
  const latestOpp = contact
    ? params.store.opportunities.find((o) => o.tenantId === params.tenantId && o.contactId === contact.id)
    : undefined;

  const assignedUserId = String(
    conversation?.assignedUserId ||
      contact?.assignedUserId ||
      latestOpp?.assignedUserId ||
      params.triggerPayload.assignedUser ||
      params.triggerPayload.assignedUserId ||
      ''
  );
  const assignedUser = assignedUserId
    ? params.store.users.find((u) => u.id === assignedUserId && u.tenantId === params.tenantId)
    : undefined;

  const fullName = String(contact?.name || params.triggerPayload.contactName || '');
  const firstName = fullName.split(/\s+/)[0] || '';

  return {
    contact: {
      id: contact?.id || params.triggerPayload.contactId || '',
      name: fullName,
      first_name: firstName,
      phone: contact?.phone || params.triggerPayload.contactPhone || '',
      email: contact?.email || params.triggerPayload.contactEmail || '',
      company: contact?.company || params.triggerPayload.company || '',
      source: contact?.source || params.triggerPayload.source || '',
      lead_status: contact?.leadStatus || params.triggerPayload.leadStatus || '',
      tags: contact?.tags || params.triggerPayload.tags || [],
      assigned_user_id: contact?.assignedUserId || '',
      custom_fields: contact?.customFields || {},
    },
    conversation: {
      id: conversation?.id || params.triggerPayload.conversationId || '',
      status: conversation?.status || params.triggerPayload.conversationStatus || '',
      type: conversation?.type || params.triggerPayload.channel || '',
      ai_status: conversation?.aiStatus || '',
      assigned_user_id: conversation?.assignedUserId || '',
      platform: conversation?.platform || params.triggerPayload.platform || 'whatsapp',
    },
    assigned_user: {
      id: assignedUser?.id || assignedUserId || '',
      name: assignedUser?.name || '',
      email: assignedUser?.email || '',
      role: assignedUser?.role || '',
    },
    social: {
      platform: String(params.triggerPayload.platform || conversation?.platform || ''),
      account_id: String(params.triggerPayload.accountId || conversation?.providerAccountId || ''),
      account_name: String(params.triggerPayload.accountName || ''),
      comment_id: String(params.triggerPayload.commentId || ''),
      post_id: String(params.triggerPayload.postId || params.triggerPayload.mediaId || ''),
      video_id: String(params.triggerPayload.videoId || ''),
      story_id: String(params.triggerPayload.storyId || ''),
      event_field: String(params.triggerPayload.rawField || ''),
    },
    message: {
      id: params.triggerPayload.messageId || '',
      text: params.triggerPayload.messageText || '',
      type: params.triggerPayload.messageType || 'text',
      direction: params.triggerPayload.direction || '',
      sender_name: params.triggerPayload.senderName || fullName,
      has_url: Boolean(params.triggerPayload.hasUrl),
      language: params.triggerPayload.language || '',
    },
    opportunity: {
      id: latestOpp?.id || params.triggerPayload.opportunityId || '',
      title: latestOpp?.title || params.triggerPayload.opportunityTitle || '',
      value: latestOpp?.value ?? params.triggerPayload.opportunityValue ?? 0,
      stage_id: latestOpp?.stageId || params.triggerPayload.stageId || '',
      pipeline_id: latestOpp?.pipelineId || params.triggerPayload.pipelineId || '',
      status: latestOpp?.status || params.triggerPayload.opportunityStatus || '',
    },
    booking_page: {
      url: String(params.triggerPayload.bookingPageUrl || ''),
      id: String(params.triggerPayload.bookingPageId || ''),
    },
    appointment: {
      id: String(params.triggerPayload.appointmentId || ''),
      date: String(params.triggerPayload.date || ''),
      time: String(params.triggerPayload.time || ''),
      service: String(params.triggerPayload.serviceName || params.triggerPayload.title || ''),
      status: String(params.triggerPayload.status || ''),
      reschedule_url: String(params.triggerPayload.rescheduleUrl || ''),
      cancel_url: String(params.triggerPayload.cancelUrl || ''),
    },
    calendar: {
      id: String(params.triggerPayload.calendarId || ''),
      name: String(params.triggerPayload.calendarName || ''),
    },
    workflow: {
      id: params.workflow?.id || '',
      name: params.workflow?.name || '',
      execution_id: params.executionId,
      now: new Date().toISOString(),
      trigger: {
        event: params.triggerEvent,
        source: String(params.triggerPayload.source || params.triggerPayload.origin || 'event'),
        payload: params.triggerPayload,
      },
    },
    trigger: params.triggerPayload,
    action: params.actionOutputs || {},
    nodes: params.actionOutputs || {},
    steps: params.actionOutputs || {},
    vars: params.extraVars || {},
    // Flat aliases so legacy condition rules keep working seamlessly
    ...params.triggerPayload,
    contactName: fullName,
    contactPhone: contact?.phone || params.triggerPayload.contactPhone || '',
    tags: contact?.tags || params.triggerPayload.tags || [],
    company: contact?.company || params.triggerPayload.company || '',
  };
}
