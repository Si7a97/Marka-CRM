import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import http from 'node:http';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createAuthService } from '../server/auth.ts';
import { registerGhlRoutes } from '../server/ghl/ghlRoutes.ts';
import {
  linkLocationToTenant,
  listSsoUserBindingsForLocation,
  resetGhlStoreForTests,
  unlinkLocationFromTenant,
  upsertLocationConnection,
} from '../server/ghl/ghlStore.ts';
import { decryptGhlSsoPayload, resetSsoReplayCacheForTests } from '../server/ghl/ghlWorkflows.ts';
import {
  buildClearSessionCookieHeader,
  buildFrameAncestorsCsp,
  buildSessionCookieHeader,
  clearSessionCookie,
  DEFAULT_FRAME_ANCESTORS,
  parseExtraFrameAncestors,
  resolveTrustProxySetting,
  setSessionCookie,
} from '../server/sessionCookie.ts';
import type { AppStoreData, Tenant } from '../src/types.ts';

const TEST_SSO_KEY = 'ghl-sso-test-shared-secret-0123456789';
const TEST_STATE_SECRET = 'test-ghl-sso-state-secret-0123456789abcdef';
const TEST_ENCRYPTION_KEY = 'd'.repeat(64);

function encryptOpenSslSso(payload: Record<string, unknown>, secret = TEST_SSO_KEY): string {
  const salt = crypto.randomBytes(8);
  let dx: Buffer = Buffer.alloc(0);
  let keyed: Buffer = Buffer.alloc(0);
  while (keyed.length < 48) {
    dx = crypto
      .createHash('md5')
      .update(dx)
      .update(Buffer.from(secret, 'utf-8'))
      .update(salt)
      .digest();
    keyed = Buffer.concat([keyed, dx]);
  }
  const key = keyed.subarray(0, 32);
  const iv = keyed.subarray(32, 48);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), 'utf-8')), cipher.final()]);
  return Buffer.concat([Buffer.from('Salted__', 'ascii'), salt, encrypted]).toString('base64');
}

function makeTenant(id: string): Tenant {
  return {
    id,
    name: `Tenant ${id}`,
    slug: id,
    industry: 'SaaS',
    status: 'active',
    plan: 'Growth',
    timezone: 'Africa/Cairo',
    currency: 'EGP',
    createdAt: new Date().toISOString(),
  };
}

function makeEmptyStore(tenants: Tenant[]): AppStoreData {
  return {
    tenants,
    users: [],
    sessions: [],
    contacts: [],
    conversations: [
      {
        id: 'grp_t1',
        tenantId: tenants[0].id,
        externalChatId: '120363000000000001@g.us',
        type: 'group',
        subject: 'VIP Group',
        participantCount: 5,
        status: 'open',
        tags: [],
        unreadCount: 0,
        aiEnabled: false,
        aiPausedByHuman: false,
        lastMessagePreview: 'Hello',
        lastMessageAt: new Date().toISOString(),
      },
    ],
    messages: [],
    notes: [],
    mediaAssets: [],
    leads: [],
    tasks: [],
    pipelines: [],
    stages: [],
    tags: [],
    customFields: [],
    aiAgents: [],
    kbSources: [],
    kbChunks: [],
    workflows: [],
    workflowLogs: [],
    aiLogs: [],
    campaigns: [],
    webhookConfigs: [],
    webhookDeliveries: [],
    auditLogs: [],
    authUsers: [],
    authSessions: [],
  } as unknown as AppStoreData;
}

async function httpJson(
  baseUrl: string,
  method: string,
  path: string,
  options: { body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; data: Record<string, unknown>; setCookie: string | undefined; headers: http.IncomingHttpHeaders }> {
  const url = new URL(path, baseUrl);
  const rawBody = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method,
        headers: {
          ...(rawBody !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(rawBody)) } : {}),
          ...(options.headers || {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          let data: Record<string, unknown> = {};
          try {
            data = JSON.parse(text) as Record<string, unknown>;
          } catch {
            data = { raw: text };
          }
          const rawCookie = res.headers['set-cookie'];
          resolve({
            status: res.statusCode || 0,
            data,
            setCookie: Array.isArray(rawCookie) ? rawCookie[0] : rawCookie,
            headers: res.headers,
          });
        });
      }
    );
    req.on('error', reject);
    if (rawBody !== undefined) req.write(rawBody);
    req.end();
  });
}

