/**
 * Reproducible micro-benchmark for the chat message path.
 * Run with: npm run perf:chat
 *
 * Prints p50/p95 for the hot client-side and real-time operations:
 *  - thread open cost (filter + sort + slice on a large history)
 *  - real-time publish fan-out
 *  - optimistic merge with pending rows
 *  - status patch application on a page
 *  - conversation list sort
 *
 * Numbers are synthetic (in-memory). Compare before/after on the same machine.
 */
import type { Conversation, Message } from '../../src/types.ts';
import {
  applyStatusPatch,
  mergeOptimisticMessages,
  type OptimisticMessage,
} from '../../src/lib/chatState.ts';
import { publishRealtimeEvent, resetRealtimeForTests, subscribeRealtime } from '../../server/realtime.ts';

const HISTORY = 20_000;
const CONVERSATIONS = 40;
const ITERATIONS = 200;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function summarize(name: string, samples: number[]): void {
  const sorted = [...samples].sort((a, b) => a - b);
  console.log(
    `${name}: p50=${percentile(sorted, 50).toFixed(3)}ms p95=${percentile(sorted, 95).toFixed(3)}ms n=${samples.length}`
  );
}

function main(): void {
  const conversations: Conversation[] = Array.from({ length: CONVERSATIONS }, (_, i) => ({
    id: `cv_${i}`,
    tenantId: 't_bench',
    externalChatId: `bench_${i}@s.whatsapp.net`,
    type: i % 4 === 0 ? 'group' : 'private',
    subject: `Bench ${i}`,
    status: 'open',
    tags: [],
    unreadCount: 0,
    aiEnabled: false,
    aiPausedByHuman: false,
    lastMessagePreview: 'preview',
    lastMessageAt: new Date(Date.now() - i * 1000).toISOString(),
  }));

  const messages: Message[] = Array.from({ length: HISTORY }, (_, i) => ({
    id: `m_${i}`,
    tenantId: 't_bench',
    conversationId: `cv_${i % CONVERSATIONS}`,
    externalMessageId: `ext_${i}`,
    senderName: 'Customer',
    senderType: i % 2 === 0 ? 'contact' : 'agent',
    messageType: 'text',
    content: `message ${i}`,
    status: i % 2 === 0 ? 'delivered' : 'read',
    createdAt: new Date(Date.now() - (HISTORY - i) * 1000).toISOString(),
  }));

  // 1. Thread open: filter + sort + slice(limit) equivalent to GET /conversations/:id/messages?limit=60
  const threadSamples: number[] = [];
  for (let it = 0; it < ITERATIONS; it += 1) {
    const targetConv = `cv_${it % CONVERSATIONS}`;
    const t0 = performance.now();
    const all = messages
      .filter((m) => m.tenantId === 't_bench' && m.conversationId === targetConv)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    const start = Math.max(0, all.length - 60);
    void all.slice(start);
    threadSamples.push(performance.now() - t0);
  }
  summarize('thread_open_20000_messages_filter_sort_slice', threadSamples);

  // 2. Real-time publish fan-out to 5 subscribers
  resetRealtimeForTests();
  for (let s = 0; s < 5; s += 1) subscribeRealtime('t_bench', () => undefined);
  const publishSamples: number[] = [];
  for (let it = 0; it < ITERATIONS; it += 1) {
    const t0 = performance.now();
    publishRealtimeEvent({
      tenantId: 't_bench',
      type: 'message.created',
      payload: { message: { id: `m_${it}`, content: 'hello' } },
    });
    publishSamples.push(performance.now() - t0);
  }
  summarize('realtime_publish_5_subscribers', publishSamples);

  // 3. Optimistic merge: thread messages + 3 pending rows
  const pending: OptimisticMessage[] = Array.from({ length: 3 }, (_, i) => ({
    localId: `local_${i}`,
    conversationId: 'cv_1',
    idempotencyKey: `k_${i}`,
    senderName: 'Agent',
    content: 'pending',
    createdAt: new Date().toISOString(),
    status: 'queued' as const,
  }));
  const thread = messages.filter((m) => m.conversationId === 'cv_1').slice(-60);
  const mergeSamples: number[] = [];
  for (let it = 0; it < ITERATIONS; it += 1) {
    const t0 = performance.now();
    mergeOptimisticMessages(thread, pending, 'cv_1');
    mergeSamples.push(performance.now() - t0);
  }
  summarize(`optimistic_merge_thread_${thread.length}_messages`, mergeSamples);

  // 4. Status patch application on a page of 60 messages
  const firstId = thread[0]?.id || '';
  const patchSamples: number[] = [];
  for (let it = 0; it < ITERATIONS; it += 1) {
    const t0 = performance.now();
    applyStatusPatch(thread, { messageId: firstId, status: 'sent' });
    patchSamples.push(performance.now() - t0);
  }
  summarize('status_patch_60_message_page', patchSamples);

  // 5. Conversations list sort (workspace bootstrap / conversation switch cost)
  const convSortSamples: number[] = [];
  for (let it = 0; it < ITERATIONS; it += 1) {
    const t0 = performance.now();
    [...conversations].sort(
      (a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime()
    );
    convSortSamples.push(performance.now() - t0);
  }
  summarize(`conversation_sort_${CONVERSATIONS}`, convSortSamples);
}

main();
