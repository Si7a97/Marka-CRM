import express, { type Express, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  addAuditLog,
  flushStore,
  getLastPersistError,
  getPersistenceDiagnostics,
  getStore,
  getStoreInitError,
  isStoreReady,
  isUsingPostgres,
  saveStore,
} from './store.ts';
import {
  analyzeCustomFieldDependencies,
  convertCustomFieldValue,
  isProtectedCustomField,
  previewCustomFieldTypeConversion,
  SUPPORTED_CUSTOM_FIELD_TYPES,
} from './crm/customFieldService.ts';
import {
  analyzePipelineDependencies,
  analyzeStageDependencies,
  migratePipelineDeals,
} from './crm/pipelineService.ts';
import { createStoreBackup, listStoreBackups, verifyStoreBackup } from './backup.ts';
import {
  checkPostgresHealth,
  createPostgresBackupSnapshot,
  deleteMediaBlobFromPostgres,
  getMediaBlobFromPostgres,
  isPostgresConfigured,
  listPostgresBackups,
  loadAuthUserByEmailFromPostgres,
  markAuthUserHashFromPostgres,
  saveMediaBlobToPostgres,
  verifyPostgresBackup,
} from './postgresStore.ts';
import { resolvePersistencePaths } from './persistence.ts';
import {
  classifyMessageTypeFromMime,
  createMediaStorage,
  isAnimatedWebpBuffer,
  MEDIA_SIZE_LIMITS,
  normalizeMimeType,
  sanitizeOriginalFileName,
} from './mediaStorage.ts';
import { extractAudioMetadata, processAudioForVoiceNote } from './audioProcessor.ts';
import {
  extractRealPhoneFromJid,
  isLidJid,
  resolveContactDisplayName,
  sanitizeAutoContactName,
  validateExplicitPhone,
} from './contactIdentity.ts';
import {
  analyzeConversation,
  extractContactFieldsFromConversation,
  generateSuggestedReply,
  runAgentSandboxTest,
} from './gemini.ts';
import {
  disconnectLiveWhatsApp,
  fetchContactProfilePictureUrl,
  getAuthStateStatus,
  getAuthStateStatusAsync,
  getSessionDiagnostics,
  isLiveSocketConnected,
  isSessionInitializing,
  reconcileSessionStatus,
  requestLivePairingCode,
  retryIncomingMediaDownload,
  runSafeRecovery,
  sendLiveWhatsAppMessage,
  startLiveWhatsAppSession,
  registerIncomingMediaReadyHandler,
  registerLiveIngestHandler,
  registerMediaBufferResolver,
  registerMessageUpdateHandler,
  registerSessionOpenHandler,
  type LiveIncomingHistoryMediaMeta,
} from './whatsapp.ts';
import {
  createOutgoingDispatcher,
  resolveConversationAIStatus,
  setConversationAIStatus,
} from './outgoingDispatcher.ts';
import {
  getRealtimeCursor,
  getRealtimeEventsSince,
  getRealtimeStats,
  publishRealtimeEvent,
  subscribeRealtime,
  touchRealtimeClientActivity,
  type RealtimeEvent,
} from './realtime.ts';
import { hydrateGhlStore } from './ghl/ghlStore.ts';
import { registerGhlRoutes } from './ghl/ghlRoutes.ts';
import { emitGhlGroupEvent } from './ghl/ghlWorkflows.ts';
import { flushSocialStore, hydrateSocialStore } from './social/socialStore.ts';
import { registerSocialRoutes } from './social/socialRoutes.ts';
import { flushCalendarStore, hydrateCalendarStore } from './calendar/calendarStore.ts';
import { registerCalendarRoutes } from './calendar/calendarRoutes.ts';
import { processDueReminders } from './calendar/calendarReminderEngine.ts';
import { startCalendarSyncWorker } from './calendar/calendarSyncWorker.ts';
import { flushStorageStore, hydrateStorageStore } from './storage/storageStore.ts';
import { registerStorageRoutes } from './storage/storageRoutes.ts';
import {
  registerDriveAutomationEventListener,
  startStorageDriveSyncWorker,
  syncDriveChangesForTenant,
} from './storage/driveSyncWorker.ts';
import {
  deleteStructuredDataset,
  flushStructuredKBStore,
  hydrateStructuredKBStore,
} from './ai/structuredKnowledgeStore.ts';
import { registerKnowledgeRoutes } from './ai/kbRoutes.ts';
import { flushSalesStore, hydrateSalesStore } from './sales/salesStore.ts';
import { registerSalesRoutes, runOverdueInvoiceSweep } from './sales/salesRoutes.ts';
import { flushTeamStore, hydrateTeamStore } from './team/teamStore.ts';
import { registerTeamRoutes, runOverdueTaskSweep } from './team/teamRoutes.ts';
import { flushNotificationStore, hydrateNotificationStore } from './notifications/notificationStore.ts';
import { initNotificationRouter, runNotificationSweeps } from './notifications/notificationRouter.ts';
import { registerNotificationRoutes } from './notifications/notificationRoutes.ts';
import { flushProductivityStore, hydrateProductivityStore } from './productivity/productivityStore.ts';
import { registerProductivityRoutes } from './productivity/productivityRoutes.ts';
import {
  flushSubscriptionStore,
  hydrateSubscriptionStore,
} from './subscriptions/subscriptionStore.ts';
import {
  assignOrUpdateTenantSubscription,
  canConsumeResource,
  ensureTenantSubscription,
  getEffectivePlanConfig,
  getTenantEntitlementSnapshot,
  registerQueuedAutomationDrainHandler,
} from './subscriptions/entitlementService.ts';
import { registerSubscriptionRoutes } from './subscriptions/subscriptionRoutes.ts';
import { normalizeSubscriptionPlanId } from './subscriptions/subscriptionConfig.ts';
import {
  buildFrameAncestorsCsp,
  clearSessionCookie as clearSessionCookieHeader,
  resolveTrustProxySetting,
  setSessionCookie as setSessionCookieHeader,
} from './sessionCookie.ts';
import {
  TRIGGER_LIBRARY_CATEGORIES,
  detectMessageContentSignals,
  evaluateWorkflowSteps,
  getRegisteredEvent,
  hydrateCustomEventSchemas,
  listRegisteredEvents,
  publishEvent,
  registerEvent,
  removeTenantCustomEvent,
} from './eventRegistry.ts';
import {
  createWebhookTrigger,
  deleteWebhookTrigger,
  getWebhookDeliveryLogs,
  handleWebhookTriggerDelivery,
  hydrateWebhookTriggers,
  listWebhookTriggers,
  rotateWebhookSecret,
  updateWebhookTrigger,
} from './webhookTriggers.ts';
import { getOperatorsForFieldType, inferPayloadSchema } from './conditionEngine.ts';
import {
  backupAndMigrateLegacyAgentActions,
  createAIProviderRecord,
  deleteAIProviderRecord,
  flushAIEngineStore,
  getAgentRuntimeConfig,
  getLegacyBackup,
  getStoredProvider,
  getTenantActionOverride,
  hydrateAIEngineStore,
  isAIEngineStoreHydrated,
  listAIActionExecutions,
  listAIExecutionLogs,
  listTenantProviders,
  resolveProviderCredentials,
  setAgentRuntimeConfig,
  setTenantActionOverride,
  updateAIProviderRecord,
} from './ai/aiStore.ts';
import {
  discoverModelsFromProvider,
  testProviderConnection,
  verifyAndDiscoverModels,
} from './ai/providerAdapters.ts';
import {
  executeAIAction,
  listRegisteredAIActions,
} from './ai/actionRegistry.ts';
import {
  isAgentEligibleForChannel,
  runConversationAIPipeline,
  selectActiveAgent,
} from './ai/conversationEngine.ts';
import {
  enqueueGroupLiveReplyJob,
  flushGroupLiveReplyStore,
  hydrateGroupLiveReplyStore,
  isGroupLiveReplyHydrated,
  isValidGroupPolicy,
  listGroupLiveReplyJobs,
  listGroupLiveReplyLogs,
  processDueGroupLiveReplyJobs,
  registerGroupLiveReplyCompletedListener,
} from './ai/groupLiveReply.ts';
import {
  buildAIHealthResponse,
  enqueueAIAutoReplyJob,
  flushAIAutoReplyQueue,
  hydrateAIAutoReplyQueue,
  isAIAutoReplyQueueHydrated,
  listAIAutoReplyJobs,
  processDueAIAutoReplyJobs,
  recordTenantAIEventReceived,
} from './ai/aiPersistenceQueue.ts';
import {
  buildCapabilityCatalog,
  enrichWorkflowActionsForTenant,
  executeWorkflowAction,
  listWorkflowActions,
  listWorkflowConnectedAccounts,
} from './workflows/actionRegistry.ts';
import { getContextualVariables } from './workflows/variableEngine.ts';
import {
  analyzeWorkflowDependencies,
  assignWorkflowToFolder,
  clearWorkflowFolderAssignment,
  createWorkflowFolder,
  decorateWorkflowWithFolder,
  decorateWorkflowsWithFolders,
  deleteWorkflowFolder,
  findWorkflowFolder,
  getDurableExecution,
  getWorkflowGraph,
  hydrateWorkflowV2Store,
  listDeadLetterExecutions,
  listDurableExecutions,
  listMigrationBackups,
  listWorkflowFolders,
  listWorkflowVersions,
  publishWorkflowVersion,
  restoreWorkflowVersionAsDraft,
  saveWorkflowGraphDraft,
  updateWorkflowFolder,
} from './workflows/workflowStore.ts';
import { validateWorkflowGraph } from './workflows/graphValidator.ts';
import {
  cancelWorkflowExecution,
  explainWorkflowGraph,
  notifyWaitingWorkflowsOfEvent,
  pauseWorkflowExecution,
  replayWorkflowExecution,
  resumeDueWorkflowExecutions,
  resumeWorkflowExecution,
  startWorkflowGraphExecution,
} from './workflows/graphEngine.ts';
import {
  canManageBusinessWorkspace,
  createAuthRateLimiter,
  createAuthService,
  getAccountAdminEffectiveRank,
  getHierarchyRank,
  getOwnerCompanyTenantId,
  getTeamUserEffectiveRank,
  hashPassword,
  hasPermission,
  resolveHierarchyRole,
  toPublicAuthUser,
  validatePasswordStrength,
  verifyPassword,
  type AuthRateLimitOptions,
  type AuthRateLimiter,
  type AuthService,
} from './auth.ts';
import { isEncryptionKeyConfigured } from './credentialCrypto.ts';
import {
  REMEMBER_ME_SESSION_TTL_MS,
  STANDARD_SESSION_TTL_MS,
  getLatestInvitationForUser,
  getUserAuthProviders,
  registerAuthOnboardingRoutes,
} from './authOnboarding.ts';
import {
  getEmailProviderStatus,
  getSmsProviderStatus,
  type DeliveryResult,
  type EmailMessage,
  type SmsMessage,
} from './authDelivery.ts';
import { isGoogleAuthConfigured, type VerifiedGoogleIdentity } from './googleIdentity.ts';
import {
  createTenantArchive,
  deleteTenantArchive,
  listTenantArchives,
  loadTenantArchivePayload,
  purgeTenantFromStore,
  sanitizeArchiveFilename,
} from './tenantArchive.ts';
import type {
  AIAgent,
  AIProviderConfig,
  AccountAdmin,
  AdminScopeType,
  AppStoreData,
  AssignablePlatformUser,
  AuthUserRecord,
  AuthenticatedContext,
  Contact,
  Conversation,
  CustomField,
  DashboardSummary,
  KnowledgeDocument,
  MediaAssetRecord,
  Message,
  MessageMedia,
  MessageType,
  Opportunity,
  OwnerProfilePublic,
  OwnerProfileRecord,
  RoleName,
  Snippet,
  Tag,
  TeamUser,
  Tenant,
  WhatsAppHistorySyncSummary,
  WhatsAppSession,
  Workflow,
  WorkflowExecution,
} from '../src/types.ts';
import {
  DEFAULT_PROVIDER_MODELS,
  MAX_AGENT_PROMPT_WORDS,
  MAX_HANDOFF_RULES_WORDS,
  countWords,
  getPlanActionLimit,
  getPlanPromptWordLimit,
} from '../src/lib/aiCatalog.ts';
import { isValidLogoUrl } from '../src/lib/hierarchyCatalog.ts';

export interface CreateAppDeps {
  getStore?: () => AppStoreData;
  saveStore?: () => void;
  addAuditLog?: (
    tenantId: string,
    userName: string,
    action: string,
    entityType: string,
    entityId: string
  ) => unknown;
  sessionSecret?: string;
  bootstrapSecret?: string;
  nodeEnv?: string;
  sessionTtlMs?: number;
  rateLimiter?: AuthRateLimiter;
  rateLimitOptions?: AuthRateLimitOptions;
  authService?: AuthService;
  whatsapp?: {
    disconnectLiveWhatsApp: typeof disconnectLiveWhatsApp;
    getAuthStateStatus: typeof getAuthStateStatus;
    getAuthStateStatusAsync?: typeof getAuthStateStatusAsync;
    getSessionDiagnostics?: typeof getSessionDiagnostics;
    runSafeRecovery?: typeof runSafeRecovery;
    isLiveSocketConnected: typeof isLiveSocketConnected;
    isSessionInitializing: typeof isSessionInitializing;
    reconcileSessionStatus: typeof reconcileSessionStatus;
    requestLivePairingCode: typeof requestLivePairingCode;
    sendLiveWhatsAppMessage: typeof sendLiveWhatsAppMessage;
    startLiveWhatsAppSession: typeof startLiveWhatsAppSession;
    registerLiveIngestHandler: typeof registerLiveIngestHandler;
    registerMessageUpdateHandler: typeof registerMessageUpdateHandler;
    registerSessionOpenHandler: typeof registerSessionOpenHandler;
    registerIncomingMediaReadyHandler?: typeof registerIncomingMediaReadyHandler;
    registerMediaBufferResolver?: typeof registerMediaBufferResolver;
    fetchContactProfilePictureUrl?: typeof fetchContactProfilePictureUrl;
    retryIncomingMediaDownload?: typeof retryIncomingMediaDownload;
  };
  mediaDir?: string;
  usePostgresMedia?: boolean;
  dispatcher?: ReturnType<typeof createOutgoingDispatcher>;
  encryptionKeyOverride?: string | Buffer | null;
  verifyGoogleIdToken?: (idToken: string) => Promise<VerifiedGoogleIdentity>;
  sendEmail?: (message: EmailMessage) => Promise<DeliveryResult>;
  sendSms?: (message: SmsMessage) => Promise<DeliveryResult>;
  googleConfiguredOverride?: boolean;
}

export function createCrmApp(deps: CreateAppDeps = {}): {
  app: Express;
  authService: AuthService;
  outgoingDispatcher: ReturnType<typeof createOutgoingDispatcher>;
  hydrateAIWorkers: () => Promise<void>;
  flushAIWorkers: () => Promise<void>;
  hydrateSocialStore: () => Promise<void>;
  flushSocialStore: () => Promise<void>;
  hydrateCalendarStore: () => Promise<void>;
  flushCalendarStore: () => Promise<void>;
  hydrateStorageStore: () => Promise<void>;
  flushStorageStore: () => Promise<void>;
  hydrateStructuredKBStore: () => Promise<void>;
  flushStructuredKBStore: () => Promise<void>;
  hydrateSalesStore: () => Promise<void>;
  flushSalesStore: () => Promise<void>;
  hydrateTeamStore: () => Promise<void>;
  flushTeamStore: () => Promise<void>;
  hydrateNotificationStore: () => Promise<void>;
  flushNotificationStore: () => Promise<void>;
  hydrateProductivityStore: () => Promise<void>;
  flushProductivityStore: () => Promise<void>;
  hydrateSubscriptionStore: () => Promise<void>;
  flushSubscriptionStore: () => Promise<void>;
  stopBackgroundWorkers: () => void;
} {
  const storeGetter = deps.getStore || getStore;
  const storeSaver = deps.saveStore || saveStore;
  const auditLogger = deps.addAuditLog || addAuditLog;

  const wa = deps.whatsapp || {
    disconnectLiveWhatsApp,
    getAuthStateStatus,
    getAuthStateStatusAsync,
    getSessionDiagnostics,
    runSafeRecovery,
    isLiveSocketConnected,
    isSessionInitializing,
    reconcileSessionStatus,
    requestLivePairingCode,
    sendLiveWhatsAppMessage,
    startLiveWhatsAppSession,
    registerLiveIngestHandler,
    registerMessageUpdateHandler,
    registerSessionOpenHandler,
    registerIncomingMediaReadyHandler,
    registerMediaBufferResolver,
    fetchContactProfilePictureUrl,
    retryIncomingMediaDownload,
  };

  const mediaStorage = createMediaStorage(deps.mediaDir);
  const usePostgresMedia = deps.usePostgresMedia ?? (!deps.getStore && isUsingPostgres());

  const authService =
    deps.authService ||
    createAuthService({
      getStore: storeGetter,
      saveStore: storeSaver,
      sessionSecret: deps.sessionSecret,
      bootstrapSecret: deps.bootstrapSecret,
      nodeEnv: deps.nodeEnv,
      sessionTtlMs: deps.sessionTtlMs,
    });

  const rateLimiter = deps.rateLimiter || createAuthRateLimiter(deps.rateLimitOptions);

  const outgoingDispatcher =
    deps.dispatcher ||
    createOutgoingDispatcher({
      getStore: storeGetter,
      saveStore: storeSaver,
      addAuditLog: auditLogger,
      transportSend: (tenantId, externalChatId, content, hooks) =>
        wa.sendLiveWhatsAppMessage(tenantId, externalChatId, content, hooks),
      isTenantConnected: (tenantId) => wa.isLiveSocketConnected(tenantId),
      getTenantSessionStatus: (tenantId) =>
        storeGetter().sessions.find((s) => s.tenantId === tenantId)?.status,
    });

  wa.registerMessageUpdateHandler((tenantId, updates) => {
    outgoingDispatcher.applyMessageStatusUpdates(tenantId, updates);
    const store = storeGetter();
    for (const u of updates || []) {
      const extId = u?.key?.id;
      const statusCode = u?.update?.status;
      if (!extId || (statusCode !== 3 && statusCode !== 4)) continue;
      const msg = store.messages.find((m) => m.tenantId === tenantId && m.externalMessageId === extId);
      const conv = msg ? store.conversations.find((c) => c.id === msg.conversationId && c.tenantId === tenantId) : undefined;
      publishEvent(store, {
        eventName: statusCode === 4 ? 'whatsapp.message_read' : 'whatsapp.message_delivered',
        tenantId,
        idempotencyKey: `wa_rcpt:${extId}:${statusCode}`,
        source: 'whatsapp',
        origin: 'customer',
        payload: {
          messageId: msg?.id || extId,
          conversationId: conv?.id || '',
          channel: conv?.type === 'group' ? 'whatsapp_group' : 'whatsapp_private',
          deliveryStatus: statusCode === 4 ? 'read' : 'delivered',
        },
      });
    }
  });

  wa.registerSessionOpenHandler((tenantId) => {
    outgoingDispatcher.onSessionOpen(tenantId);
  });

  const resolveTenantMediaBuffer = async (
    tenantId: string,
    media: MessageMedia
  ): Promise<Buffer | null> => {
    const store = storeGetter();
    const asset = (store.mediaAssets || []).find(
      (a) => a.id === media.id && a.tenantId === tenantId
    );
    if (usePostgresMedia) {
      try {
        const blob = await getMediaBlobFromPostgres(tenantId, media.id);
        if (blob && blob.buffer.length > 0) return blob.buffer;
      } catch (err) {
        console.error('[MediaBufferResolver] PostgreSQL read failed:', err);
      }
    }
    if (!asset) return null;
    return mediaStorage.readBuffer(asset);
  };

  const publishMessageTranscriptionUpdated = (msg: Message) => {
    try {
      publishRealtimeEvent({
        tenantId: msg.tenantId,
        type: 'message.updated',
        payload: {
          messageId: msg.id,
          conversationId: msg.conversationId,
          transcription: msg.transcription,
        },
      });
    } catch {
      // best-effort realtime update
    }
  };

  if (wa.registerMediaBufferResolver) {
    wa.registerMediaBufferResolver(resolveTenantMediaBuffer);
  }

  async function persistMediaAsset(input: {
    tenantId: string;
    buffer: Buffer;
    mimeType: string;
    originalFileName?: string;
    kind: MediaAssetRecord['kind'];
    conversationId?: string;
    contactId?: string;
    messageId?: string;
    validateStrict?: boolean;
  }): Promise<MediaAssetRecord> {
    const store = storeGetter();
    if (!Array.isArray(store.mediaAssets)) {
      store.mediaAssets = [];
    }
    const usePg = usePostgresMedia;
    const { asset } = mediaStorage.prepareValidatedAsset(input);

    // SHA-256 deduplication per tenant & asset kind: reuse only if binary payload is durably readable
    const existing = store.mediaAssets.find(
      (a) => a.tenantId === input.tenantId && a.kind === input.kind && a.sha256 === asset.sha256
    );
    if (existing) {
      if (usePg) {
        const blob = await getMediaBlobFromPostgres(input.tenantId, existing.id).catch(() => null);
        if (blob && blob.buffer.length > 0) {
          return existing;
        }
        await saveMediaBlobToPostgres({
          assetId: existing.id,
          tenantId: input.tenantId,
          mimeType: existing.mimeType,
          buffer: input.buffer,
          sha256: existing.sha256,
          createdAt: existing.createdAt,
        });
        return existing;
      }
      const diskBuf = mediaStorage.readBuffer(existing);
      if (diskBuf && diskBuf.length > 0) {
        return existing;
      }
      // Recover missing file for existing metadata record instead of duplicating
      mediaStorage.saveBuffer({
        ...input,
        persistToDisk: true,
      });
    }

    if (usePg) {
      // Authoritative PostgreSQL storage: commit binary blob BEFORE registering metadata
      await saveMediaBlobToPostgres({
        assetId: asset.id,
        tenantId: input.tenantId,
        mimeType: asset.mimeType,
        buffer: input.buffer,
        sha256: asset.sha256,
        createdAt: asset.createdAt,
      });
      store.mediaAssets.push(asset);
      return asset;
    }

    const saved = mediaStorage.saveBuffer({
      ...input,
      persistToDisk: true,
    });
    store.mediaAssets.push(saved);
    return saved;
  }

  const app = express();
  // Safely trust only the configured reverse proxy boundary (defaults to 1 hop for Cloud Run).
  app.set('trust proxy', resolveTrustProxySetting());
  // GoHighLevel renders this app's Marketplace Custom Page (/ghl) inside an
  // iframe. We never send X-Frame-Options (DENY/SAMEORIGIN would break the
  // embed); instead set a CSP frame-ancestors allowlist covering official GHL
  // domains plus any explicitly validated HTTPS origins in GHL_FRAME_ANCESTORS.
  app.use((_req, res, next) => {
    if (!res.getHeader('Content-Security-Policy')) {
      res.setHeader('Content-Security-Policy', buildFrameAncestorsCsp());
    }
    next();
  });
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/v1/webhooks/triggers/')) {
      return next();
    }
    // GoHighLevel webhooks & workflow endpoints verify signatures over the raw request body.
    if (
      req.path.startsWith('/api/v1/ghl/webhooks/') ||
      req.path === '/api/v1/ghl/workflows/triggers/subscribe' ||
      req.path === '/api/v1/ghl/workflows/actions/execute' ||
      req.path === '/api/v1/ghl/ai/reply'
    ) {
      return next();
    }
    // Social Media & Payment webhooks verify HMAC signatures over raw request bytes.
    if (req.path.startsWith('/api/v1/webhooks/social/') || req.path.startsWith('/api/v1/webhooks/payments/')) {
      return next();
    }
    // Social Media upload & Drive binary chunk-relay endpoints mount their own body parsers.
    if (
      req.path === '/api/v1/drive/uploads/relay' ||
      req.path === '/api/v1/social/media/upload' ||
      req.path === '/api/v1/users/me/avatar' ||
      /^\/api\/v1\/ai\/agents\/[^/]+\/test$/.test(req.path) ||
      /^\/api\/v1\/social\/accounts\/[^/]+\/youtube\/upload$/.test(req.path)
    ) {
      return next();
    }
    return express.json({ limit: '10mb' })(req, res, next);
  });

  const hydrateAIWorkers = async () => {
    await Promise.all([
      hydrateAIEngineStore(),
      hydrateGroupLiveReplyStore(),
      hydrateAIAutoReplyQueue(),
    ]);
  };

  const flushAIWorkers = async () => {
    await Promise.allSettled([
      flushAIEngineStore(),
      flushGroupLiveReplyStore(),
      flushAIAutoReplyQueue(),
    ]);
  };

  const drainAutoReplyQueue = (options?: { tenantId?: string; maxJobs?: number }) => {
    if (!isStoreReady() || !isAIEngineStoreHydrated() || !isAIAutoReplyQueueHydrated()) {
      return Promise.resolve({ processed: 0, completed: 0, deferred: 0, skipped: 0, failed: 0, retried: 0 });
    }
    const store = storeGetter();
    return processDueAIAutoReplyJobs(
      {
        store,
        isTenantConnected: (tid) => wa.isLiveSocketConnected(tid),
        executeJob: async ({ job, agent, conversation, contact }) => {
          const aiRes = await runConversationAIPipeline({
            store,
            tenantId: job.tenantId,
            agent,
            conversation,
            contact,
            userMessageOverride:
              job.channel === 'whatsapp_group'
                ? job.transcription || job.content || `[${job.messageType} message]`
                : job.content || job.transcription || `[${job.messageType} message]`,
            dispatchReply: true,
            idempotencyKey: job.idempotencyKey,
            sessionId: job.sessionId,
            ownAccountJid: job.ownAccountJid,
            ownPhoneNumber: job.ownPhoneNumber,
            currentMessageMeta:
              job.channel === 'whatsapp_group'
                ? {
                    externalMessageId: job.externalMessageId,
                    senderJid: job.senderJid,
                    senderName: job.senderName,
                    senderType: job.senderType,
                    messageType: job.messageType,
                    text: job.content,
                    transcription: job.transcription,
                    hasMedia: job.hasMedia,
                    replyToMessageId: job.replyToMessageId,
                    quotedMessageContent: job.quotedMessageContent,
                    quotedSenderJid: job.quotedSenderJid,
                    quotedFromMe: job.quotedFromMe,
                    mentionedJids: job.mentionedJids,
                    timestamp: job.createdAt,
                  }
                : undefined,
            quotedTarget: job.quotedTarget,
            saveStore: storeSaver,
            auditLogger,
            outgoingDispatcher,
            mediaResolver: resolveTenantMediaBuffer,
            onMessageUpdated: publishMessageTranscriptionUpdated,
          });
          return {
            outgoingMessageId: aiRes.dispatched?.messageId,
            skipped: aiRes.skipped,
            skipReason: aiRes.skipReason,
            error:
              aiRes.log.status === 'failed'
                ? aiRes.log.errorMessage || 'AI generation failed.'
                : undefined,
            // executeChatCompletion already completed up to 4 progressive retry attempts;
            // avoid re-running the entire AI pipeline 3x in the outer queue.
            retryable: false,
          };
        },
      },
      options
    );
  };

  // Non-blocking hydration of persisted custom event schemas, webhook triggers, and AI v2 store
  // (server.ts also explicitly awaits hydrateAIWorkers() before WhatsApp boot recovery starts!)
  let stopBackgroundWorkers = () => {};
  if (!deps.getStore) {
    void hydrateCustomEventSchemas();
    void hydrateWebhookTriggers();
    void hydrateWorkflowV2Store();
    void hydrateGhlStore();
    if (!isPostgresConfigured()) {
      void hydrateSocialStore();
      void hydrateCalendarStore();
      void hydrateStorageStore();
      void hydrateStructuredKBStore();
      void hydrateNotificationStore();
      void hydrateProductivityStore();
      void hydrateSubscriptionStore();
    }
    initNotificationRouter();
    void hydrateAIWorkers();
    // Durable appointment reminder sweep loop (runs every 60s outside test mode)
    const reminderPollTimer = setInterval(() => {
      if (!isStoreReady()) return;
      void processDueReminders({
        storeGetter,
        onReminderDueEvent: (tid, payload) => {
          try {
            publishEvent(
              storeGetter(),
              {
                eventName: 'appointment.reminder_due',
                tenantId: tid,
                idempotencyKey: `rem_due:${String(payload.reminderId || Date.now())}`,
                source: 'calendar',
                origin: 'system',
                payload,
              },
              { saveStore: storeSaver }
            );
          } catch {
            // ignore workflow dispatch errors inside sweep
          }
        },
      }).catch((err) => {
        console.warn('[CalendarReminder] Sweep warning:', err instanceof Error ? err.message : err);
      });
    }, 60_000);
    if (typeof reminderPollTimer.unref === 'function') reminderPollTimer.unref();
    // Safe durable wait resumption loop (runs every 30s in production, recovers waits across Cloud Run restarts)
    const wfPollTimer = setInterval(() => {
      if (!isStoreReady()) return;
      void resumeDueWorkflowExecutions({
        store: storeGetter(),
        userPermissions: ['*'],
        saveStore: storeSaver,
        auditLogger,
        outgoingDispatcher,
      }).catch((err) => {
        console.warn('[WorkflowEngine] Wait recovery sweep warning:', err instanceof Error ? err.message : err);
      });
    }, 30_000);
    if (typeof wfPollTimer.unref === 'function') wfPollTimer.unref();
    // Durable AI Auto-Reply sweep loop (private + mention_only / direct_question group messages)
    const aiQueuePollTimer = setInterval(() => {
      if (!isStoreReady() || !isAIEngineStoreHydrated() || !isAIAutoReplyQueueHydrated()) return;
      void drainAutoReplyQueue({ maxJobs: 20 }).catch((err) => {
        console.warn('[AIAutoReplyQueue] Sweep warning:', err instanceof Error ? err.message : err);
      });
    }, 2_000);
    if (typeof aiQueuePollTimer.unref === 'function') aiQueuePollTimer.unref();
    // Durable Group Live Reply sweep loop (drains rate-limited, deferred, and restart-recovered group jobs)
    const glrPollTimer = setInterval(() => {
      if (!isStoreReady() || !isAIEngineStoreHydrated() || !isGroupLiveReplyHydrated()) return;
      const store = storeGetter();
      void processDueGroupLiveReplyJobs({
        store,
        saveStore: storeSaver,
        auditLogger,
        outgoingDispatcher,
        isTenantConnected: (tid) => wa.isLiveSocketConnected(tid),
        executeJob: async ({ job, agent, conversation, config, quotedTarget, signal }) => {
          const sess = store.sessions.find((s) => s.tenantId === job.tenantId);
          const aiRes = await runConversationAIPipeline({
            store,
            tenantId: job.tenantId,
            agent,
            conversation,
            userMessageOverride: job.transcription || job.content || `[${job.messageType} message]`,
            dispatchReply: true,
            idempotencyKey: `wa_glr:${job.externalMessageId}`,
            sessionId: job.sessionId,
            ownAccountJid: sess?.phoneNumber ? `${sess.phoneNumber.replace(/[^\d]/g, '')}@s.whatsapp.net` : undefined,
            ownPhoneNumber: sess?.phoneNumber,
            currentMessageMeta: {
              externalMessageId: job.externalMessageId,
              senderJid: job.senderJid,
              senderName: job.senderName,
              senderType: 'contact',
              messageType: job.messageType,
              text: job.content,
              transcription: job.transcription,
              hasMedia: job.messageType !== 'text',
              replyToMessageId: job.replyToMessageId,
              quotedMessageContent: job.quotedMessageContent,
              quotedSenderJid: job.quotedSenderJid,
              quotedFromMe: job.quotedFromMe,
              mentionedJids: job.mentionedJids,
              timestamp: job.createdAt,
            },
            quotedTarget,
            maxGroupContextMessages: config.maxGroupContextMessages,
            bypassPolicyCheck: true,
            signal,
            saveStore: storeSaver,
            auditLogger,
            outgoingDispatcher,
            mediaResolver: resolveTenantMediaBuffer,
            onMessageUpdated: publishMessageTranscriptionUpdated,
          });
          return {
            reply: aiRes.reply,
            model: aiRes.log.model,
            kbRetrievalStatus: aiRes.log.kbRetrievalStatus,
            actionsExecuted: aiRes.actionsExecuted.map((a) => ({
              actionId: a.actionId,
              status: a.status,
              durationMs: a.durationMs,
            })),
            outgoingMessageId: aiRes.dispatched?.messageId,
            outgoingStatus: aiRes.log.outgoingStatus,
            shouldHandoff: aiRes.shouldHandoff,
            skipped: aiRes.skipped,
            skipReason: aiRes.skipReason,
            error: aiRes.log.status === 'failed' ? aiRes.log.errorMessage || 'AI generation failed.' : undefined,
            retryable: false,
            totalDurationMs: aiRes.log.totalDurationMs,
          };
        },
      }).catch((err) => {
        console.warn('[GroupLiveReply] Sweep warning:', err instanceof Error ? err.message : err);
      });
    }, 2_000);
    if (typeof glrPollTimer.unref === 'function') glrPollTimer.unref();

    // Durable Google Calendar / Contacts / Gmail background synchronization worker
    const calendarWorker = startCalendarSyncWorker({
      isStoreReady,
      webhookBaseUrl: () =>
        (process.env.PUBLIC_APP_URL || process.env.APP_URL || '').trim().replace(/\/+$/, ''),
      onEvent: (tid, eventName, payload, idempotencyKey) => {
        try {
          publishEvent(
            storeGetter(),
            {
              eventName,
              tenantId: tid,
              idempotencyKey:
                idempotencyKey || `${eventName}:${String(payload.appointmentId || payload.externalEventId || Date.now())}`,
              source: 'calendar',
              origin: 'external',
              payload,
            },
            { saveStore: storeSaver }
          );
        } catch {
          // ignore workflow dispatch errors inside background sync worker
        }
      },
    });

    // Durable Google Drive background synchronization worker + Drive-to-Social automation event bridge
    registerDriveAutomationEventListener((ev) => {
      if (!isStoreReady()) return;
      try {
        publishEvent(
          storeGetter(),
          {
            eventName: ev.eventName,
            tenantId: ev.tenantId,
            idempotencyKey: ev.idempotencyKey,
            source: 'google_drive',
            origin: 'external',
            payload: ev.payload,
          },
          { saveStore: storeSaver }
        );
      } catch (err) {
        console.warn('[DriveAutomation] publishEvent failed:', err instanceof Error ? err.message : err);
      }
    });
    const driveWorker = startStorageDriveSyncWorker({ isStoreReady });

    // Background overdue invoice & task sweep (every 10 minutes)
    const overdueSweepTimer = setInterval(() => {
      if (!isStoreReady()) return;
      try {
        runOverdueInvoiceSweep({ storeGetter, storeSaver });
      } catch {
        // non-fatal
      }
      try {
        runOverdueTaskSweep({ storeGetter, storeSaver });
      } catch {
        // non-fatal
      }
    }, 10 * 60_000);
    if (typeof overdueSweepTimer.unref === 'function') overdueSweepTimer.unref();

    // Periodic notification center sweep (scheduled announcements, upcoming meetings, due-soon tasks, real billing renewals)
    const notificationSweepTimer = setInterval(() => {
      if (!isStoreReady()) return;
      try {
        runNotificationSweeps(storeGetter());
      } catch {
        // non-fatal
      }
    }, 60_000);
    if (typeof notificationSweepTimer.unref === 'function') notificationSweepTimer.unref();

    stopBackgroundWorkers = () => {
      clearInterval(reminderPollTimer);
      clearInterval(wfPollTimer);
      clearInterval(aiQueuePollTimer);
      clearInterval(glrPollTimer);
      clearInterval(overdueSweepTimer);
      clearInterval(notificationSweepTimer);
      calendarWorker.stop();
      driveWorker.stop();
    };
  }

  // Gate API requests (except /api/v1/health) while Cloud SQL PostgreSQL hydrates on boot.
  // Guarantees production requests never read stale local JSON data.
  if (!deps.getStore) {
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/') && req.path !== '/api/v1/health' && !isStoreReady()) {
        const initErr = getStoreInitError();
        return res.status(503).json({
          error: initErr
            ? 'Persistent database storage is unavailable. Contact the administrator.'
            : 'Service is initializing persistent storage. Please retry momentarily.',
        });
      }
      next();
    });
  }

  const AVATARS_DIR = resolvePersistencePaths().avatarsDir;
  if (!fs.existsSync(AVATARS_DIR)) {
    fs.mkdirSync(AVATARS_DIR, { recursive: true });
  }

  // GoHighLevel Marketplace integration (OAuth, location linking, embedded Group Inbox API,
  // participant → contact mapping, 1:1 native conversation sync, signed webhooks).
  registerGhlRoutes(app, {
    authService,
    storeGetter,
    storeSaver,
    auditLogger,
    outgoingDispatcher,
    setSessionCookie: (req, res, token) => setSessionCookie(req, res, token),
  });

  // Native MARKA Calendar, Booking Pages, Bidirectional Google Calendar Sync, Gmail Inbox & Google Contacts Sync
  registerCalendarRoutes(app, {
    authService,
    storeGetter,
    storeSaver,
    auditLogger,
    sessionSecret: deps.sessionSecret,
  });

  // Centralized MARKA Storage, Media Library & Bidirectional Google Drive Sync
  registerStorageRoutes(app, {
    authService,
    storeGetter,
    storeSaver,
    auditLogger,
    sessionSecret: deps.sessionSecret,
  });

  // Advanced AI Knowledge Base (PDF/DOCX/TXT/CSV/XLSX ingestion, structured catalogs & retrieval test)
  registerKnowledgeRoutes(app, {
    authService,
    storeGetter,
    storeSaver,
    auditLogger,
  });

  // Sales & Revenue Engine (Catalog, Quotes, Invoices, Verified Payments & Revenue Dashboard)
  registerSalesRoutes(app, {
    authService,
    storeGetter,
    storeSaver,
    auditLogger,
  });

  // Team Operating System (Tasks, Internal Notes/@mentions, Notifications, Activity & Performance)
  registerTeamRoutes(app, {
    authService,
    storeGetter,
    storeSaver,
    auditLogger,
  });

  // Unified Notification Center (Inbox, Preferences, Owner & Platform Super-Admin Broadcasts)
  initNotificationRouter();
  registerNotificationRoutes(app, {
    authService,
    storeGetter,
    auditLogger,
  });

  // UX & Productivity Upgrade (Global Search, Saved Views, Bulk Actions, Recent Items, Import Assistant, Automation Extras)
  registerProductivityRoutes(app, {
    authService,
    storeGetter,
    storeSaver,
    auditLogger,
  });

  // Manual SaaS Subscriptions, Centralized Entitlements & Platform Admin Subscription Console
  registerQueuedAutomationDrainHandler((item) => {
    try {
      publishEvent(
        storeGetter(),
        {
          eventName: item.eventType,
          tenantId: item.tenantId,
          idempotencyKey: `drained:${item.id}`,
          source: 'system',
          origin: 'system',
          payload: item.payload,
        },
        { saveStore: storeSaver }
      );
    } catch (err) {
      console.warn('[SubscriptionDrain] Failed replaying queued event:', err);
    }
  });
  registerSubscriptionRoutes({
    app,
    requireAuth: authService.requireAuth,
    storeGetter,
    storeSaver,
    auditLogger,
  });

  // Social Media integration (Facebook Pages, Instagram Professional, TikTok Login Kit v2,
  // encrypted token storage, signed webhooks, multi-channel identities, manual contact merge).
  registerSocialRoutes(app, {
    authService,
    storeGetter,
    storeSaver,
    auditLogger,
    sessionSecret: deps.sessionSecret,
    onSocialInboundMessage: async ({ tenantId, platform, conversation, message, sendReply }) => {
      const store = storeGetter();
      const channel =
        platform === 'facebook'
          ? 'facebook_messenger'
          : platform === 'instagram'
            ? 'instagram_direct'
            : 'tiktok';
      const assignedCandidate = conversation.assignedAiAgentId
        ? store.aiAgents.find(
            (a) => a.tenantId === tenantId && a.id === conversation.assignedAiAgentId && a.status === 'active'
          )
        : undefined;
      const agent =
        (assignedCandidate && isAgentEligibleForChannel(tenantId, assignedCandidate, channel)
          ? assignedCandidate
          : undefined) || selectActiveAgent(store, tenantId, channel);
      if (!agent || !isAgentEligibleForChannel(tenantId, agent, channel)) {
        return;
      }
      const aiStatus = resolveConversationAIStatus(conversation, agent);
      if (aiStatus !== 'active') {
        return;
      }
      recordTenantAIEventReceived(tenantId);
      const aiRes = await runConversationAIPipeline({
        store,
        tenantId,
        agent,
        conversation,
        userMessageOverride: message.content,
        dispatchReply: false,
        idempotencyKey: `social_in:${platform}:${message.externalMessageId || message.id}`,
        saveStore: storeSaver,
        auditLogger,
        outgoingDispatcher,
      });
      if (aiRes.skipped) return;
      const agentCfg = getAgentRuntimeConfig(tenantId, agent.id);
      if (aiRes.shouldHandoff && agentCfg.stopAfterHandover) {
        setConversationAIStatus(conversation, 'human_handover');
        storeSaver();
      }
      if (aiRes.reply?.trim() && sendReply && platform !== 'tiktok') {
        await sendReply(aiRes.reply.trim());
      }
    },
  });

  // Invitation-only onboarding, activation, Google Sign-In, password recovery, and mobile verification.
  registerAuthOnboardingRoutes(app, {
    authService,
    rateLimiter,
    storeGetter,
    storeSaver,
    auditLogger,
    getClientIp,
    logSecurityEvent,
    sendRateLimited,
    setSessionCookie: (req, res, token, ttlMs) => setSessionCookie(req, res, token, ttlMs),
    isCustomStore: Boolean(deps.getStore),
    verifyGoogleIdToken: deps.verifyGoogleIdToken,
    sendEmail: deps.sendEmail,
    sendSms: deps.sendSms,
    googleConfiguredOverride: deps.googleConfiguredOverride,
  });

  registerGroupLiveReplyCompletedListener((ev) => {
    if (!ev.groupId) return;
    void emitGhlGroupEvent({
      eventId: `ai_${ev.externalMessageId}_${ev.aiStatus}`,
      eventKey: 'autorebh_group_ai_reply_completed',
      tenantId: ev.tenantId,
      conversationId: ev.conversationId,
      groupId: ev.groupId,
      groupName: ev.groupName || '',
      senderName: ev.senderName,
      senderJid: ev.senderJid,
      externalMessageId: ev.externalMessageId,
      messageId: ev.outgoingMessageId,
      aiStatus: ev.aiStatus,
      aiSource: 'autorebh',
      timestamp: new Date().toISOString(),
    }).catch(() => undefined);
  });

  const MAX_AVATAR_BYTES = 12 * 1024 * 1024; // 12 MB backend safety limit (client optimizer outputs ~50-350 KB)

  function detectImageFormat(buf: Buffer): 'png' | 'jpeg' | 'webp' | 'gif' | null {
    if (buf.length < 12) return null;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return 'png';
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'jpeg';
    }
    if (
      buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
    ) {
      return 'webp';
    }
    if (
      buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 &&
      (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61
    ) {
      return 'gif';
    }
    return null;
  }

  const { requireAuth, requirePermission } = authService;

  function getClientIp(req: Request): string {
    // Express `req.ip` safely honors the configured `trust proxy` hop count
    // instead of trusting arbitrary client-supplied X-Forwarded-For prefixes.
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }

  function logSecurityEvent(event: string, meta: Record<string, unknown>) {
    // Never log passwords, session tokens, encryption keys, or setup secrets.
    console.warn(JSON.stringify({ ts: new Date().toISOString(), event, ...meta }));
  }

  function sendRateLimited(res: Response, retryAfterMs: number) {
    const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({
      error: 'Too many authentication attempts. Please try again later.',
      retryAfterSeconds,
    });
  }

  function setSessionCookie(req: Request, res: Response, token: string, ttlMs?: number) {
    setSessionCookieHeader(req, res, token, ttlMs ?? authService.getSessionTtlMs());
  }

  function clearSessionCookie(req: Request, res: Response) {
    clearSessionCookieHeader(req, res);
  }

  function syncLinkedAuthUsersStatus(
    predicate: (u: AuthUserRecord) => boolean,
    nextStatus: 'active' | 'disabled'
  ) {
    const store = storeGetter();
    const { authUsers } = authService.ensureCollections(store);
    const now = new Date().toISOString();
    for (const u of authUsers) {
      if (!predicate(u)) continue;
      if (authService.isRootOwnerUserId(u.id)) continue;
      u.status = nextStatus;
      u.updatedAt = now;
      if (nextStatus === 'disabled') {
        authService.revokeUserSessions(u.id);
      }
    }
  }

  function handleAIError(res: Response, err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unexpected Gemini API error.';
    console.error('[AI Gateway Error]', msg);
    const status = /API_KEY|not configured|PERMISSION_DENIED/i.test(msg)
      ? 400
      : /RESOURCE_EXHAUSTED|429/i.test(msg)
        ? 429
        : 500;
    res.status(status).json({ error: msg });
  }

  function ensureAIProviders(tenantId: string): AIProviderConfig[] {
    const store = storeGetter();
    if (!Array.isArray(store.aiProviders)) {
      store.aiProviders = [];
    }
    const hasGemini = store.aiProviders.some((p) => p.tenantId === tenantId && p.isDefault);
    if (!hasGemini) {
      store.aiProviders.unshift({
        id: `prov_${tenantId}_gemini`,
        tenantId,
        name: 'Google Gemini (Default)',
        provider: 'Google Gemini',
        envVarName: 'GEMINI_API_KEY',
        models: [...DEFAULT_PROVIDER_MODELS['Google Gemini']],
        isDefault: true,
        createdAt: new Date().toISOString(),
      });
    }
    return store.aiProviders
      .filter((p) => p.tenantId === tenantId)
      .map((p) => ({
        ...p,
        configured: Boolean(process.env[p.envVarName]?.trim()),
      }));
  }

  function hashAuthorityCode(code: string, salt: string): string {
    return crypto.scryptSync(code, salt, 32).toString('hex');
  }

  function verifyAuthorityCode(code: string, expectedHash: string, salt: string): boolean {
    const actual = Buffer.from(hashAuthorityCode(code, salt), 'hex');
    const expected = Buffer.from(expectedHash, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  }

  function toPublicOwnerProfile(rec: OwnerProfileRecord): OwnerProfilePublic {
    const { pendingChallenge, ...rest } = rec;
    if (pendingChallenge && new Date(pendingChallenge.expiresAt).getTime() > Date.now()) {
      return {
        ...rest,
        pendingChange: {
          targetField: pendingChallenge.targetField,
          newValue: pendingChallenge.newValue,
          verifyVia: pendingChallenge.verifyVia,
          expiresAt: pendingChallenge.expiresAt,
          requestedAt: pendingChallenge.requestedAt,
        },
      };
    }
    return { ...rest, pendingChange: undefined };
  }

  function ensureHierarchyData(): {
    ownerProfile: OwnerProfileRecord;
    accountAdmins: AccountAdmin[];
  } {
    const store = storeGetter();
    let dirty = false;

    if (!store.ownerProfile) {
      store.ownerProfile = {
        id: 'owner_root',
        name: 'Mohamed Mahmoud',
        email: 'eng.m.mahmoud1997@gmail.com',
        phone: '',
        phoneLocked: false,
        updatedAt: new Date().toISOString(),
      };
      dirty = true;
    }

    if (!Array.isArray(store.accountAdmins)) {
      store.accountAdmins = [];
      dirty = true;
    }

    if (dirty) storeSaver();
    return {
      ownerProfile: store.ownerProfile,
      accountAdmins: store.accountAdmins,
    };
  }

  function serializeTenantForStore(store: AppStoreData, tenant: Tenant, auth?: AuthenticatedContext): Tenant {
    const sub = ensureTenantSubscription(store, tenant.id);
    const plan = getEffectivePlanConfig(sub.planId);
    return {
      ...tenant,
      plan: plan.name,
      aiActionLimit: plan.limits.aiActions as 5 | 10 | 20,
      isOwnerCompany: tenant.id === getOwnerCompanyTenantId(store),
      canManageBusiness: auth ? canManageBusinessWorkspace(auth, store, tenant.id) : undefined,
    };
  }

  function buildAssignablePlatformUsers(
    store: AppStoreData,
    auth?: AuthenticatedContext
  ): AssignablePlatformUser[] {
    const isRestrictedOwnerAdmin = auth?.hierarchyRole === 'owner_admin';
    const allowedSet = isRestrictedOwnerAdmin ? new Set(auth.allowedTenantIds) : null;
    return (store.authUsers || [])
      .filter((u) => {
        if (u.status === 'disabled') return false;
        if (!allowedSet) return true;
        if (u.platformScope === 'platform') return true;
        if (u.tenantId && allowedSet.has(u.tenantId)) return true;
        return (u.allowedTenantIds || []).some((tid) => allowedSet.has(tid));
      })
      .map((u) => {
        const resolved = authService.resolveAllowedTenants(store, u);
        return {
          id: u.id,
          name: u.name,
          email: u.email,
          phone: u.phone,
          role: u.role,
          actorRole: u.actorRole,
          hierarchyRole: resolveHierarchyRole(u.role, u.platformScope, u.actorRole),
          allowedTenantIds: allowedSet ? resolved.filter((tid) => allowedSet.has(tid)) : resolved,
          avatarUrl: u.avatarUrl,
        };
      })
      .sort((a, b) => {
        const order = { root_owner: 0, owner_admin: 1, business_admin: 2, editor: 3 };
        return order[a.hierarchyRole] - order[b.hierarchyRole];
      });
  }

  function ensureSingleTenantSession(tenantId: string): WhatsAppSession | null {
    const store = storeGetter();
    const matches = store.sessions.filter((s) => s.tenantId === tenantId);
    if (matches.length === 0) return null;
    if (matches.length === 1) return wa.reconcileSessionStatus(tenantId, matches[0]);
    const rank = (s: WhatsAppSession) => {
      const st =
        s.status === 'Connected'
          ? 4
          : s.status === 'QR Required'
            ? 3
            : s.status === 'Connecting' || s.status === 'Reconnecting'
              ? 2
              : 1;
      return st * 1e15 + (Date.parse(s.lastSeenAt || '') || 0);
    };
    matches.sort((a, b) => rank(b) - rank(a));
    const keeper = matches[0];
    store.sessions = store.sessions.filter((s) => s.tenantId !== tenantId || s.id === keeper.id);
    storeSaver();
    return wa.reconcileSessionStatus(tenantId, keeper);
  }

  function sanitizeSessionForAuth(
    auth: AuthenticatedContext,
    tenantId: string,
    session: WhatsAppSession | null
  ): WhatsAppSession | null {
    if (!session) return null;
    const store = storeGetter();
    const activeTeamUsers = store.users.filter((u) => u.tenantId === tenantId && u.status !== 'disabled').length;
    const activeBizAdmins = (store.accountAdmins || []).filter(
      (a) => a.scopeType === 'business' && a.scopeId === tenantId && a.status === 'active'
    ).length;
    const sharedWithCount = Math.max(1, activeTeamUsers + activeBizAdmins + 1);

    const canManage = hasPermission(auth, 'whatsapp:manage_session');
    const canViewStatus = hasPermission(auth, 'whatsapp:view_status');

    // Strip QR/pairing secrets unless the user is authorized to manage WhatsApp pairing/sessions
    if (!canViewStatus) {
      return {
        id: session.id,
        tenantId: session.tenantId,
        phoneNumber: session.status === 'Connected' ? session.phoneNumber : 'Managed by admin',
        displayName: session.displayName,
        status: session.status,
        library: session.library,
        workerId: 'redacted',
        credentialsEncrypted: session.credentialsEncrypted,
        credentialEncryptionStatus: session.credentialEncryptionStatus,
        lastSeenAt: session.lastSeenAt,
        messagesToday: session.messagesToday,
        reconnectAttempts: 0,
        sharedWithCount,
        canManageSession: false,
      };
    }

    return {
      ...session,
      qrPayload: canManage ? session.qrPayload : undefined,
      qrImageDataUrl: canManage ? session.qrImageDataUrl : undefined,
      pairingCode: canManage ? session.pairingCode : undefined,
      sharedWithCount,
      canManageSession: canManage,
      linkedByName: session.linkedByName || 'Administrator',
    };
  }

  function normalizeDigits(phone: string): string {
    return phone.replace(/[^\d]/g, '');
  }

  interface IncomingHistoryMessage {
    externalMessageId?: string;
    senderName: string;
    senderPushName?: string;
    senderPhone?: string;
    senderJid?: string;
    senderType: 'contact' | 'agent';
    messageType?: MessageType;
    content: string;
    replyToMessageId?: string;
    quotedMessageContent?: string;
    quotedSenderJid?: string;
    quotedFromMe?: boolean;
    mentionedJids?: string[];
    transcription?: string;
    media?: LiveIncomingHistoryMediaMeta;
    createdAt?: string;
  }

  interface IncomingHistoryChat {
    externalChatId?: string;
    type?: 'private' | 'group';
    subject?: string;
    waName?: string;
    pushName?: string;
    verifiedName?: string;
    phone?: string;
    isLidOnly?: boolean;
    participantCount?: number;
    unreadCount?: number;
    allowEmptyChat?: boolean;
    lastMessageAt?: string;
    preview?: string;
    messages: IncomingHistoryMessage[];
  }

  function parseWhatsAppExportTxt(rawText: string): IncomingHistoryMessage[] {
    const lines = rawText.replace(/\r\n/g, '\n').split('\n');
    const results: IncomingHistoryMessage[] = [];
    const iosRegex = /^\[([^\]]+)\]\s*([^:]+):\s*(.*)$/;
    const androidRegex =
      /^(\d{1,4}[\/.\-]\d{1,2}[\/.\-]\d{1,4},?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[APMapm]{2})?)\s*[-–]\s*([^:]+):\s*(.*)$/;

    const parseTimestamp = (raw: string): string => {
      const cleaned = raw.trim();
      const direct = Date.parse(cleaned);
      if (!Number.isNaN(direct)) return new Date(direct).toISOString();
      const dmy = cleaned.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
      if (dmy) {
        const day = Number(dmy[1]);
        const month = Number(dmy[2]) - 1;
        const year = Number(dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]);
        const hour = Number(dmy[4]);
        const minute = Number(dmy[5]);
        const second = Number(dmy[6] || 0);
        const dt = new Date(year, month, day, hour, minute, second);
        if (!Number.isNaN(dt.getTime())) return dt.toISOString();
      }
      return new Date().toISOString();
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (
        /end-to-end encrypted/i.test(line) ||
        line.includes('مشفرة تماماً') ||
        line.includes('مشفرة من طرف إلى طرف')
      ) {
        continue;
      }

      const m = line.match(iosRegex) || line.match(androidRegex);
      if (m) {
        const ts = parseTimestamp(m[1]);
        const senderRaw = m[2].trim();
        const body = m[3].trim();
        const isMe = /^(you|me|admin|أنت|انا|أنا)$/i.test(senderRaw);
        const phoneMatch = senderRaw.match(/\+?\d[\d\s\-]{7,15}\d/);
        results.push({
          externalMessageId: `imp_${results.length}_${senderRaw.slice(0, 8)}_${body.slice(0, 12)}`.replace(/\s+/g, '_'),
          senderName: senderRaw,
          senderPhone: phoneMatch ? phoneMatch[0].trim() : undefined,
          senderType: isMe ? 'agent' : 'contact',
          content: body,
          createdAt: ts,
        });
      } else if (results.length > 0) {
        results[results.length - 1].content += `\n${line}`;
      }
    }

    return results;
  }

  function buildSessionHistorySnapshot(tenantId: string, phoneNumber: string): IncomingHistoryChat[] {
    const digits = normalizeDigits(phoneNumber) || '201005550199';
    const seed = digits.slice(-4);
    const now = Date.now();
    const h = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
    const d = (daysAgo: number, extraHours = 0) => h(daysAgo * 24 + extraHours);

    return [
      {
        externalChatId: `201014448821_${seed}@s.whatsapp.net`,
        type: 'private',
        subject: 'Khaled Mansour',
        phone: '+20 101 444 8821',
        unreadCount: 2,
        messages: [
          {
            externalMessageId: `hist_${tenantId}_${seed}_p1_1`,
            senderName: 'Khaled Mansour',
            senderPhone: '+20 101 444 8821',
            senderType: 'contact',
            content: 'السلام عليكم، أنا خالد من شركة مدار للاستثمار في القاهرة، عايز أعرف تفاصيل باقات ربط واتساب.',
            createdAt: d(3, 4),
          },
          {
            externalMessageId: `hist_${tenantId}_${seed}_p1_2`,
            senderName: 'Sales Team',
            senderType: 'agent',
            content:
              'أهلاً بحضرتك يا أستاذ خالد! يسعدنا نساعدك. عندنا باقة Starter وGrowth وEnterprise حسب عدد الفريق وإجراءات الذكاء الاصطناعي.',
            createdAt: d(3, 3.6),
          },
        ],
      },
      {
        externalChatId: `grp_vip_sales_${seed}@g.us`,
        type: 'group',
        subject: 'VIP Clients · Sales Follow-up',
        participantCount: 18,
        unreadCount: 3,
        messages: [
          {
            externalMessageId: `hist_${tenantId}_${seed}_g1_1`,
            senderName: 'Tarek El-Sayed',
            senderPhone: '+20 111 222 7788',
            senderType: 'contact',
            content: 'صباح الخير يا جماعة، محتاجين نتابع عرض السعر الخاص بشركة النور قبل نهاية الأسبوع.',
            createdAt: d(2, 10),
          },
        ],
      },
    ];
  }

  function autoExtractFieldsFromText(
    text: string,
    customFields: CustomField[]
  ): { standard: Partial<Contact>; custom: Record<string, string | number | boolean> } {
    const standard: Partial<Contact> = {};
    const custom: Record<string, string | number | boolean> = {};
    if (!text?.trim()) return { standard, custom };

    if (/[\u0600-\u06FF]/.test(text)) standard.language = 'Arabic';
    else if (/[a-zA-Z]{3,}/.test(text)) standard.language = 'English';

    const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    if (emailMatch) standard.email = emailMatch[0].toLowerCase();

    const urlMatch = text.match(/https?:\/\/[^\s]+|www\.[^\s]+/i);
    if (urlMatch) standard.website = urlMatch[0];

    const budgetMatch = text.match(
      /(?:ميزانية|ميزانيتي|budget|سعر|حدود|حوالي)?\s*(\d[\d,.]*)\s*(egp|usd|sar|aed|جنيه|دولار|ريال|درهم|\$|€)/i
    );
    if (budgetMatch) {
      standard.budget = `${budgetMatch[1]} ${budgetMatch[2].toUpperCase()}`;
    }

    const cityRules: Array<[RegExp, string, string]> = [
      [/(?:القاهرة|cairo|مدينة نصر|المعادي|التجمع)/i, 'Cairo', 'Egypt'],
      [/(?:الجيزة|giza|الشيخ زايد|أكتوبر|october)/i, 'Giza', 'Egypt'],
      [/(?:الإسكندرية|الاسكندرية|alexandria|alex)/i, 'Alexandria', 'Egypt'],
      [/(?:الرياض|riyadh)/i, 'Riyadh', 'Saudi Arabia'],
      [/(?:جدة|jeddah)/i, 'Jeddah', 'Saudi Arabia'],
      [/(?:دبي|dubai)/i, 'Dubai', 'UAE'],
      [/(?:أبوظبي|ابوظبي|abu dhabi)/i, 'Abu Dhabi', 'UAE'],
    ];
    for (const [rx, city, country] of cityRules) {
      if (rx.test(text)) {
        standard.city = city;
        standard.country = country;
        break;
      }
    }

    const companyMatch = text.match(/(?:شركة|عيادة|متجر|مجموعة|company|from|at)\s+([^\n,،.!?]{2,36})/i);
    if (companyMatch) standard.company = companyMatch[1].trim();

    for (const cf of customFields) {
      const k = cf.key.toLowerCase();
      const n = cf.name.toLowerCase();
      if ((k.includes('budget') || n.includes('budget') || n.includes('ميزانية')) && standard.budget) {
        custom[cf.key] =
          cf.fieldType === 'number'
            ? Number(standard.budget.replace(/[^\d.]/g, '')) || standard.budget
            : standard.budget;
      } else if ((k.includes('city') || n.includes('city') || n.includes('مدينة')) && standard.city) {
        custom[cf.key] = standard.city;
      } else if ((k.includes('company') || n.includes('company') || n.includes('شركة')) && standard.company) {
        custom[cf.key] = standard.company;
      } else if ((k.includes('email') || n.includes('email') || n.includes('بريد')) && standard.email) {
        custom[cf.key] = standard.email;
      } else if ((k.includes('web') || n.includes('موقع')) && standard.website) {
        custom[cf.key] = standard.website;
      } else if (cf.fieldType === 'number') {
        const numHint = text.match(/(?:فروع|branches|عيادات|clinics|موظفين|team|seats|users|أعضاء)\s*[:=]?\s*(\d+)/i);
        if (
          numHint &&
          (k.includes('branch') ||
            k.includes('clinic') ||
            k.includes('size') ||
            k.includes('seat') ||
            n.includes('فروع') ||
            n.includes('عدد'))
        ) {
          custom[cf.key] = Number(numHint[1]);
        }
      }
    }

    return { standard, custom };
  }

  function applyExtractedIfEmpty(
    contact: Contact,
    extracted: { standard: Partial<Contact>; custom: Record<string, string | number | boolean> }
  ): string[] {
    const updated: string[] = [];
    for (const [k, v] of Object.entries(extracted.standard)) {
      if (!v) continue;
      const key = k as keyof Contact;
      if (!contact[key]) {
        (contact as unknown as Record<string, unknown>)[key] = v;
        updated.push(k);
      }
    }
    for (const [k, v] of Object.entries(extracted.custom)) {
      if (v === undefined || v === null || v === '') continue;
      const existing = contact.customFields[k];
      if (existing === undefined || existing === null || existing === '') {
        contact.customFields[k] = v;
        updated.push(k);
      }
    }
    return updated;
  }

  function ensureContactForIncomingMessage(
    tenantId: string,
    params: {
      phone?: string;
      whatsappName?: string;
      pushName?: string;
      verifiedBusinessName?: string;
      externalChatId?: string;
      isLidOnly?: boolean;
      messageText: string;
      source?: string;
    }
  ): { contact: Contact; autoCreated: boolean; updatedFields: string[] } {
    const store = storeGetter();
    const lidMap = store.lidMappings?.[tenantId] || {};
    const externalIsLid = isLidJid(params.externalChatId) || Boolean(params.isLidOnly);

    // Derive REAL phone only from @s.whatsapp.net or verified explicit phone/mapping — NEVER invent from @lid!
    const validPhone =
      validateExplicitPhone(params.phone) ||
      extractRealPhoneFromJid(params.externalChatId, lidMap);
    const digits = validPhone ? normalizeDigits(validPhone) : '';
    const waId = digits
      ? `${digits}@s.whatsapp.net`
      : params.externalChatId || `unknown_${Date.now()}@lid`;
    const isLidOnly = !validPhone && externalIsLid;
    const cleanPhone = validPhone || '';
    const cleanWaName = sanitizeAutoContactName(params.whatsappName) || undefined;
    const cleanPushName = sanitizeAutoContactName(params.pushName) || undefined;
    const cleanVerifiedName = sanitizeAutoContactName(params.verifiedBusinessName) || undefined;
    const displayName = resolveContactDisplayName({
      waName: cleanWaName,
      pushName: cleanPushName,
      verifiedName: cleanVerifiedName,
      phone: validPhone,
    });

    const tenantCustomFields = store.customFields.filter(
      (f) => f.tenantId === tenantId && f.entityType === 'contact'
    );
    const extracted = autoExtractFieldsFromText(params.messageText, tenantCustomFields);

    let contact = store.contacts.find(
      (c) =>
        c.tenantId === tenantId &&
        ((digits && c.phone && normalizeDigits(c.phone) === digits) ||
          (params.externalChatId && c.whatsappId === params.externalChatId) ||
          c.whatsappId === waId)
    );

    let autoCreated = false;
    let updatedFields: string[] = [];

    if (!contact) {
      autoCreated = true;
      contact = {
        id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        tenantId,
        name: displayName,
        nameLocked: false,
        whatsappName: cleanWaName,
        pushName: cleanPushName,
        verifiedBusinessName: cleanVerifiedName,
        phone: cleanPhone,
        isLidOnly,
        whatsappId: waId,
        source: params.source || 'Private WhatsApp',
        leadStatus: 'new',
        tags: ['New Lead'],
        customFields: {},
        createdAt: new Date().toISOString(),
        lastActivityAt: new Date().toISOString(),
      };
      updatedFields = applyExtractedIfEmpty(contact, extracted);
      store.contacts.unshift(contact);
      auditLogger(
        tenantId,
        'WhatsApp Sync',
        `Auto-registered contact ${contact.name} (${contact.phone || 'phone unavailable'})`,
        'contact',
        contact.id
      );
    } else {
      // Never overwrite manually saved CRM contact name!
      if (cleanWaName && !contact.whatsappName) {
        contact.whatsappName = cleanWaName;
        updatedFields.push('whatsappName');
      }
      if (cleanPushName && !contact.pushName) {
        contact.pushName = cleanPushName;
        updatedFields.push('pushName');
      }
      if (cleanVerifiedName && !contact.verifiedBusinessName) {
        contact.verifiedBusinessName = cleanVerifiedName;
        updatedFields.push('verifiedBusinessName');
      }
      if (!contact.phone && validPhone) {
        contact.phone = validPhone;
        contact.isLidOnly = false;
        contact.whatsappId = `${digits}@s.whatsapp.net`;
        updatedFields.push('phone');
      }
      if (!contact.nameLocked) {
        const improved = resolveContactDisplayName({
          savedName: contact.name,
          nameLocked: contact.nameLocked,
          waName: contact.whatsappName || cleanWaName,
          pushName: contact.pushName || cleanPushName,
          verifiedName: contact.verifiedBusinessName || cleanVerifiedName,
          phone: contact.phone || validPhone,
        });
        if (improved && improved !== 'Unknown Contact' && contact.name === 'Unknown Contact') {
          contact.name = improved;
          updatedFields.push('name');
        }
      }
      updatedFields = [...updatedFields, ...applyExtractedIfEmpty(contact, extracted)];
      contact.lastActivityAt = new Date().toISOString();
    }

    return { contact, autoCreated, updatedFields };
  }

  async function ingestWhatsAppHistoryChats(
    tenantId: string,
    session: WhatsAppSession,
    chats: IncomingHistoryChat[],
    source: NonNullable<WhatsAppHistorySyncSummary['source']>
  ): Promise<WhatsAppHistorySyncSummary> {
    const store = storeGetter();
    let privateChatsSynced = 0;
    let groupChatsSynced = 0;
    let messagesSynced = 0;
    let contactsCreated = 0;
    let contactsUpdated = 0;
    const liveCreatedForRealtime: Array<{ message: Message; conversation: Conversation }> = [];

    async function buildAvailableIncomingMedia(
      incoming: LiveIncomingHistoryMediaMeta,
      msgType: MessageType,
      conversationId: string,
      messageId: string
    ): Promise<MessageMedia> {
      const buffer = incoming.buffer!;
      const asset = await persistMediaAsset({
        tenantId,
        buffer,
        mimeType: incoming.mimeType,
        originalFileName: incoming.fileName,
        kind: 'message_media',
        conversationId,
        messageId,
        validateStrict: false,
      });
      let durationSeconds = incoming.durationSeconds;
      let waveform = incoming.waveform;
      if ((msgType === 'voice' || msgType === 'audio') && (!durationSeconds || !waveform || waveform.length === 0)) {
        const meta = await extractAudioMetadata(buffer, asset.mimeType).catch(() => ({
          durationSeconds: undefined,
          waveform: undefined,
        }));
        if (!durationSeconds && meta.durationSeconds) durationSeconds = meta.durationSeconds;
        if ((!waveform || waveform.length === 0) && meta.waveform) waveform = meta.waveform;
      }
      const isAnimated =
        msgType === 'sticker'
          ? incoming.isAnimated ?? isAnimatedWebpBuffer(buffer)
          : incoming.isAnimated;
      return {
        id: asset.id,
        mimeType: asset.mimeType,
        fileName: asset.fileName,
        sizeBytes: asset.sizeBytes,
        durationSeconds,
        waveform,
        isVoiceNote: Boolean(incoming.isVoiceNote || msgType === 'voice'),
        isAnimated,
        width: incoming.width,
        height: incoming.height,
        caption: incoming.caption,
        url: `/api/v1/media/${asset.id}`,
        status: 'available',
        processingState: 'stored',
        sha256: asset.sha256,
        retryCount: incoming.retryCount,
      };
    }

    // Pre-index tenant messages once per batch to avoid O(chats * totalMessages) scans (21k+ messages!)
    const latestMsgByConv = new Map<string, Message>();
    const msgCountByConv = new Map<string, number>();
    for (const msg of store.messages) {
      if (msg.tenantId !== tenantId) continue;
      msgCountByConv.set(msg.conversationId, (msgCountByConv.get(msg.conversationId) || 0) + 1);
      const prevLatest = latestMsgByConv.get(msg.conversationId);
      if (!prevLatest || msg.createdAt >= prevLatest.createdAt) {
        latestMsgByConv.set(msg.conversationId, msg);
      }
    }

    for (const rawChat of chats) {
      if (!Array.isArray(rawChat.messages)) continue;
      if (rawChat.messages.length === 0 && !rawChat.allowEmptyChat) continue;

      const isGroup =
        rawChat.type === 'group' ||
        Boolean(rawChat.externalChatId && rawChat.externalChatId.endsWith('@g.us'));
      const chatType: 'private' | 'group' = isGroup ? 'group' : 'private';

      const combinedText = rawChat.messages
        .filter((m) => m.senderType === 'contact')
        .map((m) => m.content)
        .join('\n');

      let primaryContact: Contact | undefined;
      if (chatType === 'private') {
        const contactSender = rawChat.messages.find((m) => m.senderType === 'contact');
        const phone = rawChat.phone || contactSender?.senderPhone;
        const synced = ensureContactForIncomingMessage(tenantId, {
          phone,
          whatsappName: rawChat.waName || rawChat.subject,
          pushName: rawChat.pushName || contactSender?.senderPushName || contactSender?.senderName,
          verifiedBusinessName: rawChat.verifiedName,
          externalChatId: rawChat.externalChatId,
          isLidOnly: rawChat.isLidOnly,
          messageText: combinedText,
          source: 'WhatsApp History Sync',
        });
        primaryContact = synced.contact;
        if (synced.autoCreated) contactsCreated += 1;
        else if (synced.updatedFields.length > 0) contactsUpdated += 1;
      }

      const externalChatId =
        rawChat.externalChatId ||
        (chatType === 'group'
          ? `grp_${(rawChat.subject || 'group').toLowerCase().replace(/[^a-z0-9]+/g, '_')}@g.us`
          : primaryContact?.whatsappId || `priv_${Date.now()}@s.whatsapp.net`);

      const subject =
        chatType === 'group'
          ? rawChat.subject?.trim() || 'WhatsApp Group'
          : primaryContact?.name || rawChat.subject?.trim() || 'WhatsApp Contact';

      let conv = store.conversations.find(
        (cv) =>
          cv.tenantId === tenantId &&
          cv.type === chatType &&
          (cv.externalChatId === externalChatId ||
            (chatType === 'private' && primaryContact && cv.contactId === primaryContact.id) ||
            (chatType === 'group' && cv.subject === subject))
      );

      if (!conv) {
        conv = {
          id: `cv_sync_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          tenantId,
          externalChatId,
          type: chatType,
          contactId: chatType === 'private' ? primaryContact?.id : undefined,
          subject,
          participantCount: chatType === 'group' ? rawChat.participantCount || 4 : undefined,
          status: 'open',
          tags: primaryContact ? [...primaryContact.tags] : ['WhatsApp Group'],
          unreadCount: Math.max(0, rawChat.unreadCount || 0),
          aiEnabled: true,
          aiPausedByHuman: false,
          lastMessagePreview:
            rawChat.preview ||
            (rawChat.messages.length === 0
              ? chatType === 'group'
                ? 'Group synced from WhatsApp'
                : 'Chat synced from WhatsApp'
              : ''),
          lastMessageAt: rawChat.lastMessageAt || new Date().toISOString(),
        };
        store.conversations.unshift(conv);
        if (chatType === 'group') {
          groupChatsSynced += 1;
          if (source === 'manual_sync' && conv.externalChatId.endsWith('@g.us')) {
            void emitGhlGroupEvent({
              eventId: `grp_join_${conv.id}`,
              eventKey: 'autorebh_group_joined',
              tenantId,
              conversationId: conv.id,
              groupId: conv.externalChatId,
              groupName: conv.subject,
              timestamp: new Date().toISOString(),
            }).catch(() => undefined);
          }
        } else {
          privateChatsSynced += 1;
        }
      } else if (chatType === 'group' && rawChat.participantCount) {
        conv.participantCount = Math.max(conv.participantCount || 0, rawChat.participantCount);
      }

      const sortedMessages = [...rawChat.messages].sort(
        (a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()
      );

      let convAddedMsg = false;
      for (let idx = 0; idx < sortedMessages.length; idx++) {
        const m = sortedMessages[idx];
        const msgType: MessageType = m.messageType || 'text';
        const hasMedia = Boolean(m.media);
        if (!m.content?.trim() && !hasMedia) continue;

        const extMsgId =
          m.externalMessageId ||
          `sync_${externalChatId}_${idx}_${m.senderName.slice(0, 8)}_${(m.content || msgType).slice(0, 12)}`.replace(/\s+/g, '_');

        const existingMsg = store.messages.find(
          (existing) =>
            existing.tenantId === tenantId &&
            existing.externalMessageId === extMsgId &&
            (existing.conversationId === conv!.id || m.senderType === 'agent')
        );
        if (existingMsg) {
          if (
            existingMsg.media &&
            existingMsg.media.status !== 'available' &&
            m.media?.status === 'available' &&
            m.media.buffer &&
            m.media.buffer.length > 0
          ) {
            try {
              existingMsg.messageType = msgType;
              existingMsg.media = await buildAvailableIncomingMedia(m.media, msgType, conv.id, existingMsg.id);
              convAddedMsg = true;
            } catch (err) {
              console.error('[IncomingMedia] Failed upgrading existing message media:', err);
              existingMsg.media = {
                ...existingMsg.media,
                status: 'failed',
                processingState: 'download_failed',
                errorReason: 'Incoming media could not be persisted to durable storage.',
              };
            }
          }
          continue;
        }

        if (
          m.externalMessageId &&
          m.senderType === 'agent' &&
          outgoingDispatcher.reconcileOutboundEcho(tenantId, externalChatId, m.externalMessageId, m.content || '')
        ) {
          continue;
        }

        let senderId = 'agent_sync';
        let senderName = m.senderName?.trim() || (m.senderType === 'agent' ? 'Agent' : subject);
        if (m.senderType === 'contact') {
          if (chatType === 'private' && primaryContact) {
            senderId = primaryContact.id;
            senderName = primaryContact.name || primaryContact.whatsappName || primaryContact.pushName || senderName;
          } else {
            const groupSender = ensureContactForIncomingMessage(tenantId, {
              phone: m.senderPhone,
              pushName: m.senderPushName || senderName,
              externalChatId: m.senderPhone
                ? undefined
                : m.senderJid || `grp_member_${senderName.toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]+/gi, '_')}@lid`,
              messageText: m.content || '',
              source: `Group Sync · ${subject}`,
            });
            senderId = groupSender.contact.id;
            senderName = groupSender.contact.name || groupSender.contact.whatsappName || senderName;
            if (groupSender.autoCreated) contactsCreated += 1;
            else if (groupSender.updatedFields.length > 0) contactsUpdated += 1;
          }
        }

        const createdAt =
          m.createdAt && !Number.isNaN(Date.parse(m.createdAt))
            ? new Date(m.createdAt).toISOString()
            : new Date(Date.now() - (sortedMessages.length - idx) * 60_000).toISOString();

        const newMsgId = `m_sync_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`;

        let savedMedia: MessageMedia | undefined;
        if (m.media) {
          if (m.media.status === 'available' && m.media.buffer && m.media.buffer.length > 0) {
            try {
              savedMedia = await buildAvailableIncomingMedia(m.media, msgType, conv.id, newMsgId);
            } catch (err) {
              console.error('[IncomingMedia] Failed persisting incoming binary media:', err);
              savedMedia = {
                id: `med_fail_${newMsgId}`,
                mimeType: m.media.mimeType,
                fileName: m.media.fileName,
                sizeBytes: m.media.sizeBytes,
                durationSeconds: m.media.durationSeconds,
                waveform: m.media.waveform,
                isVoiceNote: Boolean(m.media.isVoiceNote || msgType === 'voice'),
                isAnimated: m.media.isAnimated,
                caption: m.media.caption,
                status: 'failed',
                processingState: 'download_failed',
                retryCount: m.media.retryCount,
                errorReason: 'Incoming media could not be persisted to durable storage.',
              };
            }
          } else {
            savedMedia = {
              id: `med_fail_${newMsgId}`,
              mimeType: m.media.mimeType,
              fileName: m.media.fileName,
              sizeBytes: m.media.sizeBytes,
              durationSeconds: m.media.durationSeconds,
              waveform: m.media.waveform,
              isVoiceNote: Boolean(m.media.isVoiceNote || msgType === 'voice'),
              isAnimated: m.media.isAnimated,
              caption: m.media.caption,
              status: m.media.status === 'expired' ? 'expired' : 'failed',
              processingState: 'download_failed',
              retryCount: m.media.retryCount,
              errorReason: m.media.errorReason || 'Media download failed or media expired on WhatsApp.',
            };
          }
        }

        const displayContent = (m.content || '').trim();
        const msgObj: Message = {
          id: newMsgId,
          tenantId,
          conversationId: conv.id,
          externalMessageId: extMsgId,
          senderId,
          senderName,
          senderType: m.senderType,
          messageType: msgType,
          content: displayContent,
          media: savedMedia,
          senderJid: m.senderJid || undefined,
          replyToMessageId: m.replyToMessageId || undefined,
          quotedMessageContent: m.quotedMessageContent || undefined,
          quotedSenderJid: m.quotedSenderJid || undefined,
          quotedFromMe: m.quotedFromMe,
          mentionedJids: m.mentionedJids || undefined,
          transcription: m.transcription || undefined,
          status: m.senderType === 'agent' ? (source === 'pair_auto' ? 'read' : 'sent') : 'delivered',
          createdAt,
        };
        store.messages.push(msgObj);
        if (source === 'manual_sync' || source === 'pair_auto') {
          liveCreatedForRealtime.push({ message: msgObj, conversation: conv });
        }
        const prevCount = msgCountByConv.get(conv.id) || 0;
        msgCountByConv.set(conv.id, prevCount + 1);
        const prevLatest = latestMsgByConv.get(conv.id);
        if (!prevLatest || createdAt >= prevLatest.createdAt) {
          latestMsgByConv.set(conv.id, msgObj);
        }
        if (source === 'manual_sync' && m.senderType === 'contact') {
          outgoingDispatcher.handleInboundMessage({
            tenantId,
            conversationId: conv.id,
            inboundMessageId: newMsgId,
            createdAt,
          });
        }
        if (source === 'manual_sync') {
          const isIncoming = m.senderType === 'contact';
          const channel = chatType === 'group' ? 'whatsapp_group' : 'whatsapp_private';
          const msgSignals = detectMessageContentSignals(displayContent);
          const contactObj = conv.contactId
            ? store.contacts.find((c) => c.id === conv!.contactId && c.tenantId === tenantId)
            : undefined;
          const eventPayload: Record<string, unknown> = {
            messageId: newMsgId,
            externalMessageId: extMsgId,
            messageText: displayContent,
            messageType: msgType,
            direction: isIncoming ? 'incoming' : 'outgoing',
            senderType: isIncoming ? 'customer' : 'employee',
            senderId,
            senderName,
            channel,
            channelAccount: session.id,
            conversationId: conv.id,
            conversationStatus: conv.status,
            contactId: conv.contactId,
            contactName: contactObj?.name || conv.subject,
            contactPhone: contactObj?.phone,
            contactEmail: contactObj?.email,
            tags: contactObj?.tags || conv.tags || [],
            assignedUser: conv.assignedUserId,
            groupId: chatType === 'group' ? conv.externalChatId : undefined,
            deliveryStatus: isIncoming ? 'delivered' : 'sent',
            media: savedMedia
              ? {
                  mimeType: savedMedia.mimeType,
                  fileName: savedMedia.fileName,
                  sizeBytes: savedMedia.sizeBytes,
                  durationSeconds: savedMedia.durationSeconds,
                }
              : undefined,
            aiIntent: conv.lastIntent,
            language: msgSignals.language,
            hasUrl: msgSignals.hasUrl,
            hasPhone: msgSignals.hasPhone,
            hasEmail: msgSignals.hasEmail,
            hasNumber: msgSignals.hasNumber,
            messageSource: 'whatsapp_live',
            isFirstIncoming: isIncoming && prevCount === 0,
            timestamp: createdAt,
          };
          const emitOpts = { saveStore: storeSaver };
          if (isIncoming) {
            publishEvent(store, { eventName: 'message.incoming.received', tenantId, idempotencyKey: `wa:${extMsgId}:in`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
            if (prevCount === 0) {
              publishEvent(store, { eventName: 'message.incoming.first', tenantId, idempotencyKey: `wa:${extMsgId}:first`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
            }
            publishEvent(store, { eventName: conv.status === 'resolved' ? 'message.incoming.conversation_closed' : 'message.incoming.conversation_open', tenantId, idempotencyKey: `wa:${extMsgId}:cstatus`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
            publishEvent(store, { eventName: `message.type.${msgType}`, tenantId, idempotencyKey: `wa:${extMsgId}:type`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
            if (chatType === 'group') {
              publishEvent(store, { eventName: 'group.message_received', tenantId, idempotencyKey: `wa:${extMsgId}:grp`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
              if (msgType !== 'text') {
                publishEvent(store, { eventName: 'whatsapp.group_media_received', tenantId, idempotencyKey: `wa:${extMsgId}:grpmed`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
              }
            } else {
              publishEvent(store, { eventName: 'whatsapp.private_message', tenantId, idempotencyKey: `wa:${extMsgId}:priv`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
            }
            if (msgType !== 'text') {
              publishEvent(store, { eventName: 'whatsapp.media_received', tenantId, idempotencyKey: `wa:${extMsgId}:med`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
            }
            if (msgSignals.hasUrl) publishEvent(store, { eventName: 'message.content.contains_url', tenantId, idempotencyKey: `wa:${extMsgId}:url`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
            if (msgSignals.hasPhone) publishEvent(store, { eventName: 'message.content.contains_phone', tenantId, idempotencyKey: `wa:${extMsgId}:phone`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
            if (msgSignals.hasEmail) publishEvent(store, { eventName: 'message.content.contains_email', tenantId, idempotencyKey: `wa:${extMsgId}:email`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
            if (msgSignals.hasNumber) publishEvent(store, { eventName: 'message.content.contains_number', tenantId, idempotencyKey: `wa:${extMsgId}:num`, source: 'whatsapp', origin: 'customer', payload: eventPayload }, emitOpts);
            // Trigger GHL-style Conversation AI Runtime via durable server-side queues (never blocks WhatsApp ingest!)
            const autoConv = conv;
            const autoContact = contactObj;
            if (chatType === 'group') {
              const recentContext = store.messages
                .filter((msg) => msg.tenantId === tenantId && msg.conversationId === conv!.id)
                .slice(-5)
                .map((msg) => `${msg.senderName}: ${msg.content || `[${msg.messageType}]`}`)
                .join('\n');
              void emitGhlGroupEvent({
                eventId: `grp_msg_${extMsgId}`,
                eventKey: 'autorebh_group_message_received',
                tenantId,
                conversationId: conv.id,
                groupId: conv.externalChatId,
                groupName: conv.subject,
                senderName,
                senderJid: m.senderJid || undefined,
                senderPhone: m.senderPhone || undefined,
                messageId: newMsgId,
                externalMessageId: extMsgId,
                messageText: displayContent,
                messageType: msgType,
                replyToMessageId: m.replyToMessageId || undefined,
                aiStatus: conv.aiStatus || (conv.aiEnabled ? 'active' : 'disabled'),
                groupContext: recentContext,
                isFromAutomation: false,
                timestamp: createdAt,
              }).catch(() => undefined);
              const assignedGroupAgent = autoConv.assignedAiAgentId
                ? store.aiAgents.find(
                    (a) => a.tenantId === tenantId && a.id === autoConv.assignedAiAgentId && a.status === 'active'
                  )
                : undefined;
              const groupAgent =
                (assignedGroupAgent && isAgentEligibleForChannel(tenantId, assignedGroupAgent, 'whatsapp_group')
                  ? assignedGroupAgent
                  : undefined) || selectActiveAgent(store, tenantId, 'whatsapp_group');
              if (!groupAgent) {
                recordTenantAIEventReceived(tenantId);
              } else if (groupAgent.groupPolicy === 'live_reply') {
                recordTenantAIEventReceived(tenantId);
                const enqueueRes = enqueueGroupLiveReplyJob({
                  tenantId,
                  sessionId: session.id,
                  agent: groupAgent,
                  conversation: autoConv,
                  message: msgObj,
                  config: getAgentRuntimeConfig(tenantId, groupAgent.id).liveReplyConfig,
                });
                if (enqueueRes.enqueued) {
                  void processDueGroupLiveReplyJobs({
                    store,
                    saveStore: storeSaver,
                    auditLogger,
                    outgoingDispatcher,
                    isTenantConnected: (tid) => wa.isLiveSocketConnected(tid),
                    executeJob: async ({ job, agent, conversation, config, quotedTarget, signal }) => {
                      const aiRes = await runConversationAIPipeline({
                        store,
                        tenantId: job.tenantId,
                        agent,
                        conversation,
                        userMessageOverride: job.transcription || job.content || `[${job.messageType} message]`,
                        dispatchReply: true,
                        idempotencyKey: `wa_glr:${job.externalMessageId}`,
                        sessionId: job.sessionId,
                        ownAccountJid: session.phoneNumber ? `${session.phoneNumber.replace(/[^\d]/g, '')}@s.whatsapp.net` : undefined,
                        ownPhoneNumber: session.phoneNumber,
                        currentMessageMeta: {
                          externalMessageId: job.externalMessageId,
                          senderJid: job.senderJid,
                          senderName: job.senderName,
                          senderType: 'contact',
                          messageType: job.messageType,
                          text: job.content,
                          transcription: job.transcription,
                          hasMedia: job.messageType !== 'text',
                          replyToMessageId: job.replyToMessageId,
                          quotedMessageContent: job.quotedMessageContent,
                          quotedSenderJid: job.quotedSenderJid,
                          quotedFromMe: job.quotedFromMe,
                          mentionedJids: job.mentionedJids,
                          timestamp: job.createdAt,
                        },
                        quotedTarget,
                        maxGroupContextMessages: config.maxGroupContextMessages,
                        bypassPolicyCheck: true,
                        signal,
                        saveStore: storeSaver,
                        auditLogger,
                        outgoingDispatcher,
                        mediaResolver: resolveTenantMediaBuffer,
                        onMessageUpdated: publishMessageTranscriptionUpdated,
                      });
                      return {
                        reply: aiRes.reply,
                        model: aiRes.log.model,
                        kbRetrievalStatus: aiRes.log.kbRetrievalStatus,
                        actionsExecuted: aiRes.actionsExecuted.map((a) => ({
                          actionId: a.actionId,
                          status: a.status,
                          durationMs: a.durationMs,
                        })),
                        outgoingMessageId: aiRes.dispatched?.messageId,
                        outgoingStatus: aiRes.log.outgoingStatus,
                        shouldHandoff: aiRes.shouldHandoff,
                        skipped: aiRes.skipped,
                        skipReason: aiRes.skipReason,
                        error: aiRes.log.status === 'failed' ? aiRes.log.errorMessage || 'AI generation failed.' : undefined,
                        retryable: false,
                        totalDurationMs: aiRes.log.totalDurationMs,
                      };
                    },
                  }, { tenantId, maxJobs: 5 }).catch((err) => {
                    console.warn('[GroupLiveReply] Immediate drain warning:', err instanceof Error ? err.message : err);
                  });
                }
              } else if (groupAgent.groupPolicy === 'mention_only' || groupAgent.groupPolicy === 'direct_question') {
                const enq = enqueueAIAutoReplyJob({
                  tenantId,
                  sessionId: session.id,
                  agent: groupAgent,
                  conversation: autoConv,
                  contact: autoContact,
                  channel: 'whatsapp_group',
                  message: msgObj,
                  idempotencyKey: `wa_ai:${tenantId}:${autoConv.id}:${extMsgId}`,
                  ownAccountJid: session.phoneNumber ? `${session.phoneNumber.replace(/[^\d]/g, '')}@s.whatsapp.net` : undefined,
                  ownPhoneNumber: session.phoneNumber,
                  quotedTarget: autoConv.externalChatId
                    ? {
                        externalMessageId: extMsgId,
                        remoteJid: autoConv.externalChatId,
                        participantJid: msgObj.senderJid,
                        text: displayContent || msgObj.transcription || '',
                        fromMe: false,
                      }
                    : undefined,
                });
                if (enq.enqueued) {
                  void drainAutoReplyQueue({ tenantId, maxJobs: 5 }).catch((err) => {
                    console.warn('[AIAutoReplyQueue] Immediate group drain warning:', err instanceof Error ? err.message : err);
                  });
                }
              } else {
                recordTenantAIEventReceived(tenantId);
              }
            } else {
              const privateAgent = selectActiveAgent(store, tenantId, 'whatsapp_private');
              if (privateAgent && isAgentEligibleForChannel(tenantId, privateAgent, 'whatsapp_private')) {
                const enq = enqueueAIAutoReplyJob({
                  tenantId,
                  sessionId: session.id,
                  agent: privateAgent,
                  conversation: autoConv,
                  contact: autoContact,
                  channel: 'whatsapp_private',
                  message: msgObj,
                  idempotencyKey: `wa_ai:${tenantId}:${autoConv.id}:${extMsgId}`,
                });
                if (enq.enqueued) {
                  void drainAutoReplyQueue({ tenantId, maxJobs: 5 }).catch((err) => {
                    console.warn('[AIAutoReplyQueue] Immediate private drain warning:', err instanceof Error ? err.message : err);
                  });
                }
              } else {
                recordTenantAIEventReceived(tenantId);
              }
            }
            // Notify durable waiting workflows (handles stop_on_reply and wait_until_event)
            void notifyWaitingWorkflowsOfEvent({
              tenantId,
              eventName: 'message.incoming.received',
              contactId: autoContact?.id,
              conversationId: autoConv?.id,
              payload: eventPayload,
              deps: {
                store,
                userPermissions: ['*'],
                saveStore: storeSaver,
                auditLogger,
                outgoingDispatcher,
              },
            }).catch((err) => {
              console.warn('[WorkflowEngine] Wait notify warning:', err instanceof Error ? err.message : err);
            });
          } else {
            publishEvent(store, { eventName: 'message.outgoing.sent', tenantId, idempotencyKey: `wa:${extMsgId}:out`, source: 'whatsapp', origin: 'employee', payload: eventPayload }, emitOpts);
          }
        }
        messagesSynced += 1;
        convAddedMsg = true;
      }

      const latest = latestMsgByConv.get(conv!.id);
      if (latest && (convAddedMsg || !conv.lastMessagePreview)) {
        const previewBody =
          latest.content ||
          (latest.messageType === 'image'
            ? '📷 Image'
            : latest.messageType === 'sticker'
              ? '🏷️ Sticker'
              : latest.messageType === 'voice'
                ? '🎤 Voice note'
                : latest.messageType === 'audio'
                  ? '🎵 Audio'
                  : latest.messageType === 'video'
                    ? '🎬 Video'
                    : latest.messageType === 'document'
                      ? `📄 ${latest.media?.fileName || 'Document'}`
                      : '');
        conv.lastMessagePreview =
          chatType === 'group' ? `${latest.senderName.split(' ')[0]}: ${previewBody}` : previewBody;
        conv.lastMessageAt = latest.createdAt;
      }
    }

    store.conversations.sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime());

    const prev = session.historySync;
    const summary: WhatsAppHistorySyncSummary = {
      status: 'completed',
      lastSyncedAt: new Date().toISOString(),
      privateChatsSynced,
      groupChatsSynced,
      messagesSynced,
      contactsCreated,
      contactsUpdated,
      source,
    };
    session.historySync = {
      ...summary,
      privateChatsSynced:
        source === 'manual_sync' || source === 'history_import'
          ? (prev?.privateChatsSynced || 0) + privateChatsSynced
          : privateChatsSynced,
      groupChatsSynced:
        source === 'manual_sync' || source === 'history_import'
          ? (prev?.groupChatsSynced || 0) + groupChatsSynced
          : groupChatsSynced,
      messagesSynced:
        source === 'manual_sync' || source === 'history_import'
          ? (prev?.messagesSynced || 0) + messagesSynced
          : messagesSynced,
      contactsCreated:
        source === 'manual_sync' || source === 'history_import'
          ? (prev?.contactsCreated || 0) + contactsCreated
          : contactsCreated,
      contactsUpdated:
        source === 'manual_sync' || source === 'history_import'
          ? (prev?.contactsUpdated || 0) + contactsUpdated
          : contactsUpdated,
    };
    if (messagesSynced > 0) session.messagesToday += messagesSynced;

    auditLogger(
      tenantId,
      'WhatsApp Sync',
      `Synced ${privateChatsSynced} private chats, ${groupChatsSynced} group chats, and ${messagesSynced} messages (${source})`,
      'whatsapp_session',
      session.id
    );

    storeSaver();

    // Live WhatsApp arrivals are pushed to open chat clients immediately.
    // Bulk history / manual sync batches are large: those emit at most one
    // summary event per conversation or resync so the client reloads without flooding.
    if (source === 'manual_sync' && liveCreatedForRealtime.length > 0) {
      const isBulk = liveCreatedForRealtime.length > 50;
      const toPublish = isBulk
        ? (() => {
            const lastByConv = new Map<string, { message: Message; conversation: Conversation }>();
            for (const created of liveCreatedForRealtime) {
              lastByConv.set(created.conversation.id, created);
            }
            return Array.from(lastByConv.values());
          })()
        : liveCreatedForRealtime;
      for (const created of toPublish) {
        try {
          publishRealtimeEvent({
            tenantId,
            type: 'message.created',
            payload: {
              message: created.message,
              conversation: created.conversation,
              conversationType: created.conversation.type,
              channel: created.conversation.type === 'group' ? 'whatsapp_group' : 'whatsapp_private',
              origin: created.message.senderType === 'contact' ? 'customer' : 'employee',
            },
          });
        } catch {
          // best-effort
        }
      }
    } else if (source === 'pair_auto' && liveCreatedForRealtime.length > 0) {
      if (liveCreatedForRealtime.length <= 10) {
        for (const created of liveCreatedForRealtime) {
          try {
            publishRealtimeEvent({
              tenantId,
              type: 'message.created',
              payload: {
                message: created.message,
                conversation: created.conversation,
                conversationType: created.conversation.type,
                channel: created.conversation.type === 'group' ? 'whatsapp_group' : 'whatsapp_private',
                origin: created.message.senderType === 'contact' ? 'customer' : 'employee',
              },
            });
          } catch {
            // best-effort
          }
        }
      } else {
        try {
          publishRealtimeEvent({
            tenantId,
            type: 'resync',
            payload: { reason: 'whatsapp_pair_sync', messagesSynced },
          });
        } catch {
          // best-effort
        }
      }
    }

    return summary;
  }

  wa.registerLiveIngestHandler(ingestWhatsAppHistoryChats);
  if (wa.registerIncomingMediaReadyHandler) {
    wa.registerIncomingMediaReadyHandler(async (tenantId, externalMessageId, incomingMedia) => {
      const store = storeGetter();
      const target = store.messages.find(
        (m) => m.tenantId === tenantId && m.externalMessageId === externalMessageId
      );
      if (!target) return;
      if (incomingMedia.status === 'available' && incomingMedia.buffer && incomingMedia.buffer.length > 0) {
        try {
          const asset = await persistMediaAsset({
            tenantId,
            buffer: incomingMedia.buffer,
            mimeType: incomingMedia.mimeType,
            originalFileName: incomingMedia.fileName,
            kind: 'message_media',
            conversationId: target.conversationId,
            messageId: target.id,
          });
          let durationSeconds = incomingMedia.durationSeconds;
          let waveform = incomingMedia.waveform;
          if ((target.messageType === 'voice' || target.messageType === 'audio') && (!durationSeconds || !waveform || waveform.length === 0)) {
            const meta = await extractAudioMetadata(incomingMedia.buffer, asset.mimeType).catch(() => ({
              durationSeconds: undefined,
              waveform: undefined,
            }));
            if (!durationSeconds && meta.durationSeconds) durationSeconds = meta.durationSeconds;
            if ((!waveform || waveform.length === 0) && meta.waveform) waveform = meta.waveform;
          }
          const isAnimated =
            target.messageType === 'sticker'
              ? incomingMedia.isAnimated ?? isAnimatedWebpBuffer(incomingMedia.buffer)
              : incomingMedia.isAnimated;
          target.media = {
            id: asset.id,
            mimeType: asset.mimeType,
            fileName: asset.fileName,
            sizeBytes: asset.sizeBytes,
            durationSeconds,
            waveform,
            isVoiceNote: Boolean(incomingMedia.isVoiceNote || target.messageType === 'voice'),
            isAnimated,
            width: incomingMedia.width,
            height: incomingMedia.height,
            caption: incomingMedia.caption,
            url: `/api/v1/media/${asset.id}`,
            status: 'available',
            processingState: 'stored',
            sha256: asset.sha256,
            retryCount: incomingMedia.retryCount,
          };
          storeSaver();
        } catch (err) {
          console.warn('[WhatsApp BG Media Persist]', err instanceof Error ? err.message : err);
        }
      } else {
        target.media = {
          ...(target.media || { id: `med_fail_${target.id}`, mimeType: incomingMedia.mimeType }),
          status: incomingMedia.status === 'expired' ? 'expired' : 'failed',
          processingState: 'download_failed',
          retryCount: incomingMedia.retryCount,
          errorReason: incomingMedia.errorReason || 'Background media download failed.',
        };
        storeSaver();
      }
    });
  }

  // ==================== PUBLIC HEALTH & AUTH ROUTES ====================

  app.get('/api/v1/health', async (_req, res) => {
    const backend = isUsingPostgres() ? 'postgres' : 'json';
    let storageOk = false;
    let schemaVersion = 2;
    let dbConnected: boolean | undefined;
    let dbLatencyMs: number | undefined;
    try {
      const diag = getPersistenceDiagnostics();
      schemaVersion = diag.schemaVersion;
      if (backend === 'postgres') {
        const pgHealth = await checkPostgresHealth();
        dbConnected = pgHealth.connected;
        dbLatencyMs = pgHealth.latencyMs;
        storageOk = pgHealth.connected && isStoreReady() && diag.integrityOk;
      } else {
        storageOk = diag.integrityOk || !diag.storeExists;
      }
    } catch {
      storageOk = false;
    }
    const statusCode = backend === 'postgres' && dbConnected === false ? 503 : 200;
    res.status(statusCode).json({
      ok: statusCode === 200,
      service: 'marka-crm',
      backend,
      storageOk,
      ...(dbConnected !== undefined ? { dbConnected } : {}),
      ...(dbLatencyMs !== undefined ? { dbLatencyMs } : {}),
      schemaVersion,
      timestamp: new Date().toISOString(),
    });
  });

  // ==================== PLATFORM PERSISTENCE & BACKUPS (ROOT OWNER / OWNER ADMIN) ====================

  app.get('/api/v1/platform/persistence-status', requireAuth, requirePermission('platform:hierarchy'), (req, res) => {
    const auth = req.auth!;
    if (auth.platformScope !== 'platform') {
      return res.status(403).json({ error: 'Forbidden: platform persistence diagnostics are restricted to Root Owner and Owner Admin.' });
    }
    const diagnostics = getPersistenceDiagnostics();
    res.json({ diagnostics });
  });

  app.get('/api/v1/platform/backups', requireAuth, requirePermission('platform:backups'), async (req, res) => {
    const auth = req.auth!;
    if (auth.hierarchyRole !== 'root_owner' && auth.hierarchyRole !== 'owner_admin') {
      return res.status(403).json({ error: 'Forbidden: only the Owner or Owner Admin can view backups.' });
    }
    try {
      const backups = isUsingPostgres() ? await listPostgresBackups() : listStoreBackups();
      res.json({ backups, backend: isUsingPostgres() ? 'postgres' : 'json' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list backups.' });
    }
  });

  app.post('/api/v1/platform/backups', requireAuth, requirePermission('platform:backups'), async (req, res) => {
    const auth = req.auth!;
    if (auth.hierarchyRole !== 'root_owner' && auth.hierarchyRole !== 'owner_admin') {
      return res.status(403).json({ error: 'Forbidden: only the Owner or Owner Admin can trigger backups.' });
    }
    try {
      const store = storeGetter();
      const backup = isUsingPostgres()
        ? await createPostgresBackupSnapshot(store, 'manual')
        : createStoreBackup(store, 'manual');
      auditLogger(auth.tenantId, auth.name, `Created manual verified backup ${backup.id}`, 'backup', backup.id);
      storeSaver();
      await flushStore();
      res.status(201).json({ backup, backend: isUsingPostgres() ? 'postgres' : 'json' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create backup.' });
    }
  });

  app.post('/api/v1/platform/backups/:id/verify', requireAuth, requirePermission('platform:backups'), async (req, res) => {
    const auth = req.auth!;
    if (auth.hierarchyRole !== 'root_owner' && auth.hierarchyRole !== 'owner_admin') {
      return res.status(403).json({ error: 'Forbidden: only the Owner or Owner Admin can verify backups.' });
    }
    try {
      const result = isUsingPostgres()
        ? await verifyPostgresBackup(req.params.id)
        : verifyStoreBackup(req.params.id);
      if (!result.ok) {
        return res.status(400).json(result);
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to verify backup.' });
    }
  });

  // ==================== MEDIA SERVING (AUTH + STRICT TENANT ISOLATION) ====================

  app.get('/api/v1/media/:id', requireAuth, async (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const asset = (store.mediaAssets || []).find((a) => a.id === req.params.id);
    if (!asset) {
      return res.status(404).json({ error: 'Media asset not found.' });
    }
    if (asset.tenantId !== auth.tenantId) {
      return res.status(403).json({ error: 'Forbidden: cross-tenant media access denied.' });
    }
    if (asset.kind === 'message_media' && asset.conversationId) {
      const conv = store.conversations.find((c) => c.id === asset.conversationId && c.tenantId === auth.tenantId);
      if (conv) {
        const perm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
        if (!hasPermission(auth, perm)) {
          return res.status(403).json({ error: 'Forbidden: insufficient conversation permission.' });
        }
      }
    }

    let mediaBuffer: Buffer | null = null;
    if (usePostgresMedia) {
      try {
        const blob = await getMediaBlobFromPostgres(auth.tenantId, asset.id);
        if (blob && blob.buffer.length > 0) {
          mediaBuffer = blob.buffer;
        }
      } catch (err) {
        console.error('[MediaBlob] Read failed:', err);
      }
    }

    if (!mediaBuffer) {
      const filePath = mediaStorage.getFilePath(asset);
      if (filePath) {
        mediaBuffer = fs.readFileSync(filePath);
      }
    }

    if (!mediaBuffer || mediaBuffer.length === 0) {
      return res.status(404).json({ error: 'Media file is unavailable in storage.' });
    }

    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Accept-Ranges', 'bytes');
    const isDownload = req.query.download === '1';
    const baseMime = normalizeMimeType(asset.mimeType);
    const isInlineSafe =
      baseMime.startsWith('image/') ||
      baseMime.startsWith('audio/') ||
      baseMime.startsWith('video/') ||
      baseMime === 'application/pdf';
    const cleanName = sanitizeOriginalFileName(asset.fileName) || asset.storageKey;
    res.setHeader(
      'Content-Disposition',
      `${isDownload || !isInlineSafe ? 'attachment' : 'inline'}; filename="${cleanName.replace(/"/g, '')}"`
    );

    const rangeHeader = req.headers.range;
    const total = mediaBuffer.length;
    if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
      const [rawStart, rawEnd] = rangeHeader.replace(/^bytes=/, '').split('-');
      let start = rawStart ? Number.parseInt(rawStart, 10) : 0;
      let end = rawEnd ? Number.parseInt(rawEnd, 10) : total - 1;
      if (Number.isNaN(start)) {
        const suffixLen = Number.isNaN(end) ? 0 : end;
        start = Math.max(0, total - suffixLen);
        end = total - 1;
      }
      if (Number.isNaN(end) || end >= total) {
        end = total - 1;
      }
      if (start < 0 || start >= total || start > end) {
        res.setHeader('Content-Range', `bytes */${total}`);
        return res.status(416).end();
      }
      const chunk = mediaBuffer.subarray(start, end + 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(chunk.length));
      return res.send(chunk);
    }

    res.setHeader('Content-Length', String(total));
    return res.send(mediaBuffer);
  });

  // ==================== SNIPPETS (BUSINESS-SCOPED CRM MESSAGE TEMPLATES) ====================

  app.get('/api/v1/snippets', requireAuth, requirePermission('snippets:read'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const snippets = (store.snippets || [])
      .filter((s) => s.tenantId === auth.tenantId)
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    res.json({ snippets });
  });

  app.post('/api/v1/snippets', requireAuth, requirePermission('snippets:manage'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const { title, content, category, attachmentFileIds } = (req.body || {}) as {
      title?: string;
      content?: string;
      category?: string;
      attachmentFileIds?: string[];
    };
    if (!title?.trim() || !content?.trim()) {
      return res.status(400).json({ error: 'Snippet title and content are required.' });
    }
    if (title.trim().length > 80) {
      return res.status(400).json({ error: 'Snippet title must not exceed 80 characters.' });
    }
    if (content.trim().length > 4000) {
      return res.status(400).json({ error: 'Snippet content must not exceed 4000 characters.' });
    }
    if (!Array.isArray(store.snippets)) store.snippets = [];
    const now = new Date().toISOString();
    const cleanFileIds = Array.isArray(attachmentFileIds)
      ? Array.from(new Set(attachmentFileIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0))).slice(0, 10)
      : undefined;
    const snippet: Snippet = {
      id: `snp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      tenantId: auth.tenantId,
      title: title.trim(),
      content: content.trim(),
      category: category?.trim().slice(0, 40) || undefined,
      ...(cleanFileIds && cleanFileIds.length > 0 ? { attachmentFileIds: cleanFileIds } : {}),
      createdByUserId: auth.id,
      createdByName: auth.name,
      createdAt: now,
      updatedAt: now,
    };
    store.snippets.unshift(snippet);
    auditLogger(auth.tenantId, auth.name, `Created snippet "${snippet.title}"`, 'snippet', snippet.id);
    storeSaver();
    res.status(201).json({ snippet });
  });

  app.patch('/api/v1/snippets/:id', requireAuth, requirePermission('snippets:manage'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const snippet = (store.snippets || []).find((s) => s.id === req.params.id && s.tenantId === auth.tenantId);
    if (!snippet) {
      return res.status(404).json({ error: 'Snippet not found.' });
    }
    const { title, content, category, attachmentFileIds } = (req.body || {}) as {
      title?: string;
      content?: string;
      category?: string;
      attachmentFileIds?: string[];
    };
    if (title !== undefined) {
      if (!title.trim() || title.trim().length > 80) {
        return res.status(400).json({ error: 'Snippet title must be between 1 and 80 characters.' });
      }
      snippet.title = title.trim();
    }
    if (content !== undefined) {
      if (!content.trim() || content.trim().length > 4000) {
        return res.status(400).json({ error: 'Snippet content must be between 1 and 4000 characters.' });
      }
      snippet.content = content.trim();
    }
    if (category !== undefined) {
      snippet.category = category.trim().slice(0, 40) || undefined;
    }
    if (attachmentFileIds !== undefined) {
      const clean = Array.isArray(attachmentFileIds)
        ? Array.from(new Set(attachmentFileIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0))).slice(0, 10)
        : [];
      snippet.attachmentFileIds = clean.length > 0 ? clean : undefined;
    }
    snippet.updatedAt = new Date().toISOString();
    auditLogger(auth.tenantId, auth.name, `Updated snippet "${snippet.title}"`, 'snippet', snippet.id);
    storeSaver();
    res.json({ snippet });
  });

  app.delete('/api/v1/snippets/:id', requireAuth, requirePermission('snippets:manage'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    if (!Array.isArray(store.snippets)) store.snippets = [];
    const idx = store.snippets.findIndex((s) => s.id === req.params.id && s.tenantId === auth.tenantId);
    if (idx === -1) {
      return res.status(404).json({ error: 'Snippet not found.' });
    }
    const [removed] = store.snippets.splice(idx, 1);
    auditLogger(auth.tenantId, auth.name, `Deleted snippet "${removed.title}"`, 'snippet', removed.id);
    storeSaver();
    res.json({ ok: true, id: removed.id });
  });

  app.get('/api/v1/auth/status', (req, res) => {
    const needsSetup = authService.needsInitialSetup();
    const verified = authService.verifyRequestToken(req.headers.authorization, req.headers.cookie);
    const store = storeGetter();
    const tenant = verified.ok
      ? store.tenants.find((t) => t.id === verified.auth.tenantId)
      : undefined;

    res.json({
      needsSetup,
      bootstrapConfigured: authService.isBootstrapConfigured(),
      bootstrapLocked: !needsSetup,
      authenticated: verified.ok,
      user: verified.ok ? verified.auth : undefined,
      tenant: tenant
        ? {
            ...tenant,
            aiActionLimit: getPlanActionLimit(tenant.plan, tenant.aiActionLimit),
          }
        : undefined,
      securityStatus: {
        persistentSessionSecretConfigured: authService.isPersistentSecretConfigured(),
        waEncryptionKeyConfigured: isEncryptionKeyConfigured(deps.encryptionKeyOverride),
      },
    });
  });

  // One-time initial Root Owner claim: protected by server-side high-entropy ROOT_OWNER_SETUP_SECRET
  app.post('/api/v1/auth/setup', (req, res) => {
    const ip = getClientIp(req);
    const store = storeGetter();
    const { ownerProfile } = ensureHierarchyData();
    const { name, email, password, setupSecret, tenantId } = (req.body || {}) as {
      name?: string;
      email?: string;
      password?: string;
      setupSecret?: string;
      tenantId?: string;
    };

    const resolvedName = (name || ownerProfile.name || 'Owner').trim();
    const resolvedEmail = (email || ownerProfile.email || '').trim().toLowerCase();
    const rlKeys = [`setup:ip:${ip}`];
    if (resolvedEmail) rlKeys.push(`setup:email:${resolvedEmail}`);

    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      logSecurityEvent('auth.setup_throttled', { ip, retryAfterMs: rateCheck.retryAfterMs });
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    if (!authService.needsInitialSetup()) {
      return res.status(409).json({
        error: 'Workspace authentication is already initialized. Sign in with your account credentials.',
      });
    }

    if (!resolvedName || !resolvedEmail) {
      return res.status(400).json({ error: 'Name and email are required to initialize the owner account.' });
    }
    const pwErr = validatePasswordStrength(password || '');
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }

    const defaultTenant = store.tenants.find((t) => t.id === tenantId) || store.tenants[0];
    if (!defaultTenant) {
      return res.status(400).json({ error: 'No workspace tenant available for initialization.' });
    }

    try {
      const { user, token, auth } = authService.claimInitialRootOwner({
        name: resolvedName,
        email: resolvedEmail,
        password: password!,
        setupSecret: setupSecret || '',
        defaultTenantId: defaultTenant.id,
        allTenantIds: store.tenants.map((t) => t.id),
      });
      ownerProfile.name = resolvedName;
      ownerProfile.email = resolvedEmail;
      ownerProfile.updatedAt = new Date().toISOString();

      rateLimiter.recordSuccess(rlKeys);
      auditLogger(defaultTenant.id, resolvedName, 'Initialized root owner credentials', 'auth', user.id);
      storeSaver();
      logSecurityEvent('auth.setup_claimed', { ip, userId: user.id });
      setSessionCookie(req, res, token);

      res.status(201).json({
        token,
        user: auth,
        tenant: {
          ...defaultTenant,
          aiActionLimit: getPlanActionLimit(defaultTenant.plan, defaultTenant.aiActionLimit),
        },
      });
    } catch (err) {
      const statusCode =
        err && typeof err === 'object' && 'statusCode' in err && typeof (err as { statusCode?: number }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 400;
      if (statusCode === 401 || statusCode === 403) {
        rateLimiter.recordFailure(rlKeys);
        logSecurityEvent('auth.setup_rejected', { ip, statusCode });
      }
      res.status(statusCode).json({ error: err instanceof Error ? err.message : 'Unable to initialize owner account.' });
    }
  });

  app.post('/api/v1/auth/identify-email', async (req, res) => {
    if (authService.needsInitialSetup()) {
      return res.status(409).json({
        error: 'Initial owner setup has not been completed yet.',
        needsSetup: true,
      });
    }
    const { email } = (req.body || {}) as { email?: string };
    const emailNorm = (email || '').trim().toLowerCase();
    if (!emailNorm || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    const ip = getClientIp(req);
    const rlKeys = [`identify:ip:${ip}`, `identify:email:${emailNorm}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      logSecurityEvent('auth.identify_throttled', { ip, retryAfterMs: rateCheck.retryAfterMs });
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    if (!deps.getStore && isUsingPostgres()) {
      try {
        const freshUser = await loadAuthUserByEmailFromPostgres(emailNorm);
        const store = storeGetter();
        const { authUsers } = authService.ensureCollections(store);
        if (freshUser) {
          const existingIdx = authUsers.findIndex((u) => u.id === freshUser.id);
          if (existingIdx >= 0) {
            authUsers[existingIdx] = freshUser;
          } else {
            authUsers.push(freshUser);
          }
          markAuthUserHashFromPostgres(freshUser);
        } else {
          store.authUsers = authUsers.filter((u) => u.email.trim().toLowerCase() !== emailNorm);
        }
      } catch (err) {
        logSecurityEvent('auth.identify_db_refresh_failed', {
          ip,
          error: err instanceof Error ? err.message : 'database_error',
        });
        return res.status(503).json({
          error: 'Authentication database is temporarily unavailable. Please try again.',
        });
      }
    }

    const store = storeGetter();
    const matched = (store.authUsers || []).find(
      (u) => u.email.trim().toLowerCase() === emailNorm
    );

    if (!matched) {
      rateLimiter.recordFailure(rlKeys);
      logSecurityEvent('auth.identify_not_found', { ip });
      return res.json({ status: 'not_found' });
    }

    if (matched.status === 'disabled') {
      return res.json({
        status: 'disabled',
        error: 'This account has been disabled by your administrator.',
      });
    }

    const googleEnabled = isGoogleAuthConfigured();
    const hasPassword = Boolean(
      matched.passwordHash &&
        matched.passwordSalt &&
        matched.passwordSet !== false
    );

    if (!hasPassword) {
      return res.json({
        status: 'needs_password_setup',
        email: matched.email,
        name: matched.name,
        googleEnabled,
      });
    }

    return res.json({
      status: 'has_password',
      email: matched.email,
      name: matched.name,
      googleEnabled,
    });
  });

  app.post('/api/v1/auth/first-login-password', async (req, res) => {
    if (authService.needsInitialSetup()) {
      return res.status(409).json({
        error: 'Initial owner setup has not been completed yet.',
        needsSetup: true,
      });
    }
    const { email, password, confirmPassword, rememberMe, tenantId } = (req.body || {}) as {
      email?: string;
      password?: string;
      confirmPassword?: string;
      rememberMe?: boolean;
      tenantId?: string;
    };
    const emailNorm = (email || '').trim().toLowerCase();
    if (!emailNorm || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    if (!password || !confirmPassword) {
      return res.status(400).json({ error: 'New password and confirmation are required.' });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ error: 'Passwords do not match.' });
    }
    const pwErr = validatePasswordStrength(password);
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }

    const ip = getClientIp(req);
    const rlKeys = [`first_pw:ip:${ip}`, `first_pw:email:${emailNorm}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      logSecurityEvent('auth.first_password_throttled', { ip, retryAfterMs: rateCheck.retryAfterMs });
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    if (!deps.getStore && isUsingPostgres()) {
      try {
        const freshUser = await loadAuthUserByEmailFromPostgres(emailNorm);
        const store = storeGetter();
        const { authUsers } = authService.ensureCollections(store);
        if (freshUser) {
          const existingIdx = authUsers.findIndex((u) => u.id === freshUser.id);
          if (existingIdx >= 0) {
            authUsers[existingIdx] = freshUser;
          } else {
            authUsers.push(freshUser);
          }
          markAuthUserHashFromPostgres(freshUser);
        }
      } catch (err) {
        logSecurityEvent('auth.first_password_db_refresh_failed', {
          ip,
          error: err instanceof Error ? err.message : 'database_error',
        });
        return res.status(503).json({
          error: 'Authentication database is temporarily unavailable. Please try again.',
        });
      }
    }

    const store = storeGetter();
    const user = (store.authUsers || []).find(
      (u) => u.email.trim().toLowerCase() === emailNorm
    );
    if (!user) {
      rateLimiter.recordFailure(rlKeys);
      return res.status(404).json({ error: 'Invalid email address.' });
    }
    if (user.status === 'disabled') {
      return res.status(403).json({ error: 'This account has been disabled by your administrator.' });
    }

    const alreadyHasPassword = Boolean(
      user.passwordHash && user.passwordSalt && user.passwordSet !== false
    );
    if (alreadyHasPassword) {
      rateLimiter.recordFailure(rlKeys);
      return res.status(409).json({
        error: 'A password is already configured for this account. Please sign in normally.',
      });
    }

    const { passwordHash, passwordSalt } = hashPassword(password);
    const nowIso = new Date().toISOString();
    user.passwordHash = passwordHash;
    user.passwordSalt = passwordSalt;
    user.passwordSet = true;
    user.status = 'active';
    user.activatedAt = user.activatedAt || nowIso;
    user.lastLoginAt = nowIso;
    user.updatedAt = nowIso;

    // Activate matching team user row if present
    const teamUser = (store.users || []).find(
      (tu) => (user.teamUserId && tu.id === user.teamUserId) || tu.email.trim().toLowerCase() === emailNorm
    );
    if (teamUser) {
      teamUser.status = 'active';
    }

    // Mark any pending invitations for this user as accepted
    if (Array.isArray(store.userInvitations)) {
      for (const inv of store.userInvitations) {
        if (inv.userId === user.id && inv.status === 'pending') {
          inv.status = 'accepted';
          inv.acceptedAt = nowIso;
        }
      }
    }

    // Record password auth identity if missing
    if (!Array.isArray(store.authIdentities)) store.authIdentities = [];
    const hasPwIdentity = store.authIdentities.some(
      (i) => i.userId === user.id && i.provider === 'password'
    );
    if (!hasPwIdentity) {
      store.authIdentities.push({
        id: `ident_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        userId: user.id,
        provider: 'password',
        providerSubject: emailNorm,
        providerEmail: emailNorm,
        emailVerified: true,
        linkedAt: nowIso,
        lastUsedAt: nowIso,
      });
    }

    try {
      const ttlMs = rememberMe ? REMEMBER_ME_SESSION_TTL_MS : STANDARD_SESSION_TTL_MS;
      const { token, auth } = authService.createSessionForUser(user, tenantId, { ttlMs });
      rateLimiter.recordSuccess(rlKeys);
      const tenant = store.tenants.find((t) => t.id === auth.tenantId)!;
      auditLogger(auth.tenantId, auth.name, 'Completed first-time password setup & signed in', 'auth_user', user.id);
      storeSaver();
      if (!deps.getStore && isUsingPostgres()) {
        await flushStore();
      }
      setSessionCookie(req, res, token, ttlMs);
      return res.json({
        token,
        user: auth,
        tenant: {
          ...tenant,
          aiActionLimit: getPlanActionLimit(tenant.plan, tenant.aiActionLimit),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to complete sign-in.';
      return res.status(400).json({ error: msg });
    }
  });

  app.post('/api/v1/auth/login', async (req, res) => {
    if (authService.needsInitialSetup()) {
      return res.status(409).json({
        error: 'Initial owner setup has not been completed yet.',
        needsSetup: true,
      });
    }
    const { email, password, tenantId, rememberMe } = (req.body || {}) as {
      email?: string;
      password?: string;
      tenantId?: string;
      rememberMe?: boolean;
    };
    if (!email?.trim() || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const ip = getClientIp(req);
    const emailNorm = email.trim().toLowerCase();
    const rlKeys = [`login:ip:${ip}`, `login:email:${emailNorm}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      logSecurityEvent('auth.login_throttled', { ip, retryAfterMs: rateCheck.retryAfterMs });
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    // When PostgreSQL is the active backend, refresh the user record straight from
    // auth_users so out-of-band SQL password/status/role updates take effect immediately.
    if (!deps.getStore && isUsingPostgres()) {
      try {
        const freshUser = await loadAuthUserByEmailFromPostgres(emailNorm);
        const store = storeGetter();
        const { authUsers } = authService.ensureCollections(store);
        if (freshUser) {
          const existingIdx = authUsers.findIndex((u) => u.id === freshUser.id);
          if (existingIdx >= 0) {
            authUsers[existingIdx] = freshUser;
          } else {
            authUsers.push(freshUser);
          }
          markAuthUserHashFromPostgres(freshUser);
        } else {
          store.authUsers = authUsers.filter((u) => u.email.trim().toLowerCase() !== emailNorm);
        }
      } catch (err) {
        logSecurityEvent('auth.login_db_refresh_failed', {
          ip,
          error: err instanceof Error ? err.message : 'database_error',
        });
        return res.status(503).json({
          error: 'Authentication database is temporarily unavailable. Please try again.',
        });
      }
    }

    const storeBeforeAuth = storeGetter();
    const matchedAccount = (storeBeforeAuth.authUsers || []).find(
      (u) => u.email.trim().toLowerCase() === emailNorm
    );
    if (matchedAccount && matchedAccount.status === 'pending_activation') {
      rateLimiter.recordFailure(rlKeys);
      logSecurityEvent('auth.login_pending_activation', { ip, userId: matchedAccount.id });
      return res.status(403).json({
        error:
          'Your account has not been activated yet. Please open the invitation link sent by your administrator.',
      });
    }

    const user = authService.authenticateCredentials(emailNorm, password);
    if (!user) {
      const failed = rateLimiter.recordFailure(rlKeys);
      logSecurityEvent('auth.login_failed', { ip, email: emailNorm, failures: failed.failures });
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    try {
      const ttlMs = rememberMe ? REMEMBER_ME_SESSION_TTL_MS : STANDARD_SESSION_TTL_MS;
      user.lastLoginAt = new Date().toISOString();
      user.updatedAt = user.lastLoginAt;
      const { token, auth } = authService.createSessionForUser(user, tenantId, { ttlMs });
      rateLimiter.recordSuccess(rlKeys);
      const store = storeGetter();
      const tenant = store.tenants.find((t) => t.id === auth.tenantId)!;
      auditLogger(auth.tenantId, auth.name, 'Signed in', 'auth_session', auth.sessionId);
      storeSaver();
      if (!deps.getStore && isUsingPostgres()) {
        await flushStore();
      }
      setSessionCookie(req, res, token, ttlMs);
      res.json({
        token,
        user: auth,
        tenant: {
          ...tenant,
          aiActionLimit: getPlanActionLimit(tenant.plan, tenant.aiActionLimit),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to sign in.';
      const status = /not authorized/i.test(msg) ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/v1/auth/logout', requireAuth, (req, res) => {
    const auth = req.auth!;
    authService.revokeSession(auth.sessionId);
    auditLogger(auth.tenantId, auth.name, 'Signed out', 'auth_session', auth.sessionId);
    storeSaver();
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/v1/auth/me', requireAuth, (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const tenant = store.tenants.find((t) => t.id === auth.tenantId);
    res.json({
      user: auth,
      tenant: tenant
        ? {
            ...tenant,
            aiActionLimit: getPlanActionLimit(tenant.plan, tenant.aiActionLimit),
          }
        : undefined,
    });
  });

  app.post('/api/v1/auth/switch-tenant', requireAuth, (req, res) => {
    const auth = req.auth!;
    const ip = getClientIp(req);
    const rlKeys = [`switch:user:${auth.id}`, `switch:ip:${ip}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      logSecurityEvent('auth.switch_tenant_throttled', { userId: auth.id, ip, retryAfterMs: rateCheck.retryAfterMs });
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    const { tenantId } = (req.body || {}) as { tenantId?: string };
    if (!tenantId?.trim()) {
      return res.status(400).json({ error: 'tenantId is required.' });
    }
    const targetId = tenantId.trim();
    if (!authService.canAccessTenant(auth, targetId)) {
      rateLimiter.recordFailure(rlKeys);
      logSecurityEvent('auth.switch_tenant_forbidden', { userId: auth.id, targetTenantId: targetId, ip });
      return res.status(403).json({ error: 'Forbidden: you do not have access to the requested company workspace.' });
    }

    const store = storeGetter();
    const tenant = store.tenants.find((t) => t.id === targetId);
    if (!tenant) {
      return res.status(404).json({ error: 'Company workspace not found.' });
    }

    const session = (store.authSessions || []).find((s) => s.id === auth.sessionId && !s.revokedAt);
    if (!session) {
      return res.status(401).json({ error: 'Active session not found.' });
    }
    rateLimiter.recordSuccess(rlKeys);
    session.activeTenantId = tenant.id;
    session.lastUsedAt = new Date().toISOString();
    storeSaver();

    const updatedAuth: AuthenticatedContext = { ...auth, tenantId: tenant.id };
    res.json({
      user: updatedAuth,
      tenant: serializeTenantForStore(store, tenant, updatedAuth),
    });
  });

  app.post('/api/v1/auth/change-password', requireAuth, async (req, res) => {
    const auth = req.auth!;
    const ip = getClientIp(req);
    const rlKeys = [`pw:user:${auth.id}`, `pw:ip:${ip}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      logSecurityEvent('auth.password_verify_throttled', { userId: auth.id, ip, retryAfterMs: rateCheck.retryAfterMs });
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    const { currentPassword, newPassword } = (req.body || {}) as {
      currentPassword?: string;
      newPassword?: string;
    };
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current password and new password are required.' });
    }
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) return res.status(400).json({ error: pwErr });

    const store = storeGetter();
    const user = (store.authUsers || []).find((u) => u.id === auth.id);
    if (!user) return res.status(404).json({ error: 'User account not found.' });
    if (!verifyPassword(currentPassword, user.passwordHash, user.passwordSalt)) {
      rateLimiter.recordFailure(rlKeys);
      logSecurityEvent('auth.password_verify_failed', { userId: auth.id, ip });
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }

    rateLimiter.recordSuccess(rlKeys);
    const { passwordHash, passwordSalt } = hashPassword(newPassword);
    user.passwordHash = passwordHash;
    user.passwordSalt = passwordSalt;
    user.updatedAt = new Date().toISOString();
    // Revoke every other active session for this account when credentials change
    const revokedOtherCount = authService.revokeUserSessions(user.id, { exceptSessionId: auth.sessionId });
    auditLogger(auth.tenantId, auth.name, 'Changed account password', 'auth', user.id);
    storeSaver();
    if (!deps.getStore && isUsingPostgres()) {
      await flushStore();
    }
    res.json({ ok: true, revokedOtherSessions: revokedOtherCount });
  });

  // ==================== PERSONAL USER PROFILE & ACCOUNT SETTINGS ====================

  const sanitizeAvatarUserId = (userId: string) => userId.replace(/[^a-zA-Z0-9_-]/g, '_');

  const extractPgErrorCode = (err: unknown): string | undefined => {
    let cur: unknown = err;
    for (let depth = 0; depth < 4 && cur && typeof cur === 'object'; depth += 1) {
      const code = (cur as { code?: unknown }).code;
      if (typeof code === 'string' && code.trim()) return code.trim();
      cur = (cur as { cause?: unknown }).cause;
    }
    return undefined;
  };

  const resolveValidAvatarTenantId = (
    store: AppStoreData,
    user: { tenantId?: string; allowedTenantIds?: string[]; platformScope?: string },
    preferredTenantId?: string
  ): string | null => {
    const validTenantIds = new Set(store.tenants.map((t) => t.id));
    const candidates: string[] = [];
    if (user.tenantId) candidates.push(user.tenantId);
    if (preferredTenantId) candidates.push(preferredTenantId);
    if (Array.isArray(user.allowedTenantIds)) {
      for (const tid of user.allowedTenantIds) {
        if (tid) candidates.push(tid);
      }
    }
    for (const tid of candidates) {
      if (validTenantIds.has(tid)) return tid;
    }
    // Platform-scoped root users may fall back to the owner company tenant if their primary tenantId differs
    if (user.platformScope === 'platform') {
      const ownerTenant = store.tenants.find((t) => t.isOwnerCompany) || store.tenants[0];
      if (ownerTenant) return ownerTenant.id;
    }
    return null;
  };

  const resolveUserAvatarCandidateTenantIds = (
    store: AppStoreData,
    user: { id: string; tenantId?: string; allowedTenantIds?: string[]; platformScope?: string },
    preferredTenantId?: string
  ): string[] => {
    const validTenantIds = new Set(store.tenants.map((t) => t.id));
    const out = new Set<string>();
    const primary = resolveValidAvatarTenantId(store, user, preferredTenantId);
    if (primary) out.add(primary);
    if (user.tenantId && validTenantIds.has(user.tenantId)) out.add(user.tenantId);
    if (preferredTenantId && validTenantIds.has(preferredTenantId)) out.add(preferredTenantId);
    if (Array.isArray(user.allowedTenantIds)) {
      for (const tid of user.allowedTenantIds) {
        if (tid && validTenantIds.has(tid)) out.add(tid);
      }
    }
    return Array.from(out);
  };

  const resolveAvatarOwnerTenantIds = (store: AppStoreData, filename: string): string[] => {
    const expectedUrl = `/api/v1/avatars/${filename}`;
    const validTenantIds = new Set(store.tenants.map((t) => t.id));
    const out = new Set<string>();

    for (const u of store.authUsers || []) {
      if (u.avatarUrl === expectedUrl) {
        for (const tid of resolveUserAvatarCandidateTenantIds(store, u, u.tenantId)) {
          out.add(tid);
        }
      }
    }

    for (const tu of store.users || []) {
      if (tu.avatarUrl === expectedUrl && tu.tenantId && validTenantIds.has(tu.tenantId)) {
        out.add(tu.tenantId);
      }
    }

    if (filename.startsWith('avatar_')) {
      for (const u of store.authUsers || []) {
        const prefix = `avatar_${sanitizeAvatarUserId(u.id)}_`;
        if (filename.startsWith(prefix)) {
          for (const tid of resolveUserAvatarCandidateTenantIds(store, u, u.tenantId)) {
            out.add(tid);
          }
        }
      }
    }

    return Array.from(out);
  };

  app.get('/api/v1/avatars/:filename', async (req, res) => {
    try {
      const { filename } = req.params;
      if (!filename || !/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|gif)$/i.test(filename)) {
        return res.status(400).json({ error: 'Invalid avatar filename.' });
      }

      const safePath = path.resolve(AVATARS_DIR, filename);
      if (!safePath.startsWith(AVATARS_DIR + path.sep)) {
        return res.status(403).json({ error: 'Forbidden: path traversal detected.' });
      }

      const ext = path.extname(filename).toLowerCase();
      const mimeType =
        ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg';

      // Preserve reading any existing/cached avatar files from disk first
      if (fs.existsSync(safePath)) {
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        const stream = fs.createReadStream(safePath);
        stream.on('error', (err) => {
          console.error('[AvatarFile] Stream read failed:', err);
          if (!res.headersSent) {
            res.status(500).json({ error: 'Failed to read avatar image.' });
          } else {
            res.end();
          }
        });
        stream.pipe(res);
        return;
      }

      // Restrict PostgreSQL media_blobs lookup strictly to avatar_* assets under the owning user's real tenant(s)
      if (usePostgresMedia && filename.startsWith('avatar_')) {
        const candidateTenantIds = resolveAvatarOwnerTenantIds(storeGetter(), filename);
        let dbReadFailed = false;
        for (const tenantId of candidateTenantIds) {
          try {
            const blob = await getMediaBlobFromPostgres(tenantId, filename);
            if (blob && blob.buffer.length > 0) {
              try {
                if (!fs.existsSync(AVATARS_DIR)) fs.mkdirSync(AVATARS_DIR, { recursive: true });
                fs.writeFileSync(safePath, blob.buffer);
              } catch {
                // disk cache optional
              }
              res.setHeader('Content-Type', blob.mimeType || mimeType);
              res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
              res.setHeader('X-Content-Type-Options', 'nosniff');
              return res.send(blob.buffer);
            }
          } catch (err) {
            dbReadFailed = true;
            console.error('[AvatarBlob] Read failed:', err);
          }
        }
        if (dbReadFailed) {
          return res.status(503).json({ error: 'Avatar storage is temporarily unavailable.' });
        }
      }

      return res.status(404).json({ error: 'Avatar image not found.' });
    } catch (err) {
      console.error('[AvatarGet] Unexpected error:', err);
      if (!res.headersSent) {
        return res.status(500).json({ error: 'Failed to load avatar image.' });
      }
    }
  });

  app.get('/api/v1/users/me', requireAuth, (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const user = (store.authUsers || []).find((u) => u.id === auth.id);
    if (!user) {
      return res.status(404).json({ error: 'User account not found.' });
    }
    const allowedTenants = authService.resolveAllowedTenants(store, user);
    const publicUser = toPublicAuthUser(user, allowedTenants);
    const tenant = store.tenants.find((t) => t.id === auth.tenantId);
    const emailStatus = getEmailProviderStatus();
    const smsStatus = getSmsProviderStatus();
    res.json({
      user: publicUser,
      authProviders: getUserAuthProviders(store, user.id),
      emailConfigured: emailStatus.configured,
      smsConfigured: smsStatus.configured,
      tenant: tenant ? serializeTenantForStore(store, tenant, auth) : undefined,
    });
  });

  app.patch('/api/v1/users/me', requireAuth, async (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const user = (store.authUsers || []).find((u) => u.id === auth.id);
    if (!user) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    const { name } = (req.body || {}) as { name?: string };
    if (name !== undefined) {
      const trimmed = typeof name === 'string' ? name.trim() : '';
      if (trimmed.length < 2 || trimmed.length > 80) {
        return res.status(400).json({ error: 'Name must be between 2 and 80 characters long.' });
      }
      user.name = trimmed;
      if (user.platformScope === 'platform' && user.actorRole === 'owner' && store.ownerProfile) {
        store.ownerProfile.name = trimmed;
      }
      const userEmailLower = user.email.toLowerCase();
      for (const adm of store.accountAdmins || []) {
        if (adm.email.toLowerCase() === userEmailLower) {
          adm.name = trimmed;
        }
      }
      for (const tu of store.users) {
        if ((user.teamUserId && tu.id === user.teamUserId) || tu.email.toLowerCase() === userEmailLower) {
          tu.name = trimmed;
        }
      }
    }

    user.updatedAt = new Date().toISOString();
    storeSaver();
    if (!deps.getStore && isUsingPostgres()) {
      await flushStore();
    }
    auditLogger(auth.tenantId, user.name, 'Updated personal profile', 'auth_user', user.id);

    const allowedTenants = authService.resolveAllowedTenants(store, user);
    const publicUser = toPublicAuthUser(user, allowedTenants);
    const tenant = store.tenants.find((t) => t.id === auth.tenantId);
    res.json({
      ok: true,
      user: publicUser,
      tenant: tenant ? serializeTenantForStore(store, tenant, auth) : undefined,
    });
  });

  app.post('/api/v1/users/me/avatar', express.json({ limit: '20mb' }), requireAuth, async (req, res) => {
    try {
      const auth = req.auth!;
      const store = storeGetter();
      const user = (store.authUsers || []).find((u) => u.id === auth.id);
      if (!user) {
        return res.status(404).json({ error: 'User account not found.' });
      }

      let base64Data = '';
      if (typeof req.body?.dataUrl === 'string') {
        const match = req.body.dataUrl.match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/s);
        base64Data = match ? match[1] : req.body.dataUrl;
      } else if (typeof req.body?.imageBase64 === 'string') {
        base64Data = req.body.imageBase64;
      }

      if (!base64Data || typeof base64Data !== 'string') {
        return res.status(400).json({ error: 'Image data is required.' });
      }

      let buf: Buffer;
      try {
        buf = Buffer.from(base64Data.replace(/\s+/g, ''), 'base64');
      } catch {
        return res.status(400).json({ error: 'Invalid base64 image data.' });
      }

      if (buf.length === 0) {
        return res.status(400).json({ error: 'Uploaded image file is empty.' });
      }

      if (buf.length > MAX_AVATAR_BYTES) {
        return res.status(400).json({ error: 'Image file size exceeds the 12 MB safety limit.' });
      }

      const format = detectImageFormat(buf);
      if (!format) {
        return res.status(400).json({ error: 'Unsupported image format. Allowed formats: PNG, JPEG, WebP, GIF.' });
      }

      const ext = format === 'png' ? 'png' : format === 'webp' ? 'webp' : format === 'gif' ? 'gif' : 'jpg';
      const mimeType =
        format === 'png'
          ? 'image/png'
          : format === 'webp'
            ? 'image/webp'
            : format === 'gif'
              ? 'image/gif'
              : 'image/jpeg';
      const randomSuffix = crypto.randomBytes(8).toString('hex');
      const safeUserId = sanitizeAvatarUserId(auth.id);
      const filename = `avatar_${safeUserId}_${Date.now()}_${randomSuffix}.${ext}`;
      const targetPath = path.resolve(AVATARS_DIR, filename);

      if (!targetPath.startsWith(AVATARS_DIR + path.sep)) {
        return res.status(500).json({ error: 'Could not resolve a safe avatar path.' });
      }

      const avatarTenantId = resolveValidAvatarTenantId(store, user, auth.tenantId);
      if (usePostgresMedia && !avatarTenantId) {
        return res.status(422).json({
          error: 'Unable to save profile picture because no valid workspace tenant is associated with this account.',
        });
      }

      // Persist to PostgreSQL first under the user's real valid tenant_id so stateless restarts never lose the uploaded avatar
      const nowIso = new Date().toISOString();
      if (usePostgresMedia && avatarTenantId) {
        const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
        const blobInput = {
          assetId: filename,
          tenantId: avatarTenantId,
          mimeType,
          buffer: buf,
          sha256,
          createdAt: nowIso,
        };
        try {
          await saveMediaBlobToPostgres(blobInput);
        } catch (pgErr) {
          const pgCode = extractPgErrorCode(pgErr);
          if (pgCode === '23503' && !deps.getStore && isUsingPostgres()) {
            // If a newly created tenant existed in memory before flushing, flush once and retry
            await flushStore();
            await saveMediaBlobToPostgres(blobInput);
          } else {
            throw pgErr;
          }
        }
      }

      // Write local disk copy (required when Postgres media is disabled; best-effort cache when Postgres media is active)
      try {
        if (!fs.existsSync(AVATARS_DIR)) {
          fs.mkdirSync(AVATARS_DIR, { recursive: true });
        }
        fs.writeFileSync(targetPath, buf);
      } catch (fsErr) {
        if (!usePostgresMedia) {
          throw fsErr;
        }
        console.warn('[AvatarUpload] Optional local disk cache write skipped:', fsErr);
      }

      const previousAvatarUrl = user.avatarUrl;
      user.avatarUrl = `/api/v1/avatars/${filename}`;
      user.updatedAt = nowIso;

      // Synchronize all linked team user avatars across workspaces belonging to this user
      const userEmailLower = user.email.toLowerCase();
      for (const tu of store.users) {
        if ((user.teamUserId && tu.id === user.teamUserId) || tu.email.toLowerCase() === userEmailLower) {
          tu.avatarUrl = user.avatarUrl;
        }
      }

      storeSaver();
      if (!deps.getStore && isUsingPostgres()) {
        await flushStore();
      }

      // Safely remove prior avatar file & Postgres blob ONLY after the new avatar has been durably persisted
      if (previousAvatarUrl && previousAvatarUrl.startsWith('/api/v1/avatars/')) {
        const oldFilename = path.basename(previousAvatarUrl);
        const ownedByUser = oldFilename.startsWith(`avatar_${safeUserId}_`);
        if (ownedByUser && /^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|gif)$/i.test(oldFilename)) {
          const oldPath = path.resolve(AVATARS_DIR, oldFilename);
          if (oldPath.startsWith(AVATARS_DIR + path.sep) && fs.existsSync(oldPath)) {
            try {
              fs.unlinkSync(oldPath);
            } catch {
              // ignore cleanup error
            }
          }
          if (usePostgresMedia) {
            const candidateTenantIds = resolveUserAvatarCandidateTenantIds(store, user, auth.tenantId);
            for (const tid of candidateTenantIds) {
              await deleteMediaBlobFromPostgres(tid, oldFilename).catch(() => undefined);
            }
          }
        }
      }

      auditLogger(auth.tenantId, auth.name, 'Updated profile picture', 'auth_user', user.id);

      const allowedTenants = authService.resolveAllowedTenants(store, user);
      const publicUser = toPublicAuthUser(user, allowedTenants);
      return res.json({
        ok: true,
        avatarUrl: user.avatarUrl,
        user: publicUser,
      });
    } catch (err) {
      const pgCode = extractPgErrorCode(err);
      console.error('[AvatarUpload] Failed to upload avatar:', err);
      if (res.headersSent) return;
      if (pgCode === '23503') {
        return res.status(422).json({
          error: 'Could not save profile picture because the associated workspace record was not found in the database.',
        });
      }
      if (pgCode && (pgCode.startsWith('08') || pgCode === '57014' || pgCode === '57P01')) {
        return res.status(503).json({
          error: 'Database is temporarily unavailable while saving your profile picture. Please try again.',
        });
      }
      return res.status(500).json({
        error: 'Failed to save profile picture. Please try again.',
      });
    }
  });

  app.delete('/api/v1/users/me/avatar', requireAuth, async (req, res) => {
    try {
      const auth = req.auth!;
      const store = storeGetter();
      const user = (store.authUsers || []).find((u) => u.id === auth.id);
      if (!user) {
        return res.status(404).json({ error: 'User account not found.' });
      }

      const safeUserId = sanitizeAvatarUserId(auth.id);
      if (user.avatarUrl && user.avatarUrl.startsWith('/api/v1/avatars/')) {
        const oldFilename = path.basename(user.avatarUrl);
        const ownedByUser = oldFilename.startsWith(`avatar_${safeUserId}_`);
        if (ownedByUser && /^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|gif)$/i.test(oldFilename)) {
          const oldPath = path.resolve(AVATARS_DIR, oldFilename);
          if (oldPath.startsWith(AVATARS_DIR + path.sep) && fs.existsSync(oldPath)) {
            try {
              fs.unlinkSync(oldPath);
            } catch {
              // ignore cleanup error
            }
          }
          if (usePostgresMedia) {
            const candidateTenantIds = resolveUserAvatarCandidateTenantIds(store, user, auth.tenantId);
            for (const tid of candidateTenantIds) {
              await deleteMediaBlobFromPostgres(tid, oldFilename).catch(() => undefined);
            }
          }
        }
      }

      delete user.avatarUrl;
      user.updatedAt = new Date().toISOString();

      const userEmailLower = user.email.toLowerCase();
      for (const tu of store.users) {
        if ((user.teamUserId && tu.id === user.teamUserId) || tu.email.toLowerCase() === userEmailLower) {
          delete tu.avatarUrl;
        }
      }

      storeSaver();
      if (!deps.getStore && isUsingPostgres()) {
        await flushStore();
      }
      auditLogger(auth.tenantId, auth.name, 'Removed profile picture', 'auth_user', user.id);

      const allowedTenants = authService.resolveAllowedTenants(store, user);
      const publicUser = toPublicAuthUser(user, allowedTenants);
      return res.json({
        ok: true,
        user: publicUser,
      });
    } catch (err) {
      const pgCode = extractPgErrorCode(err);
      console.error('[AvatarDelete] Failed to remove avatar:', err);
      if (res.headersSent) return;
      if (pgCode && (pgCode.startsWith('08') || pgCode === '57014' || pgCode === '57P01')) {
        return res.status(503).json({
          error: 'Database is temporarily unavailable while removing your profile picture. Please try again.',
        });
      }
      return res.status(500).json({
        error: 'Failed to remove profile picture. Please try again.',
      });
    }
  });

  app.post('/api/v1/users/me/change-password', requireAuth, async (req, res) => {
    const auth = req.auth!;
    const ip = getClientIp(req);
    const rlKeys = [`pw:user:${auth.id}`, `pw:ip:${ip}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      logSecurityEvent('auth.password_change_throttled', { userId: auth.id, ip, retryAfterMs: rateCheck.retryAfterMs });
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    const { currentPassword, newPassword, confirmPassword } = (req.body || {}) as {
      currentPassword?: string;
      newPassword?: string;
      confirmPassword?: string;
    };

    const store = storeGetter();
    const user = (store.authUsers || []).find((u) => u.id === auth.id);
    if (!user) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    const hasExistingPassword =
      user.passwordSet !== false && Boolean(user.passwordHash && user.passwordSalt);

    if (hasExistingPassword) {
      if (!currentPassword) {
        return res.status(400).json({ error: 'Current password and new password are required.' });
      }
      if (!verifyPassword(currentPassword, user.passwordHash, user.passwordSalt)) {
        rateLimiter.recordFailure(rlKeys);
        logSecurityEvent('auth.password_verify_failed', { userId: auth.id, ip });
        return res.status(401).json({ error: 'Current password is incorrect.' });
      }
    }

    if (!newPassword) {
      return res.status(400).json({ error: 'New password is required.' });
    }
    if (confirmPassword !== undefined && newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'New password and confirmation do not match.' });
    }
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }

    rateLimiter.recordSuccess(rlKeys);
    const { passwordHash, passwordSalt } = hashPassword(newPassword);
    const nowIso = new Date().toISOString();
    user.passwordHash = passwordHash;
    user.passwordSalt = passwordSalt;
    user.passwordSet = true;
    user.updatedAt = nowIso;

    if (!Array.isArray(store.authIdentities)) store.authIdentities = [];
    const existingPwIdent = store.authIdentities.find(
      (i) => i.userId === user.id && i.provider === 'password'
    );
    if (!existingPwIdent) {
      store.authIdentities.push({
        id: `ident_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        userId: user.id,
        provider: 'password',
        providerSubject: user.email.toLowerCase(),
        providerEmail: user.email.toLowerCase(),
        emailVerified: true,
        linkedAt: nowIso,
        lastUsedAt: nowIso,
      });
    } else {
      existingPwIdent.lastUsedAt = nowIso;
    }

    // Revoke ALL active sessions for this account to enforce re-authentication
    authService.revokeUserSessions(user.id);
    clearSessionCookie(req, res);
    auditLogger(
      auth.tenantId,
      auth.name,
      hasExistingPassword ? 'Changed own account password' : 'Set initial account password',
      'auth',
      user.id
    );
    storeSaver();
    if (!deps.getStore && isUsingPostgres()) {
      await flushStore();
    }

    res.json({
      ok: true,
      requireRelogin: true,
      message: 'Password updated successfully. Please sign in again with your new password.',
    });
  });

  // ==================== USER & CREDENTIAL MANAGEMENT (TENANT-SCOPED + RBAC) ====================

  app.get('/api/v1/users', requireAuth, requirePermission('users:read'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const teamUsers = store.users.filter((u) => u.tenantId === auth.tenantId);
    const teamEmails = new Set(teamUsers.map((u) => u.email.toLowerCase()));
    const authAccounts = (store.authUsers || [])
      .filter(
        (u) =>
          u.tenantId === auth.tenantId ||
          u.allowedTenantIds.includes(auth.tenantId) ||
          teamEmails.has(u.email.toLowerCase())
      )
      .map((u) => {
        const resolved = authService.resolveAllowedTenants(store, u);
        const visibleAllowed =
          auth.hierarchyRole === 'owner_admin'
            ? resolved.filter((tid) => auth.allowedTenantIds.includes(tid))
            : resolved;
        return {
          ...toPublicAuthUser(u, visibleAllowed),
          authProviders: getUserAuthProviders(store, u.id),
          latestInvitation: getLatestInvitationForUser(store, u.id),
        };
      });
    const emailStatus = getEmailProviderStatus();
    res.json({
      users: teamUsers,
      authAccounts,
      assignableUsers: auth.platformScope === 'platform' ? buildAssignablePlatformUsers(store, auth) : [],
      emailDeliveryConfigured: emailStatus.configured,
      emailProvider: emailStatus.provider,
    });
  });

  app.post('/api/v1/users', requireAuth, requirePermission('users:manage'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const { name, email, role, title, password } = (req.body || {}) as {
      name?: string;
      email?: string;
      role?: RoleName;
      title?: string;
      password?: string;
    };
    const emailNorm = (email || '').trim().toLowerCase();
    const existingAuth = emailNorm
      ? (store.authUsers || []).find((u) => u.email.toLowerCase() === emailNorm)
      : undefined;

    if ((!name?.trim() && !existingAuth?.name) || !emailNorm) {
      return res.status(400).json({ error: 'User name and email are required.' });
    }
    const allowedRoles: RoleName[] = ['Owner', 'Admin', 'Manager', 'Agent', 'Viewer'];
    const requestedRole: RoleName = role && allowedRoles.includes(role) ? role : 'Agent';

    // Business Admin can only create Editors inside their own workspace (cannot create Owner/Admin/Business Admin)
    if (auth.hierarchyRole === 'business_admin' && (requestedRole === 'Owner' || requestedRole === 'Admin')) {
      return res.status(403).json({ error: 'Business Admin can only create Editor accounts within this business.' });
    }

    // Non-owner-tier actors cannot create or assign an Owner role
    const isOwnerTier =
      (auth.platformScope === 'platform' &&
        (auth.hierarchyRole === 'root_owner' || auth.hierarchyRole === 'owner_admin')) ||
      auth.role === 'Owner';
    if (requestedRole === 'Owner' && !isOwnerTier) {
      return res.status(403).json({ error: 'Only an Owner or Owner Admin can assign the Owner role.' });
    }

    if (store.users.some((u) => u.tenantId === auth.tenantId && u.email.toLowerCase() === emailNorm)) {
      return res.status(409).json({ error: 'A team user with this email already exists in this workspace.' });
    }

    const seatCheck = canConsumeResource(store, auth.tenantId, 'teamMembers');
    if (!seatCheck.allowed) {
      return res.status(seatCheck.statusCode).json({
        error: seatCheck.message,
        code: seatCheck.code,
        resource: seatCheck.resource,
        used: seatCheck.used,
        limit: seatCheck.limit,
        planId: seatCheck.planId,
      });
    }

    // Assign an already-existing platform Owner or Admin/IT Admin to this business
    if (existingAuth) {
      if (auth.platformScope !== 'platform') {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }
      const upgradingToOwnerAdmin =
        requestedRole === 'Owner' && !authService.isRootOwnerUserId(existingAuth.id);
      if (upgradingToOwnerAdmin) {
        existingAuth.platformScope = 'platform';
        existingAuth.actorRole = 'owner_admin';
        existingAuth.role = 'Owner';
        existingAuth.allowedTenantIds = authService.resolveAllowedTenants(store, existingAuth);
        existingAuth.updatedAt = new Date().toISOString();
      } else if (existingAuth.platformScope === 'tenant') {
        if (!existingAuth.allowedTenantIds.includes(auth.tenantId)) {
          existingAuth.allowedTenantIds = Array.from(new Set([...existingAuth.allowedTenantIds, auth.tenantId]));
        }
        if (requestedRole === 'Admin' && existingAuth.actorRole !== 'business_admin') {
          existingAuth.actorRole = 'business_admin';
          existingAuth.role = 'Admin';
        }
        existingAuth.updatedAt = new Date().toISOString();
      }

      const teamUser: TeamUser = {
        id: `u_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        tenantId: auth.tenantId,
        name: name?.trim() || existingAuth.name,
        email: emailNorm,
        phone: existingAuth.phone,
        role: requestedRole,
        title:
          title?.trim() ||
          (existingAuth.platformScope === 'platform' && existingAuth.actorRole === 'owner'
            ? 'Owner / Business Admin'
            : upgradingToOwnerAdmin
              ? 'Owner Assistant Admin'
              : requestedRole === 'Admin'
                ? 'Business Admin'
                : requestedRole),
        avatarUrl: existingAuth.avatarUrl,
        status: existingAuth.status === 'active' ? 'active' : existingAuth.status === 'disabled' ? 'disabled' : 'invited',
        activeConversations: 0,
        avgResponseMinutes: 5,
      };
      store.users.push(teamUser);

      if (requestedRole === 'Admin' || requestedRole === 'Owner') {
        const { accountAdmins } = ensureHierarchyData();
        if (upgradingToOwnerAdmin) {
          if (!accountAdmins.some((a) => a.scopeType === 'owner' && a.email.toLowerCase() === emailNorm)) {
            accountAdmins.unshift({
              id: `adm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
              scopeType: 'owner',
              scopeId: 'owner',
              name: teamUser.name,
              email: emailNorm,
              phone: existingAuth.phone,
              title: teamUser.title,
              status: existingAuth.status === 'disabled' ? 'suspended' : 'active',
              createdByName: auth.name,
              createdAt: new Date().toISOString(),
            });
          }
        } else if (
          !accountAdmins.some(
            (a) => a.scopeType === 'business' && a.scopeId === auth.tenantId && a.email.toLowerCase() === emailNorm
          )
        ) {
          accountAdmins.unshift({
            id: `adm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            scopeType: 'business',
            scopeId: auth.tenantId,
            name: teamUser.name,
            email: emailNorm,
            phone: existingAuth.phone,
            title: title?.trim() || (existingAuth.platformScope === 'platform' && existingAuth.actorRole === 'owner' ? 'Owner / Business Admin' : 'Business Admin'),
            status: existingAuth.status === 'disabled' ? 'suspended' : 'active',
            createdByName: auth.name,
            createdAt: new Date().toISOString(),
          });
        }
      }

      const resolvedAllowed = authService.resolveAllowedTenants(store, existingAuth);
      const authAccount = toPublicAuthUser(existingAuth, resolvedAllowed);
      auditLogger(auth.tenantId, auth.name, `Assigned existing account ${teamUser.name} (${requestedRole})`, 'user', teamUser.id);
      storeSaver();
      return res.status(201).json({ user: teamUser, authAccount, existingAccountAssigned: true });
    }

    const derivedActorRole =
      auth.hierarchyRole === 'business_admin'
        ? 'editor'
        : requestedRole === 'Owner'
          ? 'owner_admin'
          : requestedRole === 'Admin'
            ? 'business_admin'
            : 'editor';
    const isPlatformOwnerAdmin = requestedRole === 'Owner' && derivedActorRole === 'owner_admin';

    const teamUser: TeamUser = {
      id: `u_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      tenantId: auth.tenantId,
      name: name!.trim(),
      email: emailNorm,
      role: requestedRole,
      title: title?.trim() || (isPlatformOwnerAdmin ? 'Owner Assistant Admin' : requestedRole),
      status: 'active',
      activeConversations: 0,
      avgResponseMinutes: 5,
    };

    let authAccount: ReturnType<typeof toPublicAuthUser> | undefined;
    if (password) {
      try {
        const ownerCompanyId = getOwnerCompanyTenantId(store);
        const createdAuth = authService.registerAuthUser({
          email: emailNorm,
          name: teamUser.name,
          password,
          role: requestedRole,
          actorRole: derivedActorRole,
          tenantId: isPlatformOwnerAdmin ? ownerCompanyId || auth.tenantId : auth.tenantId,
          allowedTenantIds: isPlatformOwnerAdmin ? [ownerCompanyId || auth.tenantId] : [auth.tenantId],
          platformScope: isPlatformOwnerAdmin ? 'platform' : 'tenant',
          teamUserId: teamUser.id,
        });
        authAccount = toPublicAuthUser(createdAuth, authService.resolveAllowedTenants(store, createdAuth));
      } catch (err) {
        return res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create user credentials.' });
      }
    }

    if (isPlatformOwnerAdmin) {
      const { accountAdmins } = ensureHierarchyData();
      if (!accountAdmins.some((a) => a.scopeType === 'owner' && a.email.toLowerCase() === emailNorm)) {
        accountAdmins.unshift({
          id: `adm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          scopeType: 'owner',
          scopeId: 'owner',
          name: teamUser.name,
          email: emailNorm,
          title: teamUser.title,
          status: 'active',
          createdByName: auth.name,
          createdAt: new Date().toISOString(),
        });
      }
    }

    store.users.push(teamUser);
    auditLogger(auth.tenantId, auth.name, `Created team user ${teamUser.name} (${requestedRole})`, 'user', teamUser.id);
    storeSaver();
    res.status(201).json({ user: teamUser, authAccount });
  });

  app.patch('/api/v1/users/:id', requireAuth, requirePermission('users:manage'), async (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const target = store.users.find((u) => u.id === req.params.id && u.tenantId === auth.tenantId);
    if (!target) return res.status(404).json({ error: 'User not found.' });

    const { role, status, title, name, password } = (req.body || {}) as {
      role?: RoleName;
      status?: 'active' | 'invited' | 'disabled';
      title?: string;
      name?: string;
      password?: string;
    };

    const linkedAuth = (store.authUsers || []).find(
      (a) =>
        (a.teamUserId && a.teamUserId === target.id) ||
        a.email.toLowerCase() === target.email.toLowerCase()
    );

    if (linkedAuth && authService.isRootOwnerUserId(linkedAuth.id)) {
      if (status === 'disabled' || (role && role !== 'Owner')) {
        return res.status(403).json({ error: 'Root Owner account cannot be disabled or demoted.' });
      }
      if (auth.hierarchyRole !== 'root_owner') {
        return res.status(403).json({ error: 'Only the Root Owner can modify the Root Owner account.' });
      }
    }

    if (auth.hierarchyRole === 'business_admin') {
      if (role && (role === 'Owner' || role === 'Admin')) {
        return res.status(403).json({ error: 'Business Admin cannot elevate roles to Owner or Admin.' });
      }
      if (linkedAuth && linkedAuth.actorRole === 'business_admin' && linkedAuth.id !== auth.id) {
        return res.status(403).json({ error: 'Business Admin cannot modify another Business Admin.' });
      }
    }

    const isOwnerTier =
      (auth.platformScope === 'platform' &&
        (auth.hierarchyRole === 'root_owner' || auth.hierarchyRole === 'owner_admin')) ||
      auth.role === 'Owner';
    if (role === 'Owner' && !isOwnerTier) {
      return res.status(403).json({ error: 'Only an Owner or Owner Admin can promote a user to Owner.' });
    }
    if (target.role === 'Owner' && !isOwnerTier) {
      return res.status(403).json({ error: 'Only an Owner or Owner Admin can modify another Owner.' });
    }

    if (name?.trim()) target.name = name.trim();
    if (title?.trim()) target.title = title.trim();
    if (role && ['Owner', 'Admin', 'Manager', 'Agent', 'Viewer'].includes(role)) target.role = role;
    if (status === 'active' || status === 'invited' || status === 'disabled') {
      if (status === 'active' && linkedAuth?.status === 'pending_activation') {
        target.status = 'invited';
      } else {
        if (status === 'active' && target.status === 'disabled') {
          const seatCheck = canConsumeResource(store, auth.tenantId, 'teamMembers');
          if (!seatCheck.allowed) {
            return res.status(seatCheck.statusCode).json({
              error: seatCheck.message,
              code: seatCheck.code,
              resource: seatCheck.resource,
              used: seatCheck.used,
              limit: seatCheck.limit,
              planId: seatCheck.planId,
            });
          }
        }
        target.status = status;
      }
    }

    const targetEmailLower = target.email.toLowerCase();
    if (linkedAuth && !authService.isRootOwnerUserId(linkedAuth.id)) {
      if (role && ['Owner', 'Admin', 'Manager', 'Agent', 'Viewer'].includes(role)) {
        linkedAuth.role = target.role;
        if (target.role === 'Owner') {
          linkedAuth.actorRole = 'owner_admin';
          linkedAuth.platformScope = 'platform';
          linkedAuth.allowedTenantIds = authService.resolveAllowedTenants(store, linkedAuth);
          const { accountAdmins } = ensureHierarchyData();
          if (!accountAdmins.some((a) => a.scopeType === 'owner' && a.email.toLowerCase() === targetEmailLower)) {
            accountAdmins.unshift({
              id: `adm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
              scopeType: 'owner',
              scopeId: 'owner',
              name: target.name,
              email: targetEmailLower,
              phone: linkedAuth.phone,
              title: target.title || 'Owner Assistant Admin',
              status: linkedAuth.status === 'disabled' ? 'suspended' : 'active',
              createdByName: auth.name,
              createdAt: new Date().toISOString(),
            });
          }
        } else {
          linkedAuth.platformScope = 'tenant';
          linkedAuth.actorRole = target.role === 'Admin' ? 'business_admin' : 'editor';
          linkedAuth.allowedTenantIds = Array.from(
            new Set(linkedAuth.allowedTenantIds.length > 0 ? linkedAuth.allowedTenantIds : [auth.tenantId])
          );
          if (store.accountAdmins) {
            store.accountAdmins = store.accountAdmins.filter(
              (a) => !(a.scopeType === 'owner' && a.email.toLowerCase() === targetEmailLower)
            );
          }
        }
      }
      if (name?.trim()) linkedAuth.name = target.name;
      if (status === 'disabled') {
        linkedAuth.status = 'disabled';
      } else if (status === 'active' && linkedAuth.status !== 'pending_activation') {
        linkedAuth.status = 'active';
      }
      if (status && store.accountAdmins) {
        for (const a of store.accountAdmins) {
          if (
            a.email.toLowerCase() === targetEmailLower &&
            (a.scopeType === 'owner' || (a.scopeType === 'business' && a.scopeId === auth.tenantId))
          ) {
            a.status = status === 'disabled' ? 'suspended' : 'active';
          }
        }
      }
      if (password) {
        const pwErr = validatePasswordStrength(password);
        if (pwErr) return res.status(400).json({ error: pwErr });
        const { passwordHash, passwordSalt } = hashPassword(password);
        linkedAuth.passwordHash = passwordHash;
        linkedAuth.passwordSalt = passwordSalt;
        linkedAuth.passwordSet = true;
        authService.revokeUserSessions(linkedAuth.id);
      }
      linkedAuth.updatedAt = new Date().toISOString();
      if (status === 'disabled') {
        authService.revokeUserSessions(linkedAuth.id);
      }
    }

    auditLogger(auth.tenantId, auth.name, `Updated team user ${target.name}`, 'user', target.id);
    storeSaver();
    if (!deps.getStore && isUsingPostgres()) {
      await flushStore();
    }
    res.json({ user: target });
  });

  app.delete('/api/v1/users/:id', requireAuth, requirePermission('users:manage'), async (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const targetIdx = store.users.findIndex((u) => u.id === req.params.id && u.tenantId === auth.tenantId);
    if (targetIdx === -1) return res.status(404).json({ error: 'User not found.' });
    const target = store.users[targetIdx];

    const linkedAuth = (store.authUsers || []).find(
      (a) =>
        (a.teamUserId && a.teamUserId === target.id) ||
        a.email.toLowerCase() === target.email.toLowerCase()
    );

    const ownerCompanyId = getOwnerCompanyTenantId(store);
    const isTargetRootOwner = Boolean(linkedAuth && authService.isRootOwnerUserId(linkedAuth.id));
    const isRemovingRootOwnerFromClientBiz = isTargetRootOwner && target.tenantId !== ownerCompanyId;

    if (isTargetRootOwner && !isRemovingRootOwnerFromClientBiz) {
      return res.status(403).json({ error: 'Root Owner account cannot be removed.' });
    }
    if (
      !isRemovingRootOwnerFromClientBiz &&
      ((linkedAuth && linkedAuth.id === auth.id) || target.email.toLowerCase() === auth.email.toLowerCase())
    ) {
      return res.status(403).json({ error: 'You cannot remove your own account.' });
    }

    if (isRemovingRootOwnerFromClientBiz) {
      if (auth.hierarchyRole !== 'root_owner') {
        return res.status(403).json({ error: 'Only the Root Owner can manage Root Owner business assignments.' });
      }
    } else {
      const isOwnerTierActor =
        auth.platformScope === 'platform' &&
        (auth.hierarchyRole === 'root_owner' || auth.hierarchyRole === 'owner_admin');
      if (!isOwnerTierActor) {
        const actorRank = getHierarchyRank(auth.hierarchyRole);
        const targetRank = getTeamUserEffectiveRank(target.role, linkedAuth, false);
        if (actorRank <= targetRank) {
          return res.status(403).json({
            error: 'Forbidden: you can only remove users with a lower role than yours.',
          });
        }
      }
    }

    store.users.splice(targetIdx, 1);

    if (linkedAuth && !isTargetRootOwner) {
      if (linkedAuth.platformScope === 'platform') {
        // Removing a platform Owner Admin from one business leaves their platform account intact.
        if (store.authSessions) {
          for (const s of store.authSessions) {
            if (s.userId === linkedAuth.id && s.activeTenantId === target.tenantId && !s.revokedAt) {
              s.revokedAt = new Date().toISOString();
            }
          }
        }
      } else {
        const remainingTenants = linkedAuth.allowedTenantIds.filter((id) => id !== target.tenantId);
        if (remainingTenants.length > 0) {
          linkedAuth.allowedTenantIds = remainingTenants;
          if (linkedAuth.tenantId === target.tenantId) {
            linkedAuth.tenantId = remainingTenants[0];
          }
          linkedAuth.updatedAt = new Date().toISOString();
          if (store.authSessions) {
            for (const s of store.authSessions) {
              if (s.userId === linkedAuth.id && s.activeTenantId === target.tenantId && !s.revokedAt) {
                s.revokedAt = new Date().toISOString();
              }
            }
          }
        } else {
          authService.revokeUserSessions(linkedAuth.id);
          if (store.authSessions) {
            store.authSessions = store.authSessions.filter((s) => s.userId !== linkedAuth.id);
          }
          if (store.authIdentities) {
            store.authIdentities = store.authIdentities.filter((i) => i.userId !== linkedAuth.id);
          }
          if (store.userInvitations) {
            store.userInvitations = store.userInvitations.filter((i) => i.userId !== linkedAuth.id);
          }
          if (store.passwordRecoveryCodes) {
            store.passwordRecoveryCodes = store.passwordRecoveryCodes.filter((c) => c.userId !== linkedAuth.id);
          }
          if (store.phoneVerificationCodes) {
            store.phoneVerificationCodes = store.phoneVerificationCodes.filter((c) => c.userId !== linkedAuth.id);
          }
          if (store.authUsers) {
            store.authUsers = store.authUsers.filter((u) => u.id !== linkedAuth.id);
          }
        }
      }
    }

    if (store.accountAdmins) {
      const targetEmailLower = target.email.toLowerCase();
      store.accountAdmins = store.accountAdmins.filter(
        (a) =>
          !(
            a.scopeType === 'business' &&
            a.scopeId === target.tenantId &&
            a.email.toLowerCase() === targetEmailLower
          )
      );
    }

    auditLogger(
      auth.tenantId,
      auth.name,
      `Removed team user ${target.name} (${target.role})`,
      'user',
      target.id
    );
    storeSaver();
    await flushStore();
    res.json({ ok: true, removedId: target.id });
  });

  // ==================== TENANTS & WORKSPACE MANAGEMENT ====================

  app.get('/api/v1/tenants', requireAuth, (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const visible = store.tenants
      .filter((t) => authService.canAccessTenant(auth, t.id))
      .map((t) => serializeTenantForStore(store, t, auth));
    res.json({ tenants: visible });
  });

  // ==================== TENANT ARCHIVES & OWNER-ONLY DELETION ====================

  const requireRootOwner = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const auth = req.auth;
    if (
      !auth ||
      auth.platformScope !== 'platform' ||
      auth.actorRole !== 'owner' ||
      auth.role !== 'Owner' ||
      !authService.isRootOwnerUserId(auth.id)
    ) {
      return res.status(403).json({
        error: 'Only the Root Owner can archive or delete business profiles.',
      });
    }
    return next();
  };

  app.get('/api/v1/tenants/archives', requireAuth, requireRootOwner, async (_req, res) => {
    try {
      const usePg = !deps.getStore && isUsingPostgres();
      const archives = await listTenantArchives(usePg);
      return res.json({ archives });
    } catch (err) {
      console.error('[TenantArchive] List failed:', err);
      return res.status(500).json({ error: 'Unable to load saved business archives.' });
    }
  });

  app.get('/api/v1/tenants/archives/:archiveId/download', requireAuth, requireRootOwner, async (req, res) => {
    try {
      const archiveId = String(req.params.archiveId || '').trim();
      const usePg = !deps.getStore && isUsingPostgres();
      const loaded = await loadTenantArchivePayload(archiveId, usePg);
      if (!loaded) {
        return res.status(404).json({ error: 'Business archive not found.' });
      }
      const fileName = sanitizeArchiveFilename(loaded.metadata.tenantSlug, loaded.metadata.createdAt);
      const serialized = JSON.stringify(loaded.payload, null, 2);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(serialized);
    } catch (err) {
      console.error('[TenantArchive] Download failed:', err);
      return res.status(500).json({ error: 'Unable to download business archive.' });
    }
  });

  app.delete('/api/v1/tenants/archives/:archiveId', requireAuth, requireRootOwner, async (req, res) => {
    try {
      const archiveId = String(req.params.archiveId || '').trim();
      const usePg = !deps.getStore && isUsingPostgres();
      const deleted = await deleteTenantArchive(archiveId, usePg);
      if (!deleted) {
        return res.status(404).json({ error: 'Business archive not found.' });
      }
      return res.json({ ok: true, id: archiveId });
    } catch (err) {
      console.error('[TenantArchive] Delete archive failed:', err);
      return res.status(500).json({ error: 'Unable to delete business archive.' });
    }
  });

  app.post('/api/v1/tenants/:id/archive', requireAuth, requireRootOwner, async (req, res) => {
    try {
      const auth = req.auth!;
      const targetId = String(req.params.id || '').trim();
      const store = storeGetter();
      const target = store.tenants.find((t) => t.id === targetId);
      if (!target) {
        return res.status(404).json({ error: 'Business profile not found.' });
      }
      const usePg = !deps.getStore && isUsingPostgres();
      const archive = await createTenantArchive(store, targetId, {
        reason: 'manual',
        createdByUserId: auth.id,
        createdByName: auth.name,
        usePg,
      });
      auditLogger(targetId, auth.name, `Archived business profile data (${target.name})`, 'tenant_archive', archive.id);
      storeSaver();
      if (usePg) {
        await flushStore();
      }
      return res.status(201).json({ archive });
    } catch (err) {
      console.error('[TenantArchive] Create failed:', err);
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to archive business profile.' });
    }
  });

  app.delete('/api/v1/tenants/:id', requireAuth, requireRootOwner, async (req, res) => {
    try {
      const auth = req.auth!;
      const targetId = String(req.params.id || '').trim();
      const store = storeGetter();
      const target = store.tenants.find((t) => t.id === targetId);
      if (!target) {
        return res.status(404).json({ error: 'Business profile not found.' });
      }
      if (store.tenants.length <= 1) {
        return res.status(400).json({ error: 'Cannot delete the last remaining business profile.' });
      }

      const rawArchiveFlag = (req.body as { archiveBeforeDelete?: boolean } | undefined)?.archiveBeforeDelete;
      const archiveBeforeDelete = rawArchiveFlag !== false;
      const usePg = !deps.getStore && isUsingPostgres();

      let archive = null;
      if (archiveBeforeDelete) {
        archive = await createTenantArchive(store, targetId, {
          reason: 'pre_delete',
          createdByUserId: auth.id,
          createdByName: auth.name,
          usePg,
        });
      }

      const purged = purgeTenantFromStore(store, targetId);
      auditLogger(
        purged.nextActiveTenantId,
        auth.name,
        `Deleted business profile "${purged.removedTenant.name}"${archive ? ` (archived as ${archive.id})` : ''}`,
        'tenant',
        targetId
      );
      storeSaver();
      if (!deps.getStore) {
        await flushStore();
        await flushSocialStore();
        const persistErr = getLastPersistError();
        if (persistErr) {
          return res.status(500).json({ error: `Failed to persist business deletion: ${persistErr}` });
        }
      }

      return res.json({
        deleted: true,
        id: targetId,
        deletedName: purged.removedTenant.name,
        nextTenantId: purged.nextActiveTenantId,
        archive,
        removedUsers: purged.removedUsers,
        removedAuthUsers: purged.removedAuthUsers,
        removedSocialRecords: purged.removedSocialRecords,
      });
    } catch (err) {
      console.error('[TenantArchive] Delete business failed:', err);
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to delete business profile.' });
    }
  });

  app.post('/api/v1/tenants', requireAuth, requirePermission('settings:manage'), async (req, res) => {
    try {
      const auth = req.auth!;
      if (auth.platformScope !== 'platform') {
        return res.status(403).json({ error: 'Only the platform Owner or Owner Admin can create new company workspaces.' });
      }
      const store = storeGetter();
      ensureHierarchyData();

      const {
        name,
        industry,
        plan,
        currency,
        logoUrl,
        description,
        contactEmail,
        contactPhone,
        website,
        address,
        aiActionLimit,
        initialAdmin,
      } = req.body as Partial<Tenant> & {
        initialAdmin?: {
          name?: string;
          email?: string;
          password?: string;
          phone?: string;
          title?: string;
        };
      };
      if (!name?.trim()) {
        return res.status(400).json({ error: 'Company name is required.' });
      }
      if (!isValidLogoUrl(logoUrl)) {
        return res.status(400).json({ error: 'Invalid logo URL. Use https://, http://, or a PNG/JPG/WebP image upload.' });
      }

      const initialAdminEmail = (initialAdmin?.email || '').trim().toLowerCase();
      if (initialAdminEmail) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(initialAdminEmail)) {
          return res.status(400).json({ error: 'Initial Business Admin email is invalid.' });
        }
        const existingCandidate = (store.authUsers || []).find(
          (u) => u.email.toLowerCase() === initialAdminEmail
        );
        // Prevent an Owner Admin from bypassing workspace isolation by assigning themselves or another Owner Admin during creation.
        if (
          auth.hierarchyRole === 'owner_admin' &&
          (initialAdminEmail === auth.email.toLowerCase() ||
            (existingCandidate && existingCandidate.actorRole === 'owner_admin'))
        ) {
          return res.status(403).json({
            error: 'Owner Admin cannot assign an Owner Admin account when creating a client workspace.',
          });
        }
        if (!existingCandidate && initialAdmin?.password) {
          const pwErr = validatePasswordStrength(initialAdmin.password);
          if (pwErr) return res.status(400).json({ error: pwErr });
        }
      }

      const id = `t_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
      const slug =
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || id;
      const normalizedPlanId = normalizeSubscriptionPlanId(plan, aiActionLimit);
      const planSpec = getEffectivePlanConfig(normalizedPlanId);
      const resolvedPlan = planSpec.name;
      const tenant: Tenant = {
        id,
        name: name.trim(),
        slug,
        industry: industry?.trim() || 'General Business',
        status: 'active',
        plan: resolvedPlan,
        aiActionLimit: planSpec.limits.aiActions as 5 | 10 | 20,
        timezone: 'Africa/Cairo',
        currency: currency || 'USD',
        logoUrl: logoUrl?.trim() || undefined,
        description: description?.trim() || undefined,
        contactEmail: contactEmail?.trim() || undefined,
        contactPhone: contactPhone?.trim() || undefined,
        website: website?.trim() || undefined,
        address: address?.trim() || undefined,
        createdAt: new Date().toISOString(),
      };
      store.tenants.push(tenant);
      ensureTenantSubscription(store, id);
      store.sessions.push({
        id: `wa_${id}`,
        tenantId: id,
        phoneNumber: 'Not linked yet',
        displayName: `${tenant.name} WhatsApp`,
        status: 'Disconnected',
        library: 'Baileys',
        workerId: `worker-${id}-01`,
        credentialsEncrypted: isEncryptionKeyConfigured(deps.encryptionKeyOverride),
        credentialEncryptionStatus: isEncryptionKeyConfigured(deps.encryptionKeyOverride) ? 'encrypted' : 'key_missing',
        lastSeenAt: new Date().toISOString(),
        messagesToday: 0,
        reconnectAttempts: 0,
      });
      store.pipelines.push({
        id: `pipe_${id}`,
        tenantId: id,
        name: 'Primary Sales Pipeline',
        stages: [
          { id: `st_${id}_new`, name: 'New Lead', position: 0, probability: 15 },
          { id: `st_${id}_qual`, name: 'Qualified', position: 1, probability: 50 },
          { id: `st_${id}_prop`, name: 'Proposal Sent', position: 2, probability: 75 },
          { id: `st_${id}_won`, name: 'Won', position: 3, probability: 100 },
        ],
      });
      store.aiAgents.push({
        id: `ag_${id}`,
        tenantId: id,
        name: `${tenant.name} Assistant`,
        description: 'Default lead qualification and FAQ support agent.',
        provider: 'Google Gemini',
        model: 'gemini-helium',
        systemPrompt: `You are a helpful sales and support assistant for ${tenant.name}. Reply in the customer's language.`,
        responseLanguage: 'Auto (Match Customer)',
        confidenceThreshold: 0.78,
        handoffRules: 'Escalate unknown questions or complaints to a human team member.',
        groupPolicy: 'mention_only',
        allowedActions: ['Detect Intent', 'Suggest Reply', 'Create Handoff'],
        operatingSchedule: '24/7',
        status: 'active',
        totalRuns: 0,
        resolutionRate: 0,
        handoffs: 0,
      });
      let initialAdminCreated = false;
      if (initialAdminEmail) {
        const { accountAdmins } = ensureHierarchyData();
        const existingAdminAuth = (store.authUsers || []).find(
          (u) => u.email.toLowerCase() === initialAdminEmail
        );
        const adminDisplayName =
          initialAdmin?.name?.trim() || existingAdminAuth?.name || initialAdminEmail;
        const adminPhone = initialAdmin?.phone?.trim() || existingAdminAuth?.phone || undefined;
        const adminTitle = initialAdmin?.title?.trim() || 'Business Admin';

        if (!existingAdminAuth && initialAdmin?.password) {
          try {
            authService.registerAuthUser({
              email: initialAdminEmail,
              name: adminDisplayName,
              password: initialAdmin.password,
              role: 'Admin',
              actorRole: 'business_admin',
              tenantId: id,
              allowedTenantIds: [id],
              platformScope: 'tenant',
            });
          } catch (err) {
            store.tenants = store.tenants.filter((t) => t.id !== id);
            store.sessions = store.sessions.filter((s) => s.tenantId !== id);
            store.pipelines = store.pipelines.filter((p) => p.tenantId !== id);
            store.aiAgents = store.aiAgents.filter((a) => a.tenantId !== id);
            return res.status(400).json({
              error: err instanceof Error ? err.message : 'Failed to create initial Business Admin credentials.',
            });
          }
        } else if (existingAdminAuth && existingAdminAuth.platformScope === 'tenant') {
          if (!existingAdminAuth.allowedTenantIds.includes(id)) {
            existingAdminAuth.allowedTenantIds = Array.from(
              new Set([...existingAdminAuth.allowedTenantIds, id])
            );
          }
          if (existingAdminAuth.actorRole !== 'business_admin') {
            existingAdminAuth.actorRole = 'business_admin';
            existingAdminAuth.role = 'Admin';
          }
          existingAdminAuth.updatedAt = new Date().toISOString();
        }

        store.users.push({
          id: `u_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
          tenantId: id,
          name: adminDisplayName,
          email: initialAdminEmail,
          phone: adminPhone,
          role: 'Admin',
          title: adminTitle,
          avatarUrl: existingAdminAuth?.avatarUrl,
          status: existingAdminAuth
            ? existingAdminAuth.status === 'active'
              ? 'active'
              : existingAdminAuth.status === 'disabled'
                ? 'disabled'
                : 'invited'
            : initialAdmin?.password
              ? 'active'
              : 'invited',
          activeConversations: 0,
          avgResponseMinutes: 0,
        });
        accountAdmins.unshift({
          id: `adm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          scopeType: 'business',
          scopeId: id,
          name: adminDisplayName,
          email: initialAdminEmail,
          phone: adminPhone,
          title: adminTitle,
          status: existingAdminAuth?.status === 'disabled' ? 'suspended' : 'active',
          createdByName: auth.name,
          createdAt: new Date().toISOString(),
        });
        initialAdminCreated = true;
      }

      auditLogger(id, auth.name, `Created tenant ${tenant.name}`, 'tenant', id);
      storeSaver();
      if (!deps.getStore) {
        await flushStore();
        const persistErr = getLastPersistError();
        if (persistErr) {
          return res.status(500).json({ error: `Failed to persist new business workspace: ${persistErr}` });
        }
      }
      const canEnter = authService.canAccessTenant(auth, tenant.id);
      return res.status(201).json({
        tenant: serializeTenantForStore(store, tenant, auth),
        canEnter,
        initialAdminCreated,
      });
    } catch (err) {
      console.error('[Tenants] Create failed:', err);
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to create business workspace.' });
    }
  });

  app.patch('/api/v1/tenants/current', requireAuth, (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    if (!canManageBusinessWorkspace(auth, store)) {
      return res.status(403).json({
        error:
          'Forbidden: only the Business Admin of this business (or the Owner inside the Owner company / assigned businesses) can add or edit business profile data.',
      });
    }
    const tenantId = auth.tenantId;
    const tenant = store.tenants.find((t) => t.id === tenantId);
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.' });
    const body = req.body as Partial<Tenant>;
    if (body.logoUrl !== undefined && !isValidLogoUrl(body.logoUrl)) {
      return res.status(400).json({ error: 'Invalid logo URL. Use https://, http://, or a PNG/JPG/WebP image.' });
    }
    if (body.name?.trim()) tenant.name = body.name.trim();
    if (body.industry?.trim()) tenant.industry = body.industry.trim();
    if (body.timezone?.trim()) tenant.timezone = body.timezone.trim();
    if (body.currency?.trim()) tenant.currency = body.currency.trim();
    if (body.logoUrl !== undefined) tenant.logoUrl = body.logoUrl.trim() || undefined;
    if (body.description !== undefined) tenant.description = body.description.trim() || undefined;
    if (body.contactEmail !== undefined) tenant.contactEmail = body.contactEmail.trim() || undefined;
    if (body.contactPhone !== undefined) tenant.contactPhone = body.contactPhone.trim() || undefined;
    if (body.website !== undefined) tenant.website = body.website.trim() || undefined;
    if (body.address !== undefined) tenant.address = body.address.trim() || undefined;
    auditLogger(tenantId, auth.name, 'Updated company profile', 'tenant', tenantId);
    storeSaver();
    res.json({
      tenant: serializeTenantForStore(store, tenant, auth),
    });
  });

  app.patch('/api/v1/tenants/:id/plan', requireAuth, (req, res) => {
    const auth = req.auth!;
    if (auth.platformScope !== 'platform' || (auth.actorRole !== 'owner' && auth.actorRole !== 'owner_admin')) {
      return res.status(403).json({
        error: 'Forbidden: Only MARKA platform administrators can modify subscription plans.',
        code: 'PLATFORM_ADMIN_REQUIRED',
      });
    }
    if (auth.actorRole !== 'owner' && !authService.canAccessTenant(auth, req.params.id)) {
      return res.status(403).json({
        error: 'Forbidden: you do not have access to this business workspace.',
        code: 'TENANT_ACCESS_REQUIRED',
      });
    }
    const store = storeGetter();
    const tenant = store.tenants.find((t) => t.id === req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Tenant not found.' });

    const { plan, aiActionLimit, startDate, expirationDate, note, confirmed } = (req.body || {}) as {
      plan?: string;
      aiActionLimit?: 5 | 10 | 20;
      startDate?: string;
      expirationDate?: string;
      note?: string;
      confirmed?: boolean;
    };
    if (confirmed !== true) {
      return res.status(400).json({
        error: 'Explicit administrator confirmation is required before changing subscription plans.',
        code: 'CONFIRMATION_REQUIRED',
      });
    }

    const existingSub = ensureTenantSubscription(store, tenant.id);
    const targetPlanId = normalizeSubscriptionPlanId(plan ?? existingSub.planId, aiActionLimit);
    const previousPlan = tenant.plan;
    const result = assignOrUpdateTenantSubscription(
      store,
      tenant.id,
      {
        planId: targetPlanId,
        startDate: startDate || existingSub.startDate,
        expirationDate: expirationDate || existingSub.expirationDate,
        note,
      },
      { userId: auth.id, name: auth.name, role: auth.actorRole }
    );

    auditLogger(
      tenant.id,
      auth.name,
      `Updated plan to ${result.snapshot.plan.name} (${result.snapshot.plan.limits.aiActions} AI actions)`,
      'tenant',
      tenant.id
    );
    storeSaver();
    if (previousPlan !== result.snapshot.plan.name) {
      try {
        publishEvent(
          store,
          {
            eventName: 'subscription.plan_changed',
            tenantId: tenant.id,
            idempotencyKey: `plan_change:${tenant.id}:${result.snapshot.plan.id}:${Date.now()}`,
            source: 'system',
            origin: 'employee',
            actor: { id: auth.id, name: auth.name, type: 'employee' },
            payload: {
              title: `Plan Changed: ${result.snapshot.plan.name}`,
              message: `Subscription plan updated from "${previousPlan}" to "${result.snapshot.plan.name}".`,
              previousPlan,
              newPlan: result.snapshot.plan.name,
            },
          },
          { saveStore: storeSaver }
        );
      } catch {
        // non-fatal
      }
    }
    res.json({
      tenant: serializeTenantForStore(store, tenant, auth),
      subscription: result.snapshot,
      compatibility: result.compatibility,
    });
  });

  app.patch('/api/v1/tenants/:id/build', requireAuth, (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    if (!canManageBusinessWorkspace(auth, store, req.params.id)) {
      return res.status(403).json({
        error:
          'Forbidden: only the Business Admin of this business (or the Owner inside the Owner company / assigned businesses) can add or edit business data and branding.',
      });
    }
    if (!authService.canAccessTenant(auth, req.params.id)) {
      return res.status(403).json({ error: 'Forbidden: cannot modify another company workspace.' });
    }
    ensureHierarchyData();
    const tenant = store.tenants.find((t) => t.id === req.params.id);
    if (!tenant) return res.status(404).json({ error: 'Business workspace not found.' });

    const body = req.body as Partial<Tenant>;
    if (body.logoUrl !== undefined && !isValidLogoUrl(body.logoUrl)) {
      return res.status(400).json({ error: 'Invalid logo URL. Use https://, http://, or a PNG/JPG/WebP image.' });
    }

    if (body.name?.trim()) tenant.name = body.name.trim();
    if (body.industry?.trim()) tenant.industry = body.industry.trim();
    if (body.timezone?.trim()) tenant.timezone = body.timezone.trim();
    if (body.currency?.trim()) tenant.currency = body.currency.trim();
    if (body.logoUrl !== undefined) tenant.logoUrl = body.logoUrl.trim() || undefined;
    if (body.description !== undefined) tenant.description = body.description.trim() || undefined;
    if (body.contactEmail !== undefined) tenant.contactEmail = body.contactEmail.trim() || undefined;
    if (body.contactPhone !== undefined) tenant.contactPhone = body.contactPhone.trim() || undefined;
    if (body.website !== undefined) tenant.website = body.website.trim() || undefined;
    if (body.address !== undefined) tenant.address = body.address.trim() || undefined;

    auditLogger(tenant.id, auth.name, `Updated build & branding for ${tenant.name}`, 'tenant', tenant.id);
    storeSaver();
    res.json({
      tenant: serializeTenantForStore(store, tenant, auth),
    });
  });

  // ==================== HIERARCHY & OWNER AUTHORITY ROUTES ====================

  app.get('/api/v1/hierarchy', requireAuth, requirePermission('platform:hierarchy'), (req, res) => {
    const auth = req.auth!;
    if (auth.platformScope !== 'platform') {
      return res.status(403).json({ error: 'Forbidden: hierarchy view is restricted to platform administrators.' });
    }
    const { ownerProfile, accountAdmins } = ensureHierarchyData();
    const store = storeGetter();
    const visibleTenants = store.tenants
      .filter((t) => authService.canAccessTenant(auth, t.id))
      .map((t) => serializeTenantForStore(store, t, auth));
    const visibleAdmins =
      auth.hierarchyRole === 'owner_admin'
        ? accountAdmins.filter(
            (a) => a.scopeType === 'owner' || authService.canAccessTenant(auth, a.scopeId)
          )
        : accountAdmins;

    return res.json({
      ownerProfile: toPublicOwnerProfile(ownerProfile),
      accountAdmins: visibleAdmins,
      tenants: visibleTenants,
      assignableUsers: buildAssignablePlatformUsers(store, auth),
    });
  });

  function assertRootOwner(req: Request, res: Response): AuthenticatedContext | null {
    const auth = req.auth;
    if (!auth || auth.platformScope !== 'platform' || auth.actorRole !== 'owner' || auth.role !== 'Owner') {
      res.status(403).json({ error: 'Only the root platform Owner can manage locked owner security credentials.' });
      return null;
    }
    return auth;
  }

  app.post('/api/v1/owner/claim-phone', requireAuth, (req, res) => {
    const auth = assertRootOwner(req, res);
    if (!auth) return;
    const { ownerProfile } = ensureHierarchyData();
    if (ownerProfile.phoneLocked && ownerProfile.phone) {
      return res.status(400).json({
        error: 'Owner phone is already locked. Use the Authority Code sent to your email to change it.',
      });
    }
    const { phone } = req.body as { phone?: string };
    const cleaned = (phone || '').trim();
    if (cleaned.replace(/[^\d]/g, '').length < 8) {
      return res.status(400).json({ error: 'Enter a valid phone number (at least 8 digits).' });
    }
    ownerProfile.phone = cleaned;
    ownerProfile.phoneLocked = true;
    ownerProfile.updatedAt = new Date().toISOString();
    auditLogger(auth.tenantId, auth.name, `Locked owner recovery phone (${cleaned})`, 'owner', ownerProfile.id);
    storeSaver();
    res.json({ ownerProfile: toPublicOwnerProfile(ownerProfile) });
  });

  app.post('/api/v1/owner/request-change', requireAuth, (req, res) => {
    const auth = assertRootOwner(req, res);
    if (!auth) return;
    const { ownerProfile } = ensureHierarchyData();
    const { targetField, newValue } = req.body as { targetField?: 'email' | 'phone'; newValue?: string };
    if (targetField !== 'email' && targetField !== 'phone') {
      return res.status(400).json({ error: 'targetField must be email or phone.' });
    }
    const value = (newValue || '').trim();
    if (targetField === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      return res.status(400).json({ error: 'Enter a valid new email address.' });
    }
    if (targetField === 'phone' && value.replace(/[^\d]/g, '').length < 8) {
      return res.status(400).json({ error: 'Enter a valid new phone number.' });
    }
    if (targetField === 'email' && !ownerProfile.phoneLocked) {
      return res.status(400).json({
        error: 'Register and lock the owner phone number first so an Authority Code can be sent to it.',
      });
    }

    const verifyVia: 'phone' | 'email' = targetField === 'email' ? 'phone' : 'email';
    const code = String(crypto.randomInt(100000, 999999));
    const codeSalt = crypto.randomBytes(16).toString('hex');
    const codeHash = hashAuthorityCode(code, codeSalt);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();

    ownerProfile.pendingChallenge = {
      targetField,
      newValue: value,
      verifyVia,
      codeHash,
      codeSalt,
      expiresAt,
      requestedAt: now.toISOString(),
      attempts: 0,
    };
    ownerProfile.updatedAt = now.toISOString();

    auditLogger(
      auth.tenantId,
      auth.name,
      `Issued Authority Code via ${verifyVia} to change owner ${targetField}`,
      'owner',
      ownerProfile.id
    );
    storeSaver();

    res.json({
      ownerProfile: toPublicOwnerProfile(ownerProfile),
      verifyVia,
      deliveryTarget: verifyVia === 'phone' ? ownerProfile.phone : ownerProfile.email,
      previewCode: process.env.NODE_ENV === 'production' ? undefined : code,
    });
  });

  app.post('/api/v1/owner/confirm-change', requireAuth, (req, res) => {
    const auth = assertRootOwner(req, res);
    if (!auth) return;
    const { ownerProfile } = ensureHierarchyData();
    const challenge = ownerProfile.pendingChallenge;
    if (!challenge) {
      return res.status(400).json({ error: 'No pending change request found.' });
    }
    if (new Date(challenge.expiresAt).getTime() <= Date.now()) {
      ownerProfile.pendingChallenge = undefined;
      storeSaver();
      return res.status(400).json({ error: 'Authority Code expired. Request a new code.' });
    }
    if (challenge.attempts >= 5) {
      ownerProfile.pendingChallenge = undefined;
      storeSaver();
      return res.status(429).json({ error: 'Too many invalid attempts. Request a new Authority Code.' });
    }
    const submitted = String((req.body as { code?: string }).code || '').trim();
    if (!/^\d{6}$/.test(submitted)) {
      return res.status(400).json({ error: 'Enter the 6-digit Authority Code.' });
    }

    const valid = verifyAuthorityCode(submitted, challenge.codeHash, challenge.codeSalt);
    if (!valid) {
      challenge.attempts += 1;
      storeSaver();
      return res.status(400).json({
        error: `Invalid Authority Code (${5 - challenge.attempts} attempts remaining).`,
      });
    }

    if (challenge.targetField === 'email') {
      ownerProfile.email = challenge.newValue;
      const store = storeGetter();
      const ownerAuth = (store.authUsers || []).find((u) => u.id === auth.id);
      if (ownerAuth) ownerAuth.email = challenge.newValue.toLowerCase();
    } else {
      ownerProfile.phone = challenge.newValue;
      ownerProfile.phoneLocked = true;
    }
    const changedField = challenge.targetField;
    ownerProfile.pendingChallenge = undefined;
    ownerProfile.updatedAt = new Date().toISOString();

    auditLogger(
      auth.tenantId,
      auth.name,
      `Verified Authority Code and updated owner ${changedField}`,
      'owner',
      ownerProfile.id
    );
    storeSaver();
    res.json({ ownerProfile: toPublicOwnerProfile(ownerProfile) });
  });

  // Assistant Admins (strictly scoped by authenticated hierarchy/tenant)
  function canManageAdminTarget(auth: AuthenticatedContext, scopeType: AdminScopeType, scopeId: string): boolean {
    if (auth.platformScope === 'platform' && auth.actorRole === 'owner') return true;
    if (auth.platformScope === 'platform' && auth.actorRole === 'owner_admin') {
      return scopeType === 'owner' || authService.canAccessTenant(auth, scopeId);
    }
    return scopeType === 'business' && scopeId === auth.tenantId;
  }

  app.post('/api/v1/admins', requireAuth, requirePermission('users:manage'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const { accountAdmins } = ensureHierarchyData();

    const body = req.body as {
      scopeType?: AdminScopeType;
      scopeId?: string;
      name?: string;
      email?: string;
      phone?: string;
      title?: string;
      password?: string;
      role?: RoleName;
      actorRole?: 'owner_admin' | 'business_admin' | 'editor';
    };
    const emailNorm = (body.email || '').trim().toLowerCase();
    const existingAuth = emailNorm
      ? (store.authUsers || []).find((u) => u.email.toLowerCase() === emailNorm)
      : undefined;

    if ((!body.name?.trim() && !existingAuth?.name) || !emailNorm) {
      return res.status(400).json({ error: 'Admin name and email are required.' });
    }
    if (body.scopeType && body.scopeType !== 'owner' && body.scopeType !== 'business') {
      return res.status(400).json({ error: 'Invalid scopeType. Supported scopes are owner and business.' });
    }
    const scopeType: AdminScopeType = body.scopeType === 'owner' ? 'owner' : 'business';
    const scopeId = scopeType === 'owner' ? 'owner' : (body.scopeId || auth.tenantId).trim();
    if (!scopeId) return res.status(400).json({ error: 'scopeId is required.' });

    if (!canManageAdminTarget(auth, scopeType, scopeId)) {
      return res.status(403).json({ error: 'Forbidden: cannot add users outside your authorized scope.' });
    }

    if (scopeType === 'business' && !store.tenants.some((t) => t.id === scopeId)) {
      return res.status(404).json({ error: 'Business workspace not found.' });
    }

    const wantsOwnerRole = scopeType === 'business' && body.role === 'Owner';
    const isOwnerTier =
      (auth.platformScope === 'platform' &&
        (auth.hierarchyRole === 'root_owner' || auth.hierarchyRole === 'owner_admin')) ||
      auth.role === 'Owner';
    if (wantsOwnerRole && !isOwnerTier) {
      return res.status(403).json({ error: 'Only an Owner or Owner Admin can assign the Owner role.' });
    }

    const wantsBusinessAdmin =
      scopeType === 'business' &&
      (body.actorRole === 'business_admin' || body.role === 'Admin' || body.role === 'Owner');
    if (wantsBusinessAdmin && auth.platformScope !== 'platform') {
      return res.status(403).json({
        error: 'Only the platform Owner or Owner Admin can assign a Business Admin.',
      });
    }

    if (
      accountAdmins.some(
        (a) => a.scopeType === scopeType && a.scopeId === scopeId && a.email.toLowerCase() === emailNorm
      )
    ) {
      return res.status(409).json({ error: 'This user is already assigned to this workspace scope.' });
    }

    if (scopeType === 'business') {
      const alreadyCountedInTenant = store.users.some(
        (u) => u.tenantId === scopeId && u.status === 'active' && u.email.toLowerCase() === emailNorm
      );
      if (!alreadyCountedInTenant) {
        const seatCheck = canConsumeResource(store, scopeId, 'teamMembers');
        if (!seatCheck.allowed) {
          return res.status(seatCheck.statusCode).json({
            error: seatCheck.message,
            code: seatCheck.code,
            resource: seatCheck.resource,
            used: seatCheck.used,
            limit: seatCheck.limit,
            planId: seatCheck.planId,
          });
        }
      }
    }

    const resolvedRole: RoleName =
      scopeType === 'owner'
        ? 'Owner'
        : wantsOwnerRole
          ? 'Owner'
          : wantsBusinessAdmin
            ? 'Admin'
            : body.role && body.role !== 'Owner' && body.role !== 'Admin'
              ? body.role
              : 'Agent';

    const resolvedActorRole =
      scopeType === 'owner'
        ? 'owner_admin'
        : wantsBusinessAdmin
          ? 'business_admin'
          : 'editor';

    const displayName = body.name?.trim() || existingAuth?.name || emailNorm;
    const admin: AccountAdmin = {
      id: `adm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      scopeType,
      scopeId,
      name: displayName,
      email: emailNorm,
      phone: body.phone?.trim() || existingAuth?.phone || undefined,
      title:
        body.title?.trim() ||
        (scopeType === 'owner'
          ? 'Owner Assistant Admin'
          : existingAuth && existingAuth.platformScope === 'platform' && existingAuth.actorRole === 'owner'
            ? 'Owner / Business Admin'
            : wantsBusinessAdmin
              ? 'Business Admin'
              : 'Business User'),
      status: 'active',
      createdByName: auth.name,
      createdAt: new Date().toISOString(),
    };

    if (existingAuth) {
      if (auth.platformScope !== 'platform' && !existingAuth.allowedTenantIds.includes(scopeId)) {
        return res.status(403).json({
          error: 'Only platform administrators can assign existing multi-business accounts.',
        });
      }
      if (scopeType === 'owner' && !authService.isRootOwnerUserId(existingAuth.id)) {
        existingAuth.platformScope = 'platform';
        existingAuth.actorRole = 'owner_admin';
        existingAuth.role = 'Owner';
        existingAuth.allowedTenantIds = authService.resolveAllowedTenants(store, existingAuth);
        existingAuth.updatedAt = new Date().toISOString();
      } else if (scopeType === 'business') {
        if (existingAuth.platformScope === 'tenant') {
          if (!existingAuth.allowedTenantIds.includes(scopeId)) {
            existingAuth.allowedTenantIds = Array.from(new Set([...existingAuth.allowedTenantIds, scopeId]));
          }
          if (wantsBusinessAdmin && existingAuth.actorRole !== 'business_admin') {
            existingAuth.actorRole = 'business_admin';
            existingAuth.role = 'Admin';
          }
          existingAuth.updatedAt = new Date().toISOString();
        }
        // Keep TeamUser synchronized in target business so team & build views stay consistent
        if (!store.users.some((u) => u.tenantId === scopeId && u.email.toLowerCase() === emailNorm)) {
          store.users.push({
            id: `u_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
            tenantId: scopeId,
            name: displayName,
            email: emailNorm,
            phone: admin.phone,
            role: resolvedRole,
            title: admin.title,
            avatarUrl: existingAuth.avatarUrl,
            status: existingAuth.status === 'active' ? 'active' : existingAuth.status === 'disabled' ? 'disabled' : 'invited',
            activeConversations: 0,
            avgResponseMinutes: 5,
          });
        }
      }
    } else if (body.password) {
      try {
        const ownerCompanyId = getOwnerCompanyTenantId(store);
        authService.registerAuthUser({
          email: admin.email,
          name: admin.name,
          password: body.password,
          role: resolvedRole,
          actorRole: resolvedActorRole,
          tenantId: scopeType === 'business' ? scopeId : ownerCompanyId || auth.tenantId,
          allowedTenantIds: scopeType === 'business' ? [scopeId] : [ownerCompanyId || auth.tenantId],
          platformScope: scopeType === 'owner' ? 'platform' : 'tenant',
        });
      } catch (err) {
        return res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create login credentials.' });
      }
    }

    accountAdmins.unshift(admin);
    auditLogger(
      scopeType === 'business' ? scopeId : auth.tenantId,
      auth.name,
      `${existingAuth ? 'Assigned existing' : 'Added'} ${scopeType} user ${admin.name} (${admin.email})`,
      'admin',
      admin.id
    );
    storeSaver();
    res.status(201).json({ admin, existingAccountAssigned: Boolean(existingAuth) });
  });

  app.patch('/api/v1/admins/:id', requireAuth, requirePermission('users:manage'), async (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const { accountAdmins } = ensureHierarchyData();
    const admin = accountAdmins.find((a) => a.id === req.params.id);
    if (!admin) return res.status(404).json({ error: 'Admin not found.' });
    if (!canManageAdminTarget(auth, admin.scopeType, admin.scopeId)) {
      return res.status(403).json({ error: 'Forbidden: cannot modify user outside your authorized scope.' });
    }
    const targetEmailLower = admin.email.toLowerCase();
    const linkedAuth = (store.authUsers || []).find((u) => u.email.toLowerCase() === targetEmailLower);
    const isTargetRootOwner = Boolean(linkedAuth && authService.isRootOwnerUserId(linkedAuth.id));
    if (isTargetRootOwner && auth.hierarchyRole !== 'root_owner') {
      return res.status(403).json({ error: 'Only the Root Owner can modify the Root Owner entry.' });
    }
    const body = req.body as Partial<AccountAdmin>;
    if (body.status === 'suspended' && isTargetRootOwner) {
      return res.status(403).json({ error: 'Root Owner account cannot be suspended.' });
    }
    const isOwnerTierActor =
      auth.platformScope === 'platform' &&
      (auth.hierarchyRole === 'root_owner' || auth.hierarchyRole === 'owner_admin');
    if (body.status === 'suspended' && linkedAuth && linkedAuth.id !== auth.id && !isOwnerTierActor) {
      const actorRank = getHierarchyRank(auth.hierarchyRole);
      const targetRank = getAccountAdminEffectiveRank(admin.scopeType, linkedAuth, false);
      if (actorRank <= targetRank) {
        return res.status(403).json({ error: 'Forbidden: you can only suspend users with a lower role than yours.' });
      }
    }
    if (body.status === 'suspended' && linkedAuth && linkedAuth.id === auth.id) {
      return res.status(403).json({ error: 'You cannot suspend your own account.' });
    }
    if (body.name?.trim()) admin.name = body.name.trim();
    if (body.title?.trim()) admin.title = body.title.trim();
    if (body.phone !== undefined) admin.phone = body.phone.trim() || undefined;
    if (body.status === 'active' || body.status === 'suspended') {
      if (body.status === 'active' && admin.status === 'suspended' && admin.scopeType === 'business') {
        const alreadyActiveMember = store.users.some(
          (u) =>
            u.tenantId === admin.scopeId &&
            u.status === 'active' &&
            u.email.toLowerCase() === admin.email.toLowerCase()
        );
        if (!alreadyActiveMember) {
          const seatCheck = canConsumeResource(store, admin.scopeId, 'teamMembers');
          if (!seatCheck.allowed) {
            return res.status(seatCheck.statusCode).json({
              error: seatCheck.message,
              code: seatCheck.code,
              resource: seatCheck.resource,
              used: seatCheck.used,
              limit: seatCheck.limit,
              planId: seatCheck.planId,
            });
          }
        }
      }
      admin.status = body.status;
      syncLinkedAuthUsersStatus(
        (u) =>
          u.email.toLowerCase() === admin.email.toLowerCase() &&
          !authService.isRootOwnerUserId(u.id) &&
          (admin.scopeType === 'owner' || (u.platformScope === 'tenant' && u.allowedTenantIds.length <= 1)),
        body.status === 'suspended' ? 'disabled' : 'active'
      );
    }
    storeSaver();
    if (!deps.getStore && isUsingPostgres()) {
      await flushStore();
    }
    res.json({ admin });
  });

  app.delete('/api/v1/admins/:id', requireAuth, requirePermission('users:manage'), async (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const { accountAdmins } = ensureHierarchyData();
    const idx = accountAdmins.findIndex((a) => a.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Admin not found.' });
    const target = accountAdmins[idx];
    if (!canManageAdminTarget(auth, target.scopeType, target.scopeId)) {
      return res.status(403).json({ error: 'Forbidden: cannot remove user outside your authorized scope.' });
    }

    const targetEmailLower = target.email.toLowerCase();
    const linkedAuth = (store.authUsers || []).find((u) => u.email.toLowerCase() === targetEmailLower);
    const ownerCompanyId = getOwnerCompanyTenantId(store);
    const isTargetRootOwner = Boolean(linkedAuth && authService.isRootOwnerUserId(linkedAuth.id));
    const isRemovingRootOwnerAssignment =
      isTargetRootOwner && target.scopeType === 'business' && target.scopeId !== ownerCompanyId;

    if (isTargetRootOwner && !isRemovingRootOwnerAssignment) {
      return res.status(403).json({ error: 'Root Owner account cannot be removed.' });
    }
    if (
      !isRemovingRootOwnerAssignment &&
      ((linkedAuth && linkedAuth.id === auth.id) || targetEmailLower === auth.email.toLowerCase())
    ) {
      return res.status(403).json({ error: 'You cannot remove your own account.' });
    }

    if (isRemovingRootOwnerAssignment) {
      if (auth.hierarchyRole !== 'root_owner') {
        return res.status(403).json({ error: 'Only the Root Owner can remove Root Owner business assignments.' });
      }
    } else {
      const isOwnerTierActor =
        auth.platformScope === 'platform' &&
        (auth.hierarchyRole === 'root_owner' || auth.hierarchyRole === 'owner_admin');
      if (!isOwnerTierActor) {
        const actorRank = getHierarchyRank(auth.hierarchyRole);
        const targetRank = getAccountAdminEffectiveRank(target.scopeType, linkedAuth, false);
        if (actorRank <= targetRank) {
          return res.status(403).json({
            error: 'Forbidden: you can only remove users with a lower role than yours.',
          });
        }
      }
    }

    accountAdmins.splice(idx, 1);
    store.accountAdmins = accountAdmins;

    if (target.scopeType === 'business') {
      store.users = store.users.filter(
        (u) => !(u.tenantId === target.scopeId && u.email.toLowerCase() === targetEmailLower)
      );
    }

    if (linkedAuth && !isTargetRootOwner) {
      if (target.scopeType === 'business' && linkedAuth.platformScope === 'platform') {
        // Removing a platform Owner Admin from a specific business only revokes that business's active sessions
        if (store.authSessions) {
          for (const s of store.authSessions) {
            if (s.userId === linkedAuth.id && s.activeTenantId === target.scopeId && !s.revokedAt) {
              s.revokedAt = new Date().toISOString();
            }
          }
        }
      } else if (target.scopeType === 'business' && linkedAuth.platformScope === 'tenant') {
        const remainingTenants = linkedAuth.allowedTenantIds.filter((id) => id !== target.scopeId);
        if (remainingTenants.length > 0) {
          linkedAuth.allowedTenantIds = remainingTenants;
          if (linkedAuth.tenantId === target.scopeId) {
            linkedAuth.tenantId = remainingTenants[0];
          }
          linkedAuth.updatedAt = new Date().toISOString();
          if (store.authSessions) {
            for (const s of store.authSessions) {
              if (s.userId === linkedAuth.id && s.activeTenantId === target.scopeId && !s.revokedAt) {
                s.revokedAt = new Date().toISOString();
              }
            }
          }
        } else {
          authService.revokeUserSessions(linkedAuth.id);
          if (store.authSessions) {
            store.authSessions = store.authSessions.filter((s) => s.userId !== linkedAuth.id);
          }
          if (store.authUsers) {
            store.authUsers = store.authUsers.filter((u) => u.id !== linkedAuth.id);
          }
        }
      } else {
        authService.revokeUserSessions(linkedAuth.id);
        if (store.authSessions) {
          store.authSessions = store.authSessions.filter((s) => s.userId !== linkedAuth.id);
        }
        if (store.authUsers) {
          store.authUsers = store.authUsers.filter((u) => u.id !== linkedAuth.id);
        }
      }
    }

    auditLogger(
      target.scopeType === 'business' ? target.scopeId : auth.tenantId,
      auth.name,
      `Removed ${target.scopeType} user ${target.name} (${target.email})`,
      'admin',
      target.id
    );
    storeSaver();
    await flushStore();
    res.json({ ok: true, removedId: target.id });
  });

  // ==================== BOOTSTRAP WORKSPACE & ANALYTICS ====================

  app.get('/api/v1/workspace', requireAuth, requirePermission('analytics:view'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const { ownerProfile, accountAdmins } = ensureHierarchyData();
    const tenant = store.tenants.find((t) => t.id === tenantId)!;
    const session = sanitizeSessionForAuth(auth, tenantId, ensureSingleTenantSession(tenantId));
    const canSeeAI = hasPermission(auth, 'ai:read') || hasPermission(auth, 'ai:use');
    const canSeeWorkflows = hasPermission(auth, 'workflows:read');
    const canSeeUsers = hasPermission(auth, 'users:read');
    const canSeePrivate = hasPermission(auth, 'conversations:private_read');
    const canSeeGroups = hasPermission(auth, 'conversations:group_read');
    const canSeeHierarchy = hasPermission(auth, 'platform:hierarchy');

    const visibleTenants = store.tenants
      .filter((t) => authService.canAccessTenant(auth, t.id))
      .map((t) => serializeTenantForStore(store, t, auth));

    res.json({
      tenant: serializeTenantForStore(store, tenant, auth),
      tenants: visibleTenants,
      ownerProfile:
        canSeeHierarchy && auth.platformScope === 'platform' ? toPublicOwnerProfile(ownerProfile) : undefined,
      accountAdmins: canSeeUsers
        ? accountAdmins.filter((a) => canManageAdminTarget(auth, a.scopeType, a.scopeId))
        : [],
      assignableUsers:
        auth.platformScope === 'platform' && canSeeUsers ? buildAssignablePlatformUsers(store, auth) : [],
      users: store.users.filter((u) => u.tenantId === tenantId),
      session,
      tags: store.tags.filter((t) => t.tenantId === tenantId),
      customFields: store.customFields.filter((f) => f.tenantId === tenantId),
      contacts: hasPermission(auth, 'contacts:read')
        ? store.contacts.filter((c) => c.tenantId === tenantId)
        : [],
      conversations: store.conversations
        .filter(
          (c) =>
            c.tenantId === tenantId &&
            ((c.type === 'private' && canSeePrivate) || (c.type === 'group' && canSeeGroups))
        )
        .sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime()),
      pipelines: hasPermission(auth, 'opportunities:read')
        ? store.pipelines.filter((p) => p.tenantId === tenantId)
        : [],
      opportunities: hasPermission(auth, 'opportunities:read')
        ? store.opportunities.filter((o) => o.tenantId === tenantId)
        : [],
      tasks: store.tasks.filter((t) => t.tenantId === tenantId),
      workflows: canSeeWorkflows
        ? decorateWorkflowsWithFolders(store.workflows.filter((w) => w.tenantId === tenantId))
        : [],
      executions: canSeeWorkflows
        ? store.executions
            .filter((e) => e.tenantId === tenantId)
            .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
        : [],
      aiProviders: hasPermission(auth, 'ai:manage') ? ensureAIProviders(tenantId) : [],
      aiAgents: canSeeAI ? store.aiAgents.filter((a) => a.tenantId === tenantId) : [],
      knowledgeDocs: canSeeAI ? store.knowledgeDocs.filter((d) => d.tenantId === tenantId) : [],
      auditLogs: hasPermission(auth, 'settings:view')
        ? store.auditLogs.filter((a) => a.tenantId === tenantId).slice(0, 40)
        : [],
    });
  });

  app.get('/api/v1/analytics/dashboard', requireAuth, requirePermission('analytics:view'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const contacts = store.contacts.filter((c) => c.tenantId === tenantId);
    const conversations = store.conversations.filter((c) => c.tenantId === tenantId);
    const opportunities = store.opportunities.filter((o) => o.tenantId === tenantId);
    const workflows = store.workflows.filter((w) => w.tenantId === tenantId);
    const aiAgents = store.aiAgents.filter((a) => a.tenantId === tenantId);
    const users = store.users.filter((u) => u.tenantId === tenantId);
    const pipeline = store.pipelines.find((p) => p.tenantId === tenantId);
    const messages = store.messages.filter((m) => m.tenantId === tenantId);
    const session = sanitizeSessionForAuth(auth, tenantId, ensureSingleTenantSession(tenantId))!;

    const openOpps = opportunities.filter((o) => o.status === 'open');
    const wonOpps = opportunities.filter((o) => o.status === 'won');
    const closedCount = wonOpps.length + opportunities.filter((o) => o.status === 'lost').length;
    const totalRuns = workflows.reduce((acc, w) => acc + w.runsTotal, 0);
    const successRuns = workflows.reduce((acc, w) => acc + w.runsSuccess, 0);
    const totalAiRuns = aiAgents.reduce((acc, a) => acc + a.totalRuns, 0);
    const avgResolution = aiAgents.length
      ? Math.round(aiAgents.reduce((acc, a) => acc + a.resolutionRate, 0) / aiAgents.length)
      : 0;

    const intentCounts = new Map<string, number>();
    for (const conv of conversations) {
      const intent = conv.lastIntent || 'General';
      intentCounts.set(intent, (intentCounts.get(intent) || 0) + 1);
    }
    for (const m of messages) {
      if (m.detectedIntent) {
        intentCounts.set(m.detectedIntent, (intentCounts.get(m.detectedIntent) || 0) + 1);
      }
    }

    const stageSeries = (pipeline?.stages || []).map((st) => {
      const inStage = opportunities.filter((o) => o.stageId === st.id);
      return {
        stage: st.name,
        count: inStage.length,
        value: inStage.reduce((s, o) => s + o.value, 0),
      };
    });

    const base = Math.max(12, session?.messagesToday || 24);
    const volumeSeries = [
      { day: 'Mon', private: Math.round(base * 0.62), group: Math.round(base * 0.25), aiHandled: Math.round(base * 0.41) },
      { day: 'Tue', private: Math.round(base * 0.74), group: Math.round(base * 0.31), aiHandled: Math.round(base * 0.5) },
      { day: 'Wed', private: Math.round(base * 0.68), group: Math.round(base * 0.29), aiHandled: Math.round(base * 0.48) },
      { day: 'Thu', private: Math.round(base * 0.88), group: Math.round(base * 0.38), aiHandled: Math.round(base * 0.61) },
      { day: 'Fri', private: Math.round(base * 0.54), group: Math.round(base * 0.22), aiHandled: Math.round(base * 0.39) },
      { day: 'Sat', private: Math.round(base * 0.46), group: Math.round(base * 0.19), aiHandled: Math.round(base * 0.33) },
      { day: 'Sun', private: Math.round(base * 0.81), group: Math.round(base * 0.35), aiHandled: Math.round(base * 0.57) },
    ];

    const summary: DashboardSummary = {
      totalContacts: contacts.length,
      newLeads: contacts.filter((c) => c.tags.includes('New Lead')).length,
      activeConversations: conversations.filter((c) => c.status !== 'resolved').length,
      unassignedConversations: conversations.filter((c) => !c.assignedUserId && c.status !== 'resolved').length,
      openOpportunities: openOpps.length,
      openPipelineValue: openOpps.reduce((s, o) => s + o.value, 0),
      wonOpportunities: wonOpps.length,
      wonRevenue: wonOpps.reduce((s, o) => s + o.value, 0),
      conversionRate:
        closedCount > 0 ? Math.round((wonOpps.length / Math.max(opportunities.length, 1)) * 100) : 0,
      activeWorkflows: workflows.filter((w) => w.status === 'active').length,
      workflowSuccessRate: totalRuns > 0 ? Math.round((successRuns / totalRuns) * 100) : 100,
      aiRequests: totalAiRuns,
      aiResolutionRate: avgResolution,
      usage: (() => {
        const subSnap = getTenantEntitlementSnapshot(store, tenantId);
        return {
          usersCount: subSnap.usage.teamMembers.used,
          usersLimit: subSnap.usage.teamMembers.limit,
          contactsCount: contacts.length,
          contactsLimit: 0,
          messagesThisMonth: messages.length * 142 + (session?.messagesToday || 0) * 6,
          messagesLimit: 0,
          aiRequestsThisMonth: totalAiRuns,
          aiRequestsLimit: 0,
          aiTokensUsed: totalAiRuns * 612,
          activeWorkflows: subSnap.usage.activeWorkflows.used,
          workflowsLimit: subSnap.usage.activeWorkflows.limit,
          storageMb: 342,
        };
      })(),
      session,
      teamActivity: users.map((u) => ({
        id: u.id,
        name: u.name,
        role: u.role,
        avatarUrl: u.avatarUrl,
        activeConversations: conversations.filter((c) => c.assignedUserId === u.id && c.status !== 'resolved').length,
        avgResponseMinutes: u.avgResponseMinutes,
        resolvedCount: conversations.filter((c) => c.assignedUserId === u.id && c.status === 'resolved').length,
      })),
      volumeSeries,
      stageSeries,
      intentBreakdown: Array.from(intentCounts.entries())
        .map(([intent, count]) => ({ intent, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 6),
    };

    res.json(summary);
  });

  // ==================== WHATSAPP SESSION & QUEUE ENDPOINTS (STRICT RBAC + TENANT SCOPE) ====================

  app.get('/api/v1/whatsapp/status', requireAuth, requirePermission('whatsapp:view_status'), (req, res) => {
    const auth = req.auth!;
    const raw = ensureSingleTenantSession(auth.tenantId);
    const session = sanitizeSessionForAuth(auth, auth.tenantId, raw);
    res.json({ session, liveConnected: wa.isLiveSocketConnected(auth.tenantId) });
  });

  app.get('/api/v1/whatsapp/outgoing-queue', requireAuth, requirePermission('whatsapp:manage_session'), (req, res) => {
    const auth = req.auth!;
    const entries = outgoingDispatcher.getTenantQueueSnapshot(auth.tenantId).map((e) => ({
      id: e.id,
      conversationId: e.conversationId,
      messageId: e.messageId,
      idempotencyKey: e.idempotencyKey,
      origin: e.origin,
      senderType: e.senderType,
      status: e.status,
      attempts: e.attempts,
      maxAttempts: e.maxAttempts,
      uncertainOutcome: e.uncertainOutcome,
      failureCategory: e.failureCategory,
      externalMessageId: e.externalMessageId,
      lastError: e.lastError,
      cancelReason: e.cancelReason,
      queuedAt: e.queuedAt,
      processingStartedAt: e.processingStartedAt,
      sentAt: e.sentAt,
      deliveredAt: e.deliveredAt,
      readAt: e.readAt,
      failedAt: e.failedAt,
      cancelledAt: e.cancelledAt,
      events: e.events,
    }));
    res.json({ queue: entries });
  });

  app.post('/api/v1/whatsapp/connect', requireAuth, requirePermission('whatsapp:manage_session'), async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const existing = ensureSingleTenantSession(tenantId);
    if (!existing) return res.status(404).json({ error: 'Session not found.' });
    const { forceReplace = false } = (req.body || {}) as { forceReplace?: boolean };

    if (forceReplace && !hasPermission(auth, 'whatsapp:reset_session')) {
      return res.status(403).json({ error: 'Forbidden: explicit WhatsApp session replacement requires reset permission.' });
    }

    if (wa.isSessionInitializing(tenantId)) {
      return res.status(409).json({
        error: 'A WhatsApp connection attempt is already in progress for this business.',
        session: sanitizeSessionForAuth(auth, tenantId, existing),
        initializing: true,
      });
    }

    const authStatus = wa.getAuthStateStatusAsync
      ? await wa.getAuthStateStatusAsync(tenantId)
      : wa.getAuthStateStatus(tenantId);
    if ((existing.status === 'Connected' || authStatus === 'authenticated') && !forceReplace) {
      return res.status(409).json({
        error:
          existing.status === 'Connected'
            ? 'This business already has an active shared WhatsApp session. Disconnect or explicitly replace it to link a different device.'
            : 'Authenticated WhatsApp credentials exist for this business. Use Reconnect to resume without losing credentials, or explicitly replace the session.',
        session: sanitizeSessionForAuth(auth, tenantId, existing),
        alreadyConnected: existing.status === 'Connected',
        requiresExplicitReset: true,
      });
    }

    try {
      const session = await wa.startLiveWhatsAppSession(tenantId, {
        resetAuth: true,
        explicitReset: Boolean(forceReplace),
        rejectIfLocked: true,
        reason: 'connect',
      });
      session.linkedByName = auth.name;
      auditLogger(
        tenantId,
        auth.name,
        forceReplace ? 'Explicitly reset & started shared live WhatsApp QR session' : 'Started shared live WhatsApp QR pairing session',
        'whatsapp_session',
        session.id
      );
      storeSaver();
      res.json({
        session: sanitizeSessionForAuth(auth, tenantId, session),
        liveConnected: wa.isLiveSocketConnected(tenantId),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to start live WhatsApp session.' });
    }
  });

  app.post('/api/v1/whatsapp/pairing-code', requireAuth, requirePermission('whatsapp:manage_session'), async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const existing = ensureSingleTenantSession(tenantId);
    try {
      const existingAuthStatus = wa.getAuthStateStatusAsync
        ? await wa.getAuthStateStatusAsync(tenantId)
        : wa.getAuthStateStatus(tenantId);
      if (existing && (existing.status === 'Connected' || existingAuthStatus === 'authenticated')) {
        return res.status(409).json({
          error: 'An authenticated WhatsApp session already exists for this business. Disconnect or explicitly reset before linking a new phone.',
          session: sanitizeSessionForAuth(auth, tenantId, existing),
          requiresExplicitReset: true,
        });
      }
      const { phoneNumber } = (req.body || {}) as { phoneNumber?: string };
      if (!phoneNumber?.trim()) {
        return res.status(400).json({ error: 'Phone number with country code is required.' });
      }
      const result = await wa.requestLivePairingCode(tenantId, phoneNumber.trim());
      result.session.linkedByName = auth.name;
      auditLogger(
        tenantId,
        auth.name,
        `Requested shared WhatsApp pairing code for ${phoneNumber.trim()}`,
        'whatsapp_session',
        result.session.id
      );
      storeSaver();
      res.json({ code: result.code, session: sanitizeSessionForAuth(auth, tenantId, result.session) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to generate pairing code.';
      const code = /already in progress|already exists/i.test(msg) ? 409 : 400;
      res.status(code).json({ error: msg });
    }
  });

  app.post('/api/v1/whatsapp/confirm-qr', requireAuth, requirePermission('whatsapp:manage_session'), async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const session = ensureSingleTenantSession(tenantId);
    if (!session) return res.status(404).json({ error: 'Session not found.' });
    const { phoneNumber, syncHistory = true } = req.body as {
      phoneNumber?: string;
      syncHistory?: boolean;
    };
    session.status = 'Connected';
    session.linkedByName = auth.name;
    if (phoneNumber?.trim()) session.phoneNumber = phoneNumber.trim();
    else if (session.phoneNumber === 'Not linked yet') session.phoneNumber = '+20 100 555 0199';
    session.qrPayload = undefined;
    session.connectedAt = new Date().toISOString();
    session.lastSeenAt = new Date().toISOString();
    auditLogger(tenantId, auth.name, `Connected shared WhatsApp session (${session.phoneNumber})`, 'whatsapp_session', session.id);

    try {
      let historySync: WhatsAppHistorySyncSummary | undefined;
      if (syncHistory !== false) {
        historySync = await ingestWhatsAppHistoryChats(
          tenantId,
          session,
          buildSessionHistorySnapshot(tenantId, session.phoneNumber),
          'pair_auto'
        );
      }

      storeSaver();
      res.json({ session: sanitizeSessionForAuth(auth, tenantId, session), historySync });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to confirm WhatsApp session.' });
    }
  });

  app.post('/api/v1/whatsapp/sync-history', requireAuth, requirePermission('whatsapp:sync_history'), async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const session = ensureSingleTenantSession(tenantId);
    if (!session) return res.status(404).json({ error: 'Session not found.' });
    if (session.status !== 'Connected') {
      return res.status(400).json({ error: 'Connect WhatsApp session first before syncing chat history.' });
    }
    try {
      const historySync = await ingestWhatsAppHistoryChats(
        tenantId,
        session,
        buildSessionHistorySnapshot(tenantId, session.phoneNumber),
        'manual_sync'
      );
      session.lastSeenAt = new Date().toISOString();
      storeSaver();
      res.json({ session: sanitizeSessionForAuth(auth, tenantId, session), historySync });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to sync WhatsApp history.' });
    }
  });

  app.post('/api/v1/whatsapp/import-history', requireAuth, requirePermission('whatsapp:sync_history'), async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const session = ensureSingleTenantSession(tenantId);
    if (!session) return res.status(404).json({ error: 'Session not found.' });

    const body = req.body as {
      mode?: 'txt' | 'json';
      chatType?: 'private' | 'group';
      subject?: string;
      phone?: string;
      rawText?: string;
      chats?: IncomingHistoryChat[];
    };

    let parsedChats: IncomingHistoryChat[] = [];

    if (body.mode === 'json' || Array.isArray(body.chats)) {
      if (!Array.isArray(body.chats) || body.chats.length === 0) {
        return res.status(400).json({ error: 'Provide a non-empty chats JSON array to import.' });
      }
      parsedChats = body.chats;
    } else {
      const rawText = (body.rawText || '').trim();
      if (!rawText) {
        return res.status(400).json({ error: 'Paste or upload WhatsApp chat export text first.' });
      }
      const messages = parseWhatsAppExportTxt(rawText);
      if (messages.length === 0) {
        return res.status(400).json({
          error:
            'Could not detect WhatsApp messages in this text. Expected format like "[24/12/2026, 10:15] Name: Message" or "24/12/2026, 10:15 - Name: Message".',
        });
      }
      const isGroup = body.chatType === 'group';
      const subject =
        body.subject?.trim() ||
        (isGroup ? 'Imported WhatsApp Group' : messages.find((m) => m.senderType === 'contact')?.senderName || 'Imported Chat');
      const digits = normalizeDigits(body.phone || '');
      const slug = subject.toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]+/gi, '_').slice(0, 32) || 'chat';
      parsedChats = [
        {
          externalChatId: isGroup
            ? `import_grp_${slug}@g.us`
            : digits
              ? `${digits}@s.whatsapp.net`
              : `import_priv_${slug}@s.whatsapp.net`,
          type: isGroup ? 'group' : 'private',
          subject,
          phone: body.phone?.trim() || (digits ? `+${digits}` : undefined),
          participantCount: isGroup ? Math.max(2, new Set(messages.map((m) => m.senderName)).size) : undefined,
          unreadCount: 0,
          messages,
        },
      ];
    }

    const historySync = await ingestWhatsAppHistoryChats(tenantId, session, parsedChats, 'history_import');
    session.lastSeenAt = new Date().toISOString();
    storeSaver();
    res.json({ session: sanitizeSessionForAuth(auth, tenantId, session), historySync });
  });

  app.post('/api/v1/whatsapp/reconnect', requireAuth, requirePermission('whatsapp:manage_session'), async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const existing = ensureSingleTenantSession(tenantId);
    if (!existing) return res.status(404).json({ error: 'Session not found.' });
    try {
      const session = await wa.startLiveWhatsAppSession(tenantId, {
        resetAuth: false,
        explicitReset: false,
        reason: 'reconnect',
      });
      auditLogger(tenantId, auth.name, 'Reconnected shared live WhatsApp worker session', 'whatsapp_session', session.id);
      storeSaver();
      res.json({
        session: sanitizeSessionForAuth(auth, tenantId, session),
        liveConnected: wa.isLiveSocketConnected(tenantId),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Reconnect failed.';
      const status = /already in progress/i.test(msg) ? 409 : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/v1/whatsapp/disconnect', requireAuth, requirePermission('whatsapp:manage_session'), async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const existing = ensureSingleTenantSession(tenantId);
    if (!existing) return res.status(404).json({ error: 'Session not found.' });
    const { clearAuth = false, confirmReset = false } = (req.body || {}) as {
      clearAuth?: boolean;
      confirmReset?: boolean;
    };
    const shouldClear = Boolean(clearAuth && confirmReset);
    if (clearAuth && !confirmReset) {
      return res.status(400).json({
        error: 'Destructive credential reset requires explicit confirmation (confirmReset: true). Safe disconnect preserves credentials.',
      });
    }
    if (shouldClear && !hasPermission(auth, 'whatsapp:reset_session')) {
      return res.status(403).json({
        error: 'Forbidden: clearing WhatsApp credentials requires whatsapp:reset_session permission.',
      });
    }
    try {
      const session = await wa.disconnectLiveWhatsApp(tenantId, shouldClear);
      if (session) {
        auditLogger(
          tenantId,
          auth.name,
          shouldClear
            ? 'Explicitly unlinked & cleared WhatsApp session credentials'
            : 'Safely disconnected WhatsApp socket (credentials preserved)',
          'whatsapp_session',
          session.id
        );
        storeSaver();
      }
      res.json({
        session: sanitizeSessionForAuth(auth, tenantId, session || null),
        liveConnected: false,
        credentialsPreserved: !shouldClear,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Disconnect failed.' });
    }
  });

  app.get('/api/v1/whatsapp/diagnostics', requireAuth, requirePermission('whatsapp:manage_session'), async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    ensureSingleTenantSession(tenantId);
    const queueStats = outgoingDispatcher.getTenantQueueStats(tenantId);
    const lastGlobalDbError = getPersistenceDiagnostics().lastPersistError || null;
    const realtime = getRealtimeStats(tenantId);
    if (!wa.getSessionDiagnostics) {
      return res.json({
        tenantId,
        liveSocketConnected: wa.isLiveSocketConnected(tenantId),
        queue: queueStats,
        realtime,
        lastDatabasePersistenceError: lastGlobalDbError,
      });
    }
    const diagnostics = await wa.getSessionDiagnostics(tenantId, queueStats, lastGlobalDbError);
    res.json({ diagnostics: { ...diagnostics, realtime } });
  });

  app.post('/api/v1/whatsapp/safe-recovery', requireAuth, requirePermission('whatsapp:manage_session'), async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const existing = ensureSingleTenantSession(tenantId);
    if (!existing) return res.status(404).json({ error: 'Session not found.' });
    if (!wa.runSafeRecovery) {
      return res.status(501).json({ error: 'Safe recovery handler unavailable.' });
    }
    try {
      const result = await wa.runSafeRecovery(tenantId);
      auditLogger(
        tenantId,
        auth.name,
        `Ran safe WhatsApp recovery (${result.action}, credentials preserved)`,
        'whatsapp_session',
        existing.id
      );
      storeSaver();
      res.json({
        ...result,
        session: sanitizeSessionForAuth(auth, tenantId, ensureSingleTenantSession(tenantId)),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Safe WhatsApp recovery failed.' });
    }
  });

  // ==================== CONTACTS, TAGS & CUSTOM FIELDS ====================

  app.get('/api/v1/contacts', requireAuth, requirePermission('contacts:read'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    res.json({ contacts: store.contacts.filter((c) => c.tenantId === tenantId) });
  });

  app.post('/api/v1/contacts', requireAuth, requirePermission('contacts:write'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const body = req.body as Partial<Contact>;
    if (!body.name?.trim() || !body.phone?.trim()) {
      return res.status(400).json({ error: 'Name and phone number are required.' });
    }
    const normalizedDigits = normalizeDigits(body.phone);
    const duplicate = store.contacts.find(
      (c) => c.tenantId === tenantId && normalizeDigits(c.phone) === normalizedDigits
    );
    if (duplicate) {
      return res.status(409).json({ error: `A contact with this phone already exists (${duplicate.name}).` });
    }
    const contact: Contact = {
      id: `c_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      tenantId,
      name: body.name.trim(),
      whatsappName: body.whatsappName?.trim() || body.name.trim(),
      phone: body.phone.trim(),
      secondaryPhone: body.secondaryPhone?.trim() || undefined,
      whatsappId: `${normalizedDigits}@s.whatsapp.net`,
      email: body.email?.trim() || undefined,
      company: body.company?.trim() || undefined,
      jobTitle: body.jobTitle?.trim() || undefined,
      city: body.city?.trim() || undefined,
      country: body.country?.trim() || undefined,
      address: body.address?.trim() || undefined,
      website: body.website?.trim() || undefined,
      language: body.language?.trim() || undefined,
      budget: body.budget?.trim() || undefined,
      leadStatus: body.leadStatus || 'new',
      preferredContactTime: body.preferredContactTime?.trim() || undefined,
      birthday: body.birthday?.trim() || undefined,
      notes: body.notes?.trim() || undefined,
      source: body.source || 'Manual Entry',
      assignedUserId: body.assignedUserId || undefined,
      tags: Array.isArray(body.tags) ? body.tags : ['New Lead'],
      customFields: body.customFields || {},
      createdAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
    };
    store.contacts.unshift(contact);
    auditLogger(tenantId, auth.name, `Created contact ${contact.name}`, 'contact', contact.id);
    publishEvent(
      store,
      {
        eventName: 'contact.created',
        tenantId,
        idempotencyKey: `ct_create:${contact.id}`,
        source: 'crm',
        origin: 'employee',
        actor: { id: auth.id, name: auth.name, type: 'employee' },
        payload: {
          contactId: contact.id,
          contactName: contact.name,
          contactPhone: contact.phone,
          contactEmail: contact.email,
          company: contact.company,
          tags: contact.tags,
          source: contact.source,
          assignedUser: contact.assignedUserId,
          customFields: contact.customFields,
        },
      },
      { saveStore: storeSaver }
    );
    storeSaver();
    res.status(201).json({ contact });
  });

  app.patch('/api/v1/contacts/:id', requireAuth, requirePermission('contacts:write'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const contact = store.contacts.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!contact) return res.status(404).json({ error: 'Contact not found.' });
    const body = req.body as Partial<Contact>;
    if (body.name !== undefined && body.name.trim()) {
      contact.name = body.name.trim();
      // Manually edited CRM name is locked so auto-sync never overwrites it
      contact.nameLocked = true;
    }
    if (body.whatsappName !== undefined) contact.whatsappName = body.whatsappName.trim() || undefined;
    if (body.phone !== undefined && body.phone.trim()) {
      contact.phone = body.phone.trim();
      const digits = normalizeDigits(body.phone);
      if (digits) {
        contact.whatsappId = `${digits}@s.whatsapp.net`;
        contact.isLidOnly = false;
      }
    }
    const optionalStringFields: Array<keyof Contact> = [
      'secondaryPhone',
      'email',
      'company',
      'jobTitle',
      'city',
      'country',
      'address',
      'website',
      'language',
      'budget',
      'preferredContactTime',
      'birthday',
      'notes',
      'source',
    ];
    for (const field of optionalStringFields) {
      if (body[field] !== undefined) {
        const val = typeof body[field] === 'string' ? (body[field] as string).trim() : body[field];
        (contact as unknown as Record<string, unknown>)[field] = val || undefined;
      }
    }
    if (body.leadStatus !== undefined) contact.leadStatus = body.leadStatus;
    if (body.assignedUserId !== undefined) {
      const prevAssigned = contact.assignedUserId;
      const nextAssigned = body.assignedUserId || undefined;
      contact.assignedUserId = nextAssigned;
      if (prevAssigned !== nextAssigned) {
        publishEvent(store, {
          eventName: 'contact.assigned',
          tenantId,
          source: 'crm',
          origin: 'employee',
          payload: {
            contactId: contact.id,
            contactName: contact.name,
            previousAssignedUserId: prevAssigned,
            assignedUserId: nextAssigned,
            assignedUser: nextAssigned,
          },
        });
      }
    }
    if (Array.isArray(body.tags)) {
      const previousTags = [...(contact.tags || [])];
      const dedupedNext: string[] = [];
      const seenLower = new Set<string>();
      for (const raw of body.tags) {
        const clean = String(raw || '').trim();
        if (!clean) continue;
        const k = clean.toLowerCase();
        if (seenLower.has(k)) continue;
        seenLower.add(k);
        dedupedNext.push(clean);
      }
      const prevLower = new Set(previousTags.map((tg) => tg.toLowerCase()));
      const nextLower = new Set(dedupedNext.map((tg) => tg.toLowerCase()));
      const addedTags = dedupedNext.filter((tg) => !prevLower.has(tg.toLowerCase()));
      const removedTags = previousTags.filter((tg) => !nextLower.has(tg.toLowerCase()));
      contact.tags = dedupedNext;
      const conv = store.conversations.find((cv) => cv.tenantId === tenantId && cv.contactId === contact.id);
      if (conv) conv.tags = [...dedupedNext];
      if (addedTags.length > 0 || removedTags.length > 0) {
        publishEvent(store, {
          eventName: 'tag.changed',
          tenantId,
          source: 'crm',
          origin: 'employee',
          payload: {
            contactId: contact.id,
            contactName: contact.name,
            contactPhone: contact.phone,
            previousTags,
            tags: contact.tags,
            addedTags,
            removedTags,
          },
        });
      }
      for (const addedTag of addedTags) {
        const payload = {
          contactId: contact.id,
          contactName: contact.name,
          contactPhone: contact.phone,
          previousTags,
          tags: contact.tags,
          tag: addedTag,
          addedTag,
        };
        publishEvent(store, { eventName: 'contact.tag_added', tenantId, source: 'crm', origin: 'employee', payload });
        publishEvent(store, { eventName: 'tag.added', tenantId, source: 'crm', origin: 'employee', payload });
        publishEvent(store, { eventName: 'tag.specific_added', tenantId, source: 'crm', origin: 'employee', payload });
      }
      for (const removedTag of removedTags) {
        const payload = {
          contactId: contact.id,
          contactName: contact.name,
          previousTags,
          tags: contact.tags,
          tag: removedTag,
          removedTag,
          addedTag: removedTag, // preserved for backward compatibility
        };
        publishEvent(store, { eventName: 'contact.tag_removed', tenantId, source: 'crm', origin: 'employee', payload });
        publishEvent(store, { eventName: 'tag.removed', tenantId, source: 'crm', origin: 'employee', payload });
        publishEvent(store, { eventName: 'tag.specific_removed', tenantId, source: 'crm', origin: 'employee', payload });
      }
    }
    if (body.customFields && typeof body.customFields === 'object') {
      const prevCF = { ...(contact.customFields || {}) };
      const incomingCF = body.customFields as Record<string, string | number | boolean>;
      contact.customFields = { ...prevCF, ...incomingCF };
      for (const [fieldKey, nextVal] of Object.entries(incomingCF)) {
        const prevVal = (prevCF as Record<string, unknown>)[fieldKey];
        if (JSON.stringify(prevVal) === JSON.stringify(nextVal)) continue;
        const basePayload = {
          contactId: contact.id,
          contactName: contact.name,
          fieldKey,
          previousValue: prevVal,
          newValue: nextVal,
          customFields: contact.customFields,
        };
        publishEvent(store, { eventName: 'custom_field.changed', tenantId, source: 'crm', origin: 'employee', payload: basePayload });
        const wasEmpty = prevVal === undefined || prevVal === null || String(prevVal).trim() === '';
        const isEmpty = nextVal === undefined || nextVal === null || String(nextVal).trim() === '';
        if (wasEmpty && !isEmpty) {
          publishEvent(store, { eventName: 'custom_field.populated', tenantId, source: 'crm', origin: 'employee', payload: basePayload });
        } else if (!wasEmpty && isEmpty) {
          publishEvent(store, { eventName: 'custom_field.cleared', tenantId, source: 'crm', origin: 'employee', payload: basePayload });
        }
      }
    }
    contact.lastActivityAt = new Date().toISOString();
    publishEvent(
      store,
      {
        eventName: 'contact.updated',
        tenantId,
        idempotencyKey: `ct_upd:${contact.id}:${contact.lastActivityAt}`,
        source: 'crm',
        origin: 'employee',
        payload: {
          contactId: contact.id,
          contactName: contact.name,
          contactPhone: contact.phone,
          contactEmail: contact.email,
          company: contact.company,
          tags: contact.tags,
          leadStatus: contact.leadStatus,
          assignedUser: contact.assignedUserId,
          customFields: contact.customFields,
        },
      },
      { saveStore: storeSaver }
    );
    storeSaver();
    res.json({ contact });
  });

  app.post('/api/v1/contacts/:id/refresh-avatar', requireAuth, requirePermission('contacts:read'), async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const contact = store.contacts.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!contact) return res.status(404).json({ error: 'Contact not found.' });

    if (!wa.fetchContactProfilePictureUrl) {
      return res.json({ contact, updated: false, status: 'unavailable' });
    }

    let picUrl: string | null = null;
    try {
      picUrl = await wa.fetchContactProfilePictureUrl(tenantId, contact.whatsappId);
    } catch {
      picUrl = null;
    }
    if (!store.contactAvatarCache) store.contactAvatarCache = {};
    if (!store.contactAvatarCache[tenantId]) store.contactAvatarCache[tenantId] = {};

    if (!picUrl) {
      store.contactAvatarCache[tenantId][contact.id] = {
        fetchedAt: new Date().toISOString(),
        status: 'none',
      };
      storeSaver();
      return res.json({ contact, updated: false, status: 'none' });
    }

    try {
      const resp = await fetch(picUrl);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const contentType = resp.headers.get('content-type') || 'image/jpeg';
      const arrBuf = await resp.arrayBuffer();
      const buf = Buffer.from(arrBuf);
      const asset = await persistMediaAsset({
        tenantId,
        buffer: buf,
        mimeType: contentType,
        originalFileName: `avatar_${contact.id}.jpg`,
        kind: 'contact_avatar',
        contactId: contact.id,
        validateStrict: true,
      });
      contact.avatarUrl = `/api/v1/media/${asset.id}`;
      contact.whatsappAvatarUpdatedAt = new Date().toISOString();
      store.contactAvatarCache[tenantId][contact.id] = {
        assetId: asset.id,
        url: contact.avatarUrl,
        fetchedAt: contact.whatsappAvatarUpdatedAt,
        status: 'ok',
      };
      storeSaver();
      return res.json({ contact, updated: true, status: 'ok', avatarUrl: contact.avatarUrl });
    } catch {
      store.contactAvatarCache[tenantId][contact.id] = {
        fetchedAt: new Date().toISOString(),
        status: 'error',
      };
      storeSaver();
      return res.json({ contact, updated: false, status: 'error' });
    }
  });

  app.post('/api/v1/contacts/:id/extract-ai', requireAuth, requirePermission('ai:use'), async (req, res) => {
    try {
      const tenantId = req.auth!.tenantId;
      const store = storeGetter();
      const contact = store.contacts.find((c) => c.id === req.params.id && c.tenantId === tenantId);
      if (!contact) return res.status(404).json({ error: 'Contact not found.' });

      const conv = store.conversations.find(
        (cv) => cv.tenantId === tenantId && cv.contactId === contact.id
      );
      const messages = conv
        ? store.messages.filter((m) => m.tenantId === tenantId && m.conversationId === conv.id)
        : [];
      if (messages.length === 0) {
        return res.status(400).json({ error: 'No conversation messages found for this contact yet.' });
      }
      const tenantCustomFields = store.customFields.filter(
        (f) => f.tenantId === tenantId && f.entityType === 'contact' && f.status !== 'archived'
      );

      const extracted = await extractContactFieldsFromConversation({
        messages,
        contact,
        customFields: tenantCustomFields,
      });

      const updatedFields: string[] = [];
      for (const [k, v] of Object.entries(extracted.standardFields)) {
        if (v && String(v).trim()) {
          if (k === 'name' && contact.name) continue;
          (contact as unknown as Record<string, unknown>)[k] = String(v).trim();
          updatedFields.push(k);
        }
      }
      for (const [k, v] of Object.entries(extracted.customFields)) {
        if (v !== undefined && v !== null && String(v).trim()) {
          const cfDef = tenantCustomFields.find((f) => f.key === k);
          contact.customFields[k] =
            cfDef?.fieldType === 'number' ? Number(String(v).replace(/[^\d.-]/g, '')) || v : v;
          updatedFields.push(k);
        }
      }
      contact.lastActivityAt = new Date().toISOString();
      auditLogger(
        tenantId,
        req.auth!.name,
        `AI extracted ${updatedFields.length} fields for ${contact.name}`,
        'contact',
        contact.id
      );
      storeSaver();
      res.json({
        contact,
        updatedFields,
        extractedStandard: extracted.standardFields,
        extractedCustom: extracted.customFields,
      });
    } catch (err) {
      handleAIError(res, err);
    }
  });

  app.delete('/api/v1/contacts/:id', requireAuth, requirePermission('contacts:write'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const idx = store.contacts.findIndex((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (idx === -1) return res.status(404).json({ error: 'Contact not found.' });
    const [removed] = store.contacts.splice(idx, 1);
    auditLogger(tenantId, auth.name, `Deleted contact ${removed.name}`, 'contact', removed.id);
    storeSaver();
    res.json({ deleted: true });
  });

  app.post('/api/v1/whatsapp/incoming', requireAuth, requirePermission('messages:send'), async (req, res) => {
    try {
      const tenantId = req.auth!.tenantId;
      const store = storeGetter();
      const { phone, whatsappName, content, chatType, groupSubject, useAI } = req.body as {
        phone?: string;
        whatsappName?: string;
        content?: string;
        chatType?: 'private' | 'group';
        groupSubject?: string;
        useAI?: boolean;
      };
      if (!phone?.trim() || !content?.trim()) {
        return res.status(400).json({ error: 'Phone number and message content are required.' });
      }

      const type: 'private' | 'group' = chatType === 'group' ? 'group' : 'private';
      if (type === 'group' && !hasPermission(req.auth, 'conversations:group_read')) {
        return res.status(403).json({ error: 'Forbidden: missing group conversation access.' });
      }
      if (type === 'private' && !hasPermission(req.auth, 'conversations:private_read')) {
        return res.status(403).json({ error: 'Forbidden: missing private conversation access.' });
      }

      const { contact, autoCreated, updatedFields } = ensureContactForIncomingMessage(tenantId, {
        phone: phone.trim(),
        whatsappName: whatsappName?.trim() || phone.trim(),
        messageText: content.trim(),
        source: type === 'group' ? 'Group Inbox' : 'Private WhatsApp',
      });

      let conv =
        type === 'group'
          ? store.conversations.find(
              (cv) => cv.tenantId === tenantId && cv.type === 'group' && cv.subject === (groupSubject?.trim() || 'WhatsApp Group')
            )
          : store.conversations.find(
              (cv) => cv.tenantId === tenantId && cv.type === 'private' && cv.contactId === contact.id
            );

      if (!conv) {
        conv = {
          id: `cv_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          tenantId,
          externalChatId: type === 'group' ? `grp_${Date.now()}@g.us` : contact.whatsappId,
          type,
          contactId: type === 'private' ? contact.id : undefined,
          subject: type === 'group' ? groupSubject?.trim() || 'WhatsApp Group' : contact.name,
          participantCount: type === 'group' ? 4 : undefined,
          status: 'open',
          tags: [...contact.tags],
          unreadCount: 0,
          aiEnabled: true,
          aiPausedByHuman: false,
          lastMessagePreview: '',
          lastMessageAt: new Date().toISOString(),
        };
        store.conversations.unshift(conv);
      }

      const msg: Message = {
        id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        tenantId,
        conversationId: conv.id,
        externalMessageId: `wa_${Date.now()}`,
        senderId: contact.id,
        senderName: contact.whatsappName || contact.name,
        senderType: 'contact',
        messageType: 'text',
        content: content.trim(),
        status: 'delivered',
        createdAt: new Date().toISOString(),
      };
      store.messages.push(msg);
      conv.lastMessagePreview = type === 'group' ? `${msg.senderName.split(' ')[0]}: ${msg.content}` : msg.content;
      conv.lastMessageAt = msg.createdAt;
      conv.unreadCount += 1;
      outgoingDispatcher.handleInboundMessage({
        tenantId,
        conversationId: conv.id,
        inboundMessageId: msg.id,
        createdAt: msg.createdAt,
      });

      const session = store.sessions.find((s) => s.tenantId === tenantId);
      if (session) session.messagesToday += 1;

      if (useAI && process.env.GEMINI_API_KEY) {
        try {
          const tenantCustomFields = store.customFields.filter(
            (f) => f.tenantId === tenantId && f.entityType === 'contact' && f.status !== 'archived'
          );
          const convMessages = store.messages.filter((m) => m.tenantId === tenantId && m.conversationId === conv!.id);
          const aiExtracted = await extractContactFieldsFromConversation({
            messages: convMessages,
            contact,
            customFields: tenantCustomFields,
          });
          for (const [k, v] of Object.entries(aiExtracted.standardFields)) {
            if (v && (k !== 'name' || !contact.name)) {
              (contact as unknown as Record<string, unknown>)[k] = v;
              if (!updatedFields.includes(k)) updatedFields.push(k);
            }
          }
          for (const [k, v] of Object.entries(aiExtracted.customFields)) {
            if (v) {
              const cfDef = tenantCustomFields.find((f) => f.key === k);
              contact.customFields[k] =
                cfDef?.fieldType === 'number' ? Number(String(v).replace(/[^\d.-]/g, '')) || v : v;
              if (!updatedFields.includes(k)) updatedFields.push(k);
            }
          }
        } catch (aiErr) {
          console.warn('[Incoming AI extraction skipped]', aiErr instanceof Error ? aiErr.message : aiErr);
        }
      }

      storeSaver();
      res.status(201).json({ contact, conversation: conv, message: msg, autoCreated, updatedFields });
    } catch (err) {
      handleAIError(res, err);
    }
  });

  app.post('/api/v1/tags', requireAuth, requirePermission('contacts:write'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const { name, color } = req.body as Partial<Tag>;
    const cleanName = String(name || '').trim();
    if (!cleanName) return res.status(400).json({ error: 'Tag name is required.' });
    const existing = store.tags.find((t) => t.tenantId === tenantId && t.name.toLowerCase() === cleanName.toLowerCase());
    if (existing) return res.status(200).json({ tag: existing, deduplicated: true });
    const tag: Tag = {
      id: `tag_${Date.now()}`,
      tenantId,
      name: cleanName,
      color: color || '#0f766e',
    };
    store.tags.push(tag);
    storeSaver();
    publishEvent(store, {
      eventName: 'tag.created',
      tenantId,
      source: 'crm',
      origin: 'employee',
      payload: { tagId: tag.id, tagName: tag.name, color: tag.color },
    });
    res.status(201).json({ tag });
  });

  app.delete('/api/v1/tags/:id', requireAuth, requirePermission('contacts:write'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const idx = store.tags.findIndex((t) => t.id === req.params.id && t.tenantId === tenantId);
    if (idx === -1) return res.status(404).json({ error: 'Tag not found.' });
    const [removed] = store.tags.splice(idx, 1);
    storeSaver();
    publishEvent(store, {
      eventName: 'tag.deleted',
      tenantId,
      source: 'crm',
      origin: 'employee',
      payload: { tagId: removed.id, tagName: removed.name },
    });
    res.json({ deleted: true });
  });

  // Unified bulk tag mutation (deduped, tenant-isolated, emits events only on real change)
  app.post('/api/v1/contacts/bulk-tags', requireAuth, requirePermission('contacts:write'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const { contactIds, mode, tags: inputTags } = req.body as {
      contactIds?: string[];
      mode?: 'add' | 'remove' | 'replace' | 'clear';
      tags?: string[];
    };
    if (!Array.isArray(contactIds) || contactIds.length === 0) {
      return res.status(400).json({ error: 'contactIds array is required.' });
    }
    const cleanMode = mode || 'add';
    const dedupe = (list: string[]) => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const raw of list) {
        const clean = String(raw || '').trim();
        if (!clean) continue;
        const k = clean.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(clean);
      }
      return out;
    };
    const requested = dedupe(Array.isArray(inputTags) ? inputTags : []);
    const requestedLower = new Set(requested.map((t) => t.toLowerCase()));
    let updatedCount = 0;
    const nowIso = new Date().toISOString();

    for (const cid of contactIds) {
      const contact = store.contacts.find((c) => c.id === cid && c.tenantId === tenantId);
      if (!contact) continue;
      const prev = dedupe(contact.tags || []);
      let next = prev;
      if (cleanMode === 'add') next = dedupe([...prev, ...requested]);
      else if (cleanMode === 'remove') next = prev.filter((t) => !requestedLower.has(t.toLowerCase()));
      else if (cleanMode === 'replace') next = requested;
      else if (cleanMode === 'clear') next = [];

      const prevLower = new Set(prev.map((t) => t.toLowerCase()));
      const nextLower = new Set(next.map((t) => t.toLowerCase()));
      const added = next.filter((t) => !prevLower.has(t.toLowerCase()));
      const removed = prev.filter((t) => !nextLower.has(t.toLowerCase()));
      if (added.length === 0 && removed.length === 0) continue;

      contact.tags = next;
      contact.lastActivityAt = nowIso;
      updatedCount += 1;

      const base = {
        contactId: contact.id,
        contactName: contact.name,
        previousTags: prev,
        tags: next,
        addedTags: added,
        removedTags: removed,
      };
      publishEvent(store, { eventName: 'tag.changed', tenantId, source: 'crm', origin: 'employee', payload: base });
      for (const tag of added) {
        publishEvent(store, { eventName: 'contact.tag_added', tenantId, source: 'crm', origin: 'employee', payload: { ...base, tag, addedTag: tag } });
        publishEvent(store, { eventName: 'tag.added', tenantId, source: 'crm', origin: 'employee', payload: { ...base, tag, addedTag: tag } });
        publishEvent(store, { eventName: 'tag.specific_added', tenantId, source: 'crm', origin: 'employee', payload: { ...base, tag, addedTag: tag } });
      }
      for (const tag of removed) {
        publishEvent(store, { eventName: 'contact.tag_removed', tenantId, source: 'crm', origin: 'employee', payload: { ...base, tag, removedTag: tag } });
        publishEvent(store, { eventName: 'tag.removed', tenantId, source: 'crm', origin: 'employee', payload: { ...base, tag, removedTag: tag } });
        publishEvent(store, { eventName: 'tag.specific_removed', tenantId, source: 'crm', origin: 'employee', payload: { ...base, tag, removedTag: tag } });
      }
    }
    if (updatedCount > 0) {
      auditLogger(tenantId, auth.name, `Bulk tag ${cleanMode} on ${updatedCount} contact(s)`, 'contact', 'bulk');
      storeSaver();
    }
    res.json({ ok: true, updatedCount, mode: cleanMode });
  });

  app.post('/api/v1/custom-fields', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const { name, fieldType, entityType, options, description, group, required, order } = req.body as Partial<CustomField>;
    if (!name?.trim()) return res.status(400).json({ error: 'Field name is required.' });
    const cleanType = (fieldType || 'text') as CustomField['fieldType'];
    if (!SUPPORTED_CUSTOM_FIELD_TYPES.includes(cleanType)) {
      return res.status(400).json({ error: `Unsupported custom field type: ${cleanType}` });
    }
    const baseKey = name
      .toLowerCase()
      .replace(/[^a-z0-9\u0600-\u06FF]+/g, '_')
      .replace(/^_|_$/g, '') || `field_${Date.now()}`;
    let key = baseKey;
    let suffix = 2;
    while (store.customFields.some((f) => f.tenantId === tenantId && f.entityType === (entityType || 'contact') && f.key === key)) {
      key = `${baseKey}_${suffix++}`;
    }
    const nowIso = new Date().toISOString();
    const tenantCount = store.customFields.filter((f) => f.tenantId === tenantId).length;
    const field: CustomField = {
      id: `cf_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      tenantId,
      entityType: entityType || 'contact',
      name: name.trim(),
      key,
      fieldType: cleanType,
      description: description?.trim() || undefined,
      group: group?.trim() || undefined,
      order: typeof order === 'number' ? order : tenantCount,
      status: 'active',
      required: Boolean(required),
      options: Array.isArray(options) ? options.map((o) => String(o).trim()).filter(Boolean) : undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.customFields.push(field);
    auditLogger(tenantId, auth.name, `Created custom field "${field.name}" (${field.key})`, 'custom_field', field.id);
    storeSaver();
    res.status(201).json({ field });
  });

  app.get('/api/v1/custom-fields/:id/dependencies', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const field = store.customFields.find((f) => f.id === req.params.id && f.tenantId === tenantId);
    if (!field) return res.status(404).json({ error: 'Custom field not found.' });
    res.json({ dependencies: analyzeCustomFieldDependencies(store, tenantId, field) });
  });

  app.post('/api/v1/custom-fields/:id/type-conversion-preview', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const field = store.customFields.find((f) => f.id === req.params.id && f.tenantId === tenantId);
    if (!field) return res.status(404).json({ error: 'Custom field not found.' });
    const { targetType, options } = req.body as { targetType?: CustomField['fieldType']; options?: string[] };
    if (!targetType || !SUPPORTED_CUSTOM_FIELD_TYPES.includes(targetType)) {
      return res.status(400).json({ error: 'Valid targetType is required.' });
    }
    res.json({ preview: previewCustomFieldTypeConversion(store, tenantId, field, targetType, options) });
  });

  app.patch('/api/v1/custom-fields/:id', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const field = store.customFields.find((f) => f.id === req.params.id && f.tenantId === tenantId);
    if (!field) return res.status(404).json({ error: 'Custom field not found.' });
    const body = req.body as Partial<CustomField> & { confirmTypeConversion?: boolean };

    if (body.fieldType && body.fieldType !== field.fieldType) {
      if (!SUPPORTED_CUSTOM_FIELD_TYPES.includes(body.fieldType)) {
        return res.status(400).json({ error: `Unsupported field type: ${body.fieldType}` });
      }
      if (isProtectedCustomField(field)) {
        return res.status(403).json({ error: 'Cannot change the type of a protected system field.' });
      }
      const nextOptions = Array.isArray(body.options) ? body.options.map((o) => String(o).trim()).filter(Boolean) : field.options;
      const preview = previewCustomFieldTypeConversion(store, tenantId, field, body.fieldType, nextOptions);
      if (preview.unconvertibleCount > 0 && !body.confirmTypeConversion) {
        return res.status(409).json({
          error: `${preview.unconvertibleCount} existing value(s) cannot be converted cleanly. Review the preview and confirm to proceed.`,
          requiresConfirmation: true,
          preview,
        });
      }
      // Convert existing values safely (keep unconvertible values untouched rather than silently wiping)
      for (const contact of store.contacts) {
        if (contact.tenantId !== tenantId || !contact.customFields) continue;
        const raw = contact.customFields[field.key];
        if (raw === undefined || raw === null || raw === '') continue;
        const conv = convertCustomFieldValue(raw, body.fieldType, nextOptions);
        if (conv.ok && conv.value !== null) {
          contact.customFields[field.key] = conv.value;
        }
      }
      field.fieldType = body.fieldType;
    }

    if (typeof body.name === 'string' && body.name.trim()) field.name = body.name.trim();
    if (body.description !== undefined) field.description = body.description?.trim() || undefined;
    if (body.group !== undefined) field.group = body.group?.trim() || undefined;
    if (typeof body.order === 'number' && Number.isFinite(body.order)) field.order = body.order;
    if (typeof body.required === 'boolean') field.required = body.required;
    if (Array.isArray(body.options)) {
      field.options = body.options.map((o) => String(o).trim()).filter(Boolean);
    }
    field.updatedAt = new Date().toISOString();
    auditLogger(tenantId, auth.name, `Updated custom field "${field.name}" (${field.key})`, 'custom_field', field.id);
    storeSaver();
    res.json({ field });
  });

  app.post('/api/v1/custom-fields/:id/duplicate', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const src = store.customFields.find((f) => f.id === req.params.id && f.tenantId === tenantId);
    if (!src) return res.status(404).json({ error: 'Custom field not found.' });
    let copyKey = `${src.key}_copy`;
    let suffix = 2;
    while (store.customFields.some((f) => f.tenantId === tenantId && f.entityType === src.entityType && f.key === copyKey)) {
      copyKey = `${src.key}_copy_${suffix++}`;
    }
    const nowIso = new Date().toISOString();
    const copy: CustomField = {
      ...src,
      id: `cf_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      name: `${src.name} (Copy)`,
      key: copyKey,
      isSystem: false,
      status: 'active',
      archivedAt: undefined,
      order: store.customFields.filter((f) => f.tenantId === tenantId).length,
      options: src.options ? [...src.options] : undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.customFields.push(copy);
    auditLogger(tenantId, auth.name, `Duplicated custom field "${src.name}" -> "${copy.name}"`, 'custom_field', copy.id);
    storeSaver();
    res.status(201).json({ field: copy });
  });

  app.post('/api/v1/custom-fields/:id/archive', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const field = store.customFields.find((f) => f.id === req.params.id && f.tenantId === tenantId);
    if (!field) return res.status(404).json({ error: 'Custom field not found.' });
    if (isProtectedCustomField(field)) {
      return res.status(403).json({ error: 'Protected system fields cannot be archived.' });
    }
    const nowIso = new Date().toISOString();
    field.status = 'archived';
    field.archivedAt = nowIso;
    field.updatedAt = nowIso;
    auditLogger(tenantId, auth.name, `Archived custom field "${field.name}" (${field.key})`, 'custom_field', field.id);
    storeSaver();
    res.json({ field });
  });

  app.post('/api/v1/custom-fields/:id/restore', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const field = store.customFields.find((f) => f.id === req.params.id && f.tenantId === tenantId);
    if (!field) return res.status(404).json({ error: 'Custom field not found.' });
    field.status = 'active';
    field.archivedAt = undefined;
    field.updatedAt = new Date().toISOString();
    auditLogger(tenantId, auth.name, `Restored custom field "${field.name}" (${field.key})`, 'custom_field', field.id);
    storeSaver();
    res.json({ field });
  });

  app.post('/api/v1/custom-fields/reorder', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const { orderedIds } = req.body as { orderedIds?: string[] };
    if (!Array.isArray(orderedIds)) return res.status(400).json({ error: 'orderedIds array is required.' });
    orderedIds.forEach((id, idx) => {
      const f = store.customFields.find((x) => x.id === id && x.tenantId === tenantId);
      if (f) f.order = idx;
    });
    store.customFields.sort((a, b) => {
      if (a.tenantId !== tenantId && b.tenantId !== tenantId) return 0;
      if (a.tenantId !== tenantId) return 1;
      if (b.tenantId !== tenantId) return -1;
      return (a.order ?? 9999) - (b.order ?? 9999);
    });
    storeSaver();
    res.json({ fields: store.customFields.filter((f) => f.tenantId === tenantId) });
  });

  app.post('/api/v1/custom-fields/bulk', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const { ids, action, clearValues } = req.body as {
      ids?: string[];
      action?: 'archive' | 'restore' | 'delete';
      clearValues?: boolean;
    };
    if (!Array.isArray(ids) || ids.length === 0 || !action) {
      return res.status(400).json({ error: 'ids and action (archive|restore|delete) are required.' });
    }
    const succeeded: string[] = [];
    const blocked: Array<{ id: string; name: string; reasons: string[] }> = [];
    const nowIso = new Date().toISOString();

    for (const id of ids) {
      const idx = store.customFields.findIndex((f) => f.id === id && f.tenantId === tenantId);
      if (idx === -1) continue;
      const field = store.customFields[idx];
      if (action === 'archive') {
        if (isProtectedCustomField(field)) {
          blocked.push({ id, name: field.name, reasons: ['Protected system field'] });
          continue;
        }
        field.status = 'archived';
        field.archivedAt = nowIso;
        field.updatedAt = nowIso;
        succeeded.push(id);
      } else if (action === 'restore') {
        field.status = 'active';
        field.archivedAt = undefined;
        field.updatedAt = nowIso;
        succeeded.push(id);
      } else if (action === 'delete') {
        const deps = analyzeCustomFieldDependencies(store, tenantId, field);
        if (!deps.canHardDelete) {
          blocked.push({ id, name: field.name, reasons: deps.blockingReasons });
          continue;
        }
        if (clearValues === true) {
          for (const contact of store.contacts) {
            if (contact.tenantId === tenantId && contact.customFields && Object.prototype.hasOwnProperty.call(contact.customFields, field.key)) {
              delete contact.customFields[field.key];
            }
          }
        }
        store.customFields.splice(idx, 1);
        auditLogger(tenantId, auth.name, `Bulk deleted custom field "${field.name}" (${field.key})`, 'custom_field', field.id);
        succeeded.push(id);
      }
    }
    if (succeeded.length > 0) storeSaver();
    res.json({ ok: true, action, succeeded, blocked });
  });

  app.delete('/api/v1/custom-fields/:id', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const idx = store.customFields.findIndex((f) => f.id === req.params.id && f.tenantId === tenantId);
    if (idx === -1) return res.status(404).json({ error: 'Custom field not found.' });
    const field = store.customFields[idx];
    const deps = analyzeCustomFieldDependencies(store, tenantId, field);
    if (!deps.canHardDelete) {
      return res.status(409).json({
        error: deps.blockingReasons[0] || 'Custom field cannot be deleted due to active dependencies.',
        dependencies: deps,
      });
    }
    const clearValues = String(req.query.clearValues ?? req.body?.clearValues ?? 'false') === 'true';
    let clearedRecords = 0;
    if (clearValues) {
      for (const contact of store.contacts) {
        if (contact.tenantId === tenantId && contact.customFields && Object.prototype.hasOwnProperty.call(contact.customFields, field.key)) {
          delete contact.customFields[field.key];
          clearedRecords += 1;
        }
      }
    }
    store.customFields.splice(idx, 1);
    auditLogger(
      tenantId,
      auth.name,
      `Deleted custom field "${field.name}" (${field.key})${clearValues ? ` and cleared ${clearedRecords} record value(s)` : ' (kept legacy values)'}`,
      'custom_field',
      field.id
    );
    storeSaver();
    res.json({ deleted: true, clearedRecords, fieldKey: field.key });
  });

  // ==================== CONVERSATIONS & MESSAGES (PRIVATE/GROUP PERMISSION + TENANT ISOLATION) ====================

  app.get('/api/v1/conversations', requireAuth, (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const type = req.query.type as string | undefined;
    const canPrivate = hasPermission(auth, 'conversations:private_read');
    const canGroup = hasPermission(auth, 'conversations:group_read');

    if (type === 'private' && !canPrivate) {
      return res.status(403).json({ error: 'Forbidden: no permission to view private conversations.' });
    }
    if (type === 'group' && !canGroup) {
      return res.status(403).json({ error: 'Forbidden: no permission to view group conversations.' });
    }
    if (!canPrivate && !canGroup) {
      return res.status(403).json({ error: 'Forbidden: no permission to view conversations.' });
    }

    let items = store.conversations.filter(
      (c) =>
        c.tenantId === tenantId &&
        ((c.type === 'private' && canPrivate) || (c.type === 'group' && canGroup))
    );
    if (type === 'private' || type === 'group') {
      items = items.filter((c) => c.type === type);
    }
    items.sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime());
    res.json({ conversations: items });
  });

  // ==================== REAL-TIME CHAT STREAM (SSE + POLL FALLBACK) ====================

  function canReceiveRealtimeEvent(auth: AuthenticatedContext, event: RealtimeEvent): boolean {
    if (event.tenantId !== auth.tenantId) return false;
    const payload = event.payload || {};
    const conversationType =
      payload.conversationType ||
      (payload.conversation as { type?: string } | undefined)?.type ||
      (payload.channel === 'whatsapp_group' ? 'group' : payload.channel === 'whatsapp_private' ? 'private' : undefined);
    if (conversationType === 'group') return hasPermission(auth, 'conversations:group_read');
    if (conversationType === 'private') return hasPermission(auth, 'conversations:private_read');
    return true;
  }

  function parseRealtimeSince(raw: unknown): number {
    const parsed = Number(typeof raw === 'string' ? raw : Array.isArray(raw) ? raw[0] : raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  }

  function serializeRealtimeEvent(event: RealtimeEvent): string {
    return `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify({
      seq: event.seq,
      type: event.type,
      tenantId: event.tenantId,
      at: event.at,
      payload: event.payload,
    })}\n\n`;
  }

  // Long-lived Server-Sent Events stream. Authenticates with the existing
  // HttpOnly session cookie (Path=/api/v1) — browsers send it automatically on
  // EventSource requests, so no token ever appears in a URL.
  app.get('/api/v1/realtime/stream', requireAuth, (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    touchRealtimeClientActivity(tenantId);

    const writeAndFlush = (chunk: string) => {
      res.write(chunk);
      const flusher = (res as unknown as { flush?: () => void }).flush;
      if (typeof flusher === 'function') flusher.call(res);
    };

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof (res as unknown as { flushHeaders?: () => void }).flushHeaders === 'function') {
      (res as unknown as { flushHeaders: () => void }).flushHeaders();
    }

    // Pad initial stream frame (>2KB) so buffering proxies flush `ready` immediately.
    try {
      writeAndFlush(`: init ${' '.repeat(2048)}\n\n`);
    } catch {
      // ignore
    }

    let lastSentSeq = 0;
    let closed = false;

    const unsubscribe = subscribeRealtime(tenantId, (event) => {
      if (closed) return;
      if (!canReceiveRealtimeEvent(auth, event)) return;
      try {
        writeAndFlush(serializeRealtimeEvent(event));
        lastSentSeq = event.seq;
      } catch {
        // Connection dropped mid-write; cleanup runs on req close.
      }
    });

    const heartbeat = setInterval(() => {
      if (closed) return;
      touchRealtimeClientActivity(tenantId);
      try {
        writeAndFlush(': ping\n\n');
      } catch {
        // ignore
      }
    }, 15_000);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
    };
    req.on('close', cleanup);
    req.on('aborted', cleanup);

    const requestedSince = parseRealtimeSince(req.headers['last-event-id'] ?? req.query.since);
    if (requestedSince > 0) {
      const replay = getRealtimeEventsSince(tenantId, requestedSince);
      if (replay.overflow) {
        try {
          writeAndFlush(
            `event: resync\ndata: ${JSON.stringify({ cursor: replay.cursor, tenantId, reason: 'buffer_overflow' })}\n\n`
          );
        } catch {
          // ignore
        }
      } else {
        for (const event of replay.events) {
          if (event.seq <= lastSentSeq) continue;
          if (!canReceiveRealtimeEvent(auth, event)) continue;
          try {
            writeAndFlush(serializeRealtimeEvent(event));
            lastSentSeq = event.seq;
          } catch {
            break;
          }
        }
      }
    }

    try {
      writeAndFlush(
        `event: ready\ndata: ${JSON.stringify({ cursor: lastSentSeq || getRealtimeCursor(tenantId), tenantId })}\n\n`
      );
    } catch {
      // ignore
    }
  });

  // Non-streaming fallback (and test hook): returns everything after ?since=.
  app.get('/api/v1/realtime/events', requireAuth, (req, res) => {
    const auth = req.auth!;
    touchRealtimeClientActivity(auth.tenantId);
    const since = parseRealtimeSince(req.query.since);
    const { events, cursor, overflow } = getRealtimeEventsSince(auth.tenantId, since);
    res.json({
      events: events.filter((event) => canReceiveRealtimeEvent(auth, event)),
      cursor,
      overflow,
    });
  });

  app.get('/api/v1/realtime/ping', requireAuth, (req, res) => {
    touchRealtimeClientActivity(req.auth!.tenantId);
    res.json({ cursor: getRealtimeCursor(req.auth!.tenantId) });
  });

  app.get('/api/v1/conversations/:id/read', requireAuth, (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const conv = store.conversations.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });
    const requiredPerm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
    if (!hasPermission(auth, requiredPerm)) {
      return res.status(403).json({ error: `Forbidden: missing ${requiredPerm} permission.` });
    }
    const changed = conv.unreadCount > 0;
    if (changed) {
      conv.unreadCount = 0;
      storeSaver();
      try {
        publishRealtimeEvent({
          tenantId,
          type: 'conversation.updated',
          payload: { conversation: conv, conversationType: conv.type },
        });
      } catch {
        // best-effort
      }
    }
    res.json({ ok: true, changed, conversation: conv });
  });

  app.get('/api/v1/conversations/:id/messages', requireAuth, (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const conv = store.conversations.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

    const requiredPerm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
    if (!hasPermission(auth, requiredPerm)) {
      return res.status(403).json({ error: `Forbidden: missing ${requiredPerm} permission.` });
    }

    if (conv.unreadCount > 0) {
      conv.unreadCount = 0;
      storeSaver();
    }
    const allMessages = store.messages
      .filter((m) => m.tenantId === tenantId && m.conversationId === conv.id)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    // Optional cursor pagination: `limit` returns the most recent N messages
    // (or the page immediately before `before`), keeping large histories bounded.
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.floor(rawLimit)) : 0;
    const before = typeof req.query.before === 'string' && req.query.before ? req.query.before : null;
    let pageMessages = allMessages;
    let hasMore = false;
    let nextCursor: string | null = null;
    if (limit > 0 || before) {
      let endIndex = allMessages.length;
      if (before) {
        const beforeIdx = allMessages.findIndex((m) => m.id === before);
        endIndex = beforeIdx === -1 ? allMessages.length : beforeIdx;
      }
      const pageSize = limit > 0 ? limit : 60;
      const startIndex = Math.max(0, endIndex - pageSize);
      pageMessages = allMessages.slice(startIndex, endIndex);
      hasMore = startIndex > 0;
      nextCursor = hasMore && pageMessages.length > 0 ? pageMessages[0].id : null;
    }

    const notes = store.notes
      .filter((n) => n.tenantId === tenantId && n.conversationId === conv.id)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    res.json({ conversation: conv, messages: pageMessages, notes, hasMore, nextCursor });
  });

  app.post('/api/v1/conversations/:id/messages', requireAuth, requirePermission('messages:send'), async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const conv = store.conversations.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

    if (conv.platform && conv.platform !== 'whatsapp') {
      return res.status(400).json({
        error: `This is a ${conv.platform} conversation. Send replies via /api/v1/conversations/${conv.id}/social-messages instead of WhatsApp.`,
      });
    }

    const channelPerm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
    if (!hasPermission(auth, channelPerm)) {
      return res.status(403).json({ error: `Forbidden: cannot send to ${conv.type} conversations.` });
    }

    const {
      content,
      senderType,
      quotedMessageContent,
      idempotencyKey,
      clientMessageId,
      origin,
      expectedInboundSequence,
      triggerInboundMessageId,
    } = req.body as {
      content?: string;
      senderType?: 'agent' | 'ai' | 'contact';
      quotedMessageContent?: string;
      idempotencyKey?: string;
      clientMessageId?: string;
      origin?: 'human' | 'ai' | 'workflow';
      expectedInboundSequence?: number;
      triggerInboundMessageId?: string;
    };
    if (!content?.trim()) return res.status(400).json({ error: 'Message content is required.' });

    const effectiveSenderType = senderType || 'agent';

    if (effectiveSenderType === 'ai' && !hasPermission(auth, 'ai:use')) {
      return res.status(403).json({ error: 'Forbidden: missing AI usage permission.' });
    }

    if (effectiveSenderType === 'agent' || effectiveSenderType === 'ai') {
      const resolvedOrigin = origin || (effectiveSenderType === 'ai' ? 'ai' : 'human');
      // Durable acceptance point: the message + queue entry are persisted here and
      // the provider write is performed asynchronously by the outgoing pump.
      // Provider outcomes are delivered over the real-time channel (message.status)
      // instead of holding the HTTP request open for the Baileys round-trip.
      const dispatched = outgoingDispatcher.enqueueOutgoingMessage({
        tenantId,
        conversationId: conv.id,
        content: content.trim(),
        origin: resolvedOrigin,
        senderType: effectiveSenderType,
        senderId: effectiveSenderType === 'ai' ? undefined : auth.id,
        senderName: effectiveSenderType === 'ai' ? 'AI Agent' : auth.name,
        quotedMessageContent: quotedMessageContent || undefined,
        idempotencyKey: idempotencyKey || clientMessageId || undefined,
        expectedInboundSequence,
        triggerInboundMessageId,
      });
      return res.status(201).json({
        message: dispatched.message,
        conversation: dispatched.conversation,
        queueEntry: dispatched.queueEntry,
        deduplicated: dispatched.deduplicated,
        cancelled: dispatched.cancelled,
        updatedFields: [],
        deliveryError: dispatched.deliveryError,
      });
    }

    const msg: Message = {
      id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      tenantId,
      conversationId: conv.id,
      externalMessageId: `inbound_${Date.now()}`,
      senderId: conv.contactId || undefined,
      senderName: conv.subject,
      senderType: effectiveSenderType,
      messageType: 'text',
      content: content.trim(),
      quotedMessageContent: quotedMessageContent || undefined,
      status: 'delivered',
      createdAt: new Date().toISOString(),
    };
    store.messages.push(msg);
    conv.lastMessagePreview =
      conv.type === 'group' ? `${msg.senderName.split(' ')[0]}: ${msg.content}` : msg.content;
    conv.lastMessageAt = msg.createdAt;
    conv.unreadCount = conv.unreadCount + 1;

    outgoingDispatcher.handleInboundMessage({
      tenantId,
      conversationId: conv.id,
      inboundMessageId: msg.id,
      createdAt: msg.createdAt,
    });

    let syncedContact: Contact | undefined;
    let updatedFields: string[] = [];
    const existingContact = conv.contactId
      ? store.contacts.find((c) => c.id === conv.contactId && c.tenantId === tenantId)
      : undefined;
    if (existingContact) {
      const tenantCustomFields = store.customFields.filter(
        (f) => f.tenantId === tenantId && f.entityType === 'contact'
      );
      updatedFields = applyExtractedIfEmpty(
        existingContact,
        autoExtractFieldsFromText(msg.content, tenantCustomFields)
      );
      existingContact.lastActivityAt = msg.createdAt;
      syncedContact = existingContact;
    } else if (conv.type === 'private') {
      const ensured = ensureContactForIncomingMessage(tenantId, {
        externalChatId: conv.externalChatId,
        whatsappName: conv.subject,
        messageText: msg.content,
        source: 'Private WhatsApp',
      });
      conv.contactId = ensured.contact.id;
      syncedContact = ensured.contact;
      updatedFields = ensured.updatedFields;
    }

    const session = store.sessions.find((s) => s.tenantId === tenantId);
    if (session) session.messagesToday += 1;

    const inSignals = detectMessageContentSignals(msg.content);
    const inPayload: Record<string, unknown> = {
      messageId: msg.id,
      messageText: msg.content,
      messageType: msg.messageType,
      direction: 'incoming',
      senderType: 'customer',
      senderId: msg.senderId,
      senderName: msg.senderName,
      channel: conv.type === 'group' ? 'whatsapp_group' : 'whatsapp_private',
      conversationId: conv.id,
      conversationStatus: conv.status,
      contactId: syncedContact?.id || conv.contactId,
      contactName: syncedContact?.name || conv.subject,
      contactPhone: syncedContact?.phone,
      tags: syncedContact?.tags || conv.tags || [],
      language: inSignals.language,
      hasUrl: inSignals.hasUrl,
      hasPhone: inSignals.hasPhone,
      hasEmail: inSignals.hasEmail,
      hasNumber: inSignals.hasNumber,
      deliveryStatus: msg.status,
      timestamp: msg.createdAt,
    };
    publishEvent(store, {
      eventName: 'message.incoming.received',
      tenantId,
      idempotencyKey: `crm:${msg.id}`,
      source: 'crm',
      origin: 'customer',
      payload: inPayload,
    });

    storeSaver();
    try {
      publishRealtimeEvent({
        tenantId,
        type: 'message.created',
        payload: {
          message: msg,
          conversation: conv,
          conversationType: conv.type,
          channel: conv.type === 'group' ? 'whatsapp_group' : 'whatsapp_private',
          origin: 'customer',
        },
      });
    } catch {
      // best-effort
    }
    res.status(201).json({
      message: msg,
      conversation: conv,
      contact: syncedContact,
      updatedFields,
    });
  });

  // Manual retry of a failed outgoing message (reuses the same message row / queue entry)
  app.post('/api/v1/messages/:id/retry', requireAuth, requirePermission('messages:send'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const msg = store.messages.find((m) => m.id === req.params.id && m.tenantId === tenantId);
    if (!msg) return res.status(404).json({ error: 'Message not found.' });
    const conv = store.conversations.find((c) => c.id === msg.conversationId && c.tenantId === tenantId);
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });
    const channelPerm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
    if (!hasPermission(auth, channelPerm)) {
      return res.status(403).json({ error: `Forbidden: missing ${channelPerm} permission.` });
    }
    if (msg.senderType === 'contact') {
      return res.status(400).json({ error: 'Only outgoing messages can be retried.' });
    }
    const result = outgoingDispatcher.retryFailedEntry(tenantId, msg.id);
    if (!result.ok) {
      return res.status(409).json({ error: result.error });
    }
    res.status(202).json({ message: result.message, queueEntry: result.queueEntry, conversation: conv });
  });

  // Retry downloading failed incoming WhatsApp media
  app.post('/api/v1/messages/:id/retry-media', requireAuth, async (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const msg = store.messages.find((m) => m.id === req.params.id && m.tenantId === tenantId);
    if (!msg || !msg.media) {
      return res.status(404).json({ error: 'Media message not found.' });
    }
    const conv = store.conversations.find((c) => c.id === msg.conversationId && c.tenantId === tenantId);
    if (!conv) {
      return res.status(404).json({ error: 'Conversation not found.' });
    }
    const channelPerm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
    if (!hasPermission(auth, channelPerm)) {
      return res.status(403).json({ error: `Forbidden: missing ${channelPerm} permission.` });
    }
    if (msg.media.status === 'available' && msg.media.processingState === 'stored') {
      return res.json({ message: msg, recovered: true });
    }
    if (!wa.retryIncomingMediaDownload || !msg.externalMessageId) {
      msg.media.retryCount = (msg.media.retryCount || 0) + 1;
      msg.media.processingState = 'download_failed';
      msg.media.errorReason = msg.media.errorReason || 'Original WhatsApp media context is no longer available.';
      storeSaver();
      return res.status(409).json({
        error: msg.media.errorReason,
        message: msg,
        recovered: false,
      });
    }

    msg.media.processingState = 'downloading';
    const retryRes = await wa.retryIncomingMediaDownload(tenantId, msg.externalMessageId);
    if (retryRes.ok && retryRes.buffer && retryRes.buffer.length > 0) {
      try {
        const asset = await persistMediaAsset({
          tenantId,
          buffer: retryRes.buffer,
          mimeType: msg.media.mimeType,
          originalFileName: msg.media.fileName,
          kind: 'message_media',
          conversationId: conv.id,
          messageId: msg.id,
          validateStrict: false,
        });
        let durationSeconds = msg.media.durationSeconds;
        let waveform = msg.media.waveform;
        if ((msg.messageType === 'voice' || msg.messageType === 'audio') && (!durationSeconds || !waveform?.length)) {
          const meta = await extractAudioMetadata(retryRes.buffer, asset.mimeType).catch(() => ({
            durationSeconds: undefined,
            waveform: undefined,
          }));
          if (!durationSeconds && meta.durationSeconds) durationSeconds = meta.durationSeconds;
          if ((!waveform || !waveform.length) && meta.waveform) waveform = meta.waveform;
        }
        const isAnimated =
          msg.messageType === 'sticker'
            ? msg.media.isAnimated ?? isAnimatedWebpBuffer(retryRes.buffer)
            : msg.media.isAnimated;

        msg.media = {
          ...msg.media,
          id: asset.id,
          mimeType: asset.mimeType,
          fileName: asset.fileName,
          sizeBytes: asset.sizeBytes,
          durationSeconds,
          waveform,
          isAnimated,
          url: `/api/v1/media/${asset.id}`,
          status: 'available',
          processingState: 'stored',
          sha256: asset.sha256,
          errorReason: undefined,
          retryCount: (msg.media.retryCount || 0) + retryRes.attempts,
        };
        storeSaver();
        return res.json({ message: msg, recovered: true });
      } catch (err) {
        msg.media.processingState = 'download_failed';
        msg.media.status = 'failed';
        msg.media.retryCount = (msg.media.retryCount || 0) + Math.max(1, retryRes.attempts);
        msg.media.errorReason = err instanceof Error ? err.message : 'Failed to save retried media to storage.';
        storeSaver();
        return res.status(500).json({ error: msg.media.errorReason, message: msg, recovered: false });
      }
    }

    msg.media.status = retryRes.status === 'expired' ? 'expired' : 'failed';
    msg.media.processingState = 'download_failed';
    msg.media.retryCount = (msg.media.retryCount || 0) + Math.max(1, retryRes.attempts);
    msg.media.errorReason = retryRes.errorReason || 'Failed to download media on retry.';
    storeSaver();
    return res.status(retryRes.status === 'expired' ? 410 : 502).json({
      error: msg.media.errorReason,
      message: msg,
      recovered: false,
    });
  });

  // Outgoing WhatsApp media upload & dispatch through centralized outgoingDispatcher
  app.post(
    '/api/v1/conversations/:id/media',
    express.json({ limit: '38mb' }),
    requireAuth,
    requirePermission('messages:send'),
    async (req, res) => {
      const auth = req.auth!;
      const tenantId = auth.tenantId;
      const store = storeGetter();
      const conv = store.conversations.find((c) => c.id === req.params.id && c.tenantId === tenantId);
      if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

      const channelPerm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
      if (!hasPermission(auth, channelPerm)) {
        return res.status(403).json({ error: `Forbidden: cannot send to ${conv.type} conversations.` });
      }

      const {
        dataUrl,
        base64Data,
        mimeType,
        fileName,
        caption,
        isVoiceNote,
        isSticker,
        durationSeconds,
        idempotencyKey,
      } = (req.body || {}) as {
        dataUrl?: string;
        base64Data?: string;
        mimeType?: string;
        fileName?: string;
        caption?: string;
        isVoiceNote?: boolean;
        isSticker?: boolean;
        durationSeconds?: number;
        idempotencyKey?: string;
      };

      let resolvedMime = normalizeMimeType(mimeType);
      let rawB64 = base64Data || '';
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
        const match = dataUrl.match(/^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/);
        if (match) {
          if (!mimeType) resolvedMime = normalizeMimeType(match[1]);
          rawB64 = match[2];
        }
      }

      if (!rawB64) {
        return res.status(400).json({ error: 'Media file payload is required.' });
      }

      let buf: Buffer;
      try {
        buf = Buffer.from(rawB64, 'base64');
      } catch {
        return res.status(400).json({ error: 'Invalid base64 media payload.' });
      }
      if (!buf || buf.length === 0) {
        return res.status(400).json({ error: 'Media payload is empty.' });
      }

      let resolvedFileName = fileName;
      let resolvedDuration = typeof durationSeconds === 'number' && durationSeconds > 0 ? durationSeconds : undefined;
      let resolvedWaveform: number[] | undefined;
      let resolvedIsAnimated: boolean | undefined;

      // Critical PTT requirement: convert browser audio reliably into verified Ogg/Opus for genuine WhatsApp Voice Notes.
      // Never fall back silently to sending a non-PTT audio file or document.
      if (isVoiceNote) {
        if (buf.length > MEDIA_SIZE_LIMITS.voice) {
          return res.status(400).json({
            error: `Voice note exceeds maximum size limit (${Math.round(MEDIA_SIZE_LIMITS.voice / (1024 * 1024))} MB).`,
          });
        }
        if (!resolvedMime.startsWith('audio/') && resolvedMime !== 'video/webm') {
          return res.status(400).json({
            error: `Unsupported voice note format (${resolvedMime}). Please record or upload a valid audio file.`,
          });
        }
        try {
          const processed = await processAudioForVoiceNote(buf, resolvedMime, resolvedDuration);
          buf = processed.buffer;
          resolvedMime = processed.mimeType; // 'audio/ogg; codecs=opus'
          resolvedDuration = processed.durationSeconds;
          resolvedWaveform = processed.waveform;
          const baseName = (sanitizeOriginalFileName(fileName) || `voice_note_${Date.now()}`).replace(/\.[^.]+$/, '');
          resolvedFileName = `${baseName}.ogg`;
        } catch (err) {
          return res.status(400).json({
            error: `Voice note conversion failed: ${err instanceof Error ? err.message : 'Unable to encode Ogg/Opus voice note.'}`,
          });
        }
      }

      const messageType = classifyMessageTypeFromMime(resolvedMime, {
        isVoiceNote: Boolean(isVoiceNote),
        isSticker: Boolean(isSticker),
      });
      if (isSticker && messageType !== 'sticker') {
        return res.status(400).json({ error: 'WhatsApp stickers must be WebP images (image/webp).' });
      }
      const limitKey =
        messageType === 'image' || messageType === 'video' || messageType === 'audio' || messageType === 'voice'
          ? messageType
          : messageType === 'sticker'
            ? 'image'
            : 'document';
      if (buf.length > MEDIA_SIZE_LIMITS[limitKey]) {
        return res.status(400).json({
          error: `File exceeds maximum size limit (${Math.round(MEDIA_SIZE_LIMITS[limitKey] / (1024 * 1024))} MB).`,
        });
      }

      if (messageType === 'audio' && (!resolvedDuration || !resolvedWaveform)) {
        const meta = await extractAudioMetadata(buf, resolvedMime).catch(() => ({
          durationSeconds: undefined,
          waveform: undefined,
        }));
        if (!resolvedDuration && meta.durationSeconds) resolvedDuration = meta.durationSeconds;
        if (!resolvedWaveform && meta.waveform) resolvedWaveform = meta.waveform;
      }
      if (messageType === 'sticker') {
        resolvedIsAnimated = isAnimatedWebpBuffer(buf);
      }

      let asset: MediaAssetRecord;
      try {
        asset = await persistMediaAsset({
          tenantId,
          buffer: buf,
          mimeType: isVoiceNote ? 'audio/ogg; codecs=opus' : resolvedMime,
          originalFileName: resolvedFileName,
          kind: 'message_media',
          conversationId: conv.id,
          validateStrict: true,
        });
        storeSaver();
      } catch (err) {
        return res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid media file.' });
      }

      const cleanCaption = caption?.trim() || '';
      const mediaMeta: MessageMedia = {
        id: asset.id,
        mimeType: asset.mimeType,
        fileName: asset.fileName,
        sizeBytes: asset.sizeBytes,
        durationSeconds: resolvedDuration,
        waveform: resolvedWaveform,
        isVoiceNote: Boolean(isVoiceNote) || messageType === 'voice',
        isAnimated: resolvedIsAnimated,
        caption: cleanCaption || undefined,
        url: `/api/v1/media/${asset.id}`,
        status: 'available',
        processingState: 'queued',
        sha256: asset.sha256,
      };

      const previewText =
        cleanCaption ||
        (messageType === 'image'
          ? '📷 Image'
          : messageType === 'sticker'
            ? '🏷️ Sticker'
            : messageType === 'voice'
              ? '🎤 Voice note'
              : messageType === 'audio'
                ? '🎵 Audio'
                : messageType === 'video'
                  ? '🎬 Video'
                  : `📄 ${asset.fileName}`);

      const dispatched = outgoingDispatcher.enqueueOutgoingMessage({
        tenantId,
        conversationId: conv.id,
        content: cleanCaption || previewText,
        messageType,
        media: mediaMeta,
        origin: 'human',
        senderType: 'agent',
        senderId: auth.id,
        senderName: auth.name,
        idempotencyKey: idempotencyKey || undefined,
      });

      asset.messageId = dispatched.message.id;
      storeSaver();

      res.status(201).json({
        message: dispatched.message,
        conversation: dispatched.conversation,
        queueEntry: dispatched.queueEntry,
        deduplicated: dispatched.deduplicated,
        cancelled: dispatched.cancelled,
        deliveryError: dispatched.deliveryError,
      });
    }
  );

  app.patch('/api/v1/conversations/:id', requireAuth, requirePermission('conversations:update'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const conv = store.conversations.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

    const channelPerm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
    if (!hasPermission(auth, channelPerm)) {
      return res.status(403).json({ error: `Forbidden: missing ${channelPerm} permission.` });
    }

    const { status, assignedUserId, aiEnabled, aiStatus, tags } = req.body as Partial<Conversation>;
    if (status) conv.status = status;
    if (assignedUserId !== undefined) {
      if (assignedUserId) {
        const assignee = store.users.find((u) => u.id === assignedUserId && u.tenantId === tenantId);
        if (!assignee) {
          return res.status(400).json({ error: 'Assigned user must belong to the active workspace.' });
        }
      }
      conv.assignedUserId = assignedUserId || undefined;
      auditLogger(tenantId, auth.name, `Assigned conversation ${conv.subject}`, 'conversation', conv.id);
    }
    if (
      aiStatus &&
      (aiStatus === 'active' || aiStatus === 'paused' || aiStatus === 'disabled' || aiStatus === 'human_handover')
    ) {
      setConversationAIStatus(conv, aiStatus);
      if (aiStatus !== 'active') {
        outgoingDispatcher.cancelPendingAIForConversation(
          tenantId,
          conv.id,
          `ai_status_${aiStatus}`,
          `Cancelled queued AI message because conversation AI state changed to ${aiStatus}.`
        );
      }
    } else if (typeof aiEnabled === 'boolean') {
      setConversationAIStatus(conv, aiEnabled ? 'active' : 'disabled');
      if (!aiEnabled) {
        outgoingDispatcher.cancelPendingAIForConversation(
          tenantId,
          conv.id,
          'ai_status_disabled',
          'Cancelled queued AI message because AI was disabled for this conversation.'
        );
      }
    }
    if (Array.isArray(tags)) {
      conv.tags = tags;
      if (conv.contactId) {
        const contact = store.contacts.find((c) => c.id === conv.contactId && c.tenantId === tenantId);
        if (contact) contact.tags = [...tags];
      }
    }
    if (status === 'resolved') {
      publishEvent(store, {
        eventName: 'conversation.closed',
        tenantId,
        source: 'crm',
        origin: 'employee',
        payload: {
          conversationId: conv.id,
          conversationStatus: status,
          channel: conv.type === 'group' ? 'whatsapp_group' : 'whatsapp_private',
          contactId: conv.contactId,
          contactName: conv.subject,
          assignedUser: conv.assignedUserId,
        },
      });
    } else if (status === 'open') {
      publishEvent(store, {
        eventName: 'conversation.opened',
        tenantId,
        source: 'crm',
        origin: 'employee',
        payload: {
          conversationId: conv.id,
          conversationStatus: status,
          channel: conv.type === 'group' ? 'whatsapp_group' : 'whatsapp_private',
          contactId: conv.contactId,
          contactName: conv.subject,
          assignedUser: conv.assignedUserId,
        },
      });
    }
    storeSaver();
    res.json({ conversation: conv });
  });

  app.post('/api/v1/conversations/:id/notes', requireAuth, requirePermission('conversations:update'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const conv = store.conversations.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });
    const { content } = req.body as { content?: string };
    if (!content?.trim()) return res.status(400).json({ error: 'Note text is required.' });
    const note = {
      id: `n_${Date.now()}`,
      tenantId,
      conversationId: conv.id,
      userId: auth.id,
      userName: auth.name,
      content: content.trim(),
      createdAt: new Date().toISOString(),
    };
    store.notes.unshift(note);
    storeSaver();
    res.status(201).json({ note });
  });

  // ==================== OPPORTUNITIES & PIPELINES (CROSS-REF TENANT VALIDATION) ====================

  app.post('/api/v1/opportunities', requireAuth, requirePermission('opportunities:write'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const body = req.body as Partial<Opportunity>;
    if (!body.title?.trim() || !body.contactId || !body.pipelineId || !body.stageId) {
      return res.status(400).json({ error: 'Title, contact, pipeline, and stage are required.' });
    }
    const contact = store.contacts.find((c) => c.id === body.contactId && c.tenantId === tenantId);
    if (!contact) return res.status(404).json({ error: 'Contact not found in this workspace.' });
    const pipeline = store.pipelines.find((p) => p.id === body.pipelineId && p.tenantId === tenantId);
    if (!pipeline) return res.status(404).json({ error: 'Pipeline not found in this workspace.' });
    if (!pipeline.stages.some((s) => s.id === body.stageId)) {
      return res.status(400).json({ error: 'Stage does not belong to selected pipeline.' });
    }

    const opp: Opportunity = {
      id: `opp_${Date.now()}`,
      tenantId,
      contactId: contact.id,
      pipelineId: pipeline.id,
      stageId: body.stageId,
      title: body.title.trim(),
      value: Number(body.value) || 0,
      assignedUserId: body.assignedUserId || undefined,
      status: 'open',
      expectedCloseDate: body.expectedCloseDate || new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
      notes: body.notes?.trim() || undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.opportunities.unshift(opp);
    auditLogger(tenantId, auth.name, `Created opportunity ${opp.title}`, 'opportunity', opp.id);
    const oppPayload = {
      opportunityId: opp.id,
      title: opp.title,
      opportunityValue: opp.value,
      pipelineId: opp.pipelineId,
      stageId: opp.stageId,
      status: opp.status,
      contactId: opp.contactId,
      assignedUser: opp.assignedUserId,
    };
    publishEvent(store, { eventName: 'opportunity.created', tenantId, idempotencyKey: `opp_create:${opp.id}`, source: 'crm', origin: 'employee', payload: oppPayload }, { saveStore: storeSaver });
    publishEvent(store, { eventName: 'sales.deal_created', tenantId, idempotencyKey: `sales_deal_create:${opp.id}`, source: 'crm', origin: 'employee', payload: oppPayload }, { saveStore: storeSaver });
    storeSaver();
    res.status(201).json({ opportunity: opp });
  });

  app.patch('/api/v1/opportunities/:id', requireAuth, requirePermission('opportunities:write'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const opp = store.opportunities.find((o) => o.id === req.params.id && o.tenantId === tenantId);
    if (!opp) return res.status(404).json({ error: 'Opportunity not found.' });
    const { stageId, pipelineId, status, value, title, assignedUserId, notes } = req.body as Partial<Opportunity>;
    const previousPipeline = opp.pipelineId;
    const previousStage = opp.stageId;
    const previousOwner = opp.assignedUserId;
    const previousStatus = opp.status;

    if (pipelineId && pipelineId !== opp.pipelineId) {
      const targetPipe = store.pipelines.find((p) => p.id === pipelineId && p.tenantId === tenantId);
      if (!targetPipe) return res.status(404).json({ error: 'Target pipeline not found in this workspace.' });
      opp.pipelineId = targetPipe.id;
      if (stageId && !targetPipe.stages.some((s) => s.id === stageId)) {
        return res.status(400).json({ error: 'Stage does not belong to target pipeline.' });
      }
      if (!stageId && !targetPipe.stages.some((s) => s.id === opp.stageId)) {
        opp.stageId = targetPipe.stages.find((s) => s.status !== 'archived')?.id || targetPipe.stages[0]?.id || opp.stageId;
      }
    }
    if (stageId) {
      const pipe = store.pipelines.find((p) => p.id === opp.pipelineId && p.tenantId === tenantId);
      if (pipe && !pipe.stages.some((s) => s.id === stageId)) {
        return res.status(400).json({ error: 'Stage does not belong to selected pipeline.' });
      }
      opp.stageId = stageId;
    }
    if (status) opp.status = status;
    if (value !== undefined) opp.value = Number(value) || 0;
    if (title?.trim()) opp.title = title.trim();
    if (assignedUserId !== undefined) opp.assignedUserId = assignedUserId || undefined;
    if (notes !== undefined) opp.notes = notes;
    opp.updatedAt = new Date().toISOString();

    const basePayload = {
      opportunityId: opp.id,
      title: opp.title,
      opportunityValue: opp.value,
      pipelineId: opp.pipelineId,
      previousPipelineId: previousPipeline,
      previousStageId: previousStage,
      stageId: opp.stageId,
      status: opp.status,
      contactId: opp.contactId,
      assignedUser: opp.assignedUserId,
    };

    if ((stageId && stageId !== previousStage) || opp.pipelineId !== previousPipeline) {
      publishEvent(store, { eventName: 'opportunity.stage_changed', tenantId, source: 'crm', origin: 'employee', payload: basePayload }, { saveStore: storeSaver });
      publishEvent(store, { eventName: 'sales.stage_changed', tenantId, source: 'crm', origin: 'employee', payload: basePayload }, { saveStore: storeSaver });
    }
    if (assignedUserId !== undefined && opp.assignedUserId !== previousOwner) {
      publishEvent(store, { eventName: 'sales.owner_changed', tenantId, source: 'crm', origin: 'employee', payload: { ...basePayload, previousOwnerId: previousOwner, ownerId: opp.assignedUserId } }, { saveStore: storeSaver });
    }
    if (status === 'won' && previousStatus !== 'won') {
      publishEvent(store, { eventName: 'opportunity.won', tenantId, source: 'crm', origin: 'employee', payload: basePayload }, { saveStore: storeSaver });
    }

    storeSaver();
    res.json({ opportunity: opp });
  });

  app.delete('/api/v1/opportunities/:id', requireAuth, requirePermission('opportunities:write'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const idx = store.opportunities.findIndex((o) => o.id === req.params.id && o.tenantId === tenantId);
    if (idx === -1) return res.status(404).json({ error: 'Opportunity not found.' });
    store.opportunities.splice(idx, 1);
    storeSaver();
    res.json({ deleted: true });
  });

  app.post('/api/v1/pipelines', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const limitCheck = canConsumeResource(store, tenantId, 'pipelines');
    if (!limitCheck.allowed) {
      return res.status(limitCheck.statusCode).json({
        error: limitCheck.message,
        code: limitCheck.code,
        resource: limitCheck.resource,
        used: limitCheck.used,
        limit: limitCheck.limit,
        planId: limitCheck.planId,
      });
    }
    const { name, description, stages, settings } = req.body as {
      name?: string;
      description?: string;
      settings?: { allowEmptyDeals?: boolean; currency?: string };
      stages?: Array<{ name: string; probability?: number; color?: string; description?: string }>;
    };
    if (!name?.trim()) return res.status(400).json({ error: 'Pipeline name is required.' });
    const nowIso = new Date().toISOString();
    const id = `pipe_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const defaultStages =
      Array.isArray(stages) && stages.length > 0
        ? stages
            .filter((s) => s?.name?.trim())
            .map((s, idx) => ({
              id: `st_${Date.now()}_${idx}`,
              name: s.name.trim(),
              position: idx,
              probability: Math.max(0, Math.min(100, Number(s.probability ?? 25))),
              description: s.description?.trim() || undefined,
              color: s.color || undefined,
              status: 'active' as const,
            }))
        : [
            { id: `st_${Date.now()}_0`, name: 'New Lead', position: 0, probability: 15, status: 'active' as const },
            { id: `st_${Date.now()}_1`, name: 'Qualified', position: 1, probability: 50, status: 'active' as const },
            { id: `st_${Date.now()}_2`, name: 'Won', position: 2, probability: 100, status: 'active' as const },
          ];
    const pipeline = {
      id,
      tenantId,
      name: name.trim(),
      description: description?.trim() || undefined,
      order: store.pipelines.filter((p) => p.tenantId === tenantId).length,
      status: 'active' as const,
      settings: settings || undefined,
      stages: defaultStages,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.pipelines.push(pipeline);
    auditLogger(tenantId, auth.name, `Created pipeline ${pipeline.name}`, 'pipeline', pipeline.id);
    storeSaver();
    res.status(201).json({ pipeline });
  });

  app.get('/api/v1/pipelines/:id/dependencies', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const pipeline = store.pipelines.find((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (!pipeline) return res.status(404).json({ error: 'Pipeline not found.' });
    res.json({ dependencies: analyzePipelineDependencies(store, tenantId, pipeline) });
  });

  app.patch('/api/v1/pipelines/:id', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const pipeline = store.pipelines.find((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (!pipeline) return res.status(404).json({ error: 'Pipeline not found.' });
    const { name, description, settings, order, isDefault } = req.body as {
      name?: string;
      description?: string;
      settings?: { allowEmptyDeals?: boolean; currency?: string };
      order?: number;
      isDefault?: boolean;
    };
    const prevName = pipeline.name;
    if (name !== undefined && name.trim()) pipeline.name = name.trim();
    if (description !== undefined) pipeline.description = description?.trim() || undefined;
    if (settings !== undefined) pipeline.settings = { ...(pipeline.settings || {}), ...settings };
    if (typeof order === 'number' && Number.isFinite(order)) pipeline.order = order;
    if (isDefault === true) {
      for (const p of store.pipelines) {
        if (p.tenantId === tenantId) p.isDefault = p.id === pipeline.id;
      }
    }
    pipeline.updatedAt = new Date().toISOString();
    auditLogger(
      tenantId,
      auth.name,
      prevName !== pipeline.name
        ? `Renamed pipeline "${prevName}" to "${pipeline.name}"`
        : `Updated pipeline "${pipeline.name}"`,
      'pipeline',
      pipeline.id
    );
    storeSaver();
    res.json({ pipeline });
  });

  app.post('/api/v1/pipelines/:id/duplicate', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const limitCheck = canConsumeResource(store, tenantId, 'pipelines');
    if (!limitCheck.allowed) {
      return res.status(limitCheck.statusCode).json({ error: limitCheck.message, code: limitCheck.code });
    }
    const src = store.pipelines.find((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (!src) return res.status(404).json({ error: 'Pipeline not found.' });
    const nowIso = new Date().toISOString();
    const now = Date.now();
    const copy = {
      id: `pipe_${now}_${Math.random().toString(36).slice(2, 5)}`,
      tenantId,
      name: `${src.name} (Copy)`,
      description: src.description,
      order: store.pipelines.filter((p) => p.tenantId === tenantId).length,
      status: 'active' as const,
      settings: src.settings ? { ...src.settings } : undefined,
      stages: src.stages.map((s, idx) => ({
        ...s,
        id: `st_${now}_${idx}_${Math.random().toString(36).slice(2, 4)}`,
        position: idx,
        status: 'active' as const,
        archivedAt: undefined,
      })),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.pipelines.push(copy);
    auditLogger(tenantId, auth.name, `Duplicated pipeline "${src.name}" -> "${copy.name}"`, 'pipeline', copy.id);
    storeSaver();
    res.status(201).json({ pipeline: copy });
  });

  app.post('/api/v1/pipelines/:id/archive', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const pipeline = store.pipelines.find((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (!pipeline) return res.status(404).json({ error: 'Pipeline not found.' });
    const nowIso = new Date().toISOString();
    pipeline.status = 'archived';
    pipeline.archivedAt = nowIso;
    pipeline.updatedAt = nowIso;
    auditLogger(tenantId, auth.name, `Archived pipeline "${pipeline.name}"`, 'pipeline', pipeline.id);
    storeSaver();
    res.json({ pipeline });
  });

  app.post('/api/v1/pipelines/:id/restore', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const pipeline = store.pipelines.find((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (!pipeline) return res.status(404).json({ error: 'Pipeline not found.' });
    pipeline.status = 'active';
    pipeline.archivedAt = undefined;
    pipeline.updatedAt = new Date().toISOString();
    auditLogger(tenantId, auth.name, `Restored pipeline "${pipeline.name}"`, 'pipeline', pipeline.id);
    storeSaver();
    res.json({ pipeline });
  });

  app.post('/api/v1/pipelines/reorder', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const { orderedIds } = req.body as { orderedIds?: string[] };
    if (!Array.isArray(orderedIds)) return res.status(400).json({ error: 'orderedIds array is required.' });
    orderedIds.forEach((id, idx) => {
      const p = store.pipelines.find((x) => x.id === id && x.tenantId === tenantId);
      if (p) p.order = idx;
    });
    store.pipelines.sort((a, b) => {
      if (a.tenantId !== tenantId && b.tenantId !== tenantId) return 0;
      if (a.tenantId !== tenantId) return 1;
      if (b.tenantId !== tenantId) return -1;
      return (a.order ?? 9999) - (b.order ?? 9999);
    });
    storeSaver();
    res.json({ pipelines: store.pipelines.filter((p) => p.tenantId === tenantId) });
  });

  app.post('/api/v1/pipelines/:id/migrate-deals', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const pipeline = store.pipelines.find((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (!pipeline) return res.status(404).json({ error: 'Source pipeline not found.' });
    const { targetPipelineId, targetStageId, sourceStageId } = req.body as {
      targetPipelineId?: string;
      targetStageId?: string;
      sourceStageId?: string;
    };
    if (!targetPipelineId || !targetStageId) {
      return res.status(400).json({ error: 'targetPipelineId and targetStageId are required.' });
    }
    try {
      const result = migratePipelineDeals(store, tenantId, {
        fromPipelineId: pipeline.id,
        toPipelineId: targetPipelineId,
        toStageId: targetStageId,
        fromStageId: sourceStageId,
      });
      auditLogger(
        tenantId,
        auth.name,
        `Migrated ${result.moved} deal(s) from "${pipeline.name}" to "${result.targetPipeline.name}" (${result.targetStage.name})`,
        'pipeline',
        pipeline.id
      );
      storeSaver();
      res.json({ ok: true, moved: result.moved, movedIds: result.movedIds });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Migration failed.' });
    }
  });

  app.delete('/api/v1/pipelines/:id', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const idx = store.pipelines.findIndex((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (idx === -1) return res.status(404).json({ error: 'Pipeline not found.' });
    const pipeline = store.pipelines[idx];
    const migrateToPipelineId = String(req.query.migrateToPipelineId ?? req.body?.migrateToPipelineId ?? '').trim();
    const migrateToStageId = String(req.query.migrateToStageId ?? req.body?.migrateToStageId ?? '').trim();

    const preDeps = analyzePipelineDependencies(store, tenantId, pipeline);
    if (preDeps.activeWorkflowRefs.length > 0) {
      return res.status(409).json({
        error: `Pipeline is referenced by ${preDeps.activeWorkflowRefs.length} active workflow(s). Archive it or update those workflows first.`,
        dependencies: preDeps,
      });
    }

    let migratedDeals = 0;
    if (preDeps.dealsCount > 0) {
      if (!migrateToPipelineId || !migrateToStageId) {
        return res.status(409).json({
          error: `Pipeline contains ${preDeps.dealsCount} deal(s). Choose a destination pipeline and stage to migrate them before deletion, or archive instead.`,
          dependencies: preDeps,
        });
      }
      if (migrateToPipelineId === pipeline.id) {
        return res.status(400).json({ error: 'Destination pipeline must be different from the deleted pipeline.' });
      }
      try {
        const resMig = migratePipelineDeals(store, tenantId, {
          fromPipelineId: pipeline.id,
          toPipelineId: migrateToPipelineId,
          toStageId: migrateToStageId,
        });
        migratedDeals = resMig.moved;
      } catch (err) {
        return res.status(400).json({ error: err instanceof Error ? err.message : 'Deal migration failed.' });
      }
    }

    const wasDefault = Boolean(pipeline.isDefault);
    store.pipelines.splice(idx, 1);
    if (wasDefault) {
      const nextActive = store.pipelines.find((p) => p.tenantId === tenantId && p.status !== 'archived');
      if (nextActive) nextActive.isDefault = true;
    }
    auditLogger(
      tenantId,
      auth.name,
      `Deleted pipeline "${pipeline.name}"${migratedDeals > 0 ? ` after migrating ${migratedDeals} deal(s)` : ''}`,
      'pipeline',
      pipeline.id
    );
    storeSaver();
    res.json({ deleted: true, migratedDeals });
  });

  app.post('/api/v1/pipelines/:id/stages', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const pipeline = store.pipelines.find((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (!pipeline) return res.status(404).json({ error: 'Pipeline not found.' });
    const { name, probability, position, color, description } = req.body as {
      name?: string;
      probability?: number;
      position?: number;
      color?: string;
      description?: string;
    };
    if (!name?.trim()) return res.status(400).json({ error: 'Stage name is required.' });
    const stage = {
      id: `st_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      name: name.trim(),
      position: pipeline.stages.length,
      probability: Math.max(0, Math.min(100, Number(probability ?? 50))),
      color: color || undefined,
      description: description?.trim() || undefined,
      status: 'active' as const,
    };
    if (typeof position === 'number' && position >= 0 && position < pipeline.stages.length) {
      pipeline.stages.splice(position, 0, stage);
    } else {
      pipeline.stages.push(stage);
    }
    pipeline.stages.forEach((s, idx) => {
      s.position = idx;
    });
    pipeline.updatedAt = new Date().toISOString();
    auditLogger(tenantId, auth.name, `Added stage "${stage.name}" to ${pipeline.name}`, 'pipeline', pipeline.id);
    storeSaver();
    res.status(201).json({ pipeline, stage });
  });

  app.get('/api/v1/pipelines/:id/stages/:stageId/dependencies', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const pipeline = store.pipelines.find((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (!pipeline) return res.status(404).json({ error: 'Pipeline not found.' });
    const stage = pipeline.stages.find((s) => s.id === req.params.stageId);
    if (!stage) return res.status(404).json({ error: 'Stage not found.' });
    res.json({ dependencies: analyzeStageDependencies(store, tenantId, pipeline, stage) });
  });

  app.patch('/api/v1/pipelines/:id/stages/:stageId', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const pipeline = store.pipelines.find((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (!pipeline) return res.status(404).json({ error: 'Pipeline not found.' });
    const idx = pipeline.stages.findIndex((s) => s.id === req.params.stageId);
    if (idx === -1) return res.status(404).json({ error: 'Stage not found.' });
    const { name, probability, direction, position, color, description, status } = req.body as {
      name?: string;
      probability?: number;
      direction?: 'up' | 'down';
      position?: number;
      color?: string;
      description?: string;
      status?: 'active' | 'archived';
    };
    const stage = pipeline.stages[idx];
    const prevName = stage.name;
    if (name?.trim()) stage.name = name.trim();
    if (description !== undefined) stage.description = description?.trim() || undefined;
    if (color !== undefined) stage.color = color || undefined;
    if (probability !== undefined && !Number.isNaN(Number(probability))) {
      stage.probability = Math.max(0, Math.min(100, Number(probability)));
    }
    if (status === 'archived' && stage.status !== 'archived') {
      const deps = analyzeStageDependencies(store, tenantId, pipeline, stage);
      if (!deps.canArchive) {
        return res.status(400).json({ error: 'A pipeline must keep at least one active stage.' });
      }
      stage.status = 'archived';
      stage.archivedAt = new Date().toISOString();
    } else if (status === 'active') {
      stage.status = 'active';
      stage.archivedAt = undefined;
    }
    if (typeof position === 'number' && Number.isInteger(position) && position >= 0 && position < pipeline.stages.length && position !== idx) {
      const [moved] = pipeline.stages.splice(idx, 1);
      pipeline.stages.splice(position, 0, moved);
    } else if (direction === 'up' && idx > 0) {
      const tmp = pipeline.stages[idx - 1];
      pipeline.stages[idx - 1] = stage;
      pipeline.stages[idx] = tmp;
    } else if (direction === 'down' && idx < pipeline.stages.length - 1) {
      const tmp = pipeline.stages[idx + 1];
      pipeline.stages[idx + 1] = stage;
      pipeline.stages[idx] = tmp;
    }
    pipeline.stages.forEach((s, i) => {
      s.position = i;
    });
    pipeline.updatedAt = new Date().toISOString();
    if (prevName !== stage.name) {
      auditLogger(tenantId, auth.name, `Renamed stage "${prevName}" to "${stage.name}" in ${pipeline.name}`, 'pipeline', pipeline.id);
    }
    storeSaver();
    res.json({ pipeline, stage });
  });

  app.delete('/api/v1/pipelines/:id/stages/:stageId', requireAuth, requirePermission('settings:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const pipeline = store.pipelines.find((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (!pipeline) return res.status(404).json({ error: 'Pipeline not found.' });
    const idx = pipeline.stages.findIndex((s) => s.id === req.params.stageId);
    if (idx === -1) return res.status(404).json({ error: 'Stage not found.' });
    const stage = pipeline.stages[idx];
    const deps = analyzeStageDependencies(store, tenantId, pipeline, stage);
    if (deps.activeWorkflowRefs.length > 0) {
      return res.status(409).json({
        error: `Stage is referenced by ${deps.activeWorkflowRefs.length} active workflow(s). Archive it or update those workflows first.`,
        dependencies: deps,
      });
    }
    const activeRemaining = pipeline.stages.filter((s) => s.id !== stage.id && s.status !== 'archived');
    if (activeRemaining.length === 0) {
      return res.status(400).json({ error: 'A pipeline must keep at least one active stage.' });
    }
    const requestedTarget = String(req.query.migrateToStageId ?? req.body?.migrateToStageId ?? '').trim();
    if (deps.dealsCount > 0 && !requestedTarget) {
      return res.status(409).json({
        error: `Stage contains ${deps.dealsCount} deal(s). Choose a target stage to migrate them before deletion, or archive instead.`,
        dependencies: deps,
      });
    }
    const fallbackStage = requestedTarget
      ? pipeline.stages.find((s) => s.id === requestedTarget && s.id !== stage.id && s.status !== 'archived')
      : activeRemaining[0];
    if (!fallbackStage) {
      return res.status(400).json({ error: 'Valid non-archived target stage is required.' });
    }
    let migratedDeals = 0;
    if (deps.dealsCount > 0) {
      const mig = migratePipelineDeals(store, tenantId, {
        fromPipelineId: pipeline.id,
        toPipelineId: pipeline.id,
        fromStageId: stage.id,
        toStageId: fallbackStage.id,
      });
      migratedDeals = mig.moved;
    }
    pipeline.stages.splice(idx, 1);
    pipeline.stages.forEach((s, i) => {
      s.position = i;
    });
    pipeline.updatedAt = new Date().toISOString();
    auditLogger(
      tenantId,
      auth.name,
      `Deleted stage "${stage.name}" from ${pipeline.name}${migratedDeals > 0 ? ` (migrated ${migratedDeals} deal(s) to "${fallbackStage.name}")` : ''}`,
      'pipeline',
      pipeline.id
    );
    storeSaver();
    res.json({ pipeline, fallbackStageId: fallbackStage.id, migratedDeals });
  });

  // ==================== WORKFLOWS (RBAC + TENANT ISOLATION) ====================

  function evaluateRule(fieldValue: unknown, operator: string, expectedRaw: string): boolean {
    const actual = fieldValue === undefined || fieldValue === null ? '' : String(fieldValue);
    const actualLower = actual.toLowerCase();
    const expectedLower = String(expectedRaw ?? '').toLowerCase();
    switch (operator) {
      case 'equals':
        return actualLower === expectedLower;
      case 'not_equals':
        return actualLower !== expectedLower;
      case 'contains':
        return actualLower.includes(expectedLower);
      case 'not_contains':
        return !actualLower.includes(expectedLower);
      case 'starts_with':
        return actualLower.startsWith(expectedLower);
      case 'greater_than':
        return Number(actual) > Number(expectedRaw);
      case 'less_than':
        return Number(actual) < Number(expectedRaw);
      case 'exists':
        return actual.trim().length > 0;
      case 'not_exists':
        return actual.trim().length === 0;
      default:
        return true;
    }
  }

  function getPayloadField(payload: Record<string, any>, field: string): unknown {
    switch (field) {
      case 'message_text':
        return payload.messageText ?? '';
      case 'contact_name':
        return payload.contactName ?? '';
      case 'contact_tag':
        return Array.isArray(payload.tags) ? payload.tags.join(', ') : String(payload.tags ?? '');
      case 'ai_intent':
        return payload.aiIntent ?? '';
      case 'opportunity_value':
        return Number(payload.opportunityValue ?? 0);
      case 'conversation_status':
        return payload.conversationStatus ?? 'open';
      case 'channel':
        return payload.channel ?? 'private';
      case 'message_count':
        return Number(payload.messageCount ?? 1);
      case 'assigned_user':
        return payload.assignedUser ?? '';
      default:
        return payload[field] ?? '';
    }
  }

  const DEFAULT_WORKFLOW_SETTINGS = {
    maxRetries: 3,
    retryBackoffSeconds: 15,
    backoffStrategy: 'exponential' as const,
    stepTimeoutSeconds: 30,
    rateLimitPerMinute: 60,
    idempotencyWindowSeconds: 300,
    concurrencyLimit: 5,
    allowReentry: true,
    reentryCooldownSeconds: 3600,
    timezone: 'Africa/Cairo',
    activeWindowEnabled: false,
    activeWindowStart: '09:00',
    activeWindowEnd: '21:00',
    activeDays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu'],
    deadLetterQueueEnabled: true,
    errorFallbackAction: 'notify_admin' as const,
  };

  // ==================== WORKFLOW FOLDERS (TENANT-ISOLATED ORGANIZATION) ====================

  app.get('/api/v1/workflow-folders', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    res.json({ folders: listWorkflowFolders(tenantId) });
  });

  app.post('/api/v1/workflow-folders', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const body = req.body as {
      name?: string;
      description?: string;
      color?: string;
      icon?: string;
      parentId?: string | null;
    };
    try {
      const folder = createWorkflowFolder(tenantId, {
        name: String(body.name || ''),
        description: body.description,
        color: body.color,
        icon: body.icon,
        parentId: body.parentId ?? null,
      });
      auditLogger(tenantId, auth.name, `Created workflow folder "${folder.name}"`, 'workflow_folder', folder.id);
      res.status(201).json({ folder });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create folder.' });
    }
  });

  app.patch('/api/v1/workflow-folders/:folderId', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const folderId = String(req.params.folderId || '');
    const existing = findWorkflowFolder(tenantId, folderId);
    if (!existing) return res.status(404).json({ error: 'Folder not found.' });
    const prevName = existing.name;
    const body = req.body as {
      name?: string;
      description?: string | null;
      color?: string | null;
      icon?: string | null;
      parentId?: string | null;
      order?: number;
    };
    try {
      const folder = updateWorkflowFolder(tenantId, folderId, body);
      auditLogger(
        tenantId,
        auth.name,
        prevName !== folder.name
          ? `Renamed workflow folder "${prevName}" to "${folder.name}"`
          : `Updated workflow folder "${folder.name}"`,
        'workflow_folder',
        folder.id
      );
      res.json({ folder });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update folder.' });
    }
  });

  app.delete('/api/v1/workflow-folders/:folderId', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const folderId = String(req.params.folderId || '');
    try {
      const result = deleteWorkflowFolder(tenantId, folderId, store.workflows);
      auditLogger(
        tenantId,
        auth.name,
        `Deleted workflow folder "${result.folderName}" (moved ${result.movedWorkflowsCount} workflow(s) to General)`,
        'workflow_folder',
        folderId
      );
      storeSaver();
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Folder not found.' });
    }
  });

  app.post('/api/v1/workflows', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const body = req.body as Partial<Workflow>;
    if (!body.name?.trim()) return res.status(400).json({ error: 'Workflow name is required.' });
    const requestedFolderId = body.folderId ? String(body.folderId).trim() : null;
    if (requestedFolderId && !findWorkflowFolder(tenantId, requestedFolderId)) {
      return res.status(400).json({ error: 'Selected folder was not found in this workspace.' });
    }
    const desiredStatus = body.status === 'active' ? 'active' : 'draft';
    if (desiredStatus === 'active') {
      const wfCheck = canConsumeResource(store, tenantId, 'activeWorkflows');
      if (!wfCheck.allowed) {
        return res.status(wfCheck.statusCode).json({
          error: wfCheck.message,
          code: wfCheck.code,
          resource: wfCheck.resource,
          used: wfCheck.used,
          limit: wfCheck.limit,
          planId: wfCheck.planId,
        });
      }
    }
    const explicitEmptyTrigger = body.triggerType === '';
    const resolvedTriggerType =
      body.triggerType !== undefined ? String(body.triggerType).trim() : 'Private Message Received';
    const wf: Workflow = {
      id: `wf_${Date.now()}`,
      tenantId,
      name: body.name.trim(),
      description: body.description?.trim() || 'Automated multi-step workflow.',
      status: desiredStatus,
      version: 1,
      triggerType: resolvedTriggerType,
      folderId: requestedFolderId,
      settings: { ...DEFAULT_WORKFLOW_SETTINGS, ...(body.settings || {}) },
      nodes:
        body.nodes && body.nodes.length > 0
          ? body.nodes
          : [
              {
                id: `wn_${Date.now()}_1`,
                kind: 'trigger',
                label: explicitEmptyTrigger ? 'On-Demand / AI Trigger' : resolvedTriggerType || 'On-Demand / AI Trigger',
                subtitle: explicitEmptyTrigger
                  ? 'Empty trigger · runs on demand'
                  : 'Starts immediately when event arrives',
                enabled: true,
                timeoutSeconds: 10,
                retries: 0,
                retryDelaySeconds: 5,
                onError: 'fail',
                config: {
                  eventType: resolvedTriggerType,
                  channel: 'private',
                  debounceSeconds: 0,
                  ignoreFromMe: true,
                  matchMode: 'contains',
                  keywordFilter: '',
                },
              },
              {
                id: `wn_${Date.now()}_2`,
                kind: 'action',
                label: 'Add Tag "Qualified"',
                subtitle: 'Categorize lead automatically',
                enabled: true,
                timeoutSeconds: 15,
                retries: 2,
                retryDelaySeconds: 5,
                onError: 'fail',
                config: { actionType: 'add_tag', tag: 'Qualified' },
              },
            ],
      runsTotal: 0,
      runsSuccess: 0,
      runsFailed: 0,
      createdAt: new Date().toISOString(),
    };
    store.workflows.unshift(wf);
    if (requestedFolderId) {
      assignWorkflowToFolder(tenantId, wf, requestedFolderId);
    }
    auditLogger(tenantId, auth.name, `Created workflow ${wf.name}`, 'workflow', wf.id);
    storeSaver();
    res.status(201).json({ workflow: decorateWorkflowWithFolder(wf) });
  });

  app.patch('/api/v1/workflows/:id/rename', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    const nextName = String(req.body?.name || '').trim();
    if (!nextName) return res.status(400).json({ error: 'Workflow name is required.' });
    const prevName = wf.name;
    if (prevName !== nextName) {
      // Strictly updates name and updatedAt ONLY — ID, version, publishedVersion, triggers, nodes, graph, and executions remain untouched.
      wf.name = nextName;
      wf.updatedAt = new Date().toISOString();
      auditLogger(tenantId, auth.name, `Renamed workflow "${prevName}" to "${nextName}"`, 'workflow', wf.id);
      storeSaver();
    }
    res.json({ workflow: decorateWorkflowWithFolder(wf) });
  });

  app.post('/api/v1/workflows/:id/move', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    const folderId = req.body?.folderId ? String(req.body.folderId).trim() : null;
    try {
      const assignedId = assignWorkflowToFolder(tenantId, wf, folderId);
      const folderName = assignedId ? findWorkflowFolder(tenantId, assignedId)?.name || assignedId : 'General';
      auditLogger(tenantId, auth.name, `Moved workflow "${wf.name}" to folder "${folderName}"`, 'workflow', wf.id);
      storeSaver();
      res.json({ workflow: decorateWorkflowWithFolder(wf), folderId: assignedId });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to move workflow.' });
    }
  });

  app.post('/api/v1/workflows/:id/archive', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    if (wf.status !== 'archived') {
      wf.status = 'archived';
      wf.updatedAt = new Date().toISOString();
      auditLogger(tenantId, auth.name, `Archived workflow "${wf.name}"`, 'workflow', wf.id);
      storeSaver();
    }
    res.json({ workflow: decorateWorkflowWithFolder(wf) });
  });

  app.post('/api/v1/workflows/:id/restore', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    if (wf.status === 'archived') {
      wf.status = 'paused';
      wf.updatedAt = new Date().toISOString();
      auditLogger(tenantId, auth.name, `Restored workflow "${wf.name}" (paused)`, 'workflow', wf.id);
      storeSaver();
    }
    res.json({ workflow: decorateWorkflowWithFolder(wf) });
  });

  app.get('/api/v1/workflows/:id/dependencies', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    res.json({ dependencies: analyzeWorkflowDependencies(store, tenantId, wf) });
  });

  app.patch('/api/v1/workflows/:id', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    const body = req.body as Partial<Workflow>;
    if (body.folderId !== undefined) {
      const requestedFolderId = body.folderId ? String(body.folderId).trim() : null;
      if (requestedFolderId && !findWorkflowFolder(tenantId, requestedFolderId)) {
        return res.status(400).json({ error: 'Target folder not found in this workspace.' });
      }
      assignWorkflowToFolder(tenantId, wf, requestedFolderId);
    }
    if (body.status === 'active' && wf.status !== 'active') {
      const wfCheck = canConsumeResource(store, tenantId, 'activeWorkflows');
      if (!wfCheck.allowed) {
        return res.status(wfCheck.statusCode).json({
          error: wfCheck.message,
          code: wfCheck.code,
          resource: wfCheck.resource,
          used: wfCheck.used,
          limit: wfCheck.limit,
          planId: wfCheck.planId,
        });
      }
    }
    let bumped = false;
    const prevName = wf.name;
    if (body.status) wf.status = body.status;
    if (body.name?.trim()) wf.name = body.name.trim();
    if (body.description !== undefined) wf.description = body.description;
    if (body.triggerType !== undefined) wf.triggerType = String(body.triggerType || '').trim();
    if (body.settings && typeof body.settings === 'object') {
      wf.settings = { ...DEFAULT_WORKFLOW_SETTINGS, ...(wf.settings || {}), ...body.settings };
      bumped = true;
    }
    if (Array.isArray(body.nodes)) {
      wf.nodes = body.nodes;
      const triggerNode = body.nodes.find((n) => n.kind === 'trigger');
      wf.triggerType = triggerNode ? String(triggerNode.config?.eventType || '').trim() : '';
      bumped = true;
    }
    if (bumped) wf.version += 1;
    wf.updatedAt = new Date().toISOString();
    if (prevName !== wf.name) {
      auditLogger(tenantId, auth.name, `Renamed workflow "${prevName}" to "${wf.name}"`, 'workflow', wf.id);
    }
    storeSaver();
    res.json({ workflow: decorateWorkflowWithFolder(wf) });
  });

  app.post('/api/v1/workflows/:id/duplicate', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const source = store.workflows.find((w) => w.id === req.params.id && w.tenantId === tenantId);
    if (!source) return res.status(404).json({ error: 'Workflow not found.' });
    const sourceFolderId = decorateWorkflowWithFolder(source).folderId ?? null;
    const copy: Workflow = {
      ...JSON.parse(JSON.stringify(source)),
      id: `wf_${Date.now()}`,
      name: `${source.name} (Copy)`,
      status: 'draft',
      version: 1,
      publishedVersion: undefined,
      folderId: sourceFolderId,
      runsTotal: 0,
      runsSuccess: 0,
      runsFailed: 0,
      lastRunAt: undefined,
      createdAt: new Date().toISOString(),
    };
    store.workflows.unshift(copy);
    if (sourceFolderId) {
      assignWorkflowToFolder(tenantId, copy, sourceFolderId);
    }
    auditLogger(tenantId, auth.name, `Duplicated workflow ${source.name}`, 'workflow', copy.id);
    storeSaver();
    res.status(201).json({ workflow: decorateWorkflowWithFolder(copy) });
  });

  app.delete('/api/v1/workflows/:id', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const idx = store.workflows.findIndex((w) => w.id === req.params.id && w.tenantId === tenantId);
    if (idx === -1) return res.status(404).json({ error: 'Workflow not found.' });
    const targetWf = store.workflows[idx];
    const deps = analyzeWorkflowDependencies(store, tenantId, targetWf);
    if (!deps.canDelete) {
      return res.status(409).json({
        error: deps.blockingReasons[0] || 'Workflow cannot be deleted because it has active dependencies.',
        dependencies: deps,
      });
    }
    const [removed] = store.workflows.splice(idx, 1);
    clearWorkflowFolderAssignment(removed.id);
    auditLogger(tenantId, auth.name, `Deleted workflow "${removed.name}"`, 'workflow', removed.id);
    storeSaver();
    res.json({ deleted: true, workflowId: removed.id });
  });

  app.post('/api/v1/workflows/:id/test-run', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const payload = (req.body?.payload || {
      contactName: 'Sara El-Gamal',
      contactPhone: '+20 122 845 7710',
      messageText: 'كم سعر باقة Growth؟',
      messageType: 'text',
      direction: 'incoming',
      senderType: 'customer',
      tags: ['New Lead'],
      aiIntent: 'Asking About Price',
      opportunityValue: 18000,
      conversationStatus: 'open',
      channel: 'whatsapp_private',
      messageCount: 2,
    }) as Record<string, any>;

    const evalResult = evaluateWorkflowSteps(wf, payload, {
      triggerEventName: req.body?.eventName || wf.triggerType,
    });

    const execution: WorkflowExecution = {
      id: `ex_${Date.now()}`,
      tenantId,
      workflowId: wf.id,
      workflowName: wf.name,
      triggerEvent: `manual.test_run (${payload.contactName || 'Test Contact'})`,
      status: evalResult.status,
      durationMs: evalResult.totalDuration,
      startedAt: new Date().toISOString(),
      stepsCompleted: evalResult.steps.filter((s) => s.status === 'Completed').length,
      totalSteps: wf.nodes.length,
      summary: evalResult.summary,
      steps: evalResult.steps,
    };
    wf.runsTotal += 1;
    wf.runsSuccess += 1;
    wf.lastRunAt = execution.startedAt;
    store.executions.unshift(execution);
    storeSaver();
    res.json({ workflow: wf, execution });
  });

  // Google Drive Watch Push Notifications webhook (triggers immediate incremental Changes API sync; polling stays as fallback)
  app.post('/api/v1/drive/watch/webhook', async (req, res) => {
    const channelToken = String(req.headers['x-goog-channel-token'] || '');
    const resourceState = String(req.headers['x-goog-resource-state'] || '');
    const expectedSecret = process.env.GOOGLE_DRIVE_WEBHOOK_SECRET;
    if (expectedSecret && channelToken !== expectedSecret) {
      return res.status(401).json({ error: 'Invalid Drive watch channel token.' });
    }
    if (resourceState === 'sync') {
      return res.status(200).json({ ok: true, state: 'sync' });
    }
    const tenantId = typeof req.query.tenantId === 'string' && req.query.tenantId.trim()
      ? req.query.tenantId.trim()
      : channelToken.startsWith('tenant:')
        ? channelToken.slice(7).split(':')[0]
        : '';
    if (!tenantId) {
      return res.status(202).json({ ok: true, ignored: 'missing_tenant' });
    }
    try {
      const result = await syncDriveChangesForTenant({ tenantId });
      res.status(200).json({ ok: result.ok, imported: result.imported, updated: result.updated, trashed: result.trashed });
    } catch (err) {
      res.status(200).json({ ok: false, error: err instanceof Error ? err.message : 'sync_error' });
    }
  });

  // ==================== GHL-CLASS WORKFLOW GRAPH ENGINE v2 (AUTOMATION 2.0) ====================

  app.get('/api/v1/workflows/v2/capabilities', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const evList = listRegisteredEvents({ tenantId: auth.tenantId, includeUnavailable: true });
    const capabilities = buildCapabilityCatalog({
      store,
      tenantId: auth.tenantId,
      permissions: auth.permissions,
      events: evList.events,
    });
    res.json({ capabilities });
  });

  app.get('/api/v1/workflows/v2/dlq', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const auth = req.auth!;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
    res.json({ executions: listDeadLetterExecutions(auth.tenantId, limit) });
  });

  app.post('/api/v1/workflows/v2/executions/:execId/replay', requireAuth, requirePermission('workflows:manage'), async (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const { fromNodeId } = (req.body || {}) as { fromNodeId?: string };
    try {
      const exec = await replayWorkflowExecution(
        req.params.execId,
        {
          store,
          tenantId: auth.tenantId,
          userPermissions: auth.permissions,
          saveStore: storeSaver,
          auditLogger,
          outgoingDispatcher,
          onEmitDomainEvent: (eventName, payload, idempotencyKey) => {
            publishEvent(store, {
              eventName,
              tenantId: auth.tenantId,
              idempotencyKey,
              source: 'crm',
              origin: 'workflow',
              actor: { type: 'automation' },
              payload,
            }, { saveStore: storeSaver });
          },
        },
        { fromNodeId }
      );
      if (!exec) return res.status(404).json({ error: 'Execution or target node not found.' });
      res.json({ execution: exec });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to replay execution.' });
    }
  });

  app.get('/api/v1/workflows/v2/:id/explain', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const auth = req.auth!;
    const wf = storeGetter().workflows.find((w) => w.id === req.params.id && w.tenantId === auth.tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    res.json({ report: explainWorkflowGraph(wf) });
  });

  app.get('/api/v1/workflows/v2/accounts', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const auth = req.auth!;
    res.json({ accounts: listWorkflowConnectedAccounts(storeGetter(), auth.tenantId) });
  });

  app.get('/api/v1/workflows/v2/actions', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const category = typeof req.query.category === 'string' && req.query.category ? (req.query.category as any) : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const availability = typeof req.query.availability === 'string' && req.query.availability ? (req.query.availability as any) : undefined;
    const baseActions = listWorkflowActions({ category, search });
    const enriched = enrichWorkflowActionsForTenant(baseActions, auth.tenantId, store);
    const filtered = availability ? enriched.filter((a) => a.availability === availability) : enriched;
    res.json({
      actions: filtered,
      connectedAccounts: listWorkflowConnectedAccounts(store, auth.tenantId),
    });
  });

  app.post('/api/v1/workflows/v2/actions/:actionId/test', requireAuth, requirePermission('workflows:manage'), async (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const { params, contactId, conversationId, testMode, variables } = (req.body || {}) as {
      params?: Record<string, unknown>;
      contactId?: string;
      conversationId?: string;
      testMode?: boolean;
      variables?: Record<string, unknown>;
    };
    try {
      const result = await executeWorkflowAction(req.params.actionId, params || {}, {
        store,
        tenantId: auth.tenantId,
        workflowId: 'action_test',
        executionId: `atest_${Date.now()}`,
        contactId,
        conversationId,
        userPermissions: auth.permissions,
        variables: variables || {},
        testMode: testMode !== false,
        saveStore: storeSaver,
        auditLogger,
        outgoingDispatcher,
        onTriggerAIResponse: async (convId, promptOverride) => {
          const conv = store.conversations.find((c) => c.id === convId && c.tenantId === auth.tenantId);
          if (!conv) return { ok: false, error: 'Conversation not found.' };
          const aiRes = await runConversationAIPipeline({
            store,
            tenantId: auth.tenantId,
            conversation: conv,
            userMessageOverride: promptOverride,
            dispatchReply: false,
            userPermissions: auth.permissions,
            outgoingDispatcher,
            saveStore: storeSaver,
            auditLogger,
          });
          return {
            ok: aiRes.log.status !== 'failed',
            error: aiRes.log.errorMessage,
            output: { reply: aiRes.reply || '', status: aiRes.log.status },
          };
        },
      });
      res.json({ result });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Workflow action test failed.' });
    }
  });

  app.get('/api/v1/workflows/v2/variables', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const workflowId = typeof req.query.workflowId === 'string' ? req.query.workflowId : undefined;
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : undefined;
    const wf = workflowId ? store.workflows.find((w) => w.id === workflowId && w.tenantId === auth.tenantId) : undefined;
    if (wf && !wf.graph) {
      getWorkflowGraph(wf);
      storeSaver();
    }
    const variables = getContextualVariables({
      store,
      tenantId: auth.tenantId,
      workflow: wf,
      graph: wf?.graph,
      currentNodeId: nodeId,
    });
    res.json({ variables });
  });

  app.get('/api/v1/workflows/v2/executions', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const auth = req.auth!;
    const workflowId = typeof req.query.workflowId === 'string' ? req.query.workflowId : undefined;
    res.json({
      executions: listDurableExecutions(auth.tenantId, { workflowId, limit: 150 }),
      migrationBackups: listMigrationBackups(auth.tenantId),
    });
  });

  app.get('/api/v1/workflows/v2/executions/:execId', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const exec = getDurableExecution(req.auth!.tenantId, req.params.execId);
    if (!exec) return res.status(404).json({ error: 'Execution not found.' });
    res.json({ execution: exec });
  });

  app.post('/api/v1/workflows/v2/executions/:execId/pause', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const exec = pauseWorkflowExecution(req.auth!.tenantId, req.params.execId);
    if (!exec) return res.status(404).json({ error: 'Running or waiting execution not found.' });
    res.json({ execution: exec });
  });

  app.post('/api/v1/workflows/v2/executions/:execId/resume', requireAuth, requirePermission('workflows:manage'), async (req, res) => {
    const auth = req.auth!;
    try {
      const exec = await resumeWorkflowExecution(req.params.execId, {
        store: storeGetter(),
        tenantId: auth.tenantId,
        userPermissions: auth.permissions,
        saveStore: storeSaver,
        auditLogger,
        outgoingDispatcher,
      });
      if (!exec) return res.status(404).json({ error: 'Paused execution not found.' });
      res.json({ execution: exec });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to resume workflow execution.' });
    }
  });

  app.post('/api/v1/workflows/v2/executions/:execId/cancel', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const exec = cancelWorkflowExecution(req.auth!.tenantId, req.params.execId);
    if (!exec) return res.status(404).json({ error: 'Active execution not found.' });
    res.json({ execution: exec });
  });

  app.post('/api/v1/workflows/v2/resume-due', requireAuth, requirePermission('workflows:manage'), async (req, res) => {
    const auth = req.auth!;
    try {
      const summary = await resumeDueWorkflowExecutions({
        store: storeGetter(),
        tenantId: auth.tenantId,
        userPermissions: auth.permissions,
        saveStore: storeSaver,
        auditLogger,
        outgoingDispatcher,
      });
      res.json(summary);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to resume due workflow executions.' });
    }
  });

  app.get('/api/v1/workflows/v2/:id/graph', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === auth.tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    const hadGraph = Boolean(wf.graph);
    const graph = getWorkflowGraph(wf);
    if (!hadGraph) storeSaver();
    res.json({
      workflow: wf,
      graph,
      migrated: !hadGraph,
      versions: listWorkflowVersions(wf.id),
    });
  });

  app.put('/api/v1/workflows/v2/:id/graph', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === auth.tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    const { graph, name, description } = (req.body || {}) as {
      graph?: any;
      name?: string;
      description?: string;
    };
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      return res.status(400).json({ error: 'Valid graph { nodes, edges } is required.' });
    }
    if (name?.trim()) wf.name = name.trim();
    if (description !== undefined) wf.description = description;
    saveWorkflowGraphDraft(wf, graph, auth.name);
    storeSaver();
    auditLogger(auth.tenantId, auth.name, `Saved workflow draft graph ${wf.name} v${wf.version}`, 'workflow', wf.id);
    res.json({ workflow: wf, graph: wf.graph, versions: listWorkflowVersions(wf.id) });
  });

  app.post('/api/v1/workflows/v2/:id/validate', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === auth.tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    const graph = req.body?.graph || getWorkflowGraph(wf);
    res.json(validateWorkflowGraph(graph, { userPermissions: auth.permissions }));
  });

  app.post('/api/v1/workflows/v2/:id/publish', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === auth.tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    const graph = getWorkflowGraph(wf);
    const validation = validateWorkflowGraph(graph, { userPermissions: auth.permissions });
    if (!validation.valid) {
      return res.status(400).json({ error: 'Workflow validation failed before publish.', validation });
    }
    if (wf.status !== 'active') {
      const wfCheck = canConsumeResource(store, auth.tenantId, 'activeWorkflows');
      if (!wfCheck.allowed) {
        return res.status(wfCheck.statusCode).json({
          error: wfCheck.message,
          code: wfCheck.code,
          resource: wfCheck.resource,
          used: wfCheck.used,
          limit: wfCheck.limit,
          planId: wfCheck.planId,
        });
      }
    }
    const snapshot = publishWorkflowVersion(wf, auth.name, req.body?.note);
    storeSaver();
    auditLogger(auth.tenantId, auth.name, `Published workflow ${wf.name} v${snapshot.version}`, 'workflow', wf.id);
    res.json({ workflow: wf, snapshot, versions: listWorkflowVersions(wf.id) });
  });

  app.get('/api/v1/workflows/v2/:id/versions', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === req.auth!.tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    res.json({ versions: listWorkflowVersions(wf.id) });
  });

  app.post('/api/v1/workflows/v2/:id/versions/:version/restore', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === auth.tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    const ver = Number(req.params.version);
    const restored = restoreWorkflowVersionAsDraft(wf, ver, auth.name);
    if (!restored) return res.status(404).json({ error: 'Version not found.' });
    storeSaver();
    auditLogger(auth.tenantId, auth.name, `Restored workflow ${wf.name} v${ver} as draft`, 'workflow', wf.id);
    res.json({ workflow: wf, graph: wf.graph, versions: listWorkflowVersions(wf.id) });
  });

  app.post('/api/v1/workflows/v2/:id/test', requireAuth, requirePermission('workflows:manage'), async (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === auth.tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    const { contactId, triggerEvent, payload } = (req.body || {}) as {
      contactId?: string;
      triggerEvent?: string;
      payload?: Record<string, unknown>;
    };
    try {
      const execution = await startWorkflowGraphExecution({
        workflow: wf,
        triggerEvent: triggerEvent || wf.triggerType,
        triggerPayload: payload || {},
        contactId,
        testMode: true, // NEVER sends real customer messages!
        deps: {
          store,
          tenantId: auth.tenantId,
          userPermissions: auth.permissions,
          saveStore: storeSaver,
          auditLogger,
          outgoingDispatcher,
        },
      });
      res.json({ execution });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Workflow test run failed.' });
    }
  });

  // ==================== UNIVERSAL EVENT REGISTRY & CUSTOM WEBHOOK TRIGGERS ====================

  app.get('/api/v1/automation/events', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const auth = req.auth!;
    const { category, search, channel, includeUnavailable } = req.query as Record<string, string | undefined>;
    const result = listRegisteredEvents({
      tenantId: auth.tenantId,
      category,
      search,
      channel,
      includeUnavailable: includeUnavailable !== 'false',
      permissions: auth.permissions,
    });
    res.json({
      categories: TRIGGER_LIBRARY_CATEGORIES,
      events: result.events,
      categoryCounts: result.categoryCounts,
    });
  });

  app.get('/api/v1/automation/events/:eventId', requireAuth, requirePermission('workflows:read'), (req, res) => {
    const ev = getRegisteredEvent(req.params.eventId, req.auth!.tenantId);
    if (!ev) return res.status(404).json({ error: 'Event not found in registry.' });
    res.json({ event: ev });
  });

  app.post('/api/v1/automation/events/register', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const body = req.body as {
      eventId?: string;
      displayName?: string;
      description?: string;
      category?: string;
      examplePayload?: Record<string, unknown>;
      payloadFields?: Array<{ path: string; label: string; type: any; example?: unknown }>;
      schemaVersion?: string;
    };
    if (!body.eventId?.trim() || !body.displayName?.trim()) {
      return res.status(400).json({ error: 'eventId and displayName are required.' });
    }
    try {
      const example =
        body.examplePayload && typeof body.examplePayload === 'object' && !Array.isArray(body.examplePayload)
          ? body.examplePayload
          : {};
      const inferred = inferPayloadSchema(example, 'custom');
      const registered = registerEvent({
        eventId: body.eventId.trim(),
        category: (TRIGGER_LIBRARY_CATEGORIES.includes(body.category as any) && body.category !== 'All Events'
          ? body.category
          : 'Custom Events') as any,
        displayName: body.displayName.trim(),
        description: body.description?.trim() || 'Custom tenant-registered automation event.',
        payloadFields:
          Array.isArray(body.payloadFields) && body.payloadFields.length > 0
            ? body.payloadFields.map((f) => ({
                ...f,
                supportedOperators: getOperatorsForFieldType(f.type || 'string'),
              }))
            : inferred,
        supportedChannels: ['custom'],
        available: true,
        source: 'custom_module',
        tenantScope: 'tenant',
        tenantId: auth.tenantId,
        requiredPermissions: ['workflows:read'],
        schemaVersion: body.schemaVersion || '1.0',
        examplePayload: example,
        isCustom: true,
      });
      auditLogger(auth.tenantId, auth.name, `Registered custom event ${registered.eventId}`, 'event_schema', registered.eventId);
      res.status(201).json({ event: registered });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid event definition.' });
    }
  });

  app.delete('/api/v1/automation/events/:eventId', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const ok = removeTenantCustomEvent(req.auth!.tenantId, req.params.eventId);
    if (!ok) return res.status(404).json({ error: 'Custom event not found.' });
    res.json({ deleted: true });
  });

  app.post('/api/v1/automation/events/publish', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const body = req.body as {
      eventName?: string;
      idempotencyKey?: string;
      origin?: any;
      payload?: Record<string, unknown>;
    };
    if (!body.eventName?.trim()) {
      return res.status(400).json({ error: 'eventName is required.' });
    }
    if (body.payload !== undefined && (!body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload))) {
      return res.status(400).json({ error: 'payload must be a JSON object.' });
    }
    const result = publishEvent(
      store,
      {
        eventName: body.eventName.trim(),
        tenantId: auth.tenantId,
        idempotencyKey: body.idempotencyKey,
        source: 'api',
        origin: body.origin || 'external',
        actor: { id: auth.id, name: auth.name, type: 'employee' },
        payload: body.payload || {},
      },
      { saveStore: storeSaver }
    );
    res.json({ result });
  });

  // Custom Webhook Triggers Management (tenant-scoped, secrets NEVER returned after create/rotate)
  app.get('/api/v1/automation/webhooks', requireAuth, requirePermission('workflows:read'), (req, res) => {
    res.json({ webhooks: listWebhookTriggers(req.auth!.tenantId) });
  });

  app.post('/api/v1/automation/webhooks', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    try {
      const created = createWebhookTrigger(auth.tenantId, req.body || {});
      auditLogger(auth.tenantId, auth.name, `Created webhook trigger ${created.trigger.name}`, 'webhook_trigger', created.trigger.id);
      res.status(201).json({ webhook: created.trigger, secret: created.secretOnce });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create webhook trigger.' });
    }
  });

  app.patch('/api/v1/automation/webhooks/:id', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const updated = updateWebhookTrigger(req.auth!.tenantId, req.params.id, req.body || {});
    if (!updated) return res.status(404).json({ error: 'Webhook trigger not found.' });
    res.json({ webhook: updated });
  });

  app.post('/api/v1/automation/webhooks/:id/rotate-secret', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const auth = req.auth!;
    const rotated = rotateWebhookSecret(auth.tenantId, req.params.id);
    if (!rotated) return res.status(404).json({ error: 'Webhook trigger not found.' });
    auditLogger(auth.tenantId, auth.name, `Rotated secret for webhook ${rotated.trigger.name}`, 'webhook_trigger', rotated.trigger.id);
    res.json({ webhook: rotated.trigger, secret: rotated.secretOnce });
  });

  app.delete('/api/v1/automation/webhooks/:id', requireAuth, requirePermission('workflows:manage'), (req, res) => {
    const ok = deleteWebhookTrigger(req.auth!.tenantId, req.params.id);
    if (!ok) return res.status(404).json({ error: 'Webhook trigger not found.' });
    res.json({ deleted: true });
  });

  app.get('/api/v1/automation/webhooks/:id/logs', requireAuth, requirePermission('workflows:read'), (req, res) => {
    res.json({ logs: getWebhookDeliveryLogs(req.auth!.tenantId, req.params.id) });
  });

  // Public Authenticated Webhook Ingest Endpoint (raw bytes for exact HMAC-SHA256 verification)
  app.post(
    '/api/v1/webhooks/triggers/:webhookKey',
    express.raw({ type: '*/*', limit: '512kb' }),
    (req, res) => {
      const store = storeGetter();
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body.toString('utf8')
        : typeof req.body === 'string'
          ? req.body
          : JSON.stringify(req.body || {});
      const outcome = handleWebhookTriggerDelivery(
        store,
        {
          webhookKey: req.params.webhookKey,
          rawBody,
          headers: req.headers,
          sourceIp: req.ip || req.socket?.remoteAddress || 'unknown',
        },
        storeSaver
      );
      res.status(outcome.httpStatus).json(outcome.body);
    }
  );

  app.post(
    '/api/v1/workflows/:id/dispatch-message',
    requireAuth,
    requirePermission('workflows:manage'),
    requirePermission('messages:send'),
    async (req, res) => {
      const tenantId = req.auth!.tenantId;
      const store = storeGetter();
      const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === tenantId);
      if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
      const { conversationId, content, idempotencyKey, workflowExecutionId } = req.body as {
        conversationId?: string;
        content?: string;
        idempotencyKey?: string;
        workflowExecutionId?: string;
      };
      if (!conversationId || !content?.trim()) {
        return res.status(400).json({ error: 'conversationId and content are required.' });
      }
      const conv = store.conversations.find((c) => c.id === conversationId && c.tenantId === tenantId);
      if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

      const dispatched = await outgoingDispatcher.enqueueAndWait({
        tenantId,
        conversationId: conv.id,
        content: content.trim(),
        origin: 'workflow',
        senderType: 'agent',
        senderName: wf.name,
        workflowId: wf.id,
        workflowExecutionId: workflowExecutionId || `ex_wf_${Date.now()}`,
        idempotencyKey: idempotencyKey || undefined,
      });
      res.status(201).json({
        message: dispatched.message,
        queueEntry: dispatched.queueEntry,
        conversation: dispatched.conversation,
        deduplicated: dispatched.deduplicated,
        deliveryError: dispatched.deliveryError,
      });
    }
  );

  // ==================== AI PROVIDERS, AGENTS, KNOWLEDGE & REPLY ENDPOINTS ====================

  app.get('/api/v1/ai/providers', requireAuth, requirePermission('ai:read'), (req, res) => {
    res.json({ providers: ensureAIProviders(req.auth!.tenantId) });
  });

  app.post('/api/v1/ai/providers', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    ensureAIProviders(tenantId);
    const { name, provider, envVarName, baseUrl, models } = req.body as Partial<AIProviderConfig>;
    if (!name?.trim() || !provider) {
      return res.status(400).json({ error: 'Provider name and type are required.' });
    }
    const safeEnv = (envVarName || 'CUSTOM_AI_API_KEY').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{2,64}$/.test(safeEnv)) {
      return res
        .status(400)
        .json({ error: 'Environment variable name must use uppercase letters, numbers, and underscores.' });
    }
    const cleanModels =
      Array.isArray(models) && models.length > 0
        ? models.map((m) => String(m).trim()).filter(Boolean)
        : [...(DEFAULT_PROVIDER_MODELS[provider] || ['custom-agent-v1'])];

    const created: AIProviderConfig = {
      id: `prov_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      tenantId,
      name: name.trim(),
      provider,
      envVarName: safeEnv,
      baseUrl: baseUrl?.trim() || undefined,
      models: cleanModels,
      isDefault: false,
      createdAt: new Date().toISOString(),
    };
    if (!Array.isArray(store.aiProviders)) store.aiProviders = [];
    store.aiProviders.push(created);
    auditLogger(tenantId, auth.name, `Added AI provider connection "${created.name}" (${safeEnv})`, 'ai_provider', created.id);
    storeSaver();
    res.status(201).json({
      provider: { ...created, configured: Boolean(process.env[created.envVarName]?.trim()) },
    });
  });

  app.delete('/api/v1/ai/providers/:id', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const target = (store.aiProviders || []).find((p) => p.id === req.params.id && p.tenantId === tenantId);
    if (!target) return res.status(404).json({ error: 'Provider not found.' });
    if (target.isDefault) return res.status(400).json({ error: 'Default Gemini provider cannot be removed.' });
    store.aiProviders = (store.aiProviders || []).filter((p) => p.id !== target.id);
    auditLogger(tenantId, auth.name, `Removed AI provider "${target.name}"`, 'ai_provider', target.id);
    storeSaver();
    res.json({ deleted: true });
  });

  app.post('/api/v1/ai/agents', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const tenant = store.tenants.find((t) => t.id === tenantId)!;
    const maxActions = getPlanActionLimit(tenant.plan, tenant.aiActionLimit);
    const body = req.body as Partial<AIAgent>;
    if (!body.name?.trim()) return res.status(400).json({ error: 'Agent name is required.' });
    if (body.providerId) {
      const ownsProvider = (store.aiProviders || []).some(
        (p) => p.id === body.providerId && p.tenantId === tenantId
      );
      if (!ownsProvider) {
        return res.status(400).json({ error: 'Selected AI provider does not belong to this workspace.' });
      }
    }
    const promptText = body.systemPrompt || '';
    const promptWordsCount = countWords(promptText);
    const promptCheck = canConsumeResource(store, tenantId, 'aiSystemPromptWords', {
      absoluteValue: promptWordsCount,
    });
    if (!promptCheck.allowed) {
      return res.status(promptCheck.statusCode).json({
        error: promptCheck.message,
        code: promptCheck.code,
        resource: promptCheck.resource,
        used: promptCheck.used,
        limit: promptCheck.limit,
        planId: promptCheck.planId,
      });
    }
    if (body.handoffRules !== undefined && countWords(body.handoffRules) > MAX_HANDOFF_RULES_WORDS) {
      return res.status(400).json({
        error: `Handover rules exceed the ${MAX_HANDOFF_RULES_WORDS} word limit.`,
      });
    }
    const actionsCount = Array.isArray(body.allowedActions) ? body.allowedActions.length : 0;
    const actionsCheck = canConsumeResource(store, tenantId, 'aiActions', {
      absoluteValue: actionsCount,
    });
    if (!actionsCheck.allowed) {
      return res.status(actionsCheck.statusCode).json({
        error: actionsCheck.message,
        code: actionsCheck.code,
        resource: actionsCheck.resource,
        used: actionsCheck.used,
        limit: actionsCheck.limit,
        planId: actionsCheck.planId,
      });
    }
    const actions = Array.isArray(body.allowedActions) ? body.allowedActions.slice(0, maxActions) : [];
    const agent: AIAgent = {
      id: `ag_${Date.now()}`,
      tenantId,
      name: body.name.trim(),
      description: body.description?.trim() || 'Custom AI agent.',
      providerId: body.providerId,
      provider: body.provider || 'Google Gemini',
      model: body.model?.trim() || 'gemini-helium',
      systemPrompt: promptText || `You are a helpful sales and support assistant for ${tenant.name}.`,
      responseLanguage: body.responseLanguage || 'Auto (Match Customer)',
      confidenceThreshold: typeof body.confidenceThreshold === 'number' ? body.confidenceThreshold : 0.78,
      handoffRules: typeof body.handoffRules === 'string' ? body.handoffRules : '',
      groupPolicy: isValidGroupPolicy(body.groupPolicy) ? body.groupPolicy : 'live_reply',
      allowedActions: actions,
      operatingSchedule: body.operatingSchedule || '24/7',
      status:
        body.status === 'paused' || body.status === 'disabled' || body.status === 'active'
          ? body.status
          : 'active',
      totalRuns: 0,
      resolutionRate: 0,
      handoffs: 0,
    };
    store.aiAgents.push(agent);
    auditLogger(tenantId, auth.name, `Created AI Agent ${agent.name} (${agent.model})`, 'ai_agent', agent.id);
    storeSaver();
    res.status(201).json({ agent });
  });

  app.patch('/api/v1/ai/agents/:id', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const tenant = store.tenants.find((t) => t.id === tenantId)!;
    const maxActions = getPlanActionLimit(tenant.plan, tenant.aiActionLimit);
    const agent = store.aiAgents.find((a) => a.id === req.params.id && a.tenantId === tenantId);
    if (!agent) return res.status(404).json({ error: 'AI Agent not found.' });
    const body = req.body as Partial<AIAgent>;
    if (body.systemPrompt !== undefined) {
      const nextWords = countWords(body.systemPrompt);
      const prevWords = countWords(agent.systemPrompt || '');
      const promptCheck = canConsumeResource(store, tenantId, 'aiSystemPromptWords', {
        absoluteValue: nextWords,
        previousValue: prevWords,
      });
      if (!promptCheck.allowed) {
        return res.status(promptCheck.statusCode).json({
          error: promptCheck.message,
          code: promptCheck.code,
          resource: promptCheck.resource,
          used: promptCheck.used,
          limit: promptCheck.limit,
          planId: promptCheck.planId,
        });
      }
    }
    if (body.handoffRules !== undefined && countWords(body.handoffRules) > MAX_HANDOFF_RULES_WORDS) {
      return res.status(400).json({
        error: `Handover rules exceed the ${MAX_HANDOFF_RULES_WORDS} word limit.`,
      });
    }
    if (Array.isArray(body.allowedActions)) {
      const actionsCheck = canConsumeResource(store, tenantId, 'aiActions', {
        absoluteValue: body.allowedActions.length,
        previousValue: (agent.allowedActions || []).length,
      });
      if (!actionsCheck.allowed) {
        return res.status(actionsCheck.statusCode).json({
          error: actionsCheck.message,
          code: actionsCheck.code,
          resource: actionsCheck.resource,
          used: actionsCheck.used,
          limit: actionsCheck.limit,
          planId: actionsCheck.planId,
        });
      }
    }
    if (body.name?.trim()) agent.name = body.name.trim();
    if (body.description !== undefined) agent.description = body.description;
    if (body.providerId !== undefined) agent.providerId = body.providerId;
    if (body.provider) agent.provider = body.provider;
    if (body.model?.trim()) agent.model = body.model.trim();
    if (body.systemPrompt !== undefined) agent.systemPrompt = body.systemPrompt;
    if (body.responseLanguage) agent.responseLanguage = body.responseLanguage;
    if (typeof body.confidenceThreshold === 'number') agent.confidenceThreshold = body.confidenceThreshold;
    if (body.handoffRules !== undefined) agent.handoffRules = body.handoffRules;
    if (body.groupPolicy !== undefined) {
      if (!isValidGroupPolicy(body.groupPolicy)) {
        return res.status(400).json({
          error: 'Invalid groupPolicy. Must be one of: disabled, monitor_only, mention_only, direct_question, live_reply.',
        });
      }
      agent.groupPolicy = body.groupPolicy;
    }
    if (Array.isArray(body.allowedActions)) agent.allowedActions = body.allowedActions;
    if (body.status !== undefined) {
      if (body.status !== 'active' && body.status !== 'paused' && body.status !== 'disabled') {
        return res.status(400).json({ error: 'Invalid status. Must be active, paused, or disabled.' });
      }
      agent.status = body.status;
    }
    if (body.operatingSchedule) agent.operatingSchedule = body.operatingSchedule;
    auditLogger(tenantId, auth.name, `Updated AI Agent ${agent.name} (${agent.status})`, 'ai_agent', agent.id);
    storeSaver();
    res.json({ agent });
  });

  app.delete('/api/v1/ai/agents/:id', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const tenantAgents = store.aiAgents.filter((a) => a.tenantId === tenantId);
    const exists = tenantAgents.some((a) => a.id === req.params.id);
    if (!exists) return res.status(404).json({ error: 'AI Agent not found.' });
    if (tenantAgents.length <= 1) {
      return res.status(400).json({ error: 'Keep at least one AI agent in the workspace.' });
    }
    store.aiAgents = store.aiAgents.filter((a) => !(a.id === req.params.id && a.tenantId === tenantId));
    storeSaver();
    res.json({ deleted: true });
  });

  app.post('/api/v1/knowledge', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const { name, sourceType, content } = req.body as Partial<KnowledgeDocument>;
    if (!name?.trim() || !content?.trim()) {
      return res.status(400).json({ error: 'Title and content are required.' });
    }
    const doc: KnowledgeDocument = {
      id: `kb_${Date.now()}`,
      tenantId,
      name: name.trim(),
      sourceType: sourceType || 'Manual Text',
      content: content.trim(),
      chunksCount: Math.max(1, Math.ceil(content.trim().length / 320)),
      processingStatus: 'indexed',
      updatedAt: new Date().toISOString(),
    };
    store.knowledgeDocs.unshift(doc);
    auditLogger(tenantId, auth.name, `Added knowledge source ${doc.name}`, 'knowledge', doc.id);
    storeSaver();
    res.status(201).json({ doc });
  });

  app.delete('/api/v1/knowledge/:id', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const idx = store.knowledgeDocs.findIndex((d) => d.id === req.params.id && d.tenantId === tenantId);
    if (idx === -1) return res.status(404).json({ error: 'Knowledge document not found.' });
    const [removed] = store.knowledgeDocs.splice(idx, 1);
    if (removed?.structuredDatasetId) {
      deleteStructuredDataset(tenantId, removed.structuredDatasetId);
    }
    storeSaver();
    res.json({ deleted: true });
  });

  // ==================== REBUILT GHL-STYLE AI ENGINE (v2) ====================

  app.get('/api/v1/ai/v2/providers', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const auth = req.auth!;
    res.json({ providers: listTenantProviders(auth.tenantId) });
  });

  app.post('/api/v1/ai/v2/providers', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const auth = req.auth!;
    const body = req.body as {
      name?: string;
      adapterType?: 'openai_compatible' | 'google_gemini' | 'anthropic';
      providerLabel?: string;
      apiKey?: string;
      baseUrl?: string;
      organizationId?: string;
      projectId?: string;
      isDefault?: boolean;
      defaultModel?: string;
      discoveredModels?: import('../src/types.ts').AIDiscoveredModel[];
      workingModelsCount?: number;
      status?: import('../src/types.ts').AIProviderStatus;
      temperature?: number;
      maxOutputTokens?: number;
      timeoutMs?: number;
      streamingEnabled?: boolean;
    };
    try {
      const adapterType =
        body.adapterType === 'google_gemini' || body.adapterType === 'anthropic'
          ? body.adapterType
          : 'openai_compatible';
      const fallbackName =
        adapterType === 'google_gemini'
          ? 'Google Gemini'
          : adapterType === 'anthropic'
            ? 'Anthropic Claude'
            : 'OpenAI-Compatible';
      const created = createAIProviderRecord(auth.tenantId, {
        name: (body.name || '').trim() || fallbackName,
        adapterType,
        providerLabel: body.providerLabel,
        apiKey: body.apiKey || '',
        baseUrl: body.baseUrl,
        organizationId: body.organizationId,
        projectId: body.projectId,
        isDefault: body.isDefault,
        defaultModel: body.defaultModel,
        discoveredModels: Array.isArray(body.discoveredModels) ? body.discoveredModels : undefined,
        workingModelsCount: typeof body.workingModelsCount === 'number' ? body.workingModelsCount : undefined,
        status: body.status,
        temperature: body.temperature,
        maxOutputTokens: body.maxOutputTokens,
        timeoutMs: body.timeoutMs,
        streamingEnabled: body.streamingEnabled,
      });
      auditLogger(auth.tenantId, auth.name, `Added AI provider "${created.name}" (${created.adapterType})`, 'ai_provider', created.id);
      res.status(201).json({ provider: created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create provider.' });
    }
  });

  app.patch('/api/v1/ai/v2/providers/:id', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const auth = req.auth!;
    const updated = updateAIProviderRecord(auth.tenantId, req.params.id, req.body || {});
    if (!updated) return res.status(404).json({ error: 'Provider not found.' });
    auditLogger(auth.tenantId, auth.name, `Updated AI provider "${updated.name}"`, 'ai_provider', updated.id);
    res.json({ provider: updated });
  });

  app.delete('/api/v1/ai/v2/providers/:id', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const auth = req.auth!;
    const ok = deleteAIProviderRecord(auth.tenantId, req.params.id);
    if (!ok) return res.status(404).json({ error: 'Provider not found.' });
    auditLogger(auth.tenantId, auth.name, `Deleted AI provider ${req.params.id}`, 'ai_provider', req.params.id);
    res.json({ deleted: true });
  });

  app.post('/api/v1/ai/v2/providers/probe-key', requireAuth, requirePermission('ai:manage'), async (req, res) => {
    const body = (req.body || {}) as {
      adapterType?: 'openai_compatible' | 'google_gemini' | 'anthropic';
      apiKey?: string;
      baseUrl?: string;
      organizationId?: string;
      projectId?: string;
      timeoutMs?: number;
      verifyModels?: boolean;
    };
    const { sanitizeApiKey } = await import('../src/lib/aiModelPricing.ts');
    const apiKey = sanitizeApiKey(body.apiKey || '');
    if (!apiKey) {
      return res.status(400).json({ ok: false, error: 'API key is required.' });
    }
    const adapterType =
      body.adapterType === 'google_gemini' || body.adapterType === 'anthropic'
        ? body.adapterType
        : 'openai_compatible';
    const timeoutMs =
      typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
        ? Math.min(60_000, Math.max(3_000, body.timeoutMs))
        : 20_000;
    try {
      const probe = await verifyAndDiscoverModels(
        {
          adapterType,
          apiKey,
          baseUrl: body.baseUrl?.trim() || undefined,
          organizationId: body.organizationId?.trim() || undefined,
          projectId: body.projectId?.trim() || undefined,
        },
        {
          timeoutMs,
          verifyModels: body.verifyModels !== false,
        }
      );
      res.json(probe);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'API key probe failed.';
      const msg = apiKey.length >= 6 ? rawMsg.split(apiKey).join('[REDACTED]') : rawMsg;
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.post('/api/v1/ai/v2/providers/:id/test', requireAuth, requirePermission('ai:manage'), async (req, res) => {
    const auth = req.auth!;
    const resolved = resolveProviderCredentials(auth.tenantId, req.params.id);
    if (!resolved) return res.status(404).json({ error: 'Provider credentials not found or disabled.' });
    try {
      const verifyModels = req.body?.verifyModels !== false;
      const result = await testProviderConnection(resolved.credentials, resolved.provider.timeoutMs, { verifyModels });
      const rec = getStoredProvider(auth.tenantId, req.params.id);
      const firstWorking = result.models.find((m) => m.working === true || m.availabilityStatus === 'working');
      const currentStillWorking = rec?.defaultModel
        ? result.models.some((m) => m.id === rec.defaultModel && m.availabilityStatus !== 'unavailable' && m.availabilityStatus !== 'non_chat')
        : false;
      const updated = updateAIProviderRecord(auth.tenantId, req.params.id, {
        adapterType: result.detectedAdapterType || resolved.provider.adapterType,
        discoveredModels: result.models,
        workingModelsCount: result.workingModelsCount,
        supportsModelDiscovery: true,
        defaultModel: (currentStillWorking ? rec?.defaultModel : firstWorking?.id) || rec?.defaultModel || result.models[0]?.id,
        status: 'connected',
        lastTestedAt: new Date().toISOString(),
        lastError: null,
      });
      res.json({ ok: true, result, provider: updated });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Connection test failed.';
      const apiKey = resolved.credentials.apiKey;
      const msg = apiKey && apiKey.length >= 6 ? rawMsg.split(apiKey).join('[REDACTED]') : rawMsg;
      const updated = updateAIProviderRecord(auth.tenantId, req.params.id, {
        status: 'error',
        lastTestedAt: new Date().toISOString(),
        lastError: msg,
      });
      res.status(400).json({ ok: false, error: msg, provider: updated });
    }
  });

  app.post('/api/v1/ai/v2/providers/:id/discover-models', requireAuth, requirePermission('ai:manage'), async (req, res) => {
    const auth = req.auth!;
    const resolved = resolveProviderCredentials(auth.tenantId, req.params.id);
    if (!resolved) return res.status(404).json({ error: 'Provider credentials not found or disabled.' });
    try {
      const verifyWorking = req.body?.verifyWorking !== false;
      const discovered = verifyWorking
        ? await verifyAndDiscoverModels(resolved.credentials, {
            timeoutMs: resolved.provider.timeoutMs,
            verifyModels: true,
          })
        : await discoverModelsFromProvider(resolved.credentials, resolved.provider.timeoutMs).then((d) => ({
            ...d,
            totalDiscovered: d.models.length,
            chatModelsCount: d.models.filter((m) => m.availabilityStatus !== 'non_chat').length,
            workingModelsCount: d.models.filter((m) => m.availabilityStatus !== 'non_chat').length,
          }));
      const rec = getStoredProvider(auth.tenantId, req.params.id);
      const firstWorking = discovered.models.find((m) => m.working === true || m.availabilityStatus !== 'non_chat');
      const updated = updateAIProviderRecord(auth.tenantId, req.params.id, {
        discoveredModels: discovered.models,
        workingModelsCount: discovered.workingModelsCount,
        supportsModelDiscovery: discovered.supportsDiscovery,
        defaultModel: rec?.defaultModel || firstWorking?.id || discovered.models[0]?.id,
        status: 'connected',
        lastTestedAt: new Date().toISOString(),
        lastError: null,
      });
      res.json({
        models: discovered.models,
        workingModelsCount: discovered.workingModelsCount,
        chatModelsCount: discovered.chatModelsCount,
        totalDiscovered: discovered.totalDiscovered,
        supportsDiscovery: discovered.supportsDiscovery,
        provider: updated,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Model discovery failed.';
      updateAIProviderRecord(auth.tenantId, req.params.id, {
        status: 'error',
        lastTestedAt: new Date().toISOString(),
        lastError: msg,
      });
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/v1/ai/v2/providers/:id/set-default', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const updated = updateAIProviderRecord(req.auth!.tenantId, req.params.id, { isDefault: true });
    if (!updated) return res.status(404).json({ error: 'Provider not found.' });
    res.json({ provider: updated });
  });

  app.get('/api/v1/ai/v2/actions', requireAuth, requirePermission('ai:use'), (req, res) => {
    res.json({ actions: listRegisteredAIActions(req.auth!.tenantId) });
  });

  app.patch('/api/v1/ai/v2/actions/:actionId', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const { enabled, config } = req.body as { enabled?: boolean; config?: Record<string, unknown> };
    const existingOv = getTenantActionOverride(tenantId, req.params.actionId);
    const wasEnabled = Boolean(existingOv?.enabled);
    if (enabled && !wasEnabled) {
      const currentEnabled = listRegisteredAIActions(tenantId).filter(
        (a) => Boolean(getTenantActionOverride(tenantId, a.id)?.enabled)
      ).length;
      const check = canConsumeResource(store, tenantId, 'aiActions', {
        absoluteValue: currentEnabled + 1,
        previousValue: currentEnabled,
      });
      if (!check.allowed) {
        return res.status(check.statusCode).json({
          error: check.message,
          code: check.code,
          resource: check.resource,
          used: check.used,
          limit: check.limit,
          planId: check.planId,
        });
      }
    }
    setTenantActionOverride(tenantId, req.params.actionId, {
      enabled: Boolean(enabled),
      config: config && typeof config === 'object' ? config : undefined,
    });
    auditLogger(tenantId, auth.name, `${enabled ? 'Enabled' : 'Disabled'} AI action ${req.params.actionId}`, 'ai_action', req.params.actionId);
    res.json({ actions: listRegisteredAIActions(tenantId) });
  });

  app.post('/api/v1/ai/v2/actions/:actionId/test', requireAuth, requirePermission('ai:manage'), async (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const agent = store.aiAgents.find((a) => a.tenantId === auth.tenantId);
    if (!agent) return res.status(400).json({ error: 'No AI agent configured.' });
    try {
      const result = await executeAIAction(
        req.params.actionId,
        req.body?.args || {},
        {
          store,
          tenantId: auth.tenantId,
          agent,
          userPermissions: auth.permissions,
          saveStore: storeSaver,
          auditLogger,
          outgoingDispatcher,
        },
        { skipAgentAllowlistCheck: true }
      );
      res.json({ execution: result });
    } catch (err) {
      handleAIError(res, err);
    }
  });

  app.get('/api/v1/ai/v2/action-executions', requireAuth, requirePermission('ai:manage'), (req, res) => {
    res.json({ executions: listAIActionExecutions(req.auth!.tenantId) });
  });

  app.get('/api/v1/ai/v2/execution-logs', requireAuth, requirePermission('ai:manage'), (req, res) => {
    res.json({ logs: listAIExecutionLogs(req.auth!.tenantId), legacyBackup: getLegacyBackup() });
  });

  app.get('/api/v1/ai/v2/group-live-reply/logs', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    res.json({ logs: listGroupLiveReplyLogs(req.auth!.tenantId, limit) });
  });

  app.get('/api/v1/ai/v2/group-live-reply/jobs', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const status = typeof req.query.status === 'string' && req.query.status ? (req.query.status as never) : undefined;
    res.json({ jobs: listGroupLiveReplyJobs(req.auth!.tenantId, status, limit) });
  });

  app.post('/api/v1/ai/v2/group-live-reply/process-due', requireAuth, requirePermission('ai:manage'), async (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    try {
      const summary = await processDueGroupLiveReplyJobs(
        {
          store,
          saveStore: storeSaver,
          auditLogger,
          outgoingDispatcher,
          isTenantConnected: (tid) => wa.isLiveSocketConnected(tid),
          executeJob: async ({ job, agent, conversation, config, quotedTarget }) => {
            const sess = store.sessions.find((s) => s.tenantId === job.tenantId);
            const aiRes = await runConversationAIPipeline({
              store,
              tenantId: job.tenantId,
              agent,
              conversation,
              userMessageOverride: job.transcription || job.content || `[${job.messageType} message]`,
              dispatchReply: true,
              idempotencyKey: `wa_glr:${job.externalMessageId}`,
              sessionId: job.sessionId,
              ownAccountJid: sess?.phoneNumber ? `${sess.phoneNumber.replace(/[^\d]/g, '')}@s.whatsapp.net` : undefined,
              ownPhoneNumber: sess?.phoneNumber,
              currentMessageMeta: {
                externalMessageId: job.externalMessageId,
                senderJid: job.senderJid,
                senderName: job.senderName,
                senderType: 'contact',
                messageType: job.messageType,
                text: job.content,
                transcription: job.transcription,
                hasMedia: job.messageType !== 'text',
                replyToMessageId: job.replyToMessageId,
                quotedMessageContent: job.quotedMessageContent,
                quotedSenderJid: job.quotedSenderJid,
                quotedFromMe: job.quotedFromMe,
                mentionedJids: job.mentionedJids,
                timestamp: job.createdAt,
              },
              quotedTarget,
              maxGroupContextMessages: config.maxGroupContextMessages,
              bypassPolicyCheck: true,
              saveStore: storeSaver,
              auditLogger,
              outgoingDispatcher,
              mediaResolver: resolveTenantMediaBuffer,
              onMessageUpdated: publishMessageTranscriptionUpdated,
            });
            return {
              reply: aiRes.reply,
              model: aiRes.log.model,
              kbRetrievalStatus: aiRes.log.kbRetrievalStatus,
              actionsExecuted: aiRes.actionsExecuted.map((a) => ({
                actionId: a.actionId,
                status: a.status,
                durationMs: a.durationMs,
              })),
              outgoingMessageId: aiRes.dispatched?.messageId,
              outgoingStatus: aiRes.log.outgoingStatus,
              shouldHandoff: aiRes.shouldHandoff,
              skipped: aiRes.skipped,
              skipReason: aiRes.skipReason,
              error: aiRes.log.status === 'failed' ? aiRes.log.errorMessage || 'AI generation failed.' : undefined,
              totalDurationMs: aiRes.log.totalDurationMs,
            };
          },
        },
        { tenantId, maxJobs: 20 }
      );
      res.json({ summary });
    } catch (err) {
      handleAIError(res, err);
    }
  });

  app.get('/api/v1/ai/v2/health', requireAuth, requirePermission('ai:use'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const sess = store.sessions.find((s) => s.tenantId === tenantId);
    res.json(
      buildAIHealthResponse({
        store,
        tenantId,
        whatsappConnected: wa.isLiveSocketConnected(tenantId),
        whatsappSessionStatus: sess?.status,
      })
    );
  });

  app.get('/api/v1/ai/v2/auto-reply-queue/jobs', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const status =
      typeof req.query.status === 'string' && req.query.status
        ? (req.query.status as never)
        : undefined;
    res.json({ jobs: listAIAutoReplyJobs(req.auth!.tenantId, status, limit) });
  });

  app.post('/api/v1/ai/v2/auto-reply-queue/process-due', requireAuth, requirePermission('ai:manage'), async (req, res) => {
    const tenantId = req.auth!.tenantId;
    try {
      const summary = await drainAutoReplyQueue({ tenantId, maxJobs: 20 });
      res.json({ summary });
    } catch (err) {
      handleAIError(res, err);
    }
  });

  app.get('/api/v1/ai/v2/agents/:id/runtime-config', requireAuth, requirePermission('ai:use'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const agent = store.aiAgents.find((a) => a.id === req.params.id && a.tenantId === tenantId);
    if (!agent) return res.status(404).json({ error: 'AI Agent not found.' });
    backupAndMigrateLegacyAgentActions([agent]);
    res.json({ config: getAgentRuntimeConfig(tenantId, agent.id) });
  });

  app.patch('/api/v1/ai/v2/agents/:id/runtime-config', requireAuth, requirePermission('ai:manage'), (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const tenant = store.tenants.find((t) => t.id === auth.tenantId);
    const agent = store.aiAgents.find((a) => a.id === req.params.id && a.tenantId === auth.tenantId);
    if (!agent) return res.status(404).json({ error: 'AI Agent not found.' });
    const rawBody = (req.body || {}) as Record<string, unknown>;
    const patch: Record<string, unknown> = { ...rawBody };
    // Never accept deprecated advanced model parameter overrides from the UI.
    delete patch.temperature;
    delete patch.maxOutputTokens;
    delete patch.timeoutMs;

    if (Array.isArray(rawBody.customActions)) {
      const prevCfg = getAgentRuntimeConfig(auth.tenantId, agent.id);
      const prevEnabledCount = Array.isArray(prevCfg.customActions)
        ? prevCfg.customActions.filter((c) => c && c.enabled !== false).length
        : 0;
      const nextEnabledCount = rawBody.customActions.filter(
        (c) => c && (c as Record<string, unknown>).enabled !== false
      ).length;
      const actionsCheck = canConsumeResource(store, auth.tenantId, 'aiActions', {
        absoluteValue: nextEnabledCount,
        previousValue: prevEnabledCount,
      });
      if (!actionsCheck.allowed) {
        return res.status(actionsCheck.statusCode).json({
          error: actionsCheck.message,
          code: actionsCheck.code,
          resource: actionsCheck.resource,
          used: actionsCheck.used,
          limit: actionsCheck.limit,
          planId: actionsCheck.planId,
        });
      }
      for (let i = 0; i < rawBody.customActions.length; i += 1) {
        const item = rawBody.customActions[i] as Record<string, unknown>;
        if (item && item.enabled === true) {
          const name = String(item.name || '').trim();
          const instructions = String(item.instructions || '').trim();
          const actionType = String(item.actionType || '').trim();
          if (!name) {
            return res.status(400).json({
              error: `Action #${i + 1} requires a name before activating.`,
            });
          }
          if (!instructions && !actionType) {
            return res.status(400).json({
              error: `Action "${name}" requires instructions or a linked backend action before activating.`,
            });
          }
        }
      }
    }

    if (Array.isArray(rawBody.handoffRulesList)) {
      const rules = rawBody.handoffRulesList.map((r) => String(r || '').trim()).filter(Boolean);
      const totalWords = countWords(rules.join(' '));
      if (totalWords > MAX_HANDOFF_RULES_WORDS) {
        return res.status(400).json({
          error: `Handover rules exceed the ${MAX_HANDOFF_RULES_WORDS} word limit (${totalWords} words).`,
        });
      }
      patch.handoffRulesList = rules;
    }

    const next = setAgentRuntimeConfig(auth.tenantId, agent.id, patch);
    if (Array.isArray(rawBody.handoffRulesList)) {
      agent.handoffRules = (next.handoffRulesList || []).join('\n');
    }
    if (next.model) agent.model = next.model;
    if (next.providerId) agent.providerId = next.providerId;
    storeSaver();
    auditLogger(auth.tenantId, auth.name, `Updated runtime config for AI agent ${agent.name}`, 'ai_agent', agent.id);
    res.json({ config: next, agent });
  });

  // Upgraded Suggest Reply, Sandbox Test & AI Reply routes powered by NEW Conversation AI Engine
  app.post('/api/v1/ai/suggest-reply', requireAuth, requirePermission('ai:use'), async (req, res) => {
    try {
      const auth = req.auth!;
      const tenantId = auth.tenantId;
      const store = storeGetter();
      const { conversationId } = req.body as { conversationId?: string };
      const conv = store.conversations.find((c) => c.id === conversationId && c.tenantId === tenantId);
      if (!conv) return res.status(404).json({ error: 'Conversation not found.' });
      const channelPerm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
      if (!hasPermission(auth, channelPerm)) {
        return res.status(403).json({ error: `Forbidden: missing ${channelPerm} permission.` });
      }
      const agent =
        store.aiAgents.find((a) => a.tenantId === tenantId && a.status === 'active') ||
        store.aiAgents.find((a) => a.tenantId === tenantId);
      if (!agent) return res.status(400).json({ error: 'No AI Agent configured for this tenant.' });

      const run = await runConversationAIPipeline({
        store,
        tenantId,
        agent,
        conversation: conv,
        dispatchReply: false,
        userPermissions: auth.permissions,
        saveStore: storeSaver,
        auditLogger,
        outgoingDispatcher,
        mediaResolver: resolveTenantMediaBuffer,
        onMessageUpdated: publishMessageTranscriptionUpdated,
      });

      if (run.log.status === 'failed') {
        return res.status(502).json({ error: run.log.errorMessage || 'AI generation failed.', log: run.log });
      }
      res.json({
        reply: run.reply,
        shouldHandoff: run.shouldHandoff,
        confidence: run.shouldHandoff ? 0.5 : 0.9,
        intent: conv.lastIntent || 'General Inquiry',
        kbSources: run.kbSources,
        actionsExecuted: run.actionsExecuted,
        latencyMs: run.log.totalDurationMs,
      });
    } catch (err) {
      handleAIError(res, err);
    }
  });

  app.post('/api/v1/ai/summarize', requireAuth, requirePermission('ai:use'), async (req, res) => {
    try {
      const auth = req.auth!;
      const tenantId = auth.tenantId;
      const store = storeGetter();
      const { conversationId } = req.body as { conversationId?: string };
      const conv = store.conversations.find((c) => c.id === conversationId && c.tenantId === tenantId);
      if (!conv) return res.status(404).json({ error: 'Conversation not found.' });
      const channelPerm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
      if (!hasPermission(auth, channelPerm)) {
        return res.status(403).json({ error: `Forbidden: missing ${channelPerm} permission.` });
      }

      const messages = store.messages.filter((m) => m.tenantId === tenantId && m.conversationId === conv.id);
      const docs = store.knowledgeDocs.filter((d) => d.tenantId === tenantId);
      const agent = store.aiAgents.find((a) => a.tenantId === tenantId);

      const result = await analyzeConversation({
        messages,
        contactName: conv.subject,
        docs,
      });

      if (agent) agent.totalRuns += 1;
      conv.lastIntent = result.intent;
      storeSaver();
      res.json(result);
    } catch (err) {
      handleAIError(res, err);
    }
  });

  app.post(
    '/api/v1/ai/agents/:id/test',
    express.json({ limit: '25mb' }),
    requireAuth,
    requirePermission('ai:manage'),
    async (req, res) => {
    try {
      // Leave test request & response open so slow models are never cut off mid-reply.
      req.setTimeout?.(0);
      res.setTimeout?.(0);
      const auth = req.auth!;
      const tenantId = auth.tenantId;
      const store = storeGetter();
      const agent = store.aiAgents.find((a) => a.id === req.params.id && a.tenantId === tenantId);
      if (!agent) return res.status(404).json({ error: 'AI Agent not found.' });
      const { message, history, attachments } = req.body as {
        message?: string;
        history?: Array<{ role?: string; content?: string }>;
        attachments?: Array<{
          type?: string;
          mimeType?: string;
          dataBase64?: string;
          fileName?: string;
          durationSeconds?: number;
        }>;
      };

      const inputMedia = Array.isArray(attachments)
        ? attachments
            .filter(
              (a) =>
                a &&
                (a.type === 'image' || a.type === 'audio') &&
                typeof a.mimeType === 'string' &&
                typeof a.dataBase64 === 'string' &&
                a.dataBase64.trim().length > 0
            )
            .slice(0, 4)
            .map((a) => {
              const raw = a.dataBase64!.trim();
              const idx = raw.indexOf(';base64,');
              const dataBase64 = raw.startsWith('data:') && idx !== -1 ? raw.slice(idx + 8) : raw;
              return {
                type: a.type as 'image' | 'audio',
                mimeType: a.mimeType!.split(';')[0].trim().toLowerCase(),
                dataBase64,
                fileName: typeof a.fileName === 'string' ? a.fileName.slice(0, 120) : undefined,
                durationSeconds:
                  typeof a.durationSeconds === 'number' && Number.isFinite(a.durationSeconds)
                    ? a.durationSeconds
                    : undefined,
              };
            })
        : [];

      const effectiveText =
        message?.trim() ||
        (inputMedia.some((m) => m.type === 'image')
          ? 'Analyze this image and help the customer.'
          : inputMedia.some((m) => m.type === 'audio')
            ? '[Voice note]'
            : '');

      if (!effectiveText) return res.status(400).json({ error: 'Test message or attachment is required.' });

      const nowIso = new Date().toISOString();
      const sandboxHistory: Message[] | undefined = Array.isArray(history)
        ? history
            .filter((item) => item && typeof item.content === 'string' && item.content.trim())
            .slice(-30)
            .map((item, idx) => ({
              id: `sandbox_hist_${idx}`,
              tenantId,
              conversationId: 'sandbox',
              externalMessageId: `sandbox_hist_${idx}`,
              senderType: item.role === 'assistant' ? 'ai' : 'contact',
              senderName: item.role === 'assistant' ? agent.name : 'Test User',
              messageType: 'text',
              content: item.content!.trim(),
              status: 'read',
              createdAt: nowIso,
            }))
        : undefined;

      const run = await runConversationAIPipeline({
        store,
        tenantId,
        agent,
        messages: sandboxHistory,
        userMessageOverride: effectiveText,
        inputMedia: inputMedia.length > 0 ? inputMedia : undefined,
        dispatchReply: false,
        userPermissions: auth.permissions,
        saveStore: storeSaver,
        auditLogger,
        outgoingDispatcher,
      });
      if (run.log.status === 'failed') {
        return res.status(502).json({ error: run.log.errorMessage || 'AI test failed.', log: run.log });
      }
      res.json({
        reply: run.reply,
        intent: run.log.kbRetrievalStatus === 'hit' ? 'Knowledge-Backed Answer' : 'Direct Reply',
        confidence: run.shouldHandoff ? 0.5 : 0.9,
        shouldHandoff: run.shouldHandoff,
        matchedSources: run.kbSources,
        actionsExecuted: run.actionsExecuted,
        latencyMs: run.log.totalDurationMs,
        model: run.log.model,
        providerName: run.log.providerName,
        incomingMessage: run.log.incomingMessage,
      });
    } catch (err) {
      handleAIError(res, err);
    }
  });

  app.post('/api/v1/conversations/:id/ai-reply', requireAuth, requirePermission('ai:use'), async (req, res) => {
    try {
      const auth = req.auth!;
      const tenantId = auth.tenantId;
      const store = storeGetter();
      const conv = store.conversations.find((c) => c.id === req.params.id && c.tenantId === tenantId);
      if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

      const channelPerm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
      if (!hasPermission(auth, channelPerm)) {
        return res.status(403).json({ error: `Forbidden: missing ${channelPerm} permission.` });
      }

      const agent =
        store.aiAgents.find((a) => a.tenantId === tenantId && a.status === 'active') ||
        store.aiAgents.find((a) => a.tenantId === tenantId);
      if (!agent) return res.status(400).json({ error: 'No AI Agent configured for this tenant.' });

      const preCheck = resolveConversationAIStatus(conv, agent);
      if (preCheck !== 'active') {
        return res.status(409).json({
          error: `AI replies are currently ${preCheck} for this conversation.`,
          aiStatus: preCheck,
        });
      }

      const expectedInboundSequence = conv.inboundSequence || 0;
      const triggerInboundMessageId = conv.lastInboundMessageId;
      const { idempotencyKey } = (req.body || {}) as { idempotencyKey?: string };

      const run = await runConversationAIPipeline({
        store,
        tenantId,
        agent,
        conversation: conv,
        dispatchReply: true,
        idempotencyKey: idempotencyKey || (triggerInboundMessageId ? `manual_ai:${triggerInboundMessageId}` : undefined),
        userPermissions: auth.permissions,
        saveStore: storeSaver,
        auditLogger,
        outgoingDispatcher,
        mediaResolver: resolveTenantMediaBuffer,
        onMessageUpdated: publishMessageTranscriptionUpdated,
      });

      if (run.log.status === 'failed') {
        return res.status(502).json({
          error: run.log.errorMessage || 'AI reply generation failed.',
          log: run.log,
        });
      }

      if (run.shouldHandoff) {
        return res.json({
          cancelled: true,
          reason: 'ai_handoff_triggered',
          conversation: conv,
          aiResult: {
            reply: run.reply,
            shouldHandoff: true,
            confidence: 0.5,
            intent: conv.lastIntent || 'Human Handover',
            matchedSources: run.kbSources,
            actionsExecuted: run.actionsExecuted,
          },
          log: run.log,
        });
      }

      const dispatchedMsg = run.dispatched?.messageId
        ? store.messages.find((m) => m.id === run.dispatched!.messageId && m.tenantId === tenantId)
        : undefined;

      res.status(201).json({
        message: dispatchedMsg,
        conversation: conv,
        cancelled: Boolean(run.dispatched?.cancelled || run.skipped),
        skipped: Boolean(run.skipped),
        skipReason: run.skipReason,
        deliveryError: run.dispatched?.deliveryError,
        expectedInboundSequence,
        triggerInboundMessageId,
        aiResult: {
          reply: run.reply,
          shouldHandoff: run.shouldHandoff,
          confidence: 0.9,
          intent: conv.lastIntent || (run.log.kbRetrievalStatus === 'hit' ? 'Knowledge-Backed Answer' : 'Direct Reply'),
          matchedSources: run.kbSources,
          actionsExecuted: run.actionsExecuted,
          latencyMs: run.log.totalDurationMs,
          providerName: run.log.providerName,
          model: run.log.model,
        },
        log: run.log,
      });
    } catch (err) {
      handleAIError(res, err);
    }
  });

  return { app, authService, outgoingDispatcher, hydrateAIWorkers, flushAIWorkers, hydrateSocialStore, flushSocialStore, hydrateCalendarStore, flushCalendarStore, hydrateStorageStore, flushStorageStore, hydrateStructuredKBStore, flushStructuredKBStore, hydrateSalesStore, flushSalesStore, hydrateTeamStore, flushTeamStore, hydrateNotificationStore, flushNotificationStore, hydrateProductivityStore, flushProductivityStore, hydrateSubscriptionStore, flushSubscriptionStore, stopBackgroundWorkers };
}
