import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  authIdentities,
  authSessions,
  authUsers,
  passwordRecoveryCodes,
  phoneVerificationCodes,
  teamUsers,
  userInvitations,
} from '../src/db/schema.ts';
import { isUsingPostgres, flushStore } from './store.ts';
import {
  loadAuthUserByEmailFromPostgres,
  loadAuthUserByGoogleUidFromPostgres,
  loadAuthUserByIdFromPostgres,
  loadAuthUserByVerifiedPhoneFromPostgres,
  markAuthUserHashFromPostgres,
} from './postgresStore.ts';
import {
  getHierarchyRank,
  getOwnerCompanyTenantId,
  getTeamUserEffectiveRank,
  hashPassword,
  sha256Hex,
  toPublicAuthUser,
  validatePasswordStrength,
  verifyPassword,
  type AuthRateLimiter,
  type AuthService,
} from './auth.ts';
import {
  buildInvitationEmail,
  buildRecoveryEmail,
  getEmailProviderStatus,
  getSmsProviderStatus,
  sendAuthEmail,
  sendAuthSms,
  verifyEmailTransport,
  type DeliveryResult,
  type EmailMessage,
  type SmsMessage,
} from './authDelivery.ts';
import {
  isGoogleAuthConfigured,
  verifyGoogleFirebaseIdToken,
  type VerifiedGoogleIdentity,
} from './googleIdentity.ts';
import type {
  AppStoreData,
  AuthIdentityRecord,
  AuthProviderType,
  AuthUserRecord,
  PasswordRecoveryCodeRecord,
  PhoneVerificationCodeRecord,
  RoleName,
  TeamUser,
  UserInvitationPublic,
  UserInvitationRecord,
} from '../src/types.ts';
import { getPlanActionLimit } from '../src/lib/aiCatalog.ts';
import { canConsumeResource } from './subscriptions/entitlementService.ts';

export const STANDARD_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const REMEMBER_ME_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const DEFAULT_INVITATION_TTL_HOURS = 48;
const DEFAULT_RECOVERY_CODE_TTL_SECONDS = 300; // 5 minutes
const DEFAULT_RESET_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const MAX_OTP_ATTEMPTS = 5;

function getInvitationTtlHours(): number {
  const raw = Number(process.env.INVITATION_TTL_HOURS || '');
  if (Number.isFinite(raw) && raw >= 1 && raw <= 168) return Math.floor(raw);
  return DEFAULT_INVITATION_TTL_HOURS;
}

function getRecoveryCodeTtlSeconds(): number {
  const raw = Number(process.env.RECOVERY_CODE_TTL_SECONDS || '');
  if (Number.isFinite(raw) && raw >= 60 && raw <= 900) return Math.floor(raw);
  return DEFAULT_RECOVERY_CODE_TTL_SECONDS;
}