describe('Session cookies, trust proxy, and CSP frame-ancestors', () => {
  it('sets CHIPS-compatible Partitioned cookies on HTTPS and Lax cookies on plain HTTP', () => {
    const httpsCookie = buildSessionCookieHeader('tok_123', 3600, true);
    assert.match(httpsCookie, /^ar_session=tok_123;/);
    assert.match(httpsCookie, /\bHttpOnly\b/);
    assert.match(httpsCookie, /\bPath=\/api\/v1\b/);
    assert.match(httpsCookie, /\bMax-Age=3600\b/);
    assert.match(httpsCookie, /\bSameSite=None\b/);
    assert.match(httpsCookie, /\bSecure\b/);
    assert.match(httpsCookie, /\bPartitioned\b/);

    const clearHttps = buildClearSessionCookieHeader(true);
    assert.match(clearHttps, /^ar_session=;/);
    assert.match(clearHttps, /\bHttpOnly\b/);
    assert.match(clearHttps, /\bPath=\/api\/v1\b/);
    assert.match(clearHttps, /\bMax-Age=0\b/);
    assert.match(clearHttps, /\bSameSite=None\b/);
    assert.match(clearHttps, /\bSecure\b/);
    assert.match(clearHttps, /\bPartitioned\b/);

    const httpCookie = buildSessionCookieHeader('tok_123', 3600, false);
    assert.match(httpCookie, /\bSameSite=Lax\b/);
    assert.doesNotMatch(httpCookie, /\bSecure\b/);
    assert.doesNotMatch(httpCookie, /\bPartitioned\b/);

    const clearHttp = buildClearSessionCookieHeader(false);
    assert.match(clearHttp, /\bMax-Age=0\b/);
    assert.match(clearHttp, /\bSameSite=Lax\b/);
    assert.doesNotMatch(clearHttp, /\bSecure\b/);
    assert.doesNotMatch(clearHttp, /\bPartitioned\b/);
  });

  it('resolves TRUST_PROXY safely without enabling unrestricted true', () => {
    assert.equal(resolveTrustProxySetting(undefined), 1);
    assert.equal(resolveTrustProxySetting(''), 1);
    assert.equal(resolveTrustProxySetting('true'), 1);
    assert.equal(resolveTrustProxySetting('false'), false);
    assert.equal(resolveTrustProxySetting('0'), false);
    assert.equal(resolveTrustProxySetting('2'), 2);
    assert.equal(resolveTrustProxySetting('99'), 5);
    assert.equal(resolveTrustProxySetting('loopback'), 'loopback');
    assert.deepEqual(resolveTrustProxySetting('10.0.0.1, 10.0.0.0/8'), ['10.0.0.1', '10.0.0.0/8']);
  });

  it('honors Express trust proxy and ignores forged X-Forwarded-Proto when disabled', async () => {
    const appUntrusted = express();
    appUntrusted.set('trust proxy', false);
    appUntrusted.get('/login', (req, res) => {
      setSessionCookie(req, res, 'abc', 3600_000);
      res.json({ secure: req.secure });
    });
    const srv1 = appUntrusted.listen(0, '127.0.0.1');
    await new Promise((r) => srv1.once('listening', r));
    try {
      const addr = srv1.address() as { port: number };
      const res = await httpJson(`http://127.0.0.1:${addr.port}`, 'GET', '/login', {
        headers: { 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(res.data.secure, false);
      assert.match(res.setCookie || '', /SameSite=Lax/);
      assert.doesNotMatch(res.setCookie || '', /Secure/);
    } finally {
      await new Promise((r) => srv1.close(r));
    }

    const appTrusted = express();
    appTrusted.set('trust proxy', 1);
    appTrusted.get('/login', (req, res) => {
      setSessionCookie(req, res, 'abc', 3600_000);
      res.json({ secure: req.secure });
    });
    appTrusted.get('/logout', (req, res) => {
      clearSessionCookie(req, res);
      res.json({ ok: true });
    });
    const srv2 = appTrusted.listen(0, '127.0.0.1');
    await new Promise((r) => srv2.once('listening', r));
    try {
      const addr = srv2.address() as { port: number };
      const res = await httpJson(`http://127.0.0.1:${addr.port}`, 'GET', '/login', {
        headers: { 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(res.data.secure, true);
      assert.match(res.setCookie || '', /SameSite=None; Secure; Partitioned/);

      const out = await httpJson(`http://127.0.0.1:${addr.port}`, 'GET', '/logout', {
        headers: { 'X-Forwarded-Proto': 'https' },
      });
      assert.match(out.setCookie || '', /Max-Age=0; SameSite=None; Secure; Partitioned/);
    } finally {
      await new Promise((r) => srv2.close(r));
    }
  });

  it('builds safe CSP frame-ancestors policy and rejects unsafe GHL_FRAME_ANCESTORS entries', () => {
    const defaultCsp = buildFrameAncestorsCsp('');
    for (const origin of DEFAULT_FRAME_ANCESTORS) {
      assert.ok(defaultCsp.includes(origin), `expected ${origin} in default CSP`);
    }
    assert.ok(!defaultCsp.includes(' *'));

    const extras = parseExtraFrameAncestors(
      'https://crm.myagency.com, https://*.white-label.example.com, *, http://insecure.example.com, https://*, https://bad.com/path, https://*.com'
    );
    assert.deepEqual(extras, ['https://crm.myagency.com', 'https://*.white-label.example.com']);
    const extended = buildFrameAncestorsCsp('https://crm.myagency.com');
    assert.ok(extended.includes('https://crm.myagency.com'));
  });
});

describe('GHL SSO decryption, exchange, binding, replay protection, and tenant isolation', () => {
  const prevEnv: Record<string, string | undefined> = {};
  let server: http.Server;
  let baseUrl: string;
  let store: AppStoreData;
  let authService: ReturnType<typeof createAuthService>;
  let t1Token: string;
  let t2Token: string;
  let t1UserId: string;

  beforeEach(async () => {
    for (const k of ['GHL_APP_SSO_KEY', 'GHL_STATE_SECRET', 'GHL_TOKEN_ENCRYPTION_KEY', 'NODE_ENV']) {
      prevEnv[k] = process.env[k];
    }
    process.env.GHL_APP_SSO_KEY = TEST_SSO_KEY;
    process.env.GHL_STATE_SECRET = TEST_STATE_SECRET;
    process.env.GHL_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    process.env.NODE_ENV = 'test';

    resetGhlStoreForTests();
    resetSsoReplayCacheForTests();

    const t1 = makeTenant('tenant_1');
    const t2 = makeTenant('tenant_2');
    store = makeEmptyStore([t1, t2]);
    authService = createAuthService({
      getStore: () => store,
      saveStore: () => undefined,
      sessionSecret: TEST_STATE_SECRET,
    });

    const u1 = authService.registerAuthUser({
      email: 'owner1@example.com',
      password: 'StrongPassword#123!',
      name: 'Owner One',
      role: 'Owner',
      actorRole: 'owner',
      tenantId: t1.id,
      allowedTenantIds: [t1.id],
      platformScope: 'tenant',
    });
    const u2 = authService.registerAuthUser({
      email: 'owner2@example.com',
      password: 'StrongPassword#456!',
      name: 'Owner Two',
      role: 'Owner',
      actorRole: 'owner',
      tenantId: t2.id,
      allowedTenantIds: [t2.id],
      platformScope: 'tenant',
    });
    t1UserId = u1.id;
    t1Token = authService.createSessionForUser(u1, t1.id).token;
    t2Token = authService.createSessionForUser(u2, t2.id).token;

    upsertLocationConnection({
      locationId: 'loc_1',
      companyId: 'cmp_1',
      locationName: 'Marka',
      accessToken: 'ghl_access_1',
      status: 'connected',
    });
    linkLocationToTenant({ locationId: 'loc_1', tenantId: t1.id, linkedBy: u1.id });

    upsertLocationConnection({
      locationId: 'loc_unlinked',
      companyId: 'cmp_1',
      locationName: 'Unlinked',
      accessToken: 'ghl_access_unlinked',
      status: 'connected',
    });

    const app = express();
    app.set('trust proxy', 1);
    app.use((_req, res, next) => {
      res.setHeader('Content-Security-Policy', buildFrameAncestorsCsp());
      next();
    });
    app.use(express.json());
    registerGhlRoutes(app, {
      authService,
      storeGetter: () => store,
      storeSaver: () => undefined,
      auditLogger: () => undefined,
      outgoingDispatcher: {
        enqueueOutgoingMessage: () => ({
          message: {} as never,
          queueEntry: {} as never,
          conversation: {} as never,
          deduplicated: false,
          cancelled: false,
        }),
      },
      setSessionCookie: (req, res, token) => setSessionCookie(req, res, token, authService.getSessionTtlMs()),
    });

    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterEach(async () => {
    await new Promise((r) => server.close(r));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetGhlStoreForTests();
    resetSsoReplayCacheForTests();
  });

  it('rejects expired and invalid SSO payloads and missing SSO key', async () => {
    const expired = encryptOpenSslSso({
      userId: 'ghl_u1',
      companyId: 'cmp_1',
      activeLocation: 'loc_1',
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    assert.equal(decryptGhlSsoPayload(expired).ok, false);
    const expRes = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/exchange', { body: { encryptedData: expired } });
    assert.equal(expRes.status, 401);

    const badRes = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/exchange', { body: { encryptedData: 'not-valid' } });
    assert.equal(badRes.status, 400);

    delete process.env.GHL_APP_SSO_KEY;
    const uncfg = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/exchange', { body: { encryptedData: expired } });
    assert.equal(uncfg.status, 503);
  });

  it('enforces explicit binding, issues Partitioned cookie on exchange, and blocks replays', async () => {
    const p1 = encryptOpenSslSso({ userId: 'ghl_u1', companyId: 'cmp_1', activeLocation: 'loc_1', role: 'admin' });
    const unbound = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/exchange', {
      body: { encryptedData: p1 },
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    assert.equal(unbound.status, 401);
    assert.equal(unbound.data.code, 'SSO_BINDING_REQUIRED');
    assert.equal(unbound.data.token, undefined);

    // Cross-tenant bind attempt must be rejected.
    const crossPayload = encryptOpenSslSso({ userId: 'ghl_u1', companyId: 'cmp_1', activeLocation: 'loc_1' });
    const crossBind = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/bind', {
      body: { encryptedData: crossPayload },
      headers: { Authorization: `Bearer ${t2Token}`, 'X-Requested-With': 'AutoRebh-SPA' },
    });
    assert.equal(crossBind.status, 403);

    // Proper bind by tenant_1 owner succeeds.
    const bindPayload = encryptOpenSslSso({ userId: 'ghl_u1', companyId: 'cmp_1', activeLocation: 'loc_1' });
    const okBind = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/bind', {
      body: { encryptedData: bindPayload },
      headers: { Authorization: `Bearer ${t1Token}`, 'X-Requested-With': 'AutoRebh-SPA' },
    });
    assert.equal(okBind.status, 200);
    assert.equal(okBind.data.ok, true);

    // Reusing bind payload on exchange must be rejected as replay.
    const replayBind = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/exchange', {
      body: { encryptedData: bindPayload },
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    assert.equal(replayBind.status, 401);
    assert.equal(replayBind.data.code, 'SSO_REPLAY_DETECTED');

    // Fresh payload exchanges into a real AutoRebh session with Partitioned cookie.
    const fresh = encryptOpenSslSso({ userId: 'ghl_u1', companyId: 'cmp_1', activeLocation: 'loc_1' });
    const exchange = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/exchange', {
      body: { encryptedData: fresh },
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    assert.equal(exchange.status, 200);
    assert.equal(exchange.data.authenticated, true);
    assert.ok(typeof exchange.data.token === 'string' && exchange.data.token.length > 20);
    assert.match(exchange.setCookie || '', /HttpOnly; Path=\/api\/v1; Max-Age=\d+; SameSite=None; Secure; Partitioned/);
    assert.equal(exchange.headers['x-frame-options'], undefined);
    assert.ok(String(exchange.headers['content-security-policy'] || '').includes('https://app.gohighlevel.com'));

    // Replaying the exact same exchange ciphertext is rejected.
    const replay = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/exchange', {
      body: { encryptedData: fresh },
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    assert.equal(replay.status, 401);
    assert.equal(replay.data.code, 'SSO_REPLAY_DETECTED');

    // Issued cookie authenticates group inbox API and isolates tenants.
    const cookiePair = (exchange.setCookie || '').split(';')[0];
    const groupsRes = await httpJson(baseUrl, 'GET', '/api/v1/ghl/groups?locationId=loc_1', {
      headers: { Cookie: cookiePair },
    });
    assert.equal(groupsRes.status, 200);
    assert.equal((groupsRes.data.groups as unknown[]).length, 1);

    const crossTenantGroups = await httpJson(baseUrl, 'GET', '/api/v1/ghl/groups?locationId=loc_1', {
      headers: { Authorization: `Bearer ${t2Token}` },
    });
    assert.equal(crossTenantGroups.status, 403);
  });

  it('rejects unlinked locations, company mismatch, disabled users, and purges bindings on unlink', async () => {
    const unlinkedPayload = encryptOpenSslSso({ userId: 'ghl_u1', companyId: 'cmp_1', activeLocation: 'loc_unlinked' });
    const unlinkedRes = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/exchange', {
      body: { encryptedData: unlinkedPayload },
    });
    assert.equal(unlinkedRes.status, 403);
    assert.equal(unlinkedRes.data.code, 'SSO_LOCATION_UNLINKED');

    const mismatchPayload = encryptOpenSslSso({ userId: 'ghl_u1', companyId: 'cmp_wrong', activeLocation: 'loc_1' });
    const mismatchRes = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/exchange', {
      body: { encryptedData: mismatchPayload },
    });
    assert.equal(mismatchRes.status, 403);
    assert.equal(mismatchRes.data.code, 'SSO_COMPANY_MISMATCH');

    // Bind then disable the AutoRebh user.
    const bindPayload = encryptOpenSslSso({ userId: 'ghl_u1', companyId: 'cmp_1', activeLocation: 'loc_1' });
    await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/bind', {
      body: { encryptedData: bindPayload },
      headers: { Authorization: `Bearer ${t1Token}`, 'X-Requested-With': 'AutoRebh-SPA' },
    });
    assert.equal(listSsoUserBindingsForLocation('tenant_1', 'loc_1').length, 1);

    const userRecord = store.authUsers!.find((u) => u.id === t1UserId)!;
    userRecord.status = 'disabled';
    const disabledRes = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/exchange', {
      body: { encryptedData: encryptOpenSslSso({ userId: 'ghl_u1', companyId: 'cmp_1', activeLocation: 'loc_1' }) },
    });
    assert.equal(disabledRes.status, 401);
    assert.equal(disabledRes.data.code, 'SSO_BINDING_INVALID');

    // Re-enable user and unlink location: bindings must be purged automatically.
    userRecord.status = 'active';
    assert.equal(unlinkLocationFromTenant('loc_1', 'tenant_1'), true);
    assert.equal(listSsoUserBindingsForLocation('tenant_1', 'loc_1').length, 0);

    const afterUnlink = await httpJson(baseUrl, 'POST', '/api/v1/ghl/sso/exchange', {
      body: { encryptedData: encryptOpenSslSso({ userId: 'ghl_u1', companyId: 'cmp_1', activeLocation: 'loc_1' }) },
    });
    assert.equal(afterUnlink.status, 403);
    assert.equal(afterUnlink.data.code, 'SSO_LOCATION_UNLINKED');

    // Standalone credential authentication still works without regression.
    const standalone = authService.authenticateCredentials('owner1@example.com', 'StrongPassword#123!');
    assert.ok(standalone && standalone.id === t1UserId);
  });
});
