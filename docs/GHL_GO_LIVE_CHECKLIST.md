# GoHighLevel Marketplace — Go-Live Checklist

Operational checklist for the **first real Marka CRM ↔ GoHighLevel Marketplace
connection**. It describes the configuration that the code in `server/ghl/` and
`src/pages/GhlGroupInboxPage.tsx` actually requires and accepts.

Nothing here has been verified against a live HighLevel account from this
repository. Items marked **[Dashboard]** need access to
`marketplace.gohighlevel.com` and must be completed by a HighLevel developer
account holder.

---

## 1. Required OAuth scopes

Request **only** these scopes in the Marketplace app (Advanced Settings → Auth):

| Scope | Used for |
|---|---|
| `conversations/message.write` | `POST /conversations/messages/inbound`, `PUT /conversations/messages/{id}/status` |
| `conversations.readonly` | Conversations API access for the native 1:1 integration |
| `contacts.readonly` | `GET /contacts/` search for participant → contact mapping |
| `contacts.write` | `POST /contacts/` when the user explicitly creates a contact |
| `locations.readonly` | `GET /locations/{locationId}` (location name enrichment after OAuth) |

`GHL_SCOPES` (space-separated) must contain all five. The server refuses to
build an authorize URL when a scope is missing and lists the missing names in
`GET /api/v1/ghl/status` → `config.issues`.

---

## 2. Required environment variables

All variables are read by `server/ghl/ghlConfig.ts` (and
`server/ghl/ghlStore.ts` for encryption).

| Variable | Required | Notes |
|---|---|---|
| `GHL_CLIENT_ID` | Yes | Marketplace → Manage → Secrets → Client Keys. |
| `GHL_CLIENT_SECRET` | Yes | Shown once when the client key is generated. Store in Secret Manager; never commit. |
| `GHL_REDIRECT_URI` | Yes | Must exactly equal the Marketplace Redirect URL, e.g. `https://YOUR_DOMAIN/api/v1/ghl/oauth/callback`. Must be HTTPS when `NODE_ENV=production`. |
| `GHL_SCOPES` | Recommended | Defaults to the five scopes above when empty. Malformed entries (commas) are normalised. |
| `GHL_STATE_SECRET` | Recommended | HMAC key for the signed OAuth `state`. Falls back to `AUTH_SESSION_SECRET`. 32+ characters. |
| `GHL_TOKEN_ENCRYPTION_KEY` | Recommended | AES-256-GCM key for the stored access/refresh tokens. Falls back to `WA_AUTH_ENCRYPTION_KEY`. |
| `GHL_WEBHOOK_PUBLIC_KEY` | Yes | Ed25519 public key PEM from the Marketplace docs. Multiple PEM blocks (newline-separated, or `\n` escaped) are supported for key rotation. |
| `GHL_CONVERSATION_PROVIDER_ID` | Only for 1:1 sync | Custom Conversation Provider ID. Omit to run the Group Inbox only. |
| `GHL_ALLOW_UNVERIFIED_WEBHOOKS` | Never in production | Local development only; ignored when `NODE_ENV=production`. |

Optional overrides (normally left unset; defaults are the verified HighLevel
production endpoints): `GHL_API_BASE`, `GHL_AUTH_URL`, `GHL_API_VERSION`.

### Generating secure secrets

```bash
# GHL_STATE_SECRET (HMAC) — 32 random bytes, hex
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# GHL_TOKEN_ENCRYPTION_KEY (AES-256) — 32 random bytes, hex (64 chars)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Use **separate** values for the two variables. Do not rotate
`GHL_TOKEN_ENCRYPTION_KEY` (or its fallback `WA_AUTH_ENCRYPTION_KEY`) after the
first install without re-connecting every location: existing token envelopes
would no longer decrypt and the locations would be marked `needs_reauth`.

### Checking the configuration

- `GET /api/v1/ghl/status` (authenticated) returns `config.issues` — a list of
  missing/invalid values with no secrets — plus `config.oauthConfigured`,
  `config.webhookReady`, `config.tokenEncryptionReady`.
- On boot, when any `GHL_*` variable is present, the server prints each issue
  as `[GHL Config] ...`.

---

## 3. Exact Marketplace configuration steps **[Dashboard]**

1. Sign in at <https://marketplace.gohighlevel.com> → **My Apps** → **Create
   App**. Start as a **Private** app for testing.
2. App Type/Target: **Sub-account**; Who can install: **Agency & Sub-account**.
3. **Advanced Settings → Auth**
   - Select the five scopes from §1.
   - **Redirect URL**: `https://YOUR_DOMAIN/api/v1/ghl/oauth/callback` → click
     **Add**. It must match `GHL_REDIRECT_URI` byte-for-byte.
