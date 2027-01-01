import crypto from 'node:crypto';
import { decryptAuthPayload, encryptAuthPayload } from '../credentialCrypto.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import { resolveSocialTokenKey } from './socialConfig.ts';
import type {
  ContactCommunicationIdentity,
  MessageSourceMetadata,
  SocialAccountPublic,
  SocialAccountStatus,
  SocialContentItemRecord,
  SocialContentStatus,
  SocialPermissionGrant,
  SocialPlatform,
  SocialPublishedPostRecord,
  SocialSyncLogRecord,
  SocialWebhookEventRecord,
  UnifiedSocialComment,
  YouTubeUploadJobRecord,
} from '../../src/types.ts';

/**
 * Durable Social Media integration state.
 *
 * Persisted as a single JSON document in `app_meta` (exact same pattern as the
 * GHL/AI v2 stores) so no destructive SQL schema change is required on the
 * production database. Every record carries `tenantId` for strict isolation.
 * Access/refresh/page tokens are stored ONLY as AES-256-GCM envelopes produced
 * by server/credentialCrypto.ts and are never returned to API callers.
 */

const META_KEY = 'social_integration_v1';
const MAX_WEBHOOK_EVENTS = 300;
const MAX_SYNC_LOGS = 300;
const MAX_PUBLISHED_POSTS = 500;
const MAX_CONTENT_ITEMS = 500;
const MAX_UNIFIED_COMMENTS = 2000;
const MAX_YOUTUBE_UPLOAD_JOBS = 200;
const WEBHOOK_DEDUPE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type SocialAccountType =
  | 'facebook_page'
  | 'instagram_business'
  | 'instagram_login'
  | 'tiktok_user'
  | 'tiktok_advertiser'
  | 'tiktok_business_account'
  | 'youtube_channel';

export interface SocialAccountRecord {
  id: string;
  tenantId: string;
  platform: SocialPlatform;
  providerAccountId: string;
  accountName: string;
  username?: string;
  accountType: SocialAccountType;
  avatarUrl?: string;
  status: SocialAccountStatus;
  /** Whether this connected page/account is enabled in CRM workspace (default true). */
  enabled?: boolean;
  permissions: SocialPermissionGrant[];
  /** Long-lived user token (Meta) — encrypted envelope. */
  userTokenEnc?: string;
  /** Active API token (Page token for Meta, access token for TikTok) — encrypted envelope. */
  accessTokenEnc?: string;
  refreshTokenEnc?: string;
  tokenExpiresAt?: string;
  refreshSupported: boolean;
  scope: string;
  providerIdentifiers: Record<string, string>;
  connectedAt: string;
  connectedBy?: string;
  lastRefreshAt?: string;
  lastSyncAt?: string;
  lastError?: string;
}

interface SocialState {
  accounts: Record<string, SocialAccountRecord>;
  contactIdentities: ContactCommunicationIdentity[];
  messageSources: Record<string, MessageSourceMetadata>;
  webhookEvents: SocialWebhookEventRecord[];
  webhookDedupe: Record<string, number>;
  syncLogs: SocialSyncLogRecord[];
  publishedPosts?: SocialPublishedPostRecord[];
  contentItems?: SocialContentItemRecord[];
  unifiedComments?: UnifiedSocialComment[];
  youtubeUploadJobs?: YouTubeUploadJobRecord[];
}

function emptyState(): SocialState {
  return {
    accounts: {},
    contactIdentities: [],
    messageSources: {},
    webhookEvents: [],
    webhookDedupe: {},
    syncLogs: [],
    publishedPosts: [],
    contentItems: [],
    unifiedComments: [],
    youtubeUploadJobs: [],
  };
}

export const SOCIAL_APP_META_KEY = META_KEY;

export interface SocialMetaAdapter {
  isConfigured: () => boolean;
  load: (key: string) => Promise<Partial<SocialState> | null>;
  save: (key: string, value: SocialState) => Promise<void>;
}

const defaultMetaAdapter: SocialMetaAdapter = {
  isConfigured: isPostgresConfigured,
  load: (key) => getAppMeta<Partial<SocialState>>(key),
  save: (key, value) => saveAppMeta(key, value),
};

let metaAdapter: SocialMetaAdapter = defaultMetaAdapter;
let state: SocialState = emptyState();
let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let persistChain: Promise<void> = Promise.resolve();
let lastPersistError: string | null = null;
let lastHydrateError: string | null = null;
let skippedPersistWhileUnhydrated = false;

