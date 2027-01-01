import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getStore, saveStore } from './store.ts';
import {
  validateBootstrapSecretFormat,
  validateSessionSecretFormat,
  verifyConstantTimeSecret,
} from './securityConfig.ts';
import type {
  ActorRole,
  AppStoreData,
  AuthBootstrapRecord,
  AuthPermission,
  AuthPublicUser,
  AuthSessionRecord,
  AuthUserRecord,
  AuthenticatedContext,
  HierarchyRole,
  PlatformScope,
  RoleName,
} from '../src/types.ts';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedContext;
    }
  }
}

// Development-only fallback secret; never used when NODE_ENV === 'production'.
const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString('hex');
const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export const ROLE_PERMISSIONS: Record<RoleName, readonly AuthPermission[]> = {
  Owner: [
    'whatsapp:view_status',
    'whatsapp:manage_session',
    'whatsapp:reset_session',
    'whatsapp:sync_history',
    'messages:send',
    'conversations:private_read',
    'conversations:group_read',
    'conversations:update',
    'contacts:read',
    'contacts:write',
    'opportunities:read',
    'opportunities:write',
    'users:read',
    'users:manage',
    'workflows:read',
    'workflows:manage',
    'ai:read',
    'ai:manage',
    'ai:use',
    'settings:view',
    'settings:manage',
    'analytics:view',
    'snippets:read',
    'snippets:manage',
  ],
  Admin: [
    'whatsapp:view_status',
    'whatsapp:manage_session',
    'whatsapp:reset_session',
    'whatsapp:sync_history',
    'messages:send',
    'conversations:private_read',
    'conversations:group_read',
    'conversations:update',
    'contacts:read',
    'contacts:write',
    'opportunities:read',
    'opportunities:write',
    'users:read',
    'users:manage',
    'workflows:read',
    'workflows:manage',
    'ai:read',
    'ai:manage',
    'ai:use',
    'settings:view',
    'settings:manage',
    'analytics:view',
    'snippets:read',
    'snippets:manage',
  ],
  Manager: [
    'whatsapp:view_status',
    'whatsapp:sync_history',
    'messages:send',
    'conversations:private_read',
    'conversations:group_read',
    'conversations:update',
    'contacts:read',
    'contacts:write',
    'opportunities:read',
    'opportunities:write',
    'users:read',
    'workflows:read',
    'workflows:manage',
    'ai:read',
    'ai:use',
    'settings:view',
    'analytics:view',
    'snippets:read',
    'snippets:manage',
  ],
  Agent: [
    'messages:send',
    'conversations:private_read',
    'conversations:group_read',
    'conversations:update',
    'contacts:read',
    'contacts:write',
    'opportunities:read',
    'opportunities:write',
    'ai:use',
    'analytics:view',
    'snippets:read',
  ],
  Viewer: [
    'conversations:private_read',
    'conversations:group_read',
    'contacts:read',
    'opportunities:read',
    'analytics:view',
    'snippets:read',
  ],
};

// Strict Business Admin permissions: manages own workspace team & snippets, uses CRM.
// FORBIDDEN: AI config/prompts/KB, workflows edit, WhatsApp infra/sessions, system settings, other businesses, role elevation.
const BUSINESS_ADMIN_PERMISSIONS: readonly AuthPermission[] = [
  'whatsapp:view_status',
  'messages:send',
  'conversations:private_read',
  'conversations:group_read',
  'conversations:update',
  'contacts:read',
  'contacts:write',
  'opportunities:read',
  'opportunities:write',
  'users:read',
  'users:manage',
  'snippets:read',
  'snippets:manage',
  'settings:view',
  'analytics:view',
];

// Strict Editor permissions: usage-only CRM access.
// FORBIDDEN: user management, settings, AI, workflows, WhatsApp sessions, platform admin, role changes, other businesses.
const EDITOR_PERMISSIONS: readonly AuthPermission[] = [
  'whatsapp:view_status',
  'messages:send',
  'conversations:private_read',
  'conversations:group_read',
  'conversations:update',
  'contacts:read',
  'contacts:write',
  'opportunities:read',
  'opportunities:write',
  'snippets:read',
  'analytics:view',
];

export function resolveHierarchyRole(
  role: RoleName,
  platformScope: PlatformScope,
  actorRole: ActorRole
): HierarchyRole {
  if (platformScope === 'platform' && actorRole === 'owner') return 'root_owner';
  if (platformScope === 'platform' && actorRole === 'owner_admin') return 'owner_admin';
  if (actorRole === 'business_admin') return 'business_admin';
  if (actorRole === 'editor') return 'editor';
  if (platformScope === 'tenant' && actorRole === 'business_user') {
    return role === 'Admin' || role === 'Owner' ? 'business_admin' : 'editor';
  }
  if (actorRole === 'owner') return 'root_owner';
  if (actorRole === 'owner_admin') return 'owner_admin';
  return 'editor';
}

