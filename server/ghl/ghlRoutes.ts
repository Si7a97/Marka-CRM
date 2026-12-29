import express, { type Express, type Request, type Response } from 'express';
import { createAuthRateLimiter, hasPermission, type AuthService } from '../auth.ts';
import { extractRealPhoneFromJid, isGroupJid, isLidJid } from '../contactIdentity.ts';
import type { OutgoingDispatcher } from '../outgoingDispatcher.ts';
import type { AppStoreData, Conversation } from '../../src/types.ts';
import { getGhlConfig, getGhlConfigSummary, isGhlOAuthConfigured } from './ghlConfig.ts';
import {
  buildAuthorizeUrl,
  createOAuthState,
  ensureFreshAccessToken,
  exchangeCodeForLocation,
  exchangeCompanyTokenForLocation,
  refreshLocationTokens,
  verifyOAuthState,
} from './ghlOAuth.ts';
import { createGhlClient, GhlApiError } from './ghlClient.ts';
import {
  deleteParticipantMapping,
  deleteSsoUserBinding,
  findLinkedLocationForTenant,
  findSsoUserBinding,
  getLocation,
  getWorkflowConfig,
  isWebhookProcessed,
  linkLocationToTenant,
  listLocationsForTenant,
  listParticipantMappings,
  listPendingAgencyLocationsForTenant,
  listSsoUserBindingsForLocation,
  listTriggerSubscriptions,
  listUnownedLocations,
  listWorkflowDeliveries,
  markWebhookProcessed,
  toPublicLocation,
  toPublicWorkflowConfig,
  touchSsoUserBinding,
  unlinkLocationFromTenant,
  upsertParticipantMapping,
  upsertSsoUserBinding,
  upsertWorkflowConfig,
  type GhlLocationRecord,
} from './ghlStore.ts';
import {
  handleGhlAppLifecycleWebhook,
  parseProviderOutboundPayload,
  verifyGhlWebhookSignature,
} from './ghlWebhooks.ts';
import {
  describeNativeGhlSupport,
  isWhatsAppGroupConversation,
  resolveMappedConversationForGhlContact,
  syncMessageToGhlNative,
} from './ghlSync.ts';
import {
  consumeSsoReplayKey,
  decryptGhlSsoPayload,
  emitGhlGroupEvent,
  executeGhlWorkflowAction,
  GHL_AI_CAPABILITY_MATRIX,
  GHL_WORKFLOW_ACTIONS,
  GHL_WORKFLOW_TRIGGERS,
  generateSecretToken,
  handleTriggerSubscriptionWebhook,
  hashActionToken,
  validateOutboundWebhookUrl,
  verifyActionToken,
} from './ghlWorkflows.ts';

export interface GhlRouteDeps {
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
  outgoingDispatcher: Pick<OutgoingDispatcher, 'enqueueOutgoingMessage'> & {
    cancelPendingAIForConversation?: OutgoingDispatcher['cancelPendingAIForConversation'];
  };
  setSessionCookie?: (req: Request, res: Response, token: string) => void;
}

const NATIVE_GROUP_UNSUPPORTED_REASON =
  'GoHighLevel Conversation Providers are contact-scoped ("one conversationId per contact") and expose no group id, participant list or group sender fields. WhatsApp groups are served by the embedded Marka CRM Group Inbox instead.';

function whatsappConnectionState(store: AppStoreData, tenantId: string) {
  const session = store.sessions.find((s) => s.tenantId === tenantId);
  return {
    connected: Boolean(session && session.status === 'Connected' && session.isLiveSession),
    status: session?.status || 'Disconnected',
    phoneNumber: session?.phoneNumber || null,
  };
}