export function setSocialMetaAdapterForTests(adapter: SocialMetaAdapter | null): void {
  metaAdapter = adapter || defaultMetaAdapter;
}

export function isSocialStoreHydrated(): boolean {
  return hydrated;
}

export function getSocialPersistenceStatus(): {
  metaKey: string;
  persistenceConfigured: boolean;
  hydrated: boolean;
  lastHydrateError: string | null;
  lastPersistError: string | null;
  skippedPersistWhileUnhydrated: boolean;
  counts: {
    accounts: number;
    contactIdentities: number;
    messageSources: number;
    webhookEvents: number;
    webhookDedupe: number;
    syncLogs: number;
  };
} {
  return {
    metaKey: META_KEY,
    persistenceConfigured: metaAdapter.isConfigured(),
    hydrated,
    lastHydrateError,
    lastPersistError,
    skippedPersistWhileUnhydrated,
    counts: {
      accounts: Object.keys(state.accounts).length,
      contactIdentities: state.contactIdentities.length,
      messageSources: Object.keys(state.messageSources).length,
      webhookEvents: state.webhookEvents.length,
      webhookDedupe: Object.keys(state.webhookDedupe).length,
      syncLogs: state.syncLogs.length,
    },
  };
}

function schedulePersist(): void {
  if (!metaAdapter.isConfigured()) return;
  if (!hydrated) {
    // Refuse to overwrite persisted app_meta with an unhydrated in-memory state.
    skippedPersistWhileUnhydrated = true;
    console.warn('[SocialStore] Deferred persist because store is not yet hydrated from PostgreSQL.');
    return;
  }
  const snapshot = JSON.parse(JSON.stringify(state)) as SocialState;
  persistChain = persistChain
    .then(async () => {
      await metaAdapter.save(META_KEY, snapshot);
      lastPersistError = null;
    })
    .catch((err) => {
      lastPersistError = err instanceof Error ? err.message : String(err);
      console.error('[SocialStore] Failed to persist integration state:', lastPersistError);
    });
}

export async function flushSocialStore(): Promise<void> {
  await persistChain;
}

export async function hydrateSocialStore(): Promise<void> {
  if (hydrated) return;
  if (!metaAdapter.isConfigured()) {
    hydrated = true;
    lastHydrateError = null;
    return;
  }
  if (hydratePromise) return hydratePromise;

  hydratePromise = (async () => {
    try {
      const stored = await metaAdapter.load(META_KEY);
      if (stored && typeof stored === 'object') {
        state = {
          accounts: stored.accounts && typeof stored.accounts === 'object' ? stored.accounts : {},
          contactIdentities: Array.isArray(stored.contactIdentities) ? stored.contactIdentities : [],
          messageSources: stored.messageSources && typeof stored.messageSources === 'object' ? stored.messageSources : {},
          webhookEvents: Array.isArray(stored.webhookEvents) ? stored.webhookEvents : [],
          webhookDedupe: stored.webhookDedupe && typeof stored.webhookDedupe === 'object' ? stored.webhookDedupe : {},
          syncLogs: Array.isArray(stored.syncLogs) ? stored.syncLogs : [],
          publishedPosts: Array.isArray(stored.publishedPosts) ? stored.publishedPosts : [],
          contentItems: Array.isArray(stored.contentItems) ? stored.contentItems : [],
          unifiedComments: Array.isArray(stored.unifiedComments) ? stored.unifiedComments : [],
          youtubeUploadJobs: Array.isArray(stored.youtubeUploadJobs) ? stored.youtubeUploadJobs : [],
        };
        pruneWebhookDedupe(Date.now());
      }
      hydrated = true;
      lastHydrateError = null;
      if (skippedPersistWhileUnhydrated) {
        skippedPersistWhileUnhydrated = false;
      }
    } catch (err) {
      // Do NOT mark hydrated=true on failure so subsequent writes cannot wipe app_meta
      // and a later retry can cleanly load persisted state.
      hydrated = false;
      lastHydrateError = err instanceof Error ? err.message : String(err);
      console.error('[SocialStore] Hydration error:', lastHydrateError);
    } finally {
      hydratePromise = null;
    }
  })();

  return hydratePromise;
}

export function resetSocialStoreForTests(): void {
  state = emptyState();
  hydrated = false;
  hydratePromise = null;
  persistChain = Promise.resolve();
  lastPersistError = null;
  lastHydrateError = null;
  skippedPersistWhileUnhydrated = false;
  metaAdapter = defaultMetaAdapter;
}

// ==================== ACCOUNTS ====================

