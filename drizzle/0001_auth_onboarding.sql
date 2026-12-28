-- MARKA CRM: Safe, additive migration for invitation-only onboarding,
-- Google identity linking, phone verification, and password recovery.
-- Preserves all existing tables, users, roles, tenants, and Root Owner credentials.

ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS password_set boolean NOT NULL DEFAULT true;
ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS phone_verified boolean NOT NULL DEFAULT false;
ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS activated_at text;
ALTER TABLE auth_users ADD COLUMN IF NOT EXISTS last_login_at text;

CREATE INDEX IF NOT EXISTS auth_users_phone_idx ON auth_users (phone);

CREATE TABLE IF NOT EXISTS auth_identities (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  provider text NOT NULL,
  provider_subject text NOT NULL,
  provider_email text NOT NULL,
  email_verified boolean NOT NULL DEFAULT false,
  linked_at text NOT NULL,
  last_used_at text
);

CREATE UNIQUE INDEX IF NOT EXISTS auth_identities_provider_subject_uidx
  ON auth_identities (provider, provider_subject);
CREATE UNIQUE INDEX IF NOT EXISTS auth_identities_user_provider_uidx
  ON auth_identities (user_id, provider);
CREATE INDEX IF NOT EXISTS auth_identities_user_idx
  ON auth_identities (user_id);

CREATE TABLE IF NOT EXISTS user_invitations (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  tenant_id text NOT NULL,
  email text NOT NULL,
  token_hash text NOT NULL,
  status text NOT NULL,
  expires_at text NOT NULL,
  created_by_user_id text NOT NULL,
  created_by_name text NOT NULL,
  sent_via text NOT NULL DEFAULT 'none',
  delivery_status text NOT NULL DEFAULT 'not_configured',
  created_at text NOT NULL,
  last_sent_at text,
  accepted_at text,
  revoked_at text
);

CREATE UNIQUE INDEX IF NOT EXISTS user_invitations_token_hash_uidx
  ON user_invitations (token_hash);
CREATE INDEX IF NOT EXISTS user_invitations_user_idx
  ON user_invitations (user_id);
CREATE INDEX IF NOT EXISTS user_invitations_email_idx
  ON user_invitations (email);
CREATE INDEX IF NOT EXISTS user_invitations_tenant_idx
  ON user_invitations (tenant_id);

CREATE TABLE IF NOT EXISTS password_recovery_codes (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  channel text NOT NULL,
  destination_hash text NOT NULL,
  code_hash text NOT NULL,
  code_salt text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  status text NOT NULL,
  reset_token_hash text,
  expires_at text NOT NULL,
  reset_expires_at text,
  created_at text NOT NULL,
  consumed_at text,
  ip_address text
);

CREATE INDEX IF NOT EXISTS password_recovery_user_idx
  ON password_recovery_codes (user_id);
CREATE INDEX IF NOT EXISTS password_recovery_dest_idx
  ON password_recovery_codes (destination_hash);
CREATE UNIQUE INDEX IF NOT EXISTS password_recovery_reset_token_uidx
  ON password_recovery_codes (reset_token_hash);

CREATE TABLE IF NOT EXISTS phone_verification_codes (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  phone text NOT NULL,
  code_hash text NOT NULL,
  code_salt text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  status text NOT NULL,
  expires_at text NOT NULL,
  created_at text NOT NULL,
  verified_at text
);

CREATE INDEX IF NOT EXISTS phone_verification_user_idx
  ON phone_verification_codes (user_id);

-- Backfill password auth_identities idempotently for existing accounts that already have a password hash
INSERT INTO auth_identities (id, user_id, provider, provider_subject, provider_email, email_verified, linked_at)
SELECT
  'ident_pw_' || id,
  id,
  'password',
  id,
  lower(btrim(email)),
  true,
  COALESCE(created_at, now()::text)
FROM auth_users
WHERE password_hash <> '' AND password_salt <> ''
ON CONFLICT (user_id, provider) DO NOTHING;

-- Mark existing active accounts as activated without altering their passwords or roles
UPDATE auth_users
SET activated_at = COALESCE(activated_at, created_at)
WHERE status = 'active' AND activated_at IS NULL;
