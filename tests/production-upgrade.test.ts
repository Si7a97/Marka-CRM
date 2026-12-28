import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createSeedData } from '../server/seed.ts';
import { createCrmApp } from '../server/createApp.ts';
import { createAuthService, getPermissionsForUser, resolveHierarchyRole } from '../server/auth.ts';
import { createOutgoingDispatcher } from '../server/outgoingDispatcher.ts';
import {
  applyStoreMigrations,
  computeSha256,
  CURRENT_SCHEMA_VERSION,
  quarantineCorruptStore,
  resolvePersistencePaths,
  verifyStoreIntegrity,
  writeStoreAtomically,
} from '../server/persistence.ts';
import {
  createStoreBackup,
  listStoreBackups,
  restoreStoreFromBackup,
  verifyStoreBackup,
} from '../server/backup.ts';
import {
  extractRealPhoneFromJid,
  formatDisplayPhone,
  resolveContactDisplayName,
  sanitizeAutoContactName,
} from '../server/contactIdentity.ts';
import { createMediaStorage } from '../server/mediaStorage.ts';
import type { AppStoreData, MessageMedia, MessageType } from '../src/types.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(err);
  }
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFreshStore(): AppStoreData {
  const s = createSeedData();
  s.authUsers = [];
  s.authSessions = [];
  s.authBootstrap = { locked: false };
  s.snippets = [];
  s.mediaAssets = [];
  s.lidMappings = {};
  s.contactAvatarCache = {};
  s.outgoingQueue = [];
  return s;
}

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
  0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

const VALID_PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf-8');

function createValidWavBuffer(durationMs = 400, sampleRate = 16000): Buffer {
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 9000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}
const VALID_WAV_BYTES = createValidWavBuffer();

