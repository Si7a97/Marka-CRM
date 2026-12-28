# AutoRebh CRM — Cloud SQL PostgreSQL Persistence, Backup & Recovery Runbook

## Architecture Summary
AutoRebh CRM now stores **all persistent production data** in **Google Cloud SQL for PostgreSQL** (instance `ai-studio-33a1fb43`, project `glassy-wares-4lhpf`, region `europe-west2`) via Drizzle ORM (`src/db/schema.ts`, `src/db/index.ts`, `server/postgresStore.ts`).

- **Container-Replacement Safe**: Creating a new Cloud Run revision, restarting the container, or scaling horizontally never resets or loses customer data, users, passwords, sessions, media blobs, or encrypted WhatsApp sessions.
- **No Silent JSON Fallback in Production**: When `NODE_ENV=production` or `STORAGE_BACKEND=postgres`, missing/unreachable Cloud SQL causes startup to **fail closed** with a clear diagnostic. API requests return `503` (except `/api/v1/health`) until PostgreSQL hydration completes.
- **Encrypted WhatsApp Auth Storage**: Baileys credentials and Signal keys are stored as **AES-256-GCM encrypted envelopes** (`autorebh-wa-auth-aes256gcm-v1`) in `whatsapp_auth_credentials` via `server/postgresWhatsAppAuth.ts`, with atomic per-key backup rows (`is_backup = true`). `WA_AUTH_ENCRYPTION_KEY` is never rotated automatically.
- **Durable Media Blobs**: Uploaded media and avatars are persisted to `media_blobs` in PostgreSQL alongside local cache, ensuring availability after container replacements.
- **Versioned Migrations & Original Source Preservation**: `server/migrateJsonToPostgres.ts` migrated all existing records inside a single transaction preserving every original ID, timestamp, password hash/salt, role, and relationship. Original `server/data/store.json` and all disk backups were preserved untouched.

## Database Tables (34 Total)
- **Hierarchy & Auth**: `tenants`, `owner_profile`, `auth_bootstrap`, `sub_owners`, `account_admins`, `auth_users` (with nullable unique `firebase_uid`), `auth_sessions`, `team_users`
- **WhatsApp**: `whatsapp_sessions` (unique per `tenant_id`), `whatsapp_auth_credentials` (PK: `tenant_id, key_name, is_backup`), `lid_mappings`, `contact_avatar_cache`
- **CRM & Messaging**: `tags`, `custom_fields`, `contacts`, `conversations`, `messages`, `outgoing_queue` (unique per `tenant_id, idempotency_key`), `conversation_notes`, `snippets`, `media_assets`, `media_blobs`
- **Sales & Automation**: `pipelines`, `opportunities`, `tasks`, `workflows`, `workflow_executions`
- **AI & Knowledge**: `ai_providers`, `ai_agents`, `knowledge_docs`
- **Governance & Recovery**: `audit_logs`, `schema_migrations`, `backup_records` (checksummed JSON snapshots), `app_meta`

- **Encrypted Social Media State (`app_meta`)**: Connected Facebook, Instagram, and TikTok accounts, AES-256-GCM token envelopes, contact communication identities, message source metadata, webhook event history (max 300), webhook deduplication keys (7-day TTL), and sync logs (max 300) are stored under `app_meta` key `social_integration_v1` via `server/social/socialStore.ts`. No destructive SQL schema change is required.
- **Boot & Shutdown Ordering**: `server.ts` hydrates `AUTH_SESSION_SECRET` / `WA_AUTH_ENCRYPTION_KEY` and core store state via `initStoreAsync()` first, then explicitly awaits `hydrateSocialStore()` alongside `hydrateAIWorkers()`, and flushes pending writes via `flushSocialStore()`, `flushAIWorkers()`, and `flushStore()` on `SIGTERM`/`SIGINT`.
- **Unhydrated Write Protection**: `socialStore.ts` refuses to mark itself hydrated after a failed `app_meta` read and refuses to overwrite `social_integration_v1` while unhydrated, preventing transient Cloud SQL wake-up errors from wiping persisted social data.

## Required Cloud Run Environment Variables & Secrets
Do **not** rotate existing secrets or invent database credentials:
- `NODE_ENV=production`
- `PORT=3000` (binds `0.0.0.0` immediately before non-blocking DB hydration)
- `STORAGE_BACKEND=postgres` (optional explicit enforcement; automatically active in production when `SQL_*` vars are set)
- `AUTH_SESSION_SECRET` (existing persistent secret from Secret Manager; min 32 high-entropy chars; auto-hydrated from `app_meta` key `runtime_security_secrets` only if omitted)
- `WA_AUTH_ENCRYPTION_KEY` (existing persistent AES-256-GCM key from Secret Manager; 64 hex chars / 32-byte base64 / 32+ char passphrase; also encrypts Social Media tokens when `SOCIAL_TOKEN_ENCRYPTION_KEY` is unset)
- `SOCIAL_TOKEN_ENCRYPTION_KEY` (optional override dedicated to Social Media tokens — **must be pinned permanently in Secret Manager if set**, because `ensurePersistentRuntimeSecrets()` does not auto-persist this override)
- **Cloud SQL discrete parameters** (required at runtime):
  - `SQL_HOST` (Unix domain socket directory on Cloud Run, e.g. `/cloudsql/<project>:<region>:<instance>`, or TCP host for Cloud SQL Auth Proxy)
  - `SQL_USER` (runtime read/write database user)
  - `SQL_PASSWORD` (secret from Secret Manager)
  - `SQL_DB_NAME` (target PostgreSQL database name)