export const HIERARCHY_RANK: Record<HierarchyRole, number> = {
  root_owner: 4,
  owner_admin: 3,
  business_admin: 2,
  editor: 1,
};

export function getHierarchyRank(role: HierarchyRole): number {
  return HIERARCHY_RANK[role] ?? 1;
}

export function getTeamUserEffectiveRank(
  role: RoleName,
  linkedAuth?: Pick<AuthUserRecord, 'role' | 'platformScope' | 'actorRole'> | null,
  isRootOwner = false
): number {
  if (isRootOwner) return HIERARCHY_RANK.root_owner;
  if (linkedAuth) {
    return getHierarchyRank(
      resolveHierarchyRole(linkedAuth.role, linkedAuth.platformScope, linkedAuth.actorRole)
    );
  }
  if (role === 'Owner') return HIERARCHY_RANK.owner_admin;
  if (role === 'Admin') return HIERARCHY_RANK.business_admin;
  return HIERARCHY_RANK.editor;
}

export function getAccountAdminEffectiveRank(
  scopeType: 'owner' | 'business',
  linkedAuth?: Pick<AuthUserRecord, 'role' | 'platformScope' | 'actorRole'> | null,
  isRootOwner = false
): number {
  if (isRootOwner) return HIERARCHY_RANK.root_owner;
  if (linkedAuth) {
    return getHierarchyRank(
      resolveHierarchyRole(linkedAuth.role, linkedAuth.platformScope, linkedAuth.actorRole)
    );
  }
  if (scopeType === 'owner') return HIERARCHY_RANK.owner_admin;
  return HIERARCHY_RANK.editor;
}

export function getPermissionsForUser(
  role: RoleName,
  platformScope: PlatformScope,
  actorRole: ActorRole
): AuthPermission[] {
  // Explicit Phase 2 restricted roles always receive their exact least-privilege set
  if (actorRole === 'business_admin') {
    return [...BUSINESS_ADMIN_PERMISSIONS];
  }
  if (actorRole === 'editor') {
    return [...EDITOR_PERMISSIONS];
  }
  if (platformScope === 'tenant' && actorRole === 'business_user' && (role === 'Admin' || role === 'Owner')) {
    return [...BUSINESS_ADMIN_PERMISSIONS];
  }

  const base = [...(ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.Viewer)];
  if (
    platformScope === 'platform' &&
    (actorRole === 'owner' || actorRole === 'owner_admin') &&
    (role === 'Owner' || role === 'Admin' || actorRole === 'owner_admin')
  ) {
    for (const perm of ROLE_PERMISSIONS.Owner) {
      base.push(perm);
    }
    base.push('platform:hierarchy');
    base.push('platform:backups');
  }
  return Array.from(new Set(base));
}

export function hasPermission(auth: AuthenticatedContext | undefined, permission: AuthPermission): boolean {
  if (!auth) return false;
  return auth.permissions.includes(permission);
}

export function isBusinessAdminAuth(auth: AuthenticatedContext | undefined): boolean {
  if (!auth) return false;
  return auth.hierarchyRole === 'business_admin';
}

export function getOwnerCompanyTenantId(
  store: Pick<AppStoreData, 'authUsers' | 'authBootstrap' | 'tenants'>
): string | undefined {
  const authUsers = store.authUsers || [];
  const rootId = store.authBootstrap?.rootOwnerUserId;
  const rootUser =
    (rootId ? authUsers.find((u) => u.id === rootId) : undefined) ||
    authUsers.find((u) => u.platformScope === 'platform' && u.actorRole === 'owner');
  if (rootUser?.tenantId) return rootUser.tenantId;
  return store.tenants?.[0]?.id;
}

export function hasActiveAdminRoleInTenant(
  store: Pick<AppStoreData, 'accountAdmins' | 'users'>,
  email: string,
  targetTenantId: string
): boolean {
  const emailNorm = email.trim().toLowerCase();
  if (!emailNorm || !targetTenantId) return false;
  const assignedInAdmins = (store.accountAdmins || []).some(
    (a) =>
      a.scopeType === 'business' &&
      a.scopeId === targetTenantId &&
      a.status === 'active' &&
      a.email.toLowerCase() === emailNorm &&
      (a.title.toLowerCase().includes('admin') || a.title.toLowerCase().includes('owner'))
  );
  const assignedInUsers = (store.users || []).some(
    (u) =>
      u.tenantId === targetTenantId &&
      u.status !== 'disabled' &&
      u.email.toLowerCase() === emailNorm &&
      (u.role === 'Admin' || u.role === 'Owner')
  );
  return assignedInAdmins || assignedInUsers;
}

