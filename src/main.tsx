import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { GhlGroupInboxPage } from './pages/GhlGroupInboxPage.tsx';
import { PublicBookingPage } from './pages/public/PublicBookingPage.tsx';
import { PublicSiteApp } from './pages/public/PublicSiteApp.tsx';
import {
  isGhlEmbedPath,
  parseBookingRoute,
  resolvePublicRoute,
  type BookingRouteMatch,
} from './pages/public/publicRoutes.ts';
import './index.css';

type RootSurface = 'ghl' | 'booking' | 'public' | 'app';

function getSurface(pathname: string, search: string): { surface: RootSurface; booking?: BookingRouteMatch } {
  if (isGhlEmbedPath(pathname)) return { surface: 'ghl' };
  const booking = parseBookingRoute(pathname);
  if (booking) return { surface: 'booking', booking };
  if (resolvePublicRoute(pathname, search) !== null) return { surface: 'public' };
  return { surface: 'app' };
}

function RootRouter() {
  const [routeState, setRouteState] = useState(() =>
    getSurface(window.location.pathname, window.location.search)
  );

  useEffect(() => {
    function handlePopState() {
      setRouteState(getSurface(window.location.pathname, window.location.search));
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleEnterApp = useCallback((targetPath = '/login') => {
    const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (currentFull !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRouteState({ surface: 'app' });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  if (routeState.surface === 'ghl') {
    return <GhlGroupInboxPage />;
  }
  if (routeState.surface === 'booking' && routeState.booking) {
    return <PublicBookingPage route={routeState.booking} />;
  }
  if (routeState.surface === 'public') {
    return <PublicSiteApp onEnterApp={handleEnterApp} />;
  }
  return <App />;
}

createRoot(document.getElementById('root')!).render(<RootRouter />);
