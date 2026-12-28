import crypto from 'node:crypto';
import { extractGhlPublicKeyPems, getGhlConfig } from './ghlConfig.ts';
import {
  getLocation,
  getLocationsSnapshot,
  markLocationStatus,
  unlinkLocationFromTenant,
  upsertInstallation,
  type GhlLocationRecord,
} from './ghlStore.ts';

/**
 * GoHighLevel webhook verification.
 *
 * Per the official Marketplace docs, posts to a Conversation Provider Delivery
 * URL are signed with `X-GHL-Signature` (Ed25519). The public key is configured
 * via GHL_WEBHOOK_PUBLIC_KEY. Signatures are verified over the exact raw body.
 */

export function verifyGhlWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  publicKeyPem: string = getGhlConfig().webhookPublicKeyPem
): { ok: boolean; reason?: string } {
  const rawKeys = (publicKeyPem || '').trim();
  if (!rawKeys) return { ok: false, reason: 'webhook_public_key_not_configured' };
  const parsedKeys = extractGhlPublicKeyPems(rawKeys)
    .map((pem) => {
      try {
        const key = crypto.createPublicKey(pem);
        if (key.asymmetricKeyType !== 'ed25519' && key.asymmetricKeyType !== 'rsa') return null;
        return { pem, key };
      } catch {
        return null;
      }
    })
    .filter((entry): entry is { pem: string; key: crypto.KeyObject } => entry !== null);
  if (parsedKeys.length === 0) {
    return { ok: false, reason: 'webhook_public_key_invalid' };
  }
  if (!signatureHeader || signatureHeader.trim() === 'N/A') {
    return { ok: false, reason: 'missing_signature' };
  }
  try {
    const signature = Buffer.from(signatureHeader.trim(), 'base64');
    const data = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf-8');
    // Conversation Provider delivery URLs and platform webhooks use
    // X-GHL-Signature (Ed25519). Legacy X-WH-Signature (RSA-SHA256) is still
    // accepted when an RSA public key is configured.
    for (const { key } of parsedKeys) {
      const algorithm = key.asymmetricKeyType === 'ed25519' ? null : 'RSA-SHA256';
      try {
        if (crypto.verify(algorithm, data, key, signature)) {
          return { ok: true };
        }
      } catch {
        // Try the next pinned key (key rotation).
      }
    }
    return { ok: false, reason: 'invalid_signature' };
  } catch {
    return { ok: false, reason: 'signature_verification_error' };
  }
}

export interface GhlAppWebhookResult {
  handled: boolean;
  type: string;
  companyId?: string;
  locationId?: string;
  unlinkedTenantId?: string;
  reason?: string;
}

/**
 * Handles Marketplace app lifecycle events (INSTALLED / UNINSTALLED).
 * Field names are read defensively because GHL has used both camelCase and
 * snake_case across webhook versions.
 */
export function handleGhlAppLifecycleWebhook(payload: Record<string, unknown>): GhlAppWebhookResult {
  const rawType = String(payload.type || payload.event || payload.eventType || '').toUpperCase();
  const companyId = String(payload.companyId || payload.company_id || '').trim() || undefined;
  const companyName = String(payload.companyName || payload.company_name || '').trim() || undefined;
  const locationId = String(payload.locationId || payload.location_id || '').trim() || undefined;
  const eventAt = typeof payload.timestamp === 'string' ? payload.timestamp : undefined;

  // HighLevel AppInstall/AppUninstall payloads use `INSTALL` and `UNINSTALL`.
  // Older/alternate aliases are accepted for compatibility.
  if (rawType === 'INSTALL' || rawType === 'INSTALLED' || rawType === 'APP_INSTALLED') {
    if (!companyId && !locationId) {
      return { handled: false, type: rawType, reason: 'missing_company_id_or_location_id' };
    }
    upsertInstallation({
      companyId: companyId || `location:${locationId}`,
      companyName,
      status: 'active',
      eventAt,
    });
    return { handled: true, type: 'INSTALL', companyId, locationId };
  }

  if (rawType === 'UNINSTALL' || rawType === 'UNINSTALLED' || rawType === 'APP_UNINSTALLED') {
    if (!companyId && !locationId) {
      return { handled: false, type: rawType, reason: 'missing_company_id_or_location_id' };
    }
    upsertInstallation({
      companyId: companyId || `location:${locationId}`,
      companyName,
      status: 'uninstalled',
      eventAt,
    });
    let unlinkedTenantId: string | undefined;
    const affected: GhlLocationRecord[] = [];
    if (locationId) {
      const loc = getLocation(locationId);
      // Location-level UNINSTALL payloads contain only locationId. If a
      // companyId is also present, only act when it matches the stored record.
      if (loc && (!companyId || !loc.companyId || loc.companyId === companyId)) {
        affected.push(loc);
      }
    } else if (companyId) {
      for (const loc of Object.values(getLocationsSnapshot())) {
        if (loc.companyId === companyId) affected.push(loc);
      }
    }
    for (const loc of affected) {
      if (loc.tenantId) {
        unlinkedTenantId = loc.tenantId;
        unlinkLocationFromTenant(loc.locationId, loc.tenantId);
      }
      markLocationStatus(loc.locationId, 'unlinked', 'The GoHighLevel app was uninstalled.');
      // Tokens are no longer usable; drop the encrypted envelopes.
      delete loc.accessTokenEnc;
      delete loc.refreshTokenEnc;
    }
    return { handled: true, type: 'UNINSTALL', companyId, locationId, unlinkedTenantId };
  }

  return { handled: false, type: rawType || 'unknown', reason: 'unsupported_event' };
}

export interface GhlProviderOutboundPayload {
  locationId: string;
  contactId?: string;
  conversationId?: string;
  messageId?: string;
  /** Always non-empty: parseProviderOutboundPayload rejects payloads without a message body. */
  message: string;
  type?: string;
  attachments?: string[];
}

/**
 * Extracts the fields of a Conversation Provider outbound-message delivery
 * payload. Only fields documented for custom providers are read; group ids are
 * intentionally NOT accepted (GHL has no group conversation concept).
 */
export function parseProviderOutboundPayload(
  payload: Record<string, unknown>
): { ok: true; value: GhlProviderOutboundPayload } | { ok: false; error: string } {
  const locationId = String(payload.locationId || payload.location_id || '').trim();
  if (!locationId) return { ok: false, error: 'locationId is required.' };
  const message = String(payload.message ?? payload.body ?? '').trim();
  if (!message) {
    if (payload.html) {
      return { ok: false, error: 'Only text (SMS) provider messages are supported; Email html payloads are not supported.' };
    }
    return { ok: false, error: 'message body is required.' };
  }
  const attachments = Array.isArray(payload.attachments)
    ? payload.attachments.filter((a): a is string => typeof a === 'string')
    : undefined;
  return {
    ok: true,
    value: {
      locationId,
      contactId: String(payload.contactId || payload.contact_id || '').trim() || undefined,
      conversationId: String(payload.conversationId || payload.conversation_id || '').trim() || undefined,
      messageId: String(payload.messageId || payload.message_id || payload.id || '').trim() || undefined,
      message,
      type: typeof payload.type === 'string' ? payload.type : undefined,
      attachments,
    },
  };
}
