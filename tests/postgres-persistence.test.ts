import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { closePool, db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import {
  checkPostgresHealth,
  createPostgresBackupSnapshot,
  deleteMediaBlobFromPostgres,
  getMediaBlobFromPostgres,
  getPostgresRecordCounts,
  loadAppStoreFromPostgres,
  saveAppStoreToPostgres,
  saveMediaBlobToPostgres,
  verifyPostgresBackup,
} from '../server/postgresStore.ts';
import {
  clearPostgresAuthState,
  inspectPostgresAuthState,
  useEncryptedPostgresAuthState,
} from '../server/postgresWhatsAppAuth.ts';
import { isEncryptedEnvelope } from '../server/credentialCrypto.ts';
import { verifyPassword } from '../server/auth.ts';
import { getAppMeta, saveAppMeta } from '../server/postgresStore.ts';
import {
  decryptSocialToken,
  encryptSocialToken,
  findSocialAccountById,
  flushSocialStore,
  hydrateSocialStore,
  listSyncLogs,
  listWebhookEvents,
  markWebhookEventProcessed,
  isWebhookEventProcessed,
  pushSyncLog,
  recordWebhookEvent,
  resetSocialStoreForTests,
  saveSocialAccount,
  SOCIAL_APP_META_KEY,
} from '../server/social/socialStore.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error('       ', err instanceof Error ? err.stack || err.message : err);
  }
}

