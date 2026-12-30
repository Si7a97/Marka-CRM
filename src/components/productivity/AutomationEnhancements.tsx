import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Lightbulb,
  Loader2,
  Sparkles,
  Workflow as WorkflowIcon,
  X,
} from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';
import type { Workflow } from '../../types.ts';
import {
  productivityApi,
  type AutomationSuggestion,
  type AutomationTemplate,
  type WorkflowExplanation,
} from '../../lib/productivityApi.ts';

interface TemplatesPanelProps {
  lang: Lang;
  onInstalled: (workflow: Workflow) => void;
  onToast?: (msg: string, tone?: 'ok' | 'err') => void;
}

export function AutomationTemplatesPanel({ lang, onInstalled, onToast }: TemplatesPanelProps) {
  const isAr = lang === 'ar';
  const [templates, setTemplates] = useState<AutomationTemplate[]>([]);
  const [suggestions, setSuggestions] = useState<AutomationSuggestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [previewTemplate, setPreviewTemplate] = useState<AutomationTemplate | null>(null);
  const [category, setCategory] = useState<string>('all');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [tplRes, sugRes] = await Promise.all([
          productivityApi.listAutomationTemplates(),
          productivityApi.getAutomationSuggestions(),
        ]);
        if (!active) return;
        setTemplates(tplRes.templates || []);
        setSuggestions(sugRes.suggestions || []);
      } catch {
        // leave empty on transient error
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const categories = Array.from(new Set(templates.map((t) => t.category)));
  const visible = category === 'all' ? templates : templates.filter((t) => t.category === category);

  const handleInstall = async (template: AutomationTemplate) => {
    setInstallingId(template.id);
    try {
      const res = await productivityApi.installAutomationTemplate(template.id);
      onInstalled(res.workflow);
      setPreviewTemplate(null);
      onToast?.(
        isAr
          ? `تم تثبيت القالب "${res.workflow.name}" بحالة متوقف مؤقتًا (Paused). يمكنك مراجعته وتفعيله عندما تكون جاهزًا.`
          : `Installed "${res.workflow.name}" as Paused. Review and activate it when ready.`
      );
    } catch (err) {
      onToast?.(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر تثبيت القالب.'
            : 'Failed to install template.',
        'err'
      );
    } finally {
      setInstallingId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs py-6" style={{ color: 'var(--ar-text-muted)' }}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isAr ? 'جارٍ تحميل القوالب والاقتراحات...' : 'Loading templates and suggestions...'}</span>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {suggestions.length > 0 && (
        <div
          className="rounded-2xl border-[1.5px] p-4 space-y-3"
          style={{ borderColor: 'var(--ar-primary)', backgroundColor: 'var(--ar-primary-soft)' }}
        >
          <div className="flex items-center gap-2 text-xs font-bold" style={{ color: 'var(--ar-primary-ink)' }}>
            <Lightbulb className="w-4 h-4" />
            <span>{isAr ? 'اقتراحات ذكية بناءً على نشاط مساحة العمل' : 'Smart suggestions from live activity'}</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {suggestions.map((s) => {
              const tpl = templates.find((t) => t.id === s.templateId);
              return (
                <div
                  key={s.id}
                  className="rounded-xl border p-3 flex flex-col gap-2"
                  style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface)' }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? s.titleAr : s.titleEn}
                    </div>
                    <span
                      className="text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0"
                      style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                    >
                      {s.metricCount}
                    </span>
                  </div>
                  <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? s.reasonAr : s.reasonEn}
                  </p>
                  {tpl && (
                    <button
                      type="button"
                      disabled={installingId === tpl.id}
                      onClick={() => void handleInstall(tpl)}
                      className="self-start ar-btn-primary px-3 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-1.5"
                    >
                      {installingId === tpl.id && <Loader2 className="w-3 h-3 animate-spin" />}
                      {isAr ? 'تثبيت كمسودة متوقفة' : 'Install as Paused Draft'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-display font-bold" style={{ color: 'var(--ar-text)' }}>
            <Sparkles className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
            <span>{isAr ? 'قوالب الأتمتة الجاهزة' : 'Ready-to-Use Automation Templates'}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCategory('all')}
              className="px-2.5 py-1 rounded-full text-[11px] font-semibold border"
              style={{
                backgroundColor: category === 'all' ? 'var(--ar-primary)' : 'transparent',
                borderColor: category === 'all' ? 'var(--ar-primary)' : 'var(--ar-border)',
                color: category === 'all' ? '#fff' : 'var(--ar-text-muted)',
              }}
            >
              {isAr ? 'الكل' : 'All'}
            </button>
            {categories.map((cat) => {
              const sample = templates.find((t) => t.category === cat);
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className="px-2.5 py-1 rounded-full text-[11px] font-semibold border"
                  style={{
                    backgroundColor: category === cat ? 'var(--ar-primary)' : 'transparent',
                    borderColor: category === cat ? 'var(--ar-primary)' : 'var(--ar-border)',
                    color: category === cat ? '#fff' : 'var(--ar-text-muted)',
                  }}
                >
                  {sample ? (isAr ? sample.categoryAr : sample.categoryEn) : cat}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {visible.map((tpl) => (
            <div
              key={tpl.id}
              className="rounded-xl border p-4 flex flex-col gap-2.5"
              style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface)' }}
            >
              <div className="flex items-start justify-between gap-2">
                <span
                  className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}
                >
                  {isAr ? tpl.categoryAr : tpl.categoryEn}
                </span>
                <WorkflowIcon className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-primary)' }} />
              </div>
              <div className="font-display font-bold text-sm" style={{ color: 'var(--ar-text)' }}>
                {isAr ? tpl.nameAr : tpl.nameEn}
              </div>
              <p className="text-xs flex-1" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? tpl.descriptionAr : tpl.descriptionEn}
              </p>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPreviewTemplate(tpl)}
                  className="ar-btn-secondary flex-1 px-3 py-1.5 rounded-lg text-xs font-semibold"
                >
                  {isAr ? 'معاينة' : 'Preview'}
                </button>
                <button
                  type="button"
                  disabled={installingId === tpl.id}
                  onClick={() => void handleInstall(tpl)}
                  className="ar-btn-primary flex-1 px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1"
                >
                  {installingId === tpl.id && <Loader2 className="w-3 h-3 animate-spin" />}
                  {isAr ? 'تثبيت' : 'Install'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Preview Modal */}
      {previewTemplate && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/50"
          onClick={() => setPreviewTemplate(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-lg rounded-2xl border-[1.5px] p-5 space-y-4"
            style={{
              backgroundColor: 'var(--ar-surface)',
              borderColor: 'var(--ar-text)',
              boxShadow: '5px 5px 0 var(--marka-red)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display font-bold text-base" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? previewTemplate.nameAr : previewTemplate.nameEn}
                </h3>
                <p className="text-xs mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? previewTemplate.descriptionAr : previewTemplate.descriptionEn}
                </p>
              </div>
              <button type="button" onClick={() => setPreviewTemplate(null)} style={{ color: 'var(--ar-text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs">
              <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}>
                <div className="font-semibold mb-1" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'النتيجة المتوقعة' : 'Expected Outcome'}
                </div>
                <div style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? previewTemplate.outcomeAr : previewTemplate.outcomeEn}
                </div>
              </div>
              <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}>
                <div className="font-semibold mb-1" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'المتطلبات' : 'Dependencies'}
                </div>
                <div style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? previewTemplate.dependenciesAr : previewTemplate.dependenciesEn}
                </div>
              </div>
            </div>
            <div className="text-[11px] flex items-center gap-1.5" style={{ color: 'var(--ar-primary-ink)' }}>
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                {isAr
                  ? 'سيتم تثبيت هذا القالب متوقفًا مؤقتًا (Paused) حتى تراجعه وتفعّله بنفسك.'
                  : 'This template installs as Paused so you can review and activate it safely.'}
              </span>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPreviewTemplate(null)}
                className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-semibold"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={installingId === previewTemplate.id}
                onClick={() => void handleInstall(previewTemplate)}
                className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5"
              >
                {installingId === previewTemplate.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {isAr ? 'تثبيت كمسودة متوقفة' : 'Install as Paused'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface ExplainModalProps {
  workflowId: string | null;
  lang: Lang;
  onClose: () => void;
}

export function WorkflowExplainModal({ workflowId, lang, onClose }: ExplainModalProps) {
  const isAr = lang === 'ar';
  const [loading, setLoading] = useState(false);
  const [explanation, setExplanation] = useState<WorkflowExplanation | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!workflowId) return;
    let active = true;
    setLoading(true);
    setError(null);
    setExplanation(null);
    productivityApi
      .explainWorkflow(workflowId)
      .then((res) => {
        if (active) setExplanation(res.explanation);
      })
      .catch((err) => {
        if (active)
          setError(
            err instanceof Error
              ? err.message
              : isAr
                ? 'تعذر شرح سير العمل.'
                : 'Unable to explain workflow.'
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [workflowId, isAr]);

  if (!workflowId) return null;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/50"
      onClick={onClose}
      dir={isAr ? 'rtl' : 'ltr'}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-xl max-h-[85vh] overflow-y-auto rounded-2xl border-[1.5px] p-5 space-y-4"
        style={{
          backgroundColor: 'var(--ar-surface)',
          borderColor: 'var(--ar-text)',
          boxShadow: '5px 5px 0 var(--marka-red)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-display font-bold text-sm" style={{ color: 'var(--ar-text)' }}>
            <Sparkles className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
            <span>{isAr ? 'شرح سير العمل' : 'Explain Workflow'}</span>
          </div>
          <button type="button" onClick={onClose} style={{ color: 'var(--ar-text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading && (
          <div className="py-8 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{isAr ? 'جارٍ تحليل خطوات الأتمتة...' : 'Analyzing workflow steps...'}</span>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-xl text-xs" style={{ backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}>
            {error}
          </div>
        )}

        {explanation && (
          <div className="space-y-3 text-xs">
            <div className="font-display font-bold text-base" style={{ color: 'var(--ar-text)' }}>
              {explanation.name}
            </div>
            <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}>
              <div className="font-semibold mb-1" style={{ color: 'var(--ar-primary-ink)' }}>
                {isAr ? 'المُحفّز (Trigger)' : 'Trigger'}
              </div>
              <div style={{ color: 'var(--ar-text)' }}>
                {isAr ? explanation.triggerAr : explanation.triggerEn}
              </div>
            </div>
            <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--ar-border)' }}>
              <div className="font-semibold mb-1" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'الشروط (Conditions)' : 'Conditions'}
              </div>
              <ul className="list-disc ps-4 space-y-1" style={{ color: 'var(--ar-text-muted)' }}>
                {(isAr ? explanation.conditionsAr : explanation.conditionsEn).map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </div>
            <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--ar-border)' }}>
              <div className="font-semibold mb-1" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'الإجراءات (Actions)' : 'Actions'}
              </div>
              <ol className="list-decimal ps-4 space-y-1" style={{ color: 'var(--ar-text-muted)' }}>
                {(isAr ? explanation.actionsAr : explanation.actionsEn).map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ol>
            </div>
            <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-primary-soft)' }}>
              <div className="font-semibold mb-1" style={{ color: 'var(--ar-primary-ink)' }}>
                {isAr ? 'النتيجة' : 'Outcome'}
              </div>
              <div style={{ color: 'var(--ar-text)' }}>
                {isAr ? explanation.outcomeAr : explanation.outcomeEn}
              </div>
            </div>
            {(isAr ? explanation.dependenciesAr : explanation.dependenciesEn).length > 0 && (
              <div className="p-3 rounded-xl border" style={{ borderColor: 'var(--ar-border)' }}>
                <div className="font-semibold mb-1" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'التبعيات' : 'Dependencies'}
                </div>
                <ul className="list-disc ps-4 space-y-1" style={{ color: 'var(--ar-text-muted)' }}>
                  {(isAr ? explanation.dependenciesAr : explanation.dependenciesEn).map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
