import { useState } from 'react';
import {
  Building2,
  Check,
  KeyRound,
  Lock,
  Plus,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type {
  AccountAdmin,
  ActiveActor,
  AdminScopeType,
  OwnerProfilePublic,
  SubOwner,
  SubOwnerPermissions,
  SubOwnerPlan,
  Tenant,
} from '../types.ts';
import {
  DEFAULT_SUB_OWNER_PERMISSIONS,
  PERMISSION_DEFINITIONS,
  SUB_OWNER_PLANS,
  canRemoveAccountAdmin,
} from '../lib/hierarchyCatalog.ts';
import { getPlanActionLimit } from '../lib/aiCatalog.ts';
import type { Lang } from '../lib/i18n.ts';

interface HierarchyPageProps {
  activeActor: ActiveActor;
  ownerProfile?: OwnerProfilePublic;
  subOwners: SubOwner[];
  accountAdmins: AccountAdmin[];
  tenants: Tenant[];
  lang: Lang;
  onClaimOwnerPhone: (phone: string) => Promise<void>;
  onRequestOwnerChange: (
    targetField: 'email' | 'phone',
    newValue: string
  ) => Promise<{ verifyVia: 'phone' | 'email'; deliveryTarget: string; previewCode: string }>;
  onConfirmOwnerChange: (code: string) => Promise<void>;
  onCreateSubOwner: (body: Partial<SubOwner>) => Promise<void>;
  onUpdateSubOwner: (id: string, body: Partial<SubOwner>) => Promise<void>;
  onDeleteSubOwner: (id: string) => Promise<void>;
  onCreateAdmin: (body: {
    scopeType: AdminScopeType;
    scopeId: string;
    name: string;
    email: string;
    phone?: string;
    title?: string;
  }) => Promise<void>;
  onToggleAdminStatus: (admin: AccountAdmin) => Promise<void>;
  onDeleteAdmin: (id: string) => Promise<void>;
  onOpenBusinessBuild: (tenantId: string) => void;
  onOpenBusinessTeam: (tenantId: string) => void;
  onCreateBusiness: (body: Partial<Tenant>) => Promise<void>;
  onSwitchActor: (actor: ActiveActor) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function HierarchyPage({
  activeActor,
  ownerProfile,
  subOwners,
  accountAdmins,
  tenants,
  lang,
  onClaimOwnerPhone,
  onRequestOwnerChange,
  onConfirmOwnerChange,
  onCreateSubOwner,
  onUpdateSubOwner,
  onDeleteSubOwner,
  onCreateAdmin,
  onToggleAdminStatus,
  onDeleteAdmin,
  onOpenBusinessBuild,
  onOpenBusinessTeam,
  onCreateBusiness,
  onSwitchActor,
  onToast,
}: HierarchyPageProps) {
  const isAr = lang === 'ar';
  const isRootOwner = activeActor.role === 'owner';
  const isOwnerTier = activeActor.role === 'owner' || activeActor.role === 'owner_admin';
  const [tab, setTab] = useState<'owner' | 'sub_owners' | 'businesses'>(
    isOwnerTier ? 'owner' : 'businesses'
  );

  // Owner locked email/phone states
  const [claimPhone, setClaimPhone] = useState('');
  const [changeField, setChangeField] = useState<'email' | 'phone' | null>(null);
  const [newCredentialValue, setNewCredentialValue] = useState('');
  const [previewDelivery, setPreviewDelivery] = useState<{
    verifyVia: 'phone' | 'email';
    deliveryTarget: string;
    previewCode: string;
  } | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [ownerBusy, setOwnerBusy] = useState(false);

  // Owner assistant admin form
  const [showOwnerAdminForm, setShowOwnerAdminForm] = useState(false);
  const [oaName, setOaName] = useState('');
  const [oaEmail, setOaEmail] = useState('');
  const [oaPhone, setOaPhone] = useState('');

  // Create Sub-Owner modal/form
  const [showSubForm, setShowSubForm] = useState(false);
  const [soName, setSoName] = useState('');
  const [soEmail, setSoEmail] = useState('');
  const [soPhone, setSoPhone] = useState('');
  const [soCompany, setSoCompany] = useState('');
  const [soPlan, setSoPlan] = useState<SubOwnerPlan>('Growth Partner');
  const [soBilling, setSoBilling] = useState<'monthly' | 'annual'>('monthly');
  const [soPerms, setSoPerms] = useState<SubOwnerPermissions>({ ...DEFAULT_SUB_OWNER_PERMISSIONS });
  const [expandedSubId, setExpandedSubId] = useState<string | null>(subOwners[0]?.id || null);

  // Sub-owner admin quick add
  const [subAdminTargetId, setSubAdminTargetId] = useState<string | null>(null);
  const [saName, setSaName] = useState('');
  const [saEmail, setSaEmail] = useState('');
  const [saPhone, setSaPhone] = useState('');

  // Create business form
  const [showBizForm, setShowBizForm] = useState(false);
  const [bizName, setBizName] = useState('');
  const [bizIndustry, setBizIndustry] = useState('');
  const [bizParentSubId, setBizParentSubId] = useState(
    activeActor.role === 'sub_owner' || activeActor.role === 'sub_owner_admin'
      ? activeActor.subOwnerId || ''
      : ''
  );

  const visibleSubOwners = isOwnerTier
    ? subOwners
    : subOwners.filter((s) => s.id === activeActor.subOwnerId);

  const visibleTenants = isOwnerTier
    ? tenants
    : tenants.filter((t) => t.subOwnerId === activeActor.subOwnerId);

  const ownerAdmins = accountAdmins.filter((a) => a.scopeType === 'owner');

  return (
    <div className="p-4 sm:p-6 max-w-[1160px] mx-auto space-y-5">
      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-1 p-1 rounded-lg w-fit"
          style={{ backgroundColor: 'var(--ar-surface-muted)' }}
        >
          {isOwnerTier && (
            <button
              type="button"
              onClick={() => setTab('owner')}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
              style={
                tab === 'owner'
                  ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                  : { color: 'var(--ar-text-muted)' }
              }
            >
              <Lock className="w-3.5 h-3.5" />
              <span>{isAr ? 'حساب الأونر والأدمن' : 'Owner & Admins'}</span>
            </button>
          )}
          {isOwnerTier && (
            <button
              type="button"
              onClick={() => setTab('sub_owners')}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
              style={
                tab === 'sub_owners'
                  ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                  : { color: 'var(--ar-text-muted)' }
              }
            >
              <Users className="w-3.5 h-3.5" />
              <span>
                {isAr ? `السب أونر (${subOwners.length})` : `Sub-Owners (${subOwners.length})`}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('businesses')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
            style={
              tab === 'businesses'
                ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                : { color: 'var(--ar-text-muted)' }
            }
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>
              {isAr
                ? `حسابات البيزنس (${visibleTenants.length})`
                : `Businesses (${visibleTenants.length})`}
            </span>
          </button>
        </div>

        <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
          {isAr
            ? `المستوى الحالي: ${activeActor.name}`
            : `Viewing as: ${activeActor.name}`}
        </div>
      </div>

      {/* TAB 1: ROOT OWNER LOCKED ACCOUNT + OWNER ADMINS */}
      {tab === 'owner' && isOwnerTier && ownerProfile && (
        <div className="space-y-5">
          <div className="ar-surface rounded-xl p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div
                  className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
                  style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                >
                  <Shield className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'حساب الأونر الرئيسي (محمي بـ Authority Code)' : 'Root Owner Account (Authority Code Lock)'}
                  </h2>
                  <p className="text-xs mt-0.5 leading-relaxed max-w-2xl" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr
                      ? 'لا يمكن تغيير البريد الإلكتروني إلا بكود تحقق يُرسل إلى رقم الهاتف، ولا يمكن تغيير رقم الهاتف إلا بكود تحقق يُرسل إلى البريد الإلكتروني.'
                      : 'Email cannot be changed without an Authority Code sent to the locked phone, and phone cannot be changed without an Authority Code sent to the locked email.'}
                  </p>
                </div>
              </div>
              <span
                className="text-xs font-medium"
                style={{ color: ownerProfile.phoneLocked ? 'var(--ar-success)' : 'var(--ar-warning)' }}
              >
                {ownerProfile.phoneLocked
                  ? isAr
                    ? 'الحماية المزدوجة مفعّلة'
                    : 'Mutual Lock Active'
                  : isAr
                    ? 'بانتظار قفل رقم الهاتف'
                    : 'Phone Setup Required'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Locked Email */}
              <div
                className="rounded-xl p-4 border space-y-2"
                style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'البريد الإلكتروني للأونر (مقفل)' : 'Owner Email (Locked)'}
                  </span>
                  <Lock className="w-3.5 h-3.5" style={{ color: 'var(--ar-primary)' }} />
                </div>
                <div className="font-mono text-sm font-semibold break-all" style={{ color: 'var(--ar-text)' }}>
                  {ownerProfile.email}
                </div>
                {isRootOwner && (
                  <button
                    type="button"
                    disabled={!ownerProfile.phoneLocked}
                    onClick={() => {
                      setChangeField('email');
                      setNewCredentialValue('');
                      setPreviewDelivery(null);
                      setVerifyCode('');
                    }}
                    className="ar-btn-secondary mt-1 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer disabled:opacity-50"
                  >
                    {isAr ? 'تغيير عبر كود للهاتف' : 'Change via Phone Code'}
                  </button>
                )}
              </div>

              {/* Locked Phone */}
              <div
                className="rounded-xl p-4 border space-y-2"
                style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'رقم هاتف الأونر (مقفل)' : 'Owner Recovery Phone (Locked)'}
                  </span>
                  <Lock className="w-3.5 h-3.5" style={{ color: ownerProfile.phoneLocked ? 'var(--ar-primary)' : 'var(--ar-warning)' }} />
                </div>
                {ownerProfile.phoneLocked ? (
                  <>
                    <div className="font-mono text-sm font-semibold tabular-nums" style={{ color: 'var(--ar-text)' }}>
                      {ownerProfile.phone}
                    </div>
                    {isRootOwner && (
                      <button
                        type="button"
                        onClick={() => {
                          setChangeField('phone');
                          setNewCredentialValue('');
                          setPreviewDelivery(null);
                          setVerifyCode('');
                        }}
                        className="ar-btn-secondary mt-1 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
                      >
                        {isAr ? 'تغيير عبر كود للإيميل' : 'Change via Email Code'}
                      </button>
                    )}
                  </>
                ) : (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!claimPhone.trim()) return;
                      setOwnerBusy(true);
                      try {
                        await onClaimOwnerPhone(claimPhone.trim());
                        setClaimPhone('');
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Failed to lock phone.', 'err');
                      } finally {
                        setOwnerBusy(false);
                      }
                    }}
                    className="flex flex-wrap gap-2 pt-1"
                  >
                    <input
                      value={claimPhone}
                      onChange={(e) => setClaimPhone(e.target.value)}
                      placeholder="+20 100 000 0000"
                      className="ar-input flex-1 min-w-[160px] rounded-lg px-3 py-1.5 text-xs font-mono"
                    />
                    <button
                      type="submit"
                      disabled={ownerBusy || !isRootOwner}
                      className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
                    >
                      {isAr ? 'تسجيل وقفل الرقم' : 'Register & Lock'}
                    </button>
                  </form>
                )}
              </div>
            </div>

            {/* Active Authority Code Change Flow */}
            {isRootOwner && changeField && (
              <div
                className="rounded-xl p-4 border space-y-3"
                style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-primary)' }}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                    <KeyRound className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
                    <span>
                      {changeField === 'email'
                        ? isAr
                          ? 'تغيير البريد الإلكتروني — يتطلب Authority Code من الهاتف'
                          : 'Change Email — Requires Phone Authority Code'
                        : isAr
                          ? 'تغيير رقم الهاتف — يتطلب Authority Code من البريد الإلكتروني'
                          : 'Change Phone — Requires Email Authority Code'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setChangeField(null);
                      setPreviewDelivery(null);
                    }}
                    className="p-1 rounded hover:opacity-75 cursor-pointer"
                    style={{ color: 'var(--ar-text-muted)' }}
                    aria-label="Cancel change"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {!previewDelivery ? (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!newCredentialValue.trim()) return;
                      setOwnerBusy(true);
                      try {
                        const res = await onRequestOwnerChange(changeField, newCredentialValue.trim());
                        setPreviewDelivery(res);
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Failed to send code.', 'err');
                      } finally {
                        setOwnerBusy(false);
                      }
                    }}
                    className="flex flex-wrap gap-2"
                  >
                    <input
                      value={newCredentialValue}
                      onChange={(e) => setNewCredentialValue(e.target.value)}
                      placeholder={
                        changeField === 'email' ? 'new-owner@domain.com' : '+20 100 000 0000'
                      }
                      className="ar-input flex-1 min-w-[220px] rounded-lg px-3 py-2 text-xs font-mono"
                    />
                    <button
                      type="submit"
                      disabled={ownerBusy}
                      className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
                    >
                      {isAr ? 'إرسال Authority Code' : 'Send Authority Code'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setChangeField(null)}
                      className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                    >
                      {isAr ? 'إلغاء' : 'Cancel'}
                    </button>
                  </form>
                ) : (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setOwnerBusy(true);
                      try {
                        await onConfirmOwnerChange(verifyCode.trim());
                        setChangeField(null);
                        setPreviewDelivery(null);
                        setVerifyCode('');
                        setNewCredentialValue('');
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Verification failed.', 'err');
                      } finally {
                        setOwnerBusy(false);
                      }
                    }}
                    className="space-y-3"
                  >
                    <div
                      className="p-3 rounded-lg text-xs space-y-1"
                      style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                    >
                      <div>
                        {isAr
                          ? `تم إصدار كود التحقق وإرساله إلى ${previewDelivery.verifyVia === 'phone' ? 'الهاتف' : 'البريد'}: ${previewDelivery.deliveryTarget}`
                          : `Authority Code issued to ${previewDelivery.verifyVia}: ${previewDelivery.deliveryTarget}`}
                      </div>
                      <div className="font-mono font-semibold tabular-nums">
                        {isAr
                          ? `كود المعاينة (بدون بوابة SMS/SMTP حالياً): ${previewDelivery.previewCode}`
                          : `Preview delivery code (no SMS/SMTP gateway connected): ${previewDelivery.previewCode}`}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <input
                        value={verifyCode}
                        onChange={(e) => setVerifyCode(e.target.value)}
                        maxLength={6}
                        placeholder="000000"
                        className="ar-input w-40 rounded-lg px-3 py-2 text-xs font-mono tracking-widest text-center tabular-nums"
                      />
                      <button
                        type="submit"
                        disabled={ownerBusy || verifyCode.trim().length !== 6}
                        className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        {isAr ? 'تأكيد وحفظ التغيير' : 'Verify & Update'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setChangeField(null);
                          setPreviewDelivery(null);
                        }}
                        className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                      >
                        {isAr ? 'إلغاء' : 'Cancel'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>

          {/* Unlimited Owner Assistant Admins */}
          <div className="ar-surface rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                  {isAr
                    ? `أدمن الأونر المساعدين (${ownerAdmins.length} · عدد مفتوح)`
                    : `Owner Assistant Admins (${ownerAdmins.length} · Unlimited)`}
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'لهم نفس صلاحيات الأونر في إدارة السب أونر والشركات، مع بقاء قفل إيميل وهاتف الأونر الرئيسي محصّناً للأونر فقط.'
                    : 'Share full Owner control across sub-owners and businesses; locked root Owner credentials remain exclusive to the root Owner.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOwnerAdminForm((v) => !v)}
                className="ar-btn-primary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>{isAr ? 'إضافة أدمن مساعد' : 'Add Owner Admin'}</span>
              </button>
            </div>

            {showOwnerAdminForm && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!oaName.trim() || !oaEmail.trim()) return;
                  await onCreateAdmin({
                    scopeType: 'owner',
                    scopeId: 'owner',
                    name: oaName.trim(),
                    email: oaEmail.trim(),
                    phone: oaPhone.trim() || undefined,
                    title: 'Owner Assistant Admin',
                  });
                  setOaName('');
                  setOaEmail('');
                  setOaPhone('');
                  setShowOwnerAdminForm(false);
                }}
                className="p-4 rounded-xl grid grid-cols-1 sm:grid-cols-4 gap-2"
                style={{ backgroundColor: 'var(--ar-surface-muted)' }}
              >
                <input
                  required
                  value={oaName}
                  onChange={(e) => setOaName(e.target.value)}
                  placeholder={isAr ? 'الاسم الكامل' : 'Full name'}
                  className="ar-input rounded-lg px-3 py-2 text-xs"
                />
                <input
                  required
                  type="email"
                  value={oaEmail}
                  onChange={(e) => setOaEmail(e.target.value)}
                  placeholder="admin@company.com"
                  className="ar-input rounded-lg px-3 py-2 text-xs"
                />
                <input
                  value={oaPhone}
                  onChange={(e) => setOaPhone(e.target.value)}
                  placeholder="+20 100 000 0000"
                  className="ar-input rounded-lg px-3 py-2 text-xs font-mono"
                />
                <div className="flex items-center gap-1.5">
                  <button type="submit" className="ar-btn-primary flex-1 rounded-lg px-3 py-2 text-xs font-medium cursor-pointer">
                    {isAr ? 'حفظ' : 'Add'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowOwnerAdminForm(false)}
                    className="ar-btn-secondary rounded-lg px-2.5 py-2 text-xs cursor-pointer"
                    aria-label="Cancel"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </form>
            )}

            <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              {ownerAdmins.map((adm) => (
                <div key={adm.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium" style={{ color: 'var(--ar-text)' }}>
                      {adm.name}
                    </div>
                    <div className="text-xs font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                      {adm.email}
                      {adm.phone ? ` · ${adm.phone}` : ''} · {adm.status}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className="px-2.5 py-1 rounded-md text-[11px] font-medium"
                      style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
                    >
                      {isAr ? 'أدمن أونر' : 'Owner Admin'}
                    </span>
                    <button
                      type="button"
                      onClick={() => onToggleAdminStatus(adm)}
                      className="ar-btn-secondary px-2.5 py-1.5 rounded-md text-xs cursor-pointer"
                    >
                      {adm.status === 'active'
                        ? isAr
                          ? 'إيقاف'
                          : 'Suspend'
                        : isAr
                          ? 'تفعيل'
                          : 'Activate'}
                    </button>
                    {canRemoveAccountAdmin(activeActor, adm) && (
                      <button
                        type="button"
                        onClick={() => onDeleteAdmin(adm.id)}
                        className="p-1.5 rounded-md cursor-pointer hover:opacity-75"
                        style={{ color: 'var(--ar-danger)' }}
                        aria-label="Remove admin"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {ownerAdmins.length === 0 && (
                <div className="py-6 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'لا يوجد أدمن مساعدين للأونر حالياً.' : 'No owner assistant admins yet.'}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SUB-OWNERS (WITH SUBSCRIPTION, PERMISSIONS, REMOVAL & ADMINS) */}
      {tab === 'sub_owners' && isOwnerTier && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'حسابات السب أونر (Sub-Owners)' : 'Sub-Owner Partner Accounts'}
              </h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'كل سب أونر يملك شركاته الخاصة واشتراكه وصلاحياته المحددة من الأونر، مع إمكانية إيقافه أو حذفه ونقل شركاته للأونر تلقائياً.'
                  : 'Each sub-owner manages their own businesses, subscription, and unlimited admins under permissions granted by the Owner.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowSubForm((v) => !v)}
              className="ar-btn-primary flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isAr ? 'إضافة سب أونر' : 'Add Sub-Owner'}</span>
            </button>
          </div>

          {showSubForm && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!soName.trim() || !soEmail.trim()) return;
                await onCreateSubOwner({
                  name: soName.trim(),
                  email: soEmail.trim(),
                  phone: soPhone.trim(),
                  companyName: soCompany.trim() || `${soName.trim()} Partners`,
                  plan: soPlan,
                  billingCycle: soBilling,
                  permissions: soPerms,
                });
                setSoName('');
                setSoEmail('');
                setSoPhone('');
                setSoCompany('');
                setShowSubForm(false);
              }}
              className="ar-surface rounded-xl p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'إنشاء حساب سب أونر جديد' : 'Create Sub-Owner Account'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowSubForm(false)}
                  className="p-1 rounded hover:opacity-75 cursor-pointer"
                  style={{ color: 'var(--ar-text-muted)' }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <input
                  required
                  value={soName}
                  onChange={(e) => setSoName(e.target.value)}
                  placeholder={isAr ? 'اسم السب أونر' : 'Sub-owner name'}
                  className="ar-input rounded-lg px-3 py-2 text-xs"
                />
                <input
                  required
                  type="email"
                  value={soEmail}
                  onChange={(e) => setSoEmail(e.target.value)}
                  placeholder="partner@agency.com"
                  className="ar-input rounded-lg px-3 py-2 text-xs"
                />
                <input
                  value={soPhone}
                  onChange={(e) => setSoPhone(e.target.value)}
                  placeholder="+20 100 000 0000"
                  className="ar-input rounded-lg px-3 py-2 text-xs font-mono"
                />
                <input
                  value={soCompany}
                  onChange={(e) => setSoCompany(e.target.value)}
                  placeholder={isAr ? 'اسم الوكالة / المجموعة' : 'Agency / Partner company'}
                  className="ar-input rounded-lg px-3 py-2 text-xs"
                />
                <select
                  value={soPlan}
                  onChange={(e) => setSoPlan(e.target.value as SubOwnerPlan)}
                  className="ar-input rounded-lg px-3 py-2 text-xs"
                >
                  {SUB_OWNER_PLANS.map((p) => (
                    <option key={p.plan} value={p.plan}>
                      {isAr ? `${p.labelAr} · ${p.maxBusinesses} شركات` : `${p.plan} · ${p.maxBusinesses} businesses`}
                    </option>
                  ))}
                </select>
                <select
                  value={soBilling}
                  onChange={(e) => setSoBilling(e.target.value as 'monthly' | 'annual')}
                  className="ar-input rounded-lg px-3 py-2 text-xs"
                >
                  <option value="monthly">{isAr ? 'اشتراك شهري' : 'Monthly Billing'}</option>
                  <option value="annual">{isAr ? 'اشتراك سنوي' : 'Annual Billing'}</option>
                </select>
              </div>
              <div className="space-y-2">
                <div className="text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'الصلاحيات الممنوحة لهذا السب أونر:' : 'Granted Permissions:'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {PERMISSION_DEFINITIONS.map((perm) => (
                    <label
                      key={perm.key}
                      className="flex items-start gap-2 p-2.5 rounded-lg cursor-pointer text-xs"
                      style={{ backgroundColor: 'var(--ar-surface-muted)' }}
                    >
                      <input
                        type="checkbox"
                        checked={soPerms[perm.key]}
                        onChange={(e) =>
                          setSoPerms((prev) => ({ ...prev, [perm.key]: e.target.checked }))
                        }
                        className="mt-0.5 accent-[var(--ar-primary)]"
                      />
                      <span style={{ color: 'var(--ar-text)' }}>
                        {isAr ? perm.labelAr : perm.labelEn}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowSubForm(false)}
                  className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
                >
                  {isAr ? 'إلغاء' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
                >
                  {isAr ? 'إنشاء السب أونر' : 'Create Sub-Owner'}
                </button>
              </div>
            </form>
          )}

          <div className="space-y-4">
            {visibleSubOwners.map((sub) => {
              const childBusinesses = tenants.filter((t) => t.subOwnerId === sub.id);
              const subAdmins = accountAdmins.filter(
                (a) => a.scopeType === 'sub_owner' && a.scopeId === sub.id
              );
              const isExpanded = expandedSubId === sub.id;

              return (
                <div key={sub.id} className="ar-surface rounded-xl p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                          {sub.companyName}
                        </h3>
                        <span
                          className="text-xs font-medium"
                          style={{ color: sub.status === 'active' ? 'var(--ar-success)' : 'var(--ar-danger)' }}
                        >
                          {sub.status === 'active'
                            ? isAr
                              ? 'نشط'
                              : 'Active'
                            : isAr
                              ? 'موقوف'
                              : 'Suspended'}
                        </span>
                      </div>
                      <div className="text-xs mt-0.5 tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                        {sub.name} · {sub.email} · {sub.plan} (${sub.monthlyPriceUsd}/{sub.billingCycle === 'annual' ? 'yr' : 'mo'}) ·{' '}
                        {childBusinesses.length}/{sub.maxBusinesses} {isAr ? 'شركات' : 'businesses'} ·{' '}
                        {isAr ? `تجديد: ${sub.renewalDate}` : `Renews: ${sub.renewalDate}`}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="px-2.5 py-1 rounded-md text-[11px] font-medium"
                        style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                      >
                        {sub.status === 'active' ? (isAr ? 'حساب نشط' : 'Active') : isAr ? 'موقوف' : 'Suspended'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setExpandedSubId(isExpanded ? null : sub.id)}
                        className="ar-btn-secondary px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
                      >
                        {isExpanded
                          ? isAr
                            ? 'إخفاء الصلاحيات'
                            : 'Hide Permissions'
                          : isAr
                            ? 'الاشتراك والصلاحيات والأدمن'
                            : 'Subscription & Permissions'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateSubOwner(sub.id, {
                            status: sub.status === 'active' ? 'suspended' : 'active',
                          })
                        }
                        className="ar-btn-secondary px-3 py-1.5 rounded-md text-xs cursor-pointer"
                      >
                        {sub.status === 'active'
                          ? isAr
                            ? 'إيقاف الوصول'
                            : 'Suspend'
                          : isAr
                            ? 'إعادة تفعيل'
                            : 'Reactivate'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteSubOwner(sub.id)}
                        className="p-1.5 rounded-md cursor-pointer hover:opacity-75"
                        style={{ color: 'var(--ar-danger)' }}
                        title={isAr ? 'حذف السب أونر (تنتقل شركاته للأونر)' : 'Remove sub-owner (businesses move to Owner)'}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="pt-4 border-t space-y-5" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                      {/* Plan & Subscription Control */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                            {isAr ? 'باقة الاشتراك' : 'Subscription Plan'}
                          </label>
                          <select
                            value={sub.plan}
                            onChange={(e) =>
                              onUpdateSubOwner(sub.id, { plan: e.target.value as SubOwnerPlan })
                            }
                            className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                          >
                            {SUB_OWNER_PLANS.map((p) => (
                              <option key={p.plan} value={p.plan}>
                                {isAr ? p.labelAr : p.plan} (${p.monthlyPriceUsd}/mo)
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                            {isAr ? 'الحد الأقصى للشركات' : 'Max Businesses Quota'}
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={500}
                            value={sub.maxBusinesses}
                            onChange={(e) =>
                              onUpdateSubOwner(sub.id, {
                                maxBusinesses: Math.max(1, Number(e.target.value) || 1),
                              })
                            }
                            className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                            {isAr ? 'تاريخ التجديد' : 'Renewal Date'}
                          </label>
                          <input
                            type="date"
                            value={sub.renewalDate}
                            onChange={(e) => onUpdateSubOwner(sub.id, { renewalDate: e.target.value })}
                            className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono tabular-nums"
                          />
                        </div>
                      </div>

                      {/* Granular Permissions */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                        {PERMISSION_DEFINITIONS.map((perm) => (
                          <label
                            key={perm.key}
                            className="flex items-start gap-2 p-2.5 rounded-lg cursor-pointer text-xs"
                            style={{ backgroundColor: 'var(--ar-surface-muted)' }}
                          >
                            <input
                              type="checkbox"
                              checked={sub.permissions[perm.key]}
                              onChange={(e) =>
                                onUpdateSubOwner(sub.id, {
                                  permissions: {
                                    ...sub.permissions,
                                    [perm.key]: e.target.checked,
                                  },
                                })
                              }
                              className="mt-0.5 accent-[var(--ar-primary)]"
                            />
                            <div>
                              <div className="font-medium" style={{ color: 'var(--ar-text)' }}>
                                {isAr ? perm.labelAr : perm.labelEn}
                              </div>
                            </div>
                          </label>
                        ))}
                      </div>

                      {/* Sub-Owner Unlimited Assistant Admins */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                            {isAr
                              ? `أدمن السب أونر المساعدين (${subAdmins.length} · عدد مفتوح)`
                              : `Sub-Owner Assistant Admins (${subAdmins.length} · Unlimited)`}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setSubAdminTargetId(subAdminTargetId === sub.id ? null : sub.id)
                            }
                            className="ar-btn-secondary flex items-center gap-1 px-2.5 py-1 rounded-md text-xs cursor-pointer"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>{isAr ? 'إضافة أدمن' : 'Add Admin'}</span>
                          </button>
                        </div>

                        {subAdminTargetId === sub.id && (
                          <form
                            onSubmit={async (e) => {
                              e.preventDefault();
                              if (!saName.trim() || !saEmail.trim()) return;
                              await onCreateAdmin({
                                scopeType: 'sub_owner',
                                scopeId: sub.id,
                                name: saName.trim(),
                                email: saEmail.trim(),
                                phone: saPhone.trim() || undefined,
                                title: 'Sub-Owner Assistant Admin',
                              });
                              setSaName('');
                              setSaEmail('');
                              setSaPhone('');
                              setSubAdminTargetId(null);
                            }}
                            className="p-3 rounded-lg grid grid-cols-1 sm:grid-cols-4 gap-2"
                            style={{ backgroundColor: 'var(--ar-surface-muted)' }}
                          >
                            <input
                              required
                              value={saName}
                              onChange={(e) => setSaName(e.target.value)}
                              placeholder={isAr ? 'الاسم' : 'Name'}
                              className="ar-input rounded-lg px-2.5 py-1.5 text-xs"
                            />
                            <input
                              required
                              type="email"
                              value={saEmail}
                              onChange={(e) => setSaEmail(e.target.value)}
                              placeholder="email@partner.com"
                              className="ar-input rounded-lg px-2.5 py-1.5 text-xs"
                            />
                            <input
                              value={saPhone}
                              onChange={(e) => setSaPhone(e.target.value)}
                              placeholder="+20 100 000 0000"
                              className="ar-input rounded-lg px-2.5 py-1.5 text-xs font-mono"
                            />
                            <div className="flex items-center gap-1">
                              <button type="submit" className="ar-btn-primary flex-1 rounded-lg px-2.5 py-1.5 text-xs cursor-pointer">
                                {isAr ? 'إضافة' : 'Add'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setSubAdminTargetId(null)}
                                className="ar-btn-secondary rounded-lg px-2 py-1.5 text-xs cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </form>
                        )}

                        <div className="space-y-1.5">
                          {subAdmins.map((adm) => (
                            <div
                              key={adm.id}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs"
                              style={{ backgroundColor: 'var(--ar-surface-muted)' }}
                            >
                              <div>
                                <span className="font-medium" style={{ color: 'var(--ar-text)' }}>
                                  {adm.name}
                                </span>{' '}
                                <span className="font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                                  · {adm.email}
                                </span>
                              </div>
                              <div className="flex items-center gap-2">
                                <span
                                  className="px-2 py-0.5 rounded text-[10px]"
                                  style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}
                                >
                                  {adm.status}
                                </span>
                                {canRemoveAccountAdmin(activeActor, adm) && (
                                  <button
                                    type="button"
                                    onClick={() => onDeleteAdmin(adm.id)}
                                    className="p-1 cursor-pointer hover:opacity-75"
                                    style={{ color: 'var(--ar-danger)' }}
                                    aria-label="Remove admin"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: BUSINESS ACCOUNTS */}
      {tab === 'businesses' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'حسابات البيزنس (الشركات الفعلية)' : 'Business Accounts (Workspaces)'}
              </h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'افتح صفحة بناء الشركة لإضافة اللوجو المخصص والتفاصيل وربط واتساب وإضافة مستخدمي البيزنس (بواجهة استخدام مبسطة).'
                  : 'Open any business build page to set its custom logo, profile, WhatsApp connection, and Business Users.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowBizForm((v) => !v)}
              className="ar-btn-primary flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isAr ? 'إنشاء شركة جديدة' : 'Create Business'}</span>
            </button>
          </div>

          {showBizForm && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!bizName.trim()) return;
                await onCreateBusiness({
                  name: bizName.trim(),
                  industry: bizIndustry.trim() || 'General Business',
                  parentType: bizParentSubId ? 'sub_owner' : 'owner',
                  subOwnerId: bizParentSubId || undefined,
                });
                setBizName('');
                setBizIndustry('');
                setShowBizForm(false);
              }}
              className="ar-surface rounded-xl p-5 grid grid-cols-1 sm:grid-cols-4 gap-2"
            >
              <input
                required
                value={bizName}
                onChange={(e) => setBizName(e.target.value)}
                placeholder={isAr ? 'اسم الشركة' : 'Business name'}
                className="ar-input rounded-lg px-3 py-2 text-xs"
              />
              <input
                value={bizIndustry}
                onChange={(e) => setBizIndustry(e.target.value)}
                placeholder={isAr ? 'النشاط / المجال' : 'Industry'}
                className="ar-input rounded-lg px-3 py-2 text-xs"
              />
              {isOwnerTier && (
                <select
                  value={bizParentSubId}
                  onChange={(e) => setBizParentSubId(e.target.value)}
                  className="ar-input rounded-lg px-3 py-2 text-xs"
                >
                  <option value="">{isAr ? 'بيزنس (Business)' : 'Business'}</option>
                  {subOwners.map((s) => (
                    <option key={s.id} value={s.id}>
                      {isAr ? `سب أونر: ${s.companyName}` : `Sub-Owner: ${s.companyName}`}
                    </option>
                  ))}
                </select>
              )}
              <div className="flex items-center gap-1.5">
                <button type="submit" className="ar-btn-primary flex-1 rounded-lg px-3 py-2 text-xs font-medium cursor-pointer">
                  <Check className="w-3.5 h-3.5 inline me-1" />
                  {isAr ? 'إنشاء' : 'Create'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowBizForm(false)}
                  className="ar-btn-secondary rounded-lg px-2.5 py-2 text-xs cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {visibleTenants.map((biz) => {
              const parentSub = biz.subOwnerId
                ? subOwners.find((s) => s.id === biz.subOwnerId)
                : null;
              const bizUsers = accountAdmins.filter(
                (a) => a.scopeType === 'business' && a.scopeId === biz.id
              );
              const limit = getPlanActionLimit(biz.plan, biz.aiActionLimit);
              return (
                <div key={biz.id} className="ar-surface rounded-xl p-5 flex flex-col justify-between gap-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className="w-11 h-11 rounded-lg flex items-center justify-center shrink-0 overflow-hidden border"
                        style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
                      >
                        {biz.logoUrl ? (
                          <img
                            src={biz.logoUrl}
                            alt={biz.name}
                            className="w-full h-full object-contain p-1"
                          />
                        ) : (
                          <Building2 className="w-5 h-5" style={{ color: 'var(--ar-primary)' }} />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="font-display font-semibold text-sm truncate" style={{ color: 'var(--ar-text)' }}>
                          {biz.name}
                        </div>
                        <div className="text-xs mt-0.5 tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                          {biz.industry} · {limit} AI
                        </div>
                        <div className="text-[11px] mt-1" style={{ color: 'var(--ar-text-secondary)' }}>
                          {parentSub
                            ? isAr
                              ? `سب أونر: ${parentSub.companyName}`
                              : `Sub-Owner: ${parentSub.companyName}`
                            : isAr
                              ? 'بيزنس'
                              : 'Business'}
                          {' · '}
                          {bizUsers.length} {isAr ? 'مستخدم بيزنس' : 'business users'}
                        </div>
                      </div>
                    </div>
                    <span
                      className="text-[11px] font-medium shrink-0"
                      style={{
                        color:
                          biz.status === 'active'
                            ? 'var(--ar-success)'
                            : biz.status === 'suspended'
                              ? 'var(--ar-danger)'
                              : 'var(--ar-warning)',
                      }}
                    >
                      {biz.status}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-3 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                    <button
                      type="button"
                      onClick={() => onOpenBusinessBuild(biz.id)}
                      className="ar-btn-primary px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
                    >
                      {isAr ? 'فتح صفحة البيلد واللوجو' : 'Open Build Page'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenBusinessTeam(biz.id)}
                      className="ar-btn-secondary flex items-center gap-1 px-3 py-1.5 rounded-md text-xs cursor-pointer"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      <span>{isAr ? 'إدارة فريق الشركة' : 'Manage Team & Users'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
