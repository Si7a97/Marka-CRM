import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppStoreData, Tenant } from '../src/types.ts';
import { resolvePersistencePaths } from './persistence.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from './postgresStore.ts';
import { exportTenantSocialSnapshot, purgeTenantSocialData } from './social/socialStore.ts';

export interface TenantArchiveCounts {
  contacts: number;
  conversations: number;
  messages: number;
  notes: number;
  tasks: number;
  opportunities: number;
  pipelines: number;
  workflows: number;
  executions: number;
  aiAgents: number;
  knowledgeDocs: number;
  snippets: number;
  users: number;
  socialAccounts: number;
  socialContentItems: number;
  socialPublishedPosts: number;
  auditLogs: number;
}

export interface TenantArchiveMetadata {
  id: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  reason: 'manual' | 'pre_delete';
  createdAt: string;
  createdByUserId: string;
  createdByName: string;
  sizeBytes: number;
  sha256: string;
  counts: TenantArchiveCounts;
}

export interface TenantArchivePayload {
  format: 'marka-business-archive-v1';
  metadata: TenantArchiveMetadata;
  tenant: Tenant;
  data: {
    contacts: AppStoreData['contacts'];
    conversations: AppStoreData['conversations'];
    messages: AppStoreData['messages'];
    outgoingQueue: NonNullable<AppStoreData['outgoingQueue']>;
    notes: AppStoreData['notes'];
    tasks: AppStoreData['tasks'];
    tags: AppStoreData['tags'];
    customFields: AppStoreData['customFields'];
    pipelines: AppStoreData['pipelines'];
    opportunities: AppStoreData['opportunities'];
    workflows: AppStoreData['workflows'];
    executions: AppStoreData['executions'];
    snippets: NonNullable<AppStoreData['snippets']>;
    mediaAssets: NonNullable<AppStoreData['mediaAssets']>;
    lidMappings: Record<string, string>;
    contactAvatarCache: Record<string, unknown>;
    aiProviders: Array<Record<string, unknown>>;
    aiAgents: AppStoreData['aiAgents'];
    knowledgeDocs: AppStoreData['knowledgeDocs'];
    sessions: Array<Record<string, unknown>>;
    users: AppStoreData['users'];
    authUsers: Array<Record<string, unknown>>;
    accountAdmins: Array<Record<string, unknown>>;
    auditLogs: AppStoreData['auditLogs'];
    social: ReturnType<typeof exportTenantSocialSnapshot>;
  };
}

const ARCHIVE_INDEX_META_KEY = 'tenant_archives_index_v1';
const ARCHIVE_DATA_META_PREFIX = 'tenant_archive_data_v1_';
const ARCHIVE_ID_REGEX = /^tarch_[a-zA-Z0-9_-]{8,80}$/;

function resolveArchiveDir(): string {
  const { backupsDir } = resolvePersistencePaths();
  const dir = path.resolve(backupsDir, 'tenant_archives');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveSafeArchiveFilePath(archiveId: string): string {
  if (!ARCHIVE_ID_REGEX.test(archiveId)) {
    throw new Error('Invalid archive ID.');
  }
  const baseDir = resolveArchiveDir();
  const resolved = path.resolve(baseDir, `${archiveId}.json`);
  const prefix = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  if (!resolved.startsWith(prefix)) {
    throw new Error('Invalid archive path.');
  }
  return resolved;
}

function resolveSafeIndexFilePath(): string {
  const baseDir = resolveArchiveDir();
  const resolved = path.resolve(baseDir, 'index.json');
  const prefix = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  if (!resolved.startsWith(prefix)) {
    throw new Error('Invalid archive index path.');
  }
  return resolved;
}

function readIndexFromFile(): TenantArchiveMetadata[] {
  try {
    const filePath = resolveSafeIndexFilePath();
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TenantArchiveMetadata[]) : [];
  } catch {
    return [];
  }
}

