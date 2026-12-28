import { useState } from 'react';
import { Check, CreditCard, ShieldCheck, Trash2, UserPlus, X } from 'lucide-react';
import type { AccountAdmin, SubOwner, Tenant } from '../types.ts';
import { PERMISSION_DEFINITIONS } from '../lib/hierarchyCatalog.ts';
import type { Lang } from '../lib/i18n.ts';

interface SubscriptionPageProps {
  subOwner: SubOwner | null;
  childBusinesses: Tenant[];
  subAdmins: AccountAdmin[];
  currentUserEmail?: string;
  canDeleteSubAdmins?: boolean;
  lang: Lang;
  onCreateSubAdmin: (body: { name: string; email: string; phone?: string }) => Promise<void>;
  onDeleteAdmin: (id: string) => Promise<void>;
}

export function SubscriptionPage({
  subOwner,
  childBusinesses,
  subAdmins,
  currentUserEmail,
  canDeleteSubAdmins = true,
  lang,
  onCreateSubAdmin,
  onDeleteAdmin,
}: SubscriptionPageProps) {
  const isAr = lang === 'ar';
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');

  if (!subOwner) {
    return (
      <div className="p-6 max-w-[900px] mx-auto">
        <div className="ar-surface rounded-xl p-8 text-center space-y-2">
          <CreditCard className="w-8 h-8 mx-auto" style={{ color: 'var(--ar-primary)' }} />
          <h2 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'حساب الأونر الرئيسي — بدون قيود اشتراك' : 'Root Owner Account — Unrestricted Access'}
          </h2>
          <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'يمكنك إدارة اشتراكات وصلاحيات كل سب أونر من صفحة الحسابات والصلاحيات.'
              : 'Switch into any Sub-Owner account from Accounts & Roles to preview their subscription & permissions page.'}
          </p>
        </div>
      </div>
    );
  }

  const quotaPct = Math.min(
    100,
    Math.round((childBusinesses.length / Math.max(1, subOwner.maxBusinesses)) * 100)
  );

  return (
    <div className="p-4 sm:p-6 max-w-[1040px] mx-auto space-y-5">
      {/* Subscription Overview */}
      <div className="ar-surface rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
            >
              <CreditCard className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                {subOwner.companyName} · {subOwner.plan}
              </h2>
              <div className="text-xs mt-0.5 tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                ${subOwner.monthlyPriceUsd} / {subOwner.billingCycle === 'annual' ? (isAr ? 'سنوياً' : 'year') : (isAr ? 'شهرياً' : 'month')}
                {' · '}
                {isAr ? `تاريخ التجديد: ${subOwner.renewalDate}` : `Renewal date: ${subOwner.renewalDate}`}
              </div>
            </div>
          </div>
          <span
            className="text-xs font-semibold"
            style={{ color: subOwner.status === 'active' ? 'var(--ar-success)' : 'var(--ar-danger)' }}
          >
            {subOwner.status === 'active'
              ? isAr
                ? 'الاشتراك نشط'
                : 'Active Subscription'
              : isAr
                ? 'الحساب موقوف من الأونر'
                : 'Suspended by Owner'}
          </span>
        </div>

        {/* Workspace Quota */}
        <div className="p-4 rounded-xl space-y-2" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
          <div className="flex items-center justify-between text-xs">
            <span style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr ? 'استخدام الشركات المعزولة' : 'Business Workspaces Quota'}
            </span>
            <span className="font-mono font-semibold tabular-nums" style={{ color: 'var(--ar-text)' }}>
              {childBusinesses.length} / {subOwner.maxBusinesses}
            </span>
          </div>
          <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--ar-border-subtle)' }}>
            <div
              className="h-full rounded-full transition-all"
              style={{ width: `${quotaPct}%`, backgroundColor: 'var(--ar-primary)' }}
            />
          </div>
        </div>
      </div>

      {/* Permissions Granted by Owner */}
      <div className="ar-surface rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
          <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'الصلاحيات المحددة من الأونر' : 'Permissions Granted by Owner'}
          </h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {PERMISSION_DEFINITIONS.map((perm) => {
            const granted = subOwner.permissions[perm.key];
            return (
              <div
                key={perm.key}
                className="p-3 rounded-xl border space-y-1"
                style={{
                  backgroundColor: 'var(--ar-surface-muted)',
                  borderColor: 'var(--ar-border-subtle)',
                  opacity: granted ? 1 : 0.55,
                }}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-medium" style={{ color: 'var(--ar-text)' }}>
                  <span>{isAr ? perm.labelAr : perm.labelEn}</span>
                  {granted ? (
                    <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-success)' }} />
                  ) : (
                    <X className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
                  )}
                </div>
                <p className="text-[11px] leading-snug" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? perm.descAr : perm.descEn}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      {/* Sub-Owner Assistant Admins */}
      {subOwner.permissions.canManageAdmins && (
        <div className="ar-surface rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                {isAr
                  ? `الأدمن المساعدين لحسابك (${subAdmins.length} · عدد مفتوح)`
                  : `Your Assistant Admins (${subAdmins.length} · Unlimited)`}
              </h3>
              <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'الأدمن المضاف يمتلك نفس صلاحياتك ونفس نطاق شركاتك.'
                  : 'Assistant admins inherit your exact granted permissions and business scope.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="ar-btn-primary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>{isAr ? 'إضافة أدمن' : 'Add Admin'}</span>
            </button>
          </div>

          {showAdd && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!name.trim() || !email.trim()) return;
                await onCreateSubAdmin({
                  name: name.trim(),
                  email: email.trim(),
                  phone: phone.trim() || undefined,
                });
                setName('');
                setEmail('');
                setPhone('');
                setShowAdd(false);
              }}
              className="p-3 rounded-xl grid grid-cols-1 sm:grid-cols-4 gap-2"
              style={{ backgroundColor: 'var(--ar-surface-muted)' }}
            >
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={isAr ? 'الاسم' : 'Name'}
                className="ar-input rounded-lg px-3 py-2 text-xs"
              />
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="email@partner.com"
                className="ar-input rounded-lg px-3 py-2 text-xs"
              />
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+20 100 000 0000"
                className="ar-input rounded-lg px-3 py-2 text-xs font-mono"
              />
              <div className="flex items-center gap-1">
                <button type="submit" className="ar-btn-primary flex-1 rounded-lg px-3 py-2 text-xs font-medium cursor-pointer">
                  {isAr ? 'إضافة' : 'Add'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="ar-btn-secondary rounded-lg px-2.5 py-2 text-xs cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </form>
          )}

          <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            {subAdmins.map((adm) => (
              <div key={adm.id} className="py-3 flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-medium" style={{ color: 'var(--ar-text)' }}>
                    {adm.name}
                  </div>
                  <div className="text-xs font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                    {adm.email}
                  </div>
                </div>
                {canDeleteSubAdmins &&
                  adm.email.toLowerCase() !== (currentUserEmail || '').toLowerCase() && (
                    <button
                      type="button"
                      onClick={() => onDeleteAdmin(adm.id)}
                      className="p-1.5 rounded cursor-pointer hover:opacity-75"
                      style={{ color: 'var(--ar-danger)' }}
                      aria-label={isAr ? 'حذف الأدمن' : 'Remove admin'}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
