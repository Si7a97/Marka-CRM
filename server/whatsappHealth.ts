import crypto from 'node:crypto';
import type {
  WhatsAppConnectionState,
  WhatsAppDisconnectCategory,
  WhatsAppSessionStatus,
} from '../src/types.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from './postgresStore.ts';

export const PROCESS_INSTANCE_ID =
  (process.env.K_REVISION ? `${process.env.K_REVISION}-` : '') +
  `pid${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

const OWNERSHIP_META_KEY = 'wa_worker_ownership_v1';

export interface IncomingLatencySample {
  externalMessageId: string;
  messageType: string;
  hasMedia: boolean;
  at: string;
  tReceived?: number;
  tPersisted?: number;
  tNormalized?: number;
  tResolved?: number;
  tMediaStarted?: number;
  tAvailableInCrm?: number;
  stagesMs: {
    receivedToNormalized?: number;
    normalizedToResolved?: number;
    resolvedToPersisted?: number;
    mediaDownload?: number;
    totalToCrm?: number;
  };
}

export interface OutgoingLatencySample {
  queueEntryId: string;
  messageType: string;
  hasMedia: boolean;
  at: string;
  tRequestReceived?: number;
  tEnqueued?: number;
  tDispatcherStarted?: number;
  tSendStarted?: number;
  tSendCompleted?: number;
  tAckReceived?: number;
  stagesMs: {
    requestToEnqueued?: number;
    enqueueToDispatch?: number;
    dispatchToSendStart?: number;
    baileysSend?: number;
    sendToAck?: number;
    totalToSent?: number;
  };
}

export interface TenantHealthState {
  tenantId: string;
  connectionState: WhatsAppConnectionState;
  legacyStatus: WhatsAppSessionStatus;
  lastConnectedAt?: string;
  lastDisconnectedAt?: string;
  lastIncomingAt?: string;
  lastOutgoingAt?: string;
  lastAckAt?: string;
  reconnectAttempts: number;
  lastDisconnectCode?: number;
  lastDisconnectCategory?: WhatsAppDisconnectCategory;
  lastDisconnectReason?: string;
  socketOpenedAtMs?: number;
  socketEpoch: number;
  duplicateSocketDetections: number;
  lastDbPersistError?: string;
  mediaBacklogCount: number;
  mediaFailuresCount: number;
  degradedReason?: string;
  incomingSamples: IncomingLatencySample[];
  outgoingSamples: OutgoingLatencySample[];
}

export interface OwnershipHeartbeatEntry {
  instanceId: string;
  revision?: string;
  pid: number;
  updatedAt: string;
  connectedTenants: string[];
}

const MAX_SAMPLES = 50;
const tenantStates = new Map<string, TenantHealthState>();
const inFlightOutgoingTimings = new Map<string, Partial<OutgoingLatencySample>>();
let ownershipMap: Record<string, OwnershipHeartbeatEntry> = {};

function getOrCreate(tenantId: string): TenantHealthState {
  let state = tenantStates.get(tenantId);
  if (!state) {
    state = {
      tenantId,
      connectionState: 'DISCONNECTED',
      legacyStatus: 'Disconnected',
      reconnectAttempts: 0,
      socketEpoch: 0,
      duplicateSocketDetections: 0,
      mediaBacklogCount: 0,
      mediaFailuresCount: 0,
      incomingSamples: [],
      outgoingSamples: [],
    };
    tenantStates.set(tenantId, state);
  }
  return state;
}

function pushSample<T>(list: T[], item: T): void {
  list.push(item);
  if (list.length > MAX_SAMPLES) {
    list.splice(0, list.length - MAX_SAMPLES);
  }
}

function diffMs(start?: number, end?: number): number | undefined {
  if (typeof start !== 'number' || typeof end !== 'number') return undefined;
  return Math.max(0, Math.round(end - start));
}

function avg(nums: Array<number | undefined>): number | null {
  const valid = nums.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  if (valid.length === 0) return null;
  return Math.round(valid.reduce((a, b) => a + b, 0) / valid.length);
}

function p95(nums: Array<number | undefined>): number | null {
  const valid = nums.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const idx = Math.min(valid.length - 1, Math.floor(valid.length * 0.95));
  return valid[idx];
}

export function mapLegacyStatusToCanonical(status: WhatsAppSessionStatus): WhatsAppConnectionState {
  switch (status) {
    case 'Connected':
      return 'CONNECTED';
    case 'Connecting':
      return 'CONNECTING';
    case 'QR Required':
      return 'QR_REQUIRED';
    case 'Reconnecting':
      return 'RECONNECTING';
    case 'Authentication Failed':
    case 'Session Expired':
      return 'ERROR';
    default:
      return 'DISCONNECTED';
  }
}

export function recordStateTransition(
  tenantId: string,
  connectionState: WhatsAppConnectionState,
  legacyStatus: WhatsAppSessionStatus,
  extras?: {
    reconnectAttempts?: number;
    disconnectCode?: number;
    disconnectCategory?: WhatsAppDisconnectCategory;
    disconnectReason?: string;
    degradedReason?: string;
    socketEpoch?: number;
  }
): void {
  const st = getOrCreate(tenantId);
  const nowIso = new Date().toISOString();
  st.connectionState = connectionState;
  st.legacyStatus = legacyStatus;
  if (typeof extras?.reconnectAttempts === 'number') {
    st.reconnectAttempts = extras.reconnectAttempts;
  }
  if (typeof extras?.socketEpoch === 'number') {
    st.socketEpoch = extras.socketEpoch;
  }
  if (connectionState === 'CONNECTED') {
    st.lastConnectedAt = nowIso;
    st.socketOpenedAtMs = Date.now();
    st.degradedReason = undefined;
  } else if (
    connectionState === 'DISCONNECTED' ||
    connectionState === 'LOGGED_OUT' ||
    connectionState === 'ERROR'
  ) {
    st.lastDisconnectedAt = nowIso;
    st.socketOpenedAtMs = undefined;
  }
  if (extras?.disconnectCode !== undefined) st.lastDisconnectCode = extras.disconnectCode;
  if (extras?.disconnectCategory !== undefined) st.lastDisconnectCategory = extras.disconnectCategory;
  if (extras?.disconnectReason !== undefined) st.lastDisconnectReason = extras.disconnectReason;
  if (extras?.degradedReason !== undefined) st.degradedReason = extras.degradedReason;
}

export function recordDuplicateSocketDetection(tenantId: string): void {
  const st = getOrCreate(tenantId);
  st.duplicateSocketDetections += 1;
}

export function recordDbError(tenantId: string, message: string): void {
  const st = getOrCreate(tenantId);
  st.lastDbPersistError = message.slice(0, 300);
}

export function setMediaBacklog(tenantId: string, count: number): void {
  const st = getOrCreate(tenantId);
  st.mediaBacklogCount = Math.max(0, count);
}

export function recordMediaFailure(tenantId: string): void {
  const st = getOrCreate(tenantId);
  st.mediaFailuresCount += 1;
}

export function recordIncomingLatency(
  tenantId: string,
  sample: Omit<IncomingLatencySample, 'stagesMs' | 'at'>
): void {
  const st = getOrCreate(tenantId);
  st.lastIncomingAt = new Date().toISOString();
  const full: IncomingLatencySample = {
    ...sample,
    at: st.lastIncomingAt,
    stagesMs: {
      receivedToNormalized: diffMs(sample.tReceived, sample.tNormalized),
      normalizedToResolved: diffMs(sample.tNormalized, sample.tResolved),
      resolvedToPersisted: diffMs(sample.tResolved, sample.tPersisted),
      mediaDownload: diffMs(sample.tMediaStarted, sample.tAvailableInCrm),
      totalToCrm: diffMs(sample.tReceived, sample.tAvailableInCrm),
    },
  };
  pushSample(st.incomingSamples, full);
}

export function markOutgoingStage(
  tenantId: string,
  queueEntryId: string,
  stage:
    | 'requestReceived'
    | 'enqueued'
    | 'dispatcherStarted'
    | 'sendStarted'
    | 'sendCompleted'
    | 'ackReceived',
  meta?: { messageType?: string; hasMedia?: boolean }
): void {
  const now = Date.now();
  const st = getOrCreate(tenantId);
  let cur = inFlightOutgoingTimings.get(queueEntryId);
  if (!cur) {
    cur = {
      queueEntryId,
      messageType: meta?.messageType || 'text',
      hasMedia: Boolean(meta?.hasMedia),
      at: new Date(now).toISOString(),
    };
    inFlightOutgoingTimings.set(queueEntryId, cur);
    if (inFlightOutgoingTimings.size > 500) {
      const oldest = inFlightOutgoingTimings.keys().next().value;
      if (oldest) inFlightOutgoingTimings.delete(oldest);
    }
  }
  if (meta?.messageType) cur.messageType = meta.messageType;
  if (meta?.hasMedia !== undefined) cur.hasMedia = meta.hasMedia;

  if (stage === 'requestReceived') cur.tRequestReceived = now;
  else if (stage === 'enqueued') cur.tEnqueued = now;
  else if (stage === 'dispatcherStarted') cur.tDispatcherStarted = now;
  else if (stage === 'sendStarted') cur.tSendStarted = now;
  else if (stage === 'sendCompleted') {
    cur.tSendCompleted = now;
    st.lastOutgoingAt = new Date(now).toISOString();
    const finalized: OutgoingLatencySample = {
      queueEntryId,
      messageType: cur.messageType || 'text',
      hasMedia: Boolean(cur.hasMedia),
      at: cur.at || new Date(now).toISOString(),
      tRequestReceived: cur.tRequestReceived,
      tEnqueued: cur.tEnqueued,
      tDispatcherStarted: cur.tDispatcherStarted,
      tSendStarted: cur.tSendStarted,
      tSendCompleted: cur.tSendCompleted,
      stagesMs: {
        requestToEnqueued: diffMs(cur.tRequestReceived, cur.tEnqueued),
        enqueueToDispatch: diffMs(cur.tEnqueued, cur.tDispatcherStarted),
        dispatchToSendStart: diffMs(cur.tDispatcherStarted, cur.tSendStarted),
        baileysSend: diffMs(cur.tSendStarted, cur.tSendCompleted),
        totalToSent: diffMs(cur.tRequestReceived ?? cur.tEnqueued, cur.tSendCompleted),
      },
    };
    pushSample(st.outgoingSamples, finalized);
  } else if (stage === 'ackReceived') {
    cur.tAckReceived = now;
    st.lastAckAt = new Date(now).toISOString();
    const existingSample = [...st.outgoingSamples].reverse().find((s) => s.queueEntryId === queueEntryId);
    if (existingSample) {
      existingSample.tAckReceived = now;
      existingSample.stagesMs.sendToAck = diffMs(existingSample.tSendCompleted, now);
    }
    inFlightOutgoingTimings.delete(queueEntryId);
  }
}

export async function publishOwnershipHeartbeat(connectedTenants: string[]): Promise<{
  competingInstances: OwnershipHeartbeatEntry[];
}> {
  if (!isPostgresConfigured()) return { competingInstances: [] };
  const nowIso = new Date().toISOString();
  try {
    const existing = await getAppMeta<Record<string, OwnershipHeartbeatEntry>>(OWNERSHIP_META_KEY);
    if (existing && typeof existing === 'object') {
      ownershipMap = { ...existing };
    }
  } catch {
    // non-fatal
  }

  // Prune stale heartbeats older than 2 minutes
  const cutoffMs = Date.now() - 120_000;
  for (const [id, entry] of Object.entries(ownershipMap)) {
    if (!entry?.updatedAt || Date.parse(entry.updatedAt) < cutoffMs) {
      delete ownershipMap[id];
    }
  }

  ownershipMap[PROCESS_INSTANCE_ID] = {
    instanceId: PROCESS_INSTANCE_ID,
    revision: process.env.K_REVISION || undefined,
    pid: process.pid,
    updatedAt: nowIso,
    connectedTenants,
  };

  try {
    await saveAppMeta(OWNERSHIP_META_KEY, ownershipMap);
  } catch {
    // non-fatal
  }

  const competingInstances = Object.values(ownershipMap).filter(
    (entry) => entry.instanceId !== PROCESS_INSTANCE_ID
  );
  return { competingInstances };
}

export function getTenantHealthSnapshot(tenantId: string, queueStats?: {
  depth: number;
  oldestPendingAgeMs: number | null;
  processingCount: number;
  failedCount: number;
  uncertainCount: number;
}, lastGlobalDbError?: string | null) {
  const st = getOrCreate(tenantId);
  const socketUptimeSeconds =
    st.connectionState === 'CONNECTED' && st.socketOpenedAtMs
      ? Math.max(0, Math.round((Date.now() - st.socketOpenedAtMs) / 1000))
      : 0;

  const incomingTotal = st.incomingSamples.map((s) => s.stagesMs.totalToCrm);
  const incomingResolve = st.incomingSamples.map((s) => s.stagesMs.normalizedToResolved);
  const incomingPersist = st.incomingSamples.map((s) => s.stagesMs.resolvedToPersisted);
  const incomingMedia = st.incomingSamples.map((s) => s.stagesMs.mediaDownload);

  const outTotal = st.outgoingSamples.map((s) => s.stagesMs.totalToSent);
  const outQueueWait = st.outgoingSamples.map((s) => s.stagesMs.enqueueToDispatch);
  const outBaileys = st.outgoingSamples.map((s) => s.stagesMs.baileysSend);
  const outAck = st.outgoingSamples.map((s) => s.stagesMs.sendToAck);

  const competingInstances = Object.values(ownershipMap).filter(
    (entry) =>
      entry.instanceId !== PROCESS_INSTANCE_ID &&
      Date.parse(entry.updatedAt) >= Date.now() - 120_000 &&
      entry.connectedTenants.includes(tenantId)
  );

  return {
    tenantId,
    instanceId: PROCESS_INSTANCE_ID,
    revision: process.env.K_REVISION || 'local-dev',
    connectionState: st.connectionState,
    legacyStatus: st.legacyStatus,
    lastConnectedAt: st.lastConnectedAt || null,
    lastDisconnectedAt: st.lastDisconnectedAt || null,
    lastIncomingAt: st.lastIncomingAt || null,
    lastOutgoingAt: st.lastOutgoingAt || null,
    lastAckAt: st.lastAckAt || null,
    reconnectAttempts: st.reconnectAttempts,
    lastDisconnectCode: st.lastDisconnectCode ?? null,
    lastDisconnectCategory: st.lastDisconnectCategory || null,
    lastDisconnectReason: st.lastDisconnectReason || null,
    degradedReason: st.degradedReason || null,
    socketUptimeSeconds,
    socketEpoch: st.socketEpoch,
    duplicateSocketDetections: st.duplicateSocketDetections,
    competingInstancesDetected: competingInstances.length,
    competingInstanceIds: competingInstances.map((c) => c.instanceId),
    mediaBacklogCount: st.mediaBacklogCount,
    mediaFailuresCount: st.mediaFailuresCount,
    lastDatabasePersistenceError: st.lastDbPersistError || lastGlobalDbError || null,
    queue: queueStats || {
      depth: 0,
      oldestPendingAgeMs: null,
      processingCount: 0,
      failedCount: 0,
      uncertainCount: 0,
    },
    latencyMs: {
      incoming: {
        sampleCount: st.incomingSamples.length,
        avgTotalToCrmMs: avg(incomingTotal),
        p95TotalToCrmMs: p95(incomingTotal),
        avgResolveMs: avg(incomingResolve),
        avgPersistMs: avg(incomingPersist),
        avgMediaDownloadMs: avg(incomingMedia),
        recent: st.incomingSamples.slice(-10).map((s) => ({
          messageType: s.messageType,
          hasMedia: s.hasMedia,
          at: s.at,
          stagesMs: s.stagesMs,
        })),
      },
      outgoing: {
        sampleCount: st.outgoingSamples.length,
        avgTotalToSentMs: avg(outTotal),
        p95TotalToSentMs: p95(outTotal),
        avgQueueWaitMs: avg(outQueueWait),
        avgBaileysSendMs: avg(outBaileys),
        avgSendToAckMs: avg(outAck),
        recent: st.outgoingSamples.slice(-10).map((s) => ({
          messageType: s.messageType,
          hasMedia: s.hasMedia,
          at: s.at,
          stagesMs: s.stagesMs,
        })),
      },
    },
  };
}

export function resetHealthForTests(tenantId?: string): void {
  if (tenantId) {
    tenantStates.delete(tenantId);
  } else {
    tenantStates.clear();
    inFlightOutgoingTimings.clear();
    ownershipMap = {};
  }
}