export function findSocialAccountById(id: string): SocialAccountRecord | undefined {
  return state.accounts[id];
}

export function findSocialAccountByProvider(
  platform: SocialPlatform,
  providerAccountId: string
): SocialAccountRecord | undefined {
  return Object.values(state.accounts).find(
    (a) => a.platform === platform && a.providerAccountId === providerAccountId
  );
}

/**
 * Lookup scoped by tenant + platform + providerAccountId + accountType so legacy
 * `instagram_business` (Facebook Login) and new `instagram_login` (Instagram Login)
 * accounts never collide or overwrite each other even for the same Instagram user ID.
 */
export function findSocialAccountByProviderAndType(
  tenantId: string,
  platform: SocialPlatform,
  providerAccountId: string,
  accountType: SocialAccountType
): SocialAccountRecord | undefined {
  return Object.values(state.accounts).find(
    (a) =>
      a.tenantId === tenantId &&
      a.platform === platform &&
      a.providerAccountId === providerAccountId &&
      a.accountType === accountType
  );
}

export function listSocialAccounts(tenantId: string): SocialAccountRecord[] {
  return Object.values(state.accounts).filter((a) => a.tenantId === tenantId);
}

export function listAllSocialAccounts(): SocialAccountRecord[] {
  return Object.values(state.accounts);
}

export function saveSocialAccount(record: SocialAccountRecord): SocialAccountRecord {
  state.accounts[record.id] = record;
  schedulePersist();
  return record;
}

export function deleteSocialAccountRecord(id: string): void {
  delete state.accounts[id];
  schedulePersist();
}

/** Removes tokens and marks the account disconnected (keeps audit trail fields). */
export function markSocialAccountDisconnected(id: string, reason: string): SocialAccountRecord | undefined {
  const existing = state.accounts[id];
  if (!existing) return undefined;
  const updated: SocialAccountRecord = {
    ...existing,
    status: 'disconnected',
    lastError: reason,
    userTokenEnc: undefined,
    accessTokenEnc: undefined,
    refreshTokenEnc: undefined,
    tokenExpiresAt: undefined,
  };
  state.accounts[id] = updated;
  pushSyncLog({
    tenantId: existing.tenantId,
    accountId: id,
    platform: existing.platform,
    action: 'disconnect',
    status: 'ok',
    message: reason,
  });
  schedulePersist();
  return updated;
}

export function setSocialAccountStatus(
  id: string,
  status: SocialAccountStatus,
  lastError?: string
): SocialAccountRecord | undefined {
  const existing = state.accounts[id];
  if (!existing) return undefined;
  const updated: SocialAccountRecord = { ...existing, status, lastError };
  state.accounts[id] = updated;
  schedulePersist();
  return updated;
}

export function setSocialAccountEnabled(id: string, enabled: boolean): SocialAccountRecord | undefined {
  const existing = state.accounts[id];
  if (!existing) return undefined;
  const updated: SocialAccountRecord = { ...existing, enabled };
  state.accounts[id] = updated;
  schedulePersist();
  return updated;
}

export function touchSocialAccountSync(id: string): void {
  const existing = state.accounts[id];
  if (!existing) return;
  existing.lastSyncAt = new Date().toISOString();
  schedulePersist();
}

export function updateSocialAccountTokens(
  id: string,
  patch: Partial<
    Pick<
      SocialAccountRecord,
      | 'userTokenEnc'
      | 'accessTokenEnc'
      | 'refreshTokenEnc'
      | 'tokenExpiresAt'
      | 'lastRefreshAt'
      | 'lastSyncAt'
      | 'lastError'
      | 'status'
      | 'scope'
      | 'permissions'
      | 'accountName'
      | 'username'
      | 'avatarUrl'
      | 'providerIdentifiers'
    >
  >
): SocialAccountRecord | undefined {
  const existing = state.accounts[id];
  if (!existing) return undefined;
  const updated: SocialAccountRecord = { ...existing, ...patch };
  state.accounts[id] = updated;
  schedulePersist();
  return updated;
}

export function findSocialAccountsByProvider(
  platform: SocialPlatform,
  providerAccountId: string
): SocialAccountRecord[] {
  return Object.values(state.accounts).filter(
    (a) => a.platform === platform && a.providerAccountId === providerAccountId
  );
}

/**
 * Matches webhook entry IDs strictly within the same platform against
 * providerAccountId, igUserId, appScopedId, pageId, or linkedPageId,
 * with optional secondary candidate IDs (e.g. recipient/sender account IDs).
 */
