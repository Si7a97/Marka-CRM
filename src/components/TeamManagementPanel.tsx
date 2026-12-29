import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Mail,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  api,
  type DeliveryFeedback,
  type EnrichedAuthAccount,
} from '../lib/api.ts';
import { canRemoveTeamUser } from '../lib/hierarchyCatalog.ts';
import type { Lang } from '../lib/i18n.ts';
import type { AuthenticatedContext, RoleName, TeamUser, Tenant } from '../types.ts';
import { Avatar } from './Avatar.tsx';

interface TeamManagementPanelProps {
  currentUser: AuthenticatedContext | null;
  tenant: Tenant;
  users: TeamUser[];
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onDeleteUser?: (id: string) => Promise<void>;
  onReloadWorkspace?: () => Promise<void>;
}

interface LinkModalState {
  title: string;
  email: string;
  activationUrl: string;
  expiresAt: string;
  delivery: DeliveryFeedback;
}

export function TeamManagementPanel({
  currentUser,
  tenant,
  users,
  lang,
  onToast,
  onDeleteUser,
  onReloadWorkspace,
}: TeamManagementPanelProps) {
  const isAr = lang === 'ar';
  const canManage = Boolean(currentUser?.permissions.includes('users:manage'));

  const [authAccounts, setAuthAccounts] = useState<EnrichedAuthAccount[]>([]);
  const [emailConfigured, setEmailConfigured] = useState<boolean>(true);
  const [loadingAccounts, setLoadingAccounts] = useState(false);

  // Invite Modal State
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePhone, setInvitePhone] = useState('');
  const [inviteTitle, setInviteTitle] = useState('');
  const [inviteRole, setInviteRole] = useState<RoleName>('Agent');
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);

  // Activation Link Result Modal
  const [linkModal, setLinkModal] = useState<LinkModalState | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Row Actions State
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);

  const loadAccounts = useCallback(async () => {
    setLoadingAccounts(true);
    try {
      const res = await api.getUsers(tenant.id);
      if (Array.isArray(res.authAccounts)) setAuthAccounts(res.authAccounts);
      if (typeof res.emailDeliveryConfigured === 'boolean') {
        setEmailConfigured(res.emailDeliveryConfigured);
      }
    } catch {
      // keep existing workspace list
    } finally {
      setLoadingAccounts(false);
    }
  }, [tenant.id]);

  useEffect(() => {
    loadAccounts();
  }, [loadAccounts]);

  const allowedInviteRoles: RoleName[] = (() => {
    if (currentUser?.hierarchyRole === 'business_admin') {
      return ['Manager', 'Agent', 'Viewer'];
    }
    if (
      currentUser?.role === 'Owner' ||
      currentUser?.hierarchyRole === 'root_owner' ||
      currentUser?.hierarchyRole === 'owner_admin'
    ) {
      return ['Admin', 'Manager', 'Agent', 'Viewer', 'Owner'];
    }
    return ['Admin', 'Manager', 'Agent', 'Viewer'];
  })();

  function getAuthAccountFor(user: TeamUser): EnrichedAuthAccount | undefined {
    return authAccounts.find((a) => a.email.toLowerCase() === user.email.toLowerCase());
  }

  async function handleCopyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      onToast(isAr ? 'تم نسخ رابط التفعيل.' : 'Activation link copied.');
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      onToast(isAr ? 'تعذر النسخ التلقائي.' : 'Could not copy automatically. Select and copy the link.', 'err');
    }
  }

  async function handleInviteSubmit(e: FormEvent) {
    e.preventDefault();
    setInviteError(null);
    setInviting(true);
    try {
      const res = await api.inviteUser(tenant.id, {
        name: inviteName.trim(),
        email: inviteEmail.trim(),
        phone: invitePhone.trim() || undefined,
        role: inviteRole,
        title: inviteTitle.trim() || undefined,
      });
      setShowInviteModal(false);
      setInviteName('');
      setInviteEmail('');
      setInvitePhone('');
      setInviteTitle('');
      setInviteRole('Agent');
      setLinkModal({
        title: isAr ? 'تم إنشاء الدعوة بنجاح' : 'Invitation Created',
        email: res.user.email,
        activationUrl: res.activationUrl || '',
        expiresAt: res.invitation?.expiresAt || '',
        delivery: res.delivery || { delivered: false, status: 'not_configured', provider: 'none' },
      });
      if (res.delivery?.delivered) {
        onToast(
          isAr
            ? `تم إرسال رابط التفعيل إلى ${res.user.email}.`
            : `Invitation email sent to ${res.user.email}.`
        );
      } else {
        onToast(
          isAr
            ? 'تم إنشاء الحساب بحالة انتظار التفعيل. انسخ الرابط وشاركه مع المستخدم.'
            : 'Account created in pending activation. Copy the link to share it with the user.'
        );
      }
      await Promise.all([loadAccounts(), onReloadWorkspace?.()]);
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'Failed to create invitation.');
    } finally {
      setInviting(false);
    }
  }

  async function handleResend(u: TeamUser) {
    setBusyUserId(u.id);
    try {
      const res = await api.resendInvitation(tenant.id, u.id);
      setLinkModal({
        title: isAr ? 'تم إصدار رابط دعوة جديد' : 'Fresh Invitation Link Ready',
        email: u.email,
        activationUrl: res.activationUrl,
        expiresAt: res.invitation.expiresAt,
        delivery: res.delivery,
      });
      await loadAccounts();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to resend invitation.', 'err');
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleRevoke(u: TeamUser) {
    setBusyUserId(u.id);
    try {
      await api.revokeInvitation(tenant.id, u.id);
      onToast(isAr ? 'تم إلغاء الدعوة المعلقة.' : 'Pending invitation revoked.');
      await loadAccounts();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to revoke invitation.', 'err');
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleResetInvite(u: TeamUser) {
    setBusyUserId(u.id);
    try {
      const res = await api.resetInvitation(tenant.id, u.id);
      setLinkModal({
        title: isAr ? 'تمت إعادة ضبط التفعيل' : 'Activation Reset',
        email: u.email,
        activationUrl: res.activationUrl,
        expiresAt: res.invitation.expiresAt,
        delivery: res.delivery,
      });
      onToast(
        isAr
          ? 'تم إنهاء الجلسات النشطة وإصدار دعوة تفعيل جديدة.'
          : 'Active sessions revoked and a fresh activation link was issued.'
      );
      await Promise.all([loadAccounts(), onReloadWorkspace?.()]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to reset activation.', 'err');
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleToggleStatus(u: TeamUser, nextStatus: 'active' | 'disabled') {
    setBusyUserId(u.id);
    try {
      await api.setUserStatus(tenant.id, u.id, nextStatus);
      onToast(
        nextStatus === 'disabled'
          ? isAr
            ? 'تم تعطيل الحساب وإنهاء جلساته النشطة.'
            : 'Account deactivated and active sessions revoked.'
          : isAr
            ? 'تمت إعادة تفعيل الحساب.'
            : 'Account reactivated.'
      );
      await Promise.all([loadAccounts(), onReloadWorkspace?.()]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update account status.', 'err');
    } finally {
      setBusyUserId(null);
    }
  }

  return (
    <div className="space-y-4">
      {!emailConfigured && canManage && (
        <div
          className="rounded-xl px-4 py-3 text-xs flex items-start gap-2.5 border"
          style={{
            backgroundColor: 'var(--ar-warning-soft)',
            borderColor: 'var(--ar-warning)',
            color: 'var(--ar-warning)',
          }}
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            {isAr
              ? 'مزود البريد الإلكتروني غير مُعد حالياً على الخادم. عند دعوة مستخدم جديد ستحصل على رابط التفعيل لنسخه وإرساله يدوياً بأمان.'
              : 'Email delivery is not configured on this server. When you invite a user, you will receive a single-use activation link to copy and share manually.'}
          </span>
        </div>
      )}

      <div className="ar-surface rounded-xl overflow-hidden">
        <div
          className="px-5 py-4 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          style={{ borderColor: 'var(--ar-border-subtle)' }}
        >
          <div>
            <h3 className="font-display text-base" style={{ color: 'var(--ar-text)' }}>
              {isAr
                ? `أعضاء الفريق والصلاحيات (${users.length})`
                : `Team Members & Access (${users.length})`}
            </h3>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'الوصول بالدعوة فقط — لا يمكن لأي مستخدم الدخول قبل تفعيل حسابه.'
                : 'Invitation-only access — new users remain locked until activated via their unique link.'}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={loadAccounts}
              disabled={loadingAccounts}
              className="ar-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAccounts ? 'animate-spin' : ''}`} />
              <span>{isAr ? 'تحديث' : 'Refresh'}</span>
            </button>
            {canManage && (
              <button
                type="button"
                onClick={() => {
                  setInviteError(null);
                  setShowInviteModal(true);
                }}
                className="ar-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>{isAr ? 'دعوة مستخدم' : 'Invite User'}</span>
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr
                className="border-b text-[11px] font-medium"
                style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
              >
                <th className="text-start px-5 py-3">{isAr ? 'العضو' : 'User'}</th>
                <th className="text-start px-4 py-3">{isAr ? 'البريد / الجوال' : 'Contact'}</th>
                <th className="text-start px-4 py-3">{isAr ? 'الدور' : 'Role'}</th>
                <th className="text-start px-4 py-3">{isAr ? 'الحالة' : 'Status'}</th>
                <th className="text-start px-4 py-3">{isAr ? 'الدخول' : 'Auth Methods'}</th>
                {canManage && <th className="text-end px-5 py-3">{isAr ? 'إجراءات' : 'Actions'}</th>}
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              {users.map((u) => {
                const authAcc = getAuthAccountFor(u);
                const isSelf = Boolean(
                  currentUser && u.email.toLowerCase() === currentUser.email.toLowerCase()
                );
                const isRootOwner = authAcc?.hierarchyRole === 'root_owner';
                const mightBeRootOwner = isRootOwner || (!authAcc && u.role === 'Owner');
                const canManageRow =
                  canManage && !isSelf && !mightBeRootOwner && canRemoveTeamUser(currentUser, u, mightBeRootOwner);
                const effectiveStatus = authAcc?.status || (u.status === 'invited' ? 'pending_activation' : u.status);
                const latestInv = authAcc?.latestInvitation;
                const providers = authAcc?.authProviders || [];
                const isBusy = busyUserId === u.id;
                const isConfirming = confirmDeleteUserId === u.id;

                const statusLabel =
                  effectiveStatus === 'pending_activation'
                    ? isAr
                      ? 'بانتظار التفعيل'
                      : 'Pending Activation'
                    : effectiveStatus === 'disabled'
                      ? isAr
                        ? 'معطّل'
                        : 'Disabled'
                      : isAr
                        ? 'نشط'
                        : 'Active';
                const statusColor =
                  effectiveStatus === 'pending_activation'
                    ? 'var(--ar-warning)'
                    : effectiveStatus === 'disabled'
                      ? 'var(--ar-danger)'
                      : 'var(--ar-success)';

                return (
                  <tr key={u.id}>
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={u.name} src={u.avatarUrl} size="sm" />
                        <div>
                          <div className="font-medium text-[13px]" style={{ color: 'var(--ar-text)' }}>
                            {u.name}
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                            {u.title}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-mono text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                        {u.email}
                      </div>
                      {(authAcc?.phone || u.phone) && (
                        <div className="text-[11px] font-mono mt-0.5 flex items-center gap-1" style={{ color: 'var(--ar-text-muted)' }}>
                          <span>{authAcc?.phone || u.phone}</span>
                          {authAcc?.phoneVerified && (
                            <span style={{ color: 'var(--ar-success)' }} title="Verified">
                              <CheckCircle2 className="w-3 h-3" />
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isRootOwner ? (isAr ? 'المالك الرئيسي' : 'Root Owner') : u.role}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-semibold" style={{ color: statusColor }}>
                        {statusLabel}
                      </div>
                      {latestInv && effectiveStatus === 'pending_activation' && (
                        <div className="text-[10px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                          {isAr ? `الدعوة: ${latestInv.status}` : `Invite: ${latestInv.status}`}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                      {providers.length === 0 ? (
                        <span style={{ color: 'var(--ar-text-muted)' }}>—</span>
                      ) : (
                        <div className="flex items-center gap-2">
                          {providers.includes('password') && (
                            <span className="inline-flex items-center gap-1 text-[11px]">
                              <KeyRound className="w-3 h-3" /> {isAr ? 'كلمة مرور' : 'Password'}
                            </span>
                          )}
                          {providers.includes('google') && (
                            <span className="inline-flex items-center gap-1 text-[11px]">
                              <ShieldCheck className="w-3 h-3" /> Google
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    {canManage && (
                      <td className="px-5 py-3 text-end">
                        {isSelf ? (
                          <span className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                            {isAr ? 'أنت' : 'You'}
                          </span>
                        ) : !canManageRow ? (
                          <span className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                            {isAr ? 'محمي' : 'Protected'}
                          </span>
                        ) : isConfirming ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={async () => {
                                if (!onDeleteUser) return;
                                setBusyUserId(u.id);
                                try {
                                  await onDeleteUser(u.id);
                                  setConfirmDeleteUserId(null);
                                  await loadAccounts();
                                } finally {
                                  setBusyUserId(null);
                                }
                              }}
                              className="px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer disabled:opacity-60"
                              style={{ backgroundColor: 'var(--ar-danger)', color: '#fff' }}
                            >
                              {isAr ? 'تأكيد الحذف' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteUserId(null)}
                              className="ar-btn-secondary px-2 py-1 rounded-md text-[11px] cursor-pointer"
                            >
                              {isAr ? 'إلغاء' : 'Cancel'}
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                            {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            {effectiveStatus === 'pending_activation' && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleResend(u)}
                                  className="ar-btn-secondary px-2 py-1 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                  title={isAr ? 'إعادة إرسال رابط التفعيل' : 'Resend invitation'}
                                >
                                  <Mail className="w-3 h-3" />
                                  <span>{isAr ? 'إعادة إرسال' : 'Resend'}</span>
                                </button>
                                {latestInv?.status === 'pending' && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleRevoke(u)}
                                    className="ar-btn-secondary px-2 py-1 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                    style={{ color: 'var(--ar-warning)' }}
                                  >
                                    <Ban className="w-3 h-3" />
                                    <span>{isAr ? 'إلغاء الدعوة' : 'Revoke'}</span>
                                  </button>
                                )}
                              </>
                            )}
                            {effectiveStatus === 'active' && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleResetInvite(u)}
                                  className="ar-btn-secondary px-2 py-1 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                  title={isAr ? 'إعادة ضبط التفعيل' : 'Reset activation invite'}
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  <span>{isAr ? 'إعادة ضبط' : 'Reset'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleToggleStatus(u, 'disabled')}
                                  className="ar-btn-secondary px-2 py-1 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                  style={{ color: 'var(--ar-warning)' }}
                                >
                                  <Ban className="w-3 h-3" />
                                  <span>{isAr ? 'تعطيل' : 'Deactivate'}</span>
                                </button>
                              </>
                            )}
                            {effectiveStatus === 'disabled' && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleToggleStatus(u, 'active')}
                                  className="ar-btn-secondary px-2 py-1 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                  style={{ color: 'var(--ar-success)' }}
                                >
                                  <CheckCircle2 className="w-3 h-3" />
                                  <span>{isAr ? 'تفعيل' : 'Reactivate'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleResetInvite(u)}
                                  className="ar-btn-secondary px-2 py-1 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  <span>{isAr ? 'دعوة جديدة' : 'Reset'}</span>
                                </button>
                              </>
                            )}
                            {onDeleteUser && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteUserId(u.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium cursor-pointer hover:opacity-80"
                                style={{ color: 'var(--ar-danger)' }}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>{isAr ? 'حذف' : 'Remove'}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Invite User Modal */}
      {showInviteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div
            className="ar-surface ar-surface-brand w-full max-w-md rounded-2xl p-6 space-y-5 border"
            style={{ borderColor: 'var(--ar-text)' }}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-xl">
                  {isAr ? 'دعوة مستخدم جديد' : 'Invite Team Member'}
                </h3>
                <p className="text-xs mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? `سيُنشأ الحساب بحالة "بانتظار التفعيل" داخل مساحة عمل ${tenant.name}.`
                    : `Account starts in Pending Activation within ${tenant.name}.`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="p-1.5 rounded-lg cursor-pointer hover:opacity-80"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {inviteError && (
              <div
                className="rounded-lg px-3 py-2 text-xs flex items-start gap-2 border"
                style={{
                  backgroundColor: 'var(--ar-danger-soft)',
                  borderColor: 'var(--ar-danger)',
                  color: 'var(--ar-danger)',
                }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{inviteError}</span>
              </div>
            )}

            <form onSubmit={handleInviteSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold mb-1">
                  {isAr ? 'الاسم الكامل' : 'Full Name'} *
                </label>
                <input
                  required
                  minLength={2}
                  maxLength={80}
                  type="text"
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder={isAr ? 'أحمد علي' : 'Sarah Hassan'}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">
                  {isAr ? 'البريد الإلكتروني' : 'Email Address'} *
                </label>
                <input
                  required
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="name@company.com"
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold mb-1">
                  {isAr ? 'رقم الجوال (اختياري)' : 'Mobile Number (Optional)'}
                </label>
                <input
                  type="tel"
                  value={invitePhone}
                  onChange={(e) => setInvitePhone(e.target.value)}
                  placeholder="+201000000000"
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm font-mono"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    {isAr ? 'الدور والصلاحية' : 'Role'} *
                  </label>
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as RoleName)}
                    className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                  >
                    {allowedInviteRoles.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">
                    {isAr ? 'المسمى الوظيفي' : 'Job Title'}
                  </label>
                  <input
                    type="text"
                    value={inviteTitle}
                    onChange={(e) => setInviteTitle(e.target.value)}
                    placeholder={isAr ? 'مبيعات / دعم' : 'Sales / Support'}
                    className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowInviteModal(false)}
                  className="ar-btn-secondary px-4 py-2 rounded-lg text-xs cursor-pointer"
                >
                  {isAr ? 'إلغاء' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={inviting}
                  className="ar-btn-primary px-4 py-2 rounded-lg text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {inviting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isAr ? 'إنشاء وإرسال الدعوة' : 'Create & Send Invite'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Activation Link Result Modal */}
      {linkModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div
            className="ar-surface ar-surface-brand w-full max-w-lg rounded-2xl p-6 space-y-4 border"
            style={{ borderColor: 'var(--ar-text)' }}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-xl">{linkModal.title}</h3>
                <p className="text-xs mt-0.5 font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                  {linkModal.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLinkModal(null)}
                className="p-1.5 rounded-lg cursor-pointer"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div
              className="rounded-lg px-3.5 py-2.5 text-xs flex items-start gap-2 border"
              style={{
                backgroundColor: linkModal.delivery.delivered
                  ? 'var(--ar-success-soft)'
                  : 'var(--ar-warning-soft)',
                borderColor: linkModal.delivery.delivered
                  ? 'var(--ar-success)'
                  : 'var(--ar-warning)',
                color: linkModal.delivery.delivered
                  ? 'var(--ar-success)'
                  : 'var(--ar-warning)',
              }}
            >
              {linkModal.delivery.delivered ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>
                {linkModal.delivery.delivered
                  ? isAr
                    ? `تم إرسال البريد الإلكتروني عبر ${linkModal.delivery.provider}.`
                    : `Invitation email delivered via ${linkModal.delivery.provider}.`
                  : isAr
                    ? 'لم يتم إرسال البريد تلقائياً لأن مزود البريد غير مُعد. انسخ رابط التفعيل أدناه وأرسله للمستخدم.'
                    : linkModal.delivery.reason ||
                      'Email provider is not configured. Copy and share this single-use activation link securely.'}
              </span>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">
                {isAr ? 'رابط التفعيل لمرة واحدة' : 'Single-Use Activation Link'}
              </label>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  type="text"
                  value={linkModal.activationUrl}
                  className="ar-input flex-1 rounded-lg px-3 py-2 text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={() => handleCopyUrl(linkModal.activationUrl)}
                  className="ar-btn-primary px-3.5 py-2 rounded-lg text-xs inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  {copiedUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedUrl ? (isAr ? 'نُسخ' : 'Copied') : isAr ? 'نسخ' : 'Copy'}</span>
                </button>
              </div>
              <p className="text-[11px] mt-1.5" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? `تنتهي صلاحية هذا الرابط في ${new Date(linkModal.expiresAt).toLocaleString('ar-EG')}.`
                  : `Expires ${new Date(linkModal.expiresAt).toLocaleString('en-US')}.`}
              </p>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setLinkModal(null)}
                className="ar-btn-secondary px-4 py-2 rounded-lg text-xs cursor-pointer"
              >
                {isAr ? 'تم' : 'Done'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
