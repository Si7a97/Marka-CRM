import fs from 'node:fs';
import path from 'node:path';
import { and, eq, inArray, like, ne } from 'drizzle-orm';
import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import { db } from '../src/db/index.ts';
import * as schema from '../src/db/schema.ts';
import {
  decryptAuthPayload,
  encryptAuthPayload,
  isEncryptedEnvelope,
  resolveEncryptionKey,
  type CredentialDirectoryInspection,
} from './credentialCrypto.ts';

const fixKeyName = (file: string) => file.replace(/\//g, '__').replace(/\\/g, '__').replace(/:/g, '-');
const TYPES_WITH_PREFIX_COLLISIONS = ['sender-key', 'sender-key-memory'];

function decodeIdForType(type: string, encodedId: string): string {
  if (type === 'sender-key') return encodedId.replace(/--/g, '::');
  if (type === 'app-state-sync-key') return encodedId.replace(/__/g, '/');
  return encodedId;
}

// Per-(tenantId, keyName) async mutex for atomic credential updates
const keyLocks = new Map<string, Promise<void>>();
async function withKeyLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = keyLocks.get(lockKey) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  keyLocks.set(lockKey, prev.then(() => current, () => current));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (keyLocks.get(lockKey) === current) {
      keyLocks.delete(lockKey);
    }
  }
}

/**
 * Inspects encrypted Baileys credentials stored in PostgreSQL for a tenant.
 * Never logs or exposes plaintext secrets.
 */
export async function inspectPostgresAuthState(
  tenantId: string,
  keyOverride?: string | Buffer | null
): Promise<CredentialDirectoryInspection> {
  let resolvedKey: Buffer | null = null;
  let keyConfigError: string | undefined;
  try {
    resolvedKey = resolveEncryptionKey(keyOverride);
  } catch (err) {
    keyConfigError = err instanceof Error ? err.message : 'Invalid encryption key configuration.';
  }

  try {
    const rows = await db
      .select({
        keyName: schema.whatsappAuthCredentials.keyName,
        envelopeJson: schema.whatsappAuthCredentials.envelopeJson,
      })
      .from(schema.whatsappAuthCredentials)
      .where(
        and(
          eq(schema.whatsappAuthCredentials.tenantId, tenantId),
          eq(schema.whatsappAuthCredentials.isBackup, false)
        )
      );

    if (rows.length === 0) {
      return {
        state: 'missing',
        credentialsEncrypted: Boolean(resolvedKey),
        plaintextFiles: [],
        encryptedFiles: [],
        error: keyConfigError,
      };
    }

    const encryptedFiles: string[] = [];
    const plaintextFiles: string[] = [];
    let credsEnvelope: string | null = null;

    for (const r of rows) {
      try {
        const parsed = JSON.parse(r.envelopeJson);
        if (isEncryptedEnvelope(parsed)) {
          encryptedFiles.push(r.keyName);
          if (r.keyName === 'creds.json') credsEnvelope = r.envelopeJson;
        } else {
          plaintextFiles.push(r.keyName);
        }
      } catch {
        return {
          state: 'invalid',
          credentialsEncrypted: false,
          plaintextFiles,
          encryptedFiles,
          error: 'Stored PostgreSQL WhatsApp credential envelope is malformed JSON.',
        };
      }
    }

    if (plaintextFiles.length > 0) {
      return {
        state: 'invalid',
        credentialsEncrypted: false,
        plaintextFiles,
        encryptedFiles,
        error: 'Unencrypted WhatsApp credential detected in PostgreSQL store.',
      };
    }

    if (!credsEnvelope) {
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
        error: keyConfigError || 'WA_AUTH_ENCRYPTION_KEY is missing or invalid.',
      };
    }

    const decrypted = decryptAuthPayload(credsEnvelope, resolvedKey);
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
      plaintextFiles: [],
      encryptedFiles,
    };
  } catch (err) {
    console.error(`[PostgresWhatsAppAuth] Inspection failed for tenant ${tenantId}:`, err);
    return {
      state: 'invalid',
      credentialsEncrypted: false,
      plaintextFiles: [],
      encryptedFiles: [],
      error: 'Unable to inspect or decrypt PostgreSQL WhatsApp credentials.',
    };
  }
}