function writeIndexToFile(index: TenantArchiveMetadata[]): void {
  const filePath = resolveSafeIndexFilePath();
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(index, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

async function loadIndex(usePg: boolean): Promise<TenantArchiveMetadata[]> {
  if (usePg && isPostgresConfigured()) {
    try {
      const fromDb = await getAppMeta<TenantArchiveMetadata[]>(ARCHIVE_INDEX_META_KEY);
      if (Array.isArray(fromDb)) return fromDb;
    } catch (err) {
      console.error('[TenantArchive] Failed to load index from Postgres, falling back to disk:', err);
    }
  }
  return readIndexFromFile();
}

async function saveIndex(index: TenantArchiveMetadata[], usePg: boolean): Promise<void> {
  try {
    writeIndexToFile(index);
  } catch (err) {
    console.warn('[TenantArchive] Disk index write failed:', err);
  }
  if (usePg && isPostgresConfigured()) {
    await saveAppMeta(ARCHIVE_INDEX_META_KEY, index);
  }
}

function sanitizeSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'business'
  );
}

export function sanitizeArchiveFilename(slug: string, createdAt: string): string {
  const safeSlug = sanitizeSlug(slug || 'business');
  const datePart = (createdAt || new Date().toISOString()).slice(0, 10).replace(/[^0-9-]/g, '');
  return `marka-business-${safeSlug}-${datePart || 'export'}.json`;
}

function sanitizeProvider(provider: Record<string, unknown>): Record<string, unknown> {
  // Never export raw API keys or credentials
  const {
    apiKey: _apiKey,
    apiKeyEnc: _apiKeyEnc,
    secret: _secret,
    accessToken: _accessToken,
    refreshToken: _refreshToken,
    ...safe
  } = provider;
  return safe;
}

function sanitizeSession(session: Record<string, unknown>): Record<string, unknown> {
  // Keep metadata only; never include raw QR/pairing secrets or auth keys
  const { qrPayload: _qr, qrImageDataUrl: _qrImg, pairingCode: _pc, ...safe } = session;
  return safe;
}

