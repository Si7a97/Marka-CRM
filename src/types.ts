export type RoleName = 'Owner' | 'Admin' | 'Manager' | 'Agent' | 'Viewer';

export type WhatsAppSessionStatus =
  | 'Disconnected'
  | 'Connecting'
  | 'QR Required'
  | 'Connected'
  | 'Reconnecting'
  | 'Authentication Failed'
  | 'Session Expired';

export type WhatsAppConnectionState =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'QR_REQUIRED'
  | 'PAIRING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'DEGRADED'
  | 'LOGGED_OUT'
  | 'ERROR';

export type WhatsAppDisconnectCategory =
  | 'temporary_network'
  | 'connection_timeout'
  | 'server_unavailable'
  | 'restart_required'
  | 'logged_out'
  | 'auth_failure'
  | 'conflict'
  | 'bad_session'
  | 'device_removed'
  | 'permanent_error'
  | 'manual_disconnect'
  | 'shutdown';

export type ConversationType = 'private' | 'group';
export type ConversationStatus = 'open' | 'pending' | 'resolved';

export type MessageType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'voice'
  | 'sticker'
  | 'document'
  | 'location'
  | 'contact';

export type SenderType = 'contact' | 'agent' | 'ai' | 'system';

export type CustomFieldType =
  | 'text'
  | 'long_text'
  | 'number'
  | 'currency'
  | 'date'
  | 'datetime'
  | 'dropdown'
  | 'multi_select'
  | 'checkbox'
  | 'radio'
  | 'url'
  | 'email'
  | 'phone';

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  industry: string;
  status: 'active' | 'trial' | 'suspended';
  plan: string;
  aiActionLimit?: 5 | 10 | 20;
  timezone: string;
  currency: string;
  logoUrl?: string;
  description?: string;
  contactEmail?: string;
  contactPhone?: string;
  website?: string;
  address?: string;
  /** Computed server flag indicating this tenant is the Root Owner's own primary company workspace. */
  isOwnerCompany?: boolean;
  /** Computed per-request flag indicating the authenticated actor can manage this business's profile, build, and social accounts. */
  canManageBusiness?: boolean;
  createdAt: string;
}

export interface AssignablePlatformUser {
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: RoleName;
  actorRole: ActorRole;
  hierarchyRole: HierarchyRole;
  allowedTenantIds: string[];
  avatarUrl?: string;
}

export interface OwnerProfilePublic {
  id: string;
  name: string;
  email: string;
  phone: string;
  phoneLocked: boolean;
  updatedAt: string;
  pendingChange?: {
    targetField: 'email' | 'phone';
    newValue: string;
    verifyVia: 'phone' | 'email';
    expiresAt: string;
    requestedAt: string;
  };
}

export interface OwnerProfileRecord extends OwnerProfilePublic {
  pendingChallenge?: {
    targetField: 'email' | 'phone';
    newValue: string;
    verifyVia: 'phone' | 'email';
    codeHash: string;
    codeSalt: string;
    expiresAt: string;
    requestedAt: string;
    attempts: number;
  };
}

export type AdminScopeType = 'owner' | 'business';

export interface AccountAdmin {
  id: string;
  scopeType: AdminScopeType;
  scopeId: string; // 'owner' | tenantId
  name: string;
  email: string;
  phone?: string;
  title: string;
  status: 'active' | 'suspended';
  createdByName: string;
  createdAt: string;
}

export type HierarchyRole =
  | 'root_owner'
  | 'owner_admin'
  | 'business_admin'
  | 'editor';

export type ActorRole =
  | 'owner'
  | 'owner_admin'
  | 'business_admin'
  | 'editor'
  | 'business_user';

export interface ActiveActor {
  role: ActorRole;
  id: string;
  name: string;
  email: string;
  businessTenantId?: string;
}

export interface UserUXPreferences {
  displayName: string;
  density: 'comfortable' | 'compact';
  defaultChatView: 'private' | 'group';
  soundNotifications: boolean;
  messagePreviews: boolean;
  enterToSend: boolean;
}

export interface TeamUser {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  phone?: string;
  role: RoleName;
  title: string;
  avatarUrl?: string;
  status: 'active' | 'invited' | 'disabled';
  activeConversations: number;
  avgResponseMinutes: number;
}

export interface WhatsAppHistorySyncSummary {
  status: 'idle' | 'syncing' | 'completed' | 'error';
  lastSyncedAt?: string;
  privateChatsSynced: number;
  groupChatsSynced: number;
  messagesSynced: number;
  contactsCreated: number;
  contactsUpdated: number;
  source?: 'pair_auto' | 'manual_sync' | 'history_import';
  errorMessage?: string;
}

export type AuthPermission =
  | 'whatsapp:view_status'
  | 'whatsapp:manage_session'
  | 'whatsapp:reset_session'
  | 'whatsapp:sync_history'
  | 'messages:send'
  | 'conversations:private_read'
  | 'conversations:group_read'
  | 'conversations:update'
  | 'contacts:read'
  | 'contacts:write'
  | 'opportunities:read'
  | 'opportunities:write'
  | 'users:read'
  | 'users:manage'
  | 'workflows:read'
  | 'workflows:manage'
  | 'ai:read'
  | 'ai:manage'
  | 'ai:use'
  | 'settings:view'
  | 'settings:manage'
  | 'analytics:view'
  | 'snippets:read'
  | 'snippets:manage'
  | 'platform:hierarchy'
  | 'platform:backups';

export type PlatformScope = 'platform' | 'tenant';

export type AuthUserStatus = 'active' | 'pending_activation' | 'disabled';
export type AuthProviderType = 'password' | 'google';

export interface AuthUserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  passwordSalt: string;
  passwordSet?: boolean;
  firebaseUid?: string;
  phone?: string;
  phoneVerified?: boolean;
  role: RoleName;
  actorRole: ActorRole;
  tenantId: string;
  allowedTenantIds: string[];
  platformScope: PlatformScope;
  teamUserId?: string;
  avatarUrl?: string;
  status: AuthUserStatus;
  activatedAt?: string;
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuthIdentityRecord {
  id: string;
  userId: string;
  provider: AuthProviderType;
  providerSubject: string;
  providerEmail: string;
  emailVerified: boolean;
  linkedAt: string;
  lastUsedAt?: string;
}

export interface UserInvitationRecord {
  id: string;
  userId: string;
  tenantId: string;
  email: string;
  tokenHash: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expiresAt: string;
  createdByUserId: string;
  createdByName: string;
  sentVia: 'email' | 'manual_link' | 'none';
  deliveryStatus: 'sent' | 'not_configured' | 'failed';
  createdAt: string;
  lastSentAt?: string;
  acceptedAt?: string;
  revokedAt?: string;
}

export interface UserInvitationPublic {
  id: string;
  userId: string;
  tenantId: string;
  email: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expiresAt: string;
  createdByName: string;
  sentVia: 'email' | 'manual_link' | 'none';
  deliveryStatus: 'sent' | 'not_configured' | 'failed';
  createdAt: string;
  lastSentAt?: string;
  acceptedAt?: string;
  revokedAt?: string;
}

export interface PasswordRecoveryCodeRecord {
  id: string;
  userId: string;
  channel: 'email' | 'sms';
  destinationHash: string;
  codeHash: string;
  codeSalt: string;
  attempts: number;
  maxAttempts: number;
  status: 'pending' | 'verified' | 'consumed' | 'invalidated' | 'expired';
  resetTokenHash?: string;
  expiresAt: string;
  resetExpiresAt?: string;
  createdAt: string;
  consumedAt?: string;
  ipAddress?: string;
}

export interface PhoneVerificationCodeRecord {
  id: string;
  userId: string;
  phone: string;
  codeHash: string;
  codeSalt: string;
  attempts: number;
  maxAttempts: number;
  status: 'pending' | 'verified' | 'expired' | 'invalidated';
  expiresAt: string;
  createdAt: string;
  verifiedAt?: string;
}

export interface AuthSessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  activeTenantId: string;
  role: RoleName;
  actorRole: ActorRole;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
  lastUsedAt?: string;
}

export interface AuthPublicUser {
  id: string;
  email: string;
  name: string;
  role: RoleName;
  actorRole: ActorRole;
  hierarchyRole: HierarchyRole;
  tenantId: string;
  allowedTenantIds: string[];
  platformScope: PlatformScope;
  avatarUrl?: string;
  phone?: string;
  phoneVerified?: boolean;
  passwordSet?: boolean;
  activatedAt?: string;
  lastLoginAt?: string;
  createdAt?: string;
  permissions: AuthPermission[];
  status: AuthUserStatus;
}

export interface AuthenticatedContext extends AuthPublicUser {
  sessionId: string;
}

export interface AuthBootstrapRecord {
  locked: boolean;
  claimedAt?: string;
  rootOwnerUserId?: string;
}

export interface WhatsAppSession {
  id: string;
  tenantId: string;
  phoneNumber: string;
  displayName: string;
  status: WhatsAppSessionStatus;
  library: 'Baileys' | 'whatsapp-web.js';
  workerId: string;
  credentialsEncrypted: boolean;
  credentialEncryptionStatus?:
    | 'encrypted'
    | 'unencrypted_migration_pending'
    | 'partial_migration'
    | 'key_missing'
    | 'invalid';
  connectedAt?: string;
  lastSeenAt: string;
  qrPayload?: string;
  qrImageDataUrl?: string;
  pairingCode?: string;
  isLiveSession?: boolean;
  lastError?: string;
  messagesToday: number;
  reconnectAttempts: number;
  historySync?: WhatsAppHistorySyncSummary;
  sharedWithCount?: number;
  canManageSession?: boolean;
  linkedByName?: string;
  connectionState?: WhatsAppConnectionState;
  disconnectCategory?: WhatsAppDisconnectCategory;
  lastDisconnectCode?: number;
  lastDisconnectReason?: string;
  degradedReason?: string;
  socketOwnedByInstance?: string;
  socketUptimeSeconds?: number;
  lastIncomingAt?: string;
  lastOutgoingAt?: string;
  lastAckAt?: string;
  authStateSource?: 'postgres' | 'disk' | 'custom';
  authKeysCount?: number;
  hasStoredCreds?: boolean;
}

export interface Tag {
  id: string;
  tenantId: string;
  name: string;
  color: string;
}

