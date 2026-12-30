export type PublicRouteKey = 'home' | 'privacy' | 'terms';

const CRM_QUERY_PARAMS = [
  'settingsTab',
  'inviteToken',
  'ghlStatus',
  'ghlCompany',
  'ghlLocation',
  'googleStatus',
  'googleError',
];

export type BookingRouteMatch =
  | { kind: 'page'; tenantSlug: string; pageSlug: string }
  | { kind: 'manage'; token: string };

export function parseBookingRoute(pathname: string): BookingRouteMatch | null {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const manageMatch = /^\/book\/manage\/([^/]+)$/.exec(normalized);
  if (manageMatch) {
    return { kind: 'manage', token: decodeURIComponent(manageMatch[1]) };
  }
  const pageMatch = /^\/book\/([^/]+)\/([^/]+)$/.exec(normalized);
  if (pageMatch && pageMatch[1] !== 'manage') {
    return {
      kind: 'page',
      tenantSlug: decodeURIComponent(pageMatch[1]),
      pageSlug: decodeURIComponent(pageMatch[2]),
    };
  }
  return null;
}

export function isGhlEmbedPath(pathname: string): boolean {
  return pathname === '/ghl' || pathname.startsWith('/ghl/');
}

export function hasCrmRedirectQuery(search: string): boolean {
  if (!search) return false;
  const params = new URLSearchParams(search);
  return CRM_QUERY_PARAMS.some((key) => params.has(key));
}

export function resolvePublicRoute(pathname: string, search: string): PublicRouteKey | null {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

  if (normalized === '/privacy' || normalized === '/privacy-policy') {
    return 'privacy';
  }
  if (normalized === '/terms' || normalized === '/terms-of-service') {
    return 'terms';
  }
  if (
    normalized === '/about' ||
    normalized === '/integrations' ||
    normalized === '/contact' ||
    normalized === '/features' ||
    normalized === '/how-it-works'
  ) {
    return 'home';
  }
  if (normalized === '/' && !hasCrmRedirectQuery(search)) {
    return 'home';
  }
  return null;
}

export function sectionIdFromPublicPath(pathname: string): string | null {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  switch (normalized) {
    case '/about':
      return 'about';
    case '/integrations':
      return 'integrations';
    case '/contact':
      return 'contact';
    case '/features':
      return 'features';
    case '/how-it-works':
      return 'how-it-works';
    default:
      return null;
  }
}

export function isCrmRoutePath(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return (
    normalized === '/login' ||
    normalized === '/signin' ||
    normalized === '/activate' ||
    normalized === '/app' ||
    normalized.startsWith('/app/')
  );
}
