import crypto from 'node:crypto';
import { getScopesForOAuthFlow } from './socialCatalog.ts';
import {
  getInstagramLoginConfig,
  getMetaConfig,
  getTikTokBusinessConfig,
  getTikTokConfig,
  getYouTubeConfig,
  INSTAGRAM_API_BASE,
  INSTAGRAM_GRAPH_BASE,
  INSTAGRAM_OAUTH_BASE,
  META_GRAPH_BASE,
  META_OAUTH_DIALOG_BASE,
  TIKTOK_API_BASE,
  TIKTOK_AUTH_BASE,
  TIKTOK_BUSINESS_API_BASE,
  TIKTOK_BUSINESS_AUTH_BASE,
  YOUTUBE_OAUTH_BASE,
  YOUTUBE_REVOKE_URL,
  YOUTUBE_TOKEN_URL,
} from './socialConfig.ts';
import type { SocialAccountType } from './socialStore.ts';
import type { SocialPermissionGrant, SocialPlatform } from '../../src/types.ts';

export type SocialOAuthFlow =
  | SocialPlatform
  | 'instagram_login'
  | 'tiktok_advertiser'
  | 'tiktok_account_holder';
export type SocialOAuthScopeTier = 'full' | 'required_only';

/**
 * Social Media OAuth 2.0 helpers (Meta Facebook/Instagram + TikTok Login Kit v2).
 *
 * Security invariants:
 * - State is HMAC-SHA256 signed, single-use, short-lived (10 min), and bound to
 *   a browser-specific HttpOnly SameSite=None nonce cookie (no Partitioned flag)
 *   to prevent Login CSRF inside the cross-origin preview iframe.
 * - TikTok Login Kit v2 uses PKCE (S256).
 * - redirect_uri is always derived from server-side APP_URL / PUBLIC_APP_URL or
 *   explicit *_REDIRECT_URI env vars — never from request Host headers.
 * - Popup completion communicates exclusively via same-origin postMessage and
 *   never includes access or refresh tokens.
 */

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;

export const SOCIAL_OAUTH_NONCE_COOKIE = 'marka_social_oauth_nonce';

export interface SocialOAuthStatePayload {
  tenantId: string;
  userId: string;
  userName: string;
  platform: SocialOAuthFlow;
  scopeTier?: SocialOAuthScopeTier;
  jti: string;
  exp: number;
}

interface PendingSocialStateEntry {
  nonceHash: string;
  codeVerifier?: string;
  platform: SocialOAuthFlow;
  scopeTier: SocialOAuthScopeTier;
  tenantId: string;
  expiresAt: number;
}

const g = globalThis as typeof globalThis & {
  __markaSocialOAuthStates?: Map<string, PendingSocialStateEntry>;
  __markaSocialOAuthSelections?: Map<string, PendingSocialSelectionRecord>;
  __markaSocialEphemeralSecret?: string;
};

const pendingStates = (g.__markaSocialOAuthStates ??= new Map<string, PendingSocialStateEntry>());

export interface PendingSocialSelectionCandidate {
  candidateId: string;
  providerAccountId: string;
  accountName: string;
  username?: string;
  accountType: SocialAccountType;
  avatarUrl?: string;
  accessTokenEnc: string;
  refreshTokenEnc?: string;
  userTokenEnc?: string;
  tokenExpiresAt?: string;
  scope: string;
  permissions: SocialPermissionGrant[];
  providerIdentifiers: Record<string, string>;
  alreadyConnected: boolean;
  existingEnabled?: boolean;
  linkedPageId?: string;
  linkedPageName?: string;
  hasManageMetadata?: boolean;
}

export interface PendingSocialSelectionRecord {
  id: string;
  tenantId: string;
  userId: string;
  userName: string;
  platform: SocialPlatform;
  flow: SocialOAuthFlow;
  createdAt: string;
  expiresAt: number;
  candidates: PendingSocialSelectionCandidate[];
}

const SELECTION_TTL_MS = 15 * 60 * 1000;
const MAX_PENDING_SELECTIONS = 200;
const pendingSelections = (g.__markaSocialOAuthSelections ??= new Map<string, PendingSocialSelectionRecord>());

function prunePendingSelections(now: number): void {
  for (const [id, entry] of pendingSelections.entries()) {
    if (entry.expiresAt <= now) pendingSelections.delete(id);
  }
  while (pendingSelections.size >= MAX_PENDING_SELECTIONS) {
    const oldest = pendingSelections.keys().next().value;
    if (!oldest) break;
    pendingSelections.delete(oldest);
  }
}

export function createPendingSocialSelection(input: {
  tenantId: string;
  userId: string;
  userName: string;
  platform: SocialPlatform;
  flow: SocialOAuthFlow;
  candidates: PendingSocialSelectionCandidate[];
}): PendingSocialSelectionRecord {
  const now = Date.now();
  prunePendingSelections(now);
  const id = `sel_${crypto.randomBytes(16).toString('hex')}`;
  const record: PendingSocialSelectionRecord = {
    id,
    tenantId: input.tenantId,
    userId: input.userId,
    userName: input.userName,
    platform: input.platform,
    flow: input.flow,
    createdAt: new Date(now).toISOString(),
    expiresAt: now + SELECTION_TTL_MS,
    candidates: input.candidates,
  };
  pendingSelections.set(id, record);
  return record;
}

export function getPendingSocialSelection(id: string): PendingSocialSelectionRecord | undefined {
  const entry = pendingSelections.get(id);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    pendingSelections.delete(id);
    return undefined;
  }
  return entry;
}

export function deletePendingSocialSelection(id: string): void {
  pendingSelections.delete(id);
}