export function findSocialAccountsForWebhook(
  platform: SocialPlatform,
  entryId: string,
  secondaryIds: string[] = []
): SocialAccountRecord[] {
  const matchesId = (a: SocialAccountRecord, candidate: string): boolean => {
    const id = candidate.trim();
    if (!id) return false;
    return (
      a.providerAccountId === id ||
      a.providerIdentifiers?.igUserId === id ||
      a.providerIdentifiers?.appScopedId === id ||
      a.providerIdentifiers?.pageId === id ||
      a.providerIdentifiers?.linkedPageId === id
    );
  };

  const active = Object.values(state.accounts).filter(
    (a) => a.platform === platform && a.status !== 'disconnected' && a.enabled !== false
  );
  const primaryMatches = active.filter((a) => matchesId(a, entryId));
  if (primaryMatches.length > 0) return primaryMatches;

  const cleanSecondary = secondaryIds.map((s) => String(s || '').trim()).filter(Boolean);
  if (cleanSecondary.length === 0) return [];
  return active.filter((a) => cleanSecondary.some((sec) => matchesId(a, sec)));
}

export function toPublicSocialAccount(record: SocialAccountRecord): SocialAccountPublic {
  return {
    id: record.id,
    tenantId: record.tenantId,
    platform: record.platform,
    providerAccountId: record.providerAccountId,
    accountName: record.accountName,
    username: record.username,
    accountType: record.accountType,
    avatarUrl: record.avatarUrl,
    status: record.status,
    enabled: record.enabled !== false,
    permissions: record.permissions,
    tokenExpiresAt: record.tokenExpiresAt,
    refreshSupported: record.refreshSupported,
    connectedAt: record.connectedAt,
    connectedBy: record.connectedBy,
    lastRefreshAt: record.lastRefreshAt,
    lastSyncAt: record.lastSyncAt,
    lastError: record.lastError,
    providerIdentifiers: record.providerIdentifiers,
  };
}

// ==================== CONTACT COMMUNICATION IDENTITIES ====================

export function listContactIdentities(tenantId: string, contactId?: string): ContactCommunicationIdentity[] {
  return state.contactIdentities.filter(
    (i) => i.tenantId === tenantId && (!contactId || i.contactId === contactId)
  );
}

export function findContactIdentityByExternal(
  tenantId: string,
  platform: ContactCommunicationIdentity['platform'],
  externalId: string
): ContactCommunicationIdentity | undefined {
  return state.contactIdentities.find(
    (i) => i.tenantId === tenantId && i.platform === platform && i.externalId === externalId
  );
}

export function upsertContactIdentity(
  input: Omit<ContactCommunicationIdentity, 'id' | 'createdAt'> & { id?: string; createdAt?: string }
): ContactCommunicationIdentity {
  const existing = state.contactIdentities.find(
    (i) =>
      i.tenantId === input.tenantId &&
      i.contactId === input.contactId &&
      i.platform === input.platform &&
      i.externalId === input.externalId
  );
  if (existing) {
    // Never duplicate — refresh descriptive fields only.
    if (input.displayName) existing.displayName = input.displayName;
    if (input.username) existing.username = input.username;
    if (input.avatarUrl) existing.avatarUrl = input.avatarUrl;
    if (input.sourceAccountId) existing.sourceAccountId = input.sourceAccountId;
    if (input.sourceAccountName) existing.sourceAccountName = input.sourceAccountName;
    schedulePersist();
    return existing;
  }
  const record: ContactCommunicationIdentity = {
    id: input.id || `cid_${crypto.randomBytes(8).toString('hex')}`,
    tenantId: input.tenantId,
    contactId: input.contactId,
    platform: input.platform,
    externalId: input.externalId,
    displayName: input.displayName,
    username: input.username,
    avatarUrl: input.avatarUrl,
    sourceAccountId: input.sourceAccountId,
    sourceAccountName: input.sourceAccountName,
    createdAt: input.createdAt || new Date().toISOString(),
    linkedBy: input.linkedBy,
  };
  state.contactIdentities.push(record);
  schedulePersist();
  return record;
}

export function removeContactIdentity(tenantId: string, id: string): boolean {
  const before = state.contactIdentities.length;
  state.contactIdentities = state.contactIdentities.filter((i) => !(i.tenantId === tenantId && i.id === id));
  const removed = state.contactIdentities.length !== before;
  if (removed) schedulePersist();
  return removed;
}

