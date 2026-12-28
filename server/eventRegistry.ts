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

export const TRIGGER_LIBRARY_CATEGORIES: TriggerLibraryCategory[] = [
  'All Events',
  'Messages',
  'Conversations',
  'Contacts',
  'WhatsApp',
  'Groups',
  'Sales & Opportunities',
  'Appointments',
  'Tasks',
  'Orders & Payments',
  'Google Workspace',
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

  // === APPOINTMENTS (schema ready, honestly marked pending calendar sync if not triggered) ===
  makeEvent({
    eventId: 'appointment.booked',
    category: 'Appointments',
    displayName: 'Appointment Booked',
    description: 'Triggered when an appointment is booked via Google Calendar sync or custom event.',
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
];

// ==================== REGISTRY STATE ====================

const globalEvents = new Map<string, RegisteredEventDefinition>();
const tenantCustomEvents = new Map<string, Map<string, RegisteredEventDefinition>>();
const legacyAliasMap = new Map<string, string>();

// Safety & execution tracking (bounded in-memory TTL maps)
const processedEventKeys = new Map<string, number>(); // key -> expiresAtMs
const workflowLastRunByContact = new Map<string, number>(); // `${tenantId}:${wfId}:${contactKey}` -> lastRunMs
const workflowRateBuckets = new Map<string, number[]>(); // `${tenantId}:${wfId}` -> timestamps[]

const IDEMPOTENCY_TTL_MS = 10 * 60_000;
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

export function workflowMatchesEvent(wf: Workflow, canonicalEventId: string, rawEventName: string, payload: Record<string, unknown>): boolean {
  const triggerNode = wf.nodes.find((n) => n.kind === 'trigger' && n.enabled !== false);
  const configured = String(triggerNode?.config?.eventType || wf.triggerType || '').trim();
  if (!configured) return false;

  // Exact canonical match
  const configuredCanonical = resolveCanonicalEventId(configured);
  if (configuredCanonical === canonicalEventId || configured.toLowerCase() === rawEventName.toLowerCase()) {
    // Legacy alias disambiguation: Private Message Received vs Group Message Received
    if (configured === 'Private Message Received' && String(payload.channel || '') === 'whatsapp_group') {
      return false;
    }
    if (configured === 'Group Message Received' && String(payload.channel || '') !== 'whatsapp_group') {
      return false;
    }
    return true;
  }

  // Allow webhook-specific trigger matching (`eventId` set on webhook)
  if (canonicalEventId === 'webhook.received' && configured === 'webhook.received') {
    const expectedWhId = triggerNode?.config?.webhookTriggerId;
    if (expectedWhId && payload.webhookTriggerId && expectedWhId !== payload.webhookTriggerId) {
      return false;
    }
    return true;
  }

  return false;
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
    if (!workflowMatchesEvent(wf, canonicalEventId, input.eventName, payload)) {
      continue;
    }

    const triggerNode = wf.nodes.find((n) => n.kind === 'trigger' && n.enabled !== false);
    const triggerCfg = (triggerNode?.config || {}) as Record<string, any>;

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

      recent.push(nowMs);
      workflowRateBuckets.set(rateKey, recent);
      if (entityKey) {
        workflowLastRunByContact.set(`${input.tenantId}:${wf.id}:${entityKey}`, nowMs);
      }

      const executionId = `ex_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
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

/**
 * Helper for tests to clear transient idempotency/cooldown buckets without touching DB or built-in registry.
 */
export function resetEventRuntimeGuards(): void {
  processedEventKeys.clear();
  workflowLastRunByContact.clear();
  workflowRateBuckets.clear();
}