function buildArchivePayload(
  store: AppStoreData,
  tenant: Tenant,
  meta: Omit<TenantArchiveMetadata, 'sizeBytes' | 'sha256'>
): TenantArchivePayload {
  const tenantId = tenant.id;
  const contacts = (store.contacts || []).filter((c) => c.tenantId === tenantId);
  const conversations = (store.conversations || []).filter((c) => c.tenantId === tenantId);
  const messages = (store.messages || []).filter((m) => m.tenantId === tenantId);
  const outgoingQueue = (store.outgoingQueue || []).filter((q) => q.tenantId === tenantId);
  const notes = (store.notes || []).filter((n) => n.tenantId === tenantId);
  const tasks = (store.tasks || []).filter((t) => t.tenantId === tenantId);
  const tags = (store.tags || []).filter((t) => t.tenantId === tenantId);
  const customFields = (store.customFields || []).filter((f) => f.tenantId === tenantId);
  const pipelines = (store.pipelines || []).filter((p) => p.tenantId === tenantId);
  const opportunities = (store.opportunities || []).filter((o) => o.tenantId === tenantId);
  const workflows = (store.workflows || []).filter((w) => w.tenantId === tenantId);
  const executions = (store.executions || []).filter((e) => e.tenantId === tenantId);
  const snippets = (store.snippets || []).filter((s) => s.tenantId === tenantId);
  const mediaAssets = (store.mediaAssets || []).filter((m) => m.tenantId === tenantId);
  const aiProviders = (store.aiProviders || [])
    .filter((p) => p.tenantId === tenantId)
    .map((p) => sanitizeProvider(p as unknown as Record<string, unknown>));
  const aiAgents = (store.aiAgents || []).filter((a) => a.tenantId === tenantId);
  const knowledgeDocs = (store.knowledgeDocs || []).filter((k) => k.tenantId === tenantId);
  const sessions = (store.sessions || [])
    .filter((s) => s.tenantId === tenantId)
    .map((s) => sanitizeSession(s as unknown as Record<string, unknown>));
  const users = (store.users || []).filter((u) => u.tenantId === tenantId);

  // Sanitize auth users — NEVER export password hashes, salts, or token hashes
  const authUsers = (store.authUsers || [])
    .filter(
      (u) =>
        u.tenantId === tenantId ||
        (Array.isArray(u.allowedTenantIds) && u.allowedTenantIds.includes(tenantId))
    )
    .map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      actorRole: u.actorRole,
      platformScope: u.platformScope,
      tenantId: u.tenantId,
      allowedTenantIds: u.allowedTenantIds,
      status: u.status,
      phone: u.phone,
      phoneVerified: u.phoneVerified,
      passwordSet: Boolean(u.passwordSet ?? (u.passwordHash && u.passwordSalt)),
      createdAt: u.createdAt,
      updatedAt: u.updatedAt,
      lastLoginAt: u.lastLoginAt,
    }));

  const accountAdmins = (store.accountAdmins || [])
    .filter((a) => a.scopeType === 'business' && a.scopeId === tenantId)
    .map((a) => ({
      id: a.id,
      scopeType: a.scopeType,
      scopeId: a.scopeId,
      name: a.name,
      email: a.email,
      phone: a.phone,
      title: a.title,
      status: a.status,
      createdByName: a.createdByName,
      createdAt: a.createdAt,
    }));

  const auditLogs = (store.auditLogs || []).filter((a) => a.tenantId === tenantId);
  const social = exportTenantSocialSnapshot(tenantId);

  const counts: TenantArchiveCounts = {
    contacts: contacts.length,
    conversations: conversations.length,
    messages: messages.length,
    notes: notes.length,
    tasks: tasks.length,
    opportunities: opportunities.length,
    pipelines: pipelines.length,
    workflows: workflows.length,
    executions: executions.length,
    aiAgents: aiAgents.length,
    knowledgeDocs: knowledgeDocs.length,
    snippets: snippets.length,
    users: users.length,
    socialAccounts: social.accounts.length,
    socialContentItems: social.contentItems.length,
    socialPublishedPosts: social.publishedPosts.length,
    auditLogs: auditLogs.length,
  };

  return {
    format: 'marka-business-archive-v1',
    metadata: {
      ...meta,
      sizeBytes: 0,
      sha256: '',
      counts,
    },
    tenant,
    data: {
      contacts,
      conversations,
      messages,
      outgoingQueue,
      notes,
      tasks,
      tags,
      customFields,
      pipelines,
      opportunities,
      workflows,
      executions,
      snippets,
      mediaAssets,
      lidMappings: store.lidMappings?.[tenantId] || {},
      contactAvatarCache: (store.contactAvatarCache?.[tenantId] || {}) as Record<string, unknown>,
      aiProviders,
      aiAgents,
      knowledgeDocs,
      sessions,
      users,
      authUsers,
      accountAdmins,
      auditLogs,
      social,
    },
  };
}

