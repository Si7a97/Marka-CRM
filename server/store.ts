import fs from 'node:fs';
import type { AppStoreData, AuditLog } from '../src/types.ts';
import { createSeedData } from './seed.ts';
import {
  applyStoreMigrations,
  computeSha256,
  quarantineCorruptStore,
  resolvePersistencePaths,
  StoreCorruptionError,
  validateStorageStartup,
  verifyStoreIntegrity,
  writeStoreAtomically,
} from './persistence.ts';
import {
  createStoreBackup,
  findLatestVerifiedBackup,
  shouldCreateDailyBackup,
} from './backup.ts';
import {
  checkPostgresHealth,
  createPostgresBackupSnapshot,
  ensurePersistentRuntimeSecrets,
  getPostgresRecordCounts,
  isPostgresConfigured,
  listPostgresBackups,
  loadAppStoreFromPostgres,
  saveAppStoreToPostgres,
} from './postgresStore.ts';
import { getSocialPersistenceStatus } from './social/socialStore.ts';

let memoryStore: AppStoreData | null = null;
let storageBackend: 'postgres' | 'json' | 'uninitialized' = 'uninitialized';
let lastStartupWarnings: string[] = [];
let initPromise: Promise<AppStoreData> | null = null;
let lastInitError: string | null = null;

// Serialized FIFO PostgreSQL persistence queue with 120ms write coalescing
// so bursts of message/sync updates don't repeatedly structuredClone the full store.
let persistInFlight: Promise<void> | null = null;
let persistDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let persistDirty = false;
let lastPersistError: string | null = null;

// Local JSON backend (non-Postgres) uses the same coalescing + async write model
// so a burst of message events never blocks the event loop with JSON.stringify/fsync.
const JSON_PERSIST_DEBOUNCE_MS = 120;
let jsonPersistTimer: ReturnType<typeof setTimeout> | null = null;
let jsonPersistInFlight: Promise<void> | null = null;
let jsonPersistDirty = false;

function runJsonPersistLoop(): void {
  if (!memoryStore || storageBackend !== 'json') return;
  if (jsonPersistInFlight) return;
  jsonPersistInFlight = (async () => {
    try {
      while (jsonPersistDirty && memoryStore && storageBackend === 'json') {
        jsonPersistDirty = false;
        const serialized = JSON.stringify(memoryStore);
        const checksum = computeSha256(serialized);
        const paths = resolvePersistencePaths();
        if (!fs.existsSync(paths.dataDir)) {
          fs.mkdirSync(paths.dataDir, { recursive: true });
        }
        const tmpFile = `${paths.storeFile}.${process.pid}.${Date.now()}.tmp`;
        const tmpChecksum = `${paths.checksumFile}.${process.pid}.${Date.now()}.tmp`;
        await fs.promises.writeFile(tmpFile, serialized, 'utf-8');
        await fs.promises.rename(tmpFile, paths.storeFile);
        await fs.promises.writeFile(tmpChecksum, `${checksum}\n`, 'utf-8');
        await fs.promises.rename(tmpChecksum, paths.checksumFile);
        lastPersistError = null;
      }
    } catch (err) {
      lastPersistError = err instanceof Error ? err.message : 'JSON store save failed.';
      console.error('[Storage] JSON persist failed:', lastPersistError);
    } finally {
      jsonPersistInFlight = null;
      if (jsonPersistDirty) {
        scheduleJsonPersist();
      }
    }
  })();
}

function scheduleJsonPersist(): void {
  if (!memoryStore || storageBackend !== 'json') return;
  jsonPersistDirty = true;
  if (jsonPersistTimer || jsonPersistInFlight) return;
  jsonPersistTimer = setTimeout(() => {
    jsonPersistTimer = null;
    runJsonPersistLoop();
  }, JSON_PERSIST_DEBOUNCE_MS);
}

function runPostgresPersistLoop(): void {
  if (!memoryStore || storageBackend !== 'postgres') return;
  if (persistInFlight) return;

  persistInFlight = (async () => {
    try {
      while (persistDirty && memoryStore) {
        persistDirty = false;
        const snapshot = structuredClone(memoryStore);
        await saveAppStoreToPostgres(snapshot);
        lastPersistError = null;
      }
    } catch (err) {
      lastPersistError = err instanceof Error ? err.message : 'Database save failed.';
      console.error('[Storage] PostgreSQL persist failed:', lastPersistError);
    } finally {
      persistInFlight = null;
      if (persistDirty) {
        schedulePostgresPersist();
      }
    }
  })();
}

