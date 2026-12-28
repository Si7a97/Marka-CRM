import { useState, type FormEvent } from 'react';
import { Bell, Check, Globe, KeyRound, Moon, SlidersHorizontal, Smartphone, Sun } from 'lucide-react';
import { api } from '../lib/api.ts';
import type { UserUXPreferences, WhatsAppSession } from '../types.ts';
import type { Lang } from '../lib/i18n.ts';

interface UXSettingsPageProps {
  prefs: UserUXPreferences;
  theme: 'light' | 'dark';
  lang: Lang;
  userEmail: string;
  tenantName?: string;
  session?: WhatsAppSession | null;
  onUpdatePrefs: (next: UserUXPreferences) => void;
  onToggleTheme: () => void;
  onSetLang: (lang: Lang) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function UXSettingsPage({
  prefs,
  theme,
  lang,
  userEmail,
  tenantName,
  session,
  onUpdatePrefs,
  onToggleTheme,
  onSetLang,
  onToast,
}: UXSettingsPageProps) {
  const isAr = lang === 'ar';
  const isConnected = session?.status === 'Connected';
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setSavingPassword(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      onToast(
        isAr
          ? 'تم تحديث كلمة المرور بنجاح وتأمين الجلسات الأخرى.'
          : 'Password updated successfully. Other active sessions were signed out.'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to update password.', 'err');
    } finally {
      setSavingPassword(false);
    }
  }

  return (
    <div className="p-4 sm:p-6 max-w-[760px] mx-auto space-y-5">
      {session && (
        <div className="ar-surface rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
              style={{
                backgroundColor: isConnected ? 'var(--ar-success-soft)' : 'var(--ar-warning-soft)',
                color: isConnected ? 'var(--ar-success)' : 'var(--ar-warning)',
              }}
            >
              <Smartphone className="w-4 h-4" />
            </div>
            <div>
              <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr
                  ? `جلسة واتساب المشتركة (${tenantName || 'الشركة'})`
                  : `Shared Company WhatsApp Session (${tenantName || 'Business'})`}
              </div>
              <div className="text-[11px] mt-0.5 leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {isConnected
                  ? isAr
                    ? `أنت تستخدم تلقائياً نفس الجلسة المربوطة برقم ${session.phoneNumber} ولا حاجة لربط رقم أو مسح QR جديد.`
                    : `You automatically share the company's active line (${session.phoneNumber}). No separate QR pairing is needed.`
                  : isAr
                    ? 'بانتظار قيام أدمن الشركة بربط جلسة واتساب واحدة، وبعدها ستُفتح لك تلقائياً في صندوق المحادثات.'
                    : 'Waiting for your company admin to link the single business WhatsApp line. It will appear automatically once connected.'}
              </div>
            </div>
          </div>
          <span
            className="text-[11px] font-medium px-2.5 py-1 rounded-md shrink-0"
            style={{
              backgroundColor: isConnected ? 'var(--ar-success-soft)' : 'var(--ar-warning-soft)',
              color: isConnected ? 'var(--ar-success)' : 'var(--ar-warning)',
            }}
          >
            {isConnected
              ? isAr
                ? 'متصلة · للقراءة والاستخدام'
                : 'Connected · Shared'
              : isAr
                ? 'تُدار من الأدمن'
                : 'Managed by admin'}
          </span>
        </div>
      )}

