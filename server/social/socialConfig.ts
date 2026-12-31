import { resolveEncryptionKey } from '../credentialCrypto.ts';
import type { SocialPlatform } from '../../src/types.ts';

/**
 * Social Media (Facebook Pages / Instagram Professional / TikTok) integration configuration.
 *
 * All endpoints are the official, documented OAuth/Graph endpoints:
 *  - Facebook Login (Web):   https://developers.facebook.com/docs/facebook-login/web
 *  - Graph API:              https://developers.facebook.com/docs/graph-api
 *  - Instagram Platform:     https://developers.facebook.com/docs/instagram-platform
 *  - TikTok Login Kit:       https://developers.tiktok.com/doc/login-kit-web
 *  - TikTok Display API:     https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info
 *
 * Nothing here uses unofficial endpoints, scraping, or browser-session emulation.
 */

export const META_GRAPH_BASE = 'https://graph.facebook.com';
export const META_OAUTH_DIALOG_BASE = 'https://www.facebook.com';
export const INSTAGRAM_OAUTH_BASE = 'https://www.instagram.com';
export const INSTAGRAM_API_BASE = 'https://api.instagram.com';
export const INSTAGRAM_GRAPH_BASE = 'https://graph.instagram.com';
export const TIKTOK_AUTH_BASE = 'https://www.tiktok.com';
export const TIKTOK_API_BASE = 'https://open.tiktokapis.com';
export const TIKTOK_BUSINESS_AUTH_BASE = 'https://business-api.tiktok.com';
export const TIKTOK_BUSINESS_API_BASE = 'https://business-api.tiktok.com';
export const YOUTUBE_OAUTH_BASE = 'https://accounts.google.com/o/oauth2/v2/auth';
export const YOUTUBE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const YOUTUBE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
export const YOUTUBE_UPLOAD_BASE = 'https://www.googleapis.com/upload/youtube/v3';
export const YOUTUBE_ANALYTICS_BASE = 'https://youtubeanalytics.googleapis.com/v2';

function env(name: string): string {
  return (process.env[name] || '').trim();
}

function appBaseUrl(): string {
  return (env('PUBLIC_APP_URL') || env('APP_URL') || '').trim().replace(/\/+$/, '');
}

export function buildSocialWebhookBaseUrl(): string | undefined {
  const base = appBaseUrl();
  return base ? `${base}/api/v1/webhooks/social` : undefined;
}

export interface MetaConfig {
  appId: string;
  appSecret: string;
  graphVersion: string;
  /** Exact redirect URIs configured in the Meta App dashboard → Facebook Login → Settings. */
  facebookRedirectUri: string;
  instagramRedirectUri: string;
  webhookVerifyToken: string;
  stateSecret: string;
}

export function getMetaConfig(): MetaConfig {
  const base = appBaseUrl();
  return {
    appId: env('META_APP_ID'),
    appSecret: env('META_APP_SECRET'),
    graphVersion: env('META_GRAPH_VERSION') || 'v23.0',
    facebookRedirectUri: env('META_FACEBOOK_REDIRECT_URI') || (base ? `${base}/api/v1/social/oauth/callback/facebook` : ''),
    instagramRedirectUri: env('META_INSTAGRAM_REDIRECT_URI') || (base ? `${base}/api/v1/social/oauth/callback/instagram` : ''),
    webhookVerifyToken: env('META_WEBHOOK_VERIFY_TOKEN'),
    stateSecret: env('SOCIAL_STATE_SECRET') || env('GHL_STATE_SECRET') || env('AUTH_SESSION_SECRET'),
  };
}

/**
 * Independent Instagram API with Instagram Login configuration.
 * Uses INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET (from Meta App → Instagram → API setup with Instagram login).
 * Never shares Facebook Login scopes or Page tokens.
 */
export interface InstagramLoginConfig {
  appId: string;
  appSecret: string;
  graphVersion: string;
  redirectUri: string;
  webhookVerifyToken: string;
  stateSecret: string;
}

