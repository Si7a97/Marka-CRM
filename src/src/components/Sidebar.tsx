import {
  BarChart3,
  Building2,
  ChevronDown,
  CreditCard,
  Globe,
  Kanban,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Moon,
  Settings,
  Shield,
  SlidersHorizontal,
  Sun,
  Users,
  Workflow,
  X,
} from 'lucide-react';
import type { ActiveActor, AuthenticatedContext, SubOwner, Tenant, WhatsAppSession } from '../types.ts';
import { navLabels, t, type Lang, type PageKey } from '../lib/i18n.ts';
import { Avatar } from './Avatar.tsx';

interface SidebarProps {
  currentUser?: AuthenticatedContext | null;
  activePage: PageKey;
  onNavigate: (page: PageKey) => void;
  tenants: Tenant[];
  currentTenant: Tenant;
  onSelectTenant: (tenantId: string) => void;
  session: WhatsAppSession | null;
  privateUnread: number;
  groupUnread: number;
  activeActor: ActiveActor;
  subOwners: SubOwner[];
  onSwitchToOwner?: () => void;
  onSignOut?: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  lang: Lang;
  onToggleLang: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const OWNER_NAV_ITEMS: Array<{ key: PageKey; icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', icon: LayoutDashboard },
  { key: 'contacts', icon: Users },
  { key: 'inbox', icon: MessageSquare },
  { key: 'opportunities', icon: Kanban },
  { key: 'automation', icon: Workflow },
  { key: 'analytics', icon: BarChart3 },
  { key: 'business_build', icon: Building2 },
  { key: 'hierarchy', icon: Shield },
  { key: 'settings', icon: Settings },
];

const SUB_OWNER_NAV_ITEMS: Array<{ key: PageKey; icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', icon: LayoutDashboard },
  { key: 'contacts', icon: Users },
  { key: 'inbox', icon: MessageSquare },
  { key: 'opportunities', icon: Kanban },
  { key: 'automation', icon: Workflow },
  { key: 'analytics', icon: BarChart3 },
  { key: 'business_build', icon: Building2 },
  { key: 'subscription', icon: CreditCard },
  { key: 'hierarchy', icon: Shield },
  { key: 'settings', icon: Settings },
];

// Business User / Assistant Admin: strictly limited to operational CRM + personal UX settings
const BUSINESS_USER_NAV_ITEMS: Array<{ key: PageKey; icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', icon: LayoutDashboard },
  { key: 'contacts', icon: Users },
  { key: 'inbox', icon: MessageSquare },
  { key: 'analytics', icon: BarChart3 },
  { key: 'settings', icon: Settings },
  { key: 'ux_settings', icon: SlidersHorizontal },
];

export function Sidebar({
  currentUser,
  activePage,
  onNavigate,
  tenants,
  currentTenant,
  onSelectTenant,
  session,
  privateUnread,
  groupUnread,
  activeActor,
  subOwners,
  onSignOut,
  theme,
  onToggleTheme,
  lang,
  onToggleLang,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const isAr = lang === 'ar';
  const isConnected = session?.status === 'Connected';
  const isBusinessUser = activeActor.role === 'business_user';
  const isSubOwnerTier = activeActor.role === 'sub_owner' || activeActor.role === 'sub_owner_admin';
  const isRootOwner = activeActor.role === 'owner';

  const navItems = isBusinessUser
    ? BUSINESS_USER_NAV_ITEMS
    : isSubOwnerTier
      ? SUB_OWNER_NAV_ITEMS
      : OWNER_NAV_ITEMS;

  const visibleTenants = isBusinessUser
    ? tenants.filter((ten) => ten.id === currentTenant.id)
    : isSubOwnerTier
      ? tenants.filter((ten) => ten.subOwnerId === activeActor.subOwnerId)
      : tenants;

  const currentSubOwner = isSubOwnerTier
    ? subOwners.find((s) => s.id === activeActor.subOwnerId)
    : null;

  const roleBadgeLabel =
    activeActor.role === 'owner'
      ? isAr ? 'الأونر الرئيسي' : 'Root Owner'
      : activeActor.role === 'owner_admin'
        ? isAr ? 'أدمن الأونر' : 'Owner Admin'
        : activeActor.role === 'sub_owner'
          ? isAr ? 'سب أونر' : 'Sub-Owner'
          : activeActor.role === 'sub_owner_admin'
            ? isAr ? 'أدمن سب أونر' : 'Sub-Owner Admin'
            : isAr ? 'مستخدم بيزنس' : 'Business User';

  const content = (
    <aside
      className="flex flex-col h-full w-[252px] shrink-0 border-e"
      style={{
        backgroundColor: 'var(--ar-surface)',
        borderColor: 'var(--ar-border)',
      }}
    >
      {/* Official AutoRebh Brand Mark (opposite side of TopBar custom business logo) */}
      <div className="h-15 px-4 flex items-center justify-between border-b shrink-0" style={{ borderColor: 'var(--ar-border-subtle)' }}>
        <div className="flex items-center min-w-0">
          <div className="rounded-md dark:bg-white/95 dark:px-2 dark:py-1 flex items-center">
            <img
              src="/assets/aistudio/___c58d39d6.png"
              alt="AutoRebh CRM"
              className="h-7 w-auto max-w-[178px] object-contain select-none"
            />
          </div>
        </div>
        <button
          onClick={onCloseMobile}
          className="lg:hidden p-1.5 rounded-md hover:opacity-75"
          style={{ color: 'var(--ar-text-muted)' }}
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Role indicator & quick link to profile/settings */}
      <div className="px-4 pt-3 pb-1 shrink-0 space-y-2">
        <div
          className="px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 text-[11px]"
          style={{ backgroundColor: 'var(--ar-surface-muted)' }}
        >
          <div
            onClick={() => {
              onNavigate('settings');
              onCloseMobile();
            }}
            className="flex items-center gap-2 min-w-0 cursor-pointer hover:opacity-85 transition-opacity"
            title={isAr ? 'عرض الملف الشخصي والإعدادات' : 'View Profile & Settings'}
          >
            <Avatar
              name={activeActor.name}
              src={currentUser?.avatarUrl}
              size="sm"
            />
            <div className="min-w-0">
              <div className="font-semibold truncate" style={{ color: 'var(--ar-primary-ink)' }}>
                {roleBadgeLabel}
              </div>
              <div className="truncate" style={{ color: 'var(--ar-text-muted)' }}>
                {currentSubOwner ? currentSubOwner.companyName : activeActor.name}
              </div>
            </div>
          </div>
          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              title={isAr ? 'تسجيل الخروج' : 'Sign Out'}
              className="ar-btn-secondary px-2 py-1 rounded text-[10px] font-medium shrink-0 cursor-pointer flex items-center gap-1"
            >
              <LogOut className="w-3 h-3" />
              <span>{isAr ? 'خروج' : 'Sign Out'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Multi-Tenant Switcher (hidden for single-business users or single authorized workspace) */}
      {!isBusinessUser && visibleTenants.length > 1 && (
        <div className="px-4 pt-2 pb-2 shrink-0">
          <label className="block text-[11px] font-medium mb-1.5 px-1" style={{ color: 'var(--ar-text-muted)' }}>
            {t('workspace', lang)}
          </label>
          <div className="relative">
            <select
              value={currentTenant.id}
              onChange={(e) => onSelectTenant(e.target.value)}
              className="ar-input w-full appearance-none rounded-lg px-3 py-2 pe-8 text-xs font-medium cursor-pointer"
            >
              {visibleTenants.map((ten) => (
                <option key={ten.id} value={ten.id}>
                  {ten.name}
                </option>
              ))}
            </select>
            <ChevronDown
              className="w-3.5 h-3.5 pointer-events-none absolute top-1/2 -translate-y-1/2 end-2.5"
              style={{ color: 'var(--ar-text-muted)' }}
            />
          </div>
        </div>
      )}

      {/* Main Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5">
        {navItems.map(({ key, icon: Icon }) => {
          const isActive =
            activePage === key ||
            (key === 'inbox' && (activePage === 'private_inbox' || activePage === 'group_inbox')) ||
            (key === 'settings' && activePage === 'ai_agents');
          const unread = key === 'inbox' ? privateUnread + groupUnread : 0;
          return (
            <button
              key={key}
              onClick={() => {
                onNavigate(key);
                onCloseMobile();
              }}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              style={
                isActive
                  ? {
                      backgroundColor: 'var(--ar-primary-soft)',
                      color: 'var(--ar-primary-ink)',
                    }
                  : {
                      color: 'var(--ar-text-secondary)',
                    }
              }
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon className="w-4 h-4 shrink-0" strokeWidth={isActive ? 2.1 : 1.75} />
                <span className="truncate">{navLabels[key][lang]}</span>
              </span>
              {unread > 0 && (
                <span
                  className="text-[11px] font-mono font-semibold tabular-nums"
                  style={{ color: isActive ? 'var(--ar-primary-ink)' : 'var(--ar-text-muted)' }}
                >
                  {unread}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Preferences & WhatsApp Status (status shortcut hidden from business_user) */}
      <div className="px-4 py-3.5 border-t space-y-3 shrink-0" style={{ borderColor: 'var(--ar-border-subtle)' }}>
        <button
          type="button"
          onClick={() => {
            if (isBusinessUser) return;
            onNavigate('settings');
            onCloseMobile();
          }}
          className={`w-full flex items-center justify-between gap-2 text-start px-2.5 py-2 rounded-lg transition-colors ${isBusinessUser ? 'cursor-default' : 'cursor-pointer'}`}
          style={{ backgroundColor: 'var(--ar-surface-muted)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: isConnected ? 'var(--ar-success)' : 'var(--ar-warning)' }}
              />
              <span>
                {isBusinessUser
                  ? lang === 'ar'
                    ? 'جلسة الشركة المشتركة'
                    : 'Shared WhatsApp'
                  : t('whatsappStatus', lang)}
              </span>
              <span aria-hidden="true">·</span>
              <span style={{ color: isConnected ? 'var(--ar-success)' : 'var(--ar-warning)' }}>
                {isConnected
                  ? lang === 'ar'
                    ? 'متصل'
                    : 'Connected'
                  : session?.status || 'Disconnected'}
              </span>
            </div>
            <div className="text-xs font-mono truncate mt-0.5 tabular-nums" dir="ltr" style={{ color: 'var(--ar-text)' }}>
              {isConnected
                ? session?.phoneNumber || 'Connected'
                : isBusinessUser
                  ? lang === 'ar'
                    ? 'يديرها أدمن الشركة'
                    : 'Managed by admin'
                  : session?.phoneNumber || 'Not linked'}
            </div>
          </div>
        </button>

        <div className="flex items-center gap-1.5">
          <button
            onClick={onToggleTheme}
            className="ar-btn-secondary flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
            <span>{theme === 'light' ? t('darkMode', lang) : t('lightMode', lang)}</span>
          </button>
          <button
            onClick={onToggleLang}
            className="ar-btn-secondary flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>{lang === 'en' ? 'العربية' : 'English'}</span>
          </button>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden lg:flex h-full shrink-0">{content}</div>
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="fixed inset-0 bg-black/40" onClick={onCloseMobile} />
          <div className="relative z-10 h-full">{content}</div>
        </div>
      )}
    </>
  );
}
