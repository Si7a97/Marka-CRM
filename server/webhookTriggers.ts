import crypto from 'node:crypto';
import type {
  AppStoreData,
  EventFieldSchema,
  WebhookDeliveryLog,
  WebhookFieldMapping,
  WebhookTriggerPublic,
} from '../src/types.ts';
import { getByJsonPath, inferPayloadSchema, setByJsonPath } from './conditionEngine.ts';
import { decryptAuthPayload, encryptAuthPayload, resolveEncryptionKey } from './credentialCrypto.ts';
import { publishEvent } from './eventRegistry.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from './postgresStore.ts';

interface StoredWebhookTrigger {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  eventId: string;
  webhookKey: string;
  enabled: boolean;
  authMode: 'hmac' | 'bearer' | 'hmac_or_bearer';
  encryptedSecret: string;
  secretPrefix: string;
  replayWindowSeconds: number;
  rateLimitPerMinute: number;
  requiredFields: string[];
  fieldMappings: WebhookFieldMapping[];
  lastSamplePayload?: Record<string, unknown>;
  inferredFields: EventFieldSchema[];
  totalDeliveries: number;
  acceptedDeliveries: number;
  rejectedDeliveries: number;
  lastDeliveryAt?: string;
  createdAt: string;
  updatedAt: string;
}

const WEBHOOKS_META_KEY = 'automation_webhook_triggers_v1';
const WEBHOOK_LOGS_META_KEY = 'automation_webhook_logs_v1';
const MAX_LOGS = 400;
const MAX_BODY_BYTES = 256 * 1024;

let hydrated = false;
let triggers: StoredWebhookTrigger[] = [];
let deliveryLogs: WebhookDeliveryLog[] = [];
const seenNonces = new Map<string, number>(); // `${webhookKey}:${nonce}` -> expiresAtMs
const rateBuckets = new Map<string, number[]>(); // `${webhookKey}:${ip}` -> timestamps[]

// Ephemeral fallback key ONLY if no WA_AUTH_ENCRYPTION_KEY / AUTH_SESSION_SECRET is set (e.g., local unit tests)
let ephemeralFallbackKey: Buffer | null = null;

function getWebhookEncryptionKey(): Buffer {
  try {
    const waKey = resolveEncryptionKey();
    if (waKey) return waKey;
  } catch {
    // fall through
  }
  const sessionSecret = (process.env.AUTH_SESSION_SECRET || '').trim();
  if (sessionSecret.length >= 16) {
    return crypto.createHash('sha256').update(`autorebh-webhook-key:${sessionSecret}`).digest();
  }
  if (!ephemeralFallbackKey) {
    ephemeralFallbackKey = crypto.randomBytes(32);
  }
  return ephemeralFallbackKey;
}

