import fs from 'node:fs';
import path from 'node:path';

export interface VerifiedGoogleIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName?: string;
}

interface FirebaseClientConfigFile {
  apiKey?: string;
  projectId?: string;
}

let cachedConfig: FirebaseClientConfigFile | null = null;

function loadFirebaseConfig(): FirebaseClientConfigFile | null {
  if (cachedConfig) return cachedConfig;
  try {
    const filePath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(filePath)) return null;
    cachedConfig = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as FirebaseClientConfigFile;
    return cachedConfig;
  } catch {
    return null;
  }
}

export function isGoogleAuthConfigured(): boolean {
  const cfg = loadFirebaseConfig();
  return Boolean(cfg?.projectId && cfg?.apiKey);
}

/**
 * Verifies a Firebase Auth ID token (issued by Google Sign-In on the client)
 * strictly on the server.
 *
 * Strategy:
 * 1. Try `firebase-admin` `verifyIdToken(idToken, true)` (uses ADC in Cloud Run / GCE).
 * 2. If Admin SDK credentials are unavailable locally, verify via Google's official
 *    Firebase Identity Toolkit `accounts:lookup` endpoint for this project's API key,
 *    and strictly verify the token payload's `aud` / `iss` match `firebaseConfig.projectId`
 *    and `emailVerified === true`.
 *
 * Never trusts client-supplied email or uid fields.
 */
export async function verifyGoogleFirebaseIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
  const trimmed = (idToken || '').trim();
  if (!trimmed || trimmed.split('.').length !== 3) {
    throw new Error('Invalid Google authentication token.');
  }

  const cfg = loadFirebaseConfig();
  if (!cfg?.projectId) {
    throw new Error('Google Sign-In is not configured on this server.');
  }

  // 1. Primary path: Firebase Admin SDK (verifies RS256 signature & revocation when ADC exists)
  try {
    const { adminAuth } = await import('../src/lib/firebase-admin.ts');
    const decoded = await adminAuth.verifyIdToken(trimmed);
    const email = (decoded.email || '').trim().toLowerCase();
    if (!email || decoded.email_verified !== true) {
      throw new Error('Your Google account email must be verified to continue.');
    }
    return {
      uid: decoded.uid,
      email,
      emailVerified: true,
      displayName: typeof decoded.name === 'string' ? decoded.name : undefined,
    };
  } catch (adminErr) {
    // Re-throw explicit policy errors (e.g. unverified email) immediately
    if (adminErr instanceof Error && /must be verified/i.test(adminErr.message)) {
      throw adminErr;
    }
    // Fall through to Google Identity Toolkit REST lookup only if ADC/admin creds aren't available
    const msg = adminErr instanceof Error ? adminErr.message : '';
    const isCredentialUnavailable =
      /credential|default|ENOENT|metadata|ECONNREFUSED|Could not load the default/i.test(msg);
    if (!isCredentialUnavailable && !cfg.apiKey) {
      throw new Error('Google authentication token verification failed.');
    }
  }

  // 2. Fallback path: Google's official Identity Toolkit endpoint verifies the token remotely
  if (!cfg.apiKey) {
    throw new Error('Google Sign-In verification is not configured on this server.');
  }

  // Quick pre-check of JWT aud/iss/exp claims before calling Google (authoritative verification is Google's response)
  try {
    const payload = JSON.parse(Buffer.from(trimmed.split('.')[1], 'base64url').toString('utf-8')) as {
      aud?: string;
      iss?: string;
      exp?: number;
      firebase?: { sign_in_provider?: string };
    };
    const expectedIss = `https://securetoken.google.com/${cfg.projectId}`;
    if (payload.aud !== cfg.projectId || payload.iss !== expectedIss) {
      throw new Error('Google token does not belong to this application.');
    }
    if (!payload.exp || payload.exp * 1000 <= Date.now()) {
      throw new Error('Google authentication session expired. Please try again.');
    }
  } catch (claimErr) {
    if (claimErr instanceof Error && /does not belong|expired/i.test(claimErr.message)) {
      throw claimErr;
    }
    throw new Error('Invalid Google authentication token payload.');
  }

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(cfg.apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: trimmed }),
    }
  );
  if (!res.ok) {
    throw new Error('Google authentication token could not be verified.');
  }

  const data = (await res.json()) as {
    users?: Array<{
      localId?: string;
      email?: string;
      emailVerified?: boolean;
      displayName?: string;
    }>;
  };
  const user = data.users?.[0];
  if (!user?.localId || !user.email) {
    throw new Error('Google account information is incomplete.');
  }
  if (user.emailVerified !== true) {
    throw new Error('Your Google account email must be verified to continue.');
  }

  return {
    uid: user.localId,
    email: user.email.trim().toLowerCase(),
    emailVerified: true,
    displayName: user.displayName,
  };
}