4. **Advanced Settings → Webhooks**
   - **Webhook URL**: `https://YOUR_DOMAIN/api/v1/ghl/webhooks/app`
   - Subscribe to the app lifecycle events **AppInstall** and **AppUninstall**
     (payload `type` values `INSTALL` / `UNINSTALL`).
5. **Conversation Provider** (optional — 1:1 native sync only)
   - Create a Custom provider; set its **Delivery URL** to
     `https://YOUR_DOMAIN/api/v1/ghl/webhooks/conversation-provider`.
   - Choose only the channels supported by the provider delivery payload
     (SMS-style text). Do not enable Email.
   - Copy the provider ID into `GHL_CONVERSATION_PROVIDER_ID`.
   - Groups are **not** supported by HighLevel Conversation Providers (see §8).
6. **Modules → Custom Pages**
   - Placement: left navigation menu (or app details page).
   - **Page URL**: `https://YOUR_DOMAIN/ghl?location_id={{location.id}}`
7. **Manage → Secrets**: generate Client Keys; copy Client ID and Client Secret
   into `GHL_CLIENT_ID` / `GHL_CLIENT_SECRET`. Copy the **Shared Secret Key**
   only if signed user context is added later (not used by the current code).
8. **Manage → Versions**: publish a version; install the app on a test
   sub-account (see §6).

---

## 4. Required webhook configuration

Both webhook routes read the **raw body** (they are excluded from the JSON body
parser in `server/createApp.ts`), verify `X-GHL-Signature` / legacy
`X-WH-Signature`, and only then parse JSON.

| Route | Purpose | Signature | Success response |
|---|---|---|---|
| `POST /api/v1/ghl/webhooks/app` | `INSTALL` / `UNINSTALL` lifecycle | `X-GHL-Signature` (Ed25519) | `200` JSON `{ handled, type, ... }` |
| `POST /api/v1/ghl/webhooks/conversation-provider` | Outbound 1:1 message from HighLevel | `X-GHL-Signature` (Ed25519) | `202` `{ ok, queued, messageId }` |

Public key: HighLevel rotated its Ed25519 signing key on **December 21,
2026, 07:30 UTC**. The key now in use, as published in the official webhook
guide, is:

```
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAzhX2Zu2n99HuGVhwjXS13e9gkypdaI/p6YN8XLpFLOY=
-----END PUBLIC KEY-----
```

The previous key (valid before that date; keep it pinned alongside the new key
if you need to accept deliveries from the transition window):

```
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAi2HR1srL4o18O8BRa7gVJY7G7bupbN3H9AwJrHCDiOg=
-----END PUBLIC KEY-----
```

Put the PEM block(s) into `GHL_WEBHOOK_PUBLIC_KEY` (separated by a newline, or
with `\n`). `verifyGhlWebhookSignature` tries every pinned key.

Failure behaviour: missing/invalid public key → `503`; missing/invalid
signature → `401`; non-JSON body → `400`. A request that passes validation but
cannot be mapped (unlinked location, unmapped contact, group conversation,
attachments, Email payload) returns `422` and does **not** poison the dedupe
cache, so a HighLevel retry after the mapping is fixed will be processed.

---

## 5. Production deployment prerequisites

- [ ] `NODE_ENV=production` and the existing fail-closed secrets
      (`AUTH_SESSION_SECRET`, `WA_AUTH_ENCRYPTION_KEY`) are configured — see
      `docs/DATA_PERSISTENCE_AND_RECOVERY.md`.
- [ ] PostgreSQL/Cloud SQL is the storage backend (`app_meta` key
      `ghl_integration_v1` holds all GHL integration state).
- [ ] Production build (`npm run build` → `dist/`) is served by `dist/server.js`.
- [ ] Public HTTPS domain with a valid certificate; TLS terminated at the
      proxy/load balancer with `X-Forwarded-Proto: https` forwarded.
      `setSessionCookie` uses `SameSite=None; Secure` only when the request is
      detected as HTTPS. **If the proxy does not forward `X-Forwarded-Proto`,
      the session cookie becomes `SameSite=Lax` and will not be sent in the
      HighLevel iframe — sign-in inside the Custom Page will fail.**
- [ ] No CDN/proxy strips the `Set-Cookie` header or adds
      `X-Frame-Options: DENY`. The app sets
      `Content-Security-Policy: frame-ancestors 'self' https://app.gohighlevel.com https://*.gohighlevel.com https://*.leadconnectorhq.com https://*.msgsndr.com https://*.highlevel.com`
      and never sends `X-Frame-Options`. The same CSP is applied to all
      responses by `server/createApp.ts`; `frame-ancestors` does not restrict
      scripts, styles or connections on the page.
