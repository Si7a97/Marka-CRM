import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// --- Core Tenant & Account Hierarchy ---

export const tenants = pgTable(
  'tenants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    industry: text('industry').notNull(),
    status: text('status').notNull(),
    plan: text('plan').notNull(),
    aiActionLimit: integer('ai_action_limit'),
    timezone: text('timezone').notNull(),
    currency: text('currency').notNull(),
    parentType: text('parent_type'),
    subOwnerId: text('sub_owner_id'),
    logoUrl: text('logo_url'),
    description: text('description'),
    contactEmail: text('contact_email'),
    contactPhone: text('contact_phone'),
    website: text('website'),
    address: text('address'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('tenants_slug_uidx').on(t.slug), index('tenants_sub_owner_idx').on(t.subOwnerId)]
);

export const ownerProfile = pgTable('owner_profile', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  phone: text('phone').notNull(),
  phoneLocked: boolean('phone_locked').notNull().default(false),
  updatedAt: text('updated_at').notNull(),
  pendingChangeJson: jsonb('pending_change_json'),
  pendingChallengeJson: jsonb('pending_challenge_json'),
});

export const authBootstrap = pgTable('auth_bootstrap', {
  id: text('id').primaryKey(), // always 'singleton'
  locked: boolean('locked').notNull().default(false),
  claimedAt: text('claimed_at'),
  rootOwnerUserId: text('root_owner_user_id'),
});

export const subOwners = pgTable(
  'sub_owners',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    phone: text('phone').notNull(),
    companyName: text('company_name').notNull(),
    status: text('status').notNull(),
    plan: text('plan').notNull(),
    maxBusinesses: integer('max_businesses').notNull(),
    monthlyPriceUsd: doublePrecision('monthly_price_usd').notNull(),
    billingCycle: text('billing_cycle').notNull(),
    renewalDate: text('renewal_date').notNull(),
    permissionsJson: jsonb('permissions_json').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('sub_owners_email_uidx').on(t.email)]
);

export const accountAdmins = pgTable(
  'account_admins',
  {
    id: text('id').primaryKey(),
    scopeType: text('scope_type').notNull(),
    scopeId: text('scope_id').notNull(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    phone: text('phone'),
    title: text('title').notNull(),
    status: text('status').notNull(),
    createdByName: text('created_by_name').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('account_admins_scope_idx').on(t.scopeType, t.scopeId)]
);

export const authUsers = pgTable(
  'auth_users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    passwordSalt: text('password_salt').notNull(),
    passwordSet: boolean('password_set').notNull().default(true),
    firebaseUid: text('firebase_uid'),
    phone: text('phone'),
    phoneVerified: boolean('phone_verified').notNull().default(false),
    role: text('role').notNull(),
    actorRole: text('actor_role').notNull(),
    tenantId: text('tenant_id').notNull(),
    allowedTenantIdsJson: jsonb('allowed_tenant_ids_json').notNull(),
    platformScope: text('platform_scope').notNull(),
    subOwnerId: text('sub_owner_id'),
    teamUserId: text('team_user_id'),
    avatarUrl: text('avatar_url'),
    status: text('status').notNull(),
    activatedAt: text('activated_at'),
    lastLoginAt: text('last_login_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('auth_users_email_uidx').on(t.email),
    uniqueIndex('auth_users_firebase_uid_uidx').on(t.firebaseUid),
    index('auth_users_tenant_idx').on(t.tenantId),
    index('auth_users_scope_idx').on(t.platformScope, t.actorRole),
    index('auth_users_phone_idx').on(t.phone),
  ]
);

export const authIdentities = pgTable(
  'auth_identities',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(), // 'password' | 'google'
    providerSubject: text('provider_subject').notNull(),
    providerEmail: text('provider_email').notNull(),
    emailVerified: boolean('email_verified').notNull().default(false),
    linkedAt: text('linked_at').notNull(),
    lastUsedAt: text('last_used_at'),
  },
  (t) => [
    uniqueIndex('auth_identities_provider_subject_uidx').on(t.provider, t.providerSubject),
    uniqueIndex('auth_identities_user_provider_uidx').on(t.userId, t.provider),
    index('auth_identities_user_idx').on(t.userId),
  ]
);