function resolveStateSecret(platform: SocialOAuthFlow, override?: string): string {
  const configured =
    (override || '').trim() ||
    (platform === 'tiktok'
      ? getTikTokConfig().stateSecret
      : platform === 'tiktok_advertiser' || platform === 'tiktok_account_holder'
        ? getTikTokBusinessConfig().stateSecret
        : platform === 'youtube'
          ? getYouTubeConfig().stateSecret
          : platform === 'instagram_login'
            ? getInstagramLoginConfig().stateSecret
            : getMetaConfig().stateSecret);
  if (configured) return configured;
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(
      'SOCIAL_STATE_SECRET (or AUTH_SESSION_SECRET) is not configured for production OAuth state signing.'
    );
  }
  if (!g.__markaSocialEphemeralSecret) {
    g.__markaSocialEphemeralSecret = crypto.randomBytes(32).toString('hex');
  }
  return g.__markaSocialEphemeralSecret;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function signBody(body: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(body, 'utf8').digest('base64url');
}

function prunePendingStates(now: number): void {
  for (const [jti, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(jti);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }
}

export function createSocialOAuthState(
  input: {
    tenantId: string;
    userId: string;
    userName: string;
    platform: SocialOAuthFlow;
    scopeTier?: SocialOAuthScopeTier;
    usePkce?: boolean;
  },
  secretOverride?: string
): {
  state: string;
  nonce: string;
  codeVerifier?: string;
  codeChallenge?: string;
} {
  const now = Date.now();
  prunePendingStates(now);

  const secret = resolveStateSecret(input.platform, secretOverride);
  const jti = crypto.randomBytes(24).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const scopeTier: SocialOAuthScopeTier = input.scopeTier === 'required_only' ? 'required_only' : 'full';
  let codeVerifier: string | undefined;
  let codeChallenge: string | undefined;

  if (input.usePkce) {
    // TikTok Login Kit v2 requires unreserved charset [A-Za-z0-9-._~] (43-128 chars)
    // and HEX-encoded SHA-256 code_challenge; Google OAuth 2.0 (YouTube) requires standard RFC 7636 base64url.
    const pkceCharset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
    const bytes = crypto.randomBytes(64);
    codeVerifier = Array.from(bytes, (b) => pkceCharset[b % pkceCharset.length]).join('');
    const encoding = input.platform === 'youtube' ? 'base64url' : 'hex';
    codeChallenge = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest(encoding);
  }

  const payload: SocialOAuthStatePayload = {
    tenantId: input.tenantId,
    userId: input.userId,
    userName: input.userName,
    platform: input.platform,
    scopeTier,
    jti,
    exp: now + STATE_TTL_MS,
  };

  pendingStates.set(jti, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    platform: input.platform,
    scopeTier,
    tenantId: input.tenantId,
    expiresAt: payload.exp,
  });

  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const state = `${body}.${signBody(body, secret)}`;
  return { state, nonce, codeVerifier, codeChallenge };
}

export function consumeSocialOAuthState(
  incomingState: string | undefined | null,
  expectedPlatform: SocialOAuthFlow,
  cookieNonce?: string | undefined,
  options?: { secretOverride?: string; requireNonceCookie?: boolean }
):
  | { ok: true; payload: SocialOAuthStatePayload; codeVerifier?: string }
  | { ok: false; error: string } {
  if (!incomingState || typeof incomingState !== 'string') {
    return { ok: false, error: 'Missing OAuth state parameter.' };
  }
  const parts = incomingState.split('.');
  if (parts.length !== 2) {
    return { ok: false, error: 'Malformed OAuth state parameter.' };
  }
  const [body, sig] = parts;
  let secret: string;
  try {
    secret = resolveStateSecret(expectedPlatform, options?.secretOverride);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'OAuth state validation unavailable.' };
  }

  const expectedSig = signBody(body, secret);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, error: 'Invalid OAuth state signature.' };
  }

  let payload: SocialOAuthStatePayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SocialOAuthStatePayload;
  } catch {
    return { ok: false, error: 'Malformed OAuth state payload.' };
  }

  if (!payload.tenantId || !payload.userId || !payload.jti || typeof payload.exp !== 'number') {
    return { ok: false, error: 'Incomplete OAuth state payload.' };
  }
  if (payload.platform !== expectedPlatform) {
    return { ok: false, error: 'OAuth state platform mismatch.' };
  }
  if (payload.exp <= Date.now()) {
    pendingStates.delete(payload.jti);
    return { ok: false, error: 'OAuth state has expired. Start the connection again.' };
  }

  // Enforce single-use server-side lookup
  const entry = pendingStates.get(payload.jti);
  if (!entry) {
    return { ok: false, error: 'OAuth state was already used or is unrecognized.' };
  }
  pendingStates.delete(payload.jti);

  if (entry.expiresAt <= Date.now() || entry.platform !== expectedPlatform || entry.tenantId !== payload.tenantId) {
    return { ok: false, error: 'OAuth state validation failed.' };
  }

  const requireNonce = options?.requireNonceCookie !== false;
  if (requireNonce) {
    if (!cookieNonce) {
      return {
        ok: false,
        error: 'Missing OAuth browser verification cookie. Ensure third-party cookies are enabled and try again.',
      };
    }
    const expectedHash = Buffer.from(entry.nonceHash, 'utf8');
    const actualHash = Buffer.from(sha256Hex(cookieNonce), 'utf8');
    if (expectedHash.length !== actualHash.length || !crypto.timingSafeEqual(expectedHash, actualHash)) {
      return { ok: false, error: 'OAuth browser verification cookie mismatch.' };
    }
  }

  return { ok: true, payload, codeVerifier: entry.codeVerifier };
}

export function resetSocialOAuthStatesForTests(): void {
  pendingStates.clear();
  pendingSelections.clear();
}

export function parseCookieHeader(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  const pairs = header.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      const val = pair.slice(idx + 1).trim();
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
  }
  return undefined;
}