- [ ] If a platform-level CSP exists at the proxy, add the same
      `frame-ancestors` hosts and allow the app's own origin for scripts,
      styles, `connect-src` (SSE `/api/v1/realtime/stream`, `/api/v1/*`), and
      `media-src`/`img-src` for `/api/v1/media/...` blobs.
- [ ] SSE streaming reaches the browser without buffering: the stream sends
      `X-Accel-Buffering: no`; the proxy must not buffer
      `text/event-stream` (nginx: `proxy_buffering off`). The client falls back
      to polling if the stream fails 4 times.
- [ ] No CORS headers are configured or needed: the Custom Page is served from
      the Marka CRM origin and calls same-origin `/api/v1/*` with the HttpOnly
      `ar_session` cookie. Do not open CORS to the HighLevel origin.
- [ ] Every route calls the HighLevel API over HTTPS (`services.leadconnectorhq.com`,
      `marketplace.gohighlevel.com`) with `Version: 2021-07-28`.
- [ ] Egress firewall allows those two hosts; the webhook endpoints allow
      inbound POSTs from HighLevel.
- [ ] Set the redirect/webhook URLs in the Marketplace dashboard using the
      production domain (no localhost / tunnel URLs).

---

## 6. First-install procedure

There are two supported paths. Both end with the location linked to exactly
one Marka CRM tenant.

**A. Recommended — connect from inside Marka CRM (signed `state`)**

1. Sign in to Marka CRM as an Owner/Admin (`settings:manage`).
2. Open the embedded Group Inbox (HighLevel Custom Page at
   `/ghl?location_id={{location.id}}`) or the settings UI and click
   **Connect GoHighLevel**. `GET /api/v1/ghl/oauth/authorize-url` returns a
   HighLevel authorize URL containing an HMAC-signed, 15-minute `state`.
3. Complete HighLevel's consent screen. HighLevel redirects to
   `/api/v1/ghl/oauth/callback?code=...&state=...`.
4. The server verifies `state`, exchanges the code (`user_type=Location`,
   `redirect_uri=GHL_REDIRECT_URI`), stores both tokens encrypted, links the
   location to the state's tenant, and redirects to `/ghl?location_id=...`.
5. If the location is already linked to another tenant the callback returns
   `409` and nothing is overwritten.

**B. Direct install from the Marketplace (no `state`)**

1. Install the app from the HighLevel Marketplace on a sub-account.
2. HighLevel sends `AppInstall` (`INSTALL`) to `/api/v1/ghl/webhooks/app` and
   redirects the browser to the Redirect URL with `?code=...` but **no
   `state`**.
3. The callback accepts that only when the browser already holds a Marka CRM
   session with `settings:manage`. It exchanges the code and links the location
   to that session's tenant. With no session it returns `401` and stores
   nothing.
4. If an unowned location connection exists (for example after a partial
   install), open `/ghl?location_id=...` as a settings manager:
   `/api/v1/ghl/status` returns a `pendingLocation` banner with a **Link this
   location** button (`POST /api/v1/ghl/locations/:id/link`). An unowned pending
   location is only visible to settings managers, never to other tenants.

After linking:

- The Group Inbox loads the tenant's WhatsApp groups.
- Optionally map participants to contacts (Participants tab) to enable 1:1
  native sync.

---

## 7. Verification procedure

### 7.1 Automated (local, no HighLevel account)

```bash
npx tsx --test tests/ghl-integration.test.ts
npx tsc --noEmit
npm run build
```

Expected: 18 tests pass (OAuth state/authorize/exchange/refresh/coalescing,
tenant linking and conflict protection, lifecycle webhooks + location-level
UNINSTALL, Ed25519 signature incl. key rotation, provider payload parsing,
group refusal, signed outbound enqueue + dedupe + retry safety, direct-install
callback, location scoping). These use mocked HighLevel HTTP and a fake
Ed25519 key pair — they do **not** prove anything about the live HighLevel
service.

### 7.2 OAuth (manual, live HighLevel test location)

1. Configure all variables from §2 and deploy.
2. `GET /api/v1/ghl/status` → `config.oauthConfigured: true`,
   `config.webhookReady: true`, `config.issues: []`.
3. Click **Connect GoHighLevel**; confirm the consent screen lists the five
   scopes.
4. After redirect, `GET /api/v1/ghl/status` shows the location with
   `status: "connected"` and `activeLocation.locationId` set. The response must
   not contain `access_token`, `refresh_token`, or the client secret.
5. `POST /api/v1/ghl/locations/:id/refresh` → `{ ok: true }`; the stored
   refresh token has rotated (verify by refreshing twice in a row).
6. In HighLevel, uninstall the app on the test location → the app webhook
   receives `UNINSTALL`; `/api/v1/ghl/status` shows the location `unlinked`
   and token envelopes are gone. Re-install to confirm `INSTALL` is handled.

