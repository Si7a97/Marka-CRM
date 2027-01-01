import crypto from 'node:crypto';
import type {
  AppStoreData,
  ConditionEvaluationTrace,
  EventConditionOperator,
  EventDispatchResult,
  EventFieldSchema,
  PublishedEventInput,
  RegisteredEventDefinition,
  SupportedChannel,
  TriggerConditionGroup,
  TriggerLibraryCategory,
  Workflow,
  WorkflowExecution,
} from '../src/types.ts';
import {
  ALL_OPERATORS,
  EMAIL_REGEX,
  NUMBER_REGEX,
  PHONE_REGEX,
  URL_REGEX,
  evaluateConditionGroup,
  evaluateSingleOperator,
  getByJsonPath,
  getOperatorsForFieldType,
  inferPayloadSchema,
  normalizeToConditionGroup,
} from './conditionEngine.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from './postgresStore.ts';
import {
  consumeMonthlyExecutionQuota,
  enqueueAutomationEventSafely,
} from './subscriptions/entitlementService.ts';

export const TRIGGER_LIBRARY_CATEGORIES: TriggerLibraryCategory[] = [
  'All Events',
  'Messages',
  'Conversations',
  'Contacts',
  'Tags',
  'WhatsApp',
  'Groups',
  'Sales & Opportunities',
  'Appointments',
  'Tasks',
  'Orders & Payments',
  'Storage',
  'Google Drive',
  'Google Workspace',
  'Forms',
  'AI',
  'Notifications',
  'Integrations',
  'System',
  'GoHighLevel',
  'Meta',
  'TikTok',
  'Custom Events',
  'Webhooks',
  'Scheduled Events',
];

const CUSTOM_EVENTS_META_KEY = 'automation_custom_event_schemas_v1';