export function buildMetaAuthorizeUrl(
  platform: 'facebook' | 'instagram',
  state: string,
  includeOptionalScopes = true
): { ok: true; url: string; redirectUri: string; scopes: string[]; scopeTier: SocialOAuthScopeTier } | { ok: false; error: string } {
  const cfg = getMetaConfig();
  const redirectUri = platform === 'facebook' ? cfg.facebookRedirectUri : cfg.instagramRedirectUri;
  const missing: string[] = [];
  if (!cfg.appId) missing.push('META_APP_ID');
  if (!cfg.appSecret) missing.push('META_APP_SECRET');
  if (!redirectUri) {
    missing.push(platform === 'facebook' ? 'META_FACEBOOK_REDIRECT_URI' : 'META_INSTAGRAM_REDIRECT_URI');
  }
  if (missing.length > 0) {
    return { ok: false, error: `Meta OAuth is not configured. Missing: ${missing.join(', ')}.` };
  }

  const scopeList = getScopesForOAuthFlow(platform, includeOptionalScopes);
  const url = new URL(`${META_OAUTH_DIALOG_BASE}/${cfg.graphVersion}/dialog/oauth`);
  url.searchParams.set('client_id', cfg.appId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scopeList.join(','));
  url.searchParams.set('state', state);
  return {
    ok: true,
    url: url.toString(),
    redirectUri,
    scopes: scopeList,
    scopeTier: includeOptionalScopes ? 'full' : 'required_only',
  };
}

/**
 * Independent official Instagram Login OAuth authorize URL.
 * Strictly uses `www.instagram.com` and ONLY `instagram_business_*` scopes —
 * never sends legacy Facebook Login scopes or falls back to Facebook OAuth.
 */
export function buildInstagramLoginAuthorizeUrl(
  state: string,
  includeOptionalScopes = true
): { ok: true; url: string; redirectUri: string; scopes: string[]; scopeTier: SocialOAuthScopeTier } | { ok: false; error: string } {
  const cfg = getInstagramLoginConfig();
  const missing: string[] = [];
  if (!cfg.appId) missing.push('INSTAGRAM_APP_ID');
  if (!cfg.appSecret) missing.push('INSTAGRAM_APP_SECRET');
  if (!cfg.redirectUri) missing.push('INSTAGRAM_REDIRECT_URI');
  if (missing.length > 0) {
    return { ok: false, error: `Instagram Login OAuth is not configured. Missing: ${missing.join(', ')}.` };
  }
  const normalizedRedirect = cfg.redirectUri.trim().replace(/\/+$/, '');
  if (normalizedRedirect.endsWith('/api/v1/social/oauth/callback/instagram')) {
    return {
      ok: false,
      error:
        'INSTAGRAM_REDIRECT_URI must point to /api/v1/social/oauth/callback/instagram_login, not the legacy Facebook callback /api/v1/social/oauth/callback/instagram.',
    };
  }

  const scopeList = getScopesForOAuthFlow('instagram_login', includeOptionalScopes).filter((s) =>
    s.startsWith('instagram_business_')
  );
  const url = new URL(`${INSTAGRAM_OAUTH_BASE}/oauth/authorize`);
  url.searchParams.set('enable_fb_login', '0');
  url.searchParams.set('force_authentication', '1');
  url.searchParams.set('client_id', cfg.appId);
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scopeList.join(','));
  url.searchParams.set('state', state);
  return {
    ok: true,
    url: url.toString(),
    redirectUri: cfg.redirectUri,
    scopes: scopeList,
    scopeTier: includeOptionalScopes ? 'full' : 'required_only',
  };
}

export function buildTikTokAuthorizeUrl(
  state: string,
  codeChallenge: string,
  includeOptionalScopes = true
): { ok: true; url: string; redirectUri: string; scopes: string[]; scopeTier: SocialOAuthScopeTier } | { ok: false; error: string } {
  const cfg = getTikTokConfig();
  const missing: string[] = [];
  if (!cfg.clientKey) missing.push('TIKTOK_CLIENT_KEY');
  if (!cfg.clientSecret) missing.push('TIKTOK_CLIENT_SECRET');
  if (!cfg.redirectUri) missing.push('TIKTOK_REDIRECT_URI');
  if (missing.length > 0) {
    return { ok: false, error: `TikTok OAuth is not configured. Missing: ${missing.join(', ')}.` };
  }
  if (cfg.redirectUri.includes('?') || cfg.redirectUri.includes('#')) {
    return {
      ok: false,
      error: 'TIKTOK_REDIRECT_URI must be an absolute static URL with no query parameters or fragments.',
    };
  }
  if (process.env['NODE_ENV'] === 'production' && !cfg.redirectUri.startsWith('https://')) {
    return {
      ok: false,
      error: 'TIKTOK_REDIRECT_URI must use https:// in production.',
    };
  }

  const scopeList = getScopesForOAuthFlow('tiktok', includeOptionalScopes);
  const url = new URL(`${TIKTOK_AUTH_BASE}/v2/auth/authorize/`);
  url.searchParams.set('client_key', cfg.clientKey);
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scopeList.join(','));
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return {
    ok: true,
    url: url.toString(),
    redirectUri: cfg.redirectUri,
    scopes: scopeList,
    scopeTier: includeOptionalScopes ? 'full' : 'required_only',
  };
}

/**
 * TikTok for Business — Flow 1: Advertiser Authorization URL.
 * Uses dedicated callback `/api/v1/social/oauth/callback/tiktok_advertiser` and
 * exchanges `auth_code` via `POST /open_api/v1.3/oauth2/access_token/`.
 */
