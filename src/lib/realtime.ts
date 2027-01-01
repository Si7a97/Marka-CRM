/**
 * Shared real-time client for the chat experience.
 *
 * - Exactly one EventSource connection per browser tab (module singleton), so
 *   React StrictMode double-mounts and page switches never create duplicate
 *   subscriptions.
 * - Immediately performs a catch-up poll on connect and tab focus/visibility,
 *   and falls back fast to short-interval polling when EventSource cannot
 *   authenticate via cookies (e.g. iframe Bearer-only sessions) or is buffered.
 */

import { getAuthToken } from './api.ts';

export interface RealtimeEnvelope {
  seq: number;
  type:
    | 'message.created'
    | 'message.status'
    | 'message.updated'
    | 'conversation.updated'
    | 'notification.handover'
    | 'notification.created'
    | 'notification.updated'
    | 'resync';
  tenantId: string;
  at: string;
  payload: Record<string, unknown>;
}

type RealtimeHandler = (event: RealtimeEnvelope) => void;

const handlers = new Set<RealtimeHandler>();
const NAMED_EVENTS = [
  'message.created',
  'message.status',
  'message.updated',
  'conversation.updated',
  'notification.handover',
  'notification.created',
  'notification.updated',
  'resync',
  'ready',
] as const;

let source: EventSource | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let readyWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
let sseRetryTimer: ReturnType<typeof setTimeout> | null = null;
let lastSeq = 0;
let connected = false;
let activeTenantId: string | null = null;
let consecutiveErrors = 0;
let pollingInFlight = false;
let lifecycleListenersBound = false;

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

function clearReadyWatchdog(): void {
  if (readyWatchdogTimer) {
    clearTimeout(readyWatchdogTimer);
    readyWatchdogTimer = null;
  }
}

function clearSseRetry(): void {
  if (sseRetryTimer) {
    clearTimeout(sseRetryTimer);
    sseRetryTimer = null;
  }
}

function stopPolling(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function closeSource(): void {
  clearReadyWatchdog();
  if (source) {
    try {
      source.close();
    } catch {
      // ignore
    }
    source = null;
  }
}

async function pollOnce(): Promise<void> {
  if (pollingInFlight || !activeTenantId) return;
  pollingInFlight = true;
  try {
    const token = getAuthToken();
    const headers: Record<string, string> = { 'X-Requested-With': 'Marka-SPA' };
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

function scheduleSseUpgradeRetry(): void {
  clearSseRetry();
  if (!activeTenantId || typeof EventSource === 'undefined') return;
  sseRetryTimer = setTimeout(() => {
    sseRetryTimer = null;
    if (!activeTenantId || source) return;
    startStream();
  }, 45_000);
}

function startPolling(): void {
  if (pollTimer) return;
  void pollOnce();
  pollTimer = setInterval(() => {
    void pollOnce();
  }, 1500);
  scheduleSseUpgradeRetry();
}

function bindLifecycleListeners(): void {
  if (lifecycleListenersBound || typeof window === 'undefined') return;
  lifecycleListenersBound = true;
  const triggerCatchup = () => {
    if (!activeTenantId) return;
    void pollOnce();
    if (!source && !pollTimer) {
      startStream();
    }
  };
  window.addEventListener('focus', triggerCatchup);
  window.addEventListener('online', triggerCatchup);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) triggerCatchup();
    });
  }
}

function startStream(): void {
  if (typeof EventSource === 'undefined') {
    startPolling();
    return;
  }
  closeSource();
  const streamUrl = lastSeq > 0 ? `/api/v1/realtime/stream?since=${lastSeq}` : '/api/v1/realtime/stream';
  const es = new EventSource(streamUrl, { withCredentials: true });
  source = es;

  // If proxy buffering or iframe cookie restriction prevents `ready` within 2.5s,
  // immediately switch to fast Bearer-authenticated polling instead of stalling.
  clearReadyWatchdog();
  readyWatchdogTimer = setTimeout(() => {
    if (source !== es) return;
    if (!connected) {
      closeSource();
      startPolling();
    }
  }, 2500);

  for (const type of NAMED_EVENTS) {
    es.addEventListener(type, (event) => {
      let data: unknown = null;
      try {
        data = JSON.parse((event as MessageEvent).data);
      } catch {
        return;
      }
      if (type === 'ready') {
        clearReadyWatchdog();
        clearSseRetry();
        connected = true;
        consecutiveErrors = 0;
        stopPolling();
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
    clearReadyWatchdog();
    clearSseRetry();
    connected = true;
    consecutiveErrors = 0;
    stopPolling();
  };

  es.onerror = () => {
    connected = false;
    consecutiveErrors += 1;
    // If Bearer token auth is in use (common in iframes where 3P cookies are blocked),
    // EventSource cannot send Authorization headers — fall back immediately on error 1-2.
    const maxErrorsBeforeFallback = getAuthToken() ? 2 : 3;
    if (consecutiveErrors >= maxErrorsBeforeFallback) {
      closeSource();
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
  bindLifecycleListeners();
  void pollOnce();
  startStream();
}

export function disconnectRealtime(): void {
  closeSource();
  clearSseRetry();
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
