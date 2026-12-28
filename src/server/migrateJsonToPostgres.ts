import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import type { AppStoreData } from '../src/types.ts';
import { closePool } from '../src/db/index.ts';
import {
  applyStoreMigrations,
  collectRecordCounts,
  resolvePersistencePaths,
  verifyStoreIntegrity,
} from './persistence.ts';
import { createStoreBackup } from './backup.ts';
import {
  checkPostgresHealth,
  createPostgresBackupSnapshot,
  getPostgresRecordCounts,
  isPostgresConfigured,
  loadAppStoreFromPostgres,
  saveAppMeta,
  saveAppStoreToPostgres,
  saveMediaBlobToPostgres,
} from './postgresStore.ts';
import { computeSha256 } from './persistence.ts';
import { inspectEncryptedAuthDir } from './credentialCrypto.ts';
import { inspectPostgresAuthState, migrateDiskAuthDirToPostgres } from './postgresWhatsAppAuth.ts';

export interface JsonToPostgresMigrationReport {
  startedAt: string;
  completedAt: string;
  sourceStorePath: string;
  sourceBackupId: string;
  postgresBackupId: string;
  sourceCounts: Record<string, number>;
  postgresCounts: Record<string, number>;
  countsMatch: boolean;
  mismatches: Array<{ entity: string; source: number; postgres: number }>;
  integrityOk: boolean;
  integrityErrors: string[];
  rootOwnerVerified: boolean;
  passwordHashesVerified: boolean;
  whatsappAuthMigration: Array<{
    tenantId: string;
    diskState: string;
    migratedKeys: number;
    verifiedKeys: number;
    postgresState: string;
  }>;
  mediaBlobsMigrated: number;
  status: 'verified_success' | 'verification_failed';
}