export function buildTikTokAdvertiserAuthorizeUrl(
  state: string
): { ok: true; url: string; redirectUri: string; scopes: string[]; scopeTier: SocialOAuthScopeTier } | { ok: false; error: string } {
  const cfg = getTikTokBusinessConfig();
  const missing: string[] = [];
  if (!cfg.appId) missing.push('TIKTOK_BUSINESS_APP_ID');
  if (!cfg.appSecret) missing.push('TIKTOK_BUSINESS_APP_SECRET');
  if (!cfg.advertiserRedirectUri) missing.push('TIKTOK_ADVERTISER_REDIRECT_URI');
  if (missing.length > 0) {
    return {
      ok: false,
      error: `TikTok Advertiser OAuth is not configured. Missing: ${missing.join(', ')}.`,
    };
  }
  if (cfg.advertiserRedirectUri.includes('?') || cfg.advertiserRedirectUri.includes('#')) {
    return {
      ok: false,
      error: 'TIKTOK_ADVERTISER_REDIRECT_URI must be an absolute static URL with no query parameters or fragments.',
    };
  }
  if (process.env['NODE_ENV'] === 'production' && !cfg.advertiserRedirectUri.startsWith('https://')) {
    return {
      ok: false,
      error: 'TIKTOK_ADVERTISER_REDIRECT_URI must use https:// in production.',
    };
  }
  const normalizedRedirect = cfg.advertiserRedirectUri.trim().replace(/\/+$/, '');
  if (
    normalizedRedirect.endsWith('/api/v1/social/oauth/callback/tiktok') ||
    normalizedRedirect.endsWith('/api/v1/social/oauth/callback/tiktok_account_holder')
  ) {
    return {
      ok: false,
      error:
        'TIKTOK_ADVERTISER_REDIRECT_URI must point to /api/v1/social/oauth/callback/tiktok_advertiser, separate from Login Kit (/callback/tiktok) and Account Holder (/callback/tiktok_account_holder).',
    };
  }

  const url = new URL(`${TIKTOK_BUSINESS_AUTH_BASE}/portal/auth`);
  url.searchParams.set('app_id', cfg.appId);
  url.searchParams.set('state', state);
  url.searchParams.set('redirect_uri', cfg.advertiserRedirectUri);
  return {
    ok: true,
    url: url.toString(),
    redirectUri: cfg.advertiserRedirectUri,
    scopes: getScopesForOAuthFlow('tiktok_advertiser', true),
    scopeTier: 'full',
  };
}

/**
 * TikTok for Business — Flow 2: TikTok Account Holder (Organic Account) Authorization URL.
 * Uses dedicated callback `/api/v1/social/oauth/callback/tiktok_account_holder` and
 * exchanges `auth_code` via `POST /open_api/v1.3/tt_user/oauth2/token/`.
 */
export function buildTikTokAccountHolderAuthorizeUrl(
  state: string,
  includeOptionalScopes = true
): { ok: true; url: string; redirectUri: string; scopes: string[]; scopeTier: SocialOAuthScopeTier } | { ok: false; error: string } {
  const cfg = getTikTokBusinessConfig();
  const missing: string[] = [];
  if (!cfg.appId) missing.push('TIKTOK_BUSINESS_APP_ID');
  if (!cfg.appSecret) missing.push('TIKTOK_BUSINESS_APP_SECRET');
  if (!cfg.accountHolderRedirectUri) missing.push('TIKTOK_ACCOUNT_HOLDER_REDIRECT_URI');
  if (missing.length > 0) {
    return {
      ok: false,
      error: `TikTok Account Holder OAuth is not configured. Missing: ${missing.join(', ')}.`,
    };
  }
  if (cfg.accountHolderRedirectUri.includes('?') || cfg.accountHolderRedirectUri.includes('#')) {
    return {
      ok: false,
      error: 'TIKTOK_ACCOUNT_HOLDER_REDIRECT_URI must be an absolute static URL with no query parameters or fragments.',
    };
  }
  if (process.env['NODE_ENV'] === 'production' && !cfg.accountHolderRedirectUri.startsWith('https://')) {
    return {
      ok: false,
      error: 'TIKTOK_ACCOUNT_HOLDER_REDIRECT_URI must use https:// in production.',
    };
  }
  const normalizedRedirect = cfg.accountHolderRedirectUri.trim().replace(/\/+$/, '');
  if (
    normalizedRedirect.endsWith('/api/v1/social/oauth/callback/tiktok') ||
    normalizedRedirect.endsWith('/api/v1/social/oauth/callback/tiktok_advertiser')
  ) {
    return {
      ok: false,
      error:
        'TIKTOK_ACCOUNT_HOLDER_REDIRECT_URI must point to /api/v1/social/oauth/callback/tiktok_account_holder, separate from Login Kit (/callback/tiktok) and Advertiser (/callback/tiktok_advertiser).',
    };
  }

  const scopeList = getScopesForOAuthFlow('tiktok_account_holder', includeOptionalScopes);
  const url = new URL(`${TIKTOK_AUTH_BASE}/v2/auth/authorize/`);
  url.searchParams.set('client_key', cfg.appId);
  url.searchParams.set('redirect_uri', cfg.accountHolderRedirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scopeList.join(','));
  url.searchParams.set('state', state);
  return {
    ok: true,
    url: url.toString(),
    redirectUri: cfg.accountHolderRedirectUri,
    scopes: scopeList,
    scopeTier: includeOptionalScopes ? 'full' : 'required_only',
  };
}

export interface MetaTokenResult {
  accessToken: string;
  tokenType?: string;
  expiresIn?: number;
  expiresAt?: string;
}

