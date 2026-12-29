import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Moon,
  ShieldCheck,
  Sun,
  UserCheck,
} from 'lucide-react';
import {
  api,
  type AuthProvidersStatus,
  type AuthSessionPayload,
  type InvitationInspectPayload,
} from '../lib/api.ts';
import { formatGoogleAuthError, signInWithGoogleIdentity } from '../lib/firebase.ts';
import type { Lang } from '../lib/i18n.ts';
import { MarkaLogo } from './MarkaLogo.tsx';

type AuthMode = 'login' | 'setup' | 'activate' | 'forgot';
type LoginStep = 'email' | 'password' | 'first_password';
type ForgotStep = 'request' | 'verify' | 'reset';

interface AuthPortalProps {
  lang: Lang;
  theme: 'light' | 'dark';
  needsSetup: boolean;
  bootstrapConfigured: boolean;
  initialInviteToken?: string | null;
  onToggleTheme: () => void;
  onToggleLang: () => void;
  onClearInviteToken: () => void;
  onAuthenticated: (payload: AuthSessionPayload) => void;
}

function getPasswordStrength(pw: string): { score: number; labelEn: string; labelAr: string; color: string } {
  if (!pw) return { score: 0, labelEn: '', labelAr: '', color: 'var(--ar-border)' };
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score += 1;
  if (/\d/.test(pw) || /[^A-Za-z0-9]/.test(pw)) score += 1;
  if (score <= 1) return { score: 1, labelEn: 'Weak', labelAr: 'ضعيفة', color: 'var(--ar-danger)' };
  if (score === 2) return { score: 2, labelEn: 'Fair', labelAr: 'متوسطة', color: 'var(--ar-warning)' };
  if (score === 3) return { score: 3, labelEn: 'Good', labelAr: 'جيدة', color: 'var(--ar-info)' };
  return { score: 4, labelEn: 'Strong', labelAr: 'قوية', color: 'var(--ar-success)' };
}

function GoogleIcon() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
      />
    </svg>
  );
}