async function main() {
  console.log('=== AutoRebh CRM — Phase 8 Cloud SQL PostgreSQL Persistence Tests ===');

  const testTenantId = `t_pgtest_${Date.now()}`;
  const testKey = crypto.randomBytes(32).toString('hex');
  let testBackupId: string | null = null;
  let testAssetId: string | null = null;

  try {
    await test('1. Live Cloud SQL PostgreSQL health check & migrated record counts match source', async () => {
      const health = await checkPostgresHealth();
      assert.equal(health.connected, true, 'PostgreSQL should be connected');
      const counts = await getPostgresRecordCounts();
      assert.ok(counts.tenants >= 3, 'Should have all 3 migrated tenants');
      assert.ok(counts.authUsers >= 1, 'Should have migrated Root Owner auth user');
      assert.ok(counts.contacts >= 8, 'Should have all 8 migrated contacts');
      assert.ok(counts.conversations >= 9, 'Should have all 9 migrated conversations');
      assert.ok(counts.messages >= 17, 'Should have all 17 migrated messages');
      assert.ok(counts.workflows >= 4, 'Should have all 4 migrated workflows');
      assert.ok(counts.aiProviders >= 2, 'Should have all 2 migrated AI providers');
      assert.ok(counts.aiAgents >= 4, 'Should have all 4 migrated AI agents');
      assert.ok(counts.knowledgeDocs >= 4, 'Should have all 4 migrated knowledge docs');

      const report = await getAppMeta<{ status: string; countsMatch: boolean; rootOwnerVerified: boolean }>(
        'json_to_postgres_migration_report'
      );
      assert.ok(report, 'Migration report must be stored in app_meta');
      assert.equal(report.status, 'verified_success');
      assert.equal(report.countsMatch, true);
      assert.equal(report.rootOwnerVerified, true);
    });

    await test('2. Migrated Root Owner account, password hash/salt, and tenant scopes survived intact', async () => {
      const loaded = await loadAppStoreFromPostgres();
      assert.ok(loaded, 'Loaded store should not be null');
      const rootOwners = (loaded.authUsers || []).filter(
        (u) => u.platformScope === 'platform' && u.actorRole === 'owner'
      );
      assert.equal(rootOwners.length, 1, 'Exactly one Root Owner must exist');
      assert.equal(rootOwners[0].email.toLowerCase(), 'eng.m.mahmoud1997@gmail.com');
      assert.ok(rootOwners[0].passwordHash.length > 0);
      assert.ok(rootOwners[0].passwordSalt.length > 0);
      // Verify scrypt verifier handles wrong password cleanly without throwing
      assert.equal(
        verifyPassword('definitely-wrong-password-123', rootOwners[0].passwordHash, rootOwners[0].passwordSalt),
        false
      );
      assert.equal(loaded.authBootstrap?.locked, true);
    });

    await test('3. Simulated Cloud Run container replacement preserves contacts, messages, snippets & media blobs', async () => {
      const before = await loadAppStoreFromPostgres();
      assert.ok(before);

      const now = new Date().toISOString();
      const testContactId = `c_pgtest_${Date.now()}`;
      const testConvId = `conv_pgtest_${Date.now()}`;
      const testMsgId = `m_pgtest_${Date.now()}`;
      const testSnippetId = `snip_pgtest_${Date.now()}`;
      testAssetId = `med_pgtest_${Date.now()}`;

      // Create an isolated test tenant + entities and persist to Cloud SQL PostgreSQL
      await db.insert(schema.tenants).values({
        id: testTenantId,
        name: 'PG Persistence Test Tenant',
        slug: `pg-test-${Date.now()}`,
        industry: 'Testing',
        status: 'active',
        plan: 'Enterprise',
        timezone: 'UTC',
        currency: 'USD',
        createdAt: now,
      });

      await db.insert(schema.contacts).values({
        id: testContactId,
        tenantId: testTenantId,
        name: 'أحمد اختبار',
        nameLocked: true,
        phone: '+201001234567',
        whatsappId: '201001234567@s.whatsapp.net',
        source: 'whatsapp',
        tagsJson: ['vip'],
        customFieldsJson: { city: 'Cairo' },
        createdAt: now,
        lastActivityAt: now,
      });

      await db.insert(schema.conversations).values({
        id: testConvId,
        tenantId: testTenantId,
        externalChatId: '201001234567@s.whatsapp.net',
        type: 'private',
        contactId: testContactId,
        subject: 'أحمد اختبار',
        status: 'open',
        tagsJson: [],
        unreadCount: 1,
        aiEnabled: false,
        aiPausedByHuman: false,
        lastMessagePreview: 'Persisted across container restart',
        lastMessageAt: now,
      });

      await db.insert(schema.messages).values({
        id: testMsgId,
        tenantId: testTenantId,
        conversationId: testConvId,
        externalMessageId: `ext_${Date.now()}`,
        senderName: 'أحمد اختبار',
        senderType: 'contact',
        messageType: 'text',
        content: 'Persisted across container restart',
        status: 'delivered',
        createdAt: now,
      });

      await db.insert(schema.snippets).values({
        id: testSnippetId,
        tenantId: testTenantId,
        title: 'PG Welcome',
        content: 'مرحباً بك',
        createdByUserId: 'test',
        createdByName: 'Test',
        createdAt: now,
        updatedAt: now,
      });

      const sampleBuf = Buffer.from('binary-media-payload-check');
      await saveMediaBlobToPostgres({
        assetId: testAssetId,
        tenantId: testTenantId,
        mimeType: 'application/octet-stream',
        buffer: sampleBuf,
        sha256: crypto.createHash('sha256').update(sampleBuf).digest('hex'),
        createdAt: now,
      });

      // Verify cross-tenant media blob isolation BEFORE container replacement
      const wrongTenantBlob = await getMediaBlobFromPostgres('t_autorebh', testAssetId);
      assert.equal(wrongTenantBlob, null, 'Cross-tenant media blob read MUST return null');

      // SIMULATE CONTAINER REPLACEMENT: reload cleanly from PostgreSQL
      const reloaded = await loadAppStoreFromPostgres();
      assert.ok(reloaded);
      const foundContact = reloaded.contacts.find((c) => c.id === testContactId);
      assert.ok(foundContact, 'Contact must survive reload');
      assert.equal(foundContact.name, 'أحمد اختبار');
      assert.equal(foundContact.nameLocked, true);
      assert.equal(foundContact.customFields.city, 'Cairo');
      assert.ok(reloaded.messages.find((m) => m.id === testMsgId), 'Message must survive reload');
      assert.ok((reloaded.snippets || []).find((s) => s.id === testSnippetId), 'Snippet must survive reload');

      const reloadedBlob = await getMediaBlobFromPostgres(testTenantId, testAssetId);
      assert.ok(reloadedBlob && reloadedBlob.buffer.equals(sampleBuf), 'Media blob must survive reload');
    });

    await test('4. Baileys encrypted WhatsApp credentials persist in PostgreSQL with AES-256-GCM & atomic backup', async () => {
      const adapter = await useEncryptedPostgresAuthState(testTenantId, testKey);
      adapter.state.creds.me = { id: '201099988877:1@s.whatsapp.net', name: 'Test WA' };
      adapter.state.creds.registered = true;
      await adapter.saveCreds();
      await adapter.state.keys.set({
        'pre-key': { '1': { private: Buffer.from('priv1'), public: Buffer.from('pub1') } },
      } as never);

      // Update creds again to verify atomic backup row creation
      adapter.state.creds.me = { id: '201099988877:2@s.whatsapp.net', name: 'Test WA Updated' };
      await adapter.saveCreds();

      // Confirm raw DB row is STRICTLY encrypted envelope (never plaintext!)
      const rawRows = await db
        .select()
        .from(schema.whatsappAuthCredentials)
        .where(eq(schema.whatsappAuthCredentials.tenantId, testTenantId));
      assert.ok(rawRows.length >= 2, 'Should store primary + backup rows');
      for (const row of rawRows) {
        assert.equal(isEncryptedEnvelope(JSON.parse(row.envelopeJson)), true, 'Must store AES-256-GCM envelope only');
        assert.equal(row.envelopeJson.includes('Test WA'), false, 'Plaintext must NEVER appear in DB');
      }

      // Wrong key must fail inspection safely
      const wrongKeyInspect = await inspectPostgresAuthState(testTenantId, crypto.randomBytes(32).toString('hex'));
      assert.equal(wrongKeyInspect.state, 'invalid');

      // Right key must report authenticated & decrypt exact updated creds
      const okInspect = await inspectPostgresAuthState(testTenantId, testKey);
      assert.equal(okInspect.state, 'authenticated');
      assert.equal(okInspect.credentialsEncrypted, true);

      const reloadedAdapter = await useEncryptedPostgresAuthState(testTenantId, testKey);
      assert.equal(reloadedAdapter.state.creds.me?.name, 'Test WA Updated');
      const gotKeys = await reloadedAdapter.state.keys.get('pre-key', ['1']);
      assert.ok(gotKeys['1'], 'Signal pre-key must survive reload');
    });

    await test('5. PostgreSQL backup snapshot creation & SHA-256 integrity verification succeed', async () => {
      const store = await loadAppStoreFromPostgres();
      assert.ok(store);
      const bkp = await createPostgresBackupSnapshot(store, 'manual');
      testBackupId = bkp.id;
      const check = await verifyPostgresBackup(bkp.id);
      assert.equal(check.ok, true, 'Backup checksum & integrity must verify cleanly');
      assert.equal(check.metadata?.sha256, bkp.sha256);
    });

    await test('6. Social Media app_meta persists encrypted tokens, webhooks, sync logs & tenant isolation across restart', async () => {
      const prevWaKey = process.env.WA_AUTH_ENCRYPTION_KEY;
      const originalSocialMeta = await getAppMeta(SOCIAL_APP_META_KEY);
      process.env.WA_AUTH_ENCRYPTION_KEY = testKey;
      try {
        resetSocialStoreForTests();
        await hydrateSocialStore();
        const socId = `soc_pgtest_${Date.now()}`;
        const rawTok = `EAAG_PGTEST_${Date.now()}`;
        const evId = `mid.pgtest.${Date.now()}`;
        const now = new Date().toISOString();
        saveSocialAccount({
          id: socId,
          tenantId: testTenantId,
          platform: 'facebook',
          providerAccountId: `page_pgtest_${Date.now()}`,
          accountName: 'PG Test Page',
          accountType: 'facebook_page',
          status: 'connected',
          permissions: [],
          accessTokenEnc: encryptSocialToken(rawTok),
          refreshSupported: false,
          scope: '',
          providerIdentifiers: {},
          connectedAt: now,
        });
        markWebhookEventProcessed(`facebook:pgtest:${evId}`);
        recordWebhookEvent({
          tenantId: testTenantId,
          platform: 'facebook',
          eventType: 'message',
          providerEventId: evId,
          status: 'processed',
        });
        pushSyncLog({
          tenantId: testTenantId,
          accountId: socId,
          platform: 'facebook',
          action: 'sync',
          status: 'ok',
          message: 'PG roundtrip test',
        });
        await flushSocialStore();

        const rawDoc = await getAppMeta<Record<string, unknown>>(SOCIAL_APP_META_KEY);
        assert.ok(rawDoc, 'social_integration_v1 must exist in app_meta');
        assert.equal(JSON.stringify(rawDoc).includes(rawTok), false, 'Plaintext social token must never persist in DB');

        // Simulate restart
        resetSocialStoreForTests();
        await hydrateSocialStore();
        const reloaded = findSocialAccountById(socId);
        assert.ok(reloaded, 'Social account must survive restart');
        assert.equal(decryptSocialToken(reloaded.accessTokenEnc!), rawTok);
        assert.equal(isWebhookEventProcessed(`facebook:pgtest:${evId}`), true);
        assert.ok(listWebhookEvents(testTenantId).some((e) => e.providerEventId === evId));
        assert.ok(listSyncLogs(testTenantId).some((l) => l.accountId === socId));
        // Tenant isolation check
        assert.equal(listWebhookEvents('t_autorebh').some((e) => e.providerEventId === evId), false);
        assert.equal(listSyncLogs('t_autorebh').some((l) => l.accountId === socId), false);
      } finally {
        if (originalSocialMeta !== null) {
          await saveAppMeta(SOCIAL_APP_META_KEY, originalSocialMeta);
        } else {
          await db.delete(schema.appMeta).where(eq(schema.appMeta.key, SOCIAL_APP_META_KEY));
        }
        resetSocialStoreForTests();
        if (prevWaKey === undefined) delete process.env.WA_AUTH_ENCRYPTION_KEY;
        else process.env.WA_AUTH_ENCRYPTION_KEY = prevWaKey;
      }
    });

    await test('7. Cleanup check: verify isolated test tenant removal restores exact production counts', async () => {
      await clearPostgresAuthState(testTenantId);
      if (testAssetId) await deleteMediaBlobFromPostgres(testTenantId, testAssetId);
      await db.delete(schema.tenants).where(eq(schema.tenants.id, testTenantId));
      if (testBackupId) {
        await db.delete(schema.backupRecords).where(eq(schema.backupRecords.id, testBackupId));
      }
      const finalCounts = await getPostgresRecordCounts();
      assert.equal(finalCounts.tenants, 3, 'Production tenants count must remain exactly 3');
      assert.equal(finalCounts.authUsers, 1, 'Production authUsers count must remain exactly 1');
      assert.equal(finalCounts.contacts, 8, 'Production contacts count must remain exactly 8');
      assert.equal(finalCounts.messages, 17, 'Production messages count must remain exactly 17');
      // Avoid unused import warning
      assert.equal(typeof saveAppStoreToPostgres, 'function');
    });
  } finally {
    // Safety cleanup if a test threw early
    try {
      await db.delete(schema.tenants).where(eq(schema.tenants.id, testTenantId));
      if (testBackupId) await db.delete(schema.backupRecords).where(eq(schema.backupRecords.id, testBackupId));
      if (testAssetId) await db.delete(schema.mediaBlobs).where(eq(schema.mediaBlobs.assetId, testAssetId));
    } catch {
      // ignore cleanup error
    }
    await closePool();
  }

  console.log(`Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