export function canManageBusinessWorkspace(
  auth: AuthenticatedContext | undefined,
  store: Pick<AppStoreData, 'authUsers' | 'authBootstrap' | 'tenants' | 'accountAdmins' | 'users'>,
  targetTenantId?: string
): boolean {
  if (!auth) return false;
  const effectiveTenantId = targetTenantId || auth.tenantId;
  const emailNorm = auth.email.toLowerCase();

  if (auth.hierarchyRole === 'business_admin') {
    const bizAdminRow = (store.accountAdmins || []).find(
      (a) => a.scopeType === 'business' && a.scopeId === effectiveTenantId && a.email.toLowerCase() === emailNorm
    );
    if (bizAdminRow && bizAdminRow.status !== 'active') return false;
    return auth.allowedTenantIds.includes(effectiveTenantId);
  }

  if (auth.hierarchyRole === 'root_owner' || auth.hierarchyRole === 'owner_admin') {
    const ownerCompanyId = getOwnerCompanyTenantId(store);
    if (ownerCompanyId && effectiveTenantId === ownerCompanyId) {
      return true;
    }
    return hasActiveAdminRoleInTenant(store, emailNorm, effectiveTenantId);
  }

  return false;
}

export function validatePasswordStrength(password: string): string | null {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'Password must not exceed 128 characters.';
  }
  return null;
}

export function hashPassword(password: string): { passwordHash: string; passwordSalt: string } {
  const passwordSalt = crypto.randomBytes(16).toString('hex');
  const passwordHash = crypto.scryptSync(password, passwordSalt, 64).toString('hex');
  return { passwordHash, passwordSalt };
}

