import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import type { AIDiscoveredModel } from '../../types.ts';
import {
  assignCostTiers,
  estimateModelCostUsdPer1M,
  getCostTierLabel,
  globalUsdCostToTier,
  type CostTier,
} from '../../lib/aiModelPricing.ts';
import type { Lang } from '../../lib/i18n.ts';

interface ModelCostDotsProps {
  tier?: CostTier;
  modelId?: string;
  inputCostPer1MUsd?: number;
  outputCostPer1MUsd?: number;
  lang: Lang;
  showLabel?: boolean;
}

export function resolveModelTier(model: {
  id: string;
  costTier?: CostTier;
  estimatedCostPer1MUsd?: number;
}): CostTier {
  if (model.costTier && model.costTier >= 1 && model.costTier <= 5) return model.costTier;
  if (typeof model.estimatedCostPer1MUsd === 'number') {
    return globalUsdCostToTier(model.estimatedCostPer1MUsd);
  }
  return globalUsdCostToTier(estimateModelCostUsdPer1M(model.id).blendedPer1M);
}

export function ModelCostDots({
  tier,
  modelId,
  inputCostPer1MUsd,
  outputCostPer1MUsd,
  lang,
  showLabel = false,
}: ModelCostDotsProps) {
  const isAr = lang === 'ar';
  const effectiveTier: CostTier =
    tier && tier >= 1 && tier <= 5
      ? tier
      : modelId
        ? globalUsdCostToTier(estimateModelCostUsdPer1M(modelId).blendedPer1M)
        : 3;

  const est =
    typeof inputCostPer1MUsd === 'number' && typeof outputCostPer1MUsd === 'number'
      ? { inputPer1M: inputCostPer1MUsd, outputPer1M: outputCostPer1MUsd }
      : modelId
        ? estimateModelCostUsdPer1M(modelId)
        : null;

  const priceDetail = est ? ` · ~$${est.inputPer1M}/$${est.outputPer1M} per 1M` : '';
  const titleText = `${getCostTierLabel(effectiveTier, isAr)}${priceDetail}`;

  return (
    <span
      className="inline-flex items-center gap-1.5 shrink-0"
      title={titleText}
      aria-label={titleText}
    >
      <span dir="ltr" className="inline-flex items-center gap-1">
        {[1, 2, 3, 4, 5].map((dot) => {
          const lit = dot <= effectiveTier;
          return (
            <span
              key={dot}
              className="w-2.5 h-2.5 rounded-full transition-colors"
              style={
                lit
                  ? {
                      backgroundColor: '#F4B731',
                      border: '1px solid #E6A821',
                      boxShadow: '0 0 0 2px rgba(244, 183, 49, 0.25)',
                    }
                  : {
                      backgroundColor: 'rgba(148, 163, 184, 0.18)',
                      border: '1px solid rgba(148, 163, 184, 0.35)',
                    }
              }
            />
          );
        })}
      </span>
      {showLabel && (
        <span className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
          {effectiveTier}/5
        </span>
      )}
    </span>
  );
}

interface ModelSelectorListProps {
  models: AIDiscoveredModel[];
  value: string;
  onSelect: (modelId: string) => void;
  lang: Lang;
  placeholder?: string;
  allowManualInput?: boolean;
  emptyText?: string;
}

export function normalizeModelsWithTiers(models: AIDiscoveredModel[]): AIDiscoveredModel[] {
  if (!models.length) return [];
  const hasAnyTier = models.some((m) => typeof m.costTier === 'number');
  return hasAnyTier ? models : assignCostTiers(models);
}

export function countWorkingModels(models: AIDiscoveredModel[]): {
  workingCount: number;
  chatCount: number;
  hasVerifiedProbe: boolean;
} {
  const verified = models.filter(
    (m) => m.availabilityStatus === 'working' || m.availabilityStatus === 'rate_limited' || m.working === true
  );
  const chat = models.filter((m) => m.availabilityStatus !== 'non_chat');
  const hasVerifiedProbe = models.some(
    (m) => m.availabilityStatus === 'working' || m.availabilityStatus === 'unavailable' || m.availabilityStatus === 'rate_limited'
  );
  return {
    workingCount: hasVerifiedProbe ? verified.length : chat.length,
    chatCount: chat.length,
    hasVerifiedProbe,
  };
}