function schedulePostgresPersist(): void {
  if (!memoryStore || storageBackend !== 'postgres') return;
  persistDirty = true;
  if (persistDebounceTimer || persistInFlight) return;
  persistDebounceTimer = setTimeout(() => {
    persistDebounceTimer = null;
    runPostgresPersistLoop();
  }, 120);
}

export function isUsingPostgres(): boolean {
  if (storageBackend === 'postgres') return true;
  if (storageBackend === 'json') return false;
  return shouldUsePostgres();
}

export function shouldUsePostgres(): boolean {
  const forced = (process.env.STORAGE_BACKEND || '').trim().toLowerCase();
  if (forced === 'postgres' || forced === 'cloudsql') return true;
  if (forced === 'json' && process.env.NODE_ENV !== 'production') return false;
  return isPostgresConfigured();
}

export function isStoreReady(): boolean {
  return memoryStore !== null;
}

export function getStoreInitError(): string | null {
  return lastInitError;
}

export function getLastPersistError(): string | null {
  return lastPersistError;
}

export function getPersistenceDiagnostics() {
  const usingPg = isUsingPostgres();
  const integrity = memoryStore ? verifyStoreIntegrity(memoryStore) : null;

  if (usingPg) {
    return {
      backend: 'postgres' as const,
      dataDirConfigured: true,
      postgresConfigured: isPostgresConfigured(),
      storeExists: memoryStore !== null,
      checksumMatches: null as boolean | null,
      schemaVersion: memoryStore?.schemaVersion || 2,
      migrationsCount: memoryStore?.migrations?.length || 0,
      integrityOk: integrity?.ok ?? false,
      integrityErrors: integrity?.errors || [],
      integrityWarnings: integrity?.warnings || [],
      warnings: [...new Set([...lastStartupWarnings, ...(lastPersistError ? [`Last DB persist error: ${lastPersistError}`] : [])])],
      recordCounts: integrity?.recordCounts || {},
      lastPersistError,
      socialStore: getSocialPersistenceStatus(),
    };
  }

  const paths = resolvePersistencePaths();
  const startup = validateStorageStartup(paths);
  return {
    backend: 'json' as const,
    dataDirConfigured: paths.isCustomPersistentDir,
    postgresConfigured: false,
    storeExists: startup.storeExists,
    checksumMatches: startup.checksumMatches,
    schemaVersion: memoryStore?.schemaVersion || 1,
    migrationsCount: memoryStore?.migrations?.length || 0,
    integrityOk: integrity?.ok ?? false,
    integrityErrors: integrity?.errors || [],
    integrityWarnings: integrity?.warnings || [],
    warnings: [...new Set([...lastStartupWarnings, ...startup.warnings])],
    recordCounts: integrity?.recordCounts || {},
    lastPersistError: null,
    socialStore: getSocialPersistenceStatus(),
  };
}

export function reloadStoreFromMemory(next: AppStoreData): void {
  memoryStore = next;
}

/**
 * Awaits completion of all queued PostgreSQL writes (used on critical auth/backup mutations and SIGTERM).
 */
export async function flushStore(): Promise<void> {
  if (persistDebounceTimer) {
    clearTimeout(persistDebounceTimer);
    persistDebounceTimer = null;
  }
  if (jsonPersistTimer) {
    clearTimeout(jsonPersistTimer);
    jsonPersistTimer = null;
  }
  if (storageBackend === 'json') {
    if (jsonPersistDirty && memoryStore) {
      jsonPersistDirty = true;
      runJsonPersistLoop();
    }
    if (jsonPersistInFlight) await jsonPersistInFlight;
    return;
  }
  if (storageBackend !== 'postgres') return;
  if (persistInFlight) {
    await persistInFlight;
  }
  if (persistDirty && memoryStore) {
    runPostgresPersistLoop();
    if (persistInFlight) await persistInFlight;
  }
}

/**
 * Initializes persistent storage asynchronously before serving requests.
 * In production, PostgreSQL is mandatory and fails closed if missing or unreachable.
 */