function requireLocationForTenant(
  tenantId: string,
  locationId: string | undefined
): { ok: true; location: GhlLocationRecord } | { ok: false; error: string } {
  if (!locationId) return { ok: false, error: 'locationId is required.' };
  const location = findLinkedLocationForTenant(tenantId, locationId);
  if (!location) {
    return { ok: false, error: 'This GoHighLevel location is not linked to your workspace.' };
  }
  return { ok: true, location };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function htmlPage(title: string, body: string, redirectTo?: string): string {
  const safeTitle = escapeHtml(title);
  const safeBody = escapeHtml(body);
  const script = redirectTo
    ? `<script>setTimeout(function(){window.location.replace(${JSON.stringify(redirectTo)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')});}, 400);</script>`
    : '';
  // GHL Marketplace Custom Pages embed this app inside an iframe; the small
  // OAuth result pages may be opened in a popup or top-level window.
  return `<!doctype html><html><head><meta charset="utf-8"><title>${safeTitle}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font-family:system-ui,sans-serif;padding:32px;max-width:560px;margin:auto;color:#111}p{line-height:1.5}</style>
</head><body><h2>${safeTitle}</h2><p>${safeBody}</p>${script}</body></html>`;
}

export function registerGhlRoutes(app: Express, deps: GhlRouteDeps): void {
  const { authService, storeGetter, auditLogger } = deps;
  const requireAuth = authService.requireAuth;
  const requirePermission = authService.requirePermission;

  // ==================== STATUS / CONFIG HEALTH ====================

  app.get('/api/v1/ghl/status', requireAuth, (req: Request, res: Response) => {
    const auth = req.auth!;
    const store = storeGetter();
    const requestedLocationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
    const locations = listLocationsForTenant(auth.tenantId).map(toPublicLocation);
    const activeLocation = requestedLocationId
      ? locations.find((l) => l.locationId === requestedLocationId && l.status !== 'unlinked') || null
      : locations.find((l) => l.status !== 'unlinked') || null;
    // A direct Marketplace install stores the connection before a Marka CRM
    // admin links it. Only expose that pending record to authenticated users
    // when it is genuinely unowned (never reveal another tenant's location).
    let pendingLocation: ReturnType<typeof toPublicLocation> | null = null;
    if (requestedLocationId && !activeLocation && hasPermission(auth, 'settings:manage')) {
      const raw = getLocation(requestedLocationId);
      if (raw && !raw.tenantId && raw.status !== 'unlinked') {
        pendingLocation = toPublicLocation(raw);
      }
    }
    const canManage = hasPermission(auth, 'settings:manage');
    const availableLocations = canManage ? listUnownedLocations().map(toPublicLocation) : [];
    const pendingAgencyLocations = canManage ? listPendingAgencyLocationsForTenant(auth.tenantId) : [];
    res.json({
      config: getGhlConfigSummary(),
      locations,
      availableLocations,
      pendingAgencyLocations,
      activeLocation,
      pendingLocation,
      locationLinked: Boolean(activeLocation),
      canManage,
      whatsapp: whatsappConnectionState(store, auth.tenantId),
      nativeConversations: { groupSupported: false, reason: NATIVE_GROUP_UNSUPPORTED_REASON },
    });
  });

  // ==================== OAUTH ====================

  app.get(
    '/api/v1/ghl/oauth/authorize-url',
    requireAuth,
    requirePermission('settings:manage'),
    (req: Request, res: Response) => {
      const auth = req.auth!;
      const rawReturnTo = typeof req.query.returnTo === 'string' ? req.query.returnTo.trim() : '';
      const returnTo: 'settings' | 'inbox' | undefined =
        rawReturnTo === 'settings' || rawReturnTo === 'inbox' ? rawReturnTo : undefined;
      try {
        const state = createOAuthState({ tenantId: auth.tenantId, userId: auth.id, returnTo });
        const built = buildAuthorizeUrl(state);
        if (!built.ok) return res.status(503).json({ error: built.error });
        res.json({ url: built.url });
      } catch (err) {
        res.status(503).json({ error: err instanceof Error ? err.message : 'GoHighLevel OAuth is unavailable.' });
      }
    }
  );

  app.get('/api/v1/ghl/oauth/callback', async (req: Request, res: Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const error = typeof req.query.error === 'string' ? req.query.error.trim() : '';
    const logCallback = (
      level: 'info' | 'warn',
      outcome: string,
      status: number,
      extra?: { ghlStatus?: number; ghlErrorCode?: string; ghlErrorDescription?: string; reason?: string }
    ) => {
      const payload = {
        outcome,
        status,
        hasCode: Boolean(code),
        hasState: Boolean(state),
        hasError: Boolean(error),
        authSource: state ? 'signed_state' : 'session',
        ...extra,
      };
      if (level === 'warn') console.warn('[GHL OAuth Callback]', JSON.stringify(payload));
      else console.info('[GHL OAuth Callback]', JSON.stringify(payload));
    };

    if (error) {
      logCallback('warn', 'cancelled', 400);
      res
        .status(400)
        .type('html')
        .send(htmlPage('GoHighLevel connection cancelled', 'Authorization was not granted. You can close this window.'));
      return;
    }

    // Two entry paths land on this callback:
    //  1. Admin-initiated connect from Marka CRM → signed `state` binds the flow
    //     to the initiating tenant/user.
    //  2. Direct install from the GHL Marketplace → GHL redirects with `code`
    //     only (no `state`). We accept it ONLY when the caller already has a
    //     valid Marka CRM session with settings:manage, and we immediately
    //     exchange the code and link the location to that session's tenant.
    let verifiedPayload: {
      tenantId: string;
      userId: string;
      locationId?: string;
      returnTo?: 'settings' | 'inbox';
    } | null = null;
    if (state) {
      const verified = verifyOAuthState(state);
      if (!verified.ok) {
        logCallback('warn', 'invalid_state', 400, { reason: verified.error });
        res.status(400).type('html').send(htmlPage('GoHighLevel connection failed', verified.error));
        return;
      }
      verifiedPayload = verified.payload;
    } else {
      const session = authService.verifyRequestToken(req.headers.authorization, req.headers.cookie);
      if (!session.ok) {
        logCallback('warn', 'session_required', 401);
        res
          .status(401)
          .type('html')
          .send(
            htmlPage(
              'GoHighLevel connection requires Marka CRM sign-in',
              'This install link has no signed state and no active Marka CRM session. Open the Group Inbox, sign in to Marka CRM, then click "Connect GoHighLevel" — or ask a Marka CRM admin to send you a signed connect link.'
            )
          );
        return;
      }
      if (!hasPermission(session.auth, 'settings:manage')) {
        logCallback('warn', 'forbidden', 403);
        res
          .status(403)
          .type('html')
          .send(
            htmlPage(
              'GoHighLevel connection forbidden',
              'Your Marka CRM role cannot connect a GoHighLevel location (settings:manage required).'
            )
          );
        return;
      }
      verifiedPayload = { tenantId: session.auth.tenantId, userId: session.auth.id };
    }

    if (!code) {
      logCallback('warn', 'missing_code', 400);
      res.status(400).type('html').send(htmlPage('GoHighLevel connection failed', 'Missing authorization code.'));
      return;
    }
    try {
      const cfg = getGhlConfig();
      const missingConfig: string[] = [];
      if (!cfg.clientId) missingConfig.push('GHL_CLIENT_ID');
      if (!cfg.clientSecret) missingConfig.push('GHL_CLIENT_SECRET');
      if (!cfg.redirectUri) missingConfig.push('GHL_REDIRECT_URI');
      if (missingConfig.length > 0 || !isGhlOAuthConfigured(cfg)) {
        logCallback('warn', 'config_missing', 503, { reason: missingConfig.join(',') || 'invalid_redirect_uri' });
        res
          .status(503)
          .type('html')
          .send(
            htmlPage(
              'GoHighLevel connection failed',
              missingConfig.length > 0
                ? `GoHighLevel OAuth is not configured on the server. Set ${missingConfig.join(', ')} and restart.`
                : 'GHL_REDIRECT_URI must be a valid HTTPS URL in production and match the Marketplace Redirect URL exactly.'
            )
          );
        return;
      }
      const queryLocationId =
        typeof req.query.location_id === 'string' && req.query.location_id.trim()
          ? req.query.location_id.trim()
          : typeof req.query.locationId === 'string' && req.query.locationId.trim()
            ? req.query.locationId.trim()
            : undefined;
      const requestedLocationId = verifiedPayload.locationId || queryLocationId;
      const result = await exchangeCodeForLocation({
        code,
        redirectUri: cfg.redirectUri,
        tenantId: verifiedPayload.tenantId,
        requestedLocationId,
      });

      if (result.status === 'location_selection_required') {
        logCallback('info', 'location_selection_required', 200);
        const redirectTo = `/?settingsTab=integrations&ghlCompany=${encodeURIComponent(result.companyId)}&ghlStatus=select_location`;
        res
          .status(200)
          .type('html')
          .send(
            htmlPage(
              'Select a GoHighLevel sub-account',
              `GoHighLevel returned an agency token with ${result.availableLocations.length} installed sub-accounts. Returning to Marka CRM Settings to choose which location to connect…`,
              redirectTo
            )
          );
        return;
      }

      // Bind the location to the verified tenant. Both entry paths carry a
      // verified tenant here: a signed state (connect flow) or an active
      // settings:manage session (direct Marketplace install). A location that
      // is already linked to another tenant is rejected by both
      // exchangeCodeForLocation and linkLocationToTenant.
      const link = linkLocationToTenant({
        locationId: result.location.locationId,
        tenantId: verifiedPayload.tenantId,
        linkedBy: verifiedPayload.userId,
      });
      if (!link.ok) {
        logCallback('warn', 'location_conflict', 409, { reason: link.code });
        res.status(409).type('html').send(htmlPage('GoHighLevel location already linked', link.error));
        return;
      }
      auditLogger(
        verifiedPayload.tenantId,
        verifiedPayload.userId,
        `Connected GoHighLevel location ${result.location.locationId}`,
        'ghl_location',
        result.location.locationId
      );
      logCallback('info', 'connected', 200);
      const redirectTo =
        verifiedPayload.returnTo === 'settings'
          ? `/?settingsTab=integrations&ghlLocation=${encodeURIComponent(result.location.locationId)}&ghlStatus=connected`
          : `/ghl?location_id=${encodeURIComponent(result.location.locationId)}`;
      res
        .status(200)
        .type('html')
        .send(
          htmlPage(
            'GoHighLevel connected',
            verifiedPayload.returnTo === 'settings'
              ? 'The location is now linked to Marka CRM. Returning to Settings…'
              : 'The location is now linked to Marka CRM. Opening the Group Inbox…',
            redirectTo
          )
        );
    } catch (err) {
      if (err instanceof GhlApiError && err.status === 409) {
        logCallback('warn', 'location_conflict', 409, { ghlStatus: 409 });
        res.status(409).type('html').send(htmlPage('GoHighLevel location already linked', err.message));
        return;
      }
      const message = err instanceof Error ? err.message : 'Token exchange failed.';
      logCallback('warn', 'token_exchange_failed', 502, {
        ghlStatus: err instanceof GhlApiError ? err.status : undefined,
        ghlErrorCode: err instanceof GhlApiError ? err.errorCode : undefined,
        ghlErrorDescription: err instanceof GhlApiError ? err.errorDescription : undefined,
      });
      res.status(502).type('html').send(htmlPage('GoHighLevel connection failed', message));
    }
  });

  // ==================== LOCATION LINKING ====================

  app.post(
    '/api/v1/ghl/locations/:locationId/link',
    requireAuth,
    requirePermission('settings:manage'),
    (req: Request, res: Response) => {
      const auth = req.auth!;
      const body = (req.body || {}) as { tenantId?: string };
      if (body.tenantId && body.tenantId !== auth.tenantId) {
        return res.status(403).json({ error: 'Cannot link a location to a different workspace.' });
      }
      const result = linkLocationToTenant({
        locationId: req.params.locationId,
        tenantId: auth.tenantId,
        linkedBy: auth.name,
      });
      if (!result.ok) {
        const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'CONFLICT' ? 409 : 410;
        return res.status(status).json({
          error:
            result.code === 'NOT_FOUND'
              ? `${result.error} Complete GoHighLevel OAuth on this server first (Settings → Connect GoHighLevel).`
              : result.error,
        });
      }
      auditLogger(
        auth.tenantId,
        auth.name,
        `Linked GoHighLevel location ${result.location.locationId}`,
        'ghl_location',
        result.location.locationId
      );
      res.json({ location: toPublicLocation(result.location) });
    }
  );

  app.post(
    '/api/v1/ghl/company/:companyId/locations/:locationId/connect',
    requireAuth,
    requirePermission('settings:manage'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      try {
        const result = await exchangeCompanyTokenForLocation({
          companyId: req.params.companyId,
          locationId: req.params.locationId,
          tenantId: auth.tenantId,
          linkedBy: auth.name,
        });
        if (!result.ok) {
          return res.status(result.status).json({ error: result.error });
        }
        auditLogger(
          auth.tenantId,
          auth.name,
          `Connected GoHighLevel location ${result.location.locationId} from agency ${req.params.companyId}`,
          'ghl_location',
          result.location.locationId
        );
        res.json({ location: toPublicLocation(result.location) });
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to connect GoHighLevel location.' });
      }
    }
  );

  app.post(
    '/api/v1/ghl/locations/:locationId/unlink',
    requireAuth,
    requirePermission('settings:manage'),
    (req: Request, res: Response) => {
      const auth = req.auth!;
      const ok = unlinkLocationFromTenant(req.params.locationId, auth.tenantId);
      if (!ok) return res.status(404).json({ error: 'Location is not linked to your workspace.' });
      auditLogger(
        auth.tenantId,
        auth.name,
        `Unlinked GoHighLevel location ${req.params.locationId}`,
        'ghl_location',
        req.params.locationId
      );
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/v1/ghl/locations/:locationId/refresh',
    requireAuth,
    requirePermission('settings:manage'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const scoped = requireLocationForTenant(auth.tenantId, req.params.locationId);
      if (!scoped.ok) return res.status(404).json({ error: scoped.error });
      try {
        const refreshed = await refreshLocationTokens(req.params.locationId);
        if (!refreshed.ok) return res.status(502).json({ error: refreshed.error });
        const loc = getLocation(req.params.locationId);
        res.json({ ok: true, location: loc ? toPublicLocation(loc) : null });
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to refresh GoHighLevel token.' });
      }
    }
  );

  app.get(
    '/api/v1/ghl/contacts/search',
    requireAuth,
    requirePermission('settings:manage'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      const query = typeof req.query.q === 'string' ? req.query.q : '';
      const scoped = requireLocationForTenant(auth.tenantId, locationId);
      if (!scoped.ok) return res.status(400).json({ error: scoped.error });
      try {
        const token = await ensureFreshAccessToken(scoped.location.locationId);
        if (!token.ok) return res.status(502).json({ error: token.error });
        const contacts = await createGhlClient().searchContacts(scoped.location.locationId, query, token.accessToken);
        res.json({ contacts });
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'GoHighLevel contact search failed.' });
      }
    }
  );

  // ==================== WHATSAPP GROUP INBOX ====================

  interface DerivedParticipant {
    jid: string;
    name: string;
    phone?: string;
    isLid: boolean;
    messageCount: number;
    lastMessageAt?: string;
  }

  function deriveParticipants(store: AppStoreData, tenantId: string, conv: Conversation): DerivedParticipant[] {
    const byJid = new Map<string, DerivedParticipant>();
    for (const m of store.messages) {
      if (m.tenantId !== tenantId || m.conversationId !== conv.id) continue;
      if (m.senderType !== 'contact') continue;
      const jid = (m.senderJid || '').trim() || `name:${m.senderName}`;
      let p = byJid.get(jid);
      if (!p) {
        p = {
          jid,
          name: m.senderName || 'Unknown',
          phone: extractRealPhoneFromJid(m.senderJid),
          isLid: isLidJid(m.senderJid),
          messageCount: 0,
          lastMessageAt: m.createdAt,
        };
        byJid.set(jid, p);
      }
      p.messageCount += 1;
      if (!p.lastMessageAt || m.createdAt > p.lastMessageAt) p.lastMessageAt = m.createdAt;
    }
    return Array.from(byJid.values()).sort((a, b) => b.messageCount - a.messageCount);
  }

  function toGroupSummary(conv: Conversation) {
    return {
      id: conv.id,
      subject: conv.subject,
      avatarUrl: null as string | null,
      lastMessagePreview: conv.lastMessagePreview,
      lastMessageAt: conv.lastMessageAt,
      unreadCount: conv.unreadCount,
      participantCount: conv.participantCount || 0,
      status: conv.status,
      aiEnabled: conv.aiEnabled,
      aiPausedByHuman: conv.aiPausedByHuman,
      externalChatId: conv.externalChatId,
    };
  }

  app.get('/api/v1/ghl/groups', requireAuth, requirePermission('conversations:group_read'), (req: Request, res: Response) => {
    const auth = req.auth!;
    const store = storeGetter();
    const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
    const activeLocation = findLinkedLocationForTenant(auth.tenantId, locationId);
    if (locationId && !activeLocation) {
      return res.status(403).json({
        error: 'This GoHighLevel location is not linked to your workspace. Link it before opening its Group Inbox.',
      });
    }
    const groups = store.conversations
      .filter((c) => c.tenantId === auth.tenantId && isWhatsAppGroupConversation(c))
      .sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt))
      .map(toGroupSummary);
    res.json({
      groups,
      whatsapp: whatsappConnectionState(store, auth.tenantId),
      locationId: activeLocation?.locationId || null,
      locationLinked: Boolean(activeLocation),
    });
  });

  app.get(
    '/api/v1/ghl/groups/:conversationId',
    requireAuth,
    requirePermission('conversations:group_read'),
    (req: Request, res: Response) => {
      const auth = req.auth!;
      const store = storeGetter();
      const conv = store.conversations.find((c) => c.tenantId === auth.tenantId && c.id === req.params.conversationId);
      if (!conv || !isWhatsAppGroupConversation(conv)) {
        return res.status(404).json({ error: 'WhatsApp group not found.' });
      }
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      const activeLocation = findLinkedLocationForTenant(auth.tenantId, locationId);
      if (locationId && !activeLocation) {
        return res.status(403).json({
          error: 'This GoHighLevel location is not linked to your workspace. Link it before opening its Group Inbox.',
        });
      }
      const mappings = activeLocation
        ? listParticipantMappings(auth.tenantId, conv.id).filter((m) => m.locationId === activeLocation.locationId)
        : listParticipantMappings(auth.tenantId, conv.id);
      const mappingByJid = new Map(mappings.map((m) => [m.participantJid, m]));
      const participants = deriveParticipants(store, auth.tenantId, conv).map((p) => ({
        ...p,
        mapping: mappingByJid.get(p.jid)
          ? {
              id: mappingByJid.get(p.jid)!.id,
              locationId: mappingByJid.get(p.jid)!.locationId,
              ghlContactId: mappingByJid.get(p.jid)!.ghlContactId,
              ghlContactName: mappingByJid.get(p.jid)!.ghlContactName,
            }
          : null,
      }));
      res.json({
        conversation: toGroupSummary(conv),
        participants,
        mappings,
        ai: {
          enabled: conv.aiEnabled,
          pausedByHuman: conv.aiPausedByHuman,
          status: conv.aiStatus || null,
        },
        locationId: activeLocation?.locationId || null,
        nativeSync: describeNativeGhlSupport(conv),
      });
    }
  );

  // ==================== PARTICIPANT → GHL CONTACT MAPPING ====================

  app.post(
    '/api/v1/ghl/participants/map',
    requireAuth,
    requirePermission('settings:manage'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const store = storeGetter();
      const body = (req.body || {}) as {
        locationId?: string;
        conversationId?: string;
        participantJid?: string;
        ghlContactId?: string;
        createContact?: boolean;
        firstName?: string;
        lastName?: string;
        phone?: string;
        email?: string;
      };
      const conversationId = String(body.conversationId || '').trim();
      const participantJid = String(body.participantJid || '').trim();
      if (!conversationId || !participantJid) {
        return res.status(400).json({ error: 'conversationId and participantJid are required.' });
      }
      if (isGroupJid(participantJid)) {
        return res.status(400).json({ error: 'A WhatsApp group JID cannot be mapped to a GoHighLevel contact.' });
      }
      const scoped = requireLocationForTenant(auth.tenantId, body.locationId);
      if (!scoped.ok) return res.status(400).json({ error: scoped.error });

      const conv = store.conversations.find((c) => c.tenantId === auth.tenantId && c.id === conversationId);
      if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

      const participantMessages = store.messages.filter(
        (m) =>
          m.tenantId === auth.tenantId &&
          m.conversationId === conv.id &&
          ((m.senderJid || '').trim() || `name:${m.senderName}`) === participantJid
      );
      if (participantMessages.length === 0) {
        return res.status(400).json({ error: 'Participant was not found in this conversation.' });
      }
      const participantName = participantMessages[participantMessages.length - 1]?.senderName;

      const token = await ensureFreshAccessToken(scoped.location.locationId);
      if (!token.ok) return res.status(502).json({ error: token.error });
      const client = createGhlClient();
      let contact: { id: string; name?: string; firstName?: string; lastName?: string } | null = null;
      try {
        if (body.ghlContactId) {
          contact = await client.getContact(String(body.ghlContactId), token.accessToken);
          if (!contact) return res.status(404).json({ error: 'GoHighLevel contact not found in this location.' });
        } else if (body.createContact) {
          const phone = (body.phone || extractRealPhoneFromJid(participantJid) || '').trim();
          if (!phone) {
            return res.status(400).json({
              error:
                'A real phone number is required to create a GoHighLevel contact (WhatsApp LID identifiers are not phone numbers).',
            });
          }
          contact = await client.createContact(
            {
              locationId: scoped.location.locationId,
              firstName: body.firstName,
              lastName: body.lastName,
              phone,
              email: body.email,
            },
            token.accessToken
          );
        } else {
          return res.status(400).json({ error: 'Provide ghlContactId to link an existing contact, or set createContact: true.' });
        }
      } catch (err) {
        return res.status(502).json({ error: err instanceof Error ? err.message : 'GoHighLevel contact operation failed.' });
      }

      const contactName =
        contact.name || [contact.firstName, contact.lastName].filter(Boolean).join(' ') || undefined;
      const mapping = upsertParticipantMapping({
        tenantId: auth.tenantId,
        locationId: scoped.location.locationId,
        conversationId: conv.id,
        participantJid,
        participantPhone: extractRealPhoneFromJid(participantJid),
        participantName,
        ghlContactId: contact.id,
        ghlContactName: contactName,
        createdBy: auth.name,
      });
      auditLogger(
        auth.tenantId,
        auth.name,
        `Mapped WhatsApp participant to GoHighLevel contact ${contact.id}`,
        'ghl_participant_mapping',
        mapping.id
      );
      res.status(201).json({ mapping });
    }
  );

  app.delete(
    '/api/v1/ghl/participants/map/:id',
    requireAuth,
    requirePermission('settings:manage'),
    (req: Request, res: Response) => {
      const auth = req.auth!;
      const ok = deleteParticipantMapping(auth.tenantId, req.params.id);
      if (!ok) return res.status(404).json({ error: 'Mapping not found.' });
      auditLogger(auth.tenantId, auth.name, 'Removed GoHighLevel participant mapping', 'ghl_participant_mapping', req.params.id);
      res.json({ deleted: true });
    }
  );

  // ==================== NATIVE CONVERSATION SYNC (1:1 ONLY) ====================

  app.post(
    '/api/v1/ghl/sync/message',
    requireAuth,
    requirePermission('settings:manage'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const body = (req.body || {}) as { locationId?: string; messageId?: string };
      const scoped = requireLocationForTenant(auth.tenantId, body.locationId);
      if (!scoped.ok) return res.status(400).json({ error: scoped.error });
      if (!body.messageId) return res.status(400).json({ error: 'messageId is required.' });
      try {
        const result = await syncMessageToGhlNative({
          store: storeGetter(),
          tenantId: auth.tenantId,
          locationId: scoped.location.locationId,
          messageId: body.messageId,
        });
        if (result.status === 'synced' || result.status === 'duplicate') {
          if (result.status === 'synced') {
            auditLogger(
              auth.tenantId,
              auth.name,
              `Synced message ${body.messageId} to GoHighLevel Conversations`,
              'ghl_message_sync',
              body.messageId
            );
          }
          return res.json(result);
        }
        if (result.status === 'unsupported') return res.status(409).json(result);
        const notFound = result.error === 'Message not found.' || result.error === 'Conversation not found.';
        return res.status(notFound ? 404 : 502).json(result);
      } catch (err) {
        return res.status(502).json({ error: err instanceof Error ? err.message : 'GoHighLevel message sync failed.' });
      }
    }
  );

  // ==================== WEBHOOKS ====================

  function verifyWebhookRequest(
    req: Request
  ): { ok: true; payload: Record<string, unknown> } | { ok: false; status: number; error: string } {
    const raw = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}), 'utf-8');
    const signatureHeader = req.headers['x-ghl-signature'] ?? req.headers['x-wh-signature'];
    const signature = typeof signatureHeader === 'string' ? signatureHeader : undefined;
    const verification = verifyGhlWebhookSignature(raw, signature);
    const allowUnverified =
      process.env.NODE_ENV !== 'production' && process.env.GHL_ALLOW_UNVERIFIED_WEBHOOKS === 'true';
    if (!verification.ok) {
      const keyNotReady =
        verification.reason === 'webhook_public_key_not_configured' ||
        verification.reason === 'webhook_public_key_invalid';
      if (!(allowUnverified && keyNotReady)) {
        return { ok: false, status: keyNotReady ? 503 : 401, error: verification.reason || 'invalid_signature' };
      }
    }
    try {
      const payload = JSON.parse(raw.toString('utf-8')) as Record<string, unknown>;
      return { ok: true, payload };
    } catch {
      return { ok: false, status: 400, error: 'invalid_json' };
    }
  }

  app.post(
    '/api/v1/ghl/webhooks/app',
    express.raw({ type: '*/*', limit: '1mb' }),
    (req: Request, res: Response) => {
      const verified = verifyWebhookRequest(req);
      if (!verified.ok) return res.status(verified.status).json({ error: verified.error });
      const payload = verified.payload;
      const dedupeKey = [
        'app',
        String(payload.type || payload.event || ''),
        String(payload.companyId || payload.company_id || ''),
        String(payload.locationId || payload.location_id || ''),
        String(payload.timestamp || payload.eventAt || ''),
      ].join(':');
      if (isWebhookProcessed(dedupeKey)) {
        return res.json({ handled: true, duplicate: true });
      }
      const result = handleGhlAppLifecycleWebhook(payload);
      if (result.handled) {
        // Lifecycle handling is idempotent; a short dedupe window absorbs
        // immediate retries without blocking a later re-install.
        markWebhookProcessed(dedupeKey, 5 * 60 * 1000);
      }
      if (result.unlinkedTenantId) {
        auditLogger(
          result.unlinkedTenantId,
          'GoHighLevel',
          `GoHighLevel app ${result.type} received for ${result.locationId || result.companyId}`,
          'ghl_location',
          result.locationId || result.companyId || 'unknown'
        );
      }
      res.json(result);
    }
  );

  app.post(
    '/api/v1/ghl/webhooks/conversation-provider',
    express.raw({ type: '*/*', limit: '1mb' }),
    (req: Request, res: Response) => {
      const verified = verifyWebhookRequest(req);
      if (!verified.ok) return res.status(verified.status).json({ error: verified.error });
      const parsed = parseProviderOutboundPayload(verified.payload);
      if (!parsed.ok) return res.status(400).json({ error: parsed.error });
      const payload = parsed.value;

      const location = getLocation(payload.locationId);
      if (!location || !location.tenantId || location.status === 'unlinked') {
        return res.status(422).json({ error: 'GoHighLevel location is not linked to a Marka CRM workspace.' });
      }
      if (payload.type && payload.type.toLowerCase() === 'email') {
        return res.status(422).json({
          error: 'Email Conversation Provider deliveries are not supported. Use the provider for SMS/1:1 WhatsApp text only.',
        });
      }
      if (payload.attachments && payload.attachments.length > 0) {
        return res.status(422).json({
          error: 'GoHighLevel attachments are not supported for WhatsApp delivery yet; send the text without attachments.',
        });
      }
      if (!payload.contactId) {
        return res.status(422).json({ error: 'contactId is required for GoHighLevel outbound messages.' });
      }
      const resolved = resolveMappedConversationForGhlContact({
        store: storeGetter(),
        tenantId: location.tenantId,
        locationId: payload.locationId,
        ghlContactId: payload.contactId,
      });
      if (!resolved.ok) {
        return res.status(422).json({ error: resolved.error });
      }
      const dedupeKey = `out:${payload.locationId}:${payload.messageId || payload.message.slice(0, 64)}`;
      if (isWebhookProcessed(dedupeKey)) {
        return res.json({ ok: true, duplicate: true });
      }
      try {
        const enqueued = deps.outgoingDispatcher.enqueueOutgoingMessage({
          tenantId: location.tenantId,
          conversationId: resolved.conversation.id,
          content: payload.message,
          origin: 'human',
          senderType: 'agent',
          senderName: 'GoHighLevel',
          idempotencyKey: `ghl:${payload.locationId}:${payload.messageId || dedupeKey}`,
        });
        // Mark only after durable enqueue so a retry after a validation or
        // mapping error is not silently swallowed as a duplicate.
        markWebhookProcessed(dedupeKey);
        res.status(202).json({
          ok: true,
          queued: true,
          messageId: enqueued.message.id,
          deduplicated: enqueued.deduplicated,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to queue the message.' });
      }
    }
  );

  // ==================== WORKFLOWS, TRIGGERS, ACTIONS & AI BRIDGE ====================

  function verifyWorkflowActionCaller(
    req: Request,
    parsedPayload: Record<string, unknown>
  ): { ok: true; authMode: 'ghl_signature' | 'action_token' } | { ok: false; status: number; error: string } {
    const raw = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}), 'utf-8');
    const data = (parsedPayload.data && typeof parsedPayload.data === 'object'
      ? parsedPayload.data
      : parsedPayload) as Record<string, unknown>;
    const extras = (parsedPayload.extras && typeof parsedPayload.extras === 'object'
      ? parsedPayload.extras
      : {}) as Record<string, unknown>;
    const locationId = String(extras.locationId || data.locationId || parsedPayload.locationId || '').trim();

    // Option 1: Per-location action token (for GHL standard Webhook action / GPT workflow bridge)
    const tokenHeader = req.headers['x-marka-action-token'] ?? req.headers['x-autorebh-action-token'];
    const authHeader = req.headers.authorization;
    const providedToken =
      typeof tokenHeader === 'string' && tokenHeader.trim()
        ? tokenHeader.trim()
        : typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
          ? authHeader.slice(7).trim()
          : undefined;
    if (providedToken) {
      if (!locationId || !verifyActionToken(locationId, providedToken)) {
        return { ok: false, status: 401, error: 'Invalid or missing Marka CRM location action token.' };
      }
      return { ok: true, authMode: 'action_token' };
    }

    // Option 2: Native GoHighLevel Marketplace signed webhook (X-GHL-Signature / X-WH-Signature)
    const sigHeader = req.headers['x-ghl-signature'] ?? req.headers['x-wh-signature'];
    const sig = typeof sigHeader === 'string' ? sigHeader : undefined;
    const verification = verifyGhlWebhookSignature(raw, sig);
    const allowUnverified =
      process.env.NODE_ENV !== 'production' && process.env.GHL_ALLOW_UNVERIFIED_WEBHOOKS === 'true';
    if (verification.ok) {
      return { ok: true, authMode: 'ghl_signature' };
    }
    const keyNotReady =
      verification.reason === 'webhook_public_key_not_configured' ||
      verification.reason === 'webhook_public_key_invalid';
    if (allowUnverified && keyNotReady) {
      return { ok: true, authMode: 'ghl_signature' };
    }
    return {
      ok: false,
      status: keyNotReady ? 401 : 401,
      error: 'Provide a valid X-Marka-Action-Token or GoHighLevel webhook signature.',
    };
  }

  app.get('/api/v1/ghl/workflows/catalog', requireAuth, (req: Request, res: Response) => {
    const auth = req.auth!;
    if (!hasPermission(auth, 'settings:manage') && !hasPermission(auth, 'conversations:group_read')) {
      return res.status(403).json({ error: 'Insufficient permissions.' });
    }
    const store = storeGetter();
    const agents = store.aiAgents
      .filter((a) => a.tenantId === auth.tenantId)
      .map((a) => ({ id: a.id, name: a.name, status: a.status, groupPolicy: a.groupPolicy }));
    res.json({
      triggers: GHL_WORKFLOW_TRIGGERS,
      actions: GHL_WORKFLOW_ACTIONS,
      capabilities: GHL_AI_CAPABILITY_MATRIX,
      endpoints: {
        triggerSubscribe: '/api/v1/ghl/workflows/triggers/subscribe',
        actionExecute: '/api/v1/ghl/workflows/actions/execute',
        aiReply: '/api/v1/ghl/ai/reply',
        ssoDecrypt: '/api/v1/ghl/sso/decrypt',
        embeddedGroupInbox: '/ghl?location_id={{location.id}}',
      },
      aiAgents: agents,
    });
  });

  app.get(
    '/api/v1/ghl/workflows/subscriptions',
    requireAuth,
    requirePermission('settings:manage'),
    (req: Request, res: Response) => {
      const auth = req.auth!;
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      if (locationId && !findLinkedLocationForTenant(auth.tenantId, locationId)) {
        return res.status(404).json({ error: 'GoHighLevel location is not linked to your workspace.' });
      }
      const subs = listTriggerSubscriptions(auth.tenantId, locationId).map((s) => ({
        id: s.id,
        triggerKey: s.triggerKey,
        locationId: s.locationId,
        workflowId: s.workflowId,
        filters: s.filters,
        version: s.version,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      }));
      res.json({ subscriptions: subs });
    }
  );

  app.get(
    '/api/v1/ghl/workflows/webhook-config',
    requireAuth,
    requirePermission('settings:manage'),
    (req: Request, res: Response) => {
      const auth = req.auth!;
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      const scoped = requireLocationForTenant(auth.tenantId, locationId);
      if (!scoped.ok) return res.status(400).json({ error: scoped.error });
      const cfg = getWorkflowConfig(scoped.location.locationId);
      res.json({ config: toPublicWorkflowConfig(cfg, scoped.location.locationId) });
    }
  );

  app.put(
    '/api/v1/ghl/workflows/webhook-config',
    requireAuth,
    requirePermission('settings:manage'),
    (req: Request, res: Response) => {
      const auth = req.auth!;
      const body = (req.body || {}) as {
        locationId?: string;
        outboundWebhookUrl?: string;
        outboundEnabled?: boolean;
        enabledEvents?: string[];
        rotateSigningSecret?: boolean;
      };
      const scoped = requireLocationForTenant(auth.tenantId, body.locationId);
      if (!scoped.ok) return res.status(400).json({ error: scoped.error });
      const locId = scoped.location.locationId;

      let validatedUrl: string | undefined;
      if (typeof body.outboundWebhookUrl === 'string' && body.outboundWebhookUrl.trim()) {
        const checked = validateOutboundWebhookUrl(body.outboundWebhookUrl);
        if (!checked.ok) return res.status(400).json({ error: checked.error });
        validatedUrl = checked.url;
      } else if (body.outboundWebhookUrl === '') {
        validatedUrl = '';
      }

      const validEventKeys = new Set<string>(GHL_WORKFLOW_TRIGGERS.map((t) => t.key));
      const enabledEvents = Array.isArray(body.enabledEvents)
        ? body.enabledEvents.map((e) => String(e || '').trim()).filter((e) => validEventKeys.has(e))
        : undefined;

      const existing = getWorkflowConfig(locId);
      const shouldGenerateSecret =
        Boolean(body.rotateSigningSecret) ||
        (!existing?.outboundSigningSecretEnc && Boolean(validatedUrl || body.outboundEnabled));
      const newSigningSecret = shouldGenerateSecret ? generateSecretToken('arwhs') : undefined;

      const updated = upsertWorkflowConfig({
        locationId: locId,
        tenantId: auth.tenantId,
        outboundWebhookUrl: validatedUrl,
        outboundSigningSecret: newSigningSecret,
        enabledEvents,
        outboundEnabled: body.outboundEnabled,
      });
      auditLogger(
        auth.tenantId,
        auth.name,
        `Updated GoHighLevel workflow webhook config for ${locId}`,
        'ghl_location',
        locId
      );
      res.json({
        config: toPublicWorkflowConfig(updated, locId),
        ...(newSigningSecret ? { outboundSigningSecret: newSigningSecret } : {}),
      });
    }
  );

  app.post(
    '/api/v1/ghl/workflows/action-token/rotate',
    requireAuth,
    requirePermission('settings:manage'),
    (req: Request, res: Response) => {
      const auth = req.auth!;
      const body = (req.body || {}) as { locationId?: string };
      const scoped = requireLocationForTenant(auth.tenantId, body.locationId);
      if (!scoped.ok) return res.status(400).json({ error: scoped.error });
      const locId = scoped.location.locationId;
      const rawToken = generateSecretToken('aract');
      const updated = upsertWorkflowConfig({
        locationId: locId,
        tenantId: auth.tenantId,
        actionTokenHash: hashActionToken(rawToken),
        actionTokenHint: `…${rawToken.slice(-4)}`,
      });
      auditLogger(
        auth.tenantId,
        auth.name,
        `Rotated GoHighLevel workflow action token for ${locId}`,
        'ghl_location',
        locId
      );
      res.json({
        actionToken: rawToken,
        config: toPublicWorkflowConfig(updated, locId),
      });
    }
  );

  app.get(
    '/api/v1/ghl/workflows/deliveries',
    requireAuth,
    requirePermission('settings:manage'),
    (req: Request, res: Response) => {
      const auth = req.auth!;
      const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
      const limit = Number(req.query.limit || 50);
      if (locationId && !findLinkedLocationForTenant(auth.tenantId, locationId)) {
        return res.status(404).json({ error: 'GoHighLevel location is not linked to your workspace.' });
      }
      res.json({ deliveries: listWorkflowDeliveries(auth.tenantId, locationId, Number.isFinite(limit) ? limit : 50) });
    }
  );

  app.post(
    '/api/v1/ghl/workflows/test-trigger',
    requireAuth,
    requirePermission('settings:manage'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const body = (req.body || {}) as { locationId?: string; eventKey?: string };
      const scoped = requireLocationForTenant(auth.tenantId, body.locationId);
      if (!scoped.ok) return res.status(400).json({ error: scoped.error });
      const validKeys = new Set<string>(GHL_WORKFLOW_TRIGGERS.map((t) => t.key));
      const eventKey = (
        body.eventKey && validKeys.has(body.eventKey) ? body.eventKey : 'autorebh_group_message_received'
      ) as (typeof GHL_WORKFLOW_TRIGGERS)[number]['key'];
      const sampleGroup = storeGetter().conversations.find(
        (c) => c.tenantId === auth.tenantId && isWhatsAppGroupConversation(c)
      );
      const outcome = await emitGhlGroupEvent({
        eventId: `test_${Date.now()}`,
        eventKey,
        tenantId: auth.tenantId,
        conversationId: sampleGroup?.id || 'test_conversation',
        groupId: sampleGroup?.externalChatId || '000000000000000000@g.us',
        groupName: sampleGroup?.subject || 'Sample WhatsApp Group',
        senderName: 'Test Sender',
        senderJid: '201000000000@s.whatsapp.net',
        messageId: `test_msg_${Date.now()}`,
        messageText: 'Marka CRM test group workflow event',
        messageType: 'text',
        aiStatus: eventKey === 'autorebh_group_ai_reply_completed' ? 'completed' : undefined,
        timestamp: new Date().toISOString(),
      });
      res.json({ ok: true, eventKey, ...outcome });
    }
  );

  // Native GHL Marketplace Custom Trigger subscription receiver (CREATED / UPDATED / DELETED)
  app.post(
    '/api/v1/ghl/workflows/triggers/subscribe',
    express.raw({ type: '*/*', limit: '1mb' }),
    (req: Request, res: Response) => {
      const verified = verifyWebhookRequest(req);
      if (!verified.ok) return res.status(verified.status).json({ error: verified.error });
      const outcome = handleTriggerSubscriptionWebhook(verified.payload);
      if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
      res.status(outcome.status).json(outcome);
    }
  );

  // Native GHL Marketplace Custom Action + GHL Webhook Action execution endpoint
  app.post(
    '/api/v1/ghl/workflows/actions/execute',
    express.raw({ type: '*/*', limit: '1mb' }),
    (req: Request, res: Response) => {
      const raw = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}), 'utf-8');
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw.toString('utf-8')) as Record<string, unknown>;
      } catch {
        return res.status(400).json({ error: 'Invalid JSON payload.' });
      }
      const authCheck = verifyWorkflowActionCaller(req, parsed);
      if (!authCheck.ok) return res.status(authCheck.status).json({ error: authCheck.error });

      const exec = executeGhlWorkflowAction(parsed, {
        store: storeGetter(),
        saveStore: deps.storeSaver,
        outgoingDispatcher: deps.outgoingDispatcher,
        auditLogger,
      });
      if (!exec.ok) return res.status(exec.status).json({ error: exec.error });
      res.status(exec.status).json(exec.result);
    }
  );

  // Dedicated GHL AI Reply Bridge (for GHL "GPT Powered by OpenAI" workflow step -> Marka CRM group reply)
  app.post(
    '/api/v1/ghl/ai/reply',
    express.raw({ type: '*/*', limit: '1mb' }),
    (req: Request, res: Response) => {
      const raw = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}), 'utf-8');
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw.toString('utf-8')) as Record<string, unknown>;
      } catch {
        return res.status(400).json({ error: 'Invalid JSON payload.' });
      }
      const authCheck = verifyWorkflowActionCaller(req, parsed);
      if (!authCheck.ok) return res.status(authCheck.status).json({ error: authCheck.error });

      const exec = executeGhlWorkflowAction(
        parsed,
        {
          store: storeGetter(),
          saveStore: deps.storeSaver,
          outgoingDispatcher: deps.outgoingDispatcher,
          auditLogger,
        },
        { forcedActionKey: 'autorebh_reply_to_group', targetType: 'ghl_ai_reply' }
      );
      if (!exec.ok) return res.status(exec.status).json({ error: exec.error });
      res.status(exec.status).json(exec.result);
    }
  );

  const ssoExchangeLimiter = createAuthRateLimiter({
    maxFreeAttempts: 20,
    baseCooldownMs: 5_000,
    windowResetMs: 10 * 60_000,
  });

  // GHL Marketplace Custom Page SSO decryption endpoint (requires server-side GHL_APP_SSO_KEY)
  app.post('/api/v1/ghl/sso/decrypt', requireAuth, (req: Request, res: Response) => {
    const encryptedData = typeof (req.body as { encryptedData?: unknown })?.encryptedData === 'string'
      ? (req.body as { encryptedData: string }).encryptedData
      : '';
    const decrypted = decryptGhlSsoPayload(encryptedData);
    if (!decrypted.ok) return res.status(decrypted.status).json({ error: decrypted.error });
    const locationId = decrypted.context.activeLocation;
    const linked = locationId ? findLinkedLocationForTenant(req.auth!.tenantId, locationId) : undefined;
    res.json({
      context: {
        activeLocation: locationId || null,
        companyId: decrypted.context.companyId || null,
        role: decrypted.context.role || null,
        locationLinked: Boolean(linked),
      },
    });
  });

  // Exchange a decrypted GHL Marketplace SSO payload for a real Marka CRM session
  // ONLY when the GHL user is explicitly bound to an active Marka CRM user in
  // the linked tenant. Enforces single-use replay protection, company matching,
  // and strict multi-tenant isolation.
  app.post('/api/v1/ghl/sso/exchange', (req: Request, res: Response) => {
    const rateKey = `ghl_sso:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
    const rateStatus = ssoExchangeLimiter.checkKeys([rateKey]);
    if (!rateStatus.allowed) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil(rateStatus.retryAfterMs / 1000))));
      return res.status(429).json({
        error: 'Too many GoHighLevel SSO attempts. Please try again later.',
        code: 'SSO_RATE_LIMITED',
      });
    }
    ssoExchangeLimiter.recordFailure([rateKey]);

    const encryptedData = typeof (req.body as { encryptedData?: unknown })?.encryptedData === 'string'
      ? (req.body as { encryptedData: string }).encryptedData.trim()
      : '';
    const decrypted = decryptGhlSsoPayload(encryptedData);
    if (!decrypted.ok) {
      return res.status(decrypted.status).json({ error: decrypted.error, code: 'SSO_INVALID_PAYLOAD' });
    }

    if (!consumeSsoReplayKey(encryptedData)) {
      return res.status(401).json({
        error: 'This GoHighLevel SSO token was already used. Please reload the page.',
        code: 'SSO_REPLAY_DETECTED',
      });
    }

    const locationId = decrypted.context.activeLocation;
    const ghlUserId = decrypted.context.userId;
    if (!locationId || !ghlUserId) {
      return res.status(400).json({
        error: 'GoHighLevel SSO context is missing required location or user identifiers.',
        code: 'SSO_MISSING_CONTEXT',
      });
    }

    const location = getLocation(locationId);
    if (!location || location.status === 'unlinked' || !location.tenantId) {
      return res.status(403).json({
        error: 'This GoHighLevel location is not linked to a Marka CRM workspace.',
        code: 'SSO_LOCATION_UNLINKED',
        locationLinked: false,
      });
    }

    if (location.companyId && decrypted.context.companyId && location.companyId !== decrypted.context.companyId) {
      return res.status(403).json({
        error: 'GoHighLevel company context does not match the linked location.',
        code: 'SSO_COMPANY_MISMATCH',
      });
    }

    const binding = findSsoUserBinding(locationId, ghlUserId, location.tenantId);
    if (!binding) {
      return res.status(401).json({
        error: 'Sign in once to link your GoHighLevel user to your Marka CRM workspace.',
        code: 'SSO_BINDING_REQUIRED',
        locationLinked: true,
        activeLocation: locationId,
      });
    }

    const store = storeGetter();
    const { authUsers } = authService.ensureCollections(store);
    const user = authUsers.find((u) => u.id === binding.autoRebhUserId);
    if (!user || user.status !== 'active') {
      return res.status(401).json({
        error: 'The linked Marka CRM user account is no longer active.',
        code: 'SSO_BINDING_INVALID',
      });
    }

    const allowedTenants = authService.resolveAllowedTenants(store, user);
    if (!allowedTenants.includes(location.tenantId)) {
      return res.status(403).json({
        error: 'The linked Marka CRM user is no longer authorized for this workspace.',
        code: 'SSO_BINDING_INVALID',
      });
    }

    try {
      const { token, auth } = authService.createSessionForUser(user, location.tenantId);
      deps.setSessionCookie?.(req, res, token);
      touchSsoUserBinding(binding.id);
      ssoExchangeLimiter.recordSuccess([rateKey]);
      auditLogger(location.tenantId, auth.name, 'ghl.sso.exchange', 'ghl_sso_binding', binding.id);
      res.json({
        authenticated: true,
        user: auth,
        token,
        locationId,
      });
    } catch {
      res.status(401).json({
        error: 'Unable to create a Marka CRM session for this GoHighLevel user.',
        code: 'SSO_EXCHANGE_FAILED',
      });
    }
  });

  // Explicitly bind the currently signed-in Marka CRM user to their verified
  // GoHighLevel Marketplace identity for the linked location.
  app.post('/api/v1/ghl/sso/bind', requireAuth, (req: Request, res: Response) => {
    const encryptedData = typeof (req.body as { encryptedData?: unknown })?.encryptedData === 'string'
      ? (req.body as { encryptedData: string }).encryptedData.trim()
      : '';
    const decrypted = decryptGhlSsoPayload(encryptedData);
    if (!decrypted.ok) {
      return res.status(decrypted.status).json({ error: decrypted.error, code: 'SSO_INVALID_PAYLOAD' });
    }
    if (!consumeSsoReplayKey(encryptedData)) {
      return res.status(401).json({
        error: 'This GoHighLevel SSO token was already used. Request fresh context and retry.',
        code: 'SSO_REPLAY_DETECTED',
      });
    }

    const locationId = decrypted.context.activeLocation;
    const ghlUserId = decrypted.context.userId;
    if (!locationId || !ghlUserId) {
      return res.status(400).json({
        error: 'GoHighLevel SSO context is missing required location or user identifiers.',
        code: 'SSO_MISSING_CONTEXT',
      });
    }

    const check = requireLocationForTenant(req.auth!.tenantId, locationId);
    if (!check.ok) {
      return res.status(403).json({ error: check.error, code: 'SSO_LOCATION_UNLINKED' });
    }
    if (check.location.companyId && decrypted.context.companyId && check.location.companyId !== decrypted.context.companyId) {
      return res.status(403).json({
        error: 'GoHighLevel company context does not match the linked location.',
        code: 'SSO_COMPANY_MISMATCH',
      });
    }

    const binding = upsertSsoUserBinding({
      tenantId: req.auth!.tenantId,
      locationId,
      ghlUserId,
      companyId: decrypted.context.companyId,
      autoRebhUserId: req.auth!.id,
    });
    auditLogger(req.auth!.tenantId, req.auth!.name, 'ghl.sso.bind', 'ghl_sso_binding', binding.id);
    res.json({
      ok: true,
      binding: {
        id: binding.id,
        locationId: binding.locationId,
        createdAt: binding.createdAt,
        updatedAt: binding.updatedAt,
      },
    });
  });

  app.get('/api/v1/ghl/sso/bindings', requireAuth, requirePermission('settings:manage'), (req: Request, res: Response) => {
    const locationId = typeof req.query.locationId === 'string' ? req.query.locationId : undefined;
    const bindings = listSsoUserBindingsForLocation(req.auth!.tenantId, locationId).map((b) => ({
      id: b.id,
      locationId: b.locationId,
      autoRebhUserId: b.autoRebhUserId,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      lastUsedAt: b.lastUsedAt || null,
    }));
    res.json({ bindings });
  });

  app.delete('/api/v1/ghl/sso/bindings/:id', requireAuth, requirePermission('settings:manage'), (req: Request, res: Response) => {
    const deleted = deleteSsoUserBinding(req.auth!.tenantId, req.params.id);
    if (!deleted) return res.status(404).json({ error: 'SSO user binding not found.' });
    auditLogger(req.auth!.tenantId, req.auth!.name, 'ghl.sso.unbind', 'ghl_sso_binding', req.params.id);
    res.json({ deleted: true });
  });
}






