import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { BaileysEventMap, downloadMediaMessage, WAMessage } from '@whiskeysockets/baileys';
import { createCrmApp } from '../server/createApp.ts';
import {
  extractAudioMetadata,
  isValidOggOpusBuffer,
  processAudioForVoiceNote,
  resolveFfmpegPath,
} from '../server/audioProcessor.ts';
import { createWhatsAppManager, type OutgoingMediaSocketPayload, type SocketLike } from '../server/whatsapp.ts';
import { createAuthService } from '../server/auth.ts';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import {
  checkPostgresHealth,
  deleteMediaBlobFromPostgres,
  getMediaBlobFromPostgres,
  saveMediaBlobToPostgres,
} from '../server/postgresStore.ts';
import type { AppStoreData, Tenant } from '../src/types.ts';

function generateSineWavBuffer(durationSeconds = 1.2, sampleRate = 16000): Buffer {
  const numSamples = Math.floor(durationSeconds * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM
  buf.writeUInt16LE(1, 20); // Linear PCM
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

function generateWebmAudioViaFfmpeg(wavBuffer: Buffer): Promise<Buffer> {
  const bin = resolveFfmpegPath();
  return new Promise((resolve, reject) => {
    const proc = execFile(
      bin,
      ['-hide_banner', '-loglevel', 'error', '-f', 'wav', '-i', 'pipe:0', '-c:a', 'libopus', '-f', 'webm', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      }
    );
    proc.stdin?.end(wavBuffer);
  });
}

// Valid minimal 1x1 WebP RIFF container (VP8X animated / static helpers)
function makeMinimalWebpBuffer(animated = false): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8);
  buf.write('VP8X', 12);
  buf.writeUInt32LE(10, 16);
  buf[20] = animated ? 0x02 : 0x00;
  return buf;
}

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

class MockMediaSocket implements SocketLike {
  public user: { id?: string; name?: string } | null = { id: '201001112233:1@s.whatsapp.net', name: 'Test Agent' };
  public sentPayloads: Array<{ jid: string; content: OutgoingMediaSocketPayload }> = [];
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

  emit<T extends keyof BaileysEventMap>(event: T, payload: BaileysEventMap[T]) {
    this.emitter.emit(event, payload);
  }

  end() {
    // noop
  }

  async sendMessage(jid: string, content: OutgoingMediaSocketPayload) {
    this.sentPayloads.push({ jid, content });
    return { key: { id: `wa_out_${this.sentPayloads.length}` } };
  }

  async requestPairingCode() {
    return '1234-5678';
  }

  async groupFetchAllParticipating() {
    return {};
  }
}

function makeScopedTestStore(tenants: Tenant[]): AppStoreData {
  return {
    tenants,
    users: [],
    sessions: tenants.map((t, idx) => ({
      id: `wa_sess_${t.id}`,
      tenantId: t.id,
      phoneNumber: `+20 100 000 000${idx}`,
      displayName: t.name,
      status: 'Connected',
      library: 'Baileys',
      workerId: `worker_${t.id}`,
      credentialsEncrypted: true,
      isLiveSession: true,
      lastSeenAt: new Date().toISOString(),
      messagesToday: 0,
      reconnectAttempts: 0,
    })),
    tags: [],
    customFields: [],
    contacts: [],
    conversations: tenants.map((t, idx) => ({
      id: `cv_${t.id}_1`,
      tenantId: t.id,
      externalChatId: `20109999000${idx}@s.whatsapp.net`,
      type: 'private',
      subject: `Customer ${idx + 1}`,
      status: 'open',
      tags: [],
      unreadCount: 0,
      aiEnabled: false,
      aiPausedByHuman: true,
      lastMessagePreview: '',
      lastMessageAt: new Date().toISOString(),
    })),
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
    mediaAssets: [],
    outgoingQueue: [],
    snippets: [],
    subOwners: [],
    accountAdmins: [],
    authUsers: [],
    authSessions: [],
  };
}