export const userInvitations = pgTable(
  'user_invitations',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    tenantId: text('tenant_id').notNull(),
    email: text('email').notNull(),
    tokenHash: text('token_hash').notNull(),
    status: text('status').notNull(), // 'pending' | 'accepted' | 'revoked' | 'expired'
    expiresAt: text('expires_at').notNull(),
    createdByUserId: text('created_by_user_id').notNull(),
    createdByName: text('created_by_name').notNull(),
    sentVia: text('sent_via').notNull().default('none'),
    deliveryStatus: text('delivery_status').notNull().default('not_configured'),
    createdAt: text('created_at').notNull(),
    lastSentAt: text('last_sent_at'),
    acceptedAt: text('accepted_at'),
    revokedAt: text('revoked_at'),
  },
  (t) => [
    uniqueIndex('user_invitations_token_hash_uidx').on(t.tokenHash),
    index('user_invitations_user_idx').on(t.userId),
    index('user_invitations_email_idx').on(t.email),
    index('user_invitations_tenant_idx').on(t.tenantId),
  ]
);

export const passwordRecoveryCodes = pgTable(
  'password_recovery_codes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(), // 'email' | 'sms'
    destinationHash: text('destination_hash').notNull(),
    codeHash: text('code_hash').notNull(),
    codeSalt: text('code_salt').notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    status: text('status').notNull(), // 'pending' | 'verified' | 'consumed' | 'invalidated' | 'expired'
    resetTokenHash: text('reset_token_hash'),
    expiresAt: text('expires_at').notNull(),
    resetExpiresAt: text('reset_expires_at'),
    createdAt: text('created_at').notNull(),
    consumedAt: text('consumed_at'),
    ipAddress: text('ip_address'),
  },
  (t) => [
    index('password_recovery_user_idx').on(t.userId),
    index('password_recovery_dest_idx').on(t.destinationHash),
    uniqueIndex('password_recovery_reset_token_uidx').on(t.resetTokenHash),
  ]
);

export const phoneVerificationCodes = pgTable(
  'phone_verification_codes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    phone: text('phone').notNull(),
    codeHash: text('code_hash').notNull(),
    codeSalt: text('code_salt').notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    status: text('status').notNull(), // 'pending' | 'verified' | 'expired' | 'invalidated'
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull(),
    verifiedAt: text('verified_at'),
  },
  (t) => [index('phone_verification_user_idx').on(t.userId)]
);

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    activeTenantId: text('active_tenant_id').notNull(),
    role: text('role').notNull(),
    actorRole: text('actor_role').notNull(),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
    lastUsedAt: text('last_used_at'),
  },
  (t) => [
    uniqueIndex('auth_sessions_token_hash_uidx').on(t.tokenHash),
    index('auth_sessions_user_idx').on(t.userId),
  ]
);

export const teamUsers = pgTable(
  'team_users',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    email: text('email').notNull(),
    role: text('role').notNull(),
    title: text('title').notNull(),
    avatarUrl: text('avatar_url'),
    status: text('status').notNull(),
    activeConversations: integer('active_conversations').notNull().default(0),
    avgResponseMinutes: doublePrecision('avg_response_minutes').notNull().default(0),
  },
  (t) => [index('team_users_tenant_idx').on(t.tenantId)]
);

// --- WhatsApp Sessions & Encrypted Baileys Credentials ---

export const whatsappSessions = pgTable(
  'whatsapp_sessions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    phoneNumber: text('phone_number').notNull(),
    displayName: text('display_name').notNull(),
    status: text('status').notNull(),
    library: text('library').notNull(),
    workerId: text('worker_id').notNull(),
    credentialsEncrypted: boolean('credentials_encrypted').notNull().default(true),
    credentialEncryptionStatus: text('credential_encryption_status'),
    connectedAt: text('connected_at'),
    lastSeenAt: text('last_seen_at').notNull(),
    qrPayload: text('qr_payload'),
    qrImageDataUrl: text('qr_image_data_url'),
    pairingCode: text('pairing_code'),
    isLiveSession: boolean('is_live_session'),
    lastError: text('last_error'),
    messagesToday: integer('messages_today').notNull().default(0),
    reconnectAttempts: integer('reconnect_attempts').notNull().default(0),
    historySyncJson: jsonb('history_sync_json'),
    sharedWithCount: integer('shared_with_count'),
    canManageSession: boolean('can_manage_session'),
    linkedByName: text('linked_by_name'),
  },
  (t) => [uniqueIndex('whatsapp_sessions_tenant_uidx').on(t.tenantId)]
);

/**
 * Durable AES-256-GCM encrypted Baileys auth-state storage.
 * Stores ONLY encrypted envelopes produced by server/credentialCrypto.ts.
 * Primary key (tenant_id, key_name, is_backup) ensures atomic per-key updates & backup copy preservation.
 */