export async function exchangeMetaCodeForLongLivedToken(
  code: string,
  redirectUri: string,
  fetchFn: typeof fetch = fetch
): Promise<MetaTokenResult> {
  const cfg = getMetaConfig();
  if (!cfg.appId || !cfg.appSecret) {
    throw new Error('META_APP_ID and META_APP_SECRET are required.');
  }

  // Step 1: Exchange authorization code for short-lived user token
  const shortUrl = new URL(`${META_GRAPH_BASE}/${cfg.graphVersion}/oauth/access_token`);
  shortUrl.searchParams.set('client_id', cfg.appId);
  shortUrl.searchParams.set('redirect_uri', redirectUri);
  shortUrl.searchParams.set('client_secret', cfg.appSecret);
  shortUrl.searchParams.set('code', code);

  const shortRes = await fetchFn(shortUrl.toString(), { method: 'GET' });
  const shortJson = (await shortRes.json().catch(() => ({}))) as {
    access_token?: string;
    token_type?: string;
    expires_in?: number;
    error?: { message?: string };
  };
  if (!shortRes.ok || !shortJson.access_token) {
    throw new Error(shortJson.error?.message || `Meta code exchange failed (HTTP ${shortRes.status}).`);
  }

  // Step 2: Upgrade to long-lived user token (~60 days)
  const longUrl = new URL(`${META_GRAPH_BASE}/${cfg.graphVersion}/oauth/access_token`);
  longUrl.searchParams.set('grant_type', 'fb_exchange_token');
  longUrl.searchParams.set('client_id', cfg.appId);
  longUrl.searchParams.set('client_secret', cfg.appSecret);
  longUrl.searchParams.set('fb_exchange_token', shortJson.access_token);

  const longRes = await fetchFn(longUrl.toString(), { method: 'GET' });
  const longJson = (await longRes.json().catch(() => ({}))) as {
    access_token?: string;
    token_type?: string;
    expires_in?: number;
  };
  const accessToken = longRes.ok && longJson.access_token ? longJson.access_token : shortJson.access_token;
  const expiresIn = longJson.expires_in ?? shortJson.expires_in;
  return {
    accessToken,
    tokenType: longJson.token_type || shortJson.token_type || 'bearer',
    expiresIn,
    expiresAt: typeof expiresIn === 'number' ? new Date(Date.now() + expiresIn * 1000).toISOString() : undefined,
  };
}

export interface InstagramLoginTokenResult {
  accessToken: string;
  userId?: string;
  permissions: string[];
  expiresIn?: number;
  expiresAt?: string;
  isLongLived: boolean;
}

/**
 * Exchanges an Instagram Login authorization code via `api.instagram.com`, then upgrades
 * the short-lived token to a 60-day long-lived token via `graph.instagram.com`.
 */