export async function runJsonToPostgresMigration(options?: {
  sourceDir?: string;
  skipDiskBackups?: boolean;
}): Promise<JsonToPostgresMigrationReport> {
  const startedAt = new Date().toISOString();
  if (!isPostgresConfigured()) {
    throw new Error('SQL_HOST, SQL_USER, SQL_PASSWORD, and SQL_DB_NAME must be configured before migration.');
  }

  const health = await checkPostgresHealth();
  if (!health.connected) {
    throw new Error(`PostgreSQL connectivity check failed: ${health.error}`);
  }

  const paths = resolvePersistencePaths(options?.sourceDir);
  if (!fs.existsSync(paths.storeFile)) {
    throw new Error(`Source JSON store not found at ${paths.storeFile}. Refusing to migrate.`);
  }

  // 1. Read & verify source JSON store (NEVER modify or delete original source!)
  const rawSource = fs.readFileSync(paths.storeFile, 'utf-8');
  const sourceStore = JSON.parse(rawSource) as AppStoreData;
  applyStoreMigrations(sourceStore);

  const sourceIntegrity = verifyStoreIntegrity(sourceStore);
  if (!sourceIntegrity.ok) {
    throw new Error(`Source JSON failed integrity check: ${sourceIntegrity.errors.join(' ')}`);
  }

  // 2. Create verified pre-migration backup snapshot of source JSON
  const sourceBackup = options?.skipDiskBackups
    ? { id: 'skipped_test_mode' }
    : createStoreBackup(sourceStore, 'pre_migration', paths);

  const sourceCounts = collectRecordCounts(sourceStore);

  // 3. Migrate all CRM entities atomically inside a PostgreSQL transaction
  await saveAppStoreToPostgres(sourceStore);

  // 4. Migrate any existing disk media/avatar files into PostgreSQL media_blobs (preserving disk originals)
  let mediaBlobsMigrated = 0;
  for (const asset of sourceStore.mediaAssets || []) {
    const candidate = path.resolve(paths.mediaDir, asset.storageKey);
    if (candidate.startsWith(paths.mediaDir + path.sep) && fs.existsSync(candidate)) {
      const buf = fs.readFileSync(candidate);
      await saveMediaBlobToPostgres({
        assetId: asset.id,
        tenantId: asset.tenantId,
        mimeType: asset.mimeType,
        buffer: buf,
        sha256: computeSha256(buf),
        createdAt: asset.createdAt,
      });
      mediaBlobsMigrated += 1;
    }
  }

  // 5. Inspect & migrate any existing encrypted Baileys WhatsApp auth directories per tenant
  const whatsappAuthMigration: JsonToPostgresMigrationReport['whatsappAuthMigration'] = [];
  if (fs.existsSync(paths.waAuthDir)) {
    const dirs = fs
      .readdirSync(paths.waAuthDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);

    for (const tenantId of dirs) {
      const tenantDir = path.join(paths.waAuthDir, tenantId);
      const diskInfo = inspectEncryptedAuthDir(tenantDir);
      const migRes = await migrateDiskAuthDirToPostgres(tenantId, tenantDir);
      const pgInfo = await inspectPostgresAuthState(tenantId);
      whatsappAuthMigration.push({
        tenantId,
        diskState: diskInfo.state,
        migratedKeys: migRes.migratedKeys,
        verifiedKeys: migRes.verifiedKeys,
        postgresState: pgInfo.state,
      });
    }
  }

  // 6. Read back from PostgreSQL and compare EVERY entity count & critical relationship
  const loadedBack = await loadAppStoreFromPostgres();
  if (!loadedBack) {
    throw new Error('PostgreSQL returned empty store immediately after migration!');
  }

  const pgTableCounts = await getPostgresRecordCounts();
  const loadedCounts = collectRecordCounts(loadedBack);

  const mismatches: Array<{ entity: string; source: number; postgres: number }> = [];
  for (const [entity, srcCount] of Object.entries(sourceCounts)) {
    const pgCount = loadedCounts[entity] ?? 0;
    if (srcCount !== pgCount) {
      mismatches.push({ entity, source: srcCount, postgres: pgCount });
    }
  }

  const pgIntegrity = verifyStoreIntegrity(loadedBack);

  const rootOwners = (loadedBack.authUsers || []).filter(
    (u) => u.platformScope === 'platform' && u.actorRole === 'owner'
  );
  const rootOwnerVerified = rootOwners.length === 1;
  const passwordHashesVerified = (loadedBack.authUsers || []).every((u) => {
    const src = (sourceStore.authUsers || []).find((s) => s.id === u.id);
    return Boolean(src && u.passwordHash === src.passwordHash && u.passwordSalt === src.passwordSalt);
  });

  // 7. Create verified PostgreSQL baseline backup snapshot
  const pgBackup = await createPostgresBackupSnapshot(loadedBack, 'pre_migration');

  const countsMatch = mismatches.length === 0;
  const status: JsonToPostgresMigrationReport['status'] =
    countsMatch && pgIntegrity.ok && rootOwnerVerified && passwordHashesVerified
      ? 'verified_success'
      : 'verification_failed';

  const report: JsonToPostgresMigrationReport = {
    startedAt,
    completedAt: new Date().toISOString(),
    sourceStorePath: paths.storeFile,
    sourceBackupId: sourceBackup.id,
    postgresBackupId: pgBackup.id,
    sourceCounts,
    postgresCounts: { ...loadedCounts, ...pgTableCounts },
    countsMatch,
    mismatches,
    integrityOk: pgIntegrity.ok,
    integrityErrors: pgIntegrity.errors,
    rootOwnerVerified,
    passwordHashesVerified,
    whatsappAuthMigration,
    mediaBlobsMigrated,
    status,
  };

  await saveAppMeta('json_to_postgres_migration_report', report);
  return report;
}

// Run when invoked directly via tsx
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]).endsWith('migrateJsonToPostgres.ts');
if (isDirectRun) {
  runJsonToPostgresMigration()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      return closePool().then(() => {
        if (report.status !== 'verified_success') {
          process.exit(1);
        }
      });
    })
    .catch((err) => {
      console.error('[Migration FAILED]', err instanceof Error ? err.message : err);
      closePool().finally(() => process.exit(1));
    });
}
