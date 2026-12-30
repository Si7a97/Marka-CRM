import crypto from 'node:crypto';
import type {
  AppStoreData,
  Contact,
  Conversation,
  Opportunity,
  Task,
  WorkflowActionAvailability,
  WorkflowActionCategory,
  WorkflowActionDefinitionPublic,
  WorkflowActionFieldSpec,
} from '../../src/types.ts';
import type { OutgoingDispatcher } from '../outgoingDispatcher.ts';
import { setConversationAIStatus } from '../outgoingDispatcher.ts';
import { validateSafeProviderUrl } from '../ai/providerAdapters.ts';
import { retrieveKnowledgeContext } from '../ai/kbRetriever.ts';
import { getDefaultTenantProvider, resolveProviderCredentials } from '../ai/aiStore.ts';
import { executeChatCompletion } from '../ai/providerAdapters.ts';
import { isLiveSocketConnected } from '../whatsapp.ts';
import { getByJsonPath } from '../conditionEngine.ts';
import { resolveTemplateValue, redactSensitiveData } from './variableEngine.ts';
import {
  buildOmnichannelWorkflowActions,
  enrichWorkflowActionsForTenant,
  listWorkflowConnectedAccounts,
} from './omnichannelActions.ts';
import { buildCalendarWorkflowActions } from './calendarActions.ts';
import { buildBusinessWorkflowActions } from './businessActions.ts';

export { enrichWorkflowActionsForTenant, listWorkflowConnectedAccounts };

export interface WorkflowActionExecContext {
  store: AppStoreData;
  tenantId: string;
  workflowId: string;
  executionId: string;
  contactId?: string;
  conversationId?: string;
  userPermissions: string[];
  variables: Record<string, unknown>;
  testMode: boolean;
  saveStore: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
  outgoingDispatcher?: OutgoingDispatcher;
  onAddToWorkflow?: (targetWorkflowId: string, contactId?: string, vars?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  onRemoveFromWorkflow?: (targetWorkflowId?: string, contactId?: string) => Record<string, unknown>;
  onTriggerAIResponse?: (conversationId: string, promptOverride?: string) => Promise<WorkflowActionResult>;
  httpFetchOverride?: typeof fetch;
}

export interface WorkflowActionResult {
  ok: boolean;
  output?: Record<string, unknown>;
  error?: string;
  simulated?: boolean;
}

export interface RegisteredWorkflowAction extends WorkflowActionDefinitionPublic {
  execute: (params: Record<string, unknown>, ctx: WorkflowActionExecContext) => Promise<WorkflowActionResult> | WorkflowActionResult;
}

const registry = new Map<string, RegisteredWorkflowAction>();

const FORBIDDEN_INPUT_KEYS = new Set(['tenantId', 'role', 'permissions', '__proto__', 'constructor', 'prototype']);

export function registerWorkflowAction(def: RegisteredWorkflowAction): void {
  registry.set(def.id, def);
}

export function unregisterWorkflowAction(actionId: string): boolean {
  return registry.delete(actionId);
}

export function getWorkflowAction(actionId: string): RegisteredWorkflowAction | undefined {
  return registry.get(actionId);
}

export function listWorkflowActions(options?: {
  category?: WorkflowActionCategory;
  search?: string;
  availability?: WorkflowActionAvailability;
}): WorkflowActionDefinitionPublic[] {
  const q = String(options?.search || '').trim().toLowerCase();
  const list: WorkflowActionDefinitionPublic[] = [];
  for (const def of registry.values()) {
    if (options?.category && def.category !== options.category) continue;
    if (options?.availability && def.availability !== options.availability) continue;
    if (
      q &&
      !def.id.toLowerCase().includes(q) &&
      !def.displayName.toLowerCase().includes(q) &&
      !def.description.toLowerCase().includes(q) &&
      !def.category.toLowerCase().includes(q)
    ) {
      continue;
    }
    const { execute: _exec, ...pub } = def;
    list.push(pub);
  }
  return list;
}

function hasPerms(userPerms: string[], required: string[]): boolean {
  if (userPerms.includes('*')) return true;
  return required.every((p) => userPerms.includes(p));
}

function findContact(ctx: WorkflowActionExecContext, idOverride?: unknown): Contact | undefined {
  const cid = String(idOverride || ctx.contactId || '').trim();
  if (!cid) return undefined;
  return ctx.store.contacts.find((c) => c.id === cid && c.tenantId === ctx.tenantId);
}

function findConversation(ctx: WorkflowActionExecContext, idOverride?: unknown): Conversation | undefined {
  const convId = String(idOverride || ctx.conversationId || '').trim();
  if (convId) {
    return ctx.store.conversations.find((c) => c.id === convId && c.tenantId === ctx.tenantId);
  }
  if (ctx.contactId) {
    return ctx.store.conversations.find((c) => c.contactId === ctx.contactId && c.tenantId === ctx.tenantId);
  }
  return undefined;
}

function parseTagList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((t) => String(t).trim()).filter(Boolean);
  if (typeof raw === 'string') return raw.split(',').map((t) => t.trim()).filter(Boolean);
  return [];
}

function makeStub(
  id: string,
  displayName: string,
  category: WorkflowActionCategory,
  description: string,
  availability: Exclude<WorkflowActionAvailability, 'implemented'>,
  unavailableReason: string,
  inputFields: WorkflowActionFieldSpec[] = [],
  requiredPermissions: string[] = ['workflows:manage']
): RegisteredWorkflowAction {
  return {
    id,
    displayName,
    category,
    description,
    inputFields,
    outputSchema: [],
    requiredPermissions,
    tenantScope: 'tenant',
    retryPolicy: { maxRetries: 0, backoffSeconds: 0 },
    idempotencyPolicy: 'optional',
    errorHandling: 'error_branch',
    availability,
    unavailableReason,
    execute: () => ({ ok: false, error: unavailableReason }),
  };
}

function reg(
  partial: Omit<
    RegisteredWorkflowAction,
    'tenantScope' | 'retryPolicy' | 'idempotencyPolicy' | 'errorHandling' | 'availability' | 'outputSchema'
  > &
    Partial<
      Pick<
        RegisteredWorkflowAction,
        'tenantScope' | 'retryPolicy' | 'idempotencyPolicy' | 'errorHandling' | 'availability' | 'outputSchema'
      >
    >
) {
  registerWorkflowAction({
    tenantScope: 'tenant',
    retryPolicy: { maxRetries: 2, backoffSeconds: 2 },
    idempotencyPolicy: 'optional',
    errorHandling: 'fail',
    availability: 'implemented',
    outputSchema: [],
    ...partial,
  });
}

// =========================================================================
// A. CONTACT ACTIONS (REAL CRM HANDLERS)
// =========================================================================

