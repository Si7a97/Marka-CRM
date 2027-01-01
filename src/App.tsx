import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, Loader2, Plus, Search } from 'lucide-react';
import {
  api,
  setAuthToken,
  setUnauthorizedHandler,
  type AuthSessionPayload,
  type WorkspacePayload,
} from './lib/api.ts';
import type {
  ActiveActor,
  AuthenticatedContext,
  Contact,
  Conversation,
  DashboardSummary,
  UnifiedNotification,
  UserUXPreferences,
} from './types.ts';
import { navLabels, type Lang, type PageKey } from './lib/i18n.ts';
import { connectRealtime, disconnectRealtime, subscribeRealtimeEvents } from './lib/realtime.ts';
import { socialApi } from './lib/socialApi.ts';
import {
  productivityApi,
  type RecentItem,
  type SearchResultItem,
} from './lib/productivityApi.ts';
import { Sidebar } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { NotificationBell } from './components/NotificationBell.tsx';
import { MarkaLogo } from './components/MarkaLogo.tsx';
import { AuthPortal } from './components/AuthPortal.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { InboxPage } from './pages/InboxPage.tsx';
import type { SettingsTab } from './pages/SettingsPage.tsx';
import { GlobalSearchModal } from './components/productivity/GlobalSearchModal.tsx';
import {
  QuickCreateModal,
  ShortcutsHelpModal,
  useGlobalShortcuts,
} from './components/productivity/KeyboardShortcuts.tsx';

const ContactsPage = lazy(() =>
  import('./pages/ContactsPage.tsx').then((m) => ({ default: m.ContactsPage }))
);
const OpportunitiesPage = lazy(() =>
  import('./pages/OpportunitiesPage.tsx').then((m) => ({ default: m.OpportunitiesPage }))
);
const AutomationPage = lazy(() =>
  import('./pages/AutomationPage.tsx').then((m) => ({ default: m.AutomationPage }))
);
const AnalyticsPage = lazy(() =>
  import('./pages/AnalyticsPage.tsx').then((m) => ({ default: m.AnalyticsPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage }))
);
const BusinessBuildPage = lazy(() =>
  import('./pages/BusinessBuildPage.tsx').then((m) => ({ default: m.BusinessBuildPage }))
);
const HierarchyPage = lazy(() =>
  import('./pages/HierarchyPage.tsx').then((m) => ({ default: m.HierarchyPage }))
);
const SocialMediaPage = lazy(() =>
  import('./pages/SocialMediaPage.tsx').then((m) => ({ default: m.SocialMediaPage }))
);
const SocialWallPage = lazy(() =>
  import('./pages/SocialWallPage.tsx').then((m) => ({ default: m.SocialWallPage }))
);
const CalendarPage = lazy(() =>
  import('./pages/CalendarPage.tsx').then((m) => ({ default: m.CalendarPage }))
);
const UXSettingsPage = lazy(() =>
  import('./pages/UXSettingsPage.tsx').then((m) => ({ default: m.UXSettingsPage }))
);
const StoragePage = lazy(() =>
  import('./pages/StoragePage.tsx').then((m) => ({ default: m.StoragePage }))
);
const TeamPage = lazy(() =>
  import('./pages/TeamPage.tsx').then((m) => ({ default: m.TeamPage }))
);
const NotificationsPage = lazy(() =>
  import('./pages/NotificationsPage.tsx').then((m) => ({ default: m.NotificationsPage }))
);

const BUSINESS_USER_ALLOWED_PAGES: PageKey[] = [
  'dashboard',
  'contacts',
  'inbox',
  'private_inbox',
  'group_inbox',
  'calendar',
  'team',
  'analytics',
  'storage',
  'notifications',
  'settings',
  'ux_settings',
];

const BUSINESS_ADMIN_ALLOWED_PAGES: PageKey[] = [
  'dashboard',
  'contacts',
  'inbox',
  'private_inbox',
  'group_inbox',
  'calendar',
  'social',
  'social_wall',
  'opportunities',
  'team',
  'analytics',
  'storage',
  'notifications',
  'business_build',
  'settings',
  'ux_settings',
];

const BUSINESS_USER_SETTINGS_TABS: SettingsTab[] = ['profile', 'snippets', 'subscription', 'integrations'];
const BUSINESS_ADMIN_SETTINGS_TABS: SettingsTab[] = ['company', 'team', 'subscription', 'social', 'integrations', 'profile', 'snippets'];

const DEFAULT_UX_PREFS: UserUXPreferences = {
  displayName: 'Business User',
  density: 'comfortable',
  defaultChatView: 'private',
  soundNotifications: true,
  messagePreviews: true,
  enterToSend: true,
};