function generateSecret(): { raw: string; encrypted: string; prefix: string } {
  const raw = `whs_${crypto.randomBytes(24).toString('base64url')}`;
  const encrypted = encryptAuthPayload(raw, getWebhookEncryptionKey());
  const prefix = `${raw.slice(0, 8)}...`;
  return { raw, encrypted, prefix };
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function toPublic(rec: StoredWebhookTrigger): WebhookTriggerPublic {
  return {
    id: rec.id,
    tenantId: rec.tenantId,
    name: rec.name,
    description: rec.description,
    eventId: rec.eventId,
    webhookKey: rec.webhookKey,
    endpointPath: `/api/v1/webhooks/triggers/${rec.webhookKey}`,
    enabled: rec.enabled,
    authMode: rec.authMode,
    hasSecret: Boolean(rec.encryptedSecret),
    secretPrefix: rec.secretPrefix,
    replayWindowSeconds: rec.replayWindowSeconds,
    rateLimitPerMinute: rec.rateLimitPerMinute,
    requiredFields: rec.requiredFields,
    fieldMappings: rec.fieldMappings,
    lastSamplePayload: rec.lastSamplePayload,
    inferredFields: rec.inferredFields,
    totalDeliveries: rec.totalDeliveries,
    acceptedDeliveries: rec.acceptedDeliveries,
    rejectedDeliveries: rec.rejectedDeliveries,
    lastDeliveryAt: rec.lastDeliveryAt,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

export async function hydrateWebhookTriggers(): Promise<void> {
  if (hydrated || !isPostgresConfigured()) return;
  try {
    const [savedTriggers, savedLogs] = await Promise.all([
      getAppMeta<StoredWebhookTrigger[]>(WEBHOOKS_META_KEY),
      getAppMeta<WebhookDeliveryLog[]>(WEBHOOK_LOGS_META_KEY),
    ]);
    if (Array.isArray(savedTriggers)) triggers = savedTriggers;
    if (Array.isArray(savedLogs)) deliveryLogs = savedLogs.slice(0, MAX_LOGS);
    hydrated = true;
  } catch (err) {
    console.warn('[WebhookTriggers] Hydration failed:', err);
  }
}

async function persist(): Promise<void> {
  if (!isPostgresConfigured()) return;
  try {
    await Promise.all([
      saveAppMeta(WEBHOOKS_META_KEY, triggers),
      saveAppMeta(WEBHOOK_LOGS_META_KEY, deliveryLogs.slice(0, MAX_LOGS)),
    ]);
  } catch (err) {
    console.warn('[WebhookTriggers] Persistence failed:', err);
  }
}

export function listWebhookTriggers(tenantId: string): WebhookTriggerPublic[] {
  return triggers.filter((t) => t.tenantId === tenantId).map(toPublic);
}

export function createWebhookTrigger(
  tenantId: string,
  input: {
    name: string;
    description?: string;
    eventId?: string;
    authMode?: 'hmac' | 'bearer' | 'hmac_or_bearer';
    replayWindowSeconds?: number;
    rateLimitPerMinute?: number;
    requiredFields?: string[];
    fieldMappings?: WebhookFieldMapping[];
  }
): { trigger: WebhookTriggerPublic; secretOnce: string } {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('Webhook trigger name is required.');

  const secret = generateSecret();
  const now = new Date().toISOString();
  const rec: StoredWebhookTrigger = {
    id: `wh_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    tenantId,
    name,
    description: input.description?.trim() || undefined,
    eventId: String(input.eventId || 'webhook.received').trim() || 'webhook.received',
    webhookKey: `whk_${crypto.randomBytes(12).toString('base64url')}`,
    enabled: true,
    authMode:
      input.authMode === 'hmac' || input.authMode === 'bearer' ? input.authMode : 'hmac_or_bearer',
    encryptedSecret: secret.encrypted,
    secretPrefix: secret.prefix,
    replayWindowSeconds: Math.min(3600, Math.max(30, Number(input.replayWindowSeconds || 300))),
    rateLimitPerMinute: Math.min(600, Math.max(5, Number(input.rateLimitPerMinute || 60))),
    requiredFields: Array.isArray(input.requiredFields)
      ? input.requiredFields.map((s) => String(s).trim()).filter(Boolean)
      : [],
    fieldMappings: Array.isArray(input.fieldMappings)
      ? input.fieldMappings
          .filter((m) => m && m.sourcePath && m.targetField)
          .map((m) => ({
            sourcePath: String(m.sourcePath).trim(),
            targetField: String(m.targetField).trim(),
            defaultValue: m.defaultValue !== undefined ? String(m.defaultValue) : undefined,
          }))
      : [],
    inferredFields: [],
    totalDeliveries: 0,
    acceptedDeliveries: 0,
    rejectedDeliveries: 0,
    createdAt: now,
    updatedAt: now,
  };
  triggers.unshift(rec);
  void persist();
  return { trigger: toPublic(rec), secretOnce: secret.raw };
}

export function updateWebhookTrigger(
  tenantId: string,
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    enabled: boolean;
    authMode: 'hmac' | 'bearer' | 'hmac_or_bearer';
    replayWindowSeconds: number;
    rateLimitPerMinute: number;
    requiredFields: string[];
    fieldMappings: WebhookFieldMapping[];
  }>
): WebhookTriggerPublic | null {
  const rec = triggers.find((t) => t.id === id && t.tenantId === tenantId);
  if (!rec) return null;
  if (patch.name?.trim()) rec.name = patch.name.trim();
  if (patch.description !== undefined) rec.description = patch.description.trim() || undefined;
  if (typeof patch.enabled === 'boolean') rec.enabled = patch.enabled;
  if (patch.authMode === 'hmac' || patch.authMode === 'bearer' || patch.authMode === 'hmac_or_bearer') {
    rec.authMode = patch.authMode;
  }
  if (patch.replayWindowSeconds !== undefined) {
    rec.replayWindowSeconds = Math.min(3600, Math.max(30, Number(patch.replayWindowSeconds) || 300));
  }
  if (patch.rateLimitPerMinute !== undefined) {
    rec.rateLimitPerMinute = Math.min(600, Math.max(5, Number(patch.rateLimitPerMinute) || 60));
  }
  if (Array.isArray(patch.requiredFields)) {
    rec.requiredFields = patch.requiredFields.map((s) => String(s).trim()).filter(Boolean);
  }
  if (Array.isArray(patch.fieldMappings)) {
    rec.fieldMappings = patch.fieldMappings
      .filter((m) => m && m.sourcePath && m.targetField)
      .map((m) => ({
        sourcePath: String(m.sourcePath).trim(),
        targetField: String(m.targetField).trim(),
        defaultValue: m.defaultValue !== undefined ? String(m.defaultValue) : undefined,
      }));
  }
  rec.updatedAt = new Date().toISOString();
  void persist();
  return toPublic(rec);
}

export function rotateWebhookSecret(
  tenantId: string,
  id: string
): { trigger: WebhookTriggerPublic; secretOnce: string } | null {
  const rec = triggers.find((t) => t.id === id && t.tenantId === tenantId);
  if (!rec) return null;
  const secret = generateSecret();
  rec.encryptedSecret = secret.encrypted;
  rec.secretPrefix = secret.prefix;
  rec.updatedAt = new Date().toISOString();
  void persist();
  return { trigger: toPublic(rec), secretOnce: secret.raw };
}

export function deleteWebhookTrigger(tenantId: string, id: string): boolean {
  const idx = triggers.findIndex((t) => t.id === id && t.tenantId === tenantId);
  if (idx === -1) return false;
  triggers.splice(idx, 1);
  void persist();
  return true;
}

export function getWebhookDeliveryLogs(tenantId: string, webhookId?: string): WebhookDeliveryLog[] {
  return deliveryLogs
    .filter((l) => l.tenantId === tenantId && (!webhookId || l.webhookTriggerId === webhookId))
    .slice(0, 100);
}

function redactHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (
      lk === 'authorization' ||
      lk === 'x-webhook-secret' ||
      lk === 'cookie' ||
      lk === 'x-webhook-signature'
    ) {
      out[k] = '[REDACTED]';
    } else if (typeof v === 'string') {
      out[k] = v.slice(0, 120);
    }
  }
  return out;
}

function recordLog(log: WebhookDeliveryLog) {
  deliveryLogs.unshift(log);
  if (deliveryLogs.length > MAX_LOGS) {
    deliveryLogs.splice(MAX_LOGS);
  }
}

export interface WebhookIngestRequest {
  webhookKey: string;
  rawBody: string;
  headers: Record<string, string | string[] | undefined>;
  sourceIp?: string;
}

export interface WebhookIngestResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

function headerVal(headers: Record<string, string | string[] | undefined>, name: string): string {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? String(v[0] || '') : String(v || '');
    }
  }
  return '';
}

export function handleWebhookTriggerDelivery(
  store: AppStoreData,
  req: WebhookIngestRequest,
  saveStoreFn?: () => void
): WebhookIngestResult {
  const started = Date.now();
  const rec = triggers.find((t) => t.webhookKey === req.webhookKey);
  if (!rec) {
    return { httpStatus: 404, body: { error: 'Webhook trigger not found.' } };
  }

  const baseLog = (
    status: WebhookDeliveryLog['status'],
    httpStatus: number,
    reason: string,
    extra?: Partial<WebhookDeliveryLog>
  ) => {
    rec.totalDeliveries += 1;
    if (status === 'accepted') rec.acceptedDeliveries += 1;
    else rec.rejectedDeliveries += 1;
    rec.lastDeliveryAt = new Date().toISOString();
    recordLog({
      id: `whl_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      tenantId: rec.tenantId,
      webhookTriggerId: rec.id,
      webhookKey: rec.webhookKey,
      status,
      httpStatus,
      reason,
      sourceIp: req.sourceIp,
      redactedHeaders: redactHeaders(req.headers),
      durationMs: Date.now() - started,
      createdAt: rec.lastDeliveryAt,
      ...extra,
    });
    void persist();
  };

  if (!rec.enabled) {
    baseLog('rejected', 403, 'webhook_disabled');
    return { httpStatus: 403, body: { error: 'Webhook trigger is disabled.' } };
  }

  // Per-webhook + IP sliding window rate limiting
  const rateKey = `${rec.webhookKey}:${req.sourceIp || 'unknown'}`;
  const nowMs = Date.now();
  const recent = (rateBuckets.get(rateKey) || []).filter((ts) => nowMs - ts < 60_000);
  if (recent.length >= rec.rateLimitPerMinute) {
    baseLog('rate_limited', 429, 'rate_limit_exceeded');
    return { httpStatus: 429, body: { error: 'Webhook rate limit exceeded.' } };
  }
  recent.push(nowMs);
  rateBuckets.set(rateKey, recent);

  // Body size limit
  if (Buffer.byteLength(req.rawBody, 'utf8') > MAX_BODY_BYTES) {
    baseLog('rejected', 413, 'payload_too_large');
    return { httpStatus: 413, body: { error: 'Webhook payload exceeds 256 KB limit.' } };
  }

  // Decrypt secret for verification (never logged or returned)
  let rawSecret = '';
  try {
    rawSecret = decryptAuthPayload(rec.encryptedSecret, getWebhookEncryptionKey());
  } catch {
    baseLog('rejected', 500, 'secret_decryption_failed');
    return { httpStatus: 500, body: { error: 'Webhook signing configuration unavailable.' } };
  }

  // Authentication: HMAC-SHA256 and/or Bearer secret (constant-time)
  const sigHeader = headerVal(req.headers, 'x-webhook-signature').replace(/^sha256=/i, '').trim();
  const tsHeader = headerVal(req.headers, 'x-webhook-timestamp').trim();
  const authHeader = headerVal(req.headers, 'authorization');
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : headerVal(req.headers, 'x-webhook-secret').trim();
  const nonceHeader =
    headerVal(req.headers, 'x-webhook-nonce').trim() ||
    headerVal(req.headers, 'x-event-id').trim();

  let authenticated = false;
  let usedHmac = false;

  if (sigHeader && (rec.authMode === 'hmac' || rec.authMode === 'hmac_or_bearer')) {
    if (!tsHeader) {
      baseLog('rejected', 401, 'missing_hmac_timestamp');
      return { httpStatus: 401, body: { error: 'X-Webhook-Timestamp header is required for HMAC verification.' } };
    }
    const tsNum = /^\d+$/.test(tsHeader) ? Number(tsHeader) : Date.parse(tsHeader);
    const tsMs = tsNum < 1e12 ? tsNum * 1000 : tsNum;
    if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > rec.replayWindowSeconds * 1000) {
      baseLog('rejected', 401, 'timestamp_out_of_replay_window');
      return { httpStatus: 401, body: { error: 'Webhook timestamp is expired or outside replay window.' } };
    }
    const expectedHex = crypto
      .createHmac('sha256', rawSecret)
      .update(`${tsHeader}.${req.rawBody}`)
      .digest('hex');
    if (safeEqualString(sigHeader.toLowerCase(), expectedHex.toLowerCase())) {
      authenticated = true;
      usedHmac = true;
    } else {
      baseLog('rejected', 401, 'invalid_hmac_signature');
      return { httpStatus: 401, body: { error: 'Invalid HMAC signature.' } };
    }
  } else if (bearerToken && (rec.authMode === 'bearer' || rec.authMode === 'hmac_or_bearer')) {
    if (safeEqualString(bearerToken, rawSecret)) {
      authenticated = true;
    } else {
      baseLog('rejected', 401, 'invalid_secret');
      return { httpStatus: 401, body: { error: 'Invalid webhook secret.' } };
    }
  }

  if (!authenticated) {
    baseLog('rejected', 401, 'missing_authentication');
    return {
      httpStatus: 401,
      body: { error: 'Authentication required (X-Webhook-Signature + X-Webhook-Timestamp or Bearer secret).' },
    };
  }

  // Parse & validate JSON payload strictly
  let parsed: unknown;
  try {
    parsed = JSON.parse(req.rawBody || '{}');
  } catch {
    baseLog('rejected', 400, 'malformed_json');
    return { httpStatus: 400, body: { error: 'Malformed JSON payload.' } };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    baseLog('rejected', 400, 'payload_must_be_object');
    return { httpStatus: 400, body: { error: 'Webhook JSON payload must be an object.' } };
  }
  const payloadObj = parsed as Record<string, unknown>;

  // Replay-attack nonce / deliveryId deduplication
  const effectiveNonce =
    nonceHeader ||
    (typeof payloadObj.eventId === 'string' ? payloadObj.eventId.trim() : '') ||
    (typeof payloadObj.id === 'string' ? payloadObj.id.trim() : '');
  if (effectiveNonce) {
    const nonceKey = `${rec.webhookKey}:${effectiveNonce}`;
    const existingExp = seenNonces.get(nonceKey);
    if (existingExp && existingExp > nowMs) {
      baseLog('duplicate', 409, 'duplicate_nonce_replay_blocked', { nonce: effectiveNonce });
      return { httpStatus: 409, body: { error: 'Duplicate webhook delivery rejected (replay protection).' } };
    }
    seenNonces.set(nonceKey, nowMs + rec.replayWindowSeconds * 1000);
    if (seenNonces.size > 10_000) {
      for (const [k, exp] of seenNonces.entries()) {
        if (exp <= nowMs) seenNonces.delete(k);
      }
    }
  }

  // Validate required fields schema
  const missingFields = rec.requiredFields.filter((path) => {
    const v = getByJsonPath(payloadObj, path);
    return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
  });
  if (missingFields.length > 0) {
    baseLog('rejected', 400, `missing_required_fields:${missingFields.join(',')}`);
    return {
      httpStatus: 400,
      body: { error: 'Missing required webhook fields.', missingFields },
    };
  }

  // Apply safe JSON path field mappings
  const mappedData: Record<string, unknown> = {};
  const mappedFieldNames: string[] = [];
  for (const m of rec.fieldMappings) {
    const val = getByJsonPath(payloadObj, m.sourcePath);
    const effective = val !== undefined ? val : m.defaultValue;
    if (effective !== undefined && setByJsonPath(mappedData, m.targetField, effective)) {
      mappedFieldNames.push(m.targetField);
    }
  }

  // Capture sample payload & infer field schemas for Field Explorer
  rec.lastSamplePayload = payloadObj;
  rec.inferredFields = inferPayloadSchema(payloadObj, 'webhook');
  rec.updatedAt = new Date().toISOString();

  // Dispatch strictly under the trigger's stored tenantId (never trust payload.tenantId!)
  const dispatchResult = publishEvent(
    store,
    {
      eventName: rec.eventId || 'webhook.received',
      tenantId: rec.tenantId,
      idempotencyKey: effectiveNonce ? `wh:${rec.webhookKey}:${effectiveNonce}` : undefined,
      source: 'webhook',
      origin: 'webhook',
      actor: { id: rec.id, name: rec.name, type: 'external' },
      payload: {
        webhookTriggerId: rec.id,
        webhookName: rec.name,
        verifiedBy: usedHmac ? 'hmac-sha256' : 'bearer-secret',
        data: payloadObj,
        ...mappedData,
      },
    },
    { saveStore: saveStoreFn }
  );

  baseLog('accepted', 200, 'accepted', {
    eventId: dispatchResult.eventId,
    nonce: effectiveNonce || undefined,
    mappedFields: mappedFieldNames,
    payloadPreview: Object.fromEntries(Object.entries(payloadObj).slice(0, 12)),
  });

  return {
    httpStatus: 200,
    body: {
      accepted: true,
      eventId: dispatchResult.eventId,
      matchedWorkflows: dispatchResult.matchedWorkflows,
      executedWorkflows: dispatchResult.executedWorkflows.length,
    },
  };
}

export function resetWebhookTriggersForTests(): void {
  triggers = [];
  deliveryLogs = [];
  seenNonces.clear();
  rateBuckets.clear();
}