export function AuthPortal({
  lang,
  theme,
  needsSetup,
  bootstrapConfigured,
  initialInviteToken,
  onToggleTheme,
  onToggleLang,
  onClearInviteToken,
  onAuthenticated,
}: AuthPortalProps) {
  const isAr = lang === 'ar';
  const BackArrow = isAr ? ArrowRight : ArrowLeft;

  const [mode, setMode] = useState<AuthMode>(() => {
    if (initialInviteToken) return 'activate';
    if (needsSetup) return 'setup';
    return 'login';
  });

  const [providers, setProviders] = useState<AuthProvidersStatus | null>(null);

  // Login / Setup fields
  const [loginStep, setLoginStep] = useState<LoginStep>('email');
  const [identifiedName, setIdentifiedName] = useState('');
  const [identifiedGoogleEnabled, setIdentifiedGoogleEnabled] = useState(true);
  const [firstPassword, setFirstPassword] = useState('');
  const [firstConfirm, setFirstConfirm] = useState('');
  const [showFirstPw, setShowFirstPw] = useState(false);
  const [showFirstConfirm, setShowFirstConfirm] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [setupSecret, setSetupSecret] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Activation fields
  const [inviteToken, setInviteToken] = useState<string | null>(initialInviteToken || null);
  const [inviteInfo, setInviteInfo] = useState<InvitationInspectPayload | null>(null);
  const [inspectingInvite, setInspectingInvite] = useState(Boolean(initialInviteToken));
  const [activatePassword, setActivatePassword] = useState('');
  const [activateConfirm, setActivateConfirm] = useState('');
  const [showActivatePw, setShowActivatePw] = useState(false);
  const [showActivateConfirm, setShowActivateConfirm] = useState(false);

  // Forgot password fields
  const [forgotStep, setForgotStep] = useState<ForgotStep>('request');
  const [recoveryIdentifier, setRecoveryIdentifier] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [resetNewPw, setResetNewPw] = useState('');
  const [resetConfirmPw, setResetConfirmPw] = useState('');
  const [showResetPw, setShowResetPw] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);

  useEffect(() => {
    api
      .getAuthProvidersStatus()
      .then((res) => setProviders(res))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = window.setTimeout(() => setResendCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [resendCooldown]);

  useEffect(() => {
    if (!initialInviteToken) return;
    setInviteToken(initialInviteToken);
    setMode('activate');
    setInspectingInvite(true);
    setError(null);
    api
      .inspectInvitation(initialInviteToken)
      .then((info) => setInviteInfo(info))
      .catch(() => setInviteInfo({ valid: false, reason: 'invalid' }))
      .finally(() => setInspectingInvite(false));
  }, [initialInviteToken]);

  useEffect(() => {
    if (!initialInviteToken && needsSetup && mode === 'login') {
      setMode('setup');
    }
  }, [needsSetup, initialInviteToken, mode]);

  function switchToLogin() {
    setError(null);
    setNotice(null);
    setLoginStep('email');
    setPassword('');
    setFirstPassword('');
    setFirstConfirm('');
    setMode(needsSetup ? 'setup' : 'login');
    if (inviteToken) {
      onClearInviteToken();
      setInviteToken(null);
    }
  }

  function resetToEmailStep() {
    setError(null);
    setNotice(null);
    setPassword('');
    setFirstPassword('');
    setFirstConfirm('');
    setIdentifiedName('');
    setLoginStep('email');
  }

  async function handleIdentifyEmail(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmed = email.trim();
    if (!trimmed) {
      setError(isAr ? 'يرجى إدخال البريد الإلكتروني.' : 'Please enter your email address.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.identifyEmail(trimmed);
      if (res.status === 'not_found') {
        setError(
          isAr
            ? 'الإيميل خاطئ أو غير مسجل في النظام.'
            : 'Invalid email address — not found in the system.'
        );
        return;
      }
      if (res.status === 'disabled') {
        setError(
          isAr
            ? 'تم تعطيل هذا الحساب من قِبل مدير النظام.'
            : res.error || 'This account has been disabled by your administrator.'
        );
        return;
      }
      setIdentifiedName(res.name || '');
      setIdentifiedGoogleEnabled(res.googleEnabled ?? (providers?.googleSignInEnabled ?? true));
      if (res.status === 'needs_password_setup') {
        setFirstPassword('');
        setFirstConfirm('');
        setLoginStep('first_password');
      } else {
        setPassword('');
        setLoginStep('password');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (isAr && /Too many authentication attempts/i.test(msg)) {
        setError('تم تجاوز عدد المحاولات المسموح بها. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.');
      } else if (isAr && /valid email/i.test(msg)) {
        setError('يرجى إدخال بريد إلكتروني صحيح.');
      } else {
        setError(msg || (isAr ? 'تعذر التحقق من البريد الإلكتروني.' : 'Unable to verify email address.'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleFirstLoginPasswordSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (firstPassword.length < 8) {
      setError(
        isAr
          ? 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.'
          : 'Password must be at least 8 characters long.'
      );
      return;
    }
    if (firstPassword !== firstConfirm) {
      setError(isAr ? 'كلمتا المرور غير متطابقتين.' : 'Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const payload = await api.setFirstLoginPassword({
        email: email.trim(),
        password: firstPassword,
        confirmPassword: firstConfirm,
        rememberMe,
      });
      setFirstPassword('');
      setFirstConfirm('');
      onAuthenticated(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (isAr && /already configured/i.test(msg)) {
        setError('تم تعيين كلمة مرور لهذا الحساب بالفعل. يرجى تسجيل الدخول بها.');
        setLoginStep('password');
      } else if (isAr && /Passwords do not match/i.test(msg)) {
        setError('كلمتا المرور غير متطابقتين.');
      } else {
        setError(msg || (isAr ? 'تعذر حفظ كلمة المرور.' : 'Failed to set password.'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLoginSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const payload =
        mode === 'setup'
          ? await api.setupOwner({
              name: name.trim(),
              email: email.trim(),
              password,
              setupSecret,
            })
          : await api.login({
              email: email.trim(),
              password,
              rememberMe,
            });
      setPassword('');
      setSetupSecret('');
      onAuthenticated(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (isAr && msg === 'Invalid email or password.') {
        setError('البريد الإلكتروني أو كلمة المرور غير صحيحة.');
      } else if (isAr && /Too many authentication attempts/i.test(msg)) {
        setError('تم تجاوز عدد محاولات تسجيل الدخول المسموح بها. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.');
      } else {
        setError(msg || (isAr ? 'فشل تسجيل الدخول.' : 'Authentication failed.'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleGoogleSignIn() {
    setError(null);
    setNotice(null);
    setGoogleSubmitting(true);
    try {
      const identity = await signInWithGoogleIdentity(email.trim() || undefined);
      const payload = await api.googleLogin({
        idToken: identity.idToken,
        rememberMe,
      });
      onAuthenticated(payload);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return;
      }
      setError(formatGoogleAuthError(err, lang));
    } finally {
      setGoogleSubmitting(false);
    }
  }

  async function handleActivatePassword(e: FormEvent) {
    e.preventDefault();
    if (!inviteToken) return;
    setError(null);
    if (activatePassword.length < 8) {
      setError(
        isAr
          ? 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.'
          : 'Password must be at least 8 characters long.'
      );
      return;
    }
    if (activatePassword !== activateConfirm) {
      setError(isAr ? 'كلمتا المرور غير متطابقتين.' : 'Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const payload = await api.activateWithPassword({
        token: inviteToken,
        password: activatePassword,
        confirmPassword: activateConfirm,
      });
      onClearInviteToken();
      onAuthenticated(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'فشل تفعيل الحساب.' : 'Failed to activate account.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleActivateGoogle() {
    if (!inviteToken) return;
    setError(null);
    setGoogleSubmitting(true);
    try {
      const identity = await signInWithGoogleIdentity(inviteInfo?.email);
      const payload = await api.activateWithGoogle({
        token: inviteToken,
        idToken: identity.idToken,
      });
      onClearInviteToken();
      onAuthenticated(payload);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return;
      }
      setError(formatGoogleAuthError(err, lang));
    } finally {
      setGoogleSubmitting(false);
    }
  }

  async function handleRecoveryRequest(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmed = recoveryIdentifier.trim();
    if (!trimmed) {
      setError(
        isAr
          ? 'أدخل البريد الإلكتروني أو رقم الجوال الموثق.'
          : 'Enter your email address or verified mobile number.'
      );
      return;
    }
    const looksLikeEmail = trimmed.includes('@');
    if (providers && looksLikeEmail && !providers.emailDeliveryConfigured) {
      setError(
        isAr
          ? 'إرسال رموز الاستعادة عبر البريد الإلكتروني غير مفعّل على الخادم بعد (يجب ضبط SMTP أو RESEND_API_KEY أو SENDGRID_API_KEY مع AUTH_EMAIL_FROM). لن تصل أي رسالة بريدية قبل ضبط المزود.'
          : 'Email recovery delivery is not configured on this server (missing SMTP_HOST/SMTP_USER/SMTP_PASS, RESEND_API_KEY, or SENDGRID_API_KEY + AUTH_EMAIL_FROM). No email can be sent until an email provider is configured.'
      );
      return;
    }
    if (providers && !looksLikeEmail && !providers.smsDeliveryConfigured) {
      setError(
        isAr
          ? 'إرسال رموز الاستعادة عبر SMS غير مفعّل على الخادم بعد (يجب ضبط بيانات Twilio).'
          : 'SMS recovery delivery is not configured on this server (missing Twilio credentials).'
      );
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.requestRecovery({ identifier: trimmed });
      setNotice(
        isAr
          ? 'إذا كان هناك حساب نشط مطابق للبيانات المدخلة، فسيصلك رمز تحقق صالح لمدة 5 دقائق.'
          : res.message
      );
      setResendCooldown(res.cooldownSeconds || 60);
      setForgotStep('verify');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process recovery request.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResendRecovery() {
    if (resendCooldown > 0 || !recoveryIdentifier.trim()) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.requestRecovery({ identifier: recoveryIdentifier.trim() });
      setNotice(
        isAr
          ? 'تم إرسال طلب رمز جديد إذا كان الحساب مؤهلاً.'
          : res.message
      );
      setResendCooldown(res.cooldownSeconds || 60);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resend code.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRecoveryVerify(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^\d{6}$/.test(recoveryCode.trim())) {
      setError(isAr ? 'أدخل رمز التحقق المكون من 6 أرقام.' : 'Enter the 6-digit verification code.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.verifyRecoveryCode({
        identifier: recoveryIdentifier.trim(),
        code: recoveryCode.trim(),
      });
      setResetToken(res.resetToken);
      setNotice(
        isAr
          ? 'تم التحقق من الرمز. اختر الآن كلمة مرور جديدة لحسابك.'
          : 'Code verified. Set a new password for your account.'
      );
      setForgotStep('reset');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid or expired verification code.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRecoveryReset(e: FormEvent) {
    e.preventDefault();
    if (!resetToken) return;
    setError(null);
    if (resetNewPw.length < 8) {
      setError(
        isAr
          ? 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.'
          : 'Password must be at least 8 characters long.'
      );
      return;
    }
    if (resetNewPw !== resetConfirmPw) {
      setError(isAr ? 'كلمتا المرور غير متطابقتين.' : 'Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const payload = await api.resetPasswordWithToken({
        resetToken,
        newPassword: resetNewPw,
        confirmPassword: resetConfirmPw,
      });
      onAuthenticated(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset password.');
    } finally {
      setSubmitting(false);
    }
  }

  const activeStrength = getPasswordStrength(mode === 'activate' ? activatePassword : resetNewPw);

  const inviteErrorMessage = (reason?: string) => {
    if (reason === 'expired') {
      return isAr
        ? 'انتهت صلاحية رابط الدعوة هذا. اطلب من مدير النظام إعادة إرسال دعوة جديدة.'
        : 'This invitation link has expired. Ask your administrator to send a fresh invitation.';
    }
    if (reason === 'already_used') {
      return isAr
        ? 'تم استخدام رابط الدعوة هذا بالفعل. يمكنك تسجيل الدخول مباشرة بحسابك.'
        : 'This invitation link has already been used. Please sign in to your account.';
    }
    if (reason === 'revoked') {
      return isAr
        ? 'تم إلغاء رابط الدعوة هذا من قِبل مدير النظام.'
        : 'This invitation link has been revoked by an administrator.';
    }
    return isAr
      ? 'رابط الدعوة غير صالح أو غير مكتمل.'
      : 'This invitation link is invalid or incomplete.';
  };

  return (
    <div
      className="min-h-full w-full flex flex-col lg:flex-row"
      style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text)' }}
    >
      {/* Left Brand Panel (Desktop split view) */}
      <aside
        className="hidden lg:flex lg:w-[44%] xl:w-[46%] flex-col justify-between p-10 xl:p-14 relative overflow-hidden"
        style={{ backgroundColor: '#1C1B2E', color: '#F3EAD9' }}
      >
        <div
          className="absolute inset-0 pointer-events-none opacity-45"
          style={{
            backgroundImage: 'radial-gradient(rgba(244, 183, 49, 0.28) 1.2px, transparent 1.4px)',
            backgroundSize: '18px 18px',
          }}
        />
        <div className="relative z-10 flex items-center justify-between">
          <div className="bg-[#F3EAD9] px-3.5 py-2 rounded-lg border-2 border-[#F4B731]" style={{ boxShadow: '3px 3px 0 #E8432E' }}>
            <MarkaLogo lang={lang} height={36} />
          </div>
          <span
            className="text-[11px] font-semibold tracking-wider uppercase px-2.5 py-1 rounded border"
            style={{ borderColor: 'rgba(244, 183, 49, 0.45)', color: '#F4B731' }}
          >
            {isAr ? 'وصول بالدعوة فقط' : 'Invitation Only'}
          </span>
        </div>

        <div className="relative z-10 space-y-6 max-w-md">
          <div>
            <h2 className="font-display text-4xl xl:text-[42px] leading-[1.15]" style={{ color: '#FFFCF4' }}>
              {isAr
                ? 'منصة إدارة العملاء والفرق بخصوصية كاملة'
                : 'Workspace access built for trusted teams.'}
            </h2>
            <div className="mt-4 h-1 w-14 rounded-full" style={{ backgroundColor: '#E8432E' }} />
          </div>
          <p className="text-sm leading-relaxed" style={{ color: '#C9C2AE' }}>
            {isAr
              ? 'تدار جميع الحسابات والأدوار عبر مدير النظام لضمان عزل الشركات وحماية المحادثات والبيانات الحساسة.'
              : 'Every seat, role, and company workspace is provisioned directly by your administrator — keeping customer conversations strictly isolated.'}
          </p>

          <div className="space-y-3.5 pt-2">
            {[
              {
                icon: ShieldCheck,
                title: isAr ? 'عزل صارم لمساحات العمل' : 'Tenant-isolated sessions',
                desc: isAr ? 'جلسات موقّعة ومشفرة لكل شركة' : 'Signed HttpOnly sessions scoped to your assigned workspace',
              },
              {
                icon: UserCheck,
                title: isAr ? 'تفعيل لمرة واحدة فقط' : 'Verified first-time onboarding',
                desc: isAr ? 'فعّل حسابك عبر Google المطابق أو كلمة مرور خاصة' : 'Activate with your matching Google email or set a password',
              },
              {
                icon: Lock,
                title: isAr ? 'بدون تسجيل عام' : 'No public self-signup',
                desc: isAr ? 'لا يمكن لأي مستخدم إنشاء حساب أو ترقية دوره بنفسه' : 'Roles and workspace access are always admin-controlled',
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="flex items-start gap-3">
                  <div
                    className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 border"
                    style={{
                      backgroundColor: 'rgba(244, 183, 49, 0.14)',
                      borderColor: 'rgba(244, 183, 49, 0.35)',
                      color: '#F4B731',
                    }}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold" style={{ color: '#FFFCF4' }}>{item.title}</div>
                    <div className="text-xs mt-0.5" style={{ color: '#9D99B0' }}>{item.desc}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="relative z-10 text-xs flex items-center justify-between pt-6 border-t" style={{ borderColor: 'rgba(243, 234, 217, 0.12)', color: '#9D99B0' }}>
          <span>MARKA CRM</span>
          <span>{isAr ? 'حماية متعددة المستويات' : 'Enterprise Access Policy'}</span>
        </div>
      </aside>

      {/* Right Authentication Surface */}
      <main className="flex-1 flex flex-col min-h-full">
        {/* Top Utility Bar */}
        <header className="flex items-center justify-between px-5 sm:px-8 py-4">
          <div className="lg:hidden">
            <MarkaLogo lang={lang} height={36} />
          </div>
          <div className="hidden lg:block text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'بوابة الدخول الآمن' : 'Secure Access Portal'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleTheme}
              className="ar-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
              aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            >
              {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
              <span>{theme === 'light' ? (isAr ? 'داكن' : 'Dark') : isAr ? 'فاتح' : 'Light'}</span>
            </button>
            <button
              type="button"
              onClick={onToggleLang}
              className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
            >
              {isAr ? 'EN' : 'العربية'}
            </button>
          </div>
        </header>

        {/* Centered Form Card */}
        <div className="flex-1 flex items-center justify-center px-5 pb-10 pt-2">
          <div
            className="ar-surface ar-surface-brand w-full max-w-[440px] rounded-2xl p-6 sm:p-8 space-y-6 border"
            style={{ borderColor: 'var(--ar-text)' }}
          >
            {/* ---------- MODE: LOGIN & SETUP ---------- */}
            {(mode === 'login' || mode === 'setup') && (
              <>
                <div className="space-y-2">
                  <h1 className="font-display text-2xl sm:text-[28px] leading-tight" style={{ color: 'var(--ar-text)' }}>
                    {mode === 'setup'
                      ? isAr
                        ? 'تهيئة حساب المالك الرئيسي'
                        : 'Initialize Root Owner'
                      : loginStep === 'first_password'
                        ? isAr
                          ? 'تعيين كلمة مرور جديدة'
                          : 'Create your password'
                        : loginStep === 'password'
                          ? isAr
                            ? 'أدخل كلمة المرور'
                            : 'Enter your password'
                          : isAr
                            ? 'تسجيل الدخول إلى MARKA'
                            : 'Sign in to MARKA'}
                  </h1>
                  <span className="ar-accent-stripe" />
                  <p className="text-xs sm:text-[13px] leading-relaxed" style={{ color: 'var(--ar-text-muted)' }}>
                    {mode === 'setup'
                      ? isAr
                        ? 'أنشئ بيانات المالك الرئيسي لمرة واحدة لتفعيل المصادقة وعزل الشركات.'
                        : 'Create the one-time Root Owner account to enable workspace authentication.'
                      : loginStep === 'first_password'
                        ? isAr
                          ? 'هذا أول تسجيل دخول لحسابك. عيّن كلمة مرور جديدة وأكّدها لاستخدامها لاحقاً.'
                          : 'This is your first sign-in. Set and confirm a new password for future logins.'
                        : loginStep === 'password'
                          ? isAr
                            ? identifiedName
                              ? `مرحباً ${identifiedName}، أدخل كلمة المرور أو تابع عبر Google.`
                              : 'أدخل كلمة المرور الخاصة بحسابك أو تابع عبر Google.'
                            : identifiedName
                              ? `Welcome back, ${identifiedName}. Enter your password or continue with Google.`
                              : 'Enter your password or continue with Google.'
                          : isAr
                            ? 'أدخل بريدك الإلكتروني أولاً للمتابعة.'
                            : 'Enter your email address to continue.'}
                  </p>
                </div>

                {mode === 'setup' && !bootstrapConfigured && (
                  <div
                    className="rounded-lg px-3.5 py-2.5 text-xs flex items-start gap-2 border"
                    style={{
                      backgroundColor: 'var(--ar-danger-soft)',
                      borderColor: 'var(--ar-danger)',
                      color: 'var(--ar-danger)',
                    }}
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      {isAr
                        ? 'التهيئة مقفلة: يجب ضبط ROOT_OWNER_SETUP_SECRET على الخادم أولاً.'
                        : 'Setup locked: configure ROOT_OWNER_SETUP_SECRET on the server before claiming Root Owner.'}
                    </span>
                  </div>
                )}

                {error && (
                  <div
                    role="alert"
                    className="rounded-lg px-3.5 py-2.5 text-xs flex items-start gap-2 border"
                    style={{
                      backgroundColor: 'var(--ar-danger-soft)',
                      borderColor: 'var(--ar-danger)',
                      color: 'var(--ar-danger)',
                    }}
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                {notice && (
                  <div
                    className="rounded-lg px-3.5 py-2.5 text-xs flex items-start gap-2 border"
                    style={{
                      backgroundColor: 'var(--ar-success-soft)',
                      borderColor: 'var(--ar-success)',
                      color: 'var(--ar-success)',
                    }}
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{notice}</span>
                  </div>
                )}

                {/* SETUP MODE (unchanged) */}
                {mode === 'setup' && (
                  <form onSubmit={handleLoginSubmit} className="space-y-4">
                    <div>
                      <label className="block text-xs font-semibold mb-1.5">
                        {isAr ? 'رمز التهيئة لمرة واحدة' : 'One-Time Setup Secret'}
                      </label>
                      <input
                        required
                        type="password"
                        autoComplete="off"
                        value={setupSecret}
                        onChange={(e) => setSetupSecret(e.target.value)}
                        placeholder="ROOT_OWNER_SETUP_SECRET"
                        className="ar-input w-full rounded-lg px-3.5 py-2.5 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold mb-1.5">
                        {isAr ? 'الاسم الكامل' : 'Full Name'}
                      </label>
                      <input
                        required
                        type="text"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={isAr ? 'الاسم الكامل' : 'Mohamed Mahmoud'}
                        className="ar-input w-full rounded-lg px-3.5 py-2.5 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="auth-email" className="block text-xs font-semibold mb-1.5">
                        {isAr ? 'البريد الإلكتروني' : 'Email Address'}
                      </label>
                      <div className="relative">
                        <input
                          id="auth-email"
                          required
                          type="email"
                          autoComplete="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="name@company.com"
                          className="ar-input w-full rounded-lg ps-3.5 pe-10 py-2.5 text-sm"
                        />
                        <Mail
                          className="w-4 h-4 absolute end-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          style={{ color: 'var(--ar-text-muted)' }}
                        />
                      </div>
                    </div>
                    <div>
                      <label htmlFor="auth-password" className="block text-xs font-semibold mb-1.5">
                        {isAr ? 'كلمة المرور' : 'Password'}
                      </label>
                      <div className="relative">
                        <input
                          id="auth-password"
                          required
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          minLength={8}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="••••••••••••"
                          className="ar-input w-full rounded-lg ps-3.5 pe-11 py-2.5 text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded cursor-pointer hover:opacity-100 opacity-70"
                          style={{ color: 'var(--ar-text-muted)' }}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                        >
                          {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={submitting || !bootstrapConfigured}
                      className="ar-btn-primary w-full min-h-[44px] rounded-lg py-2.5 text-sm flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>
                        {submitting
                          ? isAr ? 'جاري التحقق...' : 'Creating...'
                          : isAr ? 'إنشاء حساب المالك والدخول' : 'Create Owner Account'}
                      </span>
                    </button>
                  </form>
                )}

                {/* LOGIN STEP 1: EMAIL ONLY */}
                {mode === 'login' && loginStep === 'email' && (
                  <form onSubmit={handleIdentifyEmail} className="space-y-4">
                    <div>
                      <label htmlFor="auth-email" className="block text-xs font-semibold mb-1.5">
                        {isAr ? 'البريد الإلكتروني' : 'Email Address'}
                      </label>
                      <div className="relative">
                        <input
                          id="auth-email"
                          required
                          autoFocus
                          type="email"
                          autoComplete="email"
                          value={email}
                          onChange={(e) => {
                            setEmail(e.target.value);
                            if (error) setError(null);
                          }}
                          placeholder="name@company.com"
                          className="ar-input w-full rounded-lg ps-3.5 pe-10 py-2.5 text-sm"
                        />
                        <Mail
                          className="w-4 h-4 absolute end-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          style={{ color: 'var(--ar-text-muted)' }}
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="ar-btn-primary w-full min-h-[44px] rounded-lg py-2.5 text-sm flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{submitting ? (isAr ? 'جاري التحقق...' : 'Checking...') : isAr ? 'متابعة' : 'Continue'}</span>
                    </button>
                  </form>
                )}

                {/* LOGIN STEP 2A: EXISTING PASSWORD USER (+ GOOGLE) */}
                {mode === 'login' && loginStep === 'password' && (
                  <>
                    <div
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Mail className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
                        <span className="font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                          {email.trim()}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={resetToEmailStep}
                        className="shrink-0 font-semibold hover:underline cursor-pointer"
                        style={{ color: 'var(--ar-accent)' }}
                      >
                        {isAr ? 'تغيير' : 'Change'}
                      </button>
                    </div>

                    <form onSubmit={handleLoginSubmit} className="space-y-4">
                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <label htmlFor="auth-password" className="block text-xs font-semibold">
                            {isAr ? 'كلمة المرور' : 'Password'}
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              setError(null);
                              setNotice(null);
                              setRecoveryIdentifier(email.trim());
                              setForgotStep('request');
                              setMode('forgot');
                            }}
                            className="text-xs font-medium hover:underline cursor-pointer"
                            style={{ color: 'var(--ar-accent)' }}
                          >
                            {isAr ? 'نسيت كلمة المرور؟' : 'Forgot password?'}
                          </button>
                        </div>
                        <div className="relative">
                          <input
                            id="auth-password"
                            required
                            autoFocus
                            type={showPassword ? 'text' : 'password'}
                            autoComplete="current-password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="••••••••••••"
                            className="ar-input w-full rounded-lg ps-3.5 pe-11 py-2.5 text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword((v) => !v)}
                            className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded cursor-pointer hover:opacity-100 opacity-70"
                            style={{ color: 'var(--ar-text-muted)' }}
                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                          >
                            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      <label className="flex items-center gap-2.5 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={rememberMe}
                          onChange={(e) => setRememberMe(e.target.checked)}
                          className="w-4 h-4 rounded"
                        />
                        <span className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? 'تذكرني لمدة 30 يوماً' : 'Keep me signed in for 30 days'}
                        </span>
                      </label>

                      <button
                        type="submit"
                        disabled={submitting || googleSubmitting}
                        className="ar-btn-primary w-full min-h-[44px] rounded-lg py-2.5 text-sm flex items-center justify-center gap-2 cursor-pointer"
                      >
                        {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                        <span>{submitting ? (isAr ? 'جاري التحقق...' : 'Signing in...') : isAr ? 'تسجيل الدخول' : 'Sign In'}</span>
                      </button>
                    </form>

                    {identifiedGoogleEnabled && (
                      <>
                        <div className="flex items-center gap-3">
                          <div className="h-px flex-1" style={{ backgroundColor: 'var(--ar-border)' }} />
                          <span className="text-[11px] font-medium uppercase" style={{ color: 'var(--ar-text-muted)' }}>
                            {isAr ? 'أو' : 'OR'}
                          </span>
                          <div className="h-px flex-1" style={{ backgroundColor: 'var(--ar-border)' }} />
                        </div>

                        <button
                          type="button"
                          disabled={submitting || googleSubmitting}
                          onClick={handleGoogleSignIn}
                          className="ar-btn-secondary w-full min-h-[44px] rounded-lg py-2.5 px-4 text-sm flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-50"
                        >
                          {googleSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <GoogleIcon />}
                          <span>{isAr ? 'الدخول باستخدام Google' : 'Continue with Google'}</span>
                        </button>
                      </>
                    )}
                  </>
                )}

                {/* LOGIN STEP 2B: FIRST-TIME LOGIN PASSWORD SETUP */}
                {mode === 'login' && loginStep === 'first_password' && (
                  <>
                    <div
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Mail className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
                        <span className="font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                          {email.trim()}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={resetToEmailStep}
                        className="shrink-0 font-semibold hover:underline cursor-pointer"
                        style={{ color: 'var(--ar-accent)' }}
                      >
                        {isAr ? 'تغيير' : 'Change'}
                      </button>
                    </div>

                    <form onSubmit={handleFirstLoginPasswordSubmit} className="space-y-4">
                      <div>
                        <label htmlFor="first-pw" className="block text-xs font-semibold mb-1.5">
                          {isAr ? 'كلمة المرور الجديدة' : 'New Password'}
                        </label>
                        <div className="relative">
                          <input
                            id="first-pw"
                            required
                            autoFocus
                            minLength={8}
                            type={showFirstPw ? 'text' : 'password'}
                            autoComplete="new-password"
                            value={firstPassword}
                            onChange={(e) => setFirstPassword(e.target.value)}
                            placeholder="••••••••••••"
                            className="ar-input w-full rounded-lg ps-3.5 pe-11 py-2.5 text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowFirstPw((v) => !v)}
                            className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded cursor-pointer opacity-70 hover:opacity-100"
                            style={{ color: 'var(--ar-text-muted)' }}
                          >
                            {showFirstPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                        {firstPassword && (() => {
                          const s = getPasswordStrength(firstPassword);
                          return (
                            <div className="mt-2 flex items-center gap-2">
                              <div className="flex-1 grid grid-cols-4 gap-1 h-1.5">
                                {[1, 2, 3, 4].map((lvl) => (
                                  <div
                                    key={lvl}
                                    className="rounded-full"
                                    style={{ backgroundColor: s.score >= lvl ? s.color : 'var(--ar-border)' }}
                                  />
                                ))}
                              </div>
                              <span className="text-[11px] font-medium" style={{ color: s.color }}>
                                {isAr ? s.labelAr : s.labelEn}
                              </span>
                            </div>
                          );
                        })()}
                      </div>

                      <div>
                        <label htmlFor="first-pw-confirm" className="block text-xs font-semibold mb-1.5">
                          {isAr ? 'تأكيد كلمة المرور الجديدة' : 'Confirm New Password'}
                        </label>
                        <div className="relative">
                          <input
                            id="first-pw-confirm"
                            required
                            minLength={8}
                            type={showFirstConfirm ? 'text' : 'password'}
                            autoComplete="new-password"
                            value={firstConfirm}
                            onChange={(e) => setFirstConfirm(e.target.value)}
                            placeholder="••••••••••••"
                            className="ar-input w-full rounded-lg ps-3.5 pe-11 py-2.5 text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowFirstConfirm((v) => !v)}
                            className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded cursor-pointer opacity-70 hover:opacity-100"
                            style={{ color: 'var(--ar-text-muted)' }}
                          >
                            {showFirstConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      <label className="flex items-center gap-2.5 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={rememberMe}
                          onChange={(e) => setRememberMe(e.target.checked)}
                          className="w-4 h-4 rounded"
                        />
                        <span className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? 'تذكرني لمدة 30 يوماً' : 'Keep me signed in for 30 days'}
                        </span>
                      </label>

                      <button
                        type="submit"
                        disabled={submitting}
                        className="ar-btn-primary w-full min-h-[44px] rounded-lg py-2.5 text-sm flex items-center justify-center gap-2 cursor-pointer"
                      >
                        {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                        <span>
                          {submitting
                            ? isAr ? 'جاري الحفظ والدخول...' : 'Saving...'
                            : isAr ? 'حفظ كلمة المرور والدخول' : 'Save Password & Sign In'}
                        </span>
                      </button>
                    </form>
                  </>
                )}

                {mode === 'login' && loginStep === 'email' && (
                  <p className="text-[11px] text-center leading-relaxed pt-1" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr
                      ? 'الدخول مخصص للمستخدمين المسجلين أو المدعوين فقط.'
                      : 'Access is limited to registered or administrator-invited users.'}
                  </p>
                )}
              </>
            )}

            {/* ---------- MODE: FIRST-TIME ACTIVATION ---------- */}
            {mode === 'activate' && (
              <>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={switchToLogin}
                    className="inline-flex items-center gap-1.5 text-xs font-medium hover:underline cursor-pointer mb-1"
                    style={{ color: 'var(--ar-text-muted)' }}
                  >
                    <BackArrow className="w-3.5 h-3.5" />
                    <span>{isAr ? 'العودة إلى تسجيل الدخول' : 'Back to Sign In'}</span>
                  </button>
                  <h1 className="font-display text-2xl leading-tight">
                    {isAr ? 'تفعيل حسابك' : 'Activate your account'}
                  </h1>
                  <span className="ar-accent-stripe" />
                </div>

                {inspectingInvite ? (
                  <div className="py-10 flex flex-col items-center gap-3 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                    <Loader2 className="w-6 h-6 animate-spin" style={{ color: 'var(--ar-primary)' }} />
                    <span>{isAr ? 'جاري التحقق من رابط الدعوة...' : 'Verifying invitation link...'}</span>
                  </div>
                ) : !inviteInfo?.valid ? (
                  <div className="space-y-4">
                    <div
                      className="rounded-lg px-4 py-3 text-xs flex items-start gap-2.5 border"
                      style={{
                        backgroundColor: 'var(--ar-danger-soft)',
                        borderColor: 'var(--ar-danger)',
                        color: 'var(--ar-danger)',
                      }}
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{inviteErrorMessage(inviteInfo?.reason)}</span>
                    </div>
                    <button
                      type="button"
                      onClick={switchToLogin}
                      className="ar-btn-primary w-full min-h-[44px] rounded-lg text-sm cursor-pointer"
                    >
                      {isAr ? 'الذهاب لتسجيل الدخول' : 'Go to Sign In'}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-5">
                    {/* Invitation summary */}
                    <div
                      className="rounded-xl p-4 border space-y-2 text-xs"
                      style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'مرحباً' : 'Invited user'}</span>
                        <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>{inviteInfo.name}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'البريد الإلكتروني' : 'Email'}</span>
                        <span className="font-mono font-medium" style={{ color: 'var(--ar-text)' }}>{inviteInfo.email}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الدور المعين' : 'Assigned Role'}</span>
                        <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>{inviteInfo.role}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1" style={{ color: 'var(--ar-text-muted)' }}>
                          <Building2 className="w-3.5 h-3.5" />
                          <span>{isAr ? 'مساحة العمل' : 'Workspace'}</span>
                        </span>
                        <span className="font-medium" style={{ color: 'var(--ar-text)' }}>{inviteInfo.workspaceName}</span>
                      </div>
                    </div>

                    {error && (
                      <div
                        role="alert"
                        className="rounded-lg px-3.5 py-2.5 text-xs flex items-start gap-2 border"
                        style={{
                          backgroundColor: 'var(--ar-danger-soft)',
                          borderColor: 'var(--ar-danger)',
                          color: 'var(--ar-danger)',
                        }}
                      >
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{error}</span>
                      </div>
                    )}

                    {/* Option A: Google Sign-In */}
                    {(inviteInfo.googleConfigured ?? true) && (
                      <div className="space-y-2">
                        <button
                          type="button"
                          disabled={submitting || googleSubmitting}
                          onClick={handleActivateGoogle}
                          className="ar-btn-secondary w-full min-h-[44px] rounded-lg py-2.5 px-4 text-sm flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-50"
                        >
                          {googleSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <GoogleIcon />}
                          <span>{isAr ? 'التفعيل والمتابعة باستخدام Google' : 'Activate with Google'}</span>
                        </button>
                        <p className="text-[11px] text-center" style={{ color: 'var(--ar-text-muted)' }}>
                          {isAr
                            ? 'يجب أن يطابق بريد Google نفس البريد المدعو أعلاه.'
                            : 'Must match the exact invited email address above.'}
                        </p>
                      </div>
                    )}

                    <div className="flex items-center gap-3">
                      <div className="h-px flex-1" style={{ backgroundColor: 'var(--ar-border)' }} />
                      <span className="text-[11px] font-medium uppercase" style={{ color: 'var(--ar-text-muted)' }}>
                        {isAr ? 'أو أنشئ كلمة مرور' : 'OR CREATE A PASSWORD'}
                      </span>
                      <div className="h-px flex-1" style={{ backgroundColor: 'var(--ar-border)' }} />
                    </div>

                    {/* Option B: Create Password */}
                    <form onSubmit={handleActivatePassword} className="space-y-3.5">
                      <div>
                        <label className="block text-xs font-semibold mb-1.5">
                          {isAr ? 'كلمة مرور جديدة' : 'Create Password'}
                        </label>
                        <div className="relative">
                          <input
                            required
                            type={showActivatePw ? 'text' : 'password'}
                            autoComplete="new-password"
                            minLength={8}
                            maxLength={128}
                            value={activatePassword}
                            onChange={(e) => setActivatePassword(e.target.value)}
                            placeholder="••••••••••••"
                            className="ar-input w-full rounded-lg ps-3.5 pe-11 py-2.5 text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowActivatePw((v) => !v)}
                            className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1.5 opacity-70 hover:opacity-100 cursor-pointer"
                            style={{ color: 'var(--ar-text-muted)' }}
                          >
                            {showActivatePw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                        {activatePassword && (
                          <div className="mt-2 space-y-1">
                            <div className="grid grid-cols-4 gap-1">
                              {[1, 2, 3, 4].map((idx) => (
                                <div
                                  key={idx}
                                  className="h-1 rounded-full transition-colors"
                                  style={{
                                    backgroundColor:
                                      idx <= activeStrength.score ? activeStrength.color : 'var(--ar-border)',
                                  }}
                                />
                              ))}
                            </div>
                            <p className="text-[11px] font-medium" style={{ color: activeStrength.color }}>
                              {isAr ? activeStrength.labelAr : activeStrength.labelEn}
                            </p>
                          </div>
                        )}
                      </div>

                      <div>
                        <label className="block text-xs font-semibold mb-1.5">
                          {isAr ? 'تأكيد كلمة المرور' : 'Confirm Password'}
                        </label>
                        <div className="relative">
                          <input
                            required
                            type={showActivateConfirm ? 'text' : 'password'}
                            autoComplete="new-password"
                            minLength={8}
                            maxLength={128}
                            value={activateConfirm}
                            onChange={(e) => setActivateConfirm(e.target.value)}
                            placeholder="••••••••••••"
                            className="ar-input w-full rounded-lg ps-3.5 pe-11 py-2.5 text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => setShowActivateConfirm((v) => !v)}
                            className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1.5 opacity-70 hover:opacity-100 cursor-pointer"
                            style={{ color: 'var(--ar-text-muted)' }}
                          >
                            {showActivateConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      <button
                        type="submit"
                        disabled={submitting || googleSubmitting}
                        className="ar-btn-primary w-full min-h-[44px] rounded-lg py-2.5 text-sm flex items-center justify-center gap-2 cursor-pointer"
                      >
                        {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                        <span>{isAr ? 'تفعيل الحساب والدخول' : 'Activate Account & Continue'}</span>
                      </button>
                    </form>
                  </div>
                )}
              </>
            )}

            {/* ---------- MODE: FORGOT PASSWORD ---------- */}
            {mode === 'forgot' && (
              <>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={switchToLogin}
                    className="inline-flex items-center gap-1.5 text-xs font-medium hover:underline cursor-pointer mb-1"
                    style={{ color: 'var(--ar-text-muted)' }}
                  >
                    <BackArrow className="w-3.5 h-3.5" />
                    <span>{isAr ? 'العودة إلى تسجيل الدخول' : 'Back to Sign In'}</span>
                  </button>
                  <div className="flex items-center gap-2.5">
                    <KeyRound className="w-5 h-5" style={{ color: 'var(--ar-accent)' }} />
                    <h1 className="font-display text-2xl leading-tight">
                      {isAr ? 'استعادة كلمة المرور' : 'Reset password'}
                    </h1>
                  </div>
                  <span className="ar-accent-stripe" />
                </div>

                {error && (
                  <div
                    role="alert"
                    className="rounded-lg px-3.5 py-2.5 text-xs flex items-start gap-2 border"
                    style={{
                      backgroundColor: 'var(--ar-danger-soft)',
                      borderColor: 'var(--ar-danger)',
                      color: 'var(--ar-danger)',
                    }}
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                {notice && (
                  <div
                    className="rounded-lg px-3.5 py-2.5 text-xs flex items-start gap-2 border"
                    style={{
                      backgroundColor: 'var(--ar-info-soft)',
                      borderColor: 'var(--ar-info)',
                      color: 'var(--ar-info)',
                    }}
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{notice}</span>
                  </div>
                )}

                {forgotStep === 'request' && (
                  <form onSubmit={handleRecoveryRequest} className="space-y-4">
                    {providers && !providers.emailDeliveryConfigured && !providers.smsDeliveryConfigured && (
                      <div
                        className="rounded-lg px-3.5 py-2.5 text-xs flex items-start gap-2 border"
                        style={{
                          backgroundColor: 'var(--ar-warning-soft, rgba(244, 183, 49, 0.14))',
                          borderColor: 'var(--ar-warning, #A86A00)',
                          color: 'var(--ar-warning, #A86A00)',
                        }}
                      >
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>
                          {isAr
                            ? 'تنبيه: مزود البريد الإلكتروني (SMTP / Resend / SendGrid) ومزود SMS غير مضبوطين على الخادم حالياً، لذلك لن تصل رموز التحقق حتى يتم ضبط مفاتيح الإرسال في البيئة.'
                            : 'Email (SMTP / Resend / SendGrid) and SMS (Twilio) delivery providers are not configured on this server yet, so verification codes cannot be sent until configured.'}
                        </span>
                      </div>
                    )}
                    <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr
                        ? 'أدخل بريدك الإلكتروني أو رقم الجوال الموثق لإرسال رمز تحقق من 6 أرقام صالح لمدة 5 دقائق.'
                        : 'Enter your registered email address or verified mobile number to receive a 6-digit recovery code.'}
                    </p>
                    <div>
                      <label className="block text-xs font-semibold mb-1.5">
                        {isAr ? 'البريد الإلكتروني أو رقم الجوال' : 'Email or Verified Mobile'}
                      </label>
                      <input
                        required
                        type="text"
                        value={recoveryIdentifier}
                        onChange={(e) => setRecoveryIdentifier(e.target.value)}
                        placeholder={isAr ? 'name@company.com أو +2010...' : 'name@company.com or +2010...'}
                        className="ar-input w-full rounded-lg px-3.5 py-2.5 text-sm"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="ar-btn-primary w-full min-h-[44px] rounded-lg py-2.5 text-sm flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{isAr ? 'إرسال رمز التحقق' : 'Send Verification Code'}</span>
                    </button>
                  </form>
                )}

                {forgotStep === 'verify' && (
                  <form onSubmit={handleRecoveryVerify} className="space-y-4">
                    <div>
                      <label className="block text-xs font-semibold mb-1.5">
                        {isAr ? 'رمز التحقق (6 أرقام)' : '6-Digit Verification Code'}
                      </label>
                      <input
                        required
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={recoveryCode}
                        onChange={(e) => setRecoveryCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="000000"
                        className="ar-input w-full rounded-lg px-3.5 py-3 text-center font-mono text-xl tracking-[0.4em]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={submitting || recoveryCode.length !== 6}
                      className="ar-btn-primary w-full min-h-[44px] rounded-lg py-2.5 text-sm flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{isAr ? 'تحقق من الرمز' : 'Verify Code'}</span>
                    </button>
                    <div className="flex items-center justify-between text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setForgotStep('request');
                          setError(null);
                        }}
                        className="hover:underline cursor-pointer"
                        style={{ color: 'var(--ar-text-muted)' }}
                      >
                        {isAr ? 'تغيير البريد أو الرقم' : 'Change email/mobile'}
                      </button>
                      <button
                        type="button"
                        disabled={resendCooldown > 0 || submitting}
                        onClick={handleResendRecovery}
                        className="font-medium hover:underline cursor-pointer disabled:opacity-50"
                        style={{ color: 'var(--ar-accent)' }}
                      >
                        {resendCooldown > 0
                          ? isAr
                            ? `إعادة الإرسال (${resendCooldown}ث)`
                            : `Resend in ${resendCooldown}s`
                          : isAr
                            ? 'إعادة إرسال الرمز'
                            : 'Resend code'}
                      </button>
                    </div>
                  </form>
                )}

                {forgotStep === 'reset' && (
                  <form onSubmit={handleRecoveryReset} className="space-y-4">
                    <div>
                      <label className="block text-xs font-semibold mb-1.5">
                        {isAr ? 'كلمة المرور الجديدة' : 'New Password'}
                      </label>
                      <div className="relative">
                        <input
                          required
                          type={showResetPw ? 'text' : 'password'}
                          autoComplete="new-password"
                          minLength={8}
                          maxLength={128}
                          value={resetNewPw}
                          onChange={(e) => setResetNewPw(e.target.value)}
                          placeholder="••••••••••••"
                          className="ar-input w-full rounded-lg ps-3.5 pe-11 py-2.5 text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => setShowResetPw((v) => !v)}
                          className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1.5 opacity-70 hover:opacity-100 cursor-pointer"
                          style={{ color: 'var(--ar-text-muted)' }}
                        >
                          {showResetPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                      {resetNewPw && (
                        <div className="mt-2 space-y-1">
                          <div className="grid grid-cols-4 gap-1">
                            {[1, 2, 3, 4].map((idx) => (
                              <div
                                key={idx}
                                className="h-1 rounded-full"
                                style={{
                                  backgroundColor:
                                    idx <= activeStrength.score ? activeStrength.color : 'var(--ar-border)',
                                }}
                              />
                            ))}
                          </div>
                          <p className="text-[11px] font-medium" style={{ color: activeStrength.color }}>
                            {isAr ? activeStrength.labelAr : activeStrength.labelEn}
                          </p>
                        </div>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-semibold mb-1.5">
                        {isAr ? 'تأكيد كلمة المرور الجديدة' : 'Confirm New Password'}
                      </label>
                      <input
                        required
                        type={showResetPw ? 'text' : 'password'}
                        autoComplete="new-password"
                        minLength={8}
                        maxLength={128}
                        value={resetConfirmPw}
                        onChange={(e) => setResetConfirmPw(e.target.value)}
                        placeholder="••••••••••••"
                        className="ar-input w-full rounded-lg px-3.5 py-2.5 text-sm"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="ar-btn-primary w-full min-h-[44px] rounded-lg py-2.5 text-sm flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{isAr ? 'حفظ كلمة المرور والدخول' : 'Save Password & Sign In'}</span>
                    </button>
                  </form>
                )}
              </>
            )}
          </div>
          <nav
            aria-label={isAr ? 'روابط عامة' : 'Public links'}
            className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs"
            style={{ color: 'var(--ar-text-muted)' }}
          >
            <a href="/" className="hover:underline">
              {isAr ? 'الصفحة الرئيسية' : 'Home'}
            </a>
            <span aria-hidden="true">·</span>
            <a href="/privacy" className="hover:underline">
              {isAr ? 'سياسة الخصوصية' : 'Privacy Policy'}
            </a>
            <span aria-hidden="true">·</span>
            <a href="/terms" className="hover:underline">
              {isAr ? 'شروط الخدمة' : 'Terms of Service'}
            </a>
          </nav>
        </div>
      </main>
    </div>
  );
}
