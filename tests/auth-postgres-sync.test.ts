import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { createAuthRateLimiter, createAuthService, hashPassword, verifyPassword } from '../server/auth.ts';
import { createCrmApp } from '../server/createApp.ts';
import { createSeedData } from '../server/seed.ts';
import type { AppStoreData, AuthUserRecord } from '../src/types.ts';

function buildFixtureStore(): AppStoreData {
  const store = createSeedData();
  const tenantId = store.tenants[0].id;
  const allTenantIds = store.tenants.map((t) => t.id);
  const { passwordHash, passwordSalt } = hashPassword('InitialStrongPass!2026');
  const now = new Date().toISOString();

  const rootOwner: AuthUserRecord = {
    id: 'auth_root_test_1',
    email: 'eng.m.mahmoud1997@gmail.com',
    name: 'Mohamed Mahmoud',
    passwordHash,
    passwordSalt,
    role: 'Owner',
    actorRole: 'owner',
    tenantId,
    allowedTenantIds: allTenantIds,
    platformScope: 'platform',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };

  store.authUsers = [rootOwner];
  store.authSessions = [];
  store.authBootstrap = {
    locked: true,
    claimedAt: now,
    rootOwnerUserId: rootOwner.id,
  };
  return store;
}

test('verifyPassword matches direct scryptSync hash and trims hash/salt without trimming password', () => {
  const password = '  ExactSpacePassword!42  ';
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');

  assert.equal(verifyPassword(password, hash, salt), true);
  assert.equal(verifyPassword(password, `  ${hash}\n`, ` ${salt}\t`), true);
  assert.equal(verifyPassword(password.trim(), hash, salt), false);
  assert.equal(verifyPassword('WrongPassword!42', hash, salt), false);
  assert.equal(verifyPassword(password, `${hash.slice(0, 126)}zz`, salt), false);
  assert.equal(verifyPassword(password, hash.slice(0, 127), salt), false);
});

test('authenticateCredentials trims email and prefers active Root Owner row', () => {
  const store = buildFixtureStore();
  const oldPass = hashPassword('OldDisabledPass!2026');
  const rootPass = hashPassword('NewRootOwnerPass!2026');
  const now = new Date().toISOString();

  store.authUsers = [
    {
      ...store.authUsers![0],
      id: 'auth_dup_disabled',
      email: 'ENG.M.MAHMOUD1997@GMAIL.COM',
      passwordHash: oldPass.passwordHash,
      passwordSalt: oldPass.passwordSalt,
      status: 'disabled',
      actorRole: 'editor',
      platformScope: 'tenant',
      role: 'Viewer',
    },
    {
      ...store.authUsers![0],
      id: 'auth_root_active',
      email: ' eng.m.mahmoud1997@gmail.com ',
      passwordHash: rootPass.passwordHash,
      passwordSalt: rootPass.passwordSalt,
      status: 'active',
      actorRole: 'owner',
      platformScope: 'platform',
      role: 'Owner',
      updatedAt: now,
    },
  ];

  const authService = createAuthService({
    getStore: () => store,
    saveStore: () => {},
    sessionSecret: 'a'.repeat(40),
    nodeEnv: 'test',
  });

  const matched = authService.authenticateCredentials('  Eng.M.Mahmoud1997@gmail.com ', 'NewRootOwnerPass!2026');
  assert.ok(matched);
  assert.equal(matched.id, 'auth_root_active');
  assert.equal(authService.authenticateCredentials('eng.m.mahmoud1997@gmail.com', 'OldDisabledPass!2026'), null);
});

test('login returns 401 when password mismatches, 429 after exceeding limit, and 200 after valid credential update', async () => {
  const store = buildFixtureStore();
  const rateLimiter = createAuthRateLimiter({
    maxFreeAttempts: 4,
    baseCooldownMs: 5_000,
    maxCooldownMs: 60_000,
    windowResetMs: 30 * 60_000,
  });

  const { app } = createCrmApp({
    getStore: () => store,
    saveStore: () => {},
    addAuditLog: () => {},
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    nodeEnv: 'test',
    rateLimiter,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const postLogin = async (email: string, password: string) => {
      const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown>, setCookie: res.headers.get('set-cookie') };
    };

    // Attempts 1..4: 401 Invalid email or password.
    for (let i = 1; i <= 4; i += 1) {
      const fail = await postLogin('eng.m.mahmoud1997@gmail.com', `WrongPass#${i}`);
      assert.equal(fail.status, 401);
      assert.equal(fail.body.error, 'Invalid email or password.');
    }

    // Attempt 5: 429 Too many authentication attempts (cooldown triggered after 5th failure check)
    const fifth = await postLogin('eng.m.mahmoud1997@gmail.com', 'WrongPass#5');
    assert.equal(fifth.status, 401);
    const throttled = await postLogin('eng.m.mahmoud1997@gmail.com', 'InitialStrongPass!2026');
    assert.equal(throttled.status, 429);
    assert.equal(throttled.body.error, 'Too many authentication attempts. Please try again later.');

    // Clear rate limit (simulating restart or cooldown expiry) and update credentials
    rateLimiter.clearAll();
    const updatedSalt = crypto.randomBytes(16).toString('hex');
    const updatedHash = crypto.scryptSync('UpdatedPostgresPass!2026', updatedSalt, 64).toString('hex');
    store.authUsers![0].passwordSalt = updatedSalt;
    store.authUsers![0].passwordHash = updatedHash;

    const oldAttempt = await postLogin('eng.m.mahmoud1997@gmail.com', 'InitialStrongPass!2026');
    assert.equal(oldAttempt.status, 401);
    assert.equal(oldAttempt.body.error, 'Invalid email or password.');

    const ok = await postLogin('eng.m.mahmoud1997@gmail.com', 'UpdatedPostgresPass!2026');
    assert.equal(ok.status, 200);
    assert.equal(typeof ok.body.token, 'string');
    assert.ok(ok.setCookie?.includes('ar_session='));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
