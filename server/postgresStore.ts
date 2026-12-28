import crypto from 'node:crypto';
import { desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { db, isSqlEnvConfigured } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import type {
  AccountAdmin,
  AIAgent,
  AIProviderConfig,
  AppStoreData,
  AuditLog,
  AuthBootstrapRecord,
  AuthIdentityRecord,
  AuthSessionRecord,
  AuthUserRecord,
  Contact,
  ContactAvatarCacheEntry,
  Conversation,
  ConversationNote,
  CustomField,
  KnowledgeDocument,
  MediaAssetRecord,
  Message,
  Opportunity,
  OutgoingQueueEntry,
  OwnerProfileRecord,
  Pipeline,
  Snippet,
  StoreMigrationRecord,
  SubOwner,
  Tag,
  Task,
  TeamUser,
  Tenant,
  UserInvitationRecord,
  WhatsAppSession,
  Workflow,
  WorkflowExecution,
} from '../src/types.ts';
import {
  collectRecordCounts,
  computeSha256,
  verifyStoreIntegrity,
  type BackupMetadata,
} from './persistence.ts';

const DEFAULT_MAX_PG_BACKUPS = 30;

/**
 * Per-table row fingerprints from the last successfully committed snapshot.
 * Used to skip unchanged rows during routine persistence flushes: a single new
 * message used to re-UPSERT every message, contact, conversation and queue row
 * across all tenants on every write. The map is only updated after the
 * transaction commits, so a failed flush is always retried in full next time.
 */
const persistedTableHashes = new Map<string, Map<string, string>>();
const CHUNKED_ID_QUERY_SIZE = 500;

/**
 * Fast, deterministic fingerprint of a persisted row.
 * JSON.stringify is used without canonicalisation because store rows are built
 * with a stable key order; any key-order change merely causes one extra upsert.
 */
function hashRow(row: unknown): string {
  const json = JSON.stringify(row) ?? '';
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let i = 0; i < json.length; i += 1) {
    const c = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = (Math.imul(h2 + c, 2654435761) ^ (i + 1)) >>> 0;
  }
  return `${json.length}:${h1.toString(16)}:${h2.toString(16)}`;
}

function dedupeRowsById<T extends { id: string }>(list: T[]): { rows: T[]; hasDuplicates: boolean } {
  const seen = new Set<string>();
  let hasDuplicates = false;
  for (const row of list) {
    if (seen.has(row.id)) hasDuplicates = true;
    seen.add(row.id);
  }
  if (!hasDuplicates) return { rows: list, hasDuplicates: false };
  const byId = new Map<string, T>();
  for (const row of list) byId.set(row.id, row);
  return { rows: Array.from(byId.values()), hasDuplicates: true };
}

export function resetPostgresPersistSkipCache(): void {
  persistedTableHashes.clear();
}

function mapAuthUserRow(u: typeof schema.authUsers.$inferSelect): AuthUserRecord {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    passwordHash: u.passwordHash,
    passwordSalt: u.passwordSalt,
    passwordSet: u.passwordSet,
    ...(u.firebaseUid ? { firebaseUid: u.firebaseUid } : {}),
    ...(u.phone ? { phone: u.phone } : {}),
    phoneVerified: u.phoneVerified,
    role: u.role as AuthUserRecord['role'],
    actorRole: u.actorRole as AuthUserRecord['actorRole'],
    tenantId: u.tenantId,
    allowedTenantIds: (u.allowedTenantIdsJson || []) as string[],
    platformScope: u.platformScope as AuthUserRecord['platformScope'],
    ...(u.subOwnerId ? { subOwnerId: u.subOwnerId } : {}),
    ...(u.teamUserId ? { teamUserId: u.teamUserId } : {}),
    ...(u.avatarUrl ? { avatarUrl: u.avatarUrl } : {}),
    status: u.status as AuthUserRecord['status'],
    ...(u.activatedAt ? { activatedAt: u.activatedAt } : {}),
    ...(u.lastLoginAt ? { lastLoginAt: u.lastLoginAt } : {}),
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

function mapAuthSessionRow(s: typeof schema.authSessions.$inferSelect): AuthSessionRecord {
  return {
    id: s.id,
    userId: s.userId,
    tokenHash: s.tokenHash,
    activeTenantId: s.activeTenantId,
    role: s.role as AuthSessionRecord['role'],
    actorRole: s.actorRole as AuthSessionRecord['actorRole'],
    createdAt: s.createdAt,
    expiresAt: s.expiresAt,
    ...(s.revokedAt ? { revokedAt: s.revokedAt } : {}),
    ...(s.lastUsedAt ? { lastUsedAt: s.lastUsedAt } : {}),
  };
}

function authUserFingerprint(u: AuthUserRecord): string {
  return hashRow({
    id: u.id,
    email: u.email,
    name: u.name,
    passwordHash: u.passwordHash,
    passwordSalt: u.passwordSalt,
    passwordSet: u.passwordSet ?? Boolean(u.passwordHash && u.passwordSalt),
    firebaseUid: u.firebaseUid ?? null,
    phone: u.phone ?? null,
    phoneVerified: Boolean(u.phoneVerified),
    role: u.role,
    actorRole: u.actorRole,
    tenantId: u.tenantId,
    allowedTenantIds: u.allowedTenantIds || [],
    platformScope: u.platformScope,
    subOwnerId: u.subOwnerId ?? null,
    teamUserId: u.teamUserId ?? null,
    avatarUrl: u.avatarUrl ?? null,
    status: u.status,
    activatedAt: u.activatedAt ?? null,
    lastLoginAt: u.lastLoginAt ?? null,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  });
}

function authSessionFingerprint(s: AuthSessionRecord): string {
  return hashRow({
    id: s.id,
    userId: s.userId,
    tokenHash: s.tokenHash,
    activeTenantId: s.activeTenantId,
    role: s.role,
    actorRole: s.actorRole,
    createdAt: s.createdAt,
    expiresAt: s.expiresAt,
    revokedAt: s.revokedAt ?? null,
    lastUsedAt: s.lastUsedAt ?? null,
  });
}

/**
 * Updates the cached DB fingerprint for a single auth user row after refreshing it
 * directly from PostgreSQL, so subsequent routine saves do not re-upsert it.
 */
export function markAuthUserHashFromPostgres(user: AuthUserRecord): void {
  let map = persistedTableHashes.get('auth_users');
  if (!map) {
    map = new Map<string, string>();
    persistedTableHashes.set('auth_users', map);
  }
  map.set(user.id, authUserFingerprint(user));
}

/**
 * Fetches the authoritative auth_users row directly from PostgreSQL by normalized email.
 * Ensures out-of-band SQL password/status/role updates take effect immediately on login.
 */
export async function loadAuthUserByEmailFromPostgres(email: string): Promise<AuthUserRecord | null> {
  const emailNorm = email.trim().toLowerCase();
  if (!emailNorm) return null;
  try {
    const rows = await db
      .select()
      .from(schema.authUsers)
      .where(sql`lower(btrim(${schema.authUsers.email})) = ${emailNorm}`);
    if (rows.length === 0) return null;
    const mapped = rows.map(mapAuthUserRow);
    return (
      mapped.find((u) => u.status === 'active' && u.platformScope === 'platform' && u.actorRole === 'owner') ||
      mapped.find((u) => u.status === 'active') ||
      mapped[0]
    );
  } catch (err) {
    throw sanitizeDbError('load_auth_user_by_email', err);
  }
}

export async function loadAuthUserByIdFromPostgres(userId: string): Promise<AuthUserRecord | null> {
  if (!userId) return null;
  try {
    const rows = await db
      .select()
      .from(schema.authUsers)
      .where(eq(schema.authUsers.id, userId))
      .limit(1);
    return rows[0] ? mapAuthUserRow(rows[0]) : null;
  } catch (err) {
    throw sanitizeDbError('load_auth_user_by_id', err);
  }
}

export async function loadAuthUserByGoogleUidFromPostgres(uid: string): Promise<AuthUserRecord | null> {
  if (!uid) return null;
  try {
    const rows = await db
      .select()
      .from(schema.authUsers)
      .where(eq(schema.authUsers.firebaseUid, uid))
      .limit(1);
    return rows[0] ? mapAuthUserRow(rows[0]) : null;
  } catch (err) {
    throw sanitizeDbError('load_auth_user_by_google_uid', err);
  }
}

export async function loadAuthUserByVerifiedPhoneFromPostgres(normalizedPhone: string): Promise<AuthUserRecord | null> {
  if (!normalizedPhone) return null;
  try {
    const rows = await db
      .select()
      .from(schema.authUsers)
      .where(sql`regexp_replace(coalesce(${schema.authUsers.phone}, ''), '[^0-9+]', '', 'g') = ${normalizedPhone}`);
    if (rows.length === 0) return null;
    const mapped = rows.map(mapAuthUserRow);
    return mapped.find((u) => u.phoneVerified && u.status === 'active') || null;
  } catch (err) {
    throw sanitizeDbError('load_auth_user_by_phone', err);
  }
}

function sanitizeDbError(context: string, err: unknown): Error {
  console.error(`[PostgresStore] ${context}:`, err);
  return new Error(`Database operation failed (${context}). Please try again later.`, { cause: err });
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalizeValue(v);
    }
    return out;
  }
  return value;
}

function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function isPostgresConfigured(): boolean {
  return isSqlEnvConfigured();
}

let authSchemaEnsured = false;

