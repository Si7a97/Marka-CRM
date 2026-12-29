# GoHighLevel Marketplace Integration — WhatsApp Group Inbox

This document describes the Marka CRM ↔ GoHighLevel (HighLevel) Marketplace integration
implemented in `server/ghl/` and `src/pages/GhlGroupInboxPage.tsx`.

## 1. Verified HighLevel API capabilities

Everything below was checked against the official HighLevel Marketplace/API docs
(`marketplace.gohighlevel.com/docs`). No endpoints, scopes or group-conversation
features are invented.

| Capability | Verified fact | Used by |
|---|---|---|
| OAuth authorize URL | `https://marketplace.gohighlevel.com/oauth/chooselocation` with `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state` | `ghlOAuth.buildAuthorizeUrl` |
| Token endpoint | `POST https://services.leadconnectorhq.com/oauth/token` (form-urlencoded) with `client_id`, `client_secret`, `grant_type` (`authorization_code` / `refresh_token`), `code` / `refresh_token`, `user_type=Location`, `redirect_uri`. Returns `access_token`, `refresh_token`, `expires_in`, `scope`, `userType`, `locationId`, `companyId`, `userId`. Refresh tokens rotate on use. | `ghlClient`, `ghlOAuth` |
| Scopes | `conversations/message.write`, `conversations.readonly`, `contacts.readonly`, `contacts.write`, `locations.readonly` | `ghlConfig.GHL_SCOPES` |
| Add inbound message | `POST /conversations/messages/inbound` — scope `conversations/message.write`; body `type` (`Custom` for custom providers), `conversationProviderId` (required for `Custom`), `contactId` **or** `conversationId`, `message`, `direction`, `date`, `altId`, `attachments` | `ghlSync.syncMessageToGhlNative` (1:1 only) |
| Update message status | `PUT /conversations/messages/{messageId}/status` — scope `conversations/message.write`; body `{ status }` | `ghlClient.updateMessageStatus` |
| Send outbound message | `POST /conversations/messages` — requires `contactId`; `conversationProviderId` required for `Custom` | Outbound goes the other way: HighLevel calls our Conversation Provider delivery URL, and we enqueue through the existing Marka CRM `outgoingDispatcher` |
| Contacts | `GET /contacts/?locationId=&query=`, `GET /contacts/{id}`, `POST /contacts/` (`locationId` required with `2021-07-28` tokens) | Participant → contact mapping |

### Native group conversations are NOT supported by HighLevel