export async function getPostgresAuthSummary(tenantId: string): Promise<{
  primaryKeyCount: number;
  backupKeyCount: number;
  hasCreds: boolean;
  oldestUpdatedAt: string | null;
  newestUpdatedAt: string | null;
}> {
  const rows = await db
    .select({
      keyName: schema.whatsappAuthCredentials.keyName,
      isBackup: schema.whatsappAuthCredentials.isBackup,
      updatedAt: schema.whatsappAuthCredentials.updatedAt,
    })
    .from(schema.whatsappAuthCredentials)
    .where(eq(schema.whatsappAuthCredentials.tenantId, tenantId));

  let primaryKeyCount = 0;
  let backupKeyCount = 0;
  let hasCreds = false;
  let oldestUpdatedAt: string | null = null;
  let newestUpdatedAt: string | null = null;

  for (const r of rows) {
    if (r.isBackup) backupKeyCount += 1;
    else {
      primaryKeyCount += 1;
      if (r.keyName === 'creds.json') hasCreds = true;
    }
    if (r.updatedAt) {
      if (!oldestUpdatedAt || r.updatedAt < oldestUpdatedAt) oldestUpdatedAt = r.updatedAt;
      if (!newestUpdatedAt || r.updatedAt > newestUpdatedAt) newestUpdatedAt = r.updatedAt;
    }
  }
  return { primaryKeyCount, backupKeyCount, hasCreds, oldestUpdatedAt, newestUpdatedAt };
}

/**
 * Baileys-compatible AES-256-GCM encrypted auth state backed by Cloud SQL PostgreSQL.
 * Preserves the exact autorebh-wa-auth-aes256gcm-v1 envelope format and atomic backup copy.
 */
