import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type Request, type Response } from 'express';
import {
  canManageBusinessWorkspace,
  getOwnerCompanyTenantId,
  hasPermission,
  resolveHierarchyRole,
  type AuthService,
} from '../auth.ts';
import { createMediaStorage } from '../mediaStorage.ts';
import { hasActiveRealtimeClient, publishRealtimeEvent } from '../realtime.ts';
import { publishEvent } from '../eventRegistry.ts';
import { notifyWaitingWorkflowsOfEvent } from '../workflows/graphEngine.ts';
import { canConsumeResource } from '../subscriptions/entitlementService.ts';
import type {
  AppStoreData,
  CommunicationPlatform,
  Contact,
  ContactCommunicationIdentity,
  Conversation,
  Message,
  MessageSourceMetadata,
  SocialContentItemRecord,
  SocialContentStatus,
  SocialMediaAttachment,
  SocialOverviewPayload,
  SocialPermissionGrant,
  SocialPlatform,
  SocialPlatformInfo,
  SocialPublishTarget,
  SocialWallPostStatus,
  YouTubeUploadJobRecord,
} from '../../src/types.ts';
import {
  evaluateOptionalScopeFallback,
  INSTAGRAM_LOGIN_CAPABILITIES,
  INSTAGRAM_LOGIN_SCOPES,
  OAUTH_SCOPE_CONFIGS,
  PLATFORM_DESCRIPTIONS,
  PLATFORM_LABELS,
  SOCIAL_CAPABILITIES,
  SOCIAL_SCOPES,
  TIKTOK_ACCOUNT_HOLDER_SCOPES,
  TIKTOK_ADVERTISER_SCOPES,
} from './socialCatalog.ts';
import {
  buildSocialWebhookBaseUrl,
  getInstagramLoginConfig,
  getMetaConfig,
  getMissingConfig,
  getMissingInstagramLoginConfig,
  getMissingTikTokBusinessConfig,
  getTikTokBusinessConfig,
  getTikTokConfig,
  getYouTubeConfig,
  isInstagramLoginConfigured,
  isMetaConfigured,
  isSocialEncryptionConfigured,
  isSocialPlatformConfigured,
  isTikTokBusinessConfigured,
  isTikTokConfigured,
} from './socialConfig.ts';
import {
  buildInstagramLoginAuthorizeUrl,
  buildMetaAuthorizeUrl,
  buildTikTokAccountHolderAuthorizeUrl,
  buildTikTokAdvertiserAuthorizeUrl,
  buildTikTokAuthorizeUrl,
  buildYouTubeAuthorizeUrl,
  consumeSocialOAuthState,
  createPendingSocialSelection,
  createSocialOAuthState,
  deletePendingSocialSelection,
  exchangeInstagramLoginCodeForLongLivedToken,
  exchangeMetaCodeForLongLivedToken,
  exchangeTikTokAccountHolderCodeForTokens,
  exchangeTikTokAdvertiserCodeForToken,
  exchangeTikTokCodeForTokens,
  exchangeYouTubeCodeForTokens,
  getPendingSocialSelection,
  parseCookieHeader,
  refreshInstagramLoginLongLivedToken,
  refreshTikTokAccessToken,
  refreshTikTokAccountHolderAccessToken,
  refreshYouTubeAccessToken,
  renderSocialOAuthCallbackHtml,
  revokeYouTubeToken,
  SOCIAL_OAUTH_NONCE_COOKIE,
  type PendingSocialSelectionCandidate,
  type SocialOAuthFlow,
} from './socialOAuth.ts';
import {
  fetchInstagramLoginConversations,
  fetchInstagramLoginSenderProfile,
  formatInstagramLoginError,
  getInstagramLoginInsights,
  getInstagramLoginProfile,
  listInstagramLoginComments,
  listInstagramLoginMedia,
  publishInstagramLoginMedia,
  replyToInstagramLoginComment,
  sendInstagramLoginMessage,
  subscribeInstagramLoginWebhooks,
} from './instagramLoginAdapter.ts';
import {
  createFacebookTopLevelComment,
  deleteFacebookPagePost,
  discoverFacebookPages,
  fetchGrantedMetaPermissions,
  fetchMetaConversations,
  fetchMetaSenderProfile,
  formatMetaMessagingError,
  getMetaInsightsWithFallback,
  listFacebookPagePosts,
  listInstagramMedia,
  listMetaComments,
  MetaApiError,
  parseMetaWebhookPayload,
  publishFacebookPageMultiPhoto,
  publishFacebookPagePost,
  publishFacebookPageVideo,
  publishFacebookPageVideoResumable,
  publishInstagramMedia,
  replyToMetaComment,
  sendFacebookMessage,
  sendInstagramMessage,
  subscribePageWebhooks,
  updateFacebookPagePost,
  verifyMetaTokenInfo,
  verifyMetaWebhookSignature,
  type MetaAttachmentType,
  type MetaPulledConversation,
  type ParsedMetaWebhookEvent,
} from './metaAdapter.ts';
import {
  formatTikTokError,
  getTikTokBusinessAccountProfile,
  getTikTokBusinessAdvertisers,
  getTikTokPublishStatus,
  getTikTokUserInfo,
  initTikTokPhotoPublish,
  initTikTokVideoPublish,
  listTikTokVideos,
  publishTikTokVideoFileUpload,
  queryTikTokCreatorInfo,
  TikTokApiError,
  verifyTikTokWebhookSignature,
} from './tiktokAdapter.ts';
import {
  createYouTubeTopLevelComment,
  getYouTubeAnalyticsReport,
  getYouTubeVideoProcessingStatus,
  isYouTubeAuthError,
  isYouTubeScopeError,
  listYouTubeChannels,
  listYouTubeChannelVideos,
  listYouTubeCommentThreads,
  listYouTubeVideoCategories,
  replyToYouTubeComment,
  setYouTubeCommentModerationStatus,
  setYouTubeVideoThumbnail,
  uploadYouTubeVideoFromChunkReader,
  uploadYouTubeVideoResumable,
  YouTubeApiError,
} from './youtubeAdapter.ts';
import {
  buildCommentCapabilities,
  fetchSocialWallFeed,
  fetchUnifiedCommentsForPost,
  likeFacebookComment,
  resolveMediaBytesForUpload,
} from './socialWallService.ts';
import { resolveUserGoogleAccessToken } from '../calendar/googleWorkspaceService.ts';
import {
  DriveApiError,
  getDriveFileMetadata,
  isValidDriveFileId,
  readDriveFileRange,
} from '../storage/googleDriveService.ts';
import {
  createSignedDrivePreviewUrl,
  createSignedDrivePublishStreamUrl,
  createSignedDriveThumbnailUrl,
} from '../storage/driveContentRoutes.ts';
import { formatLimitBytes, PLATFORM_MEDIA_LIMITS } from '../../src/lib/socialMediaLimits.ts';
import {
  cleanupOrphanedSocialTempFiles,
  ensureTenantMediaDir,
  EXT_TO_SOCIAL_MIME,
  generateTempStorageKey,
  normalizeImageForPlatform,
  normalizeVideoForPlatform,
  probeMediaFile,
  resolveSafeTenantFilePath,
  safeDeleteTempMediaFile,
  sanitizeAndClassifySocialUpload,
  TEMP_SOCIAL_MEDIA_MAX_BYTES,
} from './mediaNormalizer.ts';
import {
  decryptSocialToken,
  deleteContentItem,
  deleteSocialAccountRecord,
  encryptSocialToken,
  findContactIdentityByExternal,
  findContentItemById,
  findSocialAccountById,
  findSocialAccountByProvider,
  findSocialAccountByProviderAndType,
  findSocialAccountsByProvider,
  findSocialAccountsForWebhook,
  findYouTubeUploadJobById,
  getMessageSourcesForConversation,
  isSocialStoreHydrated,
  listAllSocialAccounts,
  listContactIdentities,
  listContentItems,
  listDueScheduledContentItems,
  listPublishedPosts,
  listSocialAccounts,
  listSyncLogs,
  listWebhookEvents,
  listYouTubeUploadJobs,
  markSocialAccountDisconnected,
  markWebhookEventProcessed,
  isWebhookEventProcessed,
  pushSyncLog,
  reassignContactIdentities,
  reassignMessageSourcesConversation,
  recordPublishedPost,
  recordWebhookEvent,
  registerSocialContentExecutor,
  removeContactIdentity,
  saveContentItem,
  saveSocialAccount,
  saveYouTubeUploadJob,
  setMessageSource,
  setSocialAccountEnabled,
  setSocialAccountStatus,
  toPublicSocialAccount,
  touchSocialAccountSync,
  updateSocialAccountTokens,
  upsertContactIdentity,
  type SocialAccountRecord,
} from './socialStore.ts';

export interface SocialRouteDeps {
  authService: AuthService;
  storeGetter: () => AppStoreData;
  storeSaver: () => void;
  auditLogger: (
    tenantId: string,
    userName: string,
    action: string,
    entityType: string,
    entityId: string
  ) => unknown;
  sessionSecret?: string;
  fetchFn?: typeof fetch;
  onSocialInboundMessage?: (params: {
    tenantId: string;
    platform: 'facebook' | 'instagram' | 'tiktok';
    conversation: Conversation;
    message: Message;
    sendReply?: (replyText: string) => Promise<{ messageId?: string; externalMessageId?: string }>;
  }) => Promise<void>;
}

const VALID_PLATFORMS: ReadonlySet<string> = new Set<SocialPlatform>([
  'facebook',
  'instagram',
  'tiktok',
  'youtube',
]);
const VALID_OAUTH_FLOWS: ReadonlySet<string> = new Set<SocialOAuthFlow>([
  'facebook',
  'instagram',
  'instagram_login',
  'tiktok',
  'tiktok_advertiser',
  'tiktok_account_holder',
  'youtube',
]);
const VALID_COMM_PLATFORMS: ReadonlySet<string> = new Set<CommunicationPlatform>([
  'whatsapp',
  'facebook',
  'instagram',
  'tiktok',
]);

function isSocialPlatform(val: string): val is SocialPlatform {
  return VALID_PLATFORMS.has(val);
}

function isSocialOAuthFlow(val: string): val is SocialOAuthFlow {
  return VALID_OAUTH_FLOWS.has(val);
}

function resolvePlatformForOAuthFlow(flow: SocialOAuthFlow): SocialPlatform {
  if (flow === 'instagram_login') return 'instagram';
  if (flow === 'tiktok_advertiser' || flow === 'tiktok_account_holder') return 'tiktok';
  return flow;
}

function isInstagramLoginAccount(account: SocialAccountRecord): boolean {
  return account.accountType === 'instagram_login';
}

function isTikTokAdvertiserAccount(account: SocialAccountRecord): boolean {
  return account.accountType === 'tiktok_advertiser';
}

function isTikTokBusinessAccount(account: SocialAccountRecord): boolean {
  return account.accountType === 'tiktok_business_account';
}

function isCommunicationPlatform(val: string): val is CommunicationPlatform {
  return VALID_COMM_PLATFORMS.has(val);
}

function inferConversationPlatform(
  conv: Conversation,
  messageSources: Record<string, MessageSourceMetadata>
): CommunicationPlatform {
  if (conv.platform && isCommunicationPlatform(conv.platform)) {
    return conv.platform;
  }
  const ext = String(conv.externalChatId || '');
  if (ext.startsWith('facebook:')) return 'facebook';
  if (ext.startsWith('instagram:')) return 'instagram';
  if (ext.startsWith('tiktok:')) return 'tiktok';
  const firstSource = Object.values(messageSources)[0];
  if (firstSource?.platform && isCommunicationPlatform(firstSource.platform)) {
    return firstSource.platform;
  }
  return 'whatsapp';
}

function isValidPublicHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function buildPermissionGrants(platform: SocialPlatform, grantedScopes: string[]): SocialPermissionGrant[] {
  const grantedSet = new Set(grantedScopes.map((s) => s.trim()).filter(Boolean));
  const now = new Date().toISOString();
  return SOCIAL_SCOPES[platform].map((def) => ({
    scope: def.scope,
    label: def.label,
    granted: grantedSet.has(def.scope),
    ...(grantedSet.has(def.scope) ? { grantedAt: now } : {}),
  }));
}

function buildInstagramLoginPermissionGrants(grantedScopes: string[]): SocialPermissionGrant[] {
  const grantedSet = new Set(grantedScopes.map((s) => s.trim()).filter(Boolean));
  const now = new Date().toISOString();
  return INSTAGRAM_LOGIN_SCOPES.map((def) => ({
    scope: def.scope,
    label: def.label,
    granted: grantedSet.has(def.scope),
    ...(grantedSet.has(def.scope) ? { grantedAt: now } : {}),
  }));
}

function buildTikTokBusinessPermissionGrants(
  flow: 'tiktok_advertiser' | 'tiktok_account_holder',
  grantedScopes: string[]
): SocialPermissionGrant[] {
  const defs = flow === 'tiktok_advertiser' ? TIKTOK_ADVERTISER_SCOPES : TIKTOK_ACCOUNT_HOLDER_SCOPES;
  const grantedSet = new Set(grantedScopes.map((s) => s.trim()).filter(Boolean));
  const now = new Date().toISOString();
  const baseGrants: SocialPermissionGrant[] = defs.map((def) => ({
    scope: def.scope,
    label: def.label,
    granted: grantedSet.has(def.scope),
    ...(grantedSet.has(def.scope) ? { grantedAt: now } : {}),
  }));
  // Preserve any TikTok Business numeric or custom scope identifiers returned by TikTok
  for (const scope of grantedSet) {
    if (!baseGrants.some((g) => g.scope === scope)) {
      baseGrants.push({
        scope,
        label: flow === 'tiktok_advertiser' ? `TikTok Advertiser Scope ${scope}` : scope,
        granted: true,
        grantedAt: now,
      });
    }
  }
  return baseGrants;
}

function hasGrantedScope(account: SocialAccountRecord, scope: string): boolean {
  return account.permissions.some((p) => p.scope === scope && p.granted);
}

function getPlatformInfoList(): SocialPlatformInfo[] {
  const metaCfg = getMetaConfig();
  return (['facebook', 'instagram', 'tiktok', 'youtube'] as SocialPlatform[]).map((platform) => {
    const scopes = SOCIAL_SCOPES[platform];
    return {
      platform,
      label: PLATFORM_LABELS[platform],
      description: PLATFORM_DESCRIPTIONS[platform],
      configured: isSocialPlatformConfigured(platform),
      missingConfig: getMissingConfig(platform),
      scopes: scopes.map((s) => ({
        scope: s.scope,
        label: s.label,
        required: s.required,
        requirement: s.requirement,
        requiresAppReview: s.requirement !== 'standard',
      })),
      capabilities: SOCIAL_CAPABILITIES[platform],
      requiresAppReview: scopes.filter((s) => s.requirement !== 'standard').map((s) => s.scope),
      webhookConfigured:
        platform === 'tiktok'
          ? Boolean(getTikTokConfig().clientSecret)
          : platform === 'youtube'
            ? false
            : Boolean(metaCfg.appSecret && metaCfg.webhookVerifyToken),
    };
  });
}

function buildEffectiveContactIdentities(
  tenantId: string,
  contact: Contact
): ContactCommunicationIdentity[] {
  const stored = listContactIdentities(tenantId, contact.id);
  const result = [...stored];
  const waExt = (contact.phone || contact.whatsappId || '').trim();
  if (waExt && !result.some((i) => i.platform === 'whatsapp')) {
    result.unshift({
      id: `wa_implicit_${contact.id}`,
      tenantId,
      contactId: contact.id,
      platform: 'whatsapp',
      externalId: waExt,
      displayName: contact.whatsappName || contact.name,
      avatarUrl: contact.avatarUrl,
      createdAt: contact.createdAt,
      linkedBy: 'system',
    });
  }
  return result;
}

function setNonceCookie(res: Response, nonce: string): void {
  const parts = [
    `${SOCIAL_OAUTH_NONCE_COOKIE}=${encodeURIComponent(nonce)}`,
    'Path=/api/v1/social/oauth/callback',
    'HttpOnly',
    'Secure',
    'SameSite=None',
    'Max-Age=600',
  ];
  res.append('Set-Cookie', parts.join('; '));
}

function clearNonceCookie(res: Response): void {
  res.append(
    'Set-Cookie',
    `${SOCIAL_OAUTH_NONCE_COOKIE}=; Path=/api/v1/social/oauth/callback; HttpOnly; Secure; SameSite=None; Max-Age=0`
  );
}

function mapProviderErrorStatus(err: unknown): number {
  if (err instanceof MetaApiError || err instanceof TikTokApiError || err instanceof YouTubeApiError) {
    if (err.status === 401 || err.status === 403 || err.status === 429) return err.status;
    if (err.status >= 400 && err.status < 500) return 400;
  }
  return 500;
}

function isTokenExpiredError(err: unknown): boolean {
  if (err instanceof MetaApiError) {
    return err.code === 190 || err.status === 401;
  }
  if (err instanceof TikTokApiError) {
    return err.code === 'access_token_invalid' || err.status === 401;
  }
  if (err instanceof YouTubeApiError) {
    return isYouTubeAuthError(err);
  }
  return false;
}

function isMetaPermissionError(err: unknown): boolean {
  if (!(err instanceof MetaApiError)) return false;
  return (
    err.code === 10 ||
    err.code === 200 ||
    err.code === 230 ||
    err.status === 403 ||
    /permission|requires|not authorized|capability/i.test(err.message)
  );
}