export async function exchangeInstagramLoginCodeForLongLivedToken(
  code: string,
  redirectUri: string,
  fetchFn: typeof fetch = fetch
): Promise<InstagramLoginTokenResult> {
  const cfg = getInstagramLoginConfig();
  if (!cfg.appId || !cfg.appSecret) {
    throw new Error('INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET are required.');
  }

  // Meta sometimes appends "#_" to the auth code fragment.
  const cleanCode = code.replace(/#_$/, '').trim();

  const body = new URLSearchParams();
  body.set('client_id', cfg.appId);
  body.set('client_secret', cfg.appSecret);
  body.set('grant_type', 'authorization_code');
  body.set('redirect_uri', redirectUri);
  body.set('code', cleanCode);

  const shortRes = await fetchFn(`${INSTAGRAM_API_BASE}/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const shortJson = (await shortRes.json().catch(() => ({}))) as {
    access_token?: string;
    user_id?: string | number;
    permissions?: string[] | string;
    error_message?: string;
    error?: { message?: string };
  };
  if (!shortRes.ok || !shortJson.access_token) {
    throw new Error(
      shortJson.error_message ||
        shortJson.error?.message ||
        `Instagram Login code exchange failed (HTTP ${shortRes.status}).`
    );
  }

  const parsedPerms = Array.isArray(shortJson.permissions)
    ? shortJson.permissions.map((s) => String(s).trim()).filter(Boolean)
    : typeof shortJson.permissions === 'string'
      ? shortJson.permissions.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
      : [];

  // Upgrade short-lived (~1h) token to long-lived (~60d) token.
  const longUrl = new URL(`${INSTAGRAM_GRAPH_BASE}/access_token`);
  longUrl.searchParams.set('grant_type', 'ig_exchange_token');
  longUrl.searchParams.set('client_secret', cfg.appSecret);
  longUrl.searchParams.set('access_token', shortJson.access_token);

  const longRes = await fetchFn(longUrl.toString(), { method: 'GET' });
  const longJson = (await longRes.json().catch(() => ({}))) as {
    access_token?: string;
    token_type?: string;
    expires_in?: number;
  };

  const upgraded = Boolean(longRes.ok && longJson.access_token);
  const accessToken = upgraded ? longJson.access_token! : shortJson.access_token;
  const expiresIn = upgraded ? longJson.expires_in : 3600;

  return {
    accessToken,
    userId: shortJson.user_id !== undefined ? String(shortJson.user_id) : undefined,
    permissions: parsedPerms,
    expiresIn,
    expiresAt: typeof expiresIn === 'number' ? new Date(Date.now() + expiresIn * 1000).toISOString() : undefined,
    isLongLived: upgraded,
  };
}

/**
 * Official Instagram Login long-lived token refresh endpoint (`ig_refresh_token`).
 * Tokens must be at least 24 hours old and not yet expired.
 */
export async function refreshInstagramLoginLongLivedToken(
  longLivedToken: string,
  fetchFn: typeof fetch = fetch
): Promise<{ accessToken: string; expiresIn?: number; expiresAt?: string }> {
  const url = new URL(`${INSTAGRAM_GRAPH_BASE}/refresh_access_token`);
  url.searchParams.set('grant_type', 'ig_refresh_token');
  url.searchParams.set('access_token', longLivedToken);

  const res = await fetchFn(url.toString(), { method: 'GET' });
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: { message?: string };
  };
  if (!res.ok || !json.access_token) {
    throw new Error(json.error?.message || `Instagram Login token refresh failed (HTTP ${res.status}).`);
  }
  return {
    accessToken: json.access_token,
    expiresIn: json.expires_in,
    expiresAt:
      typeof json.expires_in === 'number' ? new Date(Date.now() + json.expires_in * 1000).toISOString() : undefined,
  };
}

export interface TikTokTokenResult {
  accessToken: string;
  refreshToken?: string;
  openId?: string;
  scope: string;
  expiresIn?: number;
  expiresAt?: string;
  refreshExpiresIn?: number;
  refreshExpiresAt?: string;
}

interface TikTokRawTokenResponse {
  access_token?: string;
  refresh_token?: string;
  open_id?: string;
  scope?: string;
  expires_in?: number;
  refresh_expires_in?: number;
  error_description?: string;
  error?: string | { code?: string; message?: string };
  data?: {
    access_token?: string;
    refresh_token?: string;
    open_id?: string;
    scope?: string;
    expires_in?: number;
    refresh_expires_in?: number;
  };
}

function parseTikTokTokenResponse(json: TikTokRawTokenResponse, status: number, fallbackLabel: string): TikTokTokenResult {
  const payload = json.access_token ? json : json.data;
  if (!payload?.access_token) {
    const errMsg =
      json.error_description ||
      (typeof json.error === 'string' ? json.error : json.error?.message) ||
      `${fallbackLabel} (HTTP ${status}).`;
    throw new Error(errMsg);
  }
  const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : undefined;
  const refreshExpiresIn =
    typeof payload.refresh_expires_in === 'number' ? payload.refresh_expires_in : undefined;
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    openId: payload.open_id,
    scope: payload.scope || '',
    expiresIn,
    expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : undefined,
    refreshExpiresIn,
    refreshExpiresAt: refreshExpiresIn ? new Date(Date.now() + refreshExpiresIn * 1000).toISOString() : undefined,
  };
}

export async function exchangeTikTokCodeForTokens(
  code: string,
  redirectUri: string,
  codeVerifier?: string,
  fetchFn: typeof fetch = fetch
): Promise<TikTokTokenResult> {
  const cfg = getTikTokConfig();
  if (!cfg.clientKey || !cfg.clientSecret) {
    throw new Error('TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are required.');
  }

  const body = new URLSearchParams();
  body.set('client_key', cfg.clientKey);
  body.set('client_secret', cfg.clientSecret);
  body.set('code', code);
  body.set('grant_type', 'authorization_code');
  body.set('redirect_uri', redirectUri);
  if (codeVerifier) body.set('code_verifier', codeVerifier);

  const res = await fetchFn(`${TIKTOK_API_BASE}/v2/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = (await res.json().catch(() => ({}))) as TikTokRawTokenResponse;
  if (!res.ok) {
    throw new Error(
      json.error_description ||
        (typeof json.error === 'string' ? json.error : json.error?.message) ||
        `TikTok token exchange failed (HTTP ${res.status}).`
    );
  }
  return parseTikTokTokenResponse(json, res.status, 'TikTok token exchange failed');
}

export async function refreshTikTokAccessToken(
  refreshToken: string,
  fetchFn: typeof fetch = fetch
): Promise<TikTokTokenResult> {
  const cfg = getTikTokConfig();
  if (!cfg.clientKey || !cfg.clientSecret) {
    throw new Error('TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are required.');
  }

  const body = new URLSearchParams();
  body.set('client_key', cfg.clientKey);
  body.set('client_secret', cfg.clientSecret);
  body.set('grant_type', 'refresh_token');
  body.set('refresh_token', refreshToken);

  const res = await fetchFn(`${TIKTOK_API_BASE}/v2/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = (await res.json().catch(() => ({}))) as TikTokRawTokenResponse;
  if (!res.ok) {
    throw new Error(
      json.error_description ||
        (typeof json.error === 'string' ? json.error : json.error?.message) ||
        `TikTok token refresh failed (HTTP ${res.status}).`
    );
  }
  const parsed = parseTikTokTokenResponse(json, res.status, 'TikTok token refresh failed');
  return {
    ...parsed,
    refreshToken: parsed.refreshToken || refreshToken,
  };
}

export interface TikTokAdvertiserTokenResult {
  accessToken: string;
  advertiserIds: string[];
  scopes: string[];
  tokenType?: string;
}

interface TikTokBusinessAdvertiserTokenRaw {
  code?: number;
  message?: string;
  request_id?: string;
  data?: {
    access_token?: string;
    advertiser_ids?: Array<string | number>;
    advertiser_id?: string | number;
    scope?: Array<string | number> | string;
    token_type?: string;
  };
}

function normalizeTikTokBusinessScopes(raw: Array<string | number> | string | undefined): string[] {
  if (Array.isArray(raw)) {
    return raw.map((s) => String(s).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * TikTok for Business — Flow 1: Advertiser Authorization token exchange.
 * POST https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/
 */
export async function exchangeTikTokAdvertiserCodeForToken(
  authCode: string,
  fetchFn: typeof fetch = fetch
): Promise<TikTokAdvertiserTokenResult> {
  const cfg = getTikTokBusinessConfig();
  if (!cfg.appId || !cfg.appSecret) {
    throw new Error('TIKTOK_BUSINESS_APP_ID and TIKTOK_BUSINESS_APP_SECRET are required.');
  }

  const res = await fetchFn(`${TIKTOK_BUSINESS_API_BASE}/open_api/v1.3/oauth2/access_token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      app_id: cfg.appId,
      secret: cfg.appSecret,
      auth_code: authCode,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as TikTokBusinessAdvertiserTokenRaw;
  if (!res.ok || (typeof json.code === 'number' && json.code !== 0) || !json.data?.access_token) {
    throw new Error(
      json.message || `TikTok Advertiser token exchange failed (HTTP ${res.status}).`
    );
  }

  const advertiserIds = Array.isArray(json.data.advertiser_ids)
    ? json.data.advertiser_ids.map((id) => String(id).trim()).filter(Boolean)
    : json.data.advertiser_id !== undefined
      ? [String(json.data.advertiser_id).trim()].filter(Boolean)
      : [];

  return {
    accessToken: json.data.access_token,
    advertiserIds,
    scopes: normalizeTikTokBusinessScopes(json.data.scope),
    tokenType: json.data.token_type || 'Bearer',
  };
}

export interface TikTokAccountHolderTokenResult {
  accessToken: string;
  refreshToken?: string;
  openId?: string;
  scope: string;
  scopes: string[];
  expiresIn?: number;
  expiresAt?: string;
  refreshExpiresIn?: number;
  refreshExpiresAt?: string;
  tokenType?: string;
}

interface TikTokBusinessUserTokenRaw {
  code?: number;
  message?: string;
  request_id?: string;
  error?: string | { code?: string; message?: string };
  error_description?: string;
  access_token?: string;
  refresh_token?: string;
  open_id?: string;
  creator_id?: string;
  scope?: string | Array<string | number>;
  expires_in?: number;
  refresh_token_expires_in?: number;
  refresh_expires_in?: number;
  token_type?: string;
  data?: {
    access_token?: string;
    refresh_token?: string;
    open_id?: string;
    creator_id?: string;
    scope?: string | Array<string | number>;
    expires_in?: number;
    refresh_token_expires_in?: number;
    refresh_expires_in?: number;
    token_type?: string;
  };
}

function parseTikTokAccountHolderTokenResponse(
  json: TikTokBusinessUserTokenRaw,
  status: number,
  fallbackLabel: string
): TikTokAccountHolderTokenResult {
  if (typeof json.code === 'number' && json.code !== 0) {
    throw new Error(json.message || `${fallbackLabel} (code ${json.code}).`);
  }
  const payload = json.data?.access_token ? json.data : json.access_token ? json : undefined;
  if (!payload?.access_token) {
    const errMsg =
      json.message ||
      json.error_description ||
      (typeof json.error === 'string' ? json.error : json.error?.message) ||
      `${fallbackLabel} (HTTP ${status}).`;
    throw new Error(errMsg);
  }
  const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : undefined;
  const refreshExpiresIn =
    typeof payload.refresh_token_expires_in === 'number'
      ? payload.refresh_token_expires_in
      : typeof payload.refresh_expires_in === 'number'
        ? payload.refresh_expires_in
        : undefined;
  const scopes = normalizeTikTokBusinessScopes(payload.scope);
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    openId: payload.open_id || payload.creator_id,
    scope: scopes.join(','),
    scopes,
    expiresIn,
    expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : undefined,
    refreshExpiresIn,
    refreshExpiresAt: refreshExpiresIn ? new Date(Date.now() + refreshExpiresIn * 1000).toISOString() : undefined,
    tokenType: payload.token_type || 'Bearer',
  };
}

/**
 * TikTok for Business — Flow 2: TikTok Account Holder (Organic Account) token exchange.
 * POST https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/
 */
export async function exchangeTikTokAccountHolderCodeForTokens(
  authCode: string,
  redirectUri: string,
  fetchFn: typeof fetch = fetch
): Promise<TikTokAccountHolderTokenResult> {
  const cfg = getTikTokBusinessConfig();
  if (!cfg.appId || !cfg.appSecret) {
    throw new Error('TIKTOK_BUSINESS_APP_ID and TIKTOK_BUSINESS_APP_SECRET are required.');
  }

  const res = await fetchFn(`${TIKTOK_BUSINESS_API_BASE}/open_api/v1.3/tt_user/oauth2/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: cfg.appId,
      client_secret: cfg.appSecret,
      grant_type: 'authorization_code',
      auth_code: authCode,
      redirect_uri: redirectUri,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as TikTokBusinessUserTokenRaw;
  if (!res.ok) {
    throw new Error(
      json.message ||
        json.error_description ||
        (typeof json.error === 'string' ? json.error : json.error?.message) ||
        `TikTok Account Holder token exchange failed (HTTP ${res.status}).`
    );
  }
  return parseTikTokAccountHolderTokenResponse(
    json,
    res.status,
    'TikTok Account Holder token exchange failed'
  );
}

/**
 * TikTok for Business — Flow 2: Refresh an organic TikTok Account Holder token.
 * POST https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/refresh_token/
 */
export async function refreshTikTokAccountHolderAccessToken(
  refreshToken: string,
  fetchFn: typeof fetch = fetch
): Promise<TikTokAccountHolderTokenResult> {
  const cfg = getTikTokBusinessConfig();
  if (!cfg.appId || !cfg.appSecret) {
    throw new Error('TIKTOK_BUSINESS_APP_ID and TIKTOK_BUSINESS_APP_SECRET are required.');
  }

  const res = await fetchFn(`${TIKTOK_BUSINESS_API_BASE}/open_api/v1.3/tt_user/oauth2/refresh_token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: cfg.appId,
      client_secret: cfg.appSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as TikTokBusinessUserTokenRaw;
  if (!res.ok) {
    throw new Error(
      json.message ||
        json.error_description ||
        (typeof json.error === 'string' ? json.error : json.error?.message) ||
        `TikTok Account Holder token refresh failed (HTTP ${res.status}).`
    );
  }
  const parsed = parseTikTokAccountHolderTokenResponse(
    json,
    res.status,
    'TikTok Account Holder token refresh failed'
  );
  return {
    ...parsed,
    refreshToken: parsed.refreshToken || refreshToken,
  };
}

// ==================== YOUTUBE (GOOGLE OAUTH 2.0) ====================

export interface YouTubeTokenResult {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  scope: string;
  tokenType?: string;
}

export function buildYouTubeAuthorizeUrl(
  state: string,
  codeChallenge: string,
  includeOptionalScopes = true
): { ok: true; url: string; redirectUri: string; scopes: string[]; scopeTier: SocialOAuthScopeTier } | { ok: false; error: string } {
  const cfg = getYouTubeConfig();
  const missing: string[] = [];
  if (!cfg.clientId) missing.push('YOUTUBE_CLIENT_ID');
  if (!cfg.clientSecret) missing.push('YOUTUBE_CLIENT_SECRET');
  if (!cfg.redirectUri) missing.push('YOUTUBE_REDIRECT_URI');
  if (missing.length > 0) {
    return {
      ok: false,
      error: `YouTube OAuth is not configured. Missing: ${missing.join(', ')}.`,
    };
  }
  if (cfg.redirectUri.includes('?') || cfg.redirectUri.includes('#')) {
    return {
      ok: false,
      error: 'YOUTUBE_REDIRECT_URI must be an absolute static URL with no query parameters or fragments.',
    };
  }
  if (process.env['NODE_ENV'] === 'production' && !cfg.redirectUri.startsWith('https://')) {
    return {
      ok: false,
      error: 'YOUTUBE_REDIRECT_URI must use https:// in production.',
    };
  }

  const scopeList = getScopesForOAuthFlow('youtube', includeOptionalScopes);
  const url = new URL(YOUTUBE_OAUTH_BASE);
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scopeList.join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent select_account');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return {
    ok: true,
    url: url.toString(),
    redirectUri: cfg.redirectUri,
    scopes: scopeList,
    scopeTier: includeOptionalScopes ? 'full' : 'required_only',
  };
}

export async function exchangeYouTubeCodeForTokens(
  code: string,
  codeVerifier: string | undefined,
  redirectUri: string,
  fetchFn: typeof fetch = fetch
): Promise<YouTubeTokenResult> {
  const cfg = getYouTubeConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error('YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET are required.');
  }

  const body = new URLSearchParams();
  body.set('client_id', cfg.clientId);
  body.set('client_secret', cfg.clientSecret);
  body.set('code', code);
  body.set('grant_type', 'authorization_code');
  body.set('redirect_uri', redirectUri);
  if (codeVerifier) {
    body.set('code_verifier', codeVerifier);
  }

  const res = await fetchFn(YOUTUBE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !json.access_token) {
    throw new Error(
      json.error_description || json.error || `YouTube OAuth token exchange failed (HTTP ${res.status}).`
    );
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt:
      typeof json.expires_in === 'number' && json.expires_in > 0
        ? new Date(Date.now() + json.expires_in * 1000).toISOString()
        : undefined,
    scope: json.scope || '',
    tokenType: json.token_type,
  };
}

export async function refreshYouTubeAccessToken(
  refreshToken: string,
  fetchFn: typeof fetch = fetch
): Promise<YouTubeTokenResult> {
  const cfg = getYouTubeConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error('YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET are required.');
  }

  const body = new URLSearchParams();
  body.set('client_id', cfg.clientId);
  body.set('client_secret', cfg.clientSecret);
  body.set('refresh_token', refreshToken);
  body.set('grant_type', 'refresh_token');

  const res = await fetchFn(YOUTUBE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !json.access_token) {
    throw new Error(
      json.error_description || json.error || `YouTube access token refresh failed (HTTP ${res.status}).`
    );
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token || refreshToken,
    expiresAt:
      typeof json.expires_in === 'number' && json.expires_in > 0
        ? new Date(Date.now() + json.expires_in * 1000).toISOString()
        : undefined,
    scope: json.scope || '',
    tokenType: json.token_type,
  };
}