export function reassignContactIdentities(
  tenantId: string,
  fromContactId: string,
  toContactId: string
): { moved: number; deduplicated: number } {
  let moved = 0;
  let deduplicated = 0;
  const targetKeys = new Set(
    state.contactIdentities
      .filter((i) => i.tenantId === tenantId && i.contactId === toContactId)
      .map((i) => `${i.platform}::${i.externalId}`)
  );
  const next: ContactCommunicationIdentity[] = [];
  for (const item of state.contactIdentities) {
    if (item.tenantId === tenantId && item.contactId === fromContactId) {
      const key = `${item.platform}::${item.externalId}`;
      if (targetKeys.has(key)) {
        deduplicated += 1;
        continue;
      }
      targetKeys.add(key);
      next.push({ ...item, contactId: toContactId });
      moved += 1;
    } else {
      next.push(item);
    }
  }
  if (moved > 0 || deduplicated > 0) {
    state.contactIdentities = next;
    schedulePersist();
  }
  return { moved, deduplicated };
}

// ==================== MESSAGE SOURCE METADATA ====================

export function getMessageSource(messageId: string): MessageSourceMetadata | undefined {
  return state.messageSources[messageId];
}

export function setMessageSource(meta: MessageSourceMetadata): void {
  state.messageSources[meta.messageId] = meta;
  schedulePersist();
}

export function getMessageSourcesForConversation(
  tenantId: string,
  conversationId: string
): Record<string, MessageSourceMetadata> {
  const result: Record<string, MessageSourceMetadata> = {};
  for (const [msgId, meta] of Object.entries(state.messageSources)) {
    if (meta.tenantId === tenantId && meta.conversationId === conversationId) {
      result[msgId] = meta;
    }
  }
  return result;
}

export function reassignMessageSourcesConversation(
  tenantId: string,
  fromConversationId: string,
  toConversationId: string
): void {
  let changed = false;
  for (const meta of Object.values(state.messageSources)) {
    if (meta.tenantId === tenantId && meta.conversationId === fromConversationId) {
      meta.conversationId = toConversationId;
      changed = true;
    }
  }
  if (changed) schedulePersist();
}

// ==================== SYNC LOGS ====================

export function pushSyncLog(entry: Omit<SocialSyncLogRecord, 'id' | 'createdAt'>): SocialSyncLogRecord {
  const record: SocialSyncLogRecord = {
    id: `slog_${crypto.randomBytes(6).toString('hex')}`,
    createdAt: new Date().toISOString(),
    ...entry,
  };
  state.syncLogs.unshift(record);
  if (state.syncLogs.length > MAX_SYNC_LOGS) state.syncLogs.length = MAX_SYNC_LOGS;
  schedulePersist();
  return record;
}

export function listSyncLogs(tenantId: string, limit = 50): SocialSyncLogRecord[] {
  return state.syncLogs.filter((l) => l.tenantId === tenantId).slice(0, limit);
}

// ==================== WEBHOOK DEDUPE / EVENT LOG ====================

function pruneWebhookDedupe(now: number): void {
  for (const [key, ts] of Object.entries(state.webhookDedupe)) {
    if (now - ts > WEBHOOK_DEDUPE_TTL_MS) delete state.webhookDedupe[key];
  }
}

/** Idempotent processing helper: returns true when this key was already handled. */
export function isWebhookEventProcessed(key: string): boolean {
  const ts = state.webhookDedupe[key];
  if (!ts) return false;
  if (Date.now() - ts > WEBHOOK_DEDUPE_TTL_MS) {
    delete state.webhookDedupe[key];
    return false;
  }
  return true;
}

export function markWebhookEventProcessed(key: string): void {
  const now = Date.now();
  pruneWebhookDedupe(now);
  state.webhookDedupe[key] = now;
  schedulePersist();
}

export function recordWebhookEvent(entry: Omit<SocialWebhookEventRecord, 'id' | 'receivedAt'>): SocialWebhookEventRecord {
  const record: SocialWebhookEventRecord = {
    id: `swe_${crypto.randomBytes(6).toString('hex')}`,
    receivedAt: new Date().toISOString(),
    ...entry,
  };
  state.webhookEvents.unshift(record);
  if (state.webhookEvents.length > MAX_WEBHOOK_EVENTS) state.webhookEvents.length = MAX_WEBHOOK_EVENTS;
  schedulePersist();
  return record;
}

export function listWebhookEvents(tenantId: string, limit = 50): SocialWebhookEventRecord[] {
  return state.webhookEvents.filter((e) => e.tenantId === tenantId).slice(0, limit);
}

// ==================== PUBLISHED POSTS HISTORY ====================