HighLevel Conversation Providers are **contact-scoped** ("one conversationId per
contact"). The Conversations message APIs accept only `contactId` / `conversationId`;
there is no group id, participant list, or group-sender field. Therefore:

- Native Conversation Provider sync is limited to **1:1 WhatsApp conversations** that
  have an explicit participant → GHL contact mapping.
- WhatsApp **groups** are served by the **embedded Marketplace Custom Page**
  (`/ghl?location_id={{location.id}}`), which uses Marka CRM's own WhatsApp/Baileys,
  persistence, realtime, AI and permission systems.
- Group JIDs (`...@g.us`) are refused as contact targets, and WhatsApp LID identifiers
  (`...@lid`) are never converted into phone numbers.

## 2. Files

| File | Responsibility |
|---|---|
| `server/ghl/ghlConfig.ts` | Env config, minimum scopes, health summary (never returns secrets) |
| `server/ghl/ghlClient.ts` | Minimal typed client for the verified endpoints |
| `server/ghl/ghlOAuth.ts` | HMAC-signed state (15 min TTL), code exchange, rotating refresh with per-location single-flight coalescing |
| `server/ghl/ghlStore.ts` | Durable state in `app_meta` (`ghl_integration_v1`); AES-256-GCM token envelopes via `credentialCrypto` |
| `server/ghl/ghlRoutes.ts` | OAuth + location linking + Group Inbox API + participant mapping + sync + webhooks |
| `server/ghl/ghlWebhooks.ts` | Ed25519/RSA signature verification (multi-key rotation), app lifecycle (`INSTALL`/`UNINSTALL`), provider outbound payload parsing |
| `server/ghl/ghlSync.ts` | 1:1 native conversation sync + explicit refusal of groups |
| `src/lib/ghlApi.ts` | Typed browser client (same-origin Marka CRM session only) |
| `src/pages/GhlGroupInboxPage.tsx` | Embedded Group Inbox UI (groups, thread, participants/mapping, AI & handover) |
| `tests/ghl-integration.test.ts` | 18 tests: OAuth/state/tokens, direct install, linking, webhooks, sync, tenant isolation |

## 3. Environment variables

See `.env.example` (`GHL_CLIENT_ID`, `GHL_CLIENT_SECRET`, `GHL_REDIRECT_URI`,
`GHL_SCOPES`, `GHL_STATE_SECRET`, `GHL_TOKEN_ENCRYPTION_KEY`,
`GHL_CONVERSATION_PROVIDER_ID`, `GHL_WEBHOOK_PUBLIC_KEY`). Missing or invalid
values are reported without secrets in `GET /api/v1/ghl/status` →
`config.issues`, logged at boot as `[GHL Config] ...`, and returned as explicit
errors by the OAuth/webhook routes. Full details are in
`docs/GHL_GO_LIVE_CHECKLIST.md` §2.

## 4. Marketplace app configuration

- **Redirect URL**: `https://YOUR_DOMAIN/api/v1/ghl/oauth/callback`
- **Custom Page URL**: `https://YOUR_DOMAIN/ghl?location_id={{location.id}}`
- **App webhook URL** (`INSTALL` / `UNINSTALL`): `https://YOUR_DOMAIN/api/v1/ghl/webhooks/app`
- **Conversation Provider delivery URL** (1:1 only): `https://YOUR_DOMAIN/api/v1/ghl/webhooks/conversation-provider`
- **Webhook public key**: paste the PEM(s) into `GHL_WEBHOOK_PUBLIC_KEY`
  (Ed25519 for `X-GHL-Signature`; multiple newline-separated PEM blocks are
  tried during key rotation; RSA-SHA256 accepted for legacy `X-WH-Signature`).
- **App lifecycle webhooks** use `type: "INSTALL"` / `"UNINSTALL"`; a
  location-level `UNINSTALL` carries only `locationId`.
- **Conversation Provider** (optional, 1:1 only): create a Custom provider and set
  `GHL_CONVERSATION_PROVIDER_ID`.

See `docs/GHL_GO_LIVE_CHECKLIST.md` for the operational go-live checklist.

## 5. API routes

| Method | Route | Permission |
|---|---|---|
| GET | `/api/v1/ghl/status` | authenticated |
| GET | `/api/v1/ghl/oauth/authorize-url` | `settings:manage` |
| GET | `/api/v1/ghl/oauth/callback` | signed OAuth state, or an active Marka CRM `settings:manage` session for direct Marketplace installs (no `state`) |
| POST | `/api/v1/ghl/locations/:locationId/link` | `settings:manage` |
| POST | `/api/v1/ghl/locations/:locationId/unlink` | `settings:manage` |
| POST | `/api/v1/ghl/locations/:locationId/refresh` | `settings:manage` |
| GET | `/api/v1/ghl/contacts/search` | `settings:manage` |
| GET | `/api/v1/ghl/groups` | `conversations:group_read` |
| GET | `/api/v1/ghl/groups/:conversationId` | `conversations:group_read` |
| POST | `/api/v1/ghl/participants/map` | `settings:manage` |
| DELETE | `/api/v1/ghl/participants/map/:id` | `settings:manage` |
| POST | `/api/v1/ghl/sync/message` | `settings:manage` |
| POST | `/api/v1/ghl/webhooks/app` | signature verified |
| POST | `/api/v1/ghl/webhooks/conversation-provider` | signature verified |

The embedded Group Inbox reads/sends through the existing Marka CRM routes
(`GET /conversations/:id/messages`, `POST /conversations/:id/messages`,
`POST /conversations/:id/media`, `GET /conversations/:id/read`,
`PATCH /conversations/:id`) and receives updates over the existing realtime SSE stream.

## 6. Security properties

- OAuth state is HMAC-SHA256 signed, tenant/user-bound and expires after 15 minutes.
  A direct Marketplace install (no `state`) is accepted only with an active
  `settings:manage` session and links to that session's tenant.
- Tokens are stored only as AES-256-GCM envelopes and never returned by any API.
- A GHL location links to exactly one Marka CRM tenant; cross-tenant linking is
  rejected (409) before stored tokens are overwritten.
- The embedded page identifies the location from `location_id`; an unlinked or
  another tenant's location is never silently substituted. Group APIs reject an
  unlinked `locationId` with 403.
- App uninstall revokes stored tokens and unlinks the location.
- Webhook handlers verify signatures over the exact raw body, try every pinned
  key, and only mark a delivery processed after successful handling/enqueue so
  retries after a validation failure are not swallowed.
- The app never sends `X-Frame-Options` and sets a CSP `frame-ancestors`
  allowlist for HighLevel embedding; cookies are `SameSite=None; Secure` on
  HTTPS and all browser APIs are same-origin (no CORS).
- Group conversations are never mapped to GHL contacts or synced as native conversations.

## 7. Tests

```bash
npx tsx --test tests/ghl-integration.test.ts tests/ghl-workflows.test.ts
```

## 8. Workflows & AI Integration for WhatsApp Groups

WhatsApp groups remain in the dedicated embedded Group Inbox (`/ghl?location_id={{location.id}}` plus optional `GHL_APP_SSO_KEY` SSO decryption at `POST /api/v1/ghl/sso/decrypt`) and are never converted into fake GHL contacts or native Conversation rows.

### Native Marketplace Custom Triggers (`POST /api/v1/ghl/workflows/triggers/subscribe`)
Requires Marketplace **Modules → Workflows → Triggers** and the `workflows.readonly` scope:
- `autorebh_group_message_received` (Incoming Group Message)
- `autorebh_group_joined` (New Group Joined / Added)
- `autorebh_group_message_keyword` (Group Message Contains Keyword)
- `autorebh_specific_group_message` (Specific Group Received Message)
- `autorebh_group_ai_reply_completed` (AI Group Reply Completed)
- `autorebh_group_message_condition` (Group Message Contains Matching Condition)

Supported server-side filters: `groupId`, `groupName`, `senderName`, `senderJid`, `messageText`, `messageType`, `keyword`, `aiStatus`.

### Native Marketplace Custom Actions (`POST /api/v1/ghl/workflows/actions/execute`)
Supports both Ed25519-signed Marketplace Custom Actions and standard GHL **Webhook** actions authorized via per-location `X-Marka-Action-Token` (legacy `X-AutoRebh-Action-Token` also accepted):
- `autorebh_send_group_message`
- `autorebh_reply_to_group`
- `autorebh_send_to_selected_groups` (max 25 groups per step)
- `autorebh_set_group_ai_enabled`
- `autorebh_change_group_ai_mode`
- `autorebh_assign_group_ai_agent`

### GHL AI Integration (Honest Architecture)
- **Unsupported by GHL:** GHL Conversation AI does not accept external multi-participant WhatsApp group channels.
- **Supported Bridge:** Marka CRM Group Trigger (or signed Outbound Webhook → GHL **Inbound Webhook**) → GHL **"GPT Powered by OpenAI"** action (receives `groupName`, `senderName`, `messageText`, `groupContext`) → **Reply to a Specific Group** (`POST /api/v1/ghl/ai/reply`).


