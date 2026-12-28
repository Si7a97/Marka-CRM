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

## Required Cloud Run Environment Variables & Secrets
Do **not** rotate existing secrets or invent database credentials:
- `NODE_ENV=production`
- `PORT=3000` (binds `0.0.0.0` immediately before non-blocking DB hydration)
- `AUTH_SESSION_SECRET` (existing persistent secret from Secret Manager)
- `WA_AUTH_ENCRYPTION_KEY` (existing persistent AES-256-GCM key from Secret Manager)
- **Cloud SQL discrete parameters** (injected automatically by Cloud Run / AI Studio Cloud SQL integration):
  - `SQL_HOST` (Unix domain socket directory, e.g. `/cloudsql/glassy-wares-4lhpf:europe-west2:ai-studio-33a1fb43`)
  - `SQL_USER` (runtime read/write database user)
  - `SQL_PASSWORD` (secret from Secret Manager)
  - `SQL_DB_NAME` (`cloud_sql_production_database` on published Cloud Run)
- `SQL_ADMIN_USER` & `SQL_ADMIN_PASSWORD` (schema push / migration only; not required at runtime)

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
