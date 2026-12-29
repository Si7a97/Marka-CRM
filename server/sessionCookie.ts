import type { Request, Response } from 'express';

/**
 * Shared HTTPS detection, CHIPS-compatible session cookie serialization,
 * Express trust-proxy parsing, and CSP frame-ancestors helpers for embedding
 * Marka CRM inside GoHighLevel Marketplace Custom Pages.
 */

export const SESSION_COOKIE_NAME = 'ar_session';
export const SESSION_COOKIE_PATH = '/api/v1';

export const DEFAULT_FRAME_ANCESTORS = [
  "'self'",
  'https://app.gohighlevel.com',
  'https://*.gohighlevel.com',
  'https://*.leadconnectorhq.com',
  'https://*.msgsndr.com',
  'https://*.highlevel.com',
] as const;

const NAMED_TRUST_PROXIES = new Set(['loopback', 'linklocal', 'uniquelocal']);

/**
 * Parses `TRUST_PROXY` safely without blindly enabling Express `trust proxy: true`.
 * Defaults to `1` (single reverse-proxy hop, matching Google Cloud Run's GFE).
 */
export function resolveTrustProxySetting(rawValue: string | undefined = process.env.TRUST_PROXY): boolean | number | string | string[] {
  const raw = (rawValue || '').trim();
  if (!raw) return 1;
  const lower = raw.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off') return false;
  if (lower === 'true' || lower === 'on') return 1;
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    return Math.min(Math.max(hops, 0), 5);
  }
  if (NAMED_TRUST_PROXIES.has(lower)) return lower;
  const entries = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => /^[a-zA-Z0-9.:/]+$/.test(item));
  return entries.length > 0 ? entries : 1;
}

/**
 * Determines whether the current request arrived over HTTPS.
 * Relies on Express `req.secure`, which honors the configured `trust proxy`
 * boundary instead of blindly trusting arbitrary client-supplied headers.
 */
export function isHttpsRequest(req: Pick<Request, 'secure'>): boolean {
  if (process.env.FORCE_SECURE_COOKIES === 'true') return true;
  return Boolean(req.secure);
}

/**
 * Builds the `Set-Cookie` header value for a Marka CRM session cookie.
 *
 * - HTTPS (including Cloud Run and GHL cross-site iframes):
 *   `HttpOnly; Path=/api/v1; Max-Age=<ttl>; SameSite=None; Secure; Partitioned`
 *   (CHIPS partitions the cookie per top-level site; older browsers safely ignore
 *   the unknown `Partitioned` attribute while retaining `SameSite=None; Secure`).
 * - Plain HTTP (local development only):
 *   `HttpOnly; Path=/api/v1; Max-Age=<ttl>; SameSite=Lax`
 */
export function buildSessionCookieHeader(token: string, maxAgeSec: number, isHttps: boolean): string {
  const safeMaxAge = Math.max(60, Math.floor(maxAgeSec));
  const flags = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    `Path=${SESSION_COOKIE_PATH}`,
    `Max-Age=${safeMaxAge}`,
    isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax',
  ];
  return flags.join('; ');
}

/**
 * Builds a matching cookie-clearing header so CHIPS-partitioned cookies are
 * reliably removed across browsers.
 */
export function buildClearSessionCookieHeader(isHttps: boolean): string {
  const flags = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    `Path=${SESSION_COOKIE_PATH}`,
    'Max-Age=0',
    isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax',
  ];
  return flags.join('; ');
}

export function setSessionCookie(req: Request, res: Response, token: string, ttlMs: number): void {
  const maxAgeSec = Math.max(60, Math.floor(ttlMs / 1000));
  res.setHeader('Set-Cookie', buildSessionCookieHeader(token, maxAgeSec, isHttpsRequest(req)));
}

export function clearSessionCookie(req: Request, res: Response): void {
  res.setHeader('Set-Cookie', buildClearSessionCookieHeader(isHttpsRequest(req)));
}

/**
 * Validates optional extra `https://` origins for `GHL_FRAME_ANCESTORS`.
 * Rejects wildcards (`*`), non-HTTPS schemes, paths, queries, and single-label wildcards.
 */
export function parseExtraFrameAncestors(rawValue: string | undefined = process.env.GHL_FRAME_ANCESTORS): string[] {
  const raw = (rawValue || '').trim();
  if (!raw) return [];
  const accepted: string[] = [];
  for (const token of raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)) {
    if (token === '*' || token.includes('..')) continue;
    if (!token.startsWith('https://')) continue;
    const hostPart = token.slice('https://'.length);
    if (!hostPart || hostPart.includes('/') || hostPart.includes('?') || hostPart.includes('#') || hostPart.includes('@')) {
      continue;
    }
    if (hostPart.startsWith('*.')) {
      const rest = hostPart.slice(2);
      const labels = rest.split('.').filter(Boolean);
      if (labels.length < 2 || rest.includes('*') || !/^[a-zA-Z0-9.-]+(?::\d+)?$/.test(rest)) {
        continue;
      }
      accepted.push(`https://*.${rest.toLowerCase()}`);
      continue;
    }
    if (hostPart.includes('*')) continue;
    try {
      const parsed = new URL(token);
      if (parsed.protocol === 'https:' && parsed.origin.toLowerCase() === token.toLowerCase()) {
        accepted.push(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore invalid origin entries.
    }
  }
  return Array.from(new Set(accepted));
}

export function buildFrameAncestorsCsp(rawExtra: string | undefined = process.env.GHL_FRAME_ANCESTORS): string {
  const combined = Array.from(new Set([...DEFAULT_FRAME_ANCESTORS, ...parseExtraFrameAncestors(rawExtra)]));
  return `frame-ancestors ${combined.join(' ')}`;
}
