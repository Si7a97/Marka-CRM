import { useMemo, useState } from 'react';
import { Loader2, Play, RefreshCw, ShieldOff, X } from 'lucide-react';
import type { AIActionCategory, AIActionDefinitionPublic, AIActionExecutionRecord } from '../../types.ts';
import { api } from '../../lib/api.ts';
import { formatRelativeTime } from '../../lib/format.ts';
import type { Lang } from '../../lib/i18n.ts';

interface AIActionsTabProps {
  tenantId: string;
  actions: AIActionDefinitionPublic[];
  executions: AIActionExecutionRecord[];
  loading: boolean;
  lang: Lang;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const CATEGORY_ORDER: AIActionCategory[] = [
  'Contacts',
  'Conversations',
  'Communication',
  'Opportunities & Sales',
  'Appointments',
  'Tasks',
  'AI & Information',
  'Integrations',
];

export function AIActionsTab({
  tenantId,
  actions,
  executions,
  loading,
  lang,
  onRefresh,
  onToast,
}: AIActionsTabProps) {
  const isAr = lang === 'ar';
  const [selectedCategory, setSelectedCategory] = useState<'ALL' | AIActionCategory>('ALL');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testingAction, setTestingAction] = useState<AIActionDefinitionPublic | null>(null);
  const [argsDraft, setArgsDraft] = useState('{}');
  const [testRunning, setTestRunning] = useState(false);
  const [testResult, setTestResult] = useState<AIActionExecutionRecord | null>(null);

  const grouped = useMemo(() => {
    const filtered =
      selectedCategory === 'ALL' ? actions : actions.filter((a) => a.category === selectedCategory);
    const map = new Map<AIActionCategory, AIActionDefinitionPublic[]>();
    for (const cat of CATEGORY_ORDER) map.set(cat, []);
    for (const act of filtered) {
      const list = map.get(act.category) || [];
      list.push(act);
      map.set(act.category, list);
    }
    return Array.from(map.entries()).filter(([, list]) => list.length > 0);
  }, [actions, selectedCategory]);

