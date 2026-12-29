import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, describe, it } from 'node:test';
import type { BaileysEventMap } from '@whiskeysockets/baileys';
import { createAuthService, type AuthRateLimitOptions } from '../server/auth.ts';
import { createCrmApp } from '../server/createApp.ts';
import {
  decryptAuthPayload,
  encryptAuthPayload,
  inspectEncryptedAuthDir,
  migratePlaintextAuthDirectory,
  useEncryptedMultiFileAuthState,
  WA_AUTH_ENVELOPE_TAG,
} from '../server/credentialCrypto.ts';
import { validateRuntimeSecurityConfig } from '../server/securityConfig.ts';
import {
  createPendingSocialSelection,
  resetSocialOAuthStatesForTests,
} from '../server/social/socialOAuth.ts';
import {
  encryptSocialToken,
  findSocialAccountsForWebhook,
  listSocialAccounts,
  resetSocialStoreForTests,
} from '../server/social/socialStore.ts';
import { createWhatsAppManager, type SocketLike } from '../server/whatsapp.ts';
import type { AppStoreData, Tenant, WhatsAppSession } from '../src/types.ts';

const TEST_BOOTSTRAP_SECRET = 'test-bootstrap-secret-0123456789abcd';

function makeTenant(id: string, name: string): Tenant {
  return {
    id,
    name,
    slug: id,
    industry: 'SaaS',
    status: 'active',
    plan: 'Growth Plan',
    aiActionLimit: 10,
    timezone: 'Africa/Cairo',
    currency: 'EGP',
    createdAt: new Date().toISOString(),
  };
}

function makeSession(tenantId: string, overrides: Partial<WhatsAppSession> = {}): WhatsAppSession {
  return {
    id: `wa_${tenantId}`,
    tenantId,
    phoneNumber: '+201001112233',
    displayName: `${tenantId} WhatsApp`,
    status: 'Connected',
    library: 'Baileys',
    workerId: `worker-${tenantId}-01`,
    credentialsEncrypted: false,
    credentialEncryptionStatus: 'key_missing',
    lastSeenAt: new Date().toISOString(),
    messagesToday: 0,
    reconnectAttempts: 0,
    qrPayload: `SECRET_QR_${tenantId}`,
    qrImageDataUrl: `data:image/png;base64,SECRET_IMG_${tenantId}`,
    pairingCode: `PAIR-${tenantId}`,
    ...overrides,
  };
}

function buildMultiTenantStore(): AppStoreData {
  const now = new Date().toISOString();
  return {
    ownerProfile: {
      id: 'owner_root',
      name: 'Mohamed Mahmoud',
      email: 'owner@autorebh.test',
      phone: '+201000000001',
      phoneLocked: true,
      updatedAt: now,
    },
    accountAdmins: [
      {
        id: 'adm_b',
        scopeType: 'business',
        scopeId: 't_beta',
        name: 'Beta Assistant',
        email: 'beta-assistant@beta.test',
        title: 'Business User',
        status: 'active',
        createdByName: 'Owner',
        createdAt: now,
      },
    ],
    tenants: [
      makeTenant('t_alpha', 'Alpha Corp'),
      makeTenant('t_beta', 'Beta Corp'),
    ],
    users: [
      {
        id: 'u_alpha_owner',
        tenantId: 't_alpha',
        name: 'Alpha Owner',
        email: 'owner@autorebh.test',
        role: 'Owner',
        title: 'Root Owner',
        status: 'active',
        activeConversations: 0,
        avgResponseMinutes: 2,
      },
      {
        id: 'u_beta_admin',
        tenantId: 't_beta',
        name: 'Beta Admin',
        email: 'admin@beta.test',
        role: 'Admin',
        title: 'Company Admin',
        status: 'active',
        activeConversations: 0,
        avgResponseMinutes: 3,
      },
    ],
    sessions: [
      makeSession('t_alpha', { status: 'QR Required' }),
      makeSession('t_beta', { status: 'QR Required' }),
    ],
    tags: [
      { id: 'tag_alpha', tenantId: 't_alpha', name: 'AlphaVIP', color: '#10b981' },
      { id: 'tag_beta', tenantId: 't_beta', name: 'BetaVIP', color: '#3b82f6' },
    ],
    customFields: [],
    contacts: [
      {
        id: 'c_alpha',
        tenantId: 't_alpha',
        name: 'Alpha Customer',
        phone: '+201011111111',
        whatsappId: '201011111111@s.whatsapp.net',
        source: 'WhatsApp',
        leadStatus: 'new',
        tags: [],
        customFields: {},
        createdAt: now,
        lastActivityAt: now,
      },
      {
        id: 'c_beta',
        tenantId: 't_beta',
        name: 'Beta Secret Customer',
        phone: '+201022222222',
        whatsappId: '201022222222@s.whatsapp.net',
        source: 'WhatsApp',
        leadStatus: 'qualified',
        tags: [],
        customFields: {},
        createdAt: now,
        lastActivityAt: now,
      },
    ],
    conversations: [
      {
        id: 'cv_alpha',
        tenantId: 't_alpha',
        externalChatId: '201011111111@s.whatsapp.net',
        type: 'private',
        contactId: 'c_alpha',
        subject: 'Alpha Customer',
        status: 'open',
        tags: [],
        unreadCount: 1,
        aiEnabled: true,
        aiPausedByHuman: false,
        lastMessagePreview: 'Hi Alpha',
        lastMessageAt: now,
      },
      {
        id: 'cv_beta',
        tenantId: 't_beta',
        externalChatId: '201022222222@s.whatsapp.net',
        type: 'private',
        contactId: 'c_beta',
        subject: 'Beta Secret Customer',
        status: 'open',
        tags: [],
        unreadCount: 1,
        aiEnabled: true,
        aiPausedByHuman: false,
        lastMessagePreview: 'Secret Beta msg',
        lastMessageAt: now,
      },
    ],
    messages: [
      {
        id: 'm_alpha',
        tenantId: 't_alpha',
        conversationId: 'cv_alpha',
        externalMessageId: 'ext_m_alpha',
        senderName: 'Alpha Customer',
        senderType: 'contact',
        messageType: 'text',
        content: 'Alpha hello',
        status: 'delivered',
        createdAt: now,
      },
      {
        id: 'm_beta',
        tenantId: 't_beta',
        conversationId: 'cv_beta',
        externalMessageId: 'ext_m_beta',
        senderName: 'Beta Secret Customer',
        senderType: 'contact',
        messageType: 'text',
        content: 'Beta confidential deal',
        status: 'delivered',
        createdAt: now,
      },
    ],
    notes: [],
    pipelines: [
      {
        id: 'pipe_alpha',
        tenantId: 't_alpha',
        name: 'Alpha Pipeline',
        stages: [{ id: 'st_alpha_1', name: 'New', position: 0, probability: 20 }],
      },
      {
        id: 'pipe_beta',
        tenantId: 't_beta',
        name: 'Beta Pipeline',
        stages: [{ id: 'st_beta_1', name: 'New', position: 0, probability: 20 }],
      },
    ],
    opportunities: [
      {
        id: 'opp_beta',
        tenantId: 't_beta',
        contactId: 'c_beta',
        pipelineId: 'pipe_beta',
        stageId: 'st_beta_1',
        title: 'Beta Secret Deal',
        value: 50000,
        status: 'open',
        expectedCloseDate: '2027-01-15',
        createdAt: now,
        updatedAt: now,
      },
    ],
    tasks: [],
    workflows: [
      {
        id: 'wf_beta',
        tenantId: 't_beta',
        name: 'Beta Secret Workflow',
        description: 'Beta workflow',
        status: 'active',
        version: 1,
        triggerType: 'inbound_message',
        nodes: [],
        runsTotal: 0,
        runsSuccess: 0,
        runsFailed: 0,
        createdAt: now,
      },
    ],
    executions: [],
    aiProviders: [],
    aiAgents: [
      {
        id: 'ag_alpha',
        tenantId: 't_alpha',
        name: 'Alpha Bot',
        description: 'Alpha',
        provider: 'Google Gemini',
        model: 'gemini-helium',
        systemPrompt: 'Alpha bot',
        responseLanguage: 'English',
        confidenceThreshold: 0.7,
        handoffRules: 'Escalate',
        groupPolicy: 'mention_only',
        allowedActions: ['Suggest Reply'],
        operatingSchedule: '24/7',
        status: 'active',
        totalRuns: 0,
        resolutionRate: 0,
        handoffs: 0,
      },
      {
        id: 'ag_beta',
        tenantId: 't_beta',
        name: 'Beta Secret Bot',
        description: 'Beta',
        provider: 'Google Gemini',
        model: 'gemini-helium',
        systemPrompt: 'Beta secret bot',
        responseLanguage: 'English',
        confidenceThreshold: 0.7,
        handoffRules: 'Escalate',
        groupPolicy: 'mention_only',
        allowedActions: ['Suggest Reply'],
        operatingSchedule: '24/7',
        status: 'active',
        totalRuns: 0,
        resolutionRate: 0,
        handoffs: 0,
      },
    ],
    knowledgeDocs: [
      {
        id: 'kb_beta',
        tenantId: 't_beta',
        name: 'Beta Confidential Pricing',
        sourceType: 'Manual Text',
        content: 'Beta only pricing',
        chunksCount: 1,
        processingStatus: 'indexed',
        updatedAt: now,
      },
    ],
    auditLogs: [],
    outgoingQueue: [],
    authUsers: [],
    authSessions: [],
  };
}

class FakeSocket implements SocketLike {
  public user: { id?: string; name?: string } | null = null;
  public closedCount = 0;
  public loggedOut = false;
  private emitter = new EventEmitter();

  public ev = {
    on: <T extends keyof BaileysEventMap>(event: T, listener: (arg: BaileysEventMap[T]) => void) => {
      this.emitter.on(event, listener as (...args: unknown[]) => void);
    },
    removeAllListeners: (event?: keyof BaileysEventMap) => {
      if (event) this.emitter.removeAllListeners(event);
      else this.emitter.removeAllListeners();
    },
  };

  emitConnectionUpdate(update: Partial<BaileysEventMap['connection.update']>) {
    this.emitter.emit('connection.update', update);
  }

  end() {
    this.closedCount += 1;
  }

  async logout() {
    this.loggedOut = true;
  }

  async sendMessage() {
    return { key: { id: `wa_msg_${Date.now()}` } };
  }

  async requestPairingCode() {
    return 'PAIR-9999';
  }

  async groupFetchAllParticipating() {
    return {};
  }
}