export async function initStoreAsync(): Promise<AppStoreData> {
  if (memoryStore) return memoryStore;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const isProd = process.env.NODE_ENV === 'production';
    const wantPg = shouldUsePostgres();

    if (wantPg) {
      if (!isPostgresConfigured()) {
        const msg =
          'FATAL: PostgreSQL storage is required, but SQL_HOST/SQL_USER/SQL_PASSWORD/SQL_DB_NAME are not configured. Refusing to fall back to ephemeral local JSON storage.';
        lastInitError = msg;
        throw new Error(msg);
      }

      const health = await checkPostgresHealth();
      if (!health.connected) {
        const msg = `FATAL: Could not connect to Cloud SQL PostgreSQL (${health.error || 'unknown error'}). Refusing to fall back to stale local JSON storage.`;
        lastInitError = msg;
        throw new Error(msg);
      }

      // Ensure durable 256-bit runtime secrets exist in Cloud SQL and hydrate missing env vars
      const hydrated = await ensurePersistentRuntimeSecrets();
      if (hydrated.hydratedSessionSecret || hydrated.hydratedEncryptionKey) {
        console.info(
          `[Security] Hydrated durable cryptographic secret(s) from Cloud SQL (session=${hydrated.hydratedSessionSecret}, whatsapp=${hydrated.hydratedEncryptionKey}).`
        );
      }

      const loaded = await loadAppStoreFromPostgres();
      if (loaded) {
        const mig = applyStoreMigrations(loaded, {
          beforeMigration: (fromVersion, toVersion) => {
            console.info(`[Postgres Migration] Preparing migration v${fromVersion} -> v${toVersion}...`);
          },
        });
        if (mig.migrated) {
          await createPostgresBackupSnapshot(loaded, 'pre_migration');
          await saveAppStoreToPostgres(loaded);
          console.info(`[Postgres Migration] Applied v${mig.fromVersion} -> v${mig.toVersion} atomically.`);
        }
        const integrity = verifyStoreIntegrity(loaded);
        if (!integrity.ok) {
          console.error('[Postgres Storage] Integrity errors detected:', integrity.errors);
        }

        memoryStore = loaded;
        storageBackend = 'postgres';
        lastInitError = null;
        lastStartupWarnings = [];

        // Create daily rolling backup snapshot inside PostgreSQL if none exists for today
        try {
          const backups = await listPostgresBackups();
          const today = new Date().toISOString().slice(0, 10);
          const hasToday = backups.some(
            (b) => b.createdAt.startsWith(today) && (b.reason === 'auto_boot' || b.reason === 'auto_daily')
          );
          if (!hasToday) {
            await createPostgresBackupSnapshot(loaded, 'auto_boot');
          }
        } catch (bkpErr) {
          console.warn('[Postgres Backup] Could not create boot backup:', bkpErr);
        }

        console.info(
          `[Storage] Connected to Cloud SQL PostgreSQL (${health.latencyMs}ms). Loaded ${loaded.tenants.length} tenant(s), ${loaded.authUsers?.length || 0} auth user(s), ${loaded.contacts.length} contact(s), ${loaded.messages.length} message(s).`
        );
        return loaded;
      }

      // Confirm PostgreSQL is genuinely 100% empty before bootstrapping
      const pgCounts = await getPostgresRecordCounts();
      if (pgCounts.tenants > 0 || pgCounts.authUsers > 0) {
        const msg =
          'FATAL: PostgreSQL contains partial records (authUsers without tenants). Refusing to overwrite existing records.';
        lastInitError = msg;
        throw new Error(msg);
      }

      if (process.env.ALLOW_INITIAL_SEED === 'false') {
        const msg =
          'FATAL: Cloud SQL PostgreSQL database is empty and ALLOW_INITIAL_SEED is explicitly disabled.';
        lastInitError = msg;
        throw new Error(msg);
      }

      let initialStore: AppStoreData | null = null;
      let bootstrapSource = 'createSeedData()';
      const paths = resolvePersistencePaths();
      if (fs.existsSync(paths.storeFile)) {
        try {
          const raw = fs.readFileSync(paths.storeFile, 'utf-8');
          const parsed = JSON.parse(raw) as AppStoreData;
          const check = verifyStoreIntegrity(parsed);
          if (check.ok && Array.isArray(parsed.tenants) && parsed.tenants.length > 0) {
            initialStore = parsed;
            bootstrapSource = 'verified store.json';
          }
        } catch {
          // Fall back to default seed if local JSON snapshot is unreadable
        }
      }

      if (!initialStore) {
        initialStore = createSeedData();
      }

      console.info(
        `[Postgres Init] Bootstrapping empty PostgreSQL database from ${bootstrapSource} (${initialStore.tenants.length} tenant(s), ${initialStore.authUsers?.length || 0} auth user(s)).`
      );
      applyStoreMigrations(initialStore);
      await saveAppStoreToPostgres(initialStore);
      try {
        await createPostgresBackupSnapshot(initialStore, 'auto_boot');
      } catch {
        // non-fatal during fresh init
      }
      memoryStore = initialStore;
      storageBackend = 'postgres';
      lastInitError = null;
      return initialStore;
    }

    // No PostgreSQL configured
    if (isProd) {
      const msg =
        'FATAL: Cloud SQL PostgreSQL (SQL_HOST, SQL_USER, SQL_PASSWORD, SQL_DB_NAME) is not configured in production. Refusing to use ephemeral local JSON storage.';
      lastInitError = msg;
      throw new Error(msg);
    }

    // Local development / offline test fallback ONLY when NODE_ENV !== 'production'
    const store = loadJsonStoreSync();
    storageBackend = 'json';
    lastInitError = null;
    return store;
  })().catch((err) => {
    initPromise = null;
    throw err;
  });

  return initPromise;
}

