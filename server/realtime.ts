/**
 * In-process, tenant-scoped real-time event hub for the chat experience.
 *
 * Design constraints:
 * - Best-effort only: a failing subscriber must never affect the message path.
 * - Strict tenant isolation: every event carries its tenantId and is only
 *   delivered to subscribers of that tenant.
 * - Bounded memory: a per-tenant ring buffer keeps the most recent events so
 *   reconnecting clients (EventSource Last-Event-ID) can replay what they missed.
 * - No message bodies in logs; events carry only what the UI needs to render.
 */

export type RealtimeEventType =
  | 'message.created'
  | 'message.status'
  | 'message.updated'
  | 'conversation.updated'
  | 'notification.handover'
  | 'notification.created'
  | 'notification.updated'
  | 'resync';

export interface RealtimeEvent {
  seq: number;
  type: RealtimeEventType;
  tenantId: string;
  at: string;
  payload: Record<string, unknown>;
}

type RealtimeSubscriber = (event: RealtimeEvent) => void;

const MAX_BUFFER_PER_TENANT = 500;
const MAX_SUBSCRIBERS_PER_TENANT = 2000;

interface TenantChannel {
  seq: number;
  buffer: RealtimeEvent[];
  subscribers: Set<RealtimeSubscriber>;
}

const channels = new Map<string, TenantChannel>();
const lastClientActivityByTenant = new Map<string, number>();

export function touchRealtimeClientActivity(tenantId: string): void {
  if (!tenantId) return;
  lastClientActivityByTenant.set(tenantId, Date.now());
}

export function hasActiveRealtimeClient(tenantId: string, withinMs = 30_000): boolean {
  if (!tenantId) return false;
  const channel = channels.get(tenantId);
  if (channel && channel.subscribers.size > 0) return true;
  const lastAt = lastClientActivityByTenant.get(tenantId);
  if (!lastAt) return false;
  return Date.now() - lastAt <= withinMs;
}

export function listActiveRealtimeTenants(withinMs = 30_000): string[] {
  const active = new Set<string>();
  const now = Date.now();
  for (const [tid, channel] of channels.entries()) {
    if (channel.subscribers.size > 0) active.add(tid);
  }
  for (const [tid, at] of lastClientActivityByTenant.entries()) {
    if (now - at <= withinMs) active.add(tid);
  }
  return Array.from(active);
}

function getChannel(tenantId: string): TenantChannel {
  let channel = channels.get(tenantId);
  if (!channel) {
    channel = { seq: 0, buffer: [], subscribers: new Set() };
    channels.set(tenantId, channel);
  }
  return channel;
}

export function publishRealtimeEvent(input: {
  tenantId: string;
  type: RealtimeEventType;
  payload: Record<string, unknown>;
}): RealtimeEvent | null {
  if (!input || !input.tenantId) return null;
  try {
    const channel = getChannel(input.tenantId);
    channel.seq += 1;
    const event: RealtimeEvent = {
      seq: channel.seq,
      type: input.type,
      tenantId: input.tenantId,
      at: new Date().toISOString(),
      payload: input.payload || {},
    };
    channel.buffer.push(event);
    if (channel.buffer.length > MAX_BUFFER_PER_TENANT) {
      channel.buffer.splice(0, channel.buffer.length - MAX_BUFFER_PER_TENANT);
    }
    for (const subscriber of Array.from(channel.subscribers)) {
      try {
        subscriber(event);
      } catch {
        // Subscribers are isolated; a broken connection must never break publishers.
      }
    }
    return event;
  } catch {
    return null;
  }
}

export function subscribeRealtime(tenantId: string, subscriber: RealtimeSubscriber): () => void {
  const channel = getChannel(tenantId);
  if (channel.subscribers.size >= MAX_SUBSCRIBERS_PER_TENANT) {
    return () => undefined;
  }
  channel.subscribers.add(subscriber);
  touchRealtimeClientActivity(tenantId);
  return () => {
    channel.subscribers.delete(subscriber);
  };
}

export function getRealtimeCursor(tenantId: string): number {
  return channels.get(tenantId)?.seq || 0;
}

export function getRealtimeEventsSince(
  tenantId: string,
  sinceSeq: number
): { events: RealtimeEvent[]; cursor: number; overflow: boolean } {
  const channel = channels.get(tenantId);
  if (!channel) return { events: [], cursor: 0, overflow: false };
  const oldestHeldSeq = channel.buffer.length > 0 ? channel.buffer[0].seq : channel.seq + 1;
  const overflow = sinceSeq > 0 && sinceSeq + 1 < oldestHeldSeq;
  const events = channel.buffer.filter((event) => event.seq > sinceSeq);
  return { events, cursor: channel.seq, overflow };
}

export function getRealtimeStats(tenantId?: string): {
  tenants: number;
  subscribers: number;
  cursor: number;
  buffered: number;
} {
  if (tenantId) {
    const channel = channels.get(tenantId);
    return {
      tenants: channel ? 1 : 0,
      subscribers: channel?.subscribers.size || 0,
      cursor: channel?.seq || 0,
      buffered: channel?.buffer.length || 0,
    };
  }
  let subscribers = 0;
  let buffered = 0;
  for (const channel of channels.values()) {
    subscribers += channel.subscribers.size;
    buffered += channel.buffer.length;
  }
  return { tenants: channels.size, subscribers, cursor: 0, buffered };
}

export function resetRealtimeForTests(): void {
  channels.clear();
  lastClientActivityByTenant.clear();
}
