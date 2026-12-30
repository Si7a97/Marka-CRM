import { Menu } from 'lucide-react';
import type { ReactNode } from 'react';
import { navLabels, type Lang, type PageKey } from '../lib/i18n.ts';

interface TopBarProps {
  tenantName: string;
  tenantLogoUrl?: string;
  activeRoleLabel?: string;
  activePage: PageKey;
  lang: Lang;
  onOpenMobileMenu: () => void;
  primaryAction?: ReactNode;
  quickActions?: ReactNode;
  notificationBell?: ReactNode;
}

export function TopBar({
  tenantName,
  tenantLogoUrl,
  activeRoleLabel,
  activePage,
  lang,
  onOpenMobileMenu,
  primaryAction,
  quickActions,
  notificationBell,
}: TopBarProps) {
  return (
    <header
      className="h-15 px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0 border-b-[3px]"
      style={{
        backgroundColor: 'var(--ar-surface)',
        borderColor: 'var(--ar-text)',
      }}
    >
      <div className="flex items-center gap-3 min-w-0">
        <button
          onClick={onOpenMobileMenu}
          className="lg:hidden p-2 rounded-md ar-btn-secondary shrink-0"
          aria-label="Open menu"
        >
          <Menu className="w-4 h-4" />
        </button>
        <div className="flex items-center gap-2 text-sm min-w-0">
          <span className="hidden sm:inline truncate" style={{ color: 'var(--ar-text-muted)' }}>
            {tenantName}
          </span>
          <span className="hidden sm:inline" style={{ color: 'var(--ar-border)' }} aria-hidden="true">
            /
          </span>
          <span
            className="w-1.5 h-5 rounded-sm shrink-0"
            style={{ backgroundColor: 'var(--ar-accent)' }}
            aria-hidden="true"
          />
          <h1 className="font-display font-semibold text-[15px] tracking-tight whitespace-nowrap truncate" style={{ color: 'var(--ar-text)' }}>
            {navLabels[activePage][lang]}
          </h1>
          {activeRoleLabel && (
            <span className="hidden md:inline text-[11px] font-medium truncate" style={{ color: 'var(--ar-primary-ink)' }}>
              · {activeRoleLabel}
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-3 shrink-0">
        {quickActions}
        {primaryAction}
        {notificationBell}
        {tenantLogoUrl && (
          <div
            className="h-9 px-2 flex items-center rounded-md border shrink-0 dark:bg-white/95"
            style={{ borderColor: 'var(--ar-border-subtle)' }}
            title={tenantName}
          >
            <img
              src={tenantLogoUrl}
              alt={`${tenantName} logo`}
              className="h-7 w-auto max-w-[136px] object-contain select-none"
            />
          </div>
        )}
      </div>
    </header>
  );
}