function loadJsonStoreSync(): AppStoreData {
  const paths = resolvePersistencePaths();
  const startup = validateStorageStartup(paths);
  lastStartupWarnings = [...startup.warnings];
  for (const w of startup.warnings) {
    console.warn(`[Storage Validation] ${w}`);
  }

  if (fs.existsSync(paths.storeFile)) {
    try {
      const raw = fs.readFileSync(paths.storeFile, 'utf-8');
      const parsed = JSON.parse(raw) as AppStoreData;
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tenants) || parsed.tenants.length === 0) {
        throw new Error('store.json is missing required tenants collection or is empty.');
      }

      const mig = applyStoreMigrations(parsed, {
        beforeMigration: (fromVersion, toVersion) => {
          console.info(`[Storage Migration] Backing up store before migrating v${fromVersion} -> v${toVersion}...`);
          createStoreBackup(parsed, 'pre_migration', paths);
        },
      });

      memoryStore = parsed;

      if (mig.migrated) {
        const integrity = verifyStoreIntegrity(memoryStore);
        if (!integrity.ok) {
          console.error('[Storage Migration] Post-migration integrity errors:', integrity.errors);
        }
        writeStoreAtomically(paths, memoryStore);
        console.info(`[Storage Migration] Migrated safely v${mig.fromVersion} -> v${mig.toVersion} (zero records dropped).`);
      }

      if (shouldCreateDailyBackup(paths)) {
        try {
          createStoreBackup(memoryStore, 'auto_boot', paths);
        } catch (bkpErr) {
          console.warn('[Storage Backup] Could not create boot backup:', bkpErr);
        }
      }

      return memoryStore;
    } catch (err) {
      const quarantinePath = quarantineCorruptStore(paths);
      const msg = err instanceof Error ? err.message : String(err);
      console.error(
        `[Storage FATAL] Failed to load existing store.json (${msg}). Quarantined copy: ${quarantinePath || 'none'}. Refusing destructive reseed.`
      );

      if (process.env.AUTO_RECOVER_FROM_BACKUP === 'true') {
        const latest = findLatestVerifiedBackup(paths);
        if (latest) {
          console.warn(
            `[Storage Recovery] Restoring from verified backup ${latest.metadata.id} (${latest.metadata.createdAt}).`
          );
          memoryStore = latest.data;
          writeStoreAtomically(paths, memoryStore);
          return memoryStore;
        }
      }

      throw new StoreCorruptionError(
        `Refusing to overwrite existing store.json after load failure: ${msg}. Inspect quarantined file or restore a verified backup.`,
        quarantinePath
      );
    }
  }

  console.info('[Storage Init] Initializing fresh local development store (no existing store.json found).');
  const seeded = createSeedData();
  applyStoreMigrations(seeded);
  memoryStore = seeded;
  writeStoreAtomically(paths, memoryStore);
  try {
    createStoreBackup(memoryStore, 'auto_boot', paths);
  } catch {
    // non-fatal during fresh init
  }
  return memoryStore;
}

export function getStore(): AppStoreData {
  if (memoryStore) return memoryStore;
  if (shouldUsePostgres() || process.env.NODE_ENV === 'production') {
    throw new Error(
      'Database store is still initializing or unavailable. Await initStoreAsync() before serving production requests.'
    );
  }
  storageBackend = 'json';
  return loadJsonStoreSync();
}

export function saveStore(): void {
  if (!memoryStore) return;
  if (storageBackend === 'postgres') {
    schedulePostgresPersist();
    return;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to persist to local JSON file in production mode.');
  }
  scheduleJsonPersist();
}

export function addAuditLog(
  tenantId: string,
  userName: string,
  action: string,
  entityType: string,
  entityId: string
): AuditLog {
  const store = getStore();
  const entry: AuditLog = {
    id: `al_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    tenantId,
    userName,
    action,
    entityType,
    entityId,
    createdAt: new Date().toISOString(),
  };
  store.auditLogs.unshift(entry);
  if (store.auditLogs.length > 200) {
    store.auditLogs.length = 200;
  }
  return entry;
}

export function assertTenantExists(tenantId: string): string {
  const store = getStore();
  const found = store.tenants.find((t) => t.id === tenantId);
  if (found) return found.id;
  return store.tenants[0].id;
}