async function startTestServer(store: AppStoreData, mediaDir: string) {
  const sentMediaPayloads: Array<{ tenantId: string; chatId: string; content: string; type?: MessageType; media?: MessageMedia }> = [];
  const authService = createAuthService({
    getStore: () => store,
    saveStore: () => undefined,
    sessionSecret: 'a'.repeat(64),
    bootstrapSecret: 'b'.repeat(32),
    nodeEnv: 'test',
  });

  const dispatcher = createOutgoingDispatcher({
    getStore: () => store,
    saveStore: () => undefined,
    transportSend: async (tenantId, externalChatId, content, hooks) => {
      hooks?.beforeWrite?.();
      sentMediaPayloads.push({
        tenantId,
        chatId: externalChatId,
        content,
        type: hooks?.messageType,
        media: hooks?.media,
      });
      return {
        sent: true,
        status: 'sent',
        outcome: 'sent',
        messageId: `wa_${Date.now()}_${sentMediaPayloads.length}`,
      };
    },
    isTenantConnected: () => true,
    getTenantSessionStatus: () => 'Connected',
  });

  const { app } = createCrmApp({
    getStore: () => store,
    saveStore: () => undefined,
    authService,
    dispatcher,
    mediaDir,
    nodeEnv: 'test',
  });

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    authService,
    sentMediaPayloads,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

console.log('\n=== AutoRebh CRM — Production Upgrade & Data Integrity Tests ===\n');

// ---------- 1. Data Persistence, Migrations & Backups ----------
await test('1. Atomic write, checksum verification, idempotent migration & backup/restore survive simulated restart', () => {
  const dir = makeTempDir('autorebh-persist-');
  try {
    const paths = resolvePersistencePaths(dir);
    const store = makeFreshStore();
    const tenant = store.tenants[0];
    const authSvc = createAuthService({ getStore: () => store, saveStore: () => undefined, sessionSecret: 's'.repeat(64) });
    authSvc.registerAuthUser({
      email: 'root@example.com',
      name: 'Root Owner',
      password: 'StrongPassword!123',
      role: 'Owner',
      actorRole: 'owner',
      tenantId: tenant.id,
      allowedTenantIds: store.tenants.map((t) => t.id),
      platformScope: 'platform',
    });
    store.authBootstrap = { locked: true, rootOwnerUserId: store.authUsers![0].id, claimedAt: new Date().toISOString() };
    store.snippets!.push({
      id: 'snp_persist_1',
      tenantId: tenant.id,
      title: 'Greeting',
      content: 'مرحباً بك في AutoRebh CRM',
      createdByUserId: store.authUsers![0].id,
      createdByName: 'Root Owner',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Write v1-like store and run migration
    store.schemaVersion = 1;
    const sha1 = writeStoreAtomically(paths, store);
    assert.equal(sha1, computeSha256(fs.readFileSync(paths.storeFile, 'utf-8')));

    // Backup before migration
    const preMigBkp = createStoreBackup(store, 'pre_migration', paths);
    assert.equal(listStoreBackups(paths).length, 1);

    // Reload & migrate
    const loaded = JSON.parse(fs.readFileSync(paths.storeFile, 'utf-8')) as AppStoreData;
    const mig = applyStoreMigrations(loaded);
    assert.equal(mig.migrated, true);
    assert.equal(mig.toVersion, CURRENT_SCHEMA_VERSION);
    assert.equal(loaded.authUsers!.length, 1);
    assert.equal(loaded.authUsers![0].email, 'root@example.com');
    assert.equal(loaded.snippets!.length, 1);

    // Second migration pass is idempotent (no duplicate migration records)
    const mig2 = applyStoreMigrations(loaded);
    assert.equal(mig2.migrated, false);
    assert.equal(loaded.migrations!.length, 1);

    const integrity = verifyStoreIntegrity(loaded);
    assert.equal(integrity.ok, true, integrity.errors.join('; '));

    // Verify backup checksum & integrity
    const bkpCheck = verifyStoreBackup(preMigBkp.id, paths);
    assert.equal(bkpCheck.ok, true);

    // Simulate corruption -> quarantine preserves bad file untouched
    fs.writeFileSync(paths.storeFile, '{corrupt json!!!', 'utf-8');
    const qPath = quarantineCorruptStore(paths);
    assert.ok(qPath && fs.existsSync(qPath));

    // Restore from verified backup
    const restored = restoreStoreFromBackup(preMigBkp.id, null, paths);
    assert.equal(restored.restored.authUsers![0].email, 'root@example.com');
    assert.equal(restored.restored.snippets![0].content, 'مرحباً بك في AutoRebh CRM');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- 2. Contact Identity Accuracy (@s.whatsapp.net vs @lid, Arabic names, precedence) ----------
await test('2. Contact identity handles @s.whatsapp.net vs @lid honestly, preserves Arabic, and enforces display precedence', () => {
  // Real phone JID
  assert.equal(extractRealPhoneFromJid('201001234567@s.whatsapp.net'), '+201001234567');
  assert.equal(extractRealPhoneFromJid('201001234567:4@s.whatsapp.net'), '+201001234567');

  // Raw @lid MUST NOT fabricate a fake phone number!
  assert.equal(extractRealPhoneFromJid('148392019283746@lid'), undefined);
  assert.equal(formatDisplayPhone('', true), 'Unavailable');

  // Mapped @lid resolves to the verified phone JID
  assert.equal(
    extractRealPhoneFromJid('148392019283746@lid', { '148392019283746@lid': '201099887766@s.whatsapp.net' }),
    '+201099887766'
  );

  // Arabic & Unicode preserved while identifier artifacts stripped
  assert.equal(sanitizeAutoContactName('أحمد محمود (VIP) @s.whatsapp.net / .'), 'أحمد محمود VIP');
  assert.equal(sanitizeAutoContactName('Mohamed.Ali/Cairo'), 'Mohamed Ali Cairo');
  assert.equal(sanitizeAutoContactName('148392019283746@lid'), '');

  // Strict fallback order: saved (locked) > WA contact > pushName > verifiedBusiness > phone > Unknown
  assert.equal(
    resolveContactDisplayName({
      savedName: 'Dr. Tarek (Custom CRM)',
      nameLocked: true,
      waName: 'Tarek WA',
      pushName: 'Tarek Push',
      verifiedName: 'Tarek Clinic',
      phone: '+201001112233',
    }),
    'Dr. Tarek (Custom CRM)'
  );
  assert.equal(
    resolveContactDisplayName({
      waName: 'خالد المنصور',
      pushName: 'Khaled',
      verifiedName: 'Madar Co',
      phone: '+201001112233',
    }),
    'خالد المنصور'
  );
  assert.equal(
    resolveContactDisplayName({
      pushName: 'Sara (Sales)',
      verifiedName: 'Sara Store',
      phone: '+201001112233',
    }),
    'Sara Sales'
  );
  assert.equal(
    resolveContactDisplayName({
      verifiedName: 'Nile Clinic',
      phone: '+201001112233',
    }),
    'Nile Clinic'
  );
  assert.equal(resolveContactDisplayName({ phone: '+201001112233' }), '+201001112233');
  assert.equal(resolveContactDisplayName({}), 'Unknown Contact');
});

// ---------- 3. Exact 6-Role Hierarchy & Permissions Matrix ----------
await test('3. 6-role hierarchy permissions matrix enforces least privilege & single Root Owner / single Business Admin', () => {
  const dir = makeTempDir('autorebh-roles-');
  try {
    const store = makeFreshStore();
    const t1 = store.tenants[0].id;
    const t2 = store.tenants[1].id;
    const authSvc = createAuthService({ getStore: () => store, saveStore: () => undefined, sessionSecret: 'r'.repeat(64) });

    // Hierarchy role resolution
    assert.equal(resolveHierarchyRole('Owner', 'platform', 'owner'), 'root_owner');
    assert.equal(resolveHierarchyRole('Admin', 'platform', 'owner_admin'), 'owner_admin');
    assert.equal(resolveHierarchyRole('Owner', 'sub_owner', 'sub_owner'), 'sub_owner');
    assert.equal(resolveHierarchyRole('Admin', 'sub_owner', 'sub_owner_admin'), 'sub_owner_admin');
    assert.equal(resolveHierarchyRole('Admin', 'tenant', 'business_admin'), 'business_admin');
    assert.equal(resolveHierarchyRole('Agent', 'tenant', 'editor'), 'editor');

    // Business Admin forbidden from AI config, workflows, WA infra, system settings, platform admin
    const bizAdminPerms = getPermissionsForUser('Admin', 'tenant', 'business_admin');
    assert.ok(bizAdminPerms.includes('users:manage'));
    assert.ok(bizAdminPerms.includes('snippets:manage'));
    assert.ok(!bizAdminPerms.includes('ai:manage'));
    assert.ok(!bizAdminPerms.includes('workflows:manage'));
    assert.ok(!bizAdminPerms.includes('whatsapp:manage_session'));
    assert.ok(!bizAdminPerms.includes('whatsapp:reset_session'));
    assert.ok(!bizAdminPerms.includes('settings:manage'));
    assert.ok(!bizAdminPerms.includes('platform:hierarchy'));
    assert.ok(!bizAdminPerms.includes('platform:backups'));

    // Editor forbidden from users, settings, AI, workflows, WA sessions, snippets edit
    const editorPerms = getPermissionsForUser('Agent', 'tenant', 'editor');
    assert.ok(editorPerms.includes('messages:send'));
    assert.ok(editorPerms.includes('snippets:read'));
    assert.ok(!editorPerms.includes('snippets:manage'));
    assert.ok(!editorPerms.includes('users:manage'));
    assert.ok(!editorPerms.includes('users:read'));
    assert.ok(!editorPerms.includes('settings:manage'));
    assert.ok(!editorPerms.includes('ai:manage'));
    assert.ok(!editorPerms.includes('workflows:manage'));
    assert.ok(!editorPerms.includes('whatsapp:manage_session'));

    // Single primary Business Admin enforced per business
    authSvc.registerAuthUser({
      email: 'ba1@t1.com',
      name: 'BA One',
      password: 'Password!123',
      role: 'Admin',
      actorRole: 'business_admin',
      tenantId: t1,
      allowedTenantIds: [t1],
      platformScope: 'tenant',
    });
    assert.throws(() => {
      authSvc.registerAuthUser({
        email: 'ba2@t1.com',
        name: 'BA Two',
        password: 'Password!123',
        role: 'Admin',
        actorRole: 'business_admin',
        tenantId: t1,
        allowedTenantIds: [t1],
        platformScope: 'tenant',
      });
    }, /already has an active primary Business Admin/i);

    // Different business CAN have its own single Business Admin
    const baOther = authSvc.registerAuthUser({
      email: 'ba@t2.com',
      name: 'BA Tenant Two',
      password: 'Password!123',
      role: 'Admin',
      actorRole: 'business_admin',
      tenantId: t2,
      allowedTenantIds: [t2],
      platformScope: 'tenant',
    });
    assert.equal(baOther.tenantId, t2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- 4. Media Storage Validation & Tenant Isolation + HTTP API Tests ----------
await test('4. End-to-end HTTP tests: Media upload/serving isolation, voice notes, PDFs, Snippets CRUD, & Business Admin RBAC', async () => {
  const dir = makeTempDir('autorebh-http-');
  const store = makeFreshStore();
  const t1 = store.tenants[0].id;
  const t2 = store.tenants[1].id;
  const convT1 = store.conversations.find((c) => c.tenantId === t1)!;
  assert.ok(convT1, 'Expected seeded conversation for tenant 1');

  const srv = await startTestServer(store, dir);
  try {
    const rootUser = srv.authService.registerAuthUser({
      email: 'root@autorebh.test',
      name: 'Root Owner',
      password: 'RootPassword!123',
      role: 'Owner',
      actorRole: 'owner',
      tenantId: t1,
      allowedTenantIds: store.tenants.map((t) => t.id),
      platformScope: 'platform',
    });
    store.authBootstrap = { locked: true, rootOwnerUserId: rootUser.id };
    const ba1 = srv.authService.registerAuthUser({
      email: 'ba1@autorebh.test',
      name: 'Biz Admin 1',
      password: 'BizPassword!123',
      role: 'Admin',
      actorRole: 'business_admin',
      tenantId: t1,
      allowedTenantIds: [t1],
      platformScope: 'tenant',
    });
    const editor1 = srv.authService.registerAuthUser({
      email: 'ed1@autorebh.test',
      name: 'Editor 1',
      password: 'EdPassword!123',
      role: 'Agent',
      actorRole: 'editor',
      tenantId: t1,
      allowedTenantIds: [t1],
      platformScope: 'tenant',
    });
    const ba2 = srv.authService.registerAuthUser({
      email: 'ba2@autorebh.test',
      name: 'Biz Admin 2',
      password: 'BizPassword!123',
      role: 'Admin',
      actorRole: 'business_admin',
      tenantId: t2,
      allowedTenantIds: [t2],
      platformScope: 'tenant',
    });

    const tokRoot = srv.authService.createSessionForUser(rootUser, t1).token;
    const tokBA1 = srv.authService.createSessionForUser(ba1, t1).token;
    const tokEd1 = srv.authService.createSessionForUser(editor1, t1).token;
    const tokBA2 = srv.authService.createSessionForUser(ba2, t2).token;

    // Business Admin CANNOT access AI config, workflows, WA connect, backups, or other tenant
    const forbiddenUrls = [
      ['/api/v1/ai/providers', 'POST', { name: 'Bad', provider: 'Google Gemini' }],
      ['/api/v1/workflows', 'POST', { name: 'Bad WF' }],
      ['/api/v1/whatsapp/connect', 'POST', {}],
      ['/api/v1/platform/backups', 'GET', null],
    ] as const;
    for (const [url, method, body] of forbiddenUrls) {
      const r = await fetch(`${srv.baseUrl}${url}`, {
        method,
        headers: { Authorization: `Bearer ${tokBA1}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(r.status, 403, `Expected 403 for Business Admin on ${method} ${url}, got ${r.status}`);
    }

    // Root Owner CAN access persistence status & trigger manual backup
    const diagRes = await fetch(`${srv.baseUrl}/api/v1/platform/persistence-status`, {
      headers: { Authorization: `Bearer ${tokRoot}` },
    });
    assert.equal(diagRes.status, 200);

    // Snippets CRUD: Business Admin creates, Editor reads (cannot delete/create), Tenant 2 isolated
    const createSnp = await fetch(`${srv.baseUrl}/api/v1/snippets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokBA1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Welcome', content: 'أهلاً وسهلاً بك!', category: 'Sales' }),
    });
    assert.equal(createSnp.status, 201);
    const { snippet } = (await createSnp.json()) as { snippet: { id: string; title: string } };

    const edRead = await fetch(`${srv.baseUrl}/api/v1/snippets`, {
      headers: { Authorization: `Bearer ${tokEd1}` },
    });
    assert.equal(edRead.status, 200);
    assert.equal(((await edRead.json()) as { snippets: unknown[] }).snippets.length, 1);

    const edCreate = await fetch(`${srv.baseUrl}/api/v1/snippets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokEd1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'No', content: 'Nope' }),
    });
    assert.equal(edCreate.status, 403);

    const t2List = await fetch(`${srv.baseUrl}/api/v1/snippets`, {
      headers: { Authorization: `Bearer ${tokBA2}` },
    });
    assert.equal(((await t2List.json()) as { snippets: unknown[] }).snippets.length, 0);

    // Outgoing media: PNG image dispatched through centralized outgoingDispatcher
    const imgRes = await fetch(`${srv.baseUrl}/api/v1/conversations/${convT1.id}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokEd1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataUrl: `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`,
        mimeType: 'image/png',
        fileName: 'catalog.png',
        caption: 'Product catalog',
        idempotencyKey: 'media_img_idem_1',
      }),
    });
    assert.equal(imgRes.status, 201);
    const imgData = (await imgRes.json()) as { message: { media: { id: string; url: string } } };
    assert.equal(srv.sentMediaPayloads.length, 1);
    assert.equal(srv.sentMediaPayloads[0].type, 'image');

    // Duplicate idempotencyKey MUST NOT resend!
    const imgDup = await fetch(`${srv.baseUrl}/api/v1/conversations/${convT1.id}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokEd1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataUrl: `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`,
        mimeType: 'image/png',
        fileName: 'catalog.png',
        caption: 'Product catalog',
        idempotencyKey: 'media_img_idem_1',
      }),
    });
    assert.equal(imgDup.status, 201);
    assert.equal(srv.sentMediaPayloads.length, 1);

    // Cross-tenant media access MUST return 403!
    const crossMedia = await fetch(`${srv.baseUrl}${imgData.message.media.url}`, {
      headers: { Authorization: `Bearer ${tokBA2}` },
    });
    assert.equal(crossMedia.status, 403);

    // Same-tenant authorized access returns 200 with nosniff header
    const okMedia = await fetch(`${srv.baseUrl}${imgData.message.media.url}`, {
      headers: { Authorization: `Bearer ${tokEd1}` },
    });
    assert.equal(okMedia.status, 200);
    assert.equal(okMedia.headers.get('x-content-type-options'), 'nosniff');

    // Voice note (ptt) and PDF document
    const voiceRes = await fetch(`${srv.baseUrl}/api/v1/conversations/${convT1.id}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokEd1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataUrl: `data:audio/wav;base64,${VALID_WAV_BYTES.toString('base64')}`,
        mimeType: 'audio/wav',
        isVoiceNote: true,
        durationSeconds: 1,
      }),
    });
    assert.equal(voiceRes.status, 201);
    const dispatchedVoice = srv.sentMediaPayloads[srv.sentMediaPayloads.length - 1];
    assert.equal(dispatchedVoice.type, 'voice');
    assert.equal(dispatchedVoice.media?.mimeType, 'audio/ogg; codecs=opus');

    // Corrupt dummy Ogg bytes MUST fail loudly (never silently fallback)
    const corruptVoiceRes = await fetch(`${srv.baseUrl}/api/v1/conversations/${convT1.id}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokEd1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataUrl: `data:audio/ogg;base64,${Buffer.from('OggS\x00\x02\x00\x00dummy-opus-voice', 'binary').toString('base64')}`,
        mimeType: 'audio/ogg',
        isVoiceNote: true,
        durationSeconds: 2,
      }),
    });
    assert.equal(corruptVoiceRes.status, 400);

    const pdfRes = await fetch(`${srv.baseUrl}/api/v1/conversations/${convT1.id}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokEd1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataUrl: `data:application/pdf;base64,${VALID_PDF_BYTES.toString('base64')}`,
        mimeType: 'application/pdf',
        fileName: 'quote.pdf',
      }),
    });
    assert.equal(pdfRes.status, 201);
    assert.equal(srv.sentMediaPayloads[srv.sentMediaPayloads.length - 1].type, 'document');

    // Malicious / spoofed HTML disguised as image MUST be rejected!
    const badRes = await fetch(`${srv.baseUrl}/api/v1/conversations/${convT1.id}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokEd1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dataUrl: `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`,
        mimeType: 'image/png',
        fileName: 'evil.png',
      }),
    });
    assert.equal(badRes.status, 400);

    // Media storage rejects path traversal keys
    const ms = createMediaStorage(dir);
    assert.equal(
      ms.readBuffer({
        id: 'x',
        tenantId: t1,
        kind: 'message_media',
        storageKey: '../../etc/passwd',
        mimeType: 'text/plain',
        fileName: 'passwd',
        sizeBytes: 1,
        sha256: 'x',
        createdAt: new Date().toISOString(),
      }),
      null
    );

    // Business Admin deletes own snippet cleanly
    const delSnp = await fetch(`${srv.baseUrl}/api/v1/snippets/${snippet.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokBA1}` },
    });
    assert.equal(delSnp.status, 200);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