async function startTestServer(
  options: {
    sessionTtlMs?: number;
    encryptionKeyOverride?: string;
    bootstrapSecret?: string;
    nodeEnv?: string;
    rateLimitOptions?: AuthRateLimitOptions;
  } = {}
) {
  const store = buildMultiTenantStore();
  const waDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autorebh-sec-wa-'));
  const waKey = options.encryptionKeyOverride ?? crypto.randomBytes(32).toString('hex');

  const waManager = createWhatsAppManager({
    getStore: () => store,
    saveStore: () => {},
    addAuditLog: () => ({} as never),
    authBaseDir: waDir,
    encryptionKey: waKey,
    createSocket: () => new FakeSocket(),
  });

  const { app, authService } = createCrmApp({
    getStore: () => store,
    saveStore: () => {},
    addAuditLog: (tenantId, userName, action, entityType, entityId) => {
      const log = {
        id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        tenantId,
        userName,
        action,
        entityType,
        entityId,
        createdAt: new Date().toISOString(),
      };
      store.auditLogs.unshift(log);
      return log;
    },
    sessionSecret: 'test-session-secret-0123456789abcdef',
    bootstrapSecret: options.bootstrapSecret !== undefined ? options.bootstrapSecret : TEST_BOOTSTRAP_SECRET,
    nodeEnv: options.nodeEnv,
    sessionTtlMs: options.sessionTtlMs,
    rateLimitOptions: options.rateLimitOptions,
    encryptionKeyOverride: waKey,
    whatsapp: {
      disconnectLiveWhatsApp: waManager.disconnectLiveWhatsApp,
      getAuthStateStatus: waManager.getAuthStateStatus,
      isLiveSocketConnected: waManager.isLiveSocketConnected,
      isSessionInitializing: waManager.isSessionInitializing,
      reconcileSessionStatus: waManager.reconcileSessionStatus,
      requestLivePairingCode: waManager.requestLivePairingCode,
      sendLiveWhatsAppMessage: waManager.sendLiveWhatsAppMessage,
      startLiveWhatsAppSession: waManager.startLiveWhatsAppSession,
      registerLiveIngestHandler: waManager.registerLiveIngestHandler,
      registerMessageUpdateHandler: waManager.registerMessageUpdateHandler,
      registerSessionOpenHandler: waManager.registerSessionOpenHandler,
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  async function req(
    route: string,
    opts: {
      method?: string;
      token?: string;
      headers?: Record<string, string>;
      body?: unknown;
    } = {}
  ) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    };
    if (opts.token) {
      headers.Authorization = `Bearer ${opts.token}`;
    }
    const res = await fetch(`${baseUrl}${route}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { status: res.status, data, setCookie: res.headers.get('set-cookie') || '' };
  }

  return {
    store,
    authService,
    waDir,
    waKey,
    waManager,
    req,
    close: async () => {
      waManager.disposeAll();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(waDir, { recursive: true, force: true });
    },
  };
}

const cleanupQueue: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupQueue.length > 0) {
    const fn = cleanupQueue.pop()!;
    await fn();
  }
});

describe('Phase 3 Production Security, Tenant Isolation, RBAC & Credential Encryption', () => {
  it('1. Rejects unauthenticated requests across all protected CRM, WhatsApp, and hierarchy routes', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    const protectedPaths: Array<[string, string]> = [
      ['GET', '/workspace'],
      ['GET', '/analytics/dashboard'],
      ['GET', '/contacts'],
      ['GET', '/conversations'],
      ['GET', '/conversations/cv_alpha/messages'],
      ['POST', '/conversations/cv_alpha/messages'],
      ['GET', '/whatsapp/status'],
      ['POST', '/whatsapp/connect'],
      ['POST', '/whatsapp/pairing-code'],
      ['POST', '/whatsapp/disconnect'],
      ['GET', '/whatsapp/outgoing-queue'],
      ['GET', '/hierarchy'],
      ['GET', '/users'],
      ['GET', '/ai/providers'],
    ];

    for (const [method, route] of protectedPaths) {
      const res = await env.req(route, { method });
      assert.equal(res.status, 401, `Expected 401 for unauthenticated ${method} ${route}`);
    }
  });

  it('2. Rejects invalid, tampered, expired, and logged-out tokens', async () => {
    const env = await startTestServer({ sessionTtlMs: 350 });
    cleanupQueue.push(() => env.close());

    const setup = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    assert.equal(setup.status, 201);
    const token = setup.data.token as string;
    assert.ok(token.includes('.'));

    // Valid token succeeds immediately
    const okRes = await env.req('/auth/me', { token });
    assert.equal(okRes.status, 200);

    // Random garbage token fails
    const badRes = await env.req('/contacts', { token: 'invalid.token.value' });
    assert.equal(badRes.status, 401);

    // Tampered HMAC signature fails
    const [payloadB64, sig] = token.split('.');
    const flippedSig = (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1);
    const tamperedRes = await env.req('/contacts', { token: `${payloadB64}.${flippedSig}` });
    assert.equal(tamperedRes.status, 401);

    // Wait for TTL expiry
    await new Promise((r) => setTimeout(r, 420));
    const expiredRes = await env.req('/contacts', { token });
    assert.equal(expiredRes.status, 401);

    // Login again with longer-lived token and revoke via /auth/logout
    const env2 = await startTestServer({ sessionTtlMs: 60_000 });
    cleanupQueue.push(() => env2.close());
    const setup2 = await env2.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    const token2 = setup2.data.token as string;
    assert.equal((await env2.req('/contacts', { token: token2 })).status, 200);

    const logoutRes = await env2.req('/auth/logout', { method: 'POST', token: token2 });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await env2.req('/contacts', { token: token2 });
    assert.equal(afterLogout.status, 401);
  });

  it('3. Ignores forged x-tenant-id, x-actor-*, query tenantId, and body tenantId across all requests', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    // Initialize owner first
    await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });

    // Register a tenant-scoped Admin strictly for t_alpha
    env.authService.registerAuthUser({
      email: 'alpha-admin@alpha.test',
      name: 'Alpha Admin',
      password: 'AlphaPassword#2026',
      role: 'Admin',
      actorRole: 'business_user',
      tenantId: 't_alpha',
      allowedTenantIds: ['t_alpha'],
      platformScope: 'tenant',
    });

    const login = await env.req('/auth/login', {
      method: 'POST',
      body: { email: 'alpha-admin@alpha.test', password: 'AlphaPassword#2026' },
    });
    assert.equal(login.status, 200);
    const alphaToken = login.data.token as string;

    // Attempt header, query, and role spoofing toward t_beta and Owner role
    const contactsRes = await env.req('/contacts?tenantId=t_beta', {
      token: alphaToken,
      headers: {
        'x-tenant-id': 't_beta',
        'x-actor-role': 'owner',
        'x-actor-id': 'owner_root',
      },
    });
    assert.equal(contactsRes.status, 200);
    assert.equal(contactsRes.data.contacts.length, 1);
    assert.equal(contactsRes.data.contacts[0].id, 'c_alpha');

    // Attempt creating contact with forged body.tenantId = 't_beta' -> must still save to t_alpha
    const createRes = await env.req('/contacts?tenantId=t_beta', {
      method: 'POST',
      token: alphaToken,
      headers: { 'x-tenant-id': 't_beta' },
      body: {
        name: 'Injected Contact',
        phone: '+201033334444',
        tenantId: 't_beta',
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.data.contact.tenantId, 't_alpha');
    assert.equal(env.store.contacts.some((c) => c.name === 'Injected Contact' && c.tenantId === 't_beta'), false);

    // Spoofing x-actor-role=owner does not grant platform hierarchy access
    const hierarchyRes = await env.req('/hierarchy', {
      token: alphaToken,
      headers: { 'x-actor-role': 'owner' },
    });
    assert.equal(hierarchyRes.status, 403);
  });

  it('4. Blocks cross-tenant access to Tenant B entities, indirect references, and unauthorized tenant switches', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });

    env.authService.registerAuthUser({
      email: 'alpha-admin@alpha.test',
      name: 'Alpha Admin',
      password: 'AlphaPassword#2026',
      role: 'Admin',
      actorRole: 'owner_admin',
      tenantId: 't_alpha',
      allowedTenantIds: ['t_alpha'],
      platformScope: 'tenant',
    });

    const login = await env.req('/auth/login', {
      method: 'POST',
      body: { email: 'alpha-admin@alpha.test', password: 'AlphaPassword#2026' },
    });
    const alphaToken = login.data.token as string;

    // Cross-tenant lookups by ID fail with 404/403
    assert.equal((await env.req('/conversations/cv_beta/messages', { token: alphaToken })).status, 404);
    assert.equal(
      (await env.req('/conversations/cv_beta/messages', { method: 'POST', token: alphaToken, body: { content: 'hi' } })).status,
      404
    );
    assert.equal(
      (await env.req('/contacts/c_beta', { method: 'PATCH', token: alphaToken, body: { name: 'Hacked' } })).status,
      404
    );
    assert.equal((await env.req('/contacts/c_beta', { method: 'DELETE', token: alphaToken })).status, 404);
    assert.equal(
      (await env.req('/opportunities/opp_beta', { method: 'PATCH', token: alphaToken, body: { value: 1 } })).status,
      404
    );
    assert.equal(
      (await env.req('/workflows/wf_beta', { method: 'PATCH', token: alphaToken, body: { name: 'Hacked' } })).status,
      404
    );
    assert.equal(
      (await env.req('/ai/agents/ag_beta/test', { method: 'POST', token: alphaToken, body: { message: 'hi' } })).status,
      404
    );
    assert.equal((await env.req('/knowledge/kb_beta', { method: 'DELETE', token: alphaToken })).status, 404);

    // Cross-tenant admin/tenant/switch-tenant routes return 403
    assert.equal(
      (await env.req('/tenants/t_beta/build', { method: 'PATCH', token: alphaToken, body: { name: 'Hacked' } })).status,
      403
    );
    assert.equal(
      (await env.req('/tenants/t_beta/plan', { method: 'PATCH', token: alphaToken, body: { plan: 'Enterprise Plan', aiActionLimit: 20 } })).status,
      403
    );
    assert.equal((await env.req('/admins/adm_b', { method: 'DELETE', token: alphaToken })).status, 403);
    assert.equal(
      (await env.req('/auth/switch-tenant', { method: 'POST', token: alphaToken, body: { tenantId: 't_beta' } })).status,
      403
    );

    // Indirect cross-tenant entity reference (creating Opportunity in Alpha pointing to Beta contact or pipeline)
    const crossRefOpp = await env.req('/opportunities', {
      method: 'POST',
      token: alphaToken,
      body: {
        title: 'Cross Ref Deal',
        contactId: 'c_beta',
        pipelineId: 'pipe_alpha',
        stageId: 'st_alpha_1',
        value: 1000,
      },
    });
    assert.equal(crossRefOpp.status, 404);
  });

  it('5. Enforces WhatsApp QR, pairing-code, queue, and session reset protection by role & redacts secrets', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    const setup = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    const ownerToken = setup.data.token as string;

    env.authService.registerAuthUser({
      email: 'agent@alpha.test',
      name: 'Alpha Agent',
      password: 'AgentPassword#2026',
      role: 'Agent',
      actorRole: 'business_user',
      tenantId: 't_alpha',
      allowedTenantIds: ['t_alpha'],
      platformScope: 'tenant',
    });
    env.authService.registerAuthUser({
      email: 'manager@alpha.test',
      name: 'Alpha Manager',
      password: 'ManagerPassword#2026',
      role: 'Manager',
      actorRole: 'business_user',
      tenantId: 't_alpha',
      allowedTenantIds: ['t_alpha'],
      platformScope: 'tenant',
    });

    const agentToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'agent@alpha.test', password: 'AgentPassword#2026' },
      })
    ).data.token as string;
    const managerToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'manager@alpha.test', password: 'ManagerPassword#2026' },
      })
    ).data.token as string;

    // Agent blocked from all QR, pairing, session control, and queue routes
    assert.equal((await env.req('/whatsapp/status', { token: agentToken })).status, 403);
    assert.equal((await env.req('/whatsapp/connect', { method: 'POST', token: agentToken, body: {} })).status, 403);
    assert.equal(
      (await env.req('/whatsapp/pairing-code', { method: 'POST', token: agentToken, body: { phoneNumber: '+201001112233' } })).status,
      403
    );
    assert.equal((await env.req('/whatsapp/disconnect', { method: 'POST', token: agentToken })).status, 403);
    assert.equal((await env.req('/whatsapp/outgoing-queue', { token: agentToken })).status, 403);

    // Agent /workspace redacts QR payload, QR image, and pairing code
    const agentWs = await env.req('/workspace', { token: agentToken });
    assert.equal(agentWs.status, 200);
    assert.equal(agentWs.data.session.qrPayload, undefined);
    assert.equal(agentWs.data.session.qrImageDataUrl, undefined);
    assert.equal(agentWs.data.session.pairingCode, undefined);
    assert.equal(agentWs.data.session.canManageSession, false);

    // Manager can view status without QR/pairing secrets, but cannot connect/pair/disconnect/reset
    const mgrStatus = await env.req('/whatsapp/status', { token: managerToken });
    assert.equal(mgrStatus.status, 200);
    assert.equal(mgrStatus.data.session.qrPayload, undefined);
    assert.equal(mgrStatus.data.session.pairingCode, undefined);
    assert.equal((await env.req('/whatsapp/connect', { method: 'POST', token: managerToken, body: { forceReplace: true } })).status, 403);
    assert.equal((await env.req('/whatsapp/disconnect', { method: 'POST', token: managerToken })).status, 403);

    // Owner sees QR secrets & can inspect queue
    const ownerStatus = await env.req('/whatsapp/status', { token: ownerToken });
    assert.equal(ownerStatus.status, 200);
    assert.equal(ownerStatus.data.session.qrPayload, 'SECRET_QR_t_alpha');
    assert.equal(ownerStatus.data.session.pairingCode, 'PAIR-t_alpha');
    assert.equal((await env.req('/whatsapp/outgoing-queue', { token: ownerToken })).status, 200);
  });

  it('6. Enforces RBAC permissions across Viewer, Agent, Manager, Admin and prevents Owner role escalation', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });

    env.authService.registerAuthUser({
      email: 'viewer@alpha.test',
      name: 'Viewer',
      password: 'ViewerPassword#2026',
      role: 'Viewer',
      actorRole: 'business_user',
      tenantId: 't_alpha',
      allowedTenantIds: ['t_alpha'],
      platformScope: 'tenant',
    });
    env.authService.registerAuthUser({
      email: 'agent@alpha.test',
      name: 'Agent',
      password: 'AgentPassword#2026',
      role: 'Agent',
      actorRole: 'business_user',
      tenantId: 't_alpha',
      allowedTenantIds: ['t_alpha'],
      platformScope: 'tenant',
    });
    env.authService.registerAuthUser({
      email: 'admin@alpha.test',
      name: 'Alpha Admin',
      password: 'AdminPassword#2026',
      role: 'Admin',
      actorRole: 'owner_admin',
      tenantId: 't_alpha',
      allowedTenantIds: ['t_alpha'],
      platformScope: 'tenant',
    });

    const viewerToken = (
      await env.req('/auth/login', { method: 'POST', body: { email: 'viewer@alpha.test', password: 'ViewerPassword#2026' } })
    ).data.token as string;
    const agentToken = (
      await env.req('/auth/login', { method: 'POST', body: { email: 'agent@alpha.test', password: 'AgentPassword#2026' } })
    ).data.token as string;
    const adminToken = (
      await env.req('/auth/login', { method: 'POST', body: { email: 'admin@alpha.test', password: 'AdminPassword#2026' } })
    ).data.token as string;

    // Viewer cannot send messages or edit contacts
    assert.equal(
      (await env.req('/conversations/cv_alpha/messages', { method: 'POST', token: viewerToken, body: { content: 'hi' } })).status,
      403
    );
    assert.equal(
      (await env.req('/contacts', { method: 'POST', token: viewerToken, body: { name: 'X', phone: '+201099990000' } })).status,
      403
    );

    // Agent can send private message & create contacts, but blocked from workflows, AI management, users, settings
    assert.equal(
      (await env.req('/conversations/cv_alpha/messages', { method: 'POST', token: agentToken, body: { content: 'Agent reply' } })).status,
      201
    );
    assert.equal(
      (await env.req('/workflows', { method: 'POST', token: agentToken, body: { name: 'WF' } })).status,
      403
    );
    assert.equal(
      (await env.req('/ai/agents', { method: 'POST', token: agentToken, body: { name: 'Bot', systemPrompt: 'Hi' } })).status,
      403
    );
    assert.equal(
      (await env.req('/users', { method: 'POST', token: agentToken, body: { name: 'U', email: 'u@alpha.test' } })).status,
      403
    );
    assert.equal(
      (await env.req('/tenants/current', { method: 'PATCH', token: agentToken, body: { name: 'Renamed' } })).status,
      403
    );

    // Admin cannot escalate themselves or a newly created user to Owner
    const escRes = await env.req('/users', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Fake Owner', email: 'fake-owner@alpha.test', role: 'Owner', password: 'StrongPassword#2026' },
    });
    assert.equal(escRes.status, 403);
  });

  it('7. Encrypts WhatsApp Baileys credentials at rest with AES-256-GCM and rejects wrong keys', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autorebh-crypto-'));
    cleanupQueue.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const key1 = crypto.randomBytes(32).toString('hex');
    const key2 = crypto.randomBytes(32).toString('hex');
    const tenantDir = path.join(dir, 't_enc');

    const { state, saveCreds } = await useEncryptedMultiFileAuthState(tenantDir, key1);
    state.creds.me = { id: '201001112233@s.whatsapp.net', name: 'AutoRebh Live' };
    state.creds.registered = true;
    await saveCreds();
    await state.keys.set({
      'pre-key': {
        '1': {
          private: Buffer.from('super-secret-private-key-material'),
          public: Buffer.from('public-key-material'),
        },
      },
    });

    // Disk file must be ciphertext envelope with zero plaintext secret leakage
    const rawCreds = fs.readFileSync(path.join(tenantDir, 'creds.json'), 'utf8');
    const parsedEnvelope = JSON.parse(rawCreds);
    assert.equal(parsedEnvelope.enc, WA_AUTH_ENVELOPE_TAG);
    assert.equal(rawCreds.includes('201001112233@s.whatsapp.net'), false);

    const rawPreKey = fs.readFileSync(path.join(tenantDir, 'pre-key-1.json'), 'utf8');
    assert.equal(rawPreKey.includes('super-secret-private-key-material'), false);

    // Reloading with the same key recovers both creds and Buffer values accurately
    const reloaded = await useEncryptedMultiFileAuthState(tenantDir, key1);
    assert.equal(reloaded.state.creds.me?.id, '201001112233@s.whatsapp.net');
    const keys = await reloaded.state.keys.get('pre-key', ['1']);
    assert.equal(Buffer.from(keys['1']!.private).toString('utf8'), 'super-secret-private-key-material');

    // Wrong key fails loudly on decrypt instead of returning corrupt data
    await assert.rejects(() => useEncryptedMultiFileAuthState(tenantDir, key2));

    // Tampered ciphertext tag fails GCM authentication
    const tampered = JSON.parse(encryptAuthPayload(JSON.stringify({ hello: 'world' }), Buffer.from(key1, 'hex')));
    tampered.tag = Buffer.alloc(16, 0).toString('base64');
    assert.throws(() => decryptAuthPayload(JSON.stringify(tampered), Buffer.from(key1, 'hex')));
  });

  it('8. Migrates plaintext wa_auth directories non-destructively and rolls back safely on failure', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autorebh-mig-'));
    cleanupQueue.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const key = crypto.randomBytes(32).toString('hex');
    const tenantDir = path.join(dir, 't_legacy');
    fs.mkdirSync(tenantDir, { recursive: true });
    const legacyCreds = JSON.stringify({
      noiseKey: { private: 'n', public: 'p' },
      signedIdentityKey: { private: 's', public: 'sp' },
      me: { id: '201099887766@s.whatsapp.net' },
      registered: true,
    });
    const legacyKey = JSON.stringify({ secret: 'signal-session-secret-123' });
    fs.writeFileSync(path.join(tenantDir, 'creds.json'), legacyCreds, 'utf8');
    fs.writeFileSync(path.join(tenantDir, 'session-1.json'), legacyKey, 'utf8');

    assert.equal(inspectEncryptedAuthDir(tenantDir, key).state, 'plaintext_unmigrated');

    // Missing encryption key must NEVER destroy plaintext files
    const missingKeyRes = migratePlaintextAuthDirectory(tenantDir, '');
    assert.equal(missingKeyRes.migrated, false);
    assert.equal(missingKeyRes.errorCode, 'ENCRYPTION_KEY_MISSING');
    assert.equal(fs.readFileSync(path.join(tenantDir, 'creds.json'), 'utf8'), legacyCreds);

    // Simulated swap failure triggers atomic rollback leaving originals untouched
    const failRes = migratePlaintextAuthDirectory(tenantDir, key, {
      beforeSwap: (filename) => {
        if (filename === 'session-1.json') throw new Error('Simulated mid-swap disk failure');
      },
    });
    assert.equal(failRes.migrated, false);
    assert.equal(failRes.errorCode, 'MIGRATION_FAILED');
    assert.equal(fs.readFileSync(path.join(tenantDir, 'creds.json'), 'utf8'), legacyCreds);
    assert.equal(fs.readFileSync(path.join(tenantDir, 'session-1.json'), 'utf8'), legacyKey);

    // Successful migration encrypts all files cleanly and passes decrypt round-trip
    const okRes = migratePlaintextAuthDirectory(tenantDir, key);
    assert.equal(okRes.migrated, true);
    assert.equal(okRes.migratedFiles.length, 2);
    assert.equal(inspectEncryptedAuthDir(tenantDir, key).state, 'authenticated');
    assert.equal(fs.readFileSync(path.join(tenantDir, 'creds.json'), 'utf8').includes('201099887766'), false);

    // Verify Baileys state reads migrated creds cleanly
    const restored = await useEncryptedMultiFileAuthState(tenantDir, key);
    assert.equal(restored.state.creds.me?.id, '201099887766@s.whatsapp.net');
  });

  it('9. Recovers encrypted sessions on server boot cleanly and refuses plaintext sockets when key is missing', async () => {
    const waDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autorebh-boot-'));
    cleanupQueue.push(() => fs.rmSync(waDir, { recursive: true, force: true }));
    const key = crypto.randomBytes(32).toString('hex');

    const tenantDir = path.join(waDir, 't_alpha');
    const authInit = await useEncryptedMultiFileAuthState(tenantDir, key);
    authInit.state.creds.me = { id: '201055556666@s.whatsapp.net', name: 'Alpha Live' };
    authInit.state.creds.registered = true;
    await authInit.saveCreds();

    const sockets: FakeSocket[] = [];
    const store = buildMultiTenantStore();
    store.sessions = [
      makeSession('t_alpha', {
        status: 'Disconnected',
        credentialsEncrypted: false,
        credentialEncryptionStatus: 'encrypted',
      }),
    ];

    // Boot WITHOUT key first -> refuses plaintext start and preserves encrypted creds safely
    const noKeyMgr = createWhatsAppManager({
      getStore: () => store,
      saveStore: () => {},
      addAuditLog: () => ({} as never),
      authBaseDir: waDir,
      encryptionKey: null,
      httpSettleWaitMs: 30,
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
    });
    cleanupQueue.push(() => noKeyMgr.disposeAll());

    await noKeyMgr.recoverLiveWhatsAppSessions();
    assert.equal(sockets.length, 0);
    assert.equal(store.sessions[0].credentialsEncrypted, false);
    assert.equal(store.sessions[0].credentialEncryptionStatus, 'key_missing');
    assert.equal(fs.existsSync(path.join(tenantDir, 'creds.json')), true);

    // Boot WITH valid key -> recovers encrypted creds and marks credentialsEncrypted truthfully
    const validMgr = createWhatsAppManager({
      getStore: () => store,
      saveStore: () => {},
      addAuditLog: () => ({} as never),
      authBaseDir: waDir,
      encryptionKey: key,
      httpSettleWaitMs: 30,
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
    });
    cleanupQueue.push(() => validMgr.disposeAll());

    await validMgr.recoverLiveWhatsAppSessions();
    assert.equal(sockets.length, 1);
    sockets[0].user = { id: '201055556666:1@s.whatsapp.net', name: 'Alpha Live' };
    sockets[0].emitConnectionUpdate({ connection: 'open' });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(store.sessions[0].status, 'Connected');
    assert.equal(store.sessions[0].credentialsEncrypted, true);
    assert.equal(store.sessions[0].credentialEncryptionStatus, 'encrypted');
  });
});

describe('Phase 3.1 Security Hardening & Production Readiness', () => {
  it('10. Rejects initial Root Owner setup when ROOT_OWNER_SETUP_SECRET is missing, blank, or invalid', async () => {
    const noSecretEnv = await startTestServer({ bootstrapSecret: '' });
    cleanupQueue.push(() => noSecretEnv.close());

    const statusNoSecret = await noSecretEnv.req('/auth/status');
    assert.equal(statusNoSecret.status, 200);
    assert.equal(statusNoSecret.data.needsSetup, true);
    assert.equal(statusNoSecret.data.bootstrapConfigured, false);
    assert.equal(JSON.stringify(statusNoSecret.data).includes(TEST_BOOTSTRAP_SECRET), false);

    const disabledSetup = await noSecretEnv.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Attacker',
        email: 'attacker@evil.test',
        password: 'StrongPassword#2026',
        setupSecret: 'anything',
        tenantId: 't_alpha',
      },
    });
    assert.equal(disabledSetup.status, 403);
    assert.equal(noSecretEnv.store.authUsers?.length, 0);

    const validEnv = await startTestServer({ bootstrapSecret: TEST_BOOTSTRAP_SECRET });
    cleanupQueue.push(() => validEnv.close());

    const badSecret = await validEnv.req('/auth/setup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.77' },
      body: {
        name: 'Attacker',
        email: 'attacker@evil.test',
        password: 'StrongPassword#2026',
        setupSecret: 'wrong-bootstrap-secret-value-1234',
        tenantId: 't_alpha',
      },
    });
    assert.equal(badSecret.status, 401);
    assert.equal(JSON.stringify(badSecret.data).includes(TEST_BOOTSTRAP_SECRET), false);
    assert.equal(validEnv.store.authUsers?.length, 0);

    // Repeated bad setup secrets get rate-limited (429)
    for (let i = 0; i < 4; i++) {
      await validEnv.req('/auth/setup', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.77' },
        body: {
          name: 'Attacker',
          email: 'attacker@evil.test',
          password: 'StrongPassword#2026',
          setupSecret: 'wrong-bootstrap-secret-value-1234',
          tenantId: 't_alpha',
        },
      });
    }
    const throttledSetup = await validEnv.req('/auth/setup', {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.77' },
      body: {
        name: 'Attacker',
        email: 'attacker@evil.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    assert.equal(throttledSetup.status, 429);
    assert.equal(validEnv.store.authUsers?.length, 0);
  });

  it('11. Atomically claims Root Owner under concurrent setup attempts and permanently locks bootstrap', async () => {
    const env = await startTestServer({
      bootstrapSecret: TEST_BOOTSTRAP_SECRET,
      rateLimitOptions: { maxFreeAttempts: 20 },
    });
    cleanupQueue.push(() => env.close());

    const attempts = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        env.req('/auth/setup', {
          method: 'POST',
          body: {
            name: `Owner ${idx}`,
            email: `owner${idx}@autorebh.test`,
            password: 'StrongPassword#2026',
            setupSecret: TEST_BOOTSTRAP_SECRET,
            tenantId: 't_alpha',
          },
        })
      )
    );

    const succeeded = attempts.filter((r) => r.status === 201);
    const rejected = attempts.filter((r) => r.status === 409);
    assert.equal(succeeded.length, 1);
    assert.equal(rejected.length, 4);
    assert.equal(env.store.authUsers?.length, 1);
    assert.equal(env.store.authBootstrap?.locked, true);

    // Subsequent setup calls are permanently blocked even with the bootstrap secret
    const retry = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Second Root',
        email: 'second@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    assert.equal(retry.status, 409);

    // Programmatic Root Owner recreation/replacement is also rejected
    assert.throws(() =>
      env.authService.registerAuthUser({
        email: 'rogue-root@autorebh.test',
        name: 'Rogue Root',
        password: 'StrongPassword#2026',
        role: 'Owner',
        actorRole: 'owner',
        tenantId: 't_alpha',
        allowedTenantIds: ['t_alpha'],
        platformScope: 'platform',
      })
    );
  });

  it('12. Applies progressive non-permanent throttling on repeated failed logins while isolating accounts/IPs', async () => {
    const env = await startTestServer({
      rateLimitOptions: {
        maxFreeAttempts: 2,
        baseCooldownMs: 120,
        maxCooldownMs: 600,
        windowResetMs: 5_000,
      },
    });
    cleanupQueue.push(() => env.close());

    await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });

    env.authService.registerAuthUser({
      email: 'other@alpha.test',
      name: 'Other User',
      password: 'OtherPassword#2026',
      role: 'Agent',
      actorRole: 'business_user',
      tenantId: 't_alpha',
      allowedTenantIds: ['t_alpha'],
      platformScope: 'tenant',
    });

    // 3 failed attempts from IP1 trigger cooldown on 4th attempt
    for (let i = 0; i < 3; i++) {
      const fail = await env.req('/auth/login', {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.10' },
        body: { email: 'owner@autorebh.test', password: 'WrongPassword!' },
      });
      assert.equal(fail.status, 401);
      assert.equal(fail.data.error, 'Invalid email or password.');
    }

    const throttled = await env.req('/auth/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.10' },
      body: { email: 'owner@autorebh.test', password: 'StrongPassword#2026' },
    });
    assert.equal(throttled.status, 429);

    // Different IP & different user remain unaffected (no cross-account DoS)
    const otherOk = await env.req('/auth/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.55' },
      body: { email: 'other@alpha.test', password: 'OtherPassword#2026' },
    });
    assert.equal(otherOk.status, 200);

    // Wait for cooldown expiration -> not permanently locked out!
    await new Promise((r) => setTimeout(r, 180));
    const recovered = await env.req('/auth/login', {
      method: 'POST',
      headers: { 'x-forwarded-for': '203.0.113.10' },
      body: { email: 'owner@autorebh.test', password: 'StrongPassword#2026' },
    });
    assert.equal(recovered.status, 200);
    assert.ok(recovered.data.token);
  });

  it('13. Fails closed in production when AUTH_SESSION_SECRET or WA_AUTH_ENCRYPTION_KEY is missing or weak', () => {
    const validSession = crypto.randomBytes(32).toString('hex');
    const validEnc = crypto.randomBytes(32).toString('hex');

    assert.throws(
      () =>
        validateRuntimeSecurityConfig({
          nodeEnv: 'production',
          sessionSecret: '',
          encryptionKey: validEnc,
        }),
      /fail-closed/i
    );
    assert.throws(
      () =>
        validateRuntimeSecurityConfig({
          nodeEnv: 'production',
          sessionSecret: 'short-weak',
          encryptionKey: validEnc,
        }),
      /at least 32 characters/i
    );
    assert.throws(
      () =>
        validateRuntimeSecurityConfig({
          nodeEnv: 'production',
          sessionSecret: validSession,
          encryptionKey: null,
        }),
      /WA_AUTH_ENCRYPTION_KEY is missing/i
    );

    // In production mode, createAuthService refuses ephemeral signing fallback
    const store = buildMultiTenantStore();
    const prodAuth = createAuthService({
      getStore: () => store,
      saveStore: () => {},
      nodeEnv: 'production',
      sessionSecret: '',
      bootstrapSecret: TEST_BOOTSTRAP_SECRET,
    });
    assert.throws(() =>
      prodAuth.claimInitialRootOwner({
        name: 'Prod Owner',
        email: 'prod@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        defaultTenantId: 't_alpha',
        allTenantIds: ['t_alpha'],
      })
    );

    // Valid production secrets succeed cleanly
    const okConfig = validateRuntimeSecurityConfig({
      nodeEnv: 'production',
      sessionSecret: validSession,
      encryptionKey: validEnc,
    });
    assert.equal(okConfig.isProduction, true);
    assert.equal(okConfig.sessionSecretValid, true);
    assert.equal(okConfig.encryptionKeyValid, true);
  });

  it('14. Revokes sessions on logout and invalidates other active sessions on password change', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    const setup = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    const sessionA = setup.data.token as string;

    const loginB = await env.req('/auth/login', {
      method: 'POST',
      body: { email: 'owner@autorebh.test', password: 'StrongPassword#2026' },
    });
    const sessionB = loginB.data.token as string;

    // Wrong current password rejected
    const badChange = await env.req('/auth/change-password', {
      method: 'POST',
      token: sessionA,
      body: { currentPassword: 'WrongPassword!', newPassword: 'NewStrongPassword#2026' },
    });
    assert.equal(badChange.status, 401);

    // Valid password change keeps sessionA active and revokes sessionB immediately
    const okChange = await env.req('/auth/change-password', {
      method: 'POST',
      token: sessionA,
      body: { currentPassword: 'StrongPassword#2026', newPassword: 'NewStrongPassword#2026' },
    });
    assert.equal(okChange.status, 200);
    assert.equal(okChange.data.revokedOtherSessions, 1);

    assert.equal((await env.req('/auth/me', { token: sessionA })).status, 200);
    assert.equal((await env.req('/auth/me', { token: sessionB })).status, 401);

    // Explicit logout revokes sessionA
    assert.equal((await env.req('/auth/logout', { method: 'POST', token: sessionA })).status, 200);
    assert.equal((await env.req('/auth/me', { token: sessionA })).status, 401);
  });

  it('15. Immediately revokes active sessions when a team user, assistant admin, or sub-owner is deactivated or deleted', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    const setup = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    const ownerToken = setup.data.token as string;

    // Team user created & disabled
    const createdUser = await env.req('/users', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Agent X', email: 'agentx@alpha.test', role: 'Agent', password: 'AgentXPassword#2026' },
    });
    assert.equal(createdUser.status, 201);
    const agentToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'agentx@alpha.test', password: 'AgentXPassword#2026' },
      })
    ).data.token as string;
    assert.equal((await env.req('/contacts', { token: agentToken })).status, 200);

    await env.req(`/users/${createdUser.data.user.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { status: 'disabled' },
    });
    assert.equal((await env.req('/contacts', { token: agentToken })).status, 401);

    // Assistant admin created & suspended
    const createdAdm = await env.req('/admins', {
      method: 'POST',
      token: ownerToken,
      body: {
        scopeType: 'business',
        scopeId: 't_alpha',
        name: 'Adm X',
        email: 'admx@alpha.test',
        password: 'AdmXPassword#2026',
        role: 'Admin',
      },
    });
    assert.equal(createdAdm.status, 201);
    const admToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'admx@alpha.test', password: 'AdmXPassword#2026' },
      })
    ).data.token as string;
    assert.equal((await env.req('/auth/me', { token: admToken })).status, 200);

    await env.req(`/admins/${createdAdm.data.admin.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { status: 'suspended' },
    });
    assert.equal((await env.req('/auth/me', { token: admToken })).status, 401);

    // Legacy /sub-owners endpoints are completely removed (404)
    const removedSubEndpoint = await env.req('/sub-owners', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Removed', email: 'removed@partner.test', password: 'SubXPassword#2026' },
    });
    assert.equal(removedSubEndpoint.status, 404);
    assert.equal((await env.req('/sub-owners', { token: ownerToken })).status, 404);

    // Business Admin created, logged in, then disabled -> immediately revoked
    const createdBizAdmin = await env.req('/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Biz Admin X',
        email: 'bizx@alpha.test',
        role: 'Admin',
        password: 'BizXPassword#2026',
      },
    });
    assert.equal(createdBizAdmin.status, 201);
    const bizAdminToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'bizx@alpha.test', password: 'BizXPassword#2026' },
      })
    ).data.token as string;
    assert.equal((await env.req('/auth/me', { token: bizAdminToken })).status, 200);

    await env.req(`/users/${createdBizAdmin.data.user.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { status: 'disabled' },
    });
    assert.equal((await env.req('/auth/me', { token: bizAdminToken })).status, 401);

    // Root Owner account cannot be disabled or demoted
    const rootBlock = await env.req('/users/u_alpha_owner', {
      method: 'PATCH',
      token: ownerToken,
      body: { status: 'disabled', role: 'Viewer' },
    });
    assert.equal(rootBlock.status, 403);
  });

  it('16. Blocks unauthorized tenant switches and throttles repeated tampering attempts', async () => {
    const env = await startTestServer({
      rateLimitOptions: { maxFreeAttempts: 2, baseCooldownMs: 250, maxCooldownMs: 1_000 },
    });
    cleanupQueue.push(() => env.close());

    await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });

    env.authService.registerAuthUser({
      email: 'alpha-only@alpha.test',
      name: 'Alpha Only',
      password: 'AlphaOnlyPassword#2026',
      role: 'Admin',
      actorRole: 'business_user',
      tenantId: 't_alpha',
      allowedTenantIds: ['t_alpha'],
      platformScope: 'tenant',
    });

    const alphaToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'alpha-only@alpha.test', password: 'AlphaOnlyPassword#2026' },
      })
    ).data.token as string;

    for (let i = 0; i < 3; i++) {
      const deny = await env.req('/auth/switch-tenant', {
        method: 'POST',
        token: alphaToken,
        body: { tenantId: 't_beta' },
      });
      assert.equal(deny.status, 403);
    }
    const throttled = await env.req('/auth/switch-tenant', {
      method: 'POST',
      token: alphaToken,
      body: { tenantId: 't_beta' },
    });
    assert.equal(throttled.status, 429);
  });

  it('17. Verifies multi-file Signal/Baileys encrypted migration, backup preservation, and partial migration rejection', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autorebh-mig-full-'));
    cleanupQueue.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const key = crypto.randomBytes(32).toString('hex');

    const tenantDir = path.join(dir, 't_alpha');
    fs.mkdirSync(tenantDir, { recursive: true });
    fs.writeFileSync(
      path.join(tenantDir, 'creds.json'),
      JSON.stringify({
        noiseKey: { private: 'nk', public: 'np' },
        signedIdentityKey: { private: 'ik', public: 'ip' },
        me: { id: '201077778888@s.whatsapp.net', name: 'Full Session' },
        registered: true,
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(tenantDir, 'app-state-sync-key-1.json'),
      JSON.stringify({ keyData: Buffer.from('app-state-secret').toString('base64') }),
      'utf8'
    );

    const mig = migratePlaintextAuthDirectory(tenantDir, key);
    assert.equal(mig.migrated, true);
    assert.equal(mig.migratedFiles.length, 2);
    // Encrypted backups are kept rather than silently deleted
    assert.equal(fs.existsSync(path.join(tenantDir, 'creds.json.bak')), true);

    // Full Baileys auth state loads encrypted creds + Signal keys cleanly
    const { state } = await useEncryptedMultiFileAuthState(tenantDir, key);
    assert.equal(state.creds.me?.id, '201077778888@s.whatsapp.net');
    const appState = await state.keys.get('app-state-sync-key', ['1']);
    assert.equal(Buffer.from(appState['1']!.keyData!).toString('utf8'), 'app-state-secret');

    // Dropping an unencrypted file alongside encrypted files creates a partial migration -> rejected loudly
    fs.writeFileSync(path.join(tenantDir, 'session-rogue.json'), JSON.stringify({ rogue: true }), 'utf8');
    const inspection = inspectEncryptedAuthDir(tenantDir, key);
    assert.equal(inspection.state, 'invalid');
    assert.equal(inspection.credentialsEncrypted, false);

    // WhatsApp manager refuses to connect a partially migrated directory and flags partial_migration
    const store = buildMultiTenantStore();
    store.sessions = [makeSession('t_alpha', { status: 'Disconnected' })];
    let socketCalls = 0;
    const mgr = createWhatsAppManager({
      getStore: () => store,
      saveStore: () => {},
      addAuditLog: () => ({} as never),
      authBaseDir: dir,
      encryptionKey: key,
      createSocket: () => {
        socketCalls += 1;
        return new FakeSocket();
      },
    });
    cleanupQueue.push(() => mgr.disposeAll());

    const rec = await mgr.recoverLiveWhatsAppSessions();
    assert.equal(socketCalls, 0);
    assert.equal(rec[0].action, 'reconciled_auth_failed');
    assert.equal(store.sessions[0].credentialsEncrypted, false);
    assert.equal(store.sessions[0].credentialEncryptionStatus, 'partial_migration');
  });

  it('18. Persists session via HttpOnly cookie across page reloads and enforces anti-CSRF header on cookie mutations', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    const setup = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    assert.equal(setup.status, 201);
    assert.ok(setup.setCookie.includes('ar_session='));
    assert.ok(setup.setCookie.includes('HttpOnly'));

    const cookiePair = setup.setCookie.split(';')[0];

    // Simulated browser refresh: /auth/status with cookie and NO Bearer header stays authenticated
    const statusRes = await env.req('/auth/status', {
      headers: { Cookie: cookiePair },
    });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.authenticated, true);
    assert.equal(statusRes.data.user.email, 'owner@autorebh.test');

    // Cookie-authenticated mutation without X-Requested-With fails with 403 (CSRF protection)
    const csrfBlocked = await env.req('/contacts', {
      method: 'POST',
      headers: { Cookie: cookiePair },
      body: { name: 'CSRF Probe', phone: '+201055512345' },
    });
    assert.equal(csrfBlocked.status, 403);

    // Cookie-authenticated mutation WITH X-Requested-With: AutoRebh-SPA succeeds
    const allowed = await env.req('/contacts', {
      method: 'POST',
      headers: { Cookie: cookiePair, 'X-Requested-With': 'AutoRebh-SPA' },
      body: { name: 'Cookie Contact', phone: '+201055512345' },
    });
    assert.equal(allowed.status, 201);

    // Logout clears cookie and invalidates session
    const logout = await env.req('/auth/logout', {
      method: 'POST',
      headers: { Cookie: cookiePair, 'X-Requested-With': 'AutoRebh-SPA' },
    });
    assert.equal(logout.status, 200);
    assert.ok(logout.setCookie.includes('Max-Age=0'));

    const afterLogout = await env.req('/auth/status', {
      headers: { Cookie: cookiePair },
    });
    assert.equal(afterLogout.data.authenticated, false);
  });
});