/**
 * Revokes an access or refresh token with Google's official OAuth revocation endpoint.
 * Best-effort: returns `{ revoked: true }` on 200 and `{ revoked: false, error }` otherwise.
 */
export async function revokeYouTubeToken(
  token: string,
  fetchFn: typeof fetch = fetch
): Promise<{ revoked: boolean; error?: string }> {
  try {
    const body = new URLSearchParams();
    body.set('token', token);
    const res = await fetchFn(YOUTUBE_REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (res.ok) return { revoked: true };
    const text = await res.text().catch(() => '');
    return { revoked: false, error: text || `HTTP ${res.status}` };
  } catch (err) {
    return { revoked: false, error: err instanceof Error ? err.message : 'Revocation network error' };
  }
}

export function renderSocialOAuthCallbackHtml(payload: {
  ok: boolean;
  platform: SocialPlatform;
  connectedCount?: number;
  pendingSelectionId?: string;
  pendingCount?: number;
  error?: string;
}): string {
  const msg = payload.ok
    ? {
        type: 'SOCIAL_OAUTH_SUCCESS',
        platform: payload.platform,
        connectedCount: payload.connectedCount ?? 0,
        ...(payload.pendingSelectionId ? { pendingSelectionId: payload.pendingSelectionId } : {}),
        ...(typeof payload.pendingCount === 'number' ? { pendingCount: payload.pendingCount } : {}),
      }
    : {
        type: 'SOCIAL_OAUTH_ERROR',
        platform: payload.platform,
        error: payload.error || 'Authentication failed.',
      };
  const safeJson = JSON.stringify(msg).replace(/</g, '\\u003c');
  const statusText = payload.ok
    ? payload.pendingSelectionId
      ? 'Pages discovered. Select which pages to activate in MARKA CRM. This window will close automatically.'
      : 'Account connected. This window will close automatically.'
    : 'Connection could not be completed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>MARKA CRM — Social OAuth</title></head>
  <body style="font-family:system-ui,sans-serif;background:#1c1b2e;color:#f3ead9;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">
    <div>
      <p style="font-size:15px;margin:0;">${statusText}</p>
    </div>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
  </body>
</html>`;
}
