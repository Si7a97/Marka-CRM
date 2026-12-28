import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertCircle,
  Building2,
  Calendar,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Shield,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import type { AuthenticatedContext, HierarchyRole, RoleName, Tenant } from '../types.ts';
import { api } from '../lib/api.ts';
import type { Lang } from '../lib/i18n.ts';
import { Avatar } from './Avatar.tsx';

interface MyProfileSettingsPanelProps {
  currentUser: AuthenticatedContext | null;
  tenant: Tenant;
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onUserUpdated?: (user: Partial<AuthenticatedContext>) => void;
  onRequireRelogin?: () => void;
}

const ROLE_COLORS: Record<RoleName, { bg: string; text: string; border: string }> = {
  Owner: { bg: 'rgba(13, 148, 136, 0.12)', text: '#0f766e', border: 'rgba(13, 148, 136, 0.3)' },
  Admin: { bg: 'rgba(37, 99, 235, 0.12)', text: '#1d4ed8', border: 'rgba(37, 99, 235, 0.3)' },
  Manager: { bg: 'rgba(124, 58, 237, 0.12)', text: '#6d28d9', border: 'rgba(124, 58, 237, 0.3)' },
  Agent: { bg: 'rgba(217, 119, 6, 0.12)', text: '#b45309', border: 'rgba(217, 119, 6, 0.3)' },
  Viewer: { bg: 'rgba(100, 116, 139, 0.12)', text: '#475569', border: 'rgba(100, 116, 139, 0.3)' },
};

const HIERARCHY_ROLE_META: Record<HierarchyRole, { en: string; ar: string; bg: string; text: string; border: string }> = {
  root_owner: { en: 'Root Owner', ar: 'المالك الرئيسي', bg: 'rgba(13, 148, 136, 0.14)', text: '#0f766e', border: 'rgba(13, 148, 136, 0.32)' },
  owner_admin: { en: 'Owner Admin', ar: 'أدمن المالك', bg: 'rgba(14, 116, 144, 0.12)', text: '#0e7490', border: 'rgba(14, 116, 144, 0.3)' },
  sub_owner: { en: 'Sub-Owner', ar: 'مالك فرعي', bg: 'rgba(124, 58, 237, 0.12)', text: '#6d28d9', border: 'rgba(124, 58, 237, 0.3)' },
  sub_owner_admin: { en: 'Sub-Owner Admin', ar: 'أدمن المالك الفرعي', bg: 'rgba(99, 102, 241, 0.12)', text: '#4338ca', border: 'rgba(99, 102, 241, 0.3)' },
  business_admin: { en: 'Business Admin', ar: 'أدمن الشركة', bg: 'rgba(37, 99, 235, 0.12)', text: '#1d4ed8', border: 'rgba(37, 99, 235, 0.3)' },
  editor: { en: 'Editor', ar: 'محرر', bg: 'rgba(100, 116, 139, 0.12)', text: '#475569', border: 'rgba(100, 116, 139, 0.3)' },
};

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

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

  // Sync state if currentUser changes from parent
  useEffect(() => {
    if (currentUser?.name) {
      setName(currentUser.name);
    }
  }, [currentUser?.name]);

  // Handle avatar file selection
  function handleAvatarFileChange(e: ChangeEvent<HTMLInputElement>) {
    setAvatarError(null);
    const file = e.target.files?.[0];
    if (!file) return;

    if (!ALLOWED_MIME_TYPES.includes(file.type.toLowerCase())) {
      setAvatarError(
        isAr
          ? 'نوع الملف غير مدعوم. يرجى اختيار صورة بصيغة JPG أو PNG أو WebP.'
          : 'Unsupported file type. Please choose a JPG, PNG, or WebP image.'
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (file.size > MAX_IMAGE_BYTES) {
      setAvatarError(
        isAr
          ? 'حجم الصورة يتجاوز الحد الأقصى المسموح به (5 ميجابايت).'
          : 'Image file size exceeds the 5 MB maximum limit.'
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = (loadEvt) => {
      const dataUrl = loadEvt.target?.result;
      if (typeof dataUrl === 'string') {
        setAvatarPreview(dataUrl);
      }
    };
    reader.onerror = () => {
      setAvatarError(isAr ? 'فشل قراءة ملف الصورة.' : 'Failed to read image file.');
    };
    reader.readAsDataURL(file);
  }

  function handleCancelAvatarPreview() {
    setAvatarPreview(null);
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

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);

    if (!currentPassword) {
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
        currentPassword,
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
                  {isAr ? 'PNG أو JPG أو WebP (بحد أقصى 5 ميجابايت)' : 'PNG, JPG, or WebP (max 5 MB)'}
                </p>
              </div>

              {/* Hidden File Input */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/jpg,image/webp"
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
                    disabled={isUploadingAvatar || isRemovingAvatar}
                    className="ar-btn-primary flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>
                      {currentUser?.avatarUrl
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
                  <span>{isAr ? 'تغيير كلمة المرور' : 'Change Password'}</span>
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'تحديث كلمة المرور. سيتم إنهاء كافة الجلسات النشطة لضمان الأمان.'
                    : 'Update your account password. All active sessions will be revoked.'}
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
              {/* Current Password */}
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
                    !currentPassword ||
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
                  <span>{isAr ? 'تحديث كلمة المرور' : 'Update Password'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
