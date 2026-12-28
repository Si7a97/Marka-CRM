/**
 * Contact identity utilities for WhatsApp -> CRM accuracy.
 * Enforces:
 * - Real phone numbers ONLY from @s.whatsapp.net or verified phone mappings (NEVER invent numbers from @lid).
 * - Safe name sanitization preserving Arabic & international Unicode characters while stripping identifier artifacts.
 * - Strict display-name precedence: Saved CRM Name > WA Contact Name > Push Name > Verified Business Name > Phone Number.
 */

export function isLidJid(jid?: string | null): boolean {
  if (!jid) return false;
  const lower = jid.toLowerCase();
  return lower.endsWith('@lid') || lower.endsWith('@hosted.lid');
}

export function isPhoneJid(jid?: string | null): boolean {
  if (!jid) return false;
  const lower = jid.toLowerCase();
  return lower.endsWith('@s.whatsapp.net') || lower.endsWith('@hosted');
}

export function isGroupJid(jid?: string | null): boolean {
  return Boolean(jid && jid.toLowerCase().endsWith('@g.us'));
}

/**
 * Formats a clean digit string into E.164-like `+digits` without inventing or truncating digits.
 */
export function normalizePhoneDigits(raw?: string | null): string {
  if (!raw) return '';
  return String(raw).replace(/[^\d]/g, '');
}

/**
 * Extracts a real WhatsApp phone number ONLY when the JID is a phone JID (`@s.whatsapp.net`)
 * or when a verified phone mapping exists for a `@lid` JID.
 * Never fabricates a phone number from a raw `@lid` identifier.
 */
export function extractRealPhoneFromJid(
  jid?: string | null,
  lidToPhoneJid?: Record<string, string>
): string | undefined {
  if (!jid) return undefined;
  const trimmed = jid.trim();
  if (isGroupJid(trimmed)) return undefined;

  if (isLidJid(trimmed)) {
    const bareLid = trimmed.split(':')[0];
    const mapped = lidToPhoneJid?.[trimmed] || lidToPhoneJid?.[bareLid];
    if (mapped && isPhoneJid(mapped)) {
      return extractRealPhoneFromJid(mapped);
    }
    return undefined;
  }

  if (isPhoneJid(trimmed)) {
    const localPart = trimmed.split('@')[0].split(':')[0];
    if (/^\d{7,15}$/.test(localPart)) {
      return `+${localPart}`;
    }
    return undefined;
  }

  return undefined;
}

/**
 * Validates an explicit phone string (e.g. from vCard or user input) without inventing digits.
 */
export function validateExplicitPhone(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('@lid') || trimmed.includes('@g.us') || trimmed.toLowerCase() === 'unknown') {
    return undefined;
  }
  const stripped = trimmed.replace(/@s\.whatsapp\.net$/i, '').split(':')[0];
  const digits = normalizePhoneDigits(stripped);
  if (digits.length < 7 || digits.length > 15) return undefined;
  return `+${digits}`;
}

/**
 * Sanitizes ONLY auto-imported WhatsApp names.
 * Removes technical identifier artifacts (@, ., /, parentheses, JID suffixes) while preserving
 * Arabic, Latin, accented, Cyrillic, CJK, and other international Unicode characters and spaces.
 * Never call this on manually saved CRM names!
 */
export function sanitizeAutoContactName(raw?: string | null): string {
  if (!raw) return '';
  let s = String(raw).trim();
  if (!s) return '';

  // Remove WhatsApp JID suffixes first
  s = s.replace(/@(s\.whatsapp\.net|lid|g\.us|c\.us|broadcast|newsletter)/gi, ' ');
  // Remove unwanted identifier artifacts while preserving Unicode letters, marks, numbers, spaces, hyphens, apostrophes
  s = s.replace(/[@./()[\]{}<>|\\]+/g, ' ');
  // Collapse whitespace
  s = s.replace(/\s+/g, ' ').trim();

  // If the sanitized value is purely a long digit string identical to a phone/LID ID, reject as a name
  if (/^\+?\d{11,}$/.test(s.replace(/\s/g, ''))) {
    return '';
  }

  return s.slice(0, 80);
}

/**
 * Checks whether a candidate auto-imported name is meaningful (not empty, not "Unknown", not raw JID).
 */
export function isMeaningfulName(raw?: string | null): boolean {
  const cleaned = sanitizeAutoContactName(raw);
  if (!cleaned) return false;
  if (/^(unknown|unknown contact|whatsapp user|whatsapp contact|unavailable)$/i.test(cleaned)) {
    return false;
  }
  return cleaned.length >= 1;
}

/**
 * Exact fallback order mandated for contact display names:
 * 1. Saved CRM contact name (when locked/manually edited or already saved meaningfully)
 * 2. WhatsApp contact name (`name` from address book)
 * 3. Push name (`notify` / `pushName`)
 * 4. Business profile name (`verifiedName`)
 * 5. Phone number
 * 6. Honest fallback ("Unknown Contact")
 */
export function resolveContactDisplayName(input: {
  savedName?: string | null;
  nameLocked?: boolean;
  waName?: string | null;
  pushName?: string | null;
  verifiedName?: string | null;
  phone?: string | null;
}): string {
  if (input.nameLocked && input.savedName?.trim()) {
    return input.savedName.trim();
  }
  if (input.savedName?.trim() && isMeaningfulName(input.savedName) && !input.savedName.includes('@')) {
    // Preserve manually saved names verbatim unless it's just a phone/ID
    const savedDigits = normalizePhoneDigits(input.savedName);
    const phoneDigits = normalizePhoneDigits(input.phone);
    if (!(savedDigits && phoneDigits && savedDigits === phoneDigits)) {
      return input.savedName.trim();
    }
  }

  const waClean = sanitizeAutoContactName(input.waName);
  if (isMeaningfulName(waClean)) return waClean;

  const pushClean = sanitizeAutoContactName(input.pushName);
  if (isMeaningfulName(pushClean)) return pushClean;

  const bizClean = sanitizeAutoContactName(input.verifiedName);
  if (isMeaningfulName(bizClean)) return bizClean;

  const validPhone = validateExplicitPhone(input.phone);
  if (validPhone) return validPhone;

  return 'Unknown Contact';
}

/**
 * Human-readable phone display that never hides missing real phone numbers.
 */
export function formatDisplayPhone(phone?: string | null, isLidOnly?: boolean): string {
  if (isLidOnly) {
    const valid = validateExplicitPhone(phone);
    if (!valid) return 'Unavailable';
    return valid;
  }
  const valid = validateExplicitPhone(phone);
  return valid || 'Unavailable';
}