export function ModelDropdownPicker({
  models,
  value,
  onSelect,
  lang,
  placeholder,
  allowManualInput = true,
  emptyText,
}: ModelSelectorListProps) {
  const isAr = lang === 'ar';
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [onlyWorking, setOnlyWorking] = useState(true);
  const rootRef = useRef<HTMLDivElement>(null);

  const enriched = useMemo(() => normalizeModelsWithTiers(models), [models]);
  const stats = useMemo(() => countWorkingModels(enriched), [enriched]);
  const selectedObj = useMemo(() => enriched.find((m) => m.id === value), [enriched, value]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enriched.filter((m) => {
      if (onlyWorking) {
        if (stats.hasVerifiedProbe) {
          if (m.availabilityStatus !== 'working' && m.availabilityStatus !== 'rate_limited' && m.working !== true) {
            return false;
          }
        } else if (m.availabilityStatus === 'non_chat') {
          return false;
        }
      }
      if (!q) return true;
      return m.id.toLowerCase().includes(q) || (m.displayName || '').toLowerCase().includes(q);
    });
  }, [enriched, onlyWorking, stats.hasVerifiedProbe, search]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 cursor-pointer text-start"
        style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
      >
        <span className="min-w-0 flex items-center gap-2 truncate">
          <span className="font-mono truncate">
            {value || placeholder || (isAr ? 'اختر موديل...' : 'Select model...')}
          </span>
          {value && (
            <ModelCostDots
              tier={selectedObj ? resolveModelTier(selectedObj) : undefined}
              modelId={value}
              inputCostPer1MUsd={selectedObj?.inputCostPer1MUsd}
              outputCostPer1MUsd={selectedObj?.outputCostPer1MUsd}
              lang={lang}
            />
          )}
        </span>
        <span className="inline-flex items-center gap-2 shrink-0">
          {enriched.length > 0 && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--ar-success-soft)', color: 'var(--ar-success)' }}>
              {stats.workingCount} {isAr ? 'شغال' : 'working'}
            </span>
          )}
          <ChevronDown className="w-3.5 h-3.5 opacity-70" />
        </span>
      </button>

      {open && (
        <div
          className="absolute z-40 mt-1 w-full min-w-[280px] rounded-xl border shadow-lg overflow-hidden"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
        >
          <div
            className="p-2 border-b space-y-1.5"
            style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}
          >
            <div className="flex items-center justify-between gap-2 text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
              <span>
                {stats.hasVerifiedProbe
                  ? isAr
                    ? `الموديلات الشغالة: ${stats.workingCount} (من ${enriched.length})`
                    : `${stats.workingCount} working model(s) out of ${enriched.length}`
                  : isAr
                    ? `الموديلات المتاحة: ${stats.chatCount}`
                    : `${stats.chatCount} chat model(s)`}
              </span>
              <button
                type="button"
                onClick={() => setOnlyWorking((v) => !v)}
                className="underline cursor-pointer"
                style={{ color: 'var(--ar-primary-ink)' }}
              >
                {onlyWorking ? (isAr ? 'عرض الكل' : 'Show all') : isAr ? 'الشغال فقط' : 'Working only'}
              </button>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute start-2.5 top-1/2 -translate-y-1/2 opacity-50" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={isAr ? 'ابحث باسم الموديل...' : 'Search or type model ID...'}
                className="w-full ps-8 pe-2.5 py-1.5 rounded-lg border text-xs font-mono"
                style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              />
            </div>
            <div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
              <span>{isAr ? 'التكلفة: نقطة = الأرخص' : 'Cost: 1 dot = cheapest'}</span>
              <span>{isAr ? '5 نقاط = الأغلى' : '5 dots = highest'}</span>
            </div>
          </div>

          <div className="max-h-[240px] overflow-y-auto divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            {filtered.length === 0 ? (
              <div className="p-3 text-xs text-center space-y-2" style={{ color: 'var(--ar-text-muted)' }}>
                <div>{emptyText || (isAr ? 'لا توجد موديلات مطابقة.' : 'No matching models.')}</div>
                {allowManualInput && search.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      onSelect(search.trim());
                      setOpen(false);
                    }}
                    className="px-2.5 py-1 rounded-md border text-[11px] font-mono cursor-pointer"
                    style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  >
                    {isAr ? `استخدام "${search.trim()}"` : `Use "${search.trim()}"`}
                  </button>
                )}
              </div>
            ) : (
              filtered.map((m) => {
                const isSelected = m.id === value;
                const isUnavailable = m.availabilityStatus === 'unavailable' || m.availabilityStatus === 'non_chat' || m.working === false;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      onSelect(m.id);
                      setOpen(false);
                    }}
                    className="w-full px-3 py-2 flex items-center justify-between gap-2 text-start cursor-pointer transition-colors hover:opacity-90"
                    style={{
                      backgroundColor: isSelected ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                      opacity: isUnavailable ? 0.55 : 1,
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-mono font-medium flex items-center gap-1.5 truncate" style={{ color: 'var(--ar-text)' }}>
                        {isSelected && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-success)' }} />}
                        <span className="truncate">{m.id}</span>
                        {m.availabilityStatus === 'working' && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded font-sans shrink-0" style={{ backgroundColor: 'var(--ar-success-soft)', color: 'var(--ar-success)' }}>
                            {isAr ? 'شغال' : 'working'}
                          </span>
                        )}
                        {m.availabilityStatus === 'rate_limited' && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded font-sans shrink-0" style={{ backgroundColor: 'var(--ar-warning-soft)', color: 'var(--ar-warning)' }}>
                            {isAr ? 'مضغوط' : 'rate-limit'}
                          </span>
                        )}
                        {isUnavailable && (
                          <span className="text-[9px] px-1.5 py-0.2 rounded font-sans shrink-0" style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}>
                            {m.availabilityStatus === 'non_chat' ? (isAr ? 'غير نصي' : 'non-chat') : isAr ? 'غير متاح' : 'unavailable'}
                          </span>
                        )}
                      </div>
                    </div>
                    <ModelCostDots
                      tier={resolveModelTier(m)}
                      modelId={m.id}
                      inputCostPer1MUsd={m.inputCostPer1MUsd}
                      outputCostPer1MUsd={m.outputCostPer1MUsd}
                      lang={lang}
                    />
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
