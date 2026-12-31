import type { SocialPlatform } from '../../src/types.ts';

export type ScopeRequirement = 'standard' | 'app_review' | 'business_verification';
export type SocialOAuthMode =
  | SocialPlatform
  | 'instagram_login'
  | 'tiktok_advertiser'
  | 'tiktok_account_holder';

export interface SocialScopeDefinition {
  scope: string;
  label: string;
  required: boolean;
  requirement: ScopeRequirement;
}

export interface UnsupportedScopeDefinition {
  scope: string;
  label: string;
  reason: string;
}

export interface OAuthScopeConfig {
  mode: SocialOAuthMode;
  required: SocialScopeDefinition[];
  optional: SocialScopeDefinition[];
  /** NEVER sent in OAuth Authorization URLs for this mode. */
  unsupported: UnsupportedScopeDefinition[];
}

/**
 * Explicit, separated OAuth scope configuration per login mode.
 *
 * - `required`: Needed for basic connection/discovery. Errors on these are never hidden.
 * - `optional`: Requested by default for messaging/comments/publishing/insights;
 *   if Meta rejects an optional scope as invalid, a single-shot fallback retries
 *   with `required` scopes only.
 * - `unsupported`: Explicitly blocked from ever being sent in the Authorization URL.
 */
export const OAUTH_SCOPE_CONFIGS: Record<SocialOAuthMode, OAuthScopeConfig> = {
  facebook: {
    mode: 'facebook',
    required: [
      { scope: 'public_profile', label: 'Basic profile', required: true, requirement: 'standard' },
      { scope: 'pages_show_list', label: 'List managed Pages', required: true, requirement: 'app_review' },
      { scope: 'pages_read_engagement', label: 'Read Page content & engagement', required: true, requirement: 'app_review' },
      { scope: 'pages_manage_metadata', label: 'Subscribe to Page webhooks', required: true, requirement: 'app_review' },
    ],
    optional: [
      { scope: 'pages_messaging', label: 'Page Messenger conversations', required: false, requirement: 'app_review' },
      { scope: 'pages_manage_engagement', label: 'Reply to Page comments', required: false, requirement: 'app_review' },
      { scope: 'pages_manage_posts', label: 'Publish Page posts', required: false, requirement: 'app_review' },
      { scope: 'business_management', label: 'Business portfolio access', required: false, requirement: 'business_verification' },
    ],
    unsupported: [
      {
        scope: 'pages_read_user_content',
        label: 'Read Page user content',
        reason:
          'Meta returned Invalid Scopes for this app configuration. Excluded from OAuth URLs; use pages_read_engagement for covered Page reads.',
      },
      {
        scope: 'read_insights',
        label: 'Legacy Page insights',
        reason:
          'Meta returned Invalid Scopes (legacy/unavailable in current Facebook Login Use Case). Excluded from OAuth URLs.',
      },
    ],
  },

  instagram: {
    mode: 'instagram',
    required: [
      { scope: 'public_profile', label: 'Basic profile', required: true, requirement: 'standard' },
      { scope: 'pages_show_list', label: 'List linked Pages', required: true, requirement: 'app_review' },
      { scope: 'pages_read_engagement', label: 'Read linked Page', required: true, requirement: 'app_review' },
      { scope: 'instagram_basic', label: 'Instagram professional profile', required: true, requirement: 'app_review' },
    ],
    optional: [
      { scope: 'instagram_manage_messages', label: 'Instagram direct messages', required: false, requirement: 'app_review' },
      { scope: 'instagram_manage_comments', label: 'Read & reply to comments', required: false, requirement: 'app_review' },
      { scope: 'instagram_content_publish', label: 'Publish media', required: false, requirement: 'app_review' },
      { scope: 'business_management', label: 'Business portfolio access', required: false, requirement: 'business_verification' },
    ],
    unsupported: [
      {
        scope: 'instagram_manage_insights',
        label: 'Instagram insights (Facebook Login)',
        reason:
          'Meta returned Invalid Scopes for the legacy Facebook Login Instagram flow in this app configuration. Excluded from OAuth URLs.',
      },
    ],
  },

  instagram_login: {
    mode: 'instagram_login',
    required: [
      {
        scope: 'instagram_business_basic',
        label: 'Instagram professional profile & media',
        required: true,
        requirement: 'app_review',
      },
    ],
    optional: [
      {
        scope: 'instagram_business_manage_messages',
        label: 'Instagram direct messages',
        required: false,
        requirement: 'app_review',
      },
      {
        scope: 'instagram_business_manage_comments',
        label: 'Read & reply to comments',
        required: false,
        requirement: 'app_review',
      },
      {
        scope: 'instagram_business_content_publish',
        label: 'Publish media & reels',
        required: false,
        requirement: 'app_review',
      },
      {
        scope: 'instagram_business_manage_insights',
        label: 'Instagram account & media insights',
        required: false,
        requirement: 'app_review',
      },
    ],
    unsupported: [
      { scope: 'instagram_basic', label: 'Legacy IG basic', reason: 'Legacy Facebook Login scope — forbidden in Instagram Login.' },
      { scope: 'instagram_manage_messages', label: 'Legacy IG messages', reason: 'Legacy Facebook Login scope — forbidden in Instagram Login.' },
      { scope: 'instagram_manage_comments', label: 'Legacy IG comments', reason: 'Legacy Facebook Login scope — forbidden in Instagram Login.' },
      { scope: 'instagram_content_publish', label: 'Legacy IG publish', reason: 'Legacy Facebook Login scope — forbidden in Instagram Login.' },
      { scope: 'instagram_manage_insights', label: 'Legacy IG insights', reason: 'Legacy Facebook Login scope — forbidden in Instagram Login.' },
      { scope: 'pages_show_list', label: 'Facebook Pages list', reason: 'Facebook Login scope — forbidden in Instagram Login.' },
      { scope: 'pages_read_engagement', label: 'Facebook Page read', reason: 'Facebook Login scope — forbidden in Instagram Login.' },
      { scope: 'pages_manage_metadata', label: 'Facebook Page metadata', reason: 'Facebook Login scope — forbidden in Instagram Login.' },
      { scope: 'pages_messaging', label: 'Facebook Messenger', reason: 'Facebook Login scope — forbidden in Instagram Login.' },
      { scope: 'pages_read_user_content', label: 'Facebook Page user content', reason: 'Unsupported legacy Facebook Login scope.' },
      { scope: 'pages_manage_engagement', label: 'Facebook Page engagement', reason: 'Facebook Login scope — forbidden in Instagram Login.' },
      { scope: 'pages_manage_posts', label: 'Facebook Page posts', reason: 'Facebook Login scope — forbidden in Instagram Login.' },
      { scope: 'read_insights', label: 'Legacy Page insights', reason: 'Unsupported legacy Facebook Login scope.' },
      { scope: 'business_management', label: 'Business portfolio', reason: 'Facebook Login scope — forbidden in Instagram Login.' },
    ],
  },

  tiktok: {
    mode: 'tiktok',
    required: [
      { scope: 'user.info.basic', label: 'Basic profile', required: true, requirement: 'standard' },
    ],
    optional: [
      { scope: 'user.info.profile', label: 'Profile details', required: false, requirement: 'standard' },
      { scope: 'user.info.stats', label: 'Follower & like counts', required: false, requirement: 'standard' },
      { scope: 'video.list', label: 'List published videos', required: false, requirement: 'standard' },
      { scope: 'video.publish', label: 'Direct video publishing', required: false, requirement: 'app_review' },
      { scope: 'video.upload', label: 'Upload video drafts', required: false, requirement: 'app_review' },
    ],
    unsupported: [],
  },

  tiktok_advertiser: {
    mode: 'tiktok_advertiser',
    required: [
      {
        scope: 'advertiser.management',
        label: 'Advertiser account access (configured in TikTok for Business App)',
        required: true,
        requirement: 'app_review',
      },
    ],
    optional: [
      { scope: 'ad.reporting', label: 'Campaign reporting & insights', required: false, requirement: 'app_review' },
      { scope: 'lead.management', label: 'Lead generation & CRM sync', required: false, requirement: 'app_review' },
    ],
    unsupported: [],
  },

  tiktok_account_holder: {
    mode: 'tiktok_account_holder',
    required: [
      { scope: 'user.info.basic', label: 'Basic TikTok account profile', required: true, requirement: 'standard' },
    ],
    optional: [
      { scope: 'user.info.username', label: 'Account username & handle', required: false, requirement: 'standard' },
      { scope: 'user.info.stats', label: 'Follower, following & video stats', required: false, requirement: 'standard' },
      { scope: 'user.account.type', label: 'Business/Personal account type', required: false, requirement: 'standard' },
      { scope: 'video.list', label: 'List organic videos', required: false, requirement: 'standard' },
      { scope: 'video.publish', label: 'Publish organic videos', required: false, requirement: 'app_review' },
    ],
    unsupported: [],
  },

  youtube: {
    mode: 'youtube',
    required: [
      {
        scope: 'https://www.googleapis.com/auth/youtube.readonly',
        label: 'View YouTube channels, videos, and statistics',
        required: true,
        requirement: 'app_review',
      },
    ],
    optional: [
      {
        scope: 'https://www.googleapis.com/auth/youtube.upload',
        label: 'Upload videos, set thumbnails, and schedule publication',
        required: false,
        requirement: 'app_review',
      },
      {
        scope: 'https://www.googleapis.com/auth/youtube.force-ssl',
        label: 'Read, post, reply to, and moderate YouTube comments',
        required: false,
        requirement: 'app_review',
      },
      {
        scope: 'https://www.googleapis.com/auth/yt-analytics.readonly',
        label: 'Retrieve YouTube Analytics performance metrics',
        required: false,
        requirement: 'app_review',
      },
    ],
    unsupported: [],
  },
};

