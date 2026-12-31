import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Bell,
  Bot,
  Building2,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  CreditCard,
  FileText,
  Globe,
  HardDrive,
  Kanban,
  LayoutDashboard,
  LayoutList,
  LogOut,
  MessageSquare,
  MessageSquareQuote,
  Moon,
  Plug,
  Settings,
  Share2,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Tag,
  User,
  Users,
  Workflow,
  X,
} from 'lucide-react';
import type { ActiveActor, AuthenticatedContext, Tenant, WhatsAppSession } from '../types.ts';
import type { SettingsTab } from '../pages/SettingsPage.tsx';
import { navLabels, t, type Lang, type PageKey } from '../lib/i18n.ts';
import { Avatar } from './Avatar.tsx';
import { MarkaLogo } from './MarkaLogo.tsx';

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
  notificationUnread?: number;
  activeActor: ActiveActor;
  onSwitchToOwner?: () => void;
  onSignOut?: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  lang: Lang;
  onToggleLang: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  activeSettingsTab?: SettingsTab;
  integrationsSubTab?: 'ghl' | 'social' | 'google';
  onSelectSettingsTab?: (tab: SettingsTab, integrationsSub?: 'ghl' | 'social' | 'google') => void;
  onBackFromSettings?: () => void;
  backFromSettingsLabel?: string;
}

const OWNER_NAV_ITEMS: Array<{ key: PageKey; icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', icon: LayoutDashboard },
  { key: 'contacts', icon: Users },
  { key: 'inbox', icon: MessageSquare },
  { key: 'calendar', icon: CalendarDays },
  { key: 'social', icon: Share2 },
  { key: 'social_wall', icon: LayoutList },
  { key: 'opportunities', icon: Kanban },
  { key: 'team', icon: CheckSquare },
  { key: 'automation', icon: Workflow },
  { key: 'analytics', icon: BarChart3 },
  { key: 'storage', icon: HardDrive },
  { key: 'notifications', icon: Bell },
  { key: 'business_build', icon: Building2 },
  { key: 'hierarchy', icon: Shield },
  { key: 'settings', icon: Settings },
];

const BUSINESS_ADMIN_NAV_ITEMS: Array<{ key: PageKey; icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', icon: LayoutDashboard },
  { key: 'contacts', icon: Users },
  { key: 'inbox', icon: MessageSquare },
  { key: 'calendar', icon: CalendarDays },
  { key: 'social', icon: Share2 },
  { key: 'social_wall', icon: LayoutList },
  { key: 'opportunities', icon: Kanban },
  { key: 'team', icon: CheckSquare },
  { key: 'analytics', icon: BarChart3 },
  { key: 'storage', icon: HardDrive },
  { key: 'notifications', icon: Bell },
  { key: 'business_build', icon: Building2 },
  { key: 'settings', icon: Settings },
  { key: 'ux_settings', icon: SlidersHorizontal },
];

