import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { DisconnectReason, type AuthenticationState, type BaileysEventMap } from '@whiskeysockets/baileys';
import { createWhatsAppManager, type OutgoingMediaSocketPayload, type SocketLike } from '../server/whatsapp.ts';
import type { AppStoreData, WhatsAppSession } from '../src/types.ts';

class FakeSocket implements SocketLike {
  public user: { id?: string; name?: string } | null = null;
  public closedCount = 0;
  public endedError: Error | undefined;
  public loggedOut = false;
  public pairingRequestedCount = 0;
  private emitter = new EventEmitter();
  private sendImpl?: (jid: string, content: OutgoingMediaSocketPayload) => Promise<{ key?: { id?: string | null } } | undefined>;

  constructor(sendImpl?: (jid: string, content: OutgoingMediaSocketPayload) => Promise<{ key?: { id?: string | null } } | undefined>) {
    this.sendImpl = sendImpl;
  }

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

  end(error?: Error) {
    this.closedCount += 1;
    this.endedError = error;
  }

  async logout() {
    this.loggedOut = true;
  }

  async sendMessage(jid: string, content: OutgoingMediaSocketPayload) {
    if (this.sendImpl) return this.sendImpl(jid, content);
    return { key: { id: `wa_msg_${Date.now()}` } };
  }

  async requestPairingCode(_phone: string) {
    this.pairingRequestedCount += 1;
    return 'ABCD-1234';
  }

  async groupFetchAllParticipating() {
    return {};
  }
}

function createFakeSocketHarness(options: {
  onCreate?: (sock: FakeSocket, index: number) => void;
  sendImpl?: (jid: string, content: OutgoingMediaSocketPayload) => Promise<{ key?: { id?: string | null } } | undefined>;
} = {}) {
  let count = 0;
  const sockets: FakeSocket[] = [];

  const createSocket = () => {
    count += 1;
    const sock = new FakeSocket(options.sendImpl);
    sockets.push(sock);
    options.onCreate?.(sock, count);
    return sock;
  };

  return {
    createSocket,
    sockets,
    getCreateCount: () => count,
  };
}

