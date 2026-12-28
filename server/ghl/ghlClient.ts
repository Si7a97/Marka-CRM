import { getGhlConfig, type GhlConfig } from './ghlConfig.ts';

/**
 * Minimal GoHighLevel API client.
 *
 * Only endpoints verified in the official HighLevel documentation are used:
 *  - POST /oauth/token                          (authorization_code + refresh_token)
 *  - GET  /locations/{locationId}
 *  - GET  /contacts/?locationId=...&query=...
 *  - POST /contacts/
 *  - POST /conversations/messages/inbound       (contact-scoped; no group fields exist)
 *  - PUT  /conversations/messages/{id}/status
 *
 * Tokens and client secrets are never logged or returned in error messages.
 */

export interface GhlTokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  userType?: 'Location' | 'Company';
  user_type?: 'Location' | 'Company';
  locationId?: string;
  location_id?: string;
  companyId?: string;
  company_id?: string;
  userId?: string;
  user_id?: string;
  refreshTokenId?: string;
}

export interface GhlInstalledLocationSummary {
  locationId: string;
  name?: string;
  isInstalled?: boolean;
}

export interface GhlContactSummary {
  id: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  email?: string;
}

export class GhlApiError extends Error {
  status: number;
  errorCode?: string;
  errorDescription?: string;
  constructor(message: string, status: number, details?: { errorCode?: string; errorDescription?: string }) {
    super(message);
    this.name = 'GhlApiError';
    this.status = status;
    this.errorCode = details?.errorCode;
    this.errorDescription = details?.errorDescription;
  }
}

export interface GhlClientDeps {
  fetchImpl?: typeof fetch;
  config?: GhlConfig;
  timeoutMs?: number;
}

