import crypto from 'node:crypto';
import fs from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';

export const WA_AUTH_ENVELOPE_TAG = 'autorebh-wa-auth-aes256gcm-v1';
const ENVELOPE_AAD = Buffer.from(WA_AUTH_ENVELOPE_TAG, 'utf-8');
const KEY_KDF_SALT = 'autorebh-wa-auth-kdf-salt-v1';

export interface EncryptedAuthEnvelope {
  enc: typeof WA_AUTH_ENVELOPE_TAG;
  v: 1;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
}

export type CredentialDirectoryState =
  | 'missing'
  | 'unpaired'
  | 'authenticated'
  | 'invalid'
  | 'encryption_key_missing'
  | 'plaintext_unmigrated';

export interface CredentialDirectoryInspection {
  state: CredentialDirectoryState;
  credentialsEncrypted: boolean;
  plaintextFiles: string[];
  encryptedFiles: string[];
  error?: string;
}

export interface CredentialMigrationResult {
  migrated: boolean;
  alreadyEncrypted: boolean;
  migratedFiles: string[];
  errorCode?: 'ENCRYPTION_KEY_MISSING' | 'CORRUPT_PLAINTEXT' | 'MIGRATION_FAILED';
  error?: string;
}

export function resolveEncryptionKey(keyOverride?: string | Buffer | null): Buffer | null {
  if (Buffer.isBuffer(keyOverride)) {
    if (keyOverride.length !== 32) {
      throw new Error('WA_AUTH_ENCRYPTION_KEY Buffer must be exactly 32 bytes.');
    }
    return keyOverride;
  }

  const raw = (keyOverride !== undefined ? keyOverride : process.env.WA_AUTH_ENCRYPTION_KEY) || '';
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }

  if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && trimmed.length >= 43 && trimmed.length <= 48) {
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length === 32) {
      return decoded;
    }
  }

  if (trimmed.length >= 32) {
    return crypto.scryptSync(trimmed, KEY_KDF_SALT, 32);
  }

  throw new Error(
    'WA_AUTH_ENCRYPTION_KEY must be a 64-char hex string (32 bytes), 32-byte base64, or a passphrase of at least 32 characters.'
  );
}

export function isEncryptionKeyConfigured(keyOverride?: string | Buffer | null): boolean {
  try {
    return resolveEncryptionKey(keyOverride) !== null;
  } catch {
    return false;
  }
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedAuthEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<EncryptedAuthEnvelope>;
  return (
    v.enc === WA_AUTH_ENVELOPE_TAG &&
    v.v === 1 &&
    v.alg === 'aes-256-gcm' &&
    typeof v.iv === 'string' &&
    typeof v.tag === 'string' &&
    typeof v.data === 'string'
  );
}