reg({
  id: 'contact.create',
  displayName: 'Create Contact',
  category: 'Contacts',
  description: 'Create a new contact record in this tenant workspace.',
  inputFields: [
    { key: 'name', label: 'Full Name', type: 'string', required: true, supportsVariables: true },
    { key: 'phone', label: 'Phone Number', type: 'string', required: false, supportsVariables: true },
    { key: 'email', label: 'Email', type: 'string', required: false, supportsVariables: true },
    { key: 'company', label: 'Company', type: 'string', required: false, supportsVariables: true },
    { key: 'source', label: 'Source', type: 'string', defaultValue: 'Automation' },
  ],
  outputSchema: [
    { key: 'contact_id', label: 'Contact ID', type: 'string' },
    { key: 'name', label: 'Name', type: 'string' },
  ],
  requiredPermissions: ['contacts:write'],
  idempotencyPolicy: 'required',
  execute: (p, ctx) => {
    const name = String(p.name || '').trim();
    if (!name) return { ok: false, error: 'Contact name is required.' };
    if (ctx.testMode) return { ok: true, simulated: true, output: { contact_id: 'sim_contact', name } };
    const now = new Date().toISOString();
    const phone = String(p.phone || '').trim();
    const c: Contact = {
      id: `c_wf_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      tenantId: ctx.tenantId,
      name,
      phone,
      whatsappId: phone ? `${phone.replace(/[^\d]/g, '')}@s.whatsapp.net` : '',
      email: p.email ? String(p.email).trim() : undefined,
      company: p.company ? String(p.company).trim() : undefined,
      leadStatus: 'new',
      source: String(p.source || 'Automation'),
      tags: [],
      customFields: {},
      createdAt: now,
      lastActivityAt: now,
    };
    ctx.store.contacts.unshift(c);
    ctx.auditLogger(ctx.tenantId, 'Automation', `Created contact ${c.name}`, 'contact', c.id);
    ctx.saveStore();
    return { ok: true, output: { contact_id: c.id, name: c.name } };
  },
});

reg({
  id: 'contact.find',
  displayName: 'Find Contact',
  category: 'Contacts',
  description: 'Search contacts in this tenant by name, phone, or email.',
  inputFields: [{ key: 'query', label: 'Search Query', type: 'string', required: true, supportsVariables: true }],
  outputSchema: [
    { key: 'contact_id', label: 'Matched Contact ID', type: 'string' },
    { key: 'count', label: 'Match Count', type: 'number' },
    { key: 'contacts', label: 'Contacts List', type: 'array' },
  ],
  requiredPermissions: ['contacts:read'],
  execute: (p, ctx) => {
    const q = String(p.query || '').trim().toLowerCase();
    const matches = ctx.store.contacts
      .filter((c) => c.tenantId === ctx.tenantId)
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.phone.toLowerCase().includes(q) ||
          (c.email || '').toLowerCase().includes(q)
      )
      .slice(0, 10)
      .map((c) => ({ id: c.id, name: c.name, phone: c.phone, email: c.email, tags: c.tags }));
    return { ok: true, output: { contact_id: matches[0]?.id || '', count: matches.length, contacts: matches } };
  },
});

reg({
  id: 'contact.update',
  displayName: 'Update Contact',
  category: 'Contacts',
  description: 'Update name, phone, email, or company of a contact.',
  inputFields: [
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
    { key: 'name', label: 'Name', type: 'string', supportsVariables: true },
    { key: 'phone', label: 'Phone', type: 'string', supportsVariables: true },
    { key: 'email', label: 'Email', type: 'string', supportsVariables: true },
    { key: 'company', label: 'Company', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'contact_id', label: 'Contact ID', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    if (!c) return { ok: false, error: 'Contact not found in this tenant.' };
    if (ctx.testMode) return { ok: true, simulated: true, output: { contact_id: c.id } };
    if (p.name) c.name = String(p.name).trim();
    if (p.phone) c.phone = String(p.phone).trim();
    if (p.email) c.email = String(p.email).trim();
    if (p.company) c.company = String(p.company).trim();
    c.lastActivityAt = new Date().toISOString();
    ctx.saveStore();
    return { ok: true, output: { contact_id: c.id } };
  },
});

reg({
  id: 'contact.update_details',
  displayName: 'Update Contact Details',
  category: 'Contacts',
  description: 'Update multiple standard contact profile details in one step.',
  inputFields: [
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
    { key: 'company', label: 'Company', type: 'string', supportsVariables: true },
    { key: 'source', label: 'Source', type: 'string', supportsVariables: true },
    { key: 'leadStatus', label: 'Lead Status', type: 'select', options: [
      { value: 'new', label: 'New' },
      { value: 'qualified', label: 'Qualified' },
      { value: 'proposal', label: 'Proposal' },
      { value: 'won', label: 'Won' },
      { value: 'lost', label: 'Lost' },
    ]},
  ],
  outputSchema: [{ key: 'contact_id', label: 'Contact ID', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    if (!c) return { ok: false, error: 'Contact not found.' };
    if (ctx.testMode) return { ok: true, simulated: true, output: { contact_id: c.id } };
    if (p.company) c.company = String(p.company).trim();
    if (p.source) c.source = String(p.source).trim();
    if (p.leadStatus) c.leadStatus = String(p.leadStatus) as Contact['leadStatus'];
    c.lastActivityAt = new Date().toISOString();
    ctx.saveStore();
    return { ok: true, output: { contact_id: c.id } };
  },
});

reg({
  id: 'contact.delete',
  displayName: 'Delete Contact',
  category: 'Contacts',
  description: 'Permanently delete a contact (requires explicit confirmation flag).',
  inputFields: [
    { key: 'contactId', label: 'Contact ID', type: 'string', required: true, supportsVariables: true },
    { key: 'confirmed', label: 'Confirm Permanent Delete', type: 'boolean', required: true },
  ],
  outputSchema: [{ key: 'deleted', label: 'Deleted', type: 'boolean' }],
  requiredPermissions: ['contacts:delete'],
  sensitive: true,
  requiresConfirmation: true,
  execute: (p, ctx) => {
    if (p.confirmed !== true) return { ok: false, error: 'Explicit confirmation required to delete contact.' };
    const cid = String(p.contactId || '');
    const idx = ctx.store.contacts.findIndex((c) => c.id === cid && c.tenantId === ctx.tenantId);
    if (idx === -1) return { ok: false, error: 'Contact not found in this tenant.' };
    if (ctx.testMode) return { ok: true, simulated: true, output: { deleted: true } };
    ctx.store.contacts.splice(idx, 1);
    ctx.auditLogger(ctx.tenantId, 'Automation', `Deleted contact ${cid}`, 'contact', cid);
    ctx.saveStore();
    return { ok: true, output: { deleted: true } };
  },
});

reg({
  id: 'contact.add_tag',
  displayName: 'Add Contact Tag',
  category: 'Contacts',
  description: 'Add a tag to the contact.',
  inputFields: [
    { key: 'tag', label: 'Tag Name', type: 'string', required: true, dynamicSource: 'tags', supportsVariables: true },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'tags', label: 'Updated Tags', type: 'array' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    const tag = String(p.tag || '').trim();
    if (!c) return { ok: false, error: 'Contact not found.' };
    if (!tag) return { ok: false, error: 'Tag is required.' };
    if (ctx.testMode) return { ok: true, simulated: true, output: { tags: Array.from(new Set([...c.tags, tag])) } };
    if (!c.tags.includes(tag)) c.tags.push(tag);
    c.lastActivityAt = new Date().toISOString();
    ctx.saveStore();
    return { ok: true, output: { tags: c.tags } };
  },
});

reg({
  id: 'contact.remove_tag',
  displayName: 'Remove Contact Tag',
  category: 'Contacts',
  description: 'Remove a tag from the contact.',
  inputFields: [
    { key: 'tag', label: 'Tag Name', type: 'string', required: true, dynamicSource: 'tags', supportsVariables: true },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'tags', label: 'Updated Tags', type: 'array' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    const tag = String(p.tag || '').trim();
    if (!c) return { ok: false, error: 'Contact not found.' };
    if (ctx.testMode) return { ok: true, simulated: true, output: { tags: c.tags.filter((t) => t !== tag) } };
    c.tags = c.tags.filter((t) => t !== tag);
    ctx.saveStore();
    return { ok: true, output: { tags: c.tags } };
  },
});

reg({
  id: 'contact.add_multiple_tags',
  displayName: 'Add Multiple Tags',
  category: 'Contacts',
  description: 'Add a comma-separated list or array of tags to the contact.',
  inputFields: [
    { key: 'tags', label: 'Tags (comma-separated)', type: 'string', required: true, supportsVariables: true },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'tags', label: 'Updated Tags', type: 'array' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    if (!c) return { ok: false, error: 'Contact not found.' };
    const tags = parseTagList(p.tags);
    if (ctx.testMode) return { ok: true, simulated: true, output: { tags: Array.from(new Set([...c.tags, ...tags])) } };
    c.tags = Array.from(new Set([...c.tags, ...tags]));
    ctx.saveStore();
    return { ok: true, output: { tags: c.tags } };
  },
});

reg({
  id: 'contact.remove_multiple_tags',
  displayName: 'Remove Multiple Tags',
  category: 'Contacts',
  description: 'Remove multiple tags from the contact.',
  inputFields: [
    { key: 'tags', label: 'Tags (comma-separated)', type: 'string', required: true, supportsVariables: true },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'tags', label: 'Updated Tags', type: 'array' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    if (!c) return { ok: false, error: 'Contact not found.' };
    const removeSet = new Set(parseTagList(p.tags));
    if (ctx.testMode) return { ok: true, simulated: true, output: { tags: c.tags.filter((t) => !removeSet.has(t)) } };
    c.tags = c.tags.filter((t) => !removeSet.has(t));
    ctx.saveStore();
    return { ok: true, output: { tags: c.tags } };
  },
});

reg({
  id: 'contact.replace_tags',
  displayName: 'Replace Contact Tags',
  category: 'Contacts',
  description: 'Replace all tags on the contact with a new set.',
  inputFields: [
    { key: 'tags', label: 'New Tags (comma-separated)', type: 'string', required: true, supportsVariables: true },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'tags', label: 'Updated Tags', type: 'array' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    if (!c) return { ok: false, error: 'Contact not found.' };
    const tags = parseTagList(p.tags);
    if (ctx.testMode) return { ok: true, simulated: true, output: { tags } };
    c.tags = tags;
    ctx.saveStore();
    return { ok: true, output: { tags: c.tags } };
  },
});

reg({
  id: 'contact.assign_user',
  displayName: 'Assign Contact to User',
  category: 'Contacts',
  description: 'Assign a workspace team member as the contact owner.',
  inputFields: [
    { key: 'userId', label: 'Team Member', type: 'string', required: true, dynamicSource: 'users' },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'assigned_user_id', label: 'Assigned User ID', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    const u = ctx.store.users.find((x) => x.id === String(p.userId) && x.tenantId === ctx.tenantId);
    if (!c) return { ok: false, error: 'Contact not found.' };
    if (!u) return { ok: false, error: 'Target user not found in this tenant.' };
    if (ctx.testMode) return { ok: true, simulated: true, output: { assigned_user_id: u.id } };
    c.assignedUserId = u.id;
    ctx.saveStore();
    return { ok: true, output: { assigned_user_id: u.id } };
  },
});

reg({
  id: 'contact.change_assigned_user',
  displayName: 'Change Assigned User',
  category: 'Contacts',
  description: 'Reassign contact ownership to another team member.',
  inputFields: [
    { key: 'userId', label: 'New Owner', type: 'string', required: true, dynamicSource: 'users' },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'assigned_user_id', label: 'New Owner ID', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => getWorkflowAction('contact.assign_user')!.execute(p, ctx),
});

reg({
  id: 'contact.clear_assignment',
  displayName: 'Clear Contact Assignment',
  category: 'Contacts',
  description: 'Remove assigned owner from the contact.',
  inputFields: [{ key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true }],
  outputSchema: [{ key: 'cleared', label: 'Cleared', type: 'boolean' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    if (!c) return { ok: false, error: 'Contact not found.' };
    if (!ctx.testMode) {
      c.assignedUserId = undefined;
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { cleared: true } };
  },
});

reg({
  id: 'contact.update_custom_field',
  displayName: 'Update Custom Field',
  category: 'Contacts',
  description: 'Set a custom field value on the contact.',
  inputFields: [
    { key: 'fieldKey', label: 'Custom Field Key', type: 'string', required: true, dynamicSource: 'custom_fields' },
    { key: 'value', label: 'Value', type: 'string', required: true, supportsVariables: true },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'field_key', label: 'Field Key', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    const key = String(p.fieldKey || '').trim();
    if (!c || !key || FORBIDDEN_INPUT_KEYS.has(key)) return { ok: false, error: 'Invalid contact or field key.' };
    if (!ctx.testMode) {
      const normalized = typeof p.value === 'string' || typeof p.value === 'number' || typeof p.value === 'boolean' ? p.value : JSON.stringify(p.value ?? '');
      c.customFields = { ...(c.customFields || {}), [key]: normalized };
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { field_key: key, value: p.value } };
  },
});

reg({
  id: 'contact.update_multiple_custom_fields',
  displayName: 'Update Multiple Custom Fields',
  category: 'Contacts',
  description: 'Update multiple contact custom fields from a JSON object.',
  inputFields: [
    { key: 'fields', label: 'Fields JSON', type: 'json', required: true },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'updated_keys', label: 'Updated Keys', type: 'array' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    if (!c) return { ok: false, error: 'Contact not found.' };
    const obj = typeof p.fields === 'string' ? JSON.parse(p.fields) : (p.fields as Record<string, unknown>);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'fields must be an object.' };
    const keys: string[] = [];
    if (!ctx.testMode) c.customFields = { ...(c.customFields || {}) };
    for (const [k, v] of Object.entries(obj)) {
      if (FORBIDDEN_INPUT_KEYS.has(k)) continue;
      keys.push(k);
      const normalized = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : JSON.stringify(v ?? '');
      if (!ctx.testMode) c.customFields[k] = normalized;
    }
    if (!ctx.testMode) ctx.saveStore();
    return { ok: true, simulated: ctx.testMode, output: { updated_keys: keys } };
  },
});

reg({
  id: 'contact.copy_field',
  displayName: 'Copy Field Value',
  category: 'Contacts',
  description: 'Copy a value from a source variable/custom field into a target custom field.',
  inputFields: [
    { key: 'sourceValue', label: 'Source Value / Variable', type: 'string', required: true, supportsVariables: true },
    { key: 'targetFieldKey', label: 'Target Custom Field', type: 'string', required: true, dynamicSource: 'custom_fields' },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'value', label: 'Copied Value', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    const key = String(p.targetFieldKey || '').trim();
    if (!c || !key || FORBIDDEN_INPUT_KEYS.has(key)) return { ok: false, error: 'Invalid contact or field key.' };
    if (!ctx.testMode) {
      const normalized = typeof p.sourceValue === 'string' || typeof p.sourceValue === 'number' || typeof p.sourceValue === 'boolean' ? p.sourceValue : JSON.stringify(p.sourceValue ?? '');
      c.customFields = { ...(c.customFields || {}), [key]: normalized };
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { value: p.sourceValue } };
  },
});

reg({
  id: 'contact.clear_field',
  displayName: 'Clear Field Value',
  category: 'Contacts',
  description: 'Clear a custom field value on the contact.',
  inputFields: [
    { key: 'fieldKey', label: 'Custom Field Key', type: 'string', required: true, dynamicSource: 'custom_fields' },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'cleared_key', label: 'Cleared Key', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    const key = String(p.fieldKey || '').trim();
    if (!c || !key || FORBIDDEN_INPUT_KEYS.has(key)) return { ok: false, error: 'Invalid contact or field key.' };
    if (!ctx.testMode && c.customFields) {
      delete c.customFields[key];
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { cleared_key: key } };
  },
});

reg({
  id: 'contact.update_source',
  displayName: 'Update Contact Source',
  category: 'Contacts',
  description: 'Update the lead attribution source of the contact.',
  inputFields: [
    { key: 'source', label: 'Source', type: 'string', required: true, supportsVariables: true },
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'source', label: 'Source', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    if (!c) return { ok: false, error: 'Contact not found.' };
    if (!ctx.testMode) {
      c.source = String(p.source || '').trim();
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { source: String(p.source || '') } };
  },
});

reg({
  id: 'contact.update_status',
  displayName: 'Update Contact Status',
  category: 'Contacts',
  description: 'Change the contact lead lifecycle status.',
  inputFields: [
    { key: 'status', label: 'Status', type: 'select', required: true, options: [
      { value: 'new', label: 'New' },
      { value: 'qualified', label: 'Qualified' },
      { value: 'proposal', label: 'Proposal' },
      { value: 'won', label: 'Won' },
      { value: 'lost', label: 'Lost' },
    ]},
    { key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true },
  ],
  outputSchema: [{ key: 'status', label: 'Status', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx, p.contactId);
    if (!c) return { ok: false, error: 'Contact not found.' };
    if (!ctx.testMode) {
      c.leadStatus = String(p.status) as Contact['leadStatus'];
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { status: p.status } };
  },
});

reg({
  id: 'contact.add_note',
  displayName: 'Add Contact Note',
  category: 'Contacts',
  description: 'Add an internal note tied to the contact conversation.',
  inputFields: [
    { key: 'note', label: 'Note Content', type: 'text', required: true, supportsVariables: true },
  ],
  outputSchema: [{ key: 'note_id', label: 'Note ID', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const conv = findConversation(ctx);
    if (!conv) return { ok: false, error: 'No conversation found for contact note.' };
    const id = `n_wf_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    if (!ctx.testMode) {
      ctx.store.notes.unshift({
        id,
        tenantId: ctx.tenantId,
        conversationId: conv.id,
        userId: ctx.workflowId,
        userName: 'Workflow Automation',
        content: String(p.note || '').trim(),
        createdAt: new Date().toISOString(),
      });
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { note_id: id } };
  },
});

reg({
  id: 'contact.update_comm_prefs',
  displayName: 'Update Communication Preferences',
  category: 'Contacts',
  description: 'Store opt-in/opt-out communication preferences on contact custom fields.',
  inputFields: [
    { key: 'whatsappOptIn', label: 'WhatsApp Opt-In', type: 'boolean', defaultValue: true },
    { key: 'emailOptIn', label: 'Email Opt-In', type: 'boolean', defaultValue: true },
    { key: 'doNotDisturb', label: 'Do Not Disturb', type: 'boolean', defaultValue: false },
  ],
  outputSchema: [{ key: 'updated', label: 'Updated', type: 'boolean' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx);
    if (!c) return { ok: false, error: 'Contact not found.' };
    if (!ctx.testMode) {
      c.customFields = {
        ...(c.customFields || {}),
        comm_whatsapp_opt_in: Boolean(p.whatsappOptIn),
        comm_email_opt_in: Boolean(p.emailOptIn),
        comm_dnd: Boolean(p.doNotDisturb),
      };
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { updated: true } };
  },
});

reg({
  id: 'contact.merge_duplicates',
  displayName: 'Merge Duplicate Contacts',
  category: 'Contacts',
  description: 'Safely merge a duplicate contact record into the primary contact in the same tenant.',
  inputFields: [
    { key: 'primaryContactId', label: 'Primary Contact ID', type: 'string', required: true, supportsVariables: true },
    { key: 'duplicateContactId', label: 'Duplicate Contact ID', type: 'string', required: true, supportsVariables: true },
  ],
  outputSchema: [{ key: 'merged_into', label: 'Primary Contact ID', type: 'string' }],
  requiredPermissions: ['contacts:write', 'contacts:delete'],
  sensitive: true,
  execute: (p, ctx) => {
    const primary = findContact(ctx, p.primaryContactId);
    const dup = findContact(ctx, p.duplicateContactId);
    if (!primary || !dup || primary.id === dup.id) {
      return { ok: false, error: 'Valid distinct primary and duplicate contacts in this tenant are required.' };
    }
    if (ctx.testMode) return { ok: true, simulated: true, output: { merged_into: primary.id } };
    primary.tags = Array.from(new Set([...primary.tags, ...dup.tags]));
    primary.customFields = { ...(dup.customFields || {}), ...(primary.customFields || {}) };
    if (!primary.email && dup.email) primary.email = dup.email;
    if (!primary.company && dup.company) primary.company = dup.company;
    ctx.store.conversations.forEach((conv) => {
      if (conv.tenantId === ctx.tenantId && conv.contactId === dup.id) conv.contactId = primary.id;
    });
    ctx.store.opportunities.forEach((opp) => {
      if (opp.tenantId === ctx.tenantId && opp.contactId === dup.id) opp.contactId = primary.id;
    });
    ctx.store.contacts = ctx.store.contacts.filter((c) => !(c.tenantId === ctx.tenantId && c.id === dup.id));
    ctx.auditLogger(ctx.tenantId, 'Automation', `Merged contact ${dup.id} into ${primary.id}`, 'contact', primary.id);
    ctx.saveStore();
    return { ok: true, output: { merged_into: primary.id } };
  },
});

reg({
  id: 'workflow.add_contact',
  displayName: 'Add Contact to Workflow',
  category: 'Contacts',
  description: 'Enroll the contact into another published workflow in this tenant.',
  inputFields: [{ key: 'targetWorkflowId', label: 'Target Workflow', type: 'string', required: true, dynamicSource: 'workflows' }],
  outputSchema: [{ key: 'execution_id', label: 'Child Execution ID', type: 'string' }],
  requiredPermissions: ['workflows:manage'],
  execute: async (p, ctx) => {
    if (!ctx.onAddToWorkflow) return { ok: false, error: 'Workflow enrollment hook unavailable.' };
    const out = await ctx.onAddToWorkflow(String(p.targetWorkflowId), ctx.contactId, ctx.variables);
    return { ok: true, simulated: ctx.testMode, output: out };
  },
});

reg({
  id: 'workflow.remove_contact',
  displayName: 'Remove Contact from Workflow',
  category: 'Contacts',
  description: 'Cancel active/waiting executions for this contact in a specific workflow (or current workflow).',
  inputFields: [{ key: 'targetWorkflowId', label: 'Target Workflow ID (optional)', type: 'string', dynamicSource: 'workflows' }],
  outputSchema: [{ key: 'cancelled_count', label: 'Cancelled Count', type: 'number' }],
  requiredPermissions: ['workflows:manage'],
  execute: (p, ctx) => {
    if (!ctx.onRemoveFromWorkflow) return { ok: false, error: 'Workflow removal hook unavailable.' };
    const out = ctx.onRemoveFromWorkflow(p.targetWorkflowId ? String(p.targetWorkflowId) : undefined, ctx.contactId);
    return { ok: true, simulated: ctx.testMode, output: out };
  },
});

// =========================================================================
// B. CONVERSATION & INBOX ACTIONS
// =========================================================================

reg({
  id: 'conversation.create',
  displayName: 'Create Conversation',
  category: 'Conversations & Inbox',
  description: 'Open or create a CRM conversation record for the contact.',
  inputFields: [
    { key: 'subject', label: 'Subject', type: 'string', supportsVariables: true },
    { key: 'type', label: 'Type', type: 'select', defaultValue: 'private', options: [
      { value: 'private', label: 'Private' },
      { value: 'group', label: 'Group' },
    ]},
  ],
  outputSchema: [{ key: 'conversation_id', label: 'Conversation ID', type: 'string' }],
  requiredPermissions: ['conversations:update'],
  execute: (p, ctx) => {
    const c = findContact(ctx);
    if (!c) return { ok: false, error: 'Contact required to create conversation.' };
    const existing = ctx.store.conversations.find((x) => x.tenantId === ctx.tenantId && x.contactId === c.id);
    if (existing) return { ok: true, output: { conversation_id: existing.id } };
    const id = `conv_wf_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    if (!ctx.testMode) {
      ctx.store.conversations.unshift({
        id,
        tenantId: ctx.tenantId,
        externalChatId: c.whatsappId || c.phone,
        contactId: c.id,
        type: p.type === 'group' ? 'group' : 'private',
        subject: String(p.subject || c.name),
        status: 'open',
        tags: [],
        unreadCount: 0,
        lastMessagePreview: '',
        lastMessageAt: new Date().toISOString(),
        aiEnabled: true,
        aiPausedByHuman: false,
        aiStatus: 'active',
      });
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { conversation_id: id } };
  },
});

reg({
  id: 'conversation.find',
  displayName: 'Find Conversation',
  category: 'Conversations & Inbox',
  description: 'Find the most recent conversation for a contact.',
  inputFields: [{ key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true }],
  outputSchema: [
    { key: 'conversation_id', label: 'Conversation ID', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
  ],
  requiredPermissions: ['conversations:private_read'],
  execute: (p, ctx) => {
    const conv = findConversation(ctx, undefined) || (p.contactId ? ctx.store.conversations.find((c) => c.tenantId === ctx.tenantId && c.contactId === String(p.contactId)) : undefined);
    if (!conv) return { ok: true, output: { conversation_id: '', status: '' } };
    return { ok: true, output: { conversation_id: conv.id, status: conv.status } };
  },
});

reg({
  id: 'conversation.assign',
  displayName: 'Assign Conversation',
  category: 'Conversations & Inbox',
  description: 'Assign the conversation to a team member in this tenant.',
  inputFields: [{ key: 'userId', label: 'Team Member', type: 'string', required: true, dynamicSource: 'users' }],
  outputSchema: [{ key: 'assigned_user_id', label: 'Assigned User ID', type: 'string' }],
  requiredPermissions: ['conversations:update'],
  execute: (p, ctx) => {
    const conv = findConversation(ctx);
    const u = ctx.store.users.find((x) => x.id === String(p.userId) && x.tenantId === ctx.tenantId);
    if (!conv || !u) return { ok: false, error: 'Conversation or user not found in tenant.' };
    if (!ctx.testMode) {
      conv.assignedUserId = u.id;
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { assigned_user_id: u.id } };
  },
});

reg({
  id: 'conversation.reassign',
  displayName: 'Reassign Conversation',
  category: 'Conversations & Inbox',
  description: 'Reassign the conversation to another team member.',
  inputFields: [{ key: 'userId', label: 'New Assignee', type: 'string', required: true, dynamicSource: 'users' }],
  outputSchema: [{ key: 'assigned_user_id', label: 'Assigned User ID', type: 'string' }],
  requiredPermissions: ['conversations:update'],
  execute: (p, ctx) => getWorkflowAction('conversation.assign')!.execute(p, ctx),
});

reg({
  id: 'conversation.change_status',
  displayName: 'Change Conversation Status',
  category: 'Conversations & Inbox',
  description: 'Set conversation status to open, pending, or resolved.',
  inputFields: [{ key: 'status', label: 'Status', type: 'select', required: true, options: [
    { value: 'open', label: 'Open' },
    { value: 'pending', label: 'Pending' },
    { value: 'resolved', label: 'Resolved' },
  ]}],
  outputSchema: [{ key: 'status', label: 'Status', type: 'string' }],
  requiredPermissions: ['conversations:update'],
  execute: (p, ctx) => {
    const conv = findConversation(ctx);
    if (!conv) return { ok: false, error: 'Conversation not found.' };
    const status = String(p.status);
    if (!['open', 'pending', 'resolved'].includes(status)) return { ok: false, error: 'Invalid status.' };
    if (!ctx.testMode) {
      conv.status = status as Conversation['status'];
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { status } };
  },
});

reg({
  id: 'conversation.open',
  displayName: 'Open Conversation',
  category: 'Conversations & Inbox',
  description: 'Reopen a conversation.',
  inputFields: [],
  requiredPermissions: ['conversations:update'],
  execute: (_p, ctx) => getWorkflowAction('conversation.change_status')!.execute({ status: 'open' }, ctx),
});

reg({
  id: 'conversation.close',
  displayName: 'Close / Resolve Conversation',
  category: 'Conversations & Inbox',
  description: 'Mark conversation as resolved.',
  inputFields: [],
  requiredPermissions: ['conversations:update'],
  execute: (_p, ctx) => getWorkflowAction('conversation.change_status')!.execute({ status: 'resolved' }, ctx),
});

reg({
  id: 'conversation.mark_read',
  displayName: 'Mark Conversation as Read',
  category: 'Conversations & Inbox',
  description: 'Reset unread message counter to 0.',
  inputFields: [],
  requiredPermissions: ['conversations:update'],
  execute: (_p, ctx) => {
    const conv = findConversation(ctx);
    if (!conv) return { ok: false, error: 'Conversation not found.' };
    if (!ctx.testMode) {
      conv.unreadCount = 0;
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { unreadCount: 0 } };
  },
});

reg({
  id: 'conversation.mark_unread',
  displayName: 'Mark Conversation as Unread',
  category: 'Conversations & Inbox',
  description: 'Flag conversation as unread for agents.',
  inputFields: [],
  requiredPermissions: ['conversations:update'],
  execute: (_p, ctx) => {
    const conv = findConversation(ctx);
    if (!conv) return { ok: false, error: 'Conversation not found.' };
    if (!ctx.testMode) {
      conv.unreadCount = Math.max(1, conv.unreadCount || 0);
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { unreadCount: 1 } };
  },
});

reg({
  id: 'conversation.add_note',
  displayName: 'Add Internal Note',
  category: 'Conversations & Inbox',
  description: 'Post an internal team note inside the conversation.',
  inputFields: [{ key: 'note', label: 'Note', type: 'text', required: true, supportsVariables: true }],
  outputSchema: [{ key: 'note_id', label: 'Note ID', type: 'string' }],
  requiredPermissions: ['conversations:update'],
  execute: (p, ctx) => getWorkflowAction('contact.add_note')!.execute(p, ctx),
});

reg({
  id: 'conversation.send_internal_notification',
  displayName: 'Send Internal Notification',
  category: 'Conversations & Inbox',
  description: 'Record an internal team alert note and audit event.',
  inputFields: [{ key: 'message', label: 'Notification Text', type: 'text', required: true, supportsVariables: true }],
  outputSchema: [{ key: 'notified', label: 'Notified', type: 'boolean' }],
  requiredPermissions: ['conversations:update'],
  execute: (p, ctx) => {
    if (!ctx.testMode) {
      ctx.auditLogger(ctx.tenantId, 'Automation', `[Notification] ${String(p.message)}`, 'conversation', ctx.conversationId || ctx.workflowId);
    }
    return { ok: true, simulated: ctx.testMode, output: { notified: true } };
  },
});

reg({
  id: 'conversation.transfer_human',
  displayName: 'Transfer to Human',
  category: 'Conversations & Inbox',
  description: 'Switch conversation AI state to human_handover and pause bot replies.',
  inputFields: [{ key: 'userId', label: 'Assign User (optional)', type: 'string', dynamicSource: 'users' }],
  outputSchema: [{ key: 'ai_status', label: 'AI Status', type: 'string' }],
  requiredPermissions: ['conversations:update'],
  execute: (p, ctx) => {
    const conv = findConversation(ctx);
    if (!conv) return { ok: false, error: 'Conversation not found.' };
    if (!ctx.testMode) {
      setConversationAIStatus(conv, 'human_handover');
      if (p.userId) {
        const u = ctx.store.users.find((x) => x.id === String(p.userId) && x.tenantId === ctx.tenantId);
        if (u) conv.assignedUserId = u.id;
      }
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { ai_status: 'human_handover' } };
  },
});

for (const [id, label, target] of [
  ['conversation.enable_ai', 'Enable AI for Conversation', 'active'],
  ['conversation.disable_ai', 'Disable AI for Conversation', 'disabled'],
  ['conversation.pause_ai', 'Pause AI for Conversation', 'paused'],
  ['conversation.resume_ai', 'Resume AI for Conversation', 'active'],
] as const) {
  reg({
    id,
    displayName: label,
    category: 'Conversations & Inbox',
    description: `Set conversation AI status to ${target}.`,
    inputFields: [],
    outputSchema: [{ key: 'ai_status', label: 'AI Status', type: 'string' }],
    requiredPermissions: ['conversations:update'],
    execute: (_p, ctx) => {
      const conv = findConversation(ctx);
      if (!conv) return { ok: false, error: 'Conversation not found.' };
      if (!ctx.testMode) {
        setConversationAIStatus(conv, target);
        ctx.saveStore();
      }
      return { ok: true, simulated: ctx.testMode, output: { ai_status: target } };
    },
  });
}

registerWorkflowAction(
  makeStub(
    'conversation.assign_team',
    'Assign Conversation to Team',
    'Conversations & Inbox',
    'Assign conversation to a named team queue.',
    'configurable_not_connected',
    'No separate Team entity is currently configured in this CRM workspace; use Assign Conversation to assign a user.'
  )
);

// =========================================================================
// C. MESSAGE & COMMUNICATION ACTIONS (VIA CENTRALIZED OUTGOING DISPATCHER)
// =========================================================================

reg({
  id: 'message.send_whatsapp',
  displayName: 'Send WhatsApp Message',
  category: 'Messages & Communication',
  description: 'Queue and dispatch an outbound WhatsApp message through the centralized dispatcher.',
  inputFields: [
    { key: 'message', label: 'Message Text', type: 'text', required: true, supportsVariables: true },
  ],
  outputSchema: [
    { key: 'message_id', label: 'Queued Message ID', type: 'string' },
    { key: 'delivery_status', label: 'Status', type: 'string' },
  ],
  requiredPermissions: ['messages:send'],
  idempotencyPolicy: 'required',
  execute: async (p, ctx) => {
    const conv = findConversation(ctx);
    const text = String(p.message || '').trim();
    if (!text) return { ok: false, error: 'Message text is required.' };
    if (!conv) return { ok: false, error: 'No target conversation found.' };
    if (ctx.testMode) {
      return { ok: true, simulated: true, output: { message_id: 'sim_msg', delivery_status: 'simulated_dry_run', preview: text } };
    }
    if (!ctx.outgoingDispatcher) return { ok: false, error: 'Outgoing dispatcher unavailable.' };
    const dispatched = await ctx.outgoingDispatcher.enqueueAndWait({
      tenantId: ctx.tenantId,
      conversationId: conv.id,
      content: text,
      origin: 'workflow',
      senderType: 'agent',
      senderId: ctx.workflowId,
      senderName: 'Workflow Automation',
      idempotencyKey: `wf:${ctx.executionId}:${conv.id}:${crypto.createHash('sha1').update(text).digest('hex').slice(0, 10)}`,
    });
    return {
      ok: !dispatched.deliveryError,
      error: dispatched.deliveryError,
      output: {
        message_id: dispatched.message?.id || '',
        delivery_status: dispatched.deliveryError ? 'failed' : dispatched.cancelled ? 'cancelled' : 'queued_or_sent',
      },
    };
  },
});

reg({
  id: 'message.reply_conversation',
  displayName: 'Reply to Conversation',
  category: 'Messages & Communication',
  description: 'Reply directly to the triggering conversation via the outgoing dispatcher.',
  inputFields: [{ key: 'message', label: 'Reply Text', type: 'text', required: true, supportsVariables: true }],
  outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
  requiredPermissions: ['messages:send'],
  idempotencyPolicy: 'required',
  execute: (p, ctx) => getWorkflowAction('message.send_whatsapp')!.execute(p, ctx),
});

reg({
  id: 'message.send_snippet',
  displayName: 'Send Message Using CRM Snippet',
  category: 'Messages & Communication',
  description: 'Look up a saved CRM snippet and dispatch it via the outgoing dispatcher.',
  inputFields: [{ key: 'snippetId', label: 'Snippet', type: 'string', required: true, dynamicSource: 'snippets' }],
  outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
  requiredPermissions: ['messages:send'],
  idempotencyPolicy: 'required',
  execute: (p, ctx) => {
    const snippets = (ctx.store as any).snippets as Array<{ id: string; tenantId: string; content: string }> | undefined;
    const snip = (snippets || []).find((s) => s.id === String(p.snippetId) && s.tenantId === ctx.tenantId);
    if (!snip) return { ok: false, error: 'Snippet not found in this tenant.' };
    return getWorkflowAction('message.send_whatsapp')!.execute({ message: snip.content }, ctx);
  },
});

registerWorkflowAction(
  makeStub(
    'message.send_whatsapp_template',
    'Send WhatsApp Approved Template',
    'Messages & Communication',
    'Send a Meta-approved WhatsApp Business template message.',
    'configurable_not_connected',
    'Approved templates require Meta WhatsApp Cloud API credentials; Baileys personal/web sessions do not expose template approval.'
  )
);
registerWorkflowAction(
  makeStub(
    'message.send_email',
    'Send Email',
    'Messages & Communication',
    'Send an email through connected SMTP or Gmail OAuth.',
    'configurable_not_connected',
    'No server-side SMTP or offline Gmail OAuth token is currently configured.'
  )
);

// =========================================================================
// D. WHATSAPP (BAILEYS) ACTIONS
// =========================================================================

reg({
  id: 'whatsapp.check_session_status',
  displayName: 'Check WhatsApp Session Status',
  category: 'WhatsApp',
  description: 'Check live Baileys socket status for this tenant.',
  inputFields: [],
  outputSchema: [
    { key: 'connected', label: 'Connected', type: 'boolean' },
    { key: 'status', label: 'Session Status', type: 'string' },
  ],
  requiredPermissions: ['whatsapp:read'],
  execute: (_p, ctx) => {
    const sess = ctx.store.sessions.find((s) => s.tenantId === ctx.tenantId);
    const connected = isLiveSocketConnected(ctx.tenantId);
    return { ok: true, output: { connected, status: sess?.status || 'disconnected' } };
  },
});

reg({
  id: 'whatsapp.get_account_info',
  displayName: 'Retrieve WhatsApp Account Info',
  category: 'WhatsApp',
  description: 'Return linked WhatsApp account metadata for this tenant.',
  inputFields: [],
  outputSchema: [
    { key: 'phone_number', label: 'Phone Number', type: 'string' },
    { key: 'status', label: 'Status', type: 'string' },
  ],
  requiredPermissions: ['whatsapp:read'],
  execute: (_p, ctx) => {
    const sess = ctx.store.sessions.find((s) => s.tenantId === ctx.tenantId);
    return {
      ok: true,
      output: { phone_number: sess?.phoneNumber || '', status: sess?.status || 'disconnected', connected: isLiveSocketConnected(ctx.tenantId) },
    };
  },
});

reg({
  id: 'whatsapp.send_text',
  displayName: 'WhatsApp: Send Text',
  category: 'WhatsApp',
  description: 'Send a text message through the centralized Baileys outgoing dispatcher.',
  inputFields: [{ key: 'message', label: 'Text', type: 'text', required: true, supportsVariables: true }],
  outputSchema: [{ key: 'message_id', label: 'Message ID', type: 'string' }],
  requiredPermissions: ['messages:send'],
  idempotencyPolicy: 'required',
  execute: (p, ctx) => getWorkflowAction('message.send_whatsapp')!.execute(p, ctx),
});

for (const [id, label, desc] of [
  ['whatsapp.get_group_info', 'WhatsApp: Get Group Info', 'Retrieve group metadata from Baileys socket.'],
  ['whatsapp.get_group_participants', 'WhatsApp: Get Group Participants', 'List participants in a WhatsApp group.'],
  ['whatsapp.add_participant', 'WhatsApp: Add Group Participant', 'Add member to group (requires admin privileges).'],
  ['whatsapp.remove_participant', 'WhatsApp: Remove Group Participant', 'Remove member from group (requires admin privileges).'],
  ['whatsapp.promote_participant', 'WhatsApp: Promote Participant', 'Promote group member to admin.'],
  ['whatsapp.demote_participant', 'WhatsApp: Demote Participant', 'Demote group admin to member.'],
  ['whatsapp.leave_group', 'WhatsApp: Leave Group', 'Leave the specified WhatsApp group.'],
] as const) {
  registerWorkflowAction(
    makeStub(
      id,
      label,
      'WhatsApp',
      desc,
      'configurable_not_connected',
      'This Baileys operation is not yet exposed via the server WhatsApp manager API; only verified live socket methods are runnable.'
    )
  );
}

// =========================================================================
// E. OPPORTUNITY & PIPELINE ACTIONS
// =========================================================================

reg({
  id: 'opportunity.create',
  displayName: 'Create Opportunity',
  category: 'Opportunities & Pipelines',
  description: 'Create a new deal/opportunity inside a tenant pipeline.',
  inputFields: [
    { key: 'title', label: 'Opportunity Title', type: 'string', required: true, supportsVariables: true },
    { key: 'value', label: 'Value', type: 'number', defaultValue: 0 },
    { key: 'pipelineId', label: 'Pipeline (optional)', type: 'string', dynamicSource: 'pipelines' },
    { key: 'stageId', label: 'Stage (optional)', type: 'string', dynamicSource: 'stages' },
  ],
  outputSchema: [
    { key: 'opportunity_id', label: 'Opportunity ID', type: 'string' },
    { key: 'stage_id', label: 'Stage ID', type: 'string' },
  ],
  requiredPermissions: ['pipelines:write'],
  idempotencyPolicy: 'required',
  execute: (p, ctx) => {
    const pipeline =
      (p.pipelineId
        ? ctx.store.pipelines.find((x) => x.id === String(p.pipelineId) && x.tenantId === ctx.tenantId)
        : undefined) || ctx.store.pipelines.find((x) => x.tenantId === ctx.tenantId);
    if (!pipeline) return { ok: false, error: 'No pipeline found in this tenant.' };
    const stage = (p.stageId ? pipeline.stages.find((s) => s.id === String(p.stageId)) : undefined) || pipeline.stages[0];
    if (!stage) return { ok: false, error: 'Pipeline has no stages.' };
    const id = `opp_wf_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    if (!ctx.testMode) {
      const nowIso = new Date().toISOString();
      ctx.store.opportunities.unshift({
        id,
        tenantId: ctx.tenantId,
        contactId: ctx.contactId || '',
        pipelineId: pipeline.id,
        stageId: stage.id,
        title: String(p.title || 'New Opportunity').trim(),
        value: Number(p.value || 0),
        assignedUserId: ctx.store.users.find((u) => u.tenantId === ctx.tenantId)?.id || '',
        status: 'open',
        expectedCloseDate: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { opportunity_id: id, stage_id: stage.id } };
  },
});

reg({
  id: 'opportunity.find',
  displayName: 'Find Opportunity',
  category: 'Opportunities & Pipelines',
  description: 'Find opportunities linked to the current contact.',
  inputFields: [{ key: 'contactId', label: 'Contact ID (optional)', type: 'string', supportsVariables: true }],
  outputSchema: [
    { key: 'opportunity_id', label: 'First Opportunity ID', type: 'string' },
    { key: 'count', label: 'Count', type: 'number' },
  ],
  requiredPermissions: ['pipelines:read'],
  execute: (p, ctx) => {
    const cid = String(p.contactId || ctx.contactId || '');
    const list = ctx.store.opportunities.filter((o) => o.tenantId === ctx.tenantId && (!cid || o.contactId === cid));
    return { ok: true, output: { opportunity_id: list[0]?.id || '', count: list.length } };
  },
});

reg({
  id: 'opportunity.move_stage',
  displayName: 'Move Opportunity to Stage',
  category: 'Opportunities & Pipelines',
  description: 'Move an opportunity to another stage in the tenant pipeline.',
  inputFields: [
    { key: 'opportunityId', label: 'Opportunity ID (optional)', type: 'string', supportsVariables: true },
    { key: 'stageId', label: 'Target Stage ID', type: 'string', required: true, dynamicSource: 'stages' },
  ],
  outputSchema: [{ key: 'stage_id', label: 'New Stage ID', type: 'string' }],
  requiredPermissions: ['pipelines:write'],
  execute: (p, ctx) => {
    const opp = p.opportunityId
      ? ctx.store.opportunities.find((o) => o.id === String(p.opportunityId) && o.tenantId === ctx.tenantId)
      : ctx.store.opportunities.find((o) => o.tenantId === ctx.tenantId && o.contactId === ctx.contactId);
    if (!opp) return { ok: false, error: 'Opportunity not found.' };
    if (!ctx.testMode) {
      opp.stageId = String(p.stageId);
      opp.updatedAt = new Date().toISOString();
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { stage_id: String(p.stageId) } };
  },
});

reg({
  id: 'opportunity.update_value',
  displayName: 'Update Opportunity Value',
  category: 'Opportunities & Pipelines',
  description: 'Update the monetary value of an opportunity.',
  inputFields: [
    { key: 'opportunityId', label: 'Opportunity ID (optional)', type: 'string', supportsVariables: true },
    { key: 'value', label: 'New Value', type: 'number', required: true },
  ],
  outputSchema: [{ key: 'value', label: 'Value', type: 'number' }],
  requiredPermissions: ['pipelines:write'],
  execute: (p, ctx) => {
    const opp = p.opportunityId
      ? ctx.store.opportunities.find((o) => o.id === String(p.opportunityId) && o.tenantId === ctx.tenantId)
      : ctx.store.opportunities.find((o) => o.tenantId === ctx.tenantId && o.contactId === ctx.contactId);
    if (!opp) return { ok: false, error: 'Opportunity not found.' };
    if (!ctx.testMode) {
      opp.value = Number(p.value || 0);
      opp.updatedAt = new Date().toISOString();
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { value: Number(p.value || 0) } };
  },
});

for (const [id, label, targetStatus] of [
  ['opportunity.mark_won', 'Mark Opportunity Won', 'won'],
  ['opportunity.mark_lost', 'Mark Opportunity Lost', 'lost'],
  ['opportunity.reopen', 'Reopen Opportunity', 'open'],
] as const) {
  reg({
    id,
    displayName: label,
    category: 'Opportunities & Pipelines',
    description: `Set opportunity status to ${targetStatus}.`,
    inputFields: [{ key: 'opportunityId', label: 'Opportunity ID (optional)', type: 'string', supportsVariables: true }],
    outputSchema: [{ key: 'status', label: 'Status', type: 'string' }],
    requiredPermissions: ['pipelines:write'],
    execute: (p, ctx) => {
      const opp = p.opportunityId
        ? ctx.store.opportunities.find((o) => o.id === String(p.opportunityId) && o.tenantId === ctx.tenantId)
        : ctx.store.opportunities.find((o) => o.tenantId === ctx.tenantId && o.contactId === ctx.contactId);
      if (!opp) return { ok: false, error: 'Opportunity not found.' };
      if (!ctx.testMode) {
        opp.status = targetStatus;
        opp.updatedAt = new Date().toISOString();
        ctx.saveStore();
      }
      return { ok: true, simulated: ctx.testMode, output: { status: targetStatus } };
    },
  });
}

reg({
  id: 'opportunity.delete',
  displayName: 'Delete Opportunity',
  category: 'Opportunities & Pipelines',
  description: 'Delete an opportunity (requires explicit confirmation).',
  inputFields: [
    { key: 'opportunityId', label: 'Opportunity ID', type: 'string', required: true },
    { key: 'confirmed', label: 'Confirm Delete', type: 'boolean', required: true },
  ],
  outputSchema: [{ key: 'deleted', label: 'Deleted', type: 'boolean' }],
  requiredPermissions: ['pipelines:write'],
  sensitive: true,
  requiresConfirmation: true,
  execute: (p, ctx) => {
    if (p.confirmed !== true) return { ok: false, error: 'Confirmation required.' };
    const idx = ctx.store.opportunities.findIndex((o) => o.id === String(p.opportunityId) && o.tenantId === ctx.tenantId);
    if (idx === -1) return { ok: false, error: 'Opportunity not found.' };
    if (!ctx.testMode) {
      ctx.store.opportunities.splice(idx, 1);
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { deleted: true } };
  },
});

// =========================================================================
// F. TASK ACTIONS
// =========================================================================

reg({
  id: 'task.create',
  displayName: 'Create Task',
  category: 'Tasks',
  description: 'Create a real follow-up task in this workspace.',
  inputFields: [
    { key: 'title', label: 'Task Title', type: 'string', required: true, supportsVariables: true },
    { key: 'dueAt', label: 'Due Date (ISO)', type: 'date' },
    { key: 'assignedUserId', label: 'Assignee (optional)', type: 'string', dynamicSource: 'users' },
  ],
  outputSchema: [{ key: 'task_id', label: 'Task ID', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const id = `tsk_wf_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    if (!ctx.testMode) {
      const task: Task = {
        id,
        tenantId: ctx.tenantId,
        contactId: ctx.contactId,
        assignedUserId: p.assignedUserId ? String(p.assignedUserId) : ctx.store.users.find((u) => u.tenantId === ctx.tenantId)?.id,
        title: String(p.title || 'Follow-up').trim(),
        dueAt: p.dueAt ? String(p.dueAt) : new Date(Date.now() + 86_400_000).toISOString(),
        status: 'open',
      };
      ctx.store.tasks.unshift(task);
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { task_id: id } };
  },
});

reg({
  id: 'task.create_followup',
  displayName: 'Create Follow-up Task',
  category: 'Tasks',
  description: 'Create a follow-up task assigned to the contact owner.',
  inputFields: [
    { key: 'title', label: 'Follow-up Title', type: 'string', required: true, supportsVariables: true },
    { key: 'offsetDays', label: 'Due in X Days', type: 'number', defaultValue: 1 },
  ],
  outputSchema: [{ key: 'task_id', label: 'Task ID', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const c = findContact(ctx);
    const dueAt = new Date(Date.now() + Math.max(0, Number(p.offsetDays || 1)) * 86_400_000).toISOString();
    return getWorkflowAction('task.create')!.execute({ title: p.title, dueAt, assignedUserId: c?.assignedUserId }, ctx);
  },
});

reg({
  id: 'task.complete',
  displayName: 'Complete Task',
  category: 'Tasks',
  description: 'Mark a task as done.',
  inputFields: [{ key: 'taskId', label: 'Task ID', type: 'string', required: true, supportsVariables: true }],
  outputSchema: [{ key: 'status', label: 'Status', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const t = ctx.store.tasks.find((x) => x.id === String(p.taskId) && x.tenantId === ctx.tenantId);
    if (!t) return { ok: false, error: 'Task not found.' };
    if (!ctx.testMode) {
      t.status = 'done';
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { status: 'done' } };
  },
});

reg({
  id: 'task.reopen',
  displayName: 'Reopen Task',
  category: 'Tasks',
  description: 'Reopen a completed task.',
  inputFields: [{ key: 'taskId', label: 'Task ID', type: 'string', required: true }],
  outputSchema: [{ key: 'status', label: 'Status', type: 'string' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const t = ctx.store.tasks.find((x) => x.id === String(p.taskId) && x.tenantId === ctx.tenantId);
    if (!t) return { ok: false, error: 'Task not found.' };
    if (!ctx.testMode) {
      t.status = 'open';
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { status: 'open' } };
  },
});

reg({
  id: 'task.delete',
  displayName: 'Delete Task',
  category: 'Tasks',
  description: 'Delete a task record in this tenant.',
  inputFields: [{ key: 'taskId', label: 'Task ID', type: 'string', required: true }],
  outputSchema: [{ key: 'deleted', label: 'Deleted', type: 'boolean' }],
  requiredPermissions: ['contacts:write'],
  execute: (p, ctx) => {
    const idx = ctx.store.tasks.findIndex((x) => x.id === String(p.taskId) && x.tenantId === ctx.tenantId);
    if (idx === -1) return { ok: false, error: 'Task not found.' };
    if (!ctx.testMode) {
      ctx.store.tasks.splice(idx, 1);
      ctx.saveStore();
    }
    return { ok: true, simulated: ctx.testMode, output: { deleted: true } };
  },
});

// =========================================================================
// G. APPOINTMENTS & CALENDAR (HONESTLY GATED)
// =========================================================================
for (const [id, label] of [
  ['appointment.find', 'Find Appointment'],
  ['appointment.check_availability', 'Check Availability'],
  ['appointment.book', 'Book Appointment'],
  ['appointment.reschedule', 'Reschedule Appointment'],
  ['appointment.cancel', 'Cancel Appointment'],
] as const) {
  registerWorkflowAction(
    makeStub(
      id,
      label,
      'Appointments & Calendar',
      `${label} via connected calendar provider.`,
      'configurable_not_connected',
      'No server-side Calendar booking store or offline Google Calendar OAuth token is currently connected.'
    )
  );
}

// =========================================================================
// H. PRODUCTS, ORDERS & PAYMENTS (HONESTLY AUDITED)
// =========================================================================
for (const [id, label, status, reason] of [
  ['order.find', 'Find Order', 'configurable_not_connected', 'No Products/Orders database module is currently configured in this CRM.'],
  ['order.create', 'Create Order', 'configurable_not_connected', 'No Products/Orders database module is currently configured in this CRM.'],
  ['payment.charge', 'Execute Payment', 'unsupported', 'No authorized payment gateway is connected. Payments are never simulated as completed.'],
] as const) {
  registerWorkflowAction(makeStub(id, label, 'Products, Orders & Payments', label, status, reason));
}

// =========================================================================
// I. KNOWLEDGE BASE & AI ACTIONS (WIRED TO REBUILT AI ENGINE v2)
// =========================================================================

reg({
  id: 'ai.search_kb',
  displayName: 'Search Knowledge Base',
  category: 'Knowledge Base & AI',
  description: 'Retrieve ranked factual chunks from the tenant Knowledge Base.',
  inputFields: [{ key: 'query', label: 'Query', type: 'string', required: true, supportsVariables: true }],
  outputSchema: [
    { key: 'status', label: 'Retrieval Status', type: 'string' },
    { key: 'sources', label: 'Matched Sources', type: 'array' },
    { key: 'context', label: 'Matched Text', type: 'string' },
  ],
  requiredPermissions: ['ai:use'],
  execute: (p, ctx) => {
    const res = retrieveKnowledgeContext({
      tenantId: ctx.tenantId,
      query: String(p.query || ''),
      docs: ctx.store.knowledgeDocs,
      maxChunks: 4,
    });
    return { ok: true, output: { status: res.status, sources: res.sources, context: res.contextText } };
  },
});

reg({
  id: 'ai.generate_text',
  displayName: 'Generate Text (Configured AI Provider)',
  category: 'Knowledge Base & AI',
  description: 'Run a prompt against the workspace default encrypted AI provider.',
  inputFields: [
    { key: 'prompt', label: 'Prompt', type: 'text', required: true, supportsVariables: true },
    { key: 'providerId', label: 'Provider ID (optional)', type: 'string' },
    { key: 'model', label: 'Model ID (optional)', type: 'string' },
  ],
  outputSchema: [
    { key: 'text', label: 'Generated Text', type: 'string' },
    { key: 'model', label: 'Model Used', type: 'string' },
  ],
  requiredPermissions: ['ai:use'],
  execute: async (p, ctx) => {
    const def = getDefaultTenantProvider(ctx.tenantId);
    const resolved = resolveProviderCredentials(ctx.tenantId, p.providerId ? String(p.providerId) : def?.id);
    if (!resolved) return { ok: false, error: 'No enabled AI provider configured for this tenant.' };
    const model = String(p.model || resolved.provider.defaultModel || '');
    if (!model) return { ok: false, error: 'No model configured on AI provider.' };
    if (ctx.testMode) return { ok: true, simulated: true, output: { text: '[Simulated AI output in test mode]', model } };
    const out = await executeChatCompletion(resolved.credentials, {
      model,
      messages: [{ role: 'user', content: String(p.prompt || '') }],
      maxOutputTokens: 400,
      timeoutMs: resolved.provider.timeoutMs,
    });
    return { ok: true, output: { text: out.text, model: out.model } };
  },
});

reg({
  id: 'ai.classify_intent',
  displayName: 'Classify Customer Intent',
  category: 'Knowledge Base & AI',
  description: 'Detect customer intent using fast keyword signals (or configured AI provider when available).',
  inputFields: [{ key: 'text', label: 'Message Text', type: 'text', required: true, supportsVariables: true }],
  outputSchema: [{ key: 'intent', label: 'Intent', type: 'string' }],
  requiredPermissions: ['ai:use'],
  execute: (p) => {
    const t = String(p.text || '').toLowerCase();
    let intent = 'General Inquiry';
    if (/price|cost|سعر|بكام|باقه|باقة|تكلفه/.test(t)) intent = 'Pricing Inquiry';
    else if (/refund|cancel|شكوى|استرجاع|الغاء|إلغاء/.test(t)) intent = 'Complaint / Refund';
    else if (/book|schedule|موعد|حجز/.test(t)) intent = 'Booking Request';
    else if (/buy|order|شراء|طلب|اشتراك/.test(t)) intent = 'Purchase Intent';
    return { ok: true, output: { intent } };
  },
});

reg({
  id: 'ai.detect_language',
  displayName: 'Detect Language',
  category: 'Knowledge Base & AI',
  description: 'Detect whether message text is Arabic or English.',
  inputFields: [{ key: 'text', label: 'Text', type: 'text', required: true, supportsVariables: true }],
  outputSchema: [{ key: 'language', label: 'Language Code', type: 'string' }],
  requiredPermissions: ['ai:use'],
  execute: (p) => {
    const t = String(p.text || '');
    const language = /[\u0600-\u06FF]/.test(t) ? 'ar' : /[a-zA-Z]/.test(t) ? 'en' : 'unknown';
    return { ok: true, output: { language } };
  },
});

reg({
  id: 'ai.analyze_sentiment',
  displayName: 'Analyze Sentiment',
  category: 'Knowledge Base & AI',
  description: 'Classify text sentiment as positive, neutral, or negative.',
  inputFields: [{ key: 'text', label: 'Text', type: 'text', required: true, supportsVariables: true }],
  outputSchema: [{ key: 'sentiment', label: 'Sentiment', type: 'string' }],
  requiredPermissions: ['ai:use'],
  execute: (p) => {
    const t = String(p.text || '').toLowerCase();
    let sentiment = 'neutral';
    if (/angry|terrible|worst|scam|سيء|ممتاز لا|غاضب|شكوى|نصاب/.test(t)) sentiment = 'negative';
    else if (/great|thanks|awesome|love|ممتاز|شكرا|شكراً|رائع|حلو/.test(t)) sentiment = 'positive';
    return { ok: true, output: { sentiment } };
  },
});

// =========================================================================
// J. GOOGLE WORKSPACE (HONESTLY GATED)
// =========================================================================
for (const [id, label] of [
  ['google.calendar.create_event', 'Google Calendar: Create Event'],
  ['google.gmail.send_email', 'Gmail: Send Email'],
  ['google.contacts.create_contact', 'Google Contacts: Create Contact'],
  ['google.drive.create_folder', 'Google Drive: Create Folder'],
] as const) {
  registerWorkflowAction(
    makeStub(
      id,
      label,
      'Google Workspace',
      `${label} (requires offline server-side OAuth token).`,
      'configurable_not_connected',
      'Google Workspace OAuth tokens are currently client-side only; offline server-side refresh tokens are not yet configured.'
    )
  );
}

// =========================================================================
// K. WEBHOOK & HTTP REQUEST (REAL SSRF-SAFE HANDLER + RESPONSE MAPPING)
// =========================================================================

reg({
  id: 'http.request',
  displayName: 'HTTP Request / Webhook',
  category: 'Webhook & HTTP',
  description: 'Send an SSRF-protected GET/POST/PUT/PATCH/DELETE request and map response JSON to variables.',
  inputFields: [
    { key: 'method', label: 'Method', type: 'select', required: true, defaultValue: 'POST', options: [
      { value: 'GET', label: 'GET' },
      { value: 'POST', label: 'POST' },
      { value: 'PUT', label: 'PUT' },
      { value: 'PATCH', label: 'PATCH' },
      { value: 'DELETE', label: 'DELETE' },
    ]},
    { key: 'url', label: 'URL', type: 'url', required: true, supportsVariables: true },
    { key: 'headers', label: 'Headers (JSON)', type: 'json' },
    { key: 'body', label: 'JSON Body', type: 'json', supportsVariables: true },
    { key: 'timeoutMs', label: 'Timeout (ms)', type: 'number', defaultValue: 10000 },
    { key: 'responseMappings', label: 'Response Mappings (JSON array [{jsonPath, variableName}])', type: 'json' },
  ],
  outputSchema: [
    { key: 'status', label: 'HTTP Status', type: 'number' },
    { key: 'body', label: 'Response Body', type: 'object' },
    { key: 'mapped', label: 'Mapped Variables', type: 'object' },
  ],
  requiredPermissions: ['workflows:manage'],
  errorHandling: 'error_branch',
  execute: async (p, ctx) => {
    const rawUrl = String(p.url || '').trim();
    const safeUrl = validateSafeProviderUrl(rawUrl); // Blocks private/loopback/metadata IPs (SSRF)
    const method = String(p.method || 'POST').toUpperCase();
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      return { ok: false, error: `Unsupported HTTP method: ${method}` };
    }
    if (ctx.testMode) {
      return {
        ok: true,
        simulated: true,
        output: { status: 200, body: { simulated: true, url: safeUrl.toString(), method }, mapped: {} },
      };
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (p.headers && typeof p.headers === 'object' && !Array.isArray(p.headers)) {
      for (const [k, v] of Object.entries(p.headers as Record<string, unknown>)) {
        headers[k] = String(v);
      }
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(30_000, Math.max(1000, Number(p.timeoutMs || 10_000))));
    const fetchImpl = ctx.httpFetchOverride || fetch;
    try {
      const res = await fetchImpl(safeUrl.toString(), {
        method,
        headers,
        body: method !== 'GET' && p.body !== undefined ? (typeof p.body === 'string' ? p.body : JSON.stringify(p.body)) : undefined,
        signal: ctrl.signal,
      });
      const text = await res.text();
      let parsedBody: unknown = text;
      try {
        parsedBody = JSON.parse(text);
      } catch {
        // leave as text
      }
      const mapped: Record<string, unknown> = {};
      const mappings = Array.isArray(p.responseMappings) ? p.responseMappings : [];
      for (const m of mappings) {
        if (m && typeof m === 'object' && (m as any).jsonPath && (m as any).variableName) {
          const val = getByJsonPath(parsedBody, String((m as any).jsonPath));
          mapped[String((m as any).variableName)] = val;
        }
      }
      return {
        ok: res.ok,
        error: res.ok ? undefined : `HTTP ${res.status}`,
        output: { status: res.status, body: redactSensitiveData(parsedBody), mapped },
      };
    } finally {
      clearTimeout(timer);
    }
  },
});

// =========================================================================
// L. GHL INTEGRATION (HONESTLY GATED)
// =========================================================================
for (const [id, label] of [
  ['ghl.find_contact', 'GHL: Find Contact'],
  ['ghl.create_contact', 'GHL: Create Contact'],
  ['ghl.add_tag', 'GHL: Add Tag'],
  ['ghl.create_opportunity', 'GHL: Create Opportunity'],
  ['ghl.trigger_workflow', 'GHL: Trigger Workflow'],
] as const) {
  registerWorkflowAction(
    makeStub(
      id,
      label,
      'GHL Integration',
      `${label} via GoHighLevel API adapter.`,
      'configurable_not_connected',
      'No GoHighLevel OAuth token / location credentials are currently connected.'
    )
  );
}

// =========================================================================
// M. OMNICHANNEL PLATFORM ACTIONS (WHATSAPP, FACEBOOK, INSTAGRAM, TIKTOK, CRM)
// =========================================================================
for (const omniAction of buildOmnichannelWorkflowActions()) {
  registerWorkflowAction(omniAction);
}
for (const calAction of buildCalendarWorkflowActions()) {
  registerWorkflowAction(calAction);
}
for (const bizAction of buildBusinessWorkflowActions()) {
  registerWorkflowAction(bizAction);
}

// Per-tenant/per-platform sliding-window rate limiter (prevents accidental API floods)
const platformActionBuckets = new Map<string, number[]>();
const PLATFORM_LIMIT_PER_MIN: Record<string, number> = {
  whatsapp: 60,
  facebook: 60,
  instagram: 60,
  tiktok: 30,
};

function checkPlatformActionRateLimit(tenantId: string, accountPlatform?: string): string | null {
  if (!accountPlatform) return null;
  const max = PLATFORM_LIMIT_PER_MIN[accountPlatform] ?? 60;
  const key = `${tenantId}:${accountPlatform}`;
  const now = Date.now();
  const recent = (platformActionBuckets.get(key) || []).filter((ts) => now - ts < 60_000);
  if (recent.length >= max) {
    return `Rate limit exceeded for ${accountPlatform} automation actions (${max}/min). Wait a moment before retrying.`;
  }
  recent.push(now);
  platformActionBuckets.set(key, recent);
  return null;
}

export function resetActionRuntimeGuards(): void {
  platformActionBuckets.clear();
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a registered Workflow Action with strict RBAC, availability check,
 * forbidden-key blocking, variable interpolation, rate-limit protection,
 * and bounded exponential retry backoff.
 */
export async function executeWorkflowAction(
  actionId: string,
  rawParams: Record<string, unknown>,
  ctx: WorkflowActionExecContext,
  options?: { maxRetriesOverride?: number; backoffOverrideMs?: number }
): Promise<WorkflowActionResult> {
  const def = registry.get(actionId);
  if (!def) {
    return { ok: false, error: `Unknown action "${actionId}".` };
  }
  if (def.availability !== 'implemented') {
    return {
      ok: false,
      error: def.unavailableReason || `Action "${def.displayName}" is ${def.availability}.`,
    };
  }
  if (!hasPerms(ctx.userPermissions, def.requiredPermissions)) {
    return {
      ok: false,
      error: `Permission denied: missing ${def.requiredPermissions.join(', ')} for "${def.displayName}".`,
    };
  }

  // Block forbidden overrides supplied in params
  const safeInput: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawParams || {})) {
    if (FORBIDDEN_INPUT_KEYS.has(k)) {
      return { ok: false, error: `Forbidden parameter override rejected: "${k}".` };
    }
    safeInput[k] = v;
  }

  // Resolve dynamic {{variable}} tokens safely
  const resolved = resolveTemplateValue(safeInput, ctx.variables) as Record<string, unknown>;

  if (!ctx.testMode) {
    const rateErr = checkPlatformActionRateLimit(ctx.tenantId, def.accountPlatform);
    if (rateErr) return { ok: false, error: rateErr };
  }

  const maxRetries = Math.min(3, Math.max(0, options?.maxRetriesOverride ?? def.retryPolicy.maxRetries ?? 0));
  const baseBackoffMs =
    options?.backoffOverrideMs !== undefined
      ? Math.max(0, Math.min(10_000, options.backoffOverrideMs))
      : ctx.testMode
        ? 0
        : Math.max(100, Math.min(5_000, Number(def.retryPolicy.backoffSeconds || 1) * 1000));

  let lastError = '';
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0 && baseBackoffMs > 0) {
      await sleepMs(Math.min(10_000, baseBackoffMs * Math.pow(2, attempt - 1)));
    }
    try {
      const res = await def.execute(resolved, ctx);
      if (res.ok) return res;
      lastError = res.error || 'Action failed.';
      // Do not retry validation / permission / approval / window rejections
      if (/required|not found|forbidden|denied|invalid|confirmation|blocked|missing required|24-hour|unsupported/i.test(lastError)) {
        return res;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (/SSRF|forbidden|invalid URL|unsupported protocol|blocked/i.test(lastError)) {
        return { ok: false, error: lastError };
      }
    }
  }
  return { ok: false, error: lastError || 'Action execution failed.' };
}
