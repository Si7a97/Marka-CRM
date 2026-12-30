import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bot,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AIActionDefinitionPublic,
  AIAgent,
  AIAgentRuntimeConfig,
  AICustomAction,
  AIEnabledChannel,
  AIHealthResponse,
  AIOperationalStatus,
  AIProviderRecordPublic,
  KnowledgeDocument,
} from '../../types.ts';
import { api } from '../../lib/api.ts';
import {
  MAX_AGENT_PROMPT_WORDS,
  MAX_HANDOFF_RULES_WORDS,
  countWords,
} from '../../lib/aiCatalog.ts';
import { isArabicText } from '../../lib/format.ts';
import type { Lang } from '../../lib/i18n.ts';
import { ModelDropdownPicker } from './ModelCostDots.tsx';

interface AIAgentsTabProps {
  tenantId: string;
  planName: string;
  maxActions: number;
  maxPromptWords?: number;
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
  customActions: [],
  handoffRulesList: [],
  stopAfterHandover: true,
};

function createEmptyAction(): AICustomAction {
  const now = new Date().toISOString();
  return {
    id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: '',
    description: '',
    enabled: false,
    actionType: '',
    triggerCondition: '',
    instructions: '',
    createdAt: now,
    updatedAt: now,
  };
}

function splitLegacyRules(raw?: string): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function AIAgentsTab({
  tenantId,
  planName,
  maxActions,
  maxPromptWords,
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
  const effectiveMaxPromptWords = maxPromptWords ?? MAX_AGENT_PROMPT_WORDS;
  const [selectedId, setSelectedId] = useState(agents[0]?.id || '');
  const activeAgent = agents.find((a) => a.id === selectedId) || agents[0] || null;

  // Agent identity & prompt
  const [agentName, setAgentName] = useState('');
  const [agentStatus, setAgentStatus] = useState<AIAgent['status']>('active');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [language, setLanguage] = useState<AIAgent['responseLanguage']>('Auto (Match Customer)');
  const [groupPolicy, setGroupPolicy] = useState<AIAgent['groupPolicy']>('live_reply');

  // Runtime config
  const [runtime, setRuntime] = useState<AIAgentRuntimeConfig>({
    agentId: activeAgent?.id || '',
    ...DEFAULT_RUNTIME,
  });

  // Custom actions inline editing
  const [expandedActionIds, setExpandedActionIds] = useState<Record<string, boolean>>({});
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});

  // Human handover multi-rule input
  const [handoffRulesList, setHandoffRulesList] = useState<string[]>([]);
  const [newRuleText, setNewRuleText] = useState('');
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [editingRuleText, setEditingRuleText] = useState('');
  const [ruleError, setRuleError] = useState('');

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
    setLanguage(activeAgent.responseLanguage);
    setGroupPolicy(activeAgent.groupPolicy || 'live_reply');
    setConfirmDelete(false);
    setTestResult(null);
    setTestError('');
    setExpandedActionIds({});
    setActionErrors({});
    setNewRuleText('');
    setEditingRuleIdx(null);
    setEditingRuleText('');
    setRuleError('');

    let cancelled = false;
    setLoadingRuntime(true);
    api
      .getAIv2AgentRuntimeConfig(tenantId, activeAgent.id)
      .then((res) => {
        if (cancelled) return;
        const cfg = res.config;
        setRuntime({
          ...cfg,
          customActions: Array.isArray(cfg.customActions) ? cfg.customActions : [],
        });
        const loadedRules =
          Array.isArray(cfg.handoffRulesList) && cfg.handoffRulesList.length > 0
            ? cfg.handoffRulesList
            : splitLegacyRules(activeAgent.handoffRules);
        setHandoffRulesList(loadedRules);
      })
      .catch(() => {
        if (cancelled) return;
        setRuntime({ agentId: activeAgent.id, ...DEFAULT_RUNTIME });
        setHandoffRulesList(splitLegacyRules(activeAgent.handoffRules));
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

  const loadedPromptWords = useMemo(
    () => countWords(activeAgent?.systemPrompt || ''),
    [activeAgent?.id, activeAgent?.systemPrompt]
  );
  const promptWords = useMemo(() => countWords(systemPrompt), [systemPrompt]);
  const promptOverLimit = promptWords > effectiveMaxPromptWords;
  const promptExpansionBlocked =
    promptWords > effectiveMaxPromptWords && promptWords > loadedPromptWords;

  const customActions = runtime.customActions || [];
  const loadedActionsCount = useMemo(() => customActions.length, [activeAgent?.id]);
  const atActionLimit = customActions.length >= maxActions;

  const handoverWordsUsed = useMemo(() => countWords(handoffRulesList.join(' ')), [handoffRulesList]);
  const handoverWordsRemaining = Math.max(0, MAX_HANDOFF_RULES_WORDS - handoverWordsUsed);
  const handoverOverLimit = handoverWordsUsed > MAX_HANDOFF_RULES_WORDS;

  const whatsAppPrivateEnabled = runtime.enabledChannels.includes('whatsapp_private');
  const whatsAppGroupEnabled = runtime.enabledChannels.includes('whatsapp_group');
  const whatsAppAnyEnabled = whatsAppPrivateEnabled || whatsAppGroupEnabled;

  function toggleWhatsAppMaster(checked: boolean) {
    setRuntime((prev) => {
      const withoutWa = prev.enabledChannels.filter(
        (c) => c !== 'whatsapp_private' && c !== 'whatsapp_group'
      );
      if (!checked) {
        return { ...prev, enabledChannels: withoutWa };
      }
      const existingWa = prev.enabledChannels.filter(
        (c) => c === 'whatsapp_private' || c === 'whatsapp_group'
      );
      return {
        ...prev,
        enabledChannels: [...withoutWa, ...(existingWa.length > 0 ? existingWa : (['whatsapp_private'] as AIEnabledChannel[]))],
      };
    });
  }

  function toggleChannel(ch: AIEnabledChannel) {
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

  // ---- Custom Actions helpers ----
  function handleAddEmptyAction() {
    if (atActionLimit) {
      onToast(
        isAr
          ? `باقتك (${planName}) تسمح بحد أقصى ${maxActions} إجراءات لكل وكيل.`
          : `Your plan (${planName}) allows up to ${maxActions} actions per agent.`,
        'err'
      );
      return;
    }
    const emptyAction = createEmptyAction();
    setRuntime((prev) => ({
      ...prev,
      customActions: [...(prev.customActions || []), emptyAction],
    }));
    setExpandedActionIds((prev) => ({ ...prev, [emptyAction.id]: true }));
  }

  function updateCustomAction(id: string, patch: Partial<AICustomAction>) {
    setRuntime((prev) => ({
      ...prev,
      customActions: (prev.customActions || []).map((a) =>
        a.id === id ? { ...a, ...patch, updatedAt: new Date().toISOString() } : a
      ),
    }));
    setActionErrors((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  function validateAction(action: AICustomAction): string | null {
    if (!action.name.trim()) {
      return isAr ? 'اسم الإجراء مطلوب قبل التفعيل أو الحفظ.' : 'Action name is required before activating.';
    }
    if (!action.instructions?.trim() && !action.actionType?.trim()) {
      return isAr
        ? 'أضف تعليمات التنفيذ أو اربط الإجراء بأداة داخلية قبل التفعيل.'
        : 'Add execution instructions or link a backend action before activating.';
    }
    return null;
  }

  function toggleCustomActionEnabled(action: AICustomAction) {
    if (!action.enabled) {
      const err = validateAction(action);
      if (err) {
        setActionErrors((prev) => ({ ...prev, [action.id]: err }));
        setExpandedActionIds((prev) => ({ ...prev, [action.id]: true }));
        onToast(err, 'err');
        return;
      }
    }
    updateCustomAction(action.id, { enabled: !action.enabled });
  }

  function deleteCustomAction(id: string) {
    setRuntime((prev) => ({
      ...prev,
      customActions: (prev.customActions || []).filter((a) => a.id !== id),
    }));
    setExpandedActionIds((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setActionErrors((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  function moveCustomAction(index: number, direction: -1 | 1) {
    const target = index + direction;
    setRuntime((prev) => {
      const list = [...(prev.customActions || [])];
      if (target < 0 || target >= list.length) return prev;
      const temp = list[index];
      list[index] = list[target];
      list[target] = temp;
      return { ...prev, customActions: list };
    });
  }

  // ---- Human Handover multi-rule helpers ----
  function handleAddRule() {
    const trimmed = newRuleText.trim();
    if (!trimmed) return;
    const candidateTotal = countWords([...handoffRulesList, trimmed].join(' '));
    if (candidateTotal > MAX_HANDOFF_RULES_WORDS) {
      setRuleError(
        isAr
          ? `لا يمكن إضافة القاعدة: إجمالي الكلمات سيصل إلى ${candidateTotal} (الحد الأقصى ${MAX_HANDOFF_RULES_WORDS} كلمة).`
          : `Cannot add rule: total would be ${candidateTotal} words (max ${MAX_HANDOFF_RULES_WORDS}).`
      );
      return;
    }
    setHandoffRulesList((prev) => [...prev, trimmed]);
    setNewRuleText('');
    setRuleError('');
  }

  function handleSaveRuleEdit(idx: number) {
    const trimmed = editingRuleText.trim();
    if (!trimmed) {
      setRuleError(isAr ? 'لا يمكن حفظ قاعدة فارغة.' : 'Rule cannot be empty.');
      return;
    }
    const nextList = handoffRulesList.map((r, i) => (i === idx ? trimmed : r));
    const candidateTotal = countWords(nextList.join(' '));
    if (candidateTotal > MAX_HANDOFF_RULES_WORDS) {
      setRuleError(
        isAr
          ? `لا يمكن حفظ التعديل: إجمالي الكلمات سيصل إلى ${candidateTotal} (الحد الأقصى ${MAX_HANDOFF_RULES_WORDS} كلمة).`
          : `Cannot save edit: total would be ${candidateTotal} words (max ${MAX_HANDOFF_RULES_WORDS}).`
      );
      return;
    }
    setHandoffRulesList(nextList);
    setEditingRuleIdx(null);
    setEditingRuleText('');
    setRuleError('');
  }

  function handleDeleteRule(idx: number) {
    setHandoffRulesList((prev) => prev.filter((_, i) => i !== idx));
    if (editingRuleIdx === idx) {
      setEditingRuleIdx(null);
      setEditingRuleText('');
    }
    setRuleError('');
  }

  async function handleSave() {
    if (!activeAgent) return;
    if (promptExpansionBlocked) {
      onToast(
        isAr
          ? `الـ System Prompt يتجاوز حد باقة ${planName} (${effectiveMaxPromptWords.toLocaleString()} كلمة).`
          : `System prompt exceeds your ${planName} plan limit (${effectiveMaxPromptWords.toLocaleString()} words).`,
        'err'
      );
      return;
    }
    if (customActions.length > maxActions && customActions.length > loadedActionsCount) {
      onToast(
        isAr
          ? `باقتك (${planName}) تسمح بحد أقصى ${maxActions} إجراءات.`
          : `Your plan (${planName}) allows up to ${maxActions} actions.`,
        'err'
      );
      return;
    }
    const newActionErrors: Record<string, string> = {};
    for (const act of customActions) {
      if (act.enabled) {
        const err = validateAction(act);
        if (err) newActionErrors[act.id] = err;
      }
    }
    if (Object.keys(newActionErrors).length > 0) {
      setActionErrors(newActionErrors);
      setExpandedActionIds((prev) => {
        const expanded = { ...prev };
        for (const id of Object.keys(newActionErrors)) expanded[id] = true;
        return expanded;
      });
      onToast(
        isAr
          ? 'يرجى إكمال الحقول المطلوبة للإجراءات المفعّلة قبل الحفظ.'
          : 'Complete required fields on active actions before saving.',
        'err'
      );
      return;
    }
    if (handoverOverLimit) {
      onToast(
        isAr
          ? `قواعد التحويل البشري تتجاوز ${MAX_HANDOFF_RULES_WORDS} كلمة.`
          : `Handover rules exceed the ${MAX_HANDOFF_RULES_WORDS} word limit.`,
        'err'
      );
      return;
    }

    setSaving(true);
    try {
      const syncedHandoffRules = handoffRulesList.join('\n');
      await onUpdateAgent(activeAgent.id, {
        name: agentName.trim() || activeAgent.name,
        status: agentStatus,
        systemPrompt,
        handoffRules: syncedHandoffRules,
        responseLanguage: language,
        groupPolicy,
        providerId: runtime.providerId,
        model: runtime.model || selectedProvider?.defaultModel || activeAgent.model,
      });
      await api.updateAIv2AgentRuntimeConfig(tenantId, activeAgent.id, {
        providerId: runtime.providerId,
        model: runtime.model,
        fallbackProviderId: runtime.fallbackProviderId,
        fallbackModel: runtime.fallbackModel,
        enabledChannels: runtime.enabledChannels,
        autoReplyEnabled: runtime.autoReplyEnabled,
        knowledgeDocIds: runtime.knowledgeDocIds,
        enabledActionIds: runtime.enabledActionIds,
        customActions,
        handoffRulesList,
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
        groupPolicy: 'live_reply',
        allowedActions: [],
        handoffRules: '',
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
            className="p-1 rounded-md border cursor-pointer disabled:opacity-60"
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

      {/* Unified AI Agent editor */}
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
            className="rounded-xl border p-4 space-y-5"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? `إعداد الوكيل الذكي: ${activeAgent.name}` : `AI Agent: ${activeAgent.name}`}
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
                {confirmDelete ? (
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
                )}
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

            {/* Operational Health Banner */}
            {aiHealth && (
              <div
                className="rounded-lg border p-3 space-y-2 text-[11px]"
                style={{
                  backgroundColor: 'var(--ar-bg)',
                  borderColor: activeAgentHealth?.effectiveStatus === 'error' ? 'var(--ar-danger)' : 'var(--ar-border-subtle)',
                }}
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

            {/* 1. Identity & Model Selection */}
            <div className="space-y-3">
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
            </div>

            {/* 2. System Prompt + Add Action button next to it */}
            <div className="border-t pt-4 space-y-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'التعليمات الأساسية (System Prompt)' : 'AI System Prompt'}
                  </label>
                  <span
                    className="text-[10px] font-mono tabular-nums"
                    style={{ color: promptOverLimit ? 'var(--ar-danger)' : 'var(--ar-text-muted)' }}
                  >
                    {promptWords.toLocaleString()} / {effectiveMaxPromptWords.toLocaleString()} {isAr ? 'كلمة' : 'words'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-mono tabular-nums" style={{ color: atActionLimit ? 'var(--ar-danger)' : 'var(--ar-text-muted)' }}>
                    {customActions.length} / {maxActions} {isAr ? 'إجراء' : 'actions'}
                  </span>
                  <button
                    type="button"
                    disabled={atActionLimit}
                    onClick={handleAddEmptyAction}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
                    title={
                      atActionLimit
                        ? isAr
                          ? `تم الوصول للحد الأقصى في باقة ${planName} (${maxActions})`
                          : `Plan limit reached (${maxActions} on ${planName})`
                        : undefined
                    }
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {isAr ? 'إضافة إجراء' : 'Add Action'}
                  </button>
                </div>
              </div>

              {promptOverLimit && (
                <div
                  className="rounded-lg border px-3 py-2 text-[11px]"
                  style={{
                    backgroundColor: 'var(--ar-warning-soft)',
                    borderColor: 'var(--ar-warning)',
                    color: 'var(--ar-text)',
                  }}
                >
                  {isAr
                    ? `النص الحالي (${promptWords.toLocaleString()} كلمة) يتجاوز حد باقة ${planName} (${effectiveMaxPromptWords.toLocaleString()} كلمة). تم الحفاظ على النص كاملاً دون قص، ولا يمكن زيادته عن طوله الحالي.`
                    : `Current prompt (${promptWords.toLocaleString()} words) exceeds the ${planName} plan limit (${effectiveMaxPromptWords.toLocaleString()} words). Existing text is preserved without truncation, and further expansion is blocked.`}
                </div>
              )}

              <textarea
                rows={7}
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                dir="auto"
                placeholder={isAr ? 'عرّف شخصية الوكيل ونبرته وقواعد الإجابة...' : 'Define agent identity, tone, rules, and restrictions...'}
                className="w-full px-3 py-2.5 rounded-lg border text-xs leading-relaxed"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: promptOverLimit ? 'var(--ar-warning)' : 'var(--ar-border)', color: 'var(--ar-text)' }}
              />
            </div>

            {/* 3. Completely Empty & Customizable Actions */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'الإجراءات المخصصة للوكيل (Actions)' : 'Custom Actions'}
                </h4>
                <span className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? `حسب باقة ${planName}: حتى ${maxActions} إجراء`
                    : `${planName} limit: up to ${maxActions} actions`}
                </span>
              </div>

              {customActions.length === 0 ? (
                <div
                  className="rounded-lg border border-dashed p-5 text-center space-y-1.5"
                  style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-bg)' }}
                >
                  <p className="text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'لا توجد إجراءات مضافة بعد' : 'No actions configured yet'}
                  </p>
                  <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr
                      ? 'اضغط على زر "إضافة إجراء" بجانب الـ System Prompt لإنشاء إجراء فارغ ومخصص بالكامل.'
                      : 'Click "Add Action" next to the AI System Prompt to create a blank, independently customizable action.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {customActions.map((act, idx) => {
                    const expanded = Boolean(expandedActionIds[act.id]);
                    const err = actionErrors[act.id];
                    return (
                      <div
                        key={act.id}
                        className="rounded-lg border overflow-hidden"
                        style={{
                          backgroundColor: 'var(--ar-bg)',
                          borderColor: err ? 'var(--ar-danger)' : 'var(--ar-border)',
                        }}
                      >
                        <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <input
                              type="checkbox"
                              checked={act.enabled}
                              onChange={() => toggleCustomActionEnabled(act)}
                              aria-label={isAr ? 'تفعيل الإجراء' : 'Enable action'}
                              className="cursor-pointer shrink-0"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedActionIds((prev) => ({ ...prev, [act.id]: !expanded }))
                              }
                              className="text-start min-w-0 flex-1 cursor-pointer"
                            >
                              <div className="text-xs font-medium truncate" style={{ color: act.name.trim() ? 'var(--ar-text)' : 'var(--ar-text-muted)' }}>
                                {act.name.trim() || (isAr ? `إجراء جديد #${idx + 1} (فارغ)` : `Untitled Action #${idx + 1}`)}
                              </div>
                              {(act.actionType || act.description) && (
                                <div className="text-[10px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                                  {act.actionType ? `${act.actionType}` : ''}
                                  {act.actionType && act.description ? ' · ' : ''}
                                  {act.description}
                                </div>
                              )}
                            </button>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveCustomAction(idx, -1)}
                              className="p-1 rounded border cursor-pointer disabled:opacity-35"
                              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                              aria-label={isAr ? 'تحريك لأعلى' : 'Move up'}
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === customActions.length - 1}
                              onClick={() => moveCustomAction(idx, 1)}
                              className="p-1 rounded border cursor-pointer disabled:opacity-35"
                              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                              aria-label={isAr ? 'تحريك لأسفل' : 'Move down'}
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedActionIds((prev) => ({ ...prev, [act.id]: !expanded }))
                              }
                              className="p-1 rounded border cursor-pointer"
                              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                              aria-label={expanded ? 'Collapse' : 'Edit'}
                            >
                              {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteCustomAction(act.id)}
                              className="p-1 rounded border cursor-pointer"
                              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-danger)' }}
                              aria-label={isAr ? 'حذف الإجراء' : 'Delete action'}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>

                        {err && (
                          <div className="px-3 pb-2 text-[11px]" style={{ color: 'var(--ar-danger)' }}>
                            {err}
                          </div>
                        )}

                        {expanded && (
                          <div
                            className="p-3 border-t space-y-2.5"
                            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border-subtle)' }}
                          >
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                              <div>
                                <label className="block text-[10px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                                  {isAr ? 'اسم الإجراء *' : 'Action Name *'}
                                </label>
                                <input
                                  value={act.name}
                                  onChange={(e) => updateCustomAction(act.id, { name: e.target.value })}
                                  dir="auto"
                                  placeholder={isAr ? 'أدخل اسم الإجراء...' : 'Enter action name...'}
                                  className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
                                  style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                                />
                              </div>
                              <div>
                                <label className="block text-[10px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                                  {isAr ? 'ربط بأداة داخلية (اختياري)' : 'Linked Backend Action (optional)'}
                                </label>
                                <select
                                  value={act.actionType || ''}
                                  onChange={(e) => updateCustomAction(act.id, { actionType: e.target.value })}
                                  className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
                                  style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                                >
                                  <option value="">{isAr ? 'بدون ربط (تعليمات مخصصة فقط)' : 'None (custom instructions only)'}</option>
                                  {actions.map((reg) => (
                                    <option key={reg.id} value={reg.id} disabled={!reg.available}>
                                      {reg.displayName} ({reg.id}){!reg.available ? ' - unavailable' : ''}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                              <div>
                                <label className="block text-[10px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                                  {isAr ? 'وصف مختصر' : 'Description'}
                                </label>
                                <input
                                  value={act.description}
                                  onChange={(e) => updateCustomAction(act.id, { description: e.target.value })}
                                  dir="auto"
                                  placeholder={isAr ? 'ماذا يفعل هذا الإجراء؟' : 'What does this action do?'}
                                  className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
                                  style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                                />
                              </div>
                              <div>
                                <label className="block text-[10px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                                  {isAr ? 'شرط التشغيل (Trigger)' : 'Trigger Condition'}
                                </label>
                                <input
                                  value={act.triggerCondition || ''}
                                  onChange={(e) => updateCustomAction(act.id, { triggerCondition: e.target.value })}
                                  dir="auto"
                                  placeholder={isAr ? 'متى يجب تنفيذ هذا الإجراء؟' : 'When should this action run?'}
                                  className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
                                  style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                                />
                              </div>
                            </div>

                            <div>
                              <label className="block text-[10px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                                {isAr ? 'تعليمات التنفيذ * (مطلوبة إذا لم يتم الربط بأداة)' : 'Instructions * (required if no backend action is linked)'}
                              </label>
                              <textarea
                                rows={3}
                                value={act.instructions || ''}
                                onChange={(e) => updateCustomAction(act.id, { instructions: e.target.value })}
                                dir="auto"
                                placeholder={isAr ? 'اكتب تعليمات واضحة للوكيل عند تنفيذ هذا الإجراء...' : 'Write clear instructions for the AI when running this action...'}
                                className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
                                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 4. Conversation Settings + Platform & Channel Controls */}
            <div className="border-t pt-4 space-y-4" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'إعدادات المحادثة والمنصات المفعّلة' : 'Conversation Settings & Platform Controls'}
                </h4>
                <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                  <input
                    type="checkbox"
                    checked={runtime.autoReplyEnabled}
                    onChange={(e) => setRuntime((prev) => ({ ...prev, autoReplyEnabled: e.target.checked }))}
                  />
                  {isAr ? 'تفعيل الرد التلقائي على الرسائل الواردة' : 'Auto-reply to live incoming messages'}
                </label>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2.5 rounded-lg border p-3" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-bg)' }}>
                  <div className="text-[11px] font-semibold" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'المنصات والقنوات التي يعمل عليها الوكيل' : 'Enabled Platforms & Channels'}
                  </div>

                  {/* WhatsApp + Nested Private / Groups */}
                  <div className="space-y-1.5">
                    <label className="flex items-center gap-2 text-xs font-medium cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                      <input
                        type="checkbox"
                        checked={whatsAppAnyEnabled}
                        onChange={(e) => toggleWhatsAppMaster(e.target.checked)}
                      />
                      WhatsApp
                    </label>
                    <div className="ps-6 space-y-1.5">
                      <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text-secondary)' }}>
                        <input
                          type="checkbox"
                          checked={whatsAppPrivateEnabled}
                          onChange={() => toggleChannel('whatsapp_private')}
                        />
                        {isAr ? 'المحادثات الخاصة (Private Conversations)' : 'Private Conversations'}
                      </label>
                      <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text-secondary)' }}>
                        <input
                          type="checkbox"
                          checked={whatsAppGroupEnabled}
                          onChange={() => toggleChannel('whatsapp_group')}
                        />
                        {isAr ? 'مجموعات واتساب (WhatsApp Groups)' : 'WhatsApp Groups'}
                      </label>
                    </div>
                  </div>

                  <div className="border-t pt-2 space-y-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                    <label className="flex items-center gap-2 text-xs font-medium cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                      <input
                        type="checkbox"
                        checked={runtime.enabledChannels.includes('facebook_messenger')}
                        onChange={() => toggleChannel('facebook_messenger')}
                      />
                      Facebook Messenger
                    </label>
                    <label className="flex items-center gap-2 text-xs font-medium cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                      <input
                        type="checkbox"
                        checked={runtime.enabledChannels.includes('instagram_direct')}
                        onChange={() => toggleChannel('instagram_direct')}
                      />
                      Instagram
                    </label>
                    <div>
                      <label className="flex items-center gap-2 text-xs font-medium cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                        <input
                          type="checkbox"
                          checked={runtime.enabledChannels.includes('tiktok')}
                          onChange={() => toggleChannel('tiktok')}
                        />
                        TikTok
                      </label>
                      <p className="ps-6 text-[10px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                        {isAr
                          ? 'الرد المباشر على رسائل TikTok يخضع لموافقة TikTok Business Messaging API.'
                          : 'Outbound TikTok direct replies remain subject to TikTok Business Messaging API approval.'}
                      </p>
                    </div>
                    <label className="flex items-center gap-2 text-xs cursor-pointer pt-1" style={{ color: 'var(--ar-text-secondary)' }}>
                      <input
                        type="checkbox"
                        checked={runtime.enabledChannels.includes('crm')}
                        onChange={() => toggleChannel('crm')}
                      />
                      {isAr ? 'صندوق CRM الداخلي' : 'CRM Inbox'}
                    </label>
                  </div>
                </div>

                {/* WhatsApp Group Policy — COMPLETELY HIDDEN unless WhatsApp Groups is enabled */}
                {whatsAppGroupEnabled && (
                  <div className="space-y-2.5 rounded-lg border p-3" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-bg)' }}>
                    <label className="block text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'سياسة مجموعات واتساب (WhatsApp Group Policy)' : 'WhatsApp Group Policy'}
                    </label>
                    <select
                      value={groupPolicy}
                      onChange={(e) => setGroupPolicy(e.target.value as AIAgent['groupPolicy'])}
                      className="w-full px-3 py-2 rounded-lg border text-xs"
                      style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    >
                      <option value="live_reply">{isAr ? 'Live Reply — الرد المباشر على كل رسالة مؤهلة' : 'Live Reply'}</option>
                      <option value="mention_only">{isAr ? 'Mention Only — الرد عند الإشارة فقط' : 'Mention Only'}</option>
                      <option value="direct_question">{isAr ? 'Direct Question — الرد على الأسئلة المباشرة فقط' : 'Direct Question'}</option>
                      <option value="monitor_only">{isAr ? 'Monitor Only — مراقبة فقط دون رد' : 'Monitor Only'}</option>
                      <option value="disabled">{isAr ? 'Disabled — تعطيل كامل في المجموعات' : 'Disabled'}</option>
                    </select>
                    {groupPolicy === 'live_reply' && (
                      <div
                        className="mt-2 p-3 rounded-lg border space-y-2.5"
                        style={{
                          backgroundColor: 'var(--ar-surface-muted)',
                          borderColor: 'var(--ar-primary)',
                        }}
                      >
                        <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text)' }}>
                          {isAr
                            ? 'يتم التعامل مع كل رسالة واردة في المجموعة كموجهة للوكيل والرد عليها تلقائياً ضمن حدود الحماية أدناه.'
                            : 'Treat every incoming group message as addressed to the AI and automatically respond to each eligible message.'}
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
                )}
              </div>
            </div>

            {/* 5. Human Handover Configuration (Multi-Rule Input, max 500 words) */}
            <div className="border-t pt-4 space-y-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'إعدادات التحويل لموظف بشري (Human Handover)' : 'Human Handover Configuration'}
                </h4>
                <span
                  className="text-[10px] font-mono"
                  style={{ color: handoverOverLimit ? 'var(--ar-danger)' : handoverWordsRemaining < 50 ? 'var(--ar-warning)' : 'var(--ar-text-muted)' }}
                >
                  {isAr
                    ? `${handoverWordsUsed} / ${MAX_HANDOFF_RULES_WORDS} كلمة (${handoverWordsRemaining} متبقية)`
                    : `${handoverWordsUsed} / ${MAX_HANDOFF_RULES_WORDS} words (${handoverWordsRemaining} remaining)`}
                </span>
              </div>

              <div className="space-y-2">
                <div className="flex gap-2">
                  <input
                    value={newRuleText}
                    onChange={(e) => {
                      setNewRuleText(e.target.value);
                      if (ruleError) setRuleError('');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddRule();
                      }
                    }}
                    dir="auto"
                    placeholder={
                      isAr
                        ? 'اكتب قاعدة تحويل ثم اضغط Enter لإضافتها...'
                        : 'Type a handover rule and press Enter to add...'
                    }
                    className="flex-1 px-3 py-2 rounded-lg border text-xs"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                  <button
                    type="button"
                    onClick={handleAddRule}
                    disabled={!newRuleText.trim() || handoverWordsRemaining === 0}
                    className="px-3 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {isAr ? 'إضافة' : 'Add'}
                  </button>
                </div>

                {ruleError && (
                  <p className="text-[11px]" style={{ color: 'var(--ar-danger)' }}>
                    {ruleError}
                  </p>
                )}

                {handoffRulesList.length === 0 ? (
                  <div
                    className="rounded-lg border border-dashed p-3 text-[11px]"
                    style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)', backgroundColor: 'var(--ar-bg)' }}
                  >
                    {isAr
                      ? 'لا توجد قواعد تحويل مضافة. اكتب أي شرط (مثل: "عند طلب استرداد المبلغ") واضغط Enter.'
                      : 'No handover rules added yet. Type a condition (e.g., "When customer asks for a refund") and press Enter.'}
                  </div>
                ) : (
                  <ul className="space-y-1.5">
                    {handoffRulesList.map((rule, idx) => (
                      <li
                        key={`${idx}-${rule.slice(0, 12)}`}
                        className="rounded-lg border px-3 py-2 flex items-start justify-between gap-2 text-xs"
                        style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)' }}
                      >
                        {editingRuleIdx === idx ? (
                          <div className="flex-1 flex gap-2">
                            <input
                              value={editingRuleText}
                              onChange={(e) => setEditingRuleText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleSaveRuleEdit(idx);
                                } else if (e.key === 'Escape') {
                                  setEditingRuleIdx(null);
                                  setEditingRuleText('');
                                  setRuleError('');
                                }
                              }}
                              dir="auto"
                              className="flex-1 px-2 py-1 rounded border text-xs"
                              style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                              autoFocus
                            />
                            <button
                              type="button"
                              onClick={() => handleSaveRuleEdit(idx)}
                              className="px-2 py-1 rounded text-[11px] font-medium cursor-pointer"
                              style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
                            >
                              {isAr ? 'حفظ' : 'Save'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingRuleIdx(null);
                                setEditingRuleText('');
                                setRuleError('');
                              }}
                              className="p-1 rounded border cursor-pointer"
                              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                              aria-label="Cancel edit"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <span className="flex-1 leading-relaxed" dir="auto" style={{ color: 'var(--ar-text)' }}>
                              <span className="font-mono text-[10px] me-2" style={{ color: 'var(--ar-text-muted)' }}>
                                {idx + 1}.
                              </span>
                              {rule}
                            </span>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingRuleIdx(idx);
                                  setEditingRuleText(rule);
                                  setRuleError('');
                                }}
                                className="p-1 rounded border cursor-pointer"
                                style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                                aria-label={isAr ? 'تعديل القاعدة' : 'Edit rule'}
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteRule(idx)}
                                className="p-1 rounded border cursor-pointer"
                                style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-danger)' }}
                                aria-label={isAr ? 'حذف القاعدة' : 'Remove rule'}
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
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
                      setRuntime((prev) => ({
                        ...prev,
                        resumeAfterMinutes: e.target.value === '' ? undefined : Number(e.target.value),
                      }))
                    }
                    className="w-20 px-2 py-1 rounded border text-xs font-mono"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                </div>
              </div>
            </div>

            {/* 6. Authorized Knowledge Base Documents */}
            <div className="border-t pt-4 space-y-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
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
          </div>

          {/* Live Sandbox */}
          <form
            onSubmit={handleRunSandbox}
            className="rounded-xl border p-4 space-y-3"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h4 className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'اختبار حي للمحرك (Live Sandbox)' : 'Live AI Engine Sandbox'}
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
                {isAr ? 'يستدعي نفس خط المعالجة الفعلي بدون إرسال رسائل خارجية' : 'Runs real pipeline without sending external messages'}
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
                      ? `انتهت مهلة انتظار ردّ مزود الذكاء الاصطناعي. غالباً يحدث ذلك بسبب كِبر حجم التعليمات (${promptWords.toLocaleString()} كلمة) مع ${customActions.filter((a) => a.enabled).length} إجراء مفعّل أو بطء استجابة الموديل/البروكسي. جرّب تعطيل الإجراءات غير الضرورية أو اختيار موديل أسرع.`
                      : `The AI provider took too long to respond. Large payloads (${promptWords.toLocaleString()} prompt words + ${customActions.filter((a) => a.enabled).length} enabled actions) or slow relay proxies can exceed the request limit. Try disabling unused actions or selecting a faster model.`}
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
        </div>
      )}
    </div>
  );
}