export function createGhlClient(deps: GhlClientDeps = {}) {
  const cfg = deps.config || getGhlConfig();
  const fetchImpl = deps.fetchImpl || fetch;
  const timeoutMs = deps.timeoutMs ?? 12_000;

  async function request<T>(
    path: string,
    options: { method?: string; body?: unknown; accessToken?: string; form?: Record<string, string> } = {}
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        Version: cfg.apiVersion,
      };
      if (options.accessToken) headers.Authorization = `Bearer ${options.accessToken}`;
      let body: string | undefined;
      if (options.form) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        body = new URLSearchParams(options.form).toString();
      } else if (options.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(options.body);
      }
      const res = await fetchImpl(`${cfg.apiBase}${path}`, {
        method: options.method || 'GET',
        headers,
        body,
        signal: controller.signal,
      });
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      if (!res.ok) {
        const data = (parsed || {}) as Record<string, unknown>;
        const rawCode = typeof data.error === 'string' ? data.error.trim() : undefined;
        const rawDesc = typeof data.error_description === 'string' ? data.error_description.trim() : undefined;
        const rawMsg =
          typeof data.message === 'string'
            ? data.message.trim()
            : typeof data.errorMessage === 'string'
              ? data.errorMessage.trim()
              : undefined;
        const sanitize = (text: string): string => {
          let out = text;
          const secrets = [cfg.clientSecret, options.form?.code, options.form?.refresh_token, options.accessToken];
          for (const secret of secrets) {
            if (secret && secret.length >= 6) {
              out = out.split(secret).join('[REDACTED]');
            }
          }
          return out.slice(0, 300);
        };
        const errorCode = rawCode ? sanitize(rawCode) : undefined;
        const errorDescription = rawDesc ? sanitize(rawDesc) : undefined;
        const primary = rawMsg ? sanitize(rawMsg) : errorCode;
        const message =
          primary && errorDescription && !primary.includes(errorDescription)
            ? `${primary} — ${errorDescription}`
            : primary || errorDescription || `GoHighLevel request failed (${res.status}).`;
        throw new GhlApiError(message.slice(0, 300), res.status, { errorCode, errorDescription });
      }
      return (parsed || {}) as T;
    } catch (err) {
      if (err instanceof GhlApiError) throw err;
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'GoHighLevel request timed out.'
          : 'GoHighLevel request failed.';
      throw new GhlApiError(msg, 0);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    config: cfg,

    exchangeAuthorizationCode(code: string, redirectUri: string): Promise<GhlTokenResponse> {
      return request<GhlTokenResponse>('/oauth/token', {
        method: 'POST',
        form: {
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          user_type: 'Location',
        },
      });
    },

    refreshAccessToken(refreshToken: string): Promise<GhlTokenResponse> {
      return request<GhlTokenResponse>('/oauth/token', {
        method: 'POST',
        form: {
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          user_type: 'Location',
        },
      });
    },

    /**
     * Exchanges an Agency/Company OAuth access token for a Location-scoped
     * access token using the official live endpoint:
     *   POST https://services.leadconnectorhq.com/oauth/locationToken
     */
    getLocationAccessToken(
      companyId: string,
      locationId: string,
      agencyAccessToken: string
    ): Promise<GhlTokenResponse> {
      return request<GhlTokenResponse>('/oauth/locationToken', {
        method: 'POST',
        accessToken: agencyAccessToken,
        form: {
          companyId,
          locationId,
        },
      });
    },

    /**
     * Lists sub-account locations where this Marketplace app is installed for
     * an agency/company using the official live endpoint:
     *   GET https://services.leadconnectorhq.com/oauth/installedLocations
     */
    async getInstalledLocations(
      companyId: string,
      appId: string,
      agencyAccessToken: string
    ): Promise<GhlInstalledLocationSummary[]> {
      const params = new URLSearchParams({
        companyId,
        appId,
        isInstalled: 'true',
      });
      const data = await request<{
        locations?: Array<{ _id?: string; id?: string; locationId?: string; name?: string; isInstalled?: boolean }>;
        items?: Array<{ _id?: string; id?: string; locationId?: string; name?: string; isInstalled?: boolean }>;
      }>(`/oauth/installedLocations?${params.toString()}`, {
        accessToken: agencyAccessToken,
      });
      const rows = Array.isArray(data.locations)
        ? data.locations
        : Array.isArray(data.items)
          ? data.items
          : [];
      const out: GhlInstalledLocationSummary[] = [];
      for (const row of rows) {
        const id = (row.locationId || row._id || row.id || '').trim();
        if (!id) continue;
        out.push({
          locationId: id,
          name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : undefined,
          isInstalled: typeof row.isInstalled === 'boolean' ? row.isInstalled : undefined,
        });
      }
      return out;
    },

    async getLocation(
      locationId: string,
      accessToken: string
    ): Promise<{ id: string; name?: string; companyId?: string } | null> {
      const data = await request<{ location?: { id: string; name?: string; companyId?: string } }>(
        `/locations/${encodeURIComponent(locationId)}`,
        { accessToken }
      );
      return data.location || null;
    },

    async searchContacts(locationId: string, query: string, accessToken: string): Promise<GhlContactSummary[]> {
      const params = new URLSearchParams({ locationId, query: query || '', limit: '10' });
      const data = await request<{ contacts?: GhlContactSummary[] }>(`/contacts/?${params.toString()}`, {
        accessToken,
      });
      return data.contacts || [];
    },

    async getContact(contactId: string, accessToken: string): Promise<GhlContactSummary | null> {
      const data = await request<{ contact?: GhlContactSummary }>(
        `/contacts/${encodeURIComponent(contactId)}`,
        { accessToken }
      );
      return data.contact || null;
    },

    async createContact(
      input: {
        locationId: string;
        firstName?: string;
        lastName?: string;
        phone?: string;
        email?: string;
        source?: string;
      },
      accessToken: string
    ): Promise<GhlContactSummary> {
      const data = await request<{ contact?: GhlContactSummary }>('/contacts/', {
        method: 'POST',
        accessToken,
        body: {
          locationId: input.locationId,
          firstName: input.firstName || undefined,
          lastName: input.lastName || undefined,
          phone: input.phone || undefined,
          email: input.email || undefined,
          source: input.source || 'AutoRebh WhatsApp',
        },
      });
      if (!data.contact?.id) throw new GhlApiError('GoHighLevel did not return the created contact.', 502);
      return data.contact;
    },

    addInboundMessage(
      input: {
        type: 'Custom';
        conversationProviderId: string;
        contactId: string;
        message: string;
        direction: 'inbound' | 'outbound';
        date?: string;
        altId?: string;
        attachments?: string[];
      },
      accessToken: string
    ): Promise<{ success?: boolean; conversationId?: string; messageId?: string; message?: string }> {
      return request('/conversations/messages/inbound', {
        method: 'POST',
        accessToken,
        body: {
          type: input.type,
          conversationProviderId: input.conversationProviderId,
          contactId: input.contactId,
          message: input.message,
          direction: input.direction,
          date: input.date,
          altId: input.altId,
          attachments: input.attachments && input.attachments.length > 0 ? input.attachments : undefined,
        },
      });
    },

    updateMessageStatus(
      messageId: string,
      status: 'pending' | 'delivered' | 'failed' | 'read',
      accessToken: string
    ): Promise<unknown> {
      return request(`/conversations/messages/${encodeURIComponent(messageId)}/status`, {
        method: 'PUT',
        accessToken,
        body: { status },
      });
    },
  };
}

export type GhlClient = ReturnType<typeof createGhlClient>;
