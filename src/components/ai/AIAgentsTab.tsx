import { useEffect, useMemo, useState } from 'react';
import { Bot, Loader2, Play, Plus, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import type {
  AIActionDefinitionPublic,
  AIAgent,
  AIAgentRuntimeConfig,
  AIHealthResponse,
  AIOperationalStatus,
  AIProviderRecordPublic,
  KnowledgeDocument,
} from '../../types.ts';
import { api } from '../../lib/api.ts';
import { MAX_AGENT_PROMPT_WORDS, countWords } from '../../lib/aiCatalog.ts';
import { isArabicText } from '../../lib/format.ts';
import type { Lang } from '../../lib/i18n.ts';
import { ModelDropdownPicker } from './ModelCostDots.tsx';

interface AIAgentsTabProps {
  mode: 'agents' | 'conversation';
  tenantId: string;
  agents: AIAgent[];
  providers: AIProviderRecordPublic[];
  actions: AIActionDefinitionPublic[];
  knowledgeDocs: KnowledgeDocument[];
  lang: Lang;
  onCreateAgent: (body: Partial<AIAgent>) => Promise<AIAgent>;
  onUpdateAgent: (id: string, body: Partial<AIAgent>) => Promise<void>;
  onDeleteAgent: (id: string) => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const DEFAULT_RUNTIME: Omit<AIAgentRuntimeConfig, 'agentId'> = {
  enabledChannels: ['whatsapp_private', 'crm'],
  autoReplyEnabled: true,
  knowledgeDocIds: [],
  enabledActionIds: [],
  stopAfterHandover: true,
};

export function AIAgentsTab({
  mode,
  tenantId,
  agents,
  providers,
  actions,
  knowledgeDocs,
  lang,
  onCreateAgent,
  onUpdateAgent,
  onDeleteAgent,
  onToast,
}: AIAgentsTabProps) {
  const isAr = lang === 'ar';
  const [selectedId, setSelectedId] = useState(agents[0]?.id || '');
  const activeAgent = agents.find((a) => a.id === selectedId) || agents[0] || null;

  // Agent identity & prompt
  const [agentName, setAgentName] = useState('');
  const [agentStatus, setAgentStatus] = useState<AIAgent['status']>('active');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [handoffRules, setHandoffRules] = useState('');
  const [language, setLanguage] = useState<AIAgent['responseLanguage']>('Auto (Match Customer)');
  const [groupPolicy, setGroupPolicy] = useState<AIAgent['groupPolicy']>('mention_only');

  // Runtime config
  const [runtime, setRuntime] = useState<AIAgentRuntimeConfig>({
    agentId: activeAgent?.id || '',
    ...DEFAULT_RUNTIME,
  });
  const [loadingRuntime, setLoadingRuntime] = useState(false);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [aiHealth, setAiHealth] = useState<AIHealthResponse | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);

  // Sandbox
  const [testInput, setTestInput] = useState('مرحباً، ما هي الباقات والأسعار المتاحة؟');
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState('');
  const [testResult, setTestResult] = useState<{
    reply: string;
    intent: string;
    shouldHandoff: boolean;
    matchedSources: string[];
    actionsExecuted?: Array<{ actionId: string; status: string; durationMs: number; summary?: string }>;
    latencyMs?: number;
    model?: string;
    providerName?: string;
  } | null>(null);

  useEffect(() => {
    if (!agents.find((a) => a.id === selectedId)) {
      setSelectedId(agents[0]?.id || '');
    }
  }, [agents, selectedId]);

  useEffect(() => {
    if (!activeAgent) return;
    setAgentName(activeAgent.name);
    setAgentStatus(activeAgent.status);
    setSystemPrompt(activeAgent.systemPrompt);
    setHandoffRules(activeAgent.handoffRules);
    setLanguage(activeAgent.responseLanguage);
    setGroupPolicy(activeAgent.groupPolicy);
    setConfirmDelete(false);
    setTestResult(null);
    setTestError('');

    let cancelled = false;
    setLoadingRuntime(true);
    api
      .getAIv2AgentRuntimeConfig(tenantId, activeAgent.id)
      .then((res) => {
        if (!cancelled) setRuntime(res.config);
      })
      .catch(() => {
        if (!cancelled) {
          setRuntime({ agentId: activeAgent.id, ...DEFAULT_RUNTIME });
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingRuntime(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeAgent?.id, tenantId]);

  const refreshHealth = async () => {
    setLoadingHealth(true);
    try {
      const h = await api.getAIv2Health(tenantId);
      setAiHealth(h);
    } catch {
      // keep existing state cleanly on transient error
    } finally {
      setLoadingHealth(false);
    }
  };

  useEffect(() => {
    void refreshHealth();
  }, [tenantId, agents.length]);

  const activeAgentHealth = useMemo(
    () => aiHealth?.agents.find((a) => a.agentId === activeAgent?.id) || null,
    [aiHealth, activeAgent?.id]
  );

  const statusColor = (status: AIOperationalStatus | undefined) => {
    if (status === 'active') return 'var(--ar-success)';
    if (status === 'error') return 'var(--ar-danger)';
    if (status === 'paused') return 'var(--ar-warning)';
    return 'var(--ar-text-muted)';
  };

  const statusLabel = (status: AIOperationalStatus | undefined) => {
    if (status === 'active') return isAr ? 'نشط' : 'Active';
    if (status === 'error') return isAr ? 'خطأ' : 'Error';
    if (status === 'paused') return isAr ? 'متوقف مؤقتاً' : 'Paused';
    return isAr ? 'معطّل' : 'Disabled';
  };

  const fmtTime = (iso?: string) => {
    if (!iso) return isAr ? 'لا يوجد' : 'None';
    try {
      return new Date(iso).toLocaleString();
    } catch {
      return iso;
    }
  };

  const selectedProvider = useMemo(
    () => providers.find((p) => p.id === runtime.providerId) || providers.find((p) => p.isDefault) || null,
    [providers, runtime.providerId]
  );

  const promptWords = useMemo(() => countWords(systemPrompt), [systemPrompt]);
  const promptOverLimit = promptWords > MAX_AGENT_PROMPT_WORDS;

  async function handleSave() {
    if (!activeAgent) return;
    if (promptOverLimit) {
      onToast(isAr ? `الـ System Prompt يتجاوز ${MAX_AGENT_PROMPT_WORDS.toLocaleString()} كلمة.` : 'System prompt exceeds limit.', 'err');
      return;
    }
    setSaving(true);
    try {
      await onUpdateAgent(activeAgent.id, {
        name: agentName.trim() || activeAgent.name,
        status: agentStatus,
        systemPrompt,
        handoffRules,
        responseLanguage: language,
        groupPolicy,
        providerId: runtime.providerId,
        model: runtime.model || selectedProvider?.defaultModel || activeAgent.model,
      });
      await api.updateAIv2AgentRuntimeConfig(tenantId, activeAgent.id, {
        providerId: runtime.providerId,
        model: runtime.model,
        temperature: runtime.temperature,
        maxOutputTokens: runtime.maxOutputTokens,
        timeoutMs: runtime.timeoutMs,
        fallbackProviderId: runtime.fallbackProviderId,
        fallbackModel: runtime.fallbackModel,
        enabledChannels: runtime.enabledChannels,
        autoReplyEnabled: runtime.autoReplyEnabled,
        knowledgeDocIds: runtime.knowledgeDocIds,
        enabledActionIds: runtime.enabledActionIds,
        handoverMessage: runtime.handoverMessage,
        stopAfterHandover: runtime.stopAfterHandover,
        resumeAfterMinutes: runtime.resumeAfterMinutes,
        liveReplyConfig: runtime.liveReplyConfig,
      });
      await refreshHealth();
      onToast(isAr ? 'تم حفظ إعدادات الوكيل بنجاح.' : 'Agent configuration saved.', 'ok');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save agent configuration.', 'err');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreate() {
    setCreating(true);
    try {
      const defProvider = providers.find((p) => p.isDefault) || providers[0];
      const created = await onCreateAgent({
        name: isAr ? `وكيل مبيعات ${agents.length + 1}` : `Sales Agent ${agents.length + 1}`,
        status: 'active',
        providerId: defProvider?.id,
        model: defProvider?.defaultModel || defProvider?.discoveredModels[0]?.id || '',
      });
      setSelectedId(created.id);
    } finally {
      setCreating(false);
    }
  }

  async function handleRunSandbox(e: React.FormEvent) {
    e.preventDefault();
    if (!activeAgent || !testInput.trim()) return;
    setTesting(true);
    setTestError('');
    setTestResult(null);
    try {
      const res = await api.testAgent(tenantId, activeAgent.id, testInput.trim());
      setTestResult(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI test failed.';
      setTestError(msg);
      onToast(msg, 'err');
    } finally {
      setTesting(false);
    }
  }

  function toggleChannel(ch: AIAgentRuntimeConfig['enabledChannels'][number]) {
    setRuntime((prev) => ({
      ...prev,
      enabledChannels: prev.enabledChannels.includes(ch)
        ? prev.enabledChannels.filter((c) => c !== ch)
        : [...prev.enabledChannels, ch],
    }));
  }

  function toggleDoc(docId: string) {
    setRuntime((prev) => ({
      ...prev,
      knowledgeDocIds: prev.knowledgeDocIds.includes(docId)
        ? prev.knowledgeDocIds.filter((d) => d !== docId)
        : [...prev.knowledgeDocIds, docId],
    }));
  }

  function toggleAction(actionId: string) {
    setRuntime((prev) => ({
      ...prev,
      enabledActionIds: prev.enabledActionIds.includes(actionId)
        ? prev.enabledActionIds.filter((a) => a !== actionId)
        : [...prev.enabledActionIds, actionId],
    }));
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-4">
      {/* Agent sidebar */}
      <div
        className="rounded-xl border overflow-hidden h-fit"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div
          className="px-3 py-2.5 border-b flex items-center justify-between gap-2"
          style={{ borderColor: 'var(--ar-border-subtle)' }}
        >
          <span className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? `الوكلاء (${agents.length})` : `Agents (${agents.length})`}
          </span>
          <button
            type="button"
            disabled={creating}
            onClick={() => void handleCreate()}
            className="p-1 rounded-md border cursor-pointer"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            aria-label="New agent"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          {agents.length === 0 ? (
            <div className="p-4 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لا يوجد وكلاء.' : 'No agents yet.'}
            </div>
          ) : (
            agents.map((ag) => {
              const eff = aiHealth?.agents.find((h) => h.agentId === ag.id)?.effectiveStatus || ag.status;
              return (
                <button
                  key={ag.id}
                  type="button"
                  onClick={() => setSelectedId(ag.id)}
                  className="w-full text-start px-3 py-2.5 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: ag.id === activeAgent?.id ? 'var(--ar-primary-soft)' : undefined,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                      {ag.name}
                    </span>
                    <span
                      className="text-[10px] font-medium shrink-0"
                      style={{ color: statusColor(eff) }}
                    >
                      {statusLabel(eff)}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono truncate mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                    {ag.model || 'unassigned'}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Main editor */}
      {!activeAgent ? (
        <div
          className="rounded-xl border p-8 text-center text-xs"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
        >
          <Bot className="w-6 h-6 mx-auto mb-2" />
          {isAr ? 'أنشئ وكيلاً لبدء الإعداد.' : 'Create an AI agent to configure behavior and routing.'}
        </div>
      ) : (
        <div className="space-y-4">
          <div
            className="rounded-xl border p-4 space-y-4"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                    {mode === 'agents'
                      ? isAr ? `إعداد الوكيل: ${activeAgent.name}` : `Agent: ${activeAgent.name}`
                      : isAr ? `إعدادات المحادثة والتحويل البشري: ${activeAgent.name}` : `Conversation & Handover: ${activeAgent.name}`}
                  </h3>
                  <span
                    className="text-[10px] font-semibold uppercase tracking-wide"
                    style={{ color: statusColor(activeAgentHealth?.effectiveStatus || activeAgent.status) }}
                  >
                    {statusLabel(activeAgentHealth?.effectiveStatus || activeAgent.status)}
                  </span>
                </div>
                <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {loadingRuntime ? (isAr ? 'جاري تحميل الإعدادات...' : 'Loading runtime config...') : `${activeAgent.totalRuns} total runs`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loadingHealth}
                  onClick={() => void refreshHealth()}
                  className="p-1.5 rounded-lg border cursor-pointer disabled:opacity-60"
                  style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                  aria-label={isAr ? 'تحديث حالة التشغيل' : 'Refresh AI health'}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingHealth ? 'animate-spin' : ''}`} />
                </button>
                {mode === 'agents' &&
                  (confirmDelete ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void onDeleteAgent(activeAgent.id)}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                        style={{ backgroundColor: 'var(--ar-danger)', color: '#fff' }}
                      >
                        {isAr ? 'تأكيد الحذف' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                      >
                        {isAr ? 'إلغاء' : 'Cancel'}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="p-1.5 rounded-lg border cursor-pointer"
                      style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-danger)' }}
                      aria-label="Delete agent"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  ))}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
                >
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {isAr ? 'حفظ التغييرات' : 'Save Changes'}
                </button>
              </div>
            </div>

            {aiHealth && (
              <div
                className="rounded-lg border p-3 space-y-2 text-[11px]"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: activeAgentHealth?.effectiveStatus === 'error' ? 'var(--ar-danger)' : 'var(--ar-border-subtle)' }}
              >
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div>
                    <div style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'حالة التشغيل الفعلية' : 'Operational Status'}</div>
                    <div className="font-semibold mt-0.5" style={{ color: statusColor(activeAgentHealth?.effectiveStatus || aiHealth.overallStatus) }}>
                      {statusLabel(activeAgentHealth?.effectiveStatus || aiHealth.overallStatus)}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'آخر تنفيذ ناجح' : 'Last Successful Run'}</div>
                    <div className="font-medium mt-0.5" style={{ color: 'var(--ar-text)' }}>
                      {fmtTime(activeAgentHealth?.lastSuccessfulExecutionAt || aiHealth.lastSuccessfulExecutionAt)}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'آخر حدث مستلم' : 'Last Event Received'}</div>
                    <div className="font-medium mt-0.5" style={{ color: 'var(--ar-text)' }}>
                      {fmtTime(activeAgentHealth?.lastReceivedEventAt || aiHealth.lastReceivedEventAt)}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'المهام بالانتظار / الفاشلة' : 'Pending / Failed Jobs'}</div>
                    <div className="font-medium mt-0.5" style={{ color: 'var(--ar-text)' }}>
                      {aiHealth.queueSummary.pendingJobs + aiHealth.queueSummary.groupPendingJobs} / {aiHealth.queueSummary.failedJobs + aiHealth.queueSummary.groupFailedJobs}
                    </div>
                  </div>
                </div>
                {(activeAgentHealth?.issues?.length || activeAgentHealth?.lastError || aiHealth.lastError) ? (
                  <div className="flex items-start gap-1.5 pt-1" style={{ color: 'var(--ar-danger)' }}>
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      {(activeAgentHealth?.issues && activeAgentHealth.issues.length > 0
                        ? activeAgentHealth.issues.join(' ')
                        : activeAgentHealth?.lastError || aiHealth.lastError)}
                    </span>
                  </div>
                ) : null}
                {aiHealth.hosting.warning ? (
                  <div className="text-[10px] pt-1" style={{ color: 'var(--ar-warning)' }}>
                    {aiHealth.hosting.warning}
                  </div>
                ) : null}
              </div>
            )}

            {mode === 'agents' ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div className="md:col-span-2">
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr ? 'اسم الوكيل' : 'Agent Name'}
                    </label>
                    <input
                      value={agentName}
                      onChange={(e) => setAgentName(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr ? 'الحالة' : 'Status'}
                    </label>
                    <select
                      value={agentStatus}
                      onChange={(e) => setAgentStatus(e.target.value as AIAgent['status'])}
                      className="w-full px-3 py-2 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    >
                      <option value="active">{isAr ? 'نشط (Active)' : 'Active'}</option>
                      <option value="paused">{isAr ? 'متوقف مؤقتاً (Paused)' : 'Paused'}</option>
                      <option value="disabled">{isAr ? 'معطّل (Disabled)' : 'Disabled'}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr ? 'لغة الرد' : 'Response Language'}
                    </label>
                    <select
                      value={language}
                      onChange={(e) => setLanguage(e.target.value as AIAgent['responseLanguage'])}
                      className="w-full px-3 py-2 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    >
                      <option value="Auto (Match Customer)">Auto (Match Customer)</option>
                      <option value="Arabic">Arabic</option>
                      <option value="English">English</option>
                    </select>
                  </div>
                </div>

                {/* Provider & Model binding */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr ? 'مزود API' : 'AI Provider'}
                    </label>
                    <select
                      value={runtime.providerId || ''}
                      onChange={(e) => {
                        const nextId = e.target.value || undefined;
                        const p = providers.find((x) => x.id === nextId);
                        setRuntime((prev) => ({
                          ...prev,
                          providerId: nextId,
                          model: p?.defaultModel || p?.discoveredModels[0]?.id || '',
                        }));
                      }}
                      className="w-full px-3 py-2 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    >
                      <option value="">{isAr ? 'استخدام المزود الافتراضي للحساب' : 'Use workspace default provider'}</option>
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.adapterType}) {p.isDefault ? '★' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr ? 'الموديل (مع مقياس التكلفة 1–5 نقاط خضراء)' : 'Model (with 1–5 green cost scale)'}
                    </label>
                    <ModelDropdownPicker
                      models={selectedProvider?.discoveredModels || []}
                      value={runtime.model || ''}
                      onSelect={(modelId) => setRuntime((prev) => ({ ...prev, model: modelId }))}
                      lang={lang}
                      placeholder={selectedProvider?.defaultModel || (isAr ? 'اختر الموديل أو اكتب معرّفه...' : 'Select or type model ID')}
                    />
                  </div>
                </div>

                {/* System Prompt */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr ? 'التعليمات الأساسية (System Prompt)' : 'System Prompt'}
                    </label>
                    <span
                      className="text-[10px] font-mono"
                      style={{ color: promptOverLimit ? 'var(--ar-danger)' : 'var(--ar-text-muted)' }}
                    >
                      {promptWords.toLocaleString()} / {MAX_AGENT_PROMPT_WORDS.toLocaleString()} words
                    </span>
                  </div>
                  <textarea
                    rows={8}
                    value={systemPrompt}
                    onChange={(e) => setSystemPrompt(e.target.value)}
                    dir="auto"
                    placeholder={isAr ? 'عرّف شخصية الوكيل ونبرته وقواعد الإجابة...' : 'Define agent identity, tone, rules, and restrictions...'}
                    className="w-full px-3 py-2.5 rounded-lg border text-xs leading-relaxed"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                </div>

                {/* Authorized KB docs */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'مستندات قاعدة المعرفة المسموح بها' : 'Authorized Knowledge Base Documents'}
                    </label>
                    <span className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {runtime.knowledgeDocIds.length === 0
                        ? isAr ? 'مسموح بكل المستندات' : 'All workspace docs allowed'
                        : `${runtime.knowledgeDocIds.length} selected`}
                    </span>
                  </div>
                  {knowledgeDocs.length === 0 ? (
                    <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'أضف مستندات من تبويب قاعدة المعرفة.' : 'Add documents in the Knowledge Base tab.'}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-[150px] overflow-y-auto p-2 rounded-lg border" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-bg)' }}>
                      {knowledgeDocs.map((doc) => (
                        <label key={doc.id} className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                          <input
                            type="checkbox"
                            checked={runtime.knowledgeDocIds.includes(doc.id)}
                            onChange={() => toggleDoc(doc.id)}
                          />
                          <span className="truncate">{doc.name}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>

                {/* Authorized Actions from REAL Registry */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'الإجراءات الحقيقية المسموح بها للوكيل' : 'Authorized AI Actions (from live registry)'}
                    </label>
                    <span className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                      {runtime.enabledActionIds.length} enabled
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-[200px] overflow-y-auto p-2 rounded-lg border" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-bg)' }}>
                    {actions.map((act) => (
                      <label
                        key={act.id}
                        className="inline-flex items-start gap-2 text-xs cursor-pointer py-0.5"
                        style={{ color: act.available && act.enabled ? 'var(--ar-text)' : 'var(--ar-text-muted)' }}
                      >
                        <input
                          type="checkbox"
                          disabled={!act.available || !act.enabled}
                          checked={runtime.enabledActionIds.includes(act.id)}
                          onChange={() => toggleAction(act.id)}
                          className="mt-0.5"
                        />
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{act.displayName}</span>
                          <span className="block font-mono text-[10px] opacity-75">
                            {act.id} {!act.available ? '(unavailable)' : !act.enabled ? '(globally off)' : ''}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              /* Conversation Settings Tab */
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="block text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'القنوات المفعّلة للرد التلقائي' : 'Enabled Auto-Reply Channels'}
                    </label>
                    {(
                      [
                        ['whatsapp_private', isAr ? 'واتساب خاص (مباشر)' : 'WhatsApp Private'],
                        ['whatsapp_group', isAr ? 'مجموعات واتساب' : 'WhatsApp Groups'],
                        ['crm', isAr ? 'صندوق CRM الداخلي' : 'CRM Inbox'],
                      ] as const
                    ).map(([ch, label]) => (
                      <label key={ch} className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                        <input
                          type="checkbox"
                          checked={runtime.enabledChannels.includes(ch)}
                          onChange={() => toggleChannel(ch)}
                        />
                        {label}
                      </label>
                    ))}
                    <label className="flex items-center gap-2 text-xs cursor-pointer pt-2" style={{ color: 'var(--ar-text)' }}>
                      <input
                        type="checkbox"
                        checked={runtime.autoReplyEnabled}
                        onChange={(e) => setRuntime((prev) => ({ ...prev, autoReplyEnabled: e.target.checked }))}
                      />
                      {isAr ? 'تفعيل الرد التلقائي على الرسائل الواردة' : 'Auto-reply to live incoming messages'}
                    </label>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                        {isAr ? 'سياسة مجموعات واتساب' : 'WhatsApp Group Policy'}
                      </label>
                      <select
                        value={groupPolicy}
                        onChange={(e) => setGroupPolicy(e.target.value as AIAgent['groupPolicy'])}
                        className="w-full px-3 py-2 rounded-lg border text-xs"
                        style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                      >
                        <option value="disabled">{isAr ? 'Disabled — تعطيل كامل في المجموعات' : 'Disabled'}</option>
                        <option value="monitor_only">{isAr ? 'Monitor Only — مراقبة فقط دون رد' : 'Monitor Only'}</option>
                        <option value="mention_only">{isAr ? 'Mention Only — الرد عند الإشارة فقط' : 'Mention Only'}</option>
                        <option value="direct_question">{isAr ? 'Direct Question — الرد على الأسئلة المباشرة فقط' : 'Direct Question'}</option>
                        <option value="live_reply">{isAr ? 'Live Reply — الرد المباشر على كل رسالة مؤهلة' : 'Live Reply'}</option>
                      </select>
                      {groupPolicy === 'live_reply' && (
                        <div
                          className="mt-2.5 p-3 rounded-lg border space-y-2.5"
                          style={{
                            backgroundColor: 'var(--ar-surface-muted)',
                            borderColor: 'var(--ar-primary)',
                          }}
                        >
                          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text)' }}>
                            Treat every incoming group message as addressed to the AI and automatically respond to each eligible message.
                          </p>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                                {isAr ? 'أقصى ردود / دقيقة' : 'Max responses / min'}
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={120}
                                value={runtime.liveReplyConfig?.maxResponsesPerMinute ?? 12}
                                onChange={(e) =>
                                  setRuntime((prev) => ({
                                    ...prev,
                                    liveReplyConfig: {
                                      maxResponsesPerMinute: Number(e.target.value) || 12,
                                      minDelayBetweenResponsesMs: prev.liveReplyConfig?.minDelayBetweenResponsesMs ?? 1500,
                                      maxConcurrentPerGroup: prev.liveReplyConfig?.maxConcurrentPerGroup ?? 1,
                                      maxGroupContextMessages: prev.liveReplyConfig?.maxGroupContextMessages ?? 24,
                                      maxProcessingDurationMs: prev.liveReplyConfig?.maxProcessingDurationMs ?? 30000,
                                      cooldownSeconds: prev.liveReplyConfig?.cooldownSeconds ?? 0,
                                      quoteOriginalMessage: prev.liveReplyConfig?.quoteOriginalMessage ?? true,
                                    },
                                  }))
                                }
                                className="w-full px-2 py-1 rounded border text-xs font-mono"
                                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                                {isAr ? 'أقل فاصل بين الردود (ms)' : 'Min delay (ms)'}
                              </label>
                              <input
                                type="number"
                                min={0}
                                max={60000}
                                value={runtime.liveReplyConfig?.minDelayBetweenResponsesMs ?? 1500}
                                onChange={(e) =>
                                  setRuntime((prev) => ({
                                    ...prev,
                                    liveReplyConfig: {
                                      maxResponsesPerMinute: prev.liveReplyConfig?.maxResponsesPerMinute ?? 12,
                                      minDelayBetweenResponsesMs: Math.max(0, Number(e.target.value) || 0),
                                      maxConcurrentPerGroup: prev.liveReplyConfig?.maxConcurrentPerGroup ?? 1,
                                      maxGroupContextMessages: prev.liveReplyConfig?.maxGroupContextMessages ?? 24,
                                      maxProcessingDurationMs: prev.liveReplyConfig?.maxProcessingDurationMs ?? 30000,
                                      cooldownSeconds: prev.liveReplyConfig?.cooldownSeconds ?? 0,
                                      quoteOriginalMessage: prev.liveReplyConfig?.quoteOriginalMessage ?? true,
                                    },
                                  }))
                                }
                                className="w-full px-2 py-1 rounded border text-xs font-mono"
                                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                                {isAr ? 'أقصى توليد متزامن / جروب' : 'Max concurrent / group'}
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={5}
                                value={runtime.liveReplyConfig?.maxConcurrentPerGroup ?? 1}
                                onChange={(e) =>
                                  setRuntime((prev) => ({
                                    ...prev,
                                    liveReplyConfig: {
                                      maxResponsesPerMinute: prev.liveReplyConfig?.maxResponsesPerMinute ?? 12,
                                      minDelayBetweenResponsesMs: prev.liveReplyConfig?.minDelayBetweenResponsesMs ?? 1500,
                                      maxConcurrentPerGroup: Math.max(1, Number(e.target.value) || 1),
                                      maxGroupContextMessages: prev.liveReplyConfig?.maxGroupContextMessages ?? 24,
                                      maxProcessingDurationMs: prev.liveReplyConfig?.maxProcessingDurationMs ?? 30000,
                                      cooldownSeconds: prev.liveReplyConfig?.cooldownSeconds ?? 0,
                                      quoteOriginalMessage: prev.liveReplyConfig?.quoteOriginalMessage ?? true,
                                    },
                                  }))
                                }
                                className="w-full px-2 py-1 rounded border text-xs font-mono"
                                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                                {isAr ? 'أقصى رسائل سياق الجروب' : 'Max group context msgs'}
                              </label>
                              <input
                                type="number"
                                min={4}
                                max={80}
                                value={runtime.liveReplyConfig?.maxGroupContextMessages ?? 24}
                                onChange={(e) =>
                                  setRuntime((prev) => ({
                                    ...prev,
                                    liveReplyConfig: {
                                      maxResponsesPerMinute: prev.liveReplyConfig?.maxResponsesPerMinute ?? 12,
                                      minDelayBetweenResponsesMs: prev.liveReplyConfig?.minDelayBetweenResponsesMs ?? 1500,
                                      maxConcurrentPerGroup: prev.liveReplyConfig?.maxConcurrentPerGroup ?? 1,
                                      maxGroupContextMessages: Math.max(4, Number(e.target.value) || 24),
                                      maxProcessingDurationMs: prev.liveReplyConfig?.maxProcessingDurationMs ?? 30000,
                                      cooldownSeconds: prev.liveReplyConfig?.cooldownSeconds ?? 0,
                                      quoteOriginalMessage: prev.liveReplyConfig?.quoteOriginalMessage ?? true,
                                    },
                                  }))
                                }
                                className="w-full px-2 py-1 rounded border text-xs font-mono"
                                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                                {isAr ? 'أقصى مدة معالجة (ms)' : 'Max duration (ms)'}
                              </label>
                              <input
                                type="number"
                                min={3000}
                                max={120000}
                                value={runtime.liveReplyConfig?.maxProcessingDurationMs ?? 30000}
                                onChange={(e) =>
                                  setRuntime((prev) => ({
                                    ...prev,
                                    liveReplyConfig: {
                                      maxResponsesPerMinute: prev.liveReplyConfig?.maxResponsesPerMinute ?? 12,
                                      minDelayBetweenResponsesMs: prev.liveReplyConfig?.minDelayBetweenResponsesMs ?? 1500,
                                      maxConcurrentPerGroup: prev.liveReplyConfig?.maxConcurrentPerGroup ?? 1,
                                      maxGroupContextMessages: prev.liveReplyConfig?.maxGroupContextMessages ?? 24,
                                      maxProcessingDurationMs: Math.max(3000, Number(e.target.value) || 30000),
                                      cooldownSeconds: prev.liveReplyConfig?.cooldownSeconds ?? 0,
                                      quoteOriginalMessage: prev.liveReplyConfig?.quoteOriginalMessage ?? true,
                                    },
                                  }))
                                }
                                className="w-full px-2 py-1 rounded border text-xs font-mono"
                                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                                {isAr ? 'تهدئة اختيارية (ثانية)' : 'Optional cooldown (s)'}
                              </label>
                              <input
                                type="number"
                                min={0}
                                max={3600}
                                value={runtime.liveReplyConfig?.cooldownSeconds ?? 0}
                                onChange={(e) =>
                                  setRuntime((prev) => ({
                                    ...prev,
                                    liveReplyConfig: {
                                      maxResponsesPerMinute: prev.liveReplyConfig?.maxResponsesPerMinute ?? 12,
                                      minDelayBetweenResponsesMs: prev.liveReplyConfig?.minDelayBetweenResponsesMs ?? 1500,
                                      maxConcurrentPerGroup: prev.liveReplyConfig?.maxConcurrentPerGroup ?? 1,
                                      maxGroupContextMessages: prev.liveReplyConfig?.maxGroupContextMessages ?? 24,
                                      maxProcessingDurationMs: prev.liveReplyConfig?.maxProcessingDurationMs ?? 30000,
                                      cooldownSeconds: Math.max(0, Number(e.target.value) || 0),
                                      quoteOriginalMessage: prev.liveReplyConfig?.quoteOriginalMessage ?? true,
                                    },
                                  }))
                                }
                                className="w-full px-2 py-1 rounded border text-xs font-mono"
                                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                              />
                            </div>
                          </div>
                          <label className="flex items-center gap-2 text-[11px] cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                            <input
                              type="checkbox"
                              checked={runtime.liveReplyConfig?.quoteOriginalMessage ?? true}
                              onChange={(e) =>
                                setRuntime((prev) => ({
                                  ...prev,
                                  liveReplyConfig: {
                                    maxResponsesPerMinute: prev.liveReplyConfig?.maxResponsesPerMinute ?? 12,
                                    minDelayBetweenResponsesMs: prev.liveReplyConfig?.minDelayBetweenResponsesMs ?? 1500,
                                    maxConcurrentPerGroup: prev.liveReplyConfig?.maxConcurrentPerGroup ?? 1,
                                    maxGroupContextMessages: prev.liveReplyConfig?.maxGroupContextMessages ?? 24,
                                    maxProcessingDurationMs: prev.liveReplyConfig?.maxProcessingDurationMs ?? 30000,
                                    cooldownSeconds: prev.liveReplyConfig?.cooldownSeconds ?? 0,
                                    quoteOriginalMessage: e.target.checked,
                                  },
                                }))
                              }
                            />
                            {isAr ? 'اقتباس رسالة العضو الأصلية عند الرد' : 'Quote original message when replying'}
                          </label>
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>Temperature</label>
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          max="2"
                          value={runtime.temperature ?? ''}
                          placeholder="0.4"
                          onChange={(e) =>
                            setRuntime((prev) => ({ ...prev, temperature: e.target.value === '' ? undefined : Number(e.target.value) }))
                          }
                          className="w-full px-2 py-1.5 rounded-lg border text-xs font-mono"
                          style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>Max Tokens</label>
                        <input
                          type="number"
                          min="64"
                          max="16384"
                          value={runtime.maxOutputTokens ?? ''}
                          placeholder="600"
                          onChange={(e) =>
                            setRuntime((prev) => ({ ...prev, maxOutputTokens: e.target.value === '' ? undefined : Number(e.target.value) }))
                          }
                          className="w-full px-2 py-1.5 rounded-lg border text-xs font-mono"
                          style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>Timeout ms</label>
                        <input
                          type="number"
                          min="3000"
                          max="120000"
                          value={runtime.timeoutMs ?? ''}
                          placeholder="45000"
                          onChange={(e) =>
                            setRuntime((prev) => ({ ...prev, timeoutMs: e.target.value === '' ? undefined : Number(e.target.value) }))
                          }
                          className="w-full px-2 py-1.5 rounded-lg border text-xs font-mono"
                          style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Human Handover */}
                <div className="border-t pt-4 space-y-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  <h4 className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'قواعد التحويل لموظف بشري (Human Handover)' : 'Human Handover Configuration'}
                  </h4>
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr ? 'متى يتم التحويل للبشري؟' : 'Handover Rules'}
                    </label>
                    <textarea
                      rows={3}
                      value={handoffRules}
                      onChange={(e) => setHandoffRules(e.target.value)}
                      dir="auto"
                      className="w-full px-3 py-2 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr ? 'رسالة التحويل للعميل (اختياري)' : 'Handover Message (optional)'}
                    </label>
                    <input
                      value={runtime.handoverMessage || ''}
                      onChange={(e) => setRuntime((prev) => ({ ...prev, handoverMessage: e.target.value }))}
                      dir="auto"
                      placeholder={isAr ? 'تم تحويل محادثتك لأحد ممثلي الفريق.' : 'Connecting you with a human team member now.'}
                      className="w-full px-3 py-2 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                      <input
                        type="checkbox"
                        checked={runtime.stopAfterHandover}
                        onChange={(e) => setRuntime((prev) => ({ ...prev, stopAfterHandover: e.target.checked }))}
                      />
                      {isAr ? 'إيقاف ردود الذكاء الاصطناعي بعد التحويل' : 'Stop AI replies after handover'}
                    </label>
                    <div className="inline-flex items-center gap-2 text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                      <span>{isAr ? 'استئناف بعد (دقيقة):' : 'Resume after (min):'}</span>
                      <input
                        type="number"
                        min="0"
                        value={runtime.resumeAfterMinutes ?? ''}
                        placeholder="—"
                        onChange={(e) =>
                          setRuntime((prev) => ({ ...prev, resumeAfterMinutes: e.target.value === '' ? undefined : Number(e.target.value) }))
                        }
                        className="w-20 px-2 py-1 rounded border text-xs font-mono"
                        style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Live Sandbox (calls REAL rebuilt AI engine) */}
          {mode === 'agents' && (
            <form
              onSubmit={handleRunSandbox}
              className="rounded-xl border p-4 space-y-3"
              style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <h4 className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'اختبار حي للمحرك الجديد (Live Sandbox)' : 'Live AI Engine Sandbox'}
                  </h4>
                  <div className="text-[11px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                    {selectedProvider
                      ? `${selectedProvider.name} · ${runtime.model || selectedProvider.defaultModel || activeAgent.model || '—'}`
                      : isAr
                        ? 'لا يوجد مزود AI متصل أو افتراضي بعد'
                        : 'No active or default AI provider connected yet'}
                  </div>
                </div>
                <span className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'يستدعي نفس خط المعالجة الفعلي بدون إرسال واتساب' : 'Runs real pipeline without sending WhatsApp'}
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  value={testInput}
                  onChange={(e) => setTestInput(e.target.value)}
                  dir="auto"
                  className="flex-1 px-3 py-2 rounded-lg border text-xs"
                  style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                />
                <button
                  type="submit"
                  disabled={testing}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
                >
                  {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  {isAr ? 'اختبار' : 'Test'}
                </button>
              </div>
              {testError && (
                <div
                  className="rounded-lg border p-3 space-y-1.5 text-xs"
                  style={{
                    borderColor: 'var(--ar-danger)',
                    backgroundColor: 'var(--ar-bg)',
                    color: 'var(--ar-danger)',
                  }}
                >
                  <div className="flex items-center gap-1.5 font-medium">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>{testError}</span>
                  </div>
                  {/timed out|timeout/i.test(testError) && (
                    <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr
                        ? `انتهت مهلة انتظار ردّ مزود الذكاء الاصطناعي. غالباً يحدث ذلك بسبب كِبر حجم الـ System Prompt (${promptWords.toLocaleString()} كلمة) مع ${runtime.enabledActionIds.length} إجراء مفعّل أو بطء استجابة الموديل/البروكسي. جرّب تعطيل الإجراءات غير الضرورية، أو اختيار موديل أسرع (مثل Flash / Mini / Haiku)، أو رفع Timeout ms من تبويب إعدادات المحادثة ثم الضغط على حفظ التغييرات.`
                        : `The AI provider took too long to respond. Large payloads (${promptWords.toLocaleString()} prompt words + ${runtime.enabledActionIds.length} enabled actions) or slow relay proxies often exceed short timeouts. Try disabling unused actions, selecting a faster Flash/Mini/Haiku model, or increasing Timeout ms in Conversation Settings and saving.`}
                    </p>
                  )}
                </div>
              )}
              {testResult && (
                <div className="rounded-lg border p-3 space-y-2" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-bg)' }}>
                  <div
                    className="text-xs whitespace-pre-wrap leading-relaxed"
                    dir={isArabicText(testResult.reply) ? 'rtl' : 'ltr'}
                    style={{ color: 'var(--ar-text)' }}
                  >
                    {testResult.reply}
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] font-mono pt-1 border-t" style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-muted)' }}>
                    <span>{testResult.providerName ? `${testResult.providerName} · ` : ''}{testResult.model || '—'}</span>
                    {testResult.latencyMs != null && <span>{testResult.latencyMs}ms</span>}
                    <span>KB: {testResult.matchedSources.length ? testResult.matchedSources.join(', ') : 'none'}</span>
                    {testResult.actionsExecuted && testResult.actionsExecuted.length > 0 && (
                      <span>Actions: {testResult.actionsExecuted.map((a) => `${a.actionId}(${a.status})`).join(', ')}</span>
                    )}
                    {testResult.shouldHandoff && <span style={{ color: 'var(--ar-danger)' }}>handoff</span>}
                  </div>
                </div>
              )}
            </form>
          )}
        </div>
      )}
    </div>
  );
}
