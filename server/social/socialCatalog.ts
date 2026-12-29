import type { SocialPlatform } from '../../src/types.ts';

export type ScopeRequirement = 'standard' | 'app_review' | 'business_verification';

export interface SocialScopeDefinition {
  scope: string;
  label: string;
  required: boolean;
  requirement: ScopeRequirement;
}

/**
 * Permissions requested per platform.
 * `requirement` reflects Meta's App Review / Business Verification rules and
 * TikTok's app audit rules as documented for each product.
 */
export const SOCIAL_SCOPES: Record<SocialPlatform, SocialScopeDefinition[]> = {
  facebook: [
    { scope: 'public_profile', label: 'Basic profile', required: true, requirement: 'standard' },
    { scope: 'pages_show_list', label: 'List managed Pages', required: true, requirement: 'app_review' },
    { scope: 'pages_read_engagement', label: 'Read Page content', required: true, requirement: 'app_review' },
    { scope: 'pages_manage_metadata', label: 'Subscribe to Page webhooks', required: true, requirement: 'app_review' },
    { scope: 'pages_messaging', label: 'Page Messenger conversations', required: false, requirement: 'app_review' },
    { scope: 'pages_read_user_content', label: 'Read Page comments', required: false, requirement: 'app_review' },
    { scope: 'pages_manage_engagement', label: 'Reply to Page comments', required: false, requirement: 'app_review' },
    { scope: 'pages_manage_posts', label: 'Publish Page posts', required: false, requirement: 'app_review' },
    { scope: 'read_insights', label: 'Page insights', required: false, requirement: 'business_verification' },
    { scope: 'business_management', label: 'Business portfolio access', required: false, requirement: 'business_verification' },
  ],
  instagram: [
    { scope: 'public_profile', label: 'Basic profile', required: true, requirement: 'standard' },
    { scope: 'pages_show_list', label: 'List linked Pages', required: true, requirement: 'app_review' },
    { scope: 'pages_read_engagement', label: 'Read linked Page', required: true, requirement: 'app_review' },
    { scope: 'instagram_basic', label: 'Instagram professional profile', required: true, requirement: 'app_review' },
    { scope: 'instagram_manage_messages', label: 'Instagram direct messages', required: false, requirement: 'app_review' },
    { scope: 'instagram_manage_comments', label: 'Read & reply to comments', required: false, requirement: 'app_review' },
    { scope: 'instagram_content_publish', label: 'Publish media', required: false, requirement: 'app_review' },
    { scope: 'instagram_manage_insights', label: 'Instagram insights', required: false, requirement: 'app_review' },
    { scope: 'business_management', label: 'Business portfolio access', required: false, requirement: 'business_verification' },
  ],
  tiktok: [
    { scope: 'user.info.basic', label: 'Basic profile', required: true, requirement: 'standard' },
    { scope: 'user.info.profile', label: 'Profile details', required: false, requirement: 'standard' },
    { scope: 'user.info.stats', label: 'Follower & like counts', required: false, requirement: 'standard' },
    { scope: 'video.list', label: 'List published videos', required: false, requirement: 'standard' },
    { scope: 'video.publish', label: 'Direct video publishing', required: false, requirement: 'app_review' },
    { scope: 'video.upload', label: 'Upload video drafts', required: false, requirement: 'app_review' },
  ],
};

export function getRequestedScopes(platform: SocialPlatform, includeOptional: boolean): string[] {
  return SOCIAL_SCOPES[platform]
    .filter((s) => includeOptional || s.required)
    .map((s) => s.scope);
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
    insights: true,
    notes: [
      'Direct messages require pages_messaging + App Review and a subscribed Page webhook (field: messages).',
      'Comment reads/replies require pages_read_user_content / pages_manage_engagement.',
      'Insights require read_insights and Business Verification for advanced metrics.',
    ],
  },
  instagram: {
    authentication: true,
    webhooks: true,
    directMessages: true,
    comments: true,
    publishing: true,
    insights: true,
    notes: [
      'Only Instagram Professional (Business/Creator) accounts linked to a Facebook Page are discoverable via Facebook Login.',
      'Direct messages require instagram_manage_messages + App Review; the recipient must have messaged first (24h window rule).',
      'Content publishing uses the two-step /media container + /media_publish flow.',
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
      'TikTok Login Kit + Display API expose profile, stats and video listing only.',
      'TikTok does NOT expose direct messaging (inbox) or comment management to this app; no DM capability is simulated.',
      'Publishing requires video.publish / video.upload after an app audit.',
    ],
  },
};

export const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  tiktok: 'TikTok',
};

export const PLATFORM_DESCRIPTIONS: Record<SocialPlatform, string> = {
  facebook: 'Connect Facebook Pages to receive Messenger conversations, comments and Page insights.',
  instagram: 'Connect Instagram Professional accounts linked to a Facebook Page.',
  tiktok: 'Connect TikTok accounts for profile and video data via Login Kit.',
};

/**
 * Official scopes for the independent "Instagram API with Instagram Login" flow.
 * Legacy Facebook Login scopes (pages_*, instagram_basic, etc.) are intentionally excluded here.
 */
export const INSTAGRAM_LOGIN_SCOPES: SocialScopeDefinition[] = [
  { scope: 'instagram_business_basic', label: 'Instagram professional profile & media', required: true, requirement: 'app_review' },
  { scope: 'instagram_business_manage_messages', label: 'Instagram direct messages', required: false, requirement: 'app_review' },
  { scope: 'instagram_business_manage_comments', label: 'Read & reply to comments', required: false, requirement: 'app_review' },
  { scope: 'instagram_business_content_publish', label: 'Publish media & reels', required: false, requirement: 'app_review' },
  { scope: 'instagram_business_manage_insights', label: 'Instagram account & media insights', required: false, requirement: 'app_review' },
];

export function getInstagramLoginRequestedScopes(includeOptional: boolean): string[] {
  return INSTAGRAM_LOGIN_SCOPES.filter((s) => includeOptional || s.required).map((s) => s.scope);
}

export const INSTAGRAM_LOGIN_CAPABILITIES = {
  authentication: true,
  webhooks: true,
  directMessages: true,
  comments: true,
  publishing: true,
  insights: true,
  notes: [
    'Independent Instagram Login flow (graph.instagram.com) — does NOT require a linked Facebook Page or Page Access Token.',
    'Long-lived tokens last ~60 days and support official refresh via ig_refresh_token.',
    'Direct messages, comments, publishing, and insights require the corresponding instagram_business_* permissions and Meta App Review.',
  ],
};