export default function App() {
  const [activePage, setActivePage] = useState<PageKey>('dashboard');
  const [prevNonSettingsPage, setPrevNonSettingsPage] = useState<PageKey>('dashboard');
  const [tenantId, setTenantId] = useState<string>(() => localStorage.getItem('ar_tenant') || 't_autorebh');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('ar_theme');
    return saved === 'dark' ? 'dark' : 'light';
  });
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem('ar_lang') === 'ar' ? 'ar' : 'en'));
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [authChecking, setAuthChecking] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [bootstrapConfigured, setBootstrapConfigured] = useState(true);
  const [authUser, setAuthUser] = useState<AuthenticatedContext | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    if (window.location.pathname === '/activate') {
      return params.get('token');
    }
    return params.get('inviteToken');
  });

  const [workspace, setWorkspace] = useState<WorkspacePayload | null>(null);
  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [jumpConversationId, setJumpConversationId] = useState<string | null>(null);
  const [jumpContactId, setJumpContactId] = useState<string | null>(null);
  const [notificationUnread, setNotificationUnread] = useState<number>(0);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('company');
  const [hierarchyInitialTab, setHierarchyInitialTab] = useState<'owner' | 'businesses' | 'subscriptions'>('owner');
  const [settingsIntegrationsSubTab, setSettingsIntegrationsSubTab] = useState<'ghl' | 'social' | 'google'>('google');
  const [settingsGhlLocationId, setSettingsGhlLocationId] = useState<string | undefined>(undefined);
  const [uxPrefs, setUxPrefs] = useState<UserUXPreferences>(() => {
    try {
      const saved = localStorage.getItem('ar_ux_prefs');
      if (saved) return { ...DEFAULT_UX_PREFS, ...JSON.parse(saved) };
    } catch {
      // ignore storage errors
    }
    return DEFAULT_UX_PREFS;
  });
  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'err' } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState(false);
  const [shortcutsEnabled, setShortcutsEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('ar_shortcuts_enabled') !== 'false';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('ar_shortcuts_enabled', shortcutsEnabled ? 'true' : 'false');
    } catch {
      // ignore
    }
  }, [shortcutsEnabled]);

  useEffect(() => {
    try {
      localStorage.setItem('ar_ux_prefs', JSON.stringify(uxPrefs));
    } catch {
      // ignore
    }
  }, [uxPrefs]);

  const showToast = useCallback((msg: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ msg, tone });
    window.setTimeout(() => {
      setToast((prev) => (prev?.msg === msg ? null : prev));
    }, 3400);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('ar_theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
    localStorage.setItem('ar_lang', lang);
  }, [lang]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get('settingsTab');
    const ghlLocation = params.get('ghlLocation') || undefined;
    const ghlStatus = params.get('ghlStatus');
    const googleStatus = params.get('googleStatus');
    const googleError = params.get('googleError');
    if (googleStatus || googleError) {
      if (window.location.pathname.startsWith('/app/storage') && requestedTab !== 'integrations') {
        setActivePage('storage');
      } else {
        setSettingsInitialTab('integrations');
        setSettingsIntegrationsSubTab('google');
        setActivePage('settings');
      }
      if (googleStatus === 'connected') {
        showToast(
          lang === 'ar'
            ? 'تم ربط حساب Google بنجاح وتفعيل خدمات Google المتاحة في MARKA.'
            : 'Google Account connected successfully across supported MARKA services.'
        );
      } else if (googleError) {
        showToast(googleError, 'err');
      }
      params.delete('googleStatus');
      params.delete('googleError');
      params.delete('settingsTab');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl);
    } else if (requestedTab === 'social') {
      setSettingsInitialTab('social');
      setActivePage('settings');
      params.delete('settingsTab');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl);
    } else if (requestedTab === 'integrations') {
      setSettingsInitialTab('integrations');
      if (ghlLocation || ghlStatus) {
        setSettingsIntegrationsSubTab('ghl');
      }
      setSettingsGhlLocationId(ghlLocation);
      setActivePage('settings');
      if (ghlStatus === 'connected') {
        showToast(
          lang === 'ar'
            ? 'تم ربط GoHighLevel بنجاح بهذه المساحة.'
            : 'GoHighLevel connected successfully to this workspace.'
        );
      }
      params.delete('settingsTab');
      params.delete('ghlLocation');
      params.delete('ghlStatus');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl);
    }
    // Run only once on initial mount to handle OAuth callback redirects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setAuthUser(null);
      setWorkspace(null);
      setDashboard(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const status = await api.getAuthStatus();
        if (!active) return;
        setNeedsSetup(status.needsSetup);
        setBootstrapConfigured(status.bootstrapConfigured !== false);
        if (status.authenticated && status.user) {
          setAuthUser(status.user);
          setTenantId(status.user.tenantId);
        }
      } catch {
        // leave unauthenticated
      } finally {
        if (active) setAuthChecking(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const loadData = useCallback(
    async (tid: string) => {
      setLoading(true);
      try {
        const [ws, dash] = await Promise.all([api.getWorkspace(tid), api.getDashboard(tid)]);
        setWorkspace(ws);
        setDashboard(dash);
        localStorage.setItem('ar_tenant', ws.tenant.id);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to load workspace data.', 'err');
      } finally {
        setLoading(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (!authUser) {
      disconnectRealtime();
      return;
    }
    connectRealtime(authUser.tenantId);
  }, [authUser]);

  useEffect(() => {
    if (!authUser) return;
    loadData(tenantId);
  }, [authUser, tenantId, loadData]);

  useEffect(() => {
    if (!authUser) return;
    return subscribeRealtimeEvents((event) => {
      if (event.tenantId !== tenantId) return;
      if (event.type === 'conversation.updated') {
        const conv = (event.payload as { conversation?: Conversation } | undefined)?.conversation;
        if (conv && conv.id) {
          setWorkspace((prev) => {
            if (!prev) return prev;
            const exists = prev.conversations.some((c) => c.id === conv.id);
            const list = exists
              ? prev.conversations.map((c) => (c.id === conv.id ? conv : c))
              : [conv, ...prev.conversations];
            list.sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime());
            return { ...prev, conversations: list };
          });
        }
      } else if (event.type === 'resync') {
        void loadData(tenantId);
      }
    });
  }, [authUser, tenantId, loadData]);

  // Coalesce dashboard refreshes: chat bursts (incoming messages, sends, status
  // updates) must not trigger a dashboard scan per event.
  const dashboardRefreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshDashboard = useCallback(async () => {
    if (!authUser) return;
    if (dashboardRefreshTimer.current) clearTimeout(dashboardRefreshTimer.current);
    dashboardRefreshTimer.current = setTimeout(() => {
      dashboardRefreshTimer.current = null;
      api
        .getDashboard(tenantId)
        .then((dash) => setDashboard(dash))
        .catch(() => undefined);
    }, 1200);
  }, [authUser, tenantId]);

  useEffect(() => {
    return () => {
      if (dashboardRefreshTimer.current) clearTimeout(dashboardRefreshTimer.current);
    };
  }, []);

  async function handleSelectTenant(nextId: string) {
    if (nextId === tenantId) return;
    try {
      const res = await api.switchTenant(nextId);
      setAuthUser(res.user);
      setJumpConversationId(null);
      setTenantId(res.user.tenantId);
      showToast('Switched workspace with strict tenant isolation.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to switch workspace.', 'err');
    }
  }

  const clearInviteToken = useCallback(() => {
    setInviteToken(null);
    const params = new URLSearchParams(window.location.search);
    params.delete('token');
    params.delete('inviteToken');
    const nextSearch = params.toString();
    const nextPath = window.location.pathname === '/activate' ? '/login' : window.location.pathname;
    window.history.replaceState({}, '', `${nextPath}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`);
  }, []);

  function handleAuthenticated(payload: AuthSessionPayload) {
    setAuthToken(payload.token);
    setNeedsSetup(false);
    setAuthUser(payload.user);
    setTenantId(payload.user.tenantId);
    const currentPath = window.location.pathname.length > 1
      ? window.location.pathname.replace(/\/+$/, '')
      : window.location.pathname;
    const params = new URLSearchParams(window.location.search);
    const hasOAuthReturn =
      params.has('settingsTab') ||
      params.has('ghlStatus') ||
      params.has('ghlCompany') ||
      params.has('ghlLocation');
    if (
      !hasOAuthReturn &&
      (currentPath === '/' || currentPath === '/login' || currentPath === '/signin' || currentPath === '/activate')
    ) {
      window.history.replaceState({}, '', '/app');
    }
    if (payload.redirectTo === 'profile') {
      setSettingsInitialTab('profile');
      setActivePage('settings');
      showToast(
        lang === 'ar'
          ? 'مرحباً بك! تم تفعيل حسابك بنجاح — يمكنك إكمال ملفك الشخصي هنا.'
          : 'Welcome! Your account is ready — review or complete your profile below.'
      );
    } else {
      setActivePage('dashboard');
    }
  }

  async function handleSignOut() {
    try {
      await api.logout();
    } catch {
      // ignore network error during logout
    } finally {
      setAuthToken(null);
      setAuthUser(null);
      setWorkspace(null);
      setDashboard(null);
      setActivePage('dashboard');
      window.history.replaceState({}, '', '/login');
    }
  }

  async function runInTargetTenant<T>(targetTid: string, fn: () => Promise<T>): Promise<T> {
    if (targetTid === tenantId) return fn();
    await api.switchTenant(targetTid);
    try {
      return await fn();
    } finally {
      await api.switchTenant(tenantId).catch(() => undefined);
    }
  }

  function handleConversationUpdated(updated: Conversation) {
    setWorkspace((prev) => {
      if (!prev) return prev;
      const exists = prev.conversations.some((c) => c.id === updated.id);
      const list = exists
        ? prev.conversations.map((c) => (c.id === updated.id ? updated : c))
        : [updated, ...prev.conversations];
      list.sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime());
      return { ...prev, conversations: list };
    });
    refreshDashboard();
  }

  function handleContactSynced(contact: Contact) {
    setWorkspace((prev) => {
      if (!prev) return prev;
      const exists = prev.contacts.some((c) => c.id === contact.id);
      return {
        ...prev,
        contacts: exists
          ? prev.contacts.map((c) => (c.id === contact.id ? contact : c))
          : [contact, ...prev.contacts],
      };
    });
    refreshDashboard();
  }

  function handleOpenChatForContact(contactId: string) {
    if (!workspace) return;
    const conv = workspace.conversations.find((c) => c.contactId === contactId && c.type === 'private');
    if (conv) {
      setJumpConversationId(conv.id);
      setActivePage('inbox');
    } else {
      showToast(
        lang === 'ar'
          ? 'لا توجد محادثة واتساب خاصة مرتبطة بهذه الجهة بعد.'
          : 'No private WhatsApp conversation linked to this contact yet.',
        'err'
      );
    }
  }

  const activeActor: ActiveActor = authUser
    ? {
        role: authUser.actorRole,
        id: authUser.id,
        name: authUser.name,
        email: authUser.email,
        businessTenantId: authUser.platformScope === 'tenant' ? authUser.tenantId : undefined,
      }
    : {
        role: 'business_user',
        id: '',
        name: '',
        email: '',
      };

  const isPlatformScope = Boolean(authUser && authUser.platformScope === 'platform');
  const isOwnerTier = Boolean(
    isPlatformScope && (authUser?.actorRole === 'owner' || authUser?.actorRole === 'owner_admin')
  );
  const isBusinessAdmin = Boolean(authUser && authUser.hierarchyRole === 'business_admin');
  const isRestrictedEditor = Boolean(authUser) && !isPlatformScope && !isBusinessAdmin;
  const canManageActiveBusiness = Boolean(
    typeof workspace?.tenant?.canManageBusiness === 'boolean'
      ? workspace.tenant.canManageBusiness
      : isBusinessAdmin || (isOwnerTier && Boolean(workspace?.tenant?.isOwnerCompany))
  );

  const isPageAllowedForRole = useCallback(
    (page: PageKey): boolean => {
      if (isRestrictedEditor) return BUSINESS_USER_ALLOWED_PAGES.includes(page);
      if (isBusinessAdmin) return BUSINESS_ADMIN_ALLOWED_PAGES.includes(page);
      return true;
    },
    [isBusinessAdmin, isRestrictedEditor]
  );

  const clampSettingsTabForRole = useCallback(
    (candidate: SettingsTab): SettingsTab => {
      if (isRestrictedEditor) {
        return BUSINESS_USER_SETTINGS_TABS.includes(candidate) ? candidate : 'profile';
      }
      if (isBusinessAdmin) {
        return BUSINESS_ADMIN_SETTINGS_TABS.includes(candidate) ? candidate : 'company';
      }
      return candidate;
    },
    [isBusinessAdmin, isRestrictedEditor]
  );

  const handleSafeNavigate = useCallback(
    (page: PageKey) => {
      if (!isPageAllowedForRole(page)) {
        setActivePage('dashboard');
        return;
      }
      if (page === 'settings' || page === 'ai_agents') {
        if (activePage !== 'settings' && activePage !== 'ai_agents') {
          setPrevNonSettingsPage(activePage);
        }
        if (page === 'settings') {
          const clamped = clampSettingsTabForRole(settingsInitialTab);
          if (clamped !== settingsInitialTab) {
            setSettingsInitialTab(clamped);
          }
        }
      }
      if (page === 'ai_agents') {
        setSettingsInitialTab('ai');
        setActivePage('settings');
      } else {
        setActivePage(page);
      }
    },
    [activePage, clampSettingsTabForRole, isPageAllowedForRole, settingsInitialTab]
  );

  const handleNavigateFromNotification = useCallback(
    (n: UnifiedNotification) => {
      if (n.actionUrl && /^https?:\/\//i.test(n.actionUrl)) {
        window.open(n.actionUrl, '_blank', 'noopener,noreferrer');
        return;
      }
      if (n.entityType === 'conversation' && n.entityId) {
        setJumpConversationId(n.entityId);
        handleSafeNavigate('inbox');
        return;
      }
      if (n.entityType === 'contact' && n.entityId) {
        setJumpContactId(n.entityId);
        handleSafeNavigate('contacts');
        return;
      }
      const rawPage = (n.actionPage || '').trim() as PageKey;
      if (rawPage && rawPage in navLabels) {
        if (rawPage === 'settings' && n.entityType === 'subscription') {
          setSettingsInitialTab(clampSettingsTabForRole('platform'));
        }
        handleSafeNavigate(rawPage);
        return;
      }
      handleSafeNavigate('notifications');
    },
    [clampSettingsTabForRole, handleSafeNavigate]
  );

  useEffect(() => {
    if (!authUser) return;
    if (activePage === 'dashboard' || activePage === 'notifications' || activePage === 'ux_settings') {
      return;
    }
    const label = navLabels[activePage]?.[lang] || activePage;
    void productivityApi
      .recordRecentItem({
        entityType: 'page',
        entityId: activePage,
        title: label,
        subtitle: lang === 'ar' ? 'صفحة' : 'Page',
        actionPage: activePage,
      })
      .catch(() => undefined);
  }, [activePage, authUser, lang]);

  const handleSelectSearchResult = useCallback(
    (item: SearchResultItem) => {
      if (item.type === 'contact') {
        setJumpContactId(item.id);
        handleSafeNavigate('contacts');
        void productivityApi
          .recordRecentItem({
            entityType: 'contact',
            entityId: item.id,
            title: item.title,
            subtitle: item.subtitle,
            actionPage: 'contacts',
          })
          .catch(() => undefined);
        return;
      }
      if (item.type === 'conversation') {
        setJumpConversationId(item.id);
        handleSafeNavigate('inbox');
        void productivityApi
          .recordRecentItem({
            entityType: 'conversation',
            entityId: item.id,
            title: item.title,
            subtitle: item.subtitle,
            actionPage: 'inbox',
          })
          .catch(() => undefined);
        return;
      }
      const target = (item.actionPage || '') as PageKey;
      if (target && target in navLabels) {
        handleSafeNavigate(target);
        if (
          item.type === 'opportunity' ||
          item.type === 'task' ||
          item.type === 'appointment' ||
          item.type === 'invoice' ||
          item.type === 'quote'
        ) {
          void productivityApi
            .recordRecentItem({
              entityType: item.type,
              entityId: item.id,
              title: item.title,
              subtitle: item.subtitle,
              actionPage: target,
            })
            .catch(() => undefined);
        }
      }
    },
    [handleSafeNavigate]
  );

  const handleSelectRecentItem = useCallback(
    (item: RecentItem) => {
      if (item.entityType === 'contact') {
        setJumpContactId(item.entityId);
        handleSafeNavigate('contacts');
        return;
      }
      if (item.entityType === 'conversation') {
        setJumpConversationId(item.entityId);
        handleSafeNavigate('inbox');
        return;
      }
      const target = (item.actionPage || '') as PageKey;
      if (target && target in navLabels) {
        handleSafeNavigate(target);
      }
    },
    [handleSafeNavigate]
  );

  useGlobalShortcuts({
    enabled: Boolean(authUser) && shortcutsEnabled,
    onOpenSearch: () => setSearchOpen(true),
    onOpenQuickCreate: () => setQuickCreateOpen(true),
    onOpenHelp: () => setShortcutsHelpOpen(true),
    onNavigate: handleSafeNavigate,
    onEscape: () => {
      setSearchOpen(false);
      setQuickCreateOpen(false);
      setShortcutsHelpOpen(false);
    },
  });

  if (authChecking) {
    return (
      <div className="h-full flex flex-col gap-3 items-center justify-center" style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text-muted)' }}>
        <MarkaLogo lang={lang} height={44} />
        <div className="text-sm font-medium">Verifying session...</div>
      </div>
    );
  }

  if (!authUser) {
    return (
      <AuthPortal
        lang={lang}
        theme={theme}
        needsSetup={needsSetup}
        bootstrapConfigured={bootstrapConfigured}
        initialInviteToken={inviteToken}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
        onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
        onClearInviteToken={clearInviteToken}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  if (!workspace) {
    return (
      <div className="h-full flex flex-col gap-3 items-center justify-center" style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text-muted)' }}>
        <MarkaLogo lang={lang} height={44} />
        <div className="text-sm font-medium">Loading MARKA CRM...</div>
      </div>
    );
  }

  const privateUnread = workspace.conversations
    .filter((c) => c.type === 'private')
    .reduce((sum, c) => sum + c.unreadCount, 0);
  const groupUnread = workspace.conversations
    .filter((c) => c.type === 'group')
    .reduce((sum, c) => sum + c.unreadCount, 0);

  const effectivePage: PageKey = !isPageAllowedForRole(activePage) ? 'dashboard' : activePage;
  const safeBackPage: PageKey = !isPageAllowedForRole(prevNonSettingsPage) ? 'dashboard' : prevNonSettingsPage;

  return (
    <div className="h-full flex overflow-hidden" style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text)' }}>
      <Sidebar
        currentUser={authUser}
        activePage={effectivePage}
        onNavigate={handleSafeNavigate}
        tenants={workspace.tenants}
        currentTenant={workspace.tenant}
        onSelectTenant={handleSelectTenant}
        session={workspace.session}
        privateUnread={privateUnread}
        groupUnread={groupUnread}
        notificationUnread={notificationUnread}
        activeActor={activeActor}
        onSignOut={handleSignOut}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        activeSettingsTab={
          effectivePage === 'ai_agents' && isPlatformScope
            ? 'ai'
            : clampSettingsTabForRole(settingsInitialTab)
        }
        integrationsSubTab={settingsIntegrationsSubTab}
        onSelectSettingsTab={(nextTab, sub) => {
          if (effectivePage !== 'settings' && effectivePage !== 'ai_agents') {
            setPrevNonSettingsPage(effectivePage);
          }
          setSettingsInitialTab(clampSettingsTabForRole(nextTab));
          if (sub) setSettingsIntegrationsSubTab(sub);
          setActivePage('settings');
        }}
        onBackFromSettings={() => {
          setActivePage(safeBackPage);
        }}
        backFromSettingsLabel={navLabels[safeBackPage][lang]}
      />

      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        <TopBar
          tenantName={workspace.tenant.name}
          tenantLogoUrl={workspace.tenant.logoUrl}
          activeRoleLabel={
            activeActor.role === 'owner'
              ? undefined
              : activeActor.name
          }
          activePage={effectivePage}
          lang={lang}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          quickActions={
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                className="h-9 px-2.5 sm:px-3 rounded-lg border flex items-center gap-2 text-xs transition-colors cursor-pointer"
                style={{
                  backgroundColor: 'var(--ar-surface-muted)',
                  borderColor: 'var(--ar-border)',
                  color: 'var(--ar-text-muted)',
                }}
                title={lang === 'ar' ? 'بحث شامل (Ctrl+K)' : 'Global Search (Ctrl+K)'}
              >
                <Search className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden md:inline whitespace-nowrap">
                  {lang === 'ar' ? 'بحث...' : 'Search...'}
                </span>
                <kbd
                  className="hidden lg:inline px-1.5 py-0.5 rounded text-[10px] font-mono border"
                  style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                >
                  ⌘K
                </kbd>
              </button>
              <button
                type="button"
                onClick={() => setQuickCreateOpen(true)}
                className="h-9 w-9 rounded-lg border flex items-center justify-center transition-colors cursor-pointer"
                style={{
                  backgroundColor: 'var(--ar-surface-muted)',
                  borderColor: 'var(--ar-border)',
                  color: 'var(--ar-text)',
                }}
                aria-label={lang === 'ar' ? 'إنشاء سريع' : 'Quick Create'}
                title={lang === 'ar' ? 'إنشاء سريع (Ctrl+N)' : 'Quick Create (Ctrl+N)'}
              >
                <Plus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setShortcutsHelpOpen(true)}
                className="hidden sm:flex h-9 w-9 rounded-lg border items-center justify-center transition-colors cursor-pointer"
                style={{
                  backgroundColor: 'var(--ar-surface-muted)',
                  borderColor: 'var(--ar-border)',
                  color: 'var(--ar-text-muted)',
                }}
                aria-label={lang === 'ar' ? 'اختصارات لوحة المفاتيح' : 'Keyboard shortcuts'}
                title={lang === 'ar' ? 'اختصارات لوحة المفاتيح (?)' : 'Keyboard shortcuts (?)'}
              >
                <Keyboard className="w-4 h-4" />
              </button>
            </div>
          }
          notificationBell={
            <NotificationBell
              tenantId={tenantId}
              userId={authUser.id}
              lang={lang}
              unreadCount={notificationUnread}
              onUnreadCountChange={setNotificationUnread}
              onOpenNotificationsPage={() => handleSafeNavigate('notifications')}
              onNavigateFromNotification={handleNavigateFromNotification}
            />
          }
        />

        <main className="flex-1 min-h-0 overflow-y-auto">
          <Suspense
            fallback={
              <div
                className="flex items-center justify-center h-64 gap-2 text-xs"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{lang === 'ar' ? 'جارٍ التحميل...' : 'Loading...'}</span>
              </div>
            }
          >
          {effectivePage === 'dashboard' && (
            <DashboardPage
              summary={dashboard}
              loading={loading}
              currency={workspace.tenant.currency}
              tenant={workspace.tenant}
              lang={lang}
              onNavigate={handleSafeNavigate}
            />
          )}

          {effectivePage === 'contacts' && (
            <ContactsPage
              contacts={workspace.contacts}
              tags={workspace.tags}
              customFields={workspace.customFields}
              pipelines={workspace.pipelines}
              users={workspace.users}
              opportunities={workspace.opportunities}
              currency={workspace.tenant.currency}
              lang={lang}
              onCreateContact={async (body: Partial<Contact>) => {
                const res = await api.createContact(tenantId, body);
                setWorkspace((prev) =>
                  prev ? { ...prev, contacts: [res.contact, ...prev.contacts] } : prev
                );
                showToast(`Added contact ${res.contact.name}`);
                refreshDashboard();
              }}
              onUpdateContact={async (id, body) => {
                const res = await api.updateContact(tenantId, id, body);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        contacts: prev.contacts.map((c) => (c.id === id ? res.contact : c)),
                        conversations: prev.conversations.map((cv) =>
                          cv.contactId === id ? { ...cv, tags: res.contact.tags } : cv
                        ),
                      }
                    : prev
                );
                refreshDashboard();
              }}
              onDeleteContact={async (id) => {
                await api.deleteContact(tenantId, id);
                setWorkspace((prev) =>
                  prev ? { ...prev, contacts: prev.contacts.filter((c) => c.id !== id) } : prev
                );
                showToast('Contact deleted.');
                refreshDashboard();
              }}
              onExtractContactAI={async (id) => {
                const res = await api.extractContactAI(tenantId, id);
                handleContactSynced(res.contact);
                return res.updatedFields;
              }}
              onCreateCustomField={async (body) => {
                const res = await api.createCustomField(tenantId, body);
                setWorkspace((prev) =>
                  prev ? { ...prev, customFields: [...prev.customFields, res.field] } : prev
                );
                showToast(`Custom field "${res.field.name}" added.`);
              }}
              onCreateTag={async (name, color) => {
                const res = await api.createTag(tenantId, name, color);
                setWorkspace((prev) => (prev ? { ...prev, tags: [...prev.tags, res.tag] } : prev));
                showToast(`Tag "${res.tag.name}" created.`);
              }}
              onCreateOpportunity={async (body) => {
                const res = await api.createOpportunity(tenantId, body);
                setWorkspace((prev) =>
                  prev ? { ...prev, opportunities: [res.opportunity, ...prev.opportunities] } : prev
                );
                showToast(`Created opportunity "${res.opportunity.title}"`);
                refreshDashboard();
              }}
              onUpdateOpportunity={async (id, body) => {
                const res = await api.updateOpportunity(tenantId, id, body);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        opportunities: prev.opportunities.map((o) =>
                          o.id === id ? res.opportunity : o
                        ),
                      }
                    : prev
                );
                refreshDashboard();
              }}
              onDeleteOpportunity={async (id) => {
                await api.deleteOpportunity(tenantId, id);
                setWorkspace((prev) =>
                  prev
                    ? { ...prev, opportunities: prev.opportunities.filter((o) => o.id !== id) }
                    : prev
                );
                showToast('Opportunity removed.');
                refreshDashboard();
              }}
              onOpenChatForContact={handleOpenChatForContact}
              onContactMerged={() => void loadData(tenantId)}
              initialSelectedContactId={jumpContactId}
              onClearInitialContact={() => setJumpContactId(null)}
              onToast={showToast}
            />
          )}

          {(effectivePage === 'inbox' || effectivePage === 'private_inbox' || effectivePage === 'group_inbox') && (
            <InboxPage
              tenantId={tenantId}
              initialMode={effectivePage === 'group_inbox' ? 'group' : 'private'}
              conversations={workspace.conversations}
              contacts={workspace.contacts}
              users={workspace.users}
              tags={workspace.tags}
              customFields={workspace.customFields}
              pipelines={workspace.pipelines}
              opportunities={workspace.opportunities}
              currency={workspace.tenant.currency}
              lang={lang}
              session={workspace.session}
              activeActorName={activeActor.name}
              isBusinessUser={isRestrictedEditor}
              initialConversationId={jumpConversationId}
              onConversationsChange={handleConversationUpdated}
              onContactSynced={handleContactSynced}
              onSyncHistory={async () => {
                let waRes: Awaited<ReturnType<typeof api.syncWhatsAppHistory>> | null = null;
                let waErr: unknown = null;
                try {
                  waRes = await api.syncWhatsAppHistory(tenantId);
                } catch (err) {
                  waErr = err;
                }

                let socialRes: Awaited<ReturnType<typeof socialApi.syncInbox>> | null = null;
                let socialErr: unknown = null;
                try {
                  socialRes = await socialApi.syncInbox();
                } catch (err) {
                  socialErr = err;
                }

                await loadData(tenantId);

                if (!waRes && !socialRes) {
                  throw (waErr || socialErr || new Error('Failed to sync inbox channels.'));
                }

                const waS = waRes?.historySync;
                const socConvs = socialRes?.conversationsSynced ?? 0;
                const socMsgs = socialRes?.messagesSynced ?? 0;
                const socAccounts = socialRes?.accountsSynced ?? 0;

                if (waS && socAccounts > 0) {
                  showToast(
                    lang === 'ar'
                      ? `تمت مزامنة واتساب (${waS.messagesSynced} رسالة) والسوشيال (${socConvs} محادثة، ${socMsgs} رسالة).`
                      : `Synced WhatsApp (${waS.messagesSynced} msgs) & Social (${socConvs} chats, ${socMsgs} msgs).`
                  );
                } else if (socAccounts > 0 && !waS) {
                  showToast(
                    lang === 'ar'
                      ? `تم سحب ${socConvs} محادثة و${socMsgs} رسالة من فيسبوك وإنستغرام.`
                      : `Synced ${socConvs} conversations & ${socMsgs} messages from Facebook & Instagram.`
                  );
                } else if (waS) {
                  showToast(
                    lang === 'ar'
                      ? `تم سحب ${waS.privateChatsSynced} شات خاص و${waS.groupChatsSynced} جروب (${waS.messagesSynced} رسالة).`
                      : `Synced ${waS.privateChatsSynced} private chats & ${waS.groupChatsSynced} groups (${waS.messagesSynced} messages).`
                  );
                } else {
                  showToast(
                    lang === 'ar'
                      ? 'لا توجد حسابات فيسبوك أو إنستغرام مفعّلة للمزامنة.'
                      : 'No active WhatsApp or Facebook/Instagram accounts available to sync.',
                    'err'
                  );
                }
              }}
              onUpdateContact={async (id, body) => {
                const res = await api.updateContact(tenantId, id, body);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        contacts: prev.contacts.map((c) => (c.id === id ? res.contact : c)),
                        conversations: prev.conversations.map((cv) =>
                          cv.contactId === id ? { ...cv, tags: res.contact.tags } : cv
                        ),
                      }
                    : prev
                );
                refreshDashboard();
              }}
              onExtractContactAI={async (id) => {
                const res = await api.extractContactAI(tenantId, id);
                handleContactSynced(res.contact);
                return res.updatedFields;
              }}
              onCreateCustomField={async (body) => {
                const res = await api.createCustomField(tenantId, body);
                setWorkspace((prev) =>
                  prev ? { ...prev, customFields: [...prev.customFields, res.field] } : prev
                );
                showToast(`Custom field "${res.field.name}" added.`);
              }}
              onCreateTag={async (name, color) => {
                const res = await api.createTag(tenantId, name, color);
                setWorkspace((prev) => (prev ? { ...prev, tags: [...prev.tags, res.tag] } : prev));
                showToast(`Tag "${res.tag.name}" created.`);
              }}
              onCreateOpportunity={async (body) => {
                const res = await api.createOpportunity(tenantId, body);
                setWorkspace((prev) =>
                  prev ? { ...prev, opportunities: [res.opportunity, ...prev.opportunities] } : prev
                );
                showToast(`Created opportunity "${res.opportunity.title}"`);
                refreshDashboard();
              }}
              onUpdateOpportunity={async (id, body) => {
                const res = await api.updateOpportunity(tenantId, id, body);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        opportunities: prev.opportunities.map((o) =>
                          o.id === id ? res.opportunity : o
                        ),
                      }
                    : prev
                );
                refreshDashboard();
              }}
              onDeleteOpportunity={async (id) => {
                await api.deleteOpportunity(tenantId, id);
                setWorkspace((prev) =>
                  prev
                    ? { ...prev, opportunities: prev.opportunities.filter((o) => o.id !== id) }
                    : prev
                );
                showToast('Opportunity removed.');
                refreshDashboard();
              }}
              onContactMerged={() => void loadData(tenantId)}
              onCreateContactFromEmail={async ({ name, email }) => {
                const res = await api.createContact(tenantId, {
                  name,
                  email,
                  phone: '',
                  source: 'gmail',
                });
                handleContactSynced(res.contact);
                showToast(
                  lang === 'ar'
                    ? `تمت إضافة "${res.contact.name}" إلى جهات الاتصال.`
                    : `Added "${res.contact.name}" to CRM contacts.`
                );
              }}
              onOpenContact={(contactId) => {
                setJumpContactId(contactId);
                setActivePage('contacts');
              }}
              onToast={showToast}
            />
          )}

          {effectivePage === 'calendar' && (
            <div className="p-4 sm:p-6">
              <CalendarPage
                tenantId={tenantId}
                contacts={workspace.contacts}
                users={workspace.users}
                lang={lang}
                onToast={showToast}
                onOpenGoogleSettings={() => {
                  setSettingsInitialTab('integrations');
                  setSettingsIntegrationsSubTab('google');
                  setActivePage('settings');
                }}
                onOpenContact={() => handleSafeNavigate('contacts')}
              />
            </div>
          )}

          {effectivePage === 'social' && !isRestrictedEditor && (
            <SocialMediaPage
              tenantId={tenantId}
              lang={lang}
              onNavigate={handleSafeNavigate}
              onToast={showToast}
            />
          )}

          {effectivePage === 'social_wall' && !isRestrictedEditor && (
            <SocialWallPage
              tenantId={tenantId}
              lang={lang}
              onNavigate={handleSafeNavigate}
              onToast={showToast}
            />
          )}

          {effectivePage === 'opportunities' && !isRestrictedEditor && (
            <OpportunitiesPage
              tenantId={tenantId}
              pipelines={workspace.pipelines}
              opportunities={workspace.opportunities}
              contacts={workspace.contacts}
              users={workspace.users}
              currency={workspace.tenant.currency}
              lang={lang}
              onToast={showToast}
              onCreateOpportunity={async (body) => {
                const res = await api.createOpportunity(tenantId, body);
                setWorkspace((prev) =>
                  prev ? { ...prev, opportunities: [res.opportunity, ...prev.opportunities] } : prev
                );
                showToast(`Created opportunity "${res.opportunity.title}"`);
                refreshDashboard();
              }}
              onUpdateOpportunity={async (id, body) => {
                const res = await api.updateOpportunity(tenantId, id, body);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        opportunities: prev.opportunities.map((o) =>
                          o.id === id ? res.opportunity : o
                        ),
                      }
                    : prev
                );
                loadData(tenantId);
              }}
              onDeleteOpportunity={async (id) => {
                await api.deleteOpportunity(tenantId, id);
                setWorkspace((prev) =>
                  prev
                    ? { ...prev, opportunities: prev.opportunities.filter((o) => o.id !== id) }
                    : prev
                );
                showToast('Opportunity removed.');
                refreshDashboard();
              }}
              onRefresh={() => void loadData(tenantId)}
            />
          )}

          {effectivePage === 'team' && (
            <TeamPage
              tenantId={tenantId}
              contacts={workspace.contacts}
              opportunities={workspace.opportunities}
              users={workspace.users}
              currency={workspace.tenant.currency}
              lang={lang}
              onToast={showToast}
            />
          )}

          {effectivePage === 'automation' && !isRestrictedEditor && (
            <AutomationPage
              tenantId={tenantId}
              workflows={workspace.workflows}
              executions={workspace.executions}
              tags={workspace.tags}
              users={workspace.users}
              pipelines={workspace.pipelines}
              agents={workspace.aiAgents}
              lang={lang}
              onCreateWorkflow={async (body) => {
                const res = await api.createWorkflow(tenantId, body);
                setWorkspace((prev) =>
                  prev ? { ...prev, workflows: [res.workflow, ...prev.workflows] } : prev
                );
                showToast(`Created workflow "${res.workflow.name}"`);
                refreshDashboard();
              }}
              onUpdateWorkflow={async (id, body) => {
                const res = await api.updateWorkflow(tenantId, id, body);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        workflows: prev.workflows.map((w) => (w.id === id ? res.workflow : w)),
                      }
                    : prev
                );
                showToast(`Workflow saved (v${res.workflow.version}).`);
                refreshDashboard();
              }}
              onDuplicateWorkflow={async (id) => {
                const res = await api.duplicateWorkflow(tenantId, id);
                setWorkspace((prev) =>
                  prev ? { ...prev, workflows: [res.workflow, ...prev.workflows] } : prev
                );
                showToast(`Duplicated workflow "${res.workflow.name}"`);
              }}
              onDeleteWorkflow={async (id) => {
                await api.deleteWorkflow(tenantId, id);
                setWorkspace((prev) =>
                  prev ? { ...prev, workflows: prev.workflows.filter((w) => w.id !== id) } : prev
                );
                showToast('Workflow deleted.');
                refreshDashboard();
              }}
              onWorkflowChanged={(updated) => {
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        workflows: prev.workflows.map((w) => (w.id === updated.id ? updated : w)),
                      }
                    : prev
                );
                refreshDashboard();
              }}
              onTestRunWorkflow={async (id, payload) => {
                const res = await api.testRunWorkflow(tenantId, id, payload);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        workflows: prev.workflows.map((w) => (w.id === id ? res.workflow : w)),
                        executions: [res.execution, ...prev.executions],
                      }
                    : prev
                );
                showToast(`Simulation ${res.execution.status}: ${res.execution.summary}`);
                refreshDashboard();
                return res.execution;
              }}
              onWorkflowInstalled={(wf) => {
                setWorkspace((prev) =>
                  prev ? { ...prev, workflows: [wf, ...prev.workflows] } : prev
                );
                refreshDashboard();
              }}
              onExecutionRetried={(exec) => {
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        executions: [exec, ...prev.executions.filter((e) => e.id !== exec.id)],
                      }
                    : prev
                );
                refreshDashboard();
              }}
              onToast={showToast}
            />
          )}

          {effectivePage === 'analytics' && (
            <AnalyticsPage
              summary={dashboard}
              workflows={workspace.workflows}
              agents={workspace.aiAgents}
              currency={workspace.tenant.currency}
              lang={lang}
            />
          )}

          {effectivePage === 'storage' && (
            <StoragePage
              language={lang}
              currentUserId={authUser?.id}
            />
          )}

          {effectivePage === 'notifications' && (
            <NotificationsPage
              tenantId={tenantId}
              currentUser={authUser}
              lang={lang}
              onUnreadCountChange={setNotificationUnread}
              onNavigateFromNotification={handleNavigateFromNotification}
              onToast={showToast}
            />
          )}

          {(effectivePage === 'settings' || effectivePage === 'ai_agents') && (
            <SettingsPage
              currentUser={authUser}
              isBusinessUser={isRestrictedEditor}
              onUserUpdated={(updated) => {
                setAuthUser((prev) => (prev ? { ...prev, ...updated } : prev));
              }}
              onRequireRelogin={() => {
                handleSignOut();
              }}
              initialTab={effectivePage === 'ai_agents' && isPlatformScope ? 'ai' : clampSettingsTabForRole(settingsInitialTab)}
              activeTab={
                effectivePage === 'ai_agents' && isPlatformScope
                  ? 'ai'
                  : clampSettingsTabForRole(settingsInitialTab)
              }
              onTabChange={(nextTab) => {
                setSettingsInitialTab(clampSettingsTabForRole(nextTab));
                if (effectivePage === 'ai_agents') setActivePage('settings');
              }}
              integrationsSubTab={settingsIntegrationsSubTab}
              onIntegrationsSubTabChange={setSettingsIntegrationsSubTab}
              onOpenSocialWorkspace={() => handleSafeNavigate('social')}
              initialGhlLocationId={settingsGhlLocationId}
              onBack={() => {
                setActivePage(safeBackPage);
              }}
              backLabel={navLabels[safeBackPage][lang]}
              tenant={workspace.tenant}
              tenants={workspace.tenants}
              session={workspace.session}
              users={workspace.users}
              assignableUsers={workspace.assignableUsers || []}
              tags={workspace.tags}
              customFields={workspace.customFields}
              pipelines={workspace.pipelines}
              opportunities={workspace.opportunities}
              contacts={workspace.contacts}
              auditLogs={workspace.auditLogs}
              usage={dashboard?.usage || null}
              aiProviders={workspace.aiProviders || []}
              aiAgents={workspace.aiAgents}
              knowledgeDocs={workspace.knowledgeDocs}
              lang={lang}
              onToast={showToast}
              onUpdateTenant={async (body) => {
                const res = await api.updateTenant(tenantId, body);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        tenant: res.tenant,
                        tenants: prev.tenants.map((t) => (t.id === res.tenant.id ? res.tenant : t)),
                      }
                    : prev
                );
                showToast('Company profile updated.');
              }}
              onCreateTenant={async (body) => {
                const res = await api.createTenant(tenantId, body);
                if (res.canEnter !== false) {
                  setWorkspace((prev) =>
                    prev ? { ...prev, tenants: [...prev.tenants, res.tenant] } : prev
                  );
                  showToast(`Created isolated workspace "${res.tenant.name}"`);
                } else {
                  showToast(
                    lang === 'ar'
                      ? `تم إنشاء وتجهيز شركة "${res.tenant.name}". لن تظهر لك أو يمكنك الدخول إليها إلا بعد منحك دور Admin بداخلها.`
                      : `Created and set up "${res.tenant.name}". It remains hidden until you are assigned an Admin role inside it.`
                  );
                }
              }}
              onSelectTenant={handleSelectTenant}
              onTenantDeleted={async (deletedTenantId, nextTenantId) => {
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        tenants: prev.tenants.filter((t) => t.id !== deletedTenantId),
                      }
                    : prev
                );
                if (deletedTenantId === tenantId) {
                  await handleSelectTenant(nextTenantId);
                } else {
                  await loadData(tenantId);
                }
              }}
              onConnectWA={async (forceReplace = false) => {
                const res = await api.connectWhatsApp(tenantId, forceReplace);
                setWorkspace((prev) => (prev ? { ...prev, session: res.session } : prev));
                showToast(
                  lang === 'ar'
                    ? 'جاري فتح اتصال مباشر مع واتساب وتوليد رمز QR حقيقي...'
                    : 'Opening live WhatsApp socket & generating real QR...'
                );
                refreshDashboard();
              }}
              onRequestPairingCodeWA={async (phoneNumber) => {
                const res = await api.requestWhatsAppPairingCode(tenantId, phoneNumber);
                setWorkspace((prev) => (prev ? { ...prev, session: res.session } : prev));
                showToast(
                  lang === 'ar'
                    ? `تم توليد كود الربط: ${res.code}`
                    : `Pairing code generated: ${res.code}`
                );
              }}
              onSessionUpdated={(nextSession) => {
                setWorkspace((prev) => (prev ? { ...prev, session: nextSession } : prev));
              }}
              onReloadWorkspace={async () => {
                await loadData(tenantId);
              }}
              onConfirmQR={async (phone, syncHistory = true) => {
                const res = await api.confirmWhatsAppQR(tenantId, phone, syncHistory);
                await loadData(tenantId);
                const s = res.historySync;
                if (s) {
                  showToast(
                    lang === 'ar'
                      ? `تم ربط واتساب وسحب ${s.privateChatsSynced} شات خاص و${s.groupChatsSynced} جروب (${s.messagesSynced} رسالة).`
                      : `WhatsApp connected & synced ${s.privateChatsSynced} private chats, ${s.groupChatsSynced} groups (${s.messagesSynced} messages).`
                  );
                } else {
                  showToast(lang === 'ar' ? 'تم ربط جلسة واتساب.' : 'WhatsApp session connected.');
                }
              }}
              onSyncHistoryWA={async () => {
                const res = await api.syncWhatsAppHistory(tenantId);
                await loadData(tenantId);
                const s = res.historySync;
                showToast(
                  lang === 'ar'
                    ? `تمت المزامنة: ${s.privateChatsSynced} شات خاص، ${s.groupChatsSynced} جروب، ${s.messagesSynced} رسالة جديدة.`
                    : `Synced ${s.privateChatsSynced} private chats, ${s.groupChatsSynced} groups, ${s.messagesSynced} new messages.`
                );
              }}
              onImportHistoryWA={async (body) => {
                const res = await api.importWhatsAppHistory(tenantId, body);
                await loadData(tenantId);
                const s = res.historySync;
                showToast(
                  lang === 'ar'
                    ? `تم الاستيراد: ${s.privateChatsSynced} خاص، ${s.groupChatsSynced} جروب (${s.messagesSynced} رسالة).`
                    : `Imported ${s.privateChatsSynced} private, ${s.groupChatsSynced} group (${s.messagesSynced} messages).`
                );
              }}
              onReconnectWA={async () => {
                const res = await api.reconnectWhatsApp(tenantId);
                setWorkspace((prev) => (prev ? { ...prev, session: res.session } : prev));
                showToast('WhatsApp worker reconnected.');
                refreshDashboard();
              }}
              onDisconnectWA={async () => {
                const res = await api.disconnectWhatsApp(tenantId);
                setWorkspace((prev) => (prev ? { ...prev, session: res.session } : prev));
                showToast('WhatsApp session disconnected.');
                refreshDashboard();
              }}
              onCreateTag={async (name, color, targetTenantId) => {
                const tid = targetTenantId || tenantId;
                const res = await runInTargetTenant(tid, () => api.createTag(tid, name, color));
                if (tid === tenantId) {
                  setWorkspace((prev) => (prev ? { ...prev, tags: [...prev.tags, res.tag] } : prev));
                }
                const targetName = workspace.tenants.find((t) => t.id === tid)?.name || 'workspace';
                showToast(
                  lang === 'ar'
                    ? `تم إضافة التاج "${res.tag.name}" في ${targetName}`
                    : `Tag "${res.tag.name}" added to ${targetName}.`
                );
              }}
              onDeleteTag={async (id) => {
                await api.deleteTag(tenantId, id);
                setWorkspace((prev) =>
                  prev ? { ...prev, tags: prev.tags.filter((t) => t.id !== id) } : prev
                );
                showToast('Tag deleted.');
              }}
              onCreateCustomField={async (body) => {
                const res = await api.createCustomField(tenantId, body);
                setWorkspace((prev) =>
                  prev ? { ...prev, customFields: [...prev.customFields, res.field] } : prev
                );
                showToast(`Custom field "${res.field.name}" added.`);
              }}
              onCreatePipeline={async (name, targetTenantId) => {
                const tid = targetTenantId || tenantId;
                const res = await runInTargetTenant(tid, () => api.createPipeline(tid, { name }));
                if (tid === tenantId) {
                  setWorkspace((prev) =>
                    prev ? { ...prev, pipelines: [...prev.pipelines, res.pipeline] } : prev
                  );
                }
                showToast(
                  lang === 'ar'
                    ? `تم إنشاء البايب لاين "${res.pipeline.name}"`
                    : `Pipeline "${res.pipeline.name}" created.`
                );
                return res.pipeline;
              }}
              onAddPipelineStage={async (pipelineId, body, targetTenantId) => {
                const tid = targetTenantId || tenantId;
                const res = await runInTargetTenant(tid, () => api.addPipelineStage(tid, pipelineId, body));
                if (tid === tenantId) {
                  setWorkspace((prev) =>
                    prev
                      ? {
                          ...prev,
                          pipelines: prev.pipelines.map((p) => (p.id === pipelineId ? res.pipeline : p)),
                        }
                      : prev
                  );
                  refreshDashboard();
                }
                const targetName = workspace.tenants.find((t) => t.id === tid)?.name || 'workspace';
                showToast(
                  lang === 'ar'
                    ? `تم إضافة المرحلة "${res.stage.name}" في ${targetName}`
                    : `Stage "${res.stage.name}" added to ${targetName}.`
                );
              }}
              onUpdatePipelineStage={async (pipelineId, stageId, body) => {
                const res = await api.updatePipelineStage(tenantId, pipelineId, stageId, body);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        pipelines: prev.pipelines.map((p) => (p.id === pipelineId ? res.pipeline : p)),
                      }
                    : prev
                );
                refreshDashboard();
              }}
              onDeletePipelineStage={async (pipelineId, stageId) => {
                const res = await api.deletePipelineStage(tenantId, pipelineId, stageId);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        pipelines: prev.pipelines.map((p) => (p.id === pipelineId ? res.pipeline : p)),
                        opportunities: prev.opportunities.map((o) =>
                          o.pipelineId === pipelineId && o.stageId === stageId
                            ? { ...o, stageId: res.fallbackStageId }
                            : o
                        ),
                      }
                    : prev
                );
                showToast(lang === 'ar' ? 'تم حذف المرحلة.' : 'Stage removed.');
                refreshDashboard();
              }}
              onCreateOpportunity={async (body, targetTenantId, newContact) => {
                const tid = targetTenantId || tenantId;
                const res = await runInTargetTenant(tid, async () => {
                  let resolvedContactId = body.contactId;
                  if (!resolvedContactId && newContact?.name.trim()) {
                    const createdContact = await api.createContact(tid, {
                      name: newContact.name.trim(),
                      phone: newContact.phone.trim() || `+2010${String(Date.now()).slice(-8)}`,
                      source: 'Settings Quick Add',
                    });
                    resolvedContactId = createdContact.contact.id;
                    if (tid === tenantId) {
                      setWorkspace((prev) =>
                        prev ? { ...prev, contacts: [createdContact.contact, ...prev.contacts] } : prev
                      );
                    }
                  }
                  if (!resolvedContactId) {
                    throw new Error(lang === 'ar' ? 'اختر جهة اتصال أو أضف جهة اتصال جديدة.' : 'Select or create a contact first.');
                  }
                  return api.createOpportunity(tid, { ...body, contactId: resolvedContactId });
                });
                if (tid === tenantId) {
                  setWorkspace((prev) =>
                    prev ? { ...prev, opportunities: [res.opportunity, ...prev.opportunities] } : prev
                  );
                  refreshDashboard();
                }
                const targetName = workspace.tenants.find((t) => t.id === tid)?.name || 'workspace';
                showToast(
                  lang === 'ar'
                    ? `تم إضافة الفرصة "${res.opportunity.title}" في ${targetName}`
                    : `Opportunity "${res.opportunity.title}" added to ${targetName}.`
                );
              }}
              onUpdateOpportunity={async (id, body) => {
                const res = await api.updateOpportunity(tenantId, id, body);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        opportunities: prev.opportunities.map((o) =>
                          o.id === id ? res.opportunity : o
                        ),
                      }
                    : prev
                );
                refreshDashboard();
              }}
              onDeleteOpportunity={async (id) => {
                await api.deleteOpportunity(tenantId, id);
                setWorkspace((prev) =>
                  prev
                    ? { ...prev, opportunities: prev.opportunities.filter((o) => o.id !== id) }
                    : prev
                );
                showToast(lang === 'ar' ? 'تم حذف الفرصة.' : 'Opportunity deleted.');
                refreshDashboard();
              }}
              onOpenPlatformSubscriptions={() => {
                setHierarchyInitialTab('subscriptions');
                setActivePage('hierarchy');
              }}
              onUpdateTenantPlan={async (targetTenantId, body) => {
                const res = await api.updateTenantPlan(targetTenantId, { ...body, confirmed: true });
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        tenant: prev.tenant.id === res.tenant.id ? res.tenant : prev.tenant,
                        tenants: prev.tenants.map((t) => (t.id === res.tenant.id ? res.tenant : t)),
                      }
                    : prev
                );
                showToast(
                  lang === 'ar'
                    ? `تم تحديث باقة "${res.tenant.name}" إلى ${res.tenant.plan} (${res.tenant.aiActionLimit ?? 10} إجراء ذكاء).`
                    : `Updated "${res.tenant.name}" to ${res.tenant.plan} (${res.tenant.aiActionLimit ?? 10} AI actions).`
                );
                if (targetTenantId === tenantId) refreshDashboard();
              }}
              onCreateAIProvider={async (body) => {
                const res = await api.createAIProvider(tenantId, body);
                setWorkspace((prev) =>
                  prev
                    ? { ...prev, aiProviders: [...(prev.aiProviders || []), res.provider] }
                    : prev
                );
                showToast(
                  lang === 'ar'
                    ? `تم إضافة المزوّد "${res.provider.name}".`
                    : `Added AI provider "${res.provider.name}".`
                );
              }}
              onDeleteAIProvider={async (id) => {
                await api.deleteAIProvider(tenantId, id);
                setWorkspace((prev) =>
                  prev
                    ? { ...prev, aiProviders: (prev.aiProviders || []).filter((p) => p.id !== id) }
                    : prev
                );
                showToast(lang === 'ar' ? 'تم حذف المزوّد.' : 'AI provider removed.');
              }}
              onCreateAgent={async (body) => {
                const res = await api.createAgent(tenantId, body);
                setWorkspace((prev) =>
                  prev ? { ...prev, aiAgents: [...prev.aiAgents, res.agent] } : prev
                );
                showToast(
                  lang === 'ar'
                    ? `تم إنشاء الوكيل "${res.agent.name}".`
                    : `Created AI agent "${res.agent.name}".`
                );
                return res.agent;
              }}
              onUpdateAgent={async (id, body) => {
                const res = await api.updateAgent(tenantId, id, body);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        aiAgents: prev.aiAgents.map((a) => (a.id === id ? res.agent : a)),
                      }
                    : prev
                );
                showToast(lang === 'ar' ? 'تم حفظ إعدادات الوكيل.' : 'AI agent saved.');
              }}
              onDeleteAgent={async (id) => {
                await api.deleteAgent(tenantId, id);
                setWorkspace((prev) =>
                  prev
                    ? { ...prev, aiAgents: prev.aiAgents.filter((a) => a.id !== id) }
                    : prev
                );
                showToast(lang === 'ar' ? 'تم حذف الوكيل.' : 'AI agent deleted.');
              }}
              onCreateDoc={async (body) => {
                const res = await api.createKnowledgeDoc(tenantId, body);
                setWorkspace((prev) =>
                  prev ? { ...prev, knowledgeDocs: [res.doc, ...prev.knowledgeDocs] } : prev
                );
                showToast(
                  lang === 'ar'
                    ? `تم إضافة المستند "${res.doc.name}".`
                    : `Indexed "${res.doc.name}".`
                );
              }}
              onDeleteDoc={async (id) => {
                await api.deleteKnowledgeDoc(tenantId, id);
                setWorkspace((prev) =>
                  prev
                    ? { ...prev, knowledgeDocs: prev.knowledgeDocs.filter((d) => d.id !== id) }
                    : prev
                );
                showToast(lang === 'ar' ? 'تم حذف المستند.' : 'Knowledge document removed.');
              }}
              onDeleteUser={async (id) => {
                try {
                  const removed = workspace.users.find((u) => u.id === id);
                  await api.deleteUser(tenantId, id);
                  setWorkspace((prev) =>
                    prev
                      ? {
                          ...prev,
                          users: prev.users.filter((u) => u.id !== id),
                          accountAdmins: removed
                            ? (prev.accountAdmins || []).filter(
                                (a) =>
                                  !(
                                    a.scopeType === 'business' &&
                                    a.scopeId === tenantId &&
                                    a.email.toLowerCase() === removed.email.toLowerCase()
                                  )
                              )
                            : prev.accountAdmins,
                        }
                      : prev
                  );
                  showToast(lang === 'ar' ? 'تم حذف المستخدم بنجاح.' : 'User removed successfully.');
                } catch (err) {
                  showToast(
                    err instanceof Error
                      ? err.message
                      : lang === 'ar'
                        ? 'تعذر حذف المستخدم.'
                        : 'Failed to remove user.',
                    'err'
                  );
                  throw err;
                }
              }}
            />
          )}

          {effectivePage === 'business_build' && !isRestrictedEditor && (
            <BusinessBuildPage
              tenant={workspace.tenant}
              accountAdmins={workspace.accountAdmins || []}
              assignableUsers={workspace.assignableUsers || []}
              session={workspace.session}
              activeActor={activeActor}
              isBusinessAdmin={canManageActiveBusiness}
              lang={lang}
              onSaveBuild={async (body) => {
                const res = await api.updateBusinessBuild(tenantId, body);
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        tenant: res.tenant,
                        tenants: prev.tenants.map((t) => (t.id === res.tenant.id ? res.tenant : t)),
                      }
                    : prev
                );
                showToast(
                  lang === 'ar'
                    ? `تم حفظ بناء وتصميم شركة "${res.tenant.name}".`
                    : `Saved build & branding for "${res.tenant.name}".`
                );
              }}
              onOpenWhatsAppSettings={() => {
                setPrevNonSettingsPage('business_build');
                setSettingsInitialTab(clampSettingsTabForRole('whatsapp'));
                setActivePage('settings');
              }}
              onCreateBusinessUser={async (body) => {
                const res = await api.createAdmin(tenantId, {
                  scopeType: 'business',
                  scopeId: tenantId,
                  ...body,
                  createdByName: activeActor.name,
                });
                await loadData(tenantId);
                showToast(
                  lang === 'ar'
                    ? res.existingAccountAssigned
                      ? `تم تعيين "${res.admin.name}" في "${workspace.tenant.name}" بنجاح.`
                      : `تم إضافة مستخدم البيزنس "${res.admin.name}".`
                    : res.existingAccountAssigned
                      ? `Assigned existing user "${res.admin.name}" to "${workspace.tenant.name}".`
                      : `Added business user "${res.admin.name}".`
                );
              }}
              onDeleteAdmin={async (id) => {
                try {
                  await api.deleteAdmin(tenantId, id);
                  await loadData(tenantId);
                  showToast(lang === 'ar' ? 'تمت إزالة المستخدم من هذه الشركة.' : 'User removed from this business.');
                } catch (err) {
                  showToast(
                    err instanceof Error
                      ? err.message
                      : lang === 'ar'
                        ? 'تعذر حذف المستخدم.'
                        : 'Failed to remove user.',
                    'err'
                  );
                }
              }}
              onToast={showToast}
            />
          )}

          {effectivePage === 'hierarchy' && isPlatformScope && (
            <HierarchyPage
              activeActor={activeActor}
              ownerProfile={workspace.ownerProfile}
              accountAdmins={workspace.accountAdmins || []}
              tenants={workspace.tenants}
              lang={lang}
              initialTab={hierarchyInitialTab}
              onReloadWorkspace={async () => {
                await loadData(tenantId);
              }}
              onClaimOwnerPhone={async (phone) => {
                const res = await api.claimOwnerPhone(tenantId, phone);
                setWorkspace((prev) => (prev ? { ...prev, ownerProfile: res.ownerProfile } : prev));
                showToast(
                  lang === 'ar'
                    ? 'تم تسجيل وقفل رقم هاتف الأونر بنجاح.'
                    : 'Owner recovery phone registered and locked.'
                );
              }}
              onRequestOwnerChange={async (targetField, newValue) => {
                const res = await api.requestOwnerChange(tenantId, targetField, newValue);
                setWorkspace((prev) => (prev ? { ...prev, ownerProfile: res.ownerProfile } : prev));
                return {
                  verifyVia: res.verifyVia,
                  deliveryTarget: res.deliveryTarget,
                  previewCode: res.previewCode || '',
                };
              }}
              onConfirmOwnerChange={async (code) => {
                const res = await api.confirmOwnerChange(tenantId, code);
                setWorkspace((prev) => (prev ? { ...prev, ownerProfile: res.ownerProfile } : prev));
                showToast(
                  lang === 'ar'
                    ? 'تم التحقق من الـ Authority Code وتحديث بيانات الأونر.'
                    : 'Authority Code verified. Owner credential updated.'
                );
              }}
              onCreateAdmin={async (body) => {
                const res = await api.createAdmin(tenantId, {
                  ...body,
                  createdByName: activeActor.name,
                });
                setWorkspace((prev) =>
                  prev
                    ? { ...prev, accountAdmins: [res.admin, ...(prev.accountAdmins || [])] }
                    : prev
                );
                showToast(
                  lang === 'ar'
                    ? `تم إضافة الأدمن المساعد "${res.admin.name}".`
                    : `Added assistant admin "${res.admin.name}".`
                );
              }}
              onToggleAdminStatus={async (admin) => {
                const res = await api.updateAdmin(tenantId, admin.id, {
                  status: admin.status === 'active' ? 'suspended' : 'active',
                });
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        accountAdmins: (prev.accountAdmins || []).map((a) =>
                          a.id === admin.id ? res.admin : a
                        ),
                      }
                    : prev
                );
              }}
              onDeleteAdmin={async (id) => {
                try {
                  const removed = (workspace.accountAdmins || []).find((a) => a.id === id);
                  await api.deleteAdmin(tenantId, id);
                  setWorkspace((prev) =>
                    prev
                      ? {
                          ...prev,
                          accountAdmins: (prev.accountAdmins || []).filter((a) => a.id !== id),
                          users:
                            removed && removed.scopeType === 'business'
                              ? prev.users.filter(
                                  (u) => u.email.toLowerCase() !== removed.email.toLowerCase()
                                )
                              : prev.users,
                        }
                      : prev
                  );
                  showToast(lang === 'ar' ? 'تم حذف الأدمن.' : 'Admin removed.');
                } catch (err) {
                  showToast(
                    err instanceof Error
                      ? err.message
                      : lang === 'ar'
                        ? 'تعذر حذف الأدمن.'
                        : 'Failed to remove admin.',
                    'err'
                  );
                }
              }}
              onOpenBusinessBuild={async (bizId) => {
                await handleSelectTenant(bizId);
                setActivePage('business_build');
              }}
              onOpenBusinessTeam={async (bizId) => {
                await handleSelectTenant(bizId);
                setPrevNonSettingsPage('hierarchy');
                setSettingsInitialTab('team');
                setActivePage('settings');
              }}
              onCreateBusiness={async (body) => {
                const res = await api.createTenant(tenantId, body);
                if (res.canEnter !== false) {
                  setWorkspace((prev) =>
                    prev ? { ...prev, tenants: [...prev.tenants, res.tenant] } : prev
                  );
                  showToast(
                    lang === 'ar'
                      ? `تم إنشاء شركة "${res.tenant.name}".`
                      : `Created business "${res.tenant.name}".`
                  );
                } else {
                  showToast(
                    lang === 'ar'
                      ? `تم إنشاء وتجهيز شركة "${res.tenant.name}". لن تظهر لك أو يمكنك الدخول إليها إلا بعد منحك دور Admin بداخلها.`
                      : `Created and set up "${res.tenant.name}". It remains hidden until you are assigned an Admin role inside it.`
                  );
                }
              }}
              onBusinessDeleted={async (deletedTenantId, nextTenantId) => {
                setWorkspace((prev) =>
                  prev
                    ? {
                        ...prev,
                        tenants: prev.tenants.filter((t) => t.id !== deletedTenantId),
                      }
                    : prev
                );
                if (deletedTenantId === tenantId) {
                  await handleSelectTenant(nextTenantId);
                } else {
                  await loadData(tenantId);
                }
              }}
              onToast={showToast}
            />
          )}

          {effectivePage === 'ux_settings' && (
            <UXSettingsPage
              prefs={uxPrefs}
              theme={theme}
              lang={lang}
              userEmail={activeActor.email}
              tenantName={workspace.tenant.name}
              session={workspace.session}
              onUpdatePrefs={setUxPrefs}
              onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              onSetLang={setLang}
              onToast={showToast}
            />
          )}
          </Suspense>
        </main>
      </div>

      {/* Productivity Modals */}
      <GlobalSearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        lang={lang}
        onSelectResult={handleSelectSearchResult}
        onSelectRecent={handleSelectRecentItem}
      />
      <QuickCreateModal
        open={quickCreateOpen}
        onClose={() => setQuickCreateOpen(false)}
        lang={lang}
        onNavigate={handleSafeNavigate}
      />
      <ShortcutsHelpModal
        open={shortcutsHelpOpen}
        onClose={() => setShortcutsHelpOpen(false)}
        lang={lang}
        shortcutsEnabled={shortcutsEnabled}
        onToggleShortcuts={setShortcutsEnabled}
      />

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 end-5 z-50 px-4 py-2.5 rounded-lg text-xs font-medium border-[1.5px] max-w-sm"
          style={{
            backgroundColor: toast.tone === 'err' ? 'var(--ar-danger-soft)' : 'var(--ar-surface)',
            borderColor: toast.tone === 'err' ? 'var(--ar-danger)' : 'var(--ar-text)',
            color: toast.tone === 'err' ? 'var(--ar-danger)' : 'var(--ar-text)',
            boxShadow: toast.tone === 'err' ? '3px 3px 0 var(--ar-danger)' : '3px 3px 0 var(--marka-red)',
          }}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