export function verifyPassword(password: string, passwordHash: string, passwordSalt: string): boolean {
  if (!password || !passwordHash || !passwordSalt) return false;
  const cleanHash = passwordHash.trim();
  const cleanSalt = passwordSalt.trim();
  if (!cleanHash || !cleanSalt) return false;
  if (cleanHash.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(cleanHash)) return false;
  try {
    const derived = crypto.scryptSync(password, cleanSalt, 64);
    const expected = Buffer.from(cleanHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function toPublicAuthUser(user: AuthUserRecord, allowedTenantIds: string[]): AuthPublicUser {
  const hierarchyRole = resolveHierarchyRole(user.role, user.platformScope, user.actorRole);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    actorRole: user.actorRole,
    hierarchyRole,
    tenantId: user.tenantId,
    allowedTenantIds,
    platformScope: user.platformScope,
    avatarUrl: user.avatarUrl,
    phone: user.phone,
    phoneVerified: Boolean(user.phoneVerified),
    passwordSet: user.passwordSet !== undefined ? user.passwordSet : Boolean(user.passwordHash && user.passwordSalt),
    activatedAt: user.activatedAt,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    permissions: getPermissionsForUser(user.role, user.platformScope, user.actorRole),
    status: user.status,
  };
}

// Single-process in-memory progressive authentication rate limiter.
// In multi-instance deployments, back this interface with Redis or shared storage.
export interface AuthRateLimitOptions {
  maxFreeAttempts?: number;
  baseCooldownMs?: number;
  maxCooldownMs?: number;
  windowResetMs?: number;
}

interface RateBucket {
  failures: number;
  blockedUntil: number;
  lastFailureAt: number;
}

export function createAuthRateLimiter(options: AuthRateLimitOptions = {}) {
  const maxFreeAttempts = options.maxFreeAttempts ?? 4;
  const baseCooldownMs = options.baseCooldownMs ?? 5_000;
  const maxCooldownMs = options.maxCooldownMs ?? 15 * 60_000;
  const windowResetMs = options.windowResetMs ?? 30 * 60_000;
  const buckets = new Map<string, RateBucket>();

  function pruneExpired(now: number) {
    if (buckets.size < 2000) return;
    for (const [key, b] of buckets.entries()) {
      if (now - b.lastFailureAt > windowResetMs && b.blockedUntil <= now) {
        buckets.delete(key);
      }
    }
  }

  function checkKeys(keys: string[], now = Date.now()): {
    allowed: boolean;
    retryAfterMs: number;
    blockedKey?: string;
  } {
    let maxRetryMs = 0;
    let blockedKey: string | undefined;
    for (const key of keys) {
      const b = buckets.get(key);
      if (!b) continue;
      if (b.blockedUntil > now) {
        const remaining = b.blockedUntil - now;
        if (remaining > maxRetryMs) {
          maxRetryMs = remaining;
          blockedKey = key;
        }
      } else if (now - b.lastFailureAt > windowResetMs) {
        buckets.delete(key);
      }
    }
    if (maxRetryMs > 0) {
      return { allowed: false, retryAfterMs: maxRetryMs, blockedKey };
    }
    return { allowed: true, retryAfterMs: 0 };
  }

  function recordFailure(keys: string[], now = Date.now()): {
    failures: number;
    retryAfterMs: number;
  } {
    pruneExpired(now);
    let highestFailures = 0;
    let highestCooldown = 0;

    for (const key of keys) {
      const existing = buckets.get(key);
      const expiredWindow = existing ? now - existing.lastFailureAt > windowResetMs : true;
      const failures = expiredWindow ? 1 : existing!.failures + 1;
      let blockedUntil = 0;
      let cooldown = 0;

      if (failures > maxFreeAttempts) {
        const exp = Math.min(failures - maxFreeAttempts - 1, 10);
        cooldown = Math.min(maxCooldownMs, baseCooldownMs * Math.pow(2, exp));
        blockedUntil = now + cooldown;
      }

      buckets.set(key, {
        failures,
        blockedUntil,
        lastFailureAt: now,
      });

      if (failures > highestFailures) highestFailures = failures;
      if (cooldown > highestCooldown) highestCooldown = cooldown;
    }

    return { failures: highestFailures, retryAfterMs: highestCooldown };
  }

  function recordSuccess(keys: string[]) {
    for (const key of keys) {
      buckets.delete(key);
    }
  }

  return {
    checkKeys,
    recordFailure,
    recordSuccess,
    clearAll: () => buckets.clear(),
  };
}

export type AuthRateLimiter = ReturnType<typeof createAuthRateLimiter>;

export interface AuthServiceDeps {
  getStore?: () => AppStoreData;
  saveStore?: () => void;
  sessionSecret?: string;
  bootstrapSecret?: string;
  nodeEnv?: string;
  sessionTtlMs?: number;
}

export function createAuthService(deps: AuthServiceDeps = {}) {
  const storeGetter = deps.getStore || getStore;
  const storeSaver = deps.saveStore || saveStore;
  const sessionTtlMs = deps.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  let setupClaimInFlight = false;

  function isProductionMode(): boolean {
    return (deps.nodeEnv ?? process.env.NODE_ENV) === 'production';
  }

  function getSecret(): string {
    const rawSecret = deps.sessionSecret !== undefined ? deps.sessionSecret : process.env.AUTH_SESSION_SECRET;
    const trimmed = (rawSecret || '').trim();
    if (trimmed) {
      if (isProductionMode()) {
        const check = validateSessionSecretFormat(trimmed);
        if (!check.valid) {
          throw new Error(check.reason || 'AUTH_SESSION_SECRET is invalid for production.');
        }
      }
      return trimmed;
    }
    if (isProductionMode()) {
      throw new Error('AUTH_SESSION_SECRET is required in production. Ephemeral secrets are disabled.');
    }
    return EPHEMERAL_DEV_SECRET;
  }

  function getBootstrapSecret(): string {
    const raw = deps.bootstrapSecret !== undefined ? deps.bootstrapSecret : process.env.ROOT_OWNER_SETUP_SECRET;
    return (raw || '').trim();
  }

  function isBootstrapConfigured(): boolean {
    return validateBootstrapSecretFormat(getBootstrapSecret()).valid;
  }

  function signSessionId(sessionId: string): string {
    const sig = crypto.createHmac('sha256', getSecret()).update(sessionId, 'utf8').digest('hex');
    return `${sessionId}.${sig}`;
  }

  function verifySignedToken(token: string): string | null {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [sessionId, sigHex] = parts;
    if (!sessionId || !sigHex || !/^[0-9a-f]{64}$/i.test(sigHex)) return null;
    let secret: string;
    try {
      secret = getSecret();
    } catch {
      return null;
    }
    const expectedHex = crypto.createHmac('sha256', secret).update(sessionId, 'utf8').digest('hex');
    const a = Buffer.from(sigHex, 'hex');
    const b = Buffer.from(expectedHex, 'hex');
    if (a.length !== b.length) return null;
    if (!crypto.timingSafeEqual(a, b)) return null;
    return sessionId;
  }

  function ensureCollections(store: AppStoreData): {
    authUsers: AuthUserRecord[];
    authSessions: AuthSessionRecord[];
    authBootstrap: AuthBootstrapRecord;
  } {
    if (!Array.isArray(store.authUsers)) store.authUsers = [];
    if (!Array.isArray(store.authSessions)) store.authSessions = [];
    if (!store.authBootstrap || typeof store.authBootstrap !== 'object') {
      const existingRoot = store.authUsers.find(
        (u) => u.platformScope === 'platform' && u.actorRole === 'owner'
      );
      store.authBootstrap = existingRoot
        ? { locked: true, claimedAt: existingRoot.createdAt, rootOwnerUserId: existingRoot.id }
        : { locked: false };
    }

    // Heal any mis-scoped or promoted Owner Admin accounts so they receive exact platform Owner Admin permissions.
    const ownerAdminEmails = new Set(
      (store.accountAdmins || [])
        .filter((a) => a.scopeType === 'owner' && a.status === 'active')
        .map((a) => a.email.trim().toLowerCase())
    );
    const rootId = store.authBootstrap?.rootOwnerUserId;
    let normalizedOwnerAdmin = false;

    for (const u of store.authUsers) {
      const isRootOwner =
        (rootId && u.id === rootId) ||
        (u.platformScope === 'platform' && u.actorRole === 'owner');
      if (isRootOwner) continue;

      const emailLower = (u.email || '').trim().toLowerCase();
      const shouldBeOwnerAdmin =
        (u.platformScope === 'platform' && u.actorRole === 'owner_admin') ||
        (u.role === 'Owner' && u.actorRole !== 'owner') ||
        ownerAdminEmails.has(emailLower);

      if (!shouldBeOwnerAdmin) continue;

      // Keep platform Owner Admin role/scope, but restrict allowedTenantIds to the owner company
      // plus any client workspaces where this account explicitly holds an active Admin/Owner role.
      const prevRole = u.role;
      const prevActorRole = u.actorRole;
      const prevScope = u.platformScope;
      u.role = 'Owner';
      u.actorRole = 'owner_admin';
      u.platformScope = 'platform';
      const nextAllowed = resolveAllowedTenants(store, u);
      const prevAllowed = Array.isArray(u.allowedTenantIds) ? u.allowedTenantIds : [];
      const allowedChanged =
        prevAllowed.length !== nextAllowed.length ||
        nextAllowed.some((tid) => !prevAllowed.includes(tid));

      if (
        prevRole !== 'Owner' ||
        prevActorRole !== 'owner_admin' ||
        prevScope !== 'platform' ||
        allowedChanged
      ) {
        u.allowedTenantIds = nextAllowed;
        u.updatedAt = new Date().toISOString();
        normalizedOwnerAdmin = true;
      }
    }

    if (normalizedOwnerAdmin) {
      storeSaver();
    }

    return {
      authUsers: store.authUsers,
      authSessions: store.authSessions,
      authBootstrap: store.authBootstrap,
    };
  }

  function resolveAllowedTenants(store: AppStoreData, user: AuthUserRecord): string[] {
    if (user.platformScope === 'platform' && user.actorRole === 'owner') {
      return store.tenants.map((t) => t.id);
    }
    if (user.platformScope === 'platform' && user.actorRole === 'owner_admin') {
      const ownerCompanyId = getOwnerCompanyTenantId(store);
      const allowed = new Set<string>();
      for (const t of store.tenants) {
        if (ownerCompanyId && t.id === ownerCompanyId) {
          allowed.add(t.id);
        } else if (hasActiveAdminRoleInTenant(store, user.email, t.id)) {
          allowed.add(t.id);
        }
      }
      if (allowed.size === 0 && ownerCompanyId && store.tenants.some((t) => t.id === ownerCompanyId)) {
        allowed.add(ownerCompanyId);
      } else if (allowed.size === 0 && store.tenants.some((t) => t.id === user.tenantId)) {
        allowed.add(user.tenantId);
      }
      return Array.from(allowed);
    }
    const existingIds = new Set(store.tenants.map((t) => t.id));
    const explicitlyAllowed = user.allowedTenantIds.filter((id) => existingIds.has(id));
    if (explicitlyAllowed.length === 0 && existingIds.has(user.tenantId)) {
      return [user.tenantId];
    }
    return Array.from(new Set(explicitlyAllowed));
  }

  function pruneOldSessions(store: AppStoreData) {
    const { authSessions } = ensureCollections(store);
    const now = Date.now();
    const cutoff = now - 7 * 24 * 60 * 60 * 1000;
    // Never prune a revoked session before its natural expiry so revocation remains explicit in storage.
    store.authSessions = authSessions.filter((s) => {
      const exp = Date.parse(s.expiresAt) || 0;
      if (exp > now) return true;
      const rev = s.revokedAt ? Date.parse(s.revokedAt) || 0 : 0;
      return exp > cutoff && (!rev || rev > cutoff);
    });
  }

  function createSessionForUser(
    user: AuthUserRecord,
    requestedTenantId?: string,
    options?: { ttlMs?: number }
  ): { token: string; session: AuthSessionRecord; auth: AuthenticatedContext } {
    if (user.status === 'pending_activation') {
      throw new Error('Account activation is required before signing in.');
    }
    if (user.status !== 'active') {
      throw new Error('User account is disabled.');
    }
    const store = storeGetter();
    ensureCollections(store);
    const allowedTenants = resolveAllowedTenants(store, user);
    if (allowedTenants.length === 0) {
      throw new Error('This account has no active authorized company workspaces.');
    }

    let activeTenantId = allowedTenants[0];
    if (requestedTenantId) {
      if (!allowedTenants.includes(requestedTenantId)) {
        throw new Error('You are not authorized to access the requested company workspace.');
      }
      activeTenantId = requestedTenantId;
    } else if (allowedTenants.includes(user.tenantId)) {
      activeTenantId = user.tenantId;
    }

    // 192-bit CSPRNG session identifier signed with HMAC-SHA256
    const sessionId = `sess_${crypto.randomBytes(24).toString('hex')}`;
    const token = signSessionId(sessionId);
    const now = new Date();
    const effectiveTtlMs = options?.ttlMs && options.ttlMs > 0 ? options.ttlMs : sessionTtlMs;
    const session: AuthSessionRecord = {
      id: sessionId,
      userId: user.id,
      tokenHash: sha256Hex(token),
      activeTenantId,
      role: user.role,
      actorRole: user.actorRole,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + effectiveTtlMs).toISOString(),
      lastUsedAt: now.toISOString(),
    };

    pruneOldSessions(store);
    const { authSessions: currentSessions } = ensureCollections(store);
    currentSessions.unshift(session);
    storeSaver();

    const auth: AuthenticatedContext = {
      ...toPublicAuthUser(user, allowedTenants),
      tenantId: activeTenantId,
      sessionId: session.id,
    };
    return { token, session, auth };
  }

  function extractTokenFromCookies(cookieHeader?: string): string | null {
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const name = part.slice(0, idx).trim();
      if (name === 'ar_session') {
        try {
          return decodeURIComponent(part.slice(idx + 1).trim()) || null;
        } catch {
          return part.slice(idx + 1).trim() || null;
        }
      }
    }
    return null;
  }

  function verifyRequestToken(
    authHeader?: string,
    cookieHeader?: string
  ): {
    ok: true;
    auth: AuthenticatedContext;
    session: AuthSessionRecord;
    user: AuthUserRecord;
    authSource: 'bearer' | 'cookie';
  } | {
    ok: false;
    status: 401 | 403;
    error: string;
  } {
    let token = '';
    let authSource: 'bearer' | 'cookie' = 'bearer';
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice('Bearer '.length).trim();
    } else {
      const cookieToken = extractTokenFromCookies(cookieHeader);
      if (cookieToken) {
        token = cookieToken;
        authSource = 'cookie';
      }
    }
    if (!token) {
      return { ok: false, status: 401, error: 'Authentication required. Provide a valid Bearer session token.' };
    }

    const sessionId = verifySignedToken(token);
    if (!sessionId) {
      return { ok: false, status: 401, error: 'Invalid or tampered session token.' };
    }

    const store = storeGetter();
    const { authUsers, authSessions } = ensureCollections(store);
    const session = authSessions.find((s) => s.id === sessionId);
    if (!session) {
      return { ok: false, status: 401, error: 'Session does not exist or has expired.' };
    }

    const presentedHash = Buffer.from(sha256Hex(token), 'hex');
    const storedHash = Buffer.from(session.tokenHash, 'hex');
    if (presentedHash.length !== storedHash.length || !crypto.timingSafeEqual(presentedHash, storedHash)) {
      return { ok: false, status: 401, error: 'Invalid session credentials.' };
    }

    if (session.revokedAt) {
      return { ok: false, status: 401, error: 'Session has been revoked. Please sign in again.' };
    }

    if ((Date.parse(session.expiresAt) || 0) <= Date.now()) {
      return { ok: false, status: 401, error: 'Session has expired. Please sign in again.' };
    }

    const user = authUsers.find((u) => u.id === session.userId);
    if (!user || user.status !== 'active') {
      if (user && user.status !== 'active') {
        revokeUserSessions(user.id);
      }
      return { ok: false, status: 401, error: 'User account is disabled or no longer exists.' };
    }

    const allowedTenants = resolveAllowedTenants(store, user);
    if (!allowedTenants.includes(session.activeTenantId)) {
      return {
        ok: false,
        status: 403,
        error: 'Session tenant access is no longer authorized for this account.',
      };
    }

    session.lastUsedAt = new Date().toISOString();
    const auth: AuthenticatedContext = {
      ...toPublicAuthUser(user, allowedTenants),
      tenantId: session.activeTenantId,
      sessionId: session.id,
    };
    return { ok: true, auth, session, user, authSource };
  }

  function requireAuth(req: Request, res: Response, next: NextFunction): void {
    const result = verifyRequestToken(req.headers.authorization, req.headers.cookie);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    const method = req.method.toUpperCase();
    if (
      result.authSource === 'cookie' &&
      method !== 'GET' &&
      method !== 'HEAD' &&
      method !== 'OPTIONS' &&
      req.headers['x-requested-with'] !== 'Marka-SPA' &&
      req.headers['x-requested-with'] !== 'AutoRebh-SPA'
    ) {
      res.status(403).json({ error: 'Forbidden: missing anti-CSRF request header for cookie session.' });
      return;
    }
    req.auth = result.auth;
    next();
  }

  function requirePermission(...required: AuthPermission[]) {
    return (req: Request, res: Response, next: NextFunction): void => {
      if (!req.auth) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const allowed = required.some((perm) => req.auth!.permissions.includes(perm));
      if (!allowed) {
        res.status(403).json({
          error: `Forbidden: insufficient role permissions (${required.join(' or ')} required).`,
        });
        return;
      }
      next();
    };
  }

  function revokeSession(sessionId: string): boolean {
    const store = storeGetter();
    const { authSessions } = ensureCollections(store);
    const session = authSessions.find((s) => s.id === sessionId);
    if (!session) return false;
    session.revokedAt = new Date().toISOString();
    storeSaver();
    return true;
  }

  function revokeUserSessions(userId: string, options?: { exceptSessionId?: string }): number {
    const store = storeGetter();
    const { authSessions } = ensureCollections(store);
    const now = new Date().toISOString();
    let count = 0;
    for (const s of authSessions) {
      if (s.userId === userId && !s.revokedAt && s.id !== options?.exceptSessionId) {
        s.revokedAt = now;
        count += 1;
      }
    }
    if (count > 0) storeSaver();
    return count;
  }

  function registerAuthUser(input: {
    email: string;
    name: string;
    password: string;
    role: RoleName;
    actorRole: ActorRole;
    tenantId: string;
    allowedTenantIds?: string[];
    platformScope: PlatformScope;
    teamUserId?: string;
  }): AuthUserRecord {
    const pwErr = validatePasswordStrength(input.password);
    if (pwErr) throw new Error(pwErr);

    const store = storeGetter();
    const { authUsers, authBootstrap } = ensureCollections(store);

    if (input.platformScope === 'platform' && input.actorRole === 'owner') {
      const hasRootOwner =
        authBootstrap.locked ||
        authUsers.some((u) => u.platformScope === 'platform' && u.actorRole === 'owner');
      if (hasRootOwner) {
        throw new Error('Root Owner account already exists and cannot be recreated or replaced.');
      }
    }

    // Enforce at most ONE active primary Business Admin per Business workspace
    if (input.platformScope === 'tenant' && input.actorRole === 'business_admin') {
      const existingBusinessAdmin = authUsers.find(
        (u) =>
          u.platformScope === 'tenant' &&
          u.actorRole === 'business_admin' &&
          u.tenantId === input.tenantId &&
          u.status === 'active'
      );
      if (existingBusinessAdmin) {
        throw new Error('This business already has an active primary Business Admin. Only one primary Business Admin is allowed per business.');
      }
    }

    const emailNorm = input.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm)) {
      throw new Error('Valid email address is required.');
    }
    if (authUsers.some((u) => u.email.toLowerCase() === emailNorm)) {
      throw new Error('An account with this email already exists.');
    }

    const { passwordHash, passwordSalt } = hashPassword(input.password);
    const now = new Date().toISOString();
    const user: AuthUserRecord = {
      id: `auth_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      email: emailNorm,
      name: input.name.trim(),
      passwordHash,
      passwordSalt,
      role: input.role,
      actorRole: input.actorRole,
      tenantId: input.tenantId,
      allowedTenantIds:
        input.allowedTenantIds && input.allowedTenantIds.length > 0
          ? Array.from(new Set(input.allowedTenantIds))
          : [input.tenantId],
      platformScope: input.platformScope,
      teamUserId: input.teamUserId,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    authUsers.push(user);
    storeSaver();
    return user;
  }

  function needsInitialSetup(): boolean {
    const store = storeGetter();
    const { authUsers, authBootstrap } = ensureCollections(store);
    if (authBootstrap.locked) return false;
    return !authUsers.some((u) => u.platformScope === 'platform' && u.actorRole === 'owner') && authUsers.length === 0;
  }

  function claimInitialRootOwner(input: {
    name: string;
    email: string;
    password: string;
    setupSecret: string;
    defaultTenantId: string;
    allTenantIds: string[];
  }): { user: AuthUserRecord; token: string; auth: AuthenticatedContext } {
    if (setupClaimInFlight) {
      throw Object.assign(new Error('Root Owner bootstrap is already in progress.'), { statusCode: 409 });
    }
    setupClaimInFlight = true;
    try {
      const store = storeGetter();
      const { authUsers, authBootstrap } = ensureCollections(store);
      const hasExistingOwner = authUsers.some(
        (u) => u.platformScope === 'platform' && u.actorRole === 'owner'
      );
      if (authBootstrap.locked || hasExistingOwner || authUsers.length > 0) {
        throw Object.assign(
          new Error('Workspace authentication is already initialized. Bootstrap setup is permanently locked.'),
          { statusCode: 409 }
        );
      }

      const expectedSecret = getBootstrapSecret();
      const secretCheck = validateBootstrapSecretFormat(expectedSecret);
      if (!secretCheck.valid) {
        throw Object.assign(
          new Error('Root Owner bootstrap setup is disabled until ROOT_OWNER_SETUP_SECRET is configured on the server.'),
          { statusCode: 403 }
        );
      }

      if (!verifyConstantTimeSecret((input.setupSecret || '').trim(), expectedSecret)) {
        throw Object.assign(new Error('Invalid bootstrap setup credentials.'), { statusCode: 401 });
      }

      const user = registerAuthUser({
        email: input.email,
        name: input.name,
        password: input.password,
        role: 'Owner',
        actorRole: 'owner',
        tenantId: input.defaultTenantId,
        allowedTenantIds: input.allTenantIds,
        platformScope: 'platform',
      });

      const claimedAt = new Date().toISOString();
      store.authBootstrap = {
        locked: true,
        claimedAt,
        rootOwnerUserId: user.id,
      };
      const { token, auth } = createSessionForUser(user, input.defaultTenantId);
      storeSaver();
      return { user, token, auth };
    } finally {
      setupClaimInFlight = false;
    }
  }

  function authenticateCredentials(email: string, password: string): AuthUserRecord | null {
    const store = storeGetter();
    const { authUsers } = ensureCollections(store);
    const emailNorm = email.trim().toLowerCase();
    const matches = authUsers.filter((u) => u.email.trim().toLowerCase() === emailNorm);
    const user =
      matches.find((u) => u.status === 'active' && u.platformScope === 'platform' && u.actorRole === 'owner') ||
      matches.find((u) => u.status === 'active') ||
      matches[0];
    if (!user || user.status !== 'active') return null;
    if (user.passwordSet === false || !user.passwordHash || !user.passwordSalt) return null;
    if (!verifyPassword(password, user.passwordHash, user.passwordSalt)) return null;
    return user;
  }

  function canAccessTenant(auth: AuthenticatedContext, targetTenantId: string): boolean {
    return auth.allowedTenantIds.includes(targetTenantId);
  }

  function isRootOwnerUserId(userId: string): boolean {
    const store = storeGetter();
    const { authUsers, authBootstrap } = ensureCollections(store);
    if (authBootstrap.rootOwnerUserId && authBootstrap.rootOwnerUserId === userId) return true;
    const u = authUsers.find((acc) => acc.id === userId);
    return Boolean(u && u.platformScope === 'platform' && u.actorRole === 'owner');
  }

  return {
    ensureCollections,
    resolveAllowedTenants,
    createSessionForUser,
    verifyRequestToken,
    requireAuth,
    requirePermission,
    revokeSession,
    revokeUserSessions,
    registerAuthUser,
    claimInitialRootOwner,
    authenticateCredentials,
    needsInitialSetup,
    isBootstrapConfigured,
    isRootOwnerUserId,
    canAccessTenant,
    getSessionTtlMs: () => sessionTtlMs,
    isPersistentSecretConfigured: () =>
      validateSessionSecretFormat(
        deps.sessionSecret !== undefined ? deps.sessionSecret : process.env.AUTH_SESSION_SECRET
      ).valid,
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