export function encryptAuthPayload(plaintext: string, key: Buffer): string {
  if (key.length !== 32) {
    throw new Error('AES-256-GCM encryption requires a 32-byte key.');
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(ENVELOPE_AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  const envelope: EncryptedAuthEnvelope = {
    enc: WA_AUTH_ENVELOPE_TAG,
    v: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: ciphertext.toString('base64'),
  };
  return JSON.stringify(envelope);
}

export function decryptAuthPayload(envelopeRaw: string, key: Buffer): string {
  if (key.length !== 32) {
    throw new Error('AES-256-GCM decryption requires a 32-byte key.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(envelopeRaw);
  } catch {
    throw new Error('Encrypted credential envelope is not valid JSON.');
  }
  if (!isEncryptedEnvelope(parsed)) {
    throw new Error('Credential file is not a valid AES-256-GCM encrypted envelope.');
  }
  const iv = Buffer.from(parsed.iv, 'base64');
  const tag = Buffer.from(parsed.tag, 'base64');
  const data = Buffer.from(parsed.data, 'base64');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Encrypted credential envelope has invalid IV or authentication tag length.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(ENVELOPE_AAD);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
  return plaintext.toString('utf8');
}

function isManagedJsonFile(filename: string): boolean {
  return (
    filename.endsWith('.json') &&
    !filename.endsWith('.tmp') &&
    !filename.endsWith('.bak') &&
    !filename.endsWith('.enc-stage') &&
    !filename.endsWith('.bak-migration')
  );
}

export function inspectEncryptedAuthDir(
  dir: string,
  keyOverride?: string | Buffer | null
): CredentialDirectoryInspection {
  let resolvedKey: Buffer | null = null;
  let keyConfigError: string | undefined;
  try {
    resolvedKey = resolveEncryptionKey(keyOverride);
  } catch (err) {
    keyConfigError = err instanceof Error ? err.message : 'Invalid encryption key configuration.';
  }

  if (!fs.existsSync(dir)) {
    return {
      state: resolvedKey ? 'missing' : 'missing',
      credentialsEncrypted: Boolean(resolvedKey),
      plaintextFiles: [],
      encryptedFiles: [],
      error: keyConfigError,
    };
  }

  const rawEntries = fs.readdirSync(dir);
  const interruptedBackups = rawEntries.filter((f) => f.endsWith('.bak-migration') || f.endsWith('.enc-stage'));
  if (interruptedBackups.length > 0) {
    return {
      state: 'invalid',
      credentialsEncrypted: false,
      plaintextFiles: [],
      encryptedFiles: [],
      error: 'Incomplete WhatsApp credential migration files (.bak-migration/.enc-stage) detected. Inspect backups before continuing.',
    };
  }

  const entries = rawEntries.filter(isManagedJsonFile);
  if (entries.length === 0) {
    return {
      state: 'missing',
      credentialsEncrypted: Boolean(resolvedKey),
      plaintextFiles: [],
      encryptedFiles: [],
      error: keyConfigError,
    };
  }

  const plaintextFiles: string[] = [];
  const encryptedFiles: string[] = [];
  let hasCorruptFile = false;

  for (const file of entries) {
    const full = path.join(dir, file);
    try {
      const raw = fs.readFileSync(full, 'utf8');
      const parsed = JSON.parse(raw);
      if (isEncryptedEnvelope(parsed)) {
        encryptedFiles.push(file);
      } else {
        plaintextFiles.push(file);
      }
    } catch {
      hasCorruptFile = true;
    }
  }

  if (hasCorruptFile) {
    return {
      state: 'invalid',
      credentialsEncrypted: false,
      plaintextFiles,
      encryptedFiles,
      error: 'Stored WhatsApp credential files are corrupted or unreadable JSON.',
    };
  }

  if (plaintextFiles.length > 0) {
    const isPartial = encryptedFiles.length > 0;
    if (isPartial) {
      return {
        state: 'invalid',
        credentialsEncrypted: false,
        plaintextFiles,
        encryptedFiles,
        error:
          'Partially migrated WhatsApp directory contains unencrypted files alongside encrypted files.',
      };
    }
    if (!resolvedKey) {
      return {
        state: 'encryption_key_missing',
        credentialsEncrypted: false,
        plaintextFiles,
        encryptedFiles,
        error:
          keyConfigError ||
          'Plaintext WhatsApp credentials detected, but WA_AUTH_ENCRYPTION_KEY is not configured.',
      };
    }
    const credsPath = path.join(dir, 'creds.json');
    if (!fs.existsSync(credsPath)) {
      return {
        state: 'plaintext_unmigrated',
        credentialsEncrypted: false,
        plaintextFiles,
        encryptedFiles,
        error: 'Unmigrated plaintext WhatsApp key files exist without creds.json.',
      };
    }
    return {
      state: 'plaintext_unmigrated',
      credentialsEncrypted: false,
      plaintextFiles,
      encryptedFiles,
      error: 'Plaintext WhatsApp credentials must be encrypted before use.',
    };
  }

  if (!encryptedFiles.includes('creds.json')) {
    return {
      state: 'missing',
      credentialsEncrypted: Boolean(resolvedKey),
      plaintextFiles,
      encryptedFiles,
      error: keyConfigError,
    };
  }

  if (!resolvedKey) {
    return {
      state: 'encryption_key_missing',
      credentialsEncrypted: false,
      plaintextFiles,
      encryptedFiles,
      error:
        keyConfigError ||
        'Encrypted WhatsApp credentials exist on disk, but WA_AUTH_ENCRYPTION_KEY is missing or invalid.',
    };
  }

  try {
    const rawEnvelope = fs.readFileSync(path.join(dir, 'creds.json'), 'utf8');
    const decrypted = decryptAuthPayload(rawEnvelope, resolvedKey);
    const creds = JSON.parse(decrypted, BufferJSON.reviver) as {
      noiseKey?: unknown;
      signedIdentityKey?: unknown;
      registered?: unknown;
      me?: { id?: unknown };
    };
    if (!creds || typeof creds !== 'object' || (!creds.noiseKey && !creds.signedIdentityKey)) {
      return {
        state: 'invalid',
        credentialsEncrypted: false,
        plaintextFiles,
        encryptedFiles,
        error: 'Decrypted WhatsApp credentials are missing required identity keys.',
      };
    }
    const isAuthed =
      (creds.me && typeof creds.me.id === 'string' && creds.me.id.length > 0) ||
      creds.registered === true;
    return {
      state: isAuthed ? 'authenticated' : 'unpaired',
      credentialsEncrypted: true,
      plaintextFiles,
      encryptedFiles,
    };
  } catch (err) {
    return {
      state: 'invalid',
      credentialsEncrypted: false,
      plaintextFiles,
      encryptedFiles,
      error:
        err instanceof Error
          ? `Unable to decrypt stored WhatsApp credentials: ${err.message}`
          : 'Unable to decrypt stored WhatsApp credentials.',
    };
  }
}

export function migratePlaintextAuthDirectory(
  dir: string,
  keyOverride?: string | Buffer | null,
  hooks?: { beforeSwap?: (filename: string) => void }
): CredentialMigrationResult {
  if (!fs.existsSync(dir)) {
    return { migrated: true, alreadyEncrypted: true, migratedFiles: [] };
  }

  let key: Buffer | null = null;
  try {
    key = resolveEncryptionKey(keyOverride);
  } catch (err) {
    return {
      migrated: false,
      alreadyEncrypted: false,
      migratedFiles: [],
      errorCode: 'ENCRYPTION_KEY_MISSING',
      error: err instanceof Error ? err.message : 'Invalid WA_AUTH_ENCRYPTION_KEY.',
    };
  }

  const rawEntries = fs.readdirSync(dir);
  const existingMigrationArtifacts = rawEntries.filter(
    (f) => f.endsWith('.bak-migration') || f.endsWith('.enc-stage')
  );
  if (existingMigrationArtifacts.length > 0) {
    return {
      migrated: false,
      alreadyEncrypted: false,
      migratedFiles: [],
      errorCode: 'MIGRATION_FAILED',
      error: 'Previous migration backup/staging files exist on disk and were preserved safely. Recover manually before retrying.',
    };
  }

  const entries = rawEntries.filter(isManagedJsonFile);
  const plaintextTargets: Array<{ filename: string; raw: string; encrypted: string }> = [];

  for (const filename of entries) {
    const filePath = path.join(dir, filename);
    let raw: string;
    let parsed: unknown;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
      parsed = JSON.parse(raw);
    } catch (err) {
      return {
        migrated: false,
        alreadyEncrypted: false,
        migratedFiles: [],
        errorCode: 'CORRUPT_PLAINTEXT',
        error: `Plaintext file ${filename} is corrupted (${err instanceof Error ? err.message : 'parse error'}). Originals preserved.`,
      };
    }

    if (isEncryptedEnvelope(parsed)) {
      continue;
    }

    if (!key) {
      return {
        migrated: false,
        alreadyEncrypted: false,
        migratedFiles: [],
        errorCode: 'ENCRYPTION_KEY_MISSING',
        error:
          'Plaintext WhatsApp credentials found on disk, but WA_AUTH_ENCRYPTION_KEY is not configured. Originals preserved.',
      };
    }

    const encrypted = encryptAuthPayload(raw, key);
    const roundTrip = decryptAuthPayload(encrypted, key);
    if (roundTrip !== raw) {
      return {
        migrated: false,
        alreadyEncrypted: false,
        migratedFiles: [],
        errorCode: 'MIGRATION_FAILED',
        error: `Encryption round-trip check failed for ${filename}. Originals preserved.`,
      };
    }

    plaintextTargets.push({ filename, raw, encrypted });
  }

  if (plaintextTargets.length === 0) {
    return { migrated: true, alreadyEncrypted: true, migratedFiles: [] };
  }

  const stagedPaths: string[] = [];
  const swapped: Array<{ filename: string; filePath: string; backupPath: string }> = [];

  try {
    // Phase 1: Stage encrypted files & verify readable from disk before modifying any original
    for (const item of plaintextTargets) {
      const filePath = path.join(dir, item.filename);
      const stagePath = `${filePath}.enc-stage`;
      fs.writeFileSync(stagePath, item.encrypted, { encoding: 'utf8', mode: 0o600 });
      stagedPaths.push(stagePath);

      const stagedVerify = decryptAuthPayload(fs.readFileSync(stagePath, 'utf8'), key!);
      if (stagedVerify !== item.raw) {
        throw new Error(`Staged verification failed for ${item.filename}`);
      }
    }

    // Phase 2: Back up originals and swap staged encrypted files into place atomically
    for (const item of plaintextTargets) {
      hooks?.beforeSwap?.(item.filename);
      const filePath = path.join(dir, item.filename);
      const stagePath = `${filePath}.enc-stage`;
      const backupPath = `${filePath}.bak-migration`;
      fs.copyFileSync(filePath, backupPath);
      fs.renameSync(stagePath, filePath);
      swapped.push({ filename: item.filename, filePath, backupPath });
    }

    // Phase 3: Verify every encrypted file in place (decrypt + JSON parse), keeping backups until verified.
    for (const entry of swapped) {
      const diskEnvelope = fs.readFileSync(entry.filePath, 'utf8');
      const verifiedPlain = decryptAuthPayload(diskEnvelope, key!);
      JSON.parse(verifiedPlain);
    }
    // Replace plaintext migration backup copies with encrypted backup copies (.bak) rather than discarding backups.
    for (const entry of swapped) {
      const encryptedBackupTarget = `${entry.filePath}.bak`;
      if (!fs.existsSync(encryptedBackupTarget)) {
        fs.copyFileSync(entry.filePath, encryptedBackupTarget);
      }
      fs.rmSync(entry.backupPath, { force: true });
    }

    return {
      migrated: true,
      alreadyEncrypted: false,
      migratedFiles: swapped.map((s) => s.filename),
    };
  } catch (err) {
    // Non-destructive rollback: restore every swapped file from backup and remove temporary staging files
    for (const entry of swapped) {
      try {
        if (fs.existsSync(entry.backupPath)) {
          fs.renameSync(entry.backupPath, entry.filePath);
        }
      } catch {
        // best effort rollback
      }
    }
    for (const stage of stagedPaths) {
      try {
        if (fs.existsSync(stage)) fs.rmSync(stage, { force: true });
      } catch {
        // ignore cleanup error
      }
    }
    return {
      migrated: false,
      alreadyEncrypted: false,
      migratedFiles: [],
      errorCode: 'MIGRATION_FAILED',
      error: err instanceof Error ? err.message : 'Credential encryption migration failed. Originals preserved.',
    };
  }
}

// Per-file async mutex matching Baileys useMultiFileAuthState concurrency semantics
const fileLockTails = new Map<string, Promise<void>>();
async function withFileLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const prev = fileLockTails.get(filePath) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  fileLockTails.set(filePath, prev.then(() => current, () => current));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (fileLockTails.get(filePath) === current) {
      fileLockTails.delete(filePath);
    }
  }
}

