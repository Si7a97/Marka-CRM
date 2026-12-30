import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/contacts',
  'https://www.googleapis.com/auth/contacts.other.readonly',
  'https://www.googleapis.com/auth/contacts.readonly',
  'https://www.googleapis.com/auth/directory.readonly',
  'https://www.googleapis.com/auth/user.addresses.read',
  'https://www.googleapis.com/auth/user.birthday.read',
  'https://www.googleapis.com/auth/user.emails.read',
  'https://www.googleapis.com/auth/user.gender.read',
  'https://www.googleapis.com/auth/user.organization.read',
  'https://www.googleapis.com/auth/user.phonenumbers.read',
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.addons.current.action.compose',
  'https://www.googleapis.com/auth/gmail.addons.current.message.action',
  'https://www.googleapis.com/auth/gmail.addons.current.message.metadata',
  'https://www.googleapis.com/auth/gmail.addons.current.message.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.insert',
  'https://www.googleapis.com/auth/gmail.labels',
  'https://www.googleapis.com/auth/gmail.metadata',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.settings.basic',
  'https://www.googleapis.com/auth/gmail.settings.sharing',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.activity',
  'https://www.googleapis.com/auth/drive.activity.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/drive.apps.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.install',
  'https://www.googleapis.com/auth/drive.meet.readonly',
  'https://www.googleapis.com/auth/drive.metadata',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/drive.photos.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.scripts',
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/tasks.readonly',
  'https://www.googleapis.com/auth/meetings.space.created',
  'https://www.googleapis.com/auth/meetings.space.readonly',
  'https://www.googleapis.com/auth/meetings.space.settings',
] as const;

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
for (const scope of GOOGLE_WORKSPACE_SCOPES) {
  googleAuthProvider.addScope(scope);
}
export const googleSignInProvider = new GoogleAuthProvider();
googleSignInProvider.addScope('email');
googleSignInProvider.addScope('profile');
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });
googleSignInProvider.setCustomParameters({ prompt: 'select_account' });

// Strictly in-memory OAuth access token cache (never stored in localStorage/sessionStorage).
let cachedWorkspaceAccessToken: string | null = null;
let isSigningIn = false;

export const subscribeWorkspaceAuth = (
  onConnected: (user: User, accessToken: string) => void,
  onDisconnected: () => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user && cachedWorkspaceAccessToken) {
      onConnected(user, cachedWorkspaceAccessToken);
    } else if (!isSigningIn) {
      cachedWorkspaceAccessToken = null;
      onDisconnected();
    }
  });
};

export const connectGoogleWorkspace = async (): Promise<{ user: User; accessToken: string }> => {
  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, googleAuthProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain a Google Workspace access token. Please try again.');
    }
    cachedWorkspaceAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedWorkspaceAccessToken };
  } finally {
    isSigningIn = false;
  }
};

/**
 * Lightweight Google Sign-In for CRM authentication, first-time invitation activation,
 * and identity linking. Does NOT request Gmail/Drive/Contacts Workspace scopes.
 */
export const signInWithGoogleIdentity = async (loginHint?: string): Promise<{
  idToken: string;
  email: string;
  uid: string;
  displayName?: string;
}> => {
  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  provider.setCustomParameters({
    prompt: 'select_account',
    ...(loginHint ? { login_hint: loginHint } : {}),
  });
  const result = await signInWithPopup(auth, provider);
  const idToken = await result.user.getIdToken(true);
  if (!idToken || !result.user.email) {
    await signOut(auth).catch(() => undefined);
    throw new Error('Could not retrieve a verified Google account identity.');
  }
  return {
    idToken,
    email: result.user.email.trim().toLowerCase(),
    uid: result.user.uid,
    displayName: result.user.displayName || undefined,
  };
};

export const signInWithGoogle = async () => {
  const result = await signInWithPopup(auth, googleAuthProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (credential?.accessToken) {
    cachedWorkspaceAccessToken = credential.accessToken;
  }
  return result;
};

export const getWorkspaceAccessToken = async (): Promise<string | null> => {
  return cachedWorkspaceAccessToken;
};

export const getWorkspaceAccessTokenSync = (): string | null => {
  return cachedWorkspaceAccessToken;
};

export const clearWorkspaceAccessToken = () => {
  cachedWorkspaceAccessToken = null;
};

export const logOut = async () => {
  cachedWorkspaceAccessToken = null;
  await signOut(auth);
};

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    throw new Error('User must be signed in.');
  }
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}

export function formatGoogleAuthError(err: unknown, lang: 'en' | 'ar'): string {
  const isAr = lang === 'ar';
  const code = (err as { code?: string } | null)?.code || '';
  const rawMessage = err instanceof Error ? err.message : '';
  const host = typeof window !== 'undefined' ? window.location.hostname : '';

  if (code === 'auth/unauthorized-domain' || rawMessage.includes('auth/unauthorized-domain')) {
    return isAr
      ? `النطاق الحالي (${host || 'هذا النطاق'}) غير مضاف في النطاقات المصرح بها في Firebase. افتح Firebase Console → Authentication → Settings → Authorized domains وأضف: ${host}`
      : `Current domain (${host || 'this domain'}) is not authorized in Firebase Authentication. Add "${host}" under Firebase Console → Authentication → Settings → Authorized domains.`;
  }
  if (code === 'auth/operation-not-allowed' || rawMessage.includes('auth/operation-not-allowed')) {
    return isAr
      ? 'تسجيل الدخول عبر Google غير مفعّل في Firebase Console → Authentication → Sign-in method.'
      : 'Google sign-in provider is not enabled in Firebase Console → Authentication → Sign-in method.';
  }
  if (code === 'auth/popup-blocked' || rawMessage.includes('auth/popup-blocked')) {
    return isAr
      ? 'قام المتصفح بحظر نافذة تسجيل الدخول عبر Google. اسمح بالنوافذ المنبثقة (Popups) لهذا الموقع وأعد المحاولة.'
      : 'The browser blocked the Google sign-in popup. Allow popups for this site and try again.';
  }
  if (code === 'auth/network-request-failed' || rawMessage.includes('auth/network-request-failed')) {
    return isAr
      ? 'تعذر الاتصال بخدمة Google للمصادقة. تحقق من اتصال الإنترنت وأعد المحاولة.'
      : 'Network error while contacting Google authentication. Check your connection and try again.';
  }
  if (rawMessage) return rawMessage;
  return isAr ? 'تعذر تسجيل الدخول عبر Google.' : 'Unable to sign in with Google.';
}

