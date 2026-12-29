import crypto from 'node:crypto';
import { getGhlConfig, isGhlOAuthConfigured } from './ghlConfig.ts';
import { createGhlClient, GhlApiError, type GhlClient, type GhlTokenResponse } from './ghlClient.ts';
import {
  getDecryptedAccessToken,
  getDecryptedAgencyAccessToken,
  getDecryptedRefreshToken,
  getInstallation,
  getLocation,
  linkLocationToTenant,
  markLocationStatus,
  upsertAgencyInstallationConnection,
  upsertLocationConnection,
  type GhlLocationRecord,
} from './ghlStore.ts';

/**
 * GoHighLevel OAuth 2.0 (Authorization Code Grant) helpers.
 *
 * - State is HMAC-SHA256 signed and short-lived (15 minutes) so it cannot be
 *   forged or replayed; it binds the flow to the initiating Marka CRM tenant.
 * - Tokens are encrypted at rest by ghlStore (AES-256-GCM) and never returned
 *   to API callers.
 */

const STATE_TTL_MS = 15 * 60 * 1000;

export interface GhlOAuthStatePayload {
  tenantId: string;
  userId: string;
  locationId?: string;
  returnTo?: 'settings' | 'inbox';
  nonce: string;
  exp: number;
}

function stateSecret(override?: string): string {
  const secret = (override || getGhlConfig().stateSecret || '').trim();
  if (!secret) {
    throw new Error(
      'GHL_STATE_SECRET (or AUTH_SESSION_SECRET) is not configured. Set GHL_STATE_SECRET to a 32+ character random secret and restart the server.'
    );
  }
  return secret;
}

function signState(body: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(body).digest('base64url');
}

