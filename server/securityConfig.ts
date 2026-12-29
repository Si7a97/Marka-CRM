import crypto from 'node:crypto';
import { resolveEncryptionKey } from './credentialCrypto.ts';

const WEAK_SECRET_PATTERNS = new Set([
  'secret',
  'changeme',
  'password',
  'default',
  'development',
  'production',
  'my_secret',
  'autorebh',
  'marka',
  '12345678901234567890123456789012',
]);

function hasSufficientEntropy(value: string): boolean {
  const trimmed = value.trim();
  if (WEAK_SECRET_PATTERNS.has(trimmed.toLowerCase())) return false;
  const distinctChars = new Set(trimmed.split('')).size;
  return distinctChars >= 8;
}

export function validateSessionSecretFormat(rawSecret: string | undefined): {
  valid: boolean;
  reason?: string;
} {
  const trimmed = (rawSecret || '').trim();
  if (!trimmed) {
    return { valid: false, reason: 'AUTH_SESSION_SECRET is missing.' };
  }
  if (trimmed.length < 32) {
    return {
      valid: false,
      reason: 'AUTH_SESSION_SECRET must be at least 32 characters (64 hex chars recommended).',
    };
  }
  if (!hasSufficientEntropy(trimmed)) {
    return {
      valid: false,
      reason: 'AUTH_SESSION_SECRET has insufficient entropy or uses a weak placeholder.',
    };
  }
  return { valid: true };
}

export function validateEncryptionKeyFormat(keyOverride?: string | Buffer | null): {
  valid: boolean;
  reason?: string;
} {
  try {
    const resolved = resolveEncryptionKey(keyOverride);
    if (!resolved) {
      return { valid: false, reason: 'WA_AUTH_ENCRYPTION_KEY is missing.' };
    }
    if (typeof keyOverride === 'string' && !/^[0-9a-fA-F]{64}$/.test(keyOverride.trim())) {
      if (!hasSufficientEntropy(keyOverride)) {
        return {
          valid: false,
          reason: 'WA_AUTH_ENCRYPTION_KEY has insufficient entropy.',
        };
      }
    } else if (keyOverride === undefined) {
      const envVal = (process.env.WA_AUTH_ENCRYPTION_KEY || '').trim();
      if (envVal && !/^[0-9a-fA-F]{64}$/.test(envVal) && !hasSufficientEntropy(envVal)) {
        return {
          valid: false,
          reason: 'WA_AUTH_ENCRYPTION_KEY has insufficient entropy.',
        };
      }
    }
    return { valid: true };
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : 'WA_AUTH_ENCRYPTION_KEY is invalid.',
    };
  }
}

export function validateBootstrapSecretFormat(rawSecret: string | undefined): {
  valid: boolean;
  reason?: string;
} {
  const trimmed = (rawSecret || '').trim();
  if (!trimmed) {
    return { valid: false, reason: 'ROOT_OWNER_SETUP_SECRET is not configured on the server.' };
  }
  if (trimmed.length < 24) {
    return {
      valid: false,
      reason: 'ROOT_OWNER_SETUP_SECRET must be at least 24 characters of high-entropy random data.',
    };
  }
  if (!hasSufficientEntropy(trimmed)) {
    return {
      valid: false,
      reason: 'ROOT_OWNER_SETUP_SECRET has insufficient entropy.',
    };
  }
  return { valid: true };
}

export function verifyConstantTimeSecret(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export interface RuntimeSecurityValidationResult {
  isProduction: boolean;
  sessionSecretValid: boolean;
  encryptionKeyValid: boolean;
  errors: string[];
}

export function validateRuntimeSecurityConfig(options: {
  nodeEnv?: string;
  sessionSecret?: string;
  encryptionKey?: string | Buffer | null;
} = {}): RuntimeSecurityValidationResult {
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const isProduction = nodeEnv === 'production';

  const rawSessionSecret =
    options.sessionSecret !== undefined ? options.sessionSecret : process.env.AUTH_SESSION_SECRET;
  const sessionCheck = validateSessionSecretFormat(rawSessionSecret);

  const encCheck =
    options.encryptionKey !== undefined
      ? validateEncryptionKeyFormat(options.encryptionKey)
      : validateEncryptionKeyFormat();

  const errors: string[] = [];
  if (!sessionCheck.valid && sessionCheck.reason) errors.push(sessionCheck.reason);
  if (!encCheck.valid && encCheck.reason) errors.push(encCheck.reason);

  if (isProduction && errors.length > 0) {
    throw new Error(
      `FATAL: Production startup refused (fail-closed) due to missing or invalid security secrets: ${errors.join(' ')}`
    );
  }

  return {
    isProduction,
    sessionSecretValid: sessionCheck.valid,
    encryptionKeyValid: encCheck.valid,
    errors,
  };
}
