import type { LucideIcon } from 'lucide-react';
import { Inbox } from 'lucide-react';

interface SmartEmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description: string;
  why?: string;
  primaryLabel?: string;
  onPrimary?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  compact?: boolean;
}

export function SmartEmptyState({
  icon: Icon = Inbox,
  title,
  description,
  why,
  primaryLabel,
  onPrimary,
  secondaryLabel,
  onSecondary,
  compact = false,
}: SmartEmptyStateProps) {
  return (
    <div
      className={`ar-card text-center mx-auto ${compact ? 'p-6 max-w-lg' : 'p-10 max-w-xl'} space-y-3`}
      style={{ backgroundColor: 'var(--ar-surface)' }}
    >
      <div
        className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center border"
        style={{
          backgroundColor: 'var(--ar-primary-soft)',
          borderColor: 'var(--ar-border-subtle)',
          color: 'var(--ar-primary-ink)',
        }}
      >
        <Icon className="w-6 h-6" />
      </div>
      <div className="space-y-1">
        <h3 className="font-display text-base font-bold" style={{ color: 'var(--ar-text)' }}>
          {title}
        </h3>
        <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
          {description}
        </p>
        {why && (
          <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
            {why}
          </p>
        )}
      </div>
      {(primaryLabel || secondaryLabel) && (
        <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
          {primaryLabel && onPrimary && (
            <button
              type="button"
              onClick={onPrimary}
              className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
            >
              {primaryLabel}
            </button>
          )}
          {secondaryLabel && onSecondary && (
            <button
              type="button"
              onClick={onSecondary}
              className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
            >
              {secondaryLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
