import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { GhlGroupInboxPage } from './pages/GhlGroupInboxPage.tsx';
import { PublicSiteApp } from './pages/public/PublicSiteApp.tsx';
import { isGhlEmbedPath, resolvePublicRoute } from './pages/public/publicRoutes.ts';
import './index.css';

type RootSurface = 'ghl' | 'public' | 'app';

function getSurface(pathname: string, search: string): RootSurface {
  if (isGhlEmbedPath(pathname)) return 'ghl';
  if (resolvePublicRoute(pathname, search) !== null) return 'public';
  return 'app';
}

function RootRouter() {
  const [surface, setSurface] = useState<RootSurface>(() =>
    getSurface(window.location.pathname, window.location.search)
  );

  useEffect(() => {
    function handlePopState() {
      setSurface(getSurface(window.location.pathname, window.location.search));
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleEnterApp = useCallback((targetPath = '/login') => {
    const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (currentFull !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setSurface('app');
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  if (surface === 'ghl') {
    return <GhlGroupInboxPage />;
  }
  if (surface === 'public') {
    return <PublicSiteApp onEnterApp={handleEnterApp} />;
  }
  return <App />;
}

createRoot(document.getElementById('root')!).render(<RootRouter />);