export function recordPublishedPost(
  entry: Omit<SocialPublishedPostRecord, 'id' | 'createdAt'> & { id?: string; createdAt?: string }
): SocialPublishedPostRecord {
  if (!Array.isArray(state.publishedPosts)) state.publishedPosts = [];
  const record: SocialPublishedPostRecord = {
    id: entry.id || `spub_${crypto.randomBytes(6).toString('hex')}`,
    createdAt: entry.createdAt || new Date().toISOString(),
    ...entry,
  };
  state.publishedPosts.unshift(record);
  if (state.publishedPosts.length > MAX_PUBLISHED_POSTS) {
    state.publishedPosts.length = MAX_PUBLISHED_POSTS;
  }
  schedulePersist();
  return record;
}

export function listPublishedPosts(tenantId: string, limit = 100): SocialPublishedPostRecord[] {
  const list = Array.isArray(state.publishedPosts) ? state.publishedPosts : [];
  return list.filter((p) => p.tenantId === tenantId).slice(0, limit);
}

// ==================== CONTENT ITEMS (DRAFTS / SCHEDULED / MULTI-PUBLISH) ====================

export function saveContentItem(record: SocialContentItemRecord): SocialContentItemRecord {
  if (!Array.isArray(state.contentItems)) state.contentItems = [];
  const idx = state.contentItems.findIndex((i) => i.id === record.id);
  if (idx >= 0) {
    state.contentItems[idx] = record;
  } else {
    state.contentItems.unshift(record);
    if (state.contentItems.length > MAX_CONTENT_ITEMS) {
      // Keep non-completed items (drafts/scheduled/publishing) over oldest terminal records
      const active = state.contentItems.filter((i) => i.status === 'draft' || i.status === 'scheduled' || i.status === 'publishing');
      const terminal = state.contentItems.filter((i) => i.status !== 'draft' && i.status !== 'scheduled' && i.status !== 'publishing');
      const maxTerminal = Math.max(0, MAX_CONTENT_ITEMS - active.length);
      state.contentItems = [...active, ...terminal.slice(0, maxTerminal)];
    }
  }
  schedulePersist();
  return record;
}

export function findContentItemById(id: string): SocialContentItemRecord | undefined {
  const list = Array.isArray(state.contentItems) ? state.contentItems : [];
  return list.find((i) => i.id === id);
}

export function listContentItems(
  tenantId: string,
  options?: { statuses?: SocialContentStatus[]; platform?: SocialPlatform; limit?: number }
): SocialContentItemRecord[] {
  const list = Array.isArray(state.contentItems) ? state.contentItems : [];
  const statusSet = options?.statuses ? new Set(options.statuses) : null;
  return list
    .filter((i) => {
      if (i.tenantId !== tenantId) return false;
      if (statusSet && !statusSet.has(i.status)) return false;
      if (options?.platform && !i.targets.some((t) => t.platform === options.platform)) return false;
      return true;
    })
    .slice(0, options?.limit ?? 200);
}

export function deleteContentItem(tenantId: string, id: string): boolean {
  if (!Array.isArray(state.contentItems)) return false;
  const before = state.contentItems.length;
  state.contentItems = state.contentItems.filter((i) => !(i.tenantId === tenantId && i.id === id));
  const removed = state.contentItems.length !== before;
  if (removed) schedulePersist();
  return removed;
}

export function listDueScheduledContentItems(nowMs = Date.now()): SocialContentItemRecord[] {
  const list = Array.isArray(state.contentItems) ? state.contentItems : [];
  return list.filter((i) => {
    if (i.status !== 'scheduled' || !i.scheduledFor) return false;
    const ts = new Date(i.scheduledFor).getTime();
    return Number.isFinite(ts) && ts <= nowMs;
  });
}

type SocialContentExecutorFn = (
  itemId: string,
  mode: 'initial' | 'retry_failed',
  headerAccessToken?: string
) => Promise<SocialContentItemRecord | undefined>;

let registeredSocialContentExecutor: SocialContentExecutorFn | null = null;

export function registerSocialContentExecutor(fn: SocialContentExecutorFn): void {
  registeredSocialContentExecutor = fn;
}

export async function invokeSocialContentExecutor(
  itemId: string,
  mode: 'initial' | 'retry_failed',
  headerAccessToken?: string
): Promise<SocialContentItemRecord | undefined> {
  if (!registeredSocialContentExecutor) {
    throw new Error('Social publishing executor is not initialized yet.');
  }
  return registeredSocialContentExecutor(itemId, mode, headerAccessToken);
}