/**
 * Requestable (supported) scopes per platform — unsupported scopes are strictly excluded.
 */
export const SOCIAL_SCOPES: Record<SocialPlatform, SocialScopeDefinition[]> = {
  facebook: [...OAUTH_SCOPE_CONFIGS.facebook.required, ...OAUTH_SCOPE_CONFIGS.facebook.optional],
  instagram: [...OAUTH_SCOPE_CONFIGS.instagram.required, ...OAUTH_SCOPE_CONFIGS.instagram.optional],
  tiktok: [...OAUTH_SCOPE_CONFIGS.tiktok.required, ...OAUTH_SCOPE_CONFIGS.tiktok.optional],
  youtube: [...OAUTH_SCOPE_CONFIGS.youtube.required, ...OAUTH_SCOPE_CONFIGS.youtube.optional],
};

export const INSTAGRAM_LOGIN_SCOPES: SocialScopeDefinition[] = [
  ...OAUTH_SCOPE_CONFIGS.instagram_login.required,
  ...OAUTH_SCOPE_CONFIGS.instagram_login.optional,
];

export const TIKTOK_ADVERTISER_SCOPES: SocialScopeDefinition[] = [
  ...OAUTH_SCOPE_CONFIGS.tiktok_advertiser.required,
  ...OAUTH_SCOPE_CONFIGS.tiktok_advertiser.optional,
];

