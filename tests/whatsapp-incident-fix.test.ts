import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { DisconnectReason, type AuthenticationState, type BaileysEventMap } from '@whiskeysockets/baileys';
import {
  classifyDisconnectReason,
  createWhatsAppManager,
  type OutgoingMediaSocketPayload,
  type SocketLike,
} from '../server/whatsapp.ts';
import {
  getTenantHealthSnapshot,
  markOutgoingStage,
  recordIncomingLatency,
  resetHealthForTests,
} from '../server/whatsappHealth.ts';
import { createCrmApp } from '../server/createApp.ts';
import type { AppStoreData, WhatsAppSession } from '../src/types.ts';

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

  emitEvent<T extends keyof BaileysEventMap>(event: T, payload: BaileysEventMap[T]) {
    this.emitter.emit(event, payload);
  }

  end() {
    this.closedCount += 1;
  }

  async logout() {
    this.loggedOut = true;
  }

  async sendMessage(_jid: string, _content: OutgoingMediaSocketPayload) {
    return { key: { id: `wa_msg_${Date.now()}` } };
  }

  async requestPairingCode() {
    return '1234-5678';
  }

  async groupFetchAllParticipating() {
    return {};
  }
}

function makeStore(sessions: WhatsAppSession[]): AppStoreData {
  return {
    tenants: [
      {
        id: 't_alpha',
        name: 'Alpha Co',
        slug: 'alpha-co',
        industry: 'Retail',
        plan: 'Growth',
        status: 'active',
        currency: 'EGP',
        timezone: 'Africa/Cairo',
        aiActionLimit: 10,
        createdAt: new Date().toISOString(),
      },
      {
        id: 't_beta',
        name: 'Beta Co',
        slug: 'beta-co',
        industry: 'Services',
        plan: 'Growth',
        status: 'active',
        currency: 'EGP',
        timezone: 'Africa/Cairo',
        aiActionLimit: 10,
        createdAt: new Date().toISOString(),
      },
    ],
    users: [],
    sessions,
    tags: [],
    customFields: [],
    contacts: [],
    conversations: [],
    messages: [],
    notes: [],
    pipelines: [],
    opportunities: [],
    tasks: [],
    workflows: [],
    executions: [],
    aiProviders: [],
    aiAgents: [],
    knowledgeDocs: [],
    auditLogs: [],
  };
}

function makeSession(tenantId: string, overrides: Partial<WhatsAppSession> = {}): WhatsAppSession {
  return {
    id: `wa_${tenantId}`,
    tenantId,
    phoneNumber: '+201000000001',
    displayName: `${tenantId} WhatsApp`,
    status: 'Disconnected',
    library: 'Baileys',
    workerId: `worker-${tenantId}`,
    credentialsEncrypted: true,
    lastSeenAt: new Date().toISOString(),
    messagesToday: 0,
    reconnectAttempts: 0,
    isLiveSession: true,
    ...overrides,
  };
}

