import crypto from 'node:crypto';
import { resolveEncryptionKey } from '../credentialCrypto.ts';

/**
 * GoHighLevel Marketplace integration configuration.
 *
 * Verified against the official HighLevel Marketplace documentation:
 *  - Conversation Providers support SMS / Email / Call provider types only.
 *    Custom providers are contact-scoped ("One conversationId is maintained per
 *    contact") and expose no group / participant / group-JID fields, so native
 *    WhatsApp GROUP conversations are NOT supported by HighLevel.
 *  - Outbound: POST /conversations/messages requires `contactId`.
 *  - Inbound:  POST /conversations/messages/inbound requires `conversationId` or
 *    `contactId` and accepts `altId`, `direction`, `date`, `attachments`.
 *  - Embedded UI is delivered through Marketplace Custom Pages (iframe) with
 *    `location.id` passed as a URL variable.
 *
 * Therefore the WhatsApp Group Inbox is delivered through the embedded Custom
 * Page, while native Conversation Provider support is limited to 1:1 (contact)
 * conversations.
 */

export const GHL_API_BASE = 'https://services.leadconnectorhq.com';
export const GHL_AUTH_URL = 'https://marketplace.gohighlevel.com/v2/oauth/chooselocation';
export const GHL_API_VERSION = '2021-07-28';

/**
 * Minimum scopes required:
 *  - conversations/message.write : add inbound messages, update message status
 *  - conversations.readonly      : query conversations APIs
 *  - contacts.readonly           : search GHL contacts for participant mapping
 *  - contacts.write              : create a GHL contact (explicit user action)
 */
export const GHL_SCOPES = [
  'conversations/message.write',
  'conversations.readonly',
  'contacts.readonly',
  'contacts.write',
  'locations.readonly',
] as const;

export const GHL_WORKFLOW_RECOMMENDED_SCOPES = ['workflows.readonly'] as const;

export interface GhlConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  versionId: string;
  scopes: string;
  webhookPublicKeyPem: string;
  stateSecret: string;
  conversationProviderId: string;
  ssoKey?: string;
  apiBase: string;
  authUrl: string;
  apiVersion: string;
}

function env(name: string): string {
  return (process.env[name] || '').trim();
}

function normalizeScopes(raw: string): string {
  return raw
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter(Boolean)
    .join(' ');
}

export function getGhlConfig(): GhlConfig {
  const rawScopes = env('GHL_SCOPES') || GHL_SCOPES.join(' ');
  return {
    clientId: env('GHL_CLIENT_ID'),
    clientSecret: env('GHL_CLIENT_SECRET'),
    redirectUri: env('GHL_REDIRECT_URI'),
    versionId: env('GHL_VERSION_ID'),
    scopes: normalizeScopes(rawScopes),
    webhookPublicKeyPem: (process.env.GHL_WEBHOOK_PUBLIC_KEY || '').replace(/\\n/g, '\n').trim(),
    stateSecret: env('GHL_STATE_SECRET') || env('AUTH_SESSION_SECRET'),
    conversationProviderId: env('GHL_CONVERSATION_PROVIDER_ID'),
    ssoKey: env('GHL_APP_SSO_KEY'),
    apiBase: env('GHL_API_BASE') || GHL_API_BASE,
    authUrl: env('GHL_AUTH_URL') || GHL_AUTH_URL,
    apiVersion: env('GHL_API_VERSION') || GHL_API_VERSION,
  };
}

function parseRedirectUri(redirectUri: string): URL | null {
  if (!redirectUri) return null;
  try {
    return new URL(redirectUri);
  } catch {
    return null;
  }
}

function isRedirectUriValid(cfg: GhlConfig): boolean {
  const parsed = parseRedirectUri(cfg.redirectUri);
  if (!parsed) return false;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if ((process.env.NODE_ENV || '') === 'production' && parsed.protocol !== 'https:') return false;
  return true;
}

export function getMissingGhlScopes(cfg: GhlConfig = getGhlConfig()): string[] {
  const configured = new Set(cfg.scopes.split(/\s+/).filter(Boolean));
  return GHL_SCOPES.filter((scope) => !configured.has(scope));
}

export function isGhlOAuthConfigured(cfg: GhlConfig = getGhlConfig()): boolean {
  return Boolean(cfg.clientId && cfg.clientSecret && cfg.redirectUri && isRedirectUriValid(cfg));
}

/**
 * HighLevel signs webhook deliveries with Ed25519 keys and rotates them. The
 * env var may contain one PEM or several PEM blocks (newline-separated) so both
 * the current and next published keys can be pinned during a rotation.
 */
export function extractGhlPublicKeyPems(raw: string): string[] {
  const normalized = (raw || '').replace(/\\n/g, '\n').trim();
  if (!normalized) return [];
  const matches = normalized.match(
    /-----BEGIN (?:RSA )?PUBLIC KEY-----[\s\S]*?-----END (?:RSA )?PUBLIC KEY-----/g
  );
  if (!matches || matches.length === 0) return [];
  return matches.map((pem) => pem.trim());
}

