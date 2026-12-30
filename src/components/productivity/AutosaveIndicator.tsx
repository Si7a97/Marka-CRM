import { AlertTriangle, Check, Loader2, RefreshCw } from 'lucide-react';
import type { AutosaveState } from '../../hooks/useAutosave.ts';
import type { Lang } from '../../lib/i18n.ts';

export function AutosaveIndicator({
  status,
  errorMessage,
  lang,
  onRetry,
}: {
  status: AutosaveState;
  errorMessage?: string | null;
  lang: Lang;
  onRetry?: () => void;
}) {
  const isAr = lang === 'ar';
  if (status === 'idle') return null;

  if (status === 'unsaved') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium" style={{ color: 'var(--ar-warning)' }}>
        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: 'var(--ar-warning)' }} />
        {isAr ? 'تغييرات غير محفوظة' : 'Unsaved changes'}
      </span>
    );
  }
  if (status === 'saving') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
        <Loader2 className="w-3 h-3 animate-spin" />
        {isAr ? 'جاري الحفظ...' : 'Saving...'}
      </span>
    );
  }
  if (status === 'saved') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium" style={{ color: 'var(--ar-success)' }}>
        <Check className="w-3 h-3" />
        {isAr ? 'تم الحفظ' : 'Saved'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium" style={{ color: 'var(--ar-danger)' }}>
      <AlertTriangle className="w-3 h-3" />
      <span title={errorMessage || ''}>{isAr ? 'فشل الحفظ' : 'Save failed'}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-0.5 underline cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" />
          {isAr ? 'إعادة' : 'Retry'}
        </button>
      )}
    </span>
  );
}