const MESSAGE_CONTEXT_FIELDS: EventFieldSchema[] = [
  { path: 'messageId', label: 'Message ID', type: 'string', group: 'message', example: 'msg_10042' },
  { path: 'messageText', label: 'Message Text', type: 'string', group: 'message', example: 'كم سعر باقة Growth؟' },
  {
    path: 'messageType',
    label: 'Message Type',
    type: 'string',
    group: 'message',
    enumValues: ['text', 'image', 'video', 'audio', 'voice', 'document', 'sticker', 'location', 'contact', 'interactive'],
    example: 'text',
  },
  {
    path: 'direction',
    label: 'Message Direction',
    type: 'string',
    group: 'message',
    enumValues: ['incoming', 'outgoing'],
    example: 'incoming',
  },
  {
    path: 'senderType',
    label: 'Sender Type',
    type: 'string',
    group: 'sender',
    enumValues: ['customer', 'employee', 'ai', 'automation', 'unknown'],
    example: 'customer',
  },
  { path: 'senderId', label: 'Sender Identity / ID', type: 'string', group: 'sender', example: '201228457710@s.whatsapp.net' },
  { path: 'senderName', label: 'Sender Name', type: 'string', group: 'sender', example: 'Sara El-Gamal' },
  { path: 'channel', label: 'Channel', type: 'string', group: 'standard', enumValues: ['whatsapp_private', 'whatsapp_group', 'crm'], example: 'whatsapp_private' },
  { path: 'channelAccount', label: 'Channel Account', type: 'string', group: 'standard', example: 'wa_main' },
  { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'standard', example: 'conv_501' },
  { path: 'conversationStatus', label: 'Conversation Status', type: 'string', group: 'standard', enumValues: ['open', 'pending', 'closed', 'resolved'], example: 'open' },
  { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact', example: 'ct_109' },
  { path: 'contactName', label: 'Contact Name', type: 'string', group: 'contact', example: 'Sara El-Gamal' },
  { path: 'contactPhone', label: 'Contact Phone', type: 'string', group: 'contact', example: '+201228457710' },
  { path: 'contactEmail', label: 'Contact Email', type: 'string', group: 'contact', example: 'sara@example.com' },
  { path: 'tags', label: 'Contact Tags', type: 'array', group: 'contact', example: ['New Lead', 'VIP'] },
  { path: 'assignedUser', label: 'Assigned Employee', type: 'string', group: 'contact', example: 'u_admin' },
  { path: 'groupId', label: 'Group ID', type: 'string', group: 'standard', example: '12036304218@g.us' },
  { path: 'replyToMessageId', label: 'Reply-To Message ID', type: 'string', group: 'message', example: 'msg_10040' },
  { path: 'timestamp', label: 'Message Timestamp', type: 'datetime', group: 'standard', example: '2026-12-26T09:30:00.000Z' },
  {
    path: 'deliveryStatus',
    label: 'Delivery Status',
    type: 'string',
    group: 'message',
    enumValues: ['queued', 'processing', 'sent', 'delivered', 'read', 'failed', 'cancelled'],
    example: 'delivered',
  },
  { path: 'media.mimeType', label: 'Attachment MIME Type', type: 'string', group: 'media', example: 'image/jpeg' },
  { path: 'media.fileName', label: 'Attachment Filename', type: 'string', group: 'media', example: 'invoice.pdf' },
  { path: 'media.sizeBytes', label: 'Attachment Size (bytes)', type: 'number', group: 'media', example: 245760 },
  { path: 'media.durationSeconds', label: 'Audio/Video Duration (s)', type: 'number', group: 'media', example: 14 },
  { path: 'aiIntent', label: 'AI Intent', type: 'string', group: 'ai', example: 'Asking About Price' },
  { path: 'aiSentiment', label: 'AI Sentiment', type: 'string', group: 'ai', enumValues: ['positive', 'neutral', 'negative'], example: 'positive' },
  { path: 'language', label: 'Detected Language', type: 'string', group: 'ai', example: 'ar' },
  { path: 'messageSource', label: 'Message Source', type: 'string', group: 'message', example: 'whatsapp_live' },
  { path: 'isFirstIncoming', label: 'Is First Incoming Message', type: 'boolean', group: 'message', example: false },
  { path: 'minutesSinceLastMessage', label: 'Minutes Since Last Message', type: 'number', group: 'message', example: 45 },
  { path: 'hasUrl', label: 'Contains URL', type: 'boolean', group: 'message', example: false },
  { path: 'hasPhone', label: 'Contains Phone Number', type: 'boolean', group: 'message', example: false },
  { path: 'hasEmail', label: 'Contains Email', type: 'boolean', group: 'message', example: false },
  { path: 'hasNumber', label: 'Contains Numeric Value', type: 'boolean', group: 'message', example: true },
  { path: 'failureReason', label: 'Failure Reason', type: 'string', group: 'message', example: 'session_disconnected' },
];

const CONTACT_FIELDS: EventFieldSchema[] = [
  { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact', example: 'ct_109' },
  { path: 'contactName', label: 'Contact Name', type: 'string', group: 'contact', example: 'Omar Khaled' },
  { path: 'contactPhone', label: 'Phone', type: 'string', group: 'contact', example: '+201001234567' },
  { path: 'contactEmail', label: 'Email', type: 'string', group: 'contact', example: 'omar@company.com' },
  { path: 'company', label: 'Company', type: 'string', group: 'contact', example: 'Nile Logistics' },
  { path: 'tags', label: 'Tags', type: 'array', group: 'contact', example: ['Qualified'] },
  { path: 'addedTag', label: 'Added / Removed Tag', type: 'string', group: 'contact', example: 'VIP' },
  { path: 'source', label: 'Lead Source', type: 'string', group: 'contact', example: 'WhatsApp Private' },
  { path: 'assignedUser', label: 'Assigned User', type: 'string', group: 'contact', example: 'u_sales_1' },
  { path: 'customFields', label: 'Custom Fields Object', type: 'object', group: 'custom' },
];

const CONVERSATION_FIELDS: EventFieldSchema[] = [
  { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'standard', example: 'conv_501' },
  { path: 'conversationStatus', label: 'Conversation Status', type: 'string', group: 'standard', enumValues: ['open', 'pending', 'closed', 'resolved'], example: 'open' },
  { path: 'channel', label: 'Channel', type: 'string', group: 'standard', example: 'whatsapp_private' },
  { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact', example: 'ct_109' },
  { path: 'contactName', label: 'Contact Name', type: 'string', group: 'contact', example: 'Sara El-Gamal' },
  { path: 'assignedUser', label: 'Assigned User ID', type: 'string', group: 'standard', example: 'u_sales_1' },
  { path: 'aiStatus', label: 'AI Status', type: 'string', group: 'ai', enumValues: ['active', 'paused', 'disabled', 'human_handover'], example: 'active' },
  { path: 'tags', label: 'Tags', type: 'array', group: 'contact', example: ['Support'] },
];

const OPPORTUNITY_FIELDS: EventFieldSchema[] = [
  { path: 'opportunityId', label: 'Opportunity ID', type: 'string', group: 'standard', example: 'opp_44' },
  { path: 'title', label: 'Deal Title', type: 'string', group: 'standard', example: 'Annual Growth Plan' },
  { path: 'opportunityValue', label: 'Deal Value', type: 'number', group: 'standard', example: 24000 },
  { path: 'pipelineId', label: 'Pipeline ID', type: 'string', group: 'standard', example: 'pipe_sales' },
  { path: 'previousStageId', label: 'Previous Stage ID', type: 'string', group: 'standard', example: 'st_lead' },
  { path: 'stageId', label: 'Current Stage ID', type: 'string', group: 'standard', example: 'st_proposal' },
  { path: 'status', label: 'Deal Status', type: 'string', group: 'standard', enumValues: ['open', 'won', 'lost'], example: 'open' },
  { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact', example: 'ct_109' },
  { path: 'assignedUser', label: 'Assigned Owner', type: 'string', group: 'standard', example: 'u_sales_1' },
];

function makeEvent(
  partial: Omit<RegisteredEventDefinition, 'supportedOperators' | 'tenantScope' | 'schemaVersion' | 'timestamp'> & {
    supportedOperators?: EventConditionOperator[];
    tenantScope?: 'global' | 'tenant';
    schemaVersion?: string;
    timestamp?: string;
  }
): RegisteredEventDefinition {
  const fields = partial.payloadFields.map((f) => ({
    ...f,
    supportedOperators: f.supportedOperators || getOperatorsForFieldType(f.type),
  }));
  return {
    ...partial,
    payloadFields: fields,
    supportedOperators: partial.supportedOperators || ALL_OPERATORS,
    tenantScope: partial.tenantScope || 'global',
    schemaVersion: partial.schemaVersion || '1.0',
    timestamp: partial.timestamp || new Date().toISOString(),
  };
}

const DEFAULT_MSG_EXAMPLE: Record<string, unknown> = {
  messageId: 'msg_10042',
  messageText: 'كم سعر باقة Growth؟',
  messageType: 'text',
  direction: 'incoming',
  senderType: 'customer',
  senderId: '201228457710@s.whatsapp.net',
  senderName: 'Sara El-Gamal',
  channel: 'whatsapp_private',
  channelAccount: 'wa_main',
  conversationId: 'conv_501',
  conversationStatus: 'open',
  contactId: 'ct_109',
  contactName: 'Sara El-Gamal',
  contactPhone: '+201228457710',
  tags: ['New Lead'],
  deliveryStatus: 'delivered',
  language: 'ar',
  aiIntent: 'Asking About Price',
  aiSentiment: 'neutral',
  hasUrl: false,
  hasPhone: false,
  hasEmail: false,
  hasNumber: false,
  timestamp: '2026-12-26T09:30:00.000Z',
};

const CORE_WA_CHANNELS: SupportedChannel[] = ['whatsapp', 'whatsapp_private', 'whatsapp_group', 'crm'];

const BUILT_IN_EVENTS: RegisteredEventDefinition[] = [
  // === MESSAGES: INCOMING ===
  makeEvent({
    eventId: 'message.incoming.received',
    category: 'Messages',
    subcategory: 'Incoming',
    displayName: 'Incoming Message Received',
    description: 'Fires whenever an incoming message arrives on any connected channel.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: DEFAULT_MSG_EXAMPLE,
    legacyAliases: ['Private Message Received', 'Group Message Received'],
  }),
  makeEvent({
    eventId: 'message.incoming.first',
    category: 'Messages',
    subcategory: 'Incoming',
    displayName: 'First Incoming Message',
    description: 'Fires when a contact sends their very first message in a conversation.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, isFirstIncoming: true },
  }),
  makeEvent({
    eventId: 'message.incoming.new_customer',
    category: 'Messages',
    subcategory: 'Incoming',
    displayName: 'New Customer Message',
    description: 'Fires when a brand-new contact is created by an incoming message.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: ['whatsapp', 'whatsapp_private', 'crm'],
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, isFirstIncoming: true },
  }),
  makeEvent({
    eventId: 'message.incoming.customer_reply',
    category: 'Messages',
    subcategory: 'Incoming',
    displayName: 'Customer Reply',
    description: 'Fires when a customer replies after an outgoing employee, AI, or automation message.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, replyToMessageId: 'msg_10040' },
  }),
  makeEvent({
    eventId: 'message.incoming.after_minutes',
    category: 'Messages',
    subcategory: 'Incoming',
    displayName: 'Message Received After X Minutes',
    description: 'Fires when an incoming message arrives after a configurable silence gap.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, minutesSinceLastMessage: 120 },
  }),
  makeEvent({
    eventId: 'message.incoming.after_workflow_started',
    category: 'Messages',
    subcategory: 'Incoming',
    displayName: 'Message Received After Workflow Started',
    description: 'Fires when a contact replies while enrolled in an active workflow execution.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: DEFAULT_MSG_EXAMPLE,
  }),
  makeEvent({
    eventId: 'message.incoming.conversation_open',
    category: 'Messages',
    subcategory: 'Incoming',
    displayName: 'Message Received While Conversation Is Open',
    description: 'Fires on incoming messages belonging to an open conversation.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, conversationStatus: 'open' },
  }),
  makeEvent({
    eventId: 'message.incoming.conversation_closed',
    category: 'Messages',
    subcategory: 'Incoming',
    displayName: 'Message Received While Conversation Is Closed',
    description: 'Fires when a customer writes into a closed or resolved conversation.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, conversationStatus: 'closed' },
  }),

  // === MESSAGES: OUTGOING ===
  makeEvent({
    eventId: 'message.outgoing.created',
    category: 'Messages',
    subcategory: 'Outgoing',
    displayName: 'Outgoing Message Created',
    description: 'Fires when any outgoing message is queued for delivery.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'outgoing_dispatcher',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, direction: 'outgoing', senderType: 'employee', deliveryStatus: 'queued' },
  }),
  makeEvent({
    eventId: 'message.outgoing.employee_sent',
    category: 'Messages',
    subcategory: 'Outgoing',
    displayName: 'Employee Sent Message',
    description: 'Fires when a human employee sends an outgoing message.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'outgoing_dispatcher',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, direction: 'outgoing', senderType: 'employee', deliveryStatus: 'sent' },
  }),
  makeEvent({
    eventId: 'message.outgoing.ai_sent',
    category: 'Messages',
    subcategory: 'Outgoing',
    displayName: 'AI Sent Message',
    description: 'Fires when an AI assistant sends an outgoing reply.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'outgoing_dispatcher',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, direction: 'outgoing', senderType: 'ai', deliveryStatus: 'sent' },
  }),
  makeEvent({
    eventId: 'message.outgoing.automation_sent',
    category: 'Messages',
    subcategory: 'Outgoing',
    displayName: 'Automation Sent Message',
    description: 'Fires when a workflow automation dispatches a message (loop-guarded by default).',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'outgoing_dispatcher',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, direction: 'outgoing', senderType: 'automation', deliveryStatus: 'sent' },
  }),
  makeEvent({
    eventId: 'message.outgoing.sent',
    category: 'Messages',
    subcategory: 'Outgoing',
    displayName: 'Message Successfully Sent',
    description: 'Fires after the channel transport accepts the message.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'outgoing_dispatcher',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, direction: 'outgoing', deliveryStatus: 'sent' },
  }),
  makeEvent({
    eventId: 'message.outgoing.delivered',
    category: 'Messages',
    subcategory: 'Outgoing',
    displayName: 'Message Delivery Confirmed',
    description: 'Fires when WhatsApp confirms delivery receipt for an outgoing message.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: ['whatsapp', 'whatsapp_private', 'whatsapp_group'],
    available: true,
    source: 'whatsapp',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, direction: 'outgoing', deliveryStatus: 'delivered' },
  }),
  makeEvent({
    eventId: 'message.outgoing.read',
    category: 'Messages',
    subcategory: 'Outgoing',
    displayName: 'Message Read',
    description: 'Fires when the recipient reads an outgoing WhatsApp message.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: ['whatsapp', 'whatsapp_private'],
    available: true,
    source: 'whatsapp',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, direction: 'outgoing', deliveryStatus: 'read' },
  }),
  makeEvent({
    eventId: 'message.outgoing.failed',
    category: 'Messages',
    subcategory: 'Outgoing',
    displayName: 'Message Failed',
    description: 'Fires when sending an outgoing message fails.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'outgoing_dispatcher',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, direction: 'outgoing', deliveryStatus: 'failed', failureReason: 'session_disconnected' },
  }),
  makeEvent({
    eventId: 'message.outgoing.retry_requested',
    category: 'Messages',
    subcategory: 'Outgoing',
    displayName: 'Message Retry Requested',
    description: 'Fires when a failed outgoing message is queued for retry.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'outgoing_dispatcher',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, direction: 'outgoing', deliveryStatus: 'queued' },
  }),

  // === MESSAGES: CONTENT ===
  makeEvent({
    eventId: 'message.content.keyword_matched',
    category: 'Messages',
    subcategory: 'Content',
    displayName: 'Message Contains Keyword / Text',
    description: 'Fires for messages evaluated against text, keyword, phrase, or regex conditions.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: DEFAULT_MSG_EXAMPLE,
  }),
  makeEvent({
    eventId: 'message.content.contains_url',
    category: 'Messages',
    subcategory: 'Content',
    displayName: 'Message Contains URL',
    description: 'Fires when a message contains a web link (http/https/www).',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, messageText: 'Check https://example.com/offer', hasUrl: true },
  }),
  makeEvent({
    eventId: 'message.content.contains_phone',
    category: 'Messages',
    subcategory: 'Content',
    displayName: 'Message Contains Phone Number',
    description: 'Fires when a message text includes a phone number.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, messageText: 'Call me on +201001112233', hasPhone: true },
  }),
  makeEvent({
    eventId: 'message.content.contains_email',
    category: 'Messages',
    subcategory: 'Content',
    displayName: 'Message Contains Email Address',
    description: 'Fires when a message text includes an email address.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, messageText: 'Send to buyer@company.com', hasEmail: true },
  }),
  makeEvent({
    eventId: 'message.content.contains_number',
    category: 'Messages',
    subcategory: 'Content',
    displayName: 'Message Contains Numeric Value',
    description: 'Fires when a message contains numeric values (quantities, prices, IDs).',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, messageText: 'I want 5 units for 2500', hasNumber: true },
  }),
  makeEvent({
    eventId: 'message.content.language_detected',
    category: 'Messages',
    subcategory: 'Content',
    displayName: 'Message Language Detected',
    description: 'Fires when message language is detected (Arabic, English, or other).',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'messaging',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, language: 'ar' },
  }),
  makeEvent({
    eventId: 'message.content.sentiment_detected',
    category: 'Messages',
    subcategory: 'Content',
    displayName: 'Message Sentiment Detected',
    description: 'Fires when AI/classifier provides message sentiment metadata.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'ai',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, aiSentiment: 'positive' },
  }),
  makeEvent({
    eventId: 'message.content.intent_detected',
    category: 'Messages',
    subcategory: 'Content',
    displayName: 'Message Intent Detected',
    description: 'Fires when AI detects an actionable customer intent.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'ai',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, aiIntent: 'ready_to_buy' },
  }),

  // === MESSAGES: TYPES ===
  ...([
    ['text', 'Text Message Received', 'text', 'whatsapp'],
    ['image', 'Image Received', 'image', 'whatsapp'],
    ['video', 'Video Received', 'video', 'whatsapp'],
    ['audio', 'Audio Received', 'audio', 'whatsapp'],
    ['voice', 'Voice Note Received', 'voice', 'whatsapp'],
    ['document', 'Document Received', 'document', 'whatsapp'],
    ['sticker', 'Sticker Received', 'sticker', 'whatsapp'],
    ['location', 'Location Received', 'location', 'whatsapp'],
    ['contact', 'Contact Card Received', 'contact', 'whatsapp'],
    ['interactive', 'Interactive Message Received', 'interactive', 'whatsapp'],
  ] as const).map(([typeKey, label, msgType, src]) =>
    makeEvent({
      eventId: `message.type.${typeKey}`,
      category: 'Messages',
      subcategory: 'Message Type',
      displayName: label,
      description: `Fires specifically when a ${typeKey} message is received on a channel that supports it.`,
      payloadFields: MESSAGE_CONTEXT_FIELDS,
      supportedChannels: typeKey === 'text' ? CORE_WA_CHANNELS : ['whatsapp', 'whatsapp_private', 'whatsapp_group'],
      available: true,
      source: src,
      requiredPermissions: ['workflows:read'],
      examplePayload: {
        ...DEFAULT_MSG_EXAMPLE,
        messageType: msgType,
        media:
          msgType === 'image'
            ? { mimeType: 'image/jpeg', fileName: 'photo.jpg', sizeBytes: 182400 }
            : msgType === 'voice'
              ? { mimeType: 'audio/ogg; codecs=opus', fileName: 'voice.ogg', durationSeconds: 12, sizeBytes: 42100 }
              : msgType === 'document'
                ? { mimeType: 'application/pdf', fileName: 'quote.pdf', sizeBytes: 312000 }
                : undefined,
      },
    })
  ),

  // === CONVERSATIONS ===
  makeEvent({
    eventId: 'conversation.created',
    category: 'Conversations',
    displayName: 'New Conversation Created',
    description: 'Fires when a new conversation thread is created.',
    payloadFields: CONVERSATION_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { conversationId: 'conv_501', conversationStatus: 'open', channel: 'whatsapp_private' },
    legacyAliases: ['New Conversation Created'],
  }),
  makeEvent({
    eventId: 'conversation.opened',
    category: 'Conversations',
    displayName: 'Conversation Opened / Reopened',
    description: 'Fires when a conversation status transitions to open.',
    payloadFields: CONVERSATION_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { conversationId: 'conv_501', conversationStatus: 'open', channel: 'whatsapp_private' },
  }),
  makeEvent({
    eventId: 'conversation.closed',
    category: 'Conversations',
    displayName: 'Conversation Closed / Resolved',
    description: 'Fires when a conversation is closed or marked resolved.',
    payloadFields: CONVERSATION_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { conversationId: 'conv_501', conversationStatus: 'closed', channel: 'whatsapp_private' },
  }),
  makeEvent({
    eventId: 'conversation.assigned',
    category: 'Conversations',
    displayName: 'Conversation Assigned',
    description: 'Fires when a conversation is assigned to an employee.',
    payloadFields: CONVERSATION_FIELDS,
    supportedChannels: CORE_WA_CHANNELS,
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { conversationId: 'conv_501', assignedUser: 'u_sales_1' },
  }),

  // === CONTACTS ===
  makeEvent({
    eventId: 'contact.created',
    category: 'Contacts',
    displayName: 'Contact Created',
    description: 'Fires when a new CRM contact is added manually or via WhatsApp.',
    payloadFields: CONTACT_FIELDS,
    supportedChannels: ['crm', 'whatsapp'],
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contactId: 'ct_109', contactName: 'Omar Khaled', contactPhone: '+201001234567', tags: ['New Lead'] },
    legacyAliases: ['Contact Created'],
  }),
  makeEvent({
    eventId: 'contact.updated',
    category: 'Contacts',
    displayName: 'Contact Updated',
    description: 'Fires when contact profile fields or custom fields change.',
    payloadFields: CONTACT_FIELDS,
    supportedChannels: ['crm'],
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contactId: 'ct_109', contactName: 'Omar Khaled', company: 'Nile Logistics' },
  }),
  makeEvent({
    eventId: 'contact.tag_added',
    category: 'Contacts',
    displayName: 'Tag Added to Contact',
    description: 'Fires when a tag is added to a contact.',
    payloadFields: CONTACT_FIELDS,
    supportedChannels: ['crm'],
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contactId: 'ct_109', addedTag: 'Hot Lead', tags: ['New Lead', 'Hot Lead'] },
    legacyAliases: ['Tag Added'],
  }),
  makeEvent({
    eventId: 'contact.tag_removed',
    category: 'Contacts',
    displayName: 'Tag Removed from Contact',
    description: 'Fires when a tag is removed from a contact.',
    payloadFields: CONTACT_FIELDS,
    supportedChannels: ['crm'],
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contactId: 'ct_109', addedTag: 'Cold', tags: ['Qualified'] },
  }),

  // === WHATSAPP ===
  makeEvent({
    eventId: 'whatsapp.private_message',
    category: 'WhatsApp',
    displayName: 'WhatsApp Private Message Received',
    description: 'Fires on direct 1:1 WhatsApp messages via the connected Baileys socket.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: ['whatsapp', 'whatsapp_private'],
    available: true,
    source: 'whatsapp',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, channel: 'whatsapp_private' },
  }),
  makeEvent({
    eventId: 'whatsapp.session_connected',
    category: 'WhatsApp',
    displayName: 'WhatsApp Session Connected',
    description: 'Fires when the workspace WhatsApp session becomes connected.',
    payloadFields: [
      { path: 'sessionId', label: 'Session ID', type: 'string', group: 'standard', example: 'wa_main' },
      { path: 'phoneNumber', label: 'Phone Number', type: 'string', group: 'standard', example: '+201012345678' },
      { path: 'status', label: 'Status', type: 'string', group: 'standard', example: 'Connected' },
    ],
    supportedChannels: ['whatsapp'],
    available: true,
    source: 'whatsapp',
    requiredPermissions: ['workflows:read'],
    examplePayload: { sessionId: 'wa_main', status: 'Connected' },
  }),
  makeEvent({
    eventId: 'whatsapp.session_disconnected',
    category: 'WhatsApp',
    displayName: 'WhatsApp Session Disconnected',
    description: 'Fires when the WhatsApp socket disconnects so admins can be alerted.',
    payloadFields: [
      { path: 'sessionId', label: 'Session ID', type: 'string', group: 'standard', example: 'wa_main' },
      { path: 'reason', label: 'Disconnect Reason', type: 'string', group: 'standard', example: 'connection_lost' },
    ],
    supportedChannels: ['whatsapp'],
    available: true,
    source: 'whatsapp',
    requiredPermissions: ['workflows:read'],
    examplePayload: { sessionId: 'wa_main', reason: 'connection_lost' },
  }),

  // === GROUPS ===
  makeEvent({
    eventId: 'group.message_received',
    category: 'Groups',
    displayName: 'WhatsApp Group Message Received',
    description: 'Fires on messages inside a specific or any monitored WhatsApp group.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: ['whatsapp', 'whatsapp_group'],
    available: true,
    source: 'whatsapp',
    requiredPermissions: ['workflows:read'],
    examplePayload: { ...DEFAULT_MSG_EXAMPLE, channel: 'whatsapp_group', groupId: '12036304218@g.us' },
  }),

  // === SALES & OPPORTUNITIES ===
  makeEvent({
    eventId: 'opportunity.created',
    category: 'Sales & Opportunities',
    displayName: 'Opportunity Created',
    description: 'Fires when a new deal is added to a sales pipeline.',
    payloadFields: OPPORTUNITY_FIELDS,
    supportedChannels: ['crm'],
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { opportunityId: 'opp_44', title: 'Growth Plan', opportunityValue: 18000, status: 'open' },
  }),
  makeEvent({
    eventId: 'opportunity.stage_changed',
    category: 'Sales & Opportunities',
    displayName: 'Pipeline Stage Changed',
    description: 'Fires when an opportunity moves from one pipeline stage to another.',
    payloadFields: OPPORTUNITY_FIELDS,
    supportedChannels: ['crm'],
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { opportunityId: 'opp_44', previousStageId: 'st_lead', stageId: 'st_proposal', opportunityValue: 18000 },
    legacyAliases: ['Pipeline Stage Changed'],
  }),
  makeEvent({
    eventId: 'opportunity.won',
    category: 'Sales & Opportunities',
    displayName: 'Opportunity Won',
    description: 'Fires when an opportunity status is changed to won.',
    payloadFields: OPPORTUNITY_FIELDS,
    supportedChannels: ['crm'],
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { opportunityId: 'opp_44', title: 'Growth Plan', opportunityValue: 18000, status: 'won' },
    legacyAliases: ['Opportunity Won'],
  }),
  makeEvent({
    eventId: 'opportunity.lost',
    category: 'Sales & Opportunities',
    displayName: 'Opportunity Lost',
    description: 'Fires when an opportunity status is changed to lost.',
    payloadFields: OPPORTUNITY_FIELDS,
    supportedChannels: ['crm'],
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { opportunityId: 'opp_44', status: 'lost' },
  }),

  // === APPOINTMENTS & CALENDAR (native MARKA Calendar + bidirectional Google Calendar sync) ===
  makeEvent({
    eventId: 'appointment.booked',
    category: 'Appointments',
    displayName: 'Appointment Booked (Legacy Alias)',
    description: 'Legacy alias fired alongside appointment.created when an appointment is booked.',
    payloadFields: [
      { path: 'appointmentId', label: 'Appointment ID', type: 'string', group: 'integration', example: 'apt_12' },
      { path: 'title', label: 'Meeting Title', type: 'string', group: 'integration', example: 'Product Demo' },
      { path: 'startTime', label: 'Start Time', type: 'datetime', group: 'integration', example: '2026-12-27T14:00:00Z' },
      { path: 'attendeeEmail', label: 'Attendee Email', type: 'string', group: 'contact', example: 'sara@example.com' },
    ],
    supportedChannels: ['google', 'custom', 'webhook'],
    available: true,
    source: 'appointments',
    requiredPermissions: ['workflows:read'],
    examplePayload: { appointmentId: 'apt_12', title: 'Product Demo', startTime: '2026-12-27T14:00:00Z' },
  }),
  makeEvent({
    eventId: 'appointment.created',
    category: 'Appointments',
    displayName: 'Appointment Created',
    description: 'Fires when a new appointment is created internally, via public booking page, or via workflow.',
    payloadFields: [
      { path: 'appointmentId', label: 'Appointment ID', type: 'string', group: 'integration' },
      { path: 'calendarId', label: 'Calendar ID', type: 'string', group: 'integration' },
      { path: 'calendarName', label: 'Calendar Name', type: 'string', group: 'integration' },
      { path: 'title', label: 'Title', type: 'string', group: 'integration' },
      { path: 'startTime', label: 'Start Time', type: 'datetime', group: 'integration' },
      { path: 'endTime', label: 'End Time', type: 'datetime', group: 'integration' },
      { path: 'status', label: 'Status', type: 'string', group: 'integration' },
      { path: 'attendeeName', label: 'Attendee Name', type: 'string', group: 'contact' },
      { path: 'attendeeEmail', label: 'Attendee Email', type: 'string', group: 'contact' },
      { path: 'attendeePhone', label: 'Attendee Phone', type: 'string', group: 'contact' },
      { path: 'rescheduleUrl', label: 'Reschedule URL', type: 'string', group: 'integration' },
      { path: 'cancelUrl', label: 'Cancel URL', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['google', 'whatsapp', 'email'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { appointmentId: 'apt_101', title: 'Discovery Call', status: 'confirmed', calendarName: 'Main Calendar' },
  }),
  makeEvent({
    eventId: 'appointment.confirmed',
    category: 'Appointments',
    displayName: 'Appointment Confirmed',
    description: 'Fires when an appointment status transitions to confirmed.',
    payloadFields: [
      { path: 'appointmentId', label: 'Appointment ID', type: 'string', group: 'integration' },
      { path: 'title', label: 'Title', type: 'string', group: 'integration' },
      { path: 'startTime', label: 'Start Time', type: 'datetime', group: 'integration' },
    ],
    supportedChannels: ['google', 'whatsapp', 'email'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { appointmentId: 'apt_101', status: 'confirmed' },
  }),
  makeEvent({
    eventId: 'appointment.rescheduled',
    category: 'Appointments',
    displayName: 'Appointment Rescheduled',
    description: 'Fires when an appointment time is changed in MARKA, via public manage link, or from Google Calendar.',
    payloadFields: [
      { path: 'appointmentId', label: 'Appointment ID', type: 'string', group: 'integration' },
      { path: 'startTime', label: 'New Start Time', type: 'datetime', group: 'integration' },
      { path: 'endTime', label: 'New End Time', type: 'datetime', group: 'integration' },
      { path: 'source', label: 'Source', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['google', 'whatsapp', 'email'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { appointmentId: 'apt_101', startTime: '2026-12-30T15:00:00Z' },
  }),
  makeEvent({
    eventId: 'appointment.cancelled',
    category: 'Appointments',
    displayName: 'Appointment Cancelled',
    description: 'Fires when an appointment is cancelled internally, by the attendee, or from Google Calendar.',
    payloadFields: [
      { path: 'appointmentId', label: 'Appointment ID', type: 'string', group: 'integration' },
      { path: 'title', label: 'Title', type: 'string', group: 'integration' },
      { path: 'source', label: 'Source', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['google', 'whatsapp', 'email'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { appointmentId: 'apt_101', status: 'cancelled' },
  }),
  makeEvent({
    eventId: 'appointment.completed',
    category: 'Appointments',
    displayName: 'Appointment Completed',
    description: 'Fires when an appointment is marked completed.',
    payloadFields: [
      { path: 'appointmentId', label: 'Appointment ID', type: 'string', group: 'integration' },
      { path: 'title', label: 'Title', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['crm'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { appointmentId: 'apt_101', status: 'completed' },
  }),
  makeEvent({
    eventId: 'appointment.no_show',
    category: 'Appointments',
    displayName: 'Appointment No-Show',
    description: 'Fires when an attendee is marked as a no-show.',
    payloadFields: [
      { path: 'appointmentId', label: 'Appointment ID', type: 'string', group: 'integration' },
      { path: 'title', label: 'Title', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['crm'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { appointmentId: 'apt_101', status: 'no_show' },
  }),
  makeEvent({
    eventId: 'booking_page.submitted',
    category: 'Appointments',
    displayName: 'Booking Page Submitted',
    description: 'Fires when a customer submits a public MARKA booking page.',
    payloadFields: [
      { path: 'bookingPageId', label: 'Booking Page ID', type: 'string', group: 'integration' },
      { path: 'bookingPageUrl', label: 'Booking Page URL', type: 'string', group: 'integration' },
      { path: 'serviceName', label: 'Service Name', type: 'string', group: 'integration' },
      { path: 'date', label: 'Date', type: 'string', group: 'integration' },
      { path: 'time', label: 'Time', type: 'string', group: 'integration' },
      { path: 'attendeeName', label: 'Attendee Name', type: 'string', group: 'contact' },
      { path: 'attendeeEmail', label: 'Attendee Email', type: 'string', group: 'contact' },
      { path: 'attendeePhone', label: 'Attendee Phone', type: 'string', group: 'contact' },
    ],
    supportedChannels: ['google', 'whatsapp', 'email'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { bookingPageId: 'bp_1', serviceName: 'Consultation', date: 'Dec 30, 2026', time: '02:00 PM' },
  }),
  makeEvent({
    eventId: 'appointment.reminder_due',
    category: 'Appointments',
    displayName: 'Appointment Reminder Due',
    description: 'Fires when a durable appointment reminder becomes due.',
    payloadFields: [
      { path: 'appointmentId', label: 'Appointment ID', type: 'string', group: 'integration' },
      { path: 'reminderId', label: 'Reminder ID', type: 'string', group: 'integration' },
      { path: 'channel', label: 'Channel', type: 'string', group: 'integration' },
      { path: 'offsetMinutes', label: 'Offset Minutes', type: 'number', group: 'integration' },
    ],
    supportedChannels: ['whatsapp', 'email', 'facebook', 'instagram'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { appointmentId: 'apt_101', channel: 'whatsapp', offsetMinutes: 60 },
  }),
  makeEvent({
    eventId: 'calendar.event_created',
    category: 'Appointments',
    displayName: 'Calendar Event Created (Google Sync)',
    description: 'Fires when a new external event is pulled from Google Calendar.',
    payloadFields: [
      { path: 'externalEventId', label: 'External Event ID', type: 'string', group: 'integration' },
      { path: 'summary', label: 'Summary', type: 'string', group: 'integration' },
      { path: 'startTime', label: 'Start Time', type: 'datetime', group: 'integration' },
    ],
    supportedChannels: ['google'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { externalEventId: 'ev_99', summary: 'Client Sync' },
  }),
  makeEvent({
    eventId: 'calendar.event_updated',
    category: 'Appointments',
    displayName: 'Calendar Event Updated (Google Sync)',
    description: 'Fires when an external Google Calendar event is updated.',
    payloadFields: [
      { path: 'externalEventId', label: 'External Event ID', type: 'string', group: 'integration' },
      { path: 'summary', label: 'Summary', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['google'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { externalEventId: 'ev_99', summary: 'Updated Sync' },
  }),
  makeEvent({
    eventId: 'calendar.sync_completed',
    category: 'Appointments',
    displayName: 'Calendar Sync Completed',
    description: 'Fires when a Google Calendar incremental or full sync succeeds.',
    payloadFields: [
      { path: 'calendarId', label: 'Calendar ID', type: 'string', group: 'integration' },
      { path: 'syncedCount', label: 'Synced Count', type: 'number', group: 'integration' },
      { path: 'conflictsCount', label: 'Conflicts Count', type: 'number', group: 'integration' },
    ],
    supportedChannels: ['google'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { calendarId: 'cal_1', syncedCount: 12, conflictsCount: 0 },
  }),
  makeEvent({
    eventId: 'calendar.sync_failed',
    category: 'Appointments',
    displayName: 'Calendar Sync Failed',
    description: 'Fires when Google Calendar synchronization fails.',
    payloadFields: [
      { path: 'calendarId', label: 'Calendar ID', type: 'string', group: 'integration' },
      { path: 'error', label: 'Error Message', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['google'],
    available: true,
    source: 'calendar',
    requiredPermissions: ['workflows:read'],
    examplePayload: { calendarId: 'cal_1', error: 'Token expired' },
  }),

  // === TASKS ===
  makeEvent({
    eventId: 'task.created',
    category: 'Tasks',
    displayName: 'Task Created',
    description: 'Fires when a CRM follow-up task is created.',
    payloadFields: [
      { path: 'taskId', label: 'Task ID', type: 'string', group: 'standard', example: 'tsk_77' },
      { path: 'title', label: 'Task Title', type: 'string', group: 'standard', example: 'Follow up quote' },
      { path: 'priority', label: 'Priority', type: 'string', group: 'standard', enumValues: ['low', 'medium', 'high'], example: 'high' },
      { path: 'assignedUser', label: 'Assigned User', type: 'string', group: 'standard', example: 'u_sales_1' },
      { path: 'dueDate', label: 'Due Date', type: 'datetime', group: 'standard', example: '2026-12-28T10:00:00Z' },
    ],
    supportedChannels: ['crm'],
    available: true,
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { taskId: 'tsk_77', title: 'Follow up quote', priority: 'high' },
  }),

  // === ORDERS & PAYMENTS ===
  makeEvent({
    eventId: 'order.payment_received',
    category: 'Orders & Payments',
    displayName: 'Payment Received',
    description: 'Receives payment events via Custom Events or verified Webhook Triggers.',
    payloadFields: [
      { path: 'orderId', label: 'Order ID', type: 'string', group: 'integration', example: 'ord_901' },
      { path: 'amount', label: 'Amount', type: 'number', group: 'integration', example: 4500 },
      { path: 'currency', label: 'Currency', type: 'string', group: 'integration', example: 'EGP' },
      { path: 'paymentStatus', label: 'Status', type: 'string', group: 'integration', enumValues: ['paid', 'pending', 'failed', 'refunded'], example: 'paid' },
      { path: 'contactPhone', label: 'Customer Phone', type: 'string', group: 'contact', example: '+201228457710' },
    ],
    supportedChannels: ['webhook', 'custom'],
    available: true,
    source: 'orders',
    requiredPermissions: ['workflows:read'],
    examplePayload: { orderId: 'ord_901', amount: 4500, currency: 'EGP', paymentStatus: 'paid' },
  }),

  // === GOOGLE WORKSPACE ===
  makeEvent({
    eventId: 'google.gmail.email_received',
    category: 'Google Workspace',
    displayName: 'Gmail Message Received',
    description: 'Fires when connected Gmail integration publishes a new inbound email event.',
    payloadFields: [
      { path: 'gmailMessageId', label: 'Gmail Message ID', type: 'string', group: 'integration', example: '193a8f2c' },
      { path: 'fromEmail', label: 'From Email', type: 'string', group: 'sender', example: 'client@acme.com' },
      { path: 'subject', label: 'Subject', type: 'string', group: 'message', example: 'Invoice Question' },
      { path: 'snippet', label: 'Email Snippet', type: 'string', group: 'message', example: 'Hi team, regarding...' },
    ],
    supportedChannels: ['google'],
    available: true,
    source: 'google_workspace',
    requiredPermissions: ['workflows:read'],
    examplePayload: { fromEmail: 'client@acme.com', subject: 'Invoice Question', snippet: 'Hi team...' },
  }),
  makeEvent({
    eventId: 'google.calendar.event_created',
    category: 'Google Workspace',
    displayName: 'Google Calendar Event Created',
    description: 'Fires when a connected Google Calendar event is created.',
    payloadFields: [
      { path: 'eventId', label: 'Calendar Event ID', type: 'string', group: 'integration', example: 'cal_882' },
      { path: 'summary', label: 'Summary', type: 'string', group: 'integration', example: 'Discovery Call' },
      { path: 'startTime', label: 'Start Time', type: 'datetime', group: 'integration', example: '2026-12-27T11:00:00Z' },
    ],
    supportedChannels: ['google'],
    available: true,
    source: 'google_workspace',
    requiredPermissions: ['workflows:read'],
    examplePayload: { eventId: 'cal_882', summary: 'Discovery Call', startTime: '2026-12-27T11:00:00Z' },
  }),

  // === EXTERNAL INTEGRATIONS (honest capability gating) ===
  makeEvent({
    eventId: 'ghl.contact_synced',
    category: 'GoHighLevel',
    displayName: 'GoHighLevel Contact Synced (Connector Required)',
    description: 'Not yet connected directly. Use a Custom Webhook Trigger to ingest GHL events today.',
    payloadFields: CONTACT_FIELDS,
    supportedChannels: ['ghl'],
    available: false,
    unavailableReason: 'GoHighLevel native connector is not connected in this workspace. Use Webhooks to receive GHL events.',
    source: 'ghl',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contactName: 'GHL Lead', source: 'gohighlevel' },
  }),
  makeEvent({
    eventId: 'meta.lead_ad_submitted',
    category: 'Meta',
    displayName: 'Meta Lead Ad Submitted (Connector Required)',
    description: 'Native Meta Ads webhook connector is not active. Ingest via Custom Webhook Trigger until connected.',
    payloadFields: CONTACT_FIELDS,
    supportedChannels: ['meta'],
    available: false,
    unavailableReason: 'Meta Business native connector is not configured. Use Webhooks to receive Meta lead payloads.',
    source: 'meta',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contactName: 'Meta Lead', source: 'meta_lead_ads' },
  }),
  makeEvent({
    eventId: 'tiktok.lead_submitted',
    category: 'TikTok',
    displayName: 'TikTok Lead Submitted (Connector Required)',
    description: 'Native TikTok connector is not active. Ingest via Custom Webhook Trigger until connected.',
    payloadFields: CONTACT_FIELDS,
    supportedChannels: ['tiktok'],
    available: false,
    unavailableReason: 'TikTok native connector is not configured. Use Webhooks to receive TikTok lead payloads.',
    source: 'tiktok',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contactName: 'TikTok Lead', source: 'tiktok_ads' },
  }),

  // === WEBHOOKS ===
  makeEvent({
    eventId: 'webhook.received',
    category: 'Webhooks',
    displayName: 'Custom Webhook Received',
    description: 'Fires when a verified, authenticated external webhook hits a tenant webhook endpoint.',
    payloadFields: [
      { path: 'webhookTriggerId', label: 'Webhook Trigger ID', type: 'string', group: 'webhook', example: 'wh_123' },
      { path: 'webhookName', label: 'Webhook Name', type: 'string', group: 'webhook', example: 'Shopify Order Paid' },
      { path: 'data', label: 'Mapped Payload Object', type: 'object', group: 'webhook' },
    ],
    supportedChannels: ['webhook'],
    available: true,
    source: 'webhook',
    requiredPermissions: ['workflows:read'],
    examplePayload: { webhookName: 'Shopify Order Paid', data: { orderId: 'ord_55', total: 1200, customerEmail: 'buyer@shop.com' } },
  }),

  // === CUSTOM EVENTS ===
  makeEvent({
    eventId: 'custom.event_published',
    category: 'Custom Events',
    displayName: 'Generic Custom Event',
    description: 'Receives any structured event published through publishEvent() or the Custom Events API.',
    payloadFields: [
      { path: 'eventName', label: 'Event Name', type: 'string', group: 'custom', example: 'subscription.upgraded' },
      { path: 'data', label: 'Event Payload', type: 'object', group: 'custom' },
    ],
    supportedChannels: ['custom'],
    available: true,
    source: 'custom',
    requiredPermissions: ['workflows:read'],
    examplePayload: { eventName: 'subscription.upgraded', data: { plan: 'pro', mrr: 299 } },
  }),

  // === SCHEDULED EVENTS ===
  makeEvent({
    eventId: 'schedule.interval',
    category: 'Scheduled Events',
    displayName: 'Scheduled Interval',
    description: 'Runs a workflow on a recurring interval or configured business schedule.',
    payloadFields: [
      { path: 'scheduleName', label: 'Schedule Name', type: 'string', group: 'standard', example: 'Daily Follow-up' },
      { path: 'scheduledAt', label: 'Scheduled Timestamp', type: 'datetime', group: 'standard', example: '2026-12-26T09:00:00Z' },
    ],
    supportedChannels: ['scheduler'],
    available: true,
    source: 'scheduler',
    requiredPermissions: ['workflows:read'],
    examplePayload: { scheduleName: 'Daily Follow-up', scheduledAt: '2026-12-26T09:00:00Z' },
    legacyAliases: ['Scheduled Interval'],
  }),

  // === OMNICHANNEL: WHATSAPP PRIVATE ===
  makeEvent({
    eventId: 'whatsapp.media_received',
    category: 'WhatsApp Private',
    platform: 'whatsapp_private',
    accountPlatform: 'whatsapp',
    displayName: 'WhatsApp: Incoming Media',
    description: 'Fires when an incoming WhatsApp message contains an image, video, audio, voice note, document, or sticker.',
    payloadFields: [
      { path: 'messageType', label: 'Media Type', type: 'string', group: 'media', example: 'image' },
      { path: 'messageText', label: 'Caption', type: 'string', group: 'message', example: 'Check this receipt' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'contactName', label: 'Contact Name', type: 'string', group: 'contact' },
      { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['whatsapp', 'whatsapp_private', 'whatsapp_group'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'whatsapp',
    requiredPermissions: ['whatsapp:view_status'],
    examplePayload: { messageType: 'image', contactName: 'Sara', channel: 'whatsapp_private' },
  }),
  makeEvent({
    eventId: 'whatsapp.message_delivered',
    category: 'WhatsApp Private',
    platform: 'whatsapp_private',
    accountPlatform: 'whatsapp',
    displayName: 'WhatsApp: Message Delivered',
    description: 'Fires when a sent WhatsApp message receives a delivery receipt.',
    payloadFields: [
      { path: 'messageId', label: 'Message ID', type: 'string', group: 'message' },
      { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'standard' },
      { path: 'channel', label: 'Channel', type: 'string', group: 'standard', example: 'whatsapp_private' },
    ],
    supportedChannels: ['whatsapp', 'whatsapp_private', 'whatsapp_group'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'whatsapp',
    requiredPermissions: ['whatsapp:view_status'],
    examplePayload: { messageId: 'm_101', deliveryStatus: 'delivered', channel: 'whatsapp_private' },
  }),
  makeEvent({
    eventId: 'whatsapp.message_read',
    category: 'WhatsApp Private',
    platform: 'whatsapp_private',
    accountPlatform: 'whatsapp',
    displayName: 'WhatsApp: Message Read',
    description: 'Fires when a sent WhatsApp message receives a read receipt.',
    payloadFields: [
      { path: 'messageId', label: 'Message ID', type: 'string', group: 'message' },
      { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'standard' },
      { path: 'channel', label: 'Channel', type: 'string', group: 'standard', example: 'whatsapp_private' },
    ],
    supportedChannels: ['whatsapp', 'whatsapp_private', 'whatsapp_group'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'whatsapp',
    requiredPermissions: ['whatsapp:view_status'],
    examplePayload: { messageId: 'm_101', deliveryStatus: 'read', channel: 'whatsapp_private' },
  }),
  makeEvent({
    eventId: 'whatsapp.group_media_received',
    category: 'WhatsApp Groups',
    platform: 'whatsapp_group',
    accountPlatform: 'whatsapp',
    displayName: 'WhatsApp Group: Incoming Media',
    description: 'Fires when a media attachment (image, video, audio, voice, document) is received in a WhatsApp group.',
    payloadFields: [
      { path: 'messageType', label: 'Media Type', type: 'string', group: 'media', example: 'document' },
      { path: 'conversationId', label: 'Group Conversation ID', type: 'string', group: 'standard' },
      { path: 'senderName', label: 'Participant Name', type: 'string', group: 'sender' },
    ],
    supportedChannels: ['whatsapp_group'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'whatsapp',
    requiredPermissions: ['whatsapp:view_status'],
    examplePayload: { messageType: 'image', senderName: 'Ali', channel: 'whatsapp_group' },
  }),

  // === OMNICHANNEL: FACEBOOK MESSENGER & PAGES ===
  makeEvent({
    eventId: 'facebook.messenger_message_received',
    category: 'Facebook Messenger',
    platform: 'facebook_messenger',
    accountPlatform: 'facebook',
    displayName: 'Facebook Messenger: New Message',
    description: 'Fires when a customer sends a Messenger message to a connected Facebook Page.',
    payloadFields: [
      { path: 'messageText', label: 'Message Text', type: 'string', group: 'message' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'contactName', label: 'Contact Name', type: 'string', group: 'contact' },
      { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'standard' },
      { path: 'accountId', label: 'Facebook Page Account ID', type: 'string', group: 'integration' },
      { path: 'senderExternalId', label: 'Sender PSID', type: 'string', group: 'sender' },
    ],
    supportedChannels: ['facebook_messenger', 'facebook', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['pages_messaging'],
    source: 'facebook',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'facebook', messageText: 'Hello, what is the price?', senderExternalId: '123456789' },
  }),
  makeEvent({
    eventId: 'facebook.messenger_postback',
    category: 'Facebook Messenger',
    platform: 'facebook_messenger',
    accountPlatform: 'facebook',
    displayName: 'Facebook Messenger: Postback Clicked',
    description: 'Fires when a user clicks a button or quick-reply postback in Messenger.',
    payloadFields: [
      { path: 'messageText', label: 'Postback Payload / Title', type: 'string', group: 'message' },
      { path: 'senderExternalId', label: 'Sender PSID', type: 'string', group: 'sender' },
      { path: 'accountId', label: 'Facebook Page Account ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['facebook_messenger', 'facebook', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['pages_messaging'],
    source: 'facebook',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'facebook', messageText: 'GET_STARTED' },
  }),
  makeEvent({
    eventId: 'facebook.page_comment_created',
    category: 'Facebook Pages',
    platform: 'facebook',
    accountPlatform: 'facebook',
    displayName: 'Facebook Page: New Comment',
    description: 'Fires when a user posts a comment on a connected Facebook Page.',
    payloadFields: [
      { path: 'messageText', label: 'Comment Text', type: 'string', group: 'message' },
      { path: 'commentId', label: 'Comment ID', type: 'string', group: 'integration' },
      { path: 'postId', label: 'Post ID', type: 'string', group: 'integration' },
      { path: 'senderName', label: 'Author Name', type: 'string', group: 'sender' },
      { path: 'accountId', label: 'Facebook Page Account ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['facebook', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['pages_read_engagement'],
    source: 'facebook',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'facebook', commentId: '111_222', messageText: 'Details please!' },
  }),
  makeEvent({
    eventId: 'facebook.comment_keyword_matched',
    category: 'Facebook Pages',
    platform: 'facebook',
    accountPlatform: 'facebook',
    displayName: 'Facebook Page: Comment Keyword Match',
    description: 'Fires on Facebook Page comments — configure a keyword filter or condition group to target specific words.',
    payloadFields: [
      { path: 'messageText', label: 'Comment Text', type: 'string', group: 'message' },
      { path: 'commentId', label: 'Comment ID', type: 'string', group: 'integration' },
      { path: 'postId', label: 'Post ID', type: 'string', group: 'integration' },
      { path: 'accountId', label: 'Facebook Page Account ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['facebook', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['pages_read_engagement'],
    source: 'facebook',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'facebook', commentId: '111_222', messageText: 'PRICE' },
  }),
  makeEvent({
    eventId: 'facebook.page_post_published',
    category: 'Facebook Pages',
    platform: 'facebook',
    accountPlatform: 'facebook',
    displayName: 'Facebook Page: New Post Published',
    description: 'Fires when Meta sends a feed webhook indicating a new post on a connected Page.',
    payloadFields: [
      { path: 'postId', label: 'Post ID', type: 'string', group: 'integration' },
      { path: 'messageText', label: 'Post Text', type: 'string', group: 'message' },
      { path: 'accountId', label: 'Facebook Page Account ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['facebook', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['pages_read_engagement'],
    source: 'facebook',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'facebook', postId: '999_111', messageText: 'New launch!' },
  }),
  makeEvent({
    eventId: 'facebook.page_reaction_received',
    category: 'Facebook Pages',
    platform: 'facebook',
    accountPlatform: 'facebook',
    displayName: 'Facebook Page: New Reaction',
    description: 'Fires when Meta delivers a feed reaction webhook event for a Page post or comment.',
    payloadFields: [
      { path: 'postId', label: 'Post ID', type: 'string', group: 'integration' },
      { path: 'senderName', label: 'Actor Name', type: 'string', group: 'sender' },
      { path: 'rawField', label: 'Webhook Field', type: 'string', group: 'webhook' },
    ],
    supportedChannels: ['facebook', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['pages_read_engagement'],
    source: 'facebook',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'facebook', postId: '999_111', rawField: 'feed' },
  }),
  makeEvent({
    eventId: 'facebook.lead_received',
    category: 'Facebook Pages',
    platform: 'facebook',
    accountPlatform: 'facebook',
    displayName: 'Facebook: New Lead Ad',
    description: 'Requires Meta `leads_retrieval` permission and Lead Ads webhook subscription.',
    payloadFields: [
      { path: 'leadId', label: 'Lead ID', type: 'string', group: 'integration' },
      { path: 'formId', label: 'Form ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['facebook', 'meta'],
    available: false,
    availabilityStatus: 'requires_approval',
    requiresApproval: true,
    approvalNote: 'Requires Meta leads_retrieval App Review approval.',
    unavailableReason: 'leads_retrieval scope is not currently requested/approved on this Meta app configuration.',
    requiredScopes: ['leads_retrieval'],
    source: 'facebook',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'facebook', leadId: 'lead_123' },
  }),

  // === OMNICHANNEL: INSTAGRAM ===
  makeEvent({
    eventId: 'instagram.dm_received',
    category: 'Instagram',
    platform: 'instagram',
    accountPlatform: 'instagram',
    displayName: 'Instagram: New Direct Message',
    description: 'Fires when a customer sends a Direct Message to a connected Instagram Professional account.',
    payloadFields: [
      { path: 'messageText', label: 'Message Text', type: 'string', group: 'message' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'contactName', label: 'Contact Name', type: 'string', group: 'contact' },
      { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'standard' },
      { path: 'senderExternalId', label: 'Sender IGSID', type: 'string', group: 'sender' },
      { path: 'accountId', label: 'Instagram Account ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['instagram', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['instagram_manage_messages', 'instagram_business_manage_messages'],
    source: 'instagram',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'instagram', messageText: 'Love this product!', senderExternalId: 'ig_987' },
  }),
  makeEvent({
    eventId: 'instagram.comment_created',
    category: 'Instagram',
    platform: 'instagram',
    accountPlatform: 'instagram',
    displayName: 'Instagram: New Comment',
    description: 'Fires when someone comments on a post or Reel of a connected Instagram account.',
    payloadFields: [
      { path: 'messageText', label: 'Comment Text', type: 'string', group: 'message' },
      { path: 'commentId', label: 'Comment ID', type: 'string', group: 'integration' },
      { path: 'postId', label: 'Media ID', type: 'string', group: 'integration' },
      { path: 'senderName', label: 'Username', type: 'string', group: 'sender' },
      { path: 'accountId', label: 'Instagram Account ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['instagram', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['instagram_manage_comments', 'instagram_business_manage_comments'],
    source: 'instagram',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'instagram', commentId: 'ig_c_1', messageText: 'Link please' },
  }),
  makeEvent({
    eventId: 'instagram.comment_keyword_matched',
    category: 'Instagram',
    platform: 'instagram',
    accountPlatform: 'instagram',
    displayName: 'Instagram: Comment Keyword Match',
    description: 'Fires on Instagram comments — add a keyword filter or condition group to trigger on specific words.',
    payloadFields: [
      { path: 'messageText', label: 'Comment Text', type: 'string', group: 'message' },
      { path: 'commentId', label: 'Comment ID', type: 'string', group: 'integration' },
      { path: 'postId', label: 'Media ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['instagram', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['instagram_manage_comments', 'instagram_business_manage_comments'],
    source: 'instagram',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'instagram', commentId: 'ig_c_1', messageText: 'PRICE' },
  }),
  makeEvent({
    eventId: 'instagram.story_reply_received',
    category: 'Instagram',
    platform: 'instagram',
    accountPlatform: 'instagram',
    displayName: 'Instagram: Story Reply',
    description: 'Fires when a user replies to one of your Instagram Stories via DM webhook.',
    payloadFields: [
      { path: 'messageText', label: 'Reply Text', type: 'string', group: 'message' },
      { path: 'storyId', label: 'Story ID', type: 'string', group: 'integration' },
      { path: 'senderExternalId', label: 'Sender IGSID', type: 'string', group: 'sender' },
    ],
    supportedChannels: ['instagram', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['instagram_manage_messages', 'instagram_business_manage_messages'],
    source: 'instagram',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'instagram', storyId: 'st_45', messageText: 'Still available?' },
  }),
  makeEvent({
    eventId: 'instagram.story_mention_received',
    category: 'Instagram',
    platform: 'instagram',
    accountPlatform: 'instagram',
    displayName: 'Instagram: Story Mention',
    description: 'Fires when a user mentions your Instagram account in a Story (requires Meta `mentions` webhook subscription).',
    payloadFields: [
      { path: 'storyId', label: 'Story ID', type: 'string', group: 'integration' },
      { path: 'senderExternalId', label: 'Sender IGSID', type: 'string', group: 'sender' },
    ],
    supportedChannels: ['instagram', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['instagram_manage_messages', 'instagram_business_manage_messages'],
    source: 'instagram',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'instagram', rawField: 'story_mention' },
  }),
  makeEvent({
    eventId: 'instagram.media_mention_received',
    category: 'Instagram',
    platform: 'instagram',
    accountPlatform: 'instagram',
    displayName: 'Instagram: Media Mention',
    description: 'Fires when Meta delivers a `mentions` webhook for a post or comment mentioning your account.',
    payloadFields: [
      { path: 'postId', label: 'Media ID', type: 'string', group: 'integration' },
      { path: 'commentId', label: 'Comment ID', type: 'string', group: 'integration' },
      { path: 'rawField', label: 'Webhook Field', type: 'string', group: 'webhook' },
    ],
    supportedChannels: ['instagram', 'meta'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['instagram_manage_comments', 'instagram_business_manage_comments'],
    source: 'instagram',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'instagram', rawField: 'mentions' },
  }),
  makeEvent({
    eventId: 'instagram.media_published',
    category: 'Instagram',
    platform: 'instagram',
    accountPlatform: 'instagram',
    displayName: 'Instagram: New Media Published (Unsupported)',
    description: 'Instagram Platform API does not emit a real-time webhook when organic media is published.',
    payloadFields: [],
    supportedChannels: ['instagram'],
    available: false,
    availabilityStatus: 'unsupported',
    unavailableReason: 'Meta does not push real-time webhooks for organic Instagram media publishing.',
    source: 'instagram',
    requiredPermissions: ['workflows:read'],
    examplePayload: {},
  }),

  // === OMNICHANNEL: TIKTOK ===
  makeEvent({
    eventId: 'tiktok.video_published',
    category: 'TikTok',
    platform: 'tiktok',
    accountPlatform: 'tiktok',
    displayName: 'TikTok: Video Published Webhook',
    description: 'Fires when a verified TikTok webhook confirms a video/post publish completion.',
    payloadFields: [
      { path: 'videoId', label: 'Publish / Video ID', type: 'string', group: 'integration' },
      { path: 'rawField', label: 'TikTok Event Name', type: 'string', group: 'webhook' },
      { path: 'accountId', label: 'TikTok Account ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['tiktok'],
    available: true,
    availabilityStatus: 'implemented',
    requiredScopes: ['video.publish'],
    source: 'tiktok',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'tiktok', rawField: 'post.publish.complete' },
  }),
  makeEvent({
    eventId: 'tiktok.dm_received',
    category: 'TikTok',
    platform: 'tiktok',
    accountPlatform: 'tiktok',
    displayName: 'TikTok: New Direct Message',
    description: 'Blocked until TikTok Business Messaging API approval and webhook access are granted.',
    payloadFields: [
      { path: 'messageText', label: 'Message Text', type: 'string', group: 'message' },
      { path: 'senderExternalId', label: 'Sender Open ID', type: 'string', group: 'sender' },
    ],
    supportedChannels: ['tiktok'],
    available: false,
    availabilityStatus: 'requires_approval',
    requiresApproval: true,
    approvalNote: 'Requires approved TikTok Business Messaging API access.',
    unavailableReason: 'TikTok Business Messaging API is not approved for this app yet.',
    source: 'tiktok',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'tiktok', messageText: 'Hi!' },
  }),
  makeEvent({
    eventId: 'tiktok.comment_created',
    category: 'TikTok',
    platform: 'tiktok',
    accountPlatform: 'tiktok',
    displayName: 'TikTok: New Comment',
    description: 'Requires TikTok Business Comment API/webhook approval.',
    payloadFields: [
      { path: 'messageText', label: 'Comment Text', type: 'string', group: 'message' },
      { path: 'commentId', label: 'Comment ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['tiktok'],
    available: false,
    availabilityStatus: 'requires_approval',
    requiresApproval: true,
    approvalNote: 'Requires approved TikTok Business Comment webhook access.',
    unavailableReason: 'TikTok Login Kit / Display API do not emit comment webhooks.',
    source: 'tiktok',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'tiktok', messageText: 'Where to buy?' },
  }),
  makeEvent({
    eventId: 'tiktok.comment_keyword_matched',
    category: 'TikTok',
    platform: 'tiktok',
    accountPlatform: 'tiktok',
    displayName: 'TikTok: Comment Keyword Match',
    description: 'Requires TikTok Business Comment API/webhook approval.',
    payloadFields: [
      { path: 'messageText', label: 'Comment Text', type: 'string', group: 'message' },
    ],
    supportedChannels: ['tiktok'],
    available: false,
    availabilityStatus: 'requires_approval',
    requiresApproval: true,
    approvalNote: 'Requires approved TikTok Business Comment webhook access.',
    unavailableReason: 'TikTok comment webhooks require separate TikTok approval.',
    source: 'tiktok',
    requiredPermissions: ['workflows:read'],
    examplePayload: { platform: 'tiktok', messageText: 'LINK' },
  }),
  makeEvent({
    eventId: 'tiktok.new_follower',
    category: 'TikTok',
    platform: 'tiktok',
    accountPlatform: 'tiktok',
    displayName: 'TikTok: New Follower',
    description: 'Not exposed by TikTok Login Kit / Display API webhooks.',
    payloadFields: [],
    supportedChannels: ['tiktok'],
    available: false,
    availabilityStatus: 'requires_approval',
    requiresApproval: true,
    unavailableReason: 'TikTok does not deliver real-time follower webhooks to standard Display API apps.',
    source: 'tiktok',
    requiredPermissions: ['workflows:read'],
    examplePayload: {},
  }),
  makeEvent({
    eventId: 'tiktok.video_performance_event',
    category: 'TikTok',
    platform: 'tiktok',
    accountPlatform: 'tiktok',
    displayName: 'TikTok: Video Performance Event (Unsupported)',
    description: 'TikTok Display API v2 exposes video metrics via polling only (use the TikTok: Retrieve Video Analytics action on a schedule).',
    payloadFields: [],
    supportedChannels: ['tiktok'],
    available: false,
    availabilityStatus: 'unsupported',
    unavailableReason: 'Unsupported as a real-time webhook. Use a Scheduled Interval trigger + TikTok: Retrieve Video Analytics action.',
    source: 'tiktok',
    requiredPermissions: ['workflows:read'],
    examplePayload: {},
  }),

  // === OMNICHANNEL: ADDITIONAL CRM EVENTS ===
  makeEvent({
    eventId: 'conversation.human_handover',
    category: 'CRM',
    platform: 'crm',
    displayName: 'CRM: Human Handover Triggered',
    description: 'Fires when the AI Agent escalates a conversation to a human agent.',
    payloadFields: [
      { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'standard' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'reason', label: 'Escalation Reason', type: 'string', group: 'ai' },
      { path: 'platform', label: 'Platform', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm', 'whatsapp', 'facebook_messenger', 'instagram'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'ai',
    requiredPermissions: ['workflows:read'],
    examplePayload: { conversationId: 'cv_1', reason: 'Customer requested human agent' },
  }),
  makeEvent({
    eventId: 'ai.conversation_completed',
    category: 'CRM',
    platform: 'crm',
    displayName: 'CRM: AI Conversation Reply Completed',
    description: 'Fires after the AI Agent finishes generating and dispatching a response.',
    payloadFields: [
      { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'standard' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'platform', label: 'Platform', type: 'string', group: 'standard' },
      { path: 'status', label: 'AI Status', type: 'string', group: 'ai' },
    ],
    supportedChannels: ['crm', 'whatsapp', 'facebook_messenger', 'instagram'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'ai',
    requiredPermissions: ['workflows:read'],
    examplePayload: { conversationId: 'cv_1', status: 'completed', platform: 'whatsapp' },
  }),
  makeEvent({
    eventId: 'task.completed',
    category: 'CRM',
    platform: 'crm',
    displayName: 'CRM: Task Completed',
    description: 'Fires when a CRM follow-up task is marked completed.',
    payloadFields: [
      { path: 'taskId', label: 'Task ID', type: 'string', group: 'standard' },
      { path: 'title', label: 'Task Title', type: 'string', group: 'standard' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { taskId: 'task_1', title: 'Call lead back' },
  }),
  makeEvent({
    eventId: 'form.submitted',
    category: 'CRM',
    platform: 'crm',
    displayName: 'CRM: Form Submitted',
    description: 'Fires when a form submission event is delivered via authenticated webhook or publishEvent().',
    payloadFields: [
      { path: 'formId', label: 'Form ID', type: 'string', group: 'standard' },
      { path: 'contactEmail', label: 'Email', type: 'string', group: 'contact' },
      { path: 'contactPhone', label: 'Phone', type: 'string', group: 'contact' },
      { path: 'data', label: 'Submission Fields', type: 'object', group: 'custom' },
    ],
    supportedChannels: ['crm', 'webhook'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'webhook',
    requiredPermissions: ['workflows:read'],
    examplePayload: { formId: 'lead_form', contactEmail: 'lead@example.com' },
  }),
  makeEvent({
    eventId: 'social.post_scheduled',
    category: 'CRM',
    platform: 'crm',
    displayName: 'Social: Post Scheduled',
    description: 'Fires when a social media post is scheduled in the Content Calendar.',
    payloadFields: [
      { path: 'contentId', label: 'Content ID', type: 'string', group: 'standard' },
      { path: 'scheduledFor', label: 'Scheduled For (ISO)', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm', 'facebook', 'instagram', 'tiktok', 'youtube'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contentId: 'scnt_1', scheduledFor: '2026-12-30T15:00:00Z' },
  }),
  makeEvent({
    eventId: 'social.post_failed',
    category: 'CRM',
    platform: 'crm',
    displayName: 'Social: Post Failed',
    description: 'Fires when publishing a scheduled or manual social post fails.',
    payloadFields: [
      { path: 'contentId', label: 'Content ID', type: 'string', group: 'standard' },
      { path: 'error', label: 'Error Message', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm', 'facebook', 'instagram', 'tiktok', 'youtube'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contentId: 'scnt_1', error: 'Token expired' },
  }),
  makeEvent({
    eventId: 'youtube.channel_connected',
    category: 'CRM',
    platform: 'crm',
    displayName: 'YouTube: Channel Connected',
    description: 'Fires when a YouTube channel is connected via Google OAuth.',
    payloadFields: [
      { path: 'accountId', label: 'Account ID', type: 'string', group: 'standard' },
      { path: 'channelId', label: 'YouTube Channel ID', type: 'string', group: 'standard' },
      { path: 'channelTitle', label: 'Channel Title', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm', 'youtube'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { accountId: 'soc_yt_1', channelId: 'UC123456', channelTitle: 'MARKA Official' },
  }),
  makeEvent({
    eventId: 'youtube.video_published',
    category: 'CRM',
    platform: 'crm',
    displayName: 'YouTube: Video Uploaded / Scheduled',
    description: 'Fires when a YouTube video upload succeeds or is scheduled via YouTube Data API v3.',
    payloadFields: [
      { path: 'accountId', label: 'Account ID', type: 'string', group: 'standard' },
      { path: 'videoId', label: 'YouTube Video ID', type: 'string', group: 'standard' },
      { path: 'title', label: 'Video Title', type: 'string', group: 'standard' },
      { path: 'privacyStatus', label: 'Privacy Status', type: 'string', group: 'standard' },
      { path: 'permalink', label: 'Watch URL', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm', 'youtube'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { accountId: 'soc_yt_1', videoId: 'dQw4w9WgXcQ', title: 'Product Launch', privacyStatus: 'public' },
  }),
  makeEvent({
    eventId: 'youtube.video_upload_failed',
    category: 'CRM',
    platform: 'crm',
    displayName: 'YouTube: Video Upload Failed',
    description: 'Fires when a YouTube resumable video upload fails.',
    payloadFields: [
      { path: 'accountId', label: 'Account ID', type: 'string', group: 'standard' },
      { path: 'jobId', label: 'Upload Job ID', type: 'string', group: 'standard' },
      { path: 'error', label: 'Error Message', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm', 'youtube'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { accountId: 'soc_yt_1', jobId: 'ytjob_1', error: 'Quota exceeded' },
  }),
  makeEvent({
    eventId: 'youtube.comment_replied',
    category: 'CRM',
    platform: 'crm',
    displayName: 'YouTube: Comment Replied',
    description: 'Fires when a team member replies to a YouTube video comment from MARKA CRM.',
    payloadFields: [
      { path: 'accountId', label: 'Account ID', type: 'string', group: 'standard' },
      { path: 'videoId', label: 'YouTube Video ID', type: 'string', group: 'standard' },
      { path: 'commentId', label: 'Reply Comment ID', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm', 'youtube'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { accountId: 'soc_yt_1', videoId: 'dQw4w9WgXcQ', commentId: 'Ugx123' },
  }),
  makeEvent({
    eventId: 'quote.created',
    category: 'CRM',
    platform: 'crm',
    displayName: 'Sales: Quote Created',
    description: 'Fires when a new sales quote is created.',
    payloadFields: [
      { path: 'quoteId', label: 'Quote ID', type: 'string', group: 'standard' },
      { path: 'quoteNumber', label: 'Quote Number', type: 'string', group: 'standard' },
      { path: 'total', label: 'Total Amount', type: 'number', group: 'standard' },
      { path: 'currency', label: 'Currency', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { quoteId: 'qt_1', quoteNumber: 'QT-0001', total: 250, currency: 'USD' },
  }),
  makeEvent({
    eventId: 'quote.accepted',
    category: 'CRM',
    platform: 'crm',
    displayName: 'Sales: Quote Accepted',
    description: 'Fires when a sales quote is marked accepted.',
    payloadFields: [
      { path: 'quoteId', label: 'Quote ID', type: 'string', group: 'standard' },
      { path: 'quoteNumber', label: 'Quote Number', type: 'string', group: 'standard' },
      { path: 'total', label: 'Total Amount', type: 'number', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { quoteId: 'qt_1', quoteNumber: 'QT-0001', total: 250 },
  }),
  makeEvent({
    eventId: 'invoice.created',
    category: 'CRM',
    platform: 'crm',
    displayName: 'Sales: Invoice Created',
    description: 'Fires when a new invoice is created or converted from a quote.',
    payloadFields: [
      { path: 'invoiceId', label: 'Invoice ID', type: 'string', group: 'standard' },
      { path: 'invoiceNumber', label: 'Invoice Number', type: 'string', group: 'standard' },
      { path: 'total', label: 'Total Amount', type: 'number', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { invoiceId: 'inv_1', invoiceNumber: 'INV-0001', total: 250 },
  }),
  makeEvent({
    eventId: 'invoice.overdue',
    category: 'CRM',
    platform: 'crm',
    displayName: 'Sales: Invoice Overdue',
    description: 'Fires automatically when an unpaid invoice passes its due date.',
    payloadFields: [
      { path: 'invoiceId', label: 'Invoice ID', type: 'string', group: 'standard' },
      { path: 'invoiceNumber', label: 'Invoice Number', type: 'string', group: 'standard' },
      { path: 'amountDue', label: 'Amount Due', type: 'number', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { invoiceId: 'inv_1', invoiceNumber: 'INV-0001', amountDue: 250 },
  }),
  makeEvent({
    eventId: 'payment.received',
    category: 'CRM',
    platform: 'crm',
    displayName: 'Sales: Payment Received',
    description: 'Fires when a payment is verified by webhook or recorded manually.',
    payloadFields: [
      { path: 'paymentId', label: 'Payment ID', type: 'string', group: 'standard' },
      { path: 'invoiceId', label: 'Invoice ID', type: 'string', group: 'standard' },
      { path: 'amount', label: 'Amount', type: 'number', group: 'standard' },
      { path: 'provider', label: 'Provider', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { paymentId: 'pay_1', invoiceId: 'inv_1', amount: 250, provider: 'stripe' },
  }),
  makeEvent({
    eventId: 'payment.failed',
    category: 'CRM',
    platform: 'crm',
    displayName: 'Sales: Payment Failed',
    description: 'Fires when a verified payment provider reports a failed payment.',
    payloadFields: [
      { path: 'invoiceId', label: 'Invoice ID', type: 'string', group: 'standard' },
      { path: 'reason', label: 'Failure Reason', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'webhook',
    requiredPermissions: ['workflows:read'],
    examplePayload: { invoiceId: 'inv_1', reason: 'Card declined' },
  }),
  makeEvent({
    eventId: 'task.assigned',
    category: 'CRM',
    platform: 'crm',
    displayName: 'Team: Task Assigned',
    description: 'Fires when a task is assigned or reassigned to a team member.',
    payloadFields: [
      { path: 'taskId', label: 'Task ID', type: 'string', group: 'standard' },
      { path: 'title', label: 'Task Title', type: 'string', group: 'standard' },
      { path: 'assignedUserId', label: 'Assignee User ID', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { taskId: 'tsk_1', title: 'Follow up with lead', assignedUserId: 'usr_1' },
  }),
  makeEvent({
    eventId: 'task.overdue',
    category: 'CRM',
    platform: 'crm',
    displayName: 'Team: Task Overdue',
    description: 'Fires automatically when an open task passes its due date.',
    payloadFields: [
      { path: 'taskId', label: 'Task ID', type: 'string', group: 'standard' },
      { path: 'title', label: 'Task Title', type: 'string', group: 'standard' },
      { path: 'dueAt', label: 'Due At', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { taskId: 'tsk_1', title: 'Send proposal', dueAt: '2026-12-29T12:00:00Z' },
  }),
  makeEvent({
    eventId: 'task.status_changed',
    category: 'CRM',
    platform: 'crm',
    displayName: 'Team: Task Status Changed',
    description: 'Fires when a task moves between open, in progress, waiting, done, or cancelled.',
    payloadFields: [
      { path: 'taskId', label: 'Task ID', type: 'string', group: 'standard' },
      { path: 'fromStatus', label: 'Previous Status', type: 'string', group: 'standard' },
      { path: 'toStatus', label: 'New Status', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { taskId: 'tsk_1', fromStatus: 'open', toStatus: 'in_progress' },
  }),
  // ==================== AUTOMATION 2.0 UNIVERSAL DOMAIN EVENTS ====================
  // Contacts
  makeEvent({
    eventId: 'contact.deleted',
    category: 'Contacts',
    platform: 'crm',
    displayName: 'Contact Deleted',
    description: 'Fires when a contact record is removed from the workspace.',
    payloadFields: CONTACT_FIELDS,
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { contactId: 'ct_109', contactName: 'Omar Khaled' },
  }),
  makeEvent({
    eventId: 'contact.assigned',
    category: 'Contacts',
    platform: 'crm',
    displayName: 'Contact Assigned',
    description: 'Fires when a contact owner is assigned or changed.',
    payloadFields: [
      ...CONTACT_FIELDS,
      { path: 'previousAssignedUserId', label: 'Previous Owner ID', type: 'string', group: 'contact' },
      { path: 'assignedUserId', label: 'New Owner ID', type: 'string', group: 'contact' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { contactId: 'ct_109', assignedUserId: 'u_sales_2', previousAssignedUserId: 'u_sales_1' },
  }),
  // Tags
  makeEvent({
    eventId: 'tag.added',
    category: 'Tags',
    platform: 'crm',
    displayName: 'Tag Added to Contact',
    description: 'Fires whenever any tag is genuinely added to a contact (deduplicated).',
    payloadFields: [
      ...CONTACT_FIELDS,
      { path: 'tag', label: 'Added Tag', type: 'string', group: 'contact', example: 'VIP' },
      { path: 'previousTags', label: 'Previous Tags', type: 'array', group: 'contact' },
      { path: 'tags', label: 'Current Tags', type: 'array', group: 'contact' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { contactId: 'ct_109', tag: 'VIP', addedTag: 'VIP', tags: ['Lead', 'VIP'] },
  }),
  makeEvent({
    eventId: 'tag.removed',
    category: 'Tags',
    platform: 'crm',
    displayName: 'Tag Removed from Contact',
    description: 'Fires whenever any tag is genuinely removed from a contact.',
    payloadFields: [
      ...CONTACT_FIELDS,
      { path: 'tag', label: 'Removed Tag', type: 'string', group: 'contact', example: 'Cold' },
      { path: 'removedTag', label: 'Removed Tag Name', type: 'string', group: 'contact', example: 'Cold' },
      { path: 'previousTags', label: 'Previous Tags', type: 'array', group: 'contact' },
      { path: 'tags', label: 'Current Tags', type: 'array', group: 'contact' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { contactId: 'ct_109', tag: 'Cold', removedTag: 'Cold', tags: ['Lead'] },
  }),
  makeEvent({
    eventId: 'tag.changed',
    category: 'Tags',
    platform: 'crm',
    displayName: 'Any Tag Changed on Contact',
    description: 'Fires when a contact tag set changes (addition, removal, or replacement).',
    payloadFields: [
      ...CONTACT_FIELDS,
      { path: 'addedTags', label: 'Added Tags', type: 'array', group: 'contact' },
      { path: 'removedTags', label: 'Removed Tags', type: 'array', group: 'contact' },
      { path: 'previousTags', label: 'Previous Tags', type: 'array', group: 'contact' },
      { path: 'tags', label: 'Current Tags', type: 'array', group: 'contact' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { contactId: 'ct_109', addedTags: ['VIP'], removedTags: ['Cold'], tags: ['Lead', 'VIP'] },
  }),
  makeEvent({
    eventId: 'tag.specific_added',
    category: 'Tags',
    platform: 'crm',
    displayName: 'Specific Tag Added',
    description: 'Fires when the configured specific tag is added to a contact.',
    payloadFields: [
      ...CONTACT_FIELDS,
      { path: 'tag', label: 'Tag Name', type: 'string', group: 'contact', example: 'Hot Lead' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { contactId: 'ct_109', tag: 'Hot Lead', tags: ['Hot Lead'] },
  }),
  makeEvent({
    eventId: 'tag.specific_removed',
    category: 'Tags',
    platform: 'crm',
    displayName: 'Specific Tag Removed',
    description: 'Fires when the configured specific tag is removed from a contact.',
    payloadFields: [
      ...CONTACT_FIELDS,
      { path: 'tag', label: 'Tag Name', type: 'string', group: 'contact', example: 'Hot Lead' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { contactId: 'ct_109', tag: 'Hot Lead', tags: [] },
  }),
  makeEvent({
    eventId: 'tag.created',
    category: 'Tags',
    platform: 'crm',
    displayName: 'Workspace Tag Created',
    description: 'Fires when a new workspace tag is created.',
    payloadFields: [
      { path: 'tagId', label: 'Tag ID', type: 'string', group: 'standard' },
      { path: 'tagName', label: 'Tag Name', type: 'string', group: 'standard' },
      { path: 'color', label: 'Color', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { tagId: 'tag_1', tagName: 'Enterprise', color: '#2563eb' },
  }),
  makeEvent({
    eventId: 'tag.deleted',
    category: 'Tags',
    platform: 'crm',
    displayName: 'Workspace Tag Deleted',
    description: 'Fires when a workspace tag is deleted.',
    payloadFields: [
      { path: 'tagId', label: 'Tag ID', type: 'string', group: 'standard' },
      { path: 'tagName', label: 'Tag Name', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { tagId: 'tag_1', tagName: 'Enterprise' },
  }),
  // Custom fields
  makeEvent({
    eventId: 'custom_field.changed',
    category: 'Contacts',
    platform: 'crm',
    displayName: 'Custom Field Changed',
    description: 'Fires when a contact custom field changes value.',
    payloadFields: [
      ...CONTACT_FIELDS,
      { path: 'fieldKey', label: 'Field Key', type: 'string', group: 'custom' },
      { path: 'previousValue', label: 'Previous Value', type: 'string', group: 'custom' },
      { path: 'newValue', label: 'New Value', type: 'string', group: 'custom' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { contactId: 'ct_109', fieldKey: 'budget', previousValue: '1000', newValue: '5000' },
  }),
  makeEvent({
    eventId: 'custom_field.populated',
    category: 'Contacts',
    platform: 'crm',
    displayName: 'Custom Field Populated',
    description: 'Fires when a previously empty custom field receives a value.',
    payloadFields: [
      ...CONTACT_FIELDS,
      { path: 'fieldKey', label: 'Field Key', type: 'string', group: 'custom' },
      { path: 'newValue', label: 'New Value', type: 'string', group: 'custom' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { contactId: 'ct_109', fieldKey: 'city', newValue: 'Cairo' },
  }),
  makeEvent({
    eventId: 'custom_field.cleared',
    category: 'Contacts',
    platform: 'crm',
    displayName: 'Custom Field Cleared',
    description: 'Fires when a populated custom field is cleared.',
    payloadFields: [
      ...CONTACT_FIELDS,
      { path: 'fieldKey', label: 'Field Key', type: 'string', group: 'custom' },
      { path: 'previousValue', label: 'Previous Value', type: 'string', group: 'custom' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['contacts:read'],
    examplePayload: { contactId: 'ct_109', fieldKey: 'city', previousValue: 'Cairo' },
  }),
  // Conversations
  makeEvent({
    eventId: 'conversation.message_received',
    category: 'Conversations',
    platform: 'crm',
    displayName: 'Conversation Message Received',
    description: 'Unified trigger fired when a conversation receives an incoming customer message.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: ['crm', 'whatsapp_private', 'whatsapp_group', 'facebook_messenger', 'instagram', 'tiktok'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['conversations:private_read'],
    examplePayload: { conversationId: 'conv_501', messageText: 'Hi', direction: 'incoming' },
  }),
  makeEvent({
    eventId: 'conversation.message_sent',
    category: 'Conversations',
    platform: 'crm',
    displayName: 'Conversation Message Sent',
    description: 'Unified trigger fired when an outgoing message is sent in a conversation.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: ['crm', 'whatsapp_private', 'whatsapp_group', 'facebook_messenger', 'instagram', 'tiktok'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['conversations:private_read'],
    examplePayload: { conversationId: 'conv_501', messageText: 'Hello!', direction: 'outgoing' },
  }),
  makeEvent({
    eventId: 'conversation.replied',
    category: 'Conversations',
    platform: 'crm',
    displayName: 'Conversation Replied',
    description: 'Fires when a customer or agent replies to an active conversation thread.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: ['crm', 'whatsapp_private', 'whatsapp_group', 'facebook_messenger', 'instagram'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['conversations:private_read'],
    examplePayload: { conversationId: 'conv_501', messageText: 'Thanks, confirmed', senderType: 'customer' },
  }),
  // WhatsApp
  makeEvent({
    eventId: 'whatsapp.outgoing_message',
    category: 'WhatsApp',
    platform: 'whatsapp_private',
    accountPlatform: 'whatsapp',
    displayName: 'WhatsApp Outgoing Message',
    description: 'Fires when a WhatsApp outgoing message is dispatched.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: ['whatsapp_private', 'whatsapp_group'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'whatsapp',
    requiredPermissions: ['conversations:private_read'],
    examplePayload: { channel: 'whatsapp_private', direction: 'outgoing', messageText: 'Order confirmed' },
  }),
  makeEvent({
    eventId: 'whatsapp.group_message',
    category: 'WhatsApp Groups',
    platform: 'whatsapp_group',
    accountPlatform: 'whatsapp',
    displayName: 'WhatsApp Group Message',
    description: 'Fires when a message arrives in a connected WhatsApp group.',
    payloadFields: MESSAGE_CONTEXT_FIELDS,
    supportedChannels: ['whatsapp_group'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'whatsapp',
    requiredPermissions: ['conversations:group_read'],
    examplePayload: { channel: 'whatsapp_group', groupId: '12036304@g.us', messageText: 'Update please' },
  }),
  makeEvent({
    eventId: 'whatsapp.connection_state_changed',
    category: 'WhatsApp',
    platform: 'whatsapp_private',
    accountPlatform: 'whatsapp',
    displayName: 'WhatsApp Connection State Changed',
    description: 'Fires whenever a WhatsApp session changes state (connected, disconnected, qr_pending).',
    payloadFields: [
      { path: 'sessionId', label: 'Session ID', type: 'string', group: 'integration' },
      { path: 'previousState', label: 'Previous State', type: 'string', group: 'integration' },
      { path: 'state', label: 'Current State', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['whatsapp'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'whatsapp',
    requiredPermissions: ['workflows:read'],
    examplePayload: { sessionId: 'wa_main', previousState: 'connected', state: 'disconnected' },
  }),
  // Sales
  makeEvent({
    eventId: 'sales.lead_created',
    category: 'Sales & Opportunities',
    platform: 'crm',
    displayName: 'Sales: Lead Created',
    description: 'Fires when a new sales lead is captured in CRM.',
    payloadFields: CONTACT_FIELDS,
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['opportunities:read'],
    examplePayload: { contactId: 'ct_200', contactName: 'Nadia Ali', source: 'Instagram DM' },
  }),
  makeEvent({
    eventId: 'sales.deal_created',
    category: 'Sales & Opportunities',
    platform: 'crm',
    displayName: 'Sales: Deal Created',
    description: 'Fires when a new deal/opportunity enters a pipeline.',
    payloadFields: OPPORTUNITY_FIELDS,
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['opportunities:read'],
    examplePayload: { opportunityId: 'opp_90', title: 'Retainer Package', value: 12000 },
  }),
  makeEvent({
    eventId: 'sales.stage_changed',
    category: 'Sales & Opportunities',
    platform: 'crm',
    displayName: 'Sales: Deal Stage Changed',
    description: 'Fires when a deal moves to another pipeline stage.',
    payloadFields: OPPORTUNITY_FIELDS,
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['opportunities:read'],
    examplePayload: { opportunityId: 'opp_90', fromStage: 'Qualified', toStage: 'Proposal' },
  }),
  makeEvent({
    eventId: 'sales.owner_changed',
    category: 'Sales & Opportunities',
    platform: 'crm',
    displayName: 'Sales: Deal Owner Changed',
    description: 'Fires when deal ownership is reassigned.',
    payloadFields: [
      ...OPPORTUNITY_FIELDS,
      { path: 'previousOwnerId', label: 'Previous Owner ID', type: 'string', group: 'standard' },
      { path: 'ownerId', label: 'New Owner ID', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['opportunities:read'],
    examplePayload: { opportunityId: 'opp_90', previousOwnerId: 'u_1', ownerId: 'u_2' },
  }),
  // Quotes / Invoices / Payments
  makeEvent({
    eventId: 'quote.sent',
    category: 'Orders & Payments',
    platform: 'crm',
    displayName: 'Quote Sent',
    description: 'Fires when a quote is sent to a customer.',
    payloadFields: [
      { path: 'quoteId', label: 'Quote ID', type: 'string', group: 'standard' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'amount', label: 'Amount', type: 'number', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { quoteId: 'qt_1', contactId: 'ct_109', amount: 4500 },
  }),
  makeEvent({
    eventId: 'quote.rejected',
    category: 'Orders & Payments',
    platform: 'crm',
    displayName: 'Quote Rejected',
    description: 'Fires when a customer rejects a quote.',
    payloadFields: [
      { path: 'quoteId', label: 'Quote ID', type: 'string', group: 'standard' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'reason', label: 'Rejection Reason', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { quoteId: 'qt_1', contactId: 'ct_109', reason: 'budget' },
  }),
  makeEvent({
    eventId: 'invoice.sent',
    category: 'Orders & Payments',
    platform: 'crm',
    displayName: 'Invoice Sent',
    description: 'Fires when an invoice is issued and sent.',
    payloadFields: [
      { path: 'invoiceId', label: 'Invoice ID', type: 'string', group: 'standard' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'amount', label: 'Amount', type: 'number', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { invoiceId: 'inv_1', contactId: 'ct_109', amount: 2500 },
  }),
  makeEvent({
    eventId: 'invoice.paid',
    category: 'Orders & Payments',
    platform: 'crm',
    displayName: 'Invoice Paid',
    description: 'Fires when an invoice is paid in full.',
    payloadFields: [
      { path: 'invoiceId', label: 'Invoice ID', type: 'string', group: 'standard' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'amount', label: 'Amount', type: 'number', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { invoiceId: 'inv_1', contactId: 'ct_109', amount: 2500 },
  }),
  makeEvent({
    eventId: 'payment.refunded',
    category: 'Orders & Payments',
    platform: 'crm',
    displayName: 'Payment Refunded',
    description: 'Fires when a payment is refunded.',
    payloadFields: [
      { path: 'paymentId', label: 'Payment ID', type: 'string', group: 'standard' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'amount', label: 'Refund Amount', type: 'number', group: 'standard' },
      { path: 'currency', label: 'Currency', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { paymentId: 'pay_1', amount: 500, currency: 'EGP' },
  }),
  // Team Tasks
  makeEvent({
    eventId: 'task.updated',
    category: 'Tasks',
    platform: 'crm',
    displayName: 'Task Updated',
    description: 'Fires when a task title, due date, priority, or assignee changes.',
    payloadFields: [
      { path: 'taskId', label: 'Task ID', type: 'string', group: 'standard' },
      { path: 'title', label: 'Title', type: 'string', group: 'standard' },
      { path: 'status', label: 'Status', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'crm',
    requiredPermissions: ['workflows:read'],
    examplePayload: { taskId: 'tsk_1', title: 'Follow up quote', status: 'in_progress' },
  }),
  // Social
  makeEvent({
    eventId: 'social.post_drafted',
    category: 'Meta',
    platform: 'crm',
    displayName: 'Social: Post Drafted',
    description: 'Fires when a new social media post draft is created in Content Studio.',
    payloadFields: [
      { path: 'contentId', label: 'Content Item ID', type: 'string', group: 'standard' },
      { path: 'title', label: 'Title', type: 'string', group: 'standard' },
      { path: 'platform', label: 'Platform', type: 'string', group: 'standard' },
      { path: 'driveFileId', label: 'Google Drive File ID', type: 'string', group: 'media' },
    ],
    supportedChannels: ['crm', 'facebook', 'instagram', 'tiktok'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'social',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contentId: 'cnt_1', platform: 'instagram', title: 'New Reel', driveFileId: '1AbC...' },
  }),
  makeEvent({
    eventId: 'social.post_published',
    category: 'Meta',
    platform: 'crm',
    displayName: 'Social: Post Published',
    description: 'Fires when a social post is published to a connected platform.',
    payloadFields: [
      { path: 'contentId', label: 'Content Item ID', type: 'string', group: 'standard' },
      { path: 'platform', label: 'Platform', type: 'string', group: 'standard' },
      { path: 'externalPostId', label: 'External Post ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['crm', 'facebook', 'instagram', 'tiktok', 'youtube'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'social',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contentId: 'cnt_1', platform: 'instagram', externalPostId: 'ig_991' },
  }),
  makeEvent({
    eventId: 'social.account_connected',
    category: 'Integrations',
    platform: 'crm',
    displayName: 'Social Account Connected',
    description: 'Fires when a social media account is connected to the workspace.',
    payloadFields: [
      { path: 'accountId', label: 'Account ID', type: 'string', group: 'integration' },
      { path: 'platform', label: 'Platform', type: 'string', group: 'integration' },
      { path: 'accountName', label: 'Account Name', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['crm', 'facebook', 'instagram', 'tiktok', 'youtube'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'integrations',
    requiredPermissions: ['workflows:read'],
    examplePayload: { accountId: 'acc_1', platform: 'instagram', accountName: '@marka.studio' },
  }),
  makeEvent({
    eventId: 'social.account_disconnected',
    category: 'Integrations',
    platform: 'crm',
    displayName: 'Social Account Disconnected',
    description: 'Fires when a social media account disconnects or loses authorization.',
    payloadFields: [
      { path: 'accountId', label: 'Account ID', type: 'string', group: 'integration' },
      { path: 'platform', label: 'Platform', type: 'string', group: 'integration' },
      { path: 'reason', label: 'Reason', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['crm', 'facebook', 'instagram', 'tiktok', 'youtube'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'integrations',
    requiredPermissions: ['workflows:read'],
    examplePayload: { accountId: 'acc_1', platform: 'instagram', reason: 'token_expired' },
  }),
  // Storage (reference metadata only — binaries live in Google Drive)
  makeEvent({
    eventId: 'storage.file_uploaded',
    category: 'Storage',
    platform: 'crm',
    displayName: 'Storage: File Uploaded',
    description: 'Fires when a content file is uploaded to workspace Google Drive storage.',
    payloadFields: [
      { path: 'fileId', label: 'File ID', type: 'string', group: 'media' },
      { path: 'driveFileId', label: 'Google Drive File ID', type: 'string', group: 'media' },
      { path: 'fileName', label: 'File Name', type: 'string', group: 'media' },
      { path: 'mimeType', label: 'MIME Type', type: 'string', group: 'media' },
      { path: 'folderId', label: 'Folder ID', type: 'string', group: 'media' },
    ],
    supportedChannels: ['google', 'crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'storage',
    requiredPermissions: ['workflows:read'],
    examplePayload: { fileId: 'f_1', driveFileId: '1DriveId', fileName: 'promo.mp4', mimeType: 'video/mp4' },
  }),
  makeEvent({
    eventId: 'storage.file_created',
    category: 'Storage',
    platform: 'crm',
    displayName: 'Storage: File Created',
    description: 'Fires when a new file entry is registered in Storage.',
    payloadFields: [
      { path: 'fileId', label: 'File ID', type: 'string', group: 'media' },
      { path: 'driveFileId', label: 'Google Drive File ID', type: 'string', group: 'media' },
      { path: 'fileName', label: 'File Name', type: 'string', group: 'media' },
      { path: 'mimeType', label: 'MIME Type', type: 'string', group: 'media' },
    ],
    supportedChannels: ['google', 'crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'storage',
    requiredPermissions: ['workflows:read'],
    examplePayload: { fileId: 'f_2', driveFileId: '1DriveId2', fileName: 'banner.png', mimeType: 'image/png' },
  }),
  makeEvent({
    eventId: 'storage.file_moved',
    category: 'Storage',
    platform: 'crm',
    displayName: 'Storage: File Moved',
    description: 'Fires when a file is moved between folders.',
    payloadFields: [
      { path: 'fileId', label: 'File ID', type: 'string', group: 'media' },
      { path: 'driveFileId', label: 'Google Drive File ID', type: 'string', group: 'media' },
      { path: 'fromFolderId', label: 'Previous Folder ID', type: 'string', group: 'media' },
      { path: 'toFolderId', label: 'New Folder ID', type: 'string', group: 'media' },
    ],
    supportedChannels: ['google', 'crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'storage',
    requiredPermissions: ['workflows:read'],
    examplePayload: { fileId: 'f_2', driveFileId: '1DriveId2', fromFolderId: 'fld_1', toFolderId: 'fld_2' },
  }),
  makeEvent({
    eventId: 'storage.file_renamed',
    category: 'Storage',
    platform: 'crm',
    displayName: 'Storage: File Renamed',
    description: 'Fires when a file is renamed.',
    payloadFields: [
      { path: 'fileId', label: 'File ID', type: 'string', group: 'media' },
      { path: 'previousName', label: 'Previous Name', type: 'string', group: 'media' },
      { path: 'fileName', label: 'New Name', type: 'string', group: 'media' },
    ],
    supportedChannels: ['google', 'crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'storage',
    requiredPermissions: ['workflows:read'],
    examplePayload: { fileId: 'f_2', previousName: 'draft.png', fileName: 'final.png' },
  }),
  makeEvent({
    eventId: 'storage.file_deleted',
    category: 'Storage',
    platform: 'crm',
    displayName: 'Storage: File Deleted',
    description: 'Fires when a file record is deleted/trashed from Storage.',
    payloadFields: [
      { path: 'fileId', label: 'File ID', type: 'string', group: 'media' },
      { path: 'driveFileId', label: 'Google Drive File ID', type: 'string', group: 'media' },
      { path: 'fileName', label: 'File Name', type: 'string', group: 'media' },
    ],
    supportedChannels: ['google', 'crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'storage',
    requiredPermissions: ['workflows:read'],
    examplePayload: { fileId: 'f_2', driveFileId: '1DriveId2', fileName: 'old.png' },
  }),
  // Google Drive (Change API reference-only payloads)
  makeEvent({
    eventId: 'drive.file_created',
    category: 'Google Drive',
    platform: 'external',
    displayName: 'Google Drive: File Created',
    description: 'Fires when a new file appears in a connected Google Drive watched folder (reference-only ID).',
    payloadFields: [
      { path: 'driveFileId', label: 'Drive File ID', type: 'string', group: 'media' },
      { path: 'fileName', label: 'File Name', type: 'string', group: 'media' },
      { path: 'mimeType', label: 'MIME Type', type: 'string', group: 'media' },
      { path: 'folderId', label: 'Parent Folder ID', type: 'string', group: 'media' },
      { path: 'parents', label: 'Parent Folder IDs', type: 'array', group: 'media' },
      { path: 'sizeBytes', label: 'File Size (bytes)', type: 'number', group: 'media' },
      { path: 'webViewLink', label: 'Drive Web View Link', type: 'string', group: 'media' },
      { path: 'modifiedTime', label: 'Modified Time', type: 'datetime', group: 'media' },
    ],
    supportedChannels: ['google'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'google_drive',
    requiredPermissions: ['workflows:read'],
    examplePayload: {
      driveFileId: '1AbCdEfGhIjK',
      fileName: 'reel_ready.mp4',
      mimeType: 'video/mp4',
      folderId: '1FolderId',
      parents: ['1FolderId'],
      sizeBytes: 4250000,
    },
  }),
  makeEvent({
    eventId: 'drive.file_changed',
    category: 'Google Drive',
    platform: 'external',
    displayName: 'Google Drive: File Changed',
    description: 'Fires when a file in Google Drive is modified or updated (via Changes API).',
    payloadFields: [
      { path: 'driveFileId', label: 'Drive File ID', type: 'string', group: 'media' },
      { path: 'fileName', label: 'File Name', type: 'string', group: 'media' },
      { path: 'mimeType', label: 'MIME Type', type: 'string', group: 'media' },
      { path: 'folderId', label: 'Parent Folder ID', type: 'string', group: 'media' },
      { path: 'modifiedTime', label: 'Modified Time', type: 'datetime', group: 'media' },
    ],
    supportedChannels: ['google'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'google_drive',
    requiredPermissions: ['workflows:read'],
    examplePayload: { driveFileId: '1AbCdEfGhIjK', fileName: 'reel_v2.mp4', mimeType: 'video/mp4' },
  }),
  makeEvent({
    eventId: 'drive.file_moved',
    category: 'Google Drive',
    platform: 'external',
    displayName: 'Google Drive: File Moved',
    description: 'Fires when a Google Drive file changes parent folders.',
    payloadFields: [
      { path: 'driveFileId', label: 'Drive File ID', type: 'string', group: 'media' },
      { path: 'fileName', label: 'File Name', type: 'string', group: 'media' },
      { path: 'fromFolderId', label: 'Previous Folder ID', type: 'string', group: 'media' },
      { path: 'folderId', label: 'New Folder ID', type: 'string', group: 'media' },
    ],
    supportedChannels: ['google'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'google_drive',
    requiredPermissions: ['workflows:read'],
    examplePayload: { driveFileId: '1AbCdEfGhIjK', fromFolderId: 'fld_in', folderId: 'fld_ready' },
  }),
  makeEvent({
    eventId: 'drive.file_trashed',
    category: 'Google Drive',
    platform: 'external',
    displayName: 'Google Drive: File Trashed / Removed',
    description: 'Fires when a Google Drive file is trashed or removed.',
    payloadFields: [
      { path: 'driveFileId', label: 'Drive File ID', type: 'string', group: 'media' },
      { path: 'fileName', label: 'File Name', type: 'string', group: 'media' },
    ],
    supportedChannels: ['google'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'google_drive',
    requiredPermissions: ['workflows:read'],
    examplePayload: { driveFileId: '1AbCdEfGhIjK', fileName: 'old_reel.mp4' },
  }),
  makeEvent({
    eventId: 'drive.folder_changed',
    category: 'Google Drive',
    platform: 'external',
    displayName: 'Google Drive: Folder Changed',
    description: 'Fires when a watched Google Drive folder receives changes or is renamed/moved.',
    payloadFields: [
      { path: 'folderId', label: 'Folder ID', type: 'string', group: 'media' },
      { path: 'folderName', label: 'Folder Name', type: 'string', group: 'media' },
      { path: 'changeCount', label: 'Changed Files Count', type: 'number', group: 'media' },
    ],
    supportedChannels: ['google'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'google_drive',
    requiredPermissions: ['workflows:read'],
    examplePayload: { folderId: '1FolderId', folderName: 'Ready To Post', changeCount: 3 },
  }),
  // AI Events
  makeEvent({
    eventId: 'ai.classification_completed',
    category: 'AI',
    platform: 'ai',
    displayName: 'AI: Classification Completed',
    description: 'Fires when the AI agent classifies a message, lead, or conversation.',
    payloadFields: [
      { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'ai' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'classification', label: 'Classification', type: 'string', group: 'ai' },
      { path: 'confidence', label: 'Confidence', type: 'number', group: 'ai' },
    ],
    supportedChannels: ['crm', 'whatsapp_private', 'facebook_messenger', 'instagram'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'ai',
    requiredPermissions: ['workflows:read'],
    examplePayload: { conversationId: 'conv_501', classification: 'sales_inquiry', confidence: 0.92 },
  }),
  makeEvent({
    eventId: 'ai.intent_detected',
    category: 'AI',
    platform: 'ai',
    displayName: 'AI: Intent Detected',
    description: 'Fires when the AI identifies a specific customer intent.',
    payloadFields: [
      { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'ai' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'aiIntent', label: 'Detected Intent', type: 'string', group: 'ai' },
      { path: 'messageText', label: 'Message Text', type: 'string', group: 'message' },
    ],
    supportedChannels: ['crm', 'whatsapp_private', 'facebook_messenger', 'instagram'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'ai',
    requiredPermissions: ['workflows:read'],
    examplePayload: { conversationId: 'conv_501', aiIntent: 'book_appointment', messageText: 'عايز احجز معاد' },
  }),
  makeEvent({
    eventId: 'ai.handover_requested',
    category: 'AI',
    platform: 'ai',
    displayName: 'AI: Human Handover Requested',
    description: 'Fires when the AI requests human takeover for a conversation.',
    payloadFields: [
      { path: 'conversationId', label: 'Conversation ID', type: 'string', group: 'ai' },
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'reason', label: 'Handover Reason', type: 'string', group: 'ai' },
    ],
    supportedChannels: ['crm', 'whatsapp_private', 'facebook_messenger', 'instagram'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'ai',
    requiredPermissions: ['workflows:read'],
    examplePayload: { conversationId: 'conv_501', reason: 'customer_requested_agent' },
  }),
  makeEvent({
    eventId: 'ai.qualification_completed',
    category: 'AI',
    platform: 'ai',
    displayName: 'AI: Lead Qualification Completed',
    description: 'Fires when AI finishes qualifying a prospect and assigns a score/status.',
    payloadFields: [
      { path: 'contactId', label: 'Contact ID', type: 'string', group: 'contact' },
      { path: 'score', label: 'Qualification Score', type: 'number', group: 'ai' },
      { path: 'qualified', label: 'Is Qualified', type: 'boolean', group: 'ai' },
      { path: 'summary', label: 'Summary', type: 'string', group: 'ai' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'ai',
    requiredPermissions: ['workflows:read'],
    examplePayload: { contactId: 'ct_109', score: 85, qualified: true },
  }),
  // Notifications
  makeEvent({
    eventId: 'notification.important_created',
    category: 'Notifications',
    platform: 'crm',
    displayName: 'Important Notification Created',
    description: 'Fires when a high-priority or urgent workspace notification is emitted.',
    payloadFields: [
      { path: 'notificationId', label: 'Notification ID', type: 'string', group: 'standard' },
      { path: 'title', label: 'Title', type: 'string', group: 'standard' },
      { path: 'priority', label: 'Priority', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'notifications',
    requiredPermissions: ['workflows:read'],
    examplePayload: { notificationId: 'ntf_1', title: 'Urgent escalation', priority: 'high' },
  }),
  // Integrations
  makeEvent({
    eventId: 'integration.connected',
    category: 'Integrations',
    platform: 'external',
    displayName: 'Integration Connected',
    description: 'Fires when an external integration completes connection/authorization.',
    payloadFields: [
      { path: 'provider', label: 'Provider', type: 'string', group: 'integration' },
      { path: 'accountId', label: 'Account ID', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['crm', 'google', 'meta', 'tiktok', 'whatsapp'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'integrations',
    requiredPermissions: ['workflows:read'],
    examplePayload: { provider: 'google_drive', accountId: 'g_1' },
  }),
  makeEvent({
    eventId: 'integration.disconnected',
    category: 'Integrations',
    platform: 'external',
    displayName: 'Integration Disconnected',
    description: 'Fires when an external integration is disconnected.',
    payloadFields: [
      { path: 'provider', label: 'Provider', type: 'string', group: 'integration' },
      { path: 'reason', label: 'Reason', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['crm', 'google', 'meta', 'tiktok', 'whatsapp'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'integrations',
    requiredPermissions: ['workflows:read'],
    examplePayload: { provider: 'google_drive', reason: 'user_revoked' },
  }),
  makeEvent({
    eventId: 'integration.auth_failed',
    category: 'Integrations',
    platform: 'external',
    displayName: 'Integration Authorization Failed',
    description: 'Fires when OAuth token refresh or provider authorization fails.',
    payloadFields: [
      { path: 'provider', label: 'Provider', type: 'string', group: 'integration' },
      { path: 'error', label: 'Error Message', type: 'string', group: 'integration' },
    ],
    supportedChannels: ['crm', 'google', 'meta', 'tiktok', 'whatsapp'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'integrations',
    requiredPermissions: ['workflows:read'],
    examplePayload: { provider: 'google_drive', error: 'invalid_grant' },
  }),
  // System
  makeEvent({
    eventId: 'system.scheduled_event',
    category: 'System',
    platform: 'crm',
    displayName: 'System: Scheduled Event',
    description: 'Fires on a scheduled workflow tick or cron-style interval.',
    payloadFields: [
      { path: 'scheduleKey', label: 'Schedule Key', type: 'string', group: 'standard' },
      { path: 'runAt', label: 'Run At', type: 'datetime', group: 'standard' },
    ],
    supportedChannels: ['scheduler'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'system',
    requiredPermissions: ['workflows:read'],
    examplePayload: { scheduleKey: 'daily_9am', runAt: '2027-01-01T09:00:00Z' },
  }),
  makeEvent({
    eventId: 'system.manual_trigger',
    category: 'System',
    platform: 'crm',
    displayName: 'System: Manual Trigger',
    description: 'Manually invoked by an authorized user or another workflow.',
    payloadFields: [
      { path: 'triggeredBy', label: 'Triggered By', type: 'string', group: 'standard' },
      { path: 'input', label: 'Input Payload', type: 'object', group: 'custom' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'system',
    requiredPermissions: ['workflows:read'],
    examplePayload: { triggeredBy: 'u_admin', input: {} },
  }),
  makeEvent({
    eventId: 'system.workflow_failed',
    category: 'System',
    platform: 'crm',
    displayName: 'System: Workflow Execution Failed',
    description: 'Fires when a durable workflow execution fails and/or enters DLQ.',
    payloadFields: [
      { path: 'failedWorkflowId', label: 'Failed Workflow ID', type: 'string', group: 'standard' },
      { path: 'failedExecutionId', label: 'Failed Execution ID', type: 'string', group: 'standard' },
      { path: 'error', label: 'Error Message', type: 'string', group: 'standard' },
      { path: 'failedNodeId', label: 'Failed Node ID', type: 'string', group: 'standard' },
    ],
    supportedChannels: ['crm'],
    available: true,
    availabilityStatus: 'implemented',
    source: 'system',
    requiredPermissions: ['workflows:read'],
    examplePayload: { failedWorkflowId: 'wf_1', failedExecutionId: 'ex_1', error: 'HTTP 500' },
  }),
];

// ==================== REGISTRY STATE ====================

const globalEvents = new Map<string, RegisteredEventDefinition>();
const tenantCustomEvents = new Map<string, Map<string, RegisteredEventDefinition>>();
const legacyAliasMap = new Map<string, string>();

// Safety & execution tracking (bounded in-memory TTL maps)
const processedEventKeys = new Map<string, number>(); // key -> expiresAtMs
const workflowLastRunByContact = new Map<string, number>(); // `${tenantId}:${wfId}:${contactKey}` -> lastRunMs
const workflowRateBuckets = new Map<string, number[]>(); // `${tenantId}:${wfId}` -> timestamps[]
const multiTriggerCorrelation = new Map<string, { matchedNodeIds: Set<string>; expiresAt: number }>();

const IDEMPOTENCY_TTL_MS = 10 * 60_000;
const MULTI_TRIGGER_TTL_MS = 60 * 60_000;
const MAX_PROCESSED_KEYS = 20_000;

for (const ev of BUILT_IN_EVENTS) {
  globalEvents.set(ev.eventId, ev);
  for (const alias of ev.legacyAliases || []) {
    legacyAliasMap.set(alias.toLowerCase(), ev.eventId);
  }
}

let customSchemasHydrated = false;

export async function hydrateCustomEventSchemas(): Promise<void> {
  if (customSchemasHydrated || !isPostgresConfigured()) return;
  try {
    const saved = await getAppMeta<RegisteredEventDefinition[]>(CUSTOM_EVENTS_META_KEY);
    if (Array.isArray(saved)) {
      for (const def of saved) {
        if (def && def.eventId && def.tenantId) {
          if (!tenantCustomEvents.has(def.tenantId)) {
            tenantCustomEvents.set(def.tenantId, new Map());
          }
          tenantCustomEvents.get(def.tenantId)!.set(def.eventId, def);
        }
      }
    }
    customSchemasHydrated = true;
  } catch (err) {
    console.warn('[EventRegistry] Failed to hydrate custom event schemas:', err);
  }
}

async function persistCustomEventSchemas(): Promise<void> {
  if (!isPostgresConfigured()) return;
  const all: RegisteredEventDefinition[] = [];
  for (const tenantMap of tenantCustomEvents.values()) {
    for (const def of tenantMap.values()) all.push(def);
  }
  await saveAppMeta(CUSTOM_EVENTS_META_KEY, all);
}

export function registerEvent(
  def: Omit<RegisteredEventDefinition, 'supportedOperators' | 'timestamp' | 'schemaVersion'> & {
    supportedOperators?: EventConditionOperator[];
    timestamp?: string;
    schemaVersion?: string;
  }
): RegisteredEventDefinition {
  const cleanId = String(def.eventId || '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,95}$/.test(cleanId)) {
    throw new Error('eventId must be 2–96 chars using letters, numbers, dots, underscores, or hyphens.');
  }

  const fieldsFromSchema =
    Array.isArray(def.payloadFields) && def.payloadFields.length > 0
      ? def.payloadFields
      : inferPayloadSchema(def.examplePayload || {}, 'custom');

  const registered: RegisteredEventDefinition = {
    ...def,
    eventId: cleanId,
    payloadFields: fieldsFromSchema.map((f) => ({
      ...f,
      supportedOperators: f.supportedOperators || getOperatorsForFieldType(f.type),
    })),
    supportedOperators: def.supportedOperators || ALL_OPERATORS,
    schemaVersion: def.schemaVersion || '1.0',
    timestamp: def.timestamp || new Date().toISOString(),
  };

  if (registered.tenantScope === 'tenant' && registered.tenantId) {
    if (!tenantCustomEvents.has(registered.tenantId)) {
      tenantCustomEvents.set(registered.tenantId, new Map());
    }
    tenantCustomEvents.get(registered.tenantId)!.set(cleanId, registered);
    if (registered.isCustom) {
      void persistCustomEventSchemas().catch((err) =>
        console.warn('[EventRegistry] Persist custom schema failed:', err)
      );
    }
  } else {
    globalEvents.set(cleanId, registered);
  }

  for (const alias of registered.legacyAliases || []) {
    legacyAliasMap.set(alias.toLowerCase(), cleanId);
  }

  return registered;
}

export function removeTenantCustomEvent(tenantId: string, eventId: string): boolean {
  const map = tenantCustomEvents.get(tenantId);
  if (!map || !map.has(eventId)) return false;
  map.delete(eventId);
  void persistCustomEventSchemas().catch(() => {});
  return true;
}

export function getRegisteredEvent(eventId: string, tenantId?: string): RegisteredEventDefinition | undefined {
  const canonical = resolveCanonicalEventId(eventId);
  if (tenantId) {
    const tDef = tenantCustomEvents.get(tenantId)?.get(canonical) || tenantCustomEvents.get(tenantId)?.get(eventId);
    if (tDef) return tDef;
  }
  return globalEvents.get(canonical) || globalEvents.get(eventId);
}

export function resolveCanonicalEventId(eventName: string): string {
  const trimmed = String(eventName || '').trim();
  if (!trimmed) return 'custom.event_published';
  if (globalEvents.has(trimmed)) return trimmed;
  const aliasMatch = legacyAliasMap.get(trimmed.toLowerCase());
  return aliasMatch || trimmed;
}

export function listRegisteredEvents(options: {
  tenantId?: string;
  category?: string;
  search?: string;
  channel?: string;
  includeUnavailable?: boolean;
  permissions?: string[];
}): { events: RegisteredEventDefinition[]; categoryCounts: Record<string, number> } {
  const all: RegisteredEventDefinition[] = [...globalEvents.values()];
  if (options.tenantId) {
    const customMap = tenantCustomEvents.get(options.tenantId);
    if (customMap) {
      all.push(...customMap.values());
    }
  }

  // Permission filtering when caller provides permissions
  const permFiltered =
    options.permissions && !options.permissions.includes('*')
      ? all.filter((ev) =>
          ev.requiredPermissions.every((p) => options.permissions!.includes(p))
        )
      : all;

  const channelFiltered = options.channel
    ? permFiltered.filter((ev) =>
        ev.supportedChannels.includes(options.channel as SupportedChannel)
      )
    : permFiltered;

  const availFiltered =
    options.includeUnavailable === false
      ? channelFiltered.filter((ev) => ev.available)
      : channelFiltered;

  const categoryCounts: Record<string, number> = { 'All Events': availFiltered.length };
  for (const ev of availFiltered) {
    categoryCounts[ev.category] = (categoryCounts[ev.category] || 0) + 1;
  }

  let filtered = availFiltered;
  if (options.category && options.category !== 'All Events') {
    filtered = filtered.filter((ev) => ev.category === options.category);
  }
  if (options.search?.trim()) {
    const q = options.search.trim().toLowerCase();
    filtered = filtered.filter(
      (ev) =>
        ev.displayName.toLowerCase().includes(q) ||
        ev.eventId.toLowerCase().includes(q) ||
        ev.description.toLowerCase().includes(q) ||
        ev.category.toLowerCase().includes(q) ||
        (ev.subcategory || '').toLowerCase().includes(q)
    );
  }

  return { events: filtered, categoryCounts };
}

// ==================== MESSAGE CONTENT SIGNALS & LANGUAGE ====================

export interface MessageContentSignals {
  hasUrl: boolean;
  hasPhone: boolean;
  hasEmail: boolean;
  hasNumber: boolean;
  language: 'ar' | 'en' | 'unknown';
}

export function detectMessageContentSignals(text: string): MessageContentSignals {
  const sample = String(text || '').slice(0, 4000);
  const arabicCount = (sample.match(/[\u0600-\u06FF]/g) || []).length;
  const latinCount = (sample.match(/[a-zA-Z]/g) || []).length;
  let language: 'ar' | 'en' | 'unknown' = 'unknown';
  if (arabicCount > 0 && arabicCount >= latinCount) language = 'ar';
  else if (latinCount > 0) language = 'en';

  return {
    hasUrl: URL_REGEX.test(sample),
    hasPhone: PHONE_REGEX.test(sample),
    hasEmail: EMAIL_REGEX.test(sample),
    hasNumber: NUMBER_REGEX.test(sample),
    language,
  };
}

// ==================== UNIFIED WORKFLOW STEP EVALUATOR ====================

export function evaluateWorkflowSteps(
  wf: Workflow,
  payload: Record<string, unknown>,
  options?: {
    triggerEventName?: string;
    now?: Date;
  }
): {
  steps: NonNullable<WorkflowExecution['steps']>;
  status: WorkflowExecution['status'];
  totalDuration: number;
  summary: string;
  triggerMatched: boolean;
  triggerReason?: string;
} {
  const steps: NonNullable<WorkflowExecution['steps']> = [];
  let totalDuration = 0;
  let haltedStatus: WorkflowExecution['status'] = 'Completed';
  let summary = `Executed all ${wf.nodes.length} steps cleanly.`;
  let triggerMatched = true;
  let triggerReason: string | undefined;

  const evalContext = {
    now: options?.now || new Date(),
    timezone: wf.settings?.timezone || 'Africa/Cairo',
    businessHours: {
      start: wf.settings?.activeWindowStart || '09:00',
      end: wf.settings?.activeWindowEnd || '21:00',
      days: wf.settings?.activeDays || ['Sun', 'Mon', 'Tue', 'Wed', 'Thu'],
    },
  };

  for (const node of wf.nodes) {
    const cfg = (node.config || {}) as Record<string, any>;
    if (node.enabled === false) {
      steps.push({
        nodeId: node.id,
        label: node.label,
        kind: node.kind,
        status: 'Skipped',
        durationMs: 2,
        detail: 'Step is disabled (muted) — skipped without stopping flow.',
      });
      continue;
    }

    if (node.kind === 'trigger') {
      const debounce = Number(cfg.debounceSeconds || 0);
      const dur = 12 + debounce;
      totalDuration += dur;

      // Evaluate unified trigger conditionGroup + legacy keyword/channel/sender filters
      const filterErrors: string[] = [];

      if (cfg.channel && cfg.channel !== 'all') {
        const expectedCh = String(cfg.channel);
        const actualCh = String(payload.channel || '');
        const match =
          actualCh === expectedCh ||
          (expectedCh === 'private' && actualCh === 'whatsapp_private') ||
          (expectedCh === 'group' && actualCh === 'whatsapp_group') ||
          (expectedCh === 'whatsapp' && (actualCh === 'whatsapp_private' || actualCh === 'whatsapp_group'));
        if (actualCh && !match) {
          filterErrors.push(`Channel mismatch (expected ${expectedCh}, got ${actualCh})`);
        }
      }

      if (cfg.senderTypeFilter && cfg.senderTypeFilter !== 'all') {
        const actualSender = String(payload.senderType || 'unknown');
        if (actualSender !== String(cfg.senderTypeFilter)) {
          filterErrors.push(`Sender filter mismatch (expected ${cfg.senderTypeFilter}, got ${actualSender})`);
        }
      }

      if (cfg.keywordFilter && String(cfg.keywordFilter).trim()) {
        const mode = String(cfg.matchMode || 'contains');
        const op = mode === 'exact' ? 'equals' : mode === 'regex' ? 'matches_regex' : mode === 'starts_with' ? 'starts_with' : 'contains';
        const res = evaluateSingleOperator(getByJsonPath(payload, 'messageText'), op, String(cfg.keywordFilter));
        if (!res.passed) {
          filterErrors.push(`Keyword filter "${cfg.keywordFilter}" (${mode}) did not match`);
        }
      }

      const triggerGroup: TriggerConditionGroup | null = normalizeToConditionGroup({
        conditionGroup: cfg.conditionGroup,
        logic: cfg.logic,
        rules: cfg.rules,
      });

      let trace: ConditionEvaluationTrace | undefined;
      if (triggerGroup) {
        const groupRes = evaluateConditionGroup(triggerGroup, payload, evalContext);
        trace = groupRes.trace;
        if (!groupRes.passed) {
          filterErrors.push('Trigger condition group evaluated FALSE');
        }
      }

      triggerMatched = filterErrors.length === 0;
      triggerReason = filterErrors.join('; ') || undefined;

      steps.push({
        nodeId: node.id,
        label: node.label,
        kind: node.kind,
        status: triggerMatched ? 'Completed' : 'Skipped',
        durationMs: dur,
        detail: triggerMatched
          ? `Matched "${options?.triggerEventName || cfg.eventType || wf.triggerType}"${debounce > 0 ? ` · debounce ${debounce}s` : ''}`
          : `Trigger filtered out: ${triggerReason}`,
        output: {
          eventType: options?.triggerEventName || cfg.eventType || wf.triggerType,
          matched: triggerMatched,
          trace,
        },
      });

      if (!triggerMatched) {
        haltedStatus = 'Failed';
        summary = `Trigger filters did not match: ${triggerReason}`;
        break;
      }
      continue;
    }

    if (node.kind === 'condition') {
      const group = normalizeToConditionGroup({
        conditionGroup: cfg.conditionGroup,
        logic: cfg.logic === 'OR' ? 'OR' : cfg.logic === 'NOT' ? 'NOT' : 'AND',
        rules: Array.isArray(cfg.rules) ? cfg.rules : [],
      });
      const res = evaluateConditionGroup(group, payload, evalContext);
      const passed = res.passed;
      const dur = 18;
      totalDuration += dur;
      steps.push({
        nodeId: node.id,
        label: node.label,
        kind: node.kind,
        status: passed ? 'Completed' : cfg.onFalseAction === 'stop' ? 'Skipped' : 'Completed',
        durationMs: dur,
        detail: `${group?.logic || 'AND'} → ${passed ? 'TRUE path' : 'FALSE path'}`,
        output: { matched: passed, logic: group?.logic || 'AND', trace: res.trace },
      });
      if (!passed && cfg.onFalseAction === 'stop') {
        summary = `Condition "${node.label}" evaluated FALSE — stopped gracefully.`;
        break;
      }
      continue;
    }

    if (node.kind === 'branch') {
      const routes = Array.isArray(cfg.routes) ? cfg.routes : [];
      const matched = routes.find((rt: any) => {
        if (rt.conditionGroup) {
          return evaluateConditionGroup(rt.conditionGroup, payload, evalContext).passed;
        }
        return evaluateSingleOperator(getByJsonPath(payload, rt.field), rt.operator, rt.value, {
          context: evalContext,
        }).passed;
      });
      const dur = 24;
      totalDuration += dur;
      steps.push({
        nodeId: node.id,
        label: node.label,
        kind: node.kind,
        status: 'Completed',
        durationMs: dur,
        detail: matched
          ? `Matched route "${matched.label}"`
          : `No route matched → fallback "${cfg.defaultBranchLabel || 'Default'}"`,
        output: { selectedRoute: matched ? matched.label : cfg.defaultBranchLabel || 'Default' },
      });
      continue;
    }

    if (node.kind === 'delay') {
      const totalSeconds =
        Number(cfg.delayDays || 0) * 86400 +
        Number(cfg.delayHours || 0) * 3600 +
        Number(cfg.delayMinutes || 0) * 60 +
        Number(cfg.delaySeconds || 0);
      const jitter = Number(cfg.jitterSeconds || 0);
      const dur = 16;
      totalDuration += dur;
      // Optional Wait Until condition evaluation
      const waitUntilPassed = cfg.conditionGroup
        ? evaluateConditionGroup(cfg.conditionGroup, payload, evalContext).passed
        : false;
      steps.push({
        nodeId: node.id,
        label: node.label,
        kind: node.kind,
        status: waitUntilPassed ? 'Completed' : 'Waiting',
        durationMs: dur,
        detail: waitUntilPassed
          ? `Wait Until condition already satisfied — continuing immediately.`
          : `Queued durable wait: ${totalSeconds.toLocaleString()}s${jitter > 0 ? ` (+0–${jitter}s jitter)` : ''}${cfg.cancelIfCustomerReplies ? ' · cancels on reply' : ''}`,
        output: {
          mode: cfg.delayMode || 'relative',
          totalWaitSeconds: totalSeconds,
          jitterSeconds: jitter,
          waitUntilPassed,
        },
      });
      if (!waitUntilPassed) {
        haltedStatus = 'Waiting';
        summary = `Paused at "${node.label}" (${totalSeconds.toLocaleString()}s durable timer${jitter > 0 ? `, ±${jitter}s jitter` : ''}).`;
      }
      continue;
    }

    const typingSec = Number(cfg.typingSeconds || 0);
    const dur = 60 + typingSec * 20;
    totalDuration += dur;
    steps.push({
      nodeId: node.id,
      label: node.label,
      kind: node.kind,
      status: 'Completed',
      durationMs: dur,
      detail: `Action "${cfg.actionType || 'custom'}"${typingSec > 0 ? ` · typing ${typingSec}s` : ''} · retries=${node.retries ?? wf.settings?.maxRetries ?? 2}`,
      output: {
        actionType: cfg.actionType || 'action',
        template: cfg.messageTemplate || undefined,
        tag: cfg.tag || undefined,
      },
    });
  }

  return { steps, status: haltedStatus, totalDuration, summary, triggerMatched, triggerReason };
}

// ==================== PUBLISH EVENT ENGINE ====================

function pruneProcessedKeys(nowMs: number) {
  if (processedEventKeys.size <= MAX_PROCESSED_KEYS) return;
  for (const [k, exp] of processedEventKeys.entries()) {
    if (exp <= nowMs || processedEventKeys.size > MAX_PROCESSED_KEYS * 0.85) {
      processedEventKeys.delete(k);
    }
  }
}

function triggerNodeMatchesEvent(
  nodeConfig: Record<string, any> | undefined,
  fallbackTriggerType: string | undefined,
  canonicalEventId: string,
  rawEventName: string,
  payload: Record<string, unknown>
): boolean {
  if (nodeConfig && Object.prototype.hasOwnProperty.call(nodeConfig, 'eventType')) {
    const explicit = String(nodeConfig.eventType ?? '').trim();
    if (!explicit) return false;
  }
  const configured = String(nodeConfig?.eventType || fallbackTriggerType || '').trim();
  if (!configured) return false;

  const configuredCanonical = resolveCanonicalEventId(configured);
  const idMatched =
    configuredCanonical === canonicalEventId || configured.toLowerCase() === rawEventName.toLowerCase();
  if (!idMatched) return false;

  // Legacy alias disambiguation: Private Message Received vs Group Message Received
  if (configured === 'Private Message Received' && String(payload.channel || '') === 'whatsapp_group') {
    return false;
  }
  if (configured === 'Group Message Received' && String(payload.channel || '') !== 'whatsapp_group') {
    return false;
  }

  // Webhook trigger disambiguation
  if (canonicalEventId === 'webhook.received' && configuredCanonical === 'webhook.received') {
    const expectedWhId = nodeConfig?.webhookTriggerId;
    if (expectedWhId && payload.webhookTriggerId && expectedWhId !== payload.webhookTriggerId) {
      return false;
    }
  }

  // Specific tag filter support (tag.specific_added / tag.specific_removed / tag.added / tag.removed)
  if (
    nodeConfig?.specificTag &&
    (canonicalEventId === 'tag.specific_added' ||
      canonicalEventId === 'tag.specific_removed' ||
      canonicalEventId === 'tag.added' ||
      canonicalEventId === 'tag.removed' ||
      canonicalEventId === 'contact.tag_added' ||
      canonicalEventId === 'contact.tag_removed')
  ) {
    const wanted = String(nodeConfig.specificTag).trim().toLowerCase();
    const actual = String(payload.tag || payload.addedTag || payload.removedTag || '').trim().toLowerCase();
    if (wanted && actual !== wanted) return false;
  }

  // Google Drive watched folder / file type / filename filter
  if (canonicalEventId.startsWith('drive.')) {
    const watchedFolders = Array.isArray(nodeConfig?.watchedFolderIds)
      ? nodeConfig.watchedFolderIds.map((x: unknown) => String(x).trim()).filter(Boolean)
      : typeof nodeConfig?.folderId === 'string' && nodeConfig.folderId.trim()
        ? [nodeConfig.folderId.trim()]
        : [];
    if (watchedFolders.length > 0) {
      const parents = Array.isArray(payload.parents)
        ? payload.parents.map((x) => String(x))
        : payload.folderId
          ? [String(payload.folderId)]
          : [];
      if (!parents.some((p) => watchedFolders.includes(p))) return false;
    }
    const allowedMimePrefixes = Array.isArray(nodeConfig?.allowedMimeTypes)
      ? nodeConfig.allowedMimeTypes.map((x: unknown) => String(x).trim().toLowerCase()).filter(Boolean)
      : [];
    if (allowedMimePrefixes.length > 0) {
      const mime = String(payload.mimeType || '').toLowerCase();
      if (!allowedMimePrefixes.some((pref: string) => mime.startsWith(pref) || mime === pref)) return false;
    }
    if (nodeConfig?.filenameContains) {
      const needle = String(nodeConfig.filenameContains).trim().toLowerCase();
      const fname = String(payload.fileName || payload.name || '').toLowerCase();
      if (needle && !fname.includes(needle)) return false;
    }
  }

  return true;
}

export function getWorkflowTriggerNodes(wf: Workflow) {
  const nodes = wf.graph?.nodes?.length ? wf.graph.nodes : wf.nodes || [];
  return nodes.filter((n) => n.kind === 'trigger' && n.enabled !== false);
}

export function getWorkflowEnrollmentMode(wf: Workflow): 'OR' | 'AND' {
  const triggers = getWorkflowTriggerNodes(wf);
  const fromSettings = (wf.settings as any)?.enrollmentMode;
  if (fromSettings === 'AND' || fromSettings === 'OR') return fromSettings;
  const fromNode = triggers.find((t) => t.config?.enrollmentMode === 'AND' || t.config?.enrollmentMode === 'OR')?.config?.enrollmentMode;
  return fromNode === 'AND' ? 'AND' : 'OR';
}

export function matchWorkflowTriggers(
  wf: Workflow,
  canonicalEventId: string,
  rawEventName: string,
  payload: Record<string, unknown>
): { matched: boolean; matchedNodeIds: string[]; mode: 'OR' | 'AND' } {
  const triggers = getWorkflowTriggerNodes(wf);
  const mode = getWorkflowEnrollmentMode(wf);
  if (triggers.length === 0) {
    const fallback = triggerNodeMatchesEvent(undefined, wf.triggerType, canonicalEventId, rawEventName, payload);
    return { matched: fallback, matchedNodeIds: [], mode };
  }
  const matchedNodeIds = triggers
    .filter((t) => triggerNodeMatchesEvent(t.config, t === triggers[0] ? wf.triggerType : undefined, canonicalEventId, rawEventName, payload))
    .map((t) => t.id);
  return { matched: matchedNodeIds.length > 0, matchedNodeIds, mode };
}

export function workflowMatchesEvent(wf: Workflow, canonicalEventId: string, rawEventName: string, payload: Record<string, unknown>): boolean {
  return matchWorkflowTriggers(wf, canonicalEventId, rawEventName, payload).matched;
}

export function publishEvent(
  store: AppStoreData,
  input: PublishedEventInput,
  options?: { saveStore?: () => void }
): EventDispatchResult {
  const nowMs = Date.now();
  const occurredAt = input.occurredAt || new Date(nowMs).toISOString();
  const canonicalEventId = resolveCanonicalEventId(input.eventName);
  const eventId = `evt_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;

  if (!input.tenantId || typeof input.tenantId !== 'string') {
    throw new Error('publishEvent requires a valid tenantId.');
  }

  // Idempotency / duplicate delivery detection
  if (input.idempotencyKey) {
    const scopedKey = `${input.tenantId}:${canonicalEventId}:${input.idempotencyKey}`;
    const existingExp = processedEventKeys.get(scopedKey);
    if (existingExp && existingExp > nowMs) {
      return {
        eventId,
        resolvedEventName: canonicalEventId,
        tenantId: input.tenantId,
        occurredAt,
        deduplicated: true,
        matchedWorkflows: 0,
        executedWorkflows: [],
        skippedWorkflows: [],
      };
    }
    pruneProcessedKeys(nowMs);
    processedEventKeys.set(scopedKey, nowMs + IDEMPOTENCY_TTL_MS);
  }

  // Enrich message payload signals without overwriting explicit properties
  const payload: Record<string, unknown> = { ...(input.payload || {}) };
  if (typeof payload.messageText === 'string' && payload.hasUrl === undefined) {
    const sig = detectMessageContentSignals(payload.messageText);
    payload.hasUrl = sig.hasUrl;
    payload.hasPhone = sig.hasPhone;
    payload.hasEmail = sig.hasEmail;
    payload.hasNumber = sig.hasNumber;
    if (!payload.language && sig.language !== 'unknown') payload.language = sig.language;
  }
  if (!payload.timestamp) payload.timestamp = occurredAt;
  if (!payload.eventId) payload.eventId = eventId;
  if (!payload.eventName) payload.eventName = canonicalEventId;
  if (!payload.schemaVersion) payload.schemaVersion = input.schemaVersion || '1.0';
  if (input.origin && !payload.origin) payload.origin = input.origin;

  const isAutomationOrigin =
    input.origin === 'workflow' ||
    input.origin === 'automation' ||
    input.actor?.type === 'automation';

  const executedWorkflows: EventDispatchResult['executedWorkflows'] = [];
  const skippedWorkflows: EventDispatchResult['skippedWorkflows'] = [];

  // Strictly tenant-isolated active workflow scan
  const tenantWorkflows = store.workflows.filter(
    (w) => w.tenantId === input.tenantId && w.status === 'active'
  );

  for (const wf of tenantWorkflows) {
    const triggerMatch = matchWorkflowTriggers(wf, canonicalEventId, input.eventName, payload);
    if (!triggerMatch.matched) {
      continue;
    }

    const triggers = getWorkflowTriggerNodes(wf);
    const triggerNode =
      triggers.find((t) => triggerMatch.matchedNodeIds.includes(t.id)) ||
      wf.nodes.find((n) => n.kind === 'trigger' && n.enabled !== false);
    const triggerCfg = (triggerNode?.config || {}) as Record<string, any>;

    // Multi-trigger AND enrollment: require all active trigger nodes to match for this entity within TTL
    if (triggerMatch.mode === 'AND' && triggers.length > 1) {
      const corrEntity = String(payload.contactId || payload.senderId || payload.conversationId || payload.driveFileId || 'global');
      const corrKey = `${input.tenantId}:${wf.id}:${corrEntity}`;
      const existing = multiTriggerCorrelation.get(corrKey);
      const validSet = existing && existing.expiresAt > nowMs ? existing.matchedNodeIds : new Set<string>();
      for (const nid of triggerMatch.matchedNodeIds) validSet.add(nid);
      if (validSet.size < triggers.length) {
        if (multiTriggerCorrelation.size > 5000) {
          for (const [k, v] of multiTriggerCorrelation.entries()) {
            if (v.expiresAt <= nowMs) multiTriggerCorrelation.delete(k);
          }
        }
        multiTriggerCorrelation.set(corrKey, { matchedNodeIds: validSet, expiresAt: nowMs + MULTI_TRIGGER_TTL_MS });
        skippedWorkflows.push({
          workflowId: wf.id,
          workflowName: wf.name,
          reason: `awaiting_all_triggers (${validSet.size}/${triggers.length})`,
        });
        continue;
      }
      multiTriggerCorrelation.delete(corrKey);
    }

    // Loop prevention: automation-originated events never self-trigger unless explicitly opted in
    if (isAutomationOrigin && !triggerCfg.allowSelfTrigger) {
      skippedWorkflows.push({
        workflowId: wf.id,
        workflowName: wf.name,
        reason: 'loop_prevention_automation_origin',
      });
      continue;
    }

    // Per-workflow execution rate limit
    const rateKey = `${input.tenantId}:${wf.id}`;
    const limitPerMin = wf.settings?.rateLimitPerMinute || 60;
    const recent = (workflowRateBuckets.get(rateKey) || []).filter((ts) => nowMs - ts < 60_000);
    if (recent.length >= limitPerMin) {
      skippedWorkflows.push({
        workflowId: wf.id,
        workflowName: wf.name,
        reason: 'rate_limit_exceeded',
      });
      continue;
    }

    // Re-entry / cooldown check per contact (when contactId or senderId exists)
    const entityKey = String(payload.contactId || payload.senderId || payload.conversationId || '');
    if (entityKey) {
      const reentryKey = `${input.tenantId}:${wf.id}:${entityKey}`;
      const lastRun = workflowLastRunByContact.get(reentryKey);
      if (lastRun !== undefined) {
        if (wf.settings?.allowReentry === false) {
          skippedWorkflows.push({
            workflowId: wf.id,
            workflowName: wf.name,
            reason: 'reentry_disabled',
          });
          continue;
        }
        const cooldownMs = Math.max(0, Number(wf.settings?.reentryCooldownSeconds || 0)) * 1000;
        if (cooldownMs > 0 && nowMs - lastRun < cooldownMs) {
          skippedWorkflows.push({
            workflowId: wf.id,
            workflowName: wf.name,
            reason: 'cooldown_active',
          });
          continue;
        }
      }
    }

    // Evaluate trigger filters + nested AND/OR/NOT conditions via unified engine
    try {
      const evalResult = evaluateWorkflowSteps(wf, payload, {
        triggerEventName: canonicalEventId,
        now: new Date(occurredAt),
      });

      if (!evalResult.triggerMatched) {
        skippedWorkflows.push({
          workflowId: wf.id,
          workflowName: wf.name,
          reason: evalResult.triggerReason || 'conditions_not_met',
        });
        continue;
      }

      const executionId = `ex_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
      const quotaRunKey = input.idempotencyKey
        ? `evt:${wf.id}:${input.idempotencyKey}`
        : `evt:${wf.id}:${executionId}`;
      const quota = consumeMonthlyExecutionQuota(store, input.tenantId, quotaRunKey);
      if (!quota.allowed) {
        const qReason =
          quota.reason === 'subscription_expired' || quota.reason === 'subscription_suspended'
            ? quota.reason
            : 'monthly_limit_reached';
        enqueueAutomationEventSafely(input.tenantId, canonicalEventId, payload, qReason);
        skippedWorkflows.push({
          workflowId: wf.id,
          workflowName: wf.name,
          reason: `${qReason}_queued`,
        });
        continue;
      }

      recent.push(nowMs);
      workflowRateBuckets.set(rateKey, recent);
      if (entityKey) {
        workflowLastRunByContact.set(`${input.tenantId}:${wf.id}:${entityKey}`, nowMs);
      }

      wf.runsTotal += 1;
      wf.runsSuccess += 1;
      wf.lastRunAt = occurredAt;

      store.executions.unshift({
        id: executionId,
        tenantId: input.tenantId,
        workflowId: wf.id,
        workflowName: wf.name,
        triggerEvent: `${canonicalEventId}${payload.contactName ? ` (${String(payload.contactName)})` : ''}`,
        status: evalResult.status,
        durationMs: evalResult.totalDuration,
        startedAt: occurredAt,
        stepsCompleted: evalResult.steps.filter((s) => s.status === 'Completed').length,
        totalSteps: wf.nodes.length,
        summary: evalResult.summary,
        steps: evalResult.steps,
      });

      // Keep in-memory execution history bounded
      if (store.executions.length > 500) {
        store.executions.splice(500);
      }

      executedWorkflows.push({
        workflowId: wf.id,
        workflowName: wf.name,
        executionId,
        status: evalResult.status,
        summary: evalResult.summary,
      });
    } catch (err) {
      // Never allow a workflow error to disrupt normal messaging/API operations
      console.error(`[EventRegistry] Workflow ${wf.id} execution error:`, err);
      skippedWorkflows.push({
        workflowId: wf.id,
        workflowName: wf.name,
        reason: err instanceof Error ? err.message : 'execution_error',
      });
    }
  }

  if (executedWorkflows.length > 0 && options?.saveStore) {
    try {
      options.saveStore();
    } catch (err) {
      console.error('[EventRegistry] saveStore after event dispatch failed:', err);
    }
  }

  // Notify registered internal observers (e.g., Unified Notification Router)
  // without creating a duplicate event system.
  for (const observer of Array.from(eventObservers)) {
    try {
      observer({
        store,
        tenantId: input.tenantId,
        eventName: input.eventName,
        canonicalEventId,
        occurredAt,
        payload,
        origin: input.origin,
        source: input.source,
        actor: input.actor,
        executedWorkflows,
      });
    } catch (err) {
      console.error('[EventRegistry] observer error:', err);
    }
  }

  return {
    eventId,
    resolvedEventName: canonicalEventId,
    tenantId: input.tenantId,
    occurredAt,
    deduplicated: false,
    matchedWorkflows: executedWorkflows.length + skippedWorkflows.length,
    executedWorkflows,
    skippedWorkflows,
  };
}

export interface PublishedEventObservation {
  store: AppStoreData;
  tenantId: string;
  eventName: string;
  canonicalEventId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
  origin?: PublishedEventInput['origin'];
  source?: PublishedEventInput['source'];
  actor?: PublishedEventInput['actor'];
  executedWorkflows: EventDispatchResult['executedWorkflows'];
}

export type EventObserver = (obs: PublishedEventObservation) => void;

const eventObservers = new Set<EventObserver>();

export function registerEventObserver(observer: EventObserver): () => void {
  eventObservers.add(observer);
  return () => {
    eventObservers.delete(observer);
  };
}

/**
 * Helper for tests to clear transient idempotency/cooldown buckets without touching DB or built-in registry.
 */
export function resetEventRuntimeGuards(): void {
  processedEventKeys.clear();
  workflowLastRunByContact.clear();
  workflowRateBuckets.clear();
  multiTriggerCorrelation.clear();
}

