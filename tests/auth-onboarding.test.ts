import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { createAuthRateLimiter, hashPassword } from '../server/auth.ts';
import { createCrmApp } from '../server/createApp.ts';
import { createSeedData } from '../server/seed.ts';
import { getEmailProviderStatus, resolveSmtpConfig, type EmailMessage, type SmsMessage } from '../server/authDelivery.ts';
import type { VerifiedGoogleIdentity } from '../server/googleIdentity.ts';
import type { AppStoreData, AuthUserRecord } from '../src/types.ts';

interface SentEmail extends EmailMessage {
  at: string;
}

interface SentSms extends SmsMessage {
  at: string;
}

async function setupTestHarness(options?: {
  googleTokens?: Record<string, VerifiedGoogleIdentity>;
}) {
  const store: AppStoreData = createSeedData();
  const tenantId = store.tenants[0].id;
  const allTenantIds = store.tenants.map((t) => t.id);
  const { passwordHash, passwordSalt } = hashPassword('RootOwnerPass!2026');
  const now = new Date().toISOString();

  const rootOwner: AuthUserRecord = {
    id: 'auth_root_1',
    email: 'owner@marka.test',
    name: 'Root Owner',
    passwordHash,
    passwordSalt,
    passwordSet: true,
    role: 'Owner',
    actorRole: 'owner',
    tenantId,
    allowedTenantIds: allTenantIds,
    platformScope: 'platform',
    status: 'active',
    activatedAt: now,
    createdAt: now,
    updatedAt: now,
  };

  store.authUsers = [rootOwner];
  store.authIdentities = [];
  store.userInvitations = [];
  store.passwordRecoveryCodes = [];
  store.phoneVerificationCodes = [];
  store.authSessions = [];
  store.authBootstrap = {
    locked: true,
    claimedAt: now,
    rootOwnerUserId: rootOwner.id,
  };

  const sentEmails: SentEmail[] = [];
  const sentSms: SentSms[] = [];
  const googleTokens: Record<string, VerifiedGoogleIdentity> = { ...(options?.googleTokens || {}) };

  const rateLimiter = createAuthRateLimiter({
    maxFreeAttempts: 50,
    baseCooldownMs: 1_000,
    maxCooldownMs: 5_000,
    windowResetMs: 60_000,
  });

  const { app } = createCrmApp({
    getStore: () => store,
    saveStore: () => {},
    addAuditLog: () => {},
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    nodeEnv: 'test',
    rateLimiter,
    googleConfiguredOverride: true,
    verifyGoogleIdToken: async (idToken: string) => {
      const match = googleTokens[idToken];
      if (!match) throw new Error('Invalid Google token');
      return match;
    },
    sendEmail: async (msg) => {
      sentEmails.push({ ...msg, at: new Date().toISOString() });
      return { delivered: true, provider: 'resend', status: 'sent' };
    },
    sendSms: async (msg) => {
      sentSms.push({ ...msg, at: new Date().toISOString() });
      return { delivered: true, provider: 'twilio', status: 'sent' };
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function req(
    method: string,
    path: string,
    body?: unknown,
    token?: string
  ): Promise<{ status: number; json: any; headers: Headers }> {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, headers: res.headers };
  }

  return {
    store,
    tenantId,
    rootOwner,
    sentEmails,
    sentSms,
    googleTokens,
    req,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function extractTokenFromUrl(activationUrl: string): string {
  const url = new URL(activationUrl);
  const tok = url.searchParams.get('token');
  assert.ok(tok, `Expected token query param in ${activationUrl}`);
  return tok;
}

function extractSixDigitCode(text: string): string {
  const m = text.match(/\b(\d{6})\b/);
  assert.ok(m, `Expected 6-digit OTP in: ${text}`);
  return m[1];
}

test('invitation-only enforcement: blocks unregistered Google users and exposes provider status', async () => {
  const ctx = await setupTestHarness({
    googleTokens: {
      'tok-stranger': {
        uid: 'google-uid-stranger',
        email: 'stranger@gmail.com',
        emailVerified: true,
        displayName: 'Stranger',
      },
    },
  });

  try {
    const statusRes = await ctx.req('GET', '/api/v1/auth/providers/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.googleSignInEnabled, true);

    const signupRes = await ctx.req('POST', '/api/v1/auth/register', {
      email: 'stranger@gmail.com',
      password: 'StrongPassword!123',
      name: 'Stranger',
    });
    assert.equal(signupRes.status, 404);

    const googleRes = await ctx.req('POST', '/api/v1/auth/google', { idToken: 'tok-stranger' });
    assert.equal(googleRes.status, 403);
    assert.match(googleRes.json.error, /invitation only/i);
    assert.equal(ctx.store.authUsers?.length, 1);
  } finally {
    await ctx.close();
  }
});

test('full invitation -> activation with password -> single-use -> rememberMe TTL -> status/reset lifecycle', async () => {
  const ctx = await setupTestHarness();

  try {
    // 1. Login as Root Owner
    const loginRes = await ctx.req('POST', '/api/v1/auth/login', {
      email: 'owner@marka.test',
      password: 'RootOwnerPass!2026',
    });
    assert.equal(loginRes.status, 200);
    const ownerToken: string = loginRes.json.token;

    // 2. Invite an Agent (starts as pending_activation / invited)
    const inviteRes = await ctx.req(
      'POST',
      '/api/v1/users/invite',
      {
        name: 'Sara Agent',
        email: 'sara.agent@marka.test',
        phone: '+201012345678',
        role: 'Agent',
      },
      ownerToken
    );
    assert.equal(inviteRes.status, 201);
    assert.equal(inviteRes.json.user.status, 'invited');
    assert.equal(inviteRes.json.authAccount.status, 'pending_activation');
    assert.equal(inviteRes.json.authAccount.passwordSet, false);
    assert.equal(ctx.sentEmails.length, 1);
    assert.equal(ctx.sentEmails[0].to, 'sara.agent@marka.test');

    const firstToken = extractTokenFromUrl(inviteRes.json.activationUrl);
    const invitedUserId: string = inviteRes.json.user.id;

    // 3. Pending user CANNOT log in via password before activation
    const blockedLogin = await ctx.req('POST', '/api/v1/auth/login', {
      email: 'sara.agent@marka.test',
      password: 'AnyPassword!123',
    });
    assert.equal(blockedLogin.status, 403);
    assert.match(blockedLogin.json.error, /not been activated/i);

    // 4. Cannot force pending user active via status endpoint
    const blockedStatus = await ctx.req(
      'PATCH',
      `/api/v1/users/${invitedUserId}/status`,
      { status: 'active' },
      ownerToken
    );
    assert.equal(blockedStatus.status, 409);

    // 5. Revoke and resend invitation
    const revokeRes = await ctx.req('POST', `/api/v1/users/${invitedUserId}/invite/revoke`, {}, ownerToken);
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.json.revokedCount, 1);

    const inspectRevoked = await ctx.req(
      'GET',
      `/api/v1/auth/invitations/inspect?token=${encodeURIComponent(firstToken)}`
    );
    assert.equal(inspectRevoked.status, 200);
    assert.equal(inspectRevoked.json.valid, false);
    assert.equal(inspectRevoked.json.reason, 'revoked');

    const resendRes = await ctx.req('POST', `/api/v1/users/${invitedUserId}/invite/resend`, {}, ownerToken);
    assert.equal(resendRes.status, 200);
    const activeToken = extractTokenFromUrl(resendRes.json.activationUrl);
    assert.notEqual(activeToken, firstToken);

    // 6. Inspect valid invitation
    const inspectOk = await ctx.req(
      'GET',
      `/api/v1/auth/invitations/inspect?token=${encodeURIComponent(activeToken)}`
    );
    assert.equal(inspectOk.status, 200);
    assert.equal(inspectOk.json.valid, true);
    assert.equal(inspectOk.json.email, 'sara.agent@marka.test');
    assert.equal(inspectOk.json.role, 'Agent');

    // 7. Activate with password -> returns session & redirectTo: 'profile'
    const activateRes = await ctx.req('POST', '/api/v1/auth/invitations/activate-password', {
      token: activeToken,
      password: 'SaraStrongPass!2026',
      confirmPassword: 'SaraStrongPass!2026',
    });
    assert.equal(activateRes.status, 200);
    assert.equal(activateRes.json.redirectTo, 'profile');
    assert.equal(activateRes.json.user.status, 'active');
    assert.equal(activateRes.json.user.passwordSet, true);
    const saraSessionToken: string = activateRes.json.token;

    // 8. Token is single-use: second activation attempt must fail
    const reuseRes = await ctx.req('POST', '/api/v1/auth/invitations/activate-password', {
      token: activeToken,
      password: 'OtherPassword!2026',
      confirmPassword: 'OtherPassword!2026',
    });
    assert.equal(reuseRes.status, 400);

    // 9. RBAC: Agent cannot invite users
    const agentInviteAttempt = await ctx.req(
      'POST',
      '/api/v1/users/invite',
      { name: 'Hacker', email: 'hacker@marka.test', role: 'Admin' },
      saraSessionToken
    );
    assert.equal(agentInviteAttempt.status, 403);

    // 10. Remember Me extends session TTL to ~30 days vs standard 24h
    const standardLogin = await ctx.req('POST', '/api/v1/auth/login', {
      email: 'sara.agent@marka.test',
      password: 'SaraStrongPass!2026',
      rememberMe: false,
    });
    assert.equal(standardLogin.status, 200);
    const rememberLogin = await ctx.req('POST', '/api/v1/auth/login', {
      email: 'sara.agent@marka.test',
      password: 'SaraStrongPass!2026',
      rememberMe: true,
    });
    assert.equal(rememberLogin.status, 200);
    const stdSession = ctx.store.authSessions!.find((s) => s.id === standardLogin.json.user.sessionId)!;
    const remSession = ctx.store.authSessions!.find((s) => s.id === rememberLogin.json.user.sessionId)!;
    const stdTtl = Date.parse(stdSession.expiresAt) - Date.parse(stdSession.createdAt);
    const remTtl = Date.parse(remSession.expiresAt) - Date.parse(remSession.createdAt);
    assert.ok(stdTtl <= 25 * 60 * 60 * 1000 && stdTtl >= 23 * 60 * 60 * 1000);
    assert.ok(remTtl >= 29 * 24 * 60 * 60 * 1000);

    // 11. Deactivating user revokes active sessions immediately
    const disableRes = await ctx.req(
      'PATCH',
      `/api/v1/users/${invitedUserId}/status`,
      { status: 'disabled' },
      ownerToken
    );
    assert.equal(disableRes.status, 200);
    const afterDisableMe = await ctx.req('GET', '/api/v1/users/me', undefined, rememberLogin.json.token);
    assert.equal(afterDisableMe.status, 401);

    // 12. Root Owner cannot be disabled or reset
    const rootAuth = ctx.store.users.find((u) => u.email.toLowerCase() === 'owner@marka.test');
    if (rootAuth) {
      const protectRes = await ctx.req(
        'PATCH',
        `/api/v1/users/${rootAuth.id}/status`,
        { status: 'disabled' },
        ownerToken
      );
      assert.equal(protectRes.status, 403);
    }

    // 13. Reset Activation Invitation moves user back to pending_activation
    const resetInvRes = await ctx.req('POST', `/api/v1/users/${invitedUserId}/invite/reset`, {}, ownerToken);
    assert.equal(resetInvRes.status, 200);
    assert.equal(resetInvRes.json.authAccount.status, 'pending_activation');
    assert.equal(resetInvRes.json.authAccount.passwordSet, false);
  } finally {
    await ctx.close();
  }
});

test('Google activation enforces strict email match, allows setting password later, and supports Google linking', async () => {
  const ctx = await setupTestHarness({
    googleTokens: {
      'tok-mismatch': {
        uid: 'g-uid-wrong',
        email: 'wrong@gmail.com',
        emailVerified: true,
        displayName: 'Wrong Account',
      },
      'tok-match': {
        uid: 'g-uid-nadia',
        email: 'Nadia.Manager@marka.test',
        emailVerified: true,
        displayName: 'Nadia Manager',
      },
      'tok-other-google': {
        uid: 'g-uid-other',
        email: 'tarek.admin@marka.test',
        emailVerified: true,
        displayName: 'Tarek Admin',
      },
    },
  });

  try {
    const ownerLogin = await ctx.req('POST', '/api/v1/auth/login', {
      email: 'owner@marka.test',
      password: 'RootOwnerPass!2026',
    });
    const ownerToken: string = ownerLogin.json.token;

    // Invite Nadia (Manager)
    const inviteNadia = await ctx.req(
      'POST',
      '/api/v1/users/invite',
      { name: 'Nadia Manager', email: 'nadia.manager@marka.test', role: 'Manager' },
      ownerToken
    );
    assert.equal(inviteNadia.status, 201);
    const nadiaInviteToken = extractTokenFromUrl(inviteNadia.json.activationUrl);

    // Mismatched Google email is rejected with 403
    const mismatchRes = await ctx.req('POST', '/api/v1/auth/invitations/activate-google', {
      token: nadiaInviteToken,
      idToken: 'tok-mismatch',
    });
    assert.equal(mismatchRes.status, 403);

    // Matching case-insensitive Google email activates Nadia
    const matchRes = await ctx.req('POST', '/api/v1/auth/invitations/activate-google', {
      token: nadiaInviteToken,
      idToken: 'tok-match',
    });
    assert.equal(matchRes.status, 200);
    assert.equal(matchRes.json.redirectTo, 'profile');
    assert.equal(matchRes.json.user.passwordSet, false);
    const nadiaToken: string = matchRes.json.token;

    // Google Sign-In works for activated Nadia
    const googleSignIn = await ctx.req('POST', '/api/v1/auth/google', {
      idToken: 'tok-match',
      rememberMe: true,
    });
    assert.equal(googleSignIn.status, 200);

    // Google-activated Nadia can set an initial password without currentPassword
    const setPwRes = await ctx.req(
      'POST',
      '/api/v1/users/me/change-password',
      { newPassword: 'NadiaNewPassword!2026', confirmPassword: 'NadiaNewPassword!2026' },
      nadiaToken
    );
    assert.equal(setPwRes.status, 200);
    assert.equal(setPwRes.json.requireRelogin, true);

    // Prior session is revoked; password login now succeeds
    const oldMe = await ctx.req('GET', '/api/v1/users/me', undefined, nadiaToken);
    assert.equal(oldMe.status, 401);

    const pwLogin = await ctx.req('POST', '/api/v1/auth/login', {
      email: 'nadia.manager@marka.test',
      password: 'NadiaNewPassword!2026',
    });
    assert.equal(pwLogin.status, 200);

    // Invite & activate Tarek Admin with password, then test Business Admin hierarchy constraint and Google linking
    const inviteTarek = await ctx.req(
      'POST',
      '/api/v1/users/invite',
      { name: 'Tarek Admin', email: 'tarek.admin@marka.test', role: 'Admin' },
      ownerToken
    );
    const tarekToken = extractTokenFromUrl(inviteTarek.json.activationUrl);
    const tarekAct = await ctx.req('POST', '/api/v1/auth/invitations/activate-password', {
      token: tarekToken,
      password: 'TarekPassword!2026',
      confirmPassword: 'TarekPassword!2026',
    });
    assert.equal(tarekAct.status, 200);
    const tarekSession: string = tarekAct.json.token;

    // Business Admin cannot invite Owner or Admin
    const baInviteAdmin = await ctx.req(
      'POST',
      '/api/v1/users/invite',
      { name: 'Blocked Admin', email: 'blocked@marka.test', role: 'Admin' },
      tarekSession
    );
    assert.equal(baInviteAdmin.status, 403);

    // Link mismatched Google account fails
    const badLink = await ctx.req('POST', '/api/v1/users/me/link-google', { idToken: 'tok-mismatch' }, tarekSession);
    assert.equal(badLink.status, 403);

    // Link matching Google account succeeds
    const goodLink = await ctx.req('POST', '/api/v1/users/me/link-google', { idToken: 'tok-other-google' }, tarekSession);
    assert.equal(goodLink.status, 200);
    assert.ok(goodLink.json.authProviders.includes('google'));
    assert.ok(goodLink.json.authProviders.includes('password'));
  } finally {
    await ctx.close();
  }
});

test('password recovery anti-enumeration, OTP attempt limit, SMS phone verification, and session revocation', async () => {
  const ctx = await setupTestHarness();

  try {
    const ownerLogin = await ctx.req('POST', '/api/v1/auth/login', {
      email: 'owner@marka.test',
      password: 'RootOwnerPass!2026',
    });
    const ownerToken: string = ownerLogin.json.token;

    // 1. Unknown email gets generic 200 without sending email
    const unknownReq = await ctx.req('POST', '/api/v1/auth/recovery/request', {
      identifier: 'nobody@marka.test',
      channel: 'email',
    });
    assert.equal(unknownReq.status, 200);
    assert.equal(ctx.sentEmails.length, 0);

    // 2. Active user email recovery sends 6-digit OTP
    const knownReq = await ctx.req('POST', '/api/v1/auth/recovery/request', {
      identifier: 'owner@marka.test',
      channel: 'email',
    });
    assert.equal(knownReq.status, 200);
    assert.equal(knownReq.json.message, unknownReq.json.message);
    assert.equal(ctx.sentEmails.length, 1);

    const emailCode = extractSixDigitCode(ctx.sentEmails[0].text);

    // 3. Five wrong OTP guesses lock out the code
    for (let i = 0; i < 4; i++) {
      const badVerify = await ctx.req('POST', '/api/v1/auth/recovery/verify', {
        identifier: 'owner@marka.test',
        code: '000000',
      });
      assert.equal(badVerify.status, 400);
    }
    const fifthVerify = await ctx.req('POST', '/api/v1/auth/recovery/verify', {
      identifier: 'owner@marka.test',
      code: '000000',
    });
    assert.equal(fifthVerify.status, 400);
    assert.match(fifthVerify.json.error, /Too many invalid attempts/i);

    // Even valid code fails after lockout
    const afterLockout = await ctx.req('POST', '/api/v1/auth/recovery/verify', {
      identifier: 'owner@marka.test',
      code: emailCode,
    });
    assert.equal(afterLockout.status, 400);

    // 4. Bypass cooldown timestamp in test store to request a fresh email OTP and reset password
    for (const rec of ctx.store.passwordRecoveryCodes || []) {
      rec.createdAt = new Date(Date.now() - 120_000).toISOString();
    }
    const secondReq = await ctx.req('POST', '/api/v1/auth/recovery/request', {
      identifier: 'owner@marka.test',
      channel: 'email',
    });
    assert.equal(secondReq.status, 200);
    assert.equal(ctx.sentEmails.length, 2);
    const freshEmailCode = extractSixDigitCode(ctx.sentEmails[1].text);

    const verifyOk = await ctx.req('POST', '/api/v1/auth/recovery/verify', {
      identifier: 'owner@marka.test',
      code: freshEmailCode,
    });
    assert.equal(verifyOk.status, 200);
    assert.ok(verifyOk.json.resetToken);

    const resetOk = await ctx.req('POST', '/api/v1/auth/recovery/reset', {
      resetToken: verifyOk.json.resetToken,
      newPassword: 'ResetOwnerPass!2026',
      confirmPassword: 'ResetOwnerPass!2026',
    });
    assert.equal(resetOk.status, 200);
    assert.equal(resetOk.json.redirectTo, 'profile');
    const newOwnerToken: string = resetOk.json.token;

    // Prior session must be revoked!
    const oldSessionCheck = await ctx.req('GET', '/api/v1/users/me', undefined, ownerToken);
    assert.equal(oldSessionCheck.status, 401);

    // Reset token is single-use
    const reuseReset = await ctx.req('POST', '/api/v1/auth/recovery/reset', {
      resetToken: verifyOk.json.resetToken,
      newPassword: 'AnotherPass!2026',
      confirmPassword: 'AnotherPass!2026',
    });
    assert.equal(reuseReset.status, 400);

    // 5. Mobile number verification & SMS recovery
    const unverifiedSmsRecovery = await ctx.req('POST', '/api/v1/auth/recovery/request', {
      identifier: '+201099887766',
      channel: 'sms',
    });
    assert.equal(unverifiedSmsRecovery.status, 200);
    assert.equal(ctx.sentSms.length, 0);

    const reqPhoneOtp = await ctx.req(
      'POST',
      '/api/v1/users/me/phone/request-verification',
      { phone: '+201099887766' },
      newOwnerToken
    );
    assert.equal(reqPhoneOtp.status, 200);
    assert.equal(ctx.sentSms.length, 1);
    const phoneOtp = extractSixDigitCode(ctx.sentSms[0].body);

    const verifyPhoneRes = await ctx.req(
      'POST',
      '/api/v1/users/me/phone/verify',
      { code: phoneOtp },
      newOwnerToken
    );
    assert.equal(verifyPhoneRes.status, 200);
    assert.equal(verifyPhoneRes.json.user.phoneVerified, true);

    // Clear cooldown so SMS recovery triggers immediately
    for (const rec of ctx.store.passwordRecoveryCodes || []) {
      rec.createdAt = new Date(Date.now() - 120_000).toISOString();
    }
    const smsRecoveryReq = await ctx.req('POST', '/api/v1/auth/recovery/request', {
      identifier: '+201099887766',
      channel: 'sms',
    });
    assert.equal(smsRecoveryReq.status, 200);
    assert.equal(ctx.sentSms.length, 2);
    const smsCode = extractSixDigitCode(ctx.sentSms[1].body);

    const verifySmsRec = await ctx.req('POST', '/api/v1/auth/recovery/verify', {
      identifier: '+201099887766',
      code: smsCode,
    });
    assert.equal(verifySmsRec.status, 200);

    const resetViaSms = await ctx.req('POST', '/api/v1/auth/recovery/reset', {
      resetToken: verifySmsRec.json.resetToken,
      newPassword: 'SmsResetPass!2026',
      confirmPassword: 'SmsResetPass!2026',
    });
    assert.equal(resetViaSms.status, 200);

    const finalLogin = await ctx.req('POST', '/api/v1/auth/login', {
      email: 'owner@marka.test',
      password: 'SmsResetPass!2026',
    });
    assert.equal(finalLogin.status, 200);
  } finally {
    await ctx.close();
  }
});

test('SMTP provider detection supports Namecheap/Hetzner config, rejects half-configured creds, and protects /settings/email/test', async () => {
  const savedEnv = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    SENDGRID_API_KEY: process.env.SENDGRID_API_KEY,
    AUTH_EMAIL_WEBHOOK_URL: process.env.AUTH_EMAIL_WEBHOOK_URL,
    AUTH_EMAIL_FROM: process.env.AUTH_EMAIL_FROM,
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_SECURE: process.env.SMTP_SECURE,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
    SMTP_FROM: process.env.SMTP_FROM,
  };

  try {
    delete process.env.RESEND_API_KEY;
    delete process.env.SENDGRID_API_KEY;
    delete process.env.AUTH_EMAIL_WEBHOOK_URL;
    delete process.env.AUTH_EMAIL_FROM;
    delete process.env.SMTP_FROM;

    // 1. Complete Namecheap Private Email SMTP configuration with SMTP_USER email fallback
    process.env.SMTP_HOST = 'mail.privateemail.com';
    process.env.SMTP_PORT = '587';
    delete process.env.SMTP_SECURE;
    process.env.SMTP_USER = 'noreply@example-domain.com';
    process.env.SMTP_PASS = 'mailbox-app-secret';

    const statusOk = getEmailProviderStatus();
    assert.equal(statusOk.configured, true);
    assert.equal(statusOk.provider, 'smtp');

    const cfg = resolveSmtpConfig();
    assert.ok(cfg);
    assert.equal(cfg.host, 'mail.privateemail.com');
    assert.equal(cfg.port, 587);
    assert.equal(cfg.secure, false);
    assert.equal(cfg.from, 'noreply@example-domain.com');

    // 2. Port 465 auto-enables TLS secure mode
    process.env.SMTP_PORT = '465';
    const cfg465 = resolveSmtpConfig();
    assert.ok(cfg465);
    assert.equal(cfg465.secure, true);

    // 3. Half-configured credentials (SMTP_USER without SMTP_PASS) must be rejected
    delete process.env.SMTP_PASS;
    const statusPartial = getEmailProviderStatus();
    assert.equal(statusPartial.configured, false);
    assert.equal(statusPartial.provider, 'none');

    // 4. Unauthenticated requests to /api/v1/settings/email/test are rejected
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_USER;
    const ctx = await setupTestHarness();
    try {
      const unauthTest = await ctx.req('POST', '/api/v1/settings/email/test', { sendTest: false });
      assert.equal(unauthTest.status, 401);

      const ownerLogin = await ctx.req('POST', '/api/v1/auth/login', {
        email: 'owner@marka.test',
        password: 'RootOwnerPass!2026',
      });
      const ownerToken: string = ownerLogin.json.token;

      const unconfiguredRes = await ctx.req(
        'POST',
        '/api/v1/settings/email/test',
        { sendTest: false },
        ownerToken
      );
      assert.equal(unconfiguredRes.status, 400);
      assert.equal(unconfiguredRes.json.configured, false);
      assert.equal(unconfiguredRes.json.provider, 'none');
    } finally {
      await ctx.close();
    }
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