export const TIKTOK_ACCOUNT_HOLDER_SCOPES: SocialScopeDefinition[] = [
  ...OAUTH_SCOPE_CONFIGS.tiktok_account_holder.required,
  ...OAUTH_SCOPE_CONFIGS.tiktok_account_holder.optional,
];

/**
 * Returns the exact deduplicated list of scopes allowed for an OAuth Authorization URL.
 * Strictly strips every unsupported scope, and enforces `instagram_business_*` prefix
 * on the independent `instagram_login` flow.
 */
export function getScopesForOAuthFlow(
  mode: SocialOAuthMode,
  includeOptional: boolean
): string[] {
  const cfg = OAUTH_SCOPE_CONFIGS[mode];
  const blocked = new Set(cfg.unsupported.map((s) => s.scope));
  const candidates = includeOptional ? [...cfg.required, ...cfg.optional] : [...cfg.required];
  const out: string[] = [];
  const seen = new Set<string>();

  for (const item of candidates) {
    const scope = item.scope.trim();
    if (!scope || seen.has(scope) || blocked.has(scope)) continue;
    if (mode === 'instagram_login' && !scope.startsWith('instagram_business_')) continue;
    seen.add(scope);
    out.push(scope);
  }
  return out;
}

export function getRequestedScopes(platform: SocialPlatform, includeOptional: boolean): string[] {
  return getScopesForOAuthFlow(platform, includeOptional);
}

export function getInstagramLoginRequestedScopes(includeOptional: boolean): string[] {
  return getScopesForOAuthFlow('instagram_login', includeOptional);
}

/** Extracts scope names from Meta's "Invalid Scopes: a, b, c" error messages. */
export function parseInvalidScopesFromError(errorText: string): string[] {
  const match = errorText.match(/invalid\s+scopes?\s*:\s*([^\n;]+)/i);
  if (!match) return [];
  return match[1]
    .split(/[,\s]+/)
    .map((s) => s.trim().replace(/[.)]+$/, ''))
    .filter(Boolean);
}

/**
 * Decides whether a single-shot retry with required-only scopes is safe.
 * Never retries if any required scope is reported invalid (so required errors are never hidden).
 */