export function registerSocialRoutes(app: Express, deps: SocialRouteDeps): void {
  const { authService, storeGetter, storeSaver, auditLogger, sessionSecret } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const requireAuth = authService.requireAuth;

  const requireSettingsView = (req: Request, res: Response, next: express.NextFunction) => {
    if (!hasPermission(req.auth, 'settings:view') && !hasPermission(req.auth, 'settings:manage')) {
      return res.status(403).json({ error: 'Forbidden: settings access required.' });
    }
    next();
  };

  const requireBusinessAdmin = (req: Request, res: Response, next: express.NextFunction) => {
    if (!canManageBusinessWorkspace(req.auth, storeGetter())) {
      return res.status(403).json({
        error:
          'Forbidden: only the Business Admin of this business (or the Owner inside the Owner company) can add, configure, toggle, or remove Social Media pages and accounts.',
      });
    }
    next();
  };

  const requireSocialOperations = (req: Request, res: Response, next: express.NextFunction) => {
    if (!hasPermission(req.auth, 'settings:manage') && !canManageBusinessWorkspace(req.auth, storeGetter())) {
      return res.status(403).json({ error: 'Forbidden: Social Media management permission required.' });
    }
    next();
  };

  const toFreshPublicAccount = (account: SocialAccountRecord) => {
    const pub = toPublicSocialAccount(account);
    if (pub.status === 'connected' && pub.tokenExpiresAt) {
      const exp = new Date(pub.tokenExpiresAt).getTime();
      if (Number.isFinite(exp) && exp <= Date.now()) {
        pub.status = 'needs_reauth';
        if (!pub.lastError) {
          pub.lastError = 'Access token has expired. Reconnect or refresh to continue syncing and messaging.';
        }
      }
    }
    return pub;
  };

  // ==================== OVERVIEW & CONFIG ====================

  app.get('/api/v1/social/overview', requireAuth, requireSettingsView, (req, res) => {
    const auth = req.auth!;
    const metaCfg = getMetaConfig();
    const igLoginCfg = getInstagramLoginConfig();
    const tiktokCfg = getTikTokConfig();
    const tiktokBusinessCfg = getTikTokBusinessConfig();
    const youtubeCfg = getYouTubeConfig();
    const payload: SocialOverviewPayload & {
      callbackPaths: Record<SocialPlatform, string>;
      redirectUris: Record<SocialPlatform, string>;
      webhookUrls: { meta?: string; tiktok?: string };
      instagramLoginConfigured: boolean;
      instagramLoginMissingConfig: string[];
      instagramLoginRedirectUri: string;
      instagramLoginCallbackPath: string;
      instagramLoginScopes: typeof INSTAGRAM_LOGIN_SCOPES;
      instagramLoginCapabilities: typeof INSTAGRAM_LOGIN_CAPABILITIES;
      instagramLoginWebhookConfigured: boolean;
      tiktokBusinessConfigured: boolean;
      tiktokBusinessMissingConfig: string[];
      tiktokAdvertiserCallbackPath: string;
      tiktokAdvertiserRedirectUri: string;
      tiktokAccountHolderCallbackPath: string;
      tiktokAccountHolderRedirectUri: string;
      tiktokAdvertiserScopes: typeof TIKTOK_ADVERTISER_SCOPES;
      tiktokAccountHolderScopes: typeof TIKTOK_ACCOUNT_HOLDER_SCOPES;
      scopeConfigs: typeof OAUTH_SCOPE_CONFIGS;
    } = {
      platforms: getPlatformInfoList(),
      accounts: listSocialAccounts(auth.tenantId).map(toFreshPublicAccount),
      canManage: hasPermission(auth, 'settings:manage') || canManageBusinessWorkspace(auth, storeGetter()),
      canManageConnections: canManageBusinessWorkspace(auth, storeGetter()),
      encryptionConfigured: isSocialEncryptionConfigured(),
      webhookBaseUrl: buildSocialWebhookBaseUrl(),
      callbackPaths: {
        facebook: '/api/v1/social/oauth/callback/facebook',
        instagram: '/api/v1/social/oauth/callback/instagram',
        tiktok: '/api/v1/social/oauth/callback/tiktok',
        youtube: '/api/v1/social/oauth/callback/youtube',
      },
      redirectUris: {
        facebook: metaCfg.facebookRedirectUri,
        instagram: metaCfg.instagramRedirectUri,
        tiktok: tiktokCfg.redirectUri,
        youtube: youtubeCfg.redirectUri,
      },
      webhookUrls: {
        meta: buildSocialWebhookBaseUrl() ? `${buildSocialWebhookBaseUrl()}/meta` : undefined,
        tiktok: buildSocialWebhookBaseUrl() ? `${buildSocialWebhookBaseUrl()}/tiktok` : undefined,
      },
      instagramLoginConfigured: isInstagramLoginConfigured(),
      instagramLoginMissingConfig: getMissingInstagramLoginConfig(),
      instagramLoginRedirectUri: igLoginCfg.redirectUri,
      instagramLoginCallbackPath: '/api/v1/social/oauth/callback/instagram_login',
      instagramLoginScopes: INSTAGRAM_LOGIN_SCOPES,
      instagramLoginCapabilities: INSTAGRAM_LOGIN_CAPABILITIES,
      instagramLoginWebhookConfigured: Boolean(
        (igLoginCfg.appSecret || metaCfg.appSecret) && igLoginCfg.webhookVerifyToken
      ),
      tiktokBusinessConfigured: isTikTokBusinessConfigured(),
      tiktokBusinessMissingConfig: getMissingTikTokBusinessConfig(),
      tiktokAdvertiserCallbackPath: '/api/v1/social/oauth/callback/tiktok_advertiser',
      tiktokAdvertiserRedirectUri: tiktokBusinessCfg.advertiserRedirectUri,
      tiktokAccountHolderCallbackPath: '/api/v1/social/oauth/callback/tiktok_account_holder',
      tiktokAccountHolderRedirectUri: tiktokBusinessCfg.accountHolderRedirectUri,
      tiktokAdvertiserScopes: TIKTOK_ADVERTISER_SCOPES,
      tiktokAccountHolderScopes: TIKTOK_ACCOUNT_HOLDER_SCOPES,
      scopeConfigs: OAUTH_SCOPE_CONFIGS,
    };
    res.json(payload);
  });

  // ==================== OAUTH START & CALLBACK ====================

  const handleOAuthStart = (req: Request, res: Response) => {
    const flow = String(req.params.platform || '').toLowerCase();
    if (!isSocialOAuthFlow(flow)) {
      return res.status(400).json({
        error:
          'Unsupported social platform. Use facebook, instagram, instagram_login, tiktok, tiktok_advertiser, tiktok_account_holder, or youtube.',
      });
    }
    if (!isSocialEncryptionConfigured()) {
      return res.status(400).json({
        error:
          'Social token encryption is not configured. Set SOCIAL_TOKEN_ENCRYPTION_KEY or WA_AUTH_ENCRYPTION_KEY on the server.',
      });
    }

    if (flow === 'instagram_login') {
      if (!isInstagramLoginConfigured()) {
        const missing = getMissingInstagramLoginConfig();
        return res.status(400).json({
          error: `Instagram Login OAuth is not configured on this server. Missing: ${missing.join(', ')}.`,
          missingConfig: missing,
        });
      }
    } else if (flow === 'tiktok_advertiser' || flow === 'tiktok_account_holder') {
      if (!isTikTokBusinessConfigured()) {
        const missing = getMissingTikTokBusinessConfig(flow);
        const label =
          flow === 'tiktok_advertiser' ? 'TikTok Advertiser OAuth' : 'TikTok Account Holder OAuth';
        return res.status(400).json({
          error: `${label} is not configured on this server. Missing: ${missing.join(', ')}.`,
          missingConfig: missing,
        });
      }
    } else if (!isSocialPlatformConfigured(flow)) {
      const missing = getMissingConfig(flow);
      return res.status(400).json({
        error: `${PLATFORM_LABELS[flow]} OAuth is not configured on this server. Missing: ${missing.join(', ')}.`,
        missingConfig: missing,
      });
    }

    const auth = req.auth!;
    const includeOptional = req.query.minimal !== 'true';
    const scopeTier = includeOptional ? 'full' : 'required_only';
    const { state, nonce, codeChallenge } = createSocialOAuthState({
      tenantId: auth.tenantId,
      userId: auth.id,
      userName: auth.name,
      platform: flow,
      scopeTier,
      usePkce: flow === 'tiktok' || flow === 'youtube',
    });

    const built =
      flow === 'instagram_login'
        ? buildInstagramLoginAuthorizeUrl(state, includeOptional)
        : flow === 'tiktok'
          ? buildTikTokAuthorizeUrl(state, codeChallenge!, includeOptional)
          : flow === 'tiktok_advertiser'
            ? buildTikTokAdvertiserAuthorizeUrl(state)
            : flow === 'tiktok_account_holder'
              ? buildTikTokAccountHolderAuthorizeUrl(state, includeOptional)
              : flow === 'youtube'
                ? buildYouTubeAuthorizeUrl(state, codeChallenge!, includeOptional)
                : buildMetaAuthorizeUrl(flow, state, includeOptional);

    if (!built.ok) {
      return res.status(400).json({ error: built.error });
    }

    if (flow === 'instagram_login') {
      const parsed = new URL(built.url);
      const callbackParam = (parsed.searchParams.get('redirect_uri') || '').trim().replace(/\/+$/, '');
      if (
        parsed.host !== 'www.instagram.com' ||
        parsed.pathname !== '/oauth/authorize' ||
        callbackParam.endsWith('/api/v1/social/oauth/callback/instagram')
      ) {
        return res.status(400).json({
          error:
            'Instagram Login OAuth URL validation failed: expected www.instagram.com/oauth/authorize with /api/v1/social/oauth/callback/instagram_login.',
        });
      }
    }

    setNonceCookie(res, nonce);
    res.json({
      platform: resolvePlatformForOAuthFlow(flow),
      flow,
      url: built.url,
      redirectUri: built.redirectUri,
      scopeTier: built.scopeTier,
      requestedScopes: built.scopes,
    });
  };

  app.get('/api/v1/social/oauth/start/:platform', requireAuth, requireBusinessAdmin, handleOAuthStart);
  app.post('/api/v1/social/oauth/start/:platform', requireAuth, requireBusinessAdmin, handleOAuthStart);

  const handleOAuthCallback = async (req: Request, res: Response) => {
    const flow = String(req.params.platform || '').toLowerCase();
    if (!isSocialOAuthFlow(flow)) {
      return res.status(400).type('html').send(
        renderSocialOAuthCallbackHtml({
          ok: false,
          platform: 'facebook',
          error: 'Unsupported social platform.',
        })
      );
    }
    const platform: SocialPlatform = resolvePlatformForOAuthFlow(flow);

    const cookieNonce = parseCookieHeader(req.headers.cookie, SOCIAL_OAUTH_NONCE_COOKIE);
    clearNonceCookie(res);

    const providerError = String(req.query.error_description || req.query.error || '').trim();
    const stateParam = typeof req.query.state === 'string' ? req.query.state : undefined;
    // TikTok for Business Advertiser flow returns `auth_code`; Account Holder & standard OAuth return `code` (or `auth_code`).
    const rawAuthCode =
      typeof req.query.auth_code === 'string' && req.query.auth_code.trim()
        ? req.query.auth_code.trim()
        : typeof req.query.code === 'string'
          ? req.query.code.trim()
          : '';
    const code = rawAuthCode;

    const verified = consumeSocialOAuthState(stateParam, flow, cookieNonce);

    if (providerError) {
      // Single-shot safe fallback: only if CSRF/state passed, this was a 'full' request,
      // and the provider reported invalid/unauthorized optional (non-required) scopes.
      if (
        verified.ok &&
        verified.payload.scopeTier !== 'required_only' &&
        (flow === 'facebook' ||
          flow === 'instagram' ||
          flow === 'instagram_login' ||
          flow === 'tiktok' ||
          flow === 'tiktok_account_holder')
      ) {
        const fallback = evaluateOptionalScopeFallback(flow, providerError);
        if (fallback.shouldFallback) {
          const retryState = createSocialOAuthState({
            tenantId: verified.payload.tenantId,
            userId: verified.payload.userId,
            userName: verified.payload.userName,
            platform: flow,
            scopeTier: 'required_only',
            usePkce: flow === 'tiktok',
          });
          const retryBuilt =
            flow === 'instagram_login'
              ? buildInstagramLoginAuthorizeUrl(retryState.state, false)
              : flow === 'tiktok'
                ? buildTikTokAuthorizeUrl(retryState.state, retryState.codeChallenge!, false)
                : flow === 'tiktok_account_holder'
                  ? buildTikTokAccountHolderAuthorizeUrl(retryState.state, false)
                  : buildMetaAuthorizeUrl(flow, retryState.state, false);
          if (retryBuilt.ok) {
            setNonceCookie(res, retryState.nonce);
            pushSyncLog({
              tenantId: verified.payload.tenantId,
              platform,
              action: 'oauth_scope_fallback',
              status: 'skipped',
              message: `Optional scope(s) rejected for ${flow}${fallback.offendingScopes.length > 0 ? ` (${fallback.offendingScopes.join(', ')})` : ''}. Retried once with required scopes only (${retryBuilt.scopes.join(', ')}).`,
            });
            return res.redirect(302, retryBuilt.url);
          }
        }
      }

      return res.status(400).type('html').send(
        renderSocialOAuthCallbackHtml({
          ok: false,
          platform,
          error: providerError,
        })
      );
    }

    if (!verified.ok) {
      return res.status(400).type('html').send(
        renderSocialOAuthCallbackHtml({
          ok: false,
          platform,
          error: verified.error,
        })
      );
    }
    if (!code) {
      return res.status(400).type('html').send(
        renderSocialOAuthCallbackHtml({
          ok: false,
          platform,
          error: 'Missing authorization code from provider.',
        })
      );
    }

    const { tenantId, userId, userName } = verified.payload;

    // Enforce Business Admin (or Root Owner / Owner Admin in authorized company) at callback completion
    const currentStore = storeGetter();
    const initiatorAuthUser = (currentStore.authUsers || []).find((u) => u.id === userId);
    const initiatorAllowedTenants = initiatorAuthUser
      ? authService.resolveAllowedTenants(currentStore, initiatorAuthUser)
      : [];
    const initiatorCtx = initiatorAuthUser
      ? {
          id: initiatorAuthUser.id,
          sessionId: 'oauth_callback',
          email: initiatorAuthUser.email,
          name: initiatorAuthUser.name,
          role: initiatorAuthUser.role,
          actorRole: initiatorAuthUser.actorRole,
          hierarchyRole: resolveHierarchyRole(
            initiatorAuthUser.role,
            initiatorAuthUser.platformScope,
            initiatorAuthUser.actorRole
          ),
          tenantId,
          allowedTenantIds: initiatorAllowedTenants,
          platformScope: initiatorAuthUser.platformScope,
          status: initiatorAuthUser.status,
          permissions: [],
        }
      : undefined;
    const isAllowedInitiator = Boolean(
      initiatorAuthUser &&
        initiatorAuthUser.status === 'active' &&
        canManageBusinessWorkspace(initiatorCtx, currentStore, tenantId)
    );
    if (!isAllowedInitiator) {
      return res.status(403).type('html').send(
        renderSocialOAuthCallbackHtml({
          ok: false,
          platform,
          error:
            'Forbidden: only the Business Admin of this business (or the Owner / Owner Admin inside the Owner company) can connect or modify Social Media pages and accounts.',
        })
      );
    }

    try {
      if (!isSocialEncryptionConfigured()) {
        throw new Error('Social token encryption key is not configured on the server.');
      }

      if (flow === 'instagram_login') {
        const cfg = getInstagramLoginConfig();
        const token = await exchangeInstagramLoginCodeForLongLivedToken(code, cfg.redirectUri, fetchFn);
        const profile = await getInstagramLoginProfile(token.accessToken, fetchFn);
        const grantedScopes =
          token.permissions.length > 0 ? token.permissions : ['instagram_business_basic'];
        const existing = findSocialAccountByProviderAndType(
          tenantId,
          'instagram',
          profile.userId,
          'instagram_login'
        );
        const alreadyActive = Boolean(existing && existing.status !== 'disconnected' && existing.enabled !== false);
        if (!alreadyActive) {
          const check = canConsumeResource(currentStore, tenantId, 'connectedSocialAccounts');
          if (!check.allowed) {
            return res.status(check.statusCode).type('html').send(
              renderSocialOAuthCallbackHtml({ ok: false, platform: 'instagram', error: check.message || 'Social account limit reached.' })
            );
          }
        }
        const id = existing
          ? existing.id
          : `soc_igl_${crypto.createHash('sha256').update(`${tenantId}:instagram_login:${profile.userId}`).digest('hex').slice(0, 12)}`;
        const now = new Date().toISOString();
        const record: SocialAccountRecord = {
          id,
          tenantId,
          platform: 'instagram',
          providerAccountId: profile.userId,
          accountName: profile.name || profile.username || `Instagram ${profile.userId}`,
          username: profile.username,
          accountType: 'instagram_login',
          avatarUrl: profile.profilePictureUrl,
          status: 'connected',
          enabled: true,
          permissions: buildInstagramLoginPermissionGrants(grantedScopes),
          accessTokenEnc: encryptSocialToken(token.accessToken),
          tokenExpiresAt: token.expiresAt,
          refreshSupported: true,
          scope: grantedScopes.join(','),
          providerIdentifiers: {
            authMode: 'instagram_login',
            igUserId: profile.userId,
            appScopedId: profile.appScopedId,
            ...(profile.accountType ? { igAccountType: profile.accountType } : {}),
            ...(typeof profile.followersCount === 'number'
              ? { followersCount: String(profile.followersCount) }
              : {}),
            ...(typeof profile.mediaCount === 'number'
              ? { mediaCount: String(profile.mediaCount) }
              : {}),
          },
          connectedAt: existing?.connectedAt || now,
          connectedBy: userName,
          lastSyncAt: now,
          lastError: undefined,
        };
        saveSocialAccount(record);

        if (grantedScopes.includes('instagram_business_manage_messages') || grantedScopes.includes('instagram_business_manage_comments')) {
          const subFields = [
            ...(grantedScopes.includes('instagram_business_manage_messages') ? ['messages', 'messaging_postbacks', 'messaging_seen'] : []),
            ...(grantedScopes.includes('instagram_business_manage_comments') ? ['comments'] : []),
          ];
          const subscribed = await subscribeInstagramLoginWebhooks(token.accessToken, subFields, fetchFn)
            .then((r) => Boolean(r.success))
            .catch(() => false);
          if (subscribed) {
            updateSocialAccountTokens(id, {
              providerIdentifiers: {
                ...record.providerIdentifiers,
                webhookSubscribed: 'true',
                webhookSubscribedAt: new Date().toISOString(),
              },
            });
          }
        }

        pushSyncLog({
          tenantId,
          accountId: id,
          platform: 'instagram',
          action: 'oauth_connect_instagram_login',
          status: 'ok',
          message: `Connected Instagram Login account @${profile.username || profile.userId}${token.isLongLived ? ' (long-lived token)' : ' (short-lived token)'}.`,
        });
        auditLogger(
          tenantId,
          userName,
          `Connected Instagram Login account ${record.accountName}`,
          'social_account',
          id
        );
        return res.status(200).type('html').send(
          renderSocialOAuthCallbackHtml({ ok: true, platform: 'instagram', connectedCount: 1 })
        );
      }

      if (platform === 'facebook' || platform === 'instagram') {
        const cfg = getMetaConfig();
        const redirectUri = platform === 'facebook' ? cfg.facebookRedirectUri : cfg.instagramRedirectUri;
        const token = await exchangeMetaCodeForLongLivedToken(code, redirectUri, fetchFn);
        const grantedScopes = await fetchGrantedMetaPermissions(token.accessToken, fetchFn).catch(() => [] as string[]);
        const pages = await discoverFacebookPages(token.accessToken, fetchFn);
        const userTokenEnc = encryptSocialToken(token.accessToken);
        const hasManageMetadata = grantedScopes.includes('pages_manage_metadata');
        const candidates: PendingSocialSelectionCandidate[] = [];

        for (const page of pages) {
          const pageTokenEnc = encryptSocialToken(page.accessToken);
          if (platform === 'facebook') {
            const existing = findSocialAccountByProvider('facebook', page.id);
            const sameTenantExisting = existing && existing.tenantId === tenantId ? existing : undefined;
            candidates.push({
              candidateId: page.id,
              providerAccountId: page.id,
              accountName: page.name,
              username: page.username,
              accountType: 'facebook_page',
              avatarUrl: page.avatarUrl,
              accessTokenEnc: pageTokenEnc,
              userTokenEnc,
              tokenExpiresAt: token.expiresAt,
              scope: grantedScopes.join(','),
              permissions: buildPermissionGrants('facebook', grantedScopes),
              providerIdentifiers: {
                pageId: page.id,
                ...(page.instagramBusinessAccount?.id ? { linkedInstagramId: page.instagramBusinessAccount.id } : {}),
              },
              alreadyConnected: Boolean(sameTenantExisting && sameTenantExisting.status !== 'disconnected'),
              existingEnabled: sameTenantExisting ? sameTenantExisting.enabled !== false : false,
              linkedPageId: page.id,
              linkedPageName: page.name,
              hasManageMetadata,
            });
          } else if (page.instagramBusinessAccount) {
            const ig = page.instagramBusinessAccount;
            const existing = findSocialAccountByProviderAndType(
              tenantId,
              'instagram',
              ig.id,
              'instagram_business'
            );
            candidates.push({
              candidateId: ig.id,
              providerAccountId: ig.id,
              accountName: ig.name || ig.username || `Instagram ${ig.id}`,
              username: ig.username,
              accountType: 'instagram_business',
              avatarUrl: ig.profilePictureUrl,
              accessTokenEnc: pageTokenEnc,
              userTokenEnc,
              tokenExpiresAt: token.expiresAt,
              scope: grantedScopes.join(','),
              permissions: buildPermissionGrants('instagram', grantedScopes),
              providerIdentifiers: {
                authMode: 'facebook_login',
                igUserId: ig.id,
                linkedPageId: page.id,
                linkedPageName: page.name,
              },
              alreadyConnected: Boolean(existing && existing.status !== 'disconnected'),
              existingEnabled: existing ? existing.enabled !== false : false,
              linkedPageId: page.id,
              linkedPageName: page.name,
              hasManageMetadata,
            });
          }
        }

        if (candidates.length === 0) {
          const msg =
            platform === 'instagram'
              ? 'No Instagram Professional account linked to a managed Facebook Page was found.'
              : 'No managed Facebook Pages were returned by Meta.';
          pushSyncLog({ tenantId, platform, action: 'oauth_connect', status: 'skipped', message: msg });
          return res.status(400).type('html').send(
            renderSocialOAuthCallbackHtml({ ok: false, platform, error: msg })
          );
        }

        const selection = createPendingSocialSelection({
          tenantId,
          userId,
          userName,
          platform,
          flow,
          candidates,
        });

        pushSyncLog({
          tenantId,
          platform,
          action: 'oauth_discover',
          status: 'ok',
          message: `Discovered ${candidates.length} ${PLATFORM_LABELS[platform]} page(s)/account(s) awaiting Business Admin selection.`,
        });
        return res.status(200).type('html').send(
          renderSocialOAuthCallbackHtml({
            ok: true,
            platform,
            pendingSelectionId: selection.id,
            pendingCount: candidates.length,
          })
        );
      }

      if (flow === 'tiktok_advertiser') {
        const bizCfg = getTikTokBusinessConfig();
        const tok = await exchangeTikTokAdvertiserCodeForToken(code, fetchFn);
        const discovered = await getTikTokBusinessAdvertisers(
          tok.accessToken,
          bizCfg.appId,
          bizCfg.appSecret,
          fetchFn
        ).catch(() => [] as Array<{ advertiserId: string; advertiserName: string }>);

        const advertiserMap = new Map<string, string>();
        for (const item of discovered) {
          advertiserMap.set(item.advertiserId, item.advertiserName);
        }
        for (const advId of tok.advertiserIds) {
          if (!advertiserMap.has(advId)) {
            advertiserMap.set(advId, `TikTok Advertiser ${advId}`);
          }
        }
        if (advertiserMap.size === 0) {
          const fallbackId = `adv_${crypto.createHash('sha256').update(`${tenantId}:${bizCfg.appId}`).digest('hex').slice(0, 12)}`;
          advertiserMap.set(fallbackId, 'TikTok Advertiser Account');
        }

        const allAdvertiserIds = Array.from(advertiserMap.keys());
        const accessTokenEnc = encryptSocialToken(tok.accessToken);
        const permissions = buildTikTokBusinessPermissionGrants('tiktok_advertiser', tok.scopes);

        if (advertiserMap.size > 1) {
          const candidates: PendingSocialSelectionCandidate[] = Array.from(advertiserMap.entries()).map(
            ([advId, advName]) => {
              const existing = findSocialAccountByProviderAndType(tenantId, 'tiktok', advId, 'tiktok_advertiser');
              return {
                candidateId: advId,
                providerAccountId: advId,
                accountName: advName,
                accountType: 'tiktok_advertiser',
                accessTokenEnc,
                scope: tok.scopes.join(','),
                permissions,
                providerIdentifiers: {
                  authMode: 'tiktok_advertiser',
                  tokenEndpoint: '/open_api/v1.3/oauth2/access_token/',
                  advertiserId: advId,
                  advertiserIds: allAdvertiserIds.join(','),
                  businessAppId: bizCfg.appId,
                },
                alreadyConnected: Boolean(existing && existing.status !== 'disconnected'),
                existingEnabled: existing ? existing.enabled !== false : false,
              };
            }
          );
          const selection = createPendingSocialSelection({
            tenantId,
            userId,
            userName,
            platform: 'tiktok',
            flow: 'tiktok_advertiser',
            candidates,
          });
          pushSyncLog({
            tenantId,
            platform: 'tiktok',
            action: 'oauth_discover_tiktok_advertiser',
            status: 'ok',
            message: `Discovered ${candidates.length} TikTok Advertiser account(s) awaiting Business Admin selection.`,
          });
          return res.status(200).type('html').send(
            renderSocialOAuthCallbackHtml({
              ok: true,
              platform: 'tiktok',
              pendingSelectionId: selection.id,
              pendingCount: candidates.length,
            })
          );
        }

        const [[advertiserId, advertiserName]] = Array.from(advertiserMap.entries());
        const existing = findSocialAccountByProviderAndType(
          tenantId,
          'tiktok',
          advertiserId,
          'tiktok_advertiser'
        );
        const alreadyActive = Boolean(existing && existing.status !== 'disconnected' && existing.enabled !== false);
        if (!alreadyActive) {
          const check = canConsumeResource(currentStore, tenantId, 'connectedSocialAccounts');
          if (!check.allowed) {
            return res.status(check.statusCode).type('html').send(
              renderSocialOAuthCallbackHtml({
                ok: false,
                platform: 'tiktok',
                error: check.message || 'Social account limit reached.',
              })
            );
          }
        }
        const id = existing
          ? existing.id
          : `soc_ttadv_${crypto
              .createHash('sha256')
              .update(`${tenantId}:tiktok_advertiser:${advertiserId}`)
              .digest('hex')
              .slice(0, 12)}`;
        const now = new Date().toISOString();
        saveSocialAccount({
          id,
          tenantId,
          platform: 'tiktok',
          providerAccountId: advertiserId,
          accountName: advertiserName,
          accountType: 'tiktok_advertiser',
          status: 'connected',
          enabled: true,
          permissions,
          accessTokenEnc,
          refreshSupported: false,
          scope: tok.scopes.join(','),
          providerIdentifiers: {
            authMode: 'tiktok_advertiser',
            tokenEndpoint: '/open_api/v1.3/oauth2/access_token/',
            advertiserId,
            advertiserIds: allAdvertiserIds.join(','),
            businessAppId: bizCfg.appId,
          },
          connectedAt: existing?.connectedAt || now,
          connectedBy: userName,
          lastSyncAt: now,
          lastError: undefined,
        });

        pushSyncLog({
          tenantId,
          accountId: id,
          platform: 'tiktok',
          action: 'oauth_connect_tiktok_advertiser',
          status: 'ok',
          message: `Connected TikTok Advertiser account ${advertiserName} (${advertiserId}).`,
        });
        auditLogger(
          tenantId,
          userName,
          `Connected TikTok Advertiser account ${advertiserName}`,
          'social_account',
          id
        );
        return res.status(200).type('html').send(
          renderSocialOAuthCallbackHtml({ ok: true, platform: 'tiktok', connectedCount: 1 })
        );
      }

      if (flow === 'tiktok_account_holder') {
        const bizCfg = getTikTokBusinessConfig();
        const tok = await exchangeTikTokAccountHolderCodeForTokens(
          code,
          bizCfg.accountHolderRedirectUri,
          fetchFn
        );
        const openId =
          tok.openId ||
          `ttb_${crypto.createHash('sha256').update(`${tenantId}:${tok.accessToken.slice(0, 24)}`).digest('hex').slice(0, 16)}`;
        const profile = await getTikTokBusinessAccountProfile(tok.accessToken, openId, fetchFn).catch(() => ({
          openId,
          displayName: `TikTok Account ${openId.slice(0, 8)}`,
          username: undefined,
          avatarUrl: undefined,
          followerCount: undefined,
          likesCount: undefined,
          videoCount: undefined,
        }));
        const existing = findSocialAccountByProviderAndType(
          tenantId,
          'tiktok',
          profile.openId,
          'tiktok_business_account'
        );
        const alreadyActive = Boolean(existing && existing.status !== 'disconnected' && existing.enabled !== false);
        if (!alreadyActive) {
          const check = canConsumeResource(currentStore, tenantId, 'connectedSocialAccounts');
          if (!check.allowed) {
            return res.status(check.statusCode).type('html').send(
              renderSocialOAuthCallbackHtml({
                ok: false,
                platform: 'tiktok',
                error: check.message || 'Social account limit reached.',
              })
            );
          }
        }
        const id = existing
          ? existing.id
          : `soc_ttb_${crypto
              .createHash('sha256')
              .update(`${tenantId}:tiktok_business_account:${profile.openId}`)
              .digest('hex')
              .slice(0, 12)}`;
        const now = new Date().toISOString();
        saveSocialAccount({
          id,
          tenantId,
          platform: 'tiktok',
          providerAccountId: profile.openId,
          accountName: profile.displayName,
          username: profile.username,
          accountType: 'tiktok_business_account',
          avatarUrl: profile.avatarUrl,
          status: 'connected',
          enabled: true,
          permissions: buildTikTokBusinessPermissionGrants('tiktok_account_holder', tok.scopes),
          accessTokenEnc: encryptSocialToken(tok.accessToken),
          refreshTokenEnc: tok.refreshToken ? encryptSocialToken(tok.refreshToken) : undefined,
          tokenExpiresAt: tok.expiresAt,
          refreshSupported: Boolean(tok.refreshToken),
          scope: tok.scopes.join(','),
          providerIdentifiers: {
            authMode: 'tiktok_account_holder',
            tokenEndpoint: '/open_api/v1.3/tt_user/oauth2/token/',
            openId: profile.openId,
            businessAppId: bizCfg.appId,
            ...(tok.refreshExpiresAt ? { refreshTokenExpiresAt: tok.refreshExpiresAt } : {}),
            ...(typeof profile.followerCount === 'number' ? { followerCount: String(profile.followerCount) } : {}),
            ...(typeof profile.likesCount === 'number' ? { likesCount: String(profile.likesCount) } : {}),
            ...(typeof profile.videoCount === 'number' ? { videoCount: String(profile.videoCount) } : {}),
          },
          connectedAt: existing?.connectedAt || now,
          connectedBy: userName,
          lastSyncAt: now,
          lastError: undefined,
        });

        pushSyncLog({
          tenantId,
          accountId: id,
          platform: 'tiktok',
          action: 'oauth_connect_tiktok_account_holder',
          status: 'ok',
          message: `Connected TikTok Account Holder @${profile.username || profile.displayName}.`,
        });
        auditLogger(
          tenantId,
          userName,
          `Connected TikTok Account Holder ${profile.displayName}`,
          'social_account',
          id
        );
        return res.status(200).type('html').send(
          renderSocialOAuthCallbackHtml({ ok: true, platform: 'tiktok', connectedCount: 1 })
        );
      }

      if (flow === 'youtube') {
        const ytCfg = getYouTubeConfig();
        const tok = await exchangeYouTubeCodeForTokens(
          code,
          verified.codeVerifier || '',
          ytCfg.redirectUri,
          fetchFn
        );
        const grantedScopes = tok.scope
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const channels = await listYouTubeChannels(tok.accessToken, fetchFn);
        if (channels.length === 0) {
          return res.status(400).type('html').send(
            renderSocialOAuthCallbackHtml({
              ok: false,
              platform: 'youtube',
              error:
                'No YouTube channels were found for this Google account. Create or select a Brand Account with a YouTube channel and try again.',
            })
          );
        }

        const accessTokenEnc = encryptSocialToken(tok.accessToken);
        const refreshTokenEnc = tok.refreshToken ? encryptSocialToken(tok.refreshToken) : undefined;
        const permissions = buildPermissionGrants('youtube', grantedScopes);

        if (channels.length > 1) {
          const candidates: PendingSocialSelectionCandidate[] = channels.map((ch) => {
            const existing = findSocialAccountByProviderAndType(tenantId, 'youtube', ch.channelId, 'youtube_channel');
            return {
              candidateId: ch.channelId,
              providerAccountId: ch.channelId,
              accountName: ch.title,
              username: ch.customUrl,
              accountType: 'youtube_channel',
              avatarUrl: ch.avatarUrl,
              alreadyConnected: Boolean(existing && existing.status !== 'disconnected'),
              existingEnabled: existing ? existing.enabled !== false : undefined,
              accessTokenEnc,
              refreshTokenEnc: refreshTokenEnc || existing?.refreshTokenEnc,
              tokenExpiresAt: tok.expiresAt,
              scope: grantedScopes.join(' '),
              permissions,
              providerIdentifiers: {
                authMode: 'youtube_google_oauth',
                channelId: ch.channelId,
                ...(ch.customUrl ? { customUrl: ch.customUrl } : {}),
                ...(ch.uploadsPlaylistId ? { uploadsPlaylistId: ch.uploadsPlaylistId } : {}),
                ...(typeof ch.subscriberCount === 'number' ? { subscriberCount: String(ch.subscriberCount) } : {}),
                ...(typeof ch.videoCount === 'number' ? { videoCount: String(ch.videoCount) } : {}),
                ...(typeof ch.viewCount === 'number' ? { viewCount: String(ch.viewCount) } : {}),
              },
            };
          });
          const pending = createPendingSocialSelection({
            tenantId,
            userId,
            userName,
            platform: 'youtube',
            flow: 'youtube',
            candidates,
          });
          return res.status(200).type('html').send(
            renderSocialOAuthCallbackHtml({
              ok: true,
              platform: 'youtube',
              pendingSelectionId: pending.id,
              pendingCount: candidates.length,
            })
          );
        }

        const ch = channels[0];
        const existing = findSocialAccountByProviderAndType(tenantId, 'youtube', ch.channelId, 'youtube_channel');
        const alreadyActive = Boolean(existing && existing.status !== 'disconnected' && existing.enabled !== false);
        if (!alreadyActive) {
          const check = canConsumeResource(currentStore, tenantId, 'connectedSocialAccounts');
          if (!check.allowed) {
            return res.status(check.statusCode).type('html').send(
              renderSocialOAuthCallbackHtml({
                ok: false,
                platform: 'youtube',
                error: check.message || 'Social account limit reached.',
              })
            );
          }
        }
        const id = existing
          ? existing.id
          : `soc_yt_${crypto.createHash('sha256').update(`${tenantId}:${ch.channelId}`).digest('hex').slice(0, 12)}`;
        const now = new Date().toISOString();
        saveSocialAccount({
          id,
          tenantId,
          platform: 'youtube',
          providerAccountId: ch.channelId,
          accountName: ch.title,
          username: ch.customUrl,
          accountType: 'youtube_channel',
          avatarUrl: ch.avatarUrl,
          status: 'connected',
          enabled: true,
          permissions,
          accessTokenEnc,
          refreshTokenEnc: refreshTokenEnc || existing?.refreshTokenEnc,
          tokenExpiresAt: tok.expiresAt,
          refreshSupported: Boolean(refreshTokenEnc || existing?.refreshTokenEnc),
          scope: grantedScopes.join(' '),
          providerIdentifiers: {
            authMode: 'youtube_google_oauth',
            channelId: ch.channelId,
            ...(ch.customUrl ? { customUrl: ch.customUrl } : {}),
            ...(ch.uploadsPlaylistId ? { uploadsPlaylistId: ch.uploadsPlaylistId } : {}),
            ...(typeof ch.subscriberCount === 'number' ? { subscriberCount: String(ch.subscriberCount) } : {}),
            ...(typeof ch.videoCount === 'number' ? { videoCount: String(ch.videoCount) } : {}),
            ...(typeof ch.viewCount === 'number' ? { viewCount: String(ch.viewCount) } : {}),
          },
          connectedAt: existing?.connectedAt || now,
          connectedBy: userName,
          lastSyncAt: now,
          lastError: undefined,
        });
        pushSyncLog({
          tenantId,
          accountId: id,
          platform: 'youtube',
          action: 'oauth_connect',
          status: 'ok',
          message: `Connected YouTube channel "${ch.title}" (${ch.channelId}).`,
        });
        auditLogger(tenantId, userName, `Connected YouTube channel ${ch.title}`, 'social_account', id);
        try {
          publishEvent(
            storeGetter(),
            {
              eventName: 'youtube.channel_connected',
              tenantId,
              idempotencyKey: `yt_conn:${id}:${now}`,
              source: 'crm',
              origin: 'employee',
              payload: { accountId: id, channelId: ch.channelId, channelTitle: ch.title },
            },
            { saveStore: storeSaver }
          );
        } catch {
          // non-fatal
        }
        return res.status(200).type('html').send(
          renderSocialOAuthCallbackHtml({ ok: true, platform: 'youtube', connectedCount: 1 })
        );
      }

      // Existing TikTok Login Kit v2 flow (preserved intact, scoped strictly to accountType='tiktok_user')
      const cfg = getTikTokConfig();
      const tok = await exchangeTikTokCodeForTokens(code, cfg.redirectUri, verified.codeVerifier, fetchFn);
      const grantedScopes = tok.scope
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const profile = await getTikTokUserInfo(tok.accessToken, fetchFn, grantedScopes);
      const sameTenantExisting = findSocialAccountByProviderAndType(
        tenantId,
        'tiktok',
        profile.openId,
        'tiktok_user'
      );
      const alreadyActive = Boolean(sameTenantExisting && sameTenantExisting.status !== 'disconnected' && sameTenantExisting.enabled !== false);
      if (!alreadyActive) {
        const check = canConsumeResource(currentStore, tenantId, 'connectedSocialAccounts');
        if (!check.allowed) {
          return res.status(check.statusCode).type('html').send(
            renderSocialOAuthCallbackHtml({ ok: false, platform: 'tiktok', error: check.message || 'Social account limit reached.' })
          );
        }
      }
      const id =
        sameTenantExisting
          ? sameTenantExisting.id
          : `soc_tt_${crypto.createHash('sha256').update(`${tenantId}:${profile.openId}`).digest('hex').slice(0, 12)}`;
      const now = new Date().toISOString();
      saveSocialAccount({
        id,
        tenantId,
        platform: 'tiktok',
        providerAccountId: profile.openId,
        accountName: profile.displayName,
        username: profile.username,
        accountType: 'tiktok_user',
        avatarUrl: profile.avatarUrl,
        status: 'connected',
        enabled: true,
        permissions: buildPermissionGrants('tiktok', grantedScopes),
        accessTokenEnc: encryptSocialToken(tok.accessToken),
        refreshTokenEnc: tok.refreshToken ? encryptSocialToken(tok.refreshToken) : undefined,
        tokenExpiresAt: tok.expiresAt,
        refreshSupported: Boolean(tok.refreshToken),
        scope: grantedScopes.join(','),
        providerIdentifiers: {
          authMode: 'tiktok_login_kit',
          openId: profile.openId,
          ...(profile.unionId ? { unionId: profile.unionId } : {}),
          ...(tok.refreshExpiresAt ? { refreshTokenExpiresAt: tok.refreshExpiresAt } : {}),
          ...(typeof profile.followerCount === 'number' ? { followerCount: String(profile.followerCount) } : {}),
          ...(typeof profile.likesCount === 'number' ? { likesCount: String(profile.likesCount) } : {}),
          ...(typeof profile.videoCount === 'number' ? { videoCount: String(profile.videoCount) } : {}),
        },
        connectedAt: sameTenantExisting?.connectedAt || now,
        connectedBy: userName,
        lastSyncAt: now,
        lastError: undefined,
      });

      pushSyncLog({
        tenantId,
        accountId: id,
        platform: 'tiktok',
        action: 'oauth_connect',
        status: 'ok',
        message: `Connected TikTok account @${profile.username || profile.displayName}.`,
      });
      auditLogger(tenantId, userName, `Connected TikTok account ${profile.displayName}`, 'social_account', id);
      return res.status(200).type('html').send(
        renderSocialOAuthCallbackHtml({ ok: true, platform: 'tiktok', connectedCount: 1 })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OAuth connection failed.';
      pushSyncLog({ tenantId, platform, action: 'oauth_connect', status: 'failed', message: msg });
      return res.status(400).type('html').send(
        renderSocialOAuthCallbackHtml({ ok: false, platform, error: msg })
      );
    }
  };

  app.get('/api/v1/social/oauth/callback/:platform', handleOAuthCallback);
  app.get('/api/v1/social/oauth/callback/:platform/', handleOAuthCallback);

  app.get('/api/v1/social/oauth/selection/:selectionId', requireAuth, requireBusinessAdmin, (req, res) => {
    const selectionId = String(req.params.selectionId || '').trim();
    const selection = getPendingSocialSelection(selectionId);
    if (!selection) {
      return res.status(404).json({
        error: 'Page selection session expired or not found. Reconnect via OAuth to fetch available pages.',
      });
    }
    if (selection.tenantId !== req.auth!.tenantId || selection.userId !== req.auth!.id) {
      return res.status(403).json({ error: 'Forbidden: selection session belongs to another user or workspace.' });
    }
    return res.json({
      selectionId: selection.id,
      platform: selection.platform,
      flow: selection.flow,
      candidates: selection.candidates.map((c) => ({
        candidateId: c.candidateId,
        providerAccountId: c.providerAccountId,
        accountName: c.accountName,
        username: c.username,
        accountType: c.accountType,
        avatarUrl: c.avatarUrl,
        alreadyConnected: c.alreadyConnected,
        existingEnabled: c.existingEnabled,
        linkedPageName: c.linkedPageName,
      })),
    });
  });

  app.post('/api/v1/social/oauth/selection/:selectionId/confirm', requireAuth, requireBusinessAdmin, async (req, res) => {
    const selectionId = String(req.params.selectionId || '').trim();
    const selection = getPendingSocialSelection(selectionId);
    if (!selection) {
      return res.status(404).json({
        error: 'Page selection session expired or not found. Reconnect via OAuth to fetch available pages.',
      });
    }
    if (selection.tenantId !== req.auth!.tenantId || selection.userId !== req.auth!.id) {
      return res.status(403).json({ error: 'Forbidden: selection session belongs to another user or workspace.' });
    }

    const rawIds = (req.body as { selectedIds?: unknown } | undefined)?.selectedIds;
    const selectedSet = new Set(
      Array.isArray(rawIds) ? rawIds.map((v) => String(v || '').trim()).filter(Boolean) : []
    );
    const chosen = selection.candidates.filter((c) => selectedSet.has(c.candidateId));
    if (chosen.length === 0) {
      return res.status(400).json({ error: 'Select at least one page or account to activate in MARKA CRM.' });
    }

    // Count net-new active social account slots required (reconnecting already-active accounts costs 0 new slots)
    let netNewSlots = 0;
    for (const cand of chosen) {
      const existing =
        cand.accountType === 'facebook_page'
          ? findSocialAccountByProvider('facebook', cand.providerAccountId)
          : cand.accountType === 'tiktok_advertiser'
            ? findSocialAccountByProviderAndType(selection.tenantId, 'tiktok', cand.providerAccountId, 'tiktok_advertiser')
            : cand.accountType === 'youtube_channel'
              ? findSocialAccountByProviderAndType(selection.tenantId, 'youtube', cand.providerAccountId, 'youtube_channel')
              : findSocialAccountByProviderAndType(selection.tenantId, 'instagram', cand.providerAccountId, 'instagram_business');
      const isAlreadyActiveForTenant = Boolean(
        existing &&
          existing.tenantId === selection.tenantId &&
          existing.status !== 'disconnected' &&
          existing.enabled !== false
      );
      if (!isAlreadyActiveForTenant) {
        netNewSlots += 1;
      }
    }
    if (netNewSlots > 0) {
      const check = canConsumeResource(storeGetter(), selection.tenantId, 'connectedSocialAccounts', {
        increment: netNewSlots,
      });
      if (!check.allowed) {
        return res.status(check.statusCode).json({
          error: check.message,
          code: check.code,
          resource: check.resource,
          used: check.used,
          limit: check.limit,
          planId: check.planId,
        });
      }
    }

    const now = new Date().toISOString();
    const savedAccounts: SocialAccountRecord[] = [];

    for (const cand of chosen) {
      if (cand.accountType === 'facebook_page') {
        const existing = findSocialAccountByProvider('facebook', cand.providerAccountId);
        const id =
          existing && existing.tenantId === selection.tenantId
            ? existing.id
            : `soc_fb_${crypto
                .createHash('sha256')
                .update(`${selection.tenantId}:${cand.providerAccountId}`)
                .digest('hex')
                .slice(0, 12)}`;
        const record: SocialAccountRecord = {
          id,
          tenantId: selection.tenantId,
          platform: 'facebook',
          providerAccountId: cand.providerAccountId,
          accountName: cand.accountName,
          username: cand.username,
          accountType: 'facebook_page',
          avatarUrl: cand.avatarUrl,
          status: 'connected',
          enabled: true,
          permissions: cand.permissions,
          userTokenEnc: cand.userTokenEnc,
          accessTokenEnc: cand.accessTokenEnc,
          tokenExpiresAt: cand.tokenExpiresAt,
          refreshSupported: false,
          scope: cand.scope,
          providerIdentifiers: { ...cand.providerIdentifiers },
          connectedAt: existing?.connectedAt || now,
          connectedBy: req.auth!.name,
          lastSyncAt: now,
          lastError: undefined,
        };
        saveSocialAccount(record);

        try {
          const pageToken = decryptSocialToken(cand.accessTokenEnc);
          const subscribed = await subscribePageWebhooks(
            cand.providerAccountId,
            pageToken,
            ['messages', 'messaging_postbacks', 'message_deliveries', 'message_reads', 'feed'],
            fetchFn
          )
            .then((r) => Boolean(r.success))
            .catch((err) => {
              pushSyncLog({
                tenantId: selection.tenantId,
                accountId: id,
                platform: 'facebook',
                action: 'webhook_subscribe',
                status: 'failed',
                message: err instanceof Error ? err.message : 'Failed to subscribe Page webhook.',
              });
              return false;
            });
          if (subscribed) {
            updateSocialAccountTokens(id, {
              providerIdentifiers: {
                ...record.providerIdentifiers,
                webhookSubscribed: 'true',
                webhookSubscribedAt: new Date().toISOString(),
              },
            });
          }
        } catch {
          // Keep connected even if webhook subscribe cannot be confirmed
        }
        savedAccounts.push(findSocialAccountById(id) || record);
      } else if (cand.accountType === 'tiktok_advertiser') {
        const existing = findSocialAccountByProviderAndType(
          selection.tenantId,
          'tiktok',
          cand.providerAccountId,
          'tiktok_advertiser'
        );
        const id = existing
          ? existing.id
          : `soc_ttadv_${crypto
              .createHash('sha256')
              .update(`${selection.tenantId}:advertiser:${cand.providerAccountId}`)
              .digest('hex')
              .slice(0, 12)}`;
        const record: SocialAccountRecord = {
          id,
          tenantId: selection.tenantId,
          platform: 'tiktok',
          providerAccountId: cand.providerAccountId,
          accountName: cand.accountName,
          username: cand.username,
          accountType: 'tiktok_advertiser',
          avatarUrl: cand.avatarUrl,
          status: 'connected',
          enabled: true,
          permissions: cand.permissions,
          accessTokenEnc: cand.accessTokenEnc,
          tokenExpiresAt: cand.tokenExpiresAt,
          refreshSupported: false,
          scope: cand.scope,
          providerIdentifiers: {
            ...cand.providerIdentifiers,
            authMode: 'tiktok_advertiser',
            advertiserId: cand.providerAccountId,
          },
          connectedAt: existing?.connectedAt || now,
          connectedBy: req.auth!.name,
          lastSyncAt: now,
          lastError: undefined,
        };
        saveSocialAccount(record);
        savedAccounts.push(findSocialAccountById(id) || record);
      } else if (cand.accountType === 'youtube_channel') {
        const existing = findSocialAccountByProviderAndType(
          selection.tenantId,
          'youtube',
          cand.providerAccountId,
          'youtube_channel'
        );
        const id = existing
          ? existing.id
          : `soc_yt_${crypto
              .createHash('sha256')
              .update(`${selection.tenantId}:${cand.providerAccountId}`)
              .digest('hex')
              .slice(0, 12)}`;
        const record: SocialAccountRecord = {
          id,
          tenantId: selection.tenantId,
          platform: 'youtube',
          providerAccountId: cand.providerAccountId,
          accountName: cand.accountName,
          username: cand.username,
          accountType: 'youtube_channel',
          avatarUrl: cand.avatarUrl,
          status: 'connected',
          enabled: true,
          permissions: cand.permissions,
          accessTokenEnc: cand.accessTokenEnc,
          refreshTokenEnc: cand.refreshTokenEnc || existing?.refreshTokenEnc,
          tokenExpiresAt: cand.tokenExpiresAt,
          refreshSupported: Boolean(cand.refreshTokenEnc || existing?.refreshTokenEnc),
          scope: cand.scope,
          providerIdentifiers: { ...cand.providerIdentifiers },
          connectedAt: existing?.connectedAt || now,
          connectedBy: req.auth!.name,
          lastSyncAt: now,
          lastError: undefined,
        };
        saveSocialAccount(record);
        try {
          publishEvent(
            storeGetter(),
            {
              eventName: 'youtube.channel_connected',
              tenantId: selection.tenantId,
              idempotencyKey: `yt_conn:${id}:${now}`,
              source: 'crm',
              origin: 'employee',
              payload: { accountId: id, channelId: cand.providerAccountId, channelTitle: cand.accountName },
            },
            { saveStore: storeSaver }
          );
        } catch {
          // non-fatal
        }
        savedAccounts.push(findSocialAccountById(id) || record);
      } else {
        const existing = findSocialAccountByProviderAndType(
          selection.tenantId,
          'instagram',
          cand.providerAccountId,
          'instagram_business'
        );
        const id = existing
          ? existing.id
          : `soc_ig_${crypto
              .createHash('sha256')
              .update(`${selection.tenantId}:${cand.providerAccountId}`)
              .digest('hex')
              .slice(0, 12)}`;
        const record: SocialAccountRecord = {
          id,
          tenantId: selection.tenantId,
          platform: 'instagram',
          providerAccountId: cand.providerAccountId,
          accountName: cand.accountName,
          username: cand.username,
          accountType: 'instagram_business',
          avatarUrl: cand.avatarUrl,
          status: 'connected',
          enabled: true,
          permissions: cand.permissions,
          userTokenEnc: cand.userTokenEnc,
          accessTokenEnc: cand.accessTokenEnc,
          tokenExpiresAt: cand.tokenExpiresAt,
          refreshSupported: false,
          scope: cand.scope,
          providerIdentifiers: { ...cand.providerIdentifiers },
          connectedAt: existing?.connectedAt || now,
          connectedBy: req.auth!.name,
          lastSyncAt: now,
          lastError: undefined,
        };
        saveSocialAccount(record);

        if (cand.linkedPageId) {
          try {
            const pageToken = decryptSocialToken(cand.accessTokenEnc);
            const subscribed = await subscribePageWebhooks(
              cand.linkedPageId,
              pageToken,
              ['messages', 'messaging_postbacks', 'message_deliveries', 'message_reads'],
              fetchFn
            )
              .then((r) => Boolean(r.success))
              .catch((err) => {
                pushSyncLog({
                  tenantId: selection.tenantId,
                  accountId: id,
                  platform: 'instagram',
                  action: 'webhook_subscribe',
                  status: 'failed',
                  message: err instanceof Error ? err.message : 'Failed to subscribe Instagram Page webhook.',
                });
                return false;
              });
            if (subscribed) {
              updateSocialAccountTokens(id, {
                providerIdentifiers: {
                  ...record.providerIdentifiers,
                  webhookSubscribed: 'true',
                  webhookSubscribedAt: new Date().toISOString(),
                },
              });
            }
          } catch {
            // Keep connected even if webhook subscribe cannot be confirmed
          }
        }
        savedAccounts.push(findSocialAccountById(id) || record);
      }
    }

    deletePendingSocialSelection(selection.id);

    pushSyncLog({
      tenantId: selection.tenantId,
      platform: selection.platform,
      action: 'oauth_connect_selected',
      status: 'ok',
      message: `Activated ${savedAccounts.length} selected ${PLATFORM_LABELS[selection.platform]} account(s)/page(s) (${selection.candidates.length - savedAccounts.length} unselected ignored).`,
    });
    auditLogger(
      selection.tenantId,
      req.auth!.name,
      `Activated ${savedAccounts.length} selected ${PLATFORM_LABELS[selection.platform]} page(s)/account(s)`,
      'social_account',
      selection.platform
    );

    return res.json({
      connectedCount: savedAccounts.length,
      accounts: savedAccounts.map(toFreshPublicAccount),
    });
  });

  // ==================== ACCOUNT MANAGEMENT ====================

  app.get('/api/v1/social/accounts', requireAuth, requireSettingsView, (req, res) => {
    res.json({ accounts: listSocialAccounts(req.auth!.tenantId).map(toFreshPublicAccount) });
  });

  function resolveOwnedAccount(req: Request, res: Response): SocialAccountRecord | null {
    const account = findSocialAccountById(String(req.params.id || ''));
    if (!account || account.tenantId !== req.auth!.tenantId) {
      res.status(404).json({ error: 'Social account not found.' });
      return null;
    }
    return account;
  }

  /**
   * Returns a valid TikTok access token, automatically refreshing via encrypted refresh_token
   * when expired or within 5 minutes of expiration (TikTok access tokens expire every 24h).
   */
  async function ensureFreshTikTokToken(account: SocialAccountRecord): Promise<string> {
    if (!account.accessTokenEnc) {
      throw new TikTokApiError('TikTok account is disconnected. Reconnect via OAuth.', 401, 'access_token_invalid');
    }
    // TikTok for Business Advertiser tokens are long-lived Marketing API tokens (no refresh_token).
    if (isTikTokAdvertiserAccount(account)) {
      return decryptSocialToken(account.accessTokenEnc);
    }

    const expiresMs = account.tokenExpiresAt ? new Date(account.tokenExpiresAt).getTime() : NaN;
    const isNearExpiry = Number.isFinite(expiresMs) && expiresMs - Date.now() <= 5 * 60 * 1000;

    if (!isNearExpiry || !account.refreshTokenEnc) {
      return decryptSocialToken(account.accessTokenEnc);
    }

    try {
      const refreshTok = decryptSocialToken(account.refreshTokenEnc);
      const isBusinessHolder = isTikTokBusinessAccount(account);
      const refreshed = isBusinessHolder
        ? await refreshTikTokAccountHolderAccessToken(refreshTok, fetchFn)
        : await refreshTikTokAccessToken(refreshTok, fetchFn);
      const granted = refreshed.scope
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const now = new Date().toISOString();
      updateSocialAccountTokens(account.id, {
        accessTokenEnc: encryptSocialToken(refreshed.accessToken),
        refreshTokenEnc: refreshed.refreshToken ? encryptSocialToken(refreshed.refreshToken) : account.refreshTokenEnc,
        tokenExpiresAt: refreshed.expiresAt,
        lastRefreshAt: now,
        lastError: undefined,
        status: 'connected',
        scope: granted.length ? granted.join(',') : account.scope,
        permissions: granted.length
          ? isBusinessHolder
            ? buildTikTokBusinessPermissionGrants('tiktok_account_holder', granted)
            : buildPermissionGrants('tiktok', granted)
          : account.permissions,
        providerIdentifiers: {
          ...account.providerIdentifiers,
          ...(refreshed.refreshExpiresAt ? { refreshTokenExpiresAt: refreshed.refreshExpiresAt } : {}),
        },
      });
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: 'tiktok',
        action: isBusinessHolder ? 'token_auto_refresh_tiktok_account_holder' : 'token_auto_refresh',
        status: 'ok',
        message: isBusinessHolder
          ? 'TikTok Business Account Holder access token refreshed automatically before expiry.'
          : 'TikTok access token refreshed automatically before expiry.',
      });
      return refreshed.accessToken;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'TikTok automatic token refresh failed.';
      setSocialAccountStatus(account.id, 'needs_reauth', msg);
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: 'tiktok',
        action: 'token_auto_refresh',
        status: 'failed',
        message: msg,
      });
      throw new TikTokApiError(msg, 401, 'access_token_invalid');
    }
  }

  async function ensureFreshYouTubeToken(account: SocialAccountRecord): Promise<string> {
    if (!account.accessTokenEnc) {
      throw new YouTubeApiError('YouTube channel is disconnected. Reconnect via Google OAuth.', 401, 'authError');
    }
    const expiresMs = account.tokenExpiresAt ? new Date(account.tokenExpiresAt).getTime() : NaN;
    const isNearExpiry = Number.isFinite(expiresMs) && expiresMs - Date.now() <= 5 * 60 * 1000;
    if (!isNearExpiry || !account.refreshTokenEnc) {
      return decryptSocialToken(account.accessTokenEnc);
    }
    try {
      const refreshTok = decryptSocialToken(account.refreshTokenEnc);
      const refreshed = await refreshYouTubeAccessToken(refreshTok, fetchFn);
      const granted = refreshed.scope
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const now = new Date().toISOString();
      updateSocialAccountTokens(account.id, {
        accessTokenEnc: encryptSocialToken(refreshed.accessToken),
        tokenExpiresAt: refreshed.expiresAt,
        lastRefreshAt: now,
        lastError: undefined,
        status: 'connected',
        ...(granted.length
          ? {
              scope: granted.join(' '),
              permissions: buildPermissionGrants('youtube', granted),
            }
          : {}),
      });
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: 'youtube',
        action: 'token_auto_refresh',
        status: 'ok',
        message: 'YouTube Google OAuth access token refreshed automatically before expiry.',
      });
      return refreshed.accessToken;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'YouTube automatic token refresh failed.';
      setSocialAccountStatus(account.id, 'needs_reauth', msg);
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: 'youtube',
        action: 'token_auto_refresh',
        status: 'failed',
        message: msg,
      });
      throw new YouTubeApiError(msg, 401, 'authError');
    }
  }

  app.post('/api/v1/social/accounts/:id/refresh', requireAuth, requireBusinessAdmin, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    const now = new Date().toISOString();

    try {
      if (account.platform === 'youtube') {
        if (!account.refreshTokenEnc) {
          return res.status(400).json({
            error: 'No Google refresh token stored for this YouTube channel. Reconnect via Google OAuth to grant offline access.',
          });
        }
        const refreshTok = decryptSocialToken(account.refreshTokenEnc);
        const refreshed = await refreshYouTubeAccessToken(refreshTok, fetchFn);
        const granted = refreshed.scope
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const channels = await listYouTubeChannels(refreshed.accessToken, fetchFn).catch(() => []);
        const matched = channels.find((c) => c.channelId === account.providerAccountId) || channels[0];
        const updated = updateSocialAccountTokens(account.id, {
          accessTokenEnc: encryptSocialToken(refreshed.accessToken),
          tokenExpiresAt: refreshed.expiresAt,
          accountName: matched?.title || account.accountName,
          username: matched?.customUrl || account.username,
          avatarUrl: matched?.avatarUrl || account.avatarUrl,
          lastRefreshAt: now,
          lastError: undefined,
          status: 'connected',
          ...(granted.length
            ? {
                scope: granted.join(' '),
                permissions: buildPermissionGrants('youtube', granted),
              }
            : {}),
          providerIdentifiers: {
            ...account.providerIdentifiers,
            ...(matched?.uploadsPlaylistId ? { uploadsPlaylistId: matched.uploadsPlaylistId } : {}),
            ...(typeof matched?.subscriberCount === 'number'
              ? { subscriberCount: String(matched.subscriberCount) }
              : {}),
            ...(typeof matched?.videoCount === 'number' ? { videoCount: String(matched.videoCount) } : {}),
            ...(typeof matched?.viewCount === 'number' ? { viewCount: String(matched.viewCount) } : {}),
          },
        });
        pushSyncLog({
          tenantId: account.tenantId,
          accountId: account.id,
          platform: 'youtube',
          action: 'token_refresh',
          status: 'ok',
          message: 'YouTube Google OAuth access token refreshed.',
        });
        return res.json({ account: toFreshPublicAccount(updated!) });
      }

      if (account.platform === 'tiktok') {
        if (isTikTokAdvertiserAccount(account)) {
          if (!account.accessTokenEnc) {
            return res.status(400).json({ error: 'Account is disconnected. Reconnect via TikTok Advertiser OAuth.' });
          }
          const accessToken = decryptSocialToken(account.accessTokenEnc);
          const ttBizCfg = getTikTokBusinessConfig();
          const advertisers = await getTikTokBusinessAdvertisers(
            accessToken,
            ttBizCfg.appId,
            ttBizCfg.appSecret,
            fetchFn
          );
          const matched = advertisers.find((a) => a.advertiserId === account.providerAccountId);
          const updated = updateSocialAccountTokens(account.id, {
            accountName: matched?.advertiserName || account.accountName,
            lastRefreshAt: now,
            lastError: undefined,
            status: 'connected',
          });
          pushSyncLog({
            tenantId: account.tenantId,
            accountId: account.id,
            platform: 'tiktok',
            action: 'token_verify_tiktok_advertiser',
            status: 'ok',
            message: 'TikTok Advertiser Marketing API token verified.',
          });
          return res.json({ account: toFreshPublicAccount(updated!) });
        }

        if (!account.refreshTokenEnc) {
          return res.status(400).json({ error: 'No refresh token stored. Please reconnect this TikTok account.' });
        }
        const refreshTok = decryptSocialToken(account.refreshTokenEnc);
        const isBusinessHolder = isTikTokBusinessAccount(account);
        const refreshed = isBusinessHolder
          ? await refreshTikTokAccountHolderAccessToken(refreshTok, fetchFn)
          : await refreshTikTokAccessToken(refreshTok, fetchFn);
        const granted = refreshed.scope
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const updated = updateSocialAccountTokens(account.id, {
          accessTokenEnc: encryptSocialToken(refreshed.accessToken),
          refreshTokenEnc: refreshed.refreshToken ? encryptSocialToken(refreshed.refreshToken) : account.refreshTokenEnc,
          tokenExpiresAt: refreshed.expiresAt,
          lastRefreshAt: now,
          lastError: undefined,
          status: 'connected',
          scope: granted.length ? granted.join(',') : account.scope,
          permissions: granted.length
            ? isBusinessHolder
              ? buildTikTokBusinessPermissionGrants('tiktok_account_holder', granted)
              : buildPermissionGrants('tiktok', granted)
            : account.permissions,
          providerIdentifiers: {
            ...account.providerIdentifiers,
            ...(refreshed.refreshExpiresAt ? { refreshTokenExpiresAt: refreshed.refreshExpiresAt } : {}),
          },
        });
        pushSyncLog({
          tenantId: account.tenantId,
          accountId: account.id,
          platform: 'tiktok',
          action: isBusinessHolder ? 'token_refresh_tiktok_account_holder' : 'token_refresh',
          status: 'ok',
          message: isBusinessHolder
            ? 'TikTok Account Holder access token refreshed.'
            : 'TikTok access token refreshed.',
        });
        return res.json({ account: toFreshPublicAccount(updated!) });
      }

      if (!account.accessTokenEnc) {
        return res.status(400).json({ error: 'Account is disconnected. Reconnect via OAuth.' });
      }
      const accessToken = decryptSocialToken(account.accessTokenEnc);

      if (isInstagramLoginAccount(account)) {
        const refreshed = await refreshInstagramLoginLongLivedToken(accessToken, fetchFn);
        const profile = await getInstagramLoginProfile(refreshed.accessToken, fetchFn).catch(() => null);
        const updated = updateSocialAccountTokens(account.id, {
          accessTokenEnc: encryptSocialToken(refreshed.accessToken),
          tokenExpiresAt: refreshed.expiresAt || account.tokenExpiresAt,
          accountName: profile?.name || account.accountName,
          username: profile?.username || account.username,
          avatarUrl: profile?.profilePictureUrl || account.avatarUrl,
          lastRefreshAt: now,
          lastError: undefined,
          status: 'connected',
        });
        pushSyncLog({
          tenantId: account.tenantId,
          accountId: account.id,
          platform: 'instagram',
          action: 'token_refresh_instagram_login',
          status: 'ok',
          message: 'Instagram Login long-lived token refreshed.',
        });
        return res.json({ account: toFreshPublicAccount(updated!) });
      }

      const info = await verifyMetaTokenInfo(
        accessToken,
        account.providerAccountId,
        account.platform === 'instagram' ? 'id,name,username' : 'id,name,username',
        fetchFn
      );
      const updated = updateSocialAccountTokens(account.id, {
        accountName: info.name || account.accountName,
        username: info.username || account.username,
        lastRefreshAt: now,
        lastError: undefined,
        status: 'connected',
      });
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: account.platform,
        action: 'token_verify',
        status: 'ok',
        message: 'Meta account token verified.',
      });
      return res.json({ account: toPublicSocialAccount(updated!) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Token refresh failed.';
      setSocialAccountStatus(account.id, isTokenExpiredError(err) ? 'needs_reauth' : 'error', msg);
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: account.platform,
        action: 'token_refresh',
        status: 'failed',
        message: msg,
      });
      return res.status(mapProviderErrorStatus(err)).json({ error: msg });
    }
  });

  app.post('/api/v1/social/accounts/:id/sync', requireAuth, requireBusinessAdmin, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is disconnected. Connect via OAuth first.' });
    }

    try {
      if (account.platform === 'youtube') {
        const freshTok = await ensureFreshYouTubeToken(account);
        const channels = await listYouTubeChannels(freshTok, fetchFn);
        const matched = channels.find((c) => c.channelId === account.providerAccountId) || channels[0];
        if (!matched) {
          return res.status(404).json({ error: 'Authorized YouTube channel was not returned by YouTube Data API.' });
        }
        const updated = updateSocialAccountTokens(account.id, {
          accountName: matched.title,
          username: matched.customUrl || account.username,
          avatarUrl: matched.avatarUrl || account.avatarUrl,
          status: 'connected',
          lastSyncAt: new Date().toISOString(),
          lastError: undefined,
          providerIdentifiers: {
            ...account.providerIdentifiers,
            channelId: matched.channelId,
            ...(matched.customUrl ? { customUrl: matched.customUrl } : {}),
            ...(matched.uploadsPlaylistId ? { uploadsPlaylistId: matched.uploadsPlaylistId } : {}),
            ...(typeof matched.subscriberCount === 'number'
              ? { subscriberCount: String(matched.subscriberCount) }
              : {}),
            ...(typeof matched.videoCount === 'number' ? { videoCount: String(matched.videoCount) } : {}),
            ...(typeof matched.viewCount === 'number' ? { viewCount: String(matched.viewCount) } : {}),
          },
        });
        pushSyncLog({
          tenantId: account.tenantId,
          accountId: account.id,
          platform: 'youtube',
          action: 'sync',
          status: 'ok',
          message: `Synced YouTube channel "${matched.title}" (${matched.videoCount ?? 0} videos, ${matched.subscriberCount ?? 0} subscribers).`,
        });
        return res.json({ account: toFreshPublicAccount(updated!) });
      }

      const token = decryptSocialToken(account.accessTokenEnc);
      if (account.platform === 'tiktok') {
        if (isTikTokAdvertiserAccount(account)) {
          const ttBizCfg = getTikTokBusinessConfig();
          const advertisers = await getTikTokBusinessAdvertisers(
            token,
            ttBizCfg.appId,
            ttBizCfg.appSecret,
            fetchFn
          );
          const matched = advertisers.find((a) => a.advertiserId === account.providerAccountId);
          const updated = updateSocialAccountTokens(account.id, {
            accountName: matched?.advertiserName || account.accountName,
            status: 'connected',
            lastSyncAt: new Date().toISOString(),
            lastError: undefined,
          });
          pushSyncLog({
            tenantId: account.tenantId,
            accountId: account.id,
            platform: 'tiktok',
            action: 'sync_tiktok_advertiser',
            status: 'ok',
            message: `Synced TikTok Advertiser account ${matched?.advertiserName || account.providerAccountId}.`,
          });
          return res.json({ account: toFreshPublicAccount(updated!) });
        }

        const freshTok = await ensureFreshTikTokToken(account);
        if (isTikTokBusinessAccount(account)) {
          const profile = await getTikTokBusinessAccountProfile(freshTok, account.providerAccountId, fetchFn);
          const updated = updateSocialAccountTokens(account.id, {
            accountName: profile.displayName || account.accountName,
            username: profile.username || account.username,
            avatarUrl: profile.avatarUrl || account.avatarUrl,
            status: 'connected',
            lastSyncAt: new Date().toISOString(),
            lastError: undefined,
            providerIdentifiers: {
              ...account.providerIdentifiers,
              ...(typeof profile.followerCount === 'number'
                ? { followerCount: String(profile.followerCount) }
                : {}),
              ...(typeof profile.followingCount === 'number'
                ? { followingCount: String(profile.followingCount) }
                : {}),
              ...(typeof profile.likesCount === 'number' ? { likesCount: String(profile.likesCount) } : {}),
              ...(typeof profile.videoCount === 'number' ? { videoCount: String(profile.videoCount) } : {}),
            },
          });
          pushSyncLog({
            tenantId: account.tenantId,
            accountId: account.id,
            platform: 'tiktok',
            action: 'sync_tiktok_account_holder',
            status: 'ok',
            message: `Synced TikTok Account Holder profile (${profile.videoCount ?? 0} videos, ${profile.followerCount ?? 0} followers).`,
          });
          return res.json({ account: toFreshPublicAccount(updated!) });
        }

        const scopes = (account.scope || '')
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const profile = await getTikTokUserInfo(freshTok, fetchFn, scopes);
        const updated = updateSocialAccountTokens(account.id, {
          accountName: profile.displayName,
          username: profile.username,
          avatarUrl: profile.avatarUrl,
          status: 'connected',
          lastSyncAt: new Date().toISOString(),
          lastError: undefined,
          providerIdentifiers: {
            ...account.providerIdentifiers,
            ...(typeof profile.followerCount === 'number' ? { followerCount: String(profile.followerCount) } : {}),
            ...(typeof profile.likesCount === 'number' ? { likesCount: String(profile.likesCount) } : {}),
            ...(typeof profile.videoCount === 'number' ? { videoCount: String(profile.videoCount) } : {}),
          },
        });
        pushSyncLog({
          tenantId: account.tenantId,
          accountId: account.id,
          platform: 'tiktok',
          action: 'sync',
          status: 'ok',
          message: `Synced TikTok profile (${profile.videoCount ?? 0} videos, ${profile.followerCount ?? 0} followers).`,
        });
        return res.json({ account: toPublicSocialAccount(updated!) });
      }

      if (isInstagramLoginAccount(account)) {
        const profile = await getInstagramLoginProfile(token, fetchFn);
        let webhookSubscribed = account.providerIdentifiers.webhookSubscribed;
        let webhookSubscribedAt = account.providerIdentifiers.webhookSubscribedAt;
        if (
          hasGrantedScope(account, 'instagram_business_manage_messages') ||
          hasGrantedScope(account, 'instagram_business_manage_comments') ||
          account.permissions.length === 0
        ) {
          const fields = [
            ...(hasGrantedScope(account, 'instagram_business_manage_messages') || account.permissions.length === 0
              ? ['messages', 'messaging_postbacks', 'messaging_seen']
              : []),
            ...(hasGrantedScope(account, 'instagram_business_manage_comments') ? ['comments'] : []),
          ];
          const subOk = await subscribeInstagramLoginWebhooks(token, fields, fetchFn)
            .then((r) => Boolean(r.success))
            .catch(() => false);
          if (subOk) {
            webhookSubscribed = 'true';
            webhookSubscribedAt = new Date().toISOString();
          }
        }
        const updated = updateSocialAccountTokens(account.id, {
          accountName: profile.name || profile.username || account.accountName,
          username: profile.username || account.username,
          avatarUrl: profile.profilePictureUrl || account.avatarUrl,
          status: 'connected',
          lastSyncAt: new Date().toISOString(),
          lastError: undefined,
          providerIdentifiers: {
            ...account.providerIdentifiers,
            authMode: 'instagram_login',
            igUserId: profile.userId,
            appScopedId: profile.appScopedId,
            ...(typeof profile.followersCount === 'number'
              ? { followersCount: String(profile.followersCount) }
              : {}),
            ...(typeof profile.mediaCount === 'number'
              ? { mediaCount: String(profile.mediaCount) }
              : {}),
            ...(webhookSubscribed ? { webhookSubscribed } : {}),
            ...(webhookSubscribedAt ? { webhookSubscribedAt } : {}),
          },
        });
        const inboxSync = await syncAccountConversations(updated || account).catch((syncErr) => ({
          conversationsSynced: 0,
          messagesSynced: 0,
          error: syncErr instanceof Error ? syncErr.message : 'Conversation sync skipped',
        }));
        pushSyncLog({
          tenantId: account.tenantId,
          accountId: account.id,
          platform: 'instagram',
          action: 'sync_instagram_login',
          status: 'ok',
          message: `Synced Instagram Login account @${profile.username || profile.userId} (${inboxSync.messagesSynced} messages pulled).`,
        });
        return res.json({ account: toFreshPublicAccount(updated!), inboxSync });
      }

      const info = await verifyMetaTokenInfo(token, account.providerAccountId, 'id,name,username', fetchFn);
      let webhookSubscribed = account.providerIdentifiers.webhookSubscribed;
      let webhookSubscribedAt = account.providerIdentifiers.webhookSubscribedAt;
      const subPageId =
        account.platform === 'instagram'
          ? account.providerIdentifiers.linkedPageId
          : account.providerAccountId;
      if (subPageId) {
        const subFields =
          account.platform === 'instagram'
            ? ['messages', 'messaging_postbacks', 'message_deliveries', 'message_reads']
            : ['messages', 'messaging_postbacks', 'message_deliveries', 'message_reads', 'feed'];
        const subOk = await subscribePageWebhooks(subPageId, token, subFields, fetchFn)
          .then((r) => Boolean(r.success))
          .catch(() => false);
        if (subOk) {
          webhookSubscribed = 'true';
          webhookSubscribedAt = new Date().toISOString();
        }
      }
      touchSocialAccountSync(account.id);
      const updated = updateSocialAccountTokens(account.id, {
        accountName: info.name || account.accountName,
        username: info.username || account.username,
        status: 'connected',
        lastError: undefined,
        providerIdentifiers: {
          ...account.providerIdentifiers,
          ...(webhookSubscribed ? { webhookSubscribed } : {}),
          ...(webhookSubscribedAt ? { webhookSubscribedAt } : {}),
        },
      });
      const inboxSync = await syncAccountConversations(updated || account).catch((syncErr) => ({
        conversationsSynced: 0,
        messagesSynced: 0,
        error: syncErr instanceof Error ? syncErr.message : 'Conversation sync skipped',
      }));
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: account.platform,
        action: 'sync',
        status: 'ok',
        message: `Synced ${PLATFORM_LABELS[account.platform]} account ${info.name || account.accountName} (${inboxSync.messagesSynced} messages pulled).`,
      });
      return res.json({ account: toFreshPublicAccount(updated!), inboxSync });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Account sync failed.';
      setSocialAccountStatus(account.id, isTokenExpiredError(err) ? 'needs_reauth' : 'error', msg);
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: account.platform,
        action: 'sync',
        status: 'failed',
        message: msg,
      });
      return res.status(mapProviderErrorStatus(err)).json({ error: msg });
    }
  });

  app.post('/api/v1/social/accounts/:id/webhook-subscribe', requireAuth, requireBusinessAdmin, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (account.platform === 'tiktok') {
      return res.status(400).json({ error: 'TikTok webhook subscriptions are configured in the TikTok Developer Portal.' });
    }
    if (account.platform === 'youtube') {
      return res.status(400).json({ error: 'YouTube uses polling via YouTube Data API v3 rather than Meta-style page webhooks.' });
    }
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is disconnected. Connect via OAuth first.' });
    }
    if (isInstagramLoginAccount(account)) {
      try {
        const token = decryptSocialToken(account.accessTokenEnc);
        const fields = ['messages', 'comments', 'messaging_postbacks', 'messaging_seen'];
        const result = await subscribeInstagramLoginWebhooks(token, fields, fetchFn);
        const updated = updateSocialAccountTokens(account.id, {
          providerIdentifiers: {
            ...account.providerIdentifiers,
            webhookSubscribed: result.success ? 'true' : 'false',
            webhookSubscribedAt: new Date().toISOString(),
          },
        });
        pushSyncLog({
          tenantId: account.tenantId,
          accountId: account.id,
          platform: 'instagram',
          action: 'webhook_subscribe_instagram_login',
          status: result.success ? 'ok' : 'failed',
          message: result.success
            ? `Subscribed Instagram Login account to ${fields.join(', ')}.`
            : 'Meta did not confirm Instagram Login webhook subscription.',
        });
        return res.json({ account: toFreshPublicAccount(updated!), subscribed: Boolean(result.success) });
      } catch (err) {
        const msg = formatInstagramLoginError(err);
        if (isTokenExpiredError(err)) setSocialAccountStatus(account.id, 'needs_reauth', msg);
        pushSyncLog({
          tenantId: account.tenantId,
          accountId: account.id,
          platform: 'instagram',
          action: 'webhook_subscribe_instagram_login',
          status: 'failed',
          message: msg,
        });
        return res.status(mapProviderErrorStatus(err)).json({ error: msg });
      }
    }
    const pageId = account.platform === 'instagram' ? account.providerIdentifiers.linkedPageId : account.providerAccountId;
    if (!pageId) {
      return res.status(400).json({ error: 'No linked Facebook Page ID found for webhook subscription.' });
    }
    try {
      const token = decryptSocialToken(account.accessTokenEnc);
      const fields =
        account.platform === 'instagram'
          ? ['messages', 'messaging_postbacks', 'message_deliveries', 'message_reads']
          : ['messages', 'messaging_postbacks', 'message_deliveries', 'message_reads', 'feed'];
      const result = await subscribePageWebhooks(pageId, token, fields, fetchFn);
      const updated = updateSocialAccountTokens(account.id, {
        providerIdentifiers: {
          ...account.providerIdentifiers,
          webhookSubscribed: result.success ? 'true' : 'false',
          webhookSubscribedAt: new Date().toISOString(),
        },
      });
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: account.platform,
        action: 'webhook_subscribe',
        status: result.success ? 'ok' : 'failed',
        message: result.success
          ? `Subscribed Page ${pageId} to ${fields.join(', ')}.`
          : `Meta did not confirm subscription for Page ${pageId}.`,
      });
      return res.json({ account: toFreshPublicAccount(updated!), subscribed: Boolean(result.success) });
    } catch (err) {
      const msg = formatMetaMessagingError(err, account.platform);
      if (isTokenExpiredError(err)) setSocialAccountStatus(account.id, 'needs_reauth', msg);
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: account.platform,
        action: 'webhook_subscribe',
        status: 'failed',
        message: msg,
      });
      return res.status(mapProviderErrorStatus(err)).json({ error: msg });
    }
  });

  const handleDisconnect = async (req: Request, res: Response) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    let revokedRemotely = false;
    if (account.platform === 'youtube') {
      const tokenToRevoke = account.refreshTokenEnc
        ? decryptSocialToken(account.refreshTokenEnc)
        : account.accessTokenEnc
          ? decryptSocialToken(account.accessTokenEnc)
          : null;
      if (tokenToRevoke) {
        const rev = await revokeYouTubeToken(tokenToRevoke, fetchFn).catch(() => ({ revoked: false }));
        revokedRemotely = rev.revoked;
      }
    }
    const updated = markSocialAccountDisconnected(
      account.id,
      `Disconnected by ${req.auth!.name}${revokedRemotely ? ' (Google OAuth token revoked)' : ''}`
    );
    auditLogger(
      account.tenantId,
      req.auth!.name,
      `Disconnected ${PLATFORM_LABELS[account.platform]} account ${account.accountName}`,
      'social_account',
      account.id
    );
    res.json({ account: updated ? toPublicSocialAccount(updated) : null, disconnected: true, revokedRemotely });
  };

  app.patch('/api/v1/social/accounts/:id/toggle', requireAuth, requireBusinessAdmin, (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    const { enabled } = (req.body || {}) as { enabled?: unknown };
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be a boolean.' });
    }
    if (enabled && (account.enabled === false || account.status === 'disconnected')) {
      const check = canConsumeResource(storeGetter(), account.tenantId, 'connectedSocialAccounts');
      if (!check.allowed) {
        return res.status(check.statusCode).json({
          error: check.message,
          code: check.code,
          resource: check.resource,
          used: check.used,
          limit: check.limit,
          planId: check.planId,
        });
      }
    }
    const updated = setSocialAccountEnabled(account.id, enabled);
    if (!updated) return res.status(404).json({ error: 'Account not found.' });
    pushSyncLog({
      tenantId: account.tenantId,
      accountId: account.id,
      platform: account.platform,
      action: enabled ? 'enable_account' : 'disable_account',
      status: 'ok',
      message: `${enabled ? 'Enabled' : 'Disabled'} ${account.accountName} in CRM by ${req.auth!.name}.`,
    });
    auditLogger(
      account.tenantId,
      req.auth!.name,
      `${enabled ? 'Enabled' : 'Disabled'} ${PLATFORM_LABELS[account.platform]} account ${account.accountName} in CRM`,
      'social_account',
      account.id
    );
    return res.json({ account: toFreshPublicAccount(updated) });
  });

  app.post('/api/v1/social/accounts/:id/disconnect', requireAuth, requireBusinessAdmin, handleDisconnect);

  app.delete('/api/v1/social/accounts/:id', requireAuth, requireBusinessAdmin, (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    deleteSocialAccountRecord(account.id);
    pushSyncLog({
      tenantId: account.tenantId,
      accountId: account.id,
      platform: account.platform,
      action: 'remove_account',
      status: 'ok',
      message: `Removed ${account.accountName} from MARKA CRM by ${req.auth!.name}.`,
    });
    auditLogger(
      account.tenantId,
      req.auth!.name,
      `Removed ${PLATFORM_LABELS[account.platform]} account ${account.accountName}`,
      'social_account',
      account.id
    );
    res.json({ deleted: true, id: account.id });
  });

  // ==================== MEDIA UPLOAD (SIGNED PUBLIC FETCH FOR PROVIDERS) ====================

  const socialMediaStorage = createMediaStorage();
  const ephemeralMediaSigningKey = crypto.randomBytes(32).toString('hex');
  const getMediaSigningSecret = (): string =>
    process.env.SOCIAL_TOKEN_ENCRYPTION_KEY ||
    process.env.WA_AUTH_ENCRYPTION_KEY ||
    ephemeralMediaSigningKey;

  const signSocialMediaUrl = (tenantId: string, storageKey: string, expUnixSec: number): string => {
    return crypto
      .createHmac('sha256', getMediaSigningSecret())
      .update(`${tenantId}:${storageKey}:${expUnixSec}`)
      .digest('hex');
  };

  const verifySocialMediaSignature = (
    tenantId: string,
    storageKey: string,
    expRaw: string,
    sigRaw: string
  ): boolean => {
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
    if (!/^[a-f0-9]{64}$/i.test(sigRaw)) return false;
    const expected = signSocialMediaUrl(tenantId, storageKey, exp);
    try {
      return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(sigRaw, 'hex'));
    } catch {
      return false;
    }
  };

  const SOCIAL_MEDIA_MIME_EXT_CONTENT_TYPE: Record<string, string> = {
    ...EXT_TO_SOCIAL_MIME,
  };

  const extractSafeRequestOrigin = (req: Request): string | undefined => {
    const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (!rawHost || !/^[a-z0-9.-]+(:\d{1,5})?$/.test(rawHost)) return undefined;
    const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (rawProto !== 'https') return undefined;
    const candidate = `https://${rawHost}`;
    if (!isValidPublicHttpsUrl(candidate) || isPrivateOrLocalHost(candidate)) return undefined;
    return candidate;
  };

  const resolvePublicBaseOrigin = (fallbackOrigin?: string): string | null => {
    const raw = (process.env.PUBLIC_APP_URL || process.env.APP_URL || '').trim().replace(/\/+$/, '');
    if (raw && isValidPublicHttpsUrl(raw)) return raw;
    if (fallbackOrigin && isValidPublicHttpsUrl(fallbackOrigin) && !isPrivateOrLocalHost(fallbackOrigin)) {
      return fallbackOrigin.replace(/\/+$/, '');
    }
    return null;
  };

  const resolveAbsoluteMediaUrlForProvider = (url: string, fallbackOrigin?: string): string => {
    if (!url) return url;
    if (
      url.startsWith('/api/v1/social/media/') ||
      url.startsWith('/api/v1/storage/signed/') ||
      url.startsWith('/api/v1/drive/publish-stream/')
    ) {
      const origin = resolvePublicBaseOrigin(fallbackOrigin);
      if (!origin) {
        throw new Error(
          'This platform requires a public HTTPS PUBLIC_APP_URL / APP_URL so it can pull media securely. Configure PUBLIC_APP_URL in your deployment environment or provide a public HTTPS media URL.'
        );
      }
      return `${origin}${url}`;
    }
    if (!isValidPublicHttpsUrl(url)) {
      throw new Error('Media URL must be a valid public HTTP/HTTPS URL.');
    }
    return url;
  };

  const buildUploadedAttachmentPayload = (params: {
    tenantId: string;
    id: string;
    storageKey: string;
    mediaType: 'image' | 'video';
    mimeType: string;
    fileName: string;
    sizeBytes: number;
  }): SocialMediaAttachment => {
    const exp = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60; // 30 days for scheduled posts
    const sig = signSocialMediaUrl(params.tenantId, params.storageKey, exp);
    const relativePath = `/api/v1/social/media/${encodeURIComponent(params.tenantId)}/${encodeURIComponent(params.storageKey)}?exp=${exp}&sig=${sig}`;
    const publicOrigin = resolvePublicBaseOrigin();
    return {
      id: params.id,
      type: params.mediaType,
      url: publicOrigin ? `${publicOrigin}${relativePath}` : relativePath,
      previewUrl: relativePath,
      storageKey: params.storageKey,
      mimeType: params.mimeType,
      fileName: params.fileName,
      sizeBytes: params.sizeBytes,
      source: 'upload',
    };
  };

  app.post(
    '/api/v1/social/media/upload',
    express.json({ limit: '38mb' }),
    requireAuth,
    requireSocialOperations,
    (req, res) => {
      const auth = req.auth!;
      const { fileName, mimeType, dataBase64 } = (req.body || {}) as {
        fileName?: string;
        mimeType?: string;
        dataBase64?: string;
      };
      const classified = sanitizeAndClassifySocialUpload(fileName, mimeType);
      if (!classified.ok) {
        return res.status(400).json({ error: classified.error });
      }
      if (typeof dataBase64 !== 'string' || !dataBase64.trim()) {
        return res.status(400).json({ error: 'Missing file data.' });
      }
      const stripped = dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
      const maxEncodedLen = Math.ceil((25 * 1024 * 1024 * 4) / 3) + 128;
      if (stripped.length > maxEncodedLen) {
        return res.status(413).json({ error: 'Media file exceeds maximum allowed size (25 MB) for base64 upload. Use direct streaming upload instead.' });
      }
      let buffer: Buffer;
      try {
        buffer = Buffer.from(stripped, 'base64');
      } catch {
        return res.status(400).json({ error: 'Invalid base64 media payload.' });
      }
      if (buffer.length === 0) {
        return res.status(400).json({ error: 'Uploaded file is empty.' });
      }

      try {
        const tenantDir = ensureTenantMediaDir(socialMediaStorage.baseDir, auth.tenantId);
        const storageKey = generateTempStorageKey('soc', classified.ext);
        const filePath = path.join(tenantDir, storageKey);
        fs.writeFileSync(filePath, buffer);
        const attachment = buildUploadedAttachmentPayload({
          tenantId: auth.tenantId,
          id: `soc_${crypto.randomBytes(6).toString('hex')}`,
          storageKey,
          mediaType: classified.mediaType,
          mimeType: classified.mimeType,
          fileName: classified.fileName,
          sizeBytes: buffer.length,
        });
        return res.status(201).json({ attachment });
      } catch (err) {
        return res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to store uploaded media.',
        });
      }
    }
  );

  // Direct raw binary streaming upload for temporary server storage (up to 5 GB, any image/video format).
  // Files are normalized automatically at publish time and immediately deleted after publishing succeeds.
  app.post(
    '/api/v1/social/media/upload-stream',
    requireAuth,
    requireSocialOperations,
    async (req, res) => {
      // Disable default HTTP timeouts so multi-GB video uploads can stream to completion
      req.setTimeout(0);
      res.setTimeout(0);
      const auth = req.auth!;
      const rawNameHeader = String(req.headers['x-file-name'] || '');
      let decodedName = 'upload';
      try {
        decodedName = rawNameHeader ? decodeURIComponent(rawNameHeader) : 'upload';
      } catch {
        decodedName = rawNameHeader || 'upload';
      }
      const rawMimeHeader = String(req.headers['x-file-mime'] || req.headers['content-type'] || '');
      const classified = sanitizeAndClassifySocialUpload(decodedName, rawMimeHeader);
      if (!classified.ok) {
        req.resume();
        return res.status(400).json({ error: classified.error });
      }

      const contentLengthHeader = Number(req.headers['content-length'] || 0);
      if (Number.isFinite(contentLengthHeader) && contentLengthHeader > TEMP_SOCIAL_MEDIA_MAX_BYTES) {
        req.resume();
        return res.status(413).json({
          error: `Media file exceeds the temporary upload limit (${formatLimitBytes(TEMP_SOCIAL_MEDIA_MAX_BYTES)}).`,
        });
      }

      let tenantDir: string;
      try {
        tenantDir = ensureTenantMediaDir(socialMediaStorage.baseDir, auth.tenantId);
      } catch (err) {
        req.resume();
        return res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid tenant storage.' });
      }

      const storageKey = generateTempStorageKey('soc', classified.ext);
      const filePath = path.join(tenantDir, storageKey);
      let bytesWritten = 0;
      let finished = false;
      let aborted = false;

      const unlinkSafely = () => {
        try {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {
          // ignore
        }
      };

      const writeStream = fs.createWriteStream(filePath);

      const failAndRespond = (status: number, message: string) => {
        if (finished) return;
        finished = true;
        aborted = true;
        writeStream.destroy();
        unlinkSafely();
        if (!res.headersSent) {
          res.status(status).json({ error: message });
        }
      };

      req.on('aborted', () => {
        if (!finished) {
          aborted = true;
          writeStream.destroy();
          unlinkSafely();
        }
      });

      writeStream.on('error', () => {
        failAndRespond(500, 'Failed to write temporary media file.');
      });

      req.on('data', (chunk: Buffer) => {
        if (aborted || finished) return;
        bytesWritten += chunk.length;
        if (bytesWritten > TEMP_SOCIAL_MEDIA_MAX_BYTES) {
          req.unpipe(writeStream);
          req.resume();
          failAndRespond(
            413,
            `Media file exceeds the temporary upload limit (${formatLimitBytes(TEMP_SOCIAL_MEDIA_MAX_BYTES)}).`
          );
        }
      });

      req.on('error', () => {
        failAndRespond(400, 'Upload stream was interrupted.');
      });

      writeStream.on('finish', () => {
        void (async () => {
          if (aborted || finished) return;
          if (bytesWritten <= 0) {
            failAndRespond(400, 'Uploaded file is empty.');
            return;
          }
          try {
            const probed = await probeMediaFile(filePath);
            // Reject obviously spoofed non-media binaries when neither ffprobe nor ImageMagick recognizes them
            if (probed.kind === 'unknown') {
              // Double-check magic bytes for exotic images/videos before rejecting
              const fd = fs.openSync(filePath, 'r');
              const head = Buffer.alloc(16);
              fs.readSync(fd, head, 0, 16, 0);
              fs.closeSync(fd);
              const hex = head.toString('hex');
              const textHead = head.toString('utf8').toLowerCase();
              const looksLikeScriptOrHtml =
                textHead.startsWith('<html') ||
                textHead.startsWith('<!doc') ||
                textHead.startsWith('<svg') ||
                textHead.startsWith('<?xml') ||
                textHead.startsWith('<?php') ||
                textHead.startsWith('#!') ||
                hex.startsWith('4d5a') || // MZ executable
                hex.startsWith('7f454c46'); // ELF executable
              if (looksLikeScriptOrHtml) {
                failAndRespond(400, 'Uploaded file is not a valid image or video.');
                return;
              }
            }
            const detectedType: 'image' | 'video' =
              probed.kind === 'video' ? 'video' : probed.kind === 'image' ? 'image' : classified.mediaType;
            finished = true;
            const attachment = buildUploadedAttachmentPayload({
              tenantId: auth.tenantId,
              id: `soc_${crypto.randomBytes(6).toString('hex')}`,
              storageKey,
              mediaType: detectedType,
              mimeType: classified.mimeType,
              fileName: classified.fileName,
              sizeBytes: bytesWritten,
            });
            return res.status(201).json({ attachment });
          } catch {
            failAndRespond(500, 'Failed to process uploaded media.');
          }
        })();
      });

      req.pipe(writeStream);
    }
  );

  const handleServeSocialMedia = (req: Request, res: Response) => {
    const rawTenant = String(req.params.tenantId || '');
    const rawKey = String(req.params.storageKey || '');
    const resolved = resolveSafeTenantFilePath(socialMediaStorage.baseDir, rawTenant, rawKey);
    if (!resolved) {
      return res.status(400).json({ error: 'Invalid media identifier.' });
    }
    const ext = path.extname(rawKey).replace(/^\./, '').toLowerCase();
    const contentType = SOCIAL_MEDIA_MIME_EXT_CONTENT_TYPE[ext];
    if (!contentType) {
      return res.status(404).json({ error: 'Media not found.' });
    }

    const exp = String(req.query.exp || '');
    const sig = String(req.query.sig || '');
    const sigValid = exp && sig ? verifySocialMediaSignature(rawTenant, rawKey, exp, sig) : false;

    const serveFile = () => {
      if (!fs.existsSync(resolved)) {
        return res.status(404).json({ error: 'Media file not found.' });
      }
      const stat = fs.statSync(resolved);
      const total = stat.size;
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'public, max-age=86400');

      const rangeHeader = String(req.headers.range || '');
      if (rangeHeader && /^bytes=/i.test(rangeHeader)) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
        if (match) {
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
          if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < total) {
            res.status(206);
            res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
            res.setHeader('Content-Length', String(end - start + 1));
            if (req.method === 'HEAD') return res.end();
            const stream = fs.createReadStream(resolved, { start, end });
            stream.on('error', () => {
              if (!res.headersSent) res.status(500).end();
            });
            return stream.pipe(res);
          }
          res.setHeader('Content-Range', `bytes */${total}`);
          return res.status(416).end();
        }
      }

      res.setHeader('Content-Length', String(total));
      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(resolved);
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
      });
      return stream.pipe(res);
    };

    if (sigValid) {
      return serveFile();
    }

    return requireAuth(req, res, () => {
      if (req.auth?.tenantId !== rawTenant) {
        return res.status(403).json({ error: 'Forbidden.' });
      }
      return serveFile();
    });
  };

  app.get('/api/v1/social/media/:tenantId/:storageKey', handleServeSocialMedia);
  app.head('/api/v1/social/media/:tenantId/:storageKey', handleServeSocialMedia);

  // ==================== POSTS / PUBLISHING / COMMENTS / INSIGHTS ====================

  app.get('/api/v1/social/accounts/:id/posts', requireAuth, requireSettingsView, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is not connected.' });
    }
    try {
      const token = decryptSocialToken(account.accessTokenEnc);
      const limit = Math.min(Math.max(Number(req.query.limit) || 12, 1), 25);
      if (account.platform === 'facebook') {
        const posts = await listFacebookPagePosts(account.providerAccountId, token, limit, fetchFn);
        return res.json({ platform: 'facebook', posts });
      }
      if (account.platform === 'instagram') {
        const posts = isInstagramLoginAccount(account)
          ? await listInstagramLoginMedia(token, limit, fetchFn)
          : await listInstagramMedia(account.providerAccountId, token, limit, fetchFn);
        return res.json({ platform: 'instagram', posts });
      }
      if (account.platform === 'youtube') {
        const ytToken = await ensureFreshYouTubeToken(account);
        const uploadsPlaylistId =
          account.providerIdentifiers.uploadsPlaylistId ||
          (account.providerAccountId.startsWith('UC') ? `UU${account.providerAccountId.slice(2)}` : '');
        const ytRes = uploadsPlaylistId
          ? await listYouTubeChannelVideos(ytToken, uploadsPlaylistId, limit, undefined, fetchFn)
          : { videos: [] };
        return res.json({ platform: 'youtube', posts: ytRes.videos });
      }
      if (isTikTokAdvertiserAccount(account)) {
        return res.status(400).json({
          error:
            'TikTok Advertiser Marketing API accounts do not support creator video listing. Connect an organic TikTok account (Login Kit or Account Holder) to list videos.',
        });
      }
      const posts = await listTikTokVideos(await ensureFreshTikTokToken(account), limit, fetchFn);
      return res.json({ platform: 'tiktok', posts });
    } catch (err) {
      return res.status(mapProviderErrorStatus(err)).json({
        error: account.platform === 'tiktok' ? formatTikTokError(err) : err instanceof Error ? err.message : 'Failed to load posts.',
      });
    }
  });

  app.patch('/api/v1/social/accounts/:id/posts/:postId', requireAuth, requireSocialOperations, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is not connected.' });
    }
    const postId = String(req.params.postId || '').trim();
    if (!/^[a-zA-Z0-9_]+$/.test(postId)) {
      return res.status(400).json({ error: 'Invalid post ID.' });
    }
    const message = String((req.body || {}).message ?? '').trim();
    if (!message) {
      return res.status(400).json({ error: 'Post message cannot be empty.' });
    }
    if (account.platform !== 'facebook') {
      return res.status(400).json({
        error: `${PLATFORM_LABELS[account.platform]} does not support editing published posts via official API. Edit the post directly inside ${PLATFORM_LABELS[account.platform]}.`,
      });
    }
    try {
      const token = decryptSocialToken(account.accessTokenEnc);
      const result = await updateFacebookPagePost(postId, token, message, fetchFn);
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: 'facebook',
        action: 'update_post',
        status: 'ok',
        message: `Updated Facebook post ${postId}.`,
      });
      return res.json({ updated: result.success, id: postId, message });
    } catch (err) {
      const msg = formatMetaMessagingError(err, 'facebook');
      if (isTokenExpiredError(err)) setSocialAccountStatus(account.id, 'needs_reauth', msg);
      return res.status(mapProviderErrorStatus(err)).json({ error: msg });
    }
  });

  app.delete('/api/v1/social/accounts/:id/posts/:postId', requireAuth, requireSocialOperations, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is not connected.' });
    }
    const postId = String(req.params.postId || '').trim();
    if (!/^[a-zA-Z0-9_]+$/.test(postId)) {
      return res.status(400).json({ error: 'Invalid post ID.' });
    }
    if (account.platform !== 'facebook') {
      return res.status(400).json({
        error: `${PLATFORM_LABELS[account.platform]} does not support deleting published posts via official API. Delete the post directly inside ${PLATFORM_LABELS[account.platform]}.`,
      });
    }
    try {
      const token = decryptSocialToken(account.accessTokenEnc);
      const result = await deleteFacebookPagePost(postId, token, fetchFn);
      pushSyncLog({
        tenantId: account.tenantId,
        accountId: account.id,
        platform: 'facebook',
        action: 'delete_post',
        status: 'ok',
        message: `Deleted Facebook post ${postId}.`,
      });
      return res.json({ deleted: result.success, id: postId });
    } catch (err) {
      const msg = formatMetaMessagingError(err, 'facebook');
      if (isTokenExpiredError(err)) setSocialAccountStatus(account.id, 'needs_reauth', msg);
      return res.status(mapProviderErrorStatus(err)).json({ error: msg });
    }
  });

  app.post('/api/v1/social/accounts/:id/publish', requireAuth, requireSocialOperations, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is not connected.' });
    }
    if (account.enabled === false) {
      return res.status(400).json({ error: 'Account is disabled in Social Media Settings. Enable it before publishing.' });
    }
    const { message, caption, imageUrl, videoUrl, link, mode, privacyLevel } = (req.body || {}) as {
      message?: string;
      caption?: string;
      imageUrl?: string;
      videoUrl?: string;
      link?: string;
      mode?: 'direct' | 'draft';
      privacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
    };

    if (imageUrl && !isValidPublicHttpsUrl(imageUrl)) {
      return res.status(400).json({ error: 'imageUrl must be a valid public HTTP/HTTPS URL.' });
    }
    if (videoUrl && !isValidPublicHttpsUrl(videoUrl)) {
      return res.status(400).json({ error: 'videoUrl must be a valid public HTTP/HTTPS URL.' });
    }
    if (link && !isValidPublicHttpsUrl(link)) {
      return res.status(400).json({ error: 'link must be a valid public HTTP/HTTPS URL.' });
    }

    const publishToAccount = async (
      target: SocialAccountRecord,
      input: {
        message?: string;
        caption?: string;
        imageUrl?: string;
        videoUrl?: string;
        link?: string;
        mode?: 'direct' | 'draft';
        privacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
      },
      publishedBy: string
    ): Promise<{ ok: true; id: string; containerId?: string; permalink?: string } | { ok: false; error: string; status: number }> => {
      const text = (input.caption || input.message || '').trim();
      const mediaType: 'text' | 'link' | 'image' | 'video' = input.videoUrl
        ? 'video'
        : input.imageUrl
          ? 'image'
          : input.link
            ? 'link'
            : 'text';

      if (!target.accessTokenEnc || target.status === 'disconnected') {
        return { ok: false, error: 'Account is disconnected.', status: 400 };
      }

      try {
        const token = decryptSocialToken(target.accessTokenEnc);
        if (target.platform === 'facebook') {
          if (!text && !input.imageUrl && !input.link) {
            return { ok: false, error: 'Provide a post message, link, or public image URL.', status: 400 };
          }
          const created = await publishFacebookPagePost(
            target.providerAccountId,
            token,
            { message: text || undefined, imageUrl: input.imageUrl, link: input.link },
            fetchFn
          );
          pushSyncLog({
            tenantId: target.tenantId,
            accountId: target.id,
            platform: 'facebook',
            action: 'publish',
            status: 'ok',
            message: `Published Facebook post ${created.id}.`,
          });
          recordPublishedPost({
            tenantId: target.tenantId,
            accountId: target.id,
            accountName: target.accountName,
            platform: 'facebook',
            accountType: target.accountType,
            mediaType,
            caption: text || undefined,
            mediaUrl: input.imageUrl || input.videoUrl,
            link: input.link,
            externalPostId: created.id,
            status: 'published',
            publishedBy,
          });
          return { ok: true, id: created.id };
        }

        if (target.platform === 'instagram') {
          if (isInstagramLoginAccount(target)) {
            if (!input.imageUrl && !input.videoUrl) {
              return { ok: false, error: 'Instagram publishing requires a public imageUrl or videoUrl.', status: 400 };
            }
            const created = await publishInstagramLoginMedia(
              token,
              { imageUrl: input.imageUrl, videoUrl: input.videoUrl, caption: text || undefined },
              fetchFn
            );
            pushSyncLog({
              tenantId: target.tenantId,
              accountId: target.id,
              platform: 'instagram',
              action: 'publish_instagram_login',
              status: 'ok',
              message: `Published Instagram Login media ${created.id}.`,
            });
            recordPublishedPost({
              tenantId: target.tenantId,
              accountId: target.id,
              accountName: target.accountName,
              platform: 'instagram',
              accountType: target.accountType,
              mediaType,
              caption: text || undefined,
              mediaUrl: input.videoUrl || input.imageUrl,
              externalPostId: created.id,
              permalink: created.permalink,
              status: 'published',
              publishedBy,
            });
            return { ok: true, id: created.id, containerId: created.containerId, permalink: created.permalink };
          }

          if (!input.imageUrl) {
            return { ok: false, error: 'Legacy Instagram (Facebook Page) publishing requires a public imageUrl.', status: 400 };
          }
          const created = await publishInstagramMedia(
            target.providerAccountId,
            token,
            { imageUrl: input.imageUrl, caption: text || undefined },
            fetchFn
          );
          pushSyncLog({
            tenantId: target.tenantId,
            accountId: target.id,
            platform: 'instagram',
            action: 'publish',
            status: 'ok',
            message: `Published Instagram media ${created.id}.`,
          });
          recordPublishedPost({
            tenantId: target.tenantId,
            accountId: target.id,
            accountName: target.accountName,
            platform: 'instagram',
            accountType: target.accountType,
            mediaType,
            caption: text || undefined,
            mediaUrl: input.imageUrl,
            externalPostId: created.id,
            status: 'published',
            publishedBy,
          });
          return { ok: true, id: created.id, containerId: created.containerId };
        }

        // TikTok (Content Posting API v2 — video + JPEG/WebP photo carousels)
        if (isTikTokAdvertiserAccount(target)) {
          throw new Error(
            'TikTok Advertiser Marketing API accounts cannot publish organic TikTok posts via Content Posting API. Connect an organic TikTok account instead.'
          );
        }
        const ttToken = await ensureFreshTikTokToken(target);
        if (input.videoUrl) {
          const created = await initTikTokVideoPublish(
            ttToken,
            {
              videoUrl: input.videoUrl,
              title: text || undefined,
              mode: input.mode === 'draft' ? 'draft' : 'direct',
              privacyLevel: input.privacyLevel,
            },
            fetchFn
          );
          pushSyncLog({
            tenantId: target.tenantId,
            accountId: target.id,
            platform: 'tiktok',
            action: 'publish',
            status: 'ok',
            message: `Initialized TikTok video publish (${created.publishId}). Poll publish-status for final state.`,
          });
          recordPublishedPost({
            tenantId: target.tenantId,
            accountId: target.id,
            accountName: target.accountName,
            platform: 'tiktok',
            accountType: target.accountType,
            mediaType: 'video',
            caption: text || undefined,
            mediaUrl: input.videoUrl,
            externalPostId: created.publishId,
            status: 'published',
            publishedBy,
          });
          return { ok: true, id: created.publishId };
        }
        if (input.imageUrl) {
          const created = await initTikTokPhotoPublish(
            ttToken,
            {
              photoUrls: [input.imageUrl],
              title: text ? text.slice(0, 90) : undefined,
              description: text || undefined,
              mode: input.mode === 'draft' ? 'draft' : 'direct',
              privacyLevel: input.privacyLevel,
            },
            fetchFn
          );
          pushSyncLog({
            tenantId: target.tenantId,
            accountId: target.id,
            platform: 'tiktok',
            action: 'publish',
            status: 'ok',
            message: `Initialized TikTok photo publish (${created.publishId}). Poll publish-status for final state.`,
          });
          recordPublishedPost({
            tenantId: target.tenantId,
            accountId: target.id,
            accountName: target.accountName,
            platform: 'tiktok',
            accountType: target.accountType,
            mediaType: 'image',
            caption: text || undefined,
            mediaUrl: input.imageUrl,
            externalPostId: created.publishId,
            status: 'published',
            publishedBy,
          });
          return { ok: true, id: created.publishId };
        }
        return {
          ok: false,
          error: 'TikTok publishing requires a public HTTPS videoUrl or JPEG/WebP imageUrl on a verified domain (PULL_FROM_URL).',
          status: 400,
        };
      } catch (err) {
        const msg = isInstagramLoginAccount(target)
          ? formatInstagramLoginError(err)
          : target.platform === 'tiktok'
            ? formatTikTokError(err)
            : err instanceof Error
              ? err.message
              : 'Publishing failed.';
        if (isTokenExpiredError(err)) {
          setSocialAccountStatus(target.id, 'needs_reauth', msg);
        }
        pushSyncLog({
          tenantId: target.tenantId,
          accountId: target.id,
          platform: target.platform,
          action: 'publish',
          status: 'failed',
          message: msg,
        });
        recordPublishedPost({
          tenantId: target.tenantId,
          accountId: target.id,
          accountName: target.accountName,
          platform: target.platform,
          accountType: target.accountType,
          mediaType,
          caption: text || undefined,
          mediaUrl: input.videoUrl || input.imageUrl,
          link: input.link,
          status: 'failed',
          error: msg,
          publishedBy,
        });
        return { ok: false, error: msg, status: mapProviderErrorStatus(err) };
      }
    };

    const result = await publishToAccount(
      account,
      { message, caption, imageUrl, videoUrl, link, mode, privacyLevel },
      req.auth!.name
    );
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.status(201).json({
      published: true,
      platform: account.platform,
      id: result.id,
      ...(result.containerId ? { containerId: result.containerId } : {}),
      ...(result.permalink ? { permalink: result.permalink } : {}),
    });
  });

  app.get('/api/v1/social/published-posts', requireAuth, requireSettingsView, (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 300);
    res.json({ posts: listPublishedPosts(req.auth!.tenantId, limit) });
  });

  app.post('/api/v1/social/publish-multi', requireAuth, requireSocialOperations, async (req, res) => {
    const auth = req.auth!;
    const { accountIds, message, caption, imageUrl, videoUrl, link, mode, privacyLevel } = (req.body || {}) as {
      accountIds?: string[];
      message?: string;
      caption?: string;
      imageUrl?: string;
      videoUrl?: string;
      link?: string;
      mode?: 'direct' | 'draft';
      privacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
    };

    if (!Array.isArray(accountIds) || accountIds.length === 0) {
      return res.status(400).json({ error: 'Select at least one connected social account.' });
    }
    if (accountIds.length > 20) {
      return res.status(400).json({ error: 'Cannot publish to more than 20 accounts at once.' });
    }
    if (imageUrl && !isValidPublicHttpsUrl(imageUrl)) {
      return res.status(400).json({ error: 'imageUrl must be a valid public HTTP/HTTPS URL.' });
    }
    if (videoUrl && !isValidPublicHttpsUrl(videoUrl)) {
      return res.status(400).json({ error: 'videoUrl must be a valid public HTTP/HTTPS URL.' });
    }
    if (link && !isValidPublicHttpsUrl(link)) {
      return res.status(400).json({ error: 'link must be a valid public HTTP/HTTPS URL.' });
    }

    const text = (caption || message || '').trim();
    const mediaType: 'text' | 'link' | 'image' | 'video' = videoUrl
      ? 'video'
      : imageUrl
        ? 'image'
        : link
          ? 'link'
          : 'text';

    const results: Array<{
      accountId: string;
      accountName: string;
      platform: SocialPlatform;
      accountType: string;
      ok: boolean;
      id?: string;
      permalink?: string;
      error?: string;
    }> = [];

    for (const accId of accountIds) {
      const target = findSocialAccountById(String(accId || ''));
      if (!target || target.tenantId !== auth.tenantId) {
        results.push({
          accountId: String(accId),
          accountName: String(accId),
          platform: 'facebook',
          accountType: 'unknown',
          ok: false,
          error: 'Account not found in this workspace.',
        });
        continue;
      }
      if (!target.accessTokenEnc || target.status !== 'connected' || target.enabled === false) {
        const msg =
          target.enabled === false
            ? 'Account is disabled in Social Media Settings. Enable it before publishing.'
            : 'Account is disconnected or needs re-authentication.';
        recordPublishedPost({
          tenantId: target.tenantId,
          accountId: target.id,
          accountName: target.accountName,
          platform: target.platform,
          accountType: target.accountType,
          mediaType,
          caption: text || undefined,
          mediaUrl: videoUrl || imageUrl,
          link,
          status: 'failed',
          error: msg,
          publishedBy: auth.name,
        });
        results.push({
          accountId: target.id,
          accountName: target.accountName,
          platform: target.platform,
          accountType: target.accountType,
          ok: false,
          error: msg,
        });
        continue;
      }

      try {
        const token = decryptSocialToken(target.accessTokenEnc);
        let extId: string;
        let permalink: string | undefined;

        if (target.platform === 'facebook') {
          if (!text && !imageUrl && !link) throw new Error('Provide a post message, link, or public image URL.');
          const created = await publishFacebookPagePost(
            target.providerAccountId,
            token,
            { message: text || undefined, imageUrl, link },
            fetchFn
          );
          extId = created.id;
        } else if (target.platform === 'instagram' && isInstagramLoginAccount(target)) {
          if (!imageUrl && !videoUrl) throw new Error('Instagram publishing requires a public image or video URL.');
          const created = await publishInstagramLoginMedia(
            token,
            { imageUrl, videoUrl, caption: text || undefined },
            fetchFn
          );
          extId = created.id;
          permalink = created.permalink;
        } else if (target.platform === 'instagram') {
          if (!imageUrl) throw new Error('Legacy Instagram (Facebook Page) publishing requires a public image URL.');
          const created = await publishInstagramMedia(
            target.providerAccountId,
            token,
            { imageUrl, caption: text || undefined },
            fetchFn
          );
          extId = created.id;
        } else {
          if (isTikTokAdvertiserAccount(target)) {
            throw new Error(
              'TikTok Advertiser Marketing API accounts cannot publish organic TikTok posts via Content Posting API.'
            );
          }
          const ttToken = await ensureFreshTikTokToken(target);
          if (videoUrl) {
            const created = await initTikTokVideoPublish(
              ttToken,
              { videoUrl, title: text || undefined, mode: mode === 'draft' ? 'draft' : 'direct', privacyLevel },
              fetchFn
            );
            extId = created.publishId;
          } else if (imageUrl) {
            const created = await initTikTokPhotoPublish(
              ttToken,
              {
                photoUrls: [imageUrl],
                title: text ? text.slice(0, 90) : undefined,
                description: text || undefined,
                mode: mode === 'draft' ? 'draft' : 'direct',
                privacyLevel,
              },
              fetchFn
            );
            extId = created.publishId;
          } else {
            throw new Error(
              'TikTok publishing requires a public HTTPS video URL or JPEG/WebP image URL on a verified domain (PULL_FROM_URL).'
            );
          }
        }

        pushSyncLog({
          tenantId: target.tenantId,
          accountId: target.id,
          platform: target.platform,
          action: 'publish_multi',
          status: 'ok',
          message: `Published to ${target.accountName} (${extId}).`,
        });
        recordPublishedPost({
          tenantId: target.tenantId,
          accountId: target.id,
          accountName: target.accountName,
          platform: target.platform,
          accountType: target.accountType,
          mediaType,
          caption: text || undefined,
          mediaUrl: videoUrl || imageUrl,
          link,
          externalPostId: extId,
          permalink,
          status: 'published',
          publishedBy: auth.name,
        });
        results.push({
          accountId: target.id,
          accountName: target.accountName,
          platform: target.platform,
          accountType: target.accountType,
          ok: true,
          id: extId,
          permalink,
        });
      } catch (err) {
        const msg = isInstagramLoginAccount(target)
          ? formatInstagramLoginError(err)
          : target.platform === 'tiktok'
            ? formatTikTokError(err)
            : err instanceof Error
              ? err.message
              : 'Publishing failed.';
        if (isTokenExpiredError(err)) setSocialAccountStatus(target.id, 'needs_reauth', msg);
        pushSyncLog({
          tenantId: target.tenantId,
          accountId: target.id,
          platform: target.platform,
          action: 'publish_multi',
          status: 'failed',
          message: msg,
        });
        recordPublishedPost({
          tenantId: target.tenantId,
          accountId: target.id,
          accountName: target.accountName,
          platform: target.platform,
          accountType: target.accountType,
          mediaType,
          caption: text || undefined,
          mediaUrl: videoUrl || imageUrl,
          link,
          status: 'failed',
          error: msg,
          publishedBy: auth.name,
        });
        results.push({
          accountId: target.id,
          accountName: target.accountName,
          platform: target.platform,
          accountType: target.accountType,
          ok: false,
          error: msg,
        });
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    res.status(okCount > 0 ? 201 : 400).json({ results, okCount, failCount: results.length - okCount });
  });

  // ==================== DRAFTS, SCHEDULED POSTS & SERVER-SIDE SCHEDULER ====================

  const runningContentIds = new Set<string>();

  const decorateAttachmentForClient = (
    att: SocialMediaAttachment,
    tenantId: string,
    fallbackOwnerUserId?: string
  ): SocialMediaAttachment => {
    if (att.source === 'google_drive' && att.driveFileId && isValidDriveFileId(att.driveFileId)) {
      const ownerId = att.driveOwnerUserId || fallbackOwnerUserId || '';
      const previewUrl = createSignedDrivePreviewUrl(att.driveFileId, tenantId, ownerId, sessionSecret);
      const thumbnailUrl = createSignedDriveThumbnailUrl(att.driveFileId, tenantId, ownerId, sessionSecret);
      return {
        ...att,
        url: previewUrl,
        previewUrl,
        thumbnailUrl,
      };
    }
    return att;
  };

  const decorateContentItemForClient = (item: SocialContentItemRecord): SocialContentItemRecord => {
    const decoratedMedia = item.media.map((att) =>
      decorateAttachmentForClient(att, item.tenantId, item.createdByUserId)
    );
    let ytThumbUrl = item.youtubeThumbnailUrl;
    if (item.youtubeThumbnailDriveFileId && isValidDriveFileId(item.youtubeThumbnailDriveFileId)) {
      const thumbOwner = item.youtubeThumbnailDriveOwnerUserId || item.createdByUserId || '';
      ytThumbUrl = createSignedDrivePreviewUrl(item.youtubeThumbnailDriveFileId, item.tenantId, thumbOwner, sessionSecret);
    }
    return {
      ...item,
      media: decoratedMedia,
      ...(ytThumbUrl ? { youtubeThumbnailUrl: ytThumbUrl } : {}),
    };
  };

  const resolveDriveFileForExecution = async (params: {
    tenantId: string;
    driveFileId: string;
    driveOwnerUserId?: string;
    fallbackUserId?: string;
    headerAccessToken?: string;
    maxBytes?: number;
    platformLabel: string;
    mediaLabel: string;
  }) => {
    if (!isValidDriveFileId(params.driveFileId)) {
      throw new Error('Invalid Google Drive file reference.');
    }
    const ownerCandidate = params.driveOwnerUserId || params.fallbackUserId;
    const resolved = await resolveUserGoogleAccessToken({
      tenantId: params.tenantId,
      userId: ownerCandidate,
      headerAccessToken: params.headerAccessToken,
      allowTenantFallback: true,
      fetchImpl: fetchFn,
    });
    if (!resolved.token) {
      throw new Error(
        resolved.error ||
          'Google Drive access is unavailable for this media file. Reconnect Google Drive (with offline access enabled for scheduled posts) and retry.'
      );
    }
    const driveAccessToken = resolved.token;
    let meta;
    try {
      meta = await getDriveFileMetadata({
        accessToken: driveAccessToken,
        driveFileId: params.driveFileId,
        fetchImpl: fetchFn,
      });
    } catch (err) {
      if (err instanceof DriveApiError) {
        if (err.status === 404) {
          throw new Error('The attached Google Drive file was deleted or is no longer accessible.');
        }
        if (err.status === 401 || err.status === 403) {
          throw new Error(
            'Google Drive access was revoked or lacks permission to read this file. Reconnect Google Drive and retry.'
          );
        }
      }
      throw err;
    }
    if (meta.trashed) {
      throw new Error(`The attached Google Drive file "${meta.name}" is in Trash and cannot be published.`);
    }
    if (meta.mimeType.startsWith('application/vnd.google-apps.')) {
      throw new Error(
        `Google Docs/Sheets/Folders ("${meta.name}") cannot be published directly to social channels. Export it as an image or video first.`
      );
    }
    const sizeBytes = Number(meta.size || 0);
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
      throw new Error(`Google Drive file "${meta.name}" is empty and cannot be published.`);
    }
    if (params.maxBytes && sizeBytes > params.maxBytes) {
      throw new Error(
        `"${meta.name}" (${formatLimitBytes(sizeBytes)}) exceeds ${params.platformLabel}'s ${params.mediaLabel} limit (${formatLimitBytes(params.maxBytes)}).`
      );
    }
    const ownerUserId = resolved.ownerUserId || ownerCandidate || '';
    const publishStreamPath = createSignedDrivePublishStreamUrl(
      params.driveFileId,
      params.tenantId,
      ownerUserId,
      sessionSecret
    );
    return {
      accessToken: driveAccessToken,
      ownerUserId,
      meta,
      sizeBytes,
      mimeType: (meta.mimeType || 'application/octet-stream').split(';')[0].trim().toLowerCase(),
      fileName: meta.name || `drive_${params.driveFileId}`,
      publishStreamPath,
      readChunk: (start: number, endInclusive: number) =>
        readDriveFileRange({
          accessToken: driveAccessToken,
          driveFileId: params.driveFileId,
          start,
          end: endInclusive,
          fetchImpl: fetchFn,
        }),
    };
  };

  const validateMediaArray = (
    raw: unknown,
    ownerContext?: { tenantId: string; userId?: string }
  ): { ok: true; media: SocialMediaAttachment[] } | { ok: false; error: string } => {
    if (!Array.isArray(raw)) return { ok: true, media: [] };
    if (raw.length > 10) return { ok: false, error: 'You can attach up to 10 media items per post.' };
    const cleaned: SocialMediaAttachment[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Partial<SocialMediaAttachment>;
      const type: 'image' | 'video' = obj.type === 'video' ? 'video' : 'image';

      // Google Drive-backed attachment (canonical stable reference via driveFileId)
      if (obj.source === 'google_drive' || (typeof obj.driveFileId === 'string' && obj.driveFileId.trim())) {
        const driveFileId = String(obj.driveFileId || '').trim();
        if (!isValidDriveFileId(driveFileId)) {
          return { ok: false, error: 'Invalid Google Drive file identifier.' };
        }
        const driveOwnerUserId =
          typeof obj.driveOwnerUserId === 'string' && obj.driveOwnerUserId.trim()
            ? obj.driveOwnerUserId.trim()
            : ownerContext?.userId;
        const previewUrl = ownerContext
          ? createSignedDrivePreviewUrl(driveFileId, ownerContext.tenantId, driveOwnerUserId || '', sessionSecret)
          : String(obj.previewUrl || obj.url || '');
        const thumbnailUrl = ownerContext
          ? createSignedDriveThumbnailUrl(driveFileId, ownerContext.tenantId, driveOwnerUserId || '', sessionSecret)
          : typeof obj.thumbnailUrl === 'string'
            ? obj.thumbnailUrl
            : undefined;
        cleaned.push({
          id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `med_${crypto.randomBytes(6).toString('hex')}`,
          type,
          url: previewUrl,
          previewUrl,
          ...(thumbnailUrl ? { thumbnailUrl } : {}),
          driveFileId,
          ...(driveOwnerUserId ? { driveOwnerUserId } : {}),
          ...(obj.driveConnectionScope === 'user' || obj.driveConnectionScope === 'tenant'
            ? { driveConnectionScope: obj.driveConnectionScope }
            : {}),
          ...(typeof obj.driveWebViewLink === 'string' && obj.driveWebViewLink.startsWith('https://')
            ? { driveWebViewLink: obj.driveWebViewLink }
            : {}),
          ...(typeof obj.mimeType === 'string' ? { mimeType: obj.mimeType } : {}),
          ...(typeof obj.fileName === 'string' ? { fileName: obj.fileName.slice(0, 140) } : {}),
          ...(typeof obj.sizeBytes === 'number' && Number.isFinite(obj.sizeBytes) ? { sizeBytes: obj.sizeBytes } : {}),
          source: 'google_drive',
        });
        continue;
      }

      const url = String(obj.url || '').trim();
      const hasSafeStorageKey =
        typeof obj.storageKey === 'string' && /^[a-zA-Z0-9_-]+\.[a-z0-9]{1,8}$/i.test(obj.storageKey);
      if (!url && !(obj.source === 'upload' && hasSafeStorageKey)) continue;
      const isStorageUrl = url.startsWith('/api/v1/storage/signed/');
      const isExplicitUpload = obj.source === 'upload' && hasSafeStorageKey;
      const isInternalUpload = url.startsWith('/api/v1/social/media/') || isStorageUrl || isExplicitUpload;
      if (url && !isInternalUpload && !isValidPublicHttpsUrl(url)) {
        return { ok: false, error: `Invalid media URL: ${url.slice(0, 80)}. Use a Google Drive file, uploaded file, or public HTTP/HTTPS URL.` };
      }
      if (url && isExplicitUpload && !url.startsWith('/api/v1/social/media/') && !isValidPublicHttpsUrl(url)) {
        return { ok: false, error: `Invalid media URL: ${url.slice(0, 80)}.` };
      }
      const previewUrl =
        typeof obj.previewUrl === 'string' &&
        (obj.previewUrl.startsWith('/api/v1/social/media/') ||
          obj.previewUrl.startsWith('/api/v1/storage/signed/') ||
          obj.previewUrl.startsWith('/api/v1/drive/preview/'))
          ? obj.previewUrl
          : isInternalUpload && url
            ? url
            : undefined;
      cleaned.push({
        id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `med_${crypto.randomBytes(6).toString('hex')}`,
        type,
        url: url || previewUrl || '',
        ...(previewUrl ? { previewUrl } : {}),
        ...(hasSafeStorageKey ? { storageKey: String(obj.storageKey) } : {}),
        ...(typeof obj.storageFileId === 'string' && obj.storageFileId.trim() ? { storageFileId: obj.storageFileId.trim() } : {}),
        ...(typeof obj.mimeType === 'string' ? { mimeType: obj.mimeType } : {}),
        ...(typeof obj.fileName === 'string' ? { fileName: obj.fileName.slice(0, 140) } : {}),
        ...(typeof obj.sizeBytes === 'number' && Number.isFinite(obj.sizeBytes) ? { sizeBytes: obj.sizeBytes } : {}),
        source: obj.source === 'storage' || isStorageUrl ? 'storage' : isExplicitUpload || isInternalUpload ? 'upload' : 'url',
      });
    }
    return { ok: true, media: cleaned };
  };

  const buildTargetsForTenant = (
    tenantId: string,
    rawTargets: unknown
  ): { ok: true; targets: SocialPublishTarget[] } | { ok: false; error: string } => {
    if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
      return { ok: false, error: 'Select at least one enabled social account.' };
    }
    if (rawTargets.length > 20) {
      return { ok: false, error: 'You cannot target more than 20 accounts in one post.' };
    }
    const seen = new Set<string>();
    const targets: SocialPublishTarget[] = [];
    for (const raw of rawTargets) {
      const accountId = typeof raw === 'string' ? raw.trim() : String((raw as { accountId?: string })?.accountId || '').trim();
      if (!accountId || seen.has(accountId)) continue;
      seen.add(accountId);
      const account = findSocialAccountById(accountId);
      if (!account || account.tenantId !== tenantId) {
        return { ok: false, error: `Selected account (${accountId}) was not found in this workspace.` };
      }
      if (account.enabled === false) {
        return { ok: false, error: `${account.accountName} is currently disabled in Social Media Settings.` };
      }
      const overrideObj = typeof raw === 'object' && raw !== null ? (raw as Partial<SocialPublishTarget>) : {};
      const linkOverride = overrideObj.linkOverride ? String(overrideObj.linkOverride).trim() : undefined;
      if (linkOverride && !isValidPublicHttpsUrl(linkOverride)) {
        return { ok: false, error: `Invalid link override for ${account.accountName}.` };
      }
      const ytTags = Array.isArray(overrideObj.youtubeTags)
        ? overrideObj.youtubeTags
            .map((t) => String(t || '').trim())
            .filter(Boolean)
            .slice(0, 30)
        : undefined;
      targets.push({
        accountId: account.id,
        accountName: account.accountName,
        platform: account.platform,
        accountType: account.accountType,
        ...(typeof overrideObj.captionOverride === 'string' && overrideObj.captionOverride.trim()
          ? { captionOverride: overrideObj.captionOverride.trim() }
          : {}),
        ...(linkOverride ? { linkOverride } : {}),
        ...(overrideObj.tiktokMode === 'draft' || overrideObj.tiktokMode === 'direct'
          ? { tiktokMode: overrideObj.tiktokMode }
          : {}),
        ...(overrideObj.tiktokPrivacyLevel === 'PUBLIC_TO_EVERYONE' ||
        overrideObj.tiktokPrivacyLevel === 'MUTUAL_FOLLOW_FRIENDS' ||
        overrideObj.tiktokPrivacyLevel === 'SELF_ONLY'
          ? { tiktokPrivacyLevel: overrideObj.tiktokPrivacyLevel }
          : {}),
        ...(typeof overrideObj.youtubeTitle === 'string' && overrideObj.youtubeTitle.trim()
          ? { youtubeTitle: overrideObj.youtubeTitle.trim().slice(0, 100) }
          : {}),
        ...(typeof overrideObj.youtubeDescription === 'string' && overrideObj.youtubeDescription.trim()
          ? { youtubeDescription: overrideObj.youtubeDescription.trim().slice(0, 5000) }
          : {}),
        ...(ytTags && ytTags.length > 0 ? { youtubeTags: ytTags } : {}),
        ...(typeof overrideObj.youtubeCategoryId === 'string' && overrideObj.youtubeCategoryId.trim()
          ? { youtubeCategoryId: overrideObj.youtubeCategoryId.trim().slice(0, 16) }
          : {}),
        ...(overrideObj.youtubePrivacyStatus === 'public' ||
        overrideObj.youtubePrivacyStatus === 'unlisted' ||
        overrideObj.youtubePrivacyStatus === 'private'
          ? { youtubePrivacyStatus: overrideObj.youtubePrivacyStatus }
          : {}),
        ...(typeof overrideObj.youtubeThumbnailUrl === 'string' && overrideObj.youtubeThumbnailUrl.trim()
          ? { youtubeThumbnailUrl: overrideObj.youtubeThumbnailUrl.trim() }
          : {}),
        status: 'pending',
        attempts: 0,
      });
    }
    if (targets.length === 0) {
      return { ok: false, error: 'Select at least one valid social account.' };
    }
    return { ok: true, targets };
  };

  const computeContentStatus = (targets: SocialPublishTarget[]): SocialContentStatus => {
    const published = targets.filter((t) => t.status === 'published').length;
    const failed = targets.filter((t) => t.status === 'failed' || t.status === 'skipped').length;
    if (published > 0 && failed === 0) return 'published';
    if (published > 0 && failed > 0) return 'partial';
    return 'failed';
  };

  const isPrivateOrLocalHost = (urlStr: string): boolean => {
    try {
      const parsed = new URL(urlStr);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return true;
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
      if (host === '::1' || host === '0.0.0.0' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true;
      const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
      if (ipv4) {
        const a = Number(ipv4[1]);
        const b = Number(ipv4[2]);
        if (a === 10 || a === 127 || a === 0) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
      }
      return false;
    } catch {
      return true;
    }
  };

  const trackNormTempKey = (runTempKeys: string[], storageKey: string | undefined) => {
    if (storageKey && /^norm_[0-9]+_[a-f0-9]+\.[a-z0-9]+$/i.test(storageKey)) {
      runTempKeys.push(storageKey);
    }
  };

  const buildSignedTempMediaUrl = (tenantId: string, storageKey: string, fallbackOrigin?: string): string => {
    const exp = Math.floor(Date.now() / 1000) + 2 * 60 * 60; // 2 hours for Meta crawler
    const sig = signSocialMediaUrl(tenantId, storageKey, exp);
    const relativePath = `/api/v1/social/media/${encodeURIComponent(tenantId)}/${encodeURIComponent(storageKey)}?exp=${exp}&sig=${sig}`;
    return resolveAbsoluteMediaUrlForProvider(relativePath, fallbackOrigin);
  };

  const summarizeFailedTargetsError = (item?: SocialContentItemRecord): string | undefined => {
    if (!item || item.status !== 'failed') return undefined;
    const parts = item.targets
      .filter((t) => t.status === 'failed' && t.error)
      .map((t) => `${t.accountName} (${PLATFORM_LABELS[t.platform] || t.platform}): ${t.error}`);
    return parts.length > 0 ? parts.join(' | ') : 'Publishing failed on all selected accounts.';
  };

  const createLocalFileChunkReader = (filePath: string) => {
    return async (start: number, endInclusive: number): Promise<Buffer> => {
      const len = endInclusive - start + 1;
      if (len <= 0) return Buffer.alloc(0);
      const fd = fs.openSync(filePath, 'r');
      try {
        const buf = Buffer.allocUnsafe(len);
        const bytesRead = fs.readSync(fd, buf, 0, len, start);
        return bytesRead === len ? buf : buf.subarray(0, bytesRead);
      } finally {
        fs.closeSync(fd);
      }
    };
  };

  const downloadSafeUrlToTempFile = async (params: {
    url: string;
    tenantId: string;
    maxBytes: number;
    fallbackExt: string;
    runTempKeys: string[];
  }): Promise<{ filePath: string; storageKey: string; sizeBytes: number; mimeType: string }> => {
    let currentUrl = params.url;
    let res: globalThis.Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      if (!isValidPublicHttpsUrl(currentUrl) || isPrivateOrLocalHost(currentUrl)) {
        throw new Error('Blocked unsafe or private media URL.');
      }
      const attempt = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(45_000),
      });
      if (attempt.status >= 300 && attempt.status < 400) {
        const location = attempt.headers.get('location');
        if (!location) throw new Error('Invalid redirect while fetching media.');
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      res = attempt;
      break;
    }
    if (!res || !res.ok) {
      throw new Error(`Failed to fetch remote media (${res ? `HTTP ${res.status}` : 'too many redirects'}).`);
    }
    const contentType = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const extFromMime = Object.entries(EXT_TO_SOCIAL_MIME).find(([, m]) => m === contentType)?.[0];
    const tenantDir = ensureTenantMediaDir(socialMediaStorage.baseDir, params.tenantId);
    const storageKey = generateTempStorageKey('norm', extFromMime || params.fallbackExt);
    const filePath = path.join(tenantDir, storageKey);
    trackNormTempKey(params.runTempKeys, storageKey);

    let total = 0;
    const ws = fs.createWriteStream(filePath);
    try {
      const reader = res.body?.getReader();
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > params.maxBytes) {
            void reader.cancel();
            throw new Error(`Remote media exceeds limit (${formatLimitBytes(params.maxBytes)}).`);
          }
          if (!ws.write(Buffer.from(value))) {
            await new Promise<void>((resolve) => ws.once('drain', resolve));
          }
        }
      } else {
        const arr = Buffer.from(await res.arrayBuffer());
        if (arr.length > params.maxBytes) {
          throw new Error(`Remote media exceeds limit (${formatLimitBytes(params.maxBytes)}).`);
        }
        total = arr.length;
        if (total > 0) {
          ws.write(arr);
        }
      }
      await new Promise<void>((resolve, reject) => {
        ws.end(() => resolve());
        ws.once('error', reject);
      });
      if (total === 0) throw new Error('Fetched remote media file is empty.');
    } catch (err) {
      ws.destroy();
      safeDeleteTempMediaFile(socialMediaStorage.baseDir, params.tenantId, storageKey);
      throw err;
    }
    return { filePath, storageKey, sizeBytes: total, mimeType: contentType };
  };

  const materializeAttachmentToTempFile = async (params: {
    item: SocialContentItemRecord;
    att: SocialMediaAttachment;
    headerAccessToken?: string;
    maxBytes: number;
    platformLabel: string;
    mediaLabel: string;
    runTempKeys: string[];
  }): Promise<{ filePath: string; mimeType: string; fileName: string; sizeBytes: number }> => {
    const { item, att, headerAccessToken, maxBytes, platformLabel, mediaLabel, runTempKeys } = params;
    // 1. Direct local temporary upload
    if (att.source === 'upload' && att.storageKey) {
      const localPath = resolveSafeTenantFilePath(socialMediaStorage.baseDir, item.tenantId, att.storageKey);
      if (localPath && fs.existsSync(localPath)) {
        const stat = fs.statSync(localPath);
        if (stat.size <= 0) throw new Error('Uploaded temporary media file is empty.');
        return {
          filePath: localPath,
          mimeType: (att.mimeType || (att.type === 'video' ? 'video/mp4' : 'image/jpeg')).toLowerCase(),
          fileName: att.fileName || path.basename(localPath),
          sizeBytes: stat.size,
        };
      }
      throw new Error('Temporary uploaded media file is no longer available on the server. Please re-upload the file and try again.');
    }

    // 2. Google Drive attachment → stream into per-run norm_* temp file
    if (att.source === 'google_drive' && att.driveFileId) {
      const driveRef = await resolveDriveFileForExecution({
        tenantId: item.tenantId,
        driveFileId: att.driveFileId,
        driveOwnerUserId: att.driveOwnerUserId,
        fallbackUserId: item.createdByUserId,
        headerAccessToken,
        maxBytes,
        platformLabel,
        mediaLabel,
      });
      const extFromMime = Object.entries(EXT_TO_SOCIAL_MIME).find(([, m]) => m === driveRef.mimeType)?.[0];
      const extFromName = path.extname(driveRef.fileName || '').replace(/^\./, '').toLowerCase();
      const ext = extFromMime || (extFromName && EXT_TO_SOCIAL_MIME[extFromName] ? extFromName : att.type === 'video' ? 'mp4' : 'jpg');
      const tenantDir = ensureTenantMediaDir(socialMediaStorage.baseDir, item.tenantId);
      const storageKey = generateTempStorageKey('norm', ext);
      const filePath = path.join(tenantDir, storageKey);
      trackNormTempKey(runTempKeys, storageKey);

      const ws = fs.createWriteStream(filePath);
      const chunkSize = 4 * 1024 * 1024;
      try {
        for (let offset = 0; offset < driveRef.sizeBytes; offset += chunkSize) {
          const end = Math.min(driveRef.sizeBytes - 1, offset + chunkSize - 1);
          const buf = await driveRef.readChunk(offset, end);
          if (!ws.write(buf)) {
            await new Promise<void>((resolve) => ws.once('drain', resolve));
          }
        }
        await new Promise<void>((resolve, reject) => {
          ws.end(() => resolve());
          ws.once('error', reject);
        });
      } catch (err) {
        ws.destroy();
        safeDeleteTempMediaFile(socialMediaStorage.baseDir, item.tenantId, storageKey);
        throw err;
      }
      return {
        filePath,
        mimeType: driveRef.mimeType,
        fileName: driveRef.fileName,
        sizeBytes: driveRef.sizeBytes,
      };
    }

    // 3. External URL (SSRF-safe fetch into per-run norm_* temp file)
    const fallbackExt = att.type === 'video' ? 'mp4' : 'jpg';
    const fetched = await downloadSafeUrlToTempFile({
      url: att.url,
      tenantId: item.tenantId,
      maxBytes: Math.min(maxBytes, TEMP_SOCIAL_MEDIA_MAX_BYTES),
      fallbackExt,
      runTempKeys,
    });
    return {
      filePath: fetched.filePath,
      mimeType: fetched.mimeType,
      fileName: att.fileName || path.basename(fetched.filePath),
      sizeBytes: fetched.sizeBytes,
    };
  };

  const publishSingleTarget = async (
    item: SocialContentItemRecord,
    target: SocialPublishTarget,
    account: SocialAccountRecord,
    headerAccessToken?: string,
    runTempKeys: string[] = [],
    fallbackOrigin?: string
  ): Promise<{ id: string; permalink?: string }> => {
    if (account.enabled === false) {
      throw new Error('Account is disabled in Social Media Settings. Re-enable it before publishing.');
    }
    if (!account.accessTokenEnc || account.status !== 'connected') {
      throw new Error('Account is disconnected or requires reconnection.');
    }

    const text = (target.captionOverride ?? item.caption ?? '').trim();
    const link = (target.linkOverride ?? item.link ?? '').trim() || undefined;
    const images = item.media.filter((m) => m.type === 'image');
    const videos = item.media.filter((m) => m.type === 'video');
    const token = decryptSocialToken(account.accessTokenEnc);

    // Helper that resolves an image/video URL at execution time (minting fresh signed Drive publish-stream URL for Drive items)
    const resolveImageUrlForPlatform = async (
      att: SocialMediaAttachment,
      platformLabel: string,
      maxBytes: number
    ): Promise<string> => {
      if (att.source === 'google_drive' && att.driveFileId) {
        const driveRef = await resolveDriveFileForExecution({
          tenantId: item.tenantId,
          driveFileId: att.driveFileId,
          driveOwnerUserId: att.driveOwnerUserId,
          fallbackUserId: item.createdByUserId,
          headerAccessToken,
          maxBytes,
          platformLabel,
          mediaLabel: 'image',
        });
        return resolveAbsoluteMediaUrlForProvider(driveRef.publishStreamPath, fallbackOrigin);
      }
      return resolveAbsoluteMediaUrlForProvider(att.url, fallbackOrigin);
    };

    if (account.platform === 'facebook') {
      const videoItem = videos[0];
      if (videoItem) {
        // Large Google Drive MP4s (>250 MB) stream directly via resumable chunks to avoid huge temp copies
        if (
          videoItem.source === 'google_drive' &&
          videoItem.driveFileId &&
          (videoItem.mimeType || '').toLowerCase() === 'video/mp4' &&
          (videoItem.sizeBytes || 0) > 250 * 1024 * 1024
        ) {
          const driveVideo = await resolveDriveFileForExecution({
            tenantId: item.tenantId,
            driveFileId: videoItem.driveFileId,
            driveOwnerUserId: videoItem.driveOwnerUserId,
            fallbackUserId: item.createdByUserId,
            headerAccessToken,
            maxBytes: PLATFORM_MEDIA_LIMITS.facebook.videoMaxBytes,
            platformLabel: 'Facebook',
            mediaLabel: 'video',
          });
          const created = await publishFacebookPageVideoResumable(
            account.providerAccountId,
            token,
            {
              totalBytes: driveVideo.sizeBytes,
              mimeType: driveVideo.mimeType,
              fileName: driveVideo.fileName,
              description: text || undefined,
              readChunk: driveVideo.readChunk,
            },
            fetchFn
          );
          return { id: created.id };
        }
        // Normalize & upload directly via binary resumable chunks (works for ALL formats & without PUBLIC_APP_URL)
        const src = await materializeAttachmentToTempFile({
          item,
          att: videoItem,
          headerAccessToken,
          maxBytes: TEMP_SOCIAL_MEDIA_MAX_BYTES,
          platformLabel: 'Facebook',
          mediaLabel: 'video',
          runTempKeys,
        });
        const norm = await normalizeVideoForPlatform({
          inputPath: src.filePath,
          baseDir: socialMediaStorage.baseDir,
          tenantId: item.tenantId,
          platform: 'facebook',
          maxBytes: TEMP_SOCIAL_MEDIA_MAX_BYTES,
        });
        if (norm.converted) trackNormTempKey(runTempKeys, norm.storageKey);
        const created = await publishFacebookPageVideoResumable(
          account.providerAccountId,
          token,
          {
            totalBytes: norm.sizeBytes,
            mimeType: 'video/mp4',
            fileName: `${path.parse(src.fileName || 'video').name}.mp4`,
            description: text || undefined,
            readChunk: createLocalFileChunkReader(norm.filePath),
          },
          fetchFn
        );
        return { id: created.id };
      }
      if (images.length > 0) {
        // Normalize every image to guaranteed sRGB JPEG (<= 10 MB) and upload directly as multipart binary!
        // Fixes Facebook "Invalid parameter" errors and removes PUBLIC_APP_URL dependency.
        const preparedFiles: Array<{ buffer: Buffer; mimeType: string; fileName: string }> = [];
        for (let i = 0; i < Math.min(images.length, 10); i++) {
          const img = images[i];
          const src = await materializeAttachmentToTempFile({
            item,
            att: img,
            headerAccessToken,
            maxBytes: 60 * 1024 * 1024, // allow oversized originals and compress down to <= 10 MB
            platformLabel: 'Facebook',
            mediaLabel: 'image',
            runTempKeys,
          });
          const norm = await normalizeImageForPlatform({
            inputPath: src.filePath,
            baseDir: socialMediaStorage.baseDir,
            tenantId: item.tenantId,
            platform: 'facebook',
            maxBytes: PLATFORM_MEDIA_LIMITS.facebook.imageMaxBytes,
          });
          trackNormTempKey(runTempKeys, norm.storageKey);
          preparedFiles.push({
            buffer: fs.readFileSync(norm.filePath),
            mimeType: 'image/jpeg',
            fileName: `${path.parse(src.fileName || `photo_${i + 1}`).name}.jpg`,
          });
        }
        if (preparedFiles.length > 1) {
          const created = await publishFacebookPageMultiPhoto(
            account.providerAccountId,
            token,
            { imageFiles: preparedFiles, message: text || undefined },
            fetchFn
          );
          return { id: created.id };
        }
        const created = await publishFacebookPagePost(
          account.providerAccountId,
          token,
          {
            imageBuffer: preparedFiles[0].buffer,
            imageMimeType: preparedFiles[0].mimeType,
            imageFileName: preparedFiles[0].fileName,
            message: text || undefined,
          },
          fetchFn
        );
        return { id: created.id };
      }
      if (!text && !link) {
        throw new Error('Facebook post requires text, a link, an image, or a video.');
      }
      const created = await publishFacebookPagePost(
        account.providerAccountId,
        token,
        { message: text || undefined, link },
        fetchFn
      );
      return { id: created.id };
    }

    if (account.platform === 'instagram') {
      const videoItem = videos[0];
      const firstImage = images[0];

      let resolvedVideo: string | undefined;
      if (videoItem) {
        if (
          videoItem.source === 'google_drive' &&
          videoItem.driveFileId &&
          (videoItem.mimeType || '').toLowerCase() === 'video/mp4' &&
          (videoItem.sizeBytes || 0) > 250 * 1024 * 1024
        ) {
          const driveVideo = await resolveDriveFileForExecution({
            tenantId: item.tenantId,
            driveFileId: videoItem.driveFileId,
            driveOwnerUserId: videoItem.driveOwnerUserId,
            fallbackUserId: item.createdByUserId,
            headerAccessToken,
            maxBytes: PLATFORM_MEDIA_LIMITS.instagram.videoMaxBytes,
            platformLabel: 'Instagram',
            mediaLabel: 'video',
          });
          resolvedVideo = resolveAbsoluteMediaUrlForProvider(driveVideo.publishStreamPath, fallbackOrigin);
        } else {
          const src = await materializeAttachmentToTempFile({
            item,
            att: videoItem,
            headerAccessToken,
            maxBytes: TEMP_SOCIAL_MEDIA_MAX_BYTES,
            platformLabel: 'Instagram',
            mediaLabel: 'video',
            runTempKeys,
          });
          const norm = await normalizeVideoForPlatform({
            inputPath: src.filePath,
            baseDir: socialMediaStorage.baseDir,
            tenantId: item.tenantId,
            platform: 'instagram',
            maxBytes: Math.min(TEMP_SOCIAL_MEDIA_MAX_BYTES, PLATFORM_MEDIA_LIMITS.instagram.videoMaxBytes!),
          });
          if (norm.converted) trackNormTempKey(runTempKeys, norm.storageKey);
          resolvedVideo = buildSignedTempMediaUrl(item.tenantId, norm.storageKey, fallbackOrigin);
        }
      }

      // Always normalize Instagram images to sRGB JPEG, aspect ratio [0.8, 1.91], <= 1440px, <= 8 MB.
      // Fixes Instagram "The image format is not supported." across PNG/WebP/HEIC/AVIF/GIF/BMP/TIFF/weird ratios!
      let resolvedImage: string | undefined;
      if (firstImage) {
        const src = await materializeAttachmentToTempFile({
          item,
          att: firstImage,
          headerAccessToken,
          maxBytes: 60 * 1024 * 1024,
          platformLabel: 'Instagram',
          mediaLabel: 'image',
          runTempKeys,
        });
        const norm = await normalizeImageForPlatform({
          inputPath: src.filePath,
          baseDir: socialMediaStorage.baseDir,
          tenantId: item.tenantId,
          platform: 'instagram',
          maxBytes: PLATFORM_MEDIA_LIMITS.instagram.imageMaxBytes,
        });
        trackNormTempKey(runTempKeys, norm.storageKey);
        resolvedImage = buildSignedTempMediaUrl(item.tenantId, norm.storageKey, fallbackOrigin);
      }

      if (isInstagramLoginAccount(account)) {
        if (!resolvedImage && !resolvedVideo) {
          throw new Error('Instagram publishing requires at least one image or video.');
        }
        const created = await publishInstagramLoginMedia(
          token,
          {
            imageUrl: resolvedVideo ? undefined : resolvedImage,
            videoUrl: resolvedVideo,
            caption: text || undefined,
          },
          fetchFn
        );
        return { id: created.id, permalink: created.permalink };
      }
      if (!resolvedImage) {
        throw new Error(
          'Legacy Instagram (Facebook Page) publishing requires an image. Connect via Instagram Login to publish videos/Reels.'
        );
      }
      const created = await publishInstagramMedia(
        account.providerAccountId,
        token,
        { imageUrl: resolvedImage, caption: text || undefined },
        fetchFn
      );
      return { id: created.id };
    }

    if (account.platform === 'youtube') {
      const videoItem = videos[0];
      if (!videoItem) {
        throw new Error('YouTube publishing requires a video attachment.');
      }
      const ytToken = await ensureFreshYouTubeToken(account);
      const videoTitle = (target.youtubeTitle || item.youtubeTitle || text || videoItem.fileName || 'Untitled Video')
        .trim()
        .slice(0, 100);
      const videoDesc = (target.youtubeDescription || item.youtubeDescription || text || '').trim().slice(0, 5000);
      const tags = target.youtubeTags || item.youtubeTags;
      const categoryId = target.youtubeCategoryId || item.youtubeCategoryId || '22';
      const privacyStatus = target.youtubePrivacyStatus || item.youtubePrivacyStatus || 'private';
      const publishAt =
        item.scheduledFor && new Date(item.scheduledFor).getTime() > Date.now() + 60_000
          ? item.scheduledFor
          : undefined;

      let uploaded;
      if (videoItem.source === 'google_drive' && videoItem.driveFileId) {
        const driveVideo = await resolveDriveFileForExecution({
          tenantId: item.tenantId,
          driveFileId: videoItem.driveFileId,
          driveOwnerUserId: videoItem.driveOwnerUserId,
          fallbackUserId: item.createdByUserId,
          headerAccessToken,
          maxBytes: PLATFORM_MEDIA_LIMITS.youtube.videoMaxBytes,
          platformLabel: 'YouTube',
          mediaLabel: 'video',
        });
        uploaded = await uploadYouTubeVideoFromChunkReader(
          ytToken,
          {
            totalBytes: driveVideo.sizeBytes,
            readChunk: driveVideo.readChunk,
            mimeType: driveVideo.mimeType,
            title: videoTitle,
            description: videoDesc,
            tags,
            categoryId,
            privacyStatus,
            publishAt,
          },
          undefined,
          fetchFn
        );
      } else if (videoItem.source === 'upload' && videoItem.storageKey) {
        const localPath = resolveSafeTenantFilePath(socialMediaStorage.baseDir, item.tenantId, videoItem.storageKey);
        if (!localPath || !fs.existsSync(localPath)) {
          throw new Error('Temporary uploaded video file is no longer available. Please re-upload and try again.');
        }
        const stat = fs.statSync(localPath);
        uploaded = await uploadYouTubeVideoFromChunkReader(
          ytToken,
          {
            totalBytes: stat.size,
            readChunk: createLocalFileChunkReader(localPath),
            mimeType: videoItem.mimeType || 'video/mp4',
            title: videoTitle,
            description: videoDesc,
            tags,
            categoryId,
            privacyStatus,
            publishAt,
          },
          undefined,
          fetchFn
        );
      } else {
        const resolvedVideoBytes = await resolveMediaBytesForUpload({
          tenantId: item.tenantId,
          mediaBaseDir: socialMediaStorage.baseDir,
          storageKey: videoItem.storageKey,
          url: videoItem.url,
          mimeType: videoItem.mimeType,
          maxBytes: 256 * 1024 * 1024,
          isValidPublicUrl: isValidPublicHttpsUrl,
          fetchFn,
        });
        uploaded = await uploadYouTubeVideoResumable(
          ytToken,
          {
            videoBuffer: resolvedVideoBytes.buffer,
            mimeType: resolvedVideoBytes.mimeType,
            title: videoTitle,
            description: videoDesc,
            tags,
            categoryId,
            privacyStatus,
            publishAt,
          },
          undefined,
          fetchFn
        );
      }

      const thumbDriveId = item.youtubeThumbnailDriveFileId;
      const thumbUrl = target.youtubeThumbnailUrl || item.youtubeThumbnailUrl;
      if (thumbDriveId && isValidDriveFileId(thumbDriveId)) {
        try {
          const driveThumb = await resolveDriveFileForExecution({
            tenantId: item.tenantId,
            driveFileId: thumbDriveId,
            driveOwnerUserId: item.youtubeThumbnailDriveOwnerUserId,
            fallbackUserId: item.createdByUserId,
            headerAccessToken,
            maxBytes: PLATFORM_MEDIA_LIMITS.youtube.thumbnailMaxBytes!,
            platformLabel: 'YouTube',
            mediaLabel: 'custom thumbnail',
          });
          const thumbBuffer = await driveThumb.readChunk(0, driveThumb.sizeBytes - 1);
          await setYouTubeVideoThumbnail(ytToken, uploaded.videoId, thumbBuffer, driveThumb.mimeType, fetchFn);
        } catch (thumbErr) {
          pushSyncLog({
            tenantId: item.tenantId,
            accountId: account.id,
            platform: 'youtube',
            action: 'youtube_thumbnail',
            status: 'failed',
            message: `Video ${uploaded.videoId} uploaded, but custom thumbnail failed: ${thumbErr instanceof Error ? thumbErr.message : 'Unknown error'}`,
          });
        }
      } else if (thumbUrl) {
        try {
          const thumbBytes = await resolveMediaBytesForUpload({
            tenantId: item.tenantId,
            mediaBaseDir: socialMediaStorage.baseDir,
            url: thumbUrl,
            maxBytes: PLATFORM_MEDIA_LIMITS.youtube.thumbnailMaxBytes!,
            isValidPublicUrl: isValidPublicHttpsUrl,
            fetchFn,
          });
          await setYouTubeVideoThumbnail(ytToken, uploaded.videoId, thumbBytes.buffer, thumbBytes.mimeType, fetchFn);
        } catch (thumbErr) {
          pushSyncLog({
            tenantId: item.tenantId,
            accountId: account.id,
            platform: 'youtube',
            action: 'youtube_thumbnail',
            status: 'failed',
            message: `Video ${uploaded.videoId} uploaded, but custom thumbnail failed: ${thumbErr instanceof Error ? thumbErr.message : 'Unknown error'}`,
          });
        }
      }
      return { id: uploaded.videoId, permalink: uploaded.permalink };
    }

    // TikTok Content Posting API v2
    if (isTikTokAdvertiserAccount(account)) {
      throw new Error(
        'TikTok Advertiser Marketing API accounts cannot publish organic TikTok posts via Content Posting API.'
      );
    }
    const ttToken = await ensureFreshTikTokToken(account);
    const ttMode = target.tiktokMode || item.tiktokMode || 'direct';
    const ttPrivacy = target.tiktokPrivacyLevel || item.tiktokPrivacyLevel;
    const videoItem = videos[0];
    if (videoItem) {
      if (videoItem.source === 'google_drive' && videoItem.driveFileId) {
        const driveVideo = await resolveDriveFileForExecution({
          tenantId: item.tenantId,
          driveFileId: videoItem.driveFileId,
          driveOwnerUserId: videoItem.driveOwnerUserId,
          fallbackUserId: item.createdByUserId,
          headerAccessToken,
          maxBytes: PLATFORM_MEDIA_LIMITS.tiktok.videoMaxBytes,
          platformLabel: 'TikTok',
          mediaLabel: 'video',
        });
        const created = await publishTikTokVideoFileUpload(
          ttToken,
          {
            totalBytes: driveVideo.sizeBytes,
            mimeType: driveVideo.mimeType,
            readChunk: driveVideo.readChunk,
            title: text || undefined,
            mode: ttMode,
            privacyLevel: ttPrivacy,
          },
          fetchFn
        );
        return { id: created.publishId };
      }
      if (videoItem.source === 'upload' && videoItem.storageKey) {
        const src = await materializeAttachmentToTempFile({
          item,
          att: videoItem,
          headerAccessToken,
          maxBytes: TEMP_SOCIAL_MEDIA_MAX_BYTES,
          platformLabel: 'TikTok',
          mediaLabel: 'video',
          runTempKeys,
        });
        const norm = await normalizeVideoForPlatform({
          inputPath: src.filePath,
          baseDir: socialMediaStorage.baseDir,
          tenantId: item.tenantId,
          platform: 'tiktok',
          maxBytes: Math.min(TEMP_SOCIAL_MEDIA_MAX_BYTES, PLATFORM_MEDIA_LIMITS.tiktok.videoMaxBytes!),
        });
        if (norm.converted) trackNormTempKey(runTempKeys, norm.storageKey);
        const created = await publishTikTokVideoFileUpload(
          ttToken,
          {
            totalBytes: norm.sizeBytes,
            mimeType: 'video/mp4',
            readChunk: createLocalFileChunkReader(norm.filePath),
            title: text || undefined,
            mode: ttMode,
            privacyLevel: ttPrivacy,
          },
          fetchFn
        );
        return { id: created.publishId };
      }
      const resolvedVideo = resolveAbsoluteMediaUrlForProvider(videoItem.url);
      const created = await initTikTokVideoPublish(
        ttToken,
        {
          videoUrl: resolvedVideo,
          title: text || undefined,
          mode: ttMode,
          privacyLevel: ttPrivacy,
        },
        fetchFn
      );
      return { id: created.publishId };
    }
    if (images.length > 0) {
      const resolvedImages: string[] = [];
      for (const img of images.slice(0, 10)) {
        if (img.source === 'upload' && img.storageKey) {
          const src = await materializeAttachmentToTempFile({
            item,
            att: img,
            headerAccessToken,
            maxBytes: 60 * 1024 * 1024,
            platformLabel: 'TikTok',
            mediaLabel: 'image',
            runTempKeys,
          });
          const norm = await normalizeImageForPlatform({
            inputPath: src.filePath,
            baseDir: socialMediaStorage.baseDir,
            tenantId: item.tenantId,
            platform: 'facebook', // sRGB JPEG without Instagram 4:5 padding
            maxBytes: PLATFORM_MEDIA_LIMITS.tiktok.imageMaxBytes,
          });
          trackNormTempKey(runTempKeys, norm.storageKey);
          resolvedImages.push(buildSignedTempMediaUrl(item.tenantId, norm.storageKey, fallbackOrigin));
        } else {
          resolvedImages.push(
            await resolveImageUrlForPlatform(img, 'TikTok', PLATFORM_MEDIA_LIMITS.tiktok.imageMaxBytes!)
          );
        }
      }
      const created = await initTikTokPhotoPublish(
        ttToken,
        {
          photoUrls: resolvedImages,
          title: text ? text.slice(0, 90) : undefined,
          description: text || undefined,
          mode: ttMode,
          privacyLevel: ttPrivacy,
        },
        fetchFn
      );
      return { id: created.publishId };
    }
    throw new Error('TikTok publishing requires a video or JPEG/WebP image.');
  };

  const executeContentItem = async (
    itemId: string,
    mode: 'initial' | 'retry_failed',
    headerAccessToken?: string,
    fallbackOrigin?: string
  ): Promise<SocialContentItemRecord | undefined> => {
    if (runningContentIds.has(itemId)) {
      return findContentItemById(itemId);
    }
    const item = findContentItemById(itemId);
    if (!item) return undefined;

    runningContentIds.add(itemId);
    const runTempKeys: string[] = [];
    try {
      const prevStatus = item.status;
      const newlyPublishedTargets: Array<{ accountId: string; platform: string; externalPostId?: string; permalink?: string }> = [];
      const nowIso = new Date().toISOString();
      item.status = 'publishing';
      item.lastRunAt = nowIso;
      item.updatedAt = nowIso;
      saveContentItem(item);

      const mediaType: 'text' | 'link' | 'image' | 'video' = item.media.some((m) => m.type === 'video')
        ? 'video'
        : item.media.some((m) => m.type === 'image')
          ? 'image'
          : item.link
            ? 'link'
            : 'text';

      const firstMedia = item.media[0];
      const safePublishedMediaUrl =
        firstMedia?.source === 'upload' && (!firstMedia.url || firstMedia.url.includes('/api/v1/social/media/'))
          ? undefined
          : firstMedia?.url;

      for (const target of item.targets) {
        // Strict per-target idempotency: never republish an already succeeded target.
        if (target.status === 'published' || target.externalPostId) continue;
        if (mode === 'retry_failed' && target.status !== 'failed' && target.status !== 'skipped') continue;

        const attemptAt = new Date().toISOString();
        target.status = 'publishing';
        target.lastAttemptAt = attemptAt;
        target.attempts = (target.attempts || 0) + 1;
        target.error = undefined;
        saveContentItem(item);

        const account = findSocialAccountById(target.accountId);
        if (!account || account.tenantId !== item.tenantId) {
          target.status = 'failed';
          target.error = 'Connected account no longer exists in this workspace.';
          saveContentItem(item);
          continue;
        }

        try {
          const result = await publishSingleTarget(item, target, account, headerAccessToken, runTempKeys, fallbackOrigin);
          target.status = 'published';
          target.externalPostId = result.id;
          target.permalink = result.permalink;
          target.publishedAt = new Date().toISOString();
          newlyPublishedTargets.push({
            accountId: account.id,
            platform: account.platform,
            externalPostId: result.id,
            permalink: result.permalink,
          });
          pushSyncLog({
            tenantId: item.tenantId,
            accountId: account.id,
            platform: account.platform,
            action: mode === 'retry_failed' ? 'retry_publish' : 'publish_content',
            status: 'ok',
            message: `Published content ${item.id} to ${account.accountName} (${result.id}).`,
          });
          recordPublishedPost({
            tenantId: item.tenantId,
            accountId: account.id,
            accountName: account.accountName,
            platform: account.platform,
            accountType: account.accountType,
            mediaType,
            caption: (target.captionOverride ?? item.caption) || undefined,
            mediaUrl: safePublishedMediaUrl,
            link: target.linkOverride ?? item.link,
            externalPostId: result.id,
            permalink: result.permalink,
            status: 'published',
            publishedBy: item.createdBy,
          });
        } catch (err) {
          const msg = isInstagramLoginAccount(account)
            ? formatInstagramLoginError(err)
            : account.platform === 'tiktok'
              ? formatTikTokError(err)
              : err instanceof Error
                ? err.message
                : 'Publishing failed.';
          if (isTokenExpiredError(err)) {
            setSocialAccountStatus(account.id, 'needs_reauth', msg);
          }
          target.status = 'failed';
          target.error = msg;
          pushSyncLog({
            tenantId: item.tenantId,
            accountId: account.id,
            platform: account.platform,
            action: mode === 'retry_failed' ? 'retry_publish' : 'publish_content',
            status: 'failed',
            message: msg,
          });
          recordPublishedPost({
            tenantId: item.tenantId,
            accountId: account.id,
            accountName: account.accountName,
            platform: account.platform,
            accountType: account.accountType,
            mediaType,
            caption: (target.captionOverride ?? item.caption) || undefined,
            mediaUrl: safePublishedMediaUrl,
            link: target.linkOverride ?? item.link,
            status: 'failed',
            error: msg,
            publishedBy: item.createdBy,
          });
        }
        item.updatedAt = new Date().toISOString();
        saveContentItem(item);
      }

      item.status = computeContentStatus(item.targets);
      item.updatedAt = new Date().toISOString();
      item.completedAt = new Date().toISOString();
      saveContentItem(item);
      if (item.status === 'failed') {
        try {
          publishEvent(
            storeGetter(),
            {
              eventName: 'social.post_failed',
              tenantId: item.tenantId,
              idempotencyKey: `social_failed:${item.id}:${item.completedAt}`,
              source: 'crm',
              origin: 'system',
              payload: {
                contentId: item.id,
                error: item.targets.find((t) => t.error)?.error || 'Publishing failed.',
              },
            },
            { saveStore: storeSaver }
          );
        } catch {
          // non-fatal
        }
      } else if (
        (item.status === 'published' || item.status === 'partial') &&
        newlyPublishedTargets.length > 0 &&
        prevStatus !== 'published' &&
        prevStatus !== 'partial'
      ) {
        try {
          const publishedTargets = item.targets
            .filter((t) => t.status === 'published')
            .map((t) => ({
              accountId: t.accountId,
              platform: t.platform,
              externalPostId: t.externalPostId,
              permalink: t.permalink,
            }));
          const primaryTarget = publishedTargets[0];
          publishEvent(
            storeGetter(),
            {
              eventName: 'social.post_published',
              tenantId: item.tenantId,
              idempotencyKey: `social_published:${item.id}`,
              source: 'crm',
              origin: 'system',
              payload: {
                contentId: item.id,
                status: item.status,
                platform: primaryTarget?.platform || '',
                externalPostId: primaryTarget?.externalPostId || '',
                platforms: Array.from(new Set(publishedTargets.map((t) => t.platform))),
                publishedTargets,
              },
            },
            { saveStore: storeSaver }
          );
        } catch {
          // non-fatal
        }
      }
      return item;
    } finally {
      // 1. Always delete per-run normalized/materialized temp derivatives immediately
      for (const tempKey of new Set(runTempKeys)) {
        safeDeleteTempMediaFile(socialMediaStorage.baseDir, item.tenantId, tempKey);
      }
      // 2. When all targets have published, immediately delete original temporary device uploads
      if (item.status === 'published') {
        let clearedAny = false;
        for (const att of item.media) {
          if (att.source === 'upload' && att.storageKey) {
            safeDeleteTempMediaFile(socialMediaStorage.baseDir, item.tenantId, att.storageKey);
            att.storageKey = undefined;
            if (!att.url || att.url.includes('/api/v1/social/media/')) {
              att.url = '';
            }
            if (att.previewUrl && att.previewUrl.includes('/api/v1/social/media/')) {
              att.previewUrl = undefined;
            }
            clearedAny = true;
          }
        }
        if (clearedAny) {
          saveContentItem(item);
        }
      }
      runningContentIds.delete(itemId);
    }
  };

  registerSocialContentExecutor(executeContentItem);

  // Clean up any orphaned temporary social media files (>48h old) at boot and hourly
  cleanupOrphanedSocialTempFiles(socialMediaStorage.baseDir);
  let lastTempCleanupAt = Date.now();

  // Real server-side scheduler for scheduled social posts (persisted in app_meta)
  const schedulerInterval = setInterval(() => {
    if (!isSocialStoreHydrated()) return;
    if (Date.now() - lastTempCleanupAt > 60 * 60 * 1000) {
      lastTempCleanupAt = Date.now();
      cleanupOrphanedSocialTempFiles(socialMediaStorage.baseDir);
    }
    const due = listDueScheduledContentItems(Date.now());
    for (const item of due) {
      if (!runningContentIds.has(item.id)) {
        void executeContentItem(item.id, 'initial');
      }
    }
  }, 20_000);
  if (typeof schedulerInterval.unref === 'function') {
    schedulerInterval.unref();
  }

  app.get('/api/v1/social/content', requireAuth, requireSettingsView, (req, res) => {
    const rawStatus = String(req.query.status || '').trim();
    const validStatuses = new Set<SocialContentStatus>([
      'draft',
      'pending_approval',
      'approved',
      'rejected',
      'scheduled',
      'publishing',
      'published',
      'partial',
      'failed',
    ]);
    const statuses = rawStatus
      ? rawStatus
          .split(',')
          .map((s) => s.trim() as SocialContentStatus)
          .filter((s) => validStatuses.has(s))
      : undefined;
    const rawPlatform = String(req.query.platform || '').trim();
    const platform =
      rawPlatform === 'facebook' ||
      rawPlatform === 'instagram' ||
      rawPlatform === 'tiktok' ||
      rawPlatform === 'youtube'
        ? rawPlatform
        : undefined;
    const limit = Math.min(Math.max(Number(req.query.limit) || 150, 1), 400);
    return res.json({
      items: listContentItems(req.auth!.tenantId, {
        statuses: statuses && statuses.length > 0 ? statuses : undefined,
        platform,
        limit,
      }).map(decorateContentItemForClient),
    });
  });

  app.post('/api/v1/social/content', requireAuth, requireSocialOperations, async (req, res) => {
    const auth = req.auth!;
    const body = (req.body || {}) as {
      action?: 'draft' | 'schedule' | 'publish_now';
      caption?: string;
      link?: string;
      media?: unknown;
      targets?: unknown;
      scheduledFor?: string;
      timezone?: string;
      tiktokMode?: 'direct' | 'draft';
      tiktokPrivacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
      youtubeTitle?: string;
      youtubeDescription?: string;
      youtubeTags?: string[];
      youtubeCategoryId?: string;
      youtubePrivacyStatus?: 'public' | 'unlisted' | 'private';
      youtubeThumbnailUrl?: string;
      youtubeThumbnailDriveFileId?: string;
    };
    const action = body.action || 'draft';
    if (action !== 'draft' && action !== 'schedule' && action !== 'publish_now') {
      return res.status(400).json({ error: 'Invalid action. Use draft, schedule, or publish_now.' });
    }
    const caption = String(body.caption || '').trim();
    const link = body.link ? String(body.link).trim() : undefined;
    if (link && !isValidPublicHttpsUrl(link)) {
      return res.status(400).json({ error: 'Link must be a valid public HTTP/HTTPS URL.' });
    }
    const mediaResult = validateMediaArray(body.media, { tenantId: auth.tenantId, userId: auth.id });
    if (!mediaResult.ok) return res.status(400).json({ error: mediaResult.error });
    const targetsResult = buildTargetsForTenant(auth.tenantId, body.targets);
    if (!targetsResult.ok) return res.status(400).json({ error: targetsResult.error });

    if (action !== 'draft' && !caption && !link && mediaResult.media.length === 0) {
      return res.status(400).json({ error: 'Add a caption, link, or media attachment before publishing or scheduling.' });
    }

    let scheduledFor: string | undefined;
    if (action === 'schedule') {
      const ts = body.scheduledFor ? new Date(body.scheduledFor).getTime() : NaN;
      if (!Number.isFinite(ts)) {
        return res.status(400).json({ error: 'Provide a valid scheduled date and time.' });
      }
      if (ts < Date.now() - 30_000) {
        return res.status(400).json({ error: 'Scheduled date and time must be in the future.' });
      }
      scheduledFor = new Date(ts).toISOString();
    }

    const ytTags = Array.isArray(body.youtubeTags)
      ? body.youtubeTags
          .map((t) => String(t || '').trim())
          .filter(Boolean)
          .slice(0, 30)
      : undefined;
    const ytThumbDriveId =
      typeof body.youtubeThumbnailDriveFileId === 'string' && isValidDriveFileId(body.youtubeThumbnailDriveFileId.trim())
        ? body.youtubeThumbnailDriveFileId.trim()
        : undefined;
    const now = new Date().toISOString();
    const item: SocialContentItemRecord = {
      id: `scnt_${crypto.randomBytes(6).toString('hex')}`,
      tenantId: auth.tenantId,
      caption,
      ...(link ? { link } : {}),
      media: mediaResult.media,
      targets: targetsResult.targets,
      status: action === 'schedule' ? 'scheduled' : 'draft',
      ...(scheduledFor ? { scheduledFor } : {}),
      ...(typeof body.timezone === 'string' && body.timezone.trim() ? { timezone: body.timezone.trim().slice(0, 64) } : {}),
      ...(body.tiktokMode === 'draft' || body.tiktokMode === 'direct' ? { tiktokMode: body.tiktokMode } : {}),
      ...(body.tiktokPrivacyLevel === 'PUBLIC_TO_EVERYONE' ||
      body.tiktokPrivacyLevel === 'MUTUAL_FOLLOW_FRIENDS' ||
      body.tiktokPrivacyLevel === 'SELF_ONLY'
        ? { tiktokPrivacyLevel: body.tiktokPrivacyLevel }
        : {}),
      ...(typeof body.youtubeTitle === 'string' && body.youtubeTitle.trim()
        ? { youtubeTitle: body.youtubeTitle.trim().slice(0, 100) }
        : {}),
      ...(typeof body.youtubeDescription === 'string' && body.youtubeDescription.trim()
        ? { youtubeDescription: body.youtubeDescription.trim().slice(0, 5000) }
        : {}),
      ...(ytTags && ytTags.length > 0 ? { youtubeTags: ytTags } : {}),
      ...(typeof body.youtubeCategoryId === 'string' && body.youtubeCategoryId.trim()
        ? { youtubeCategoryId: body.youtubeCategoryId.trim().slice(0, 16) }
        : {}),
      ...(body.youtubePrivacyStatus === 'public' ||
      body.youtubePrivacyStatus === 'unlisted' ||
      body.youtubePrivacyStatus === 'private'
        ? { youtubePrivacyStatus: body.youtubePrivacyStatus }
        : {}),
      ...(typeof body.youtubeThumbnailUrl === 'string' && body.youtubeThumbnailUrl.trim()
        ? { youtubeThumbnailUrl: body.youtubeThumbnailUrl.trim() }
        : {}),
      ...(ytThumbDriveId ? { youtubeThumbnailDriveFileId: ytThumbDriveId, youtubeThumbnailDriveOwnerUserId: auth.id } : {}),
      createdBy: auth.name,
      createdByUserId: auth.id,
      createdAt: now,
      updatedAt: now,
    };
    saveContentItem(item);
    if (item.status === 'scheduled' && item.scheduledFor) {
      try {
        publishEvent(
          storeGetter(),
          {
            eventName: 'social.post_scheduled',
            tenantId: item.tenantId,
            idempotencyKey: `social_sched:${item.id}:${item.scheduledFor}`,
            source: 'crm',
            origin: 'employee',
            payload: { contentId: item.id, scheduledFor: item.scheduledFor },
          },
          { saveStore: storeSaver }
        );
      } catch {
        // non-fatal
      }
    }

    if (action === 'publish_now') {
      const headerAccessToken = req.header('x-google-access-token')?.trim() || undefined;
      const fallbackOrigin = extractSafeRequestOrigin(req);
      const completed = await executeContentItem(item.id, 'initial', headerAccessToken, fallbackOrigin);
      const failedError = summarizeFailedTargetsError(completed);
      return res
        .status(completed?.status === 'failed' ? 400 : 201)
        .json({
          ...(failedError ? { error: failedError } : {}),
          item: decorateContentItemForClient(completed || item),
        });
    }
    return res.status(201).json({ item: decorateContentItemForClient(item) });
  });

  app.post('/api/v1/social/content/:id/duplicate', requireAuth, requireSocialOperations, (req, res) => {
    const orig = findContentItemById(String(req.params.id || ''));
    if (!orig || orig.tenantId !== req.auth!.tenantId) {
      return res.status(404).json({ error: 'Content item not found.' });
    }
    const now = new Date().toISOString();
    const copy: SocialContentItemRecord = {
      ...structuredClone(orig),
      id: `scnt_${crypto.randomBytes(6).toString('hex')}`,
      status: 'draft',
      scheduledFor: undefined,
      completedAt: undefined,
      targets: orig.targets.map((t) => ({
        ...t,
        status: 'pending',
        externalPostId: undefined,
        permalink: undefined,
        publishedAt: undefined,
        lastAttemptAt: undefined,
        error: undefined,
        attempts: 0,
      })),
      createdBy: req.auth!.name,
      createdByUserId: req.auth!.id,
      createdAt: now,
      updatedAt: now,
    };
    saveContentItem(copy);
    publishRealtimeEvent({ tenantId: copy.tenantId, type: 'resync', payload: { resource: 'social' } });
    return res.status(201).json({ item: decorateContentItemForClient(copy) });
  });

  app.patch('/api/v1/social/content/:id', requireAuth, requireSocialOperations, (req, res) => {
    const item = findContentItemById(String(req.params.id || ''));
    if (!item || item.tenantId !== req.auth!.tenantId) {
      return res.status(404).json({ error: 'Content item not found.' });
    }
    if (item.status !== 'draft' && item.status !== 'scheduled' && item.status !== 'failed') {
      return res.status(400).json({ error: `Cannot edit content while in "${item.status}" state.` });
    }
    const body = (req.body || {}) as {
      caption?: string;
      link?: string | null;
      media?: unknown;
      targets?: unknown;
      status?: 'draft' | 'scheduled';
      scheduledFor?: string | null;
      timezone?: string;
      tiktokMode?: 'direct' | 'draft';
      tiktokPrivacyLevel?: 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';
      youtubeThumbnailDriveFileId?: string | null;
    };

    if (typeof body.caption === 'string') item.caption = body.caption.trim();
    if (body.link === null) {
      item.link = undefined;
    } else if (typeof body.link === 'string') {
      const trimmed = body.link.trim();
      if (trimmed && !isValidPublicHttpsUrl(trimmed)) {
        return res.status(400).json({ error: 'Link must be a valid public HTTP/HTTPS URL.' });
      }
      item.link = trimmed || undefined;
    }
    if (body.media !== undefined) {
      const mediaResult = validateMediaArray(body.media, { tenantId: req.auth!.tenantId, userId: req.auth!.id });
      if (!mediaResult.ok) return res.status(400).json({ error: mediaResult.error });
      item.media = mediaResult.media;
    }
    if (body.youtubeThumbnailDriveFileId === null) {
      item.youtubeThumbnailDriveFileId = undefined;
      item.youtubeThumbnailDriveOwnerUserId = undefined;
    } else if (
      typeof body.youtubeThumbnailDriveFileId === 'string' &&
      isValidDriveFileId(body.youtubeThumbnailDriveFileId.trim())
    ) {
      item.youtubeThumbnailDriveFileId = body.youtubeThumbnailDriveFileId.trim();
      item.youtubeThumbnailDriveOwnerUserId = req.auth!.id;
    }
    if (body.targets !== undefined) {
      const targetsResult = buildTargetsForTenant(req.auth!.tenantId, body.targets);
      if (!targetsResult.ok) return res.status(400).json({ error: targetsResult.error });
      item.targets = targetsResult.targets;
    }
    if (body.tiktokMode === 'draft' || body.tiktokMode === 'direct') item.tiktokMode = body.tiktokMode;
    if (
      body.tiktokPrivacyLevel === 'PUBLIC_TO_EVERYONE' ||
      body.tiktokPrivacyLevel === 'MUTUAL_FOLLOW_FRIENDS' ||
      body.tiktokPrivacyLevel === 'SELF_ONLY'
    ) {
      item.tiktokPrivacyLevel = body.tiktokPrivacyLevel;
    }
    if (typeof body.timezone === 'string' && body.timezone.trim()) {
      item.timezone = body.timezone.trim().slice(0, 64);
    }
    if (body.scheduledFor === null) {
      item.scheduledFor = undefined;
      if (item.status === 'scheduled') item.status = 'draft';
    } else if (typeof body.scheduledFor === 'string' && body.scheduledFor.trim()) {
      const ts = new Date(body.scheduledFor).getTime();
      if (!Number.isFinite(ts) || ts < Date.now() - 30_000) {
        return res.status(400).json({ error: 'Scheduled date and time must be a valid future timestamp.' });
      }
      item.scheduledFor = new Date(ts).toISOString();
    }
    if (body.status === 'draft') {
      item.status = 'draft';
      item.scheduledFor = undefined;
    } else if (body.status === 'scheduled') {
      if (!item.scheduledFor) {
        return res.status(400).json({ error: 'Set a scheduled date and time before scheduling.' });
      }
      item.status = 'scheduled';
    }
    item.updatedAt = new Date().toISOString();
    saveContentItem(item);
    if (item.status === 'scheduled' && item.scheduledFor) {
      try {
        publishEvent(
          storeGetter(),
          {
            eventName: 'social.post_scheduled',
            tenantId: item.tenantId,
            idempotencyKey: `social_sched:${item.id}:${item.scheduledFor}`,
            source: 'crm',
            origin: 'employee',
            payload: { contentId: item.id, scheduledFor: item.scheduledFor },
          },
          { saveStore: storeSaver }
        );
      } catch {
        // non-fatal
      }
    }
    return res.json({ item: decorateContentItemForClient(item) });
  });

  app.delete('/api/v1/social/content/:id', requireAuth, requireSocialOperations, (req, res) => {
    const item = findContentItemById(String(req.params.id || ''));
    if (!item || item.tenantId !== req.auth!.tenantId) {
      return res.status(404).json({ error: 'Content item not found.' });
    }
    if (item.status === 'publishing') {
      return res.status(409).json({ error: 'Cannot delete a post while it is actively publishing.' });
    }
    deleteContentItem(req.auth!.tenantId, item.id);
    return res.json({ deleted: true, id: item.id });
  });

  app.post('/api/v1/social/content/:id/publish-now', requireAuth, requireSocialOperations, async (req, res) => {
    const item = findContentItemById(String(req.params.id || ''));
    if (!item || item.tenantId !== req.auth!.tenantId) {
      return res.status(404).json({ error: 'Content item not found.' });
    }
    if (item.status === 'published') {
      return res.status(400).json({ error: 'This item has already been published to all targets.' });
    }
    try {
      const headerAccessToken = req.header('x-google-access-token')?.trim() || undefined;
      const fallbackOrigin = extractSafeRequestOrigin(req);
      const completed = await executeContentItem(item.id, 'initial', headerAccessToken, fallbackOrigin);
      const failedError = summarizeFailedTargetsError(completed);
      return res
        .status(completed?.status === 'failed' ? 400 : 200)
        .json({
          ...(failedError ? { error: failedError } : {}),
          item: decorateContentItemForClient(completed || item),
        });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to publish social content.' });
    }
  });

  app.post('/api/v1/social/content/:id/retry', requireAuth, requireSocialOperations, async (req, res) => {
    const item = findContentItemById(String(req.params.id || ''));
    if (!item || item.tenantId !== req.auth!.tenantId) {
      return res.status(404).json({ error: 'Content item not found.' });
    }
    const hasFailed = item.targets.some((t) => (t.status === 'failed' || t.status === 'skipped') && !t.externalPostId);
    if (!hasFailed) {
      return res.status(400).json({ error: 'There are no failed targets to retry.' });
    }
    try {
      const headerAccessToken = req.header('x-google-access-token')?.trim() || undefined;
      const fallbackOrigin = extractSafeRequestOrigin(req);
      const completed = await executeContentItem(item.id, 'retry_failed', headerAccessToken, fallbackOrigin);
      const failedError = summarizeFailedTargetsError(completed);
      return res
        .status(completed?.status === 'failed' ? 400 : 200)
        .json({
          ...(failedError ? { error: failedError } : {}),
          item: decorateContentItemForClient(completed || item),
        });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to retry social content.' });
    }
  });

  app.post('/api/v1/social/content/:id/submit-approval', requireAuth, requireSocialOperations, (req, res) => {
    const auth = req.auth!;
    const item = findContentItemById(String(req.params.id || ''));
    if (!item || item.tenantId !== auth.tenantId) {
      return res.status(404).json({ error: 'Content item not found.' });
    }
    const now = new Date().toISOString();
    const approverUserId = String(req.body?.approverUserId || '').trim() || undefined;
    item.status = 'pending_approval';
    item.approval = {
      status: 'pending',
      requestedBy: auth.name,
      requestedAt: now,
      approverUserId,
    };
    item.updatedAt = now;
    saveContentItem(item);
    publishRealtimeEvent({ tenantId: auth.tenantId, type: 'resync', payload: { resource: 'social' } });
    return res.json({ item: decorateContentItemForClient(item) });
  });

  app.post('/api/v1/social/content/:id/approve', requireAuth, requireSocialOperations, (req, res) => {
    const auth = req.auth!;
    const item = findContentItemById(String(req.params.id || ''));
    if (!item || item.tenantId !== auth.tenantId) {
      return res.status(404).json({ error: 'Content item not found.' });
    }
    const now = new Date().toISOString();
    item.status = item.scheduledFor ? 'scheduled' : 'approved';
    item.approval = {
      ...(item.approval || { status: 'approved' }),
      status: 'approved',
      reviewedBy: auth.name,
      reviewedByUserId: auth.id,
      reviewedAt: now,
      note: String(req.body?.note || '').trim() || undefined,
    };
    item.updatedAt = now;
    saveContentItem(item);
    publishRealtimeEvent({ tenantId: auth.tenantId, type: 'resync', payload: { resource: 'social' } });
    return res.json({ item: decorateContentItemForClient(item) });
  });

  app.post('/api/v1/social/content/:id/reject', requireAuth, requireSocialOperations, (req, res) => {
    const auth = req.auth!;
    const item = findContentItemById(String(req.params.id || ''));
    if (!item || item.tenantId !== auth.tenantId) {
      return res.status(404).json({ error: 'Content item not found.' });
    }
    const now = new Date().toISOString();
    item.status = 'rejected';
    item.approval = {
      ...(item.approval || { status: 'rejected' }),
      status: 'rejected',
      reviewedBy: auth.name,
      reviewedByUserId: auth.id,
      reviewedAt: now,
      note: String(req.body?.note || '').trim() || undefined,
    };
    item.updatedAt = now;
    saveContentItem(item);
    publishRealtimeEvent({ tenantId: auth.tenantId, type: 'resync', payload: { resource: 'social' } });
    return res.json({ item: decorateContentItemForClient(item) });
  });

  app.get('/api/v1/social/accounts/:id/insights', requireAuth, requireSettingsView, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is not connected.' });
    }
    try {
      if (account.platform === 'youtube') {
        const ytToken = await ensureFreshYouTubeToken(account);
        const channels = await listYouTubeChannels(ytToken, fetchFn);
        const ch = channels.find((c) => c.channelId === account.providerAccountId) || channels[0];
        const baseMetrics: Array<{ name: string; title: string; period: string; value: number | null }> = [
          { name: 'subscriber_count', title: 'Subscribers', period: 'lifetime', value: ch?.subscriberCount ?? null },
          { name: 'view_count', title: 'Total Channel Views', period: 'lifetime', value: ch?.viewCount ?? null },
          { name: 'video_count', title: 'Uploaded Videos', period: 'lifetime', value: ch?.videoCount ?? null },
        ];
        const hasAnalyticsScope =
          hasGrantedScope(account, 'https://www.googleapis.com/auth/yt-analytics.readonly') ||
          (account.scope || '').includes('yt-analytics.readonly');
        if (!hasAnalyticsScope) {
          return res.json({
            platform: 'youtube',
            metrics: baseMetrics,
            note: 'Showing YouTube channel lifetime totals. Grant optional scope "yt-analytics.readonly" to include 28-day watch time and subscriber deltas.',
          });
        }
        try {
          const endDate = new Date().toISOString().slice(0, 10);
          const startDate = new Date(Date.now() - 28 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
          const report = await getYouTubeAnalyticsReport(ytToken, { startDate, endDate }, fetchFn);
          const findMetric = (n: string) => report.metrics.find((m) => m.name === n)?.value ?? null;
          return res.json({
            platform: 'youtube',
            metrics: [
              ...baseMetrics,
              { name: 'views_28d', title: 'Views (28d)', period: '28d', value: findMetric('views') },
              {
                name: 'estimated_minutes_watched_28d',
                title: 'Watch Minutes (28d)',
                period: '28d',
                value: findMetric('estimatedMinutesWatched'),
              },
              { name: 'likes_28d', title: 'Likes (28d)', period: '28d', value: findMetric('likes') },
              { name: 'comments_28d', title: 'Comments (28d)', period: '28d', value: findMetric('comments') },
              {
                name: 'subscribers_gained_28d',
                title: 'Subscribers Gained (28d)',
                period: '28d',
                value: findMetric('subscribersGained'),
              },
            ],
            note: `Includes YouTube Analytics API v2 metrics (${startDate} to ${endDate}).`,
          });
        } catch (analyticsErr) {
          return res.json({
            platform: 'youtube',
            metrics: baseMetrics,
            note: isYouTubeScopeError(analyticsErr)
              ? 'YouTube Analytics API scope was not authorized for this channel; displaying Data API lifetime channel totals.'
              : `YouTube Analytics API unavailable (${analyticsErr instanceof Error ? analyticsErr.message : 'error'}); displaying lifetime channel totals.`,
          });
        }
      }

      const token = decryptSocialToken(account.accessTokenEnc);
      if (account.platform === 'tiktok') {
        if (isTikTokAdvertiserAccount(account)) {
          return res.status(400).json({
            error:
              'TikTok Advertiser accounts use TikTok Marketing API ad reporting rather than organic creator Display API totals.',
          });
        }
        const freshTok = await ensureFreshTikTokToken(account);
        if (isTikTokBusinessAccount(account)) {
          const profile = await getTikTokBusinessAccountProfile(freshTok, account.providerAccountId, fetchFn);
          return res.json({
            platform: 'tiktok',
            note: 'TikTok Business Account Holder organic totals via TikTok Business API v1.3.',
            metrics: [
              { name: 'follower_count', title: 'Followers', period: 'lifetime', value: profile.followerCount ?? null },
              { name: 'following_count', title: 'Following', period: 'lifetime', value: profile.followingCount ?? null },
              { name: 'likes_count', title: 'Total Likes', period: 'lifetime', value: profile.likesCount ?? null },
              { name: 'video_count', title: 'Videos', period: 'lifetime', value: profile.videoCount ?? null },
            ],
          });
        }
        const scopes = (account.scope || '')
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const profile = await getTikTokUserInfo(freshTok, fetchFn, scopes);
        return res.json({
          platform: 'tiktok',
          note: 'TikTok Display API exposes account-level totals only (no time-series insights API for Login Kit apps).',
          metrics: [
            { name: 'follower_count', title: 'Followers', period: 'lifetime', value: profile.followerCount ?? null },
            { name: 'following_count', title: 'Following', period: 'lifetime', value: profile.followingCount ?? null },
            { name: 'likes_count', title: 'Total Likes', period: 'lifetime', value: profile.likesCount ?? null },
            { name: 'video_count', title: 'Videos', period: 'lifetime', value: profile.videoCount ?? null },
          ],
        });
      }
      if (isInstagramLoginAccount(account)) {
        const result = await getInstagramLoginInsights(account.providerAccountId, token, fetchFn);
        return res.json({ platform: 'instagram', metrics: result.metrics, note: result.note });
      }
      const result = await getMetaInsightsWithFallback(account.providerAccountId, token, account.platform, fetchFn);
      return res.json({
        platform: account.platform,
        metrics: result.metrics,
        ...(result.note ? { note: result.note } : {}),
      });
    } catch (err) {
      if (isMetaPermissionError(err)) {
        const requiredScope = isInstagramLoginAccount(account)
          ? 'instagram_business_manage_insights'
          : account.platform === 'instagram'
            ? 'instagram_manage_insights'
            : 'read_insights';
        const note = isInstagramLoginAccount(account)
          ? 'This optional permission was not granted during Instagram Login. Reconnect after enabling it in Meta App Dashboard if you need insights.'
          : `${requiredScope} is currently excluded from OAuth requests because Meta rejected it as Invalid Scopes for this app configuration.`;
        return res.status(403).json({
          error: `Insights unavailable: missing optional permission "${requiredScope}". ${note}`,
          permissionRequired: true,
          requiredScope,
        });
      }
      return res.status(mapProviderErrorStatus(err)).json({
        error: account.platform === 'tiktok' ? formatTikTokError(err) : err instanceof Error ? err.message : 'Failed to load insights.',
      });
    }
  });

  app.get('/api/v1/social/accounts/:id/tiktok/creator-info', requireAuth, requireSettingsView, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (account.platform !== 'tiktok') {
      return res.status(400).json({ error: 'Creator info query is only available for TikTok accounts.' });
    }
    if (isTikTokAdvertiserAccount(account)) {
      return res.status(400).json({
        error: 'Creator info query is not supported for TikTok Advertiser Marketing API accounts.',
      });
    }
    try {
      const token = await ensureFreshTikTokToken(account);
      const info = await queryTikTokCreatorInfo(token, fetchFn);
      return res.json({ creatorInfo: info });
    } catch (err) {
      return res.status(mapProviderErrorStatus(err)).json({ error: formatTikTokError(err) });
    }
  });

  app.get('/api/v1/social/accounts/:id/tiktok/publish-status', requireAuth, requireSettingsView, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (account.platform !== 'tiktok') {
      return res.status(400).json({ error: 'Publish status check is only available for TikTok accounts.' });
    }
    if (isTikTokAdvertiserAccount(account)) {
      return res.status(400).json({
        error: 'Publish status check is not supported for TikTok Advertiser Marketing API accounts.',
      });
    }
    const publishId = String(req.query.publishId || '').trim();
    if (!publishId) {
      return res.status(400).json({ error: 'publishId query parameter is required.' });
    }
    try {
      const token = await ensureFreshTikTokToken(account);
      const status = await getTikTokPublishStatus(token, publishId, fetchFn);
      return res.json({ publishId, ...status });
    } catch (err) {
      return res.status(mapProviderErrorStatus(err)).json({ error: formatTikTokError(err) });
    }
  });

  app.get('/api/v1/social/accounts/:id/comments', requireAuth, requireSettingsView, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (account.platform === 'tiktok') {
      return res.status(400).json({
        error: 'TikTok does not expose comment reading/management via Login Kit / Display API.',
        supported: false,
      });
    }
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is not connected.' });
    }
    const objectId = String(req.query.objectId || '').trim();
    if (!objectId) {
      return res.status(400).json({ error: 'objectId query parameter (post or media id) is required.' });
    }
    try {
      if (account.platform === 'youtube') {
        const ytToken = await ensureFreshYouTubeToken(account);
        const result = await listYouTubeCommentThreads(ytToken, objectId, { maxResults: 25 }, fetchFn);
        const comments = result.comments.map((t) => ({
          id: t.id,
          fromName: t.authorDisplayName,
          fromId: t.authorChannelId,
          text: t.text,
          createdTime: t.publishedAt,
          likeCount: t.likeCount,
        }));
        return res.json({ platform: 'youtube', comments, nextPageToken: result.nextPageToken });
      }
      const token = decryptSocialToken(account.accessTokenEnc);
      const comments = isInstagramLoginAccount(account)
        ? await listInstagramLoginComments(objectId, token, 25, fetchFn)
        : await listMetaComments(objectId, token, account.platform, 25, fetchFn);
      return res.json({ platform: account.platform, comments });
    } catch (err) {
      if (isMetaPermissionError(err)) {
        const requiredScope = isInstagramLoginAccount(account)
          ? 'instagram_business_manage_comments'
          : account.platform === 'instagram'
            ? 'instagram_manage_comments'
            : 'pages_manage_engagement';
        const extra =
          account.platform === 'facebook' && !isInstagramLoginAccount(account)
            ? ' (Note: pages_read_user_content is excluded because Meta rejected it as Invalid Scopes; only reads covered by pages_read_engagement are available.)'
            : '';
        return res.status(403).json({
          error: `Comments unavailable: missing optional permission "${requiredScope}".${extra}`,
          permissionRequired: true,
          requiredScope,
        });
      }
      return res.status(mapProviderErrorStatus(err)).json({
        error: err instanceof Error ? err.message : 'Failed to fetch comments.',
      });
    }
  });

  app.post('/api/v1/social/accounts/:id/comments/:commentId/reply', requireAuth, requireSocialOperations, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (account.platform === 'tiktok') {
      return res.status(400).json({
        error: 'TikTok does not expose comment replies via Login Kit / Display API.',
        supported: false,
      });
    }
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is not connected.' });
    }
    const message = String((req.body || {}).message || '').trim();
    if (!message) return res.status(400).json({ error: 'Reply message is required.' });
    try {
      if (account.platform === 'youtube') {
        const ytToken = await ensureFreshYouTubeToken(account);
        const created = await replyToYouTubeComment(ytToken, String(req.params.commentId), message, fetchFn);
        return res.status(201).json({ replied: true, id: created.id });
      }
      const token = decryptSocialToken(account.accessTokenEnc);
      const created = isInstagramLoginAccount(account)
        ? await replyToInstagramLoginComment(String(req.params.commentId), token, message, fetchFn)
        : await replyToMetaComment(String(req.params.commentId), token, account.platform, message, fetchFn);
      return res.status(201).json({ replied: true, id: created.id });
    } catch (err) {
      if (isMetaPermissionError(err)) {
        const requiredScope = isInstagramLoginAccount(account)
          ? 'instagram_business_manage_comments'
          : account.platform === 'instagram'
            ? 'instagram_manage_comments'
            : 'pages_manage_engagement';
        return res.status(403).json({
          error: `Comment reply unavailable: missing optional permission "${requiredScope}".`,
          permissionRequired: true,
          requiredScope,
        });
      }
      return res.status(mapProviderErrorStatus(err)).json({
        error: err instanceof Error ? err.message : 'Failed to reply to comment.',
      });
    }
  });

  // ==================== YOUTUBE RESUMABLE UPLOADS, CATEGORIES & PROCESSING ====================

  app.get('/api/v1/social/accounts/:id/youtube/categories', requireAuth, requireSettingsView, async (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (account.platform !== 'youtube') {
      return res.status(400).json({ error: 'Video categories are only available for YouTube channels.' });
    }
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'YouTube channel is disconnected.' });
    }
    try {
      const ytToken = await ensureFreshYouTubeToken(account);
      const regionCode = String(req.query.regionCode || 'US')
        .trim()
        .toUpperCase()
        .slice(0, 4);
      const categories = await listYouTubeVideoCategories(ytToken, regionCode || 'US', fetchFn);
      return res.json({ categories });
    } catch (err) {
      return res.status(mapProviderErrorStatus(err)).json({
        error: err instanceof Error ? err.message : 'Failed to fetch YouTube video categories.',
      });
    }
  });

  app.get('/api/v1/social/accounts/:id/youtube/uploads', requireAuth, requireSettingsView, (req, res) => {
    const account = resolveOwnedAccount(req, res);
    if (!account) return;
    if (account.platform !== 'youtube') {
      return res.status(400).json({ error: 'Upload history is only available for YouTube channels.' });
    }
    const jobs = listYouTubeUploadJobs(req.auth!.tenantId, account.id, 50);
    return res.json({ jobs });
  });

  app.get('/api/v1/social/youtube/uploads/:jobId', requireAuth, requireSettingsView, async (req, res) => {
    const job = findYouTubeUploadJobById(String(req.params.jobId || ''));
    if (!job || job.tenantId !== req.auth!.tenantId) {
      return res.status(404).json({ error: 'YouTube upload job not found.' });
    }
    // If uploaded and still processing on YouTube, poll live processing status
    if (job.videoId && (job.status === 'processing' || job.processingStatus === 'processing')) {
      const account = findSocialAccountById(job.accountId);
      if (account && account.tenantId === req.auth!.tenantId && account.accessTokenEnc && account.status === 'connected') {
        try {
          const ytToken = await ensureFreshYouTubeToken(account);
          const proc = await getYouTubeVideoProcessingStatus(ytToken, job.videoId, fetchFn);
          if (proc) {
            job.uploadStatus = proc.uploadStatus;
            job.processingStatus = proc.processingStatus;
            job.processingFailureReason = proc.failureReason || proc.rejectionReason;
            if (proc.processingStatus === 'succeeded' || proc.uploadStatus === 'processed') {
              job.status = job.publishAt && new Date(job.publishAt).getTime() > Date.now() ? 'scheduled' : 'completed';
            } else if (
              proc.processingStatus === 'failed' ||
              proc.processingStatus === 'terminated' ||
              proc.uploadStatus === 'failed' ||
              proc.uploadStatus === 'rejected'
            ) {
              job.status = 'failed';
              job.error = job.processingFailureReason || 'YouTube processing failed.';
            }
            job.updatedAt = new Date().toISOString();
            saveYouTubeUploadJob(job);
          }
        } catch {
          // Keep last known job status if status poll transiently fails
        }
      }
    }
    return res.json({ job });
  });

  app.post(
    '/api/v1/social/accounts/:id/youtube/upload',
    express.json({ limit: '45mb' }),
    requireAuth,
    requireSocialOperations,
    async (req, res) => {
      const account = resolveOwnedAccount(req, res);
      if (!account) return;
      if (account.platform !== 'youtube') {
        return res.status(400).json({ error: 'Direct resumable video upload is only available for YouTube channels.' });
      }
      if (!account.accessTokenEnc || account.status === 'disconnected') {
        return res.status(400).json({ error: 'YouTube channel is disconnected. Reconnect via Google OAuth.' });
      }
      if (account.enabled === false) {
        return res.status(400).json({ error: 'YouTube channel is disabled in Social Media Settings.' });
      }
      const body = (req.body || {}) as {
        title?: string;
        description?: string;
        tags?: string[];
        categoryId?: string;
        privacyStatus?: 'public' | 'unlisted' | 'private';
        publishAt?: string;
        driveFileId?: string;
        driveOwnerUserId?: string;
        thumbnailDriveFileId?: string;
        videoBase64?: string;
        videoUrl?: string;
        storageKey?: string;
        mimeType?: string;
        fileName?: string;
        thumbnailBase64?: string;
        thumbnailUrl?: string;
        thumbnailMimeType?: string;
      };

      const title = String(body.title || '').trim().slice(0, 100);
      if (!title) {
        return res.status(400).json({ error: 'Video title is required for YouTube upload.' });
      }
      const description = String(body.description || '').trim().slice(0, 5000);
      const tags = Array.isArray(body.tags)
        ? body.tags
            .map((t) => String(t || '').trim())
            .filter(Boolean)
            .slice(0, 30)
        : [];
      const categoryId = String(body.categoryId || '22').trim().slice(0, 16) || '22';
      let privacyStatus: 'public' | 'unlisted' | 'private' =
        body.privacyStatus === 'public' || body.privacyStatus === 'unlisted' || body.privacyStatus === 'private'
          ? body.privacyStatus
          : 'private';

      let publishAt: string | undefined;
      if (body.publishAt && String(body.publishAt).trim()) {
        const ts = new Date(String(body.publishAt)).getTime();
        if (!Number.isFinite(ts) || ts <= Date.now() + 60_000) {
          return res.status(400).json({ error: 'Scheduled publishAt timestamp must be at least 1 minute in the future.' });
        }
        publishAt = new Date(ts).toISOString();
        privacyStatus = 'private'; // Enforced by YouTube Data API v3
      }

      const headerAccessToken = req.header('x-google-access-token')?.trim() || undefined;
      const driveFileId = typeof body.driveFileId === 'string' ? body.driveFileId.trim() : '';

      let driveSource: Awaited<ReturnType<typeof resolveDriveFileForExecution>> | null = null;
      let legacyVideoBytes: { buffer: Buffer; mimeType: string } | null = null;

      try {
        if (driveFileId) {
          driveSource = await resolveDriveFileForExecution({
            tenantId: account.tenantId,
            driveFileId,
            driveOwnerUserId: body.driveOwnerUserId || req.auth!.id,
            fallbackUserId: req.auth!.id,
            headerAccessToken,
            maxBytes: PLATFORM_MEDIA_LIMITS.youtube.videoMaxBytes,
            platformLabel: 'YouTube',
            mediaLabel: 'video',
          });
        } else {
          legacyVideoBytes = await resolveMediaBytesForUpload({
            tenantId: account.tenantId,
            mediaBaseDir: socialMediaStorage.baseDir,
            storageKey: body.storageKey,
            url: body.videoUrl,
            dataBase64: body.videoBase64,
            mimeType: body.mimeType,
            maxBytes: 256 * 1024 * 1024,
            isValidPublicUrl: isValidPublicHttpsUrl,
            fetchFn,
          });
        }
      } catch (err) {
        return res.status(400).json({
          error: err instanceof Error ? err.message : 'Invalid video source for YouTube upload.',
        });
      }

      const totalVideoBytes = driveSource ? driveSource.sizeBytes : legacyVideoBytes!.buffer.length;
      const chunkSizeBytes =
        typeof (body as { chunkSizeBytes?: unknown }).chunkSizeBytes === 'number'
          ? Math.min(Math.max(Number((body as { chunkSizeBytes?: number }).chunkSizeBytes), 256 * 1024), 16 * 1024 * 1024)
          : undefined;
      const now = new Date().toISOString();
      const job: YouTubeUploadJobRecord = {
        id: `ytjob_${crypto.randomBytes(6).toString('hex')}`,
        tenantId: account.tenantId,
        accountId: account.id,
        accountName: account.accountName,
        title,
        description,
        tags,
        categoryId,
        privacyStatus,
        ...(publishAt ? { publishAt } : {}),
        status: 'uploading',
        bytesUploaded: 0,
        totalBytes: totalVideoBytes,
        progressPercent: 0,
        retries: 0,
        createdBy: req.auth!.name,
        createdAt: now,
        updatedAt: now,
      };
      saveYouTubeUploadJob(job);

      try {
        const ytToken = await ensureFreshYouTubeToken(account);
        const onProgress = ({ bytesUploaded, totalBytes, percent, retries }: { bytesUploaded: number; totalBytes: number; percent: number; retries: number }) => {
          job.bytesUploaded = bytesUploaded;
          job.totalBytes = totalBytes;
          job.progressPercent = percent;
          job.retries = retries;
          job.updatedAt = new Date().toISOString();
          saveYouTubeUploadJob(job);
        };

        const uploaded = driveSource
          ? await uploadYouTubeVideoFromChunkReader(
              ytToken,
              {
                totalBytes: driveSource.sizeBytes,
                readChunk: driveSource.readChunk,
                mimeType: driveSource.mimeType,
                title,
                description,
                tags,
                categoryId,
                privacyStatus,
                publishAt,
                ...(chunkSizeBytes ? { chunkSizeBytes } : {}),
              },
              onProgress,
              fetchFn
            )
          : await uploadYouTubeVideoResumable(
              ytToken,
              {
                videoBuffer: legacyVideoBytes!.buffer,
                mimeType: legacyVideoBytes!.mimeType,
                title,
                description,
                tags,
                categoryId,
                privacyStatus,
                publishAt,
                ...(chunkSizeBytes ? { chunkSizeBytes } : {}),
              },
              onProgress,
              fetchFn
            );

        job.videoId = uploaded.videoId;
        job.permalink = uploaded.permalink;
        job.bytesUploaded = totalVideoBytes;
        job.progressPercent = 100;
        job.uploadStatus = uploaded.uploadStatus;
        job.status = publishAt ? 'scheduled' : uploaded.uploadStatus === 'processed' ? 'completed' : 'processing';
        job.processingStatus = uploaded.uploadStatus === 'processed' ? 'succeeded' : 'processing';

        let thumbnailWarning: string | undefined;
        const thumbDriveId = typeof body.thumbnailDriveFileId === 'string' ? body.thumbnailDriveFileId.trim() : '';
        if (thumbDriveId && isValidDriveFileId(thumbDriveId)) {
          try {
            const driveThumb = await resolveDriveFileForExecution({
              tenantId: account.tenantId,
              driveFileId: thumbDriveId,
              driveOwnerUserId: body.driveOwnerUserId || req.auth!.id,
              fallbackUserId: req.auth!.id,
              headerAccessToken,
              maxBytes: PLATFORM_MEDIA_LIMITS.youtube.thumbnailMaxBytes!,
              platformLabel: 'YouTube',
              mediaLabel: 'custom thumbnail',
            });
            const thumbBuffer = await driveThumb.readChunk(0, driveThumb.sizeBytes - 1);
            const thumbRes = await setYouTubeVideoThumbnail(
              ytToken,
              uploaded.videoId,
              thumbBuffer,
              driveThumb.mimeType,
              fetchFn
            );
            job.thumbnailUrl = thumbRes.thumbnailUrl;
          } catch (thumbErr) {
            thumbnailWarning =
              thumbErr instanceof Error
                ? thumbErr.message
                : 'Custom thumbnail upload failed (channel may require YouTube verification for custom thumbnails).';
          }
        } else if (body.thumbnailBase64 || body.thumbnailUrl) {
          try {
            const thumb = await resolveMediaBytesForUpload({
              tenantId: account.tenantId,
              mediaBaseDir: socialMediaStorage.baseDir,
              url: body.thumbnailUrl,
              dataBase64: body.thumbnailBase64,
              mimeType: body.thumbnailMimeType || 'image/jpeg',
              maxBytes: PLATFORM_MEDIA_LIMITS.youtube.thumbnailMaxBytes!,
              isValidPublicUrl: isValidPublicHttpsUrl,
              fetchFn,
            });
            const thumbRes = await setYouTubeVideoThumbnail(
              ytToken,
              uploaded.videoId,
              thumb.buffer,
              thumb.mimeType,
              fetchFn
            );
            job.thumbnailUrl = thumbRes.thumbnailUrl;
          } catch (thumbErr) {
            thumbnailWarning =
              thumbErr instanceof Error
                ? thumbErr.message
                : 'Custom thumbnail upload failed (channel may require YouTube verification for custom thumbnails).';
          }
        }

        job.updatedAt = new Date().toISOString();
        saveYouTubeUploadJob(job);

        pushSyncLog({
          tenantId: account.tenantId,
          accountId: account.id,
          platform: 'youtube',
          action: publishAt ? 'youtube_schedule_video' : 'youtube_upload_video',
          status: 'ok',
          message: `Uploaded YouTube video "${title}" (${uploaded.videoId})${publishAt ? ` scheduled for ${publishAt}` : ''}.`,
        });
        recordPublishedPost({
          tenantId: account.tenantId,
          accountId: account.id,
          accountName: account.accountName,
          platform: 'youtube',
          accountType: account.accountType,
          mediaType: 'video',
          caption: title,
          mediaUrl: body.videoUrl,
          externalPostId: uploaded.videoId,
          permalink: uploaded.permalink,
          status: 'published',
          publishedBy: req.auth!.name,
        });
        try {
          publishEvent(
            storeGetter(),
            {
              eventName: 'youtube.video_published',
              tenantId: account.tenantId,
              idempotencyKey: `yt_vid:${uploaded.videoId}`,
              source: 'crm',
              origin: 'employee',
              payload: {
                accountId: account.id,
                videoId: uploaded.videoId,
                title,
                privacyStatus,
                permalink: uploaded.permalink,
              },
            },
            { saveStore: storeSaver }
          );
        } catch {
          // non-fatal
        }
        return res.status(201).json({
          job,
          ...(thumbnailWarning ? { thumbnailWarning } : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'YouTube resumable upload failed.';
        if (isTokenExpiredError(err)) {
          setSocialAccountStatus(account.id, 'needs_reauth', msg);
        }
        job.status = 'failed';
        job.error = msg;
        job.updatedAt = new Date().toISOString();
        saveYouTubeUploadJob(job);
        pushSyncLog({
          tenantId: account.tenantId,
          accountId: account.id,
          platform: 'youtube',
          action: 'youtube_upload_video',
          status: 'failed',
          message: msg,
        });
        recordPublishedPost({
          tenantId: account.tenantId,
          accountId: account.id,
          accountName: account.accountName,
          platform: 'youtube',
          accountType: account.accountType,
          mediaType: 'video',
          caption: title,
          status: 'failed',
          error: msg,
          publishedBy: req.auth!.name,
        });
        try {
          publishEvent(
            storeGetter(),
            {
              eventName: 'youtube.video_upload_failed',
              tenantId: account.tenantId,
              idempotencyKey: `yt_fail:${job.id}`,
              source: 'crm',
              origin: 'system',
              payload: { accountId: account.id, jobId: job.id, error: msg },
            },
            { saveStore: storeSaver }
          );
        } catch {
          // non-fatal
        }
        return res.status(mapProviderErrorStatus(err)).json({ error: msg, job });
      }
    }
  );

  // ==================== UNIFIED SOCIAL WALL & UNIFIED COMMENTS ====================

  app.get('/api/v1/social/wall', requireAuth, requireSettingsView, async (req, res) => {
    const rawPlatform = String(req.query.platform || '').trim().toLowerCase();
    const platform = isSocialPlatform(rawPlatform) ? rawPlatform : undefined;
    const accountId = String(req.query.accountId || '').trim() || undefined;
    const rawStatus = String(req.query.status || '').trim().toLowerCase();
    const status: SocialWallPostStatus | undefined =
      rawStatus === 'published' || rawStatus === 'scheduled' || rawStatus === 'failed' || rawStatus === 'processing'
        ? rawStatus
        : undefined;
    const from = String(req.query.from || '').trim() || undefined;
    const to = String(req.query.to || '').trim() || undefined;
    const q = String(req.query.q || '').trim() || undefined;
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 60);
    const offset = Math.max(Number(req.query.offset) || 0, 0);

    try {
      const feed = await fetchSocialWallFeed(
        {
          tenantId: req.auth!.tenantId,
          platform,
          accountId,
          status,
          from,
          to,
          q,
          limit,
          offset,
        },
        {
          ensureFreshTikTokToken,
          ensureFreshYouTubeToken,
          fetchFn,
        }
      );
      return res.json(feed);
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load Social Wall feed.',
      });
    }
  });

  app.get('/api/v1/social/wall/comments', requireAuth, requireSettingsView, async (req, res) => {
    const accountId = String(req.query.accountId || '').trim();
    const postId = String(req.query.postId || '').trim();
    const pageToken = String(req.query.pageToken || '').trim() || undefined;
    const moderationStatus =
      String(req.query.moderationStatus || '').trim() === 'heldForReview' ? 'heldForReview' : 'published';
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);

    if (!accountId || !postId) {
      return res.status(400).json({ error: 'accountId and postId query parameters are required.' });
    }
    const account = findSocialAccountById(accountId);
    if (!account || account.tenantId !== req.auth!.tenantId) {
      return res.status(404).json({ error: 'Social account not found.' });
    }

    try {
      const result = await fetchUnifiedCommentsForPost(
        { account, postId, pageToken, limit, moderationStatus },
        { ensureFreshYouTubeToken, fetchFn }
      );
      return res.json(result);
    } catch (err) {
      if (isTokenExpiredError(err)) {
        setSocialAccountStatus(account.id, 'needs_reauth', err instanceof Error ? err.message : 'Token expired');
      }
      if (isMetaPermissionError(err) || isYouTubeScopeError(err)) {
        return res.status(403).json({
          error: err instanceof Error ? err.message : 'Missing required permission to read comments.',
          permissionRequired: true,
          capabilities: buildCommentCapabilities(account.platform, account),
        });
      }
      return res.status(mapProviderErrorStatus(err)).json({
        error: err instanceof Error ? err.message : 'Failed to load comments.',
        capabilities: buildCommentCapabilities(account.platform, account),
      });
    }
  });

  app.post('/api/v1/social/wall/comments/reply', requireAuth, requireSocialOperations, async (req, res) => {
    const { accountId, postId, commentId, text } = (req.body || {}) as {
      accountId?: string;
      postId?: string;
      commentId?: string;
      text?: string;
    };
    const cleanText = String(text || '').trim();
    if (!accountId || !commentId || !cleanText) {
      return res.status(400).json({ error: 'accountId, commentId, and text are required.' });
    }
    const account = findSocialAccountById(String(accountId));
    if (!account || account.tenantId !== req.auth!.tenantId) {
      return res.status(404).json({ error: 'Social account not found.' });
    }
    const capabilities = buildCommentCapabilities(account.platform, account);
    if (!capabilities.reply.supported) {
      return res.status(400).json({
        error: capabilities.reply.reason || 'Replying to comments is not supported on this channel.',
        supported: false,
      });
    }
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is disconnected.' });
    }

    try {
      if (account.platform === 'youtube') {
        const ytToken = await ensureFreshYouTubeToken(account);
        const created = await replyToYouTubeComment(ytToken, String(commentId), cleanText, fetchFn);
        pushSyncLog({
          tenantId: account.tenantId,
          accountId: account.id,
          platform: 'youtube',
          action: 'comment_reply',
          status: 'ok',
          message: `Replied to YouTube comment ${commentId}.`,
        });
        try {
          publishEvent(
            storeGetter(),
            {
              eventName: 'youtube.comment_replied',
              tenantId: account.tenantId,
              idempotencyKey: `yt_reply:${created.id}`,
              source: 'crm',
              origin: 'employee',
              payload: { accountId: account.id, videoId: postId || '', commentId: created.id },
            },
            { saveStore: storeSaver }
          );
        } catch {
          // non-fatal
        }
        return res.status(201).json({ replied: true, id: created.id });
      }
      if (account.platform !== 'facebook' && account.platform !== 'instagram') {
        return res.status(400).json({ error: 'Comment reply is not supported for this platform.', supported: false });
      }
      const token = decryptSocialToken(account.accessTokenEnc);
      const created = isInstagramLoginAccount(account)
        ? await replyToInstagramLoginComment(String(commentId), token, cleanText, fetchFn)
        : await replyToMetaComment(String(commentId), token, account.platform, cleanText, fetchFn);
      return res.status(201).json({ replied: true, id: created.id });
    } catch (err) {
      if (isTokenExpiredError(err)) {
        setSocialAccountStatus(account.id, 'needs_reauth', err instanceof Error ? err.message : 'Token expired');
      }
      return res.status(mapProviderErrorStatus(err)).json({
        error: err instanceof Error ? err.message : 'Failed to send comment reply.',
      });
    }
  });

  app.post('/api/v1/social/wall/comments/create', requireAuth, requireSocialOperations, async (req, res) => {
    const { accountId, postId, text } = (req.body || {}) as {
      accountId?: string;
      postId?: string;
      text?: string;
    };
    const cleanText = String(text || '').trim();
    if (!accountId || !postId || !cleanText) {
      return res.status(400).json({ error: 'accountId, postId, and text are required.' });
    }
    const account = findSocialAccountById(String(accountId));
    if (!account || account.tenantId !== req.auth!.tenantId) {
      return res.status(404).json({ error: 'Social account not found.' });
    }
    const capabilities = buildCommentCapabilities(account.platform, account);
    if (!capabilities.createTopLevel.supported) {
      return res.status(400).json({
        error: capabilities.createTopLevel.reason || 'Posting top-level comments is not supported on this channel.',
        supported: false,
      });
    }
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is disconnected.' });
    }

    try {
      if (account.platform === 'youtube') {
        const ytToken = await ensureFreshYouTubeToken(account);
        const created = await createYouTubeTopLevelComment(ytToken, String(postId), cleanText, fetchFn);
        return res.status(201).json({ created: true, id: created.id });
      }
      if (account.platform === 'facebook') {
        const token = decryptSocialToken(account.accessTokenEnc);
        const created = await createFacebookTopLevelComment(String(postId), token, cleanText, fetchFn);
        return res.status(201).json({ created: true, id: created.id });
      }
      return res.status(400).json({
        error: 'Creating top-level comments is not supported on this platform.',
        supported: false,
      });
    } catch (err) {
      if (isTokenExpiredError(err)) {
        setSocialAccountStatus(account.id, 'needs_reauth', err instanceof Error ? err.message : 'Token expired');
      }
      return res.status(mapProviderErrorStatus(err)).json({
        error: err instanceof Error ? err.message : 'Failed to create comment.',
      });
    }
  });

  app.post('/api/v1/social/wall/comments/:commentId/moderate', requireAuth, requireSocialOperations, async (req, res) => {
    const commentId = String(req.params.commentId || '').trim();
    const { accountId, action, banAuthor } = (req.body || {}) as {
      accountId?: string;
      action?: 'approve' | 'reject' | 'like';
      banAuthor?: boolean;
    };
    if (!accountId || !commentId || !action) {
      return res.status(400).json({ error: 'accountId, commentId, and action (approve, reject, or like) are required.' });
    }
    const account = findSocialAccountById(String(accountId));
    if (!account || account.tenantId !== req.auth!.tenantId) {
      return res.status(404).json({ error: 'Social account not found.' });
    }
    if (!account.accessTokenEnc || account.status === 'disconnected') {
      return res.status(400).json({ error: 'Account is disconnected.' });
    }

    const capabilities = buildCommentCapabilities(account.platform, account);

    if (action === 'like') {
      // Strictly reject unsupported comment liking on YouTube, Instagram, and TikTok
      if (!capabilities.like.supported || account.platform !== 'facebook') {
        return res.status(400).json({
          error:
            capabilities.like.reason ||
            `Liking comments is not supported by the official ${PLATFORM_LABELS[account.platform]} API.`,
          supported: false,
        });
      }
      try {
        const token = decryptSocialToken(account.accessTokenEnc);
        await likeFacebookComment(commentId, token, fetchFn);
        return res.json({ ok: true, action: 'like', commentId });
      } catch (err) {
        return res.status(mapProviderErrorStatus(err)).json({
          error: err instanceof Error ? err.message : 'Failed to like Facebook comment.',
        });
      }
    }

    if (action === 'approve' || action === 'reject') {
      if (account.platform !== 'youtube' || !capabilities.moderate.supported) {
        return res.status(400).json({
          error:
            capabilities.moderate.reason ||
            'Comment moderation actions require an authorized YouTube channel with youtube.force-ssl scope.',
          supported: false,
        });
      }
      try {
        const ytToken = await ensureFreshYouTubeToken(account);
        const modStatus = action === 'approve' ? 'published' : 'rejected';
        await setYouTubeCommentModerationStatus(ytToken, commentId, modStatus, fetchFn);
        return res.json({ ok: true, action, moderationStatus: modStatus, commentId });
      } catch (err) {
        return res.status(mapProviderErrorStatus(err)).json({
          error: err instanceof Error ? err.message : 'Failed to update YouTube comment moderation status.',
        });
      }
    }

    return res.status(400).json({ error: 'Invalid action. Use approve, reject, or like.' });
  });

  // ==================== INBOX CONVERSATION INGESTION & GRAPH SYNC ====================

  async function ingestSocialMessageRecord(params: {
    store: AppStoreData;
    account: SocialAccountRecord;
    platform: 'facebook' | 'instagram';
    partnerExt: string;
    partnerName?: string;
    partnerUsername?: string;
    rawMid: string;
    providerEventId: string;
    kind: 'message' | 'postback';
    isEcho: boolean;
    text?: string;
    mediaUrl?: string;
    mediaType?: 'image' | 'video' | 'audio' | 'document';
    mimeType?: string;
    fileName?: string;
    timestamp: string;
    storyId?: string;
    isStoryReply?: boolean;
    isStoryMention?: boolean;
    isHistoricalSync?: boolean;
  }): Promise<{
    duplicate: boolean;
    dirty: boolean;
    createdNewConversation: boolean;
    conversation?: Conversation;
    message?: Message;
    isOutbound: boolean;
  }> {
    const {
      store,
      account,
      platform,
      partnerExt,
      partnerName,
      partnerUsername,
      rawMid,
      providerEventId,
      kind,
      isEcho,
      timestamp,
      isHistoricalSync = false,
    } = params;
    const tenantId = account.tenantId;
    const cleanRawMid = rawMid.startsWith('msg:') ? rawMid.slice(4) : rawMid;
    const msgExternalId = cleanRawMid || providerEventId;

    const alreadySaved = store.messages.some(
      (m) =>
        m.tenantId === tenantId &&
        m.platform === platform &&
        (m.externalMessageId === msgExternalId ||
          m.externalMessageId === providerEventId ||
          m.externalMessageId === `msg:${msgExternalId}`)
    );
    if (alreadySaved) {
      return { duplicate: true, dirty: false, createdNewConversation: false, isOutbound: isEcho };
    }

    let dirty = false;
    let identity = findContactIdentityByExternal(tenantId, platform, partnerExt);
    let contact = identity
      ? store.contacts.find((c) => c.id === identity!.contactId && c.tenantId === tenantId)
      : undefined;

    const fallbackLabel = `${PLATFORM_LABELS[platform]} ${partnerExt.slice(-6)}`;
    const needsProfileFetch =
      !isEcho &&
      !partnerName &&
      (!contact ||
        contact.name === fallbackLabel ||
        (!contact.avatarUrl && !identity?.username)) &&
      Boolean(account.accessTokenEnc);

    let fetchedProfile: { name?: string; username?: string; avatarUrl?: string } | null = null;
    if (needsProfileFetch && account.accessTokenEnc) {
      try {
        const token = decryptSocialToken(account.accessTokenEnc);
        fetchedProfile = isInstagramLoginAccount(account)
          ? await fetchInstagramLoginSenderProfile(partnerExt, token, fetchFn)
          : await fetchMetaSenderProfile(platform, partnerExt, token, fetchFn);
      } catch {
        fetchedProfile = null;
      }
    }

    const resolvedName = partnerName || fetchedProfile?.name || undefined;
    const resolvedUsername = partnerUsername || fetchedProfile?.username || undefined;

    if (!contact) {
      const nowIso = timestamp || new Date().toISOString();
      contact = {
        id: `ct_${crypto.randomBytes(6).toString('hex')}`,
        tenantId,
        name: resolvedName || fallbackLabel,
        phone: '',
        whatsappId: '',
        source: platform,
        tags: [platform],
        customFields: {},
        leadStatus: 'new',
        primaryPlatform: platform,
        avatarUrl: fetchedProfile?.avatarUrl,
        createdAt: nowIso,
        lastActivityAt: nowIso,
      };
      store.contacts.unshift(contact);
      dirty = true;
    } else {
      if (resolvedName && (contact.name === fallbackLabel || contact.name.startsWith(`${PLATFORM_LABELS[platform]} `))) {
        contact.name = resolvedName;
        dirty = true;
      }
      if (fetchedProfile?.avatarUrl && !contact.avatarUrl) {
        contact.avatarUrl = fetchedProfile.avatarUrl;
        dirty = true;
      }
    }

    identity = upsertContactIdentity({
      tenantId,
      contactId: contact.id,
      platform,
      externalId: partnerExt,
      displayName: resolvedName || contact.name,
      username: resolvedUsername,
      avatarUrl: fetchedProfile?.avatarUrl || contact.avatarUrl,
      sourceAccountId: account.id,
      sourceAccountName: account.accountName,
      linkedBy: isHistoricalSync ? 'sync' : 'webhook',
    });

    const providerConvId = `${platform}:${account.providerAccountId}:${partnerExt}`;
    let conv = store.conversations.find(
      (c) =>
        c.tenantId === tenantId &&
        ((c.platform === platform && c.providerConversationId === providerConvId) ||
          c.externalChatId === providerConvId)
    );
    let createdNewConversation = false;
    if (!conv) {
      conv = {
        id: `cv_${crypto.randomBytes(6).toString('hex')}`,
        tenantId,
        externalChatId: providerConvId,
        type: 'private',
        contactId: contact.id,
        subject: contact.name,
        status: 'open',
        tags: [platform],
        unreadCount: 0,
        aiEnabled: false,
        aiPausedByHuman: false,
        lastMessagePreview: '',
        lastMessageAt: timestamp,
        platform,
        providerAccountId: account.id,
        providerConversationId: providerConvId,
      };
      store.conversations.unshift(conv);
      createdNewConversation = true;
    } else {
      if (!conv.platform) conv.platform = platform;
      if (!conv.providerAccountId) conv.providerAccountId = account.id;
      if (!conv.providerConversationId) conv.providerConversationId = providerConvId;
      if (conv.subject === fallbackLabel && contact.name !== fallbackLabel) {
        conv.subject = contact.name;
      }
    }

    const msgId = `m_${crypto.randomBytes(6).toString('hex')}`;
    const safeMediaUrl = params.mediaUrl && isValidPublicHttpsUrl(params.mediaUrl) ? params.mediaUrl : undefined;
    const msgType = safeMediaUrl && params.mediaType ? params.mediaType : 'text';
    const content = params.text || (safeMediaUrl ? '' : params.mediaType ? `[${params.mediaType}]` : '');
    const previewText = content || (params.mediaType ? `[${params.mediaType}]` : '');

    const message: Message = {
      id: msgId,
      tenantId,
      conversationId: conv.id,
      externalMessageId: msgExternalId,
      senderName: isEcho ? account.accountName : contact.name,
      senderType: isEcho ? 'agent' : 'contact',
      messageType: msgType,
      content,
      media: safeMediaUrl
        ? {
            id: `smed_${msgId}`,
            url: safeMediaUrl,
            mimeType: params.mimeType || 'application/octet-stream',
            fileName: params.fileName || `${params.mediaType || 'attachment'}`,
            status: 'available',
          }
        : undefined,
      status: isEcho ? 'sent' : 'delivered',
      sentAt: isEcho ? timestamp : undefined,
      createdAt: timestamp,
      platform,
    };
    store.messages.push(message);

    if (!isEcho && !isHistoricalSync) {
      conv.unreadCount = (conv.unreadCount || 0) + 1;
    }
    const existingLastMs = conv.lastMessageAt ? new Date(conv.lastMessageAt).getTime() : 0;
    const msgMs = new Date(timestamp).getTime();
    if (!conv.lastMessagePreview || !Number.isFinite(existingLastMs) || msgMs >= existingLastMs) {
      conv.lastMessagePreview = previewText.slice(0, 140);
      conv.lastMessageAt = timestamp;
    }
    const contactLastMs = contact.lastActivityAt ? new Date(contact.lastActivityAt).getTime() : 0;
    if (!Number.isFinite(contactLastMs) || msgMs >= contactLastMs) {
      contact.lastActivityAt = timestamp;
    }
    dirty = true;

    const sourceMeta: MessageSourceMetadata = {
      tenantId,
      messageId: msgId,
      conversationId: conv.id,
      platform,
      providerAccountId: account.providerAccountId,
      providerConversationId: providerConvId,
      providerMessageId: msgExternalId,
      senderExternalId: isEcho ? account.providerAccountId : partnerExt,
      senderName: isEcho ? account.accountName : contact.name,
      sentAt: timestamp,
      messageType: msgType,
      direction: isEcho ? 'outbound' : 'inbound',
      mediaMetadata: safeMediaUrl ? { mediaUrl: safeMediaUrl, mediaType: params.mediaType || null } : undefined,
    };
    setMessageSource(sourceMeta);

    publishRealtimeEvent({
      tenantId,
      type: 'message.created',
      payload: {
        conversationId: conv.id,
        conversationType: conv.type,
        messageId: msgId,
        platform,
        message,
        conversation: conv,
        messageSource: sourceMeta,
      },
    });
    publishRealtimeEvent({
      tenantId,
      type: 'conversation.updated',
      payload: { conversationId: conv.id, platform, conversation: conv },
    });

    // Only live inbound webhooks trigger omnichannel workflows and AI auto-replies
    if (!isEcho && !isHistoricalSync) {
      const wfPayload: Record<string, unknown> = {
        platform,
        channel: platform === 'facebook' ? 'facebook_messenger' : 'instagram',
        accountId: account.id,
        accountName: account.accountName,
        contactId: contact.id,
        contactName: contact.name,
        conversationId: conv.id,
        messageId: msgId,
        messageText: content,
        messageType: msgType,
        senderExternalId: partnerExt,
        senderName: contact.name,
        storyId: params.storyId,
        direction: 'inbound',
        timestamp,
      };
      const emitOpts = { saveStore: storeSaver };
      const baseKey = `${platform}:${account.providerAccountId}:${providerEventId}`;
      publishEvent(
        store,
        {
          eventName: 'message.incoming.received',
          tenantId,
          idempotencyKey: `${baseKey}:in`,
          source: platform,
          origin: 'customer',
          payload: wfPayload,
        },
        emitOpts
      );
      if (platform === 'facebook') {
        publishEvent(
          store,
          {
            eventName: kind === 'postback' ? 'facebook.messenger_postback' : 'facebook.messenger_message_received',
            tenantId,
            idempotencyKey: `${baseKey}:fb`,
            source: 'facebook',
            origin: 'customer',
            payload: wfPayload,
          },
          emitOpts
        );
      } else {
        publishEvent(
          store,
          {
            eventName: 'instagram.dm_received',
            tenantId,
            idempotencyKey: `${baseKey}:ig`,
            source: 'instagram',
            origin: 'customer',
            payload: wfPayload,
          },
          emitOpts
        );
        if (params.isStoryReply) {
          publishEvent(
            store,
            {
              eventName: 'instagram.story_reply_received',
              tenantId,
              idempotencyKey: `${baseKey}:strep`,
              source: 'instagram',
              origin: 'customer',
              payload: wfPayload,
            },
            emitOpts
          );
        }
        if (params.isStoryMention) {
          publishEvent(
            store,
            {
              eventName: 'instagram.story_mention_received',
              tenantId,
              idempotencyKey: `${baseKey}:stmen`,
              source: 'instagram',
              origin: 'customer',
              payload: wfPayload,
            },
            emitOpts
          );
        }
      }
      void notifyWaitingWorkflowsOfEvent({
        tenantId,
        eventName: 'message.incoming.received',
        contactId: contact.id,
        conversationId: conv.id,
        payload: wfPayload,
        deps: {
          store,
          userPermissions: ['*'],
          saveStore: storeSaver,
          auditLogger,
        },
      }).catch(() => {});

      if (content.trim() && deps.onSocialInboundMessage) {
        const targetPlatform = platform;
        const targetAccount = account;
        const targetConv = conv;
        const targetContact = contact;
        const targetPartnerExt = partnerExt;
        const targetProviderConvId = providerConvId;
        const inboundMessage = message;
        const sendReply = async (replyText: string) => {
          const cleanReply = replyText.trim();
          if (!cleanReply) return {};
          if (targetAccount.enabled === false || targetAccount.status !== 'connected' || !targetAccount.accessTokenEnc) {
            throw new Error(`${PLATFORM_LABELS[targetPlatform]} account is not connected for AI replies.`);
          }
          const token = decryptSocialToken(targetAccount.accessTokenEnc);
          const sent =
            targetPlatform === 'facebook'
              ? await sendFacebookMessage(token, targetPartnerExt, cleanReply, fetchFn)
              : isInstagramLoginAccount(targetAccount)
                ? await sendInstagramLoginMessage(token, targetPartnerExt, cleanReply, fetchFn)
                : await sendInstagramMessage(token, targetAccount.providerAccountId, targetPartnerExt, cleanReply, fetchFn);

          const replyAt = new Date().toISOString();
          const outMsgId = `m_${crypto.randomBytes(6).toString('hex')}`;
          const outExtId = sent.messageId || `${targetPlatform}_ai_${outMsgId}`;
          const outMessage: Message = {
            id: outMsgId,
            tenantId,
            conversationId: targetConv.id,
            externalMessageId: outExtId,
            senderName: 'AI Agent',
            senderType: 'ai',
            messageType: 'text',
            content: cleanReply,
            status: 'sent',
            sentAt: replyAt,
            createdAt: replyAt,
            platform: targetPlatform,
          };
          store.messages.push(outMessage);
          targetConv.lastMessagePreview = cleanReply.slice(0, 140);
          targetConv.lastMessageAt = replyAt;
          targetContact.lastActivityAt = replyAt;
          storeSaver();

          const outSourceMeta: MessageSourceMetadata = {
            tenantId,
            messageId: outMsgId,
            conversationId: targetConv.id,
            platform: targetPlatform,
            providerAccountId: targetAccount.providerAccountId,
            providerConversationId: targetProviderConvId,
            providerMessageId: outExtId,
            senderExternalId: targetAccount.providerAccountId,
            senderName: 'AI Agent',
            sentAt: replyAt,
            messageType: 'text',
            direction: 'outbound',
          };
          setMessageSource(outSourceMeta);

          publishRealtimeEvent({
            tenantId,
            type: 'message.created',
            payload: {
              conversationId: targetConv.id,
              conversationType: targetConv.type,
              messageId: outMsgId,
              platform: targetPlatform,
              message: outMessage,
              conversation: targetConv,
              messageSource: outSourceMeta,
            },
          });
          publishRealtimeEvent({
            tenantId,
            type: 'conversation.updated',
            payload: { conversationId: targetConv.id, platform: targetPlatform, conversation: targetConv },
          });
          return { messageId: outMsgId, externalMessageId: outExtId };
        };

        void deps
          .onSocialInboundMessage({
            tenantId,
            platform: targetPlatform,
            conversation: targetConv,
            message: inboundMessage,
            sendReply,
          })
          .catch((err) => {
            console.warn(`[SocialAI] ${targetPlatform} auto-reply skipped/failed:`, err instanceof Error ? err.message : err);
          });
      }
    }

    store.conversations.sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime());

    return {
      duplicate: false,
      dirty,
      createdNewConversation,
      conversation: conv,
      message,
      isOutbound: isEcho,
    };
  }

  function isOwnProviderId(account: SocialAccountRecord, candidate?: string): boolean {
    const clean = String(candidate || '').trim();
    if (!clean) return false;
    return (
      account.providerAccountId === clean ||
      account.providerIdentifiers?.igUserId === clean ||
      account.providerIdentifiers?.appScopedId === clean ||
      account.providerIdentifiers?.pageId === clean ||
      account.providerIdentifiers?.linkedPageId === clean
    );
  }

  const inFlightAccountSyncs = new Map<string, Promise<{ conversationsSynced: number; messagesSynced: number }>>();
  const lastPolledAtByAccount = new Map<string, number>();
  const syncBackoffByAccount = new Map<string, { untilMs: number; failures: number }>();
  const lastWebhookAtByAccount = new Map<string, number>();

  async function syncAccountConversations(
    account: SocialAccountRecord,
    options?: { limit?: number }
  ): Promise<{ conversationsSynced: number; messagesSynced: number }> {
    if (
      (account.platform !== 'facebook' && account.platform !== 'instagram') ||
      account.enabled === false ||
      account.status !== 'connected' ||
      !account.accessTokenEnc
    ) {
      return { conversationsSynced: 0, messagesSynced: 0 };
    }

    const fetchLimit = Math.min(Math.max(options?.limit ?? 20, 1), 25);
    const token = decryptSocialToken(account.accessTokenEnc);
    let pulled: MetaPulledConversation[] = [];
    const ownIds = [
      account.providerAccountId,
      account.providerIdentifiers?.igUserId || '',
      account.providerIdentifiers?.appScopedId || '',
      account.providerIdentifiers?.pageId || '',
      account.providerIdentifiers?.linkedPageId || '',
    ].filter(Boolean);

    if (account.platform === 'facebook') {
      pulled = await fetchMetaConversations(account.providerAccountId, token, 'facebook', fetchLimit, fetchFn, ownIds);
    } else if (isInstagramLoginAccount(account)) {
      pulled = await fetchInstagramLoginConversations(token, ownIds, fetchLimit, fetchFn);
    } else {
      const nodeId = account.providerIdentifiers?.linkedPageId || account.providerAccountId;
      pulled = await fetchMetaConversations(nodeId, token, 'instagram', fetchLimit, fetchFn, ownIds);
    }

    const store = storeGetter();
    let conversationsSynced = 0;
    let messagesSynced = 0;
    let anyDirty = false;

    for (const thread of pulled) {
      const partnerId = thread.partnerId?.trim();
      if (!partnerId || thread.messages.length === 0) continue;

      let threadHadNew = false;
      let threadConv: Conversation | undefined;
      for (const m of thread.messages) {
        const res = await ingestSocialMessageRecord({
          store,
          account,
          platform: account.platform,
          partnerExt: partnerId,
          partnerName: thread.partnerName,
          partnerUsername: thread.partnerUsername,
          rawMid: m.id,
          providerEventId: `msg:${m.id}`,
          kind: 'message',
          isEcho: m.isOutbound,
          text: m.text,
          mediaUrl: m.mediaUrl,
          mediaType: m.mediaType,
          mimeType: m.mimeType,
          fileName: m.fileName,
          timestamp: m.createdAt,
          isHistoricalSync: true,
        });
        if (!res.duplicate) {
          messagesSynced += 1;
          threadHadNew = true;
        }
        if (res.conversation) threadConv = res.conversation;
        if (res.dirty) anyDirty = true;
      }

      if (threadHadNew) {
        conversationsSynced += 1;
        const latestMsg = thread.messages[thread.messages.length - 1];
        if (threadConv && latestMsg && !latestMsg.isOutbound && threadConv.unreadCount === 0) {
          threadConv.unreadCount = 1;
          anyDirty = true;
          publishRealtimeEvent({
            tenantId: account.tenantId,
            type: 'conversation.updated',
            payload: { conversationId: threadConv.id, platform: account.platform, conversation: threadConv },
          });
        }
      }
    }

    if (anyDirty) {
      storeSaver();
    }
    return { conversationsSynced, messagesSynced };
  }

  function syncAccountConversationsDeduped(
    account: SocialAccountRecord,
    options?: { limit?: number }
  ): Promise<{ conversationsSynced: number; messagesSynced: number }> {
    const existing = inFlightAccountSyncs.get(account.id);
    if (existing) return existing;
    const job = syncAccountConversations(account, options).finally(() => {
      inFlightAccountSyncs.delete(account.id);
    });
    inFlightAccountSyncs.set(account.id, job);
    return job;
  }

  // Automatic background poller for connected Facebook/Instagram accounts so
  // new messages appear in the inbox automatically even when Meta webhooks are
  // delayed or unavailable. Disabled during unit tests with injected fetchFn.
  const enableBackgroundSocialSync =
    !deps.fetchFn && process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT;
  if (enableBackgroundSocialSync) {
    let bgTickRunning = false;
    const bgSyncInterval = setInterval(async () => {
      if (bgTickRunning || !isSocialStoreHydrated()) return;
      const store = storeGetter();
      if (!store.tenants || store.tenants.length === 0) return;
      bgTickRunning = true;
      try {
        const accounts = listAllSocialAccounts().filter(
          (a) =>
            (a.platform === 'facebook' || a.platform === 'instagram') &&
            a.enabled !== false &&
            a.status === 'connected' &&
            Boolean(a.accessTokenEnc)
        );
        const now = Date.now();
        for (const acc of accounts) {
          const backoff = syncBackoffByAccount.get(acc.id);
          if (backoff && now < backoff.untilMs) continue;

          const hasActiveViewer = hasActiveRealtimeClient(acc.tenantId, 30_000);
          const lastWebhookAt = lastWebhookAtByAccount.get(acc.id) || 0;
          const recentWebhook = now - lastWebhookAt < 8_000;
          const minIntervalMs = hasActiveViewer ? (recentWebhook ? 12_000 : 6_000) : 60_000;
          const lastPolledAt = lastPolledAtByAccount.get(acc.id) || 0;
          if (now - lastPolledAt < minIntervalMs) continue;

          lastPolledAtByAccount.set(acc.id, now);
          try {
            const res = await syncAccountConversationsDeduped(acc, { limit: 10 });
            syncBackoffByAccount.delete(acc.id);
            touchSocialAccountSync(acc.id);
            if (res.messagesSynced > 0) {
              pushSyncLog({
                tenantId: acc.tenantId,
                accountId: acc.id,
                platform: acc.platform,
                action: 'auto_sync',
                status: 'ok',
                message: `Auto-synced ${res.conversationsSynced} chat(s) & ${res.messagesSynced} message(s).`,
              });
            }
          } catch (err) {
            const prevFailures = backoff?.failures || 0;
            const failures = prevFailures + 1;
            const isAuthExpired = isTokenExpiredError(err);
            const delayMs = isAuthExpired
              ? 15 * 60_000
              : Math.min(30_000 * Math.pow(2, Math.min(failures - 1, 5)), 15 * 60_000);
            syncBackoffByAccount.set(acc.id, { untilMs: Date.now() + delayMs, failures });
          }
        }
      } finally {
        bgTickRunning = false;
      }
    }, 5_000);
    if (typeof bgSyncInterval.unref === 'function') {
      bgSyncInterval.unref();
    }
  }

  app.post('/api/v1/social/sync-inbox', requireAuth, async (req, res) => {
    if (!hasPermission(req.auth, 'conversations:private_read') && !hasPermission(req.auth, 'settings:view')) {
      return res.status(403).json({ error: 'Forbidden: inbox access required.' });
    }
    const quick = Boolean((req.body as { quick?: unknown } | undefined)?.quick);
    const tenantId = req.auth!.tenantId;
    const accounts = listSocialAccounts(tenantId).filter(
      (a) =>
        (a.platform === 'facebook' || a.platform === 'instagram') &&
        a.status === 'connected' &&
        a.enabled !== false &&
        Boolean(a.accessTokenEnc)
    );

    let accountsSynced = 0;
    let conversationsSynced = 0;
    let messagesSynced = 0;
    const errors: Array<{ accountId: string; accountName: string; platform: string; error: string }> = [];

    const now = Date.now();
    for (const acc of accounts) {
      const lastPolled = lastPolledAtByAccount.get(acc.id) || 0;
      if (quick && now - lastPolled < 2_500) {
        accountsSynced += 1;
        continue;
      }
      try {
        lastPolledAtByAccount.set(acc.id, Date.now());
        const result = await syncAccountConversationsDeduped(acc, { limit: quick ? 10 : 20 });
        syncBackoffByAccount.delete(acc.id);
        accountsSynced += 1;
        conversationsSynced += result.conversationsSynced;
        messagesSynced += result.messagesSynced;
        touchSocialAccountSync(acc.id);
      } catch (err) {
        const msg = isInstagramLoginAccount(acc)
          ? formatInstagramLoginError(err)
          : formatMetaMessagingError(err, acc.platform as 'facebook' | 'instagram');
        errors.push({
          accountId: acc.id,
          accountName: acc.accountName,
          platform: acc.platform,
          error: msg,
        });
      }
    }

    return res.json({
      ok: true,
      accountsSynced,
      conversationsSynced,
      messagesSynced,
      errors,
    });
  });

  // ==================== LOGS ====================

  app.get('/api/v1/social/logs', requireAuth, requireSettingsView, (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    res.json({ logs: listSyncLogs(req.auth!.tenantId, limit) });
  });

  app.get('/api/v1/social/webhooks/events', requireAuth, requireSettingsView, (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    res.json({ events: listWebhookEvents(req.auth!.tenantId, limit) });
  });

  // ==================== PUBLIC SIGNED WEBHOOKS ====================

  const handleMetaWebhookVerify = (req: Request, res: Response) => {
    const mode = String(req.query['hub.mode'] || '');
    const token = String(req.query['hub.verify_token'] || '');
    const challenge = String(req.query['hub.challenge'] || '');
    const expectedTokens = [
      getMetaConfig().webhookVerifyToken,
      getInstagramLoginConfig().webhookVerifyToken,
    ].filter((v): v is string => Boolean(v && v.trim()));

    if (expectedTokens.length === 0) {
      return res.status(503).send('Meta webhook verify token is not configured.');
    }
    if (mode !== 'subscribe' || !token) {
      return res.status(403).send('Invalid verification request.');
    }
    const a = Buffer.from(token, 'utf8');
    const matched = expectedTokens.some((expected) => {
      const b = Buffer.from(expected, 'utf8');
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    });
    if (!matched) {
      return res.status(403).send('Invalid verify token.');
    }
    return res.status(200).type('text/plain').send(challenge);
  };

  app.get('/api/v1/webhooks/social/meta', handleMetaWebhookVerify);
  app.get('/api/v1/webhooks/social/meta/', handleMetaWebhookVerify);
  app.get('/api/v1/webhooks/social/instagram', handleMetaWebhookVerify);
  app.get('/api/v1/webhooks/social/instagram/', handleMetaWebhookVerify);

  const handleMetaWebhookReceive = async (req: Request, res: Response) => {
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
    const sig = req.header('X-Hub-Signature-256');
    const metaSecret = getMetaConfig().appSecret;
    const igLoginSecret = getInstagramLoginConfig().appSecret;
    const validMetaSig = Boolean(metaSecret && verifyMetaWebhookSignature(rawBody, sig, metaSecret));
    const validIgSig = Boolean(igLoginSecret && verifyMetaWebhookSignature(rawBody, sig, igLoginSecret));

    if (!validMetaSig && !validIgSig) {
      return res.status(401).json({ error: 'Invalid Meta/Instagram webhook signature.' });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Malformed JSON payload.' });
    }

    const events: ParsedMetaWebhookEvent[] = parseMetaWebhookPayload(payload);
    const store = storeGetter();
    let processed = 0;
    let duplicates = 0;
    let ignored = 0;
    let storeDirty = false;

    for (const ev of events) {
      const dedupeKey = `${ev.platform}:${ev.providerAccountId}:${ev.providerEventId}`;
      if (isWebhookEventProcessed(dedupeKey)) {
        duplicates += 1;
        recordWebhookEvent({
          platform: ev.platform,
          eventType: ev.kind,
          providerEventId: ev.providerEventId,
          status: 'duplicate',
        });
        continue;
      }
      markWebhookEventProcessed(dedupeKey);

      const secondaryIds = [
        ev.senderExternalId,
        ev.recipientExternalId,
      ].filter((v): v is string => Boolean(v && v.trim()));
      const accounts = findSocialAccountsForWebhook(ev.platform, ev.providerAccountId, secondaryIds);
      if (accounts.length === 0) {
        ignored += 1;
        recordWebhookEvent({
          platform: ev.platform,
          eventType: ev.kind,
          providerEventId: ev.providerEventId,
          status: 'ignored',
          detail: `No connected tenant account matches provider id ${ev.providerAccountId}.`,
        });
        continue;
      }

      for (const account of accounts) {
        const tenantId = account.tenantId;
        lastWebhookAtByAccount.set(account.id, Date.now());

        // Handle delivery & read receipts for outbound messages
        if (ev.kind === 'delivery' || ev.kind === 'read') {
          const partnerId = ev.senderExternalId || '';
          const providerConvId = partnerId ? `${ev.platform}:${account.providerAccountId}:${partnerId}` : '';
          const conv = providerConvId
            ? store.conversations.find(
                (c) =>
                  c.tenantId === tenantId &&
                  (c.providerConversationId === providerConvId || c.externalChatId === providerConvId)
              )
            : undefined;
          const nextStatus = ev.kind === 'read' ? 'read' : 'delivered';
          const rank: Record<string, number> = { queued: 0, processing: 1, sent: 2, delivered: 3, read: 4 };
          const targetMids = new Set((ev.mids || []).map((m) => `msg:${m}`));
          const rawMids = new Set(ev.mids || []);
          for (const msg of store.messages) {
            if (msg.tenantId !== tenantId || msg.senderType !== 'agent') continue;
            if (msg.platform !== ev.platform) continue;
            if (conv && msg.conversationId !== conv.id) continue;
            const matchesMid =
              Boolean(msg.externalMessageId) && (targetMids.has(msg.externalMessageId!) || rawMids.has(msg.externalMessageId!));
            const msgTime = new Date(msg.sentAt || msg.createdAt).getTime();
            const matchesWatermark =
              typeof ev.watermark === 'number' && Number.isFinite(msgTime) && msgTime <= ev.watermark;
            if (!matchesMid && !matchesWatermark) continue;
            if ((rank[msg.status] ?? -1) < rank[nextStatus]) {
              msg.status = nextStatus;
              if (nextStatus === 'delivered') msg.deliveredAt = ev.timestamp;
              if (nextStatus === 'read') {
                msg.deliveredAt = msg.deliveredAt || ev.timestamp;
                msg.readAt = ev.timestamp;
              }
              storeDirty = true;
              publishRealtimeEvent({
                tenantId,
                type: 'message.status',
                payload: {
                  conversationId: msg.conversationId,
                  messageId: msg.id,
                  status: nextStatus,
                  deliveredAt: msg.deliveredAt,
                  readAt: msg.readAt,
                },
              });
            }
          }
        } else if (
          (ev.kind === 'message' || ev.kind === 'postback') &&
          (ev.senderExternalId || ev.recipientExternalId)
        ) {
          const senderIsOwn = isOwnProviderId(account, ev.senderExternalId);
          const recipientIsOwn = isOwnProviderId(account, ev.recipientExternalId);
          const isEcho =
            Boolean(ev.isEcho) ||
            (senderIsOwn && Boolean(ev.recipientExternalId) && !recipientIsOwn);
          const rawMid = ev.providerEventId.startsWith('msg:') ? ev.providerEventId.slice(4) : ev.providerEventId;
          const partnerExt = (isEcho ? ev.recipientExternalId : ev.senderExternalId) || '';
          if (!partnerExt) continue;
          const ingestResult = await ingestSocialMessageRecord({
            store,
            account,
            platform: ev.platform,
            partnerExt,
            partnerName: isEcho ? undefined : ev.senderName,
            rawMid,
            providerEventId: ev.providerEventId,
            kind: ev.kind,
            isEcho,
            text: ev.text,
            mediaUrl: ev.mediaUrl,
            mediaType: ev.mediaType,
            mimeType: ev.mimeType,
            fileName: ev.fileName,
            timestamp: ev.timestamp,
            storyId: ev.storyId,
            isStoryReply: ev.isStoryReply,
            isStoryMention: ev.isStoryMention,
            isHistoricalSync: false,
          });
          if (ingestResult.dirty) {
            storeDirty = true;
          }
        } else if (ev.kind === 'comment') {
          const cPayload: Record<string, unknown> = {
            platform: ev.platform,
            channel: ev.platform,
            accountId: account.id,
            accountName: account.accountName,
            commentId: ev.commentId || ev.providerEventId,
            postId: ev.postId,
            senderExternalId: ev.senderExternalId,
            senderName: ev.senderName || '',
            messageText: ev.text || '',
            rawField: ev.rawField,
            timestamp: ev.timestamp,
          };
          const baseKey = `${ev.platform}:${account.providerAccountId}:${ev.providerEventId}`;
          const emitOpts = { saveStore: storeSaver };
          if (ev.platform === 'facebook') {
            publishEvent(store, { eventName: 'facebook.page_comment_created', tenantId, idempotencyKey: `${baseKey}:cmt`, source: 'facebook', origin: 'customer', payload: cPayload }, emitOpts);
            if (ev.text?.trim()) {
              publishEvent(store, { eventName: 'facebook.comment_keyword_matched', tenantId, idempotencyKey: `${baseKey}:cmtkw`, source: 'facebook', origin: 'customer', payload: cPayload }, emitOpts);
            }
          } else {
            publishEvent(store, { eventName: 'instagram.comment_created', tenantId, idempotencyKey: `${baseKey}:cmt`, source: 'instagram', origin: 'customer', payload: cPayload }, emitOpts);
            if (ev.text?.trim()) {
              publishEvent(store, { eventName: 'instagram.comment_keyword_matched', tenantId, idempotencyKey: `${baseKey}:cmtkw`, source: 'instagram', origin: 'customer', payload: cPayload }, emitOpts);
            }
          }
        } else if (ev.kind === 'change') {
          const chPayload: Record<string, unknown> = {
            platform: ev.platform,
            channel: ev.platform,
            accountId: account.id,
            accountName: account.accountName,
            postId: ev.postId,
            commentId: ev.commentId,
            senderExternalId: ev.senderExternalId,
            senderName: ev.senderName || '',
            messageText: ev.text || '',
            rawField: ev.rawField,
            item: ev.item,
            timestamp: ev.timestamp,
          };
          const baseKey = `${ev.platform}:${account.providerAccountId}:${ev.providerEventId}`;
          const emitOpts = { saveStore: storeSaver };
          if (ev.platform === 'facebook' && ev.item === 'reaction') {
            publishEvent(store, { eventName: 'facebook.page_reaction_received', tenantId, idempotencyKey: `${baseKey}:rx`, source: 'facebook', origin: 'customer', payload: chPayload }, emitOpts);
          } else if (ev.platform === 'facebook' && (ev.item === 'post' || ev.item === 'status' || ev.item === 'photo' || ev.item === 'video')) {
            publishEvent(store, { eventName: 'facebook.page_post_published', tenantId, idempotencyKey: `${baseKey}:post`, source: 'facebook', origin: 'customer', payload: chPayload }, emitOpts);
          } else if (ev.platform === 'instagram' && ev.rawField === 'mentions') {
            publishEvent(store, { eventName: 'instagram.media_mention_received', tenantId, idempotencyKey: `${baseKey}:men`, source: 'instagram', origin: 'customer', payload: chPayload }, emitOpts);
          }
        }

        processed += 1;
        recordWebhookEvent({
          tenantId: account.tenantId,
          platform: ev.platform,
          eventType: ev.kind,
          providerEventId: ev.providerEventId,
          status: 'processed',
          detail: ev.rawField || ev.kind,
        });
      }
    }

    if (storeDirty) storeSaver();
    return res.status(200).json({ received: true, processed, duplicates, ignored });
  };

  app.post('/api/v1/webhooks/social/meta', express.raw({ type: '*/*', limit: '5mb' }), handleMetaWebhookReceive);
  app.post('/api/v1/webhooks/social/meta/', express.raw({ type: '*/*', limit: '5mb' }), handleMetaWebhookReceive);
  app.post('/api/v1/webhooks/social/instagram', express.raw({ type: '*/*', limit: '5mb' }), handleMetaWebhookReceive);
  app.post('/api/v1/webhooks/social/instagram/', express.raw({ type: '*/*', limit: '5mb' }), handleMetaWebhookReceive);

  app.post(
    '/api/v1/webhooks/social/tiktok',
    express.raw({ type: '*/*', limit: '5mb' }),
    (req, res) => {
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
      const sig = req.header('TikTok-Signature');
      const clientSecret = getTikTokConfig().clientSecret;

      if (!clientSecret || !verifyTikTokWebhookSignature(rawBody, sig, clientSecret)) {
        return res.status(401).json({ error: 'Invalid TikTok webhook signature.' });
      }

      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
      } catch {
        return res.status(400).json({ error: 'Malformed JSON payload.' });
      }

      const eventType = String(payload.event || 'tiktok_event');
      const openId = String(payload.user_openid || '');
      const eventId = String(
        payload.event_id ||
          crypto.createHash('sha256').update(rawBody).digest('hex').slice(0, 24)
      );
      const dedupeKey = `tiktok:${openId}:${eventId}`;
      if (isWebhookEventProcessed(dedupeKey)) {
        recordWebhookEvent({
          platform: 'tiktok',
          eventType,
          providerEventId: eventId,
          status: 'duplicate',
        });
        return res.status(200).json({ received: true, duplicate: true });
      }
      markWebhookEventProcessed(dedupeKey);

      const accounts = openId ? findSocialAccountsByProvider('tiktok', openId) : [];
      if (accounts.length > 0 && /publish\.complete/i.test(eventType)) {
        const store = storeGetter();
        for (const acc of accounts) {
          publishEvent(
            store,
            {
              eventName: 'tiktok.video_published',
              tenantId: acc.tenantId,
              idempotencyKey: `tt:${openId}:${eventId}`,
              source: 'tiktok',
              origin: 'customer',
              payload: {
                platform: 'tiktok',
                channel: 'tiktok',
                accountId: acc.id,
                accountName: acc.accountName,
                rawField: eventType,
                videoId: String(payload.publish_id || payload.video_id || ''),
                data: payload,
              },
            },
            { saveStore: storeSaver }
          );
        }
      }
      recordWebhookEvent({
        tenantId: accounts[0]?.tenantId,
        platform: 'tiktok',
        eventType,
        providerEventId: eventId,
        status: accounts.length > 0 ? 'processed' : 'ignored',
        detail: accounts.length > 0 ? 'Verified TikTok webhook recorded.' : 'No matching connected TikTok account.',
      });
      return res.status(200).json({ received: true });
    }
  );

  // ==================== CONTACT IDENTITIES & MANUAL MERGE ====================

  app.get('/api/v1/contacts/:id/identities', requireAuth, (req, res) => {
    if (!hasPermission(req.auth, 'contacts:read')) {
      return res.status(403).json({ error: 'Forbidden: contacts:read permission required.' });
    }
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const contact = store.contacts.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!contact) return res.status(404).json({ error: 'Contact not found.' });
    res.json({ identities: buildEffectiveContactIdentities(tenantId, contact) });
  });

  app.post('/api/v1/contacts/:id/identities', requireAuth, (req, res) => {
    if (!hasPermission(req.auth, 'contacts:write')) {
      return res.status(403).json({ error: 'Forbidden: contacts:write permission required.' });
    }
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const contact = store.contacts.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!contact) return res.status(404).json({ error: 'Contact not found.' });

    const { platform, externalId, displayName, username, sourceAccountId } = (req.body || {}) as {
      platform?: string;
      externalId?: string;
      displayName?: string;
      username?: string;
      sourceAccountId?: string;
    };
    const normPlatform = String(platform || '').toLowerCase();
    if (!isCommunicationPlatform(normPlatform)) {
      return res.status(400).json({ error: 'Invalid platform. Use whatsapp, facebook, instagram, or tiktok.' });
    }
    const cleanExternalId = String(externalId || '').trim();
    if (!cleanExternalId) {
      return res.status(400).json({ error: 'externalId is required.' });
    }

    const conflict = findContactIdentityByExternal(tenantId, normPlatform, cleanExternalId);
    if (conflict && conflict.contactId !== contact.id) {
      return res.status(409).json({
        error: 'This external identity is already linked to another contact in this workspace. Merge the contacts instead.',
        existingContactId: conflict.contactId,
      });
    }

    let sourceAccountName: string | undefined;
    if (sourceAccountId) {
      const acc = findSocialAccountById(sourceAccountId);
      if (acc && acc.tenantId === tenantId) sourceAccountName = acc.accountName;
    }

    const identity = upsertContactIdentity({
      tenantId,
      contactId: contact.id,
      platform: normPlatform,
      externalId: cleanExternalId,
      displayName: displayName?.trim() || undefined,
      username: username?.trim() || undefined,
      sourceAccountId: sourceAccountId || undefined,
      sourceAccountName,
      linkedBy: req.auth!.name,
    });

    auditLogger(tenantId, req.auth!.name, `Linked ${normPlatform} identity to ${contact.name}`, 'contact', contact.id);
    res.status(201).json({ identity, identities: buildEffectiveContactIdentities(tenantId, contact) });
  });

  app.delete('/api/v1/contacts/:id/identities/:identityId', requireAuth, (req, res) => {
    if (!hasPermission(req.auth, 'contacts:write')) {
      return res.status(403).json({ error: 'Forbidden: contacts:write permission required.' });
    }
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const contact = store.contacts.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!contact) return res.status(404).json({ error: 'Contact not found.' });

    const identityId = String(req.params.identityId);
    if (identityId.startsWith('wa_implicit_')) {
      return res.status(400).json({ error: 'Cannot unlink the primary WhatsApp phone number identity directly.' });
    }
    const removed = removeContactIdentity(tenantId, identityId);
    if (!removed) return res.status(404).json({ error: 'Identity not found.' });
    auditLogger(tenantId, req.auth!.name, `Unlinked identity ${identityId} from ${contact.name}`, 'contact', contact.id);
    res.json({ deleted: true, identities: buildEffectiveContactIdentities(tenantId, contact) });
  });

  app.post('/api/v1/contacts/:id/merge', requireAuth, (req, res) => {
    if (!hasPermission(req.auth, 'contacts:write')) {
      return res.status(403).json({ error: 'Forbidden: contacts:write permission required.' });
    }
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const targetId = String(req.params.id);
    const sourceContactId = String((req.body || {}).sourceContactId || '').trim();

    if (!sourceContactId) {
      return res.status(400).json({ error: 'sourceContactId is required.' });
    }
    if (sourceContactId === targetId) {
      return res.status(400).json({ error: 'Cannot merge a contact into itself.' });
    }

    const target = store.contacts.find((c) => c.id === targetId && c.tenantId === tenantId);
    const source = store.contacts.find((c) => c.id === sourceContactId && c.tenantId === tenantId);
    if (!target || !source) {
      return res.status(404).json({ error: 'Both target and source contacts must exist in this workspace.' });
    }

    // Preserve source's implicit WhatsApp identity if present
    if (source.phone || source.whatsappId) {
      upsertContactIdentity({
        tenantId,
        contactId: target.id,
        platform: 'whatsapp',
        externalId: (source.phone || source.whatsappId).trim(),
        displayName: source.whatsappName || source.name,
        avatarUrl: source.avatarUrl,
        linkedBy: `merge:${req.auth!.name}`,
      });
    }

    // Reassign all stored social identities from source → target (deduplicated)
    const identityResult = reassignContactIdentities(tenantId, source.id, target.id);

    // Fill missing scalar fields without overwriting target's existing values
    if (!target.phone && source.phone) target.phone = source.phone;
    else if (!target.secondaryPhone && source.phone && source.phone !== target.phone) {
      target.secondaryPhone = source.phone;
    }
    if (!target.whatsappId && source.whatsappId) target.whatsappId = source.whatsappId;
    if (!target.whatsappName && source.whatsappName) target.whatsappName = source.whatsappName;
    if (!target.email && source.email) target.email = source.email;
    if (!target.company && source.company) target.company = source.company;
    if (!target.jobTitle && source.jobTitle) target.jobTitle = source.jobTitle;
    if (!target.city && source.city) target.city = source.city;
    if (!target.country && source.country) target.country = source.country;
    if (!target.address && source.address) target.address = source.address;
    if (!target.website && source.website) target.website = source.website;
    if (!target.language && source.language) target.language = source.language;
    if (!target.budget && source.budget) target.budget = source.budget;
    if (!target.assignedUserId && source.assignedUserId) target.assignedUserId = source.assignedUserId;
    if (!target.avatarUrl && source.avatarUrl) target.avatarUrl = source.avatarUrl;
    if (!target.primaryPlatform && source.primaryPlatform) target.primaryPlatform = source.primaryPlatform;

    // Combine notes cleanly
    if (source.notes?.trim()) {
      target.notes = target.notes?.trim()
        ? `${target.notes.trim()}\n\n--- Merged from ${source.name} ---\n${source.notes.trim()}`
        : source.notes.trim();
    }

    // Merge tags without duplicates
    const tagSet = new Set([...(target.tags || []), ...(source.tags || [])]);
    target.tags = Array.from(tagSet);

    // Merge custom fields (target values win)
    target.customFields = { ...(source.customFields || {}), ...(target.customFields || {}) };

    // Keep latest activity timestamp
    if (source.lastActivityAt && (!target.lastActivityAt || source.lastActivityAt > target.lastActivityAt)) {
      target.lastActivityAt = source.lastActivityAt;
    }

    // Reassign ALL conversations (preserving every message, provider metadata, note, and assignment)
    let movedConversations = 0;
    const movedConversationIds: string[] = [];
    for (const conv of store.conversations) {
      if (conv.tenantId === tenantId && conv.contactId === source.id) {
        conv.contactId = target.id;
        movedConversations += 1;
        movedConversationIds.push(conv.id);
      }
    }

    // Reassign opportunities & tasks
    let movedOpportunities = 0;
    for (const opp of store.opportunities) {
      if (opp.tenantId === tenantId && opp.contactId === source.id) {
        opp.contactId = target.id;
        movedOpportunities += 1;
      }
    }
    let movedTasks = 0;
    for (const task of store.tasks) {
      if (task.tenantId === tenantId && task.contactId === source.id) {
        task.contactId = target.id;
        movedTasks += 1;
      }
    }

    // Ensure message sources remain intact (noop helper ready if future thread merge requested)
    for (const convId of movedConversationIds) {
      reassignMessageSourcesConversation(tenantId, convId, convId);
    }

    // Remove the duplicate contact record
    const srcIdx = store.contacts.findIndex((c) => c.id === source.id && c.tenantId === tenantId);
    if (srcIdx !== -1) store.contacts.splice(srcIdx, 1);

    const movedMessages = store.messages.filter(
      (m) => m.tenantId === tenantId && movedConversationIds.includes(m.conversationId)
    ).length;

    auditLogger(
      tenantId,
      req.auth!.name,
      `Merged contact ${source.name} (${source.id}) into ${target.name} (${target.id})`,
      'contact',
      target.id
    );
    storeSaver();

    publishRealtimeEvent({
      tenantId,
      type: 'resync',
      payload: { reason: 'contact.merged', targetContactId: target.id, mergedContactId: source.id },
    });

    res.json({
      merged: true,
      targetContact: target,
      identities: buildEffectiveContactIdentities(tenantId, target),
      summary: {
        movedConversations,
        movedMessages,
        movedOpportunities,
        movedTasks,
        movedIdentities: identityResult.moved,
        deduplicatedIdentities: identityResult.deduplicated,
      },
    });
  });

  // ==================== PROVIDER-AWARE CONVERSATION CHANNELS & OUTBOUND ====================

  app.get('/api/v1/conversations/:id/channels', requireAuth, (req, res) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const conv = store.conversations.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

    const channelPerm = conv.type === 'group' ? 'conversations:group_read' : 'conversations:private_read';
    if (!hasPermission(req.auth, channelPerm)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }

    const contact = conv.contactId
      ? store.contacts.find((c) => c.id === conv.contactId && c.tenantId === tenantId)
      : undefined;

    const channels: Array<{
      platform: CommunicationPlatform;
      label: string;
      accountId?: string;
      accountName?: string;
      recipientExternalId?: string;
      eligible: boolean;
      reason?: string;
      isConversationDefault: boolean;
    }> = [];

    const messageSources: Record<string, MessageSourceMetadata> = getMessageSourcesForConversation(tenantId, conv.id);
    const convPlatform = inferConversationPlatform(conv, messageSources);
    const isWaExternalId =
      convPlatform === 'whatsapp' &&
      Boolean(conv.externalChatId) &&
      !String(conv.externalChatId).startsWith('facebook:') &&
      !String(conv.externalChatId).startsWith('instagram:') &&
      !String(conv.externalChatId).startsWith('tiktok:');
    const hasWaTarget = Boolean(isWaExternalId || contact?.phone || contact?.whatsappId);
    channels.push({
      platform: 'whatsapp',
      label: 'WhatsApp',
      recipientExternalId: isWaExternalId ? conv.externalChatId : contact?.phone || contact?.whatsappId,
      eligible: hasWaTarget,
      reason: hasWaTarget ? undefined : 'No WhatsApp number linked to this contact.',
      isConversationDefault: convPlatform === 'whatsapp',
    });

    if (contact) {
      const identities = buildEffectiveContactIdentities(tenantId, contact);
      const accounts = listSocialAccounts(tenantId);

      for (const ident of identities) {
        if (ident.platform === 'whatsapp' || ident.platform === 'email') continue;
        if (ident.platform === 'tiktok') {
          channels.push({
            platform: 'tiktok',
            label: 'TikTok',
            recipientExternalId: ident.externalId,
            eligible: false,
            reason: 'TikTok does not expose direct messaging (DM) via Login Kit / Display API.',
            isConversationDefault: false,
          });
          continue;
        }
        const matchedAccount =
          (convPlatform === ident.platform && conv.providerAccountId
            ? accounts.find(
                (a) =>
                  a.id === conv.providerAccountId &&
                  a.platform === ident.platform &&
                  a.status === 'connected' &&
                  a.enabled !== false
              )
            : undefined) ||
          accounts.find(
            (a) =>
              a.id === ident.sourceAccountId &&
              a.platform === ident.platform &&
              a.status === 'connected' &&
              a.enabled !== false
          ) ||
          accounts.find(
            (a) => a.platform === ident.platform && a.status === 'connected' && a.enabled !== false
          );
        channels.push({
          platform: ident.platform,
          label: PLATFORM_LABELS[ident.platform],
          accountId: matchedAccount?.id,
          accountName: matchedAccount?.accountName,
          recipientExternalId: ident.externalId,
          eligible: Boolean(matchedAccount),
          reason: matchedAccount
            ? undefined
            : `No connected ${PLATFORM_LABELS[ident.platform]} account available.`,
          isConversationDefault: convPlatform === ident.platform && (!conv.providerAccountId || conv.providerAccountId === matchedAccount?.id),
        });
      }
    }

    res.json({
      conversationPlatform: convPlatform,
      channels,
      messageSources,
    });
  });

  app.post('/api/v1/conversations/:id/social-messages', requireAuth, async (req, res) => {
    if (!hasPermission(req.auth, 'messages:send')) {
      return res.status(403).json({ error: 'Forbidden: messages:send permission required.' });
    }
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const conv = store.conversations.find((c) => c.id === req.params.id && c.tenantId === tenantId);
    if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

    const { platform, accountId, content, attachmentUrl, attachmentType } = (req.body || {}) as {
      platform?: string;
      accountId?: string;
      content?: string;
      attachmentUrl?: string;
      attachmentType?: MetaAttachmentType;
    };
    const normPlatform = String(platform || '').toLowerCase();
    const cleanContent = String(content || '').trim();
    const cleanAttachmentUrl = String(attachmentUrl || '').trim();
    const validAttTypes = new Set<MetaAttachmentType>(['image', 'video', 'audio', 'file']);
    const normAttType: MetaAttachmentType | undefined =
      attachmentType && validAttTypes.has(attachmentType) ? attachmentType : cleanAttachmentUrl ? 'image' : undefined;

    if (!cleanContent && !cleanAttachmentUrl) {
      return res.status(400).json({ error: 'Message content or an attachment URL is required.' });
    }
    if (cleanAttachmentUrl && !isValidPublicHttpsUrl(cleanAttachmentUrl)) {
      return res.status(400).json({ error: 'attachmentUrl must be a valid public HTTP/HTTPS URL.' });
    }
    if (normPlatform === 'tiktok') {
      return res.status(400).json({
        error: 'TikTok direct messaging is not officially supported by TikTok Login Kit / Display API. No fallback channel was used.',
      });
    }
    if (normPlatform !== 'facebook' && normPlatform !== 'instagram') {
      return res.status(400).json({
        error: 'Specify an explicit social platform (facebook or instagram). Use the WhatsApp endpoint for WhatsApp messages.',
      });
    }

    const contact = conv.contactId
      ? store.contacts.find((c) => c.id === conv.contactId && c.tenantId === tenantId)
      : undefined;
    if (!contact) {
      return res.status(400).json({ error: 'This conversation is not linked to a contact with a social identity.' });
    }

    const ident = buildEffectiveContactIdentities(tenantId, contact).find((i) => i.platform === normPlatform);
    if (!ident) {
      return res.status(400).json({
        error: `This contact has no linked ${PLATFORM_LABELS[normPlatform]} identity. No message was sent on another channel.`,
      });
    }

    const account = accountId
      ? findSocialAccountById(accountId)
      : (conv.platform === normPlatform && conv.providerAccountId
          ? findSocialAccountById(conv.providerAccountId)
          : undefined) ||
        findSocialAccountById(ident.sourceAccountId || '') ||
        listSocialAccounts(tenantId).find(
          (a) => a.platform === normPlatform && a.status === 'connected' && a.enabled !== false
        );

    if (!account || account.tenantId !== tenantId || account.platform !== normPlatform) {
      return res.status(404).json({ error: `Connected ${PLATFORM_LABELS[normPlatform]} account not found.` });
    }
    if (account.enabled === false) {
      return res.status(400).json({
        error: `${PLATFORM_LABELS[normPlatform]} account is disabled in Social Media Settings.`,
      });
    }
    if (account.status !== 'connected' || !account.accessTokenEnc) {
      return res.status(400).json({
        error: `${PLATFORM_LABELS[normPlatform]} account requires reconnection before sending messages.`,
      });
    }

    try {
      const token = decryptSocialToken(account.accessTokenEnc);
      const attachment = cleanAttachmentUrl && normAttType ? { type: normAttType, url: cleanAttachmentUrl } : undefined;
      const sent =
        normPlatform === 'facebook'
          ? await sendFacebookMessage(token, ident.externalId, cleanContent, fetchFn, attachment)
          : isInstagramLoginAccount(account)
            ? await sendInstagramLoginMessage(token, ident.externalId, cleanContent, fetchFn, attachment)
            : await sendInstagramMessage(token, account.providerAccountId, ident.externalId, cleanContent, fetchFn, attachment);

      const now = new Date().toISOString();
      const msgId = `m_${crypto.randomBytes(6).toString('hex')}`;
      const externalMessageId = sent.messageId || `${normPlatform}_out_${msgId}`;
      const msgType: Message['messageType'] =
        normAttType === 'file' ? 'document' : normAttType || 'text';
      const mimeMap: Record<MetaAttachmentType, string> = {
        image: 'image/jpeg',
        video: 'video/mp4',
        audio: 'audio/mpeg',
        file: 'application/octet-stream',
      };
      const message: Message = {
        id: msgId,
        tenantId,
        conversationId: conv.id,
        externalMessageId,
        senderId: auth.id,
        senderName: auth.name,
        senderType: 'agent',
        messageType: msgType,
        content: cleanContent,
        media: attachment
          ? {
              id: `smed_${msgId}`,
              url: attachment.url,
              mimeType: mimeMap[attachment.type],
              fileName: attachment.type === 'file' ? 'attachment' : `${attachment.type}`,
              status: 'available',
            }
          : undefined,
        status: 'sent',
        sentAt: now,
        createdAt: now,
        platform: normPlatform,
      };
      store.messages.push(message);
      conv.lastMessagePreview = (cleanContent || `[${attachment?.type || 'attachment'}]`).slice(0, 140);
      conv.lastMessageAt = now;
      contact.lastActivityAt = now;
      storeSaver();

      const sourceMeta: MessageSourceMetadata = {
        tenantId,
        messageId: msgId,
        conversationId: conv.id,
        platform: normPlatform,
        providerAccountId: account.providerAccountId,
        providerConversationId: `${normPlatform}:${account.providerAccountId}:${ident.externalId}`,
        providerMessageId: externalMessageId,
        senderExternalId: account.providerAccountId,
        senderName: auth.name,
        sentAt: now,
        messageType: msgType,
        direction: 'outbound',
        mediaMetadata: attachment ? { mediaUrl: attachment.url, mediaType: msgType } : undefined,
      };
      setMessageSource(sourceMeta);

      publishRealtimeEvent({
        tenantId,
        type: 'message.created',
        payload: {
          conversationId: conv.id,
          conversationType: conv.type,
          messageId: msgId,
          platform: normPlatform,
          message,
          conversation: conv,
          messageSource: sourceMeta,
        },
      });
      publishRealtimeEvent({
        tenantId,
        type: 'conversation.updated',
        payload: { conversationId: conv.id, platform: normPlatform, conversation: conv },
      });

      res.status(201).json({ message, conversation: conv, messageSource: sourceMeta });
    } catch (err) {
      const msg = isInstagramLoginAccount(account)
        ? formatInstagramLoginError(err)
        : formatMetaMessagingError(err, normPlatform);
      if (isTokenExpiredError(err)) {
        setSocialAccountStatus(account.id, 'needs_reauth', msg);
      }
      return res.status(mapProviderErrorStatus(err)).json({ error: msg });
    }
  });
}