export interface CustomField {
  id: string;
  tenantId: string;
  entityType: 'contact' | 'opportunity';
  name: string;
  key: string;
  fieldType: CustomFieldType;
  description?: string;
  group?: string;
  order?: number;
  status?: 'active' | 'archived';
  archivedAt?: string;
  isSystem?: boolean;
  required?: boolean;
  options?: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface CustomFieldWorkflowRef {
  workflowId: string;
  workflowName: string;
  status: string;
  nodeLabels: string[];
}

export interface CustomFieldDependencies {
  fieldId: string;
  fieldKey: string;
  isSystem: boolean;
  affectedRecordsCount: number;
  activeWorkflowRefs: CustomFieldWorkflowRef[];
  inactiveWorkflowRefs: CustomFieldWorkflowRef[];
  savedViewRefs: Array<{ id: string; name: string }>;
  bookingPageRefs: Array<{ id: string; name: string }>;
  canArchive: boolean;
  canHardDelete: boolean;
  blockingReasons: string[];
}

export interface CustomFieldTypeConversionPreview {
  fieldId: string;
  fromType: CustomFieldType;
  toType: CustomFieldType;
  totalValues: number;
  convertibleCount: number;
  unconvertibleCount: number;
  isLossless: boolean;
  sampleUnconvertible: Array<{ recordId: string; recordName: string; value: string }>;
}

export interface Contact {
  id: string;
  tenantId: string;
  name: string;
  nameLocked?: boolean;
  whatsappName?: string;
  pushName?: string;
  verifiedBusinessName?: string;
  phone: string;
  isLidOnly?: boolean;
  secondaryPhone?: string;
  whatsappId: string;
  whatsappAvatarUpdatedAt?: string;
  email?: string;
  company?: string;
  jobTitle?: string;
  city?: string;
  country?: string;
  address?: string;
  website?: string;
  language?: string;
  budget?: string;
  leadStatus?: 'new' | 'contacted' | 'qualified' | 'proposal' | 'customer' | 'lost';
  preferredContactTime?: string;
  birthday?: string;
  notes?: string;
  source: string;
  assignedUserId?: string;
  avatarUrl?: string;
  tags: string[]; // tag names
  customFields: Record<string, string | number | boolean>;
  createdAt: string;
  lastActivityAt: string;
  /** Display label of the channel this contact first arrived on ('whatsapp' when absent). */
  primaryPlatform?: CommunicationPlatform;
  /** Other external identities (social profiles) linked to this contact. */
  socialIdentities?: ContactCommunicationIdentity[];
}

export type OutgoingMessageStatus =
  | 'queued'
  | 'processing'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'cancelled';

export type ConversationAIStatus = 'active' | 'paused' | 'disabled' | 'human_handover';

export type OutgoingOrigin = 'human' | 'ai' | 'workflow';

export type OutgoingFailureCategory =
  | 'pre_send_transient'
  | 'definitive_failure'
  | 'uncertain_delivery'
  | 'ai_guard_cancelled';

export interface OutgoingQueueEvent {
  at: string;
  status: OutgoingMessageStatus;
  detail: string;
}

export interface OutgoingQueueEntry {
  id: string;
  tenantId: string;
  conversationId: string;
  externalChatId: string;
  messageId: string;
  idempotencyKey: string;
  origin: OutgoingOrigin;
  senderType: 'agent' | 'ai';
  senderId?: string;
  senderName: string;
  content: string;
  messageType?: MessageType;
  media?: MessageMedia;
  quotedMessageContent?: string;
  quotedMessageId?: string;
  quotedSenderJid?: string;
  quotedFromMe?: boolean;
  quotedMessageText?: string;
  workflowId?: string;
  workflowExecutionId?: string;
  status: OutgoingMessageStatus;
  attempts: number;
  maxAttempts: number;
  dispatchAttempted: boolean;
  uncertainOutcome: boolean;
  failureCategory?: OutgoingFailureCategory;
  externalMessageId?: string;
  expectedInboundSequence?: number;
  triggerInboundMessageId?: string;
  completeHandoverAfterSend?: boolean;
  aiConfidence?: number;
  detectedIntent?: string;
  lastError?: string;
  cancelReason?: string;
  queuedAt: string;
  lastAttemptAt?: string;
  processingStartedAt?: string;
  nextRetryAt?: string;
  sentAt?: string;
  deliveredAt?: string;
  readAt?: string;
  failedAt?: string;
  cancelledAt?: string;
  events: OutgoingQueueEvent[];
}

export type IncomingMediaProcessingState =
  | 'pending_download'
  | 'downloading'
  | 'stored'
  | 'download_failed';

export type OutgoingMediaProcessingState =
  | 'pending_upload'
  | 'uploading'
  | 'queued'
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'failed';

export type MediaProcessingState = IncomingMediaProcessingState | OutgoingMediaProcessingState;

export interface MessageMedia {
  id: string;
  mimeType: string;
  fileName?: string;
  sizeBytes?: number;
  durationSeconds?: number;
  isVoiceNote?: boolean;
  isAnimated?: boolean;
  waveform?: number[];
  width?: number;
  height?: number;
  caption?: string;
  url?: string;
  status: 'available' | 'expired' | 'failed';
  processingState?: MediaProcessingState;
  retryCount?: number;
  errorReason?: string;
  sha256?: string;
}

export interface MediaAssetRecord {
  id: string;
  tenantId: string;
  kind: 'message_media' | 'contact_avatar' | 'user_avatar' | 'storage_file';
  storageKey: string;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  conversationId?: string;
  contactId?: string;
  messageId?: string;
  createdAt: string;
}

export interface Snippet {
  id: string;
  tenantId: string;
  title: string;
  content: string;
  category?: string;
  attachmentFileIds?: string[];
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoreMigrationRecord {
  version: number;
  name: string;
  appliedAt: string;
  recordCountsBefore: Record<string, number>;
  recordCountsAfter: Record<string, number>;
}

export interface ContactAvatarCacheEntry {
  assetId?: string;
  url?: string;
  fetchedAt: string;
  status: 'ok' | 'none' | 'error';
}

export interface Message {
  id: string;
  tenantId: string;
  conversationId: string;
  externalMessageId: string;
  queueEntryId?: string;
  idempotencyKey?: string;
  senderId?: string;
  senderName: string;
  senderType: SenderType;
  messageType: MessageType;
  content: string;
  media?: MessageMedia;
  quotedMessageContent?: string;
  senderJid?: string;
  replyToMessageId?: string;
  quotedSenderJid?: string;
  quotedFromMe?: boolean;
  mentionedJids?: string[];
  transcription?: string;
  status: OutgoingMessageStatus;
  attempts?: number;
  uncertainOutcome?: boolean;
  deliveryError?: string;
  queuedAt?: string;
  sentAt?: string;
  deliveredAt?: string;
  readAt?: string;
  failedAt?: string;
  cancelledAt?: string;
  createdAt: string;
  aiConfidence?: number;
  detectedIntent?: string;
  /** Originating platform ('whatsapp' when absent — existing WhatsApp flows never set it). */
  platform?: CommunicationPlatform;
}

export interface ConversationNote {
  id: string;
  tenantId: string;
  conversationId: string;
  userId: string;
  userName: string;
  content: string;
  createdAt: string;
}

export interface Conversation {
  id: string;
  tenantId: string;
  externalChatId: string;
  type: ConversationType;
  contactId?: string; // private chat unified contact
  subject: string;
  participantCount?: number;
  status: ConversationStatus;
  assignedUserId?: string;
  tags: string[];
  unreadCount: number;
  aiEnabled: boolean;
  aiPausedByHuman: boolean;
  aiStatus?: ConversationAIStatus;
  assignedAiAgentId?: string;
  inboundSequence?: number;
  lastInboundMessageId?: string;
  lastInboundAt?: string;
  lastIntent?: string;
  lastMessagePreview: string;
  lastMessageAt: string;
  /** Originating platform ('whatsapp' when absent — existing WhatsApp flows never set it). */
  platform?: CommunicationPlatform;
  /** Connected social account that owns this conversation (social platforms only). */
  providerAccountId?: string;
  /** Provider-side conversation/thread id (e.g. Facebook PSID thread, IG thread id). */
  providerConversationId?: string;
  /** Last recorded reason when AI escalated this conversation to a human agent. */
  lastHandoverReason?: string;
  /** Timestamp of the most recent AI human handover. */
  lastHandoverAt?: string;
}

export interface PipelineStage {
  id: string;
  name: string;
  position: number;
  probability: number;
  description?: string;
  color?: string;
  status?: 'active' | 'archived';
  archivedAt?: string;
}

export interface Pipeline {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  order?: number;
  status?: 'active' | 'archived';
  archivedAt?: string;
  isDefault?: boolean;
  settings?: {
    allowEmptyDeals?: boolean;
    currency?: string;
  };
  stages: PipelineStage[];
  createdAt?: string;
  updatedAt?: string;
}

export interface PipelineWorkflowRef {
  workflowId: string;
  workflowName: string;
  status: string;
  matchedIds: string[];
}

export interface PipelineDependencies {
  pipelineId: string;
  dealsCount: number;
  stageCount: number;
  activeStageCount: number;
  dealsByStage: Record<string, number>;
  activeWorkflowRefs: PipelineWorkflowRef[];
  inactiveWorkflowRefs: PipelineWorkflowRef[];
  savedViewRefs: Array<{ id: string; name: string }>;
  canArchive: boolean;
  canHardDelete: boolean;
  blockingReasons: string[];
}

export interface StageDependencies {
  pipelineId: string;
  stageId: string;
  dealsCount: number;
  activeWorkflowRefs: PipelineWorkflowRef[];
  inactiveWorkflowRefs: PipelineWorkflowRef[];
  canArchive: boolean;
  canHardDelete: boolean;
  blockingReasons: string[];
}

export interface Opportunity {
  id: string;
  tenantId: string;
  contactId: string;
  pipelineId: string;
  stageId: string;
  title: string;
  value: number;
  assignedUserId?: string;
  status: 'open' | 'won' | 'lost';
  expectedCloseDate: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';
export type TaskStatus = 'open' | 'in_progress' | 'waiting' | 'done' | 'cancelled';

export interface Task {
  id: string;
  tenantId: string;
  contactId?: string;
  opportunityId?: string;
  conversationId?: string;
  appointmentId?: string;
  assignedUserId?: string;
  createdByUserId?: string;
  title: string;
  description?: string;
  priority?: TaskPriority;
  category?: string;
  attachmentFileIds?: string[];
  dueAt: string;
  reminderAt?: string;
  completedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  status: TaskStatus;
}

export type WorkflowNodeKind =
  | 'trigger'
  | 'condition'
  | 'delay'
  | 'action'
  | 'branch'
  | 'if_else'
  | 'wait'
  | 'goal'
  | 'exit'
  | 'stop_on_reply'
  | 'add_to_workflow'
  | 'remove_from_workflow'
  | 'split_traffic'
  | 'ab_test'
  | 'loop'
  | 'rate_limit'
  | 'business_hours'
  | 'http_request'
  | 'error_handler'
  | 'retry'
  | 'switch'
  | 'for_each'
  | 'parallel'
  | 'join'
  | 'transform'
  | 'jump_to_goal'
  | 'sub_workflow'
  | 'return_output'
  | 'end';

export type WorkflowRuleOperator =
  | 'equals'
  | 'not_equals'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'greater_than'
  | 'less_than'
  | 'exists'
  | 'not_exists';

export interface WorkflowConditionRule {
  id: string;
  field: string;
  operator: WorkflowRuleOperator;
  value: string;
}

export interface WorkflowBranchRoute {
  id: string;
  label: string;
  field: string;
  operator: WorkflowRuleOperator;
  value: string;
  targetNodeId?: string;
}

export interface WorkflowSettings {
  maxRetries: number;
  retryBackoffSeconds: number;
  backoffStrategy: 'fixed' | 'exponential';
  stepTimeoutSeconds: number;
  rateLimitPerMinute: number;
  idempotencyWindowSeconds: number;
  concurrencyLimit: number;
  allowReentry: boolean;
  reentryCooldownSeconds: number;
  timezone: string;
  activeWindowEnabled: boolean;
  activeWindowStart: string;
  activeWindowEnd: string;
  activeDays: string[];
  deadLetterQueueEnabled: boolean;
  errorFallbackAction: 'stop' | 'notify_admin' | 'pause_workflow';
}

export interface WorkflowNode {
  id: string;
  kind: WorkflowNodeKind;
  label: string;
  subtitle: string;
  enabled?: boolean;
  timeoutSeconds?: number;
  retries?: number;
  retryDelaySeconds?: number;
  onError?: 'fail' | 'skip_continue' | 'goto_fallback';
  position?: { x: number; y: number };
  actionId?: string;
  config: Record<string, any>;
}

export interface WorkflowEdge {
  id: string;
  sourceNodeId: string;
  sourceHandle: string; // 'default' | 'true' | 'false' | 'else' | 'timeout' | 'error' | 'loop_body' | 'loop_done' | 'open' | 'closed' | branchId | splitId
  targetNodeId: string;
  label?: string;
}

export interface WorkflowGraphDefinition {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  viewport?: { x: number; y: number; zoom: number };
}

export interface WorkflowVersionSnapshot {
  version: number;
  status: 'draft' | 'published' | 'archived';
  name: string;
  description: string;
  triggerType: string;
  settings?: WorkflowSettings;
  graph: WorkflowGraphDefinition;
  publishedAt?: string;
  publishedBy?: string;
  note?: string;
}

export interface Workflow {
  id: string;
  tenantId: string;
  name: string;
  description: string;
  status: 'active' | 'paused' | 'draft' | 'archived';
  version: number;
  publishedVersion?: number;
  triggerType: string;
  settings?: WorkflowSettings;
  nodes: WorkflowNode[];
  graph?: WorkflowGraphDefinition;
  runsTotal: number;
  runsSuccess: number;
  runsFailed: number;
  lastRunAt?: string;
  folderId?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface WorkflowFolder {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  color?: string;
  icon?: string;
  parentId?: string | null;
  order?: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowSubWorkflowRef {
  workflowId: string;
  workflowName: string;
  status: Workflow['status'];
  nodeLabels: string[];
}

export interface WorkflowDependencies {
  workflowId: string;
  activeSubWorkflowRefs: WorkflowSubWorkflowRef[];
  inactiveSubWorkflowRefs: WorkflowSubWorkflowRef[];
  executionsCount: number;
  waitingExecutionsCount: number;
  canDelete: boolean;
  blockingReasons: string[];
}

export type WorkflowActionAvailability =
  | 'implemented'
  | 'requires_approval'
  | 'disconnected'
  | 'temporarily_unavailable'
  | 'configurable_not_connected'
  | 'unsupported';

export type WorkflowPlatformKey =
  | 'whatsapp_private'
  | 'whatsapp_group'
  | 'facebook'
  | 'facebook_messenger'
  | 'instagram'
  | 'tiktok'
  | 'crm'
  | 'ai'
  | 'webhook'
  | 'external';

export type WorkflowActionCategory =
  | 'WhatsApp Private'
  | 'WhatsApp Groups'
  | 'WhatsApp'
  | 'Facebook Pages'
  | 'Facebook Messenger'
  | 'Instagram'
  | 'TikTok'
  | 'Social'
  | 'CRM'
  | 'Contacts'
  | 'Tags'
  | 'Conversations & Inbox'
  | 'Messages & Communication'
  | 'Opportunities & Pipelines'
  | 'Tasks'
  | 'Appointments & Calendar'
  | 'Products, Orders & Payments'
  | 'Knowledge Base & AI'
  | 'Storage'
  | 'Google Drive'
  | 'Google Workspace'
  | 'Notifications'
  | 'Webhook & HTTP'
  | 'System'
  | 'GHL Integration';

export interface WorkflowActionFieldSpec {
  key: string;
  label: string;
  type: 'string' | 'text' | 'number' | 'boolean' | 'select' | 'multi_select' | 'json' | 'date' | 'url';
  description?: string;
  required?: boolean;
  defaultValue?: unknown;
  options?: Array<{ value: string; label: string }>;
  dynamicSource?:
    | 'tags'
    | 'users'
    | 'pipelines'
    | 'stages'
    | 'workflows'
    | 'snippets'
    | 'custom_fields'
    | 'ai_agents'
    | 'knowledge_docs'
    | 'social_accounts';
  accountPlatform?: 'whatsapp' | 'facebook' | 'instagram' | 'tiktok';
  supportsVariables?: boolean;
  secret?: boolean;
}

export interface WorkflowActionDefinitionPublic {
  id: string;
  displayName: string;
  category: WorkflowActionCategory;
  platform?: WorkflowPlatformKey;
  accountPlatform?: 'whatsapp' | 'facebook' | 'instagram' | 'tiktok';
  description: string;
  inputFields: WorkflowActionFieldSpec[];
  outputSchema: Array<{ key: string; label: string; type: string }>;
  requiredPermissions: string[];
  requiredScopes?: string[];
  tenantScope: 'global' | 'tenant';
  retryPolicy: { maxRetries: number; backoffSeconds: number };
  idempotencyPolicy: 'required' | 'optional' | 'none';
  errorHandling: 'fail' | 'skip_continue' | 'error_branch';
  availability: WorkflowActionAvailability;
  baseAvailability?: WorkflowActionAvailability;
  unavailableReason?: string;
  requiresApproval?: boolean;
  approvalNote?: string;
  connectedAccountCount?: number;
  eligibleAccountCount?: number;
  sensitive?: boolean;
  requiresConfirmation?: boolean;
}

export interface WorkflowConnectedAccountSummary {
  id: string;
  platform: 'whatsapp' | 'facebook' | 'instagram' | 'tiktok' | 'youtube';
  accountName: string;
  username?: string;
  accountType: string;
  status: string;
  enabled: boolean;
  grantedScopes: string[];
  avatarUrl?: string;
}

export interface WorkflowVariableField {
  path: string;
  token: string;
  label: string;
  group: string;
  type: string;
  sourceNodeId?: string;
}

export type DurableNodeTraceStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'skipped'
  | 'waiting'
  | 'failed'
  | 'cancelled';

export interface DurableNodeExecutionTrace {
  nodeId: string;
  nodeLabel: string;
  nodeKind: WorkflowNodeKind;
  actionId?: string;
  status: DurableNodeTraceStatus;
  branchTaken?: string;
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
  attempts: number;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  error?: string;
  conditionTrace?: unknown;
}

export interface DurableWorkflowExecution {
  id: string;
  tenantId: string;
  workflowId: string;
  workflowName: string;
  pinnedVersion: number;
  contactId?: string;
  contactName?: string;
  conversationId?: string;
  triggerEvent: string;
  triggerIdempotencyKey?: string;
  testMode: boolean;
  status: 'pending' | 'running' | 'waiting' | 'paused' | 'completed' | 'failed' | 'cancelled' | 'exited_goal';
  currentNodeId?: string;
  waitState?: {
    kind: 'duration' | 'until_condition' | 'until_event' | 'until_date';
    nodeId: string;
    resumeAt?: string;
    timeoutAt?: string;
    expectedEvent?: string;
    conditionGroup?: unknown;
    nextHandle?: string;
    timeoutHandle?: string;
    cancelOnReply?: boolean;
  };
  variables: Record<string, unknown>;
  actionOutputs: Record<string, Record<string, unknown>>;
  loopCounters: Record<string, number>;
  executedIdempotencyKeys: string[];
  nodeTraces: DurableNodeExecutionTrace[];
  retryCount: number;
  error?: string;
  finalOutcome?: string;
  depth?: number;
  visitedWorkflowIds?: string[];
  parentExecutionId?: string;
  output?: Record<string, unknown>;
  deadLettered?: boolean;
  deadLetterReason?: string;
  failedNodeId?: string;
  replayedFromNodeId?: string;
  replayedFromExecutionId?: string;
  timedOut?: boolean;
  loopItem?: unknown;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  durationMs: number;
}

export type WorkflowCapabilityStatus =
  | 'supported'
  | 'requires_integration'
  | 'requires_permission'
  | 'requires_plan'
  | 'temporarily_unavailable'
  | 'unsupported_by_provider';

export interface WorkflowCapabilityEntry {
  id: string;
  kind: 'event' | 'action' | 'logic';
  displayName: string;
  category: string;
  description: string;
  status: WorkflowCapabilityStatus;
  reason?: string;
  requiredPermissions?: string[];
  requiredIntegration?: string;
  executable: boolean;
}

export interface WorkflowExplainReport {
  workflowId: string;
  workflowName: string;
  version: number;
  publishedVersion?: number;
  status: string;
  enrollmentMode: 'OR' | 'AND';
  triggers: Array<{ id: string; eventType: string; label: string; summary: string }>;
  steps: Array<{ id: string; kind: WorkflowNodeKind; label: string; summary: string; branches?: string[] }>;
  integrationsUsed: string[];
  safeguards: string[];
  warnings: string[];
  summaryText: string;
}

export interface WorkflowValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  nodeId?: string;
  message: string;
}

export interface WorkflowValidationResult {
  valid: boolean;
  issues: WorkflowValidationIssue[];
}

export interface WorkflowExecutionStep {
  nodeId: string;
  label: string;
  kind: WorkflowNodeKind;
  status: 'Completed' | 'Skipped' | 'Waiting' | 'Failed';
  durationMs: number;
  detail: string;
  output?: Record<string, any>;
}

export interface WorkflowExecution {
  id: string;
  tenantId: string;
  workflowId: string;
  workflowName: string;
  triggerEvent: string;
  status: 'Completed' | 'Running' | 'Waiting' | 'Failed';
  durationMs: number;
  startedAt: string;
  stepsCompleted: number;
  totalSteps: number;
  summary: string;
  steps?: WorkflowExecutionStep[];
}

export interface AIProviderConfig {
  id: string;
  tenantId: string;
  name: string;
  provider: 'Google Gemini' | 'OpenAI' | 'Anthropic Claude' | 'Custom OpenAI-Compatible';
  envVarName: string;
  baseUrl?: string;
  models: string[];
  isDefault?: boolean;
  configured?: boolean;
  createdAt: string;
}

export interface AIAgent {
  id: string;
  tenantId: string;
  name: string;
  description: string;
  providerId?: string;
  provider: 'Google Gemini' | 'OpenAI' | 'Anthropic Claude' | 'Custom OpenAI-Compatible';
  model: string;
  systemPrompt: string;
  responseLanguage: 'Auto (Match Customer)' | 'Arabic' | 'English';
  confidenceThreshold: number;
  handoffRules: string;
  groupPolicy: GroupPolicy;
  allowedActions: string[];
  operatingSchedule: string;
  status: 'active' | 'paused' | 'disabled';
  totalRuns: number;
  resolutionRate: number;
  handoffs: number;
}

export interface KnowledgeDocument {
  id: string;
  tenantId: string;
  name: string;
  sourceType: 'FAQ' | 'Manual Text' | 'PDF' | 'DOCX' | 'URL' | 'XLSX' | 'XLS' | 'CSV' | 'TXT';
  content: string;
  chunksCount: number;
  processingStatus: 'indexed' | 'processing' | 'error';
  updatedAt: string;
  storageFileId?: string;
  fileName?: string;
  active?: boolean;
  version?: number;
  recordsCount?: number;
  structuredDatasetId?: string;
  authorizedAgentIds?: string[];
  lastError?: string;
}

export interface AuditLog {
  id: string;
  tenantId: string;
  userName: string;
  action: string;
  entityType: string;
  entityId: string;
  createdAt: string;
}

export interface UsageMetrics {
  usersCount: number;
  usersLimit: number;
  contactsCount: number;
  contactsLimit: number;
  messagesThisMonth: number;
  messagesLimit: number;
  aiRequestsThisMonth: number;
  aiRequestsLimit: number;
  aiTokensUsed: number;
  activeWorkflows: number;
  workflowsLimit: number;
  storageMb: number;
}

export interface AppStoreData {
  schemaVersion?: number;
  migrations?: StoreMigrationRecord[];
  tenants: Tenant[];
  ownerProfile?: OwnerProfileRecord;
  accountAdmins?: AccountAdmin[];
  authUsers?: AuthUserRecord[];
  authSessions?: AuthSessionRecord[];
  authBootstrap?: AuthBootstrapRecord;
  authIdentities?: AuthIdentityRecord[];
  userInvitations?: UserInvitationRecord[];
  passwordRecoveryCodes?: PasswordRecoveryCodeRecord[];
  phoneVerificationCodes?: PhoneVerificationCodeRecord[];
  users: TeamUser[];
  sessions: WhatsAppSession[];
  tags: Tag[];
  customFields: CustomField[];
  contacts: Contact[];
  conversations: Conversation[];
  messages: Message[];
  outgoingQueue?: OutgoingQueueEntry[];
  snippets?: Snippet[];
  mediaAssets?: MediaAssetRecord[];
  lidMappings?: Record<string, Record<string, string>>;
  contactAvatarCache?: Record<string, Record<string, ContactAvatarCacheEntry>>;
  notes: ConversationNote[];
  pipelines: Pipeline[];
  opportunities: Opportunity[];
  tasks: Task[];
  workflows: Workflow[];
  executions: WorkflowExecution[];
  aiProviders?: AIProviderConfig[];
  aiAgents: AIAgent[];
  knowledgeDocs: KnowledgeDocument[];
  auditLogs: AuditLog[];
  /** Social integration durable state lives in app_meta (like GHL/AI stores); these mirror it for workspace reads. */
  socialAccounts?: SocialAccountPublic[];
  contactIdentities?: ContactCommunicationIdentity[];
}

export interface DashboardSummary {
  totalContacts: number;
  newLeads: number;
  activeConversations: number;
  unassignedConversations: number;
  openOpportunities: number;
  openPipelineValue: number;
  wonOpportunities: number;
  wonRevenue: number;
  conversionRate: number;
  activeWorkflows: number;
  workflowSuccessRate: number;
  aiRequests: number;
  aiResolutionRate: number;
  usage: UsageMetrics;
  session: WhatsAppSession;
  teamActivity: Array<{
    id: string;
    name: string;
    role: RoleName;
    avatarUrl?: string;
    activeConversations: number;
    avgResponseMinutes: number;
    resolvedCount: number;
  }>;
  volumeSeries: Array<{
    day: string;
    private: number;
    group: number;
    aiHandled: number;
  }>;
  stageSeries: Array<{
    stage: string;
    count: number;
    value: number;
  }>;
  intentBreakdown: Array<{
    intent: string;
    count: number;
  }>;
}

// ==================== UNIVERSAL EVENT-DRIVEN TRIGGER SYSTEM ====================

export type EventFieldType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'datetime'
  | 'array'
  | 'object'
  | 'null';

export type EventConditionOperator =
  | 'equals'
  | 'not_equals'
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'ends_with'
  | 'matches_regex'
  | 'contains_url'
  | 'contains_phone'
  | 'contains_email'
  | 'contains_number'
  | 'greater_than'
  | 'gte'
  | 'less_than'
  | 'lte'
  | 'between'
  | 'in'
  | 'not_in'
  | 'exists'
  | 'not_exists'
  | 'is_empty'
  | 'is_not_empty'
  | 'array_contains'
  | 'array_not_contains'
  | 'has_tag'
  | 'not_has_tag'
  | 'has_any_tag'
  | 'has_all_tags'
  | 'has_none_of_tags'
  | 'tag_count'
  | 'before'
  | 'after'
  | 'older_than_minutes'
  | 'outside_business_hours';

export type TriggerLibraryCategory =
  | 'All Events'
  | 'WhatsApp Private'
  | 'WhatsApp Groups'
  | 'Facebook Pages'
  | 'Facebook Messenger'
  | 'Instagram'
  | 'TikTok'
  | 'CRM'
  | 'Messages'
  | 'Conversations'
  | 'Contacts'
  | 'Tags'
  | 'WhatsApp'
  | 'Groups'
  | 'Sales & Opportunities'
  | 'Appointments'
  | 'Tasks'
  | 'Orders & Payments'
  | 'Storage'
  | 'Google Drive'
  | 'Google Workspace'
  | 'Forms'
  | 'AI'
  | 'Notifications'
  | 'Integrations'
  | 'System'
  | 'GoHighLevel'
  | 'Meta'
  | 'Custom Events'
  | 'Webhooks'
  | 'Scheduled Events';

export type SupportedChannel =
  | 'whatsapp'
  | 'whatsapp_private'
  | 'whatsapp_group'
  | 'facebook'
  | 'facebook_messenger'
  | 'instagram'
  | 'youtube'
  | 'crm'
  | 'email'
  | 'google'
  | 'ghl'
  | 'meta'
  | 'tiktok'
  | 'webhook'
  | 'custom'
  | 'scheduler';

export interface EventFieldSchema {
  path: string;
  label: string;
  type: EventFieldType;
  description?: string;
  group?: 'standard' | 'message' | 'sender' | 'media' | 'ai' | 'contact' | 'custom' | 'webhook' | 'integration';
  enumValues?: string[];
  example?: unknown;
  supportedOperators?: EventConditionOperator[];
}

export interface RegisteredEventDefinition {
  eventId: string;
  category: Exclude<TriggerLibraryCategory, 'All Events'>;
  subcategory?: string;
  platform?: WorkflowPlatformKey;
  accountPlatform?: 'whatsapp' | 'facebook' | 'instagram' | 'tiktok';
  displayName: string;
  description: string;
  payloadFields: EventFieldSchema[];
  supportedOperators: EventConditionOperator[];
  supportedChannels: SupportedChannel[];
  available: boolean;
  availabilityStatus?: WorkflowActionAvailability;
  unavailableReason?: string;
  requiredScopes?: string[];
  requiresApproval?: boolean;
  approvalNote?: string;
  source: string;
  tenantScope: 'global' | 'tenant';
  tenantId?: string;
  requiredPermissions: string[];
  schemaVersion: string;
  timestamp: string;
  examplePayload: Record<string, unknown>;
  legacyAliases?: string[];
  isCustom?: boolean;
}

export interface TriggerConditionRule {
  id: string;
  field: string;
  fieldType?: EventFieldType;
  operator: EventConditionOperator;
  value: string;
  valueTo?: string;
  caseSensitive?: boolean;
}

export interface TriggerConditionGroup {
  id: string;
  logic: 'AND' | 'OR' | 'NOT';
  items: Array<TriggerConditionRule | TriggerConditionGroup>;
}

export function isConditionGroup(
  item: TriggerConditionRule | TriggerConditionGroup
): item is TriggerConditionGroup {
  return 'logic' in item && Array.isArray((item as TriggerConditionGroup).items);
}

export interface ConditionEvaluationTrace {
  id: string;
  kind: 'rule' | 'group';
  logic?: 'AND' | 'OR' | 'NOT';
  field?: string;
  operator?: string;
  actual?: unknown;
  expected?: string;
  passed: boolean;
  reason?: string;
  children?: ConditionEvaluationTrace[];
}

export interface WebhookFieldMapping {
  sourcePath: string;
  targetField: string;
  defaultValue?: string;
}

export interface WebhookTriggerPublic {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  eventId: string;
  webhookKey: string;
  endpointPath: string;
  enabled: boolean;
  authMode: 'hmac' | 'bearer' | 'hmac_or_bearer';
  hasSecret: boolean;
  secretPrefix: string;
  replayWindowSeconds: number;
  rateLimitPerMinute: number;
  requiredFields: string[];
  fieldMappings: WebhookFieldMapping[];
  lastSamplePayload?: Record<string, unknown>;
  inferredFields: EventFieldSchema[];
  totalDeliveries: number;
  acceptedDeliveries: number;
  rejectedDeliveries: number;
  lastDeliveryAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryLog {
  id: string;
  tenantId: string;
  webhookTriggerId: string;
  webhookKey: string;
  status: 'accepted' | 'rejected' | 'duplicate' | 'rate_limited';
  httpStatus: number;
  reason: string;
  eventId?: string;
  nonce?: string;
  sourceIp?: string;
  mappedFields?: string[];
  payloadPreview?: Record<string, unknown>;
  redactedHeaders?: Record<string, string>;
  durationMs: number;
  createdAt: string;
}

export interface PublishedEventInput {
  eventName: string;
  tenantId: string;
  businessId?: string;
  occurredAt?: string;
  idempotencyKey?: string;
  source?: string;
  origin?: 'external' | 'customer' | 'employee' | 'ai' | 'workflow' | 'automation' | 'webhook' | 'system';
  workflowId?: string;
  actor?: {
    id?: string;
    name?: string;
    type?: 'customer' | 'employee' | 'ai' | 'automation' | 'system' | 'external';
  };
  schemaVersion?: string;
  payload: Record<string, unknown>;
}

export interface EventDispatchResult {
  eventId: string;
  resolvedEventName: string;
  tenantId: string;
  occurredAt: string;
  deduplicated: boolean;
  matchedWorkflows: number;
  executedWorkflows: Array<{
    workflowId: string;
    workflowName: string;
    executionId: string;
    status: WorkflowExecution['status'];
    summary: string;
  }>;
  skippedWorkflows: Array<{
    workflowId: string;
    workflowName: string;
    reason: string;
  }>;
}

// ==================== SOCIAL MEDIA INTEGRATION (FACEBOOK / INSTAGRAM / TIKTOK / YOUTUBE) ====================

export type SocialPlatform = 'facebook' | 'instagram' | 'tiktok' | 'youtube';

export type CommunicationPlatform = 'whatsapp' | SocialPlatform | 'email';

export type SocialAccountStatus = 'connected' | 'needs_reauth' | 'disconnected' | 'error';

export interface SocialPermissionGrant {
  scope: string;
  label: string;
  granted: boolean;
  grantedAt?: string;
}

/**
 * Public (sanitized) representation of a connected social account.
 * Encrypted access/refresh tokens are NEVER included.
 */
export interface SocialAccountPublic {
  id: string;
  tenantId: string;
  platform: SocialPlatform;
  providerAccountId: string;
  accountName: string;
  username?: string;
  accountType: string;
  avatarUrl?: string;
  status: SocialAccountStatus;
  /** Whether this connected account/page is enabled for active CRM use (inbox, publishing, management). Defaults to true. */
  enabled?: boolean;
  permissions: SocialPermissionGrant[];
  tokenExpiresAt?: string;
  refreshSupported: boolean;
  connectedAt: string;
  connectedBy?: string;
  lastRefreshAt?: string;
  lastSyncAt?: string;
  lastError?: string;
  providerIdentifiers: Record<string, string>;
}

export interface SocialPlatformScopeInfo {
  scope: string;
  label: string;
  required: boolean;
  requirement?: 'standard' | 'app_review' | 'business_verification';
  requiresAppReview: boolean;
}

export interface SocialPlatformCapabilities {
  authentication: boolean;
  webhooks: boolean;
  directMessages: boolean;
  comments: boolean;
  publishing: boolean;
  insights: boolean;
  notes: string[];
}

export interface SocialPlatformInfo {
  platform: SocialPlatform;
  label: string;
  description: string;
  configured: boolean;
  missingConfig: string[];
  scopes: SocialPlatformScopeInfo[];
  capabilities: SocialPlatformCapabilities;
  requiresAppReview: string[];
  webhookConfigured: boolean;
}

export interface SocialOverviewPayload {
  platforms: SocialPlatformInfo[];
  accounts: SocialAccountPublic[];
  canManage: boolean;
  canManageConnections?: boolean;
  encryptionConfigured: boolean;
  webhookBaseUrl?: string;
}

/** One external identity of a CRM contact (WhatsApp number, Facebook PSID, IG user id, TikTok open id…). */
export interface ContactCommunicationIdentity {
  id: string;
  tenantId: string;
  contactId: string;
  platform: CommunicationPlatform;
  externalId: string;
  displayName?: string;
  username?: string;
  avatarUrl?: string;
  sourceAccountId?: string;
  sourceAccountName?: string;
  createdAt: string;
  linkedBy?: string;
}

/** Platform/origin metadata for a stored CRM message (kept outside the WhatsApp-only message row). */
export interface MessageSourceMetadata {
  tenantId: string;
  messageId: string;
  conversationId: string;
  platform: CommunicationPlatform;
  providerAccountId?: string;
  providerConversationId?: string;
  providerMessageId?: string;
  senderExternalId?: string;
  senderName?: string;
  sentAt: string;
  messageType: MessageType;
  direction?: 'inbound' | 'outbound';
  mediaMetadata?: Record<string, string | number | boolean | null>;
}

export type SocialSyncLogStatus = 'ok' | 'failed' | 'skipped';

export interface SocialSyncLogRecord {
  id: string;
  tenantId: string;
  accountId?: string;
  platform: SocialPlatform;
  action: string;
  status: SocialSyncLogStatus;
  message: string;
  createdAt: string;
}

export type SocialWebhookStatus = 'processed' | 'ignored' | 'duplicate' | 'failed';

export interface SocialWebhookEventRecord {
  id: string;
  tenantId?: string;
  platform: SocialPlatform;
  eventType: string;
  providerEventId: string;
  status: SocialWebhookStatus;
  detail?: string;
  receivedAt: string;
  processedAt?: string;
}

export type SocialPublishedPostStatus = 'published' | 'failed';

export interface SocialPublishedPostRecord {
  id: string;
  tenantId: string;
  accountId: string;
  accountName: string;
  platform: SocialPlatform;
  accountType: string;
  mediaType: 'text' | 'link' | 'image' | 'video';
  caption?: string;
  mediaUrl?: string;
  link?: string;
  externalPostId?: string;
  permalink?: string;
  status: SocialPublishedPostStatus;
  error?: string;
  publishedBy?: string;
  createdAt: string;
}

export interface SocialMediaAttachment {
  id: string;
  type: 'image' | 'video';
  url: string;
  /** Optional relative preview path for authenticated browser preview of uploaded/Drive assets. */
  previewUrl?: string;
  /** Optional relative thumbnail path for fast image/video card previews. */
  thumbnailUrl?: string;
  storageKey?: string;
  storageFileId?: string;
  /** Stable Google Drive file ID (primary content storage reference). */
  driveFileId?: string;
  /** MARKA userId who owns the Google Drive connection storing this file. */
  driveOwnerUserId?: string;
  /** Whether the Drive token resolves from per-user or legacy tenant-level connection. */
  driveConnectionScope?: 'user' | 'tenant';
  driveWebViewLink?: string;
  mimeType?: string;
  fileName?: string;
  sizeBytes?: number;
  source: 'google_drive' | 'upload' | 'url' | 'storage';
}

export type SocialContentStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'scheduled'
  | 'publishing'
  | 'published'
  | 'partial'
  | 'failed';

export type SocialTargetStatus = 'pending' | 'publishing' | 'published' | 'failed' | 'skipped';

export interface SocialPublishTarget {
  accountId: string;
  accountName: string;
  platform: SocialPlatform;
  accountType: string;
  /** Optional per-account/platform caption override. */
  captionOverride?: string;
  /** Optional per-account link override (Facebook). */
  linkOverride?: string;
  /** Optional TikTok publish mode override. */
  tiktokMode?: 'direct' | 'draft';
  /** Optional TikTok privacy level override. */
  tiktokPrivacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
  /** Optional YouTube publishing metadata. */
  youtubeTitle?: string;
  youtubeDescription?: string;
  youtubeTags?: string[];
  youtubeCategoryId?: string;
  youtubePrivacyStatus?: 'public' | 'unlisted' | 'private';
  youtubeThumbnailUrl?: string;
  status: SocialTargetStatus;
  externalPostId?: string;
  permalink?: string;
  error?: string;
  attempts: number;
  lastAttemptAt?: string;
  publishedAt?: string;
}

export interface SocialContentItemRecord {
  id: string;
  tenantId: string;
  caption: string;
  link?: string;
  media: SocialMediaAttachment[];
  targets: SocialPublishTarget[];
  status: SocialContentStatus;
  /** ISO-8601 UTC timestamp when scheduled to publish. */
  scheduledFor?: string;
  /** IANA timezone chosen by the user (e.g., Africa/Cairo). */
  timezone?: string;
  tiktokMode?: 'direct' | 'draft';
  tiktokPrivacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
  youtubeTitle?: string;
  youtubeDescription?: string;
  youtubeTags?: string[];
  youtubeCategoryId?: string;
  youtubePrivacyStatus?: 'public' | 'unlisted' | 'private';
  youtubeThumbnailUrl?: string;
  youtubeThumbnailDriveFileId?: string;
  youtubeThumbnailDriveOwnerUserId?: string;
  createdBy: string;
  createdByUserId?: string;
  approval?: {
    status: 'pending' | 'approved' | 'rejected';
    requestedBy?: string;
    requestedAt?: string;
    approverUserId?: string;
    reviewedBy?: string;
    reviewedByUserId?: string;
    reviewedAt?: string;
    note?: string;
  };
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  completedAt?: string;
}

export type SocialCommentModerationStatus = 'published' | 'heldForReview' | 'likelySpam' | 'rejected' | 'hidden';

export interface SocialCommentActionCapability {
  supported: boolean;
  reason?: string;
  requiredScope?: string;
}

export interface SocialCommentCapabilities {
  list: SocialCommentActionCapability;
  reply: SocialCommentActionCapability;
  createTopLevel: SocialCommentActionCapability;
  moderate: SocialCommentActionCapability;
  like: SocialCommentActionCapability;
}

export interface UnifiedSocialCommentAuthor {
  id?: string;
  name: string;
  username?: string;
  avatarUrl?: string;
  profileUrl?: string;
  isBusinessAccount?: boolean;
}

export interface UnifiedSocialCommentActions {
  canReply: boolean;
  canLike: boolean;
  likeUnsupportedReason?: string;
  canModerate: boolean;
}

export interface UnifiedSocialComment {
  id: string;
  tenantId: string;
  platform: SocialPlatform;
  accountId: string;
  nativePostId: string;
  nativeCommentId: string;
  parentCommentId?: string;
  author: UnifiedSocialCommentAuthor;
  text: string;
  timestamp: string;
  updatedAt?: string;
  likeCount?: number;
  replyCount?: number;
  isBusinessAccount: boolean;
  moderationStatus?: SocialCommentModerationStatus;
  replyCapability: SocialCommentActionCapability;
  actions: UnifiedSocialCommentActions;
  replies?: UnifiedSocialComment[];
  nativeMetadata?: Record<string, string | number | boolean | null>;
  syncedAt?: string;
}

export type SocialWallPostStatus = 'published' | 'scheduled' | 'failed' | 'processing';

export interface SocialWallPostMetrics {
  likes?: number;
  comments?: number;
  views?: number;
  shares?: number;
}

export interface SocialWallPost {
  id: string;
  tenantId: string;
  platform: SocialPlatform;
  accountId: string;
  accountName: string;
  accountUsername?: string;
  accountAvatarUrl?: string;
  accountType?: string;
  nativePostId: string;
  contentItemId?: string;
  title?: string;
  caption: string;
  mediaType: 'text' | 'link' | 'image' | 'video' | 'carousel';
  mediaUrl?: string;
  thumbnailUrl?: string;
  permalink?: string;
  publishedAt: string;
  scheduledFor?: string;
  status: SocialWallPostStatus;
  privacyStatus?: string;
  processingStatus?: string;
  error?: string;
  metrics: SocialWallPostMetrics;
  commentCount?: number;
  commentsSupported?: boolean;
  commentsUnavailableReason?: string;
  commentCapabilities: SocialCommentCapabilities;
  tags?: string[];
  categoryId?: string;
  source?: 'live' | 'crm_record';
}

export type YouTubeUploadJobStatus =
  | 'initializing'
  | 'uploading'
  | 'setting_thumbnail'
  | 'processing'
  | 'completed'
  | 'scheduled'
  | 'failed';

export interface YouTubeUploadJobRecord {
  id: string;
  tenantId: string;
  accountId: string;
  accountName?: string;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: 'public' | 'unlisted' | 'private';
  publishAt?: string;
  status: YouTubeUploadJobStatus;
  bytesUploaded: number;
  totalBytes: number;
  progressPercent: number;
  retries?: number;
  videoId?: string;
  permalink?: string;
  thumbnailUrl?: string;
  thumbnailApplied?: boolean;
  thumbnailWarning?: string;
  processingStatus?: string;
  processingFailureReason?: string;
  uploadStatus?: string;
  error?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

// ==================== REBUILT GHL-STYLE AI ENGINE ====================

export type AIAdapterType = 'openai_compatible' | 'google_gemini' | 'anthropic';

export type AIProviderStatus = 'connected' | 'disconnected' | 'testing' | 'error' | 'disabled';

export interface AIDiscoveredModelCapabilities {
  chat: boolean | 'unknown';
  streaming: boolean | 'unknown';
  toolCalling: boolean | 'unknown';
  vision: boolean | 'unknown';
  structuredOutput: boolean | 'unknown';
  contextWindow?: number;
}

export interface AIDiscoveredModel {
  id: string;
  displayName: string;
  ownedBy?: string;
  capabilities: AIDiscoveredModelCapabilities;
  source: 'discovered' | 'manual';
  discoveredAt: string;
  working?: boolean;
  availabilityStatus?: 'working' | 'unavailable' | 'rate_limited' | 'non_chat' | 'untested';
  availabilityNote?: string;
  costTier?: 1 | 2 | 3 | 4 | 5;
  estimatedCostPer1MUsd?: number;
  inputCostPer1MUsd?: number;
  outputCostPer1MUsd?: number;
  pricingSource?: 'provider_api' | 'catalog' | 'inferred';
}

export interface AIProviderRecordPublic {
  id: string;
  tenantId: string;
  name: string;
  adapterType: AIAdapterType;
  providerLabel: string;
  baseUrl?: string;
  organizationId?: string;
  projectId?: string;
  enabled: boolean;
  isDefault: boolean;
  hasApiKey: boolean;
  maskedApiKey: string;
  defaultModel?: string;
  discoveredModels: AIDiscoveredModel[];
  workingModelsCount?: number;
  supportsModelDiscovery: boolean;
  status: AIProviderStatus;
  lastTestedAt?: string;
  lastError?: string;
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
  streamingEnabled: boolean;
  fallbackProviderId?: string;
  fallbackModel?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AIActionParameterSchema {
  type: 'object';
  properties: Record<
    string,
    {
      type: 'string' | 'number' | 'boolean' | 'array' | 'object';
      description: string;
      enum?: string[];
    }
  >;
  required?: string[];
}

export type AIActionCategory =
  | 'Contacts'
  | 'Conversations'
  | 'Communication'
  | 'Opportunities & Sales'
  | 'Appointments'
  | 'Tasks'
  | 'AI & Information'
  | 'Integrations';

export interface AIActionDefinitionPublic {
  id: string;
  internalName: string;
  displayName: string;
  description: string;
  category: AIActionCategory;
  inputSchema: AIActionParameterSchema;
  requiredParameters: string[];
  requiredPermissions: string[];
  enabled: boolean;
  available: boolean;
  unavailableReason?: string;
  sensitive?: boolean;
  tenantScope: 'global' | 'tenant';
  config?: Record<string, unknown>;
}

export interface AIActionExecutionRecord {
  id: string;
  tenantId: string;
  agentId: string;
  conversationId?: string;
  contactId?: string;
  actionId: string;
  actionName: string;
  idempotencyKey?: string;
  input: Record<string, unknown>;
  status: 'succeeded' | 'failed' | 'rejected' | 'duplicate';
  result?: Record<string, unknown>;
  error?: string;
  durationMs: number;
  createdAt: string;
}

export type AIErrorCategory =
  | 'auth_error'
  | 'model_unavailable'
  | 'rate_limit'
  | 'timeout'
  | 'kb_retrieval_error'
  | 'action_validation_error'
  | 'action_execution_error'
  | 'dispatch_error'
  | 'permission_denied'
  | 'unknown_error';

export interface AIExecutionLogRecord {
  id: string;
  tenantId: string;
  businessName?: string;
  agentId: string;
  agentName: string;
  contactId?: string;
  contactName?: string;
  conversationId?: string;
  incomingMessage: string;
  providerId?: string;
  providerName?: string;
  model: string;
  kbRetrievalStatus: 'skipped_casual' | 'hit' | 'no_match' | 'empty_kb' | 'error';
  kbSources: string[];
  actionsRequested: string[];
  actionsExecuted: Array<{
    actionId: string;
    status: string;
    durationMs: number;
    summary?: string;
  }>;
  replyPreview?: string;
  generationDurationMs: number;
  totalDurationMs: number;
  tokenUsage?: {
    promptTokens?: number;
    completionTokens?: number;
    thoughtTokens?: number;
    totalTokens?: number;
  };
  usedFallback?: boolean;
  errorCategory?: AIErrorCategory;
  errorMessage?: string;
  channel?: 'whatsapp_private' | 'whatsapp_group' | 'crm' | 'facebook_messenger' | 'instagram_direct';
  groupId?: string;
  groupName?: string;
  groupPolicy?: GroupPolicy;
  senderJid?: string;
  senderName?: string;
  qualifiedForAI?: boolean;
  outgoingStatus?: string;
  status: 'completed' | 'handed_off' | 'skipped' | 'failed';
  createdAt: string;
}

export type GroupPolicy = 'disabled' | 'monitor_only' | 'mention_only' | 'direct_question' | 'live_reply';

export interface GroupLiveReplyConfig {
  maxResponsesPerMinute: number;
  minDelayBetweenResponsesMs: number;
  maxConcurrentPerGroup: number;
  maxGroupContextMessages: number;
  maxProcessingDurationMs: number;
  cooldownSeconds: number;
  quoteOriginalMessage: boolean;
}

export interface GroupReplyQuoteTarget {
  externalMessageId: string;
  remoteJid: string;
  participantJid?: string;
  text?: string;
  fromMe?: boolean;
}

export interface GroupLiveReplyJob {
  id: string;
  tenantId: string;
  sessionId: string;
  agentId: string;
  conversationId: string;
  groupId: string;
  groupName?: string;
  messageId: string;
  externalMessageId: string;
  senderJid?: string;
  senderName: string;
  messageType: MessageType;
  content: string;
  transcription?: string;
  replyToMessageId?: string;
  quotedMessageContent?: string;
  quotedSenderJid?: string;
  quotedFromMe?: boolean;
  mentionedJids?: string[];
  sequenceNumber: number;
  status: 'pending' | 'processing' | 'completed' | 'skipped' | 'failed';
  attempts: number;
  maxAttempts: number;
  nextRunAt: string;
  lastError?: string;
  skipReason?: string;
  outgoingMessageId?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface GroupLiveReplyLogRecord {
  id: string;
  tenantId: string;
  sessionId: string;
  agentId?: string;
  conversationId: string;
  groupId: string;
  groupName?: string;
  externalMessageId: string;
  senderJid?: string;
  senderName: string;
  activePolicy: GroupPolicy;
  qualified: boolean;
  qualificationReason: string;
  aiStatus: 'skipped' | 'queued' | 'completed' | 'failed' | 'handed_off';
  model?: string;
  kbRetrievalStatus?: string;
  actionsExecuted?: Array<{ actionId: string; status: string; durationMs: number }>;
  outgoingStatus?: string;
  quotedSent?: boolean;
  processingLatencyMs: number;
  failureReason?: string;
  createdAt: string;
}

export type AIEnabledChannel =
  | 'whatsapp_private'
  | 'whatsapp_group'
  | 'crm'
  | 'facebook_messenger'
  | 'instagram_direct'
  | 'tiktok';

export interface AICustomAction {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  /** Optional mapping to a real backend registry handler (e.g. 'contact.add_tag', 'opportunity.create'). */
  actionType?: string;
  /** Natural-language condition describing when this action should run. */
  triggerCondition?: string;
  /** Custom instructions given to the AI for executing this action. */
  instructions?: string;
  config?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface AIAgentRuntimeConfig {
  agentId: string;
  providerId?: string;
  model?: string;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  streamingEnabled?: boolean;
  fallbackProviderId?: string;
  fallbackModel?: string;
  enabledChannels: AIEnabledChannel[];
  autoReplyEnabled: boolean;
  knowledgeDocIds: string[]; // empty = all tenant docs
  enabledActionIds: string[];
  /** Customizable per-agent actions (starts completely empty for new agents). */
  customActions?: AICustomAction[];
  /** Multi-rule human handover conditions (synced with agent.handoffRules; max 500 words total). */
  handoffRulesList?: string[];
  handoverMessage?: string;
  handoverAssignUserId?: string;
  stopAfterHandover: boolean;
  resumeAfterMinutes?: number;
  liveReplyConfig?: GroupLiveReplyConfig;
}

export type AIOperationalStatus = 'active' | 'paused' | 'disabled' | 'error';

export interface AIAutoReplyJob {
  id: string;
  tenantId: string;
  sessionId?: string;
  agentId: string;
  conversationId: string;
  contactId?: string;
  channel: 'whatsapp_private' | 'whatsapp_group';
  messageId: string;
  externalMessageId: string;
  idempotencyKey: string;
  senderJid?: string;
  senderName: string;
  senderType: Message['senderType'];
  messageType: MessageType;
  content: string;
  transcription?: string;
  hasMedia?: boolean;
  replyToMessageId?: string;
  quotedMessageContent?: string;
  quotedSenderJid?: string;
  quotedFromMe?: boolean;
  mentionedJids?: string[];
  quotedTarget?: GroupReplyQuoteTarget;
  ownAccountJid?: string;
  ownPhoneNumber?: string;
  sequenceNumber: number;
  status: 'pending' | 'processing' | 'completed' | 'skipped' | 'failed';
  attempts: number;
  maxAttempts: number;
  nextRunAt: string;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  lastError?: string;
  skipReason?: string;
  outgoingMessageId?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface AIAgentHealthEntry {
  agentId: string;
  agentName: string;
  persistedStatus: AIAgent['status'];
  effectiveStatus: AIOperationalStatus;
  autoReplyEnabled: boolean;
  enabledChannels: AIAgentRuntimeConfig['enabledChannels'];
  groupPolicy: GroupPolicy;
  providerReady: boolean;
  providerStatus?: AIProviderStatus;
  model?: string;
  issues: string[];
  lastSuccessfulExecutionAt?: string;
  lastReceivedEventAt?: string;
  lastError?: string;
  pendingJobs: number;
  processingJobs: number;
  failedJobs: number;
  totalRuns: number;
}

export interface AIHealthResponse {
  tenantId: string;
  overallStatus: AIOperationalStatus;
  workerHealth: {
    instanceId: string;
    aiStoreHydrated: boolean;
    autoReplyQueueHydrated: boolean;
    groupLiveReplyHydrated: boolean;
    lastSweepAt?: string;
    recoveredJobsOnBoot: number;
    whatsappConnected: boolean;
    whatsappSessionStatus?: WhatsAppSessionStatus;
  };
  hosting: {
    runtime: string;
    alwaysOnGuaranteed: boolean;
    warning?: string;
  };
  queueSummary: {
    pendingJobs: number;
    processingJobs: number;
    completedJobs: number;
    skippedJobs: number;
    failedJobs: number;
    groupPendingJobs: number;
    groupProcessingJobs: number;
    groupFailedJobs: number;
  };
  lastReceivedEventAt?: string;
  lastSuccessfulExecutionAt?: string;
  lastError?: string;
  agents: AIAgentHealthEntry[];
}

// ==================== GOOGLE WORKSPACE, CALENDAR & APPOINTMENT BOOKING ECOSYSTEM ====================

export type GoogleSyncDirection = 'none' | 'read_only' | 'write_only' | 'bidirectional';

export type AppointmentStatus =
  | 'pending'
  | 'confirmed'
  | 'rescheduled'
  | 'cancelled'
  | 'completed'
  | 'no_show';

export type AppointmentSource = 'internal' | 'public_booking' | 'google_sync' | 'workflow';

export type AppointmentSyncStatus = 'local_only' | 'synced' | 'pending' | 'conflict' | 'error';

export type BookingPageStatus = 'draft' | 'published';

export type ReminderChannel = 'whatsapp' | 'email' | 'facebook' | 'instagram';

export type ReminderStatus = 'pending' | 'sent' | 'cancelled' | 'failed' | 'skipped';

export type BookingCustomFieldType =
  | 'text'
  | 'textarea'
  | 'email'
  | 'phone'
  | 'number'
  | 'dropdown'
  | 'checkbox'
  | 'date';

export interface CalendarConnectionPublic {
  id: string;
  tenantId: string;
  userId?: string;
  connectionScope?: 'user' | 'tenant';
  provider: 'google';
  email?: string;
  displayName?: string;
  photoUrl?: string;
  status: 'connected' | 'disconnected' | 'needs_reauth' | 'error';
  authMode: 'offline_oauth' | 'browser_session' | 'none';
  hasRefreshToken: boolean;
  grantedScopes: string[];
  calendarAccessGranted: boolean;
  gmailAccessGranted: boolean;
  contactsAccessGranted: boolean;
  driveAccessGranted: boolean;
  contentFolderId?: string;
  contentFolderName?: string;
  tokenExpiresAt?: string;
  lastSyncAt?: string;
  lastError?: string;
  connectedAt?: string;
  updatedAt: string;
}

export interface DriveContentItem {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  category: StorageFileCategory;
  sizeBytes?: number;
  modifiedTime?: string;
  createdTime?: string;
  parents?: string[];
  webViewLink?: string;
  hasThumbnail?: boolean;
  previewUrl?: string;
  thumbnailUrl?: string;
  streamUrl?: string;
  width?: number;
  height?: number;
  durationMillis?: number;
  ownerUserId?: string;
  connectionScope?: 'user' | 'tenant';
  appProperties?: Record<string, string>;
}

export interface DriveConnectionStatus {
  connected: boolean;
  status: 'connected' | 'disconnected' | 'needs_reauth' | 'error';
  authMode: 'offline_oauth' | 'browser_session' | 'none';
  connectionScope: 'user' | 'tenant' | 'none';
  hasRefreshToken: boolean;
  schedulingReady: boolean;
  offlineOAuthConfigured: boolean;
  driveAccessGranted: boolean;
  needsReauth: boolean;
  email?: string;
  displayName?: string;
  photoUrl?: string;
  ownerUserId?: string;
  contentFolder?: { id: string; name: string } | null;
  lastError?: string;
}

export interface MarkaCalendar {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  color: string;
  timezone: string;
  isDefault: boolean;
  active: boolean;
  googleCalendarId?: string;
  googleCalendarSummary?: string;
  syncDirection: GoogleSyncDirection;
  syncEnabled: boolean;
  assignmentMode: 'manual' | 'round_robin_ready';
  roundRobinCursorUserId?: string;
  roundRobinUpdatedAt?: string;
  lastSyncAt?: string;
  lastSyncStatus?: 'idle' | 'ok' | 'error' | 'conflict';
  lastSyncError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BookingService {
  id: string;
  tenantId: string;
  calendarId: string;
  name: string;
  description?: string;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  price?: number;
  currency?: string;
  color: string;
  locationType: 'online' | 'phone' | 'in_person' | 'google_meet' | 'custom';
  locationValue?: string;
  active: boolean;
  reminderOffsetsMinutes: number[];
  reminderChannels: ReminderChannel[];
  createdAt: string;
  updatedAt: string;
}

export interface BookingCustomField {
  id: string;
  key: string;
  label: string;
  type: BookingCustomFieldType;
  required: boolean;
  placeholder?: string;
  options?: string[];
}

export interface BookingPageBranding {
  primaryColor: string;
  logoUrl?: string;
  coverImageUrl?: string;
  welcomeMessage?: string;
  confirmationMessage?: string;
  companyDisplayName?: string;
}

export interface BookingPagePolicies {
  cancellationNoticeHours: number;
  rescheduleAllowed: boolean;
  cancelAllowed: boolean;
  requireConfirmation: boolean;
  consentRequired: boolean;
  consentLabel?: string;
  spamHoneypotEnabled: boolean;
  cancellationPolicyText?: string;
  autoCreateGoogleEvent: boolean;
  autoCreateMeetLink: boolean;
}

export interface BookingPage {
  id: string;
  tenantId: string;
  tenantSlug: string;
  slug: string;
  title: string;
  subtitle?: string;
  description?: string;
  calendarId: string;
  serviceIds: string[];
  status: BookingPageStatus;
  timezone: string;
  language: 'en' | 'ar';
  branding: BookingPageBranding;
  customFields: BookingCustomField[];
  policies: BookingPagePolicies;
  totalBookings: number;
  createdAt: string;
  updatedAt: string;
}

export interface AvailabilityBreakRange {
  start: string; // HH:mm
  end: string; // HH:mm
}

export interface DayAvailabilityRule {
  dayOfWeek: number; // 0 = Sunday .. 6 = Saturday
  enabled: boolean;
  start: string; // HH:mm
  end: string; // HH:mm
  breaks: AvailabilityBreakRange[];
}

export interface AvailabilityDateOverride {
  date: string; // YYYY-MM-DD
  blocked: boolean;
  reason?: string;
  start?: string; // HH:mm
  end?: string; // HH:mm
  breaks?: AvailabilityBreakRange[];
}

export interface CalendarAvailability {
  id: string;
  tenantId: string;
  calendarId: string;
  userId?: string;
  timezone: string;
  weeklyRules: DayAvailabilityRule[];
  dateOverrides: AvailabilityDateOverride[];
  minNoticeMinutes: number;
  maxAdvanceDays: number;
  dailyBookingLimit: number; // 0 = unlimited
  slotIntervalMinutes: number;
  updatedAt: string;
}

export interface CalendarTeamMember {
  id: string;
  tenantId: string;
  calendarId: string;
  userId: string;
  name: string;
  email: string;
  role: string;
  active: boolean;
  weight: number;
  googleCalendarId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AppointmentConflictDetails {
  reason: string;
  detectedAt: string;
  localUpdatedAt: string;
  remoteUpdatedAt?: string;
  remoteStartTime?: string;
  remoteEndTime?: string;
  remoteSummary?: string;
}

export interface Appointment {
  id: string;
  tenantId: string;
  calendarId: string;
  serviceId?: string;
  bookingPageId?: string;
  contactId?: string;
  conversationId?: string;
  assignedUserId?: string;
  title: string;
  description?: string;
  startTime: string; // ISO UTC
  endTime: string; // ISO UTC
  timezone: string;
  status: AppointmentStatus;
  attendeeName: string;
  attendeeEmail?: string;
  attendeePhone?: string;
  customResponses?: Record<string, string | boolean | number>;
  location?: string;
  meetLink?: string;
  source: AppointmentSource;
  externalGoogleEventId?: string;
  externalGoogleCalendarId?: string;
  externalGoogleEtag?: string;
  syncStatus: AppointmentSyncStatus;
  syncError?: string;
  syncVersion?: number;
  lastUpdatedBy?: 'marka' | 'google';
  lastSyncedAt?: string;
  conflictDetails?: AppointmentConflictDetails;
  cancelReason?: string;
  archivedAt?: string;
  notes?: string;
  reminderOffsetsMinutes: number[];
  reminderChannels: ReminderChannel[];
  idempotencyKey?: string;
  rescheduleCount: number;
  publicManageUrl?: string;
  rescheduleUrl?: string;
  cancelUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CalendarExternalEvent {
  id: string;
  tenantId: string;
  calendarId: string;
  googleCalendarId: string;
  externalEventId: string;
  etag?: string;
  summary: string;
  description?: string;
  startTime: string; // ISO UTC
  endTime: string; // ISO UTC
  isAllDay: boolean;
  status: 'confirmed' | 'tentative' | 'cancelled';
  transparency?: 'opaque' | 'transparent';
  htmlLink?: string;
  hangoutLink?: string;
  originAppointmentId?: string;
  updatedAtRemote?: string;
  syncedAt: string;
}

export interface CalendarSyncState {
  id: string;
  tenantId: string;
  resourceType: 'google_calendar' | 'gmail' | 'google_contacts';
  resourceKey: string;
  syncToken?: string;
  historyId?: string;
  lastSyncedAt?: string;
  lastFullSyncAt?: string;
  status: 'idle' | 'syncing' | 'ok' | 'error';
  errorCount: number;
  lastError?: string;
  updatedAt: string;
}

export interface CalendarWebhookChannel {
  id: string;
  tenantId: string;
  calendarId: string;
  googleCalendarId: string;
  resourceId?: string;
  address: string;
  expiration: string;
  active: boolean;
  lastNotifiedAt?: string;
  createdAt: string;
}

export interface AppointmentReminder {
  id: string;
  tenantId: string;
  appointmentId: string;
  channel: ReminderChannel;
  offsetMinutes: number;
  scheduledFor: string;
  status: ReminderStatus;
  attempts: number;
  maxAttempts: number;
  dedupeKey: string;
  lastError?: string;
  sentAt?: string;
  messagePreview?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CalendarSyncLog {
  id: string;
  tenantId: string;
  category: 'calendar_sync' | 'webhook' | 'reminder' | 'gmail' | 'contacts' | 'booking' | 'oauth';
  status: 'ok' | 'error' | 'skipped' | 'conflict';
  message: string;
  entityId?: string;
  details?: Record<string, unknown>;
  createdAt: string;
}

export interface AvailableTimeSlot {
  startTime: string; // ISO UTC
  endTime: string; // ISO UTC
  label: string; // formatted in requested timezone
  availableMemberIds?: string[];
}

export interface PublicBookingPageResponse {
  page: BookingPage;
  tenantName: string;
  tenantLogoUrl?: string;
  services: BookingService[];
  calendarName: string;
  timezone: string;
}

export interface GmailAttachmentMeta {
  attachmentId?: string;
  filename: string;
  mimeType: string;
  size: number;
}

export interface GmailAttachmentInput {
  filename: string;
  mimeType: string;
  contentBase64: string;
  size?: number;
}

export interface GmailMessageDetail {
  id: string;
  threadId: string;
  labelIds: string[];
  isUnread: boolean;
  subject: string;
  from: string;
  fromEmail: string;
  to: string;
  cc?: string;
  bcc?: string;
  date: string;
  messageIdHeader?: string;
  referencesHeader?: string;
  snippet: string;
  bodyText: string;
  bodyHtmlSanitized?: string;
  attachments: GmailAttachmentMeta[];
  contactId?: string;
  contactName?: string;
}

export interface GmailThreadSummary {
  threadId: string;
  subject: string;
  from: string;
  fromEmail: string;
  snippet: string;
  lastDate: string;
  messageCount: number;
  isUnread: boolean;
  labelIds: string[];
  hasAttachments: boolean;
  contactId?: string;
  contactName?: string;
}

export interface GoogleContactEntry {
  resourceName: string;
  etag?: string;
  name: string;
  email: string;
  phone: string;
  organization: string;
  jobTitle?: string;
  photoUrl?: string;
  linkedContactId?: string;
  duplicateMatch?: {
    contactId: string;
    contactName: string;
    matchedBy: 'google_id' | 'email' | 'phone';
  };
  deleted?: boolean;
  syncStatus?: 'linked' | 'new' | 'duplicate' | 'conflict' | 'remote_deleted';
}

export interface GoogleContactLinkRecord {
  id: string;
  tenantId: string;
  contactId: string;
  googleResourceName: string;
  googleEtag?: string;
  normalizedEmail?: string;
  normalizedPhone?: string;
  lastSyncedAt: string;
  lastDirection: 'import' | 'push' | 'sync';
  status: 'linked' | 'conflict' | 'error' | 'remote_deleted';
  lastError?: string;
}

export interface GoogleCalendarSummaryItem {
  id: string;
  summary: string;
  description?: string;
  timeZone?: string;
  primary?: boolean;
  accessRole?: string;
  backgroundColor?: string;
}

export interface CalendarEcosystemOverview {
  todayCount: number;
  upcomingCount: number;
  pendingCount: number;
  completedCount: number;
  cancelledCount: number;
  noShowCount: number;
  activeBookingPages: number;
  activeServices: number;
  syncedCalendarsCount: number;
  conflictCount: number;
  pendingRemindersCount: number;
  failedRemindersCount: number;
  connection: CalendarConnectionPublic | null;
  upcomingAppointments: Appointment[];
  recentLogs: CalendarSyncLog[];
}

// ==================== CENTRAL STORAGE, MEDIA LIBRARY & DRIVE SYNC ====================

export type StorageSectionKey =
  | 'all'
  | 'my_files'
  | 'shared'
  | 'recent'
  | 'starred'
  | 'trash'
  | 'drive'
  | 'knowledge'
  | 'media';

export type StorageFileCategory =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'text'
  | 'archive'
  | 'other';

export type StorageDriveSyncDirection = 'bidirectional' | 'marka_to_drive' | 'drive_to_marka';
export type StorageDriveSyncStatus = 'none' | 'pending' | 'synced' | 'error' | 'conflict' | 'remote_deleted';

export interface StorageFolderRecord {
  id: string;
  tenantId: string;
  name: string;
  parentId: string | null;
  visibility: 'private' | 'shared';
  ownerUserId: string;
  ownerName: string;
  color?: string;
  driveFolderId?: string;
  driveSyncEnabled: boolean;
  driveSyncDirection?: StorageDriveSyncDirection;
  driveSyncStatus?: StorageDriveSyncStatus;
  trashedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StorageUsageReference {
  module: 'social_post' | 'scheduled_campaign' | 'message' | 'snippet' | 'knowledge_base' | 'workflow' | 'email';
  entityId: string;
  label: string;
  detail?: string;
}

export interface StorageFileRecord {
  id: string;
  tenantId: string;
  folderId: string | null;
  name: string;
  originalName: string;
  mimeType: string;
  extension: string;
  category: StorageFileCategory;
  sizeBytes: number;
  sha256: string;
  provider: 'local' | 'postgres' | 'google_drive';
  storageKey?: string;
  visibility: 'private' | 'shared';
  ownerUserId: string;
  ownerName: string;
  starredByUserIds: string[];
  description?: string;
  tags: string[];
  isKnowledgeSource: boolean;
  version: number;
  driveFileId?: string;
  driveParentId?: string;
  driveWebViewLink?: string;
  driveModifiedTime?: string;
  driveSyncStatus: StorageDriveSyncStatus;
  driveSyncError?: string;
  lastSyncedAt?: string;
  trashedAt?: string;
  deletedAt?: string;
  createdAt: string;
  updatedAt: string;
  usageReferences?: StorageUsageReference[];
  usageCount?: number;
  previewUrl?: string;
  downloadUrl?: string;
}

export interface StorageDriveSyncConfig {
  tenantId: string;
  enabled: boolean;
  direction: StorageDriveSyncDirection;
  rootDriveFolderId?: string;
  rootDriveFolderName?: string;
  syncedFolderIds: string[];
  deletionPolicy: 'keep_remote' | 'trash_remote';
  changePageToken?: string;
  lastSyncAt?: string;
  lastSyncStatus?: 'idle' | 'ok' | 'error' | 'conflict';
  lastError?: string;
  updatedAt: string;
}

export interface StorageDriveSyncJob {
  id: string;
  tenantId: string;
  type: 'push_file' | 'push_folder' | 'rename_move_file' | 'trash_file' | 'pull_changes';
  entityId: string;
  payload?: Record<string, unknown>;
  status: 'pending' | 'processing' | 'done' | 'failed';
  attempts: number;
  maxAttempts: number;
  nextRunAt: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StorageDriveConflictRecord {
  id: string;
  tenantId: string;
  fileId: string;
  driveFileId: string;
  localName: string;
  remoteName: string;
  localModifiedAt: string;
  remoteModifiedAt: string;
  status: 'open' | 'resolved';
  resolution?: 'keep_local' | 'keep_remote';
  createdAt: string;
  resolvedAt?: string;
}

export interface StorageOverviewResponse {
  totalFiles: number;
  totalFolders: number;
  totalBytes: number;
  quotaBytes: number;
  countsBySection: Record<StorageSectionKey, number>;
  countsByCategory: Record<string, number>;
  driveConfig: StorageDriveSyncConfig;
  openConflictsCount: number;
  pendingJobsCount: number;
  googleConnected: boolean;
  googleEmail?: string;
}

// ==================== STRUCTURED AI KNOWLEDGE BASE ====================

export type StructuredColumnSemanticField =
  | 'ignore'
  | 'name'
  | 'sku'
  | 'description'
  | 'price'
  | 'currency'
  | 'category'
  | 'stock'
  | 'availability'
  | 'variants'
  | 'attributes'
  | 'custom';

export interface SpreadsheetSheetPreview {
  name: string;
  rowCount: number;
  headerRowIndex: number;
  headers: string[];
  sampleRows: Array<Record<string, string>>;
  suggestedMapping: Record<string, StructuredColumnSemanticField>;
  missingValueCounts: Record<string, number>;
  duplicateKeyCount: number;
  warnings: string[];
}

export interface SpreadsheetPreviewResult {
  fileName: string;
  storageFileId?: string;
  fileType: 'xlsx' | 'csv' | 'xls' | 'txt' | 'pdf' | 'docx';
  sheets: SpreadsheetSheetPreview[];
  textPreview?: string;
  error?: string;
}

export interface StructuredKnowledgeDataset {
  id: string;
  tenantId: string;
  docId: string;
  name: string;
  fileName: string;
  storageFileId?: string;
  sourceType: 'XLSX' | 'CSV' | 'XLS';
  sheetNames: string[];
  columnMapping: Record<string, { field: StructuredColumnSemanticField; customLabel?: string }>;
  defaultCurrency?: string;
  version: number;
  recordsCount: number;
  active: boolean;
  authorizedAgentIds: string[];
  validationWarnings: string[];
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StructuredKnowledgeRecord {
  id: string;
  tenantId: string;
  datasetId: string;
  recordKey: string;
  sheetName: string;
  name: string;
  sku?: string;
  description?: string;
  price?: number | null;
  priceRaw?: string;
  currency?: string;
  category?: string;
  stock?: number | null;
  stockRaw?: string;
  availability?: string;
  variants?: string;
  attributes: Record<string, string>;
  rawFields: Record<string, string>;
  updatedAt: string;
}

// =============================================================================
// SALES & REVENUE ENGINE TYPES
// =============================================================================

export type SalesProductKind = 'product' | 'service';

export interface SalesProduct {
  id: string;
  tenantId: string;
  name: string;
  sku?: string;
  kind: SalesProductKind;
  description?: string;
  price: number;
  currency: string;
  taxRate?: number;
  category?: string;
  imageUrl?: string;
  storageFileId?: string;
  active: boolean;
  linkedKnowledgeDocId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SalesLineItem {
  id: string;
  productId?: string;
  name: string;
  description?: string;
  quantity: number;
  unitPrice: number;
  taxRate?: number;
  total: number;
}

export type SalesQuoteStatus = 'draft' | 'sent' | 'accepted' | 'rejected' | 'expired' | 'converted';

export interface SalesQuote {
  id: string;
  tenantId: string;
  quoteNumber: string;
  contactId?: string;
  contactName: string;
  contactEmail?: string;
  contactPhone?: string;
  opportunityId?: string;
  assignedUserId?: string;
  title: string;
  currency: string;
  items: SalesLineItem[];
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  total: number;
  notes?: string;
  validUntil?: string;
  status: SalesQuoteStatus;
  convertedInvoiceId?: string;
  sentAt?: string;
  acceptedAt?: string;
  createdByUserId?: string;
  createdAt: string;
  updatedAt: string;
}

export type SalesInvoiceStatus = 'draft' | 'sent' | 'partially_paid' | 'paid' | 'overdue' | 'void';

export interface SalesInvoice {
  id: string;
  tenantId: string;
  invoiceNumber: string;
  quoteId?: string;
  contactId?: string;
  contactName: string;
  contactEmail?: string;
  contactPhone?: string;
  opportunityId?: string;
  assignedUserId?: string;
  title: string;
  currency: string;
  items: SalesLineItem[];
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  total: number;
  amountPaid: number;
  amountDue: number;
  notes?: string;
  dueDate?: string;
  status: SalesInvoiceStatus;
  paymentLinkUrl?: string;
  paymentProvider?: 'stripe' | 'manual';
  paymentSessionId?: string;
  sentAt?: string;
  paidAt?: string;
  createdByUserId?: string;
  createdAt: string;
  updatedAt: string;
}

export type SalesPaymentMethod = 'manual_cash' | 'manual_bank' | 'manual_card' | 'stripe' | 'other';
export type SalesPaymentStatus = 'pending' | 'succeeded' | 'failed' | 'refunded';

export interface SalesPaymentRecord {
  id: string;
  tenantId: string;
  invoiceId: string;
  amount: number;
  currency: string;
  method: SalesPaymentMethod;
  provider: 'manual' | 'stripe';
  status: SalesPaymentStatus;
  externalPaymentId?: string;
  reference?: string;
  notes?: string;
  verifiedByWebhook: boolean;
  recordedByUserId?: string;
  paidAt: string;
  createdAt: string;
}

export interface SalesRevenueSeriesPoint {
  date: string;
  collected: number;
  invoiced: number;
  wonDeals: number;
}

export interface SalesRevenueOverview {
  currency: string;
  totalSales: number;
  collectedRevenue: number;
  expectedRevenue: number;
  outstandingInvoicesAmount: number;
  outstandingInvoicesCount: number;
  overdueInvoicesCount: number;
  openPipelineValue: number;
  wonOpportunitiesCount: number;
  lostOpportunitiesCount: number;
  conversionRate: number;
  averageDealValue: number;
  revenueOverTime: SalesRevenueSeriesPoint[];
  revenueBySource: Array<{ source: string; revenue: number; count: number }>;
  revenueByMember: Array<{ userId: string; name: string; wonRevenue: number; wonCount: number; collected: number }>;
  stripeConfigured: boolean;
}

// =============================================================================
// TEAM OPERATING SYSTEM TYPES
// =============================================================================

export interface TeamTaskNote {
  id: string;
  tenantId: string;
  taskId: string;
  authorUserId: string;
  authorName: string;
  body: string;
  mentionedUserIds: string[];
  internalOnly: true;
  createdAt: string;
}

export interface TeamActivityLogEntry {
  id: string;
  tenantId: string;
  entityType: 'task' | 'opportunity' | 'quote' | 'invoice' | 'appointment';
  entityId: string;
  actorUserId?: string;
  actorName: string;
  action: string;
  summary: string;
  createdAt: string;
}

export type TeamNotificationType =
  | 'task_assigned'
  | 'task_overdue'
  | 'task_completed'
  | 'mention'
  | 'booking_assigned'
  | 'opportunity_won'
  | 'invoice_overdue'
  | 'payment_received'
  | 'automation_alert';

export interface TeamNotification {
  id: string;
  tenantId: string;
  userId: string;
  type: TeamNotificationType;
  title: string;
  message: string;
  entityType?: string;
  entityId?: string;
  readAt?: string;
  createdAt: string;
}

export interface TeamMemberPerformance {
  userId: string;
  name: string;
  email: string;
  role: string;
  active: boolean;
  assignedTasksCount: number;
  completedTasksCount: number;
  overdueTasksCount: number;
  opportunitiesCount: number;
  wonOpportunitiesCount: number;
  wonRevenue: number;
  appointmentsCount: number;
  averageResponseMinutes: number | null;
}

// ==================== UNIFIED NOTIFICATION CENTER ====================

export type NotificationCategory = 'business' | 'team' | 'system' | 'billing' | 'updates';

export type NotificationFilterKey =
  | 'all'
  | 'unread'
  | 'read'
  | 'important'
  | NotificationCategory;

export type NotificationPriority = 'low' | 'normal' | 'high' | 'urgent';

export type NotificationSourceModule =
  | 'conversations'
  | 'contacts'
  | 'sales'
  | 'calendar'
  | 'team'
  | 'social'
  | 'automation'
  | 'billing'
  | 'owner'
  | 'platform'
  | 'system';

export type NotificationEntityType =
  | 'conversation'
  | 'contact'
  | 'opportunity'
  | 'quote'
  | 'invoice'
  | 'payment'
  | 'appointment'
  | 'task'
  | 'social_post'
  | 'social_account'
  | 'workflow'
  | 'subscription'
  | 'announcement'
  | 'settings';

export interface UnifiedNotification {
  id: string;
  tenantId: string;
  userId: string;
  eventType: string;
  sourceModule: NotificationSourceModule;
  category: NotificationCategory;
  priority: NotificationPriority;
  important: boolean;
  title: string;
  message: string;
  entityType?: NotificationEntityType;
  entityId?: string;
  actionPage?: string;
  actionUrl?: string;
  actorName?: string;
  dedupeKey?: string;
  isAnnouncement?: boolean;
  announcementId?: string;
  announcementScope?: 'tenant' | 'platform';
  createdAt: string;
  readAt?: string;
  dismissedAt?: string;
}

export interface NotificationCategoryPrefs {
  inApp: boolean;
  email: boolean;
}

export type NotificationMutePreset = '1h' | '8h' | '20h' | 'indefinite' | 'off';

export interface NotificationPreferences {
  tenantId: string;
  userId: string;
  inAppEnabled: boolean;
  emailEnabled: boolean;
  soundEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string; // HH:mm
  quietHoursEnd: string;   // HH:mm
  /** ISO UTC timestamp until temporary mute expires. Null/undefined when no timed mute is active. */
  mutedUntil?: string | null;
  /** True when user muted notifications until manually re-enabled. */
  muteIndefinite?: boolean;
  categories: Record<NotificationCategory, NotificationCategoryPrefs>;
  updatedAt: string;
}

export type OwnerAnnouncementTargetType = 'user' | 'users' | 'team' | 'role' | 'all_users';
export type PlatformAnnouncementTargetType = 'all_tenants' | 'tenants' | 'users' | 'plans';

export interface NotificationAnnouncement {
  id: string;
  scope: 'tenant' | 'platform';
  tenantId?: string;
  title: string;
  message: string;
  category: NotificationCategory;
  priority: NotificationPriority;
  targetType: OwnerAnnouncementTargetType | PlatformAnnouncementTargetType;
  targetIds: string[];
  actionPage?: string;
  actionUrl?: string;
  createdByUserId: string;
  createdByName: string;
  scheduledFor?: string;
  status: 'scheduled' | 'sent' | 'cancelled';
  recipientCount: number;
  createdAt: string;
  sentAt?: string;
}

export interface NotificationCounts {
  all: number;
  unread: number;
  read: number;
  important: number;
  business: number;
  team: number;
  system: number;
  billing: number;
  updates: number;
}

export interface NotificationListResponse {
  items: UnifiedNotification[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  unreadCount: number;
  counts: NotificationCounts;
}

// ==================== MANUAL SAAS SUBSCRIPTION PLANS & ENTITLEMENTS ====================

export type SubscriptionPlanId = 'starter' | 'pro' | 'ultra';

export type SubscriptionStatus = 'ACTIVE' | 'EXPIRED' | 'SUSPENDED';

export type SubscriptionResourceKey =
  | 'teamMembers'
  | 'activeWorkflows'
  | 'monthlyExecutions'
  | 'connectedSocialAccounts'
  | 'pipelines'
  | 'bookingPages'
  | 'aiSystemPromptWords'
  | 'aiActions';

export interface SubscriptionPlanLimits {
  teamMembers: number;
  activeWorkflows: number;
  monthlyExecutions: number;
  connectedSocialAccounts: number;
  pipelines: number;
  bookingPages: number;
  aiSystemPromptWords: number;
  aiActions: number;
}

export interface SubscriptionUnlimitedFeature {
  key: string;
  labelEn: string;
  labelAr: string;
}

export interface SubscriptionPlanConfig {
  id: SubscriptionPlanId;
  name: string;
  labelAr: string;
  usdPriceMonthly: number;
  egpPriceMonthly: number;
  descriptionEn: string;
  descriptionAr: string;
  limits: SubscriptionPlanLimits;
  unlimitedFeatures: SubscriptionUnlimitedFeature[];
}

export interface TenantSubscriptionRecord {
  tenantId: string;
  planId: SubscriptionPlanId;
  status: SubscriptionStatus;
  startDate: string;
  expirationDate: string;
  adminNotes?: string;
  assignedByUserId?: string;
  assignedByName?: string;
  updatedAt: string;
  createdAt: string;
}

export interface SubscriptionResourceMetric {
  used: number;
  limit: number;
  remaining: number;
  overLimit: boolean;
  overBy: number;
}

export interface SubscriptionCycleInfo {
  cycleKey: string;
  cycleStart: string;
  cycleEnd: string;
  queuedAutomations: number;
}

export interface SubscriptionUsageSummary {
  teamMembers: SubscriptionResourceMetric;
  activeWorkflows: SubscriptionResourceMetric;
  monthlyExecutions: SubscriptionResourceMetric;
  connectedSocialAccounts: SubscriptionResourceMetric;
  pipelines: SubscriptionResourceMetric;
  bookingPages: SubscriptionResourceMetric;
  aiSystemPromptWords: SubscriptionResourceMetric;
  aiActions: SubscriptionResourceMetric;
  cycle: SubscriptionCycleInfo;
}

export interface DowngradeCompatibilityItem {
  resource: SubscriptionResourceKey;
  labelEn: string;
  labelAr: string;
  currentUsed: number;
  targetLimit: number;
  overBy: number;
}

export interface DowngradeCompatibilityReport {
  compatible: boolean;
  targetPlanId: SubscriptionPlanId;
  warnings: DowngradeCompatibilityItem[];
}

export interface SubscriptionEntitlementSnapshot {
  tenantId: string;
  workspaceName?: string;
  plan: SubscriptionPlanConfig;
  subscription: TenantSubscriptionRecord;
  effectiveStatus: SubscriptionStatus;
  isExpired: boolean;
  isSuspended: boolean;
  isActive: boolean;
  daysRemaining: number;
  usage: SubscriptionUsageSummary;
  overLimitResources: SubscriptionResourceKey[];
  hasOverLimit: boolean;
  unlimitedFeatures: SubscriptionUnlimitedFeature[];
}

export type SubscriptionAuditOperationType =
  | 'assign_plan'
  | 'change_plan'
  | 'update_dates'
  | 'extend'
  | 'suspend'
  | 'reactivate'
  | 'update_note'
  | 'update_pricing'
  | 'auto_expire'
  | 'initial_setup';

export interface SubscriptionAuditLogEntry {
  id: string;
  operationType: SubscriptionAuditOperationType;
  tenantId: string;
  workspaceName: string;
  previousPlan?: SubscriptionPlanId;
  newPlan?: SubscriptionPlanId;
  previousStatus?: SubscriptionStatus;
  newStatus?: SubscriptionStatus;
  startDate?: string;
  expirationDate?: string;
  adminUserId: string;
  adminName: string;
  adminRole: string;
  note?: string;
  timestamp: string;
}