export function evaluateOptionalScopeFallback(
  mode: SocialOAuthMode,
  errorText: string
): { shouldFallback: boolean; offendingScopes: string[]; requiredConflicts: string[] } {
  const isInvalidScopeError =
    /invalid\s+scopes?/i.test(errorText) ||
    ((mode === 'tiktok' || mode === 'tiktok_account_holder') &&
      /invalid_scope|scope_not_authorized|scope_permission_missed/i.test(errorText));
  if (!isInvalidScopeError) {
    return { shouldFallback: false, offendingScopes: [], requiredConflicts: [] };
  }
  const offendingScopes = parseInvalidScopesFromError(errorText);
  const requiredSet = new Set(OAUTH_SCOPE_CONFIGS[mode].required.map((s) => s.scope));
  const requiredConflicts = offendingScopes.filter((s) => requiredSet.has(s));
  if (requiredConflicts.length > 0) {
    return { shouldFallback: false, offendingScopes, requiredConflicts };
  }
  return { shouldFallback: true, offendingScopes, requiredConflicts: [] };
}

/** Capability matrix derived from the official products that each API actually exposes. */
export const SOCIAL_CAPABILITIES: Record<SocialPlatform, {
  authentication: boolean;
  webhooks: boolean;
  directMessages: boolean;
  comments: boolean;
  publishing: boolean;
  insights: boolean;
  notes: string[];
}> = {
  facebook: {
    authentication: true,
    webhooks: true,
    directMessages: true,
    comments: true,
    publishing: true,
    insights: false,
    notes: [
      'Required connection scopes: public_profile, pages_show_list, pages_read_engagement, pages_manage_metadata.',
      'Optional scopes: pages_messaging, pages_manage_engagement, pages_manage_posts, business_management.',
      'pages_read_user_content and legacy read_insights are excluded because Meta rejected them as Invalid Scopes for this app configuration.',
    ],
  },
  instagram: {
    authentication: true,
    webhooks: true,
    directMessages: true,
    comments: true,
    publishing: true,
    insights: false,
    notes: [
      'Legacy Facebook Login flow — only Instagram Professional accounts linked to a Facebook Page are discoverable.',
      'Direct messages require instagram_manage_messages + App Review (24h messaging window).',
      'instagram_manage_insights is excluded from this legacy flow because Meta rejected it as Invalid Scopes.',
    ],
  },
  tiktok: {
    authentication: true,
    webhooks: true,
    directMessages: false,
    comments: false,
    publishing: true,
    insights: false,
    notes: [
      'TikTok Login Kit v2 + Display API expose profile, stats and video listing only (user.info.basic required; profile/stats/video scopes optional).',
      'TikTok does NOT expose direct messaging (inbox) or comment management to this app; no DM capability is simulated.',
      'Content Posting API supports videos and JPEG/WebP photo carousels via PULL_FROM_URL on a verified HTTPS domain; public direct posts require TikTok app audit (otherwise SELF_ONLY or draft).',
    ],
  },
  youtube: {
    authentication: true,
    webhooks: false,
    directMessages: false,
    comments: true,
    publishing: true,
    insights: true,
    notes: [
      'Official Google OAuth 2.0 + YouTube Data API v3 & YouTube Analytics API v2.',
      'Supports channel metadata, uploaded videos, resumable video uploads with native publishAt scheduling, custom thumbnails (requires verified YouTube channel), video analytics, and comment threads/replies/held-for-review moderation.',
      'YouTube Data API v3 does NOT support liking comments or direct messaging; those actions are disabled and never simulated.',
      'Unverified Google OAuth apps are restricted to private video uploads until Google API Services verification & YouTube upload audit are approved.',
    ],
  },
};

export const INSTAGRAM_LOGIN_CAPABILITIES = {
  authentication: true,
  webhooks: true,
  directMessages: true,
  comments: true,
  publishing: true,
  insights: true,
  notes: [
    'Independent Instagram Login flow (www.instagram.com / api.instagram.com / graph.instagram.com) — does NOT require a Facebook Page or Page Access Token.',
    'Requests ONLY instagram_business_* scopes; all legacy instagram_* and pages_* scopes are strictly blocked.',
    'Long-lived tokens last ~60 days and support official refresh via ig_refresh_token.',
  ],
};

export const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  youtube: 'YouTube',
};

export const PLATFORM_DESCRIPTIONS: Record<SocialPlatform, string> = {
  facebook: 'Connect Facebook Pages to receive Messenger conversations, comments and Page publishing.',
  instagram: 'Legacy: Connect Instagram Professional accounts linked to a Facebook Page.',
  tiktok: 'Connect TikTok accounts for profile and video data via Login Kit.',
  youtube: 'Connect YouTube channels via Google OAuth 2.0 for video uploads, scheduling, analytics, and comment management.',
};