export function getInstagramLoginConfig(): InstagramLoginConfig {
  const base = appBaseUrl();
  return {
    appId: env('INSTAGRAM_APP_ID'),
    appSecret: env('INSTAGRAM_APP_SECRET'),
    graphVersion: env('META_GRAPH_VERSION') || 'v23.0',
    redirectUri:
      env('INSTAGRAM_REDIRECT_URI') ||
      (base ? `${base}/api/v1/social/oauth/callback/instagram_login` : ''),
    webhookVerifyToken: env('META_WEBHOOK_VERIFY_TOKEN'),
    stateSecret: env('SOCIAL_STATE_SECRET') || env('GHL_STATE_SECRET') || env('AUTH_SESSION_SECRET'),
  };
}

export interface TikTokConfig {
  clientKey: string;
  clientSecret: string;
  redirectUri: string;
  stateSecret: string;
}

export function getTikTokConfig(): TikTokConfig {
  const base = appBaseUrl();
  return {
    clientKey: env('TIKTOK_CLIENT_KEY'),
    clientSecret: env('TIKTOK_CLIENT_SECRET'),
    redirectUri: env('TIKTOK_REDIRECT_URI') || (base ? `${base}/api/v1/social/oauth/callback/tiktok` : ''),
    stateSecret: env('SOCIAL_STATE_SECRET') || env('GHL_STATE_SECRET') || env('AUTH_SESSION_SECRET'),
  };
}

/**
 * TikTok for Business Developer App configuration (Business API v1.3).
 * Supports two separate OAuth authorization flows with dedicated callback routes:
 *  1) Advertiser Authorization        -> /api/v1/social/oauth/callback/tiktok_advertiser
 *     Token exchange: POST https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/
 *  2) TikTok Account Holder (Organic) -> /api/v1/social/oauth/callback/tiktok_account_holder
 *     Token exchange: POST https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/
 */
export interface TikTokBusinessConfig {
  appId: string;
  appSecret: string;
  advertiserRedirectUri: string;
  accountHolderRedirectUri: string;
  stateSecret: string;
}

export function getTikTokBusinessConfig(): TikTokBusinessConfig {
  const base = appBaseUrl();
  return {
    appId: env('TIKTOK_BUSINESS_APP_ID'),
    appSecret: env('TIKTOK_BUSINESS_APP_SECRET'),
    advertiserRedirectUri:
      env('TIKTOK_ADVERTISER_REDIRECT_URI') ||
      (base ? `${base}/api/v1/social/oauth/callback/tiktok_advertiser` : ''),
    accountHolderRedirectUri:
      env('TIKTOK_ACCOUNT_HOLDER_REDIRECT_URI') ||
      (base ? `${base}/api/v1/social/oauth/callback/tiktok_account_holder` : ''),
    stateSecret: env('SOCIAL_STATE_SECRET') || env('GHL_STATE_SECRET') || env('AUTH_SESSION_SECRET'),
  };
}

export interface YouTubeConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  stateSecret: string;
}

export function getYouTubeConfig(): YouTubeConfig {
  const base = appBaseUrl();
  return {
    clientId: env('YOUTUBE_CLIENT_ID') || env('GOOGLE_CLIENT_ID'),
    clientSecret: env('YOUTUBE_CLIENT_SECRET') || env('GOOGLE_CLIENT_SECRET'),
    redirectUri:
      env('YOUTUBE_REDIRECT_URI') ||
      (base ? `${base}/api/v1/social/oauth/callback/youtube` : ''),
    stateSecret: env('SOCIAL_STATE_SECRET') || env('GHL_STATE_SECRET') || env('AUTH_SESSION_SECRET'),
  };
}

export function isMetaConfigured(): boolean {
  const cfg = getMetaConfig();
  return Boolean(cfg.appId && cfg.appSecret);
}

export function isInstagramLoginConfigured(): boolean {
  const cfg = getInstagramLoginConfig();
  return Boolean(cfg.appId && cfg.appSecret);
}

