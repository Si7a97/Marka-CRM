import { useEffect, useState } from 'react';
import {
  Building2,
  Check,
  Image as ImageIcon,
  Lock,
  Smartphone,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import type {
  AccountAdmin,
  ActiveActor,
  AssignablePlatformUser,
  RoleName,
  Tenant,
  WhatsAppSession,
} from '../types.ts';
import { PLAN_TIERS, getPlanActionLimit } from '../lib/aiCatalog.ts';
import { canRemoveAccountAdmin, isValidLogoUrl } from '../lib/hierarchyCatalog.ts';
import { formatBytesShort, isSupportedImageFile, optimizeImageFile } from '../lib/imageOptimizer.ts';
import type { Lang } from '../lib/i18n.ts';
import { MarkaLogo } from '../components/MarkaLogo.tsx';

interface BusinessBuildPageProps {
  tenant: Tenant;
  accountAdmins: AccountAdmin[];
  assignableUsers?: AssignablePlatformUser[];
  session: WhatsAppSession | null;
  activeActor: ActiveActor;
  isBusinessAdmin: boolean;
  lang: Lang;
  onSaveBuild: (body: Partial<Tenant>) => Promise<void>;
  onOpenWhatsAppSettings: () => void;
  onCreateBusinessUser: (body: {
    name: string;
    email: string;
    phone?: string;
    title?: string;
    role?: RoleName;
  }) => Promise<void>;
  onDeleteAdmin: (id: string) => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function BusinessBuildPage({
  tenant,
  accountAdmins,
  session,
  activeActor,
  isBusinessAdmin,
  lang,
  onSaveBuild,
  onOpenWhatsAppSettings,
  onCreateBusinessUser,
  onDeleteAdmin,
  onToast,
}: BusinessBuildPageProps) {
  const isAr = lang === 'ar';
  const isPlatformOwner = activeActor.role === 'owner' || activeActor.role === 'owner_admin';

  const [name, setName] = useState(tenant.name);
  const [industry, setIndustry] = useState(tenant.industry);
  const [description, setDescription] = useState(tenant.description || '');
  const [logoUrl, setLogoUrl] = useState(tenant.logoUrl || '');
  const [contactEmail, setContactEmail] = useState(tenant.contactEmail || '');
  const [contactPhone, setContactPhone] = useState(tenant.contactPhone || '');
  const [website, setWebsite] = useState(tenant.website || '');
  const [address, setAddress] = useState(tenant.address || '');
  const [timezone, setTimezone] = useState(tenant.timezone);
  const [currency, setCurrency] = useState(tenant.currency);
  const [saving, setSaving] = useState(false);

  const [showAddUser, setShowAddUser] = useState(false);
  const [buName, setBuName] = useState('');
  const [buEmail, setBuEmail] = useState('');
  const [buPhone, setBuPhone] = useState('');
  const [buRole, setBuRole] = useState<RoleName>(isPlatformOwner ? 'Admin' : 'Agent');

  useEffect(() => {
    setName(tenant.name);
    setIndustry(tenant.industry);
    setDescription(tenant.description || '');
    setLogoUrl(tenant.logoUrl || '');
    setContactEmail(tenant.contactEmail || '');
    setContactPhone(tenant.contactPhone || '');
    setWebsite(tenant.website || '');
    setAddress(tenant.address || '');
    setTimezone(tenant.timezone);
    setCurrency(tenant.currency);
  }, [tenant]);

  const businessUsers = accountAdmins.filter(
    (a) => a.scopeType === 'business' && a.scopeId === tenant.id
  );

  const selectedTier = PLAN_TIERS.find((p) => p.name === tenant.plan);
  const effectiveLimit = selectedTier?.aiActionLimit || getPlanActionLimit(tenant.plan, tenant.aiActionLimit);

  async function handleLogoFile(file: File | undefined) {
    if (!isBusinessAdmin || !file) return;
    if (!isSupportedImageFile(file)) {
      onToast(
        isAr
          ? 'صيغة الصورة غير مدعومة. اختر أي ملف صورة.'
          : 'Unsupported file type. Choose an image file.',
        'err'
      );
      return;
    }
    try {
      const optimized = await optimizeImageFile(file, {
        mode: 'logo',
        maxWidth: 800,
        maxHeight: 400,
        targetMaxBytes: 420 * 1024,
        initialQuality: 0.9,
      });
      setLogoUrl(optimized.dataUrl);
      onToast(
        isAr
          ? `تم تحسين اللوجو (${formatBytesShort(optimized.originalBytes)} ← ${formatBytesShort(optimized.optimizedBytes)})`
          : `Logo optimized (${formatBytesShort(optimized.originalBytes)} → ${formatBytesShort(optimized.optimizedBytes)})`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      onToast(
        msg === 'HEIC_UNSUPPORTED'
          ? isAr
            ? 'المتصفح لا يدعم صور HEIC مباشرةً. حوّلها إلى JPG أو PNG.'
            : 'This browser cannot decode HEIC images directly. Convert to JPG or PNG.'
          : isAr
            ? 'تعذّر تحسين صورة اللوجو. جرّب صورة أخرى.'
            : 'Could not optimize logo image. Try another photo.',
        'err'
      );
    }
  }

  return (
    <div className="p-4 sm:p-6 max-w-[1160px] mx-auto space-y-6">
      {!isBusinessAdmin && (
        <div
          className="rounded-xl border px-4 py-3 flex items-start gap-2.5 text-xs"
          style={{
            backgroundColor: 'var(--ar-warning-soft)',
            borderColor: 'var(--ar-warning)',
            color: 'var(--ar-text)',
          }}
        >
          <Lock className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--ar-warning)' }} />
          <div>
            <div className="font-semibold">
              {isAr
                ? 'تعديل بيانات الشركة مقصور على أدمن البيزنس فقط'
                : 'Business Data Locked to Business Admin Only'}
            </div>
            <p className="mt-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? 'لا يمكن تعديل بيانات حسابات الشركات المضافة إلا عبر أدمن البزنس المعيّن لها، بينما يدير الأونر بيانات شركته الرئيسية بالكامل.'
                : 'For client businesses, only that company’s designated Business Admin can add or update profile details and branding. Platform Owner manages the Owner HQ workspace directly.'}
            </p>
          </div>
        </div>
      )}

      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!isBusinessAdmin) return;
          if (!isValidLogoUrl(logoUrl)) {
            onToast(
              isAr ? 'رابط اللوجو غير صالح.' : 'Invalid logo URL. Use https:// or upload a PNG/JPG/WebP file.',
              'err'
            );
            return;
          }
          setSaving(true);
          try {
            await onSaveBuild({
              name: name.trim(),
              industry: industry.trim(),
              description: description.trim(),
              logoUrl: logoUrl.trim(),
              contactEmail: contactEmail.trim(),
              contactPhone: contactPhone.trim(),
              website: website.trim(),
              address: address.trim(),
              timezone,
              currency,
            });
          } catch (err) {
            onToast(err instanceof Error ? err.message : 'Failed to save business build.', 'err');
          } finally {
            setSaving(false);
          }
        }}
        className="space-y-6"
      >
        {/* Header Branding Preview: MARKA <-> Custom Business Logo */}
        <div className="ar-surface rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                {isAr ? `صفحة بناء الشركة: ${tenant.name}` : `Business Build & Branding: ${tenant.name}`}
              </h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'اللوجو المخصص يظهر تلقائياً في الجهة المقابلة للوجو MARKA في أعلى الشاشة لهذه الشركة.'
                  : 'The custom logo appears automatically on the opposite side of the header from the MARKA logo.'}
              </p>
            </div>
            <button
              type="submit"
              disabled={saving || !isBusinessAdmin}
              className="ar-btn-primary flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isBusinessAdmin ? <Check className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
              <span>
                {saving
                  ? isAr ? 'جاري الحفظ...' : 'Saving...'
                  : isBusinessAdmin
                    ? isAr ? 'حفظ التعديلات' : 'Save Build'
                    : isAr ? 'لأدمن البزنس فقط' : 'Business Admin Only'}
              </span>
            </button>
          </div>

          {/* Live Dual-Logo Header Preview */}
          <div
            className="rounded-xl border px-4 py-3 flex items-center justify-between gap-4"
            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center gap-2 rounded-md">
              <MarkaLogo lang={lang} height={28} />
            </div>
            <span className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'معاينة الهيدر المباشرة' : 'Live Header Brand Preview'}
            </span>
            <div className="flex items-center gap-2">
              {logoUrl ? (
                <div className="h-8 max-w-[140px] flex items-center rounded-md dark:bg-white/95 dark:px-2">
                  <img src={logoUrl} alt={name} className="h-7 w-auto max-w-[128px] object-contain" />
                </div>
              ) : (
                <div className="flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                  <Building2 className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
                  <span>{name || 'Business Logo'}</span>
                </div>
              )}
            </div>
          </div>

          {/* Logo upload / URL controls */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'رابط اللوجو المخصص (أو ارفع صورة من الجهاز)' : 'Custom Business Logo URL (or upload PNG/JPG/WebP)'}
              </label>
              <div className="flex items-center gap-2">
                <input
                  value={logoUrl}
                  disabled={!isBusinessAdmin}
                  onChange={(e) => setLogoUrl(e.target.value)}
                  placeholder="https://company.com/logo.png"
                  className="ar-input flex-1 rounded-lg px-3 py-2 text-xs font-mono disabled:opacity-60"
                />
                {logoUrl && isBusinessAdmin && (
                  <button
                    type="button"
                    onClick={() => setLogoUrl('')}
                    className="ar-btn-secondary px-2.5 py-2 rounded-lg text-xs cursor-pointer"
                    title={isAr ? 'إزالة اللوجو' : 'Clear logo'}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
            <label
              className={`ar-btn-secondary flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium ${
                isBusinessAdmin ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{isAr ? 'رفع لوجو الشركة' : 'Upload Logo File'}</span>
              <input
                type="file"
                disabled={!isBusinessAdmin}
                accept="image/*,.heic,.heif,.avif,.webp,.jfif,.bmp,.svg,.tif,.tiff"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.currentTarget.value = '';
                  void handleLogoFile(f);
                }}
              />
            </label>
          </div>
        </div>

        {/* Company Details */}
        <div className="ar-surface rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <ImageIcon className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
            <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'تفاصيل الشركة والهوية والاشتراك' : 'Company Profile, Contact Info & Plan'}
            </h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'اسم الشركة' : 'Company Name'}
              </label>
              <input
                required
                disabled={!isBusinessAdmin}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'المجال / النشاط' : 'Industry'}
              </label>
              <input
                disabled={!isBusinessAdmin}
                value={industry}
                onChange={(e) => setIndustry(e.target.value)}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'حالة الحساب' : 'Status'}
              </label>
              <input
                disabled
                value={tenant.status}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs opacity-60"
              />
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'بريد التواصل' : 'Contact Email'}
              </label>
              <input
                type="email"
                disabled={!isBusinessAdmin}
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="info@company.com"
                className="ar-input w-full rounded-lg px-3 py-2 text-xs disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'هاتف الشركة' : 'Contact Phone'}
              </label>
              <input
                disabled={!isBusinessAdmin}
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="+20 100 000 0000"
                className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'الموقع الإلكتروني' : 'Website'}
              </label>
              <input
                disabled={!isBusinessAdmin}
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder="https://company.com"
                className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'العملة' : 'Currency'}
              </label>
              <select
                disabled={!isBusinessAdmin}
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs disabled:opacity-60"
              >
                <option value="EGP">EGP</option>
                <option value="USD">USD</option>
                <option value="SAR">SAR</option>
                <option value="AED">AED</option>
                <option value="EUR">EUR</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'المنطقة الزمنية' : 'Timezone'}
              </label>
              <input
                disabled={!isBusinessAdmin}
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'الباقة وحد إجراءات الذكاء' : 'Plan & AI Action Limit'}
              </label>
              <input
                disabled
                value={`${tenant.plan} (${effectiveLimit} AI)`}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs tabular-nums opacity-60"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'العنوان' : 'Address'}
              </label>
              <input
                disabled={!isBusinessAdmin}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs disabled:opacity-60"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'نبذة عن الشركة' : 'Business Description'}
            </label>
            <textarea
              rows={3}
              disabled={!isBusinessAdmin}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="ar-input w-full rounded-lg p-3 text-xs leading-relaxed disabled:opacity-60"
            />
          </div>
        </div>
      </form>

      {/* WhatsApp Linking Status Shortcut */}
      <div className="ar-surface rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div
            className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
            style={{
              backgroundColor: session?.status === 'Connected' ? 'var(--ar-success-soft)' : 'var(--ar-warning-soft)',
              color: session?.status === 'Connected' ? 'var(--ar-success)' : 'var(--ar-warning)',
            }}
          >
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
              {isAr
                ? 'جلسة واتساب الواحدة المشتركة للشركة'
                : 'Single Shared Company WhatsApp Session'}
            </h3>
            <div className="text-xs font-mono mt-0.5 tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
              {session?.status || 'Disconnected'} · {session?.phoneNumber || 'Not linked'}
              {session?.historySync
                ? ` · ${session.historySync.privateChatsSynced} private / ${session.historySync.groupChatsSynced} groups`
                : ''}
            </div>
            <div className="text-[11px] mt-1" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? `يتشارك جميع المستخدمين والأدمن المساعدين (${businessUsers.length + 1}) في نفس هذه الجلسة دون الحاجة لربط جديد.`
                : `All ${businessUsers.length + 1} users & assistant admins automatically share this single session without re-pairing.`}
            </div>
          </div>
        </div>
        {isPlatformOwner && (
          <button
            type="button"
            onClick={onOpenWhatsAppSettings}
            className="ar-btn-secondary px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer"
          >
            {isAr ? 'إدارة الجلسة المشتركة' : 'Manage Shared Session'}
          </button>
        )}
      </div>

      {/* Business Users / Designated Business Admin */}
      <div className="ar-surface rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
              {isAr
                ? `فريق ومستخدمو البيزنس (${businessUsers.length})`
                : `Business Team & Users (${businessUsers.length})`}
            </h3>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'أدمن البيزنس فقط يدير بيانات الشركة وصفحات السوشيال ميديا، بينما المحررون يدخلون على جهات الاتصال والمحادثات.'
                : 'Only the Business Admin edits business data and social pages; Editors access operational CRM views.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAddUser((v) => !v)}
            className="ar-btn-primary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>
              {isPlatformOwner
                ? isAr ? 'إضافة أدمن / مستخدم بيزنس' : 'Add Admin / User'
                : isAr ? 'إضافة مستخدم بيزنس' : 'Add Business User'}
            </span>
          </button>
        </div>

        {showAddUser && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!buName.trim() || !buEmail.trim()) return;
              const targetRole: RoleName = isPlatformOwner ? buRole : 'Agent';
              await onCreateBusinessUser({
                name: buName.trim(),
                email: buEmail.trim(),
                phone: buPhone.trim() || undefined,
                title: targetRole === 'Admin' ? 'Business Admin' : 'Business User',
                role: targetRole,
              });
              setBuName('');
              setBuEmail('');
              setBuPhone('');
              setShowAddUser(false);
            }}
            className="p-4 rounded-xl grid grid-cols-1 sm:grid-cols-5 gap-2"
            style={{ backgroundColor: 'var(--ar-surface-muted)' }}
          >
            <input
              required
              value={buName}
              onChange={(e) => setBuName(e.target.value)}
              placeholder={isAr ? 'اسم المستخدم' : 'Full name'}
              className="ar-input rounded-lg px-3 py-2 text-xs"
            />
            <input
              required
              type="email"
              value={buEmail}
              onChange={(e) => setBuEmail(e.target.value)}
              placeholder="user@business.com"
              className="ar-input rounded-lg px-3 py-2 text-xs"
            />
            <input
              value={buPhone}
              onChange={(e) => setBuPhone(e.target.value)}
              placeholder="+20 100 000 0000"
              className="ar-input rounded-lg px-3 py-2 text-xs font-mono"
            />
            {isPlatformOwner ? (
              <select
                value={buRole}
                onChange={(e) => setBuRole(e.target.value as RoleName)}
                className="ar-input rounded-lg px-3 py-2 text-xs"
              >
                <option value="Admin">{isAr ? 'أدمن البزنس (Business Admin)' : 'Business Admin'}</option>
                <option value="Agent">{isAr ? 'محرر / مستخدم' : 'Editor / Agent'}</option>
              </select>
            ) : (
              <input
                disabled
                value={isAr ? 'محرر / مستخدم' : 'Editor / Agent'}
                className="ar-input rounded-lg px-3 py-2 text-xs opacity-60"
              />
            )}
            <div className="flex items-center gap-1.5">
              <button type="submit" className="ar-btn-primary flex-1 rounded-lg px-3 py-2 text-xs font-medium cursor-pointer">
                {isAr ? 'إضافة' : 'Add'}
              </button>
              <button
                type="button"
                onClick={() => setShowAddUser(false)}
                className="ar-btn-secondary rounded-lg px-2.5 py-2 text-xs cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>
        )}

        <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          {businessUsers.map((u) => (
            <div key={u.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium" style={{ color: 'var(--ar-text)' }}>
                  {u.name}
                </div>
                <div className="text-xs font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                  {u.email}
                  {u.phone ? ` · ${u.phone}` : ''} · {u.title}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  <span>{u.status === 'active' ? (isAr ? 'نشط' : 'Active') : isAr ? 'موقوف' : 'Suspended'}</span>
                </span>
                {canRemoveAccountAdmin(activeActor, u) && (
                  <button
                    type="button"
                    onClick={() => onDeleteAdmin(u.id)}
                    className="p-1.5 rounded-md cursor-pointer hover:opacity-75"
                    style={{ color: 'var(--ar-danger)' }}
                    aria-label={isAr ? 'حذف المستخدم' : 'Remove user'}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
          {businessUsers.length === 0 && (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'لم تتم إضافة مستخدمين لهذه الشركة بعد.'
                : 'No business users assigned to this company yet.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