### 7.3 Group Inbox (manual)

1. Inside HighLevel, open the app's Custom Page from the sub-account left
   navigation. The iframe must load `/ghl?location_id=<real id>` (check the
   network tab for the exact `location_id`).
2. Sign in to Marka CRM inside the iframe. Confirm the `ar_session` cookie is
   sent (HTTPS + `SameSite=None; Secure`).
3. The header shows WhatsApp Connected and the GHL location name.
4. A WhatsApp group appears in the list; opening it loads the last 60 messages
   and clears unread via `GET /api/v1/conversations/:id/read`.
5. Send a text and an attachment. Both go through
   `POST /api/v1/conversations/:id/messages` / `/media` → existing
   `outgoingDispatcher`; real-time updates arrive over
   `GET /api/v1/realtime/stream`.
6. Toggle AI / human handover in the Group & AI tab
   (`PATCH /api/v1/conversations/:id`).
7. As a second Marka CRM tenant, verify its `/ghl/groups?locationId=<first id>`
   returns `403` and its group list never contains the first tenant's groups.
8. With `GHL_CONVERSATION_PROVIDER_ID` set and a participant mapped, send a
   message in HighLevel to the mapped contact; the delivery URL must return
   `202` and the Marka CRM conversation must show the message sent by
   "GoHighLevel".

---

## 8. Known HighLevel limitations

- **Native group conversations are not supported.** Conversation Providers are
  contact-scoped and the Conversations APIs accept only `contactId` /
  `conversationId`. WhatsApp groups are served only by the embedded Custom
  Page. `POST /api/v1/ghl/sync/message` returns `409` for group conversations
  and the provider webhook refuses any contact mapped to a group.
- **Outbound provider deliveries are text-only.** `attachments` and Email
  payloads return `422`; only SMS-style `message` text is forwarded.
- **1:1 native sync is manual.** There is no automatic push of every WhatsApp
  message into HighLevel; `POST /api/v1/ghl/sync/message` syncs one message per
  call and requires an explicit participant → contact mapping.
- **WhatsApp LID identifiers are never converted to phone numbers.** Creating a
  HighLevel contact for a LID participant requires a manually typed phone.
- **Location-scoped tokens only.** The app requests `user_type=Location`; an
  agency-level install does not provide sub-account tokens. Install on the
  sub-account that will use the Group Inbox.
- **Direct Marketplace installs carry no tenant identity.** They require an
  existing Marka CRM session (or a manual link by a settings manager) before the
  location is usable.
- **Signature key rotation.** HighLevel rotated its signing key on December 21,
  2026, 07:30 UTC. Use the current key from the Marketplace docs (the previous
  key can remain pinned during a transition; both are tried).
- **Webhook URL health checks / circuit breaker.** HighLevel can pause webhook
  delivery after consecutive failures; monitor the Marketplace Webhook Logs.
- **White-label / custom HighLevel domains.** The CSP `frame-ancestors`
  allowlist covers `*.gohighlevel.com`, `*.leadconnectorhq.com`,
  `*.msgsndr.com` and `*.highlevel.com`. If the installing agency serves the
  app from a different custom domain, add that host to the header in
  `server/createApp.ts` before go-live.

---

## 9. Remaining tasks that require GHL Marketplace dashboard access

These cannot be completed from this repository:

1. Create/configure the Marketplace app, scopes, Redirect URL, Webhook URL,
   app lifecycle subscriptions, Custom Page URL and (optional) Conversation
   Provider — all steps in §3.
2. Generate Client Keys and copy Client ID/Secret into the production secret
   store.
3. Publish a version and install it on a HighLevel test sub-account.
4. Verify the live OAuth consent screen, token exchange, refresh rotation and
   uninstall webhook (§7.2).
5. Verify the Custom Page renders in the HighLevel iframe and that the session
   cookie works cross-site (§7.3).
6. Send a real Conversation Provider outbound message from HighLevel and check
   the Webhook Logs (§7.3 step 8).
7. Confirm HighLevel's current webhook public key(s) in the Marketplace docs
   and update `GHL_WEBHOOK_PUBLIC_KEY` on key rotation.
8. Move the app from Private to Public (app review) when ready for customers.

---

## 10. Local verification results (this review pass)

These are local, mocked checks — **no live HighLevel account was contacted**:

| Check | Result |
|---|---|
| `tsc --noEmit` | passed (exit 0) |
| `tsx --test tests/ghl-integration.test.ts` | 18/18 passed |
| `tsx --test tests/chat-performance.test.ts tests/security-isolation.test.ts` | 30/30 passed |
| `vite build` + `esbuild server.ts` | passed (exit 0) |