export async function useEncryptedPostgresAuthState(
  tenantId: string,
  keyOverride?: string | Buffer | null
): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }> {
  const key = resolveEncryptionKey(keyOverride);
  if (!key) {
    throw new Error(
      'WA_AUTH_ENCRYPTION_KEY is not configured. Refusing to store WhatsApp session credentials in plaintext.'
    );
  }

  const readKey = async (rawName: string) => {
    const keyName = fixKeyName(rawName);
    return withKeyLock(`${tenantId}:${keyName}`, async () => {
      const rows = await db
        .select({
          isBackup: schema.whatsappAuthCredentials.isBackup,
          envelopeJson: schema.whatsappAuthCredentials.envelopeJson,
        })
        .from(schema.whatsappAuthCredentials)
        .where(
          and(
            eq(schema.whatsappAuthCredentials.tenantId, tenantId),
            eq(schema.whatsappAuthCredentials.keyName, keyName)
          )
        );

      const primary = rows.find((r) => !r.isBackup);
      const backup = rows.find((r) => r.isBackup);

      const tryDecrypt = (envelopeRaw: string | undefined) => {
        if (!envelopeRaw) return { kind: 'missing' as const };
        try {
          const parsed = JSON.parse(envelopeRaw);
          if (!isEncryptedEnvelope(parsed)) {
            return { kind: 'corrupt' as const };
          }
          const jsonStr = decryptAuthPayload(envelopeRaw, key);
          return { kind: 'ok' as const, value: JSON.parse(jsonStr, BufferJSON.reviver) };
        } catch {
          return { kind: 'corrupt' as const };
        }
      };

      const pRes = tryDecrypt(primary?.envelopeJson);
      if (pRes.kind === 'ok') return pRes.value;
      const bRes = tryDecrypt(backup?.envelopeJson);
      if (bRes.kind === 'ok') return bRes.value;
      if (pRes.kind === 'missing' && bRes.kind === 'missing') return null;
      throw new Error(`Encrypted WhatsApp auth key ${keyName} is corrupt or unreadable.`);
    });
  };

  const writeKey = async (data: unknown, rawName: string) => {
    const keyName = fixKeyName(rawName);
    const nowIso = new Date().toISOString();
    await withKeyLock(`${tenantId}:${keyName}`, async () => {
      const serialized = JSON.stringify(data, BufferJSON.replacer);
      const encrypted = encryptAuthPayload(serialized, key);

      await db.transaction(async (tx) => {
        const existing = await tx
          .select({ envelopeJson: schema.whatsappAuthCredentials.envelopeJson })
          .from(schema.whatsappAuthCredentials)
          .where(
            and(
              eq(schema.whatsappAuthCredentials.tenantId, tenantId),
              eq(schema.whatsappAuthCredentials.keyName, keyName),
              eq(schema.whatsappAuthCredentials.isBackup, false)
            )
          );

        if (existing[0]) {
          await tx
            .insert(schema.whatsappAuthCredentials)
            .values({
              tenantId,
              keyName,
              isBackup: true,
              envelopeJson: existing[0].envelopeJson,
              updatedAt: nowIso,
            })
            .onConflictDoUpdate({
              target: [
                schema.whatsappAuthCredentials.tenantId,
                schema.whatsappAuthCredentials.keyName,
                schema.whatsappAuthCredentials.isBackup,
              ],
              set: { envelopeJson: existing[0].envelopeJson, updatedAt: nowIso },
            });
        }

        await tx
          .insert(schema.whatsappAuthCredentials)
          .values({
            tenantId,
            keyName,
            isBackup: false,
            envelopeJson: encrypted,
            updatedAt: nowIso,
          })
          .onConflictDoUpdate({
            target: [
              schema.whatsappAuthCredentials.tenantId,
              schema.whatsappAuthCredentials.keyName,
              schema.whatsappAuthCredentials.isBackup,
            ],
            set: { envelopeJson: encrypted, updatedAt: nowIso },
          });
      });
    });
  };

  const removeKey = async (rawName: string) => {
    const keyName = fixKeyName(rawName);
    await withKeyLock(`${tenantId}:${keyName}`, async () => {
      await db
        .delete(schema.whatsappAuthCredentials)
        .where(
          and(
            eq(schema.whatsappAuthCredentials.tenantId, tenantId),
            eq(schema.whatsappAuthCredentials.keyName, keyName)
          )
        );
    });
  };

  async function* iterateType(type: string) {
    const prefix = `${fixKeyName(type)}-`;
    const longerPrefixes = TYPES_WITH_PREFIX_COLLISIONS.filter(
      (other) => other !== type && other.startsWith(`${type}-`)
    ).map((other) => `${fixKeyName(other)}-`);

    const rows = await db
      .select({ keyName: schema.whatsappAuthCredentials.keyName })
      .from(schema.whatsappAuthCredentials)
      .where(
        and(
          eq(schema.whatsappAuthCredentials.tenantId, tenantId),
          eq(schema.whatsappAuthCredentials.isBackup, false),
          like(schema.whatsappAuthCredentials.keyName, `${prefix}%`)
        )
      );

    for (const row of rows) {
      if (!row.keyName.endsWith('.json')) continue;
      if (longerPrefixes.some((p) => row.keyName.startsWith(p))) continue;
      const encodedId = row.keyName.slice(prefix.length, -'.json'.length);
      yield { id: decodeIdForType(type, encodedId), keyName: row.keyName };
    }
  }

  const creds: AuthenticationCreds = ((await readKey('creds.json')) as AuthenticationCreds | null) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const data: { [id: string]: SignalDataTypeMap[T] } = {};
          await Promise.all(
            ids.map(async (id) => {
              let value = await readKey(`${type}-${id}.json`);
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
          const writes: Array<{ keyName: string; value: unknown }> = [];
          const deletions: string[] = [];
          for (const category of Object.keys(data) as Array<keyof SignalDataSet>) {
            const group = data[category];
            if (!group) continue;
            for (const id of Object.keys(group)) {
              const value = group[id];
              const keyName = `${category}-${id}.json`;
              if (value) writes.push({ keyName, value });
              else deletions.push(keyName);
            }
          }

          if (writes.length > 0) {
            const nowIso = new Date().toISOString();
            const normalizedWrites = writes.map((w) => ({
              keyName: fixKeyName(w.keyName),
              encrypted: encryptAuthPayload(JSON.stringify(w.value, BufferJSON.replacer), key),
            }));
            const keyNames = normalizedWrites.map((w) => w.keyName);

            await db.transaction(async (tx) => {
              const existingRows = await tx
                .select({
                  keyName: schema.whatsappAuthCredentials.keyName,
                  envelopeJson: schema.whatsappAuthCredentials.envelopeJson,
                })
                .from(schema.whatsappAuthCredentials)
                .where(
                  and(
                    eq(schema.whatsappAuthCredentials.tenantId, tenantId),
                    eq(schema.whatsappAuthCredentials.isBackup, false),
                    inArray(schema.whatsappAuthCredentials.keyName, keyNames)
                  )
                );

              const existingByKey = new Map(existingRows.map((r) => [r.keyName, r.envelopeJson]));
              for (const w of normalizedWrites) {
                const prevEnvelope = existingByKey.get(w.keyName);
                if (prevEnvelope) {
                  await tx
                    .insert(schema.whatsappAuthCredentials)
                    .values({
                      tenantId,
                      keyName: w.keyName,
                      isBackup: true,
                      envelopeJson: prevEnvelope,
                      updatedAt: nowIso,
                    })
                    .onConflictDoUpdate({
                      target: [
                        schema.whatsappAuthCredentials.tenantId,
                        schema.whatsappAuthCredentials.keyName,
                        schema.whatsappAuthCredentials.isBackup,
                      ],
                      set: { envelopeJson: prevEnvelope, updatedAt: nowIso },
                    });
                }

                await tx
                  .insert(schema.whatsappAuthCredentials)
                  .values({
                    tenantId,
                    keyName: w.keyName,
                    isBackup: false,
                    envelopeJson: w.encrypted,
                    updatedAt: nowIso,
                  })
                  .onConflictDoUpdate({
                    target: [
                      schema.whatsappAuthCredentials.tenantId,
                      schema.whatsappAuthCredentials.keyName,
                      schema.whatsappAuthCredentials.isBackup,
                    ],
                    set: { envelopeJson: w.encrypted, updatedAt: nowIso },
                  });
              }
            });
          }

          if (deletions.length > 0) {
            const fixedDeletions = deletions.map((k) => fixKeyName(k));
            await db
              .delete(schema.whatsappAuthCredentials)
              .where(
                and(
                  eq(schema.whatsappAuthCredentials.tenantId, tenantId),
                  inArray(schema.whatsappAuthCredentials.keyName, fixedDeletions)
                )
              );
          }
        },
        clear: async () => {
          await db
            .delete(schema.whatsappAuthCredentials)
            .where(
              and(
                eq(schema.whatsappAuthCredentials.tenantId, tenantId),
                ne(schema.whatsappAuthCredentials.keyName, 'creds.json')
              )
            );
        },
        list: async function* (type: keyof SignalDataTypeMap) {
          for await (const entry of iterateType(type)) {
            let value = await readKey(entry.keyName);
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
      await writeKey(creds, 'creds.json');
    },
  };
}

export async function clearPostgresAuthState(tenantId: string): Promise<void> {
  await db
    .delete(schema.whatsappAuthCredentials)
    .where(eq(schema.whatsappAuthCredentials.tenantId, tenantId));
}

/**
 * Safely migrates encrypted (or plaintext-encrypted-on-fly) Baileys auth files from disk into PostgreSQL.
 * Verifies decryption round-trip for every envelope and NEVER deletes source files.
 */
export async function migrateDiskAuthDirToPostgres(
  tenantId: string,
  dir: string,
  keyOverride?: string | Buffer | null
): Promise<{ migratedKeys: number; verifiedKeys: number; skipped: boolean; error?: string }> {
  if (!fs.existsSync(dir)) {
    return { migratedKeys: 0, verifiedKeys: 0, skipped: true };
  }

  const key = resolveEncryptionKey(keyOverride);
  if (!key) {
    return {
      migratedKeys: 0,
      verifiedKeys: 0,
      skipped: true,
      error: 'WA_AUTH_ENCRYPTION_KEY is not configured.',
    };
  }

  const files = fs
    .readdirSync(dir)
    .filter(
      (f) =>
        f.endsWith('.json') &&
        !f.endsWith('.tmp') &&
        !f.endsWith('.bak') &&
        !f.endsWith('.enc-stage') &&
        !f.endsWith('.bak-migration')
    );

  if (files.length === 0) {
    return { migratedKeys: 0, verifiedKeys: 0, skipped: true };
  }

  const nowIso = new Date().toISOString();
  let migratedKeys = 0;
  let verifiedKeys = 0;

  await db.transaction(async (tx) => {
    for (const file of files) {
      const fullPath = path.join(dir, file);
      const raw = fs.readFileSync(fullPath, 'utf-8');
      const parsed = JSON.parse(raw);

      let envelope = raw;
      if (!isEncryptedEnvelope(parsed)) {
        envelope = encryptAuthPayload(raw, key);
      }

      // Verify decryption round-trip BEFORE writing to PostgreSQL
      const decrypted = decryptAuthPayload(envelope, key);
      JSON.parse(decrypted);

      const keyName = fixKeyName(file);
      await tx
        .insert(schema.whatsappAuthCredentials)
        .values({
          tenantId,
          keyName,
          isBackup: false,
          envelopeJson: envelope,
          updatedAt: nowIso,
        })
        .onConflictDoUpdate({
          target: [
            schema.whatsappAuthCredentials.tenantId,
            schema.whatsappAuthCredentials.keyName,
            schema.whatsappAuthCredentials.isBackup,
          ],
          set: { envelopeJson: envelope, updatedAt: nowIso },
        });
      migratedKeys += 1;
      verifiedKeys += 1;
    }
  });

  return { migratedKeys, verifiedKeys, skipped: false };
}