const fixFileName = (file?: string) => file?.replace(/\//g, '__')?.replace(/\\/g, '__')?.replace(/:/g, '-');
const TYPES_WITH_PREFIX_COLLISIONS = ['sender-key', 'sender-key-memory'];

function decodeIdForType(type: string, encodedId: string): string {
  if (type === 'sender-key') return encodedId.replace(/--/g, '::');
  if (type === 'app-state-sync-key') return encodedId.replace(/__/g, '/');
  return encodedId;
}

export async function useEncryptedMultiFileAuthState(
  folder: string,
  keyOverride?: string | Buffer | null
): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }> {
  const key = resolveEncryptionKey(keyOverride);
  if (!key) {
    throw new Error(
      'WA_AUTH_ENCRYPTION_KEY is not configured. Refusing to store WhatsApp session credentials in plaintext.'
    );
  }

  const folderInfo = await stat(folder).catch(() => null);
  if (folderInfo) {
    if (!folderInfo.isDirectory()) {
      throw new Error(`Expected auth directory at ${folder}, found a non-directory file.`);
    }
    const migration = migratePlaintextAuthDirectory(folder, key);
    if (!migration.migrated) {
      throw new Error(migration.error || 'Failed to migrate plaintext WhatsApp credentials safely.');
    }
  } else {
    await mkdir(folder, { recursive: true, mode: 0o700 });
  }

  const errorCode = (err: unknown): string | undefined =>
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : undefined;

  const tryReadEncrypted = async (filePath: string) => {
    let raw: string;
    try {
      raw = await readFile(filePath, { encoding: 'utf8' });
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return { kind: 'missing' as const };
      throw err;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!isEncryptedEnvelope(parsed)) {
        return {
          kind: 'corrupt' as const,
          cause: new Error('Unencrypted credential file rejected by encrypted storage adapter.'),
        };
      }
      const jsonStr = decryptAuthPayload(raw, key);
      return { kind: 'ok' as const, value: JSON.parse(jsonStr, BufferJSON.reviver) };
    } catch (err) {
      return { kind: 'corrupt' as const, cause: err };
    }
  };

  const writeData = async (data: unknown, file: string) => {
    const filePath = path.join(folder, fixFileName(file)!);
    const tmpPath = `${filePath}.tmp`;
    const bakPath = `${filePath}.bak`;
    await withFileLock(filePath, async () => {
      const serialized = JSON.stringify(data, BufferJSON.replacer);
      const encrypted = encryptAuthPayload(serialized, key);
      await writeFile(tmpPath, encrypted, { encoding: 'utf8', mode: 0o600 });
      await rename(filePath, bakPath).catch((err) => {
        if (errorCode(err) !== 'ENOENT') throw err;
      });
      await rename(tmpPath, filePath);
    });
  };

  const readData = async (file: string) => {
    const filePath = path.join(folder, fixFileName(file)!);
    const bakPath = `${filePath}.bak`;
    return withFileLock(filePath, async () => {
      const primary = await tryReadEncrypted(filePath);
      if (primary.kind === 'ok') return primary.value;
      if (primary.kind === 'missing') {
        const backup = await tryReadEncrypted(bakPath);
        if (backup.kind === 'ok') return backup.value;
        if (backup.kind === 'missing') return null;
        throw new Error(`Encrypted auth backup file is corrupt or unreadable: ${bakPath}`);
      }
      const backup = await tryReadEncrypted(bakPath);
      if (backup.kind === 'ok') return backup.value;
      throw new Error(`Encrypted auth file is corrupt or unreadable: ${filePath}`);
    });
  };

  const unlinkIgnoreMissing = async (targetPath: string) => {
    try {
      await unlink(targetPath);
    } catch (err) {
      if (errorCode(err) !== 'ENOENT') throw err;
    }
  };

  const removeData = async (file: string) => {
    const filePath = path.join(folder, fixFileName(file)!);
    const tmpPath = `${filePath}.tmp`;
    const bakPath = `${filePath}.bak`;
    await withFileLock(filePath, async () => {
      await Promise.all([
        unlinkIgnoreMissing(filePath),
        unlinkIgnoreMissing(tmpPath),
        unlinkIgnoreMissing(bakPath),
      ]);
    });
  };

  async function* iterateType(type: string) {
    const entries = await readdir(folder);
    const prefix = `${fixFileName(type)}-`;
    const longerPrefixes = TYPES_WITH_PREFIX_COLLISIONS.filter(
      (other) => other !== type && other.startsWith(`${type}-`)
    ).map((other) => `${fixFileName(other)}-`);

    for (const filename of entries) {
      if (!filename.startsWith(prefix) || !filename.endsWith('.json')) continue;
      if (longerPrefixes.some((p) => filename.startsWith(p))) continue;
      if (filename.endsWith('.tmp') || filename.endsWith('.bak')) continue;
      const encodedId = filename.slice(prefix.length, -'.json'.length);
      yield { id: decodeIdForType(type, encodedId), filename };
    }
  }

  const creds: AuthenticationCreds = ((await readData('creds.json')) as AuthenticationCreds | null) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const data: { [id: string]: SignalDataTypeMap[T] } = {};
          await Promise.all(
            ids.map(async (id) => {
              let value = await readData(`${type}-${id}.json`);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value as Record<string, unknown>);
              }
              if (value !== null && value !== undefined) {
                data[id] = value as SignalDataTypeMap[T];
              }
            })
          );
          return data;
        },
        set: async (data: SignalDataSet) => {
          const writes: Array<{ file: string; value: unknown }> = [];
          const deletions: string[] = [];
          for (const category of Object.keys(data) as Array<keyof SignalDataSet>) {
            const group = data[category];
            if (!group) continue;
            for (const id of Object.keys(group)) {
              const value = group[id];
              const file = `${category}-${id}.json`;
              if (value) writes.push({ file, value });
              else deletions.push(file);
            }
          }
          for (const w of writes) {
            await writeData(w.value, w.file);
          }
          await Promise.all(deletions.map((file) => removeData(file)));
        },
        clear: async () => {
          const entries = await readdir(folder).catch(() => []);
          await Promise.all(
            entries
              .filter(
                (f) =>
                  f !== 'creds.json' &&
                  (f.endsWith('.json') || f.endsWith('.json.tmp') || f.endsWith('.json.bak'))
              )
              .map((f) => unlinkIgnoreMissing(path.join(folder, f)))
          );
        },
        list: async function* (type: keyof SignalDataTypeMap) {
          for await (const entry of iterateType(type)) {
            let value = await readData(entry.filename);
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value as Record<string, unknown>);
            }
            if (value !== null && value !== undefined) {
              yield [entry.id, value];
            }
          }
        },
        listIds: async function* (type: keyof SignalDataTypeMap) {
          for await (const entry of iterateType(type)) {
            yield entry.id;
          }
        },
      } as AuthenticationState['keys'],
    },
    saveCreds: async () => {
      await writeData(creds, 'creds.json');
    },
  };
}