export function getGhlWebhookPublicKeys(cfg: GhlConfig = getGhlConfig()): string[] {
  const keys: string[] = [];
  for (const pem of extractGhlPublicKeyPems(cfg.webhookPublicKeyPem)) {
    try {
      const key = crypto.createPublicKey(pem);
      if (key.asymmetricKeyType === 'ed25519' || key.asymmetricKeyType === 'rsa') {
        keys.push(pem);
      }
    } catch {
      // Ignore malformed PEM blocks; the summary reports the issue.
    }
  }
  return keys;
}

export function isGhlWebhookVerificationConfigured(cfg: GhlConfig = getGhlConfig()): boolean {
  return getGhlWebhookPublicKeys(cfg).length > 0;
}

/**
 * Actionable configuration problems. Never includes secret values; safe to
 * return to an authenticated admin and to print at startup.
 */
export function getGhlConfigIssues(cfg: GhlConfig = getGhlConfig()): string[] {
  const issues: string[] = [];
  if (!cfg.clientId) issues.push('GHL_CLIENT_ID is not set.');
  if (!cfg.clientSecret) issues.push('GHL_CLIENT_SECRET is not set.');
  if (!cfg.redirectUri) {
    issues.push('GHL_REDIRECT_URI is not set (must match the Marketplace Redirect URL exactly).');
  } else {
    const parsed = parseRedirectUri(cfg.redirectUri);
    if (!parsed) {
      issues.push('GHL_REDIRECT_URI is not a valid absolute URL.');
    } else if ((process.env.NODE_ENV || '') === 'production' && parsed.protocol !== 'https:') {
      issues.push('GHL_REDIRECT_URI must use HTTPS in production.');
    }
  }
  const missingScopes = getMissingGhlScopes(cfg);
  if (missingScopes.length > 0) {
    issues.push(`GHL_SCOPES is missing required scopes: ${missingScopes.join(', ')}.`);
  }
  if (!cfg.stateSecret) {
    issues.push('GHL_STATE_SECRET is not set (falls back to AUTH_SESSION_SECRET).');
  } else if (cfg.stateSecret.length < 32) {
    issues.push('GHL_STATE_SECRET should be at least 32 characters of high-entropy random data.');
  }
  try {
    const override = env('GHL_TOKEN_ENCRYPTION_KEY');
    const resolved = override ? resolveEncryptionKey(override) : resolveEncryptionKey();
    if (!resolved) {
      issues.push('GHL_TOKEN_ENCRYPTION_KEY is not set (falls back to WA_AUTH_ENCRYPTION_KEY).');
    }
  } catch (err) {
    issues.push(
      err instanceof Error
        ? `GHL_TOKEN_ENCRYPTION_KEY is invalid: ${err.message}`
        : 'GHL_TOKEN_ENCRYPTION_KEY is invalid.'
    );
  }
  if (!cfg.webhookPublicKeyPem) {
    issues.push(
      'GHL_WEBHOOK_PUBLIC_KEY is not set. GoHighLevel webhook deliveries will be rejected until the published Ed25519 public key PEM is configured.'
    );
  } else if (!isGhlWebhookVerificationConfigured(cfg)) {
    issues.push('GHL_WEBHOOK_PUBLIC_KEY does not contain a valid Ed25519 or RSA PEM public key.');
  }
  return issues;
}

/** Only used to surface configuration health; never returns secret values. */
export function getGhlConfigSummary(): {
  oauthConfigured: boolean;
  redirectUri: string;
  versionIdConfigured: boolean;
  scopes: string;
  missingScopes: string[];
  recommendedWorkflowScopes: string[];
  missingWorkflowScopes: string[];
  webhookReady: boolean;
  conversationProviderConfigured: boolean;
  ssoConfigured: boolean;
  stateSecretConfigured: boolean;
  tokenEncryptionReady: boolean;
  issues: string[];
} {
  const cfg = getGhlConfig();
  let tokenEncryptionReady = false;
  try {
    const override = env('GHL_TOKEN_ENCRYPTION_KEY');
    tokenEncryptionReady = Boolean(override ? resolveEncryptionKey(override) : resolveEncryptionKey());
  } catch {
    tokenEncryptionReady = false;
  }
  const configuredSet = new Set(cfg.scopes.split(/\s+/).filter(Boolean));
  const missingWorkflowScopes = GHL_WORKFLOW_RECOMMENDED_SCOPES.filter((s) => !configuredSet.has(s));
  return {
    oauthConfigured: isGhlOAuthConfigured(cfg),
    redirectUri: cfg.redirectUri,
    versionIdConfigured: Boolean(cfg.versionId),
    scopes: cfg.scopes,
    missingScopes: getMissingGhlScopes(cfg),
    recommendedWorkflowScopes: [...GHL_WORKFLOW_RECOMMENDED_SCOPES],
    missingWorkflowScopes,
    webhookReady: isGhlWebhookVerificationConfigured(cfg),
    conversationProviderConfigured: Boolean(cfg.conversationProviderId),
    ssoConfigured: Boolean(cfg.ssoKey),
    stateSecretConfigured: Boolean(cfg.stateSecret),
    tokenEncryptionReady,
    issues: getGhlConfigIssues(cfg),
  };
}