describe('Feature: Personal User Profile & Account Settings', () => {
  it('19. GET and PATCH /users/me updates personal profile and synchronizes linked entities without role elevation', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    // Setup initial Root Owner
    const setup = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Initial Root Owner',
        email: 'owner@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    assert.equal(setup.status, 201);
    const token = setup.data.token;

    // 1. GET /users/me returns authenticated user context and tenant
    const getRes = await env.req('/users/me', { token });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.data.user.email, 'owner@autorebh.test');
    assert.equal(getRes.data.user.name, 'Initial Root Owner');
    assert.equal(getRes.data.tenant.id, 't_alpha');

    // 2. PATCH /users/me updates Full Name
    const patchRes = await env.req('/users/me', {
      method: 'PATCH',
      token,
      body: { name: 'Eng Mohamed Mahmoud' },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.ok, true);
    assert.equal(patchRes.data.user.name, 'Eng Mohamed Mahmoud');

    // Verify linked ownerProfile was updated
    assert.equal(env.store.ownerProfile?.name, 'Eng Mohamed Mahmoud');

    // 3. Name validation: reject too short (< 2 chars)
    const shortNameRes = await env.req('/users/me', {
      method: 'PATCH',
      token,
      body: { name: 'A' },
    });
    assert.equal(shortNameRes.status, 400);

    // 4. Role elevation attempt is ignored/prevented
    const exploitRes = await env.req('/users/me', {
      method: 'PATCH',
      token,
      body: { role: 'Viewer', tenantId: 't_beta', permissions: ['fake:permission'] },
    });
    assert.equal(exploitRes.status, 200);
    assert.equal(exploitRes.data.user.role, 'Owner');
    assert.equal(exploitRes.data.user.tenantId, 't_alpha');
  });

  it('20. POST /users/me/avatar validates magic bytes, size limits, serves safely, and cleans up on DELETE', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    const setup = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Avatar Tester',
        email: 'avatar@autorebh.test',
        password: 'StrongPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    const token = setup.data.token;

    // 1. Reject plain text / invalid format
    const invalidFormat = await env.req('/users/me/avatar', {
      method: 'POST',
      token,
      body: { dataUrl: 'data:image/png;base64,' + Buffer.from('not an image').toString('base64') },
    });
    assert.equal(invalidFormat.status, 400);
    assert.match(invalidFormat.data.error, /Unsupported image format/i);

    // 2. Upload valid PNG image (valid magic bytes: 89 50 4E 47 ...)
    const pngMagicBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const validUpload = await env.req('/users/me/avatar', {
      method: 'POST',
      token,
      body: { dataUrl: 'data:image/png;base64,' + pngMagicBytes.toString('base64') },
    });
    assert.equal(validUpload.status, 200);
    assert.equal(validUpload.data.ok, true);
    assert.ok(validUpload.data.avatarUrl.startsWith('/api/v1/avatars/avatar_'));
    assert.ok(validUpload.data.avatarUrl.endsWith('.png'));

    const avatarUrl = validUpload.data.avatarUrl;
    const avatarFilename = avatarUrl.split('/').pop();

    // 3. GET /avatars/:filename returns image
    const fetchAvatar = await env.req(`/avatars/${avatarFilename}`);
    assert.equal(fetchAvatar.status, 200);

    // 4. Path traversal attempt is blocked
    const traversal = await env.req('/avatars/%2e%2e%2f%2e%2e%2fpackage.json');
    assert.equal(traversal.status, 400);

    // 5. DELETE /users/me/avatar removes picture
    const deleteAvatar = await env.req('/users/me/avatar', {
      method: 'DELETE',
      token,
    });
    assert.equal(deleteAvatar.status, 200);
    assert.equal(deleteAvatar.data.ok, true);
    assert.equal(deleteAvatar.data.user.avatarUrl, undefined);

    // After deletion, avatar file should be gone
    const fetchAfterDelete = await env.req(`/avatars/${avatarFilename}`);
    assert.equal(fetchAfterDelete.status, 404);
  });

  it('21. POST /users/me/change-password validates current password, confirmation, and revokes active sessions', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    const setup = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Password Tester',
        email: 'pw@autorebh.test',
        password: 'InitialPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    const token = setup.data.token;

    // 1. Mismatched confirmation fails
    const mismatch = await env.req('/users/me/change-password', {
      method: 'POST',
      token,
      body: {
        currentPassword: 'InitialPassword#2026',
        newPassword: 'BrandNewPassword#2026',
        confirmPassword: 'DifferentPassword#2026',
      },
    });
    assert.equal(mismatch.status, 400);
    assert.match(mismatch.data.error, /do not match/i);

    // 2. Wrong current password fails with 401
    const wrongCurrent = await env.req('/users/me/change-password', {
      method: 'POST',
      token,
      body: {
        currentPassword: 'WrongPassword#2026',
        newPassword: 'BrandNewPassword#2026',
        confirmPassword: 'BrandNewPassword#2026',
      },
    });
    assert.equal(wrongCurrent.status, 401);
    assert.match(wrongCurrent.data.error, /Current password is incorrect/i);

    // 3. Short new password fails (< 8 chars)
    const shortPw = await env.req('/users/me/change-password', {
      method: 'POST',
      token,
      body: {
        currentPassword: 'InitialPassword#2026',
        newPassword: 'short',
        confirmPassword: 'short',
      },
    });
    assert.equal(shortPw.status, 400);
    assert.match(shortPw.data.error, /at least 8 characters/i);

    // 4. Successful password change revokes active session
    const successChange = await env.req('/users/me/change-password', {
      method: 'POST',
      token,
      body: {
        currentPassword: 'InitialPassword#2026',
        newPassword: 'BrandNewPassword#2026',
        confirmPassword: 'BrandNewPassword#2026',
      },
    });
    assert.equal(successChange.status, 200);
    assert.equal(successChange.data.ok, true);
    assert.equal(successChange.data.requireRelogin, true);

    // Old session token is now revoked
    const testOldToken = await env.req('/users/me', { token });
    assert.equal(testOldToken.status, 401);

    // Signing in with new password succeeds
    const newLogin = await env.req('/auth/login', {
      method: 'POST',
      body: {
        email: 'pw@autorebh.test',
        password: 'BrandNewPassword#2026',
      },
    });
    assert.equal(newLogin.status, 200);
    assert.ok(newLogin.data.token);

    // GET /users/me works with fresh token
    const testNewToken = await env.req('/users/me', { token: newLogin.data.token });
    assert.equal(testNewToken.status, 200);
    assert.equal(testNewToken.data.user.email, 'pw@autorebh.test');
  });

  it('22. Enforces strict lower-role hierarchy on DELETE /users/:id and DELETE /admins/:id with session revocation', async () => {
    const env = await startTestServer();
    cleanupQueue.push(() => env.close());

    const setupRes = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'RootPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
      },
    });
    assert.equal(setupRes.status, 201);
    const rootToken = setupRes.data.token as string;

    // Create Owner Admin (rank 5) via /admins
    const oa1Res = await env.req('/admins', {
      method: 'POST',
      token: rootToken,
      body: {
        scopeType: 'owner',
        scopeId: 'owner',
        name: 'Owner Admin 1',
        email: 'oa1@autorebh.test',
        password: 'Password#2026',
      },
    });
    assert.equal(oa1Res.status, 201);
    const oa2Res = await env.req('/admins', {
      method: 'POST',
      token: rootToken,
      body: {
        scopeType: 'owner',
        scopeId: 'owner',
        name: 'Owner Admin 2',
        email: 'oa2@autorebh.test',
        password: 'Password#2026',
      },
    });
    assert.equal(oa2Res.status, 201);

    const oa1Token = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'oa1@autorebh.test', password: 'Password#2026' },
      })
    ).data.token as string;

    // Sub-owner feature removed: /sub-owners returns 404 and scopeType: 'sub_owner' is rejected
    assert.equal((await env.req('/sub-owners', { token: rootToken })).status, 404);
    assert.equal(
      (
        await env.req('/admins', {
          method: 'POST',
          token: rootToken,
          body: {
            scopeType: 'sub_owner',
            scopeId: 'so_removed',
            name: 'Invalid Sub Admin',
            email: 'invalid-sub@autorebh.test',
            password: 'Password#2026',
          },
        })
      ).status,
      400
    );

    // Create Business Admin (rank 2) and Editor (rank 1) inside Alpha via /users
    const baRes = await env.req('/users', {
      method: 'POST',
      token: rootToken,
      body: {
        name: 'Biz Admin',
        email: 'ba@alpha.test',
        role: 'Admin',
        password: 'Password#2026',
      },
    });
    assert.equal(baRes.status, 201);
    const baUserId = baRes.data.user.id as string;

    const baToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'ba@alpha.test', password: 'Password#2026' },
      })
    ).data.token as string;

    const edRes = await env.req('/users', {
      method: 'POST',
      token: baToken,
      body: {
        name: 'Editor User',
        email: 'ed@alpha.test',
        role: 'Agent',
        password: 'Password#2026',
      },
    });
    assert.equal(edRes.status, 201);
    const edUserId = edRes.data.user.id as string;

    const edToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'ed@alpha.test', password: 'Password#2026' },
      })
    ).data.token as string;

    // Also add Beta team user to confirm cross-tenant DELETE returns 404
    const betaUser = {
      id: 'u_beta_agent_del',
      tenantId: 't_beta',
      name: 'Beta Agent',
      email: 'betaagent@beta.test',
      role: 'Agent' as const,
      title: 'Agent',
      status: 'active' as const,
      activeConversations: 0,
      avgResponseMinutes: 5,
    };
    env.store.users.push(betaUser);

    // 1. Root Owner cannot be removed
    assert.equal(
      (await env.req('/users/u_alpha_owner', { method: 'DELETE', token: rootToken })).status,
      403
    );

    // 2. Self-deletion blocked
    assert.equal(
      (await env.req(`/admins/${oa1Res.data.admin.id}`, { method: 'DELETE', token: oa1Token })).status,
      403
    );
    assert.equal(
      (await env.req(`/users/${baUserId}`, { method: 'DELETE', token: baToken })).status,
      403
    );

    // 3. Owner Admin has full Owner parity to suspend/delete another Owner Admin (except Root Owner and self)
    assert.equal(
      (await env.req(`/admins/${oa2Res.data.admin.id}`, { method: 'DELETE', token: oa1Token })).status,
      200
    );

    // 4. Editor cannot delete anyone (403)
    assert.equal(
      (await env.req(`/users/${baUserId}`, { method: 'DELETE', token: edToken })).status,
      403
    );

    // 5. Business Admin cannot delete higher role (Owner) or cross-tenant user
    assert.equal(
      (await env.req('/users/u_alpha_owner', { method: 'DELETE', token: baToken })).status,
      403
    );
    assert.equal(
      (await env.req(`/users/${betaUser.id}`, { method: 'DELETE', token: baToken })).status,
      404
    );

    // 6. Business Admin CAN delete lower-ranked Editor in same tenant, revoking Editor's active session immediately
    assert.equal((await env.req('/contacts', { token: edToken })).status, 200);
    const delEd = await env.req(`/users/${edUserId}`, { method: 'DELETE', token: baToken });
    assert.equal(delEd.status, 200);
    assert.equal(delEd.data.ok, true);
    assert.equal((await env.req('/contacts', { token: edToken })).status, 401);
    assert.equal(
      env.store.users.some((u) => u.id === edUserId),
      false
    );

    // 7. Owner Admin CAN delete lower-ranked Business Admin
    const delBa = await env.req(`/users/${baUserId}`, { method: 'DELETE', token: oa1Token });
    assert.equal(delBa.status, 200);
    assert.equal((await env.req('/contacts', { token: baToken })).status, 401);

    // 8. Root Owner CAN delete Owner Admin (and immediately revokes their session)
    assert.equal((await env.req('/auth/me', { token: oa1Token })).status, 200);
    const delOa1 = await env.req(`/admins/${oa1Res.data.admin.id}`, { method: 'DELETE', token: rootToken });
    assert.equal(delOa1.status, 200);
    assert.equal((await env.req('/auth/me', { token: oa1Token })).status, 401);
  });

  it('23. Restricts Business Profile & Social Media connection management strictly to business_admin (blocks Owner, Owner Admin, Editor)', async () => {
    resetSocialStoreForTests();
    resetSocialOAuthStatesForTests();
    process.env.WA_AUTH_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.META_APP_ID = 'meta_app_test';
    process.env.META_APP_SECRET = 'meta_secret_test_0123456789';

    const env = await startTestServer();
    cleanupQueue.push(() => {
      resetSocialStoreForTests();
      resetSocialOAuthStatesForTests();
      return env.close();
    });

    const setupRes = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'RootPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    assert.equal(setupRes.status, 201);
    const rootToken = setupRes.data.token as string;

    const oaRes = await env.req('/admins', {
      method: 'POST',
      token: rootToken,
      body: {
        scopeType: 'owner',
        scopeId: 'owner',
        name: 'Owner Admin',
        email: 'oa@autorebh.test',
        password: 'Password#2026',
      },
    });
    assert.equal(oaRes.status, 201);
    const oaToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'oa@autorebh.test', password: 'Password#2026' },
      })
    ).data.token as string;

    const baRes = await env.req('/users', {
      method: 'POST',
      token: rootToken,
      body: {
        name: 'Alpha Business Admin',
        email: 'ba@alpha.test',
        role: 'Admin',
        password: 'Password#2026',
      },
    });
    assert.equal(baRes.status, 201);
    const baToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'ba@alpha.test', password: 'Password#2026' },
      })
    ).data.token as string;

    const edRes = await env.req('/users', {
      method: 'POST',
      token: baToken,
      body: {
        name: 'Alpha Editor',
        email: 'ed@alpha.test',
        role: 'Agent',
        password: 'Password#2026',
      },
    });
    assert.equal(edRes.status, 201);
    const edToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'ed@alpha.test', password: 'Password#2026' },
      })
    ).data.token as string;

    // 1. Inside Owner's own primary company (t_alpha):
    //    - Editor remains blocked (403)
    //    - Owner Admin has equal operational/workspace/platform permissions to Root Owner (200),
    //      except Owner Admin CANNOT remove/suspend/modify Root Owner, while Root Owner CAN remove Owner Admin.
    const edPatchCurrent = await env.req('/tenants/current', {
      method: 'PATCH',
      token: edToken,
      body: { name: 'Illegal Rename by editor' },
    });
    assert.equal(edPatchCurrent.status, 403, 'Expected 403 on PATCH /tenants/current for editor');

    const edPatchBuild = await env.req('/tenants/t_alpha/build', {
      method: 'PATCH',
      token: edToken,
      body: { industry: 'Illegal Change' },
    });
    assert.equal(edPatchBuild.status, 403, 'Expected 403 on PATCH /tenants/t_alpha/build for editor');

    const edStartSocial = await env.req('/social/oauth/start/facebook', {
      method: 'POST',
      token: edToken,
      body: {},
    });
    assert.equal(edStartSocial.status, 403, 'Expected 403 on POST /social/oauth/start/facebook for editor');

    const edOverview = await env.req('/social/overview', { token: edToken });
    assert.equal(edOverview.status, 403, 'Expected 403 on GET /social/overview for editor');

    const oaOverview = await env.req('/social/overview', { token: oaToken });
    assert.equal(oaOverview.status, 200);
    assert.equal(oaOverview.data.canManageConnections, true, 'Expected canManageConnections=true for owner_admin');

    const oaPatchCurrent = await env.req('/tenants/current', {
      method: 'PATCH',
      token: oaToken,
      body: { name: 'Owner HQ Updated By Owner Admin', currency: 'USD' },
    });
    assert.equal(oaPatchCurrent.status, 200);
    assert.equal(oaPatchCurrent.data.tenant.name, 'Owner HQ Updated By Owner Admin');

    const oaPatchBuild = await env.req('/tenants/t_alpha/build', {
      method: 'PATCH',
      token: oaToken,
      body: { industry: 'Omnichannel CRM' },
    });
    assert.equal(oaPatchBuild.status, 200);
    assert.equal(oaPatchBuild.data.tenant.industry, 'Omnichannel CRM');

    const oaStartSocial = await env.req('/social/oauth/start/facebook', {
      method: 'POST',
      token: oaToken,
      body: {},
    });
    assert.equal(oaStartSocial.status, 200);
    assert.ok(String(oaStartSocial.data.url).includes('facebook.com'));

    const oaBackups = await env.req('/platform/backups', { token: oaToken });
    assert.equal(oaBackups.status, 200);

    // Owner Admin invited via POST /users/invite with role=Owner gets platformScope='platform', all tenants & exact Owner permissions
    const inviteOaRes = await env.req('/users/invite', {
      method: 'POST',
      token: oaToken,
      body: { name: 'Invited Owner Admin', email: 'invited-oa@autorebh.test', role: 'Owner' },
    });
    assert.equal(inviteOaRes.status, 201);
    assert.equal(inviteOaRes.data.authAccount.platformScope, 'platform');
    assert.equal(inviteOaRes.data.authAccount.actorRole, 'owner_admin');
    assert.equal(inviteOaRes.data.authAccount.role, 'Owner');
    assert.ok(inviteOaRes.data.authAccount.permissions.includes('platform:hierarchy'));
    assert.ok(inviteOaRes.data.authAccount.permissions.includes('platform:backups'));
    assert.ok(inviteOaRes.data.authAccount.permissions.includes('settings:manage'));
    assert.ok(inviteOaRes.data.authAccount.allowedTenantIds.includes('t_beta'));

    // Promoting an existing tenant Agent to role=Owner via PATCH /users/:id upgrades them to platform owner_admin
    const promoRes = await env.req(`/users/${edRes.data.user.id}`, {
      method: 'PATCH',
      token: oaToken,
      body: { role: 'Owner' },
    });
    assert.equal(promoRes.status, 200);
    const promoMe = await env.req('/auth/me', { token: edToken });
    assert.equal(promoMe.status, 200);
    assert.equal(promoMe.data.user.platformScope, 'platform');
    assert.equal(promoMe.data.user.actorRole, 'owner_admin');
    assert.equal(promoMe.data.user.role, 'Owner');
    assert.ok(promoMe.data.user.permissions.includes('platform:hierarchy'));
    assert.ok(promoMe.data.user.permissions.includes('platform:backups'));

    // Owner Admin CANNOT disable/delete Root Owner or mutate Root Owner locked phone/email
    const rootTeamUser = env.store.users.find(
      (u) => u.tenantId === 't_alpha' && u.email === 'owner@autorebh.test'
    );
    assert.ok(rootTeamUser, 'Expected Root Owner team user in t_alpha');
    assert.equal(
      (await env.req(`/users/${rootTeamUser.id}`, { method: 'DELETE', token: oaToken })).status,
      403
    );
    assert.equal(
      (
        await env.req(`/users/${rootTeamUser.id}/status`, {
          method: 'PATCH',
          token: oaToken,
          body: { status: 'disabled' },
        })
      ).status,
      403
    );
    assert.equal(
      (await env.req('/owner/claim-phone', { method: 'POST', token: oaToken, body: { phone: '+201000000999' } })).status,
      403
    );

    // Root Owner CAN suspend and restore/remove Owner Admin
    const oaAdminRecordId = oaRes.data.admin.id as string;
    const suspendOa = await env.req(`/admins/${oaAdminRecordId}`, {
      method: 'PATCH',
      token: rootToken,
      body: { status: 'suspended' },
    });
    assert.equal(suspendOa.status, 200);
    assert.equal(suspendOa.data.admin.status, 'suspended');
    const reactivateOa = await env.req(`/admins/${oaAdminRecordId}`, {
      method: 'PATCH',
      token: rootToken,
      body: { status: 'active' },
    });
    assert.equal(reactivateOa.status, 200);

    // 2. Inside Owner's own company (t_alpha, isOwnerCompany === true), Root Owner IS admin and CAN manage Business Profile, Build & Social OAuth
    const ownerWs = await env.req('/workspace', { token: rootToken });
    assert.equal(ownerWs.status, 200);
    assert.equal(ownerWs.data.tenant.isOwnerCompany, true);

    const ownerProfile = await env.req('/tenants/current', {
      method: 'PATCH',
      token: rootToken,
      body: { name: 'Owner HQ Updated', currency: 'USD' },
    });
    assert.equal(ownerProfile.status, 200);
    assert.equal(ownerProfile.data.tenant.name, 'Owner HQ Updated');
    assert.equal(ownerProfile.data.tenant.isOwnerCompany, true);

    const ownerBuild = await env.req('/tenants/t_alpha/build', {
      method: 'PATCH',
      token: rootToken,
      body: { industry: 'Marketing Tech' },
    });
    assert.equal(ownerBuild.status, 200);
    assert.equal(ownerBuild.data.tenant.industry, 'Marketing Tech');

    const ownerSocialOverview = await env.req('/social/overview', { token: rootToken });
    assert.equal(ownerSocialOverview.status, 200);
    assert.equal(ownerSocialOverview.data.canManageConnections, true);

    const ownerStartOauth = await env.req('/social/oauth/start/facebook', {
      method: 'POST',
      token: rootToken,
      body: {},
    });
    assert.equal(ownerStartOauth.status, 200);
    assert.ok(String(ownerStartOauth.data.url).includes('facebook.com'));

    // 3. Business Admin CAN also manage their assigned workspace (t_alpha)
    const baProfile = await env.req('/tenants/current', {
      method: 'PATCH',
      token: baToken,
      body: { name: 'Alpha Verified Profile', currency: 'USD', website: 'https://alpha.example' },
    });
    assert.equal(baProfile.status, 200);
    assert.equal(baProfile.data.tenant.name, 'Alpha Verified Profile');

    // 4. Inside a client Business workspace (t_beta, isOwnerCompany === false):
    //    Root Owner & Owner Admin are BLOCKED (403) — ONLY t_beta's Business Admin can manage it!
    const betaBaRes = await env.req('/admins', {
      method: 'POST',
      token: rootToken,
      body: {
        scopeType: 'business',
        scopeId: 't_beta',
        name: 'Beta Business Admin',
        email: 'ba@beta.test',
        actorRole: 'business_admin',
        role: 'Admin',
        password: 'Password#2026',
      },
    });
    assert.equal(betaBaRes.status, 201);
    const betaBaToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'ba@beta.test', password: 'Password#2026' },
      })
    ).data.token as string;

    const switchToBeta = await env.req('/auth/switch-tenant', {
      method: 'POST',
      token: rootToken,
      body: { tenantId: 't_beta' },
    });
    assert.equal(switchToBeta.status, 200);
    assert.equal(switchToBeta.data.tenant.isOwnerCompany, false);

    assert.equal(
      (await env.req('/tenants/current', { method: 'PATCH', token: rootToken, body: { name: 'Root Overwrite Beta' } })).status,
      403
    );
    assert.equal(
      (await env.req('/tenants/t_beta/build', { method: 'PATCH', token: rootToken, body: { industry: 'Root Overwrite' } })).status,
      403
    );
    assert.equal(
      (await env.req('/social/oauth/start/facebook', { method: 'POST', token: rootToken, body: {} })).status,
      403
    );
    const rootBetaOverview = await env.req('/social/overview', { token: rootToken });
    assert.equal(rootBetaOverview.status, 200);
    assert.equal(rootBetaOverview.data.canManageConnections, false);

    // Beta's own Business Admin succeeds (200)
    const betaBaProfile = await env.req('/tenants/current', {
      method: 'PATCH',
      token: betaBaToken,
      body: { name: 'Beta Verified Profile' },
    });
    assert.equal(betaBaProfile.status, 200);
    assert.equal(betaBaProfile.data.tenant.name, 'Beta Verified Profile');

    const betaBaBuild = await env.req('/tenants/t_beta/build', {
      method: 'PATCH',
      token: betaBaToken,
      body: { industry: 'Retail' },
    });
    assert.equal(betaBaBuild.status, 200);
    assert.equal(betaBaBuild.data.tenant.industry, 'Retail');

    const betaBaOverview = await env.req('/social/overview', { token: betaBaToken });
    assert.equal(betaBaOverview.status, 200);
    assert.equal(betaBaOverview.data.canManageConnections, true);

    const betaBaOauth = await env.req('/social/oauth/start/facebook', {
      method: 'POST',
      token: betaBaToken,
      body: {},
    });
    assert.equal(betaBaOauth.status, 200);
    assert.ok(String(betaBaOauth.data.url).includes('facebook.com'));
  });

  it('24. Activates ONLY user-selected Meta Social Media pages, enforces business_admin on page mutations, and permanently removes deleted pages', async () => {
    resetSocialStoreForTests();
    resetSocialOAuthStatesForTests();
    process.env.WA_AUTH_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    process.env.META_APP_ID = 'meta_app_test';
    process.env.META_APP_SECRET = 'meta_secret_test_0123456789';

    const env = await startTestServer();
    cleanupQueue.push(() => {
      resetSocialStoreForTests();
      resetSocialOAuthStatesForTests();
      return env.close();
    });

    const setupRes = await env.req('/auth/setup', {
      method: 'POST',
      body: {
        name: 'Root Owner',
        email: 'owner@autorebh.test',
        password: 'RootPassword#2026',
        setupSecret: TEST_BOOTSTRAP_SECRET,
        tenantId: 't_alpha',
      },
    });
    assert.equal(setupRes.status, 201);
    const rootToken = setupRes.data.token as string;
    const rootAuthId = setupRes.data.user.id as string;

    // Create Business Admin specifically for client business t_beta (while t_alpha is Owner's own company)
    const baRes24 = await env.req('/admins', {
      method: 'POST',
      token: rootToken,
      body: {
        scopeType: 'business',
        scopeId: 't_beta',
        name: 'Beta Business Admin',
        email: 'ba@beta.test',
        actorRole: 'business_admin',
        role: 'Admin',
        password: 'Password#2026',
      },
    });
    assert.equal(baRes24.status, 201);
    const betaBaAuthId = (env.store.authUsers || []).find((u) => u.email === 'ba@beta.test')!.id;
    const baToken = (
      await env.req('/auth/login', {
        method: 'POST',
        body: { email: 'ba@beta.test', password: 'Password#2026' },
      })
    ).data.token as string;

    // Switch Root Owner to client business t_beta (non-owner workspace)
    assert.equal(
      (await env.req('/auth/switch-tenant', { method: 'POST', token: rootToken, body: { tenantId: 't_beta' } })).status,
      200
    );

    // Stage 3 discovered Facebook pages on client business t_beta without activating any of them yet
    const staged = createPendingSocialSelection({
      tenantId: 't_beta',
      userId: betaBaAuthId,
      userName: 'Beta Business Admin',
      platform: 'facebook',
      flow: 'facebook',
      candidates: [
        {
          candidateId: 'pg_one',
          providerAccountId: 'pg_one',
          accountName: 'Beta Main Store',
          accountType: 'facebook_page',
          accessTokenEnc: encryptSocialToken('page_tok_1'),
          userTokenEnc: encryptSocialToken('user_tok_beta'),
          permissions: [{ scope: 'pages_show_list', label: 'Pages', granted: true }],
          providerIdentifiers: { pageId: 'pg_one' },
          scope: 'pages_show_list,pages_messaging',
          alreadyConnected: false,
        },
        {
          candidateId: 'pg_two',
          providerAccountId: 'pg_two',
          accountName: 'Beta Unused Page',
          accountType: 'facebook_page',
          accessTokenEnc: encryptSocialToken('page_tok_2'),
          userTokenEnc: encryptSocialToken('user_tok_beta'),
          permissions: [{ scope: 'pages_show_list', label: 'Pages', granted: true }],
          providerIdentifiers: { pageId: 'pg_two' },
          scope: 'pages_show_list,pages_messaging',
          alreadyConnected: false,
        },
        {
          candidateId: 'pg_three',
          providerAccountId: 'pg_three',
          accountName: 'Beta VIP Outlet',
          accountType: 'facebook_page',
          accessTokenEnc: encryptSocialToken('page_tok_3'),
          userTokenEnc: encryptSocialToken('user_tok_beta'),
          permissions: [{ scope: 'pages_show_list', label: 'Pages', granted: true }],
          providerIdentifiers: { pageId: 'pg_three' },
          scope: 'pages_show_list,pages_messaging',
          alreadyConnected: false,
        },
      ],
    });

    // Zero accounts are saved/active before confirmation
    assert.equal(listSocialAccounts('t_beta').length, 0);

    // Root Owner cannot inspect or confirm pending page selection in client business t_beta (403)
    assert.equal((await env.req(`/social/oauth/selection/${staged.id}`, { token: rootToken })).status, 403);
    assert.equal(
      (
        await env.req(`/social/oauth/selection/${staged.id}/confirm`, {
          method: 'POST',
          token: rootToken,
          body: { selectedIds: ['pg_one'] },
        })
      ).status,
      403
    );

    // Beta Business Admin inspects candidates (token secrets never exposed)
    const inspectRes = await env.req(`/social/oauth/selection/${staged.id}`, { token: baToken });
    assert.equal(inspectRes.status, 200);
    assert.equal(inspectRes.data.candidates.length, 3);
    assert.equal(JSON.stringify(inspectRes.data).includes('page_tok_'), false);

    // Beta Business Admin confirms ONLY pg_one and pg_three (omitting pg_two)
    const confirmRes = await env.req(`/social/oauth/selection/${staged.id}/confirm`, {
      method: 'POST',
      token: baToken,
      body: { selectedIds: ['pg_one', 'pg_three'] },
    });
    assert.equal(confirmRes.status, 200);
    assert.equal(confirmRes.data.connectedCount, 2);
    assert.equal(confirmRes.data.accounts.length, 2);

    const saved = listSocialAccounts('t_beta');
    assert.equal(saved.length, 2);
    assert.deepEqual(
      saved.map((a) => a.providerAccountId).sort(),
      ['pg_one', 'pg_three']
    );
    assert.equal(saved.every((a) => a.enabled && a.status === 'connected'), true);
    assert.equal(saved.some((a) => a.providerAccountId === 'pg_two'), false);

    // Root Owner blocked from toggling or deleting pages in client business t_beta (403)
    const accOneId = saved.find((a) => a.providerAccountId === 'pg_one')!.id;
    const accThreeId = saved.find((a) => a.providerAccountId === 'pg_three')!.id;
    assert.equal(
      (await env.req(`/social/accounts/${accOneId}/toggle`, { method: 'PATCH', token: rootToken, body: { enabled: false } })).status,
      403
    );
    assert.equal(
      (await env.req(`/social/accounts/${accThreeId}`, { method: 'DELETE', token: rootToken })).status,
      403
    );

    // Disabling pg_one removes it from active webhook lookup and blocks publishing
    const toggleOff = await env.req(`/social/accounts/${accOneId}/toggle`, {
      method: 'PATCH',
      token: baToken,
      body: { enabled: false },
    });
    assert.equal(toggleOff.status, 200);
    assert.equal(findSocialAccountsForWebhook('facebook', 'pg_one').length, 0);

    const disabledPub = await env.req(`/social/accounts/${accOneId}/publish`, {
      method: 'POST',
      token: baToken,
      body: { caption: 'Should fail while disabled', mediaType: 'text' },
    });
    assert.equal(disabledPub.status, 400);

    // Beta Business Admin permanently removes pg_three
    const delThree = await env.req(`/social/accounts/${accThreeId}`, {
      method: 'DELETE',
      token: baToken,
    });
    assert.equal(delThree.status, 200);
    assert.equal(delThree.data.deleted, true);
    assert.equal(listSocialAccounts('t_beta').some((a) => a.id === accThreeId), false);
    assert.equal(findSocialAccountsForWebhook('facebook', 'pg_three').length, 0);

    // Root Owner switches back to Owner's own company (t_alpha) and CAN selectively confirm & delete pages there
    assert.equal(
      (await env.req('/auth/switch-tenant', { method: 'POST', token: rootToken, body: { tenantId: 't_alpha' } })).status,
      200
    );
    const ownerStaged = createPendingSocialSelection({
      tenantId: 't_alpha',
      userId: rootAuthId,
      userName: 'Root Owner',
      platform: 'facebook',
      flow: 'facebook',
      candidates: [
        {
          candidateId: 'owner_pg_1',
          providerAccountId: 'owner_pg_1',
          accountName: 'Marka Official Page',
          accountType: 'facebook_page',
          accessTokenEnc: encryptSocialToken('owner_tok_1'),
          userTokenEnc: encryptSocialToken('owner_user_tok'),
          permissions: [{ scope: 'pages_show_list', label: 'Pages', granted: true }],
          providerIdentifiers: { pageId: 'owner_pg_1' },
          scope: 'pages_show_list',
          alreadyConnected: false,
        },
        {
          candidateId: 'owner_pg_2',
          providerAccountId: 'owner_pg_2',
          accountName: 'Marka Spare Page',
          accountType: 'facebook_page',
          accessTokenEnc: encryptSocialToken('owner_tok_2'),
          userTokenEnc: encryptSocialToken('owner_user_tok'),
          permissions: [{ scope: 'pages_show_list', label: 'Pages', granted: true }],
          providerIdentifiers: { pageId: 'owner_pg_2' },
          scope: 'pages_show_list',
          alreadyConnected: false,
        },
      ],
    });
    const ownerConfirm = await env.req(`/social/oauth/selection/${ownerStaged.id}/confirm`, {
      method: 'POST',
      token: rootToken,
      body: { selectedIds: ['owner_pg_1'] },
    });
    assert.equal(ownerConfirm.status, 200);
    assert.equal(ownerConfirm.data.connectedCount, 1);
    const ownerSaved = listSocialAccounts('t_alpha');
    assert.equal(ownerSaved.length, 1);
    assert.equal(ownerSaved[0].providerAccountId, 'owner_pg_1');
  });
});