// ==================== UNIFIED COMMENTS (DEDUPLICATED, TENANT-ISOLATED) ====================

function commentDedupeKey(c: Pick<UnifiedSocialComment, 'tenantId' | 'platform' | 'accountId' | 'nativePostId' | 'nativeCommentId'>): string {
  return `${c.tenantId}::${c.platform}::${c.accountId}::${c.nativePostId}::${c.nativeCommentId}`;
}

export function upsertUnifiedComments(comments: UnifiedSocialComment[]): UnifiedSocialComment[] {
  if (!Array.isArray(state.unifiedComments)) state.unifiedComments = [];
  if (comments.length === 0) return [];
  const indexByKey = new Map<string, number>();
  state.unifiedComments.forEach((c, idx) => indexByKey.set(commentDedupeKey(c), idx));

  const flattenInput: UnifiedSocialComment[] = [];
  for (const item of comments) {
    const { replies, ...topLevel } = item;
    flattenInput.push(topLevel);
    if (Array.isArray(replies)) {
      for (const r of replies) {
        const { replies: _nested, ...flatReply } = r;
        flattenInput.push(flatReply);
      }
    }
  }

  for (const entry of flattenInput) {
    const key = commentDedupeKey(entry);
    const existingIdx = indexByKey.get(key);
    if (existingIdx !== undefined) {
      state.unifiedComments[existingIdx] = {
        ...state.unifiedComments[existingIdx],
        ...entry,
      };
    } else {
      state.unifiedComments.unshift(entry);
      indexByKey.set(key, 0);
      // Rebuild index map lazily only if multiple inserts happen
      indexByKey.clear();
      state.unifiedComments.forEach((c, idx) => indexByKey.set(commentDedupeKey(c), idx));
    }
  }

  if (state.unifiedComments.length > MAX_UNIFIED_COMMENTS) {
    state.unifiedComments.length = MAX_UNIFIED_COMMENTS;
  }
  schedulePersist();
  return flattenInput;
}

export function listCachedUnifiedComments(
  tenantId: string,
  accountId: string,
  nativePostId: string
): UnifiedSocialComment[] {
  const list = Array.isArray(state.unifiedComments) ? state.unifiedComments : [];
  return list.filter(
    (c) => c.tenantId === tenantId && c.accountId === accountId && c.nativePostId === nativePostId
  );
}

// ==================== YOUTUBE RESUMABLE UPLOAD JOBS ====================

export function saveYouTubeUploadJob(job: YouTubeUploadJobRecord): YouTubeUploadJobRecord {
  if (!Array.isArray(state.youtubeUploadJobs)) state.youtubeUploadJobs = [];
  const idx = state.youtubeUploadJobs.findIndex((j) => j.id === job.id);
  if (idx >= 0) {
    state.youtubeUploadJobs[idx] = job;
  } else {
    state.youtubeUploadJobs.unshift(job);
    if (state.youtubeUploadJobs.length > MAX_YOUTUBE_UPLOAD_JOBS) {
      state.youtubeUploadJobs.length = MAX_YOUTUBE_UPLOAD_JOBS;
    }
  }
  schedulePersist();
  return job;
}

export function findYouTubeUploadJobById(id: string): YouTubeUploadJobRecord | undefined {
  const list = Array.isArray(state.youtubeUploadJobs) ? state.youtubeUploadJobs : [];
  return list.find((j) => j.id === id);
}

export function listYouTubeUploadJobs(tenantId: string, accountId?: string, limit = 50): YouTubeUploadJobRecord[] {
  const list = Array.isArray(state.youtubeUploadJobs) ? state.youtubeUploadJobs : [];
  return list
    .filter((j) => j.tenantId === tenantId && (!accountId || j.accountId === accountId))
    .slice(0, limit);
}


// ==================== TENANT ARCHIVE & PURGE ====================

/**
 * Exports all Social Media records belonging strictly to `tenantId` with ALL
 * encrypted token fields (`accessTokenEnc`, `refreshTokenEnc`, `userTokenEnc`)
 * stripped so archives never contain credentials or secrets.
 */
