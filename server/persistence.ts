import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppStoreData, Contact } from '../src/types.ts';

export const CURRENT_SCHEMA_VERSION = 2;

export interface MigrationRecord {
  version: number;
  name: string;
  appliedAt: string;
  recordCountsBefore: Record<string, number>;
  recordCountsAfter: Record<string, number>;
}

export interface BackupMetadata {
  id: string;
  fileName: string;
  createdAt: string;
  reason: 'auto_boot' | 'auto_daily' | 'pre_migration' | 'pre_restore' | 'manual';
  schemaVersion: number;
  sizeBytes: number;
  sha256: string;
  recordCounts: Record<string, number>;
}

export interface IntegrityCheckResult {
  ok: boolean;
  checkedAt: string;
  schemaVersion: number;
  recordCounts: Record<string, number>;
  errors: string[];
  warnings: string[];
}

export interface PersistencePaths {
  dataDir: string;
  storeFile: string;
  checksumFile: string;
  backupsDir: string;
  mediaDir: string;
  avatarsDir: string;
  waAuthDir: string;
  isCustomPersistentDir: boolean;
}

export function resolvePersistencePaths(overrideDataDir?: string): PersistencePaths {
  const envDir = (process.env.PERSISTENT_DATA_DIR || '').trim();
  const baseDir = overrideDataDir
    ? path.resolve(overrideDataDir)
    : envDir
      ? path.resolve(envDir)
      : path.resolve(process.cwd(), 'server', 'data');

  return {
    dataDir: baseDir,
    storeFile: path.join(baseDir, 'store.json'),
    checksumFile: path.join(baseDir, 'store.json.sha256'),
    backupsDir: path.join(baseDir, 'backups'),
    mediaDir: path.join(baseDir, 'media'),
    avatarsDir: path.join(baseDir, 'avatars'),
    waAuthDir: path.join(baseDir, 'wa_auth'),
    isCustomPersistentDir: Boolean(envDir),
  };
}

