import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  Bot,
  KeyRound,
  Plus,
  Settings2,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AIActionDefinitionPublic,
  AIActionExecutionRecord,
  AIAgent,
  AIExecutionLogRecord,
  AIProviderConfig,
  AIProviderRecordPublic,
  GroupLiveReplyJob,
  GroupLiveReplyLogRecord,
  KnowledgeDocument,
  Tenant,
} from '../types.ts';
import { api } from '../lib/api.ts';
import { formatRelativeTime } from '../lib/format.ts';
import type { Lang } from '../lib/i18n.ts';
import { AIProvidersTab } from './ai/AIProvidersTab.tsx';
import { AIAgentsTab } from './ai/AIAgentsTab.tsx';
import { AIActionsTab } from './ai/AIActionsTab.tsx';
import { AIExecutionLogsTab } from './ai/AIExecutionLogsTab.tsx';

interface AISettingsPanelProps {
  tenant: Tenant;
  providers: AIProviderConfig[];
  agents: AIAgent[];
  knowledgeDocs: KnowledgeDocument[];
  lang: Lang;
  onJumpToPlans: () => void;
  onCreateProvider: (body: Partial<AIProviderConfig>) => Promise<void>;
  onDeleteProvider: (id: string) => Promise<void>;
  onCreateAgent: (body: Partial<AIAgent>) => Promise<AIAgent>;
  onUpdateAgent: (id: string, body: Partial<AIAgent>) => Promise<void>;
  onDeleteAgent: (id: string) => Promise<void>;
  onCreateDoc: (body: Partial<KnowledgeDocument>) => Promise<void>;
  onDeleteDoc: (id: string) => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

type AITab = 'providers' | 'agents' | 'knowledge' | 'actions' | 'conversation' | 'logs';

export function AISettingsPanel({
  tenant,
  agents,
  knowledgeDocs,
  lang,
  onCreateAgent,
  onUpdateAgent,
  onDeleteAgent,
  onCreateDoc,
  onDeleteDoc,
  onToast,
}: AISettingsPanelProps) {
  const isAr = lang === 'ar';
  const [subTab, setSubTab] = useState<AITab>('providers');

  const [v2Providers, setV2Providers] = useState<AIProviderRecordPublic[]>([]);
  const [v2Actions, setV2Actions] = useState<AIActionDefinitionPublic[]>([]);
  const [v2ActionExecs, setV2ActionExecs] = useState<AIActionExecutionRecord[]>([]);
  const [v2Logs, setV2Logs] = useState<AIExecutionLogRecord[]>([]);
  const [groupLiveLogs, setGroupLiveLogs] = useState<GroupLiveReplyLogRecord[]>([]);
  const [groupLiveJobs, setGroupLiveJobs] = useState<GroupLiveReplyJob[]>([]);
  const [legacyBackup, setLegacyBackup] = useState<unknown>(null);
  const [loadingV2, setLoadingV2] = useState(false);

  // Knowledge modal
  const [showAddDoc, setShowAddDoc] = useState(false);
  const [docName, setDocName] = useState('');
  const [docType, setDocType] = useState<KnowledgeDocument['sourceType']>('FAQ');
  const [docContent, setDocContent] = useState('');

  const refreshAllV2 = useCallback(async () => {
    setLoadingV2(true);
    try {
      const [pRes, aRes, eRes, lRes, glRes, gjRes] = await Promise.all([
        api.getAIv2Providers(tenant.id).catch(() => ({ providers: [] })),
        api.getAIv2Actions(tenant.id).catch(() => ({ actions: [] })),
        api.getAIv2ActionExecutions(tenant.id).catch(() => ({ executions: [] })),
        api.getAIv2ExecutionLogs(tenant.id).catch(() => ({ logs: [], legacyBackup: null })),
        api.getGroupLiveReplyLogs(tenant.id).catch(() => ({ logs: [] })),
        api.getGroupLiveReplyJobs(tenant.id).catch(() => ({ jobs: [] })),
      ]);
      setV2Providers(pRes.providers || []);
      setV2Actions(aRes.actions || []);
      setV2ActionExecs(eRes.executions || []);
      setV2Logs(lRes.logs || []);
      setGroupLiveLogs(glRes.logs || []);
      setGroupLiveJobs(gjRes.jobs || []);
      setLegacyBackup(lRes.legacyBackup || null);
    } finally {
      setLoadingV2(false);
    }
  }, [tenant.id]);

  const handleProcessDueGroupJobs = useCallback(async () => {
    try {
      const res = await api.processDueGroupLiveReplyJobs(tenant.id);
      await refreshAllV2();
      onToast(
        isAr
          ? `تمت معالجة ${res.summary.processed} مهام (مكتمل: ${res.summary.completed}، مؤجل: ${res.summary.deferred})`
          : `Processed ${res.summary.processed} group job(s) (completed: ${res.summary.completed}, deferred: ${res.summary.deferred})`,
        'ok'
      );
    } catch (err) {
      onToast((err as Error).message, 'err');
    }
  }, [tenant.id, refreshAllV2, onToast, isAr]);

  useEffect(() => {
    void refreshAllV2();
  }, [refreshAllV2]);

  useEffect(() => {
    if (!showAddDoc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowAddDoc(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showAddDoc]);

  async function handleAddKnowledge(e: React.FormEvent) {
    e.preventDefault();
    if (!docName.trim() || !docContent.trim()) return;
    await onCreateDoc({ name: docName.trim(), sourceType: docType, content: docContent.trim() });
    setDocName('');
    setDocContent('');
    setShowAddDoc(false);
  }

  const tabs: Array<{ id: AITab; label: string; icon: React.ReactNode }> = [
    { id: 'providers', label: isAr ? 'المزودون والموديلات' : 'Providers & Models', icon: <KeyRound className="w-3.5 h-3.5" /> },
    { id: 'agents', label: isAr ? 'الوكلاء' : 'AI Agents', icon: <Bot className="w-3.5 h-3.5" /> },
    { id: 'knowledge', label: isAr ? `قاعدة المعرفة (${knowledgeDocs.length})` : `Knowledge Base (${knowledgeDocs.length})`, icon: <BookOpen className="w-3.5 h-3.5" /> },
    { id: 'actions', label: isAr ? 'الإجراءات' : 'Actions', icon: <Wrench className="w-3.5 h-3.5" /> },
    { id: 'conversation', label: isAr ? 'إعدادات المحادثة' : 'Conversation Settings', icon: <Settings2 className="w-3.5 h-3.5" /> },
    { id: 'logs', label: isAr ? `السجلات (${v2Logs.length})` : `Execution Logs (${v2Logs.length})`, icon: <Activity className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="space-y-4">
      <div
        className="flex flex-wrap items-center gap-1 p-1 rounded-xl border"
        style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
      >
        {tabs.map((t) => {
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              style={
                active
                  ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                  : { color: 'var(--ar-text-muted)' }
              }
            >
              {t.icon}
              {t.label}
            </button>
          );
        })}
      </div>

      {subTab === 'providers' && (
        <AIProvidersTab
          tenantId={tenant.id}
          providers={v2Providers}
          loading={loadingV2}
          lang={lang}
          onRefresh={refreshAllV2}
          onToast={onToast}
        />
      )}

      {subTab === 'agents' && (
        <AIAgentsTab
          mode="agents"
          tenantId={tenant.id}
          agents={agents}
          providers={v2Providers}
          actions={v2Actions}
          knowledgeDocs={knowledgeDocs}
          lang={lang}
          onCreateAgent={onCreateAgent}
          onUpdateAgent={onUpdateAgent}
          onDeleteAgent={onDeleteAgent}
          onToast={onToast}
        />
      )}

      {subTab === 'conversation' && (
        <AIAgentsTab
          mode="conversation"
          tenantId={tenant.id}
          agents={agents}
          providers={v2Providers}
          actions={v2Actions}
          knowledgeDocs={knowledgeDocs}
          lang={lang}
          onCreateAgent={onCreateAgent}
          onUpdateAgent={onUpdateAgent}
          onDeleteAgent={onDeleteAgent}
          onToast={onToast}
        />
      )}

      {subTab === 'knowledge' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'قاعدة المعرفة (RAG للمنشأة)' : 'Business Knowledge Base'}
              </h3>
              <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'يدعم البحث العربي والإنجليزي ويتخطى التحيات العادية تلقائياً لتسريع الردود.'
                  : 'Arabic & English chunk retrieval that automatically skips casual greetings for speed.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAddDoc(true)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
            >
              <Plus className="w-3.5 h-3.5" />
              {isAr ? 'إضافة مستند' : 'Add Document'}
            </button>
          </div>

          {knowledgeDocs.length === 0 ? (
            <div
              className="rounded-xl border p-8 text-center text-xs"
              style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
            >
              {isAr ? 'لا توجد مستندات بعد.' : 'No knowledge documents yet.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {knowledgeDocs.map((doc) => (
                <div
                  key={doc.id}
                  className="rounded-xl border p-4 space-y-2"
                  style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-xs truncate" style={{ color: 'var(--ar-text)' }}>
                        {doc.name}
                      </div>
                      <div className="text-[10px] font-mono mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                        {doc.sourceType} · {doc.chunksCount} chunks · {formatRelativeTime(doc.updatedAt)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onDeleteDoc(doc.id)}
                      className="p-1.5 rounded-lg border cursor-pointer"
                      style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-danger)' }}
                      aria-label="Delete document"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-[11px] line-clamp-3 whitespace-pre-wrap" dir="auto" style={{ color: 'var(--ar-text-secondary)' }}>
                    {doc.content}
                  </p>
                </div>
              ))}
            </div>
          )}

          {showAddDoc && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
              <form
                onSubmit={handleAddKnowledge}
                className="w-full max-w-lg rounded-xl border p-4 space-y-3"
                style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
              >
                <div className="flex items-center justify-between">
                  <h4 className="font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'إضافة مستند لقاعدة المعرفة' : 'Add Knowledge Document'}
                  </h4>
                  <button type="button" onClick={() => setShowAddDoc(false)} className="cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    value={docName}
                    onChange={(e) => setDocName(e.target.value)}
                    required
                    placeholder={isAr ? 'اسم المستند' : 'Document name'}
                    className="sm:col-span-2 px-3 py-2 rounded-lg border text-xs"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  />
                  <select
                    value={docType}
                    onChange={(e) => setDocType(e.target.value as KnowledgeDocument['sourceType'])}
                    className="px-3 py-2 rounded-lg border text-xs"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  >
                    <option value="FAQ">FAQ</option>
                    <option value="Document">Document</option>
                    <option value="Website">Website</option>
                  </select>
                </div>
                <textarea
                  rows={6}
                  required
                  value={docContent}
                  onChange={(e) => setDocContent(e.target.value)}
                  dir="auto"
                  placeholder={isAr ? 'أدخل الأسعار، السياسات، الأسئلة الشائعة...' : 'Paste pricing, FAQs, policies, or product facts...'}
                  className="w-full px-3 py-2 rounded-lg border text-xs"
                  style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddDoc(false)}
                    className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
                    style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
                  >
                    {isAr ? 'إلغاء' : 'Cancel'}
                  </button>
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                    style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
                  >
                    {isAr ? 'حفظ المستند' : 'Save Document'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {subTab === 'actions' && (
        <AIActionsTab
          tenantId={tenant.id}
          actions={v2Actions}
          executions={v2ActionExecs}
          loading={loadingV2}
          lang={lang}
          onRefresh={refreshAllV2}
          onToast={onToast}
        />
      )}

      {subTab === 'logs' && (
        <AIExecutionLogsTab
          logs={v2Logs}
          groupLiveLogs={groupLiveLogs}
          groupLiveJobs={groupLiveJobs}
          legacyBackup={legacyBackup}
          loading={loadingV2}
          lang={lang}
          onRefresh={refreshAllV2}
          onProcessDueGroupJobs={handleProcessDueGroupJobs}
        />
      )}
    </div>
  );
}