export function isTikTokConfigured(): boolean {
  const cfg = getTikTokConfig();
  return Boolean(cfg.clientKey && cfg.clientSecret);
}

export function isTikTokBusinessConfigured(): boolean {
  const cfg = getTikTokBusinessConfig();
  return Boolean(cfg.appId && cfg.appSecret);
}

export function isYouTubeConfigured(): boolean {
  const cfg = getYouTubeConfig();
  return Boolean(cfg.clientId && cfg.clientSecret);
}

export function isSocialPlatformConfigured(platform: SocialPlatform): boolean {
  if (platform === 'tiktok') return isTikTokConfigured();
  if (platform === 'youtube') return isYouTubeConfigured();
  return isMetaConfigured();
}

/** Dedicated social token key; falls back to the shared credential encryption key. */
export function resolveSocialTokenKey(): Buffer {
  const override = env('SOCIAL_TOKEN_ENCRYPTION_KEY');
  const key = override ? resolveEncryptionKey(override) : resolveEncryptionKey();
  if (!key) {
    throw new Error(
      'Social token encryption key is not configured. Set SOCIAL_TOKEN_ENCRYPTION_KEY or WA_AUTH_ENCRYPTION_KEY.'
    );
  }
  return key;
}

export function isSocialEncryptionConfigured(): boolean {
  try {
    resolveSocialTokenKey();
    return true;
  } catch {
    return false;
  }
}

export function getMissingInstagramLoginConfig(): string[] {
  const cfg = getInstagramLoginConfig();
  const missing: string[] = [];
  if (!cfg.appId) missing.push('INSTAGRAM_APP_ID');
  if (!cfg.appSecret) missing.push('INSTAGRAM_APP_SECRET');
  if (!cfg.redirectUri) missing.push('INSTAGRAM_REDIRECT_URI');
  return missing;
}

export function getMissingTikTokBusinessConfig(flow?: 'tiktok_advertiser' | 'tiktok_account_holder'): string[] {
  const cfg = getTikTokBusinessConfig();
  const missing: string[] = [];
  if (!cfg.appId) missing.push('TIKTOK_BUSINESS_APP_ID');
  if (!cfg.appSecret) missing.push('TIKTOK_BUSINESS_APP_SECRET');
  if ((!flow || flow === 'tiktok_advertiser') && !cfg.advertiserRedirectUri) {
    missing.push('TIKTOK_ADVERTISER_REDIRECT_URI');
  }
  if ((!flow || flow === 'tiktok_account_holder') && !cfg.accountHolderRedirectUri) {
    missing.push('TIKTOK_ACCOUNT_HOLDER_REDIRECT_URI');
  }
  return missing;
}

export function getMissingConfig(platform: SocialPlatform): string[] {
  const missing: string[] = [];
  if (platform === 'facebook' || platform === 'instagram') {
    const cfg = getMetaConfig();
    if (!cfg.appId) missing.push('META_APP_ID');
    if (!cfg.appSecret) missing.push('META_APP_SECRET');
    if (platform === 'facebook' && !cfg.facebookRedirectUri) missing.push('META_FACEBOOK_REDIRECT_URI');
    if (platform === 'instagram' && !cfg.instagramRedirectUri) missing.push('META_INSTAGRAM_REDIRECT_URI');
  } else if (platform === 'youtube') {
    const cfg = getYouTubeConfig();
    if (!cfg.clientId) missing.push('YOUTUBE_CLIENT_ID');
    if (!cfg.clientSecret) missing.push('YOUTUBE_CLIENT_SECRET');
    if (!cfg.redirectUri) missing.push('YOUTUBE_REDIRECT_URI');
  } else {
    const cfg = getTikTokConfig();
    if (!cfg.clientKey) missing.push('TIKTOK_CLIENT_KEY');
    if (!cfg.clientSecret) missing.push('TIKTOK_CLIENT_SECRET');
    if (!cfg.redirectUri) missing.push('TIKTOK_REDIRECT_URI');
  }
  return missing;
}