export function computeSha256(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function collectRecordCounts(store: AppStoreData): Record<string, number> {
  return {
    tenants: Array.isArray(store.tenants) ? store.tenants.length : 0,
    subOwners: Array.isArray(store.subOwners) ? store.subOwners.length : 0,
    accountAdmins: Array.isArray(store.accountAdmins) ? store.accountAdmins.length : 0,
    authUsers: Array.isArray(store.authUsers) ? store.authUsers.length : 0,
    authSessions: Array.isArray(store.authSessions) ? store.authSessions.length : 0,
    teamUsers: Array.isArray(store.users) ? store.users.length : 0,
    whatsappSessions: Array.isArray(store.sessions) ? store.sessions.length : 0,
    tags: Array.isArray(store.tags) ? store.tags.length : 0,
    customFields: Array.isArray(store.customFields) ? store.customFields.length : 0,
    contacts: Array.isArray(store.contacts) ? store.contacts.length : 0,
    conversations: Array.isArray(store.conversations) ? store.conversations.length : 0,
    messages: Array.isArray(store.messages) ? store.messages.length : 0,
    outgoingQueue: Array.isArray(store.outgoingQueue) ? store.outgoingQueue.length : 0,
    snippets: Array.isArray(store.snippets) ? store.snippets.length : 0,
    mediaAssets: Array.isArray(store.mediaAssets) ? store.mediaAssets.length : 0,
    pipelines: Array.isArray(store.pipelines) ? store.pipelines.length : 0,
    opportunities: Array.isArray(store.opportunities) ? store.opportunities.length : 0,
    tasks: Array.isArray(store.tasks) ? store.tasks.length : 0,
    workflows: Array.isArray(store.workflows) ? store.workflows.length : 0,
    aiProviders: Array.isArray(store.aiProviders) ? store.aiProviders.length : 0,
    aiAgents: Array.isArray(store.aiAgents) ? store.aiAgents.length : 0,
    knowledgeDocs: Array.isArray(store.knowledgeDocs) ? store.knowledgeDocs.length : 0,
  };
}

export function verifyStoreIntegrity(store: AppStoreData): IntegrityCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const counts = collectRecordCounts(store);

  if (!store || typeof store !== 'object') {
    errors.push('Store payload is not a valid object.');
    return {
      ok: false,
      checkedAt: new Date().toISOString(),
      schemaVersion: 0,
      recordCounts: counts,
      errors,
      warnings,
    };
  }

  if (!Array.isArray(store.tenants) || store.tenants.length === 0) {
    errors.push('Store must contain at least one tenant workspace.');
  }

  const tenantIds = new Set((store.tenants || []).map((t) => t.id));
  const subOwnerIds = new Set((store.subOwners || []).map((s) => s.id));
  const authUsers = store.authUsers || [];

  // Root Owner uniqueness check
  const rootOwners = authUsers.filter(
    (u) => u.platformScope === 'platform' && u.actorRole === 'owner'
  );
  if (rootOwners.length > 1) {
    errors.push(`Multiple Root Owner accounts detected (${rootOwners.length}). Exactly one is allowed.`);
  }
  if (store.authBootstrap?.locked && rootOwners.length === 0) {
    errors.push('authBootstrap is locked, but no Root Owner auth user record was found.');
  }

  // Unique auth email check
  const seenEmails = new Set<string>();
  for (const u of authUsers) {
    const emailNorm = (u.email || '').trim().toLowerCase();
    if (!emailNorm) {
      errors.push(`Auth user ${u.id} is missing an email address.`);
      continue;
    }
    if (seenEmails.has(emailNorm)) {
      errors.push(`Duplicate auth user email detected: ${emailNorm}`);
    }
    seenEmails.add(emailNorm);
    const requiresPassword =
      u.status !== 'pending_activation' && u.passwordSet !== false && !u.firebaseUid;
    if (requiresPassword && (!u.passwordHash || !u.passwordSalt)) {
      errors.push(`Auth user ${u.id} is missing password hash or salt.`);
    }
    if (u.platformScope === 'tenant' && u.tenantId && !tenantIds.has(u.tenantId)) {
      warnings.push(`Tenant-scoped auth user ${u.id} references missing tenant ${u.tenantId}.`);
    }
    if (u.platformScope === 'sub_owner' && u.subOwnerId && !subOwnerIds.has(u.subOwnerId)) {
      warnings.push(`Sub-Owner auth user ${u.id} references missing subOwner ${u.subOwnerId}.`);
    }
  }

  // At most one primary Business Admin per tenant
  const primaryAdminsByTenant = new Map<string, string[]>();
  for (const u of authUsers) {
    if (u.platformScope === 'tenant' && u.actorRole === 'business_admin' && u.status === 'active') {
      const list = primaryAdminsByTenant.get(u.tenantId) || [];
      list.push(u.id);
      primaryAdminsByTenant.set(u.tenantId, list);
    }
  }
  for (const [tid, list] of primaryAdminsByTenant.entries()) {
    if (list.length > 1) {
      warnings.push(`Tenant ${tid} has ${list.length} active primary Business Admins (expected 1).`);
    }
  }

  // Verify auth sessions reference real users
  const authUserIds = new Set(authUsers.map((u) => u.id));
  const orphanSessions = (store.authSessions || []).filter((s) => !authUserIds.has(s.userId));
  if (orphanSessions.length > 0) {
    warnings.push(`${orphanSessions.length} auth session(s) reference missing auth user IDs.`);
  }

  // Verify conversations belong to known tenants & valid contacts
  const contactIds = new Set((store.contacts || []).map((c) => c.id));
  let orphanContacts = 0;
  for (const c of store.conversations || []) {
    if (!tenantIds.has(c.tenantId)) {
      warnings.push(`Conversation ${c.id} references unknown tenant ${c.tenantId}.`);
    }
    if (c.contactId && !contactIds.has(c.contactId)) {
      orphanContacts += 1;
    }
  }
  if (orphanContacts > 0) {
    warnings.push(`${orphanContacts} conversation(s) reference missing contact IDs.`);
  }

  // Verify WhatsApp sessions do not duplicate per tenant
  const waSeen = new Set<string>();
  for (const s of store.sessions || []) {
    if (waSeen.has(s.tenantId)) {
      warnings.push(`Multiple WhatsApp session records detected for tenant ${s.tenantId}.`);
    }
    waSeen.add(s.tenantId);
  }

  return {
    ok: errors.length === 0,
    checkedAt: new Date().toISOString(),
    schemaVersion: store.schemaVersion || 1,
    recordCounts: counts,
    errors,
    warnings,
  };
}

/**
 * Atomic, durable write: writes temp file, flushes to disk with fsync, renames into place,
 * and updates SHA-256 checksum sidecar. Never partially truncates existing store.json.
 */
