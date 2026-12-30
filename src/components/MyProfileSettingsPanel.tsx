import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertCircle,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  Mail,
  Shield,
  Smartphone,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import type { AuthProviderType, AuthenticatedContext, HierarchyRole, RoleName, Tenant } from '../types.ts';
import { api } from '../lib/api.ts';
import { formatGoogleAuthError, signInWithGoogleIdentity } from '../lib/firebase.ts';
import type { Lang } from '../lib/i18n.ts';
import { Avatar } from './Avatar.tsx';
import {
  formatBytesShort,
  isSupportedImageFile,
  optimizeImageFile,
  type OptimizedImageResult,
} from '../lib/imageOptimizer.ts';

interface MyProfileSettingsPanelProps {
  currentUser: AuthenticatedContext | null;
  tenant: Tenant;
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onUserUpdated?: (user: Partial<AuthenticatedContext>) => void;
  onRequireRelogin?: () => void;
}

const ROLE_COLORS: Record<RoleName, { bg: string; text: string; border: string }> = {
  Owner: { bg: 'rgba(244, 183, 49, 0.18)', text: '#1C1B2E', border: 'rgba(28, 27, 46, 0.45)' },
  Admin: { bg: 'rgba(232, 67, 46, 0.12)', text: '#C8321E', border: 'rgba(232, 67, 46, 0.35)' },
  Manager: { bg: 'rgba(42, 79, 168, 0.12)', text: '#2A4FA8', border: 'rgba(42, 79, 168, 0.3)' },
  Agent: { bg: 'rgba(168, 106, 0, 0.14)', text: '#A86A00', border: 'rgba(168, 106, 0, 0.32)' },
  Viewer: { bg: 'rgba(118, 114, 138, 0.14)', text: '#4B4A60', border: 'rgba(118, 114, 138, 0.32)' },
};

const HIERARCHY_ROLE_META: Record<HierarchyRole, { en: string; ar: string; bg: string; text: string; border: string }> = {
  root_owner: { en: 'Root Owner', ar: 'المالك الرئيسي', bg: 'rgba(244, 183, 49, 0.2)', text: '#1C1B2E', border: 'rgba(28, 27, 46, 0.5)' },
  owner_admin: { en: 'Owner Admin', ar: 'أدمن المالك', bg: 'rgba(232, 67, 46, 0.12)', text: '#C8321E', border: 'rgba(232, 67, 46, 0.35)' },
  business_admin: { en: 'Business Admin', ar: 'أدمن الشركة', bg: 'rgba(168, 106, 0, 0.14)', text: '#A86A00', border: 'rgba(168, 106, 0, 0.32)' },
  editor: { en: 'Editor', ar: 'محرر', bg: 'rgba(118, 114, 138, 0.14)', text: '#4B4A60', border: 'rgba(118, 114, 138, 0.32)' },
};

const MAX_RAW_PICK_BYTES = 100 * 1024 * 1024; // 100 MB (auto-optimized down to <350 KB before upload)

