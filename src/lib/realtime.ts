/**
 * Shared real-time client for the chat experience.
 *
 * - Exactly one EventSource connection per browser tab (module singleton), so
 *   React StrictMode double-mounts and page switches never create duplicate
 *   subscriptions.
 * - Events are de-duplicated by monotonic `seq`; a reconnect replays the gap
 *   from the server ring buffer via Last-Event-ID.
 * - Falls back to lightweight cursor polling when EventSource is unavailable
 *   or keeps failing (e.g. a proxy that buffers streaming responses).
 */

import { getAuthToken } from './api.ts';

export interface RealtimeEnvelope {
  seq: number;
  type: 'message.created' | 'message.status' | 'conversation.updated' | 'resync';
  tenantId: string;
  at: string;
  payload: Record<string, unknown>;
}

type RealtimeHandler = (event: RealtimeEnvelope) => void;

const handlers = new Set<RealtimeHandler>();
const NAMED_EVENTS = ['message.created', 'message.status', 'conversation.updated', 'resync', 'ready'] as const;

let source: EventSource | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let lastSeq = 0;
let connected = false;
let activeTenantId: string | null = null;
let consecutiveErrors = 0;
let pollingInFlight = false;

export function subscribeRealtimeEvents(handler: RealtimeHandler): () => void {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

function emit(event: RealtimeEnvelope): void {
  for (const handler of Array.from(handlers)) {
    try {
      handler(event);
    } catch {
      // A broken UI handler must never break other subscribers.
    }
  }
}

function acceptEvent(raw: unknown, allowResync = false): void {
  if (!raw || typeof raw !== 'object') return;
  const candidate = raw as Partial<RealtimeEnvelope>;
  if (!candidate.type) return;
  const seq = typeof candidate.seq === 'number' ? candidate.seq : 0;
  if (candidate.type === 'resync') {
    if (allowResync) {
      emit({
        seq,
        type: 'resync',
        tenantId: String(candidate.tenantId || activeTenantId || ''),
        at: String(candidate.at || new Date().toISOString()),
        payload: candidate.payload || {},
      });
    }
    return;
  }
  if (seq > 0 && seq <= lastSeq) return;
  if (seq > lastSeq) lastSeq = seq;
  emit({
    seq,
    type: candidate.type as RealtimeEnvelope['type'],
    tenantId: String(candidate.tenantId || activeTenantId || ''),
    at: String(candidate.at || new Date().toISOString()),
    payload: candidate.payload || {},
  });
}

function stopPolling(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function pollOnce(): Promise<void> {
  if (pollingInFlight || !activeTenantId) return;
  pollingInFlight = true;
  try {
    const token = getAuthToken();
    const headers: Record<string, string> = { 'X-Requested-With': 'AutoRebh-SPA' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`/api/v1/realtime/events?since=${lastSeq}`, {
      credentials: 'same-origin',
      headers,
    });
    if (!res.ok) {
      connected = false;
      return;
    }
    const data = (await res.json()) as {
      events?: RealtimeEnvelope[];
      cursor?: number;
      overflow?: boolean;
    };
    connected = true;
    if (data.overflow) {
      acceptEvent({ type: 'resync', seq: typeof data.cursor === 'number' ? data.cursor : lastSeq }, true);
    }
    for (const event of data.events || []) {
      acceptEvent(event);
    }
    if (typeof data.cursor === 'number' && data.cursor > lastSeq) {
      lastSeq = data.cursor;
    }
  } catch {
    connected = false;
  } finally {
    pollingInFlight = false;
  }
}

function startPolling(): void {
  if (pollTimer) return;
  void pollOnce();
  pollTimer = setInterval(() => {
    void pollOnce();
  }, 2500);
}

function startStream(): void {
  if (typeof EventSource === 'undefined') {
    startPolling();
    return;
  }
  const es = new EventSource('/api/v1/realtime/stream', { withCredentials: true });
  source = es;

  for (const type of NAMED_EVENTS) {
    es.addEventListener(type, (event) => {
      let data: unknown = null;
      try {
        data = JSON.parse((event as MessageEvent).data);
      } catch {
        return;
      }
      if (type === 'ready') {
        connected = true;
        consecutiveErrors = 0;
        const cursor = (data as { cursor?: number } | null)?.cursor;
        if (typeof cursor === 'number' && cursor > lastSeq) lastSeq = cursor;
        return;
      }
      if (type === 'resync') {
        const cursor = (data as { cursor?: number } | null)?.cursor;
        acceptEvent({ type: 'resync', seq: typeof cursor === 'number' ? cursor : lastSeq, tenantId: activeTenantId }, true);
        return;
      }
      acceptEvent(data);
    });
  }

  es.onopen = () => {
    connected = true;
    consecutiveErrors = 0;
    stopPolling();
  };

  es.onerror = () => {
    connected = false;
    consecutiveErrors += 1;
    if (consecutiveErrors >= 4) {
      try {
        es.close();
      } catch {
        // ignore
      }
      source = null;
      startPolling();
    }
  };
}

export function connectRealtime(tenantId: string): void {
  if (!tenantId) return;
  if (activeTenantId === tenantId && (source || pollTimer)) return;
  disconnectRealtime();
  activeTenantId = tenantId;
  lastSeq = 0;
  consecutiveErrors = 0;
  startStream();
}

export function disconnectRealtime(): void {
  if (source) {
    try {
      source.close();
    } catch {
      // ignore
    }
    source = null;
  }
  stopPolling();
  activeTenantId = null;
  connected = false;
  lastSeq = 0;
  consecutiveErrors = 0;
}

export function getRealtimeClientState(): {
  tenantId: string | null;
  connected: boolean;
  lastSeq: number;
  transport: 'sse' | 'poll' | 'off';
} {
  return {
    tenantId: activeTenantId,
    connected,
    lastSeq,
    transport: source ? 'sse' : pollTimer ? 'poll' : 'off',
  };
}