export function createOAuthState(
  input: { tenantId: string; userId: string; locationId?: string; returnTo?: 'settings' | 'inbox' },
  secretOverride?: string
): string {
  const secret = stateSecret(secretOverride);
  const payload: GhlOAuthStatePayload = {
    tenantId: input.tenantId,
    userId: input.userId,
    locationId: input.locationId,
    ...(input.returnTo ? { returnTo: input.returnTo } : {}),
    nonce: crypto.randomBytes(12).toString('hex'),
    exp: Date.now() + STATE_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${signState(body, secret)}`;
}

export function verifyOAuthState(
  state: string | undefined | null,
  secretOverride?: string
): { ok: true; payload: GhlOAuthStatePayload } | { ok: false; error: string } {
  if (!state || typeof state !== 'string') return { ok: false, error: 'Missing OAuth state.' };
  const parts = state.split('.');
  if (parts.length !== 2) return { ok: false, error: 'Malformed OAuth state.' };
  const [body, signature] = parts;
  let secret: string;
  try {
    secret = stateSecret(secretOverride);
  } catch {
    return { ok: false, error: 'OAuth state validation is not configured.' };
  }
  const expected = signState(body, secret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'Invalid OAuth state signature.' };
  }
  let payload: GhlOAuthStatePayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as GhlOAuthStatePayload;
  } catch {
    return { ok: false, error: 'Malformed OAuth state payload.' };
  }
  if (!payload.tenantId || !payload.userId || typeof payload.exp !== 'number') {
    return { ok: false, error: 'Incomplete OAuth state payload.' };
  }
  if (payload.exp <= Date.now()) {
    return { ok: false, error: 'OAuth state has expired. Start the connection again.' };
  }
  return { ok: true, payload };
}

export function buildAuthorizeUrl(state: string): { ok: true; url: string } | { ok: false; error: string } {
  const cfg = getGhlConfig();
  const missing: string[] = [];
  if (!cfg.clientId) missing.push('GHL_CLIENT_ID');
  if (!cfg.clientSecret) missing.push('GHL_CLIENT_SECRET');
  if (!cfg.redirectUri) missing.push('GHL_REDIRECT_URI');
  if (missing.length > 0) {
    return {
      ok: false,
      error: `GoHighLevel OAuth is not configured. Set ${missing.join(', ')}.`,
    };
  }
  if (!isGhlOAuthConfigured(cfg)) {
    return {
      ok: false,
      error:
        'GHL_REDIRECT_URI must be a valid HTTPS URL in production and match the Marketplace Redirect URL exactly.',
    };
  }
  if (!cfg.scopes) {
    return {
      ok: false,
      error: 'GHL_SCOPES must contain at least one scope matching the Marketplace app configuration.',
    };
  }
  const params = new URLSearchParams({
    response_type: 'code',
    redirect_uri: cfg.redirectUri,
    client_id: cfg.clientId,
    scope: cfg.scopes,
    state,
  });
  if (cfg.versionId) {
    params.set('version_id', cfg.versionId);
  }
  return { ok: true, url: `${cfg.authUrl}?${params.toString()}` };
}

export interface GhlNormalizedTokenMeta {
  hasAccessToken: boolean;
  hasRefreshToken: boolean;
  hasExpiresIn: boolean;
  tokenType?: string;
  userType?: 'Location' | 'Company';
  hasLocationId: boolean;
  locationId?: string;
  hasCompanyId: boolean;
  companyId?: string;
  scopeNames: string[];
  responseKeys: string[];
}

function normalizeTokenFields(token: GhlTokenResponse) {
  const rawLocationId = token.locationId ?? token.location_id;
  const rawCompanyId = token.companyId ?? token.company_id;
  const rawUserType = token.userType ?? token.user_type;
  const locationId = typeof rawLocationId === 'string' && rawLocationId.trim() ? rawLocationId.trim() : undefined;
  const companyId = typeof rawCompanyId === 'string' && rawCompanyId.trim() ? rawCompanyId.trim() : undefined;
  const userType: 'Location' | 'Company' | undefined =
    rawUserType === 'Company' || rawUserType === 'Location'
      ? rawUserType
      : locationId
        ? 'Location'
        : companyId
          ? 'Company'
          : undefined;
  const scopeNames =
    typeof token.scope === 'string'
      ? token.scope
          .split(/\s+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  return {
    accessToken: typeof token.access_token === 'string' && token.access_token.trim() ? token.access_token.trim() : undefined,
    refreshToken: typeof token.refresh_token === 'string' && token.refresh_token.trim() ? token.refresh_token.trim() : undefined,
    expiresIn: typeof token.expires_in === 'number' ? token.expires_in : undefined,
    tokenType: typeof token.token_type === 'string' ? token.token_type : undefined,
    scope: typeof token.scope === 'string' ? token.scope : undefined,
    scopeNames,
    locationId,
    companyId,
    userType,
    userId: typeof (token.userId ?? token.user_id) === 'string' ? (token.userId ?? token.user_id)!.trim() : undefined,
  };
}

/** Returns strictly non-sensitive metadata (never tokens, secrets, or raw bodies). */
export function getSafeTokenMetadata(token: GhlTokenResponse): GhlNormalizedTokenMeta {
  const norm = normalizeTokenFields(token);
  return {
    hasAccessToken: Boolean(norm.accessToken),
    hasRefreshToken: Boolean(norm.refreshToken),
    hasExpiresIn: typeof norm.expiresIn === 'number',
    tokenType: norm.tokenType,
    userType: norm.userType,
    hasLocationId: Boolean(norm.locationId),
    locationId: norm.locationId,
    hasCompanyId: Boolean(norm.companyId),
    companyId: norm.companyId,
    scopeNames: norm.scopeNames,
    responseKeys: Object.keys(token || {}).filter((k) => !/token|secret/i.test(k)).sort(),
  };
}

function resolveGhlAppId(cfg = getGhlConfig()): string | undefined {
  const explicit = (process.env.GHL_APP_ID || '').trim();
  if (explicit) return explicit;
  const idx = cfg.clientId.indexOf('-');
  if (idx > 0) return cfg.clientId.slice(0, idx).trim();
  return undefined;
}

function assertLocationOwnershipAvailable(locationId: string, tenantId?: string): void {
  const existing = getLocation(locationId);
  if (tenantId && existing?.tenantId && existing.tenantId !== tenantId) {
    throw new GhlApiError('This GoHighLevel location is already linked to another workspace.', 409);
  }
}

async function finalizeLocationConnection(
  input: {
    locationId: string;
    companyId?: string;
    token: GhlTokenResponse;
    tenantId?: string;
  },
  client: GhlClient
): Promise<GhlExchangeResult> {
  const norm = normalizeTokenFields(input.token);
  if (!norm.accessToken) {
    throw new Error('GoHighLevel did not return an access token for the selected location.');
  }
  assertLocationOwnershipAvailable(input.locationId, input.tenantId);

  let locationName: string | undefined;
  try {
    const info = await client.getLocation(input.locationId, norm.accessToken);
    locationName = info?.name;
  } catch (err) {
    if (err instanceof GhlApiError && (err.status === 401 || err.status === 403)) {
      console.warn(
        `[GHL] Location metadata lookup was denied (${err.status}). Ensure the app requests locations.readonly.`
      );
    }
  }
  const location = upsertLocationConnection({
    locationId: input.locationId,
    companyId: input.companyId || norm.companyId,
    locationName,
    accessToken: norm.accessToken,
    refreshToken: norm.refreshToken,
    expiresInSeconds: norm.expiresIn,
    scope: norm.scope,
    ghlUserId: norm.userId,
    userType: 'Location',
    status: 'connected',
  });
  return { status: 'connected', location, token: input.token };
}

export type GhlExchangeResult =
  | {
      status?: 'connected';
      location: GhlLocationRecord;
      token: GhlTokenResponse;
    }
  | {
      status: 'location_selection_required';
      companyId: string;
      availableLocations: Array<{ locationId: string; name?: string }>;
      token: GhlTokenResponse;
    };

export async function exchangeCompanyTokenForLocation(
  input: { companyId: string; locationId: string; tenantId: string; linkedBy?: string },
  client: GhlClient = createGhlClient()
): Promise<{ ok: true; location: GhlLocationRecord } | { ok: false; status: number; error: string }> {
  const installation = getInstallation(input.companyId);
  if (!installation || installation.status !== 'active' || installation.tenantId !== input.tenantId) {
    return {
      ok: false,
      status: 404,
      error: 'No active GoHighLevel agency connection belongs to this workspace.',
    };
  }
  const agencyAccessToken = getDecryptedAgencyAccessToken(input.companyId, input.tenantId);
  if (!agencyAccessToken) {
    return {
      ok: false,
      status: 502,
      error: 'Stored GoHighLevel agency token is missing or unreadable. Reconnect GoHighLevel.',
    };
  }
  const existing = getLocation(input.locationId);
  if (existing?.tenantId && existing.tenantId !== input.tenantId) {
    return {
      ok: false,
      status: 409,
      error: 'This GoHighLevel location is already linked to another workspace.',
    };
  }
  try {
    const locToken = await client.getLocationAccessToken(input.companyId, input.locationId, agencyAccessToken);
    const meta = getSafeTokenMetadata(locToken);
    console.info('[GHL OAuth LocationToken]', JSON.stringify({ stage: 'company_to_location', ...meta }));
    const finalized = await finalizeLocationConnection(
      {
        locationId: meta.locationId || input.locationId,
        companyId: input.companyId,
        token: locToken,
        tenantId: input.tenantId,
      },
      client
    );
    if (finalized.status === 'location_selection_required') {
      return { ok: false, status: 502, error: 'GoHighLevel did not return a location-scoped access token.' };
    }
    const linked = linkLocationToTenant({
      locationId: finalized.location.locationId,
      tenantId: input.tenantId,
      linkedBy: input.linkedBy,
    });
    if (!linked.ok) {
      return { ok: false, status: linked.code === 'CONFLICT' ? 409 : 400, error: linked.error };
    }
    return { ok: true, location: linked.location };
  } catch (err) {
    if (err instanceof GhlApiError && err.status === 409) {
      return { ok: false, status: 409, error: err.message };
    }
    return {
      ok: false,
      status: 502,
      error: err instanceof Error ? err.message : 'Failed to exchange GoHighLevel location token.',
    };
  }
}

export async function exchangeCodeForLocation(
  input: { code: string; redirectUri: string; tenantId?: string; requestedLocationId?: string },
  client: GhlClient = createGhlClient()
): Promise<GhlExchangeResult> {
  const token = await client.exchangeAuthorizationCode(input.code, input.redirectUri);
  const norm = normalizeTokenFields(token);
  const meta = getSafeTokenMetadata(token);
  console.info('[GHL OAuth Token]', JSON.stringify({ stage: 'authorization_code', ...meta }));

  if (!norm.accessToken) {
    throw new Error('GoHighLevel did not return an access token.');
  }

  // Path 1: GoHighLevel returned a Location-scoped token directly.
  if (norm.locationId) {
    return finalizeLocationConnection(
      {
        locationId: norm.locationId,
        companyId: norm.companyId,
        token,
        tenantId: input.tenantId,
      },
      client
    );
  }

  // Path 2: GoHighLevel returned a Company/Agency-scoped token (no locationId yet).
  // Exchange it via the official live endpoint: POST /oauth/locationToken.
  if (norm.companyId && (norm.userType === 'Company' || !norm.locationId)) {
    const existingInst = getInstallation(norm.companyId);
    if (input.tenantId && existingInst?.tenantId && existingInst.tenantId !== input.tenantId) {
      throw new GhlApiError('This GoHighLevel agency is already connected to another workspace.', 409);
    }

    const explicitLocationId = input.requestedLocationId?.trim() || undefined;
    if (explicitLocationId) {
      assertLocationOwnershipAvailable(explicitLocationId, input.tenantId);
      const locToken = await client.getLocationAccessToken(norm.companyId, explicitLocationId, norm.accessToken);
      const locMeta = getSafeTokenMetadata(locToken);
      console.info('[GHL OAuth LocationToken]', JSON.stringify({ stage: 'explicit_location', ...locMeta }));
      return finalizeLocationConnection(
        {
          locationId: locMeta.locationId || explicitLocationId,
          companyId: norm.companyId,
          token: locToken,
          tenantId: input.tenantId,
        },
        client
      );
    }

    const appId = resolveGhlAppId(client.config);
    let installed: Array<{ locationId: string; name?: string }> = [];
    if (appId) {
      installed = await client.getInstalledLocations(norm.companyId, appId, norm.accessToken);
      console.info(
        '[GHL OAuth InstalledLocations]',
        JSON.stringify({ companyId: norm.companyId, count: installed.length })
      );
    }

    if (installed.length === 1) {
      const target = installed[0];
      assertLocationOwnershipAvailable(target.locationId, input.tenantId);
      const locToken = await client.getLocationAccessToken(norm.companyId, target.locationId, norm.accessToken);
      const locMeta = getSafeTokenMetadata(locToken);
      console.info('[GHL OAuth LocationToken]', JSON.stringify({ stage: 'single_installed_location', ...locMeta }));
      return finalizeLocationConnection(
        {
          locationId: locMeta.locationId || target.locationId,
          companyId: norm.companyId,
          token: locToken,
          tenantId: input.tenantId,
        },
        client
      );
    }

    if (installed.length > 1) {
      if (input.tenantId) {
        upsertAgencyInstallationConnection({
          companyId: norm.companyId,
          tenantId: input.tenantId,
          accessToken: norm.accessToken,
          refreshToken: norm.refreshToken,
          expiresInSeconds: norm.expiresIn,
          scope: norm.scope,
          pendingLocations: installed,
        });
      }
      return {
        status: 'location_selection_required',
        companyId: norm.companyId,
        availableLocations: installed,
        token,
      };
    }

    throw new Error(
      `GoHighLevel returned a Company-scoped token (${norm.companyId}) with no installed sub-account locationId. Ensure the app is installed in a sub-account and requests oauth.readonly and oauth.write if using an agency install.`
    );
  }

  throw new Error(
    `GoHighLevel did not return a location-scoped access token (userType=${meta.userType || 'unknown'}, hasLocationId=${meta.hasLocationId}, hasCompanyId=${meta.hasCompanyId}).`
  );
}

type RefreshResult = { ok: true; accessToken: string } | { ok: false; error: string };

/**
 * GoHighLevel rotates refresh tokens on use, so two concurrent refreshes for
 * the same location would race and one would fail with invalid_grant (marking
 * a healthy location needs_reauth). Coalesce in-flight refreshes per location.
 */
const inflightRefreshes = new Map<string, Promise<RefreshResult>>();

export function refreshLocationTokens(
  locationId: string,
  client: GhlClient = createGhlClient()
): Promise<RefreshResult> {
  const existing = inflightRefreshes.get(locationId);
  if (existing) return existing;
  const pending = doRefreshLocationTokens(locationId, client).finally(() => {
    if (inflightRefreshes.get(locationId) === pending) inflightRefreshes.delete(locationId);
  });
  inflightRefreshes.set(locationId, pending);
  return pending;
}

function doRefreshLocationTokens(locationId: string, client: GhlClient): Promise<RefreshResult> {
  const refreshToken = getDecryptedRefreshToken(locationId);
  if (!refreshToken) {
    markLocationStatus(locationId, 'needs_reauth', 'No refresh token stored. Reconnect GoHighLevel.');
    return Promise.resolve({ ok: false, error: 'No refresh token stored. Reconnect GoHighLevel.' });
  }
  return client
    .refreshAccessToken(refreshToken)
    .then((token) => {
      if (!token.access_token) {
        markLocationStatus(locationId, 'needs_reauth', 'GoHighLevel refresh returned no access token.');
        return { ok: false as const, error: 'GoHighLevel refresh returned no access token.' };
      }
      upsertLocationConnection({
        locationId,
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        expiresInSeconds: token.expires_in,
        scope: token.scope,
        status: 'connected',
      });
      const loc = getLocation(locationId);
      if (loc) loc.lastRefreshAt = new Date().toISOString();
      return { ok: true as const, accessToken: token.access_token };
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : 'GoHighLevel token refresh failed.';
      // Only an authorization failure invalidates the connection. A timeout or
      // 5xx is transient and must not force the location through re-consent.
      const isAuthFailure =
        err instanceof GhlApiError && (err.status === 400 || err.status === 401 || err.status === 403);
      if (isAuthFailure) {
        markLocationStatus(locationId, 'needs_reauth', message);
      }
      return { ok: false as const, error: message };
    });
}

/**
 * Returns a usable access token for a location, refreshing it when it is close
 * to expiry. Never throws; callers receive a structured failure.
 */
export async function ensureFreshAccessToken(
  locationId: string,
  options: { client?: GhlClient; forceRefresh?: boolean; skewMs?: number } = {}
): Promise<{ ok: true; accessToken: string } | { ok: false; error: string }> {
  const loc = getLocation(locationId);
  if (!loc) return { ok: false, error: 'GoHighLevel location is not connected.' };
  if (loc.status === 'unlinked') return { ok: false, error: 'GoHighLevel location connection was removed.' };
  if (loc.status === 'needs_reauth') {
    return { ok: false, error: loc.lastError || 'GoHighLevel connection needs to be re-authorized.' };
  }
  const skewMs = options.skewMs ?? 60_000;
  const expiresAt = loc.tokenExpiresAt ? Date.parse(loc.tokenExpiresAt) : 0;
  const needsRefresh = options.forceRefresh || !expiresAt || expiresAt - Date.now() < skewMs;
  if (!needsRefresh) {
    const token = getDecryptedAccessToken(locationId);
    if (token) return { ok: true, accessToken: token };
  }
  return refreshLocationTokens(locationId, options.client);
}