export async function ensureAuthOnboardingSchema(): Promise<void> {
  if (authSchemaEnsured) return;
  try {
    await db.execute(sql`ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS password_set boolean NOT NULL DEFAULT true`);
    await db.execute(sql`ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS phone text`);
    await db.execute(sql`ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS phone_verified boolean NOT NULL DEFAULT false`);
    await db.execute(sql`ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS activated_at text`);
    await db.execute(sql`ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS last_login_at text`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS auth_users_phone_idx ON auth_users (phone)`);

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS auth_identities (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        provider text NOT NULL,
        provider_subject text NOT NULL,
        provider_email text NOT NULL,
        email_verified boolean NOT NULL DEFAULT false,
        linked_at text NOT NULL,
        last_used_at text
      )
    `);
    await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS auth_identities_provider_subject_uidx ON auth_identities (provider, provider_subject)`);
    await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS auth_identities_user_provider_uidx ON auth_identities (user_id, provider)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS auth_identities_user_idx ON auth_identities (user_id)`);

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS user_invitations (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        tenant_id text NOT NULL,
        email text NOT NULL,
        token_hash text NOT NULL,
        status text NOT NULL,
        expires_at text NOT NULL,
        created_by_user_id text NOT NULL,
        created_by_name text NOT NULL,
        sent_via text NOT NULL DEFAULT 'none',
        delivery_status text NOT NULL DEFAULT 'not_configured',
        created_at text NOT NULL,
        last_sent_at text,
        accepted_at text,
        revoked_at text
      )
    `);
    await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS user_invitations_token_hash_uidx ON user_invitations (token_hash)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS user_invitations_user_idx ON user_invitations (user_id)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS user_invitations_email_idx ON user_invitations (email)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS user_invitations_tenant_idx ON user_invitations (tenant_id)`);

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS password_recovery_codes (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        channel text NOT NULL,
        destination_hash text NOT NULL,
        code_hash text NOT NULL,
        code_salt text NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        max_attempts integer NOT NULL DEFAULT 5,
        status text NOT NULL,
        reset_token_hash text,
        expires_at text NOT NULL,
        reset_expires_at text,
        created_at text NOT NULL,
        consumed_at text,
        ip_address text
      )
    `);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS password_recovery_user_idx ON password_recovery_codes (user_id)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS password_recovery_dest_idx ON password_recovery_codes (destination_hash)`);
    await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS password_recovery_reset_token_uidx ON password_recovery_codes (reset_token_hash)`);

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS phone_verification_codes (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        phone text NOT NULL,
        code_hash text NOT NULL,
        code_salt text NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        max_attempts integer NOT NULL DEFAULT 5,
        status text NOT NULL,
        expires_at text NOT NULL,
        created_at text NOT NULL,
        verified_at text
      )
    `);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS phone_verification_user_idx ON phone_verification_codes (user_id)`);

    await db.execute(sql`
      INSERT INTO auth_identities (id, user_id, provider, provider_subject, provider_email, email_verified, linked_at)
      SELECT
        'ident_pw_' || id,
        id,
        'password',
        id,
        lower(btrim(email)),
        true,
        COALESCE(created_at, now()::text)
      FROM auth_users
      WHERE password_hash <> '' AND password_salt <> ''
      ON CONFLICT (user_id, provider) DO NOTHING
    `);
    await db.execute(sql`
      UPDATE auth_users
      SET activated_at = COALESCE(activated_at, created_at)
      WHERE status = 'active' AND activated_at IS NULL
    `);

    authSchemaEnsured = true;
  } catch (err) {
    throw sanitizeDbError('ensure_auth_onboarding_schema', err);
  }
}

export async function checkPostgresHealth(): Promise<{
  connected: boolean;
  latencyMs?: number;
  error?: string;
}> {
  if (!isPostgresConfigured()) {
    return { connected: false, error: 'SQL_* database environment variables are not configured.' };
  }
  const start = Date.now();
  try {
    await db.execute(sql`SELECT 1`);
    return { connected: true, latencyMs: Date.now() - start };
  } catch (err) {
    console.error('[PostgresStore] Health check failed:', err);
    return { connected: false, error: 'Database connectivity check failed.' };
  }
}

export async function getPostgresRecordCounts(): Promise<Record<string, number>> {
  try {
    const counts = await Promise.all([
      db.select({ c: sql<number>`count(*)::int` }).from(schema.tenants),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.subOwners),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.accountAdmins),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.authUsers),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.authSessions),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.teamUsers),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.whatsappSessions),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.tags),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.customFields),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.contacts),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.conversations),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.messages),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.outgoingQueue),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.conversationNotes),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.snippets),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.mediaAssets),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.pipelines),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.opportunities),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.tasks),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.workflows),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.workflowExecutions),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.aiProviders),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.aiAgents),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.knowledgeDocs),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.auditLogs),
      db.select({ c: sql<number>`count(*)::int` }).from(schema.whatsappAuthCredentials),
    ]);
    return {
      tenants: counts[0][0]?.c ?? 0,
      subOwners: counts[1][0]?.c ?? 0,
      accountAdmins: counts[2][0]?.c ?? 0,
      authUsers: counts[3][0]?.c ?? 0,
      authSessions: counts[4][0]?.c ?? 0,
      users: counts[5][0]?.c ?? 0,
      sessions: counts[6][0]?.c ?? 0,
      tags: counts[7][0]?.c ?? 0,
      customFields: counts[8][0]?.c ?? 0,
      contacts: counts[9][0]?.c ?? 0,
      conversations: counts[10][0]?.c ?? 0,
      messages: counts[11][0]?.c ?? 0,
      outgoingQueue: counts[12][0]?.c ?? 0,
      notes: counts[13][0]?.c ?? 0,
      snippets: counts[14][0]?.c ?? 0,
      mediaAssets: counts[15][0]?.c ?? 0,
      pipelines: counts[16][0]?.c ?? 0,
      opportunities: counts[17][0]?.c ?? 0,
      tasks: counts[18][0]?.c ?? 0,
      workflows: counts[19][0]?.c ?? 0,
      executions: counts[20][0]?.c ?? 0,
      aiProviders: counts[21][0]?.c ?? 0,
      aiAgents: counts[22][0]?.c ?? 0,
      knowledgeDocs: counts[23][0]?.c ?? 0,
      auditLogs: counts[24][0]?.c ?? 0,
      whatsappAuthCredentials: counts[25][0]?.c ?? 0,
    };
  } catch (err) {
    throw sanitizeDbError('count_records', err);
  }
}

export async function loadAppStoreFromPostgres(): Promise<AppStoreData | null> {
  // Ensure additive auth onboarding columns/tables exist before selecting
  await ensureAuthOnboardingSchema();
  // A fresh load makes the database the source of truth again; drop any cached
  // row fingerprints so the next persist performs a full reconciliation.
  persistedTableHashes.clear();
  try {
    const [
      tenantRows,
      ownerProfileRows,
      bootstrapRows,
      subOwnerRows,
      accountAdminRows,
      authUserRows,
      authIdentityRows,
      userInvitationRows,
      authSessionRows,
      teamUserRows,
      waSessionRows,
      tagRows,
      customFieldRows,
      contactRows,
      conversationRows,
      messageRows,
      queueRows,
      noteRows,
      snippetRows,
      mediaAssetRows,
      lidRows,
      avatarCacheRows,
      pipelineRows,
      opportunityRows,
      taskRows,
      workflowRows,
      executionRows,
      aiProviderRows,
      aiAgentRows,
      knowledgeDocRows,
      auditLogRows,
      migrationRows,
      metaRows,
    ] = await Promise.all([
      db.select().from(schema.tenants),
      db.select().from(schema.ownerProfile),
      db.select().from(schema.authBootstrap),
      db.select().from(schema.subOwners),
      db.select().from(schema.accountAdmins),
      db.select().from(schema.authUsers),
      db.select().from(schema.authIdentities),
      db.select().from(schema.userInvitations),
      db.select().from(schema.authSessions),
      db.select().from(schema.teamUsers),
      db.select().from(schema.whatsappSessions),
      db.select().from(schema.tags),
      db.select().from(schema.customFields),
      db.select().from(schema.contacts),
      db.select().from(schema.conversations),
      db.select().from(schema.messages),
      db.select().from(schema.outgoingQueue),
      db.select().from(schema.conversationNotes),
      db.select().from(schema.snippets),
      db.select().from(schema.mediaAssets),
      db.select().from(schema.lidMappings),
      db.select().from(schema.contactAvatarCache),
      db.select().from(schema.pipelines),
      db.select().from(schema.opportunities),
      db.select().from(schema.tasks),
      db.select().from(schema.workflows),
      db.select().from(schema.workflowExecutions),
      db.select().from(schema.aiProviders),
      db.select().from(schema.aiAgents),
      db.select().from(schema.knowledgeDocs),
      db.select().from(schema.auditLogs).orderBy(desc(schema.auditLogs.createdAt)),
      db.select().from(schema.schemaMigrations),
      db.select().from(schema.appMeta).where(eq(schema.appMeta.key, 'schema_version')),
    ]);

    if (tenantRows.length === 0) {
      return null;
    }

    const lidMappings: Record<string, Record<string, string>> = {};
    for (const r of lidRows) {
      if (!lidMappings[r.tenantId]) lidMappings[r.tenantId] = {};
      lidMappings[r.tenantId][r.lidJid] = r.phoneJid;
    }

    const contactAvatarCache: Record<string, Record<string, ContactAvatarCacheEntry>> = {};
    for (const r of avatarCacheRows) {
      if (!contactAvatarCache[r.tenantId]) contactAvatarCache[r.tenantId] = {};
      contactAvatarCache[r.tenantId][r.contactKey] = {
        assetId: r.assetId ?? undefined,
        url: r.url ?? undefined,
        fetchedAt: r.fetchedAt,
        status: r.status as ContactAvatarCacheEntry['status'],
      };
    }

    const schemaVersionVal = metaRows[0]?.valueJson as { version?: number } | undefined;
    const ownerRow = ownerProfileRows[0];
    const ownerProfile: OwnerProfileRecord | undefined = ownerRow
      ? {
          id: ownerRow.id,
          name: ownerRow.name,
          email: ownerRow.email,
          phone: ownerRow.phone,
          phoneLocked: ownerRow.phoneLocked,
          updatedAt: ownerRow.updatedAt,
          ...(ownerRow.pendingChangeJson ? { pendingChange: ownerRow.pendingChangeJson as OwnerProfileRecord['pendingChange'] } : {}),
          ...(ownerRow.pendingChallengeJson ? { pendingChallenge: ownerRow.pendingChallengeJson as OwnerProfileRecord['pendingChallenge'] } : {}),
        }
      : undefined;

    const bootRow = bootstrapRows.find((b) => b.id === 'singleton') || bootstrapRows[0];
    const authBootstrap: AuthBootstrapRecord | undefined = bootRow
      ? {
          locked: bootRow.locked,
          ...(bootRow.claimedAt ? { claimedAt: bootRow.claimedAt } : {}),
          ...(bootRow.rootOwnerUserId ? { rootOwnerUserId: bootRow.rootOwnerUserId } : {}),
        }
      : undefined;

    return {
      schemaVersion: typeof schemaVersionVal?.version === 'number' ? schemaVersionVal.version : 2,
      migrations: migrationRows.map(
        (m): StoreMigrationRecord => ({
          version: m.version,
          name: m.name,
          appliedAt: m.appliedAt,
          recordCountsBefore: (m.recordCountsBeforeJson || {}) as Record<string, number>,
          recordCountsAfter: (m.recordCountsAfterJson || {}) as Record<string, number>,
        })
      ),
      tenants: tenantRows.map(
        (t): Tenant => ({
          id: t.id,
          name: t.name,
          slug: t.slug,
          industry: t.industry,
          status: t.status as Tenant['status'],
          plan: t.plan,
          ...(t.aiActionLimit !== null ? { aiActionLimit: t.aiActionLimit as Tenant['aiActionLimit'] } : {}),
          timezone: t.timezone,
          currency: t.currency,
          ...(t.parentType ? { parentType: t.parentType as Tenant['parentType'] } : {}),
          ...(t.subOwnerId ? { subOwnerId: t.subOwnerId } : {}),
          ...(t.logoUrl ? { logoUrl: t.logoUrl } : {}),
          ...(t.description ? { description: t.description } : {}),
          ...(t.contactEmail ? { contactEmail: t.contactEmail } : {}),
          ...(t.contactPhone ? { contactPhone: t.contactPhone } : {}),
          ...(t.website ? { website: t.website } : {}),
          ...(t.address ? { address: t.address } : {}),
          createdAt: t.createdAt,
        })
      ),
      ...(ownerProfile ? { ownerProfile } : {}),
      ...(authBootstrap ? { authBootstrap } : {}),
      subOwners: subOwnerRows.map(
        (s): SubOwner => ({
          id: s.id,
          name: s.name,
          email: s.email,
          phone: s.phone,
          companyName: s.companyName,
          status: s.status as SubOwner['status'],
          plan: s.plan as SubOwner['plan'],
          maxBusinesses: s.maxBusinesses,
          monthlyPriceUsd: s.monthlyPriceUsd,
          billingCycle: s.billingCycle as SubOwner['billingCycle'],
          renewalDate: s.renewalDate,
          permissions: s.permissionsJson as SubOwner['permissions'],
          createdAt: s.createdAt,
        })
      ),
      accountAdmins: accountAdminRows.map(
        (a): AccountAdmin => ({
          id: a.id,
          scopeType: a.scopeType as AccountAdmin['scopeType'],
          scopeId: a.scopeId,
          name: a.name,
          email: a.email,
          ...(a.phone ? { phone: a.phone } : {}),
          title: a.title,
          status: a.status as AccountAdmin['status'],
          createdByName: a.createdByName,
          createdAt: a.createdAt,
        })
      ),
      authUsers: (() => {
        const mappedUsers = authUserRows.map(mapAuthUserRow);
        const userHashes = new Map<string, string>();
        for (const u of mappedUsers) userHashes.set(u.id, authUserFingerprint(u));
        persistedTableHashes.set('auth_users', userHashes);
        return mappedUsers;
      })(),
      authIdentities: authIdentityRows.map(
        (i): AuthIdentityRecord => ({
          id: i.id,
          userId: i.userId,
          provider: i.provider as AuthIdentityRecord['provider'],
          providerSubject: i.providerSubject,
          providerEmail: i.providerEmail,
          emailVerified: i.emailVerified,
          linkedAt: i.linkedAt,
          ...(i.lastUsedAt ? { lastUsedAt: i.lastUsedAt } : {}),
        })
      ),
      userInvitations: userInvitationRows.map(
        (inv): UserInvitationRecord => ({
          id: inv.id,
          userId: inv.userId,
          tenantId: inv.tenantId,
          email: inv.email,
          tokenHash: inv.tokenHash,
          status: inv.status as UserInvitationRecord['status'],
          expiresAt: inv.expiresAt,
          createdByUserId: inv.createdByUserId,
          createdByName: inv.createdByName,
          sentVia: inv.sentVia as UserInvitationRecord['sentVia'],
          deliveryStatus: inv.deliveryStatus as UserInvitationRecord['deliveryStatus'],
          createdAt: inv.createdAt,
          ...(inv.lastSentAt ? { lastSentAt: inv.lastSentAt } : {}),
          ...(inv.acceptedAt ? { acceptedAt: inv.acceptedAt } : {}),
          ...(inv.revokedAt ? { revokedAt: inv.revokedAt } : {}),
        })
      ),
      authSessions: (() => {
        const mappedSessions = authSessionRows.map(mapAuthSessionRow);
        const sessionHashes = new Map<string, string>();
        for (const s of mappedSessions) sessionHashes.set(s.id, authSessionFingerprint(s));
        persistedTableHashes.set('auth_sessions', sessionHashes);
        return mappedSessions;
      })(),
      users: teamUserRows.map(
        (u): TeamUser => ({
          id: u.id,
          tenantId: u.tenantId,
          name: u.name,
          email: u.email,
          role: u.role as TeamUser['role'],
          title: u.title,
          ...(u.avatarUrl ? { avatarUrl: u.avatarUrl } : {}),
          status: u.status as TeamUser['status'],
          activeConversations: u.activeConversations,
          avgResponseMinutes: u.avgResponseMinutes,
        })
      ),
      sessions: waSessionRows.map(
        (s): WhatsAppSession => ({
          id: s.id,
          tenantId: s.tenantId,
          phoneNumber: s.phoneNumber,
          displayName: s.displayName,
          status: s.status as WhatsAppSession['status'],
          library: s.library as WhatsAppSession['library'],
          workerId: s.workerId,
          credentialsEncrypted: s.credentialsEncrypted,
          ...(s.credentialEncryptionStatus
            ? { credentialEncryptionStatus: s.credentialEncryptionStatus as WhatsAppSession['credentialEncryptionStatus'] }
            : {}),
          ...(s.connectedAt ? { connectedAt: s.connectedAt } : {}),
          lastSeenAt: s.lastSeenAt,
          ...(s.qrPayload ? { qrPayload: s.qrPayload } : {}),
          ...(s.qrImageDataUrl ? { qrImageDataUrl: s.qrImageDataUrl } : {}),
          ...(s.pairingCode ? { pairingCode: s.pairingCode } : {}),
          ...(s.isLiveSession !== null ? { isLiveSession: s.isLiveSession } : {}),
          ...(s.lastError ? { lastError: s.lastError } : {}),
          messagesToday: s.messagesToday,
          reconnectAttempts: s.reconnectAttempts,
          ...(s.historySyncJson ? { historySync: s.historySyncJson as WhatsAppSession['historySync'] } : {}),
          ...(s.sharedWithCount !== null ? { sharedWithCount: s.sharedWithCount } : {}),
          ...(s.canManageSession !== null ? { canManageSession: s.canManageSession } : {}),
          ...(s.linkedByName ? { linkedByName: s.linkedByName } : {}),
        })
      ),
      tags: tagRows.map((t): Tag => ({ id: t.id, tenantId: t.tenantId, name: t.name, color: t.color })),
      customFields: customFieldRows.map(
        (f): CustomField => ({
          id: f.id,
          tenantId: f.tenantId,
          entityType: f.entityType as CustomField['entityType'],
          name: f.name,
          key: f.key,
          fieldType: f.fieldType as CustomField['fieldType'],
          ...(f.optionsJson ? { options: f.optionsJson as string[] } : {}),
        })
      ),
      contacts: contactRows.map(
        (c): Contact => ({
          id: c.id,
          tenantId: c.tenantId,
          name: c.name,
          ...(c.nameLocked !== null ? { nameLocked: c.nameLocked } : {}),
          ...(c.whatsappName ? { whatsappName: c.whatsappName } : {}),
          ...(c.pushName ? { pushName: c.pushName } : {}),
          ...(c.verifiedBusinessName ? { verifiedBusinessName: c.verifiedBusinessName } : {}),
          phone: c.phone,
          ...(c.isLidOnly !== null ? { isLidOnly: c.isLidOnly } : {}),
          ...(c.secondaryPhone ? { secondaryPhone: c.secondaryPhone } : {}),
          whatsappId: c.whatsappId,
          ...(c.whatsappAvatarUpdatedAt ? { whatsappAvatarUpdatedAt: c.whatsappAvatarUpdatedAt } : {}),
          ...(c.email ? { email: c.email } : {}),
          ...(c.company ? { company: c.company } : {}),
          ...(c.jobTitle ? { jobTitle: c.jobTitle } : {}),
          ...(c.city ? { city: c.city } : {}),
          ...(c.country ? { country: c.country } : {}),
          ...(c.address ? { address: c.address } : {}),
          ...(c.website ? { website: c.website } : {}),
          ...(c.language ? { language: c.language } : {}),
          ...(c.budget ? { budget: c.budget } : {}),
          ...(c.leadStatus ? { leadStatus: c.leadStatus as Contact['leadStatus'] } : {}),
          ...(c.preferredContactTime ? { preferredContactTime: c.preferredContactTime } : {}),
          ...(c.birthday ? { birthday: c.birthday } : {}),
          ...(c.notes ? { notes: c.notes } : {}),
          source: c.source,
          ...(c.assignedUserId ? { assignedUserId: c.assignedUserId } : {}),
          ...(c.avatarUrl ? { avatarUrl: c.avatarUrl } : {}),
          tags: (c.tagsJson || []) as string[],
          customFields: (c.customFieldsJson || {}) as Contact['customFields'],
          createdAt: c.createdAt,
          lastActivityAt: c.lastActivityAt,
        })
      ),
      conversations: conversationRows.map(
        (c): Conversation => ({
          id: c.id,
          tenantId: c.tenantId,
          externalChatId: c.externalChatId,
          type: c.type as Conversation['type'],
          ...(c.contactId ? { contactId: c.contactId } : {}),
          subject: c.subject,
          ...(c.participantCount !== null ? { participantCount: c.participantCount } : {}),
          status: c.status as Conversation['status'],
          ...(c.assignedUserId ? { assignedUserId: c.assignedUserId } : {}),
          tags: (c.tagsJson || []) as string[],
          unreadCount: c.unreadCount,
          aiEnabled: c.aiEnabled,
          aiPausedByHuman: c.aiPausedByHuman,
          ...(c.aiStatus ? { aiStatus: c.aiStatus as Conversation['aiStatus'] } : {}),
          ...(c.inboundSequence !== null ? { inboundSequence: c.inboundSequence } : {}),
          ...(c.lastInboundMessageId ? { lastInboundMessageId: c.lastInboundMessageId } : {}),
          ...(c.lastInboundAt ? { lastInboundAt: c.lastInboundAt } : {}),
          ...(c.lastIntent ? { lastIntent: c.lastIntent } : {}),
          lastMessagePreview: c.lastMessagePreview,
          lastMessageAt: c.lastMessageAt,
        })
      ),
      messages: messageRows.map(
        (m): Message => ({
          id: m.id,
          tenantId: m.tenantId,
          conversationId: m.conversationId,
          externalMessageId: m.externalMessageId,
          ...(m.queueEntryId ? { queueEntryId: m.queueEntryId } : {}),
          ...(m.idempotencyKey ? { idempotencyKey: m.idempotencyKey } : {}),
          ...(m.senderId ? { senderId: m.senderId } : {}),
          senderName: m.senderName,
          senderType: m.senderType as Message['senderType'],
          messageType: m.messageType as Message['messageType'],
          content: m.content,
          ...(m.mediaJson ? { media: m.mediaJson as Message['media'] } : {}),
          ...(m.quotedMessageContent ? { quotedMessageContent: m.quotedMessageContent } : {}),
          status: m.status as Message['status'],
          ...(m.attempts !== null ? { attempts: m.attempts } : {}),
          ...(m.uncertainOutcome !== null ? { uncertainOutcome: m.uncertainOutcome } : {}),
          ...(m.deliveryError ? { deliveryError: m.deliveryError } : {}),
          ...(m.queuedAt ? { queuedAt: m.queuedAt } : {}),
          ...(m.sentAt ? { sentAt: m.sentAt } : {}),
          ...(m.deliveredAt ? { deliveredAt: m.deliveredAt } : {}),
          ...(m.readAt ? { readAt: m.readAt } : {}),
          ...(m.failedAt ? { failedAt: m.failedAt } : {}),
          ...(m.cancelledAt ? { cancelledAt: m.cancelledAt } : {}),
          createdAt: m.createdAt,
          ...(m.aiConfidence !== null ? { aiConfidence: m.aiConfidence } : {}),
          ...(m.detectedIntent ? { detectedIntent: m.detectedIntent } : {}),
        })
      ),
      outgoingQueue: queueRows.map(
        (q): OutgoingQueueEntry => ({
          id: q.id,
          tenantId: q.tenantId,
          conversationId: q.conversationId,
          externalChatId: q.externalChatId,
          messageId: q.messageId,
          idempotencyKey: q.idempotencyKey,
          origin: q.origin as OutgoingQueueEntry['origin'],
          senderType: q.senderType as OutgoingQueueEntry['senderType'],
          ...(q.senderId ? { senderId: q.senderId } : {}),
          senderName: q.senderName,
          content: q.content,
          ...(q.messageType ? { messageType: q.messageType as OutgoingQueueEntry['messageType'] } : {}),
          ...(q.mediaJson ? { media: q.mediaJson as OutgoingQueueEntry['media'] } : {}),
          ...(q.quotedMessageContent ? { quotedMessageContent: q.quotedMessageContent } : {}),
          ...(q.workflowId ? { workflowId: q.workflowId } : {}),
          ...(q.workflowExecutionId ? { workflowExecutionId: q.workflowExecutionId } : {}),
          status: q.status as OutgoingQueueEntry['status'],
          attempts: q.attempts,
          maxAttempts: q.maxAttempts,
          dispatchAttempted: q.dispatchAttempted,
          uncertainOutcome: q.uncertainOutcome,
          ...(q.failureCategory ? { failureCategory: q.failureCategory as OutgoingQueueEntry['failureCategory'] } : {}),
          ...(q.externalMessageId ? { externalMessageId: q.externalMessageId } : {}),
          ...(q.expectedInboundSequence !== null ? { expectedInboundSequence: q.expectedInboundSequence } : {}),
          ...(q.triggerInboundMessageId ? { triggerInboundMessageId: q.triggerInboundMessageId } : {}),
          ...(q.aiConfidence !== null ? { aiConfidence: q.aiConfidence } : {}),
          ...(q.detectedIntent ? { detectedIntent: q.detectedIntent } : {}),
          ...(q.lastError ? { lastError: q.lastError } : {}),
          ...(q.cancelReason ? { cancelReason: q.cancelReason } : {}),
          queuedAt: q.queuedAt,
          ...(q.lastAttemptAt ? { lastAttemptAt: q.lastAttemptAt } : {}),
          ...(q.processingStartedAt ? { processingStartedAt: q.processingStartedAt } : {}),
          ...(q.nextRetryAt ? { nextRetryAt: q.nextRetryAt } : {}),
          ...(q.sentAt ? { sentAt: q.sentAt } : {}),
          ...(q.deliveredAt ? { deliveredAt: q.deliveredAt } : {}),
          ...(q.readAt ? { readAt: q.readAt } : {}),
          ...(q.failedAt ? { failedAt: q.failedAt } : {}),
          ...(q.cancelledAt ? { cancelledAt: q.cancelledAt } : {}),
          events: (q.eventsJson || []) as OutgoingQueueEntry['events'],
        })
      ),
      notes: noteRows.map(
        (n): ConversationNote => ({
          id: n.id,
          tenantId: n.tenantId,
          conversationId: n.conversationId,
          userId: n.userId,
          userName: n.userName,
          content: n.content,
          createdAt: n.createdAt,
        })
      ),
      snippets: snippetRows.map(
        (s): Snippet => ({
          id: s.id,
          tenantId: s.tenantId,
          title: s.title,
          content: s.content,
          ...(s.category ? { category: s.category } : {}),
          createdByUserId: s.createdByUserId,
          createdByName: s.createdByName,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
        })
      ),
      mediaAssets: mediaAssetRows.map(
        (m): MediaAssetRecord => ({
          id: m.id,
          tenantId: m.tenantId,
          kind: m.kind as MediaAssetRecord['kind'],
          storageKey: m.storageKey,
          mimeType: m.mimeType,
          fileName: m.fileName,
          sizeBytes: m.sizeBytes,
          sha256: m.sha256,
          ...(m.conversationId ? { conversationId: m.conversationId } : {}),
          ...(m.contactId ? { contactId: m.contactId } : {}),
          ...(m.messageId ? { messageId: m.messageId } : {}),
          createdAt: m.createdAt,
        })
      ),
      lidMappings,
      contactAvatarCache,
      pipelines: pipelineRows.map(
        (p): Pipeline => ({
          id: p.id,
          tenantId: p.tenantId,
          name: p.name,
          stages: (p.stagesJson || []) as Pipeline['stages'],
        })
      ),
      opportunities: opportunityRows.map(
        (o): Opportunity => ({
          id: o.id,
          tenantId: o.tenantId,
          contactId: o.contactId,
          pipelineId: o.pipelineId,
          stageId: o.stageId,
          title: o.title,
          value: o.value,
          ...(o.assignedUserId ? { assignedUserId: o.assignedUserId } : {}),
          status: o.status as Opportunity['status'],
          expectedCloseDate: o.expectedCloseDate,
          ...(o.notes ? { notes: o.notes } : {}),
          createdAt: o.createdAt,
          updatedAt: o.updatedAt,
        })
      ),
      tasks: taskRows.map(
        (t): Task => ({
          id: t.id,
          tenantId: t.tenantId,
          ...(t.contactId ? { contactId: t.contactId } : {}),
          ...(t.opportunityId ? { opportunityId: t.opportunityId } : {}),
          ...(t.assignedUserId ? { assignedUserId: t.assignedUserId } : {}),
          title: t.title,
          dueAt: t.dueAt,
          status: t.status as Task['status'],
        })
      ),
      workflows: workflowRows.map(
        (w): Workflow => ({
          id: w.id,
          tenantId: w.tenantId,
          name: w.name,
          description: w.description,
          status: w.status as Workflow['status'],
          version: w.version,
          triggerType: w.triggerType,
          ...(w.settingsJson ? { settings: w.settingsJson as Workflow['settings'] } : {}),
          nodes: (w.nodesJson || []) as Workflow['nodes'],
          runsTotal: w.runsTotal,
          runsSuccess: w.runsSuccess,
          runsFailed: w.runsFailed,
          ...(w.lastRunAt ? { lastRunAt: w.lastRunAt } : {}),
          createdAt: w.createdAt,
        })
      ),
      executions: executionRows.map(
        (e): WorkflowExecution => ({
          id: e.id,
          tenantId: e.tenantId,
          workflowId: e.workflowId,
          workflowName: e.workflowName,
          triggerEvent: e.triggerEvent,
          status: e.status as WorkflowExecution['status'],
          durationMs: e.durationMs,
          startedAt: e.startedAt,
          stepsCompleted: e.stepsCompleted,
          totalSteps: e.totalSteps,
          summary: e.summary,
          ...(e.stepsJson ? { steps: e.stepsJson as WorkflowExecution['steps'] } : {}),
        })
      ),
      aiProviders: aiProviderRows.map(
        (p): AIProviderConfig => ({
          id: p.id,
          tenantId: p.tenantId,
          name: p.name,
          provider: p.provider as AIProviderConfig['provider'],
          envVarName: p.envVarName,
          ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
          models: (p.modelsJson || []) as string[],
          ...(p.isDefault !== null ? { isDefault: p.isDefault } : {}),
          ...(p.configured !== null ? { configured: p.configured } : {}),
          createdAt: p.createdAt,
        })
      ),
      aiAgents: aiAgentRows.map(
        (a): AIAgent => ({
          id: a.id,
          tenantId: a.tenantId,
          name: a.name,
          description: a.description,
          ...(a.providerId ? { providerId: a.providerId } : {}),
          provider: a.provider as AIAgent['provider'],
          model: a.model,
          systemPrompt: a.systemPrompt,
          responseLanguage: a.responseLanguage as AIAgent['responseLanguage'],
          confidenceThreshold: a.confidenceThreshold,
          handoffRules: a.handoffRules,
          groupPolicy: a.groupPolicy as AIAgent['groupPolicy'],
          allowedActions: (a.allowedActionsJson || []) as string[],
          operatingSchedule: a.operatingSchedule,
          status: a.status as AIAgent['status'],
          totalRuns: a.totalRuns,
          resolutionRate: a.resolutionRate,
          handoffs: a.handoffs,
        })
      ),
      knowledgeDocs: knowledgeDocRows.map(
        (k): KnowledgeDocument => ({
          id: k.id,
          tenantId: k.tenantId,
          name: k.name,
          sourceType: k.sourceType as KnowledgeDocument['sourceType'],
          content: k.content,
          chunksCount: k.chunksCount,
          processingStatus: k.processingStatus as KnowledgeDocument['processingStatus'],
          updatedAt: k.updatedAt,
        })
      ),
      auditLogs: auditLogRows.map(
        (a): AuditLog => ({
          id: a.id,
          tenantId: a.tenantId,
          userName: a.userName,
          action: a.action,
          entityType: a.entityType,
          entityId: a.entityId,
          createdAt: a.createdAt,
        })
      ),
    };
  } catch (err) {
    throw sanitizeDbError('load_store', err);
  }
}

/**
 * Persists the entire AppStoreData snapshot atomically inside a single PostgreSQL transaction.
 * Uses parameterized Drizzle upserts (onConflictDoUpdate) preserving all original IDs and timestamps.
 * Never truncates tables; deletes only child rows explicitly absent from the current snapshot.
 */
export async function saveAppStoreToPostgres(store: AppStoreData): Promise<void> {
  await ensureAuthOnboardingSchema();
  const nowIso = new Date().toISOString();
  const committedHashes: Array<[string, Map<string, string>]> = [];
  const recordCommittedHashes = (table: string, hashes: Map<string, string>) => {
    committedHashes.push([table, hashes]);
  };
  try {
    await db.transaction(async (tx) => {
      async function syncBigTable<T extends { id: string }>(options: {
        tableName: string;
        list: T[];
        upsertRow: (row: T) => Promise<void>;
        deleteByIds: (ids: string[]) => Promise<void>;
        deleteMissing: () => Promise<void>;
      }): Promise<void> {
        const { tableName, list, upsertRow, deleteByIds, deleteMissing } = options;
        const { rows, hasDuplicates } = dedupeRowsById(list);
        const previous = persistedTableHashes.get(tableName);
        let nextHashes: Map<string, string> | null = null;

        if (previous && !hasDuplicates) {
          nextHashes = new Map<string, string>();
          let changed = 0;
          for (const row of rows) {
            const hash = hashRow(row);
            nextHashes.set(row.id, hash);
            if (previous.get(row.id) === hash) continue;
            await upsertRow(row);
            changed += 1;
          }
          const removedIds: string[] = [];
          for (const previousId of previous.keys()) {
            if (!nextHashes.has(previousId)) removedIds.push(previousId);
          }
          for (let i = 0; i < removedIds.length; i += CHUNKED_ID_QUERY_SIZE) {
            await deleteByIds(removedIds.slice(i, i + CHUNKED_ID_QUERY_SIZE));
          }
          if (changed > 0 || removedIds.length > 0) {
            console.info(
              `[PostgresStore] Incremental sync ${tableName}: ${changed} upserted, ${removedIds.length} removed, ${rows.length - changed} unchanged skipped.`
            );
          }
          recordCommittedHashes(tableName, nextHashes);
          return;
        }

        // First write for this process (or duplicate ids in the snapshot): full sync, then cache hashes.
        nextHashes = new Map<string, string>();
        for (const row of rows) {
          await upsertRow(row);
          nextHashes.set(row.id, hashRow(row));
        }
        await deleteMissing();
        recordCommittedHashes(tableName, nextHashes);
      }
      // 1. Tenants (parent table for all tenant-scoped entities)
      for (const t of store.tenants || []) {
        await tx
          .insert(schema.tenants)
          .values({
            id: t.id,
            name: t.name,
            slug: t.slug,
            industry: t.industry,
            status: t.status,
            plan: t.plan,
            aiActionLimit: t.aiActionLimit ?? null,
            timezone: t.timezone,
            currency: t.currency,
            parentType: t.parentType ?? null,
            subOwnerId: t.subOwnerId ?? null,
            logoUrl: t.logoUrl ?? null,
            description: t.description ?? null,
            contactEmail: t.contactEmail ?? null,
            contactPhone: t.contactPhone ?? null,
            website: t.website ?? null,
            address: t.address ?? null,
            createdAt: t.createdAt,
          })
          .onConflictDoUpdate({
            target: schema.tenants.id,
            set: {
              name: t.name,
              slug: t.slug,
              industry: t.industry,
              status: t.status,
              plan: t.plan,
              aiActionLimit: t.aiActionLimit ?? null,
              timezone: t.timezone,
              currency: t.currency,
              parentType: t.parentType ?? null,
              subOwnerId: t.subOwnerId ?? null,
              logoUrl: t.logoUrl ?? null,
              description: t.description ?? null,
              contactEmail: t.contactEmail ?? null,
              contactPhone: t.contactPhone ?? null,
              website: t.website ?? null,
              address: t.address ?? null,
            },
          });
      }

      // 2. Owner profile & bootstrap lock
      if (store.ownerProfile) {
        const op = store.ownerProfile;
        await tx
          .insert(schema.ownerProfile)
          .values({
            id: op.id,
            name: op.name,
            email: op.email,
            phone: op.phone,
            phoneLocked: op.phoneLocked,
            updatedAt: op.updatedAt,
            pendingChangeJson: op.pendingChange ?? null,
            pendingChallengeJson: op.pendingChallenge ?? null,
          })
          .onConflictDoUpdate({
            target: schema.ownerProfile.id,
            set: {
              name: op.name,
              email: op.email,
              phone: op.phone,
              phoneLocked: op.phoneLocked,
              updatedAt: op.updatedAt,
              pendingChangeJson: op.pendingChange ?? null,
              pendingChallengeJson: op.pendingChallenge ?? null,
            },
          });
      }

      if (store.authBootstrap) {
        const ab = store.authBootstrap;
        await tx
          .insert(schema.authBootstrap)
          .values({
            id: 'singleton',
            locked: ab.locked,
            claimedAt: ab.claimedAt ?? null,
            rootOwnerUserId: ab.rootOwnerUserId ?? null,
          })
          .onConflictDoUpdate({
            target: schema.authBootstrap.id,
            set: {
              locked: ab.locked,
              claimedAt: ab.claimedAt ?? null,
              rootOwnerUserId: ab.rootOwnerUserId ?? null,
            },
          });
      }

      // 3. Sub-Owners & Account Admins
      const subOwnersList = store.subOwners || [];
      for (const s of subOwnersList) {
        await tx
          .insert(schema.subOwners)
          .values({
            id: s.id,
            name: s.name,
            email: s.email,
            phone: s.phone,
            companyName: s.companyName,
            status: s.status,
            plan: s.plan,
            maxBusinesses: s.maxBusinesses,
            monthlyPriceUsd: s.monthlyPriceUsd,
            billingCycle: s.billingCycle,
            renewalDate: s.renewalDate,
            permissionsJson: s.permissions,
            createdAt: s.createdAt,
          })
          .onConflictDoUpdate({
            target: schema.subOwners.id,
            set: {
              name: s.name,
              email: s.email,
              phone: s.phone,
              companyName: s.companyName,
              status: s.status,
              plan: s.plan,
              maxBusinesses: s.maxBusinesses,
              monthlyPriceUsd: s.monthlyPriceUsd,
              billingCycle: s.billingCycle,
              renewalDate: s.renewalDate,
              permissionsJson: s.permissions,
            },
          });
      }
      if (subOwnersList.length > 0) {
        await tx.delete(schema.subOwners).where(notInArray(schema.subOwners.id, subOwnersList.map((x) => x.id)));
      } else {
        await tx.delete(schema.subOwners);
      }

      const accountAdminsList = store.accountAdmins || [];
      for (const a of accountAdminsList) {
        await tx
          .insert(schema.accountAdmins)
          .values({
            id: a.id,
            scopeType: a.scopeType,
            scopeId: a.scopeId,
            name: a.name,
            email: a.email,
            phone: a.phone ?? null,
            title: a.title,
            status: a.status,
            createdByName: a.createdByName,
            createdAt: a.createdAt,
          })
          .onConflictDoUpdate({
            target: schema.accountAdmins.id,
            set: {
              scopeType: a.scopeType,
              scopeId: a.scopeId,
              name: a.name,
              email: a.email,
              phone: a.phone ?? null,
              title: a.title,
              status: a.status,
              createdByName: a.createdByName,
            },
          });
      }
      if (accountAdminsList.length > 0) {
        await tx
          .delete(schema.accountAdmins)
          .where(notInArray(schema.accountAdmins.id, accountAdminsList.map((x) => x.id)));
      } else {
        await tx.delete(schema.accountAdmins);
      }

      // 4. Auth Users & Auth Sessions (fingerprint-tracked so routine saves never clobber
      // out-of-band SQL password updates or session revocations in PostgreSQL).
      const { rows: authUsersList, hasDuplicates: authUsersHasDupes } = dedupeRowsById(store.authUsers || []);
      const prevAuthUserHashes = persistedTableHashes.get('auth_users');
      const nextAuthUserHashes = new Map<string, string>();
      const authUsersToDelete: string[] = [];

      for (const u of authUsersList) {
        const fp = authUserFingerprint(u);
        nextAuthUserHashes.set(u.id, fp);
        if (prevAuthUserHashes && !authUsersHasDupes && prevAuthUserHashes.get(u.id) === fp) {
          continue;
        }
        await tx
          .insert(schema.authUsers)
          .values({
            id: u.id,
            email: u.email,
            name: u.name,
            passwordHash: u.passwordHash,
            passwordSalt: u.passwordSalt,
            passwordSet: u.passwordSet ?? Boolean(u.passwordHash && u.passwordSalt),
            firebaseUid: u.firebaseUid ?? null,
            phone: u.phone ?? null,
            phoneVerified: Boolean(u.phoneVerified),
            role: u.role,
            actorRole: u.actorRole,
            tenantId: u.tenantId,
            allowedTenantIdsJson: u.allowedTenantIds || [],
            platformScope: u.platformScope,
            subOwnerId: u.subOwnerId ?? null,
            teamUserId: u.teamUserId ?? null,
            avatarUrl: u.avatarUrl ?? null,
            status: u.status,
            activatedAt: u.activatedAt ?? null,
            lastLoginAt: u.lastLoginAt ?? null,
            createdAt: u.createdAt,
            updatedAt: u.updatedAt,
          })
          .onConflictDoUpdate({
            target: schema.authUsers.id,
            set: {
              email: u.email,
              name: u.name,
              passwordHash: u.passwordHash,
              passwordSalt: u.passwordSalt,
              passwordSet: u.passwordSet ?? Boolean(u.passwordHash && u.passwordSalt),
              firebaseUid: u.firebaseUid ?? null,
              phone: u.phone ?? null,
              phoneVerified: Boolean(u.phoneVerified),
              role: u.role,
              actorRole: u.actorRole,
              tenantId: u.tenantId,
              allowedTenantIdsJson: u.allowedTenantIds || [],
              platformScope: u.platformScope,
              subOwnerId: u.subOwnerId ?? null,
              teamUserId: u.teamUserId ?? null,
              avatarUrl: u.avatarUrl ?? null,
              status: u.status,
              activatedAt: u.activatedAt ?? null,
              lastLoginAt: u.lastLoginAt ?? null,
              updatedAt: u.updatedAt,
            },
          });
      }
      if (prevAuthUserHashes && !authUsersHasDupes) {
        for (const prevId of prevAuthUserHashes.keys()) {
          if (!nextAuthUserHashes.has(prevId)) authUsersToDelete.push(prevId);
        }
      }
      recordCommittedHashes('auth_users', nextAuthUserHashes);

      const { rows: authSessionsList, hasDuplicates: authSessionsHasDupes } = dedupeRowsById(store.authSessions || []);
      const prevAuthSessionHashes = persistedTableHashes.get('auth_sessions');
      const nextAuthSessionHashes = new Map<string, string>();

      for (const s of authSessionsList) {
        const fp = authSessionFingerprint(s);
        nextAuthSessionHashes.set(s.id, fp);
        if (prevAuthSessionHashes && !authSessionsHasDupes && prevAuthSessionHashes.get(s.id) === fp) {
          continue;
        }
        await tx
          .insert(schema.authSessions)
          .values({
            id: s.id,
            userId: s.userId,
            tokenHash: s.tokenHash,
            activeTenantId: s.activeTenantId,
            role: s.role,
            actorRole: s.actorRole,
            createdAt: s.createdAt,
            expiresAt: s.expiresAt,
            revokedAt: s.revokedAt ?? null,
            lastUsedAt: s.lastUsedAt ?? null,
          })
          .onConflictDoUpdate({
            target: schema.authSessions.id,
            set: {
              activeTenantId: s.activeTenantId,
              role: s.role,
              actorRole: s.actorRole,
              expiresAt: s.expiresAt,
              revokedAt: s.revokedAt ?? null,
              lastUsedAt: s.lastUsedAt ?? null,
            },
          });
      }
      if (prevAuthSessionHashes && !authSessionsHasDupes) {
        const removedSessionIds: string[] = [];
        for (const prevId of prevAuthSessionHashes.keys()) {
          if (!nextAuthSessionHashes.has(prevId)) removedSessionIds.push(prevId);
        }
        for (let i = 0; i < removedSessionIds.length; i += CHUNKED_ID_QUERY_SIZE) {
          await tx
            .delete(schema.authSessions)
            .where(inArray(schema.authSessions.id, removedSessionIds.slice(i, i + CHUNKED_ID_QUERY_SIZE)));
        }
      } else if (authSessionsList.length > 0) {
        await tx
          .delete(schema.authSessions)
          .where(notInArray(schema.authSessions.id, authSessionsList.map((x) => x.id)));
      } else {
        await tx.delete(schema.authSessions);
      }
      recordCommittedHashes('auth_sessions', nextAuthSessionHashes);

      // Now safe to delete removed authUsers (only IDs previously tracked in memory when incremental cache exists)
      if (prevAuthUserHashes && !authUsersHasDupes) {
        for (let i = 0; i < authUsersToDelete.length; i += CHUNKED_ID_QUERY_SIZE) {
          await tx
            .delete(schema.authUsers)
            .where(inArray(schema.authUsers.id, authUsersToDelete.slice(i, i + CHUNKED_ID_QUERY_SIZE)));
        }
      } else if (authUsersList.length > 0) {
        await tx.delete(schema.authUsers).where(notInArray(schema.authUsers.id, authUsersList.map((x) => x.id)));
      }

      // 5. Team Users
      const teamUsersList = store.users || [];
      for (const u of teamUsersList) {
        await tx
          .insert(schema.teamUsers)
          .values({
            id: u.id,
            tenantId: u.tenantId,
            name: u.name,
            email: u.email,
            role: u.role,
            title: u.title,
            avatarUrl: u.avatarUrl ?? null,
            status: u.status,
            activeConversations: u.activeConversations,
            avgResponseMinutes: u.avgResponseMinutes,
          })
          .onConflictDoUpdate({
            target: schema.teamUsers.id,
            set: {
              tenantId: u.tenantId,
              name: u.name,
              email: u.email,
              role: u.role,
              title: u.title,
              avatarUrl: u.avatarUrl ?? null,
              status: u.status,
              activeConversations: u.activeConversations,
              avgResponseMinutes: u.avgResponseMinutes,
            },
          });
      }
      if (teamUsersList.length > 0) {
        await tx.delete(schema.teamUsers).where(notInArray(schema.teamUsers.id, teamUsersList.map((x) => x.id)));
      } else {
        await tx.delete(schema.teamUsers);
      }

      // 6. WhatsApp Sessions (deduplicated per tenantId via unique index)
      const waSessionsList = store.sessions || [];
      for (const s of waSessionsList) {
        await tx
          .insert(schema.whatsappSessions)
          .values({
            id: s.id,
            tenantId: s.tenantId,
            phoneNumber: s.phoneNumber,
            displayName: s.displayName,
            status: s.status,
            library: s.library,
            workerId: s.workerId,
            credentialsEncrypted: s.credentialsEncrypted,
            credentialEncryptionStatus: s.credentialEncryptionStatus ?? null,
            connectedAt: s.connectedAt ?? null,
            lastSeenAt: s.lastSeenAt,
            qrPayload: s.qrPayload ?? null,
            qrImageDataUrl: s.qrImageDataUrl ?? null,
            pairingCode: s.pairingCode ?? null,
            isLiveSession: s.isLiveSession ?? null,
            lastError: s.lastError ?? null,
            messagesToday: s.messagesToday,
            reconnectAttempts: s.reconnectAttempts,
            historySyncJson: s.historySync ?? null,
            sharedWithCount: s.sharedWithCount ?? null,
            canManageSession: s.canManageSession ?? null,
            linkedByName: s.linkedByName ?? null,
          })
          .onConflictDoUpdate({
            target: schema.whatsappSessions.tenantId,
            set: {
              id: s.id,
              phoneNumber: s.phoneNumber,
              displayName: s.displayName,
              status: s.status,
              library: s.library,
              workerId: s.workerId,
              credentialsEncrypted: s.credentialsEncrypted,
              credentialEncryptionStatus: s.credentialEncryptionStatus ?? null,
              connectedAt: s.connectedAt ?? null,
              lastSeenAt: s.lastSeenAt,
              qrPayload: s.qrPayload ?? null,
              qrImageDataUrl: s.qrImageDataUrl ?? null,
              pairingCode: s.pairingCode ?? null,
              isLiveSession: s.isLiveSession ?? null,
              lastError: s.lastError ?? null,
              messagesToday: s.messagesToday,
              reconnectAttempts: s.reconnectAttempts,
              historySyncJson: s.historySync ?? null,
              sharedWithCount: s.sharedWithCount ?? null,
              canManageSession: s.canManageSession ?? null,
              linkedByName: s.linkedByName ?? null,
            },
          });
      }

      // 7. Tags & Custom Fields
      const tagsList = store.tags || [];
      for (const t of tagsList) {
        await tx
          .insert(schema.tags)
          .values({ id: t.id, tenantId: t.tenantId, name: t.name, color: t.color })
          .onConflictDoUpdate({
            target: schema.tags.id,
            set: { tenantId: t.tenantId, name: t.name, color: t.color },
          });
      }
      if (tagsList.length > 0) {
        await tx.delete(schema.tags).where(notInArray(schema.tags.id, tagsList.map((x) => x.id)));
      } else {
        await tx.delete(schema.tags);
      }

      const customFieldsList = store.customFields || [];
      for (const f of customFieldsList) {
        await tx
          .insert(schema.customFields)
          .values({
            id: f.id,
            tenantId: f.tenantId,
            entityType: f.entityType,
            name: f.name,
            key: f.key,
            fieldType: f.fieldType,
            optionsJson: f.options ?? null,
          })
          .onConflictDoUpdate({
            target: schema.customFields.id,
            set: {
              tenantId: f.tenantId,
              entityType: f.entityType,
              name: f.name,
              key: f.key,
              fieldType: f.fieldType,
              optionsJson: f.options ?? null,
            },
          });
      }
      if (customFieldsList.length > 0) {
        await tx
          .delete(schema.customFields)
          .where(notInArray(schema.customFields.id, customFieldsList.map((x) => x.id)));
      } else {
        await tx.delete(schema.customFields);
      }

      // 8. Contacts, Conversations, Messages, Notes, Queue
      const contactsList = store.contacts || [];
      await syncBigTable({
        tableName: 'contacts',
        list: contactsList,
        upsertRow: async (c) => {
          await tx
            .insert(schema.contacts)
            .values({
              id: c.id,
              tenantId: c.tenantId,
              name: c.name,
              nameLocked: c.nameLocked ?? null,
              whatsappName: c.whatsappName ?? null,
              pushName: c.pushName ?? null,
              verifiedBusinessName: c.verifiedBusinessName ?? null,
              phone: c.phone,
              isLidOnly: c.isLidOnly ?? null,
              secondaryPhone: c.secondaryPhone ?? null,
              whatsappId: c.whatsappId,
              whatsappAvatarUpdatedAt: c.whatsappAvatarUpdatedAt ?? null,
              email: c.email ?? null,
              company: c.company ?? null,
              jobTitle: c.jobTitle ?? null,
              city: c.city ?? null,
              country: c.country ?? null,
              address: c.address ?? null,
              website: c.website ?? null,
              language: c.language ?? null,
              budget: c.budget ?? null,
              leadStatus: c.leadStatus ?? null,
              preferredContactTime: c.preferredContactTime ?? null,
              birthday: c.birthday ?? null,
              notes: c.notes ?? null,
              source: c.source,
              assignedUserId: c.assignedUserId ?? null,
              avatarUrl: c.avatarUrl ?? null,
              tagsJson: c.tags || [],
              customFieldsJson: c.customFields || {},
              createdAt: c.createdAt,
              lastActivityAt: c.lastActivityAt,
            })
            .onConflictDoUpdate({
              target: schema.contacts.id,
              set: {
                tenantId: c.tenantId,
                name: c.name,
                nameLocked: c.nameLocked ?? null,
                whatsappName: c.whatsappName ?? null,
                pushName: c.pushName ?? null,
                verifiedBusinessName: c.verifiedBusinessName ?? null,
                phone: c.phone,
                isLidOnly: c.isLidOnly ?? null,
                secondaryPhone: c.secondaryPhone ?? null,
                whatsappId: c.whatsappId,
                whatsappAvatarUpdatedAt: c.whatsappAvatarUpdatedAt ?? null,
                email: c.email ?? null,
                company: c.company ?? null,
                jobTitle: c.jobTitle ?? null,
                city: c.city ?? null,
                country: c.country ?? null,
                address: c.address ?? null,
                website: c.website ?? null,
                language: c.language ?? null,
                budget: c.budget ?? null,
                leadStatus: c.leadStatus ?? null,
                preferredContactTime: c.preferredContactTime ?? null,
                birthday: c.birthday ?? null,
                notes: c.notes ?? null,
                source: c.source,
                assignedUserId: c.assignedUserId ?? null,
                avatarUrl: c.avatarUrl ?? null,
                tagsJson: c.tags || [],
                customFieldsJson: c.customFields || {},
                lastActivityAt: c.lastActivityAt,
              },
            });
        },
        deleteByIds: async (ids) => {
          await tx.delete(schema.contacts).where(inArray(schema.contacts.id, ids));
        },
        deleteMissing: async () => {
          if (contactsList.length > 0) {
            await tx.delete(schema.contacts).where(notInArray(schema.contacts.id, contactsList.map((x) => x.id)));
          } else {
            await tx.delete(schema.contacts);
          }
        },
      });

      const convList = store.conversations || [];
      await syncBigTable({
        tableName: 'conversations',
        list: convList,
        upsertRow: async (c) => {
          await tx
            .insert(schema.conversations)
            .values({
              id: c.id,
              tenantId: c.tenantId,
              externalChatId: c.externalChatId,
              type: c.type,
              contactId: c.contactId ?? null,
              subject: c.subject,
              participantCount: c.participantCount ?? null,
              status: c.status,
              assignedUserId: c.assignedUserId ?? null,
              tagsJson: c.tags || [],
              unreadCount: c.unreadCount,
              aiEnabled: c.aiEnabled,
              aiPausedByHuman: c.aiPausedByHuman,
              aiStatus: c.aiStatus ?? null,
              inboundSequence: c.inboundSequence ?? null,
              lastInboundMessageId: c.lastInboundMessageId ?? null,
              lastInboundAt: c.lastInboundAt ?? null,
              lastIntent: c.lastIntent ?? null,
              lastMessagePreview: c.lastMessagePreview,
              lastMessageAt: c.lastMessageAt,
            })
            .onConflictDoUpdate({
              target: schema.conversations.id,
              set: {
                tenantId: c.tenantId,
                externalChatId: c.externalChatId,
                type: c.type,
                contactId: c.contactId ?? null,
                subject: c.subject,
                participantCount: c.participantCount ?? null,
                status: c.status,
                assignedUserId: c.assignedUserId ?? null,
                tagsJson: c.tags || [],
                unreadCount: c.unreadCount,
                aiEnabled: c.aiEnabled,
                aiPausedByHuman: c.aiPausedByHuman,
                aiStatus: c.aiStatus ?? null,
                inboundSequence: c.inboundSequence ?? null,
                lastInboundMessageId: c.lastInboundMessageId ?? null,
                lastInboundAt: c.lastInboundAt ?? null,
                lastIntent: c.lastIntent ?? null,
                lastMessagePreview: c.lastMessagePreview,
                lastMessageAt: c.lastMessageAt,
              },
            });
        },
        deleteByIds: async (ids) => {
          await tx.delete(schema.conversations).where(inArray(schema.conversations.id, ids));
        },
        deleteMissing: async () => {
          if (convList.length > 0) {
            await tx.delete(schema.conversations).where(notInArray(schema.conversations.id, convList.map((x) => x.id)));
          } else {
            await tx.delete(schema.conversations);
          }
        },
      });

      const msgList = store.messages || [];
      await syncBigTable({
        tableName: 'messages',
        list: msgList,
        upsertRow: async (m) => {
          await tx
            .insert(schema.messages)
            .values({
              id: m.id,
              tenantId: m.tenantId,
              conversationId: m.conversationId,
              externalMessageId: m.externalMessageId,
              queueEntryId: m.queueEntryId ?? null,
              idempotencyKey: m.idempotencyKey ?? null,
              senderId: m.senderId ?? null,
              senderName: m.senderName,
              senderType: m.senderType,
              messageType: m.messageType,
              content: m.content,
              mediaJson: m.media ?? null,
              quotedMessageContent: m.quotedMessageContent ?? null,
              status: m.status,
              attempts: m.attempts ?? null,
              uncertainOutcome: m.uncertainOutcome ?? null,
              deliveryError: m.deliveryError ?? null,
              queuedAt: m.queuedAt ?? null,
              sentAt: m.sentAt ?? null,
              deliveredAt: m.deliveredAt ?? null,
              readAt: m.readAt ?? null,
              failedAt: m.failedAt ?? null,
              cancelledAt: m.cancelledAt ?? null,
              createdAt: m.createdAt,
              aiConfidence: m.aiConfidence ?? null,
              detectedIntent: m.detectedIntent ?? null,
            })
            .onConflictDoUpdate({
              target: schema.messages.id,
              set: {
                externalMessageId: m.externalMessageId,
                queueEntryId: m.queueEntryId ?? null,
                idempotencyKey: m.idempotencyKey ?? null,
                content: m.content,
                mediaJson: m.media ?? null,
                status: m.status,
                attempts: m.attempts ?? null,
                uncertainOutcome: m.uncertainOutcome ?? null,
                deliveryError: m.deliveryError ?? null,
                queuedAt: m.queuedAt ?? null,
                sentAt: m.sentAt ?? null,
                deliveredAt: m.deliveredAt ?? null,
                readAt: m.readAt ?? null,
                failedAt: m.failedAt ?? null,
                cancelledAt: m.cancelledAt ?? null,
                aiConfidence: m.aiConfidence ?? null,
                detectedIntent: m.detectedIntent ?? null,
              },
            });
        },
        deleteByIds: async (ids) => {
          await tx.delete(schema.messages).where(inArray(schema.messages.id, ids));
        },
        deleteMissing: async () => {
          if (msgList.length > 0) {
            await tx.delete(schema.messages).where(notInArray(schema.messages.id, msgList.map((x) => x.id)));
          } else {
            await tx.delete(schema.messages);
          }
        },
      });

      const notesList = store.notes || [];
      for (const n of notesList) {
        await tx
          .insert(schema.conversationNotes)
          .values({
            id: n.id,
            tenantId: n.tenantId,
            conversationId: n.conversationId,
            userId: n.userId,
            userName: n.userName,
            content: n.content,
            createdAt: n.createdAt,
          })
          .onConflictDoUpdate({
            target: schema.conversationNotes.id,
            set: { content: n.content },
          });
      }
      if (notesList.length > 0) {
        await tx
          .delete(schema.conversationNotes)
          .where(notInArray(schema.conversationNotes.id, notesList.map((x) => x.id)));
      } else {
        await tx.delete(schema.conversationNotes);
      }

      const queueList = store.outgoingQueue || [];
      await syncBigTable({
        tableName: 'outgoing_queue',
        list: queueList,
        upsertRow: async (q) => {
          await tx
            .insert(schema.outgoingQueue)
            .values({
              id: q.id,
              tenantId: q.tenantId,
              conversationId: q.conversationId,
              externalChatId: q.externalChatId,
              messageId: q.messageId,
              idempotencyKey: q.idempotencyKey,
              origin: q.origin,
              senderType: q.senderType,
              senderId: q.senderId ?? null,
              senderName: q.senderName,
              content: q.content,
              messageType: q.messageType ?? null,
              mediaJson: q.media ?? null,
              quotedMessageContent: q.quotedMessageContent ?? null,
              workflowId: q.workflowId ?? null,
              workflowExecutionId: q.workflowExecutionId ?? null,
              status: q.status,
              attempts: q.attempts,
              maxAttempts: q.maxAttempts,
              dispatchAttempted: q.dispatchAttempted,
              uncertainOutcome: q.uncertainOutcome,
              failureCategory: q.failureCategory ?? null,
              externalMessageId: q.externalMessageId ?? null,
              expectedInboundSequence: q.expectedInboundSequence ?? null,
              triggerInboundMessageId: q.triggerInboundMessageId ?? null,
              aiConfidence: q.aiConfidence ?? null,
              detectedIntent: q.detectedIntent ?? null,
              lastError: q.lastError ?? null,
              cancelReason: q.cancelReason ?? null,
              queuedAt: q.queuedAt,
              lastAttemptAt: q.lastAttemptAt ?? null,
              processingStartedAt: q.processingStartedAt ?? null,
              nextRetryAt: q.nextRetryAt ?? null,
              sentAt: q.sentAt ?? null,
              deliveredAt: q.deliveredAt ?? null,
              readAt: q.readAt ?? null,
              failedAt: q.failedAt ?? null,
              cancelledAt: q.cancelledAt ?? null,
              eventsJson: q.events || [],
            })
            .onConflictDoUpdate({
              target: schema.outgoingQueue.id,
              set: {
                status: q.status,
                attempts: q.attempts,
                dispatchAttempted: q.dispatchAttempted,
                uncertainOutcome: q.uncertainOutcome,
                failureCategory: q.failureCategory ?? null,
                externalMessageId: q.externalMessageId ?? null,
                lastError: q.lastError ?? null,
                cancelReason: q.cancelReason ?? null,
                lastAttemptAt: q.lastAttemptAt ?? null,
                processingStartedAt: q.processingStartedAt ?? null,
                nextRetryAt: q.nextRetryAt ?? null,
                sentAt: q.sentAt ?? null,
                deliveredAt: q.deliveredAt ?? null,
                readAt: q.readAt ?? null,
                failedAt: q.failedAt ?? null,
                cancelledAt: q.cancelledAt ?? null,
                eventsJson: q.events || [],
              },
            });
        },
        deleteByIds: async (ids) => {
          await tx.delete(schema.outgoingQueue).where(inArray(schema.outgoingQueue.id, ids));
        },
        deleteMissing: async () => {
          if (queueList.length > 0) {
            await tx.delete(schema.outgoingQueue).where(notInArray(schema.outgoingQueue.id, queueList.map((x) => x.id)));
          } else {
            await tx.delete(schema.outgoingQueue);
          }
        },
      });

      // 9. Snippets, Media Assets, LID Mappings, Avatar Cache
      const snippetsList = store.snippets || [];
      for (const s of snippetsList) {
        await tx
          .insert(schema.snippets)
          .values({
            id: s.id,
            tenantId: s.tenantId,
            title: s.title,
            content: s.content,
            category: s.category ?? null,
            createdByUserId: s.createdByUserId,
            createdByName: s.createdByName,
            createdAt: s.createdAt,
            updatedAt: s.updatedAt,
          })
          .onConflictDoUpdate({
            target: schema.snippets.id,
            set: {
              title: s.title,
              content: s.content,
              category: s.category ?? null,
              updatedAt: s.updatedAt,
            },
          });
      }
      if (snippetsList.length > 0) {
        await tx.delete(schema.snippets).where(notInArray(schema.snippets.id, snippetsList.map((x) => x.id)));
      } else {
        await tx.delete(schema.snippets);
      }

      const mediaList = store.mediaAssets || [];
      for (const m of mediaList) {
        await tx
          .insert(schema.mediaAssets)
          .values({
            id: m.id,
            tenantId: m.tenantId,
            kind: m.kind,
            storageKey: m.storageKey,
            mimeType: m.mimeType,
            fileName: m.fileName,
            sizeBytes: m.sizeBytes,
            sha256: m.sha256,
            conversationId: m.conversationId ?? null,
            contactId: m.contactId ?? null,
            messageId: m.messageId ?? null,
            createdAt: m.createdAt,
          })
          .onConflictDoUpdate({
            target: schema.mediaAssets.id,
            set: {
              conversationId: m.conversationId ?? null,
              contactId: m.contactId ?? null,
              messageId: m.messageId ?? null,
            },
          });
      }
      if (mediaList.length > 0) {
        await tx.delete(schema.mediaAssets).where(notInArray(schema.mediaAssets.id, mediaList.map((x) => x.id)));
      } else {
        await tx.delete(schema.mediaAssets);
      }

      for (const [tenantId, map] of Object.entries(store.lidMappings || {})) {
        for (const [lidJid, phoneJid] of Object.entries(map || {})) {
          await tx
            .insert(schema.lidMappings)
            .values({ tenantId, lidJid, phoneJid, updatedAt: nowIso })
            .onConflictDoUpdate({
              target: [schema.lidMappings.tenantId, schema.lidMappings.lidJid],
              set: { phoneJid, updatedAt: nowIso },
            });
        }
      }

      for (const [tenantId, map] of Object.entries(store.contactAvatarCache || {})) {
        for (const [contactKey, entry] of Object.entries(map || {})) {
          await tx
            .insert(schema.contactAvatarCache)
            .values({
              tenantId,
              contactKey,
              assetId: entry.assetId ?? null,
              url: entry.url ?? null,
              fetchedAt: entry.fetchedAt,
              status: entry.status,
            })
            .onConflictDoUpdate({
              target: [schema.contactAvatarCache.tenantId, schema.contactAvatarCache.contactKey],
              set: {
                assetId: entry.assetId ?? null,
                url: entry.url ?? null,
                fetchedAt: entry.fetchedAt,
                status: entry.status,
              },
            });
        }
      }

      // 10. Pipelines, Opportunities, Tasks
      const pipelinesList = store.pipelines || [];
      for (const p of pipelinesList) {
        await tx
          .insert(schema.pipelines)
          .values({ id: p.id, tenantId: p.tenantId, name: p.name, stagesJson: p.stages || [] })
          .onConflictDoUpdate({
            target: schema.pipelines.id,
            set: { name: p.name, stagesJson: p.stages || [] },
          });
      }
      if (pipelinesList.length > 0) {
        await tx.delete(schema.pipelines).where(notInArray(schema.pipelines.id, pipelinesList.map((x) => x.id)));
      } else {
        await tx.delete(schema.pipelines);
      }

      const oppList = store.opportunities || [];
      for (const o of oppList) {
        await tx
          .insert(schema.opportunities)
          .values({
            id: o.id,
            tenantId: o.tenantId,
            contactId: o.contactId,
            pipelineId: o.pipelineId,
            stageId: o.stageId,
            title: o.title,
            value: o.value,
            assignedUserId: o.assignedUserId ?? null,
            status: o.status,
            expectedCloseDate: o.expectedCloseDate,
            notes: o.notes ?? null,
            createdAt: o.createdAt,
            updatedAt: o.updatedAt,
          })
          .onConflictDoUpdate({
            target: schema.opportunities.id,
            set: {
              contactId: o.contactId,
              pipelineId: o.pipelineId,
              stageId: o.stageId,
              title: o.title,
              value: o.value,
              assignedUserId: o.assignedUserId ?? null,
              status: o.status,
              expectedCloseDate: o.expectedCloseDate,
              notes: o.notes ?? null,
              updatedAt: o.updatedAt,
            },
          });
      }
      if (oppList.length > 0) {
        await tx.delete(schema.opportunities).where(notInArray(schema.opportunities.id, oppList.map((x) => x.id)));
      } else {
        await tx.delete(schema.opportunities);
      }

      const tasksList = store.tasks || [];
      for (const t of tasksList) {
        await tx
          .insert(schema.tasks)
          .values({
            id: t.id,
            tenantId: t.tenantId,
            contactId: t.contactId ?? null,
            opportunityId: t.opportunityId ?? null,
            assignedUserId: t.assignedUserId ?? null,
            title: t.title,
            dueAt: t.dueAt,
            status: t.status,
          })
          .onConflictDoUpdate({
            target: schema.tasks.id,
            set: {
              contactId: t.contactId ?? null,
              opportunityId: t.opportunityId ?? null,
              assignedUserId: t.assignedUserId ?? null,
              title: t.title,
              dueAt: t.dueAt,
              status: t.status,
            },
          });
      }
      if (tasksList.length > 0) {
        await tx.delete(schema.tasks).where(notInArray(schema.tasks.id, tasksList.map((x) => x.id)));
      } else {
        await tx.delete(schema.tasks);
      }

      // 11. Workflows & Executions
      const wfList = store.workflows || [];
      for (const w of wfList) {
        await tx
          .insert(schema.workflows)
          .values({
            id: w.id,
            tenantId: w.tenantId,
            name: w.name,
            description: w.description,
            status: w.status,
            version: w.version,
            triggerType: w.triggerType,
            settingsJson: w.settings ?? null,
            nodesJson: w.nodes || [],
            runsTotal: w.runsTotal,
            runsSuccess: w.runsSuccess,
            runsFailed: w.runsFailed,
            lastRunAt: w.lastRunAt ?? null,
            createdAt: w.createdAt,
          })
          .onConflictDoUpdate({
            target: schema.workflows.id,
            set: {
              name: w.name,
              description: w.description,
              status: w.status,
              version: w.version,
              triggerType: w.triggerType,
              settingsJson: w.settings ?? null,
              nodesJson: w.nodes || [],
              runsTotal: w.runsTotal,
              runsSuccess: w.runsSuccess,
              runsFailed: w.runsFailed,
              lastRunAt: w.lastRunAt ?? null,
            },
          });
      }
      if (wfList.length > 0) {
        await tx.delete(schema.workflows).where(notInArray(schema.workflows.id, wfList.map((x) => x.id)));
      } else {
        await tx.delete(schema.workflows);
      }

      const execList = store.executions || [];
      for (const e of execList) {
        await tx
          .insert(schema.workflowExecutions)
          .values({
            id: e.id,
            tenantId: e.tenantId,
            workflowId: e.workflowId,
            workflowName: e.workflowName,
            triggerEvent: e.triggerEvent,
            status: e.status,
            durationMs: e.durationMs,
            startedAt: e.startedAt,
            stepsCompleted: e.stepsCompleted,
            totalSteps: e.totalSteps,
            summary: e.summary,
            stepsJson: e.steps ?? null,
          })
          .onConflictDoUpdate({
            target: schema.workflowExecutions.id,
            set: {
              status: e.status,
              durationMs: e.durationMs,
              stepsCompleted: e.stepsCompleted,
              totalSteps: e.totalSteps,
              summary: e.summary,
              stepsJson: e.steps ?? null,
            },
          });
      }

      // 12. AI Providers, Agents & Knowledge Docs
      const providersList = store.aiProviders || [];
      for (const p of providersList) {
        await tx
          .insert(schema.aiProviders)
          .values({
            id: p.id,
            tenantId: p.tenantId,
            name: p.name,
            provider: p.provider,
            envVarName: p.envVarName,
            baseUrl: p.baseUrl ?? null,
            modelsJson: p.models || [],
            isDefault: p.isDefault ?? null,
            configured: p.configured ?? null,
            createdAt: p.createdAt,
          })
          .onConflictDoUpdate({
            target: schema.aiProviders.id,
            set: {
              name: p.name,
              provider: p.provider,
              envVarName: p.envVarName,
              baseUrl: p.baseUrl ?? null,
              modelsJson: p.models || [],
              isDefault: p.isDefault ?? null,
              configured: p.configured ?? null,
            },
          });
      }
      if (providersList.length > 0) {
        await tx.delete(schema.aiProviders).where(notInArray(schema.aiProviders.id, providersList.map((x) => x.id)));
      } else {
        await tx.delete(schema.aiProviders);
      }

      const agentsList = store.aiAgents || [];
      for (const a of agentsList) {
        await tx
          .insert(schema.aiAgents)
          .values({
            id: a.id,
            tenantId: a.tenantId,
            name: a.name,
            description: a.description,
            providerId: a.providerId ?? null,
            provider: a.provider,
            model: a.model,
            systemPrompt: a.systemPrompt,
            responseLanguage: a.responseLanguage,
            confidenceThreshold: a.confidenceThreshold,
            handoffRules: a.handoffRules,
            groupPolicy: a.groupPolicy,
            allowedActionsJson: a.allowedActions || [],
            operatingSchedule: a.operatingSchedule,
            status: a.status,
            totalRuns: a.totalRuns,
            resolutionRate: a.resolutionRate,
            handoffs: a.handoffs,
          })
          .onConflictDoUpdate({
            target: schema.aiAgents.id,
            set: {
              name: a.name,
              description: a.description,
              providerId: a.providerId ?? null,
              provider: a.provider,
              model: a.model,
              systemPrompt: a.systemPrompt,
              responseLanguage: a.responseLanguage,
              confidenceThreshold: a.confidenceThreshold,
              handoffRules: a.handoffRules,
              groupPolicy: a.groupPolicy,
              allowedActionsJson: a.allowedActions || [],
              operatingSchedule: a.operatingSchedule,
              status: a.status,
              totalRuns: a.totalRuns,
              resolutionRate: a.resolutionRate,
              handoffs: a.handoffs,
            },
          });
      }
      if (agentsList.length > 0) {
        await tx.delete(schema.aiAgents).where(notInArray(schema.aiAgents.id, agentsList.map((x) => x.id)));
      } else {
        await tx.delete(schema.aiAgents);
      }

      const docsList = store.knowledgeDocs || [];
      for (const k of docsList) {
        await tx
          .insert(schema.knowledgeDocs)
          .values({
            id: k.id,
            tenantId: k.tenantId,
            name: k.name,
            sourceType: k.sourceType,
            content: k.content,
            chunksCount: k.chunksCount,
            processingStatus: k.processingStatus,
            updatedAt: k.updatedAt,
          })
          .onConflictDoUpdate({
            target: schema.knowledgeDocs.id,
            set: {
              name: k.name,
              sourceType: k.sourceType,
              content: k.content,
              chunksCount: k.chunksCount,
              processingStatus: k.processingStatus,
              updatedAt: k.updatedAt,
            },
          });
      }
      if (docsList.length > 0) {
        await tx.delete(schema.knowledgeDocs).where(notInArray(schema.knowledgeDocs.id, docsList.map((x) => x.id)));
      } else {
        await tx.delete(schema.knowledgeDocs);
      }

      // 13. Audit Logs, Migrations & Schema Version Metadata
      for (const a of store.auditLogs || []) {
        await tx
          .insert(schema.auditLogs)
          .values({
            id: a.id,
            tenantId: a.tenantId,
            userName: a.userName,
            action: a.action,
            entityType: a.entityType,
            entityId: a.entityId,
            createdAt: a.createdAt,
          })
          .onConflictDoNothing();
      }

      for (const m of store.migrations || []) {
        await tx
          .insert(schema.schemaMigrations)
          .values({
            version: m.version,
            name: m.name,
            appliedAt: m.appliedAt,
            recordCountsBeforeJson: m.recordCountsBefore || {},
            recordCountsAfterJson: m.recordCountsAfter || {},
          })
          .onConflictDoNothing();
      }

      await tx
        .insert(schema.appMeta)
        .values({
          key: 'schema_version',
          valueJson: { version: store.schemaVersion || 2 },
          updatedAt: nowIso,
        })
        .onConflictDoUpdate({
          target: schema.appMeta.key,
          set: { valueJson: { version: store.schemaVersion || 2 }, updatedAt: nowIso },
        });
    });
    for (const [tableName, hashes] of committedHashes) {
      persistedTableHashes.set(tableName, hashes);
    }
  } catch (err) {
    throw sanitizeDbError('save_store_transaction', err);
  }
}

// --- Durable Media Blobs in PostgreSQL ---

export async function saveMediaBlobToPostgres(params: {
  assetId: string;
  tenantId: string;
  mimeType: string;
  buffer: Buffer;
  sha256: string;
  createdAt: string;
}): Promise<void> {
  try {
    await db
      .insert(schema.mediaBlobs)
      .values({
        assetId: params.assetId,
        tenantId: params.tenantId,
        mimeType: params.mimeType,
        contentBase64: params.buffer.toString('base64'),
        sizeBytes: params.buffer.length,
        sha256: params.sha256,
        createdAt: params.createdAt,
      })
      .onConflictDoUpdate({
        target: schema.mediaBlobs.assetId,
        set: {
          mimeType: params.mimeType,
          contentBase64: params.buffer.toString('base64'),
          sizeBytes: params.buffer.length,
          sha256: params.sha256,
        },
      });
  } catch (err) {
    throw sanitizeDbError('save_media_blob', err);
  }
}

export async function getMediaBlobFromPostgres(
  tenantId: string,
  assetId: string
): Promise<{ buffer: Buffer; mimeType: string; sha256: string } | null> {
  try {
    const rows = await db
      .select()
      .from(schema.mediaBlobs)
      .where(eq(schema.mediaBlobs.assetId, assetId));
    const row = rows[0];
    if (!row || row.tenantId !== tenantId) return null;
    return {
      buffer: Buffer.from(row.contentBase64, 'base64'),
      mimeType: row.mimeType,
      sha256: row.sha256,
    };
  } catch (err) {
    throw sanitizeDbError('get_media_blob', err);
  }
}

export async function deleteMediaBlobFromPostgres(tenantId: string, assetId: string): Promise<void> {
  try {
    const rows = await db
      .select({ tenantId: schema.mediaBlobs.tenantId })
      .from(schema.mediaBlobs)
      .where(eq(schema.mediaBlobs.assetId, assetId));
    if (rows[0] && rows[0].tenantId === tenantId) {
      await db.delete(schema.mediaBlobs).where(eq(schema.mediaBlobs.assetId, assetId));
    }
  } catch (err) {
    throw sanitizeDbError('delete_media_blob', err);
  }
}

// --- Durable PostgreSQL Backup Records & Verification ---

export async function createPostgresBackupSnapshot(
  store: AppStoreData,
  reason: BackupMetadata['reason'],
  maxBackups = DEFAULT_MAX_PG_BACKUPS
): Promise<BackupMetadata> {
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomBytes(3).toString('hex');
  const id = `pgbkp_${stamp}_${suffix}`;
  const fileName = `${id}.json`;
  const serialized = canonicalJsonStringify(store);
  const sha256 = computeSha256(serialized);
  const recordCounts = collectRecordCounts(store);

  const meta: BackupMetadata = {
    id,
    fileName,
    createdAt: now.toISOString(),
    reason,
    schemaVersion: store.schemaVersion || 2,
    sizeBytes: Buffer.byteLength(serialized, 'utf-8'),
    sha256,
    recordCounts,
  };

  try {
    await db.insert(schema.backupRecords).values({
      id: meta.id,
      fileName: meta.fileName,
      createdAt: meta.createdAt,
      reason: meta.reason,
      schemaVersion: meta.schemaVersion,
      sizeBytes: meta.sizeBytes,
      sha256: meta.sha256,
      recordCountsJson: meta.recordCounts,
      payloadJson: store,
    });

    // Enforce retention preserving pre_migration snapshots
    const all = await db
      .select({ id: schema.backupRecords.id, reason: schema.backupRecords.reason })
      .from(schema.backupRecords)
      .orderBy(desc(schema.backupRecords.createdAt));

    if (all.length > maxBackups) {
      const droppable = all.slice(maxBackups).filter((r) => r.reason !== 'pre_migration');
      for (const row of droppable) {
        await db.delete(schema.backupRecords).where(eq(schema.backupRecords.id, row.id));
      }
    }

    return meta;
  } catch (err) {
    throw sanitizeDbError('create_backup', err);
  }
}

export async function listPostgresBackups(): Promise<BackupMetadata[]> {
  try {
    const rows = await db
      .select({
        id: schema.backupRecords.id,
        fileName: schema.backupRecords.fileName,
        createdAt: schema.backupRecords.createdAt,
        reason: schema.backupRecords.reason,
        schemaVersion: schema.backupRecords.schemaVersion,
        sizeBytes: schema.backupRecords.sizeBytes,
        sha256: schema.backupRecords.sha256,
        recordCountsJson: schema.backupRecords.recordCountsJson,
      })
      .from(schema.backupRecords)
      .orderBy(desc(schema.backupRecords.createdAt));

    return rows.map((r) => ({
      id: r.id,
      fileName: r.fileName,
      createdAt: r.createdAt,
      reason: r.reason as BackupMetadata['reason'],
      schemaVersion: r.schemaVersion,
      sizeBytes: r.sizeBytes,
      sha256: r.sha256,
      recordCounts: (r.recordCountsJson || {}) as Record<string, number>,
    }));
  } catch (err) {
    throw sanitizeDbError('list_backups', err);
  }
}

export async function verifyPostgresBackup(backupId: string): Promise<{
  ok: boolean;
  metadata?: BackupMetadata;
  error?: string;
  integrity?: ReturnType<typeof verifyStoreIntegrity>;
}> {
  if (!/^[a-zA-Z0-9_-]+$/.test(backupId)) {
    return { ok: false, error: 'Invalid backup identifier.' };
  }
  try {
    const rows = await db
      .select()
      .from(schema.backupRecords)
      .where(eq(schema.backupRecords.id, backupId));
    const row = rows[0];
    if (!row) return { ok: false, error: 'Backup record not found.' };

    const metadata: BackupMetadata = {
      id: row.id,
      fileName: row.fileName,
      createdAt: row.createdAt,
      reason: row.reason as BackupMetadata['reason'],
      schemaVersion: row.schemaVersion,
      sizeBytes: row.sizeBytes,
      sha256: row.sha256,
      recordCounts: (row.recordCountsJson || {}) as Record<string, number>,
    };

    if (!row.payloadJson) {
      return { ok: false, metadata, error: 'Backup payload is empty.' };
    }

    const serialized = canonicalJsonStringify(row.payloadJson);
    const actualSha = computeSha256(serialized);
    if (actualSha !== row.sha256) {
      return { ok: false, metadata, error: 'Backup SHA-256 checksum verification failed.' };
    }

    const integrity = verifyStoreIntegrity(row.payloadJson as AppStoreData);
    return {
      ok: integrity.ok,
      metadata,
      integrity,
      error: integrity.ok ? undefined : integrity.errors.join(' '),
    };
  } catch (err) {
    throw sanitizeDbError('verify_backup', err);
  }
}

export async function restorePostgresBackup(
  backupId: string,
  currentStore: AppStoreData | null
): Promise<{ restored: AppStoreData; metadata: BackupMetadata; preRestoreBackup?: BackupMetadata }> {
  const check = await verifyPostgresBackup(backupId);
  if (!check.ok || !check.metadata) {
    throw new Error(check.error || 'Backup failed verification and cannot be restored.');
  }

  let preRestoreBackup: BackupMetadata | undefined;
  if (currentStore) {
    preRestoreBackup = await createPostgresBackupSnapshot(currentStore, 'pre_restore');
  }

  const rows = await db
    .select({ payloadJson: schema.backupRecords.payloadJson })
    .from(schema.backupRecords)
    .where(eq(schema.backupRecords.id, backupId));
  const payload = rows[0]?.payloadJson as AppStoreData | undefined;
  if (!payload) {
    throw new Error('Backup payload missing during restore.');
  }
  await saveAppStoreToPostgres(payload);
  return { restored: payload, metadata: check.metadata, preRestoreBackup };
}

export async function saveAppMeta(key: string, value: unknown): Promise<void> {
  try {
    await db
      .insert(schema.appMeta)
      .values({ key, valueJson: value, updatedAt: new Date().toISOString() })
      .onConflictDoUpdate({
        target: schema.appMeta.key,
        set: { valueJson: value, updatedAt: new Date().toISOString() },
      });
  } catch (err) {
    throw sanitizeDbError('save_app_meta', err);
  }
}

export async function getAppMeta<T = unknown>(key: string): Promise<T | null> {
  try {
    const rows = await db
      .select({ valueJson: schema.appMeta.valueJson })
      .from(schema.appMeta)
      .where(eq(schema.appMeta.key, key));
    return rows[0] ? (rows[0].valueJson as T) : null;
  } catch (err) {
    throw sanitizeDbError('get_app_meta', err);
  }
}

const RUNTIME_SECURITY_SECRETS_META_KEY = 'runtime_security_secrets';

interface PersistedRuntimeSecuritySecrets {
  authSessionSecret: string;
  waAuthEncryptionKey: string;
  createdAt: string;
}

/**
 * Ensures durable 256-bit cryptographic secrets exist in Cloud SQL PostgreSQL (`app_meta`)
 * and hydrates missing `AUTH_SESSION_SECRET` / `WA_AUTH_ENCRYPTION_KEY` environment variables.
 * Uses `onConflictDoNothing` so concurrent Cloud Run cold-starts converge atomically on one key set.
 * Never overwrites explicitly configured environment variables and never logs secret values.
 */
export async function ensurePersistentRuntimeSecrets(): Promise<{
  hydratedSessionSecret: boolean;
  hydratedEncryptionKey: boolean;
}> {
  const hasEnvSession = Boolean((process.env.AUTH_SESSION_SECRET || '').trim());
  const hasEnvEncryption = Boolean((process.env.WA_AUTH_ENCRYPTION_KEY || '').trim());

  if (hasEnvSession && hasEnvEncryption) {
    return { hydratedSessionSecret: false, hydratedEncryptionKey: false };
  }

  try {
    let record = await getAppMeta<Partial<PersistedRuntimeSecuritySecrets>>(RUNTIME_SECURITY_SECRETS_META_KEY);

    const needsCreate =
      !record ||
      typeof record.authSessionSecret !== 'string' ||
      record.authSessionSecret.trim().length < 32 ||
      typeof record.waAuthEncryptionKey !== 'string' ||
      record.waAuthEncryptionKey.trim().length < 32;

    if (needsCreate) {
      const candidate: PersistedRuntimeSecuritySecrets = {
        authSessionSecret:
          typeof record?.authSessionSecret === 'string' && record.authSessionSecret.trim().length >= 32
            ? record.authSessionSecret.trim()
            : crypto.randomBytes(32).toString('hex'),
        waAuthEncryptionKey:
          typeof record?.waAuthEncryptionKey === 'string' && record.waAuthEncryptionKey.trim().length >= 32
            ? record.waAuthEncryptionKey.trim()
            : crypto.randomBytes(32).toString('hex'),
        createdAt: typeof record?.createdAt === 'string' ? record.createdAt : new Date().toISOString(),
      };

      if (!record) {
        await db
          .insert(schema.appMeta)
          .values({
            key: RUNTIME_SECURITY_SECRETS_META_KEY,
            valueJson: candidate,
            updatedAt: new Date().toISOString(),
          })
          .onConflictDoNothing({ target: schema.appMeta.key });
      } else {
        await db
          .insert(schema.appMeta)
          .values({
            key: RUNTIME_SECURITY_SECRETS_META_KEY,
            valueJson: candidate,
            updatedAt: new Date().toISOString(),
          })
          .onConflictDoUpdate({
            target: schema.appMeta.key,
            set: { valueJson: candidate, updatedAt: new Date().toISOString() },
          });
      }

      record = await getAppMeta<Partial<PersistedRuntimeSecuritySecrets>>(RUNTIME_SECURITY_SECRETS_META_KEY);
    }

    let hydratedSessionSecret = false;
    let hydratedEncryptionKey = false;

    if (!hasEnvSession && record?.authSessionSecret) {
      process.env.AUTH_SESSION_SECRET = record.authSessionSecret;
      hydratedSessionSecret = true;
    }
    if (!hasEnvEncryption && record?.waAuthEncryptionKey) {
      process.env.WA_AUTH_ENCRYPTION_KEY = record.waAuthEncryptionKey;
      hydratedEncryptionKey = true;
    }

    return { hydratedSessionSecret, hydratedEncryptionKey };
  } catch (err) {
    throw sanitizeDbError('ensure_runtime_secrets', err);
  }
}