export const whatsappAuthCredentials = pgTable(
  'whatsapp_auth_credentials',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    keyName: text('key_name').notNull(),
    isBackup: boolean('is_backup').notNull().default(false),
    envelopeJson: text('envelope_json').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.keyName, t.isBackup] }),
    index('wa_auth_creds_tenant_idx').on(t.tenantId),
  ]
);

// --- CRM Metadata & Entities ---

export const tags = pgTable(
  'tags',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').notNull(),
  },
  (t) => [index('tags_tenant_idx').on(t.tenantId)]
);

export const customFields = pgTable(
  'custom_fields',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    entityType: text('entity_type').notNull(),
    name: text('name').notNull(),
    key: text('key').notNull(),
    fieldType: text('field_type').notNull(),
    optionsJson: jsonb('options_json'),
  },
  (t) => [index('custom_fields_tenant_idx').on(t.tenantId)]
);

export const contacts = pgTable(
  'contacts',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    nameLocked: boolean('name_locked'),
    whatsappName: text('whatsapp_name'),
    pushName: text('push_name'),
    verifiedBusinessName: text('verified_business_name'),
    phone: text('phone').notNull(),
    isLidOnly: boolean('is_lid_only'),
    secondaryPhone: text('secondary_phone'),
    whatsappId: text('whatsapp_id').notNull(),
    whatsappAvatarUpdatedAt: text('whatsapp_avatar_updated_at'),
    email: text('email'),
    company: text('company'),
    jobTitle: text('job_title'),
    city: text('city'),
    country: text('country'),
    address: text('address'),
    website: text('website'),
    language: text('language'),
    budget: text('budget'),
    leadStatus: text('lead_status'),
    preferredContactTime: text('preferred_contact_time'),
    birthday: text('birthday'),
    notes: text('notes'),
    source: text('source').notNull(),
    assignedUserId: text('assigned_user_id'),
    avatarUrl: text('avatar_url'),
    tagsJson: jsonb('tags_json').notNull(),
    customFieldsJson: jsonb('custom_fields_json').notNull(),
    createdAt: text('created_at').notNull(),
    lastActivityAt: text('last_activity_at').notNull(),
  },
  (t) => [
    index('contacts_tenant_idx').on(t.tenantId),
    index('contacts_tenant_wa_id_idx').on(t.tenantId, t.whatsappId),
    index('contacts_tenant_phone_idx').on(t.tenantId, t.phone),
  ]
);

export const conversations = pgTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    externalChatId: text('external_chat_id').notNull(),
    type: text('type').notNull(),
    contactId: text('contact_id'),
    subject: text('subject').notNull(),
    participantCount: integer('participant_count'),
    status: text('status').notNull(),
    assignedUserId: text('assigned_user_id'),
    tagsJson: jsonb('tags_json').notNull(),
    unreadCount: integer('unread_count').notNull().default(0),
    aiEnabled: boolean('ai_enabled').notNull().default(false),
    aiPausedByHuman: boolean('ai_paused_by_human').notNull().default(false),
    aiStatus: text('ai_status'),
    inboundSequence: integer('inbound_sequence'),
    lastInboundMessageId: text('last_inbound_message_id'),
    lastInboundAt: text('last_inbound_at'),
    lastIntent: text('last_intent'),
    lastMessagePreview: text('last_message_preview').notNull(),
    lastMessageAt: text('last_message_at').notNull(),
  },
  (t) => [
    index('conversations_tenant_idx').on(t.tenantId),
    index('conversations_tenant_ext_idx').on(t.tenantId, t.externalChatId),
    index('conversations_contact_idx').on(t.contactId),
  ]
);

export const messages = pgTable(
  'messages',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    externalMessageId: text('external_message_id').notNull(),
    queueEntryId: text('queue_entry_id'),
    idempotencyKey: text('idempotency_key'),
    senderId: text('sender_id'),
    senderName: text('sender_name').notNull(),
    senderType: text('sender_type').notNull(),
    messageType: text('message_type').notNull(),
    content: text('content').notNull(),
    mediaJson: jsonb('media_json'),
    quotedMessageContent: text('quoted_message_content'),
    status: text('status').notNull(),
    attempts: integer('attempts'),
    uncertainOutcome: boolean('uncertain_outcome'),
    deliveryError: text('delivery_error'),
    queuedAt: text('queued_at'),
    sentAt: text('sent_at'),
    deliveredAt: text('delivered_at'),
    readAt: text('read_at'),
    failedAt: text('failed_at'),
    cancelledAt: text('cancelled_at'),
    createdAt: text('created_at').notNull(),
    aiConfidence: doublePrecision('ai_confidence'),
    detectedIntent: text('detected_intent'),
  },
  (t) => [
    index('messages_tenant_idx').on(t.tenantId),
    index('messages_conversation_idx').on(t.conversationId),
    index('messages_ext_id_idx').on(t.tenantId, t.externalMessageId),
    index('messages_idem_idx').on(t.tenantId, t.idempotencyKey),
  ]
);