export function normalizePhone(raw: string): string {
  const trimmed = (raw || '').trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  return hasPlus ? `+${digits}` : digits;
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function generateSecureToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function generateSixDigitOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

function hashOtpCode(code: string): { codeHash: string; codeSalt: string } {
  const codeSalt = crypto.randomBytes(16).toString('hex');
  const codeHash = crypto.scryptSync(code, codeSalt, 32).toString('hex');
  return { codeHash, codeSalt };
}

function verifyOtpCode(code: string, codeHash: string, codeSalt: string): boolean {
  if (!code || !codeHash || !codeSalt) return false;
  if (codeHash.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(codeHash)) return false;
  try {
    const derived = crypto.scryptSync(code.trim(), codeSalt.trim(), 32);
    const expected = Buffer.from(codeHash.trim(), 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function resolveAppOrigin(req: Request): string {
  const configured = (process.env.APP_URL || process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured;
  }
  const proto = req.secure ? 'https' : req.protocol || 'http';
  const host = req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

export function buildActivationUrl(req: Request, rawToken: string): string {
  return `${resolveAppOrigin(req)}/activate?token=${encodeURIComponent(rawToken)}`;
}

export function toPublicInvitation(inv: UserInvitationRecord): UserInvitationPublic {
  const effectiveStatus =
    inv.status === 'pending' && Date.parse(inv.expiresAt) <= Date.now()
      ? 'expired'
      : inv.status;
  return {
    id: inv.id,
    userId: inv.userId,
    tenantId: inv.tenantId,
    email: inv.email,
    status: effectiveStatus,
    expiresAt: inv.expiresAt,
    createdByName: inv.createdByName,
    sentVia: inv.sentVia,
    deliveryStatus: inv.deliveryStatus,
    createdAt: inv.createdAt,
    lastSentAt: inv.lastSentAt,
    acceptedAt: inv.acceptedAt,
    revokedAt: inv.revokedAt,
  };
}

function ensureOnboardingCollections(store: AppStoreData): {
  authUsers: AuthUserRecord[];
  authIdentities: AuthIdentityRecord[];
  userInvitations: UserInvitationRecord[];
  passwordRecoveryCodes: PasswordRecoveryCodeRecord[];
  phoneVerificationCodes: PhoneVerificationCodeRecord[];
} {
  if (!Array.isArray(store.authUsers)) store.authUsers = [];
  if (!Array.isArray(store.authIdentities)) store.authIdentities = [];
  if (!Array.isArray(store.userInvitations)) store.userInvitations = [];
  if (!Array.isArray(store.passwordRecoveryCodes)) store.passwordRecoveryCodes = [];
  if (!Array.isArray(store.phoneVerificationCodes)) store.phoneVerificationCodes = [];
  return {
    authUsers: store.authUsers,
    authIdentities: store.authIdentities,
    userInvitations: store.userInvitations,
    passwordRecoveryCodes: store.passwordRecoveryCodes,
    phoneVerificationCodes: store.phoneVerificationCodes,
  };
}

export function getUserAuthProviders(store: AppStoreData, userId: string): AuthProviderType[] {
  const providers = new Set<AuthProviderType>();
  const user = (store.authUsers || []).find((u) => u.id === userId);
  if (user) {
    const hasPw =
      user.passwordSet !== undefined
        ? user.passwordSet
        : Boolean(user.passwordHash && user.passwordSalt);
    if (hasPw) providers.add('password');
    if (user.firebaseUid) providers.add('google');
  }
  for (const id of store.authIdentities || []) {
    if (id.userId === userId) {
      providers.add(id.provider);
    }
  }
  return Array.from(providers);
}

export function getLatestInvitationForUser(
  store: AppStoreData,
  userId: string
): UserInvitationPublic | undefined {
  const list = (store.userInvitations || [])
    .filter((i) => i.userId === userId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return list[0] ? toPublicInvitation(list[0]) : undefined;
}

function upsertMemoryIdentity(store: AppStoreData, record: AuthIdentityRecord) {
  const cols = ensureOnboardingCollections(store);
  const idx = cols.authIdentities.findIndex(
    (i) => i.userId === record.userId && i.provider === record.provider
  );
  if (idx >= 0) {
    cols.authIdentities[idx] = { ...cols.authIdentities[idx], ...record, id: cols.authIdentities[idx].id };
  } else {
    cols.authIdentities.push(record);
  }
}

export interface AuthOnboardingDeps {
  authService: AuthService;
  rateLimiter: AuthRateLimiter;
  storeGetter: () => AppStoreData;
  storeSaver: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
  getClientIp: (req: Request) => string;
  logSecurityEvent: (event: string, meta: Record<string, unknown>) => void;
  sendRateLimited: (res: Response, retryAfterMs: number) => void;
  setSessionCookie: (req: Request, res: Response, token: string, ttlMs?: number) => void;
  isCustomStore: boolean;
  verifyGoogleIdToken?: (idToken: string) => Promise<VerifiedGoogleIdentity>;
  sendEmail?: (message: EmailMessage) => Promise<DeliveryResult>;
  sendSms?: (message: SmsMessage) => Promise<DeliveryResult>;
  googleConfiguredOverride?: boolean;
}

export function registerAuthOnboardingRoutes(app: Express, deps: AuthOnboardingDeps): void {
  const {
    authService,
    rateLimiter,
    storeGetter,
    storeSaver,
    auditLogger,
    getClientIp,
    logSecurityEvent,
    sendRateLimited,
    setSessionCookie,
    isCustomStore,
  } = deps;
  const verifyGoogle = deps.verifyGoogleIdToken || verifyGoogleFirebaseIdToken;
  const sendEmail = deps.sendEmail || sendAuthEmail;
  const sendSms = deps.sendSms || sendAuthSms;
  const usePostgres = () => !isCustomStore && isUsingPostgres();

  async function refreshUserFromDb(user: AuthUserRecord | null): Promise<void> {
    const store = storeGetter();
    const { authUsers: users } = authService.ensureCollections(store);
    if (!user) return;
    const idx = users.findIndex((u) => u.id === user.id);
    if (idx >= 0) {
      users[idx] = user;
    } else {
      users.push(user);
    }
    markAuthUserHashFromPostgres(user);
  }

  async function findInvitationByToken(tokenHash: string): Promise<UserInvitationRecord | null> {
    if (usePostgres()) {
      const rows = await db
        .select()
        .from(userInvitations)
        .where(eq(userInvitations.tokenHash, tokenHash))
        .limit(1);
      const r = rows[0];
      if (!r) return null;
      return {
        id: r.id,
        userId: r.userId,
        tenantId: r.tenantId,
        email: r.email,
        tokenHash: r.tokenHash,
        status: r.status as UserInvitationRecord['status'],
        expiresAt: r.expiresAt,
        createdByUserId: r.createdByUserId,
        createdByName: r.createdByName,
        sentVia: r.sentVia as UserInvitationRecord['sentVia'],
        deliveryStatus: r.deliveryStatus as UserInvitationRecord['deliveryStatus'],
        createdAt: r.createdAt,
        lastSentAt: r.lastSentAt ?? undefined,
        acceptedAt: r.acceptedAt ?? undefined,
        revokedAt: r.revokedAt ?? undefined,
      };
    }
    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    return cols.userInvitations.find((i) => i.tokenHash === tokenHash) || null;
  }

  function validateInvitationState(inv: UserInvitationRecord | null): { valid: boolean; reason?: string } {
    if (!inv) return { valid: false, reason: 'invalid' };
    if (inv.status === 'accepted') return { valid: false, reason: 'already_used' };
    if (inv.status === 'revoked') return { valid: false, reason: 'revoked' };
    if (inv.status === 'expired' || Date.parse(inv.expiresAt) <= Date.now()) {
      return { valid: false, reason: 'expired' };
    }
    return { valid: true };
  }

  async function issueInvitationForUser(params: {
    req: Request;
    user: AuthUserRecord;
    createdByUserId: string;
    createdByName: string;
    workspaceName: string;
  }): Promise<{ invitation: UserInvitationRecord; rawToken: string; activationUrl: string; delivery: DeliveryResult }> {
    const rawToken = generateSecureToken();
    const tokenHash = sha256Hex(rawToken);
    const nowIso = new Date().toISOString();
    const ttlHours = getInvitationTtlHours();
    const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000).toISOString();
    const activationUrl = buildActivationUrl(params.req, rawToken);

    const emailPayload = buildInvitationEmail({
      name: params.user.name,
      role: params.user.role,
      workspaceName: params.workspaceName,
      invitedBy: params.createdByName,
      activationUrl,
      expiresHours: ttlHours,
    });
    const delivery = await sendEmail({
      to: params.user.email,
      ...emailPayload,
    });

    const invitation: UserInvitationRecord = {
      id: `inv_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      userId: params.user.id,
      tenantId: params.user.tenantId,
      email: params.user.email,
      tokenHash,
      status: 'pending',
      expiresAt,
      createdByUserId: params.createdByUserId,
      createdByName: params.createdByName,
      sentVia: delivery.delivered ? 'email' : 'manual_link',
      deliveryStatus: delivery.status,
      createdAt: nowIso,
      lastSentAt: delivery.delivered ? nowIso : undefined,
    };

    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    // Invalidate prior pending invitations for this user
    for (const prev of cols.userInvitations) {
      if (prev.userId === params.user.id && prev.status === 'pending') {
        prev.status = 'revoked';
        prev.revokedAt = nowIso;
      }
    }
    cols.userInvitations.unshift(invitation);

    if (usePostgres()) {
      await db.transaction(async (tx) => {
        await tx
          .update(userInvitations)
          .set({ status: 'revoked', revokedAt: nowIso })
          .where(and(eq(userInvitations.userId, params.user.id), eq(userInvitations.status, 'pending')));
        await tx.insert(userInvitations).values({
          id: invitation.id,
          userId: invitation.userId,
          tenantId: invitation.tenantId,
          email: invitation.email,
          tokenHash: invitation.tokenHash,
          status: invitation.status,
          expiresAt: invitation.expiresAt,
          createdByUserId: invitation.createdByUserId,
          createdByName: invitation.createdByName,
          sentVia: invitation.sentVia,
          deliveryStatus: invitation.deliveryStatus,
          createdAt: invitation.createdAt,
          lastSentAt: invitation.lastSentAt ?? null,
          acceptedAt: null,
          revokedAt: null,
        });
      });
    }

    storeSaver();
    return { invitation, rawToken, activationUrl, delivery };
  }

  // ==================== PUBLIC PROVIDER STATUS ====================

  app.get('/api/v1/auth/providers/status', (_req, res) => {
    const email = getEmailProviderStatus();
    const sms = getSmsProviderStatus();
    res.json({
      googleSignInEnabled:
        deps.googleConfiguredOverride !== undefined ? deps.googleConfiguredOverride : isGoogleAuthConfigured(),
      emailDeliveryConfigured: email.configured,
      emailProvider: email.provider,
      smsDeliveryConfigured: sms.configured,
      smsProvider: sms.provider,
      invitationTtlHours: getInvitationTtlHours(),
      recoveryTtlSeconds: getRecoveryCodeTtlSeconds(),
    });
  });

  // ==================== ADMIN INVITATION MANAGEMENT ====================

  app.post('/api/v1/users/invite', authService.requireAuth, authService.requirePermission('users:manage'), async (req, res) => {
    const auth = req.auth!;
    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);

    const { name, email, phone, role, title } = (req.body || {}) as {
      name?: string;
      email?: string;
      phone?: string;
      role?: RoleName;
      title?: string;
    };

    const trimmedName = (name || '').trim();
    const emailNorm = (email || '').trim().toLowerCase();
    const phoneNorm = phone ? normalizePhone(phone) : '';

    if (!isValidEmail(emailNorm)) {
      return res.status(400).json({ error: 'A valid email address is required.' });
    }
    const existingAuth = cols.authUsers.find((u) => u.email.toLowerCase() === emailNorm);
    const effectiveName = trimmedName || existingAuth?.name || '';
    if (effectiveName.length < 2 || effectiveName.length > 80) {
      return res.status(400).json({ error: 'Full name must be between 2 and 80 characters.' });
    }
    if (phoneNorm && phoneNorm.replace(/\D/g, '').length < 7) {
      return res.status(400).json({ error: 'Please provide a valid mobile number or leave it empty.' });
    }

    const allowedRoles: RoleName[] = ['Owner', 'Admin', 'Manager', 'Agent', 'Viewer'];
    const requestedRole: RoleName = role && allowedRoles.includes(role) ? role : 'Agent';

    // Strict hierarchy & privilege-escalation prevention
    if (auth.hierarchyRole === 'business_admin' && (requestedRole === 'Owner' || requestedRole === 'Admin')) {
      return res.status(403).json({
        error: 'Business Admin can only invite Manager, Agent, or Viewer accounts within this workspace.',
      });
    }
    const isOwnerTierActor =
      (auth.platformScope === 'platform' &&
        (auth.hierarchyRole === 'root_owner' || auth.hierarchyRole === 'owner_admin')) ||
      auth.role === 'Owner';
    if (requestedRole === 'Owner' && !isOwnerTierActor) {
      return res.status(403).json({ error: 'Only an Owner or Owner Admin can invite another Owner.' });
    }

    if (store.users.some((u) => u.tenantId === auth.tenantId && u.email.toLowerCase() === emailNorm)) {
      return res.status(409).json({ error: 'A user with this email already exists in this workspace.' });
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
    if (existingAuth) {
      if (auth.platformScope !== 'platform') {
        return res.status(409).json({ error: 'An account with this email already exists.' });
      }

      const nowIso = new Date().toISOString();
      const upgradingToOwnerAdmin =
        requestedRole === 'Owner' && !authService.isRootOwnerUserId(existingAuth.id);
      if (upgradingToOwnerAdmin) {
        existingAuth.platformScope = 'platform';
        existingAuth.actorRole = 'owner_admin';
        existingAuth.role = 'Owner';
        existingAuth.allowedTenantIds = authService.resolveAllowedTenants(store, existingAuth);
        existingAuth.updatedAt = nowIso;
      } else if (existingAuth.platformScope === 'tenant') {
        if (!existingAuth.allowedTenantIds.includes(auth.tenantId)) {
          existingAuth.allowedTenantIds = Array.from(new Set([...existingAuth.allowedTenantIds, auth.tenantId]));
        }
        if (requestedRole === 'Admin' && existingAuth.actorRole !== 'business_admin') {
          existingAuth.actorRole = 'business_admin';
          existingAuth.role = 'Admin';
        }
        existingAuth.updatedAt = nowIso;
      }

      const teamUser: TeamUser = {
        id: `u_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        tenantId: auth.tenantId,
        name: effectiveName,
        email: emailNorm,
        phone: phoneNorm || existingAuth.phone || undefined,
        role: requestedRole,
        title:
          (title || '').trim() ||
          (existingAuth.platformScope === 'platform' && existingAuth.actorRole === 'owner'
            ? 'Owner / Business Admin'
            : upgradingToOwnerAdmin
              ? 'Owner Assistant Admin'
              : requestedRole === 'Admin'
                ? 'Business Admin'
                : requestedRole),
        avatarUrl: existingAuth.avatarUrl,
        status:
          existingAuth.status === 'active'
            ? 'active'
            : existingAuth.status === 'disabled'
              ? 'disabled'
              : 'invited',
        activeConversations: 0,
        avgResponseMinutes: 0,
      };

      if (requestedRole === 'Admin' || requestedRole === 'Owner') {
        if (!Array.isArray(store.accountAdmins)) store.accountAdmins = [];
        if (upgradingToOwnerAdmin) {
          if (
            !store.accountAdmins.some(
              (a) => a.scopeType === 'owner' && a.email.toLowerCase() === emailNorm
            )
          ) {
            store.accountAdmins.unshift({
              id: `adm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
              scopeType: 'owner',
              scopeId: 'owner',
              name: teamUser.name,
              email: emailNorm,
              phone: teamUser.phone,
              title: teamUser.title || 'Owner Assistant Admin',
              status: existingAuth.status === 'disabled' ? 'suspended' : 'active',
              createdByName: auth.name,
              createdAt: nowIso,
            });
          }
        } else if (
          !store.accountAdmins.some(
            (a) => a.scopeType === 'business' && a.scopeId === auth.tenantId && a.email.toLowerCase() === emailNorm
          )
        ) {
          store.accountAdmins.unshift({
            id: `adm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            scopeType: 'business',
            scopeId: auth.tenantId,
            name: teamUser.name,
            email: emailNorm,
            phone: teamUser.phone,
            title: teamUser.title,
            status: existingAuth.status === 'disabled' ? 'suspended' : 'active',
            createdByName: auth.name,
            createdAt: nowIso,
          });
        }
      }

      if (usePostgres()) {
        await db.transaction(async (tx) => {
          await tx.insert(teamUsers).values({
            id: teamUser.id,
            tenantId: teamUser.tenantId,
            name: teamUser.name,
            email: teamUser.email,
            role: teamUser.role,
            title: teamUser.title,
            avatarUrl: teamUser.avatarUrl ?? null,
            status: teamUser.status,
            activeConversations: teamUser.activeConversations,
            avgResponseMinutes: teamUser.avgResponseMinutes,
          });
          await tx
            .update(authUsers)
            .set({
              role: existingAuth.role,
              actorRole: existingAuth.actorRole,
              platformScope: existingAuth.platformScope,
              allowedTenantIdsJson: existingAuth.allowedTenantIds,
              updatedAt: existingAuth.updatedAt,
            })
            .where(eq(authUsers.id, existingAuth.id));
        });
        markAuthUserHashFromPostgres(existingAuth);
      }

      store.users.push(teamUser);

      let invitationPayload:
        | {
            invitation: UserInvitationPublic;
            delivery: DeliveryResult;
            activationUrl: string;
          }
        | undefined;

      if (existingAuth.status === 'pending_activation') {
        const tenant = store.tenants.find((t) => t.id === auth.tenantId);
        const issued = await issueInvitationForUser({
          req,
          user: existingAuth,
          createdByUserId: auth.id,
          createdByName: auth.name,
          workspaceName: tenant?.name || 'MARKA CRM',
        });
        invitationPayload = {
          invitation: toPublicInvitation(issued.invitation),
          delivery: issued.delivery,
          activationUrl: issued.activationUrl,
        };
      }

      auditLogger(
        auth.tenantId,
        auth.name,
        `Assigned existing account ${teamUser.name} (${requestedRole})`,
        'user',
        teamUser.id
      );
      logSecurityEvent('auth.existing_user_assigned_tenant', {
        actorId: auth.id,
        targetUserId: existingAuth.id,
        tenantId: auth.tenantId,
        role: requestedRole,
      });
      storeSaver();
      if (usePostgres()) await flushStore();

      return res.status(201).json({
        user: teamUser,
        authAccount: toPublicAuthUser(existingAuth, authService.resolveAllowedTenants(store, existingAuth)),
        existingAccountAssigned: true,
        ...invitationPayload,
      });
    }

    const derivedActorRole =
      auth.hierarchyRole === 'business_admin'
        ? 'editor'
        : requestedRole === 'Owner'
          ? 'owner_admin'
          : requestedRole === 'Admin'
            ? 'business_admin'
            : 'editor';

    const isPlatformOwnerAdminInvite = requestedRole === 'Owner' && derivedActorRole === 'owner_admin';
    const tenant = store.tenants.find((t) => t.id === auth.tenantId);
    const nowIso = new Date().toISOString();

    const teamUser: TeamUser = {
      id: `u_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      tenantId: auth.tenantId,
      name: trimmedName,
      email: emailNorm,
      phone: phoneNorm || undefined,
      role: requestedRole,
      title: (title || '').trim() || (isPlatformOwnerAdminInvite ? 'Owner Assistant Admin' : requestedRole),
      status: 'invited',
      activeConversations: 0,
      avgResponseMinutes: 0,
    };

    const ownerCompanyId = getOwnerCompanyTenantId(store);
    const newAuthUser: AuthUserRecord = {
      id: `auth_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      email: emailNorm,
      name: trimmedName,
      passwordHash: '',
      passwordSalt: '',
      passwordSet: false,
      phone: phoneNorm || undefined,
      phoneVerified: false,
      role: requestedRole,
      actorRole: derivedActorRole,
      tenantId: isPlatformOwnerAdminInvite ? ownerCompanyId || auth.tenantId : auth.tenantId,
      allowedTenantIds: isPlatformOwnerAdminInvite ? [ownerCompanyId || auth.tenantId] : [auth.tenantId],
      platformScope: isPlatformOwnerAdminInvite ? 'platform' : 'tenant',
      teamUserId: teamUser.id,
      status: 'pending_activation',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (isPlatformOwnerAdminInvite) {
      if (!Array.isArray(store.accountAdmins)) store.accountAdmins = [];
      if (!store.accountAdmins.some((a) => a.scopeType === 'owner' && a.email.toLowerCase() === emailNorm)) {
        store.accountAdmins.unshift({
          id: `adm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          scopeType: 'owner',
          scopeId: 'owner',
          name: teamUser.name,
          email: emailNorm,
          phone: teamUser.phone,
          title: teamUser.title,
          status: 'active',
          createdByName: auth.name,
          createdAt: nowIso,
        });
      }
    }

    try {
      if (usePostgres()) {
        await db.transaction(async (tx) => {
          await tx.insert(teamUsers).values({
            id: teamUser.id,
            tenantId: teamUser.tenantId,
            name: teamUser.name,
            email: teamUser.email,
            role: teamUser.role,
            title: teamUser.title,
            avatarUrl: null,
            status: teamUser.status,
            activeConversations: teamUser.activeConversations,
            avgResponseMinutes: teamUser.avgResponseMinutes,
          });
          await tx.insert(authUsers).values({
            id: newAuthUser.id,
            email: newAuthUser.email,
            name: newAuthUser.name,
            passwordHash: '',
            passwordSalt: '',
            passwordSet: false,
            firebaseUid: null,
            phone: newAuthUser.phone ?? null,
            phoneVerified: false,
            role: newAuthUser.role,
            actorRole: newAuthUser.actorRole,
            tenantId: newAuthUser.tenantId,
            allowedTenantIdsJson: newAuthUser.allowedTenantIds,
            platformScope: newAuthUser.platformScope,
            subOwnerId: null,
            teamUserId: newAuthUser.teamUserId ?? null,
            avatarUrl: null,
            status: newAuthUser.status,
            activatedAt: null,
            lastLoginAt: null,
            createdAt: newAuthUser.createdAt,
            updatedAt: newAuthUser.updatedAt,
          });
        });
      }

      store.users.push(teamUser);
      cols.authUsers.push(newAuthUser);
      if (usePostgres()) markAuthUserHashFromPostgres(newAuthUser);

      const { invitation, activationUrl, delivery } = await issueInvitationForUser({
        req,
        user: newAuthUser,
        createdByUserId: auth.id,
        createdByName: auth.name,
        workspaceName: tenant?.name || 'MARKA CRM',
      });

      auditLogger(
        auth.tenantId,
        auth.name,
        `Invited user ${teamUser.name} (${requestedRole}) [delivery:${delivery.status}]`,
        'user_invitation',
        invitation.id
      );
      logSecurityEvent('auth.user_invited', {
        actorId: auth.id,
        targetUserId: newAuthUser.id,
        tenantId: auth.tenantId,
        role: requestedRole,
        deliveryStatus: delivery.status,
      });
      storeSaver();
      if (usePostgres()) await flushStore();

      res.status(201).json({
        user: teamUser,
        authAccount: toPublicAuthUser(newAuthUser, newAuthUser.allowedTenantIds),
        invitation: toPublicInvitation(invitation),
        delivery,
        activationUrl,
      });
    } catch (err) {
      logSecurityEvent('auth.user_invite_failed', {
        actorId: auth.id,
        error: err instanceof Error ? err.message : 'invite_error',
      });
      res.status(500).json({ error: 'Unable to create invitation right now. Please try again.' });
    }
  });

  function resolveManageableTarget(req: Request, res: Response): { teamUser: TeamUser; linkedAuth: AuthUserRecord } | null {
    const auth = req.auth!;
    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    const teamUser = store.users.find((u) => u.id === req.params.id && u.tenantId === auth.tenantId);
    if (!teamUser) {
      res.status(404).json({ error: 'User not found in this workspace.' });
      return null;
    }
    const linkedAuth = cols.authUsers.find(
      (a) =>
        (a.teamUserId && a.teamUserId === teamUser.id) ||
        a.email.toLowerCase() === teamUser.email.toLowerCase()
    );
    if (!linkedAuth) {
      res.status(404).json({ error: 'No authentication account is linked to this user.' });
      return null;
    }
    if (authService.isRootOwnerUserId(linkedAuth.id)) {
      res.status(403).json({ error: 'The Root Owner account is protected from this action.' });
      return null;
    }
    const isOwnerTierActor =
      auth.platformScope === 'platform' &&
      (auth.hierarchyRole === 'root_owner' || auth.hierarchyRole === 'owner_admin');
    if (!isOwnerTierActor) {
      const actorRank = getHierarchyRank(auth.hierarchyRole);
      const targetRank = getTeamUserEffectiveRank(teamUser.role, linkedAuth, false);
      if (actorRank <= targetRank && linkedAuth.id !== auth.id) {
        res.status(403).json({ error: 'Forbidden: you can only manage users with a lower role than yours.' });
        return null;
      }
    }
    return { teamUser, linkedAuth };
  }

  app.post(
    '/api/v1/users/:id/invite/resend',
    authService.requireAuth,
    authService.requirePermission('users:manage'),
    async (req, res) => {
      const target = resolveManageableTarget(req, res);
      if (!target) return;
      const auth = req.auth!;
      const store = storeGetter();
      const tenant = store.tenants.find((t) => t.id === auth.tenantId);
      if (target.linkedAuth.status === 'active') {
        return res.status(409).json({
          error: 'This user account is already active. Use Reset Activation Invitation if re-onboarding is required.',
        });
      }
      const cols = ensureOnboardingCollections(store);
      const hasLivePendingInvite = cols.userInvitations.some(
        (inv) =>
          inv.userId === target.linkedAuth.id &&
          inv.tenantId === auth.tenantId &&
          inv.status === 'pending' &&
          Date.parse(inv.expiresAt) > Date.now()
      );
      if (!hasLivePendingInvite) {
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

      try {
        const { invitation, activationUrl, delivery } = await issueInvitationForUser({
          req,
          user: target.linkedAuth,
          createdByUserId: auth.id,
          createdByName: auth.name,
          workspaceName: tenant?.name || 'MARKA CRM',
        });

        auditLogger(
          auth.tenantId,
          auth.name,
          `Resent invitation to ${target.teamUser.name} [delivery:${delivery.status}]`,
          'user_invitation',
          invitation.id
        );
        logSecurityEvent('auth.invitation_resent', {
          actorId: auth.id,
          targetUserId: target.linkedAuth.id,
          deliveryStatus: delivery.status,
        });
        storeSaver();
        if (usePostgres()) await flushStore();

        res.json({
          invitation: toPublicInvitation(invitation),
          delivery,
          activationUrl,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to resend invitation.' });
      }
    }
  );

  app.post(
    '/api/v1/users/:id/invite/revoke',
    authService.requireAuth,
    authService.requirePermission('users:manage'),
    async (req, res) => {
      const target = resolveManageableTarget(req, res);
      if (!target) return;
      const auth = req.auth!;
      const store = storeGetter();
      const cols = ensureOnboardingCollections(store);
      const nowIso = new Date().toISOString();

      let count = 0;
      for (const inv of cols.userInvitations) {
        if (inv.userId === target.linkedAuth.id && inv.status === 'pending') {
          inv.status = 'revoked';
          inv.revokedAt = nowIso;
          count += 1;
        }
      }

      try {
        if (usePostgres()) {
          await db
            .update(userInvitations)
            .set({ status: 'revoked', revokedAt: nowIso })
            .where(and(eq(userInvitations.userId, target.linkedAuth.id), eq(userInvitations.status, 'pending')));
        }

        auditLogger(
          auth.tenantId,
          auth.name,
          `Revoked pending invitation(s) for ${target.teamUser.name}`,
          'user_invitation',
          target.linkedAuth.id
        );
        logSecurityEvent('auth.invitation_revoked', {
          actorId: auth.id,
          targetUserId: target.linkedAuth.id,
          count,
        });
        storeSaver();
        if (usePostgres()) await flushStore();

        res.json({ ok: true, revokedCount: count });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to revoke invitation.' });
      }
    }
  );

  app.post(
    '/api/v1/users/:id/invite/reset',
    authService.requireAuth,
    authService.requirePermission('users:manage'),
    async (req, res) => {
      const target = resolveManageableTarget(req, res);
      if (!target) return;
      const auth = req.auth!;
      if (target.linkedAuth.id === auth.id) {
        return res.status(403).json({ error: 'You cannot reset your own account activation.' });
      }
      const store = storeGetter();
      const tenant = store.tenants.find((t) => t.id === auth.tenantId);
      const nowIso = new Date().toISOString();

      target.linkedAuth.status = 'pending_activation';
      target.linkedAuth.passwordHash = '';
      target.linkedAuth.passwordSalt = '';
      target.linkedAuth.passwordSet = false;
      target.linkedAuth.updatedAt = nowIso;
      target.teamUser.status = 'invited';
      authService.revokeUserSessions(target.linkedAuth.id);

      if (usePostgres()) {
        await db.transaction(async (tx) => {
          await tx
            .update(authUsers)
            .set({
              status: 'pending_activation',
              passwordHash: '',
              passwordSalt: '',
              passwordSet: false,
              updatedAt: nowIso,
            })
            .where(eq(authUsers.id, target.linkedAuth.id));
          await tx
            .update(teamUsers)
            .set({ status: 'invited' })
            .where(eq(teamUsers.id, target.teamUser.id));
          await tx
            .update(authSessions)
            .set({ revokedAt: nowIso })
            .where(eq(authSessions.userId, target.linkedAuth.id));
        });
        markAuthUserHashFromPostgres(target.linkedAuth);
      }

      const { invitation, activationUrl, delivery } = await issueInvitationForUser({
        req,
        user: target.linkedAuth,
        createdByUserId: auth.id,
        createdByName: auth.name,
        workspaceName: tenant?.name || 'MARKA CRM',
      });

      auditLogger(
        auth.tenantId,
        auth.name,
        `Reset activation invitation for ${target.teamUser.name}`,
        'user_invitation',
        invitation.id
      );
      logSecurityEvent('auth.invitation_reset', {
        actorId: auth.id,
        targetUserId: target.linkedAuth.id,
        deliveryStatus: delivery.status,
      });
      storeSaver();
      if (usePostgres()) await flushStore();

      res.json({
        user: target.teamUser,
        authAccount: toPublicAuthUser(target.linkedAuth, target.linkedAuth.allowedTenantIds),
        invitation: toPublicInvitation(invitation),
        delivery,
        activationUrl,
      });
    }
  );

  app.patch(
    '/api/v1/users/:id/status',
    authService.requireAuth,
    authService.requirePermission('users:manage'),
    async (req, res) => {
      const target = resolveManageableTarget(req, res);
      if (!target) return;
      const auth = req.auth!;
      const { status } = (req.body || {}) as { status?: 'active' | 'disabled' };
      if (status !== 'active' && status !== 'disabled') {
        return res.status(400).json({ error: 'Status must be "active" or "disabled".' });
      }
      if (target.linkedAuth.id === auth.id && status === 'disabled') {
        return res.status(403).json({ error: 'You cannot deactivate your own account.' });
      }
      if (status === 'active' && target.linkedAuth.status === 'pending_activation') {
        return res.status(409).json({
          error: 'Pending users must complete activation via their invitation link before becoming active.',
        });
      }
      if (status === 'active' && target.teamUser.status !== 'active') {
        const seatCheck = canConsumeResource(storeGetter(), auth.tenantId, 'teamMembers');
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

      const nowIso = new Date().toISOString();
      target.linkedAuth.status = status;
      target.linkedAuth.updatedAt = nowIso;
      target.teamUser.status = status;

      if (status === 'disabled') {
        authService.revokeUserSessions(target.linkedAuth.id);
      }

      if (usePostgres()) {
        await db.transaction(async (tx) => {
          await tx
            .update(authUsers)
            .set({ status, updatedAt: nowIso })
            .where(eq(authUsers.id, target.linkedAuth.id));
          await tx.update(teamUsers).set({ status }).where(eq(teamUsers.id, target.teamUser.id));
          if (status === 'disabled') {
            await tx
              .update(authSessions)
              .set({ revokedAt: nowIso })
              .where(eq(authSessions.userId, target.linkedAuth.id));
          }
        });
        markAuthUserHashFromPostgres(target.linkedAuth);
      }

      auditLogger(
        auth.tenantId,
        auth.name,
        `${status === 'disabled' ? 'Deactivated' : 'Reactivated'} user ${target.teamUser.name}`,
        'user',
        target.teamUser.id
      );
      logSecurityEvent(status === 'disabled' ? 'auth.user_disabled' : 'auth.user_reactivated', {
        actorId: auth.id,
        targetUserId: target.linkedAuth.id,
      });
      storeSaver();
      if (usePostgres()) await flushStore();

      res.json({
        user: target.teamUser,
        authAccount: toPublicAuthUser(target.linkedAuth, target.linkedAuth.allowedTenantIds),
      });
    }
  );

  // ==================== FIRST-TIME ACTIVATION (PUBLIC, RATE-LIMITED) ====================

  app.get('/api/v1/auth/invitations/inspect', async (req, res) => {
    const ip = getClientIp(req);
    const rlKeys = [`invite_inspect:ip:${ip}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    const rawToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!rawToken || rawToken.length < 20) {
      return res.json({ valid: false, reason: 'invalid' });
    }

    try {
      const inv = await findInvitationByToken(sha256Hex(rawToken));
      const check = validateInvitationState(inv);
      if (!check.valid || !inv) {
        return res.json({ valid: false, reason: check.reason || 'invalid' });
      }

      const store = storeGetter();
      let user = (store.authUsers || []).find((u) => u.id === inv.userId) || null;
      if (!user && usePostgres()) {
        user = await loadAuthUserByIdFromPostgres(inv.userId);
        if (user) await refreshUserFromDb(user);
      }
      if (!user || user.status !== 'pending_activation') {
        return res.json({ valid: false, reason: user?.status === 'active' ? 'already_used' : 'invalid' });
      }

      const tenant = store.tenants.find((t) => t.id === inv.tenantId);
      res.json({
        valid: true,
        email: inv.email,
        name: user.name,
        role: user.role,
        workspaceName: tenant?.name || 'MARKA CRM',
        expiresAt: inv.expiresAt,
        googleConfigured:
          deps.googleConfiguredOverride !== undefined ? deps.googleConfiguredOverride : isGoogleAuthConfigured(),
      });
    } catch (err) {
      res.status(500).json({ valid: false, reason: 'invalid', error: err instanceof Error ? err.message : 'Unable to inspect invitation.' });
    }
  });

  app.post('/api/v1/auth/invitations/activate-password', async (req, res) => {
    const ip = getClientIp(req);
    const rlKeys = [`invite_activate:ip:${ip}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    const { token, password, confirmPassword } = (req.body || {}) as {
      token?: string;
      password?: string;
      confirmPassword?: string;
    };
    const rawToken = (token || '').trim();
    if (!rawToken || rawToken.length < 20) {
      rateLimiter.recordFailure(rlKeys);
      return res.status(400).json({ error: 'Invalid or missing invitation token.' });
    }
    if (!password || !confirmPassword) {
      return res.status(400).json({ error: 'Password and confirmation are required.' });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ error: 'Password and confirmation do not match.' });
    }
    const pwErr = validatePasswordStrength(password);
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }

    const tokenHash = sha256Hex(rawToken);
    const inv = await findInvitationByToken(tokenHash);
    const check = validateInvitationState(inv);
    if (!check.valid || !inv) {
      rateLimiter.recordFailure(rlKeys);
      const msg =
        check.reason === 'expired'
          ? 'This invitation link has expired. Ask your administrator to send a new one.'
          : check.reason === 'already_used'
            ? 'This invitation link has already been used. Please sign in normally.'
            : 'This invitation link is invalid or has been revoked.';
      return res.status(400).json({ error: msg, reason: check.reason });
    }

    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    let user = cols.authUsers.find((u) => u.id === inv.userId) || null;
    if (usePostgres()) {
      const dbUser = await loadAuthUserByIdFromPostgres(inv.userId);
      if (dbUser) {
        user = dbUser;
        await refreshUserFromDb(dbUser);
      }
    }
    if (!user || user.status !== 'pending_activation') {
      return res.status(400).json({ error: 'This account is no longer pending activation.' });
    }

    const { passwordHash, passwordSalt } = hashPassword(password);
    const nowIso = new Date().toISOString();
    const identity: AuthIdentityRecord = {
      id: `ident_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      userId: user.id,
      provider: 'password',
      providerSubject: user.email.toLowerCase(),
      providerEmail: user.email.toLowerCase(),
      emailVerified: true,
      linkedAt: nowIso,
      lastUsedAt: nowIso,
    };

    try {
      if (usePostgres()) {
        await db.transaction(async (tx) => {
          const updatedInv = await tx
            .update(userInvitations)
            .set({ status: 'accepted', acceptedAt: nowIso })
            .where(and(eq(userInvitations.id, inv.id), eq(userInvitations.status, 'pending')))
            .returning({ id: userInvitations.id });
          if (updatedInv.length === 0) {
            throw new Error('INVITATION_ALREADY_CONSUMED');
          }
          await tx
            .update(authUsers)
            .set({
              passwordHash,
              passwordSalt,
              passwordSet: true,
              status: 'active',
              activatedAt: nowIso,
              lastLoginAt: nowIso,
              updatedAt: nowIso,
            })
            .where(eq(authUsers.id, user!.id));
          if (user!.teamUserId) {
            await tx
              .update(teamUsers)
              .set({ status: 'active' })
              .where(eq(teamUsers.id, user!.teamUserId));
          }
          await tx
            .insert(authIdentities)
            .values({
              id: identity.id,
              userId: identity.userId,
              provider: identity.provider,
              providerSubject: identity.providerSubject,
              providerEmail: identity.providerEmail,
              emailVerified: identity.emailVerified,
              linkedAt: identity.linkedAt,
              lastUsedAt: identity.lastUsedAt ?? null,
            })
            .onConflictDoNothing();
        });
      }

      user.passwordHash = passwordHash;
      user.passwordSalt = passwordSalt;
      user.passwordSet = true;
      user.status = 'active';
      user.activatedAt = nowIso;
      user.lastLoginAt = nowIso;
      user.updatedAt = nowIso;
      if (usePostgres()) markAuthUserHashFromPostgres(user);

      const teamUser = store.users.find(
        (tu) => (user!.teamUserId && tu.id === user!.teamUserId) || tu.email.toLowerCase() === user!.email.toLowerCase()
      );
      if (teamUser) teamUser.status = 'active';

      const memInv = cols.userInvitations.find((i) => i.id === inv.id);
      if (memInv) {
        memInv.status = 'accepted';
        memInv.acceptedAt = nowIso;
      }
      upsertMemoryIdentity(store, identity);

      const { token: sessionToken, auth } = authService.createSessionForUser(user, user.tenantId, {
        ttlMs: STANDARD_SESSION_TTL_MS,
      });
      rateLimiter.recordSuccess(rlKeys);
      auditLogger(user.tenantId, user.name, 'Activated account with password', 'auth', user.id);
      logSecurityEvent('auth.invitation_activated_password', { userId: user.id, tenantId: user.tenantId, ip });
      storeSaver();
      if (usePostgres()) await flushStore();

      setSessionCookie(req, res, sessionToken, STANDARD_SESSION_TTL_MS);
      const tenant = store.tenants.find((t) => t.id === auth.tenantId);
      res.json({
        token: sessionToken,
        user: auth,
        tenant: tenant
          ? { ...tenant, aiActionLimit: getPlanActionLimit(tenant.plan, tenant.aiActionLimit) }
          : undefined,
        redirectTo: 'profile',
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'INVITATION_ALREADY_CONSUMED') {
        return res.status(409).json({ error: 'This invitation link has already been used.' });
      }
      res.status(500).json({ error: 'Unable to activate your account right now.' });
    }
  });

  app.post('/api/v1/auth/invitations/activate-google', async (req, res) => {
    const ip = getClientIp(req);
    const rlKeys = [`invite_activate:ip:${ip}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    const { token, idToken } = (req.body || {}) as { token?: string; idToken?: string };
    const rawToken = (token || '').trim();
    if (!rawToken || rawToken.length < 20 || !idToken?.trim()) {
      return res.status(400).json({ error: 'Invitation token and Google verification token are required.' });
    }

    const tokenHash = sha256Hex(rawToken);
    const inv = await findInvitationByToken(tokenHash);
    const check = validateInvitationState(inv);
    if (!check.valid || !inv) {
      rateLimiter.recordFailure(rlKeys);
      return res.status(400).json({
        error:
          check.reason === 'expired'
            ? 'This invitation link has expired.'
            : 'This invitation link is invalid, already used, or revoked.',
        reason: check.reason,
      });
    }

    let googleIdentity: VerifiedGoogleIdentity;
    try {
      googleIdentity = await verifyGoogle(idToken);
    } catch (err) {
      rateLimiter.recordFailure(rlKeys);
      return res.status(401).json({
        error: err instanceof Error ? err.message : 'Google identity verification failed.',
      });
    }

    // Strict case-insensitive email match: never auto-create accounts or link mismatched emails
    if (googleIdentity.email.trim().toLowerCase() !== inv.email.trim().toLowerCase()) {
      logSecurityEvent('auth.invitation_google_email_mismatch', {
        invitationId: inv.id,
        ip,
      });
      return res.status(403).json({
        error: `This Google account does not match the invited email address (${inv.email}). Please choose the matching Google account or create a password instead.`,
      });
    }

    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    let user = cols.authUsers.find((u) => u.id === inv.userId) || null;
    if (usePostgres()) {
      const dbUser = await loadAuthUserByIdFromPostgres(inv.userId);
      if (dbUser) {
        user = dbUser;
        await refreshUserFromDb(dbUser);
      }
    }
    if (!user || user.status !== 'pending_activation') {
      return res.status(400).json({ error: 'This account is no longer pending activation.' });
    }

    // Prevent attaching a Google UID already bound to a different user
    const existingByUid = usePostgres()
      ? await loadAuthUserByGoogleUidFromPostgres(googleIdentity.uid)
      : cols.authUsers.find((u) => u.firebaseUid === googleIdentity.uid) || null;
    if (existingByUid && existingByUid.id !== user.id) {
      return res.status(409).json({
        error: 'This Google account is already linked to another CRM account.',
      });
    }

    const nowIso = new Date().toISOString();
    const identity: AuthIdentityRecord = {
      id: `ident_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      userId: user.id,
      provider: 'google',
      providerSubject: googleIdentity.uid,
      providerEmail: googleIdentity.email.toLowerCase(),
      emailVerified: true,
      linkedAt: nowIso,
      lastUsedAt: nowIso,
    };

    try {
      if (usePostgres()) {
        await db.transaction(async (tx) => {
          const updatedInv = await tx
            .update(userInvitations)
            .set({ status: 'accepted', acceptedAt: nowIso })
            .where(and(eq(userInvitations.id, inv.id), eq(userInvitations.status, 'pending')))
            .returning({ id: userInvitations.id });
          if (updatedInv.length === 0) {
            throw new Error('INVITATION_ALREADY_CONSUMED');
          }
          await tx
            .update(authUsers)
            .set({
              firebaseUid: googleIdentity.uid,
              status: 'active',
              activatedAt: nowIso,
              lastLoginAt: nowIso,
              updatedAt: nowIso,
            })
            .where(eq(authUsers.id, user!.id));
          if (user!.teamUserId) {
            await tx
              .update(teamUsers)
              .set({ status: 'active' })
              .where(eq(teamUsers.id, user!.teamUserId));
          }
          await tx
            .insert(authIdentities)
            .values({
              id: identity.id,
              userId: identity.userId,
              provider: identity.provider,
              providerSubject: identity.providerSubject,
              providerEmail: identity.providerEmail,
              emailVerified: true,
              linkedAt: nowIso,
              lastUsedAt: nowIso,
            })
            .onConflictDoNothing();
        });
      }

      user.firebaseUid = googleIdentity.uid;
      user.status = 'active';
      user.activatedAt = nowIso;
      user.lastLoginAt = nowIso;
      user.updatedAt = nowIso;
      if (usePostgres()) markAuthUserHashFromPostgres(user);

      const teamUser = store.users.find(
        (tu) => (user!.teamUserId && tu.id === user!.teamUserId) || tu.email.toLowerCase() === user!.email.toLowerCase()
      );
      if (teamUser) teamUser.status = 'active';

      const memInv = cols.userInvitations.find((i) => i.id === inv.id);
      if (memInv) {
        memInv.status = 'accepted';
        memInv.acceptedAt = nowIso;
      }
      upsertMemoryIdentity(store, identity);

      const { token: sessionToken, auth } = authService.createSessionForUser(user, user.tenantId, {
        ttlMs: STANDARD_SESSION_TTL_MS,
      });
      rateLimiter.recordSuccess(rlKeys);
      auditLogger(user.tenantId, user.name, 'Activated account with Google Sign-In', 'auth', user.id);
      logSecurityEvent('auth.invitation_activated_google', { userId: user.id, tenantId: user.tenantId, ip });
      storeSaver();
      if (usePostgres()) await flushStore();

      setSessionCookie(req, res, sessionToken, STANDARD_SESSION_TTL_MS);
      const tenant = store.tenants.find((t) => t.id === auth.tenantId);
      res.json({
        token: sessionToken,
        user: auth,
        tenant: tenant
          ? { ...tenant, aiActionLimit: getPlanActionLimit(tenant.plan, tenant.aiActionLimit) }
          : undefined,
        redirectTo: 'profile',
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'INVITATION_ALREADY_CONSUMED') {
        return res.status(409).json({ error: 'This invitation link has already been used.' });
      }
      res.status(500).json({ error: 'Unable to activate your account with Google right now.' });
    }
  });

  // ==================== GOOGLE SIGN-IN (EXISTING ACTIVATED USERS ONLY) ====================

  app.post('/api/v1/auth/google', async (req, res) => {
    if (authService.needsInitialSetup()) {
      return res.status(409).json({
        error: 'Initial owner setup has not been completed yet.',
        needsSetup: true,
      });
    }
    const { idToken, tenantId, rememberMe } = (req.body || {}) as {
      idToken?: string;
      tenantId?: string;
      rememberMe?: boolean;
    };
    if (!idToken?.trim()) {
      return res.status(400).json({ error: 'Google verification token is required.' });
    }

    const ip = getClientIp(req);
    const rlKeys = [`google_login:ip:${ip}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    let googleIdentity: VerifiedGoogleIdentity;
    try {
      googleIdentity = await verifyGoogle(idToken);
    } catch (err) {
      rateLimiter.recordFailure(rlKeys);
      logSecurityEvent('auth.google_login_verify_failed', { ip });
      return res.status(401).json({
        error: err instanceof Error ? err.message : 'Google sign-in verification failed.',
      });
    }

    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    let user: AuthUserRecord | null = null;

    if (usePostgres()) {
      user =
        (await loadAuthUserByGoogleUidFromPostgres(googleIdentity.uid)) ||
        (await loadAuthUserByEmailFromPostgres(googleIdentity.email));
      if (user) await refreshUserFromDb(user);
    } else {
      const emailNorm = googleIdentity.email.trim().toLowerCase();
      user =
        cols.authUsers.find((u) => u.firebaseUid === googleIdentity.uid) ||
        cols.authUsers.find(
          (u) => u.email.trim().toLowerCase() === emailNorm && u.platformScope === 'platform' && u.actorRole === 'owner'
        ) ||
        cols.authUsers.find((u) => u.email.trim().toLowerCase() === emailNorm) ||
        null;
    }

    if (!user) {
      rateLimiter.recordFailure(rlKeys);
      logSecurityEvent('auth.google_login_no_account', { ip });
      return res.status(403).json({
        error:
          'This Google account is not registered in MARKA CRM. Access is by administrator invitation only.',
      });
    }

    if (user.status === 'pending_activation') {
      return res.status(403).json({
        error:
          'Your account has not been activated yet. Please open the invitation link sent by your administrator.',
      });
    }

    if (user.status !== 'active') {
      return res.status(403).json({ error: 'This user account is disabled.' });
    }

    if (user.firebaseUid && user.firebaseUid !== googleIdentity.uid) {
      return res.status(403).json({
        error: 'This CRM account is already linked to a different Google identity.',
      });
    }

    const nowIso = new Date().toISOString();
    const needsUidLink = !user.firebaseUid;
    user.firebaseUid = googleIdentity.uid;
    user.lastLoginAt = nowIso;
    user.updatedAt = nowIso;

    const identity: AuthIdentityRecord = {
      id: `ident_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      userId: user.id,
      provider: 'google',
      providerSubject: googleIdentity.uid,
      providerEmail: googleIdentity.email.toLowerCase(),
      emailVerified: true,
      linkedAt: nowIso,
      lastUsedAt: nowIso,
    };
    upsertMemoryIdentity(store, identity);

    if (usePostgres()) {
      await db.transaction(async (tx) => {
        await tx
          .update(authUsers)
          .set({
            ...(needsUidLink ? { firebaseUid: googleIdentity.uid } : {}),
            lastLoginAt: nowIso,
            updatedAt: nowIso,
          })
          .where(eq(authUsers.id, user!.id));
        await tx
          .insert(authIdentities)
          .values({
            id: identity.id,
            userId: identity.userId,
            provider: 'google',
            providerSubject: identity.providerSubject,
            providerEmail: identity.providerEmail,
            emailVerified: true,
            linkedAt: nowIso,
            lastUsedAt: nowIso,
          })
          .onConflictDoUpdate({
            target: [authIdentities.userId, authIdentities.provider],
            set: { lastUsedAt: nowIso },
          });
      });
      markAuthUserHashFromPostgres(user);
    }

    try {
      const ttlMs = rememberMe ? REMEMBER_ME_SESSION_TTL_MS : STANDARD_SESSION_TTL_MS;
      const { token: sessionToken, auth } = authService.createSessionForUser(user, tenantId, { ttlMs });
      rateLimiter.recordSuccess(rlKeys);
      auditLogger(auth.tenantId, auth.name, 'Signed in with Google', 'auth_session', auth.sessionId);
      logSecurityEvent('auth.google_login_succeeded', { userId: user.id, tenantId: auth.tenantId, ip });
      storeSaver();
      if (usePostgres()) await flushStore();

      setSessionCookie(req, res, sessionToken, ttlMs);
      const tenant = store.tenants.find((t) => t.id === auth.tenantId);
      res.json({
        token: sessionToken,
        user: auth,
        tenant: tenant
          ? { ...tenant, aiActionLimit: getPlanActionLimit(tenant.plan, tenant.aiActionLimit) }
          : undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to sign in with Google.';
      res.status(/not authorized/i.test(msg) ? 403 : 400).json({ error: msg });
    }
  });

  // ==================== PASSWORD RECOVERY (ANTI-ENUMERATION) ====================

  const GENERIC_RECOVERY_MESSAGE =
    'If an active account matches the details provided, a verification code has been sent. Codes expire in 5 minutes.';

  app.post('/api/v1/auth/recovery/request', async (req, res) => {
    const ip = getClientIp(req);
    const { identifier, channel } = (req.body || {}) as {
      identifier?: string;
      channel?: 'email' | 'sms';
    };
    const rawIdentifier = (identifier || '').trim();
    if (!rawIdentifier) {
      return res.status(400).json({ error: 'Please enter your email address or verified mobile number.' });
    }

    const rlKeys = [`recovery_req:ip:${ip}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    const looksLikeEmail = rawIdentifier.includes('@');
    const resolvedChannel: 'email' | 'sms' =
      channel === 'sms' ? 'sms' : looksLikeEmail ? 'email' : 'sms';
    const normalizedDest = looksLikeEmail
      ? rawIdentifier.toLowerCase()
      : normalizePhone(rawIdentifier);

    if (!normalizedDest) {
      return res.json({ ok: true, message: GENERIC_RECOVERY_MESSAGE, cooldownSeconds: 60 });
    }

    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    let user: AuthUserRecord | null = null;

    if (resolvedChannel === 'email') {
      if (usePostgres()) {
        user = await loadAuthUserByEmailFromPostgres(normalizedDest);
        if (user) await refreshUserFromDb(user);
      } else {
        user =
          cols.authUsers.find(
            (u) => u.email.trim().toLowerCase() === normalizedDest && u.status === 'active'
          ) || null;
      }
    } else {
      if (usePostgres()) {
        user = await loadAuthUserByVerifiedPhoneFromPostgres(normalizedDest);
        if (user) await refreshUserFromDb(user);
      } else {
        user =
          cols.authUsers.find(
            (u) =>
              u.status === 'active' &&
              u.phoneVerified === true &&
              normalizePhone(u.phone || '') === normalizedDest
          ) || null;
      }
    }

    // Strict anti-enumeration: return identical 200 if user not found, not active, or cooldown active
    if (!user || user.status !== 'active') {
      logSecurityEvent('auth.recovery_request_unmatched', { channel: resolvedChannel, ip });
      return res.json({ ok: true, message: GENERIC_RECOVERY_MESSAGE, cooldownSeconds: 60 });
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const destHash = sha256Hex(normalizedDest);

    // Check resend cooldown (60 seconds)
    let mostRecentCreatedAt = 0;
    if (usePostgres()) {
      const recent = await db
        .select({ createdAt: passwordRecoveryCodes.createdAt })
        .from(passwordRecoveryCodes)
        .where(eq(passwordRecoveryCodes.userId, user.id))
        .orderBy(desc(passwordRecoveryCodes.createdAt))
        .limit(1);
      if (recent[0]) mostRecentCreatedAt = Date.parse(recent[0].createdAt) || 0;
    } else {
      for (const rec of cols.passwordRecoveryCodes) {
        if (rec.userId === user.id) {
          const ts = Date.parse(rec.createdAt) || 0;
          if (ts > mostRecentCreatedAt) mostRecentCreatedAt = ts;
        }
      }
    }
    if (mostRecentCreatedAt && nowMs - mostRecentCreatedAt < RESEND_COOLDOWN_MS) {
      return res.json({ ok: true, message: GENERIC_RECOVERY_MESSAGE, cooldownSeconds: 60 });
    }

    const ttlSec = getRecoveryCodeTtlSeconds();
    const code = generateSixDigitOtp();
    const { codeHash, codeSalt } = hashOtpCode(code);
    const expiresAt = new Date(nowMs + ttlSec * 1000).toISOString();

    const record: PasswordRecoveryCodeRecord = {
      id: `prc_${nowMs}_${crypto.randomBytes(4).toString('hex')}`,
      userId: user.id,
      channel: resolvedChannel,
      destinationHash: destHash,
      codeHash,
      codeSalt,
      attempts: 0,
      maxAttempts: MAX_OTP_ATTEMPTS,
      status: 'pending',
      expiresAt,
      createdAt: nowIso,
      ipAddress: ip,
    };

    // Invalidate all previous pending codes for this user and store the new hashed code
    for (const prev of cols.passwordRecoveryCodes) {
      if (prev.userId === user.id && (prev.status === 'pending' || prev.status === 'verified')) {
        prev.status = 'invalidated';
      }
    }
    cols.passwordRecoveryCodes.unshift(record);

    if (usePostgres()) {
      await db.transaction(async (tx) => {
        await tx
          .update(passwordRecoveryCodes)
          .set({ status: 'invalidated' })
          .where(
            and(
              eq(passwordRecoveryCodes.userId, user!.id),
              eq(passwordRecoveryCodes.status, 'pending')
            )
          );
        await tx
          .update(passwordRecoveryCodes)
          .set({ status: 'invalidated' })
          .where(
            and(
              eq(passwordRecoveryCodes.userId, user!.id),
              eq(passwordRecoveryCodes.status, 'verified')
            )
          );
        await tx.insert(passwordRecoveryCodes).values({
          id: record.id,
          userId: record.userId,
          channel: record.channel,
          destinationHash: record.destinationHash,
          codeHash: record.codeHash,
          codeSalt: record.codeSalt,
          attempts: 0,
          maxAttempts: MAX_OTP_ATTEMPTS,
          status: 'pending',
          resetTokenHash: null,
          expiresAt: record.expiresAt,
          resetExpiresAt: null,
          createdAt: record.createdAt,
          consumedAt: null,
          ipAddress: ip,
        });
      });
    }

    // Attempt real delivery via configured Email/SMS provider — never log OTP!
    let delivery: DeliveryResult;
    if (resolvedChannel === 'email') {
      const msg = buildRecoveryEmail({ code, expiresMinutes: Math.max(1, Math.round(ttlSec / 60)) });
      delivery = await sendEmail({ to: user.email, ...msg });
    } else {
      delivery = await sendSms({
        to: normalizePhone(user.phone || ''),
        body: `Your MARKA CRM password reset code is ${code}. Expires in ${Math.max(1, Math.round(ttlSec / 60))} minutes.`,
      });
    }

    auditLogger(
      user.tenantId,
      'system',
      `Password recovery requested via ${resolvedChannel} [delivery:${delivery.status}]`,
      'auth_recovery',
      user.id
    );
    logSecurityEvent('auth.recovery_code_requested', {
      userId: user.id,
      channel: resolvedChannel,
      deliveryStatus: delivery.status,
      ip,
    });
    storeSaver();
    if (usePostgres()) await flushStore();

    // Never leak OTP code or whether delivery succeeded/existed beyond generic response
    res.json({
      ok: true,
      message: GENERIC_RECOVERY_MESSAGE,
      cooldownSeconds: 60,
    });
  });

  app.post('/api/v1/auth/recovery/verify', async (req, res) => {
    const ip = getClientIp(req);
    const { identifier, code } = (req.body || {}) as { identifier?: string; code?: string };
    const rawIdentifier = (identifier || '').trim();
    const rawCode = (code || '').trim();
    if (!rawIdentifier || !/^\d{6}$/.test(rawCode)) {
      return res.status(400).json({ error: 'Enter the 6-digit verification code.' });
    }

    const normalizedDest = rawIdentifier.includes('@')
      ? rawIdentifier.toLowerCase()
      : normalizePhone(rawIdentifier);
    const destHash = sha256Hex(normalizedDest);
    const rlKeys = [`recovery_verify:ip:${ip}`, `recovery_verify:dest:${destHash}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    let record: PasswordRecoveryCodeRecord | null = null;

    if (usePostgres()) {
      const rows = await db
        .select()
        .from(passwordRecoveryCodes)
        .where(
          and(
            eq(passwordRecoveryCodes.destinationHash, destHash),
            eq(passwordRecoveryCodes.status, 'pending')
          )
        )
        .orderBy(desc(passwordRecoveryCodes.createdAt))
        .limit(1);
      const r = rows[0];
      if (r) {
        record = {
          id: r.id,
          userId: r.userId,
          channel: r.channel as 'email' | 'sms',
          destinationHash: r.destinationHash,
          codeHash: r.codeHash,
          codeSalt: r.codeSalt,
          attempts: r.attempts,
          maxAttempts: r.maxAttempts,
          status: r.status as PasswordRecoveryCodeRecord['status'],
          resetTokenHash: r.resetTokenHash ?? undefined,
          expiresAt: r.expiresAt,
          resetExpiresAt: r.resetExpiresAt ?? undefined,
          createdAt: r.createdAt,
          consumedAt: r.consumedAt ?? undefined,
          ipAddress: r.ipAddress ?? undefined,
        };
      }
    } else {
      record =
        cols.passwordRecoveryCodes.find(
          (r) => r.destinationHash === destHash && r.status === 'pending'
        ) || null;
    }

    if (!record) {
      rateLimiter.recordFailure(rlKeys);
      return res.status(400).json({ error: 'Invalid or expired verification code.' });
    }

    if (Date.parse(record.expiresAt) <= Date.now()) {
      record.status = 'expired';
      const mem = cols.passwordRecoveryCodes.find((r) => r.id === record!.id);
      if (mem) mem.status = 'expired';
      if (usePostgres()) {
        await db
          .update(passwordRecoveryCodes)
          .set({ status: 'expired' })
          .where(eq(passwordRecoveryCodes.id, record.id));
      }
      storeSaver();
      return res.status(400).json({ error: 'This verification code has expired. Please request a new one.' });
    }

    if (record.attempts >= record.maxAttempts) {
      record.status = 'invalidated';
      const mem = cols.passwordRecoveryCodes.find((r) => r.id === record!.id);
      if (mem) mem.status = 'invalidated';
      if (usePostgres()) {
        await db
          .update(passwordRecoveryCodes)
          .set({ status: 'invalidated' })
          .where(eq(passwordRecoveryCodes.id, record.id));
      }
      storeSaver();
      return res.status(429).json({ error: 'Too many invalid attempts. Please request a new code.' });
    }

    const ok = verifyOtpCode(rawCode, record.codeHash, record.codeSalt);
    if (!ok) {
      const nextAttempts = record.attempts + 1;
      const nextStatus = nextAttempts >= record.maxAttempts ? 'invalidated' : 'pending';
      const mem = cols.passwordRecoveryCodes.find((r) => r.id === record!.id);
      if (mem) {
        mem.attempts = nextAttempts;
        mem.status = nextStatus;
      }
      if (usePostgres()) {
        await db
          .update(passwordRecoveryCodes)
          .set({ attempts: nextAttempts, status: nextStatus })
          .where(eq(passwordRecoveryCodes.id, record.id));
      }
      storeSaver();
      rateLimiter.recordFailure(rlKeys);
      return res.status(400).json({
        error:
          nextStatus === 'invalidated'
            ? 'Too many invalid attempts. Please request a new verification code.'
            : 'Invalid or expired verification code.',
      });
    }

    // Issue single-use short-lived reset token (only its SHA-256 hash is stored)
    const rawResetToken = generateSecureToken();
    const resetTokenHash = sha256Hex(rawResetToken);
    const resetExpiresAt = new Date(Date.now() + DEFAULT_RESET_TOKEN_TTL_MS).toISOString();

    const mem = cols.passwordRecoveryCodes.find((r) => r.id === record!.id);
    if (mem) {
      mem.status = 'verified';
      mem.resetTokenHash = resetTokenHash;
      mem.resetExpiresAt = resetExpiresAt;
    }
    if (usePostgres()) {
      await db
        .update(passwordRecoveryCodes)
        .set({
          status: 'verified',
          resetTokenHash,
          resetExpiresAt,
        })
        .where(eq(passwordRecoveryCodes.id, record.id));
    }
    storeSaver();
    if (usePostgres()) await flushStore();
    rateLimiter.recordSuccess(rlKeys);

    res.json({ ok: true, resetToken: rawResetToken });
  });

  app.post('/api/v1/auth/recovery/reset', async (req, res) => {
    const ip = getClientIp(req);
    const { resetToken, newPassword, confirmPassword } = (req.body || {}) as {
      resetToken?: string;
      newPassword?: string;
      confirmPassword?: string;
    };

    const rawResetToken = (resetToken || '').trim();
    if (!rawResetToken || rawResetToken.length < 20) {
      return res.status(400).json({ error: 'Invalid or missing password reset token.' });
    }
    if (!newPassword || !confirmPassword) {
      return res.status(400).json({ error: 'New password and confirmation are required.' });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'New password and confirmation do not match.' });
    }
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }

    const resetTokenHash = sha256Hex(rawResetToken);
    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    let record: PasswordRecoveryCodeRecord | null = null;

    if (usePostgres()) {
      const rows = await db
        .select()
        .from(passwordRecoveryCodes)
        .where(
          and(
            eq(passwordRecoveryCodes.resetTokenHash, resetTokenHash),
            eq(passwordRecoveryCodes.status, 'verified')
          )
        )
        .limit(1);
      const r = rows[0];
      if (r) {
        record = {
          id: r.id,
          userId: r.userId,
          channel: r.channel as 'email' | 'sms',
          destinationHash: r.destinationHash,
          codeHash: r.codeHash,
          codeSalt: r.codeSalt,
          attempts: r.attempts,
          maxAttempts: r.maxAttempts,
          status: r.status as PasswordRecoveryCodeRecord['status'],
          resetTokenHash: r.resetTokenHash ?? undefined,
          expiresAt: r.expiresAt,
          resetExpiresAt: r.resetExpiresAt ?? undefined,
          createdAt: r.createdAt,
          consumedAt: r.consumedAt ?? undefined,
          ipAddress: r.ipAddress ?? undefined,
        };
      }
    } else {
      record =
        cols.passwordRecoveryCodes.find(
          (r) => r.resetTokenHash === resetTokenHash && r.status === 'verified'
        ) || null;
    }

    if (!record || !record.resetExpiresAt || Date.parse(record.resetExpiresAt) <= Date.now()) {
      return res.status(400).json({ error: 'This password reset session has expired or already been used.' });
    }

    let user = cols.authUsers.find((u) => u.id === record!.userId) || null;
    if (usePostgres()) {
      const dbUser = await loadAuthUserByIdFromPostgres(record.userId);
      if (dbUser) {
        user = dbUser;
        await refreshUserFromDb(dbUser);
      }
    }
    if (!user || user.status !== 'active') {
      return res.status(400).json({ error: 'Account is not eligible for password reset.' });
    }

    const { passwordHash, passwordSalt } = hashPassword(newPassword);
    const nowIso = new Date().toISOString();
    const identity: AuthIdentityRecord = {
      id: `ident_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      userId: user.id,
      provider: 'password',
      providerSubject: user.email.toLowerCase(),
      providerEmail: user.email.toLowerCase(),
      emailVerified: true,
      linkedAt: nowIso,
      lastUsedAt: nowIso,
    };

    try {
      if (usePostgres()) {
        await db.transaction(async (tx) => {
          const consumed = await tx
            .update(passwordRecoveryCodes)
            .set({ status: 'consumed', consumedAt: nowIso })
            .where(
              and(
                eq(passwordRecoveryCodes.id, record!.id),
                eq(passwordRecoveryCodes.status, 'verified')
              )
            )
            .returning({ id: passwordRecoveryCodes.id });
          if (consumed.length === 0) {
            throw new Error('RESET_ALREADY_CONSUMED');
          }
          await tx
            .update(authUsers)
            .set({
              passwordHash,
              passwordSalt,
              passwordSet: true,
              lastLoginAt: nowIso,
              updatedAt: nowIso,
            })
            .where(eq(authUsers.id, user!.id));
          await tx
            .update(authSessions)
            .set({ revokedAt: nowIso })
            .where(eq(authSessions.userId, user!.id));
          await tx
            .insert(authIdentities)
            .values({
              id: identity.id,
              userId: identity.userId,
              provider: 'password',
              providerSubject: identity.providerSubject,
              providerEmail: identity.providerEmail,
              emailVerified: true,
              linkedAt: nowIso,
              lastUsedAt: nowIso,
            })
            .onConflictDoNothing();
        });
      }

      user.passwordHash = passwordHash;
      user.passwordSalt = passwordSalt;
      user.passwordSet = true;
      user.lastLoginAt = nowIso;
      user.updatedAt = nowIso;
      if (usePostgres()) markAuthUserHashFromPostgres(user);

      // Revoke ALL prior sessions
      authService.revokeUserSessions(user.id);

      const mem = cols.passwordRecoveryCodes.find((r) => r.id === record!.id);
      if (mem) {
        mem.status = 'consumed';
        mem.consumedAt = nowIso;
      }
      upsertMemoryIdentity(store, identity);

      const { token: sessionToken, auth } = authService.createSessionForUser(user, user.tenantId, {
        ttlMs: STANDARD_SESSION_TTL_MS,
      });
      auditLogger(user.tenantId, user.name, 'Password reset completed via recovery flow', 'auth', user.id);
      logSecurityEvent('auth.recovery_password_reset', { userId: user.id, ip });
      storeSaver();
      if (usePostgres()) await flushStore();

      setSessionCookie(req, res, sessionToken, STANDARD_SESSION_TTL_MS);
      const tenant = store.tenants.find((t) => t.id === auth.tenantId);
      res.json({
        token: sessionToken,
        user: auth,
        tenant: tenant
          ? { ...tenant, aiActionLimit: getPlanActionLimit(tenant.plan, tenant.aiActionLimit) }
          : undefined,
        redirectTo: 'profile',
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'RESET_ALREADY_CONSUMED') {
        return res.status(409).json({ error: 'This password reset link has already been used.' });
      }
      res.status(500).json({ error: 'Unable to reset password right now.' });
    }
  });

  // ==================== PROFILE SELF-SERVICE (AUTHENTICATED) ====================

  app.post('/api/v1/users/me/phone/request-verification', authService.requireAuth, async (req, res) => {
    const auth = req.auth!;
    const { phone } = (req.body || {}) as { phone?: string };
    const phoneNorm = normalizePhone(phone || '');
    if (!phoneNorm || phoneNorm.replace(/\D/g, '').length < 7) {
      return res.status(400).json({ error: 'Please provide a valid mobile number (include country code, e.g. +2010...).' });
    }

    const smsStatus = getSmsProviderStatus();
    if (!smsStatus.configured && !deps.sendSms) {
      return res.status(503).json({
        error:
          'SMS verification provider is not configured on this server. Configure TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER to verify mobile numbers.',
        deliveryStatus: 'not_configured',
      });
    }

    const ip = getClientIp(req);
    const rlKeys = [`phone_verify:user:${auth.id}`, `phone_verify:ip:${ip}`];
    const rateCheck = rateLimiter.checkKeys(rlKeys);
    if (!rateCheck.allowed) {
      return sendRateLimited(res, rateCheck.retryAfterMs);
    }

    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    const user = cols.authUsers.find((u) => u.id === auth.id);
    if (!user) return res.status(404).json({ error: 'Account not found.' });

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const ttlSec = getRecoveryCodeTtlSeconds();
    const code = generateSixDigitOtp();
    const { codeHash, codeSalt } = hashOtpCode(code);

    const record: PhoneVerificationCodeRecord = {
      id: `pvc_${nowMs}_${crypto.randomBytes(4).toString('hex')}`,
      userId: user.id,
      phone: phoneNorm,
      codeHash,
      codeSalt,
      attempts: 0,
      maxAttempts: MAX_OTP_ATTEMPTS,
      status: 'pending',
      expiresAt: new Date(nowMs + ttlSec * 1000).toISOString(),
      createdAt: nowIso,
    };

    const delivery = await sendSms({
      to: phoneNorm,
      body: `Your MARKA CRM mobile verification code is ${code}. Expires in ${Math.max(1, Math.round(ttlSec / 60))} minutes.`,
    });

    if (!delivery.delivered) {
      return res.status(delivery.status === 'not_configured' ? 503 : 502).json({
        error: delivery.reason || 'Failed to send SMS verification code.',
        deliveryStatus: delivery.status,
      });
    }

    for (const prev of cols.phoneVerificationCodes) {
      if (prev.userId === user.id && prev.status === 'pending') {
        prev.status = 'invalidated';
      }
    }
    cols.phoneVerificationCodes.unshift(record);
    user.phone = phoneNorm;
    user.phoneVerified = false;
    user.updatedAt = nowIso;

    if (usePostgres()) {
      await db.transaction(async (tx) => {
        await tx
          .update(phoneVerificationCodes)
          .set({ status: 'invalidated' })
          .where(and(eq(phoneVerificationCodes.userId, user.id), eq(phoneVerificationCodes.status, 'pending')));
        await tx.insert(phoneVerificationCodes).values({
          id: record.id,
          userId: record.userId,
          phone: record.phone,
          codeHash: record.codeHash,
          codeSalt: record.codeSalt,
          attempts: 0,
          maxAttempts: MAX_OTP_ATTEMPTS,
          status: 'pending',
          expiresAt: record.expiresAt,
          createdAt: record.createdAt,
          verifiedAt: null,
        });
        await tx
          .update(authUsers)
          .set({ phone: phoneNorm, phoneVerified: false, updatedAt: nowIso })
          .where(eq(authUsers.id, user.id));
      });
      markAuthUserHashFromPostgres(user);
    }

    auditLogger(auth.tenantId, auth.name, 'Requested mobile number verification', 'auth', user.id);
    storeSaver();
    if (usePostgres()) await flushStore();

    res.json({ ok: true, phone: phoneNorm, expiresInSeconds: ttlSec });
  });

  app.post('/api/v1/users/me/phone/verify', authService.requireAuth, async (req, res) => {
    const auth = req.auth!;
    const { code } = (req.body || {}) as { code?: string };
    const rawCode = (code || '').trim();
    if (!/^\d{6}$/.test(rawCode)) {
      return res.status(400).json({ error: 'Enter the 6-digit verification code sent via SMS.' });
    }

    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    const user = cols.authUsers.find((u) => u.id === auth.id);
    if (!user) return res.status(404).json({ error: 'Account not found.' });

    let record: PhoneVerificationCodeRecord | null = null;
    if (usePostgres()) {
      const rows = await db
        .select()
        .from(phoneVerificationCodes)
        .where(and(eq(phoneVerificationCodes.userId, user.id), eq(phoneVerificationCodes.status, 'pending')))
        .orderBy(desc(phoneVerificationCodes.createdAt))
        .limit(1);
      const r = rows[0];
      if (r) {
        record = {
          id: r.id,
          userId: r.userId,
          phone: r.phone,
          codeHash: r.codeHash,
          codeSalt: r.codeSalt,
          attempts: r.attempts,
          maxAttempts: r.maxAttempts,
          status: r.status as PhoneVerificationCodeRecord['status'],
          expiresAt: r.expiresAt,
          createdAt: r.createdAt,
          verifiedAt: r.verifiedAt ?? undefined,
        };
      }
    } else {
      record = cols.phoneVerificationCodes.find((r) => r.userId === user.id && r.status === 'pending') || null;
    }

    if (!record) {
      return res.status(400).json({ error: 'No pending mobile verification code found.' });
    }
    if (Date.parse(record.expiresAt) <= Date.now()) {
      const mem = cols.phoneVerificationCodes.find((r) => r.id === record!.id);
      if (mem) mem.status = 'expired';
      if (usePostgres()) {
        await db.update(phoneVerificationCodes).set({ status: 'expired' }).where(eq(phoneVerificationCodes.id, record.id));
      }
      storeSaver();
      return res.status(400).json({ error: 'Verification code expired. Request a new code.' });
    }
    if (record.attempts >= record.maxAttempts) {
      return res.status(429).json({ error: 'Too many invalid attempts. Request a new code.' });
    }

    if (!verifyOtpCode(rawCode, record.codeHash, record.codeSalt)) {
      const nextAttempts = record.attempts + 1;
      const nextStatus = nextAttempts >= record.maxAttempts ? 'invalidated' : 'pending';
      const mem = cols.phoneVerificationCodes.find((r) => r.id === record!.id);
      if (mem) {
        mem.attempts = nextAttempts;
        mem.status = nextStatus;
      }
      if (usePostgres()) {
        await db
          .update(phoneVerificationCodes)
          .set({ attempts: nextAttempts, status: nextStatus })
          .where(eq(phoneVerificationCodes.id, record.id));
      }
      storeSaver();
      return res.status(400).json({ error: 'Invalid verification code.' });
    }

    const nowIso = new Date().toISOString();
    user.phone = record.phone;
    user.phoneVerified = true;
    user.updatedAt = nowIso;

    const teamUser = store.users.find(
      (tu) => (user.teamUserId && tu.id === user.teamUserId) || tu.email.toLowerCase() === user.email.toLowerCase()
    );
    if (teamUser) teamUser.phone = record.phone;

    const mem = cols.phoneVerificationCodes.find((r) => r.id === record!.id);
    if (mem) {
      mem.status = 'verified';
      mem.verifiedAt = nowIso;
    }

    if (usePostgres()) {
      await db.transaction(async (tx) => {
        await tx
          .update(phoneVerificationCodes)
          .set({ status: 'verified', verifiedAt: nowIso })
          .where(eq(phoneVerificationCodes.id, record!.id));
        await tx
          .update(authUsers)
          .set({ phone: record!.phone, phoneVerified: true, updatedAt: nowIso })
          .where(eq(authUsers.id, user.id));
      });
      markAuthUserHashFromPostgres(user);
    }

    auditLogger(auth.tenantId, auth.name, 'Verified mobile number', 'auth', user.id);
    storeSaver();
    if (usePostgres()) await flushStore();

    const allowedTenants = authService.resolveAllowedTenants(store, user);
    res.json({ ok: true, user: toPublicAuthUser(user, allowedTenants) });
  });

  app.post('/api/v1/users/me/link-google', authService.requireAuth, async (req, res) => {
    const auth = req.auth!;
    const { idToken } = (req.body || {}) as { idToken?: string };
    if (!idToken?.trim()) {
      return res.status(400).json({ error: 'Google verification token is required.' });
    }

    let googleIdentity: VerifiedGoogleIdentity;
    try {
      googleIdentity = await verifyGoogle(idToken);
    } catch (err) {
      return res.status(401).json({
        error: err instanceof Error ? err.message : 'Google verification failed.',
      });
    }

    if (googleIdentity.email.trim().toLowerCase() !== auth.email.trim().toLowerCase()) {
      return res.status(403).json({
        error: `Please select the Google account matching your CRM email (${auth.email}).`,
      });
    }

    const store = storeGetter();
    const cols = ensureOnboardingCollections(store);
    const user = cols.authUsers.find((u) => u.id === auth.id);
    if (!user) return res.status(404).json({ error: 'Account not found.' });

    try {
      const existingByUid = usePostgres()
        ? await loadAuthUserByGoogleUidFromPostgres(googleIdentity.uid)
        : cols.authUsers.find((u) => u.firebaseUid === googleIdentity.uid) || null;
      if (existingByUid && existingByUid.id !== user.id) {
        return res.status(409).json({
          error: 'This Google account is already linked to another CRM user.',
        });
      }

      const nowIso = new Date().toISOString();
      user.firebaseUid = googleIdentity.uid;
      user.updatedAt = nowIso;

      const identity: AuthIdentityRecord = {
        id: `ident_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        userId: user.id,
        provider: 'google',
        providerSubject: googleIdentity.uid,
        providerEmail: googleIdentity.email.toLowerCase(),
        emailVerified: true,
        linkedAt: nowIso,
        lastUsedAt: nowIso,
      };
      upsertMemoryIdentity(store, identity);

      if (usePostgres()) {
        await db.transaction(async (tx) => {
          await tx
            .update(authUsers)
            .set({ firebaseUid: googleIdentity.uid, updatedAt: nowIso })
            .where(eq(authUsers.id, user.id));
          await tx
            .insert(authIdentities)
            .values({
              id: identity.id,
              userId: identity.userId,
              provider: 'google',
              providerSubject: identity.providerSubject,
              providerEmail: identity.providerEmail,
              emailVerified: true,
              linkedAt: nowIso,
              lastUsedAt: nowIso,
            })
            .onConflictDoUpdate({
              target: [authIdentities.userId, authIdentities.provider],
              set: {
                providerSubject: identity.providerSubject,
                providerEmail: identity.providerEmail,
                lastUsedAt: nowIso,
              },
            });
        });
        markAuthUserHashFromPostgres(user);
      }

      auditLogger(auth.tenantId, auth.name, 'Linked Google Sign-In identity', 'auth', user.id);
      storeSaver();
      if (usePostgres()) await flushStore();

      res.json({
        ok: true,
        authProviders: getUserAuthProviders(store, user.id),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to link Google identity.' });
    }
  });

  app.post(
    '/api/v1/settings/email/test',
    authService.requireAuth,
    authService.requirePermission('settings:manage'),
    async (req, res) => {
      const auth = req.auth!;
      const { sendTest } = (req.body || {}) as { sendTest?: boolean };
      try {
        const verification = await verifyEmailTransport();
        if (!verification.ok || !sendTest) {
          return res.status(verification.configured ? 200 : 400).json({
            ...verification,
            testedSend: false,
          });
        }

        const safeEmail = auth.email
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
        const safeProvider = String(verification.provider)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');

        const delivery = await sendEmail({
          to: auth.email,
          subject: 'MARKA CRM — SMTP / Email Delivery Test',
          text: `This is a configuration verification message sent to ${auth.email} via ${verification.provider}.`,
          html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;color:#1C1B2E;background:#FFFCF4;border:1px solid #D6CBB3;border-radius:10px;padding:24px;"><h2 style="margin:0 0 10px;font-size:18px;">Email Delivery Verified</h2><p style="margin:0;font-size:13px;line-height:1.6;">MARKA CRM successfully delivered this test message to <strong>${safeEmail}</strong> using provider <strong>${safeProvider}</strong>.</p></div>`,
        });

        auditLogger(
          auth.tenantId,
          auth.name,
          `Tested email delivery via ${verification.provider} [${delivery.status}]`,
          'settings_email',
          auth.id
        );
        storeSaver();
        if (usePostgres()) await flushStore();

        res.status(delivery.delivered ? 200 : 502).json({
          ...verification,
          testedSend: true,
          delivery,
        });
      } catch (err) {
        res.status(500).json({
          ok: false,
          configured: false,
          testedSend: false,
          error: err instanceof Error ? err.message : 'Email delivery verification failed.',
        });
      }
    }
  );
}
