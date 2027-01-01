import crypto from 'node:crypto';
import type {
  AIActionExecutionRecord,
  AIAdapterType,
  AIAgent,
  AIAgentRuntimeConfig,
  AIDiscoveredModel,
  AIExecutionLogRecord,
  AIProviderRecordPublic,
  AIProviderStatus,
} from '../../src/types.ts';
import { decryptAuthPayload, encryptAuthPayload, resolveEncryptionKey } from '../credentialCrypto.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import type { ProviderCredentials } from './providerAdapters.ts';
import { getRecommendedModelDefaults, sanitizeApiKey } from '../../src/lib/aiModelPricing.ts';

export interface StoredAIProvider {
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
  encryptedApiKey?: string;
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

export interface LegacyAIConfigBackup {
  capturedAt: string;
  agents: Array<{ agentId: string; tenantId: string; legacyAllowedActions: string[]; provider: string; model: string }>;
}

const META_PROVIDERS = 'ai_v2_providers_v1';
const META_AGENT_CONFIGS = 'ai_v2_agent_configs_v1';
const META_ACTION_OVERRIDES = 'ai_v2_action_overrides_v1';
const META_ACTION_EXECS = 'ai_v2_action_executions_v1';
const META_EXEC_LOGS = 'ai_v2_execution_logs_v1';
const META_LEGACY_BACKUP = 'ai_legacy_config_backup_v1';

const MAX_EXEC_LOGS = 500;
const MAX_ACTION_EXECS = 500;

let hydrated = false;
let providers: StoredAIProvider[] = [];
let agentConfigs: Record<string, AIAgentRuntimeConfig> = {};
let actionOverrides: Record<string, Record<string, { enabled: boolean; config?: Record<string, unknown> }>> = {};
let actionExecutions: AIActionExecutionRecord[] = [];
let executionLogs: AIExecutionLogRecord[] = [];
let legacyBackup: LegacyAIConfigBackup | null = null;
const pendingWrites = new Set<Promise<void>>();
let lastPersistError: string | null = null;

function trackWrite(promise: Promise<void>): Promise<void> {
  pendingWrites.add(promise);
  void promise.finally(() => {
    pendingWrites.delete(promise);
  });
  return promise;
}

// Ephemeral fallback ONLY for unit tests without env keys
let ephemeralKey: Buffer | null = null;

function getAICryptoKey(): Buffer {
  try {
    const waKey = resolveEncryptionKey();
    if (waKey) return waKey;
  } catch {
    // fall through
  }
  const sessionSecret = (process.env.AUTH_SESSION_SECRET || '').trim();
  if (sessionSecret.length >= 16) {
    return crypto.createHash('sha256').update(`autorebh-ai-creds:${sessionSecret}`).digest();
  }
  if (!ephemeralKey) {
    ephemeralKey = crypto.randomBytes(32);
  }
  return ephemeralKey;
}

export function maskSecret(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return 'Not configured';
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

export function encryptApiKey(raw: string): { encrypted: string; masked: string } {
  const clean = sanitizeApiKey(raw);
  return {
    encrypted: encryptAuthPayload(clean, getAICryptoKey()),
    masked: maskSecret(clean),
  };
}

export function decryptApiKey(encrypted: string | undefined): string {
  if (!encrypted) return '';
  return decryptAuthPayload(encrypted, getAICryptoKey());
}

export function toPublicProvider(rec: StoredAIProvider): AIProviderRecordPublic {
  return {
    id: rec.id,
    tenantId: rec.tenantId,
    name: rec.name,
    adapterType: rec.adapterType,
    providerLabel: rec.providerLabel,
    baseUrl: rec.baseUrl,
    organizationId: rec.organizationId,
    projectId: rec.projectId,
    enabled: rec.enabled,
    isDefault: rec.isDefault,
    hasApiKey: Boolean(rec.encryptedApiKey),
    maskedApiKey: rec.maskedApiKey,
    defaultModel: rec.defaultModel,
    discoveredModels: rec.discoveredModels || [],
    workingModelsCount: rec.workingModelsCount,
    supportsModelDiscovery: rec.supportsModelDiscovery,
    status: rec.enabled ? rec.status : 'disabled',
    lastTestedAt: rec.lastTestedAt,
    lastError: rec.lastError,
    temperature: rec.temperature,
    maxOutputTokens: rec.maxOutputTokens,
    timeoutMs: rec.timeoutMs,
    streamingEnabled: rec.streamingEnabled,
    fallbackProviderId: rec.fallbackProviderId,
    fallbackModel: rec.fallbackModel,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

export async function hydrateAIEngineStore(): Promise<void> {
  if (hydrated || !isPostgresConfigured()) return;
  try {
    const [p, ac, ao, ae, el, lb] = await Promise.all([
      getAppMeta<StoredAIProvider[]>(META_PROVIDERS),
      getAppMeta<Record<string, AIAgentRuntimeConfig>>(META_AGENT_CONFIGS),
      getAppMeta<Record<string, Record<string, { enabled: boolean; config?: Record<string, unknown> }>>>(META_ACTION_OVERRIDES),
      getAppMeta<AIActionExecutionRecord[]>(META_ACTION_EXECS),
      getAppMeta<AIExecutionLogRecord[]>(META_EXEC_LOGS),
      getAppMeta<LegacyAIConfigBackup>(META_LEGACY_BACKUP),
    ]);
    if (Array.isArray(p)) providers = p;
    if (ac && typeof ac === 'object') agentConfigs = ac;
    if (ao && typeof ao === 'object') actionOverrides = ao;
    if (Array.isArray(ae)) actionExecutions = ae.slice(0, MAX_ACTION_EXECS);
    if (Array.isArray(el)) executionLogs = el.slice(0, MAX_EXEC_LOGS);
    if (lb) legacyBackup = lb;
    hydrated = true;
  } catch (err) {
    console.warn('[AIStore] Hydration warning:', err);
  }
}

export function isAIEngineStoreHydrated(): boolean {
  return hydrated || !isPostgresConfigured();
}

export function getAIStoreLastPersistError(): string | null {
  return lastPersistError;
}

export async function flushAIEngineStore(): Promise<void> {
  if (pendingWrites.size === 0) return;
  await Promise.allSettled(Array.from(pendingWrites));
}

async function persistProviders() {
  if (!isPostgresConfigured()) return;
  await trackWrite(
    saveAppMeta(META_PROVIDERS, providers)
      .then(() => {
        lastPersistError = null;
      })
      .catch((e) => {
        lastPersistError = e instanceof Error ? e.message : String(e);
        console.warn('[AIStore] Persist providers failed:', e);
      })
  );
}

async function persistAgentConfigs() {
  if (!isPostgresConfigured()) return;
  await trackWrite(
    saveAppMeta(META_AGENT_CONFIGS, agentConfigs)
      .then(() => {
        lastPersistError = null;
      })
      .catch((e) => {
        lastPersistError = e instanceof Error ? e.message : String(e);
        console.warn('[AIStore] Persist agentConfigs failed:', e);
      })
  );
}

async function persistActionOverrides() {
  if (!isPostgresConfigured()) return;
  await trackWrite(
    saveAppMeta(META_ACTION_OVERRIDES, actionOverrides)
      .then(() => {
        lastPersistError = null;
      })
      .catch((e) => {
        lastPersistError = e instanceof Error ? e.message : String(e);
        console.warn('[AIStore] Persist actionOverrides failed:', e);
      })
  );
}

async function persistLogs() {
  if (!isPostgresConfigured()) return;
  await trackWrite(
    Promise.all([
      saveAppMeta(META_ACTION_EXECS, actionExecutions.slice(0, MAX_ACTION_EXECS)),
      saveAppMeta(META_EXEC_LOGS, executionLogs.slice(0, MAX_EXEC_LOGS)),
    ])
      .then(() => {
        lastPersistError = null;
      })
      .catch((e) => {
        lastPersistError = e instanceof Error ? e.message : String(e);
        console.warn('[AIStore] Persist logs failed:', e);
      })
  );
}

// ==================== LEGACY MIGRATION ====================

const LEGACY_ACTION_MAP: Record<string, string> = {
  'Detect Intent': 'ai.classify_intent',
  'Suggest Reply': 'communication.send_whatsapp',
  'Auto-Reply Private': 'communication.send_whatsapp',
  'Auto-Reply Groups': 'communication.send_whatsapp',
  'Summarize Conversation': 'ai.summarize_conversation',
  'Extract Contact Fields': 'contact.update',
  'Auto-Register Lead': 'contact.create',
  'Update Custom Fields': 'contact.update',
  'Add/Remove Tags': 'contact.add_tag',
  'Detect Sentiment': 'ai.classify_intent',
  'Create Opportunity': 'opportunity.create',
  'Move Pipeline Stage': 'opportunity.move_stage',
  'Score Lead Priority': 'ai.qualify_lead',
  'Schedule Callback': 'task.create',
  'Create Handoff': 'conversation.transfer_human',
  'Assign Team Member': 'conversation.assign',
  'Create Follow-up Task': 'task.create',
  'Pause On Takeover': 'conversation.transfer_human',
};

export function backupAndMigrateLegacyAgentActions(agents: AIAgent[]): void {
  if (!legacyBackup && agents.length > 0) {
    legacyBackup = {
      capturedAt: new Date().toISOString(),
      agents: agents.map((a) => ({
        agentId: a.id,
        tenantId: a.tenantId,
        legacyAllowedActions: Array.isArray(a.allowedActions) ? [...a.allowedActions] : [],
        provider: a.provider,
        model: a.model,
      })),
    };
    if (isPostgresConfigured()) {
      void saveAppMeta(META_LEGACY_BACKUP, legacyBackup).catch(() => {});
    }
  }

  let changed = false;
  for (const agent of agents) {
    const key = `${agent.tenantId}:${agent.id}`;
    if (!agentConfigs[key]) {
      const mapped = new Set<string>();
      for (const oldLabel of agent.allowedActions || []) {
        const canonical = LEGACY_ACTION_MAP[oldLabel];
        if (canonical) mapped.add(canonical);
      }
      agentConfigs[key] = {
        agentId: agent.id,
        providerId: agent.providerId,
        model: agent.model || undefined,
        streamingEnabled: false,
        enabledChannels: ['whatsapp_private', 'crm'],
        autoReplyEnabled: true,
        knowledgeDocIds: [],
        enabledActionIds: Array.from(mapped),
        customActions: [],
        stopAfterHandover: true,
        handoverMessage: 'I am transferring you to a specialist from our team who will reply shortly.',
      };
      changed = true;
    }
  }
  if (changed) void persistAgentConfigs();
}

// ==================== PROVIDER CRUD ====================

export function listTenantProviders(tenantId: string): AIProviderRecordPublic[] {
  return providers.filter((p) => p.tenantId === tenantId).map(toPublicProvider);
}

export function getStoredProvider(tenantId: string, providerId: string): StoredAIProvider | undefined {
  return providers.find((p) => p.tenantId === tenantId && p.id === providerId);
}

export function getDefaultTenantProvider(tenantId: string): StoredAIProvider | undefined {
  return (
    providers.find((p) => p.tenantId === tenantId && p.enabled && p.isDefault) ||
    providers.find((p) => p.tenantId === tenantId && p.enabled && Boolean(p.encryptedApiKey))
  );
}

export function resolveProviderCredentials(
  tenantId: string,
  providerId?: string
): { provider: StoredAIProvider; credentials: ProviderCredentials } | null {
  const rec = providerId
    ? getStoredProvider(tenantId, providerId)
    : getDefaultTenantProvider(tenantId);

  if (rec && rec.enabled && rec.encryptedApiKey) {
    try {
      const apiKey = sanitizeApiKey(decryptApiKey(rec.encryptedApiKey));
      if (apiKey) {
        return {
          provider: rec,
          credentials: {
            adapterType: rec.adapterType,
            apiKey,
            baseUrl: rec.baseUrl,
            organizationId: rec.organizationId,
            projectId: rec.projectId,
          },
        };
      }
    } catch (err) {
      console.error('[AIStore] Failed to decrypt provider key:', err);
      return null;
    }
  }

  // Fallback ONLY to server-configured GEMINI_API_KEY when no tenant provider is configured at all
  const hasAnyTenantProvider = providers.some((p) => p.tenantId === tenantId && p.enabled && Boolean(p.encryptedApiKey));
  const envGemini = (process.env.GEMINI_API_KEY || '').trim();
  if (!providerId && !hasAnyTenantProvider && envGemini) {
    const virtual: StoredAIProvider = {
      id: `env_gemini_${tenantId}`,
      tenantId,
      name: 'Environment Gemini',
      adapterType: 'google_gemini',
      providerLabel: 'Google Gemini',
      enabled: true,
      isDefault: true,
      maskedApiKey: maskSecret(envGemini),
      defaultModel: 'gemini-helium',
      discoveredModels: [],
      supportsModelDiscovery: true,
      status: 'connected',
      temperature: 0.3,
      maxOutputTokens: 800,
      timeoutMs: 45_000,
      streamingEnabled: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    return {
      provider: virtual,
      credentials: {
        adapterType: 'google_gemini',
        apiKey: envGemini,
      },
    };
  }

  return null;
}

export function createAIProviderRecord(
  tenantId: string,
  input: {
    name: string;
    adapterType: AIAdapterType;
    providerLabel?: string;
    apiKey: string;
    baseUrl?: string;
    organizationId?: string;
    projectId?: string;
    isDefault?: boolean;
    defaultModel?: string;
    discoveredModels?: AIDiscoveredModel[];
    workingModelsCount?: number;
    status?: AIProviderStatus;
    temperature?: number;
    maxOutputTokens?: number;
    timeoutMs?: number;
    streamingEnabled?: boolean;
  }
): AIProviderRecordPublic {
  const name = String(input.name || '').trim();
  const apiKey = sanitizeApiKey(input.apiKey);
  if (!name) throw new Error('Provider name is required.');
  if (!apiKey) throw new Error('API key is required.');

  const enc = encryptApiKey(apiKey);
  const now = new Date().toISOString();
  const hasExistingDefault = providers.some((p) => p.tenantId === tenantId && p.isDefault);
  const makeDefault = Boolean(input.isDefault) || !hasExistingDefault;

  if (makeDefault) {
    for (const p of providers) {
      if (p.tenantId === tenantId) p.isDefault = false;
    }
  }

  const label =
    input.providerLabel?.trim() ||
    (input.adapterType === 'google_gemini'
      ? 'Google Gemini'
      : input.adapterType === 'anthropic'
        ? 'Anthropic'
        : 'OpenAI-Compatible');

  const discoveredModels = Array.isArray(input.discoveredModels) ? input.discoveredModels : [];
  const chosenModel = input.defaultModel?.trim() || discoveredModels.find((m) => m.working !== false)?.id || undefined;
  const recommended = getRecommendedModelDefaults(chosenModel);

  const rec: StoredAIProvider = {
    id: `aip_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    tenantId,
    name,
    adapterType: input.adapterType,
    providerLabel: label,
    baseUrl: input.baseUrl?.trim() || undefined,
    organizationId: input.organizationId?.trim() || undefined,
    projectId: input.projectId?.trim() || undefined,
    enabled: true,
    isDefault: makeDefault,
    encryptedApiKey: enc.encrypted,
    maskedApiKey: enc.masked,
    defaultModel: chosenModel,
    discoveredModels,
    workingModelsCount: typeof input.workingModelsCount === 'number' ? input.workingModelsCount : undefined,
    supportsModelDiscovery: true,
    status: input.status || (discoveredModels.length > 0 ? 'connected' : 'disconnected'),
    lastTestedAt: discoveredModels.length > 0 ? now : undefined,
    temperature:
      typeof input.temperature === 'number' ? Math.min(2, Math.max(0, input.temperature)) : recommended.temperature,
    maxOutputTokens:
      typeof input.maxOutputTokens === 'number'
        ? Math.min(16384, Math.max(64, input.maxOutputTokens))
        : recommended.maxOutputTokens,
    timeoutMs:
      typeof input.timeoutMs === 'number' ? Math.min(120_000, Math.max(2000, input.timeoutMs)) : recommended.timeoutMs,
    streamingEnabled: Boolean(input.streamingEnabled),
    createdAt: now,
    updatedAt: now,
  };

  providers.unshift(rec);
  void persistProviders();
  return toPublicProvider(rec);
}

export function updateAIProviderRecord(
  tenantId: string,
  id: string,
  patch: Partial<{
    name: string;
    adapterType: AIAdapterType;
    apiKey: string;
    baseUrl: string;
    organizationId: string;
    projectId: string;
    enabled: boolean;
    isDefault: boolean;
    defaultModel: string;
    discoveredModels: AIDiscoveredModel[];
    workingModelsCount: number;
    supportsModelDiscovery: boolean;
    status: AIProviderStatus;
    lastTestedAt: string;
    lastError: string | null;
    temperature: number;
    maxOutputTokens: number;
    timeoutMs: number;
    streamingEnabled: boolean;
    fallbackProviderId: string | null;
    fallbackModel: string | null;
  }>
): AIProviderRecordPublic | null {
  const rec = getStoredProvider(tenantId, id);
  if (!rec) return null;

  if (patch.name?.trim()) rec.name = patch.name.trim();
  if (
    patch.adapterType === 'google_gemini' ||
    patch.adapterType === 'anthropic' ||
    patch.adapterType === 'openai_compatible'
  ) {
    rec.adapterType = patch.adapterType;
  }
  if (patch.apiKey !== undefined && sanitizeApiKey(patch.apiKey)) {
    const cleanKey = sanitizeApiKey(patch.apiKey);
    const enc = encryptApiKey(cleanKey);
    rec.encryptedApiKey = enc.encrypted;
    rec.maskedApiKey = enc.masked;
    rec.status = 'disconnected';
    rec.discoveredModels = [];
    rec.workingModelsCount = undefined;
    rec.lastError = undefined;
  }
  if (patch.baseUrl !== undefined) rec.baseUrl = patch.baseUrl.trim() || undefined;
  if (patch.organizationId !== undefined) rec.organizationId = patch.organizationId.trim() || undefined;
  if (patch.projectId !== undefined) rec.projectId = patch.projectId.trim() || undefined;
  if (typeof patch.enabled === 'boolean') rec.enabled = patch.enabled;
  if (patch.isDefault === true) {
    for (const p of providers) {
      if (p.tenantId === tenantId) p.isDefault = p.id === id;
    }
  }
  if (patch.defaultModel !== undefined) rec.defaultModel = patch.defaultModel.trim() || undefined;
  if (Array.isArray(patch.discoveredModels)) rec.discoveredModels = patch.discoveredModels;
  if (typeof patch.workingModelsCount === 'number') rec.workingModelsCount = patch.workingModelsCount;
  if (typeof patch.supportsModelDiscovery === 'boolean') rec.supportsModelDiscovery = patch.supportsModelDiscovery;
  if (patch.status) rec.status = patch.status;
  if (patch.lastTestedAt) rec.lastTestedAt = patch.lastTestedAt;
  if (patch.lastError !== undefined) rec.lastError = patch.lastError || undefined;
  if (typeof patch.temperature === 'number') rec.temperature = Math.min(2, Math.max(0, patch.temperature));
  if (typeof patch.maxOutputTokens === 'number') rec.maxOutputTokens = Math.min(16384, Math.max(64, patch.maxOutputTokens));
  if (typeof patch.timeoutMs === 'number') rec.timeoutMs = Math.min(120_000, Math.max(2000, patch.timeoutMs));
  if (typeof patch.streamingEnabled === 'boolean') rec.streamingEnabled = patch.streamingEnabled;
  if (patch.fallbackProviderId !== undefined) rec.fallbackProviderId = patch.fallbackProviderId || undefined;
  if (patch.fallbackModel !== undefined) rec.fallbackModel = patch.fallbackModel || undefined;

  rec.updatedAt = new Date().toISOString();
  void persistProviders();
  return toPublicProvider(rec);
}

export function deleteAIProviderRecord(tenantId: string, id: string): boolean {
  const idx = providers.findIndex((p) => p.tenantId === tenantId && p.id === id);
  if (idx === -1) return false;
  providers.splice(idx, 1);
  void persistProviders();
  return true;
}

// ==================== AGENT RUNTIME CONFIG ====================

export const DEFAULT_LIVE_REPLY_CONFIG = {
  maxResponsesPerMinute: 12,
  minDelayBetweenResponsesMs: 1500,
  maxConcurrentPerGroup: 1,
  maxGroupContextMessages: 24,
  maxProcessingDurationMs: 105_000,
  cooldownSeconds: 0,
  quoteOriginalMessage: true,
};

function sanitizeLiveReplyConfig(
  raw: Partial<AIAgentRuntimeConfig['liveReplyConfig']> | undefined,
  fallback = DEFAULT_LIVE_REPLY_CONFIG
) {
  const num = (v: unknown, def: number, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, Math.round(n)));
  };
  return {
    maxResponsesPerMinute: num(raw?.maxResponsesPerMinute, fallback.maxResponsesPerMinute, 1, 120),
    minDelayBetweenResponsesMs: num(raw?.minDelayBetweenResponsesMs, fallback.minDelayBetweenResponsesMs, 0, 60_000),
    maxConcurrentPerGroup: num(raw?.maxConcurrentPerGroup, fallback.maxConcurrentPerGroup, 1, 5),
    maxGroupContextMessages: num(raw?.maxGroupContextMessages, fallback.maxGroupContextMessages, 4, 80),
    maxProcessingDurationMs: num(raw?.maxProcessingDurationMs, fallback.maxProcessingDurationMs, 3_000, 120_000),
    cooldownSeconds: num(raw?.cooldownSeconds, fallback.cooldownSeconds, 0, 3600),
    quoteOriginalMessage:
      typeof raw?.quoteOriginalMessage === 'boolean'
        ? raw.quoteOriginalMessage
        : fallback.quoteOriginalMessage,
  };
}

export function getAgentRuntimeConfig(tenantId: string, agentId: string): AIAgentRuntimeConfig {
  const key = `${tenantId}:${agentId}`;
  if (!agentConfigs[key]) {
    agentConfigs[key] = {
      agentId,
      streamingEnabled: false,
      enabledChannels: ['whatsapp_private', 'crm'],
      autoReplyEnabled: true,
      knowledgeDocIds: [],
      enabledActionIds: [],
      customActions: [],
      handoffRulesList: [],
      stopAfterHandover: true,
      handoverMessage: 'I am transferring you to a specialist from our team who will reply shortly.',
      liveReplyConfig: { ...DEFAULT_LIVE_REPLY_CONFIG },
    };
  } else {
    if (!agentConfigs[key].liveReplyConfig) {
      agentConfigs[key].liveReplyConfig = { ...DEFAULT_LIVE_REPLY_CONFIG };
    }
    if (!Array.isArray(agentConfigs[key].customActions)) {
      agentConfigs[key].customActions = [];
    }
  }
  return agentConfigs[key];
}

export function setAgentRuntimeConfig(
  tenantId: string,
  agentId: string,
  patch: Partial<AIAgentRuntimeConfig>
): AIAgentRuntimeConfig {
  const cur = getAgentRuntimeConfig(tenantId, agentId);
  const next: AIAgentRuntimeConfig = {
    ...cur,
    ...patch,
    agentId,
    enabledChannels: Array.isArray(patch.enabledChannels) ? patch.enabledChannels : cur.enabledChannels,
    knowledgeDocIds: Array.isArray(patch.knowledgeDocIds) ? patch.knowledgeDocIds : cur.knowledgeDocIds,
    enabledActionIds: Array.isArray(patch.enabledActionIds) ? patch.enabledActionIds : cur.enabledActionIds,
    customActions: Array.isArray(patch.customActions) ? patch.customActions : cur.customActions || [],
    handoffRulesList: Array.isArray(patch.handoffRulesList)
      ? patch.handoffRulesList.map((r) => String(r || '').trim()).filter(Boolean)
      : cur.handoffRulesList,
    liveReplyConfig: patch.liveReplyConfig
      ? sanitizeLiveReplyConfig(patch.liveReplyConfig, cur.liveReplyConfig || DEFAULT_LIVE_REPLY_CONFIG)
      : cur.liveReplyConfig || { ...DEFAULT_LIVE_REPLY_CONFIG },
  };
  agentConfigs[`${tenantId}:${agentId}`] = next;
  void persistAgentConfigs();
  return next;
}

// ==================== ACTION OVERRIDES ====================

export function getTenantActionOverride(tenantId: string, actionId: string): { enabled: boolean; config?: Record<string, unknown> } | undefined {
  return actionOverrides[tenantId]?.[actionId];
}

export function setTenantActionOverride(
  tenantId: string,
  actionId: string,
  patch: { enabled: boolean; config?: Record<string, unknown> }
): void {
  if (!actionOverrides[tenantId]) actionOverrides[tenantId] = {};
  actionOverrides[tenantId][actionId] = patch;
  void persistActionOverrides();
}

// ==================== EXECUTION & ACTION LOGS ====================

export function recordAIActionExecution(rec: AIActionExecutionRecord): void {
  actionExecutions.unshift(rec);
  if (actionExecutions.length > MAX_ACTION_EXECS) actionExecutions.splice(MAX_ACTION_EXECS);
  void persistLogs();
}

export function listAIActionExecutions(tenantId: string, limit = 100): AIActionExecutionRecord[] {
  return actionExecutions.filter((r) => r.tenantId === tenantId).slice(0, limit);
}

export function recordAIExecutionLog(rec: AIExecutionLogRecord): void {
  executionLogs.unshift(rec);
  if (executionLogs.length > MAX_EXEC_LOGS) executionLogs.splice(MAX_EXEC_LOGS);
  void persistLogs();
}

export function listAIExecutionLogs(tenantId: string, limit = 100): AIExecutionLogRecord[] {
  return executionLogs.filter((r) => r.tenantId === tenantId).slice(0, limit);
}

export function getLegacyBackup(): LegacyAIConfigBackup | null {
  return legacyBackup;
}

export function resetAIStoreForTests(): void {
  providers = [];
  agentConfigs = {};
  actionOverrides = {};
  actionExecutions = [];
  executionLogs = [];
  legacyBackup = null;
  hydrated = false;
  lastPersistError = null;
  pendingWrites.clear();
}

