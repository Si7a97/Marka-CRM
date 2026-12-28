import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppStoreData } from '../src/types.ts';
import {
  collectRecordCounts,
  computeSha256,
  resolvePersistencePaths,
  verifyStoreIntegrity,
  writeStoreAtomically,
  type BackupMetadata,
  type PersistencePaths,
} from './persistence.ts';

const BACKUP_INDEX_FILE = 'index.json';
const DEFAULT_MAX_BACKUPS = 30;

function ensureBackupsDir(paths: PersistencePaths): void {
  if (!fs.existsSync(paths.backupsDir)) {
    fs.mkdirSync(paths.backupsDir, { recursive: true });
  }
}

function readBackupIndex(paths: PersistencePaths): BackupMetadata[] {
  const indexPath = path.join(paths.backupsDir, BACKUP_INDEX_FILE);
  if (!fs.existsSync(indexPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as BackupMetadata[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeBackupIndex(paths: PersistencePaths, list: BackupMetadata[]): void {
  ensureBackupsDir(paths);
  const indexPath = path.join(paths.backupsDir, BACKUP_INDEX_FILE);
  const tmpPath = `${indexPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(list, null, 2), 'utf-8');
  fs.renameSync(tmpPath, indexPath);
}

export function createStoreBackup(
  store: AppStoreData,
  reason: BackupMetadata['reason'],
  overridePaths?: PersistencePaths,
  maxBackups = DEFAULT_MAX_BACKUPS
): BackupMetadata {
  const paths = overridePaths || resolvePersistencePaths();
  ensureBackupsDir(paths);

  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomBytes(3).toString('hex');
  const id = `bkp_${stamp}_${suffix}`;
  const fileName = `${id}.json`;
  const targetPath = path.resolve(paths.backupsDir, fileName);

  if (!targetPath.startsWith(paths.backupsDir + path.sep)) {
    throw new Error('Invalid backup destination path.');
  }

  const serialized = JSON.stringify(store, null, 2);
  const sha256 = computeSha256(serialized);
  const tmpPath = `${targetPath}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, serialized, 'utf-8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);

  const meta: BackupMetadata = {
    id,
    fileName,
    createdAt: now.toISOString(),
    reason,
    schemaVersion: store.schemaVersion || 1,
    sizeBytes: Buffer.byteLength(serialized, 'utf-8'),
    sha256,
    recordCounts: collectRecordCounts(store),
  };

  const index = readBackupIndex(paths);
  index.unshift(meta);

  // Retain up to maxBackups, never deleting pre_migration backups too aggressively
  while (index.length > maxBackups) {
    let oldestIdx = -1;
    for (let i = index.length - 1; i >= 0; i -= 1) {
      if (index[i].reason !== 'pre_migration') {
        oldestIdx = i;
        break;
      }
    }
    const dropIdx = oldestIdx >= 0 ? oldestIdx : index.length - 1;
    const [dropped] = index.splice(dropIdx, 1);
    if (dropped && /^[a-zA-Z0-9._-]+\.json$/.test(dropped.fileName)) {
      const oldPath = path.resolve(paths.backupsDir, dropped.fileName);
      if (oldPath.startsWith(paths.backupsDir + path.sep) && fs.existsSync(oldPath)) {
        try {
          fs.unlinkSync(oldPath);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  writeBackupIndex(paths, index);
  return meta;
}

export function listStoreBackups(overridePaths?: PersistencePaths): BackupMetadata[] {
  const paths = overridePaths || resolvePersistencePaths();
  return readBackupIndex(paths);
}

export function verifyStoreBackup(
  backupId: string,
  overridePaths?: PersistencePaths
): { ok: boolean; metadata?: BackupMetadata; error?: string; integrity?: ReturnType<typeof verifyStoreIntegrity> } {
  const paths = overridePaths || resolvePersistencePaths();
  if (!/^[a-zA-Z0-9_-]+$/.test(backupId)) {
    return { ok: false, error: 'Invalid backup identifier.' };
  }
  const index = readBackupIndex(paths);
  const meta = index.find((b) => b.id === backupId);
  if (!meta) return { ok: false, error: 'Backup record not found.' };

  const targetPath = path.resolve(paths.backupsDir, meta.fileName);
  if (!targetPath.startsWith(paths.backupsDir + path.sep) || !fs.existsSync(targetPath)) {
    return { ok: false, metadata: meta, error: 'Backup file is missing on disk.' };
  }

  try {
    const raw = fs.readFileSync(targetPath, 'utf-8');
    const actualSha = computeSha256(raw);
    if (actualSha !== meta.sha256) {
      return { ok: false, metadata: meta, error: 'Backup SHA-256 checksum verification failed.' };
    }
    const parsed = JSON.parse(raw) as AppStoreData;
    const integrity = verifyStoreIntegrity(parsed);
    return {
      ok: integrity.ok,
      metadata: meta,
      integrity,
      error: integrity.ok ? undefined : integrity.errors.join(' '),
    };
  } catch (err) {
    return {
      ok: false,
      metadata: meta,
      error: err instanceof Error ? err.message : 'Failed to parse backup JSON.',
    };
  }
}

export function restoreStoreFromBackup(
  backupId: string,
  currentStore: AppStoreData | null,
  overridePaths?: PersistencePaths
): { restored: AppStoreData; metadata: BackupMetadata; preRestoreBackup?: BackupMetadata } {
  const paths = overridePaths || resolvePersistencePaths();
  const check = verifyStoreBackup(backupId, paths);
  if (!check.ok || !check.metadata) {
    throw new Error(check.error || 'Backup failed verification and cannot be restored.');
  }

  let preRestoreBackup: BackupMetadata | undefined;
  if (currentStore) {
    preRestoreBackup = createStoreBackup(currentStore, 'pre_restore', paths);
  }

  const targetPath = path.resolve(paths.backupsDir, check.metadata.fileName);
  const parsed = JSON.parse(fs.readFileSync(targetPath, 'utf-8')) as AppStoreData;
  writeStoreAtomically(paths, parsed);
  return { restored: parsed, metadata: check.metadata, preRestoreBackup };
}

export function findLatestVerifiedBackup(overridePaths?: PersistencePaths): {
  metadata: BackupMetadata;
  data: AppStoreData;
} | null {
  const paths = overridePaths || resolvePersistencePaths();
  const list = readBackupIndex(paths);
  for (const meta of list) {
    const check = verifyStoreBackup(meta.id, paths);
    if (check.ok) {
      const targetPath = path.resolve(paths.backupsDir, meta.fileName);
      const data = JSON.parse(fs.readFileSync(targetPath, 'utf-8')) as AppStoreData;
      return { metadata: meta, data };
    }
  }
  return null;
}

export function shouldCreateDailyBackup(overridePaths?: PersistencePaths): boolean {
  const list = listStoreBackups(overridePaths);
  const today = new Date().toISOString().slice(0, 10);
  return !list.some((b) => b.createdAt.startsWith(today) && (b.reason === 'auto_daily' || b.reason === 'auto_boot'));
}