export function MyProfileSettingsPanel({
  currentUser,
  tenant,
  lang,
  onToast,
  onUserUpdated,
  onRequireRelogin,
}: MyProfileSettingsPanelProps) {
  const isAr = lang === 'ar';
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Profile Info State
  const [name, setName] = useState(currentUser?.name || '');
  const [isSavingName, setIsSavingName] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);

  // Avatar State
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [avatarStats, setAvatarStats] = useState<OptimizedImageResult | null>(null);
  const [isOptimizingAvatar, setIsOptimizingAvatar] = useState(false);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const [isRemovingAvatar, setIsRemovingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);

  // Password Change State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  // Mobile Verification & Auth Methods State
  const [authProviders, setAuthProviders] = useState<AuthProviderType[]>([]);
  const [smsConfigured, setSmsConfigured] = useState(false);
  const [phoneInput, setPhoneInput] = useState(currentUser?.phone || '');
  const [phoneVerified, setPhoneVerified] = useState(Boolean(currentUser?.phoneVerified));
  const [phoneCodeSent, setPhoneCodeSent] = useState(false);
  const [phoneOtp, setPhoneOtp] = useState('');
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [linkingGoogle, setLinkingGoogle] = useState(false);

  // Sync state if currentUser changes from parent
  useEffect(() => {
    if (currentUser?.name) {
      setName(currentUser.name);
    }
    if (currentUser?.phone !== undefined) {
      setPhoneInput(currentUser.phone || '');
    }
    if (currentUser?.phoneVerified !== undefined) {
      setPhoneVerified(Boolean(currentUser.phoneVerified));
    }
  }, [currentUser?.name, currentUser?.phone, currentUser?.phoneVerified]);

  useEffect(() => {
    api
      .getMyProfile()
      .then((res) => {
        if (Array.isArray(res.authProviders)) setAuthProviders(res.authProviders);
        if (typeof res.smsConfigured === 'boolean') setSmsConfigured(res.smsConfigured);
        if (res.user.phone !== undefined) setPhoneInput(res.user.phone || '');
        if (res.user.phoneVerified !== undefined) setPhoneVerified(Boolean(res.user.phoneVerified));
      })
      .catch(() => undefined);
  }, []);

  async function handleRequestPhoneOtp(e: FormEvent) {
    e.preventDefault();
    setPhoneError(null);
    if (!phoneInput.trim()) {
      setPhoneError(isAr ? 'أدخل رقم الجوال مع رمز الدولة.' : 'Enter your mobile number with country code.');
      return;
    }
    setPhoneBusy(true);
    try {
      const res = await api.requestPhoneVerification(phoneInput.trim());
      setPhoneInput(res.phone);
      setPhoneVerified(false);
      setPhoneCodeSent(true);
      onToast(
        isAr
          ? 'تم إرسال رمز التحقق عبر رسالة SMS.'
          : 'Verification code sent via SMS.'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to send SMS verification code.';
      setPhoneError(msg);
      onToast(msg, 'err');
    } finally {
      setPhoneBusy(false);
    }
  }

  async function handleVerifyPhoneOtp(e: FormEvent) {
    e.preventDefault();
    setPhoneError(null);
    if (!/^\d{6}$/.test(phoneOtp.trim())) {
      setPhoneError(isAr ? 'أدخل الرمز المكون من 6 أرقام.' : 'Enter the 6-digit verification code.');
      return;
    }
    setPhoneBusy(true);
    try {
      const res = await api.verifyPhoneCode(phoneOtp.trim());
      setPhoneVerified(true);
      setPhoneCodeSent(false);
      setPhoneOtp('');
      onUserUpdated?.({ phone: res.user.phone, phoneVerified: true });
      onToast(isAr ? 'تم توثيق رقم الجوال بنجاح.' : 'Mobile number verified successfully.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid verification code.';
      setPhoneError(msg);
    } finally {
      setPhoneBusy(false);
    }
  }

  async function handleLinkGoogle() {
    setLinkingGoogle(true);
    try {
      const identity = await signInWithGoogleIdentity(currentUser?.email);
      const res = await api.linkGoogleIdentity(identity.idToken);
      setAuthProviders(res.authProviders);
      onToast(
        isAr
          ? 'تم ربط حساب Google بنجاح.'
          : 'Google account linked successfully.'
      );
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return;
      }
      onToast(formatGoogleAuthError(err, lang), 'err');
    } finally {
      setLinkingGoogle(false);
    }
  }

  // Handle avatar file selection — accepts any dimension/size and optimizes automatically
  async function handleAvatarFileChange(e: ChangeEvent<HTMLInputElement>) {
    setAvatarError(null);
    const file = e.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!file) return;

    if (!isSupportedImageFile(file)) {
      setAvatarError(
        isAr
          ? 'الملف المختار ليس صورة مدعومة. يرجى اختيار أي ملف صورة (JPG / PNG / WebP / GIF / BMP / AVIF / SVG).'
          : 'The selected file is not a supported image. Please pick any image file (JPG, PNG, WebP, GIF, BMP, AVIF, or SVG).'
      );
      return;
    }

    if (file.size > MAX_RAW_PICK_BYTES) {
      setAvatarError(
        isAr
          ? 'حجم الملف كبير جداً (أكثر من 100 ميجابايت).'
          : 'Image file is too large (over 100 MB).'
      );
      return;
    }

    setIsOptimizingAvatar(true);
    try {
      const optimized = await optimizeImageFile(file, {
        mode: 'avatar',
        maxWidth: 512,
        maxHeight: 512,
        targetMaxBytes: 350 * 1024,
        initialQuality: 0.88,
      });
      setAvatarPreview(optimized.dataUrl);
      setAvatarStats(optimized);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'HEIC_UNSUPPORTED') {
        setAvatarError(
          isAr
            ? 'المتصفح الحالي لا يدعم فك ضغط صور HEIC مباشرةً. يرجى تحويلها إلى JPG/PNG أو اختيارها من متصفح Safari.'
            : 'This browser cannot decode HEIC images directly. Please convert it to JPG/PNG or upload from Safari.'
        );
      } else {
        setAvatarError(
          isAr
            ? 'تعذّر تحسين الصورة المختارة. جرّب صورة أخرى أو صيغة JPG/PNG.'
            : 'Could not optimize the selected image. Please try another photo or JPG/PNG format.'
        );
      }
      setAvatarPreview(null);
      setAvatarStats(null);
    } finally {
      setIsOptimizingAvatar(false);
    }
  }

  function handleCancelAvatarPreview() {
    setAvatarPreview(null);
    setAvatarStats(null);
    setAvatarError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  async function handleSaveAvatar() {
    if (!avatarPreview) return;
    setIsUploadingAvatar(true);
    setAvatarError(null);
    try {
      const res = await api.uploadMyAvatar(avatarPreview);
      onUserUpdated?.({ avatarUrl: res.avatarUrl });
      setAvatarPreview(null);
      setAvatarStats(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      onToast(isAr ? 'تم تحديث الصورة الشخصية بنجاح.' : 'Profile picture updated successfully.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to upload profile picture.';
      setAvatarError(msg);
      onToast(msg, 'err');
    } finally {
      setIsUploadingAvatar(false);
    }
  }

  async function handleRemoveAvatar() {
    if (!currentUser?.avatarUrl) return;
    setIsRemovingAvatar(true);
    setAvatarError(null);
    try {
      await api.deleteMyAvatar();
      onUserUpdated?.({ avatarUrl: undefined });
      setAvatarPreview(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      onToast(isAr ? 'تمت إزالة الصورة الشخصية.' : 'Profile picture removed.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to remove profile picture.';
      setAvatarError(msg);
      onToast(msg, 'err');
    } finally {
      setIsRemovingAvatar(false);
    }
  }

  async function handleSaveName(e: FormEvent) {
    e.preventDefault();
    setNameError(null);
    const trimmed = name.trim();
    if (trimmed.length < 2 || trimmed.length > 80) {
      setNameError(
        isAr
          ? 'يجب أن يكون الاسم بين حرفين و80 حرفاً.'
          : 'Name must be between 2 and 80 characters long.'
      );
      return;
    }
    if (trimmed === currentUser?.name) return;

    setIsSavingName(true);
    try {
      const res = await api.updateMyProfile({ name: trimmed });
      onUserUpdated?.({ name: res.user.name });
      onToast(isAr ? 'تم حفظ التعديلات بنجاح.' : 'Profile changes saved successfully.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update profile.';
      setNameError(msg);
      onToast(msg, 'err');
    } finally {
      setIsSavingName(false);
    }
  }

  function handleResetName() {
    setName(currentUser?.name || '');
    setNameError(null);
  }

  const hasPassword = authProviders.includes('password') || currentUser?.passwordSet !== false;

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);

    if (hasPassword && !currentPassword) {
      setPasswordError(isAr ? 'يرجى إدخال كلمة المرور الحالية.' : 'Please enter your current password.');
      return;
    }
    if (!newPassword) {
      setPasswordError(isAr ? 'يرجى إدخال كلمة المرور الجديدة.' : 'Please enter your new password.');
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError(
        isAr
          ? 'يجب أن تتكون كلمة المرور الجديدة من 8 أحرف على الأقل.'
          : 'New password must be at least 8 characters long.'
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError(
        isAr
          ? 'كلمة المرور الجديدة وتأكيدها غير متطابقين.'
          : 'New password and confirmation do not match.'
      );
      return;
    }

    setIsChangingPassword(true);
    try {
      const res = await api.changeMyPassword({
        currentPassword: hasPassword ? currentPassword : '',
        newPassword,
        confirmPassword,
      });

      setPasswordSuccess(
        isAr
          ? 'تم تغيير كلمة المرور بنجاح! تم إنهاء كافة الجلسات النشطة، جاري التحويل لتسجيل الدخول مجدداً...'
          : 'Password changed successfully! All active sessions have been revoked. Redirecting to sign in again...'
      );
      onToast(
        isAr
          ? 'تم تحديث كلمة المرور. يرجى تسجيل الدخول مجدداً.'
          : 'Password updated. Please sign in again with your new credentials.'
      );

      // Clear inputs
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setAuthProviders((prev) => (prev.includes('password') ? prev : [...prev, 'password']));
      onUserUpdated?.({ passwordSet: true });

      // Prompt re-login after a short pause so user sees confirmation
      if (res.requireRelogin && onRequireRelogin) {
        setTimeout(() => {
          onRequireRelogin();
        }, 1500);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update password.';
      setPasswordError(msg);
      onToast(msg, 'err');
    } finally {
      setIsChangingPassword(false);
    }
  }

  const hierarchyMeta = currentUser?.hierarchyRole ? HIERARCHY_ROLE_META[currentUser.hierarchyRole] : undefined;
  const fallbackRoleStyle = ROLE_COLORS[currentUser?.role || 'Viewer'] || ROLE_COLORS.Viewer;
  const roleStyle = hierarchyMeta
    ? { bg: hierarchyMeta.bg, text: hierarchyMeta.text, border: hierarchyMeta.border }
    : fallbackRoleStyle;
  const displayRoleLabel = hierarchyMeta
    ? isAr
      ? hierarchyMeta.ar
      : hierarchyMeta.en
    : currentUser?.role || 'Viewer';
  const isNameChanged = name.trim() !== (currentUser?.name || '').trim();
  const createdDateStr = currentUser?.createdAt
    ? new Date(currentUser.createdAt).toLocaleDateString(isAr ? 'ar-EG' : 'en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : null;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div
        className="rounded-xl border p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex items-center gap-4">
          <div
            className="w-12 h-12 rounded-xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary)' }}
          >
            <User className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-base font-semibold" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'الملف الشخصي والحساب' : 'My Profile & Account'}
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'إدارة معلومات حسابك الشخصي، صورتك، وتحديث كلمة المرور الخاصة بك'
                : 'Manage your personal profile information, avatar photo, and credentials'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <span
            className="px-2.5 py-1 rounded-full text-xs font-semibold border flex items-center gap-1.5"
            style={{
              backgroundColor: roleStyle.bg,
              color: roleStyle.text,
              borderColor: roleStyle.border,
            }}
          >
            <Shield className="w-3.5 h-3.5" />
            <span>{displayRoleLabel}</span>
          </span>
          <span
            className="px-2.5 py-1 rounded-full text-xs font-medium border flex items-center gap-1.5"
            style={{
              backgroundColor: 'var(--ar-surface-muted)',
              color: 'var(--ar-text-secondary)',
              borderColor: 'var(--ar-border)',
            }}
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>{tenant.name}</span>
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Avatar & Account Meta (1 col) */}
        <div className="space-y-6">
          {/* Profile Picture Card */}
          <div
            className="rounded-xl border p-5 space-y-4"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <h3 className="text-sm font-semibold flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
                <User className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
                <span>{isAr ? 'صورة الملف الشخصي' : 'Profile Picture'}</span>
              </h3>
              {avatarPreview && (
                <span className="text-[11px] font-medium px-2 py-0.5 rounded" style={{ backgroundColor: 'var(--ar-warning-soft)', color: 'var(--ar-warning)' }}>
                  {isAr ? 'معاينة قبل الحفظ' : 'Preview'}
                </span>
              )}
            </div>

            {avatarError && (
              <div
                className="p-3 rounded-lg text-xs flex items-start gap-2 border"
                style={{
                  backgroundColor: 'var(--ar-danger-soft)',
                  borderColor: 'rgba(239, 68, 68, 0.3)',
                  color: 'var(--ar-danger)',
                }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{avatarError}</span>
              </div>
            )}

            <div className="flex flex-col items-center justify-center py-2 space-y-3">
              <div className="relative group">
                <Avatar
                  name={currentUser?.name || 'User'}
                  src={avatarPreview || currentUser?.avatarUrl}
                  size="xl"
                  className="shadow-sm border-2 ring-4 ring-offset-2"
                />
              </div>

              <div className="text-center">
                <p className="text-xs font-medium" style={{ color: 'var(--ar-text)' }}>
                  {currentUser?.name}
                </p>
                <p className="text-[11px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'أي مقاس أو حجم — يتم التحسين والقص التلقائي قبل الرفع'
                    : 'Any size or resolution — auto-cropped & optimized automatically'}
                </p>
                {avatarStats && (
                  <p className="text-[11px] mt-1 font-mono" style={{ color: 'var(--ar-success, #059669)' }}>
                    {formatBytesShort(avatarStats.originalBytes)} ({avatarStats.originalWidth}×{avatarStats.originalHeight}) →{' '}
                    {formatBytesShort(avatarStats.optimizedBytes)} ({avatarStats.width}×{avatarStats.height})
                  </p>
                )}
              </div>

              {/* Hidden File Input */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,.heic,.heif,.avif,.webp,.jfif,.bmp,.svg,.tif,.tiff"
                className="hidden"
                onChange={handleAvatarFileChange}
              />

              {/* Action Buttons */}
              {avatarPreview ? (
                <div className="flex items-center gap-2 w-full pt-2">
                  <button
                    type="button"
                    disabled={isUploadingAvatar}
                    onClick={handleSaveAvatar}
                    className="ar-btn-primary flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {isUploadingAvatar ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    <span>{isAr ? 'حفظ الصورة' : 'Save Photo'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isUploadingAvatar}
                    onClick={handleCancelAvatarPreview}
                    className="flex items-center justify-center gap-1 py-2 px-3 rounded-lg text-xs font-medium border cursor-pointer hover:opacity-90 disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--ar-surface-muted)',
                      borderColor: 'var(--ar-border)',
                      color: 'var(--ar-text-secondary)',
                    }}
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>{isAr ? 'إلغاء' : 'Cancel'}</span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-center gap-2 w-full pt-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isOptimizingAvatar || isUploadingAvatar || isRemovingAvatar}
                    className="ar-btn-primary flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {isOptimizingAvatar ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                    <span>
                      {isOptimizingAvatar
                        ? isAr
                          ? 'جاري التحسين...'
                          : 'Optimizing...'
                        : currentUser?.avatarUrl
                          ? isAr
                            ? 'تغيير الصورة'
                            : 'Change Photo'
                          : isAr
                            ? 'رفع صورة'
                            : 'Upload Photo'}
                    </span>
                  </button>

                  {currentUser?.avatarUrl && (
                    <button
                      type="button"
                      disabled={isUploadingAvatar || isRemovingAvatar}
                      onClick={handleRemoveAvatar}
                      className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-medium border cursor-pointer hover:opacity-90 disabled:opacity-50 transition-colors"
                      style={{
                        backgroundColor: 'var(--ar-danger-soft)',
                        borderColor: 'rgba(239, 68, 68, 0.25)',
                        color: 'var(--ar-danger)',
                      }}
                      title={isAr ? 'إزالة الصورة الحالية' : 'Remove current photo'}
                    >
                      {isRemovingAvatar ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                      <span>{isAr ? 'إزالة' : 'Remove'}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Account Snapshot Card */}
          <div
            className="rounded-xl border p-5 space-y-3"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'معلومات الحساب' : 'Account Details'}
            </h3>

            <div className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between py-1.5 border-b" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                <span className="flex items-center gap-1.5" style={{ color: 'var(--ar-text-muted)' }}>
                  <Shield className="w-3.5 h-3.5" />
                  <span>{isAr ? 'الدور في النظام' : 'Role'}</span>
                </span>
                <span className="font-semibold" style={{ color: roleStyle.text }}>
                  {displayRoleLabel}
                </span>
              </div>

              <div className="flex items-center justify-between py-1.5 border-b" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                <span className="flex items-center gap-1.5" style={{ color: 'var(--ar-text-muted)' }}>
                  <Building2 className="w-3.5 h-3.5" />
                  <span>{isAr ? 'الشركة الحالية' : 'Active Workspace'}</span>
                </span>
                <span className="font-medium truncate max-w-[150px]" style={{ color: 'var(--ar-text)' }}>
                  {tenant.name}
                </span>
              </div>

              {createdDateStr && (
                <div className="flex items-center justify-between py-1.5 border-b" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  <span className="flex items-center gap-1.5" style={{ color: 'var(--ar-text-muted)' }}>
                    <Calendar className="w-3.5 h-3.5" />
                    <span>{isAr ? 'تاريخ الإنشاء' : 'Member Since'}</span>
                  </span>
                  <span className="font-medium" style={{ color: 'var(--ar-text)' }}>
                    {createdDateStr}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between py-1.5">
                <span className="flex items-center gap-1.5" style={{ color: 'var(--ar-text-muted)' }}>
                  <Lock className="w-3.5 h-3.5" />
                  <span>{isAr ? 'حالة الحساب' : 'Status'}</span>
                </span>
                <span className="px-2 py-0.5 rounded text-[11px] font-semibold" style={{ backgroundColor: 'var(--ar-success-soft)', color: 'var(--ar-success)' }}>
                  {isAr ? 'نشط' : 'Active'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Right Columns: Personal Info & Password Forms (2 cols) */}
        <div className="lg:col-span-2 space-y-6">
          {/* Card: Personal Information */}
          <div
            className="rounded-xl border p-5 space-y-4"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div>
                <h3 className="text-sm font-semibold flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
                  <User className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
                  <span>{isAr ? 'البيانات الشخصية' : 'Personal Information'}</span>
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'تعديل اسمك المعروض في النظام' : 'Update your display name across the platform'}
                </p>
              </div>
            </div>

            {nameError && (
              <div
                className="p-3 rounded-lg text-xs flex items-start gap-2 border"
                style={{
                  backgroundColor: 'var(--ar-danger-soft)',
                  borderColor: 'rgba(239, 68, 68, 0.3)',
                  color: 'var(--ar-danger)',
                }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{nameError}</span>
              </div>
            )}

            <form onSubmit={handleSaveName} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'الاسم الكامل' : 'Full Name'}
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setNameError(null);
                  }}
                  minLength={2}
                  maxLength={80}
                  required
                  placeholder={isAr ? 'أدخل اسمك الكامل...' : 'Enter your full name...'}
                  className="ar-input w-full px-3.5 py-2.5 rounded-lg text-sm border focus:outline-none focus:ring-2 focus:ring-[var(--ar-primary)]"
                  style={{
                    backgroundColor: 'var(--ar-bg)',
                    borderColor: 'var(--ar-border)',
                    color: 'var(--ar-text)',
                  }}
                />
                <p className="text-[11px] mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'يظهر هذا الاسم لزملائك في الفريق وعند إرسال رسائل أو تسجيل ملاحظات.'
                    : 'This name appears to team members and on messages or audit entries.'}
                </p>
              </div>

              {/* Read-Only Email */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'البريد الإلكتروني' : 'Email Address'}
                  </label>
                  <span className="text-[11px] flex items-center gap-1 font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                    <Lock className="w-3 h-3" />
                    <span>{isAr ? 'غير قابل للتعديل' : 'Read-only'}</span>
                  </span>
                </div>
                <div className="relative">
                  <input
                    type="email"
                    value={currentUser?.email || ''}
                    disabled
                    readOnly
                    className="w-full px-3.5 py-2.5 rounded-lg text-sm border cursor-not-allowed opacity-80"
                    style={{
                      backgroundColor: 'var(--ar-surface-muted)',
                      borderColor: 'var(--ar-border)',
                      color: 'var(--ar-text-secondary)',
                    }}
                  />
                  <Mail
                    className="w-4 h-4 absolute end-3 top-1/2 -translate-y-1/2 opacity-50"
                    style={{ color: 'var(--ar-text-muted)' }}
                  />
                </div>
                <p className="text-[11px] mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'البريد الإلكتروني مرتبط بحسابك الأمني ولا يمكن تغييره من هذا القسم.'
                    : 'Email is bound to your secure account identity and cannot be altered here.'}
                </p>
              </div>

              {/* Form Buttons */}
              <div className="flex items-center justify-end gap-2.5 pt-2">
                {isNameChanged && (
                  <button
                    type="button"
                    onClick={handleResetName}
                    disabled={isSavingName}
                    className="px-4 py-2 rounded-lg text-xs font-medium border cursor-pointer hover:opacity-90 disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--ar-surface-muted)',
                      borderColor: 'var(--ar-border)',
                      color: 'var(--ar-text-secondary)',
                    }}
                  >
                    {isAr ? 'إلغاء التغييرات' : 'Reset'}
                  </button>
                )}

                <button
                  type="submit"
                  disabled={isSavingName || !isNameChanged || name.trim().length < 2}
                  className="ar-btn-primary flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {isSavingName ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  <span>{isAr ? 'حفظ التعديلات' : 'Save Changes'}</span>
                </button>
              </div>
            </form>
          </div>

          {/* Card: Change Password */}
          <div
            className="rounded-xl border p-5 space-y-4"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div>
                <h3 className="text-sm font-semibold flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
                  <KeyRound className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
                  <span>
                    {hasPassword
                      ? isAr
                        ? 'تغيير كلمة المرور'
                        : 'Change Password'
                      : isAr
                        ? 'تعيين كلمة مرور للحساب'
                        : 'Set Account Password'}
                  </span>
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {hasPassword
                    ? isAr
                      ? 'تحديث كلمة المرور. سيتم إنهاء كافة الجلسات النشطة لضمان الأمان.'
                      : 'Update your account password. All active sessions will be revoked.'
                    : isAr
                      ? 'تم تفعيل حسابك عبر Google. يمكنك إضافة كلمة مرور للدخول بها مستقبلاً.'
                      : 'Your account was activated with Google. Add a password as an optional backup sign-in method.'}
                </p>
              </div>
            </div>

            {passwordError && (
              <div
                className="p-3 rounded-lg text-xs flex items-start gap-2 border"
                style={{
                  backgroundColor: 'var(--ar-danger-soft)',
                  borderColor: 'rgba(239, 68, 68, 0.3)',
                  color: 'var(--ar-danger)',
                }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{passwordError}</span>
              </div>
            )}

            {passwordSuccess && (
              <div
                className="p-3 rounded-lg text-xs flex items-start gap-2 border"
                style={{
                  backgroundColor: 'var(--ar-success-soft)',
                  borderColor: 'rgba(34, 197, 94, 0.3)',
                  color: 'var(--ar-success)',
                }}
              >
                <Check className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{passwordSuccess}</span>
              </div>
            )}

            <form onSubmit={handleChangePassword} className="space-y-4">
              {/* Current Password (only when password already exists) */}
              {hasPassword && (
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'كلمة المرور الحالية' : 'Current Password'}
                  </label>
                  <div className="relative">
                    <input
                      type={showCurrentPw ? 'text' : 'password'}
                      value={currentPassword}
                      onChange={(e) => {
                        setCurrentPassword(e.target.value);
                        setPasswordError(null);
                      }}
                      required
                      placeholder="••••••••••••"
                      className="ar-input w-full px-3.5 py-2.5 pe-10 rounded-lg text-sm border focus:outline-none focus:ring-2 focus:ring-[var(--ar-primary)]"
                      style={{
                        backgroundColor: 'var(--ar-bg)',
                        borderColor: 'var(--ar-border)',
                        color: 'var(--ar-text)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowCurrentPw((v) => !v)}
                      className="absolute end-3 top-1/2 -translate-y-1/2 text-xs opacity-60 hover:opacity-100 cursor-pointer"
                      style={{ color: 'var(--ar-text-muted)' }}
                      tabIndex={-1}
                    >
                      {showCurrentPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* New Password */}
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'كلمة المرور الجديدة' : 'New Password'}
                  </label>
                  <div className="relative">
                    <input
                      type={showNewPw ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        setPasswordError(null);
                      }}
                      minLength={8}
                      required
                      placeholder="••••••••••••"
                      className="ar-input w-full px-3.5 py-2.5 pe-10 rounded-lg text-sm border focus:outline-none focus:ring-2 focus:ring-[var(--ar-primary)]"
                      style={{
                        backgroundColor: 'var(--ar-bg)',
                        borderColor: 'var(--ar-border)',
                        color: 'var(--ar-text)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPw((v) => !v)}
                      className="absolute end-3 top-1/2 -translate-y-1/2 text-xs opacity-60 hover:opacity-100 cursor-pointer"
                      style={{ color: 'var(--ar-text-muted)' }}
                      tabIndex={-1}
                    >
                      {showNewPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <p className="text-[11px] mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? '8 أحرف على الأقل' : 'Minimum 8 characters'}
                  </p>
                </div>

                {/* Confirm New Password */}
                <div>
                  <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'تأكيد كلمة المرور الجديدة' : 'Confirm New Password'}
                  </label>
                  <div className="relative">
                    <input
                      type={showConfirmPw ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        setPasswordError(null);
                      }}
                      minLength={8}
                      required
                      placeholder="••••••••••••"
                      className="ar-input w-full px-3.5 py-2.5 pe-10 rounded-lg text-sm border focus:outline-none focus:ring-2 focus:ring-[var(--ar-primary)]"
                      style={{
                        backgroundColor: 'var(--ar-bg)',
                        borderColor: 'var(--ar-border)',
                        color: 'var(--ar-text)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPw((v) => !v)}
                      className="absolute end-3 top-1/2 -translate-y-1/2 text-xs opacity-60 hover:opacity-100 cursor-pointer"
                      style={{ color: 'var(--ar-text-muted)' }}
                      tabIndex={-1}
                    >
                      {showConfirmPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {newPassword && confirmPassword && (
                    <p
                      className="text-[11px] mt-1 flex items-center gap-1 font-medium"
                      style={{
                        color:
                          newPassword === confirmPassword
                            ? 'var(--ar-success)'
                            : 'var(--ar-danger)',
                      }}
                    >
                      {newPassword === confirmPassword ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>{isAr ? 'كلمات المرور متطابقة' : 'Passwords match'}</span>
                        </>
                      ) : (
                        <>
                          <X className="w-3 h-3" />
                          <span>{isAr ? 'غير متطابقة' : 'Does not match'}</span>
                        </>
                      )}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-end pt-2">
                <button
                  type="submit"
                  disabled={
                    isChangingPassword ||
                    (hasPassword && !currentPassword) ||
                    !newPassword ||
                    newPassword.length < 8 ||
                    newPassword !== confirmPassword
                  }
                  className="ar-btn-primary flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {isChangingPassword ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {hasPassword
                      ? isAr
                        ? 'تحديث كلمة المرور'
                        : 'Update Password'
                      : isAr
                        ? 'حفظ كلمة المرور'
                        : 'Set Password'}
                  </span>
                </button>
              </div>
            </form>
          </div>

          {/* Card: Mobile Number Verification */}
          <div
            className="rounded-xl border p-5 space-y-4"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div>
                <h3 className="text-sm font-semibold flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
                  <Smartphone className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
                  <span>{isAr ? 'رقم الجوال والتحقق' : 'Mobile Number & Verification'}</span>
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'استخدم رقم جوال موثقاً لاستعادة كلمة المرور عبر الرسائل النصية.'
                    : 'Verify a mobile number to enable SMS password recovery.'}
                </p>
              </div>
              {phoneVerified && (
                <span
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold"
                  style={{ backgroundColor: 'var(--ar-success-soft)', color: 'var(--ar-success)' }}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{isAr ? 'موثّق' : 'Verified'}</span>
                </span>
              )}
            </div>

            {!smsConfigured && (
              <div
                className="p-3 rounded-lg text-xs flex items-start gap-2 border"
                style={{
                  backgroundColor: 'var(--ar-warning-soft)',
                  borderColor: 'var(--ar-warning)',
                  color: 'var(--ar-warning)',
                }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {isAr
                    ? 'مزود رسائل SMS غير مُعد حالياً على الخادم. يجب ضبط بيانات Twilio لتفعيل التحقق من رقم الجوال.'
                    : 'SMS delivery is not configured on this server. Configure Twilio environment variables to verify mobile numbers.'}
                </span>
              </div>
            )}

            {phoneError && (
              <div
                className="p-3 rounded-lg text-xs flex items-start gap-2 border"
                style={{
                  backgroundColor: 'var(--ar-danger-soft)',
                  borderColor: 'var(--ar-danger)',
                  color: 'var(--ar-danger)',
                }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{phoneError}</span>
              </div>
            )}

            <form onSubmit={handleRequestPhoneOtp} className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="tel"
                value={phoneInput}
                onChange={(e) => {
                  setPhoneInput(e.target.value);
                  setPhoneVerified(false);
                  setPhoneError(null);
                }}
                placeholder="+201000000000"
                className="ar-input flex-1 rounded-lg px-3.5 py-2.5 text-sm font-mono"
              />
              <button
                type="submit"
                disabled={phoneBusy || !smsConfigured}
                className="ar-btn-secondary px-4 py-2.5 rounded-lg text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
              >
                {phoneBusy && !phoneCodeSent && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isAr ? 'إرسال رمز SMS' : 'Send SMS Code'}</span>
              </button>
            </form>

            {phoneCodeSent && (
              <form onSubmit={handleVerifyPhoneOtp} className="flex flex-col sm:flex-row gap-2.5 pt-1">
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={phoneOtp}
                  onChange={(e) => setPhoneOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="ar-input flex-1 rounded-lg px-3.5 py-2.5 text-sm font-mono tracking-[0.3em] text-center"
                />
                <button
                  type="submit"
                  disabled={phoneBusy || phoneOtp.length !== 6}
                  className="ar-btn-primary px-4 py-2.5 rounded-lg text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
                >
                  {phoneBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isAr ? 'تأكيد الرقم' : 'Verify Number'}</span>
                </button>
              </form>
            )}
          </div>

          {/* Card: Authentication Methods */}
          <div
            className="rounded-xl border p-5 space-y-4"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="border-b pb-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <h3 className="text-sm font-semibold flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
                <Link2 className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
                <span>{isAr ? 'طرق تسجيل الدخول المرتبطة' : 'Authentication Methods'}</span>
              </h3>
              <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'عرض وربط طرق الدخول المصرح بها لحسابك بدون تغيير الدور أو الصلاحيات.'
                  : 'View and link sign-in methods for your existing account. Roles remain admin-managed.'}
              </p>
            </div>

            <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="flex items-center justify-between py-3 gap-3">
                <div className="flex items-center gap-3">
                  <KeyRound className="w-4 h-4" style={{ color: 'var(--ar-text-muted)' }} />
                  <div>
                    <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'كلمة المرور' : 'Password'}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {authProviders.includes('password') || currentUser?.passwordSet
                        ? isAr
                          ? 'مفعّلة لهذا الحساب'
                          : 'Configured for this account'
                        : isAr
                          ? 'لم تُعيّن بعد (يمكنك التعيين من استعادة كلمة المرور)'
                          : 'Not set yet (use Forgot Password on sign-in screen to add one)'}
                    </div>
                  </div>
                </div>
                <span
                  className="text-xs font-semibold"
                  style={{
                    color:
                      authProviders.includes('password') || currentUser?.passwordSet
                        ? 'var(--ar-success)'
                        : 'var(--ar-text-muted)',
                  }}
                >
                  {authProviders.includes('password') || currentUser?.passwordSet
                    ? isAr
                      ? 'مرتبط'
                      : 'Active'
                    : isAr
                      ? 'غير مفعل'
                      : 'Not set'}
                </span>
              </div>

              <div className="flex items-center justify-between py-3 gap-3">
                <div className="flex items-center gap-3">
                  <Shield className="w-4 h-4" style={{ color: 'var(--ar-text-muted)' }} />
                  <div>
                    <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'تسجيل الدخول عبر Google' : 'Google Sign-In'}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {authProviders.includes('google')
                        ? isAr
                          ? 'مرتبط ببريدك المعتمد'
                          : `Linked to ${currentUser?.email}`
                        : isAr
                          ? 'اربط حساب Google المطابق لنفس البريد الإلكتروني'
                          : 'Link your Google account matching this email address'}
                    </div>
                  </div>
                </div>
                {authProviders.includes('google') ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--ar-success)' }}>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{isAr ? 'مرتبط' : 'Linked'}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={linkingGoogle}
                    onClick={handleLinkGoogle}
                    className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {linkingGoogle && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{isAr ? 'ربط Google' : 'Link Google'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
