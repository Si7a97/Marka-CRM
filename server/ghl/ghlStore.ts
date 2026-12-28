import crypto from 'node:crypto';
import { decryptAuthPayload, encryptAuthPayload, resolveEncryptionKey } from '../credentialCrypto.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';

/**
 * Durable GoHighLevel integration state.
 *
 * Persisted as a single JSON document in `app_meta` (same pattern as the
 * workflow/AI v2 stores) so no schema migration is required. Access tokens are
 * stored ONLY as AES-256-GCM envelopes produced by server/credentialCrypto.ts
 * and are never returned to API callers.
 */

const META_KEY = 'ghl_integration_v1';

export interface GhlInstallationRecord {
  companyId: string;
  companyName?: string;
  tenantId?: string;
  status: 'active' | 'uninstalled';
  installedAt: string;
  uninstalledAt?: string;
  lastEventAt?: string;
  agencyAccessTokenEnc?: string;
  agencyRefreshTokenEnc?: string;
  agencyTokenExpiresAt?: string;
  agencyScope?: string;
  pendingLocations?: Array<{ locationId: string; name?: string }>;
}

export interface GhlLocationRecord {
  locationId: string;
  companyId?: string;
  locationName?: string;
  tenantId?: string;
  linkedAt?: string;
  linkedBy?: string;
  accessTokenEnc?: string;
  refreshTokenEnc?: string;
  tokenExpiresAt?: string;
  scope?: string;
  ghlUserId?: string;
  userType?: 'Location' | 'Company';
  status: 'connected' | 'needs_reauth' | 'unlinked' | 'error';
  lastError?: string;
  lastRefreshAt?: string;
  lastVerifiedAt?: string;
  connectedAt?: string;
  updatedAt: string;
}

export interface GhlParticipantMappingRecord {
  id: string;
  tenantId: string;
  locationId: string;
  conversationId: string;
  participantJid: string;
  participantPhone?: string;
  participantName?: string;
  ghlContactId: string;
  ghlContactName?: string;
  createdAt: string;
  createdBy?: string;
}

export interface GhlNativeSyncRecord {
  key: string;
  tenantId: string;
  locationId: string;
  messageId: string;
  conversationId: string;
  direction: 'inbound' | 'outbound';
  status: 'synced' | 'failed' | 'unsupported';
  ghlMessageId?: string;
  error?: string;
  createdAt: string;
}

export interface GhlTriggerFilter {
  field: string;
  id?: string;
  operator: string;
  title?: string;
  type?: string;
  value: unknown;
}