export function writeStoreAtomically(paths: PersistencePaths, store: AppStoreData): string {
  if (!fs.existsSync(paths.dataDir)) {
    fs.mkdirSync(paths.dataDir, { recursive: true });
  }
  const serialized = JSON.stringify(store, null, 2);
  const checksum = computeSha256(serialized);
  const tmpFile = `${paths.storeFile}.${process.pid}.${Date.now()}.tmp`;

  const fd = fs.openSync(tmpFile, 'w');
  try {
    fs.writeFileSync(fd, serialized, 'utf-8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpFile, paths.storeFile);

  const tmpChecksum = `${paths.checksumFile}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpChecksum, `${checksum}\n`, 'utf-8');
  fs.renameSync(tmpChecksum, paths.checksumFile);
  return checksum;
}

/**
 * Idempotent, non-destructive incremental schema migrations.
 * NEVER deletes user accounts, tenants, passwords, sessions, contacts, or messages.
 */
export function applyStoreMigrations(
  store: AppStoreData,
  hooks?: { beforeMigration?: (fromVersion: number, toVersion: number) => void }
): { migrated: boolean; fromVersion: number; toVersion: number; applied: MigrationRecord[] } {
  const fromVersion = typeof store.schemaVersion === 'number' && store.schemaVersion > 0 ? store.schemaVersion : 1;
  const applied: MigrationRecord[] = [];
  if (!Array.isArray(store.migrations)) store.migrations = [];

  const ensureCollectionDefaults = () => {
    if (!Array.isArray(store.outgoingQueue)) store.outgoingQueue = [];
    if (!Array.isArray(store.authUsers)) store.authUsers = [];
    if (!Array.isArray(store.authSessions)) store.authSessions = [];
    if (!Array.isArray(store.subOwners)) store.subOwners = [];
    if (!Array.isArray(store.accountAdmins)) store.accountAdmins = [];
    if (!Array.isArray(store.snippets)) store.snippets = [];
    if (!Array.isArray(store.mediaAssets)) store.mediaAssets = [];
    if (!store.lidMappings || typeof store.lidMappings !== 'object') store.lidMappings = {};
    if (!store.contactAvatarCache || typeof store.contactAvatarCache !== 'object') {
      store.contactAvatarCache = {};
    }
    if (!Array.isArray(store.aiProviders)) store.aiProviders = [];
    if (!Array.isArray(store.aiAgents)) store.aiAgents = [];
    if (!Array.isArray(store.knowledgeDocs)) store.knowledgeDocs = [];
    if (!Array.isArray(store.auditLogs)) store.auditLogs = [];
  };

  if (fromVersion < 2) {
    hooks?.beforeMigration?.(fromVersion, 2);
    const beforeCounts = collectRecordCounts(store);
    ensureCollectionDefaults();

    // Non-destructively deduplicate WhatsApp session rows per tenant (keeps highest-ranked active session)
    if (Array.isArray(store.sessions) && store.sessions.length > 1) {
      const rank = (s: { status: string; lastSeenAt?: string }) => {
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
      const byTenant = new Map<string, (typeof store.sessions)[number]>();
      for (const s of store.sessions) {
        const prev = byTenant.get(s.tenantId);
        if (!prev || rank(s) > rank(prev)) byTenant.set(s.tenantId, s);
      }
      store.sessions = Array.from(byTenant.values());
    }

    // Backfill hierarchy metadata on authUsers safely without changing existing credentials or IDs
    for (const u of store.authUsers || []) {
      if (u.platformScope === 'tenant' && u.actorRole === 'business_user') {
        if (u.role === 'Admin' || u.role === 'Owner') {
          u.role = 'Admin';
          u.actorRole = 'business_admin';
        }
      }
      if (!u.createdAt) {
        u.createdAt = new Date().toISOString();
      }
      if (!u.updatedAt) {
        u.updatedAt = u.createdAt;
      }
    }

    // Mark contacts with existing real phone numbers safely (never alter manually entered names)
    for (const c of (store.contacts || []) as Contact[]) {
      if (c.whatsappId && c.whatsappId.endsWith('@lid')) {
        c.isLidOnly = true;
      }
    }

    store.schemaVersion = 2;
    const afterCounts = collectRecordCounts(store);
    const rec: MigrationRecord = {
      version: 2,
      name: 'v2_durable_schema_hierarchy_media_snippets_lid',
      appliedAt: new Date().toISOString(),
      recordCountsBefore: beforeCounts,
      recordCountsAfter: afterCounts,
    };
    store.migrations.push(rec);
    applied.push(rec);
    return { migrated: true, fromVersion, toVersion: 2, applied };
  }

  ensureCollectionDefaults();
  return { migrated: false, fromVersion, toVersion: fromVersion, applied };
}

export class StoreCorruptionError extends Error {
  constructor(message: string, public readonly quarantinePath?: string) {
    super(message);
    this.name = 'StoreCorruptionError';
  }
}

export function quarantineCorruptStore(paths: PersistencePaths): string | undefined {
  if (!fs.existsSync(paths.storeFile)) return undefined;
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = path.join(paths.dataDir, `store.corrupt.${stamp}.json`);
    fs.copyFileSync(paths.storeFile, target);
    return target;
  } catch {
    return undefined;
  }
}

export function validateStorageStartup(paths: PersistencePaths): {
  persistentConfigured: boolean;
  storeExists: boolean;
  checksumMatches: boolean | null;
  warnings: string[];
} {
  const isProd = process.env.NODE_ENV === 'production';
  const warnings: string[] = [];
  const storeExists = fs.existsSync(paths.storeFile);

  if (isProd && !paths.isCustomPersistentDir) {
    warnings.push(
      'PERSISTENT_DATA_DIR is not set in production. Cloud Run local filesystems are ephemeral; mount a durable volume (e.g. GCS FUSE) or provision Cloud SQL PostgreSQL so customer data survives deployments.'
    );
  }

  let checksumMatches: boolean | null = null;
  if (storeExists && fs.existsSync(paths.checksumFile)) {
    try {
      const raw = fs.readFileSync(paths.storeFile, 'utf-8');
      const expected = fs.readFileSync(paths.checksumFile, 'utf-8').trim().split(/\s+/)[0];
      const actual = computeSha256(raw);
      checksumMatches = expected === actual;
      if (!checksumMatches) {
        warnings.push('store.json SHA-256 checksum mismatch detected. File may have been modified externally.');
      }
    } catch {
      checksumMatches = null;
    }
  }

  return {
    persistentConfigured: paths.isCustomPersistentDir,
    storeExists,
    checksumMatches,
    warnings,
  };
}