// Editor / Business User: strictly limited to operational CRM + personal UX settings
const BUSINESS_USER_NAV_ITEMS: Array<{ key: PageKey; icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', icon: LayoutDashboard },
  { key: 'contacts', icon: Users },
  { key: 'inbox', icon: MessageSquare },
  { key: 'calendar', icon: CalendarDays },
  { key: 'team', icon: CheckSquare },
  { key: 'analytics', icon: BarChart3 },
  { key: 'storage', icon: HardDrive },
  { key: 'notifications', icon: Bell },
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
  notificationUnread = 0,
  activeActor,
  onSignOut,
  theme,
  onToggleTheme,
  lang,
  onToggleLang,
  mobileOpen,
  onCloseMobile,
  activeSettingsTab = 'whatsapp',
  integrationsSubTab = 'ghl',
  onSelectSettingsTab,
  onBackFromSettings,
  backFromSettingsLabel,
}: SidebarProps) {
  const isAr = lang === 'ar';
  const isConnected = session?.status === 'Connected';
  const isPlatformScope = currentUser ? currentUser.platformScope === 'platform' : activeActor.role === 'owner' || activeActor.role === 'owner_admin';
  const isBusinessAdmin = currentUser?.hierarchyRole === 'business_admin' || activeActor.role === 'business_admin';
  const isBusinessUser = !isPlatformScope && !isBusinessAdmin;

  const navItems = isPlatformScope
    ? OWNER_NAV_ITEMS
    : isBusinessAdmin
      ? BUSINESS_ADMIN_NAV_ITEMS
      : BUSINESS_USER_NAV_ITEMS;

  const isSettingsMode = (activePage === 'settings' || activePage === 'ai_agents') && Boolean(onSelectSettingsTab);
  const effectiveSettingsTab: SettingsTab = activePage === 'ai_agents' ? 'ai' : activeSettingsTab;
  const canManageTeam = isPlatformScope || isBusinessAdmin;

  interface SettingsNavItem {
    id: string;
    tab: SettingsTab;
    sub?: 'ghl' | 'social' | 'google';
    label: string;
    icon: typeof Settings;
    visible: boolean;
  }

  const settingsSections: Array<{ title: string; items: SettingsNavItem[] }> = [
    {
      title: isAr ? 'حساب البزنس' : 'Business Account',
      items: [
        { id: 'company', tab: 'company', label: isAr ? 'ملف البزنس' : 'Business Profile', icon: Building2, visible: isPlatformScope || isBusinessAdmin },
        { id: 'team', tab: 'team', label: isAr ? 'الفريق والصلاحيات' : 'Team & Roles', icon: Users, visible: canManageTeam },
        { id: 'subscription', tab: 'subscription', label: isAr ? 'الاشتراك والاستخدام' : 'Subscription & Usage', icon: CreditCard, visible: true },
        { id: 'schema', tab: 'schema', label: isAr ? 'التاجات والبايب لاين' : 'Tags & Pipeline', icon: Tag, visible: isPlatformScope },
      ],
    },
    {
      title: isAr ? 'الحساب' : 'Account',
      items: [
        { id: 'profile', tab: 'profile', label: isAr ? 'الملف الشخصي' : 'My Profile', icon: User, visible: true },
        { id: 'snippets', tab: 'snippets', label: isAr ? 'القوالب السريعة' : 'Snippets', icon: MessageSquareQuote, visible: true },
      ],
    },
    {
      title: isAr ? 'القنوات والتكاملات' : 'Channels & Integrations',
      items: [
        { id: 'whatsapp', tab: 'whatsapp', label: isAr ? 'جلسة واتساب' : 'WhatsApp Session', icon: Smartphone, visible: isPlatformScope },
        { id: 'social', tab: 'social', label: isAr ? 'التواصل الاجتماعي' : 'Social Media', icon: Share2, visible: isPlatformScope || isBusinessAdmin },
        { id: 'integrations', tab: 'integrations', label: isAr ? 'التكاملات (Google & GHL)' : 'Integrations', icon: Plug, visible: isPlatformScope },
      ],
    },
    {
      title: isAr ? 'الذكاء والمنصة' : 'AI & Platform',
      items: [
        { id: 'ai', tab: 'ai', label: isAr ? 'إعدادات الذكاء الاصطناعي' : 'AI Settings', icon: Bot, visible: isPlatformScope },
        { id: 'platform', tab: 'platform', label: isAr ? 'حسابات الشركات' : 'Tenants & Usage', icon: Globe, visible: isPlatformScope },
        { id: 'audit', tab: 'audit', label: isAr ? 'سجل التدقيق' : 'Audit Logs', icon: FileText, visible: isPlatformScope },
      ],
    },
  ];

  const visibleTenants = tenants;

  const roleBadgeLabel =
    activeActor.role === 'owner'
      ? isAr ? 'الأونر الرئيسي' : 'Root Owner'
      : activeActor.role === 'owner_admin'
        ? isAr ? 'أدمن الأونر' : 'Owner Admin'
        : isBusinessAdmin
          ? isAr ? 'أدمن البزنس' : 'Business Admin'
          : isAr ? 'محرر / مستخدم' : 'Editor';

  const content = (
    <aside
      className="marka-sidebar flex flex-col h-full w-[252px] shrink-0 border-e"
      style={{
        backgroundColor: 'var(--ar-sidebar-bg)',
        borderColor: 'var(--ar-sidebar-border)',
      }}
    >
      {/* Official MARKA Brand Mark (opposite side of TopBar custom business logo) */}
      <div className="h-15 px-4 flex items-center justify-between border-b shrink-0" style={{ borderColor: 'var(--ar-sidebar-border)' }}>
        <div className="flex items-center min-w-0">
          <MarkaLogo lang={lang} height={34} />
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
          className="px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 text-[11px] border"
          style={{ backgroundColor: 'var(--ar-sidebar-card)', borderColor: 'var(--ar-sidebar-border)' }}
        >
          <div
            onClick={() => {
              if (onSelectSettingsTab) {
                onSelectSettingsTab('profile');
              } else {
                onNavigate('settings');
              }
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
              <div className="font-semibold truncate" style={{ color: 'var(--ar-primary)' }}>
                {roleBadgeLabel}
              </div>
              <div className="truncate" style={{ color: 'var(--ar-sidebar-muted)' }}>
                {activeActor.name}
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

      {/* Multi-Tenant Switcher (shown whenever the signed-in account has access to multiple businesses) */}
      {visibleTenants.length > 1 && (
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

      {/* Main Navigation or Dynamic Settings Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5">
        {isSettingsMode ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              {onBackFromSettings && (
                <button
                  type="button"
                  onClick={() => {
                    onBackFromSettings();
                    onCloseMobile();
                  }}
                  className="ar-btn-secondary w-full flex items-center gap-2 px-3 py-2 rounded-lg text-[13px] font-medium cursor-pointer"
                >
                  {isAr ? <ArrowRight className="w-4 h-4 shrink-0" /> : <ArrowLeft className="w-4 h-4 shrink-0" />}
                  <span className="truncate">
                    {backFromSettingsLabel
                      ? isAr
                        ? `العودة إلى ${backFromSettingsLabel}`
                        : `Back to ${backFromSettingsLabel}`
                      : isAr
                        ? 'العودة إلى النظام'
                        : 'Back to CRM'}
                  </span>
                </button>
              )}
              <div
                className="flex items-center gap-2 px-3 pt-1 text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                <Settings className="w-3.5 h-3.5" />
                <span>{isAr ? 'الإعدادات' : 'Settings'}</span>
              </div>
            </div>

            {settingsSections.map((section) => {
              const visibleItems = section.items.filter((item) => item.visible);
              if (visibleItems.length === 0) return null;
              return (
                <div key={section.title} className="space-y-0.5">
                  <div
                    className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--ar-sidebar-muted)' }}
                  >
                    {section.title}
                  </div>
                  {visibleItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = item.sub
                      ? effectiveSettingsTab === 'integrations' && integrationsSubTab === item.sub
                      : effectiveSettingsTab === item.tab;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSelectSettingsTab?.(item.tab, item.sub);
                          onCloseMobile();
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        style={
                          isActive
                            ? {
                                backgroundColor: 'var(--ar-primary-soft)',
                                color: 'var(--ar-primary-ink)',
                                boxShadow: '3px 3px 0 var(--marka-red)',
                              }
                            : {
                                color: 'var(--ar-text-secondary)',
                              }
                        }
                      >
                        <Icon className="w-4 h-4 shrink-0" strokeWidth={isActive ? 2.1 : 1.75} />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        ) : (
          navItems.map(({ key, icon: Icon }) => {
            const isActive =
              activePage === key ||
              (key === 'inbox' && (activePage === 'private_inbox' || activePage === 'group_inbox')) ||
              (key === 'settings' && activePage === 'ai_agents');
            const unread =
              key === 'inbox'
                ? privateUnread + groupUnread
                : key === 'notifications'
                  ? notificationUnread
                  : 0;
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
                        boxShadow: '3px 3px 0 var(--marka-red)',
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
          })
        )}
      </nav>

      {/* Bottom Preferences & WhatsApp Status (status shortcut hidden from business_user) */}
      <div className="px-4 py-3.5 border-t space-y-3 shrink-0" style={{ borderColor: 'var(--ar-sidebar-border)' }}>
        <button
          type="button"
          onClick={() => {
            if (isBusinessUser) return;
            onNavigate('settings');
            onCloseMobile();
          }}
          className={`w-full flex items-center justify-between gap-2 text-start px-2.5 py-2 rounded-lg transition-colors ${isBusinessUser ? 'cursor-default' : 'cursor-pointer'}`}
          style={{ backgroundColor: 'var(--ar-sidebar-card)' }}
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
            className="ar-sidebar-btn flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
            <span>{theme === 'light' ? t('darkMode', lang) : t('lightMode', lang)}</span>
          </button>
          <button
            onClick={onToggleLang}
            className="ar-sidebar-btn flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer"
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