export interface GhlTriggerSubscriptionRecord {
  id: string;
  triggerKey: string;
  locationId: string;
  tenantId: string;
  companyId?: string;
  workflowId?: string;
  targetUrl: string;
  filters: GhlTriggerFilter[];
  version?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GhlWorkflowConfigRecord {
  locationId: string;
  tenantId: string;
  outboundWebhookUrl?: string;
  outboundSigningSecretEnc?: string;
  outboundSigningSecretHint?: string;
  enabledEvents: string[];
  outboundEnabled: boolean;
  actionTokenHash?: string;
  actionTokenHint?: string;
  updatedAt: string;
}

export interface GhlWorkflowDeliveryRecord {
  id: string;
  tenantId: string;
  locationId: string;
  targetType: 'marketplace_trigger' | 'outbound_webhook' | 'workflow_action' | 'ghl_ai_reply';
  eventKey: string;
  eventId: string;
  groupId?: string;
  status: 'delivered' | 'failed' | 'skipped' | 'duplicate';
  httpStatus?: number;
  attempts: number;
  error?: string;
  createdAt: string;
}

export interface GhlSsoUserBindingRecord {
  id: string;
  tenantId: string;
  locationId: string;
  ghlUserId: string;
  companyId?: string;
  autoRebhUserId: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

interface GhlState {
  installations: Record<string, GhlInstallationRecord>;
  locations: Record<string, GhlLocationRecord>;
  participantMappings: GhlParticipantMappingRecord[];
  syncRecords: Record<string, GhlNativeSyncRecord>;
  webhookDedupe: Record<string, number>;
  triggerSubscriptions: GhlTriggerSubscriptionRecord[];
  workflowConfigs: Record<string, GhlWorkflowConfigRecord>;
  workflowDeliveries: GhlWorkflowDeliveryRecord[];
  ssoUserBindings: GhlSsoUserBindingRecord[];
}

function emptyState(): GhlState {
  return {
    installations: {},
    locations: {},
    participantMappings: [],
    syncRecords: {},
    webhookDedupe: {},
    triggerSubscriptions: [],
    workflowConfigs: {},
    workflowDeliveries: [],
    ssoUserBindings: [],
  };
}

let state: GhlState = emptyState();
let hydrated = false;
let persistChain: Promise<void> = Promise.resolve();

function schedulePersist(): void {
  if (!isPostgresConfigured()) return;
  const snapshot = JSON.parse(JSON.stringify(state)) as GhlState;
  persistChain = persistChain
    .then(() => saveAppMeta(META_KEY, snapshot))
    .catch((err) => {
      console.error('[GhlStore] Failed to persist integration state:', err instanceof Error ? err.message : err);
    });
}

export async function hydrateGhlStore(): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  if (!isPostgresConfigured()) return;
  try {
    const stored = await getAppMeta<Partial<GhlState>>(META_KEY);
    if (stored && typeof stored === 'object') {
      state = {
        installations: stored.installations || {},
        locations: stored.locations || {},
        participantMappings: Array.isArray(stored.participantMappings) ? stored.participantMappings : [],
        syncRecords: stored.syncRecords || {},
        webhookDedupe: stored.webhookDedupe || {},
        triggerSubscriptions: Array.isArray(stored.triggerSubscriptions) ? stored.triggerSubscriptions : [],
        workflowConfigs: stored.workflowConfigs || {},
        workflowDeliveries: Array.isArray(stored.workflowDeliveries) ? stored.workflowDeliveries : [],
        ssoUserBindings: Array.isArray(stored.ssoUserBindings) ? stored.ssoUserBindings : [],
      };
    }
  } catch (err) {
    console.error('[GhlStore] Hydration error:', err instanceof Error ? err.message : err);
  }
}

export function resetGhlStoreForTests(): void {
  state = emptyState();
  hydrated = false;
}

// ==================== TOKEN ENCRYPTION ====================

function resolveGhlKey(): Buffer {
  const override = (process.env.GHL_TOKEN_ENCRYPTION_KEY || '').trim();
  const key = override ? resolveEncryptionKey(override) : resolveEncryptionKey();
  if (!key) {
    throw new Error(
      'GHL token encryption key is not configured. Set GHL_TOKEN_ENCRYPTION_KEY or WA_AUTH_ENCRYPTION_KEY.'
    );
  }
  return key;
}

export function encryptGhlToken(plaintext: string): string {
  return encryptAuthPayload(plaintext, resolveGhlKey());
}

export function decryptGhlToken(envelope: string): string {
  return decryptAuthPayload(envelope, resolveGhlKey());
}

// ==================== INSTALLATIONS ====================

export function upsertInstallation(input: {
  companyId: string;
  companyName?: string;
  status?: 'active' | 'uninstalled';
  eventAt?: string;
}): GhlInstallationRecord {
  const now = input.eventAt || new Date().toISOString();
  const existing = state.installations[input.companyId];
  const record: GhlInstallationRecord = {
    companyId: input.companyId,
    companyName: input.companyName || existing?.companyName,
    status: input.status || existing?.status || 'active',
    installedAt: existing?.installedAt || now,
    uninstalledAt: input.status === 'uninstalled' ? now : existing?.uninstalledAt,
    lastEventAt: now,
  };
  state.installations[input.companyId] = record;
  schedulePersist();
  return record;
}

export function getInstallation(companyId: string): GhlInstallationRecord | undefined {
  return state.installations[companyId];
}

export function upsertAgencyInstallationConnection(input: {
  companyId: string;
  tenantId?: string;
  accessToken: string;
  refreshToken?: string;
  expiresInSeconds?: number;
  scope?: string;
  pendingLocations?: Array<{ locationId: string; name?: string }>;
}): GhlInstallationRecord {
  const now = new Date().toISOString();
  const existing = state.installations[input.companyId];
  const record: GhlInstallationRecord = {
    companyId: input.companyId,
    companyName: existing?.companyName,
    tenantId: existing?.tenantId || input.tenantId,
    status: 'active',
    installedAt: existing?.installedAt || now,
    uninstalledAt: undefined,
    lastEventAt: now,
    agencyAccessTokenEnc: encryptGhlToken(input.accessToken),
    agencyRefreshTokenEnc: input.refreshToken
      ? encryptGhlToken(input.refreshToken)
      : existing?.agencyRefreshTokenEnc,
    agencyTokenExpiresAt:
      typeof input.expiresInSeconds === 'number' && input.expiresInSeconds > 0
        ? new Date(Date.now() + input.expiresInSeconds * 1000).toISOString()
        : existing?.agencyTokenExpiresAt,
    agencyScope: input.scope ?? existing?.agencyScope,
    pendingLocations: input.pendingLocations ?? existing?.pendingLocations,
  };
  state.installations[input.companyId] = record;
  schedulePersist();
  return record;
}

export function getDecryptedAgencyAccessToken(companyId: string, tenantId: string): string | null {
  const rec = state.installations[companyId];
  if (!rec || rec.status !== 'active' || rec.tenantId !== tenantId || !rec.agencyAccessTokenEnc) {
    return null;
  }
  try {
    return decryptGhlToken(rec.agencyAccessTokenEnc);
  } catch {
    return null;
  }
}

export function listPendingAgencyLocationsForTenant(
  tenantId: string
): Array<{ companyId: string; locationId: string; name?: string }> {
  const out: Array<{ companyId: string; locationId: string; name?: string }> = [];
  for (const inst of Object.values(state.installations)) {
    if (inst.status !== 'active' || inst.tenantId !== tenantId || !inst.agencyAccessTokenEnc) continue;
    for (const loc of inst.pendingLocations || []) {
      const existing = state.locations[loc.locationId];
      if (existing?.tenantId && existing.tenantId !== tenantId) continue;
      if (existing?.tenantId === tenantId && existing.status === 'connected') continue;
      out.push({ companyId: inst.companyId, locationId: loc.locationId, name: loc.name });
    }
  }
  return out;
}

// ==================== LOCATIONS ====================

export function getLocation(locationId: string): GhlLocationRecord | undefined {
  return state.locations[locationId];
}

export function listLocationsForTenant(tenantId: string): GhlLocationRecord[] {
  return Object.values(state.locations).filter((loc) => loc.tenantId === tenantId);
}

/** Strictly unowned, active/connected locations (never exposes another tenant's record). */
export function listUnownedLocations(): GhlLocationRecord[] {
  return Object.values(state.locations).filter((loc) => !loc.tenantId && loc.status !== 'unlinked');
}

export function getLocationsSnapshot(): Record<string, GhlLocationRecord> {
  return state.locations;
}

export function findLinkedLocationForTenant(tenantId: string, locationId?: string): GhlLocationRecord | undefined {
  if (locationId) {
    const loc = state.locations[locationId];
    return loc && loc.tenantId === tenantId && loc.status !== 'unlinked' ? loc : undefined;
  }
  return Object.values(state.locations).find((loc) => loc.tenantId === tenantId && loc.status !== 'unlinked');
}

export function upsertLocationConnection(input: {
  locationId: string;
  companyId?: string;
  locationName?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresInSeconds?: number;
  scope?: string;
  ghlUserId?: string;
  userType?: 'Location' | 'Company';
  status?: GhlLocationRecord['status'];
  lastError?: string;
}): GhlLocationRecord {
  const now = new Date().toISOString();
  const existing = state.locations[input.locationId];
  const record: GhlLocationRecord = {
    ...(existing || { locationId: input.locationId, status: 'connected' as const, updatedAt: now }),
    locationId: input.locationId,
    companyId: input.companyId ?? existing?.companyId,
    locationName: input.locationName ?? existing?.locationName,
    scope: input.scope ?? existing?.scope,
    ghlUserId: input.ghlUserId ?? existing?.ghlUserId,
    userType: input.userType ?? existing?.userType,
    status: input.status ?? existing?.status ?? 'connected',
    lastError: input.lastError,
    connectedAt: existing?.connectedAt || now,
    updatedAt: now,
  };
  if (input.accessToken) {
    record.accessTokenEnc = encryptGhlToken(input.accessToken);
  }
  if (input.refreshToken) {
    record.refreshTokenEnc = encryptGhlToken(input.refreshToken);
  }
  if (typeof input.expiresInSeconds === 'number' && input.expiresInSeconds > 0) {
    record.tokenExpiresAt = new Date(Date.now() + input.expiresInSeconds * 1000).toISOString();
  }
  state.locations[input.locationId] = record;
  schedulePersist();
  return record;
}

/**
 * Links a GHL location to an AutoRebh tenant. A location can belong to exactly
 * one tenant; re-linking to the same tenant is idempotent, linking to a
 * different tenant is rejected.
 */
export function linkLocationToTenant(input: {
  locationId: string;
  tenantId: string;
  linkedBy?: string;
}):
  | { ok: true; location: GhlLocationRecord }
  | { ok: false; error: string; code: 'NOT_FOUND' | 'CONFLICT' | 'UNLINKED' } {
  const existing = state.locations[input.locationId];
  if (!existing) {
    return { ok: false, code: 'NOT_FOUND', error: 'GHL location is not connected. Complete OAuth first.' };
  }
  if (existing.status === 'unlinked') {
    return { ok: false, code: 'UNLINKED', error: 'GHL location connection was removed. Reconnect it first.' };
  }
  if (existing.tenantId && existing.tenantId !== input.tenantId) {
    return { ok: false, code: 'CONFLICT', error: 'This GHL location is already linked to another workspace.' };
  }
  const now = new Date().toISOString();
  existing.tenantId = input.tenantId;
  existing.linkedAt = existing.linkedAt || now;
  existing.linkedBy = input.linkedBy;
  existing.updatedAt = now;
  schedulePersist();
  return { ok: true, location: existing };
}

export function unlinkLocationFromTenant(locationId: string, tenantId: string): boolean {
  const existing = state.locations[locationId];
  if (!existing || existing.tenantId !== tenantId) return false;
  existing.tenantId = undefined;
  existing.linkedAt = undefined;
  existing.linkedBy = undefined;
  existing.updatedAt = new Date().toISOString();
  // Purge SSO user bindings for this location so stale bindings can never cross tenants.
  state.ssoUserBindings = state.ssoUserBindings.filter((b) => b.locationId !== locationId);
  schedulePersist();
  return true;
}

export function markLocationStatus(
  locationId: string,
  status: GhlLocationRecord['status'],
  lastError?: string
): void {
  const existing = state.locations[locationId];
  if (!existing) return;
  existing.status = status;
  existing.lastError = lastError;
  existing.updatedAt = new Date().toISOString();
  if (status === 'connected') existing.lastVerifiedAt = existing.updatedAt;
  schedulePersist();
}

export function getDecryptedAccessToken(locationId: string): string | null {
  const loc = state.locations[locationId];
  if (!loc?.accessTokenEnc) return null;
  try {
    return decryptGhlToken(loc.accessTokenEnc);
  } catch {
    return null;
  }
}

export function getDecryptedRefreshToken(locationId: string): string | null {
  const loc = state.locations[locationId];
  if (!loc?.refreshTokenEnc) return null;
  try {
    return decryptGhlToken(loc.refreshTokenEnc);
  } catch {
    return null;
  }
}

/** Public, secret-free view of a location for API responses. */
export function toPublicLocation(loc: GhlLocationRecord) {
  return {
    locationId: loc.locationId,
    companyId: loc.companyId,
    locationName: loc.locationName,
    tenantId: loc.tenantId,
    status: loc.status,
    scope: loc.scope,
    tokenExpiresAt: loc.tokenExpiresAt,
    lastError: loc.lastError,
    lastRefreshAt: loc.lastRefreshAt,
    lastVerifiedAt: loc.lastVerifiedAt,
    connectedAt: loc.connectedAt,
    linkedAt: loc.linkedAt,
    updatedAt: loc.updatedAt,
  };
}

// ==================== PARTICIPANT MAPPINGS ====================

export function listParticipantMappings(tenantId: string, conversationId?: string): GhlParticipantMappingRecord[] {
  return state.participantMappings.filter(
    (m) => m.tenantId === tenantId && (!conversationId || m.conversationId === conversationId)
  );
}

export function findParticipantMapping(
  tenantId: string,
  locationId: string,
  conversationId: string,
  participantJid: string
): GhlParticipantMappingRecord | undefined {
  return state.participantMappings.find(
    (m) =>
      m.tenantId === tenantId &&
      m.locationId === locationId &&
      m.conversationId === conversationId &&
      m.participantJid === participantJid
  );
}

export function findMappingByGhlContact(
  tenantId: string,
  locationId: string,
  ghlContactId: string
): GhlParticipantMappingRecord | undefined {
  return state.participantMappings.find(
    (m) => m.tenantId === tenantId && m.locationId === locationId && m.ghlContactId === ghlContactId
  );
}

export function upsertParticipantMapping(input: {
  tenantId: string;
  locationId: string;
  conversationId: string;
  participantJid: string;
  participantPhone?: string;
  participantName?: string;
  ghlContactId: string;
  ghlContactName?: string;
  createdBy?: string;
}): GhlParticipantMappingRecord {
  const existing = findParticipantMapping(
    input.tenantId,
    input.locationId,
    input.conversationId,
    input.participantJid
  );
  const now = new Date().toISOString();
  if (existing) {
    existing.ghlContactId = input.ghlContactId;
    existing.ghlContactName = input.ghlContactName ?? existing.ghlContactName;
    existing.participantPhone = input.participantPhone ?? existing.participantPhone;
    existing.participantName = input.participantName ?? existing.participantName;
    existing.createdBy = input.createdBy ?? existing.createdBy;
    schedulePersist();
    return existing;
  }
  const record: GhlParticipantMappingRecord = {
    id: `ghlmap_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    tenantId: input.tenantId,
    locationId: input.locationId,
    conversationId: input.conversationId,
    participantJid: input.participantJid,
    participantPhone: input.participantPhone,
    participantName: input.participantName,
    ghlContactId: input.ghlContactId,
    ghlContactName: input.ghlContactName,
    createdAt: now,
    createdBy: input.createdBy,
  };
  state.participantMappings.push(record);
  schedulePersist();
  return record;
}

export function deleteParticipantMapping(tenantId: string, mappingId: string): boolean {
  const idx = state.participantMappings.findIndex((m) => m.tenantId === tenantId && m.id === mappingId);
  if (idx === -1) return false;
  state.participantMappings.splice(idx, 1);
  schedulePersist();
  return true;
}

// ==================== NATIVE SYNC RECORDS ====================

export function getNativeSyncRecord(key: string): GhlNativeSyncRecord | undefined {
  return state.syncRecords[key];
}

export function recordNativeSync(record: GhlNativeSyncRecord): void {
  state.syncRecords[record.key] = record;
  const keys = Object.keys(state.syncRecords);
  if (keys.length > 5000) {
    for (const oldKey of keys.slice(0, keys.length - 5000)) delete state.syncRecords[oldKey];
  }
  schedulePersist();
}

// ==================== WEBHOOK IDEMPOTENCY ====================

export function isWebhookProcessed(key: string): boolean {
  const exp = state.webhookDedupe[key];
  return Boolean(exp && exp > Date.now());
}

export function markWebhookProcessed(key: string, ttlMs = 24 * 60 * 60 * 1000): boolean {
  const now = Date.now();
  for (const [k, exp] of Object.entries(state.webhookDedupe)) {
    if (exp <= now) delete state.webhookDedupe[k];
  }
  if (state.webhookDedupe[key] && state.webhookDedupe[key] > now) return false;
  state.webhookDedupe[key] = now + ttlMs;
  schedulePersist();
  return true;
}

// ==================== WORKFLOW TRIGGER SUBSCRIPTIONS ====================

export function upsertTriggerSubscription(input: {
  id: string;
  triggerKey: string;
  locationId: string;
  tenantId: string;
  companyId?: string;
  workflowId?: string;
  targetUrl: string;
  filters?: GhlTriggerFilter[];
  version?: string;
}): GhlTriggerSubscriptionRecord {
  const now = new Date().toISOString();
  const idx = state.triggerSubscriptions.findIndex(
    (s) => s.id === input.id && s.locationId === input.locationId && s.triggerKey === input.triggerKey
  );
  if (idx >= 0) {
    const updated: GhlTriggerSubscriptionRecord = {
      ...state.triggerSubscriptions[idx],
      tenantId: input.tenantId,
      companyId: input.companyId ?? state.triggerSubscriptions[idx].companyId,
      workflowId: input.workflowId ?? state.triggerSubscriptions[idx].workflowId,
      targetUrl: input.targetUrl,
      filters: Array.isArray(input.filters) ? input.filters : [],
      version: input.version ?? state.triggerSubscriptions[idx].version,
      updatedAt: now,
    };
    state.triggerSubscriptions[idx] = updated;
    schedulePersist();
    return updated;
  }
  const created: GhlTriggerSubscriptionRecord = {
    id: input.id,
    triggerKey: input.triggerKey,
    locationId: input.locationId,
    tenantId: input.tenantId,
    companyId: input.companyId,
    workflowId: input.workflowId,
    targetUrl: input.targetUrl,
    filters: Array.isArray(input.filters) ? input.filters : [],
    version: input.version,
    createdAt: now,
    updatedAt: now,
  };
  state.triggerSubscriptions.push(created);
  schedulePersist();
  return created;
}

export function deleteTriggerSubscription(id: string, locationId: string, triggerKey?: string): boolean {
  const before = state.triggerSubscriptions.length;
  state.triggerSubscriptions = state.triggerSubscriptions.filter(
    (s) => !(s.id === id && s.locationId === locationId && (!triggerKey || s.triggerKey === triggerKey))
  );
  const changed = state.triggerSubscriptions.length !== before;
  if (changed) schedulePersist();
  return changed;
}

export function listTriggerSubscriptions(tenantId: string, locationId?: string): GhlTriggerSubscriptionRecord[] {
  return state.triggerSubscriptions.filter(
    (s) => s.tenantId === tenantId && (!locationId || s.locationId === locationId)
  );
}

// ==================== WORKFLOW CONFIGS (WEBHOOK & ACTION TOKEN) ====================

export function getWorkflowConfig(locationId: string): GhlWorkflowConfigRecord | undefined {
  return state.workflowConfigs[locationId];
}

export function upsertWorkflowConfig(input: {
  locationId: string;
  tenantId: string;
  outboundWebhookUrl?: string;
  outboundSigningSecret?: string;
  enabledEvents?: string[];
  outboundEnabled?: boolean;
  actionTokenHash?: string;
  actionTokenHint?: string;
}): GhlWorkflowConfigRecord {
  const existing = state.workflowConfigs[input.locationId];
  const now = new Date().toISOString();
  const next: GhlWorkflowConfigRecord = {
    locationId: input.locationId,
    tenantId: input.tenantId,
    outboundWebhookUrl:
      input.outboundWebhookUrl !== undefined ? input.outboundWebhookUrl || undefined : existing?.outboundWebhookUrl,
    outboundSigningSecretEnc: input.outboundSigningSecret
      ? encryptGhlToken(input.outboundSigningSecret)
      : existing?.outboundSigningSecretEnc,
    outboundSigningSecretHint: input.outboundSigningSecret
      ? `…${input.outboundSigningSecret.slice(-4)}`
      : existing?.outboundSigningSecretHint,
    enabledEvents: Array.isArray(input.enabledEvents) ? input.enabledEvents : existing?.enabledEvents || [],
    outboundEnabled:
      typeof input.outboundEnabled === 'boolean' ? input.outboundEnabled : existing?.outboundEnabled ?? false,
    actionTokenHash: input.actionTokenHash ?? existing?.actionTokenHash,
    actionTokenHint: input.actionTokenHint ?? existing?.actionTokenHint,
    updatedAt: now,
  };
  state.workflowConfigs[input.locationId] = next;
  schedulePersist();
  return next;
}

export function getDecryptedWorkflowSigningSecret(locationId: string): string | null {
  const cfg = state.workflowConfigs[locationId];
  if (!cfg?.outboundSigningSecretEnc) return null;
  try {
    return decryptGhlToken(cfg.outboundSigningSecretEnc);
  } catch {
    return null;
  }
}

export function toPublicWorkflowConfig(cfg: GhlWorkflowConfigRecord | undefined, locationId: string) {
  return {
    locationId,
    outboundEnabled: Boolean(cfg?.outboundEnabled),
    outboundWebhookUrl: cfg?.outboundWebhookUrl || '',
    outboundSigningSecretConfigured: Boolean(cfg?.outboundSigningSecretEnc),
    outboundSigningSecretHint: cfg?.outboundSigningSecretHint || null,
    enabledEvents: cfg?.enabledEvents || [],
    actionTokenConfigured: Boolean(cfg?.actionTokenHash),
    actionTokenHint: cfg?.actionTokenHint || null,
    updatedAt: cfg?.updatedAt || null,
  };
}

// ==================== WORKFLOW DELIVERIES (METADATA ONLY) ====================

export function recordWorkflowDelivery(
  entry: Omit<GhlWorkflowDeliveryRecord, 'id' | 'createdAt'>
): GhlWorkflowDeliveryRecord {
  const record: GhlWorkflowDeliveryRecord = {
    ...entry,
    id: `ghldel_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    createdAt: new Date().toISOString(),
  };
  state.workflowDeliveries.unshift(record);
  if (state.workflowDeliveries.length > 250) {
    state.workflowDeliveries = state.workflowDeliveries.slice(0, 250);
  }
  schedulePersist();
  return record;
}

export function listWorkflowDeliveries(tenantId: string, locationId?: string, limit = 50): GhlWorkflowDeliveryRecord[] {
  return state.workflowDeliveries
    .filter((d) => d.tenantId === tenantId && (!locationId || d.locationId === locationId))
    .slice(0, Math.min(Math.max(limit, 1), 100));
}

// ==================== GHL SSO USER BINDINGS ====================

export function upsertSsoUserBinding(input: {
  tenantId: string;
  locationId: string;
  ghlUserId: string;
  companyId?: string;
  autoRebhUserId: string;
}): GhlSsoUserBindingRecord {
  const now = new Date().toISOString();
  const existing = state.ssoUserBindings.find(
    (b) => b.tenantId === input.tenantId && b.locationId === input.locationId && b.ghlUserId === input.ghlUserId
  );
  if (existing) {
    existing.autoRebhUserId = input.autoRebhUserId;
    if (input.companyId) existing.companyId = input.companyId;
    existing.updatedAt = now;
    schedulePersist();
    return existing;
  }
  const record: GhlSsoUserBindingRecord = {
    id: `ghlsso_${crypto.randomBytes(10).toString('hex')}`,
    tenantId: input.tenantId,
    locationId: input.locationId,
    ghlUserId: input.ghlUserId,
    companyId: input.companyId,
    autoRebhUserId: input.autoRebhUserId,
    createdAt: now,
    updatedAt: now,
  };
  state.ssoUserBindings.push(record);
  schedulePersist();
  return record;
}

export function findSsoUserBinding(
  locationId: string,
  ghlUserId: string,
  tenantId?: string
): GhlSsoUserBindingRecord | undefined {
  return state.ssoUserBindings.find(
    (b) => b.locationId === locationId && b.ghlUserId === ghlUserId && (!tenantId || b.tenantId === tenantId)
  );
}

export function listSsoUserBindingsForLocation(tenantId: string, locationId?: string): GhlSsoUserBindingRecord[] {
  return state.ssoUserBindings.filter((b) => b.tenantId === tenantId && (!locationId || b.locationId === locationId));
}

export function deleteSsoUserBinding(tenantId: string, bindingId: string): boolean {
  const before = state.ssoUserBindings.length;
  state.ssoUserBindings = state.ssoUserBindings.filter((b) => !(b.tenantId === tenantId && b.id === bindingId));
  if (state.ssoUserBindings.length === before) return false;
  schedulePersist();
  return true;
}

export function touchSsoUserBinding(bindingId: string): void {
  const found = state.ssoUserBindings.find((b) => b.id === bindingId);
  if (!found) return;
  found.lastUsedAt = new Date().toISOString();
  schedulePersist();
}

export function getGhlStoreCounts(): {
  installations: number;
  locations: number;
  mappings: number;
  syncRecords: number;
  triggerSubscriptions: number;
  workflowDeliveries: number;
  ssoUserBindings: number;
} {
  return {
    installations: Object.keys(state.installations).length,
    locations: Object.keys(state.locations).length,
    mappings: state.participantMappings.length,
    syncRecords: Object.keys(state.syncRecords).length,
    triggerSubscriptions: state.triggerSubscriptions.length,
    workflowDeliveries: state.workflowDeliveries.length,
    ssoUserBindings: state.ssoUserBindings.length,
  };
}