      <div className="ar-surface rounded-xl p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div
            className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
          >
            <SlidersHorizontal className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'تفضيلات واجهة الاستخدام (UX فقط)' : 'Personal UX Preferences'}
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'تتحكم هذه الصفحة في شكل وتجربة الاستخدام الخاصة بك فقط ولا تشمل إعدادات الشركة أو الواتساب.'
                : 'Customize your personal workspace appearance and chat behavior. Business and system settings remain managed by your account owner.'}
            </p>
          </div>
        </div>

        {/* Display Name */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'اسم العرض' : 'Display Name'}
            </label>
            <input
              value={prefs.displayName}
              onChange={(e) => onUpdatePrefs({ ...prefs, displayName: e.target.value })}
              className="ar-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'البريد الإلكتروني (للقراءة فقط)' : 'Account Email (Read-only)'}
            </label>
            <input
              disabled
              value={userEmail}
              className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono opacity-70"
            />
          </div>
        </div>

        {/* Theme & Language */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div className="space-y-2">
            <label className="block text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'المظهر' : 'Theme'}
            </label>
            <button
              type="button"
              onClick={onToggleTheme}
              className="ar-btn-secondary w-full flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-medium cursor-pointer"
            >
              {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
              <span>
                {theme === 'light'
                  ? isAr
                    ? 'التبديل للوضع الداكن'
                    : 'Switch to Dark Mode'
                  : isAr
                    ? 'التبديل للوضع الفاتح'
                    : 'Switch to Light Mode'}
              </span>
            </button>
          </div>
          <div className="space-y-2">
            <label className="block text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'اللغة' : 'Language'}
            </label>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
              <button
                type="button"
                onClick={() => onSetLang('ar')}
                className="flex items-center justify-center gap-1 py-1.5 rounded-md text-xs font-medium cursor-pointer"
                style={lang === 'ar' ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' } : { color: 'var(--ar-text-muted)' }}
              >
                <Globe className="w-3.5 h-3.5" />
                <span>العربية</span>
              </button>
              <button
                type="button"
                onClick={() => onSetLang('en')}
                className="flex items-center justify-center gap-1 py-1.5 rounded-md text-xs font-medium cursor-pointer"
                style={lang === 'en' ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' } : { color: 'var(--ar-text-muted)' }}
              >
                <Globe className="w-3.5 h-3.5" />
                <span>English</span>
              </button>
            </div>
          </div>
        </div>

        {/* Chat & Density UX */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'العرض الافتراضي لصندوق المحادثات' : 'Default Chat Box View'}
            </label>
            <select
              value={prefs.defaultChatView}
              onChange={(e) =>
                onUpdatePrefs({ ...prefs, defaultChatView: e.target.value as 'private' | 'group' })
              }
              className="ar-input w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="private">{isAr ? 'المحادثات الخاصة (Private)' : 'Private Chats'}</option>
              <option value="group">{isAr ? 'المجموعات (Groups)' : 'Group Chats'}</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'كثافة العرض' : 'Interface Density'}
            </label>
            <select
              value={prefs.density}
              onChange={(e) =>
                onUpdatePrefs({ ...prefs, density: e.target.value as 'comfortable' | 'compact' })
              }
              className="ar-input w-full rounded-lg px-3 py-2 text-xs"
            >
              <option value="comfortable">{isAr ? 'مريح (Comfortable)' : 'Comfortable'}</option>
              <option value="compact">{isAr ? 'مضغوط (Compact)' : 'Compact'}</option>
            </select>
          </div>
        </div>

        {/* Notification toggles */}
        <div className="space-y-2.5 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
            <Bell className="w-3.5 h-3.5" />
            <span>{isAr ? 'تنبيهات المحادثات' : 'Chat Notifications'}</span>
          </div>
          {[
            ['soundNotifications', isAr ? 'صوت عند وصول رسالة جديدة' : 'Play sound on incoming message'],
            ['messagePreviews', isAr ? 'إظهار معاينة نص الرسالة' : 'Show message text previews'],
            ['enterToSend', isAr ? 'إرسال الرسالة بزر Enter' : 'Press Enter to send message'],
          ].map(([key, label]) => (
            <label
              key={key}
              className="flex items-center justify-between p-3 rounded-lg cursor-pointer text-xs"
              style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text)' }}
            >
              <span>{label}</span>
              <input
                type="checkbox"
                checked={Boolean(prefs[key as keyof UserUXPreferences])}
                onChange={(e) =>
                  onUpdatePrefs({
                    ...prefs,
                    [key]: e.target.checked,
                  })
                }
                className="accent-[var(--ar-primary)]"
              />
            </label>
          ))}
        </div>

        <div className="flex justify-end pt-2">
          <button
            type="button"
            onClick={() =>
              onToast(
                isAr ? 'تم حفظ تفضيلات الواجهة بنجاح.' : 'Personal UX preferences saved.'
              )
            }
            className="ar-btn-primary flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{isAr ? 'حفظ التفضيلات' : 'Save Preferences'}</span>
          </button>
        </div>
      </div>

      {/* Account Password Update */}
      <form onSubmit={handleChangePassword} className="ar-surface rounded-xl p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div
            className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
          >
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'تغيير كلمة مرور الحساب' : 'Change Account Password'}
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'قم بتحديث كلمة المرور الخاصة بك في أي وقت (الحد الأدنى 8 أحرف).'
                : 'Update your login password anytime (minimum 8 characters).'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'كلمة المرور الحالية' : 'Current Password'}
            </label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="ar-input w-full rounded-lg px-3 py-2 text-xs"
              placeholder="••••••••"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'كلمة المرور الجديدة' : 'New Password'}
            </label>
            <input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="ar-input w-full rounded-lg px-3 py-2 text-xs"
              placeholder="••••••••"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingPassword || !currentPassword || newPassword.length < 8}
            className="ar-btn-primary flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>
              {savingPassword
                ? isAr
                  ? 'جاري الحفظ...'
                  : 'Updating...'
                : isAr
                  ? 'تحديث كلمة المرور'
                  : 'Update Password'}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