export function exportTenantSocialSnapshot(tenantId: string): {
  accounts: Array<Omit<SocialAccountRecord, 'accessTokenEnc' | 'refreshTokenEnc' | 'userTokenEnc'>>;
  contactIdentities: ContactCommunicationIdentity[];
  messageSources: Record<string, MessageSourceMetadata>;
  webhookEvents: SocialWebhookEventRecord[];
  syncLogs: SocialSyncLogRecord[];
  publishedPosts: SocialPublishedPostRecord[];
  contentItems: SocialContentItemRecord[];
  unifiedComments: UnifiedSocialComment[];
  youtubeUploadJobs: YouTubeUploadJobRecord[];
} {
  const accounts = Object.values(state.accounts)
    .filter((acc) => acc.tenantId === tenantId)
    .map((acc) => {
      const { accessTokenEnc: _a, refreshTokenEnc: _r, userTokenEnc: _u, ...safe } = acc;
      return safe;
    });
  const contactIdentities = state.contactIdentities.filter((id) => id.tenantId === tenantId);
  const messageSources: Record<string, MessageSourceMetadata> = {};
  for (const [msgId, meta] of Object.entries(state.messageSources)) {
    if (meta?.tenantId === tenantId) {
      messageSources[msgId] = meta;
    }
  }
  const webhookEvents = state.webhookEvents.filter((ev) => ev.tenantId === tenantId);
  const syncLogs = state.syncLogs.filter((log) => log.tenantId === tenantId);
  const publishedPosts = (Array.isArray(state.publishedPosts) ? state.publishedPosts : []).filter(
    (post) => post.tenantId === tenantId
  );
  const contentItems = (Array.isArray(state.contentItems) ? state.contentItems : []).filter(
    (item) => item.tenantId === tenantId
  );
  const unifiedComments = (Array.isArray(state.unifiedComments) ? state.unifiedComments : []).filter(
    (c) => c.tenantId === tenantId
  );
  const youtubeUploadJobs = (Array.isArray(state.youtubeUploadJobs) ? state.youtubeUploadJobs : []).filter(
    (j) => j.tenantId === tenantId
  );

  return {
    accounts,
    contactIdentities,
    messageSources,
    webhookEvents,
    syncLogs,
    publishedPosts,
    contentItems,
    unifiedComments,
    youtubeUploadJobs,
  };
}

/**
 * Removes all Social Media state belonging strictly to `tenantId`.
 */
export function purgeTenantSocialData(tenantId: string): number {
  let removed = 0;
  for (const [id, acc] of Object.entries(state.accounts)) {
    if (acc.tenantId === tenantId) {
      delete state.accounts[id];
      removed += 1;
    }
  }
  const beforeIdentities = state.contactIdentities.length;
  state.contactIdentities = state.contactIdentities.filter((ci) => ci.tenantId !== tenantId);
  removed += beforeIdentities - state.contactIdentities.length;

  for (const [msgId, meta] of Object.entries(state.messageSources)) {
    if (meta?.tenantId === tenantId) {
      delete state.messageSources[msgId];
      removed += 1;
    }
  }
  const beforeWebhooks = state.webhookEvents.length;
  state.webhookEvents = state.webhookEvents.filter((ev) => ev.tenantId !== tenantId);
  removed += beforeWebhooks - state.webhookEvents.length;

  const beforeLogs = state.syncLogs.length;
  state.syncLogs = state.syncLogs.filter((log) => log.tenantId !== tenantId);
  removed += beforeLogs - state.syncLogs.length;

  if (Array.isArray(state.publishedPosts)) {
    const beforePosts = state.publishedPosts.length;
    state.publishedPosts = state.publishedPosts.filter((p) => p.tenantId !== tenantId);
    removed += beforePosts - state.publishedPosts.length;
  }
  if (Array.isArray(state.contentItems)) {
    const beforeItems = state.contentItems.length;
    state.contentItems = state.contentItems.filter((item) => item.tenantId !== tenantId);
    removed += beforeItems - state.contentItems.length;
  }
  if (Array.isArray(state.unifiedComments)) {
    const beforeComments = state.unifiedComments.length;
    state.unifiedComments = state.unifiedComments.filter((c) => c.tenantId !== tenantId);
    removed += beforeComments - state.unifiedComments.length;
  }
  if (Array.isArray(state.youtubeUploadJobs)) {
    const beforeJobs = state.youtubeUploadJobs.length;
    state.youtubeUploadJobs = state.youtubeUploadJobs.filter((j) => j.tenantId !== tenantId);
    removed += beforeJobs - state.youtubeUploadJobs.length;
  }
  if (removed > 0) {
    schedulePersist();
  }
  return removed;
}

// ==================== TOKEN ENCRYPTION ====================

export function encryptSocialToken(plaintext: string): string {
  return encryptAuthPayload(plaintext, resolveSocialTokenKey());
}

export function decryptSocialToken(envelope: string): string {
  return decryptAuthPayload(envelope, resolveSocialTokenKey());
}