async function startServer(
  store: AppStoreData,
  options: { mediaDir: string; wa: ReturnType<typeof createWhatsAppManager>; usePostgresMedia?: boolean }
) {
  const authService = createAuthService({
    getStore: () => store,
    saveStore: () => undefined,
    sessionSecret: 'test-media-lifecycle-secret',
    bootstrapSecret: 'test-media-bootstrap-secret',
    nodeEnv: 'test',
  });
  const { app, outgoingDispatcher } = createCrmApp({
    getStore: () => store,
    saveStore: () => undefined,
    addAuditLog: () => undefined,
    authService,
    whatsapp: options.wa,
    mediaDir: options.mediaDir,
    usePostgresMedia: options.usePostgresMedia ?? false,
    encryptionKeyOverride: crypto.randomBytes(32),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  async function apiFetch(
    route: string,
    opts: { method?: string; token?: string; tenantId?: string; body?: unknown; headers?: Record<string, string> } = {}
  ) {
    const res = await fetch(`${baseUrl}${route}`, {
      method: opts.method || 'GET',
      headers: {
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.tenantId ? { 'X-Tenant-Id': opts.tenantId } : {}),
        ...opts.headers,
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
      ? await res.json()
      : Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, data };
  }

  return {
    server,
    baseUrl,
    authService,
    outgoingDispatcher,
    apiFetch,
    close: () =>
      new Promise<void>((resolve) => {
        outgoingDispatcher.dispose();
        server.close(() => resolve());
      }),
  };
}

const tempDirs: string[] = [];
after(() => {
  for (const d of tempDirs) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('WhatsApp Complete Media & Voice Notes Lifecycle', () => {
  it('converts WAV and WebM/Opus audio via FFmpeg into verified Ogg/Opus PTT with real duration and 64-bar waveform, rejecting invalid audio', async () => {
    const wav = generateSineWavBuffer(1.4);
    const wavResult = await processAudioForVoiceNote(wav, 'audio/wav', 1);
    assert.equal(wavResult.mimeType, 'audio/ogg; codecs=opus');
    assert.equal(isValidOggOpusBuffer(wavResult.buffer), true);
    assert.ok(wavResult.durationSeconds >= 1 && wavResult.durationSeconds <= 3);
    assert.equal(wavResult.waveform.length, 64);
    assert.ok(wavResult.waveform.some((v) => v > 10));

    const webm = await generateWebmAudioViaFfmpeg(wav);
    const webmResult = await processAudioForVoiceNote(webm, 'audio/webm;codecs=opus');
    assert.equal(isValidOggOpusBuffer(webmResult.buffer), true);
    assert.equal(webmResult.mimeType, 'audio/ogg; codecs=opus');
    assert.equal(webmResult.waveform.length, 64);

    const extracted = await extractAudioMetadata(wavResult.buffer, wavResult.mimeType);
    assert.ok((extracted.durationSeconds || 0) >= 1);
    assert.equal(extracted.waveform?.length, 64);

    // Corrupt buffer must reject explicitly and never silently succeed
    await assert.rejects(
      () => processAudioForVoiceNote(Buffer.from('not-audio-at-all'), 'audio/webm'),
      /Voice note|FFmpeg|Invalid/i
    );
  });

  it('downloads and stores all 6 incoming Baileys media types (image, video, audio, PTT voice, document, wrapped sticker), deduplicates, and recovers failed downloads on retry', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-wa-media-inc-'));
    tempDirs.push(tmpDir);
    const authDir = path.join(tmpDir, 'auth');
    const mediaDir = path.join(tmpDir, 'media');
    fs.mkdirSync(path.join(authDir, 't_inc'), { recursive: true });
    fs.writeFileSync(
      path.join(authDir, 't_inc', 'creds.json'),
      JSON.stringify({ noiseKey: { k: 1 }, signedIdentityKey: { k: 1 }, registered: true, me: { id: '201001112233:1@s.whatsapp.net' } })
    );

    const tenant: Tenant = {
      id: 't_inc',
      name: 'Media Co',
      slug: 'media-co',
      industry: 'Services',
      plan: 'Growth',
      status: 'active',
      currency: 'EGP',
      timezone: 'Africa/Cairo',
      aiActionLimit: 10,
      createdAt: new Date().toISOString(),
    };
    const store = makeScopedTestStore([tenant]);
    const sock = new MockMediaSocket();

    const wav = generateSineWavBuffer(1.1);
    const pttOgg = (await processAudioForVoiceNote(wav, 'audio/wav')).buffer;
    const sampleVideo = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
    const samplePdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
    const animatedWebp = makeMinimalWebpBuffer(true);

    let failNextTransient = false;
    const downloadCalls: string[] = [];

    const wa = createWhatsAppManager({
      authBaseDir: authDir,
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => undefined,
      useAuthState: async () => ({
        state: { creds: { registered: true, me: { id: '201001112233:1@s.whatsapp.net' } } as never, keys: {} as never },
        saveCreds: async () => undefined,
      }),
      createSocket: () => sock,
      mediaRetryDelayMs: 5,
      downloadMedia: (async (msg: WAMessage) => {
        const id = msg.key?.id || 'unknown';
        downloadCalls.push(id);
        if (id === 'in_transient_img' && failNextTransient) {
          throw new Error('ECONNRESET transient socket failure');
        }
        if (id === 'in_img_1' || id === 'in_img_dup' || id === 'in_transient_img') return TINY_PNG;
        if (id === 'in_vid_1') return sampleVideo;
        if (id === 'in_aud_1') return wav;
        if (id === 'in_ptt_1') return pttOgg;
        if (id === 'in_doc_1') return samplePdf;
        if (id === 'in_stk_1') return animatedWebp;
        throw new Error('410 Media expired on WhatsApp');
      }) as unknown as typeof downloadMediaMessage,
    });

    const srv = await startServer(store, { mediaDir, wa });
    try {
      const setup = await srv.apiFetch('/auth/setup', {
        method: 'POST',
        body: {
          name: 'Owner',
          email: 'owner@mediaco.test',
          password: 'Password123!',
          setupSecret: 'test-media-bootstrap-secret',
          tenantId: 't_inc',
        },
      });
      assert.equal(setup.status, 201);
      const token = (setup.data as { token: string }).token;

      await wa.startLiveWhatsAppSession('t_inc');
      sock.emit('connection.update', { connection: 'open' });

      const jid = '201055511122@s.whatsapp.net';
      const incomingMessages: WAMessage[] = [
        { key: { id: 'in_img_1', remoteJid: jid, fromMe: false }, messageTimestamp: 1735000001, message: { imageMessage: { mimetype: 'image/png', caption: 'Photo' } } },
        { key: { id: 'in_img_dup', remoteJid: jid, fromMe: false }, messageTimestamp: 1735000002, message: { imageMessage: { mimetype: 'image/png', caption: 'Same bytes' } } },
        { key: { id: 'in_vid_1', remoteJid: jid, fromMe: false }, messageTimestamp: 1735000003, message: { videoMessage: { mimetype: 'video/mp4', seconds: 5 } } },
        { key: { id: 'in_aud_1', remoteJid: jid, fromMe: false }, messageTimestamp: 1735000004, message: { audioMessage: { mimetype: 'audio/wav', ptt: false, seconds: 1 } } },
        { key: { id: 'in_ptt_1', remoteJid: jid, fromMe: false }, messageTimestamp: 1735000005, message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 1 } } },
        { key: { id: 'in_doc_1', remoteJid: jid, fromMe: false }, messageTimestamp: 1735000006, message: { documentMessage: { mimetype: 'application/pdf', fileName: 'quote.pdf' } } },
        {
          key: { id: 'in_stk_1', remoteJid: jid, fromMe: false },
          messageTimestamp: 1735000007,
          message: { ephemeralMessage: { message: { stickerMessage: { mimetype: 'image/webp', isAnimated: true } } } },
        },
      ];

      sock.emit('messages.upsert', { type: 'notify', messages: incomingMessages });
      await new Promise((r) => setTimeout(r, 120));

      const synced = store.messages.filter((m) => m.tenantId === 't_inc');
      assert.equal(synced.length, 7);

      const byExt = new Map(synced.map((m) => [m.externalMessageId, m]));
      assert.equal(byExt.get('in_img_1')?.messageType, 'image');
      assert.equal(byExt.get('in_vid_1')?.messageType, 'video');
      assert.equal(byExt.get('in_aud_1')?.messageType, 'audio');
      assert.equal(byExt.get('in_aud_1')?.media?.isVoiceNote, false);
      assert.equal(byExt.get('in_ptt_1')?.messageType, 'voice');
      assert.equal(byExt.get('in_ptt_1')?.media?.isVoiceNote, true);
      assert.equal(byExt.get('in_ptt_1')?.media?.waveform?.length, 64);
      assert.equal(byExt.get('in_doc_1')?.messageType, 'document');
      assert.equal(byExt.get('in_stk_1')?.messageType, 'sticker');
      assert.equal(byExt.get('in_stk_1')?.media?.isAnimated, true);

      for (const m of synced) {
        assert.equal(m.media?.status, 'available');
        assert.equal(m.media?.processingState, 'stored');
        assert.ok(m.media?.url?.startsWith('/api/v1/media/'));
      }

      // Duplicate binary (in_img_1 & in_img_dup share TINY_PNG) -> single asset stored
      assert.equal(byExt.get('in_img_1')?.media?.id, byExt.get('in_img_dup')?.media?.id);
      assert.equal(store.mediaAssets?.length, 6);

      // Verify media retrieval via authenticated API + HTTP Range support
      const stkFetch = await srv.apiFetch(byExt.get('in_stk_1')!.media!.url!.replace('/api/v1', ''), {
        token,
        tenantId: 't_inc',
      });
      assert.equal(stkFetch.status, 200);
      assert.equal(Buffer.compare(stkFetch.data as Buffer, animatedWebp), 0);

      const rangeFetch = await srv.apiFetch(byExt.get('in_doc_1')!.media!.url!.replace('/api/v1', ''), {
        token,
        tenantId: 't_inc',
        headers: { Range: 'bytes=0-3' },
      });
      assert.equal(rangeFetch.status, 206);
      assert.equal((rangeFetch.data as Buffer).toString('ascii'), '%PDF');

      // Now simulate transient download failure -> download_failed -> manual retry recovery
      failNextTransient = true;
      sock.emit('messages.upsert', {
        type: 'notify',
        messages: [
          { key: { id: 'in_transient_img', remoteJid: jid, fromMe: false }, messageTimestamp: 1735000010, message: { imageMessage: { mimetype: 'image/png' } } },
        ],
      });
      await new Promise((r) => setTimeout(r, 80));

      const failedMsg = store.messages.find((m) => m.externalMessageId === 'in_transient_img')!;
      assert.equal(failedMsg.media?.status, 'failed');
      assert.equal(failedMsg.media?.processingState, 'download_failed');
      assert.equal(failedMsg.media?.url, undefined);

      // Retry after transient network clears
      failNextTransient = false;
      const retryRes = await srv.apiFetch(`/messages/${failedMsg.id}/retry-media`, {
        method: 'POST',
        token,
        tenantId: 't_inc',
      });
      assert.equal(retryRes.status, 200);
      const retryBody = retryRes.data as { recovered: boolean; message: { media: { status: string; processingState: string; url: string } } };
      assert.equal(retryBody.recovered, true);
      assert.equal(retryBody.message.media.status, 'available');
      assert.equal(retryBody.message.media.processingState, 'stored');
      assert.ok(retryBody.message.media.url.startsWith('/api/v1/media/'));
    } finally {
      wa.disposeAll();
      await srv.close();
    }
  });

  it('dispatches outgoing PTT voice notes (converted to Ogg/Opus with waveform & ptt=true), stickers, and enforces dispatcher ACK + tenant isolation', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-wa-media-out-'));
    tempDirs.push(tmpDir);
    const authDir = path.join(tmpDir, 'auth');
    const mediaDir = path.join(tmpDir, 'media');
    fs.mkdirSync(path.join(authDir, 't_a'), { recursive: true });
    fs.writeFileSync(
      path.join(authDir, 't_a', 'creds.json'),
      JSON.stringify({ noiseKey: { k: 1 }, signedIdentityKey: { k: 1 }, registered: true, me: { id: '201001112233:1@s.whatsapp.net' } })
    );

    const store = makeScopedTestStore([
      {
        id: 't_a',
        name: 'Company A',
        slug: 'comp-a',
        industry: 'Retail',
        plan: 'Growth',
        status: 'active',
        currency: 'EGP',
        timezone: 'Africa/Cairo',
        aiActionLimit: 10,
        createdAt: new Date().toISOString(),
      },
      {
        id: 't_b',
        name: 'Company B',
        slug: 'comp-b',
        industry: 'Retail',
        plan: 'Growth',
        status: 'active',
        currency: 'EGP',
        timezone: 'Africa/Cairo',
        aiActionLimit: 10,
        createdAt: new Date().toISOString(),
      },
    ]);
    const sock = new MockMediaSocket();

    const wa = createWhatsAppManager({
      authBaseDir: authDir,
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => undefined,
      useAuthState: async () => ({
        state: { creds: { registered: true, me: { id: '201001112233:1@s.whatsapp.net' } } as never, keys: {} as never },
        saveCreds: async () => undefined,
      }),
      createSocket: () => sock,
    });

    const srv = await startServer(store, { mediaDir, wa });
    try {
      const setup = await srv.apiFetch('/auth/setup', {
        method: 'POST',
        body: {
          name: 'Root',
          email: 'root@out.test',
          password: 'Password123!',
          setupSecret: 'test-media-bootstrap-secret',
          tenantId: 't_a',
        },
      });
      assert.equal(setup.status, 201);
      const rootToken = (setup.data as { token: string }).token;

      // Create Tenant B sub-user to test cross-tenant rejection
      srv.authService.registerAuthUser({
        email: 'b@out.test',
        name: 'Tenant B User',
        password: 'Password123!',
        role: 'Agent',
        actorRole: 'business_user',
        tenantId: 't_b',
        allowedTenantIds: ['t_b'],
        platformScope: 'tenant',
      });
      const loginB = await srv.apiFetch('/auth/login', {
        method: 'POST',
        body: { email: 'b@out.test', password: 'Password123!' },
      });
      assert.equal(loginB.status, 200);
      const tokenB = (loginB.data as { token: string }).token;

      await wa.startLiveWhatsAppSession('t_a');
      sock.emit('connection.update', { connection: 'open' });

      // 1. Send WebM audio as Voice Note -> must arrive at Baileys as Ogg/Opus + ptt: true + waveform
      const webm = await generateWebmAudioViaFfmpeg(generateSineWavBuffer(1.3));
      const pttRes = await srv.apiFetch('/conversations/cv_t_a_1/media', {
        method: 'POST',
        token: rootToken,
        tenantId: 't_a',
        body: {
          dataUrl: `data:audio/webm;codecs=opus;base64,${webm.toString('base64')}`,
          mimeType: 'audio/webm;codecs=opus',
          fileName: 'voice_recording.webm',
          isVoiceNote: true,
          idempotencyKey: 'idemp_ptt_1',
        },
      });
      assert.equal(pttRes.status, 201);
      const pttBody = pttRes.data as { message: { id: string; externalMessageId: string; status: string; messageType: string; media: { id: string; url: string; mimeType: string; processingState: string; waveform: number[] } } };
      assert.equal(pttBody.message.messageType, 'voice');
      // POST /conversations/:id/media accepts durably as 'queued' and dispatches asynchronously
      assert.ok(pttBody.message.status === 'queued' || pttBody.message.status === 'sent', `Expected queued/sent, got ${pttBody.message.status}`);
      assert.equal(pttBody.message.media.mimeType, 'audio/ogg; codecs=opus');
      assert.equal(pttBody.message.media.waveform.length, 64);

      const pttDeadline = Date.now() + 2000;
      let storedPtt = store.messages.find((m) => m.id === pttBody.message.id)!;
      while (storedPtt.status !== 'sent' && Date.now() < pttDeadline) {
        await new Promise((r) => setTimeout(r, 25));
        storedPtt = store.messages.find((m) => m.id === pttBody.message.id)!;
      }
      assert.equal(storedPtt.status, 'sent');
      assert.equal(storedPtt.media?.processingState, 'sent');

      assert.equal(sock.sentPayloads.length, 1);
      const waAudioPayload = sock.sentPayloads[0].content as Extract<OutgoingMediaSocketPayload, { audio: Buffer }>;
      assert.equal(waAudioPayload.ptt, true);
      assert.equal(waAudioPayload.mimetype, 'audio/ogg; codecs=opus');
      assert.equal(isValidOggOpusBuffer(waAudioPayload.audio), true);
      assert.ok((waAudioPayload.seconds || 0) >= 1);
      assert.ok(waAudioPayload.waveform instanceof Uint8Array && waAudioPayload.waveform.length === 64);

      // Delivery ACK advances status & media.processingState to 'delivered'
      sock.emit('messages.update', [{ key: { id: storedPtt.externalMessageId }, update: { status: 3 } }]);
      storedPtt = store.messages.find((m) => m.id === pttBody.message.id)!;
      assert.equal(storedPtt.status, 'delivered');
      assert.equal(storedPtt.media?.processingState, 'delivered');

      // Duplicate idempotencyKey must NOT send again
      const dupRes = await srv.apiFetch('/conversations/cv_t_a_1/media', {
        method: 'POST',
        token: rootToken,
        tenantId: 't_a',
        body: {
          dataUrl: `data:audio/webm;codecs=opus;base64,${webm.toString('base64')}`,
          mimeType: 'audio/webm;codecs=opus',
          isVoiceNote: true,
          idempotencyKey: 'idemp_ptt_1',
        },
      });
      assert.equal(dupRes.status, 201);
      assert.equal((dupRes.data as { deduplicated: boolean }).deduplicated, true);
      assert.equal(sock.sentPayloads.length, 1);

      // Corrupt voice note MUST fail 400 cleanly (never downgrade to non-PTT audio or document)
      const corruptRes = await srv.apiFetch('/conversations/cv_t_a_1/media', {
        method: 'POST',
        token: rootToken,
        tenantId: 't_a',
        body: {
          dataUrl: `data:audio/webm;base64,${Buffer.from('corrupt-bytes').toString('base64')}`,
          mimeType: 'audio/webm',
          isVoiceNote: true,
        },
      });
      assert.equal(corruptRes.status, 400);
      assert.equal(sock.sentPayloads.length, 1);

      // Outgoing sticker dispatches native { sticker, isAnimated }
      const webpSticker = makeMinimalWebpBuffer(false);
      const stkRes = await srv.apiFetch('/conversations/cv_t_a_1/media', {
        method: 'POST',
        token: rootToken,
        tenantId: 't_a',
        body: {
          dataUrl: `data:image/webp;base64,${webpSticker.toString('base64')}`,
          mimeType: 'image/webp',
          fileName: 'hello.webp',
          isSticker: true,
        },
      });
      assert.equal(stkRes.status, 201);
      assert.equal(sock.sentPayloads.length, 2);
      assert.ok('sticker' in sock.sentPayloads[1].content);

      // Spoofed HTML payload disguised as PNG rejected 400
      const spoofedRes = await srv.apiFetch('/conversations/cv_t_a_1/media', {
        method: 'POST',
        token: rootToken,
        tenantId: 't_a',
        body: {
          dataUrl: `data:image/png;base64,${Buffer.from('<html><script>alert(1)</script></html>').toString('base64')}`,
          mimeType: 'image/png',
          fileName: 'evil.png',
        },
      });
      assert.equal(spoofedRes.status, 400);

      // Security checks: unauthenticated & cross-tenant access blocked
      const mediaPath = pttBody.message.media.url.replace('/api/v1', '');
      const unauthFetch = await srv.apiFetch(mediaPath);
      assert.equal(unauthFetch.status, 401);

      const crossTenantFetch = await srv.apiFetch(mediaPath, { token: tokenB, tenantId: 't_b' });
      assert.equal(crossTenantFetch.status, 403);

      // Tenant B must also fail sending to Tenant A's conversation
      const crossSend = await srv.apiFetch('/conversations/cv_t_a_1/media', {
        method: 'POST',
        token: tokenB,
        tenantId: 't_b',
        body: {
          dataUrl: `data:image/png;base64,${TINY_PNG.toString('base64')}`,
          mimeType: 'image/png',
        },
      });
      assert.equal(crossSend.status, 404);
    } finally {
      wa.disposeAll();
      await srv.close();
    }
  });

  it('retrieves media blobs from PostgreSQL media_blobs cleanly after simulated Cloud Run container replacement', async (t) => {
    const health = await checkPostgresHealth().catch(() => ({ connected: false }));
    if (!health.connected) {
      t.skip('PostgreSQL is not connected in this test environment');
      return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-wa-pg-blob-'));
    tempDirs.push(tmpDir);
    const freshEmptyMediaDir = path.join(tmpDir, 'fresh_empty_container_media');
    fs.mkdirSync(freshEmptyMediaDir, { recursive: true });

    const testTenantId = 't_pg_media_test';
    const testAssetId = `med_pgtest_${Date.now()}`;
    const testOgg = (await processAudioForVoiceNote(generateSineWavBuffer(1.0), 'audio/wav')).buffer;
    const sha256 = crypto.createHash('sha256').update(testOgg).digest('hex');

    const store = makeScopedTestStore([
      {
        id: testTenantId,
        name: 'PG Durability Co',
        slug: 'pg-dur',
        industry: 'Tech',
        plan: 'Growth',
        status: 'active',
        currency: 'EGP',
        timezone: 'Africa/Cairo',
        aiActionLimit: 10,
        createdAt: new Date().toISOString(),
      },
    ]);
    store.mediaAssets = [
      {
        id: testAssetId,
        tenantId: testTenantId,
        kind: 'message_media',
        storageKey: `${testAssetId}.ogg`,
        mimeType: 'audio/ogg; codecs=opus',
        fileName: 'voice_note.ogg',
        sizeBytes: testOgg.length,
        sha256,
        conversationId: `cv_${testTenantId}_1`,
        createdAt: new Date().toISOString(),
      },
    ];

    const wa = createWhatsAppManager({
      authBaseDir: path.join(tmpDir, 'auth'),
      getStore: () => store,
      saveStore: () => undefined,
      addAuditLog: () => undefined,
    });

    const nowIso = new Date().toISOString();
    await db
      .insert(schema.tenants)
      .values({
        id: testTenantId,
        name: 'PG Durability Co',
        slug: 'pg-dur',
        industry: 'Tech',
        plan: 'Growth',
        status: 'active',
        currency: 'EGP',
        timezone: 'Africa/Cairo',
        aiActionLimit: 10,
        createdAt: nowIso,
      })
      .onConflictDoNothing();

    await saveMediaBlobToPostgres({
      assetId: testAssetId,
      tenantId: testTenantId,
      mimeType: 'audio/ogg; codecs=opus',
      buffer: testOgg,
      sha256,
      createdAt: nowIso,
    });

    const srv = await startServer(store, { mediaDir: freshEmptyMediaDir, wa, usePostgresMedia: true });
    try {
      const fromPg = await getMediaBlobFromPostgres(testTenantId, testAssetId);
      assert.ok(fromPg);
      assert.equal(Buffer.compare(fromPg.buffer, testOgg), 0);

      const setup = await srv.apiFetch('/auth/setup', {
        method: 'POST',
        body: {
          name: 'PG Owner',
          email: 'pg@media.test',
          password: 'Password123!',
          setupSecret: 'test-media-bootstrap-secret',
          tenantId: testTenantId,
        },
      });
      assert.equal(setup.status, 201);
      const token = (setup.data as { token: string }).token;

      // Local container disk has ZERO media files — API must stream directly from PostgreSQL media_blobs
      const res = await srv.apiFetch(`/media/${testAssetId}`, {
        token,
        tenantId: testTenantId,
      });
      assert.equal(res.status, 200);
      assert.equal(Buffer.compare(res.data as Buffer, testOgg), 0);
    } finally {
      await deleteMediaBlobFromPostgres(testTenantId, testAssetId).catch(() => undefined);
      await db.delete(schema.tenants).where(eq(schema.tenants.id, testTenantId)).catch(() => undefined);
      wa.disposeAll();
      await srv.close();
    }
  });
});