  async function handleToggle(action: AIActionDefinitionPublic) {
    if (!action.available) {
      onToast(action.unavailableReason || 'This action is currently unavailable.', 'err');
      return;
    }
    setBusyId(action.id);
    try {
      await api.updateAIv2Action(tenantId, action.id, { enabled: !action.enabled });
      await onRefresh();
      onToast(
        !action.enabled
          ? isAr ? `تم تفعيل ${action.displayName}` : `Enabled ${action.displayName}`
          : isAr ? `تم تعطيل ${action.displayName}` : `Disabled ${action.displayName}`,
        'ok'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update action.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  function openTestModal(action: AIActionDefinitionPublic) {
    setTestingAction(action);
    setTestResult(null);
    const sample: Record<string, unknown> = {};
    for (const key of action.requiredParameters) {
      sample[key] = '';
    }
    setArgsDraft(JSON.stringify(sample, null, 2));
  }

  async function handleRunTest() {
    if (!testingAction) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(argsDraft || '{}');
    } catch {
      onToast(isAr ? 'صيغة JSON غير صالحة.' : 'Invalid JSON arguments.', 'err');
      return;
    }
    setTestRunning(true);
    try {
      const res = await api.testAIv2Action(tenantId, testingAction.id, parsed);
      setTestResult(res.execution);
      await onRefresh();
      onToast(
        res.execution.status === 'succeeded'
          ? isAr ? 'تم تنفيذ الإجراء بنجاح.' : 'Action executed successfully.'
          : res.execution.error || 'Action failed or rejected.',
        res.execution.status === 'succeeded' ? 'ok' : 'err'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Test execution failed.', 'err');
    } finally {
      setTestRunning(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'سجل الإجراءات المركزي (AI Actions Registry)' : 'Centralized AI Action Registry'}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'إجراءات حقيقية مرتبطة بالخادم مع تحقق من الصلاحيات والمعاملات. التكاملات غير المهيأة تظهر كغير متاحة.'
              : 'Real backend-validated CRM handlers. Unconfigured external connectors are honestly marked unavailable.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onRefresh()}
          className="px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)', backgroundColor: 'var(--ar-surface)' }}
        >
          <RefreshCw className="w-3.5 h-3.5" />
          {isAr ? 'تحديث' : 'Refresh'}
        </button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setSelectedCategory('ALL')}
          className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer"
          style={
            selectedCategory === 'ALL'
              ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)', borderColor: 'var(--ar-primary)' }
              : { borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)', backgroundColor: 'var(--ar-surface)' }
          }
        >
          {isAr ? 'الكل' : 'All'} ({actions.length})
        </button>
        {CATEGORY_ORDER.map((cat) => {
          const count = actions.filter((a) => a.category === cat).length;
          if (!count) return null;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer"
              style={
                selectedCategory === cat
                  ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)', borderColor: 'var(--ar-primary)' }
                  : { borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)', backgroundColor: 'var(--ar-surface)' }
              }
            >
              {cat} ({count})
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
          <Loader2 className="w-4 h-4 animate-spin mx-auto mb-2" />
          {isAr ? 'جاري تحميل الإجراءات...' : 'Loading actions...'}
        </div>
      ) : (
        <div className="space-y-4">
          {grouped.map(([category, list]) => (
            <div key={category} className="space-y-2">
              <h4 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
                {category}
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {list.map((action) => (
                  <div
                    key={action.id}
                    className="rounded-xl border p-3.5 flex flex-col justify-between gap-3"
                    style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
                  >
                    <div className="space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                            {action.displayName}
                          </div>
                          <div className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                            {action.internalName}
                          </div>
                        </div>
                        {!action.available ? (
                          <span
                            className="px-2 py-0.5 rounded text-[10px] font-medium inline-flex items-center gap-1 shrink-0"
                            style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-danger)' }}
                          >
                            <ShieldOff className="w-3 h-3" />
                            {isAr ? 'غير متاح' : 'Unavailable'}
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busyId === action.id}
                            onClick={() => void handleToggle(action)}
                            className="px-2.5 py-0.5 rounded text-[10px] font-medium border cursor-pointer shrink-0"
                            style={
                              action.enabled
                                ? { borderColor: 'var(--ar-success)', color: 'var(--ar-success)' }
                                : { borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }
                            }
                          >
                            {action.enabled ? (isAr ? 'مفعّل' : 'Enabled') : isAr ? 'معطّل' : 'Disabled'}
                          </button>
                        )}
                      </div>
                      <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                        {action.description}
                      </p>
                      {!action.available && action.unavailableReason && (
                        <p className="text-[11px]" style={{ color: 'var(--ar-danger)' }}>
                          {action.unavailableReason}
                        </p>
                      )}
                      {action.requiredParameters.length > 0 && (
                        <div className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                          required: {action.requiredParameters.join(', ')}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                      <span className="text-[10px] font-mono truncate" style={{ color: 'var(--ar-text-muted)' }}>
                        {action.requiredPermissions.join(', ') || 'tenant:member'}
                      </span>
                      <button
                        type="button"
                        onClick={() => openTestModal(action)}
                        className="px-2.5 py-1 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                      >
                        <Play className="w-3 h-3" />
                        {isAr ? 'اختبار' : 'Test'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Action Execution History */}
      <div className="space-y-2 pt-2">
        <h4 className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
          {isAr ? `سجل تنفيذ الإجراءات (${executions.length})` : `Action Execution History (${executions.length})`}
        </h4>
        {executions.length === 0 ? (
          <div
            className="rounded-xl border p-5 text-center text-xs"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
          >
            {isAr ? 'لا توجد عمليات تنفيذ مسجلة بعد.' : 'No action executions logged yet.'}
          </div>
        ) : (
          <div className="rounded-xl border overflow-x-auto" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface)' }}>
            <table className="w-full text-start text-xs">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-muted)' }}>
                  <th className="p-2.5 text-start font-medium">{isAr ? 'الإجراء' : 'Action'}</th>
                  <th className="p-2.5 text-start font-medium">{isAr ? 'الحالة' : 'Status'}</th>
                  <th className="p-2.5 text-start font-medium">{isAr ? 'المدة' : 'Duration'}</th>
                  <th className="p-2.5 text-start font-medium">{isAr ? 'الوقت' : 'Time'}</th>
                  <th className="p-2.5 text-start font-medium">{isAr ? 'التفاصيل' : 'Detail'}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {executions.slice(0, 40).map((ex) => (
                  <tr key={ex.id}>
                    <td className="p-2.5 font-mono text-[11px]" style={{ color: 'var(--ar-text)' }}>
                      {ex.actionId}
                    </td>
                    <td className="p-2.5">
                      <span
                        className="text-[11px] font-medium"
                        style={{
                          color:
                            ex.status === 'succeeded'
                              ? 'var(--ar-success)'
                              : ex.status === 'duplicate'
                              ? 'var(--ar-text-muted)'
                              : 'var(--ar-danger)',
                        }}
                      >
                        {ex.status}
                      </span>
                    </td>
                    <td className="p-2.5 font-mono text-[11px] tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                      {ex.durationMs}ms
                    </td>
                    <td className="p-2.5 text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {formatRelativeTime(ex.createdAt)}
                    </td>
                    <td className="p-2.5 text-[11px] max-w-[300px] truncate" style={{ color: 'var(--ar-text-secondary)' }}>
                      {ex.error || (ex.result ? JSON.stringify(ex.result) : '—')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {testingAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div
            className="w-full max-w-lg rounded-xl border p-4 space-y-3"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'اختبار الإجراء:' : 'Test Action:'} {testingAction.displayName}
                </h4>
                <div className="text-[11px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                  {testingAction.id}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTestingAction(null)}
                className="p-1 rounded cursor-pointer"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'المعاملات (JSON)' : 'Arguments (JSON)'}
              </label>
              <textarea
                rows={5}
                value={argsDraft}
                onChange={(e) => setArgsDraft(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border text-xs font-mono"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              />
            </div>
            {testResult && (
              <pre
                className="text-[11px] font-mono rounded-lg border p-2.5 max-h-[160px] overflow-auto"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              >
                {JSON.stringify(testResult, null, 2)}
              </pre>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTestingAction(null)}
                className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
                style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
              >
                {isAr ? 'إغلاق' : 'Close'}
              </button>
              <button
                type="button"
                disabled={testRunning}
                onClick={() => void handleRunTest()}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
              >
                {testRunning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {isAr ? 'تنفيذ الاختبار' : 'Run Test'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
