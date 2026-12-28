import { useEffect, useState } from 'react';
import { BookOpen, Bot, Loader2, Play, Plus, Trash2, X } from 'lucide-react';
import type { AIAgent, KnowledgeDocument } from '../types.ts';
import { api } from '../lib/api.ts';
import { formatRelativeTime, isArabicText } from '../lib/format.ts';

interface AIAgentsPageProps {
  tenantId: string;
  agents: AIAgent[];
  knowledgeDocs: KnowledgeDocument[];
  onUpdateAgent: (id: string, body: Partial<AIAgent>) => Promise<void>;
  onCreateDoc: (body: Partial<KnowledgeDocument>) => Promise<void>;
  onDeleteDoc: (id: string) => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function AIAgentsPage({
  tenantId,
  agents,
  knowledgeDocs,
  onUpdateAgent,
  onCreateDoc,
  onDeleteDoc,
  onToast,
}: AIAgentsPageProps) {
  const [selectedId, setSelectedId] = useState(agents[0]?.id || '');
  const [tab, setTab] = useState<'config' | 'knowledge' | 'sandbox'>('config');

  const active = agents.find((a) => a.id === selectedId) || agents[0] || null;

  const [systemPrompt, setSystemPrompt] = useState(active?.systemPrompt || '');
  const [handoffRules, setHandoffRules] = useState(active?.handoffRules || '');
  const [language, setLanguage] = useState<AIAgent['responseLanguage']>(active?.responseLanguage || 'Auto (Match Customer)');
  const [threshold, setThreshold] = useState(active?.confidenceThreshold ?? 0.78);
  const [groupPolicy, setGroupPolicy] = useState<AIAgent['groupPolicy']>(active?.groupPolicy || 'mention_only');
  const [saving, setSaving] = useState(false);

  const [showAddDoc, setShowAddDoc] = useState(false);
  const [docName, setDocName] = useState('');
  const [docType, setDocType] = useState<KnowledgeDocument['sourceType']>('FAQ');
  const [docContent, setDocContent] = useState('');

  const [testInput, setTestInput] = useState('كم سعر باقة Growth؟ وهل تدعم ربط قاعدة المعرفة؟');
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState('');
  const [testResult, setTestResult] = useState<{
    reply: string;
    intent: string;
    confidence: number;
    shouldHandoff: boolean;
    matchedSources: string[];
  } | null>(null);

  useEffect(() => {
    if (!active) return;
    setSystemPrompt(active.systemPrompt);
    setHandoffRules(active.handoffRules);
    setLanguage(active.responseLanguage);
    setThreshold(active.confidenceThreshold);
    setGroupPolicy(active.groupPolicy);
    setTestResult(null);
    setTestError('');
  }, [active?.id, tenantId]);

  async function handleSaveConfig() {
    if (!active) return;
    setSaving(true);
    try {
      await onUpdateAgent(active.id, {
        systemPrompt,
        handoffRules,
        responseLanguage: language,
        confidenceThreshold: threshold,
        groupPolicy,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleRunSandbox(e: React.FormEvent) {
    e.preventDefault();
    if (!active || !testInput.trim()) return;
    setTesting(true);
    setTestError('');
    try {
      const res = await api.testAgent(tenantId, active.id, testInput.trim());
      setTestResult(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Test failed.';
      setTestError(msg);
      onToast(msg, 'err');
    } finally {
      setTesting(false);
    }
  }

  async function handleAddKnowledge(e: React.FormEvent) {
    e.preventDefault();
    if (!docName.trim() || !docContent.trim()) return;
    await onCreateDoc({ name: docName.trim(), sourceType: docType, content: docContent.trim() });
    setDocName('');
    setDocContent('');
    setShowAddDoc(false);
  }

  return (
    <div className="h-full flex flex-col lg:flex-row overflow-hidden">
      {/* Agents List */}
      <div
        className="w-full lg:w-[290px] shrink-0 border-b lg:border-b-0 lg:border-e flex flex-col max-h-[220px] lg:max-h-full"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="p-4 border-b" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <h2 className="font-display font-semibold text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            AI Agents ({agents.length})
          </h2>
        </div>
        <div className="flex-1 overflow-y-auto divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          {agents.map((ag) => (
            <button
              key={ag.id}
              onClick={() => setSelectedId(ag.id)}
              className="w-full text-start p-4 transition-colors cursor-pointer"
              style={{ backgroundColor: ag.id === active?.id ? 'var(--ar-primary-soft)' : undefined }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[13px] truncate" style={{ color: 'var(--ar-text)' }}>
                  {ag.name}
                </span>
                <span
                  className="text-[11px] font-medium shrink-0"
                  style={{ color: ag.status === 'active' ? 'var(--ar-success)' : 'var(--ar-text-muted)' }}
                >
                  {ag.status}
                </span>
              </div>
              <div className="text-[11px] font-mono mt-1 tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                {ag.model} · {ag.totalRuns} runs
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Main Agent Workspace */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden" style={{ backgroundColor: 'var(--ar-bg)' }}>
        {!active ? (
          <div className="flex-1 flex items-center justify-center text-sm" style={{ color: 'var(--ar-text-muted)' }}>
            No AI Agents configured.
          </div>
        ) : (
          <>
            <div
              className="px-5 py-4 border-b flex flex-wrap items-center justify-between gap-3 shrink-0"
              style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
                  style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                >
                  <Bot className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-display font-semibold text-base truncate" style={{ color: 'var(--ar-text)' }}>
                    {active.name}
                  </h3>
                  <p className="text-xs truncate" style={{ color: 'var(--ar-text-muted)' }}>
                    {active.provider} · {active.model} · {active.resolutionRate}% resolution · {active.handoffs} handoffs
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 p-0.5 rounded-lg" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                {(
                  [
                    ['config', 'Configuration'],
                    ['knowledge', `Knowledge Base (${knowledgeDocs.length})`],
                    ['sandbox', 'Test Sandbox'],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    onClick={() => setTab(k)}
                    className="px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer"
                    style={
                      tab === k
                        ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                        : { color: 'var(--ar-text-muted)' }
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 sm:p-6">
              {tab === 'config' && (
                <div className="max-w-3xl space-y-5">
                  <div className="ar-surface rounded-xl p-5 space-y-4">
                    <div>
                      <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--ar-text-secondary)' }}>
                        System Prompt & Behavior
                      </label>
                      <textarea
                        rows={5}
                        value={systemPrompt}
                        onChange={(e) => setSystemPrompt(e.target.value)}
                        className="ar-input w-full rounded-lg px-3.5 py-2.5 text-sm leading-relaxed"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--ar-text-secondary)' }}>
                          Response Language
                        </label>
                        <select
                          value={language}
                          onChange={(e) => setLanguage(e.target.value as AIAgent['responseLanguage'])}
                          className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                        >
                          <option>Auto (Match Customer)</option>
                          <option>Arabic</option>
                          <option>English</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--ar-text-secondary)' }}>
                          Group AI Policy
                        </label>
                        <select
                          value={groupPolicy}
                          onChange={(e) => setGroupPolicy(e.target.value as AIAgent['groupPolicy'])}
                          className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                        >
                          <option value="disabled">Disabled</option>
                          <option value="monitor_only">Monitor Only</option>
                          <option value="mention_only">Mention Only</option>
                          <option value="direct_question">Direct Question</option>
                          <option value="live_reply">Live Reply</option>
                        </select>
                        {groupPolicy === 'live_reply' && (
                          <p className="mt-1.5 text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                            Treat every incoming group message as addressed to the AI and automatically respond to each eligible message.
                          </p>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-xs mb-1.5">
                        <label className="font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                          Confidence Threshold for Auto-Reply
                        </label>
                        <span className="font-mono tabular-nums" style={{ color: 'var(--ar-text)' }}>
                          {Math.round(threshold * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.5}
                        max={0.95}
                        step={0.01}
                        value={threshold}
                        onChange={(e) => setThreshold(Number(e.target.value))}
                        className="w-full accent-[var(--ar-primary-ink)]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--ar-text-secondary)' }}>
                        Human Handoff Rules
                      </label>
                      <textarea
                        rows={2}
                        value={handoffRules}
                        onChange={(e) => setHandoffRules(e.target.value)}
                        className="ar-input w-full rounded-lg px-3.5 py-2 text-sm"
                      />
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                      <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                        Allowed actions: {active.allowedActions.join(' · ')}
                      </div>
                      <button
                        onClick={handleSaveConfig}
                        disabled={saving}
                        className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
                      >
                        {saving ? 'Saving...' : 'Save Configuration'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'knowledge' && (
                <div className="max-w-3xl space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                        Tenant-Isolated Knowledge Base
                      </h4>
                      <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                        Used directly for grounded replies and sandbox testing.
                      </p>
                    </div>
                    <button
                      onClick={() => setShowAddDoc(true)}
                      className="ar-btn-primary flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Source</span>
                    </button>
                  </div>

                  <div className="space-y-3">
                    {knowledgeDocs.map((doc) => (
                      <div key={doc.id} className="ar-surface rounded-xl p-4 space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <BookOpen className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-primary-ink)' }} />
                            <div className="min-w-0">
                              <div className="font-medium text-sm truncate" style={{ color: 'var(--ar-text)' }}>
                                {doc.name}
                              </div>
                              <div className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                                {doc.sourceType} · {doc.chunksCount} chunks · {doc.processingStatus} · {formatRelativeTime(doc.updatedAt)}
                              </div>
                            </div>
                          </div>
                          <button
                            onClick={() => onDeleteDoc(doc.id)}
                            className="p-1.5 rounded-md opacity-50 hover:opacity-100 cursor-pointer"
                            style={{ color: 'var(--ar-danger)' }}
                            aria-label="Delete document"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                        <p className="text-xs leading-relaxed whitespace-pre-wrap" style={{ color: 'var(--ar-text-secondary)' }}>
                          {doc.content}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {tab === 'sandbox' && (
                <div className="max-w-3xl space-y-4">
                  <form onSubmit={handleRunSandbox} className="ar-surface rounded-xl p-5 space-y-3">
                    <label className="block text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                      Simulate a Customer WhatsApp Message (Live Gemini Test)
                    </label>
                    <textarea
                      rows={3}
                      dir={isArabicText(testInput) ? 'rtl' : 'ltr'}
                      value={testInput}
                      onChange={(e) => setTestInput(e.target.value)}
                      className="ar-input w-full rounded-lg px-3.5 py-2.5 text-sm"
                    />
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={testing || !testInput.trim()}
                        className="ar-btn-primary flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
                      >
                        {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                        <span>{testing ? 'Running...' : 'Run Agent Test'}</span>
                      </button>
                    </div>
                  </form>

                  {testError && (
                    <div className="p-4 rounded-xl text-xs" style={{ backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}>
                      {testError}
                    </div>
                  )}

                  {testResult && (
                    <div className="ar-surface rounded-xl p-5 space-y-3">
                      <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                        <span>Intent: <strong style={{ color: 'var(--ar-text)' }}>{testResult.intent}</strong></span>
                        <span>·</span>
                        <span>Confidence: <strong style={{ color: 'var(--ar-text)' }}>{Math.round(testResult.confidence * 100)}%</strong></span>
                        <span>·</span>
                        <span style={{ color: testResult.shouldHandoff ? 'var(--ar-warning)' : 'var(--ar-success)' }}>
                          {testResult.shouldHandoff ? 'Handoff Recommended' : 'Resolved by AI'}
                        </span>
                      </div>
                      <div
                        dir={isArabicText(testResult.reply) ? 'rtl' : 'ltr'}
                        className="p-4 rounded-lg text-sm leading-relaxed whitespace-pre-wrap"
                        style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text)' }}
                      >
                        {testResult.reply}
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                        Grounded sources: {testResult.matchedSources.join(' · ') || 'None'}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Add Knowledge Source Modal */}
      {showAddDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <form onSubmit={handleAddKnowledge} className="ar-surface rounded-xl w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                Add Knowledge Base Source
              </h3>
              <button type="button" onClick={() => setShowAddDoc(false)} style={{ color: 'var(--ar-text-muted)' }} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Title *</label>
                  <input value={docName} onChange={(e) => setDocName(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-sm" placeholder="e.g. Refund Policy" required />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Type</label>
                  <select value={docType} onChange={(e) => setDocType(e.target.value as KnowledgeDocument['sourceType'])} className="ar-input w-full rounded-lg px-3 py-2 text-sm">
                    <option>FAQ</option>
                    <option>Manual Text</option>
                    <option>URL</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Content *</label>
                <textarea rows={6} value={docContent} onChange={(e) => setDocContent(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-sm" placeholder="Paste FAQs, product specs, pricing rules, or policies..." required />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowAddDoc(false)} className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer">
                Cancel
              </button>
              <button type="submit" className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer">
                Index Document
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