- **Optional TCP / SSL parameters** (omit for Cloud Run Unix socket):
  - `SQL_PORT` (default `5432` when using TCP/proxy)
  - `SQL_SSL` (`true` to enable TLS for public IP TCP connections; leave unset for Unix sockets)
  - `SQL_SSL_REJECT_UNAUTHORIZED` (defaults to `true` when `SQL_SSL=true`; set `false` only if using self-signed proxy certs)
- **Schema push / migration only** (not required at runtime):
  - `SQL_ADMIN_USER`
  - `SQL_ADMIN_PASSWORD`

## Safe Connection, Schema Push & Migration Procedure
1. **Verify connectivity (read-only)**: Confirm `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME` are present, and avoid running against production until backed up.
2. **Back up first**:
   - Create/verify an automated Cloud SQL backup (and enable PITR in Google Cloud Console: SQL → Instance → Backups).
   - Preserve `server/data/store.json` and `server/data/backups/` untouched.
3. **Apply Drizzle schema (non-destructive)**:
   - Using `SQL_ADMIN_USER` and `SQL_ADMIN_PASSWORD`, run:
     ```bash
     npx drizzle-kit push --config=src/db/drizzle.config.ts
     ```
   - Review the diff before accepting; confirm no tables or columns are dropped.
4. **Migrate existing JSON data atomically (one-time)**:
   ```bash
   npx tsx server/migrateJsonToPostgres.ts
   ```
   - This creates a pre-migration disk backup, upserts all 34 tables inside one transaction, migrates media blobs and encrypted Baileys auth files, compares every record count, verifies Root Owner password hashes, creates a `pre_migration` backup row in `backup_records`, and stores the report under `app_meta` key `json_to_postgres_migration_report`.
5. **Run live PostgreSQL verification tests**:
   ```bash
   npx tsx tests/postgres-persistence.test.ts
   ```
   - Verifies core records, Root Owner hash, media blob tenant isolation, encrypted WhatsApp auth rows, backup SHA-256 checksums, and Social Media `app_meta` round-trip persistence with encrypted tokens, webhook events, sync logs, and tenant isolation (cleans up only its isolated `t_pgtest_*` tenant and restores `social_integration_v1`).
6. **Verify live endpoints after startup**:
   - `GET /api/v1/health` → `backend: "postgres"`, `dbConnected: true`, `storageOk: true`
   - `GET /api/v1/platform/persistence-status` (Root Owner) → inspect `integrityOk` and `socialStore.hydrated === true`, `socialStore.lastPersistError === null`

## Backup, PITR & Recovery Procedures
1. **Automated Cloud SQL Backups & Point-in-Time Recovery (PITR)**:
   - Enable automated daily backups and transaction log PITR on Cloud SQL instance `ai-studio-33a1fb43` in Google Cloud Console (SQL → Instance → Backups → Edit).
2. **Application-Level Verified Snapshots (Root Owner Only)**:
   - **Health**: `GET /api/v1/health` (returns live `backend`, `dbConnected`, `dbLatencyMs`, `storageOk`, `schemaVersion`)
   - **Persistence status**: `GET /api/v1/platform/persistence-status` (Root Owner / Owner Admin)
   - **List backups**: `GET /api/v1/platform/backups` (Root Owner only)
   - **Create manual backup**: `POST /api/v1/platform/backups` (Root Owner only — stores checksummed snapshot in `backup_records`)
   - **Verify checksum & integrity**: `POST /api/v1/platform/backups/:id/verify` (Root Owner only)
3. **Migration Rollback Strategy**:
   - Pre-migration source JSON backup is retained in `server/data/backups/`.
   - Baseline PostgreSQL snapshot is retained in `backup_records` with `reason = 'pre_migration'`.
   - To roll back application data: place service in maintenance/read-only mode, verify target backup via `verifyPostgresBackup`, call `restorePostgresBackup` (which records a `pre_restore` snapshot first), and verify all record counts via `GET /api/v1/platform/persistence-status`.
4. **Re-running Migration Verification**:
   - Safe one-time migration script: `npx tsx server/migrateJsonToPostgres.ts`
   - Never delete `server/data/store.json` or `server/data/backups/` until you have archived them externally.
