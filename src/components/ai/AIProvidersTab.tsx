import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { AIAdapterType, AIDiscoveredModel, AIProviderRecordPublic } from '../../types.ts';
import { api } from '../../lib/api.ts';
import { getRecommendedModelDefaults, inferProviderFromApiKey, sanitizeApiKey } from '../../lib/aiModelPricing.ts';
import type { Lang } from '../../lib/i18n.ts';
import {
  ModelCostDots,
  ModelDropdownPicker,
  countWorkingModels,
  normalizeModelsWithTiers,
  resolveModelTier,
} from './ModelCostDots.tsx';

interface AIProvidersTabProps {
  tenantId: string;
  providers: AIProviderRecordPublic[];
  loading: boolean;
  lang: Lang;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const ADAPTER_LABELS: Record<AIAdapterType, { en: string; ar: string; hint: string; defaultName: string }> = {
  google_gemini: {
    en: 'Google Gemini',
    ar: 'جوجل جيميني (Gemini)',
    hint: 'https://generativelanguage.googleapis.com',
    defaultName: 'Google Gemini',
  },
  openai_compatible: {
    en: 'OpenAI / Compatible (OpenAI, OpenRouter, Groq...)',
    ar: 'OpenAI أو متوافق (OpenAI / OpenRouter / Groq...)',
    hint: 'https://api.openai.com',
    defaultName: 'OpenAI',
  },
  anthropic: {
    en: 'Anthropic Claude',
    ar: 'أنثروبيك كلود (Claude)',
    hint: 'https://api.anthropic.com',
    defaultName: 'Anthropic Claude',
  },
};

function capBadge(val: boolean | 'unknown', label: string) {
  const tone =
    val === true
      ? { color: 'var(--ar-success)', bg: 'var(--ar-surface-muted)', text: `${label}: Yes` }
      : val === false
      ? { color: 'var(--ar-text-muted)', bg: 'var(--ar-surface-muted)', text: `${label}: No` }
      : { color: 'var(--ar-text-muted)', bg: 'var(--ar-surface-muted)', text: `${label}: unknown` };
  return (
    <span
      className="px-2 py-0.5 rounded text-[10px] font-mono border"
      style={{ color: tone.color, backgroundColor: tone.bg, borderColor: 'var(--ar-border-subtle)' }}
    >
      {tone.text}
    </span>
  );
}

export function AIProvidersTab({
  tenantId,
  providers,
  loading,
  lang,
  onRefresh,
  onToast,
}: AIProvidersTabProps) {
  const isAr = lang === 'ar';

  const [showAdd, setShowAdd] = useState(false);
  const [showAdvancedDraft, setShowAdvancedDraft] = useState(false);
  const [name, setName] = useState('');
  const [nameManuallyEdited, setNameManuallyEdited] = useState(false);
  const [adapterType, setAdapterType] = useState<AIAdapterType>('google_gemini');
  const [providerLabel, setProviderLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [baseUrlManuallyEdited, setBaseUrlManuallyEdited] = useState(false);
  const [organizationId, setOrganizationId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [defaultModel, setDefaultModel] = useState('');
  const [temperature, setTemperature] = useState(0.3);
  const [maxOutputTokens, setMaxOutputTokens] = useState(1024);
  const [timeoutMs, setTimeoutMs] = useState(25000);
  const [isDefault, setIsDefault] = useState(true);
  const [saving, setSaving] = useState(false);

  // Pre-save key probe state
  const [probingDraft, setProbingDraft] = useState(false);
  const [draftProbeError, setDraftProbeError] = useState('');
  const [draftProbeResult, setDraftProbeResult] = useState<{
    latencyMs: number;
    totalDiscovered: number;
    chatModelsCount: number;
    workingModelsCount: number;
    models: AIDiscoveredModel[];
  } | null>(null);
  const [draftShowAllModels, setDraftShowAllModels] = useState(false);
  const [draftModelSearch, setDraftModelSearch] = useState('');

  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [rotateKeyId, setRotateKeyId] = useState<string | null>(null);
  const [newApiKey, setNewApiKey] = useState('');
  const [editBaseUrl, setEditBaseUrl] = useState('');
  const [manualModelDrafts, setManualModelDrafts] = useState<Record<string, string>>({});
  const [modelSearches, setModelSearches] = useState<Record<string, string>>({});
  const [showAllByProvider, setShowAllByProvider] = useState<Record<string, boolean>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const draftWorkingModels = useMemo(() => {
    if (!draftProbeResult) return [];
    const list = normalizeModelsWithTiers(draftProbeResult.models);
    const q = draftModelSearch.trim().toLowerCase();
    return list.filter((m) => {
      if (!draftShowAllModels) {
        if (m.availabilityStatus !== 'working' && m.availabilityStatus !== 'rate_limited' && m.working !== true) {
          return false;
        }
      }
      if (!q) return true;
      return m.id.toLowerCase().includes(q) || (m.displayName || '').toLowerCase().includes(q);
    });
  }, [draftProbeResult, draftShowAllModels, draftModelSearch]);

  function applyDraftModelSelection(modelId: string) {
    setDefaultModel(modelId);
    const rec = getRecommendedModelDefaults(modelId);
    setTemperature(rec.temperature);
    setMaxOutputTokens(rec.maxOutputTokens);
    setTimeoutMs(rec.timeoutMs);
    if (!nameManuallyEdited && !name.trim()) {
      setName(ADAPTER_LABELS[adapterType].defaultName);
    }
  }

  function handleDraftApiKeyChange(nextKey: string) {
    setApiKey(nextKey);
    setDraftProbeError('');
    const cleanKey = sanitizeApiKey(nextKey);
    const inferred = inferProviderFromApiKey(cleanKey);
    if (inferred) {
      // Preserve custom proxy baseUrl & protocol if user already entered a custom Base URL
      if (!baseUrlManuallyEdited) {
        setAdapterType(inferred.adapterType);
        setProviderLabel(inferred.providerLabel);
        setBaseUrl(inferred.baseUrl || '');
      }
      if (!nameManuallyEdited) setName(inferred.name);
    }
  }

  async function handleProbeDraftKey() {
    const cleanKey = sanitizeApiKey(apiKey);
    if (!cleanKey) {
      onToast(isAr ? 'أدخل مفتاح API أولاً لاختباره.' : 'Enter an API key first to test it.', 'err');
      return;
    }
    if (cleanKey !== apiKey) {
      setApiKey(cleanKey);
    }
    setProbingDraft(true);
    setDraftProbeError('');
    setDraftProbeResult(null);
    try {
      const res = await api.probeAIv2ProviderKey(tenantId, {
        adapterType,
        apiKey: cleanKey,
        baseUrl: baseUrl.trim() || undefined,
        organizationId: organizationId.trim() || undefined,
        projectId: projectId.trim() || undefined,
        timeoutMs: 10000,
        verifyModels: true,
      });
      const resolvedAdapter = res.detectedAdapterType || adapterType;
      if (resolvedAdapter !== adapterType) {
        setAdapterType(resolvedAdapter);
      }
      setDraftProbeResult({
        latencyMs: res.latencyMs,
        totalDiscovered: res.totalDiscovered,
        chatModelsCount: res.chatModelsCount,
        workingModelsCount: res.workingModelsCount,
        models: res.models,
      });
      const firstWorking = res.models.find((m) => m.working === true || m.availabilityStatus === 'working');
      if (firstWorking && !defaultModel.trim()) {
        applyDraftModelSelection(firstWorking.id);
      } else if (!nameManuallyEdited && !name.trim()) {
        setName(ADAPTER_LABELS[resolvedAdapter].defaultName);
      }
      onToast(
        isAr
          ? `المفتاح شغال — متاح ${res.workingModelsCount} موديل شغال (من إجمالي ${res.totalDiscovered}).`
          : `Key verified: ${res.workingModelsCount} working model(s) available (${res.totalDiscovered} total).`,
        'ok'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to test API key.';
      setDraftProbeError(msg);
      onToast(msg, 'err');
    } finally {
      setProbingDraft(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const cleanKey = sanitizeApiKey(apiKey);
    if (!cleanKey) {
      onToast(isAr ? 'مفتاح API مطلوب.' : 'API key is required.', 'err');
      return;
    }
    setSaving(true);
    try {
      let probeToSave = draftProbeResult;
      let chosenModel = defaultModel.trim();
      let effectiveAdapter = adapterType;

      // If user didn't test beforehand, run a single fast probe now (only 1 round-trip, never 2!)
      if (!probeToSave) {
        try {
          const probe = await api.probeAIv2ProviderKey(tenantId, {
            adapterType: effectiveAdapter,
            apiKey: cleanKey,
            baseUrl: baseUrl.trim() || undefined,
            organizationId: organizationId.trim() || undefined,
            projectId: projectId.trim() || undefined,
            timeoutMs: 10000,
            verifyModels: true,
          });
          if (probe.detectedAdapterType) {
            effectiveAdapter = probe.detectedAdapterType;
          }
          probeToSave = {
            latencyMs: probe.latencyMs,
            totalDiscovered: probe.totalDiscovered,
            chatModelsCount: probe.chatModelsCount,
            workingModelsCount: probe.workingModelsCount,
            models: probe.models,
          };
          if (!chosenModel) {
            chosenModel =
              probe.models.find((m) => m.working === true || m.availabilityStatus === 'working')?.id ||
              probe.models[0]?.id ||
              '';
          }
        } catch {
          // Allow saving even if live probe failed transiently
        }
      }

      const recDefaults = getRecommendedModelDefaults(chosenModel);
      const effectiveName = name.trim() || ADAPTER_LABELS[effectiveAdapter].defaultName;

      const res = await api.createAIv2Provider(tenantId, {
        name: effectiveName,
        adapterType: effectiveAdapter,
        providerLabel: providerLabel.trim() || ADAPTER_LABELS[effectiveAdapter].defaultName,
        apiKey: cleanKey,
        baseUrl: baseUrl.trim() || undefined,
        organizationId: organizationId.trim() || undefined,
        projectId: projectId.trim() || undefined,
        defaultModel: chosenModel || undefined,
        discoveredModels: probeToSave?.models,
        workingModelsCount: probeToSave?.workingModelsCount,
        status: probeToSave ? 'connected' : 'disconnected',
        temperature: showAdvancedDraft ? Number(temperature) : recDefaults.temperature,
        maxOutputTokens: showAdvancedDraft ? Number(maxOutputTokens) : recDefaults.maxOutputTokens,
        timeoutMs: showAdvancedDraft ? Number(timeoutMs) : recDefaults.timeoutMs,
        isDefault: isDefault || providers.length === 0,
      });

      setApiKey('');
      setName('');
      setNameManuallyEdited(false);
      setProviderLabel('');
      setBaseUrl('');
      setBaseUrlManuallyEdited(false);
      setOrganizationId('');
      setProjectId('');
      setDefaultModel('');
      setDraftProbeResult(null);
      setDraftProbeError('');
      setDraftModelSearch('');
      setShowAdvancedDraft(false);
      setShowAdd(false);
      await onRefresh();
      setExpandedId(res.provider.id);
      onToast(
        probeToSave
          ? isAr
            ? `تم حفظ "${res.provider.name}" وتفعيل ${probeToSave.workingModelsCount} موديل شغال تلقائياً.`
            : `Saved "${res.provider.name}" with ${probeToSave.workingModelsCount} working model(s).`
          : isAr
            ? `تم حفظ المزود "${res.provider.name}" وتشفير المفتاح.`
            : `Saved "${res.provider.name}" with encrypted API key.`,
        'ok'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to add provider.', 'err');
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(id: string) {
    setBusyId(id);
    try {
      const res = await api.testAIv2Provider(tenantId, id, true);
      await onRefresh();
      setExpandedId(id);
      if (res.ok && res.result) {
        onToast(
          isAr
            ? `المفتاح شغال — متاح ${res.result.workingModelsCount} موديل شغال (من إجمالي ${res.result.totalDiscovered}) في ${res.result.latencyMs}ms.`
            : `Key verified — ${res.result.workingModelsCount} working model(s) out of ${res.result.totalDiscovered} (${res.result.latencyMs}ms).`,
          'ok'
        );
      } else if (res.ok) {
        onToast(isAr ? 'تم التحقق من الاتصال بنجاح.' : 'Provider connection verified.', 'ok');
      } else {
        onToast(res.error || 'Connection test failed.', 'err');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Connection test failed.', 'err');
      await onRefresh();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDiscover(id: string) {
    setBusyId(id);
    try {
      const res = await api.discoverAIv2Models(tenantId, id, true);
      await onRefresh();
      setExpandedId(id);
      const wCount = res.workingModelsCount ?? res.models.filter((m) => m.working !== false).length;
      if (res.supportsDiscovery) {
        onToast(
          isAr
            ? `تم فحص واكتشاف ${wCount} موديل شغال (من إجمالي ${res.models.length}).`
            : `Verified ${wCount} working model(s) out of ${res.models.length} discovered.`,
          'ok'
        );
      } else {
        onToast(
          isAr
            ? 'هذا المزود لا يدعم اكتشاف الموديلات تلقائياً؛ أدخل معرّف الموديل يدوياً.'
            : 'Provider does not expose model discovery; enter a model ID manually.',
          'ok'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Model discovery failed.', 'err');
      await onRefresh();
    } finally {
      setBusyId(null);
    }
  }

  async function handleSetDefault(id: string) {
    setBusyId(id);
    try {
      await api.setDefaultAIv2Provider(tenantId, id);
      await onRefresh();
      onToast(isAr ? 'تم تعيين المزود الافتراضي.' : 'Default provider updated.', 'ok');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update default provider.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleEnabled(p: AIProviderRecordPublic) {
    setBusyId(p.id);
    try {
      await api.updateAIv2Provider(tenantId, p.id, { enabled: !p.enabled });
      await onRefresh();
      onToast(
        !p.enabled
          ? isAr ? 'تم تفعيل المزود.' : 'Provider enabled.'
          : isAr ? 'تم تعطيل المزود.' : 'Provider disabled.',
        'ok'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRotateKey(p: AIProviderRecordPublic) {
    const cleanKey = sanitizeApiKey(newApiKey);
    const trimmedBase = editBaseUrl.trim();
    if (!cleanKey && trimmedBase === (p.baseUrl || '')) return;
    setBusyId(p.id);
    try {
      const patch: Parameters<typeof api.updateAIv2Provider>[2] = {};
      if (cleanKey) patch.apiKey = cleanKey;
      if (trimmedBase !== (p.baseUrl || '')) patch.baseUrl = trimmedBase;
      await api.updateAIv2Provider(tenantId, p.id, patch);
      setNewApiKey('');
      setEditBaseUrl('');
      setRotateKeyId(null);
      const testRes = await api.testAIv2Provider(tenantId, p.id, true).catch(() => null);
      await onRefresh();
      setExpandedId(p.id);
      if (testRes?.ok && testRes.result) {
        onToast(
          isAr
            ? `تم التحديث والفحص بنجاح: متاح ${testRes.result.workingModelsCount} موديل شغال.`
            : `Updated & verified: ${testRes.result.workingModelsCount} working model(s).`,
          'ok'
        );
      } else {
        onToast(isAr ? 'تم تحديث بيانات المزود.' : 'Provider credentials updated.', 'ok');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update API key.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSelectDefaultModel(p: AIProviderRecordPublic, modelId: string) {
    setBusyId(p.id);
    try {
      const rec = getRecommendedModelDefaults(modelId);
      await api.updateAIv2Provider(tenantId, p.id, {
        defaultModel: modelId,
        temperature: rec.temperature,
        maxOutputTokens: rec.maxOutputTokens,
        timeoutMs: rec.timeoutMs,
      });
      await onRefresh();
      onToast(
        isAr
          ? `تم اختيار ${modelId} وضبط إعداداته تلقائياً.`
          : `Selected ${modelId} and auto-configured defaults.`,
        'ok'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to select model.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveManualModel(p: AIProviderRecordPublic) {
    const manual = (manualModelDrafts[p.id] || '').trim();
    if (!manual) return;
    setBusyId(p.id);
    try {
      const rec = getRecommendedModelDefaults(manual);
      await api.updateAIv2Provider(tenantId, p.id, {
        defaultModel: manual,
        temperature: rec.temperature,
        maxOutputTokens: rec.maxOutputTokens,
        timeoutMs: rec.timeoutMs,
      });
      setManualModelDrafts((prev) => ({ ...prev, [p.id]: '' }));
      await onRefresh();
      onToast(
        isAr ? `تم حفظ الموديل: ${manual}` : `Saved default model: ${manual}`,
        'ok'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save model.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  async function handleUpdateFallback(p: AIProviderRecordPublic, fallbackProviderId: string, fallbackModel: string) {
    setBusyId(p.id);
    try {
      await api.updateAIv2Provider(tenantId, p.id, {
        fallbackProviderId: fallbackProviderId || '',
        fallbackModel: fallbackModel || '',
      });
      await onRefresh();
      onToast(isAr ? 'تم تحديث إعداد الاحتياطي الصريح.' : 'Explicit fallback saved.', 'ok');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update fallback.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: string) {
    setBusyId(id);
    try {
      await api.deleteAIv2Provider(tenantId, id);
      setConfirmDeleteId(null);
      await onRefresh();
      onToast(isAr ? 'تم حذف المزود.' : 'Provider deleted.', 'ok');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete provider.', 'err');
    } finally {
      setBusyId(null);
    }
  }

  const statusColor = (status: AIProviderRecordPublic['status']) => {
    if (status === 'connected') return 'var(--ar-success)';
    if (status === 'error') return 'var(--ar-danger)';
    return 'var(--ar-text-muted)';
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'إعدادات API واختبار الموديلات المتاحة' : 'AI API Settings & Working Model Discovery'}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'أدخل مفتاح API فقط وسيتم التعرف على المزود وفحص الموديلات الشغالة وضبط الإعدادات تلقائياً.'
              : 'Paste your API key to auto-detect the provider, list working models with 5 green cost dots, and auto-fill settings.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)', backgroundColor: 'var(--ar-surface)' }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {isAr ? 'تحديث' : 'Refresh'}
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
          >
            {showAdd ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            {isAr ? 'إضافة مفتاح API' : 'Add API Key'}
          </button>
        </div>
      </div>

      {showAdd && (
        <form
          onSubmit={handleCreate}
          className="rounded-xl border p-4 space-y-3"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
        >
          <div className="grid grid-cols-1 md:grid-cols-[1.5fr_1fr] gap-3">
            <div>
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'مفتاح API *' : 'API Key *'}
              </label>
              <div className="flex gap-1.5">
                <input
                  type="password"
                  autoComplete="new-password"
                  value={apiKey}
                  onChange={(e) => handleDraftApiKeyChange(e.target.value)}
                  required
                  placeholder="AIza... / AQ... / sk-... / sk-ant-..."
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg border text-xs font-mono"
                  style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                />
                <button
                  type="button"
                  disabled={probingDraft || !sanitizeApiKey(apiKey)}
                  onClick={() => void handleProbeDraftKey()}
                  className="px-3 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                >
                  {probingDraft ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  {isAr ? 'اختبار المفتاح' : 'Test Key'}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'المزود (يُكتشف تلقائياً من المفتاح)' : 'Provider (auto-detected from key)'}
              </label>
              <select
                value={adapterType}
                onChange={(e) => {
                  const next = e.target.value as AIAdapterType;
                  setAdapterType(next);
                  if (!nameManuallyEdited) setName(ADAPTER_LABELS[next].defaultName);
                  setDraftProbeResult(null);
                  setDraftProbeError('');
                }}
                className="w-full px-3 py-2 rounded-lg border text-xs"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              >
                {(Object.keys(ADAPTER_LABELS) as AIAdapterType[]).map((k) => (
                  <option key={k} value={k}>
                    {isAr ? ADAPTER_LABELS[k].ar : ADAPTER_LABELS[k].en}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? 'رابط البوابة / Base URL (اختياري — اتركه فارغاً للمفاتيح الرسمية، أو أدخل رابط الوسيط مثل MWAPI / OpenRouter)'
                : 'Base URL (optional — leave blank for official keys, or enter proxy/relay URL like MWAPI / OpenRouter)'}
            </label>
            <input
              value={baseUrl}
              onChange={(e) => {
                setBaseUrl(e.target.value);
                setBaseUrlManuallyEdited(Boolean(e.target.value.trim()));
                setDraftProbeResult(null);
                setDraftProbeError('');
              }}
              placeholder={
                isAr
                  ? `الافتراضي الرسمي (${ADAPTER_LABELS[adapterType].hint}) — أو مثلاً https://api.mwapi.dev/v1`
                  : `Default official (${ADAPTER_LABELS[adapterType].hint}) — or e.g. https://api.mwapi.dev/v1`
              }
              className="w-full px-3 py-1.5 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
          </div>

          {draftProbeError && (
            <div
              className="rounded-lg border px-3 py-2 text-xs space-y-1"
              style={{ borderColor: 'var(--ar-danger)', backgroundColor: 'var(--ar-bg)', color: 'var(--ar-danger)' }}
            >
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{draftProbeError}</span>
              </div>
              {!baseUrl.trim() && /401|403|auth|key/i.test(draftProbeError) && (
                <p className="text-[11px] ps-6" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr
                    ? 'إذا كان هذا المفتاح من مزود وسيط أو بروكسي (مثل MWAPI أو OneAPI أو بوابة مخصصة)، أدخل رابط Base URL الخاص به في الحقل أعلاه ثم اضغط "اختبار المفتاح".'
                    : 'If this key is from a third-party relay/proxy (like MWAPI, OneAPI, or a custom gateway), paste its Base URL above and click "Test Key".'}
                </p>
              )}
            </div>
          )}

          {draftProbeResult && (
            <div
              className="rounded-xl border p-3 space-y-2.5"
              style={{ borderColor: 'var(--ar-success)', backgroundColor: 'var(--ar-bg)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-success)' }} />
                  <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>
                    {isAr
                      ? `المفتاح شغال — متاح ${draftProbeResult.workingModelsCount} موديل شغال (من ${draftProbeResult.totalDiscovered})`
                      : `Key works — ${draftProbeResult.workingModelsCount} working model(s) available (${draftProbeResult.totalDiscovered} total)`}
                  </span>
                  <span className="text-[11px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                    {draftProbeResult.latencyMs}ms
                  </span>
                </div>
                <div className="flex items-center gap-3 text-[11px]">
                  <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--ar-text-muted)' }}>
                    <span>{isAr ? 'الأرخص:' : 'Lowest:'}</span>
                    <ModelCostDots tier={1} lang={lang} />
                    <span className="mx-0.5">|</span>
                    <span>{isAr ? 'الأغلى:' : 'Highest:'}</span>
                    <ModelCostDots tier={5} lang={lang} />
                  </span>
                  <button
                    type="button"
                    onClick={() => setDraftShowAllModels((v) => !v)}
                    className="underline cursor-pointer"
                    style={{ color: 'var(--ar-primary-ink)' }}
                  >
                    {draftShowAllModels ? (isAr ? 'الشغال فقط' : 'Working only') : isAr ? 'عرض الكل' : 'Show all'}
                  </button>
                </div>
              </div>

              {draftProbeResult.models.length > 6 && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute start-2.5 top-1/2 -translate-y-1/2 opacity-50" />
                  <input
                    value={draftModelSearch}
                    onChange={(e) => setDraftModelSearch(e.target.value)}
                    placeholder={isAr ? 'ابحث باسم الموديل للاختيار...' : 'Search model list...'}
                    className="w-full ps-8 pe-3 py-1.5 rounded-lg border text-xs font-mono"
                    style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                </div>
              )}

              <div className="max-h-[220px] overflow-y-auto divide-y rounded-lg border" style={{ borderColor: 'var(--ar-border)' }}>
                {draftWorkingModels.length === 0 ? (
                  <div className="p-3 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'لم يتم العثور على موديلات شغالة مطابقة.' : 'No matching working models found.'}
                  </div>
                ) : (
                  draftWorkingModels.map((m) => {
                    const selected = defaultModel === m.id;
                    const tier = resolveModelTier(m);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => applyDraftModelSelection(m.id)}
                        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-start cursor-pointer"
                        style={{
                          backgroundColor: selected ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                          opacity: m.working === false ? 0.55 : 1,
                        }}
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          {selected && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-success)' }} />}
                          <span className="text-xs font-mono font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                            {m.id}
                          </span>
                          {m.availabilityStatus === 'working' && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded shrink-0" style={{ backgroundColor: 'var(--ar-success-soft)', color: 'var(--ar-success)' }}>
                              {isAr ? 'شغال' : 'working'}
                            </span>
                          )}
                        </div>
                        <ModelCostDots
                          tier={tier}
                          modelId={m.id}
                          inputCostPer1MUsd={m.inputCostPer1MUsd}
                          outputCostPer1MUsd={m.outputCostPer1MUsd}
                          lang={lang}
                          showLabel
                        />
                      </button>
                    );
                  })
                )}
              </div>

              {defaultModel && (
                <div className="text-[11px] flex flex-wrap items-center justify-between gap-2 pt-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
                  <span>
                    {isAr
                      ? `الموديل المختار: ${defaultModel} — تم ضبط الإعدادات تلقائياً (Temp ${temperature} · ${maxOutputTokens} tokens · ${(timeoutMs / 1000).toFixed(0)}s)`
                      : `Selected ${defaultModel} — auto-filled settings (Temp ${temperature} · ${maxOutputTokens} tokens · ${(timeoutMs / 1000).toFixed(0)}s)`}
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text-secondary)' }}>
                <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
                {isAr ? 'تعيين كمزود افتراضي' : 'Set as default provider'}
              </label>

              <button
                type="button"
                onClick={() => setShowAdvancedDraft((v) => !v)}
                className="text-[11px] inline-flex items-center gap-1 cursor-pointer underline"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                {showAdvancedDraft ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                {isAr ? 'إعدادات متقدمة (تُملأ تلقائياً عند اختيار الموديل)' : 'Advanced overrides (auto-filled when model is picked)'}
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
                style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {isAr ? 'حفظ المزود' : 'Save Provider'}
              </button>
            </div>
          </div>

          {showAdvancedDraft && (
            <div className="pt-3 border-t space-y-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'اسم المزود (تلقائي)' : 'Provider Name (auto)'}
                  </label>
                  <input
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setNameManuallyEdited(Boolean(e.target.value.trim()));
                    }}
                    placeholder={ADAPTER_LABELS[adapterType].defaultName}
                    className="w-full px-3 py-1.5 rounded-lg border text-xs"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'معرّف الموديل اليدوي (اختياري)' : 'Manual Model ID (optional)'}
                  </label>
                  <input
                    value={defaultModel}
                    onChange={(e) => setDefaultModel(e.target.value)}
                    placeholder="gemini-2.5-flash / gpt-4o-mini"
                    className="w-full px-3 py-1.5 rounded-lg border text-xs font-mono"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                <div>
                  <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>Org ID</label>
                  <input
                    value={organizationId}
                    onChange={(e) => setOrganizationId(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                </div>
                <div>
                  <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>Project ID</label>
                  <input
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                </div>
                <div>
                  <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>Temperature</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="2"
                    value={temperature}
                    onChange={(e) => setTemperature(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                </div>
                <div>
                  <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>Max Tokens</label>
                  <input
                    type="number"
                    min="64"
                    max="16384"
                    value={maxOutputTokens}
                    onChange={(e) => setMaxOutputTokens(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                </div>
                <div>
                  <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>Timeout (ms)</label>
                  <input
                    type="number"
                    min="3000"
                    max="120000"
                    value={timeoutMs}
                    onChange={(e) => setTimeoutMs(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                </div>
              </div>
            </div>
          )}
        </form>
      )}

      {loading ? (
        <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
          <Loader2 className="w-4 h-4 animate-spin mx-auto mb-2" />
          {isAr ? 'جاري تحميل المزودين...' : 'Loading providers...'}
        </div>
      ) : providers.length === 0 ? (
        <div
          className="rounded-xl border p-8 text-center space-y-2"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
        >
          <KeyRound className="w-6 h-6 mx-auto" style={{ color: 'var(--ar-text-muted)' }} />
          <p className="text-sm font-medium" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'لا يوجد مزودو ذكاء اصطناعي بعد' : 'No AI providers configured yet'}
          </p>
          <p className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'أضف مفتاح OpenAI أو Gemini أو Anthropic واضغط اختبار لفحص الموديلات الشغالة وتكلفتها.'
              : 'Add an OpenAI-compatible, Google Gemini, or Anthropic key to verify working models and cost ratings.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {providers.map((p) => {
            const isBusy = busyId === p.id;
            const isExpanded = expandedId === p.id;
            const otherProviders = providers.filter((x) => x.id !== p.id && x.enabled);
            const enrichedModels = normalizeModelsWithTiers(p.discoveredModels || []);
            const modelStats = countWorkingModels(enrichedModels);
            const workingCount = p.workingModelsCount ?? modelStats.workingCount;
            const selectedDefaultObj = enrichedModels.find((m) => m.id === p.defaultModel);
            const showAll = Boolean(showAllByProvider[p.id]);
            const q = (modelSearches[p.id] || '').trim().toLowerCase();

            const displayedModels = enrichedModels.filter((m) => {
              if (!showAll) {
                if (modelStats.hasVerifiedProbe) {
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

            return (
              <div
                key={p.id}
                className="rounded-xl border overflow-hidden"
                style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
              >
                <div className="p-4 flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                        {p.name}
                      </span>
                      <span
                        className="px-2 py-0.5 rounded text-[10px] font-mono border"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
                      >
                        {p.adapterType}
                      </span>
                      {p.isDefault && (
                        <span
                          className="px-2 py-0.5 rounded text-[10px] font-medium inline-flex items-center gap-1"
                          style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                        >
                          <Star className="w-3 h-3" />
                          {isAr ? 'افتراضي' : 'Default'}
                        </span>
                      )}
                      <span className="text-[11px] font-medium" style={{ color: statusColor(p.status) }}>
                        {p.status}
                      </span>
                      {enrichedModels.length > 0 && (
                        <span
                          className="px-2 py-0.5 rounded text-[10px] font-medium"
                          style={{ backgroundColor: 'var(--ar-success-soft)', color: 'var(--ar-success)' }}
                        >
                          {isAr
                            ? `${workingCount} موديل شغال (من ${enrichedModels.length})`
                            : `${workingCount} working / ${enrichedModels.length}`}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono flex flex-wrap items-center gap-x-3 gap-y-1" style={{ color: 'var(--ar-text-muted)' }}>
                      <span>{p.hasApiKey ? p.maskedApiKey : 'No key'}</span>
                      {p.baseUrl && <span>{p.baseUrl}</span>}
                      <span className="inline-flex items-center gap-1.5">
                        <span>{isAr ? `الافتراضي: ${p.defaultModel || '—'}` : `default: ${p.defaultModel || '—'}`}</span>
                        {p.defaultModel && (
                          <ModelCostDots
                            tier={selectedDefaultObj ? resolveModelTier(selectedDefaultObj) : undefined}
                            modelId={p.defaultModel}
                            inputCostPer1MUsd={selectedDefaultObj?.inputCostPer1MUsd}
                            outputCostPer1MUsd={selectedDefaultObj?.outputCostPer1MUsd}
                            lang={lang}
                          />
                        )}
                      </span>
                    </div>
                    {p.lastError && (
                      <div className="text-[11px] flex items-center gap-1.5 pt-0.5" style={{ color: 'var(--ar-danger)' }}>
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate max-w-[520px]">{p.lastError}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleTest(p.id)}
                      className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                      style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                    >
                      {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                      {isAr ? 'اختبار المفتاح والموديلات' : 'Test Key & Models'}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDiscover(p.id)}
                      className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer disabled:opacity-60"
                      style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    >
                      {isAr ? 'تحديث القائمة' : 'Refresh Models'}
                    </button>
                    {!p.isDefault && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSetDefault(p.id)}
                        className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
                      >
                        {isAr ? 'تعيين افتراضي' : 'Set Default'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggleEnabled(p)}
                      className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer"
                      style={{ borderColor: 'var(--ar-border)', color: p.enabled ? 'var(--ar-success)' : 'var(--ar-text-muted)' }}
                    >
                      {p.enabled ? (isAr ? 'مفعّل' : 'Enabled') : isAr ? 'معطّل' : 'Disabled'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (rotateKeyId === p.id) {
                          setRotateKeyId(null);
                        } else {
                          setRotateKeyId(p.id);
                          setEditBaseUrl(p.baseUrl || '');
                          setNewApiKey('');
                        }
                      }}
                      className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer"
                      style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
                    >
                      {isAr ? 'تغيير المفتاح / الرابط' : 'Replace Key / URL'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : p.id)}
                      className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer"
                      style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
                    >
                      {isExpanded ? (isAr ? 'إخفاء' : 'Hide') : isAr ? 'اختيار الموديل والإعدادات' : 'Models & Config'}
                    </button>
                    {confirmDeleteId === p.id ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleDelete(p.id)}
                          className="px-2 py-1.5 rounded-lg text-[11px] font-medium cursor-pointer"
                          style={{ backgroundColor: 'var(--ar-danger)', color: '#fff' }}
                        >
                          {isAr ? 'تأكيد الحذف' : 'Confirm'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-1.5 rounded-lg border text-[11px] cursor-pointer"
                          style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                        >
                          {isAr ? 'إلغاء' : 'Cancel'}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(p.id)}
                        className="p-1.5 rounded-lg border cursor-pointer"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-danger)' }}
                        aria-label="Delete provider"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {rotateKeyId === p.id && (
                  <div
                    className="px-4 py-3 border-t flex flex-wrap items-center gap-2"
                    style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
                  >
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={newApiKey}
                      onChange={(e) => setNewApiKey(e.target.value)}
                      placeholder={isAr ? 'مفتاح API جديد (اتركه فارغاً للإبقاء على الحالي)...' : 'New API key (leave blank to keep current)...'}
                      className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border text-xs font-mono"
                      style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    />
                    <input
                      value={editBaseUrl}
                      onChange={(e) => setEditBaseUrl(e.target.value)}
                      placeholder={isAr ? 'Base URL (اختياري لبروكسي مثل MWAPI)' : 'Base URL (optional proxy URL)'}
                      className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border text-xs font-mono"
                      style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    />
                    <button
                      type="button"
                      disabled={isBusy || (!sanitizeApiKey(newApiKey) && editBaseUrl.trim() === (p.baseUrl || ''))}
                      onClick={() => void handleRotateKey(p)}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
                      style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
                    >
                      {isAr ? 'حفظ وفحص' : 'Save & Test'}
                    </button>
                  </div>
                )}

                {isExpanded && (
                  <div
                    className="p-4 border-t space-y-4"
                    style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}
                  >
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? 'اختيار الموديل الافتراضي من القائمة' : 'Select Default Model'}
                        </label>
                        <ModelDropdownPicker
                          models={enrichedModels}
                          value={p.defaultModel || ''}
                          onSelect={(modelId) => void handleSelectDefaultModel(p, modelId)}
                          lang={lang}
                          placeholder={isAr ? 'اختر موديل...' : 'Choose model...'}
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? 'إدخال معرّف موديل يدوياً (Fallback)' : 'Manual Model ID Fallback'}
                        </label>
                        <div className="flex gap-2">
                          <input
                            value={manualModelDrafts[p.id] ?? ''}
                            onChange={(e) => setManualModelDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                            placeholder={p.defaultModel || 'e.g. gpt-4o-mini'}
                            className="flex-1 px-3 py-1.5 rounded-lg border text-xs font-mono"
                            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleSaveManualModel(p)}
                            className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer"
                            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                          >
                            {isAr ? 'حفظ' : 'Set'}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? 'المزود الاحتياطي الصريح' : 'Explicit Fallback Provider'}
                        </label>
                        <select
                          defaultValue={p.fallbackProviderId || ''}
                          onChange={(e) => void handleUpdateFallback(p, e.target.value, p.fallbackModel || '')}
                          className="w-full px-2.5 py-2 rounded-lg border text-xs"
                          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                        >
                          <option value="">{isAr ? 'بدون احتياطي' : 'None (strict)'}</option>
                          {otherProviders.map((op) => (
                            <option key={op.id} value={op.id}>
                              {op.name} ({op.defaultModel || op.adapterType})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                            {isAr
                              ? `قائمة الموديلات المتاحة (${workingCount} شغال من ${enrichedModels.length})`
                              : `Available Models (${workingCount} working / ${enrichedModels.length} total)`}
                          </h4>
                          <button
                            type="button"
                            onClick={() => setShowAllByProvider((prev) => ({ ...prev, [p.id]: !showAll }))}
                            className="text-[11px] underline cursor-pointer"
                            style={{ color: 'var(--ar-primary-ink)' }}
                          >
                            {showAll ? (isAr ? 'عرض الشغال فقط' : 'Working only') : isAr ? 'عرض كل الموديلات' : 'Show all models'}
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                          <span className="inline-flex items-center gap-1.5">
                            <span>{isAr ? 'الأرخص' : 'Lowest'}</span>
                            <ModelCostDots tier={1} lang={lang} />
                          </span>
                          <span>→</span>
                          <span className="inline-flex items-center gap-1.5">
                            <span>{isAr ? 'الأغلى' : 'Highest'}</span>
                            <ModelCostDots tier={5} lang={lang} />
                          </span>
                        </div>
                      </div>

                      {enrichedModels.length > 0 && (
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 absolute start-2.5 top-1/2 -translate-y-1/2 opacity-50" />
                          <input
                            value={modelSearches[p.id] || ''}
                            onChange={(e) => setModelSearches((prev) => ({ ...prev, [p.id]: e.target.value }))}
                            placeholder={isAr ? 'ابحث في قائمة الموديلات...' : 'Filter models by ID or name...'}
                            className="w-full ps-8 pe-3 py-1.5 rounded-lg border text-xs font-mono"
                            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                          />
                        </div>
                      )}

                      {enrichedModels.length === 0 ? (
                        <div className="text-xs py-3" style={{ color: 'var(--ar-text-muted)' }}>
                          {isAr
                            ? 'اضغط "اختبار المفتاح والموديلات" لفحص المفتاح وجلب الموديلات الشغالة مع مقياس التكلفة.'
                            : 'Click "Test Key & Models" to verify the API key, find working models, and score their cost.'}
                        </div>
                      ) : displayedModels.length === 0 ? (
                        <div className="text-xs py-3" style={{ color: 'var(--ar-text-muted)' }}>
                          {isAr ? 'لا توجد موديلات مطابقة للبحث.' : 'No models match this filter.'}
                        </div>
                      ) : (
                        <div className="max-h-[300px] overflow-y-auto divide-y rounded-lg border" style={{ borderColor: 'var(--ar-border)' }}>
                          {displayedModels.map((m: AIDiscoveredModel) => {
                            const tier = resolveModelTier(m);
                            const isSelected = p.defaultModel === m.id;
                            const isUnavailable =
                              m.availabilityStatus === 'unavailable' || m.availabilityStatus === 'non_chat' || m.working === false;
                            return (
                              <div
                                key={m.id}
                                className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
                                style={{
                                  backgroundColor: isSelected ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                                  opacity: isUnavailable ? 0.6 : 1,
                                }}
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-mono font-medium flex flex-wrap items-center gap-1.5" style={{ color: 'var(--ar-text)' }}>
                                    <span>{m.id}</span>
                                    {isSelected && (
                                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-success)' }} />
                                    )}
                                    {m.availabilityStatus === 'working' && (
                                      <span className="text-[10px] px-1.5 py-0.5 rounded font-sans" style={{ backgroundColor: 'var(--ar-success-soft)', color: 'var(--ar-success)' }}>
                                        {isAr ? 'شغال' : 'working'}
                                      </span>
                                    )}
                                    {m.availabilityStatus === 'rate_limited' && (
                                      <span className="text-[10px] px-1.5 py-0.5 rounded font-sans" style={{ backgroundColor: 'var(--ar-warning-soft)', color: 'var(--ar-warning)' }}>
                                        {isAr ? 'مضغوط' : 'rate-limited'}
                                      </span>
                                    )}
                                    {isUnavailable && (
                                      <span className="text-[10px] px-1.5 py-0.5 rounded font-sans" style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}>
                                        {m.availabilityStatus === 'non_chat' ? (isAr ? 'غير نصي' : 'non-chat') : isAr ? 'غير متاح' : 'unavailable'}
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex flex-wrap gap-1 mt-1">
                                    {capBadge(m.capabilities.chat, 'chat')}
                                    {capBadge(m.capabilities.toolCalling, 'tools')}
                                    {capBadge(m.capabilities.vision, 'vision')}
                                    {capBadge(m.capabilities.streaming, 'stream')}
                                    {capBadge(m.capabilities.structuredOutput, 'json')}
                                    {m.capabilities.contextWindow ? (
                                      <span className="px-2 py-0.5 rounded text-[10px] font-mono border" style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-muted)' }}>
                                        ctx: {m.capabilities.contextWindow.toLocaleString()}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>

                                <div className="flex items-center gap-3 shrink-0">
                                  <ModelCostDots
                                    tier={tier}
                                    modelId={m.id}
                                    inputCostPer1MUsd={m.inputCostPer1MUsd}
                                    outputCostPer1MUsd={m.outputCostPer1MUsd}
                                    lang={lang}
                                    showLabel
                                  />
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleSelectDefaultModel(p, m.id)}
                                    className="px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer"
                                    style={
                                      isSelected
                                        ? { borderColor: 'var(--ar-success)', color: 'var(--ar-success)', backgroundColor: 'var(--ar-success-soft)' }
                                        : { borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }
                                    }
                                  >
                                    {isSelected ? (isAr ? 'مختار' : 'Selected') : isAr ? 'اختيار' : 'Select'}
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