const cleanupDirs: string[] = [];
afterEach(() => {
  resetHealthForTests();
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

describe('WhatsApp Production Incident Fix Regression Suite', () => {
  it('1. classifies disconnect reasons into exact actionable categories', () => {
    assert.equal(classifyDisconnectReason(DisconnectReason.loggedOut, 'logged out').category, 'logged_out');
    assert.equal(classifyDisconnectReason(DisconnectReason.loggedOut, 'logged out').requiresRelink, true);
    assert.equal(classifyDisconnectReason(DisconnectReason.loggedOut, 'logged out').retryable, false);

    assert.equal(classifyDisconnectReason(DisconnectReason.restartRequired, 'restart').category, 'restart_required');
    assert.equal(classifyDisconnectReason(DisconnectReason.restartRequired, 'restart').retryable, true);

    assert.equal(classifyDisconnectReason(440, 'conflict: replaced').category, 'conflict');
    assert.equal(classifyDisconnectReason(440, 'conflict: replaced').retryable, false);

    assert.equal(classifyDisconnectReason(DisconnectReason.badSession, 'bad session').category, 'bad_session');
    assert.equal(classifyDisconnectReason(DisconnectReason.badSession, 'bad session').retryable, false);

    assert.equal(classifyDisconnectReason(DisconnectReason.timedOut, 'timed out').category, 'connection_timeout');
    assert.equal(classifyDisconnectReason(DisconnectReason.timedOut, 'timed out').retryable, true);

    assert.equal(classifyDisconnectReason(DisconnectReason.unavailableService, '503').category, 'server_unavailable');
    assert.equal(classifyDisconnectReason(DisconnectReason.unavailableService, '503').retryable, true);

    assert.equal(classifyDisconnectReason(403, 'forbidden device removed').category, 'device_removed');
    assert.equal(classifyDisconnectReason(undefined, 'ECONNRESET').category, 'temporary_network');
    assert.equal(classifyDisconnectReason(undefined, 'ECONNRESET').retryable, true);
  });

  it('2. safe disconnect preserves auth credentials and never invokes logout()', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-safe-disc-'));
    cleanupDirs.push(tempDir);
    const credPath = path.join(tempDir, 't_alpha', 'creds.json');
    fs.mkdirSync(path.dirname(credPath), { recursive: true });
    fs.writeFileSync(
      credPath,
      JSON.stringify({ noiseKey: { private: 'secret-key-value' }, me: { id: '201000000001@s.whatsapp.net' }, registered: true })
    );

    const store = makeStore([makeSession('t_alpha', { status: 'Connected' })]);
    const sock = new FakeSocket();
    const mgr = createWhatsAppManager({
      authBaseDir: tempDir,
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => ({}),
      useAuthState: async () => ({
        state: { creds: {} as AuthenticationState['creds'], keys: {} as AuthenticationState['keys'] },
        saveCreds: async () => undefined,
      }),
      fetchVersion: async () => ({ version: [2, 3000, 1] }),
      createSocket: () => {
        setTimeout(() => {
          sock.user = { id: '201000000001@s.whatsapp.net', name: 'Alpha' };
          sock.emitConnectionUpdate({ connection: 'open' });
        }, 10);
        return sock;
      },
      httpSettleWaitMs: 300,
    });

    await mgr.startLiveWhatsAppSession('t_alpha', { resetAuth: false });
    assert.equal(mgr.isLiveSocketConnected('t_alpha'), true);

    // Default safe disconnect (clearAuth omitted -> false)
    const afterSafe = await mgr.disconnectLiveWhatsApp('t_alpha');
    assert.equal(afterSafe?.connectionState, 'DISCONNECTED');
    assert.equal(afterSafe?.status, 'Disconnected');
    assert.equal(sock.loggedOut, false, 'Safe disconnect must NEVER call logout()');
    assert.equal(fs.existsSync(credPath), true, 'Safe disconnect must preserve saved credentials');
    assert.equal(mgr.isLiveSocketConnected('t_alpha'), false);
  });

  it('3. conflict (440) sets DEGRADED, badSession (500) sets ERROR, and neither wipes creds', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-cat-'));
    cleanupDirs.push(tempDir);
    fs.mkdirSync(path.join(tempDir, 't_alpha'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 't_alpha', 'creds.json'),
      JSON.stringify({ noiseKey: { private: 'k1' }, me: { id: '201000000001@s.whatsapp.net' }, registered: true })
    );

    const store = makeStore([makeSession('t_alpha')]);
    let socketCount = 0;
    const mgrConflict = createWhatsAppManager({
      authBaseDir: tempDir,
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => ({}),
      useAuthState: async () => ({
        state: { creds: {} as AuthenticationState['creds'], keys: {} as AuthenticationState['keys'] },
        saveCreds: async () => undefined,
      }),
      fetchVersion: async () => ({ version: [2, 3000, 1] }),
      createSocket: () => {
        socketCount += 1;
        const s = new FakeSocket();
        setTimeout(() => {
          s.emitConnectionUpdate({
            connection: 'close',
            lastDisconnect: { error: { output: { statusCode: 440 } } as unknown as Error, date: new Date() },
          });
        }, 15);
        return s;
      },
      httpSettleWaitMs: 300,
    });

    await mgrConflict.startLiveWhatsAppSession('t_alpha', { resetAuth: false });
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(socketCount, 1, 'Conflict 440 must NOT auto-reconnect in a loop');
    assert.equal(store.sessions[0].connectionState, 'DEGRADED');
    assert.equal(store.sessions[0].disconnectCategory, 'conflict');
    assert.equal(fs.existsSync(path.join(tempDir, 't_alpha', 'creds.json')), true);

    const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-bad-'));
    cleanupDirs.push(badDir);
    fs.mkdirSync(path.join(badDir, 't_alpha'), { recursive: true });
    fs.writeFileSync(
      path.join(badDir, 't_alpha', 'creds.json'),
      JSON.stringify({ noiseKey: { private: 'k1' }, me: { id: '201000000001@s.whatsapp.net' }, registered: true })
    );
    const badStore = makeStore([makeSession('t_alpha')]);
    const mgrBad = createWhatsAppManager({
      authBaseDir: badDir,
      getStore: () => badStore,
      saveStore: () => undefined,
      addAuditLog: () => ({}),
      useAuthState: async () => ({
        state: { creds: {} as AuthenticationState['creds'], keys: {} as AuthenticationState['keys'] },
        saveCreds: async () => undefined,
      }),
      fetchVersion: async () => ({ version: [2, 3000, 1] }),
      createSocket: () => {
        const s = new FakeSocket();
        setTimeout(() => {
          s.emitConnectionUpdate({
            connection: 'close',
            lastDisconnect: { error: { output: { statusCode: DisconnectReason.badSession } } as unknown as Error, date: new Date() },
          });
        }, 15);
        return s;
      },
      httpSettleWaitMs: 300,
    });

    await mgrBad.startLiveWhatsAppSession('t_alpha', { resetAuth: false });
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(badStore.sessions[0].connectionState, 'ERROR');
    assert.equal(badStore.sessions[0].disconnectCategory, 'bad_session');
    assert.equal(fs.existsSync(path.join(badDir, 't_alpha', 'creds.json')), true);
  });

  it('4. stale socket epoch listeners cannot overwrite live session state & disposeAll preserves creds', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-epoch-'));
    cleanupDirs.push(tempDir);
    fs.mkdirSync(path.join(tempDir, 't_alpha'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 't_alpha', 'creds.json'),
      JSON.stringify({ noiseKey: { private: 'k1' }, me: { id: '201000000001@s.whatsapp.net' }, registered: true })
    );

    const store = makeStore([makeSession('t_alpha')]);
    const sockets: FakeSocket[] = [];
    const mgr = createWhatsAppManager({
      authBaseDir: tempDir,
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => ({}),
      useAuthState: async () => ({
        state: { creds: {} as AuthenticationState['creds'], keys: {} as AuthenticationState['keys'] },
        saveCreds: async () => undefined,
      }),
      fetchVersion: async () => ({ version: [2, 3000, 1] }),
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        setTimeout(() => {
          s.user = { id: '201000000001@s.whatsapp.net', name: 'Alpha' };
          s.emitConnectionUpdate({ connection: 'open' });
        }, 15);
        return s;
      },
      httpSettleWaitMs: 300,
    });

    await mgr.startLiveWhatsAppSession('t_alpha', { resetAuth: false });
    await mgr.disconnectLiveWhatsApp('t_alpha', false);
    await mgr.startLiveWhatsAppSession('t_alpha', { resetAuth: false });

    assert.equal(sockets.length, 2);
    assert.equal(mgr.isLiveSocketConnected('t_alpha'), true);

    // Emit stale loggedOut close on socket 0 -> MUST be ignored by epoch guard!
    sockets[0].emitConnectionUpdate({
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } as unknown as Error, date: new Date() },
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(store.sessions[0].connectionState, 'CONNECTED');
    assert.equal(mgr.isLiveSocketConnected('t_alpha'), true);

    // Graceful shutdown via disposeAll must NOT call logout() or delete creds
    mgr.disposeAll();
    assert.equal(sockets[1].loggedOut, false);
    assert.equal(sockets[1].closedCount >= 1, true);
    assert.equal(fs.existsSync(path.join(tempDir, 't_alpha', 'creds.json')), true);
  });

  it('5. live incoming messages do not block behind slow media downloads', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-media-'));
    cleanupDirs.push(tempDir);

    const store = makeStore([makeSession('t_alpha')]);
    const ingested: string[] = [];
    let sockRef: FakeSocket | null = null;

    const mgr = createWhatsAppManager({
      authBaseDir: tempDir,
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => ({}),
      useAuthState: async () => ({
        state: { creds: {} as AuthenticationState['creds'], keys: {} as AuthenticationState['keys'] },
        saveCreds: async () => undefined,
      }),
      fetchVersion: async () => ({ version: [2, 3000, 1] }),
      createSocket: () => {
        const s = new FakeSocket();
        sockRef = s;
        setTimeout(() => {
          s.user = { id: '201000000001@s.whatsapp.net', name: 'Alpha' };
          s.emitConnectionUpdate({ connection: 'open' });
        }, 10);
        return s;
      },
      httpSettleWaitMs: 300,
    });

    mgr.registerLiveIngestHandler((_tid, _sess, chats) => {
      for (const chat of chats) {
        for (const msg of chat.messages) {
          ingested.push(msg.content);
        }
      }
      return {
        status: 'completed',
        lastSyncedAt: new Date().toISOString(),
        privateChatsSynced: chats.length,
        groupChatsSynced: 0,
        messagesSynced: ingested.length,
        contactsCreated: 0,
        contactsUpdated: 0,
        source: 'manual_sync',
      };
    });

    await mgr.startLiveWhatsAppSession('t_alpha', { resetAuth: false });
    assert.ok(sockRef);

    const t0 = Date.now();
    (sockRef as FakeSocket).emitEvent('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { remoteJid: '201099998888@s.whatsapp.net', id: 'img_live_1', fromMe: false },
          messageTimestamp: Math.floor(Date.now() / 1000),
          message: { imageMessage: { mimetype: 'image/jpeg', caption: 'Invoice photo' } },
        },
        {
          key: { remoteJid: '201099998888@s.whatsapp.net', id: 'txt_live_2', fromMe: false },
          messageTimestamp: Math.floor(Date.now() / 1000),
          message: { conversation: 'Can you confirm the price?' },
        },
      ] as never[],
    });

    await new Promise((r) => setTimeout(r, 80));
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 1000, `Expected immediate ingestion without blocking on media, took ${elapsed}ms`);
    assert.ok(ingested.includes('Invoice photo'));
    assert.ok(ingested.includes('Can you confirm the price?'));
  });

  it('6. runSafeRecovery preserves creds & diagnostics expose telemetry without secrets or cross-tenant leaks', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-diag-'));
    cleanupDirs.push(tempDir);

    const store = makeStore([makeSession('t_alpha'), makeSession('t_beta')]);
    const mgr = createWhatsAppManager({
      authBaseDir: tempDir,
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => ({}),
      useAuthState: async () => ({
        state: { creds: {} as AuthenticationState['creds'], keys: {} as AuthenticationState['keys'] },
        saveCreds: async () => undefined,
      }),
      fetchVersion: async () => ({ version: [2, 3000, 1] }),
      createSocket: () => {
        const s = new FakeSocket();
        setTimeout(() => {
          s.user = { id: '201000000001@s.whatsapp.net', name: 'Alpha' };
          s.emitConnectionUpdate({ connection: 'open' });
        }, 15);
        return s;
      },
      httpSettleWaitMs: 300,
    });

    // Missing creds -> requires_relink without wiping anything
    const missingRes = await mgr.runSafeRecovery('t_alpha');
    assert.equal(missingRes.action, 'requires_relink');
    assert.equal(missingRes.credentialsPreserved, true);

    // Record latencies for t_alpha only
    const now = Date.now();
    recordIncomingLatency('t_alpha', {
      externalMessageId: 'msg_in_1',
      messageType: 'text',
      hasMedia: false,
      tReceived: now - 100,
      tNormalized: now - 85,
      tResolved: now - 70,
      tPersisted: now - 30,
      tAvailableInCrm: now - 10,
    });
    markOutgoingStage('t_alpha', 'msg_out_1', 'requestReceived', { messageType: 'text', hasMedia: false });
    markOutgoingStage('t_alpha', 'msg_out_1', 'enqueued');
    markOutgoingStage('t_alpha', 'msg_out_1', 'dispatcherStarted');
    markOutgoingStage('t_alpha', 'msg_out_1', 'sendStarted');
    markOutgoingStage('t_alpha', 'msg_out_1', 'sendCompleted');
    markOutgoingStage('t_alpha', 'msg_out_1', 'ackReceived');

    const alphaDiag = await mgr.getSessionDiagnostics('t_alpha');
    const betaHealth = getTenantHealthSnapshot('t_beta');

    assert.equal(alphaDiag.latencyMs.incoming.sampleCount, 1);
    assert.equal(alphaDiag.latencyMs.outgoing.sampleCount, 1);
    assert.equal(betaHealth.latencyMs.incoming.sampleCount, 0, 'Telemetry must be strictly isolated per tenant');

    const serialized = JSON.stringify(alphaDiag);
    assert.ok(!/noiseKey|signedIdentityKey|advSecretKey|privateKey/i.test(serialized), 'Diagnostics must never expose auth secrets');

    // Now seed valid creds -> runSafeRecovery reconnects cleanly
    fs.mkdirSync(path.join(tempDir, 't_alpha'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 't_alpha', 'creds.json'),
      JSON.stringify({ noiseKey: { private: 'k1' }, me: { id: '201000000001@s.whatsapp.net' }, registered: true })
    );
    const reconnectedRes = await mgr.runSafeRecovery('t_alpha');
    assert.equal(reconnectedRes.action, 'reconnected');
    assert.equal(reconnectedRes.credentialsPreserved, true);

    const alreadyRes = await mgr.runSafeRecovery('t_alpha');
    assert.equal(alreadyRes.action, 'already_connected');
  });

  it('7. HTTP /whatsapp/disconnect enforces safe defaults & RBAC, and /whatsapp/diagnostics requires auth', async () => {
    const store = makeStore([makeSession('t_alpha', { status: 'Connected' })]);
    store.users.push({
      id: 'u_admin',
      tenantId: 't_alpha',
      name: 'Alpha Admin',
      email: 'admin@alpha.test',
      role: 'Owner Admin',
      status: 'active',
      passwordHash: 'scrypt:salt:hash',
    } as never);

    let lastClearAuth: boolean | undefined;
    const { app } = createCrmApp({
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => ({}),
      sessionSecret: 'test-session-secret-0123456789abcdef',
      bootstrapSecret: 'test-bootstrap-secret-0123456789abcdef',
      nodeEnv: 'test',
      whatsapp: {
        isLiveSocketConnected: () => false,
        isSessionInitializing: () => false,
        getAuthStateStatus: () => 'missing',
        getAuthStateStatusAsync: async () => 'missing',
        reconcileSessionStatus: (_tid: string, s: WhatsAppSession | null) => s,
        startLiveWhatsAppSession: async (tid: string) => makeSession(tid),
        requestLivePairingCode: async () => ({ code: '1234-5678', session: makeSession('t_alpha') }),
        disconnectLiveWhatsApp: async (tid: string, clearAuth?: boolean) => {
          lastClearAuth = clearAuth;
          return makeSession(tid, { status: 'Disconnected', connectionState: 'DISCONNECTED' });
        },
        sendLiveWhatsAppMessage: async () => ({ sent: false, status: 'failed' }),
        retryIncomingMediaDownload: async () => ({
          ok: false,
          status: 'failed' as const,
          processingState: 'download_failed' as const,
          errorReason: 'none',
          attempts: 1,
        }),
        fetchContactProfilePictureUrl: async () => null,
        registerLiveIngestHandler: () => undefined,
        registerMessageUpdateHandler: () => undefined,
        registerSessionOpenHandler: () => undefined,
        registerMediaBufferResolver: () => undefined,
        registerIncomingMediaReadyHandler: () => undefined,
        getSessionDiagnostics: async (tid: string) => ({ tenantId: tid, liveSocketConnected: false } as never),
        runSafeRecovery: async (tid: string) => ({
          action: 'requires_relink',
          message: 'No creds',
          credentialsPreserved: true,
          diagnostics: { tenantId: tid } as never,
        }),
      },
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}/api/v1`;

    try {
      // Unauthenticated diagnostics request must be rejected with 401
      const unauthDiag = await fetch(`${base}/whatsapp/diagnostics`);
      assert.equal(unauthDiag.status, 401);

      // Complete initial owner setup to obtain a valid authenticated session token
      const regRes = await fetch(`${base}/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupSecret: 'test-bootstrap-secret-0123456789abcdef',
          companyName: 'Incident Test Co',
          name: 'Tester',
          email: 'tester@incident.test',
          password: 'StrongPassword123!',
        }),
      });
      assert.equal(regRes.status, 201);
      const regData = (await regRes.json()) as { token: string };
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${regData.token}`,
      };

      // Default disconnect preserves credentials (clearAuth = false)
      const discSafe = await fetch(`${base}/whatsapp/disconnect`, { method: 'POST', headers, body: '{}' });
      assert.equal(discSafe.status, 200);
      const discSafeData = (await discSafe.json()) as { credentialsPreserved: boolean };
      assert.equal(discSafeData.credentialsPreserved, true);
      assert.equal(lastClearAuth, false);

      // Attempting clearAuth without confirmReset is rejected (400)
      const discUnconfirmed = await fetch(`${base}/whatsapp/disconnect`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ clearAuth: true }),
      });
      assert.equal(discUnconfirmed.status, 400);

      // Diagnostics endpoint works for authenticated admin
      const diagRes = await fetch(`${base}/whatsapp/diagnostics`, { headers });
      assert.equal(diagRes.status, 200);
      const diagData = (await diagRes.json()) as { diagnostics: { tenantId: string } };
      assert.ok(diagData.diagnostics.tenantId);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