function makeTestStore(sessions: WhatsAppSession[]): AppStoreData {
  return {
    tenants: [
      {
        id: 't_test',
        name: 'Test Co',
        slug: 'test-co',
        industry: 'Retail',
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

function makeSession(overrides: Partial<WhatsAppSession> = {}): WhatsAppSession {
  return {
    id: 'wa_test',
    tenantId: 't_test',
    phoneNumber: '+20 100 000 0001',
    displayName: 'Test Co WhatsApp',
    status: 'Disconnected',
    library: 'Baileys',
    workerId: 'worker-t_test',
    credentialsEncrypted: true,
    lastSeenAt: new Date().toISOString(),
    messagesToday: 0,
    reconnectAttempts: 0,
    isLiveSession: true,
    ...overrides,
  };
}

function createTempHarness(store: AppStoreData, harness: ReturnType<typeof createFakeSocketHarness>, extra: Record<string, unknown> = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autorebh-wa-test-'));
  let saves = 0;

  const mgr = createWhatsAppManager({
    authBaseDir: tempDir,
    getStore: () => store,
    saveStore: () => {
      saves += 1;
    },
    addAuditLog: () => ({}),
    useAuthState: async () => ({
      state: { creds: {} as AuthenticationState['creds'], keys: {} as AuthenticationState['keys'] },
      saveCreds: async () => undefined,
    }),
    fetchVersion: async () => ({ version: [2, 3000, 1] }),
    createSocket: harness.createSocket,
    qrToDataUrl: async (qr) => `data:image/png;base64,${Buffer.from(qr).toString('base64')}`,
    maxReconnectAttempts: 3,
    maxRestartRequiredAttempts: 2,
    reconnectBaseDelayMs: 15,
    reconnectMaxDelayMs: 60,
    restartRequiredDelayMs: 10,
    initLockTimeoutMs: 800,
    httpSettleWaitMs: 600,
    ...extra,
  });

  return { tempDir, mgr, getSaveCount: () => saves };
}

const cleanupDirs: string[] = [];
afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 1 WhatsApp Session Stability', () => {
  it('1. Concurrent connection attempts lock tenant BEFORE tearing down socket and spawn only one connection', async () => {
    const store = makeTestStore([makeSession({ status: 'Disconnected' })]);
    const harness = createFakeSocketHarness({
      onCreate: (sock) => {
        setTimeout(() => {
          sock.emitConnectionUpdate({ qr: 'live-qr-payload-1' });
        }, 40);
      },
    });
    const { tempDir, mgr } = createTempHarness(store, harness);
    cleanupDirs.push(tempDir);

    const [s1, s2] = await Promise.all([
      mgr.startLiveWhatsAppSession('t_test', { resetAuth: false, reason: 'reconnect' }),
      mgr.startLiveWhatsAppSession('t_test', { resetAuth: false, reason: 'reconnect' }),
    ]);

    assert.equal(harness.getCreateCount(), 1, 'Expected exactly 1 socket created under concurrent lock');
    assert.equal(harness.sockets[0].closedCount, 0, 'First socket must NOT be killed by second concurrent call');
    assert.equal(s1.status, 'QR Required');
    assert.equal(s2.status, 'QR Required');

    // Conflicting reset while an ordinary reconnect is in flight must reject without disturbing the lock/socket
    const harness2 = createFakeSocketHarness({
      onCreate: (sock) => {
        setTimeout(() => {
          sock.user = { id: '201000000001@s.whatsapp.net', name: 'Test Co' };
          sock.emitConnectionUpdate({ connection: 'open' });
        }, 50);
      },
    });
    const store2 = makeTestStore([makeSession({ status: 'Disconnected' })]);
    const { tempDir: tempDir2, mgr: mgr2 } = createTempHarness(store2, harness2);
    cleanupDirs.push(tempDir2);

    const pReconnect = mgr2.startLiveWhatsAppSession('t_test', { resetAuth: false, reason: 'reconnect' });
    await assert.rejects(
      mgr2.startLiveWhatsAppSession('t_test', { resetAuth: true, explicitReset: true, reason: 'connect' }),
      /already in progress/i
    );
    const connected = await pReconnect;
    assert.equal(connected.status, 'Connected');
    assert.equal(harness2.getCreateCount(), 1);

    // Concurrent pairing-code request reuses existing socket cleanly without creating a second one
    const [pairRes] = await Promise.allSettled([
      mgr.requestLivePairingCode('t_test', '+201001234567'),
      mgr.requestLivePairingCode('t_test', '+201001234567'),
    ]);
    assert.equal(pairRes.status, 'fulfilled');
    assert.equal(harness.getCreateCount(), 1, 'Pairing code should reuse active socket cleanly');
  });

  it('2. Server startup recovery restores authenticated creds without deletion and never falsely shows Connected', async () => {
    const store = makeTestStore([
      makeSession({ id: 'wa_auth_ok', tenantId: 't_auth_ok', status: 'Connected', qrPayload: 'stale-qr' }),
      makeSession({ id: 'wa_missing', tenantId: 't_missing', status: 'Connected', isLiveSession: true }),
      makeSession({ id: 'wa_corrupt', tenantId: 't_corrupt', status: 'Connected', isLiveSession: true }),
      makeSession({ id: 'wa_unpaired', tenantId: 't_unpaired', status: 'QR Required', qrPayload: 'old-qr' }),
    ]);

    let socketIndex = 0;
    const harness = createFakeSocketHarness({
      onCreate: (sock) => {
        socketIndex += 1;
        setTimeout(() => {
          sock.user = { id: '201001112233@s.whatsapp.net', name: 'Recovered Shop' };
          sock.emitConnectionUpdate({ connection: 'open' });
        }, 30);
      },
    });

    const { tempDir, mgr } = createTempHarness(store, harness);
    cleanupDirs.push(tempDir);

    // Seed auth states on disk
    fs.mkdirSync(path.join(tempDir, 't_auth_ok'), { recursive: true });
    const credsContent = JSON.stringify({ noiseKey: { private: 'k1' }, me: { id: '201001112233:1@s.whatsapp.net' }, registered: true });
    fs.writeFileSync(path.join(tempDir, 't_auth_ok', 'creds.json'), credsContent);

    fs.mkdirSync(path.join(tempDir, 't_corrupt'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 't_corrupt', 'creds.json'), '{bad-json');

    fs.mkdirSync(path.join(tempDir, 't_unpaired'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 't_unpaired', 'creds.json'), JSON.stringify({ noiseKey: { private: 'k2' }, registered: false }));

    const recoveryPromise = mgr.recoverLiveWhatsAppSessions();

    // Immediately after sync phase (before async open), NO session may display Connected!
    assert.notEqual(store.sessions.find((s) => s.tenantId === 't_auth_ok')?.status, 'Connected');
    assert.equal(store.sessions.find((s) => s.tenantId === 't_missing')?.status, 'Disconnected');
    assert.equal(store.sessions.find((s) => s.tenantId === 't_corrupt')?.status, 'Authentication Failed');
    assert.equal(store.sessions.find((s) => s.tenantId === 't_unpaired')?.status, 'Disconnected');

    const report = await recoveryPromise;
    assert.equal(socketIndex, 1, 'Only the authenticated tenant should spin up a live socket on boot');
    assert.equal(fs.existsSync(path.join(tempDir, 't_auth_ok', 'creds.json')), true, 'Valid creds must NOT be deleted on recovery');
    assert.equal(fs.existsSync(path.join(tempDir, 't_corrupt', 'creds.json')), true, 'Corrupt creds must NOT be deleted silently');
    assert.equal(store.sessions.find((s) => s.tenantId === 't_auth_ok')?.status, 'Connected');
    assert.equal(mgr.isLiveSocketConnected('t_auth_ok'), true);
    assert.equal(report.find((r) => r.tenantId === 't_missing')?.action, 'reconciled_disconnected');

    // Reconcile helper catches stale Connected status if socket vanishes
    harness.sockets[0].user = null;
    const reconciled = mgr.reconcileSessionStatus('t_auth_ok', store.sessions[0]);
    assert.equal(reconciled?.status, 'Disconnected');
  });

  it('3. restartRequired (515) preserves auth creds, reconnects cleanly, resets reconnectAttempts on open, and caps 515 loops', async () => {
    const store = makeTestStore([makeSession({ reconnectAttempts: 2 })]);
    let seq = 0;
    const harness = createFakeSocketHarness({
      onCreate: (sock) => {
        seq += 1;
        if (seq === 1) {
          setTimeout(() => {
            sock.emitConnectionUpdate({
              connection: 'close',
              lastDisconnect: { error: { output: { statusCode: DisconnectReason.restartRequired } } as unknown as Error, date: new Date() },
            });
          }, 15);
        } else {
          setTimeout(() => {
            sock.user = { id: '201009998877@s.whatsapp.net', name: 'Live Biz' };
            sock.emitConnectionUpdate({ connection: 'open' });
          }, 25);
        }
      },
    });
    const { tempDir, mgr } = createTempHarness(store, harness);
    cleanupDirs.push(tempDir);

    fs.mkdirSync(path.join(tempDir, 't_test'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 't_test', 'creds.json'),
      JSON.stringify({ noiseKey: { private: 'keep' }, me: { id: '201009998877@s.whatsapp.net' }, registered: true })
    );

    await mgr.startLiveWhatsAppSession('t_test', { resetAuth: false, reason: 'reconnect' });
    // Wait for scheduled 515 reconnect + open
    await new Promise((r) => setTimeout(r, 90));

    assert.equal(harness.getCreateCount(), 2);
    assert.equal(store.sessions[0].status, 'Connected');
    assert.equal(store.sessions[0].reconnectAttempts, 0, 'reconnectAttempts must reset to 0 after successful open');
    assert.equal(fs.existsSync(path.join(tempDir, 't_test', 'creds.json')), true, '515 restart must preserve auth creds');

    // Also verify bounded cap stops infinite 515 loops
    const loopStore = makeTestStore([makeSession()]);
    const loopHarness = createFakeSocketHarness({
      onCreate: (sock) => {
        setTimeout(() => {
          sock.emitConnectionUpdate({
            connection: 'close',
            lastDisconnect: { error: { output: { statusCode: DisconnectReason.restartRequired } } as unknown as Error, date: new Date() },
          });
        }, 10);
      },
    });
    const { tempDir: loopDir, mgr: loopMgr } = createTempHarness(loopStore, loopHarness);
    cleanupDirs.push(loopDir);

    await loopMgr.startLiveWhatsAppSession('t_test', { resetAuth: false, reason: 'reconnect' });
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(loopStore.sessions[0].status, 'Authentication Failed');
    assert.match(loopStore.sessions[0].lastError || '', /restartRequired/i);
    assert.equal(loopHarness.getCreateCount(), 3, '1 initial + 2 restartRequired retries max');
  });

  it('4. loggedOut, auth failure, and transient backoff prevent infinite loops & protect authenticated creds on reconnect', async () => {
    // 4a. loggedOut (401) stops immediately with Disconnected
    const loStore = makeTestStore([makeSession({ status: 'Connected' })]);
    const loHarness = createFakeSocketHarness({
      onCreate: (sock) => {
        setTimeout(() => {
          sock.emitConnectionUpdate({
            connection: 'close',
            lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } as unknown as Error, date: new Date() },
          });
        }, 15);
      },
    });
    const { tempDir: loDir, mgr: loMgr } = createTempHarness(loStore, loHarness);
    cleanupDirs.push(loDir);

    await loMgr.startLiveWhatsAppSession('t_test', { resetAuth: false, reason: 'reconnect' });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(loHarness.getCreateCount(), 1, 'loggedOut must NEVER auto-retry');
    assert.equal(loStore.sessions[0].status, 'Disconnected');
    assert.match(loStore.sessions[0].lastError || '', /logged out/i);

    // 4b. transient network drops use bounded exponential backoff and stop at maxReconnectAttempts (3)
    const trStore = makeTestStore([makeSession()]);
    const trHarness = createFakeSocketHarness({
      onCreate: (sock) => {
        setTimeout(() => {
          sock.emitConnectionUpdate({
            connection: 'close',
            lastDisconnect: { error: Object.assign(new Error('ETIMEDOUT'), { output: { statusCode: DisconnectReason.connectionLost } }), date: new Date() },
          });
        }, 10);
      },
    });
    const { tempDir: trDir, mgr: trMgr } = createTempHarness(trStore, trHarness);
    cleanupDirs.push(trDir);

    fs.mkdirSync(path.join(trDir, 't_test'), { recursive: true });
    fs.writeFileSync(
      path.join(trDir, 't_test', 'creds.json'),
      JSON.stringify({ noiseKey: { k: 1 }, me: { id: '201000000001@s.whatsapp.net' }, registered: true })
    );

    // Non-explicit resetAuth must refuse to wipe existing authenticated credentials
    await assert.rejects(
      trMgr.startLiveWhatsAppSession('t_test', { resetAuth: true, explicitReset: false }),
      /explicit reset confirmation/i
    );

    await trMgr.startLiveWhatsAppSession('t_test', { resetAuth: false, reason: 'reconnect' });
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(trHarness.getCreateCount(), 4, '1 initial + 3 bounded backoff attempts');
    assert.equal(trStore.sessions[0].reconnectAttempts, 3);
    assert.equal(trStore.sessions[0].status, 'Authentication Failed');
    assert.equal(fs.existsSync(path.join(trDir, 't_test', 'creds.json')), true, 'Transient failure retries must preserve auth creds');
  });

  it('5. Offline & failing outbound sendLiveWhatsAppMessage returns structured failure instead of false delivered', async () => {
    const store = makeTestStore([makeSession({ status: 'Disconnected' })]);
    const harness = createFakeSocketHarness({
      sendImpl: async () => {
        throw new Error('Socket stream closed mid-send');
      },
    });
    const { tempDir, mgr } = createTempHarness(store, harness);
    cleanupDirs.push(tempDir);

    // Case A: Offline socket
    const offlineRes = await mgr.sendLiveWhatsAppMessage('t_test', '201001234567@s.whatsapp.net', 'Hello offline');
    assert.equal(offlineRes.sent, false);
    assert.equal(offlineRes.status, 'failed');
    assert.equal(offlineRes.errorCode, 'NOT_CONNECTED');
    assert.ok(offlineRes.error);

    // Case B: Connected socket throws during sendMessage
    harness.createSocket();
    const mgrWithOpen = createWhatsAppManager({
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
        const s = harness.createSocket();
        setTimeout(() => {
          s.user = { id: '201001112233@s.whatsapp.net', name: 'Live' };
          s.emitConnectionUpdate({ connection: 'open' });
        }, 15);
        return s;
      },
      httpSettleWaitMs: 300,
    });

    await mgrWithOpen.startLiveWhatsAppSession('t_test', { resetAuth: false });
    const throwRes = await mgrWithOpen.sendLiveWhatsAppMessage('t_test', '201001234567@s.whatsapp.net', 'Hello failing socket');
    assert.equal(throwRes.sent, false);
    assert.equal(throwRes.status, 'failed');
    assert.equal(throwRes.errorCode, 'SEND_FAILED');
    assert.match(throwRes.error || '', /Socket stream closed mid-send/);
  });

  it('6. History sync unwraps private ephemeral/deviceSent messages, resolves @lid PN mappings, includes empty private chats, and attempts media binary download', async () => {
    const store = makeTestStore([makeSession({ status: 'Disconnected' })]);
    const ingestedBatches: Array<{ source: string; chats: Array<{ externalChatId: string; type: string; phone?: string; allowEmptyChat?: boolean; messages: Array<{ content: string; senderType: string; media?: { errorReason?: string; status: string } }> }> }> = [];
    let capturedSyncConfig: { syncFullHistory?: boolean; shouldSyncHistoryMessage?: (m: unknown) => boolean } | undefined;
    let liveSock: FakeSocket | undefined;

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autorebh-wa-hist-'));
    cleanupDirs.push(tempDir);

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
      createSocket: (cfg) => {
        capturedSyncConfig = cfg as { syncFullHistory?: boolean; shouldSyncHistoryMessage?: (m: unknown) => boolean };
        const s = new FakeSocket();
        liveSock = s;
        setTimeout(() => {
          s.user = { id: '201001112233@s.whatsapp.net', name: 'Owner' };
          s.emitConnectionUpdate({ connection: 'open' });
        }, 10);
        return s;
      },
      httpSettleWaitMs: 300,
    });

    mgr.registerLiveIngestHandler((_tid, _session, chats, source) => {
      ingestedBatches.push({ source, chats: chats as never[] });
      return {
        status: 'completed',
        lastSyncedAt: new Date().toISOString(),
        privateChatsSynced: chats.filter((c) => c.type === 'private').length,
        groupChatsSynced: chats.filter((c) => c.type === 'group').length,
        messagesSynced: chats.reduce((sum, c) => sum + c.messages.length, 0),
        contactsCreated: 0,
        contactsUpdated: 0,
        source,
      };
    });

    await mgr.startLiveWhatsAppSession('t_test', { resetAuth: false });
    const sockRef = liveSock as FakeSocket | undefined;
    const cfgRef = capturedSyncConfig as { syncFullHistory?: boolean; shouldSyncHistoryMessage?: (m: unknown) => boolean } | undefined;
    assert.ok(sockRef);
    assert.equal(cfgRef?.syncFullHistory, true);
    assert.equal(cfgRef?.shouldSyncHistoryMessage?.({ syncType: 3 }), true);

    sockRef.emitEvent('messaging-history.set', {
      lidPnMappings: [{ lid: '9988776655@lid', pn: '201099887766@s.whatsapp.net' }],
      contacts: [{ id: '9988776655@lid', name: 'كريم محمود' }],
      chats: [
        { id: '9988776655@lid', unreadCount: 1 },
        { id: '201234567890@s.whatsapp.net', name: 'منى حسن', conversationTimestamp: 1735000000 },
      ] as never[],
      messages: [
        {
          key: { remoteJid: '9988776655@lid', id: 'priv_ephem_1', fromMe: false },
          messageTimestamp: 1735000100,
          message: {
            ephemeralMessage: {
              message: { extendedTextMessage: { text: 'أهلاً، عايز تفاصيل الباقة' } },
            },
          },
        },
        {
          key: { remoteJid: '201112223344@s.whatsapp.net', id: 'priv_devsent_1', fromMe: true },
          messageTimestamp: 1735000200,
          message: {
            deviceSentMessage: {
              destinationJid: '201112223344@s.whatsapp.net',
              message: { conversation: 'تم إرسال العرض' },
            },
          },
        },
        {
          key: { remoteJid: '201055544433@s.whatsapp.net', id: 'priv_img_1', fromMe: false },
          messageTimestamp: 1735000300,
          message: {
            imageMessage: { mimetype: 'image/jpeg', caption: 'صورة الفاتورة' },
          },
        },
      ] as never[],
    });

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(ingestedBatches.length, 1);
    const chats = ingestedBatches[0].chats;

    const lidResolvedChat = chats.find((c) => c.externalChatId === '201099887766@s.whatsapp.net');
    assert.ok(lidResolvedChat, 'LID private chat should resolve to real phone JID via lidPnMappings');
    assert.equal(lidResolvedChat.type, 'private');
    assert.equal(lidResolvedChat.phone, '+201099887766');
    assert.equal(lidResolvedChat.messages[0]?.content, 'أهلاً، عايز تفاصيل الباقة');

    const deviceSentChat = chats.find((c) => c.externalChatId === '201112223344@s.whatsapp.net');
    assert.ok(deviceSentChat, 'deviceSentMessage private chat should be unwrapped and synced');
    assert.equal(deviceSentChat.messages[0]?.content, 'تم إرسال العرض');
    assert.equal(deviceSentChat.messages[0]?.senderType, 'agent');

    const emptyPrivateChat = chats.find((c) => c.externalChatId === '201234567890@s.whatsapp.net');
    assert.ok(emptyPrivateChat, 'Private chat from chats array should still be included even without messages');
    assert.equal(emptyPrivateChat.type, 'private');
    assert.equal(emptyPrivateChat.allowEmptyChat, true);

    const mediaChat = chats.find((c) => c.externalChatId === '201055544433@s.whatsapp.net');
    assert.ok(mediaChat);
    assert.notEqual(
      mediaChat.messages[0]?.media?.errorReason,
      'Media metadata synced without binary download.'
    );
  });
});