export const outgoingQueue = pgTable(
  'outgoing_queue',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id').notNull(),
    externalChatId: text('external_chat_id').notNull(),
    messageId: text('message_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    origin: text('origin').notNull(),
    senderType: text('sender_type').notNull(),
    senderId: text('sender_id'),
    senderName: text('sender_name').notNull(),
    content: text('content').notNull(),
    messageType: text('message_type'),
    mediaJson: jsonb('media_json'),
    quotedMessageContent: text('quoted_message_content'),
    workflowId: text('workflow_id'),
    workflowExecutionId: text('workflow_execution_id'),
    status: text('status').notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    dispatchAttempted: boolean('dispatch_attempted').notNull().default(false),
    uncertainOutcome: boolean('uncertain_outcome').notNull().default(false),
    failureCategory: text('failure_category'),
    externalMessageId: text('external_message_id'),
    expectedInboundSequence: integer('expected_inbound_sequence'),
    triggerInboundMessageId: text('trigger_inbound_message_id'),
    aiConfidence: doublePrecision('ai_confidence'),
    detectedIntent: text('detected_intent'),
    lastError: text('last_error'),
    cancelReason: text('cancel_reason'),
    queuedAt: text('queued_at').notNull(),
    lastAttemptAt: text('last_attempt_at'),
    processingStartedAt: text('processing_started_at'),
    nextRetryAt: text('next_retry_at'),
    sentAt: text('sent_at'),
    deliveredAt: text('delivered_at'),
    readAt: text('read_at'),
    failedAt: text('failed_at'),
    cancelledAt: text('cancelled_at'),
    eventsJson: jsonb('events_json').notNull(),
  },
  (t) => [
    uniqueIndex('outgoing_queue_tenant_idem_uidx').on(t.tenantId, t.idempotencyKey),
    index('outgoing_queue_tenant_status_idx').on(t.tenantId, t.status),
    index('outgoing_queue_conv_idx').on(t.conversationId),
  ]
);

export const conversationNotes = pgTable(
  'conversation_notes',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    userName: text('user_name').notNull(),
    content: text('content').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('conversation_notes_tenant_idx').on(t.tenantId), index('conversation_notes_conv_idx').on(t.conversationId)]
);

export const snippets = pgTable(
  'snippets',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    content: text('content').notNull(),
    category: text('category'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdByName: text('created_by_name').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('snippets_tenant_idx').on(t.tenantId)]
);

export const mediaAssets = pgTable(
  'media_assets',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    storageKey: text('storage_key').notNull(),
    mimeType: text('mime_type').notNull(),
    fileName: text('file_name').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    conversationId: text('conversation_id'),
    contactId: text('contact_id'),
    messageId: text('message_id'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('media_assets_tenant_idx').on(t.tenantId), index('media_assets_sha_idx').on(t.sha256)]
);

export const mediaBlobs = pgTable(
  'media_blobs',
  {
    assetId: text('asset_id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    mimeType: text('mime_type').notNull(),
    contentBase64: text('content_base64').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('media_blobs_tenant_idx').on(t.tenantId)]
);

export const lidMappings = pgTable(
  'lid_mappings',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    lidJid: text('lid_jid').notNull(),
    phoneJid: text('phone_jid').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.lidJid] })]
);

export const contactAvatarCache = pgTable(
  'contact_avatar_cache',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    contactKey: text('contact_key').notNull(),
    assetId: text('asset_id'),
    url: text('url'),
    fetchedAt: text('fetched_at').notNull(),
    status: text('status').notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.contactKey] })]
);

// --- Sales Pipelines, Opportunities & Tasks ---

export const pipelines = pgTable(
  'pipelines',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    stagesJson: jsonb('stages_json').notNull(),
  },
  (t) => [index('pipelines_tenant_idx').on(t.tenantId)]
);

export const opportunities = pgTable(
  'opportunities',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    contactId: text('contact_id').notNull(),
    pipelineId: text('pipeline_id').notNull(),
    stageId: text('stage_id').notNull(),
    title: text('title').notNull(),
    value: doublePrecision('value').notNull(),
    assignedUserId: text('assigned_user_id'),
    status: text('status').notNull(),
    expectedCloseDate: text('expected_close_date').notNull(),
    notes: text('notes'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('opportunities_tenant_idx').on(t.tenantId), index('opportunities_contact_idx').on(t.contactId)]
);

