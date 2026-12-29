# Chat Performance & Real-Time Delivery

This document describes the latency fixes applied to the Marka CRM chat path and how
to verify them.

## 1. What was slow (root causes)

| # | Cause | Evidence |
|---|-------|----------|
| 1 | **No real-time channel to the browser.** Incoming WhatsApp messages were persisted server-side but the open chat never learned about them until a manual reload / conversation switch. | No `EventSource`, WebSocket, SSE or message polling anywhere in `src/`. |
| 2 | **Send was synchronous end-to-end with no optimistic UI.** `POST /conversations/:id/messages` awaited `outgoingDispatcher.enqueueAndWait()` (4s budget) which only resolves after Baileys `sock.sendMessage` returns. | `server/createApp.ts`, `server/outgoingDispatcher.ts` (`enqueueAndWait`, `waitMs = 4000`). |
| 3 | **Every mutation rewrote the entire dataset.** `saveStore()` → `structuredClone` → `saveAppStoreToPostgres()` upserted every tenant/contact/conversation/message/queue row (and ran `DELETE ... NOT IN (all ids)`) on every flush. Local JSON mode did a synchronous `JSON.stringify` + `fsync` on the event loop. | `server/store.ts`, `server/postgresStore.ts`, `server/persistence.ts`. |
| 4 | **Thread loading was unbounded** and the message list rendered every historical message; typing re-rendered the whole page. | `GET /conversations/:id/messages`, `src/pages/InboxPage.tsx`. |

## 2. What changed

### Real-time transport (SSE + polling fallback)
- `server/realtime.ts` — in-process, tenant-scoped event hub with a per-tenant ring buffer (500 events) and monotonic `seq`.
- `GET /api/v1/realtime/stream` — Server-Sent Events. Authenticates with the existing HttpOnly `ar_session` cookie. Events are filtered per connection by `conversations:private_read` / `conversations:group_read`. Supports `Last-Event-ID` replay; emits `resync` when the gap exceeds the ring buffer.
- `GET /api/v1/realtime/events?since=` — non-streaming fallback (and test hook).
- `GET /api/v1/conversations/:id/read` — clears unread without re-downloading the thread.
- `src/lib/realtime.ts` — one shared `EventSource` per tab, `seq` de-duplication, automatic fallback to cursor polling if streaming is unavailable or keeps failing.
- Emitters: `outgoingDispatcher` (`message.created`, `message.status` on processing/sent/delivered/read/failed/cancelled, ACKs), live ingest (`message.created`), simulator route, and the read endpoint (`conversation.updated`).

### Optimistic sending
- `POST /conversations/:id/messages` and `POST /conversations/:id/media` now return `201` as soon as the message and queue entry are durably accepted (`enqueueOutgoingMessage`). The provider write happens on the existing per-conversation FIFO pump and its outcome arrives over SSE.
- `workflow` events (`message.outgoing.*`) moved into the dispatcher so they still fire at provider settlement (and are de-duplicated by queue entry id).
- `src/lib/chatState.ts` — pure helpers: `mergeOptimisticMessages`, `upsertMessage`, `applyStatusPatch` (status never regresses; failure is honest).
- `InboxPage` — renders the message immediately as `queued`, clears the composer, keeps the input enabled, reconciles by `idempotencyKey` then `messageId`, shows a Failed banner with Retry for network failures, and a Retry button for server-side failed messages.
- `POST /api/v1/messages/:id/retry` — manual retry reusing the same message row and queue entry (no duplicate). Refuses to resend messages whose delivery outcome is `uncertain`.

### Persistence
- `saveAppStoreToPostgres` now keeps per-table row fingerprints from the last committed snapshot and upserts **only changed rows**, deleting only rows that disappeared (chunked `IN` queries). The first write after boot (or after `loadAppStoreFromPostgres`) performs a full reconciliation and repopulates the cache. The cache is updated only after the transaction commits.
- Local JSON mode uses the same 120 ms coalescing and an async temp-file + rename write, so bursts never block the event loop.

### Frontend rendering
- Thread loading uses `?limit=60` with `?before=<messageId>` cursor pagination and "Load older messages" (scroll-anchored, preserves scroll position).
- Auto-scroll only when the user is near the bottom.
- Contacts lookup is a memoized `Map` (no `contacts.find` per row/render).
- Dashboard refreshes triggered by chat events are coalesced (1.2s) in `App.tsx`.

## 3. How to verify

```bash
npm run lint        # tsc --noEmit
npm run test        # node:test suites via tsx (includes tests/chat-performance.test.ts)
npm run perf:chat   # reproducible micro-benchmark (synthetic in-memory data)
```

Existing suites to re-run: `outgoing-dispatcher`, `whatsapp-stability`, `whatsapp-incident-fix`,
`whatsapp-group-live-reply`, `media-lifecycle`, `security-isolation`, `event-trigger-system`,
`ai-engine-v2`, `workflow-graph-engine-v2`, `production-upgrade`.
`postgres-persistence` requires a reachable PostgreSQL instance (SQL_HOST/SQL_USER/SQL_PASSWORD/SQL_DB_NAME).

## 4. Known limitations / follow-ups

- The real-time hub is in-process. Clients connected to a different instance would not receive
  events; this matches the current single-writer in-memory store architecture. If the deployment
  scales horizontally, replace the hub's fan-out with PostgreSQL `LISTEN/NOTIFY` (same interface).
- SSE connections are subject to the platform request timeout; `EventSource` auto-reconnects and
  the ring buffer replays the gap.
- Further work (not required for the latency fix): in-memory indexes for per-tenant message lookups
  (ingest currently scans `store.messages` to de-duplicate), and virtualized message list rendering
  for very long threads.
