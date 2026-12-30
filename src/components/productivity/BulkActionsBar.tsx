import { useState } from 'react';
import { CheckCircle2, Loader2, Trash2, X } from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';
import type { BulkActionResult } from '../../lib/productivityApi.ts';

export interface BulkActionControl {
  id: string;
  labelEn: string;
  labelAr: string;
  destructive?: boolean;
  onExecute: () => Promise<BulkActionResult>;
}

interface BulkActionsBarProps {
  selectedCount: number;
  totalMatchingCount?: number;
  onSelectAllMatching?: () => void;
  onClearSelection: () => void;
  actions: BulkActionControl[];
  extraControls?: React.ReactNode;
  lang: Lang;
  onComplete?: (result: BulkActionResult) => void;
}

export function BulkActionsBar({
  selectedCount,
  totalMatchingCount,
  onSelectAllMatching,
  onClearSelection,
  actions,
  extraControls,
  lang,
  onComplete,
}: BulkActionsBarProps) {
  const isAr = lang === 'ar';
  const [busy, setBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<BulkActionControl | null>(null);
  const [summary, setSummary] = useState<BulkActionResult | null>(null);

  if (selectedCount === 0 && !summary) return null;

  const runAction = async (act: BulkActionControl) => {
    setBusy(true);
    setConfirmAction(null);
    try {
      const res = await act.onExecute();
      setSummary(res);
      onComplete?.(res);
    } catch (err) {
      setSummary({
        ok: false,
        action: act.id,
        total: selectedCount,
        succeeded: 0,
        failed: selectedCount,
        errors: [{ id: 'batch', reason: err instanceof Error ? err.message : 'Bulk action failed.' }],
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      {selectedCount > 0 && (
        <div
          className="px-3.5 py-2.5 rounded-xl border-[1.5px] flex flex-wrap items-center justify-between gap-2.5"
          style={{
            backgroundColor: 'var(--ar-primary-soft)',
            borderColor: 'var(--ar-primary)',
          }}
        >
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-bold font-mono tabular-nums" style={{ color: 'var(--ar-primary-ink)' }}>
              {selectedCount} {isAr ? 'محدد' : 'selected'}
            </span>
            {onSelectAllMatching && totalMatchingCount && totalMatchingCount > selectedCount && (
              <button
                type="button"
                onClick={onSelectAllMatching}
                className="underline font-medium cursor-pointer"
                style={{ color: 'var(--ar-primary-ink)' }}
              >
                {isAr
                  ? `تحديد الكل (${totalMatchingCount})`
                  : `Select all ${totalMatchingCount} matching`}
              </button>
            )}
            <button
              type="button"
              onClick={onClearSelection}
              className="text-[11px] hover:underline cursor-pointer"
              style={{ color: 'var(--ar-text-secondary)' }}
            >
              {isAr ? 'مسح التحديد' : 'Clear'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {extraControls}
            {actions.map((act) => (
              <button
                key={act.id}
                type="button"
                disabled={busy}
                onClick={() => (act.destructive ? setConfirmAction(act) : void runAction(act))}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                  act.destructive ? '' : 'ar-btn-secondary'
                }`}
                style={
                  act.destructive
                    ? {
                        backgroundColor: 'var(--ar-danger-soft)',
                        borderColor: 'var(--ar-danger)',
                        color: 'var(--ar-danger)',
                      }
                    : undefined
                }
              >
                {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                {act.destructive && !busy && <Trash2 className="w-3 h-3" />}
                <span>{isAr ? act.labelAr : act.labelEn}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {summary && (
        <div
          className="px-3.5 py-2 rounded-lg border flex items-center justify-between gap-2 text-xs"
          style={{
            borderColor: summary.failed > 0 ? 'var(--ar-warning)' : 'var(--ar-success)',
            backgroundColor: 'var(--ar-surface-muted)',
            color: 'var(--ar-text)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: summary.failed > 0 ? 'var(--ar-warning)' : 'var(--ar-success)' }} />
            <span className="truncate">
              {isAr
                ? `تم تنفيذ "${summary.action}": نجح ${summary.succeeded}، فشل ${summary.failed}`
                : `Bulk "${summary.action}": ${summary.succeeded} succeeded, ${summary.failed} failed`}
              {summary.errors[0]?.reason ? ` — ${summary.errors[0].reason}` : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSummary(null)}
            className="p-0.5 cursor-pointer"
            style={{ color: 'var(--ar-text-muted)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {confirmAction && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0,0,0,0.48)' }}
          onClick={() => setConfirmAction(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border-[1.5px] p-5 space-y-4"
            style={{
              backgroundColor: 'var(--ar-surface)',
              borderColor: 'var(--ar-danger)',
              boxShadow: '5px 5px 0 var(--ar-danger)',
            }}
          >
            <h4 className="font-display text-sm font-bold" style={{ color: 'var(--ar-danger)' }}>
              {isAr ? 'تأكيد الإجراء الجماعي' : 'Confirm Destructive Action'}
            </h4>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? `هل أنت متأكد من تنفيذ "${confirmAction.labelAr}" على ${selectedCount} سجل؟ لا يمكن التراجع عن الحذف.`
                : `Apply "${confirmAction.labelEn}" to ${selectedCount} selected record(s)? Deletions cannot be undone.`}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => void runAction(confirmAction)}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--ar-danger)', color: '#fff' }}
              >
                {isAr ? 'تأكيد التنفيذ' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
