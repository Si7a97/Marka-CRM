import { useCallback, useEffect, useState } from 'react';
import type { Lang } from '../../lib/i18n.ts';
import { PublicSiteLayout } from './PublicSiteLayout.tsx';
import { MarketingLandingPage } from './MarketingLandingPage.tsx';
import { PrivacyPolicyPage } from './PrivacyPolicyPage.tsx';
import { TermsOfServicePage } from './TermsOfServicePage.tsx';
import { resolvePublicRoute, sectionIdFromPublicPath, type PublicRouteKey } from './publicRoutes.ts';

interface PublicSiteAppProps {
  onEnterApp: (targetPath?: string) => void;
}

const ROUTE_TITLES: Record<PublicRouteKey, Record<Lang, string>> = {
  home: {
    en: 'MARKA CRM — Unified Customer Messaging & SaaS CRM Platform',
    ar: 'MARKA CRM — منصة إدارة علاقات العملاء وصندوق المحادثات الموحد',
  },
  privacy: {
    en: 'Privacy Policy — MARKA CRM',
    ar: 'سياسة الخصوصية — MARKA CRM',
  },
  terms: {
    en: 'Terms of Service — MARKA CRM',
    ar: 'شروط الخدمة — MARKA CRM',
  },
};

export function PublicSiteApp({ onEnterApp }: PublicSiteAppProps) {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('ar_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [lang, setLang] = useState<Lang>(() => {
    try {
      return localStorage.getItem('ar_lang') === 'ar' ? 'ar' : 'en';
    } catch {
      return 'en';
    }
  });
  const [route, setRoute] = useState<PublicRouteKey>(() => {
    return resolvePublicRoute(window.location.pathname, window.location.search) || 'home';
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('ar_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
    try {
      localStorage.setItem('ar_lang', lang);
    } catch {
      // ignore storage errors
    }
  }, [lang]);

  useEffect(() => {
    document.title = ROUTE_TITLES[route][lang];
  }, [route, lang]);

  // Handle initial hash or direct route like /about, /integrations, /contact
  useEffect(() => {
    const hashId = window.location.hash.replace(/^#/, '');
    const pathSection = sectionIdFromPublicPath(window.location.pathname);
    const targetId = hashId || pathSection;
    if (targetId && route === 'home') {
      const timer = window.setTimeout(() => {
        document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [route]);

  useEffect(() => {
    function handlePopState() {
      const resolved = resolvePublicRoute(window.location.pathname, window.location.search);
      if (!resolved) {
        onEnterApp(`${window.location.pathname}${window.location.search}${window.location.hash}`);
        return;
      }
      setRoute(resolved);
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [onEnterApp]);

  const handleNavigate = useCallback(
    (path: string, hash?: string) => {
      const nextUrl = hash ? `${path}#${hash}` : path;
      const nextRoute = resolvePublicRoute(path, '') || 'home';
      const currentFull = `${window.location.pathname}${window.location.hash}`;
      if (currentFull !== nextUrl) {
        window.history.pushState({}, '', nextUrl);
      }
      setRoute(nextRoute);

      if (hash) {
        window.setTimeout(() => {
          document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 40);
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    []
  );

  return (
    <PublicSiteLayout
      lang={lang}
      theme={theme}
      activeRoute={route}
      onNavigate={handleNavigate}
      onEnterApp={() => onEnterApp('/login')}
      onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
      onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
    >
      {route === 'home' && (
        <MarketingLandingPage
          lang={lang}
          onNavigate={handleNavigate}
          onEnterApp={() => onEnterApp('/login')}
        />
      )}
      {route === 'privacy' && <PrivacyPolicyPage lang={lang} onNavigate={handleNavigate} />}
      {route === 'terms' && <TermsOfServicePage lang={lang} onNavigate={handleNavigate} />}
    </PublicSiteLayout>
  );
}