export const tasks = pgTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    contactId: text('contact_id'),
    opportunityId: text('opportunity_id'),
    assignedUserId: text('assigned_user_id'),
    title: text('title').notNull(),
    dueAt: text('due_at').notNull(),
    status: text('status').notNull(),
  },
  (t) => [index('tasks_tenant_idx').on(t.tenantId)]
);

// --- Automation Workflows & Executions ---

export const workflows = pgTable(
  'workflows',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    status: text('status').notNull(),
    version: integer('version').notNull().default(1),
    triggerType: text('trigger_type').notNull(),
    settingsJson: jsonb('settings_json'),
    nodesJson: jsonb('nodes_json').notNull(),
    runsTotal: integer('runs_total').notNull().default(0),
    runsSuccess: integer('runs_success').notNull().default(0),
    runsFailed: integer('runs_failed').notNull().default(0),
    lastRunAt: text('last_run_at'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('workflows_tenant_idx').on(t.tenantId)]
);

export const workflowExecutions = pgTable(
  'workflow_executions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id').notNull(),
    workflowName: text('workflow_name').notNull(),
    triggerEvent: text('trigger_event').notNull(),
    status: text('status').notNull(),
    durationMs: integer('duration_ms').notNull().default(0),
    startedAt: text('started_at').notNull(),
    stepsCompleted: integer('steps_completed').notNull().default(0),
    totalSteps: integer('total_steps').notNull().default(0),
    summary: text('summary').notNull(),
    stepsJson: jsonb('steps_json'),
  },
  (t) => [index('workflow_executions_tenant_idx').on(t.tenantId), index('workflow_executions_wf_idx').on(t.workflowId)]
);

// --- AI Providers, Agents & Knowledge Base ---

export const aiProviders = pgTable(
  'ai_providers',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    provider: text('provider').notNull(),
    envVarName: text('env_var_name').notNull(),
    baseUrl: text('base_url'),
    modelsJson: jsonb('models_json').notNull(),
    isDefault: boolean('is_default'),
    configured: boolean('configured'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('ai_providers_tenant_idx').on(t.tenantId)]
);

export const aiAgents = pgTable(
  'ai_agents',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    providerId: text('provider_id'),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    systemPrompt: text('system_prompt').notNull(),
    responseLanguage: text('response_language').notNull(),
    confidenceThreshold: doublePrecision('confidence_threshold').notNull(),
    handoffRules: text('handoff_rules').notNull(),
    groupPolicy: text('group_policy').notNull(),
    allowedActionsJson: jsonb('allowed_actions_json').notNull(),
    operatingSchedule: text('operating_schedule').notNull(),
    status: text('status').notNull(),
    totalRuns: integer('total_runs').notNull().default(0),
    resolutionRate: doublePrecision('resolution_rate').notNull().default(0),
    handoffs: integer('handoffs').notNull().default(0),
  },
  (t) => [index('ai_agents_tenant_idx').on(t.tenantId)]
);

export const knowledgeDocs = pgTable(
  'knowledge_docs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sourceType: text('source_type').notNull(),
    content: text('content').notNull(),
    chunksCount: integer('chunks_count').notNull().default(0),
    processingStatus: text('processing_status').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('knowledge_docs_tenant_idx').on(t.tenantId)]
);

// --- Audit, Migrations, Backups & Metadata ---

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userName: text('user_name').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('audit_logs_tenant_idx').on(t.tenantId), index('audit_logs_created_idx').on(t.createdAt)]
);

export const schemaMigrations = pgTable('schema_migrations', {
  version: integer('version').primaryKey(),
  name: text('name').notNull(),
  appliedAt: text('applied_at').notNull(),
  recordCountsBeforeJson: jsonb('record_counts_before_json').notNull(),
  recordCountsAfterJson: jsonb('record_counts_after_json').notNull(),
});

export const backupRecords = pgTable(
  'backup_records',
  {
    id: text('id').primaryKey(),
    fileName: text('file_name').notNull(),
    createdAt: text('created_at').notNull(),
    reason: text('reason').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    recordCountsJson: jsonb('record_counts_json').notNull(),
    payloadJson: jsonb('payload_json'),
  },
  (t) => [index('backup_records_created_idx').on(t.createdAt)]
);

export const appMeta = pgTable('app_meta', {
  key: text('key').primaryKey(),
  valueJson: jsonb('value_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});