export async function createTenantArchive(
  store: AppStoreData,
  tenantId: string,
  options: {
    reason: 'manual' | 'pre_delete';
    createdByUserId: string;
    createdByName: string;
    usePg?: boolean;
  }
): Promise<TenantArchiveMetadata> {
  const tenant = (store.tenants || []).find((t) => t.id === tenantId);
  if (!tenant) {
    throw new Error('Business profile not found.');
  }
  const usePg = options.usePg ?? true;
  const id = `tarch_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = new Date().toISOString();

  const payload = buildArchivePayload(store, tenant, {
    id,
    tenantId: tenant.id,
    tenantName: tenant.name,
    tenantSlug: sanitizeSlug(tenant.slug || tenant.name),
    reason: options.reason,
    createdAt,
    createdByUserId: options.createdByUserId,
    createdByName: options.createdByName,
    counts: {
      contacts: 0,
      conversations: 0,
      messages: 0,
      notes: 0,
      tasks: 0,
      opportunities: 0,
      pipelines: 0,
      workflows: 0,
      executions: 0,
      aiAgents: 0,
      knowledgeDocs: 0,
      snippets: 0,
      users: 0,
      socialAccounts: 0,
      socialContentItems: 0,
      socialPublishedPosts: 0,
      auditLogs: 0,
    },
  });

  const serialized = JSON.stringify(payload, null, 2);
  const sha256 = crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');
  const sizeBytes = Buffer.byteLength(serialized, 'utf8');

  payload.metadata.sha256 = sha256;
  payload.metadata.sizeBytes = sizeBytes;

  const finalSerialized = JSON.stringify(payload, null, 2);
  const finalSizeBytes = Buffer.byteLength(finalSerialized, 'utf8');
  payload.metadata.sizeBytes = finalSizeBytes;

  // Store on disk (safe path confinement)
  try {
    const filePath = resolveSafeArchiveFilePath(id);
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, finalSerialized, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    console.warn('[TenantArchive] Disk archive write failed:', err);
  }

  // Store in PostgreSQL app_meta when configured so it survives stateless container restarts
  if (usePg && isPostgresConfigured()) {
    await saveAppMeta(`${ARCHIVE_DATA_META_PREFIX}${id}`, payload);
  }

  const index = await loadIndex(usePg);
  const nextIndex = [payload.metadata, ...index.filter((entry) => entry.id !== id)];
  await saveIndex(nextIndex, usePg);

  return payload.metadata;
}

export async function listTenantArchives(usePg = true): Promise<TenantArchiveMetadata[]> {
  const index = await loadIndex(usePg);
  return [...index].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function loadTenantArchivePayload(
  archiveId: string,
  usePg = true
): Promise<{ metadata: TenantArchiveMetadata; payload: TenantArchivePayload } | null> {
  if (!ARCHIVE_ID_REGEX.test(archiveId)) {
    return null;
  }

  let payload: TenantArchivePayload | null = null;

  if (usePg && isPostgresConfigured()) {
    try {
      const fromDb = await getAppMeta<TenantArchivePayload>(`${ARCHIVE_DATA_META_PREFIX}${archiveId}`);
      if (fromDb && fromDb.metadata) {
        payload = fromDb;
      }
    } catch (err) {
      console.error('[TenantArchive] Failed to load payload from Postgres:', err);
    }
  }

  if (!payload) {
    try {
      const filePath = resolveSafeArchiveFilePath(archiveId);
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw) as TenantArchivePayload;
        if (parsed && parsed.metadata) {
          payload = parsed;
        }
      }
    } catch {
      return null;
    }
  }

  if (!payload) return null;
  return { metadata: payload.metadata, payload };
}

export async function deleteTenantArchive(archiveId: string, usePg = true): Promise<boolean> {
  if (!ARCHIVE_ID_REGEX.test(archiveId)) {
    return false;
  }
  const index = await loadIndex(usePg);
  const exists = index.some((entry) => entry.id === archiveId);
  if (!exists) return false;

  try {
    const filePath = resolveSafeArchiveFilePath(archiveId);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    console.warn('[TenantArchive] Failed to remove archive file:', err);
  }

  const nextIndex = index.filter((entry) => entry.id !== archiveId);
  await saveIndex(nextIndex, usePg);
  return true;
}

/**
 * Purges a business profile (`tenantId`) and all records scoped strictly to it.
 * NEVER deletes the Root Owner, Sub-Owners, or platform-level accounts.
 */
export function purgeTenantFromStore(
  store: AppStoreData,
  tenantId: string
): {
  removedTenant: Tenant;
  nextActiveTenantId: string;
  removedUsers: number;
  removedAuthUsers: number;
  removedSocialRecords: number;
} {
  const removedTenant = (store.tenants || []).find((t) => t.id === tenantId);
  if (!removedTenant) {
    throw new Error('Business profile not found.');
  }
  if ((store.tenants || []).length <= 1) {
    throw new Error('Cannot delete the last remaining business profile.');
  }

  const remainingTenants = store.tenants.filter((t) => t.id !== tenantId);
  const nextActiveTenantId = remainingTenants[0].id;
  store.tenants = remainingTenants;

  store.contacts = (store.contacts || []).filter((c) => c.tenantId !== tenantId);
  store.conversations = (store.conversations || []).filter((c) => c.tenantId !== tenantId);
  store.messages = (store.messages || []).filter((m) => m.tenantId !== tenantId);
  if (store.outgoingQueue) {
    store.outgoingQueue = store.outgoingQueue.filter((q) => q.tenantId !== tenantId);
  }
  store.notes = (store.notes || []).filter((n) => n.tenantId !== tenantId);
  store.tasks = (store.tasks || []).filter((t) => t.tenantId !== tenantId);
  store.tags = (store.tags || []).filter((t) => t.tenantId !== tenantId);
  store.customFields = (store.customFields || []).filter((f) => f.tenantId !== tenantId);
  store.pipelines = (store.pipelines || []).filter((p) => p.tenantId !== tenantId);
  store.opportunities = (store.opportunities || []).filter((o) => o.tenantId !== tenantId);
  store.workflows = (store.workflows || []).filter((w) => w.tenantId !== tenantId);
  store.executions = (store.executions || []).filter((e) => e.tenantId !== tenantId);
  if (store.snippets) {
    store.snippets = store.snippets.filter((s) => s.tenantId !== tenantId);
  }
  if (store.mediaAssets) {
    store.mediaAssets = store.mediaAssets.filter((m) => m.tenantId !== tenantId);
  }
  if (store.lidMappings && tenantId in store.lidMappings) {
    delete store.lidMappings[tenantId];
  }
  if (store.contactAvatarCache && tenantId in store.contactAvatarCache) {
    delete store.contactAvatarCache[tenantId];
  }
  if (store.aiProviders) {
    store.aiProviders = store.aiProviders.filter((p) => p.tenantId !== tenantId);
  }
  store.aiAgents = (store.aiAgents || []).filter((a) => a.tenantId !== tenantId);
  store.knowledgeDocs = (store.knowledgeDocs || []).filter((k) => k.tenantId !== tenantId);
  store.sessions = (store.sessions || []).filter((s) => s.tenantId !== tenantId);
  store.auditLogs = (store.auditLogs || []).filter((a) => a.tenantId !== tenantId);

  const beforeUsers = (store.users || []).length;
  store.users = (store.users || []).filter((u) => u.tenantId !== tenantId);
  const removedUsers = beforeUsers - store.users.length;

  if (store.accountAdmins) {
    store.accountAdmins = store.accountAdmins.filter(
      (a) => !(a.scopeType === 'business' && a.scopeId === tenantId)
    );
  }

  // Handle authUsers carefully: never delete platform owners.
  const removedAuthUserIds = new Set<string>();
  if (Array.isArray(store.authUsers)) {
    store.authUsers = store.authUsers.filter((u) => {
      if (u.platformScope === 'platform') {
        if (u.tenantId === tenantId) u.tenantId = nextActiveTenantId;
        if (Array.isArray(u.allowedTenantIds)) {
          u.allowedTenantIds = u.allowedTenantIds.filter((id) => id !== tenantId);
        }
        return true;
      }
      const nextAllowed = (u.allowedTenantIds || []).filter((id) => id !== tenantId);
      if (nextAllowed.length > 0) {
        u.allowedTenantIds = nextAllowed;
        if (u.tenantId === tenantId) u.tenantId = nextAllowed[0];
        return true;
      }
      if (u.tenantId === tenantId) {
        removedAuthUserIds.add(u.id);
        return false;
      }
      return true;
    });
  }

  if (Array.isArray(store.authIdentities) && removedAuthUserIds.size > 0) {
    store.authIdentities = store.authIdentities.filter((i) => !removedAuthUserIds.has(i.userId));
  }
  if (Array.isArray(store.userInvitations)) {
    store.userInvitations = store.userInvitations.filter(
      (inv) => inv.tenantId !== tenantId && !removedAuthUserIds.has(inv.userId)
    );
  }
  if (Array.isArray(store.passwordRecoveryCodes) && removedAuthUserIds.size > 0) {
    store.passwordRecoveryCodes = store.passwordRecoveryCodes.filter((c) => !removedAuthUserIds.has(c.userId));
  }
  if (Array.isArray(store.phoneVerificationCodes) && removedAuthUserIds.size > 0) {
    store.phoneVerificationCodes = store.phoneVerificationCodes.filter((c) => !removedAuthUserIds.has(c.userId));
  }
  if (Array.isArray(store.authSessions)) {
    store.authSessions = store.authSessions
      .filter((s) => !removedAuthUserIds.has(s.userId))
      .map((s) =>
        s.activeTenantId === tenantId ? { ...s, activeTenantId: nextActiveTenantId } : s
      );
  }

  const removedSocialRecords = purgeTenantSocialData(tenantId);

  return {
    removedTenant,
    nextActiveTenantId,
    removedUsers,
    removedAuthUsers: removedAuthUserIds.size,
    removedSocialRecords,
  };
}
