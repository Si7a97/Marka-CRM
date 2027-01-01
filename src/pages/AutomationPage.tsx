import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  CheckCircle2,
  Copy,
  FolderInput,
  FolderOpen,
  History,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
  Webhook,
  Workflow as WorkflowIcon,
  Zap,
} from 'lucide-react';
import type {
  AIAgent,
  Contact,
  DurableNodeExecutionTrace,
  DurableWorkflowExecution,
  Pipeline,
  RegisteredEventDefinition,
  Tag,
  TeamUser,
  TriggerLibraryCategory,
  WebhookTriggerPublic,
  Workflow,
  WorkflowActionDefinitionPublic,
  WorkflowConnectedAccountSummary,
  WorkflowExecution,
  WorkflowFolder,
  WorkflowGraphDefinition,
  WorkflowNode,
  WorkflowNodeKind,
  WorkflowValidationResult,
  WorkflowVariableField,
  WorkflowVersionSnapshot,
} from '../types.ts';
import { api } from '../lib/api.ts';
import { formatRelativeTime } from '../lib/format.ts';
import type { Lang } from '../lib/i18n.ts';
import { productivityApi } from '../lib/productivityApi.ts';
import { useAutosave } from '../hooks/useAutosave.ts';
import { TriggerLibraryPanel } from '../components/TriggerLibraryPanel.tsx';
import { WebhookTriggersPanel } from '../components/WebhookTriggersPanel.tsx';
import { WorkflowCanvas } from '../components/workflows/WorkflowCanvas.tsx';
import { NodeLibraryPanel } from '../components/workflows/NodeLibraryPanel.tsx';
import { NodeConfigDrawer } from '../components/workflows/NodeConfigDrawer.tsx';
import {
  ExecutionTraceBanner,
  TestRunModal,
  ValidationModal,
  VersionHistoryModal,
} from '../components/workflows/WorkflowModals.tsx';
import {
  type ExplorerLocation,
  WorkflowExplorer,
} from '../components/workflows/WorkflowExplorer.tsx';
import {
  DeleteWorkflowModal,
  MoveWorkflowModal,
  RenameWorkflowModal,
} from '../components/workflows/WorkflowOrganizerSidebar.tsx';
import {
  AutomationTemplatesPanel,
  WorkflowExplainModal,
} from '../components/productivity/AutomationEnhancements.tsx';
import { AutosaveIndicator } from '../components/productivity/AutosaveIndicator.tsx';
import { ContextualTipBanner } from '../components/productivity/ContextualHelp.tsx';
import { SmartEmptyState } from '../components/productivity/SmartEmptyState.tsx';

interface AutomationPageProps {
  tenantId: string;
  workflows: Workflow[];
  executions: WorkflowExecution[];
  tags: Tag[];
  users: TeamUser[];
  pipelines: Pipeline[];
  agents: AIAgent[];
  lang: Lang;
  onCreateWorkflow: (body: Partial<Workflow>) => Promise<void>;
  onUpdateWorkflow: (id: string, body: Partial<Workflow>) => Promise<void>;
  onDuplicateWorkflow: (id: string) => Promise<void>;
  onDeleteWorkflow: (id: string) => Promise<void>;
  onWorkflowChanged?: (wf: Workflow) => void;
  onTestRunWorkflow: (id: string, payload?: Record<string, any>) => Promise<WorkflowExecution>;
  onWorkflowInstalled?: (wf: Workflow) => void;
  onExecutionRetried?: (exec: WorkflowExecution) => void;
  onToast?: (msg: string, tone?: 'ok' | 'err') => void;
}

const EMPTY_GRAPH: WorkflowGraphDefinition = { nodes: [], edges: [], viewport: { x: 40, y: 20, zoom: 0.92 } };

export function AutomationPage({
  tenantId,
  workflows,
  tags,
  users,
  pipelines,
  lang,
  onCreateWorkflow,
  onDuplicateWorkflow,
  onDeleteWorkflow,
  onWorkflowChanged,
  onWorkflowInstalled,
  onToast,
}: AutomationPageProps) {
  const isAr = lang === 'ar';
  const [section, setSection] = useState<'explorer' | 'builder' | 'templates' | 'executions' | 'triggers' | 'webhooks'>('explorer');
  const [selectedWorkflowId, setSelectedWorkflowId] = useState(workflows[0]?.id || '');
  const [explainWorkflowId, setExplainWorkflowId] = useState<string | null>(null);
  const [retryingExecId, setRetryingExecId] = useState<string | null>(null);
  // Workflow folders & organization state
  const [folders, setFolders] = useState<WorkflowFolder[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<ExplorerLocation>('all');
  const [renameTarget, setRenameTarget] = useState<Workflow | null>(null);
  const [moveTarget, setMoveTarget] = useState<Workflow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Workflow | null>(null);

  // Registry & metadata
  const [actions, setActions] = useState<WorkflowActionDefinitionPublic[]>([]);
  const [connectedAccounts, setConnectedAccounts] = useState<WorkflowConnectedAccountSummary[]>([]);
  const [events, setEvents] = useState<RegisteredEventDefinition[]>([]);
  const [triggerCategories, setTriggerCategories] = useState<TriggerLibraryCategory[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookTriggerPublic[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [variables, setVariables] = useState<WorkflowVariableField[]>([]);
  const [durableExecutions, setDurableExecutions] = useState<DurableWorkflowExecution[]>([]);

  // Active graph editor state with Undo/Redo
  const [graph, setGraph] = useState<WorkflowGraphDefinition>(EMPTY_GRAPH);
  const [undoStack, setUndoStack] = useState<WorkflowGraphDefinition[]>([]);
  const [redoStack, setRedoStack] = useState<WorkflowGraphDefinition[]>([]);
  const [versions, setVersions] = useState<WorkflowVersionSnapshot[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [loadingGraph, setLoadingGraph] = useState(false);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [migratedBanner, setMigratedBanner] = useState(false);

  // Modals & visual trace
  const [validationResult, setValidationResult] = useState<WorkflowValidationResult | null>(null);
  const [showTestModal, setShowTestModal] = useState(false);
  const [showVersionsModal, setShowVersionsModal] = useState(false);
  const [activeTrace, setActiveTrace] = useState<DurableWorkflowExecution | null>(null);

  const activeWorkflow = useMemo(
    () => workflows.find((w) => w.id === selectedWorkflowId) || workflows[0] || null,
    [workflows, selectedWorkflowId]
  );

  const selectedNode = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNodeId) || null,
    [graph.nodes, selectedNodeId]
  );

  const traceByNodeId = useMemo(() => {
    const map = new Map<string, DurableNodeExecutionTrace>();
    if (!activeTrace) return map;
    for (const tr of activeTrace.nodeTraces) {
      map.set(tr.nodeId, tr);
    }
    return map;
  }, [activeTrace]);

  const toast = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg((prev) => (prev === msg ? null : prev)), 4000);
  };

  const loadFolders = useCallback(async () => {
    try {
      const res = await api.listWorkflowFolders(tenantId);
      setFolders(res.folders || []);
    } catch {
      // non-fatal
    }
  }, [tenantId]);

  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);

  const handleCreateFolder = async (data: { name: string; description?: string; color?: string; parentId?: string | null }) => {
    const res = await api.createWorkflowFolder(tenantId, data);
    setFolders((prev) => [...prev, res.folder]);
    toast(isAr ? `تم إنشاء المجلد "${res.folder.name}"` : `Created folder "${res.folder.name}"`);
    return res.folder;
  };

  const handleUpdateFolder = async (
    folderId: string,
    data: { name?: string; description?: string | null; color?: string | null; parentId?: string | null }
  ) => {
    const res = await api.updateWorkflowFolder(tenantId, folderId, data);
    setFolders((prev) => prev.map((f) => (f.id === folderId ? res.folder : f)));
    toast(isAr ? `تم تحديث المجلد "${res.folder.name}"` : `Updated folder "${res.folder.name}"`);
  };

  const handleDeleteFolder = async (folderId: string) => {
    const res = await api.deleteWorkflowFolder(tenantId, folderId);
    setFolders((prev) => prev.filter((f) => f.id !== folderId));
    // Reflect workflows moved safely to General (null) without deleting any workflow
    for (const wf of workflows) {
      if (wf.folderId === folderId) {
        onWorkflowChanged?.({ ...wf, folderId: null });
      }
    }
    await loadFolders();
    toast(
      isAr
        ? `تم حذف المجلد "${res.folderName}" ونقل ${res.movedWorkflowsCount} workflow إلى عام.`
        : `Deleted "${res.folderName}" and moved ${res.movedWorkflowsCount} workflow(s) to General.`
    );
  };

  const handleRenameWorkflow = async (workflowId: string, nextName: string) => {
    const res = await api.renameWorkflow(tenantId, workflowId, nextName);
    onWorkflowChanged?.(res.workflow);
    toast(isAr ? `تمت إعادة التسمية إلى "${res.workflow.name}"` : `Renamed to "${res.workflow.name}"`);
  };

  const handleMoveWorkflow = async (workflowId: string, folderId: string | null) => {
    const res = await api.moveWorkflowToFolder(tenantId, workflowId, folderId);
    onWorkflowChanged?.(res.workflow);
    const destName = folderId ? folders.find((f) => f.id === folderId)?.name || 'Folder' : isAr ? 'عام' : 'General';
    toast(isAr ? `تم النقل إلى "${destName}"` : `Moved to "${destName}"`);
  };

  const handleArchiveWorkflow = async (workflowId: string) => {
    const res = await api.archiveWorkflow(tenantId, workflowId);
    onWorkflowChanged?.(res.workflow);
    toast(isAr ? 'تمت أرشفة الـ Workflow.' : 'Workflow archived.');
  };

  const handleRestoreWorkflow = async (workflowId: string) => {
    const res = await api.restoreWorkflow(tenantId, workflowId);
    onWorkflowChanged?.(res.workflow);
    toast(isAr ? 'تمت استعادة الـ Workflow (بحالة متوقف).' : 'Workflow restored (paused).');
  };

  // Load dynamic Actions, Events, Webhooks, Executions, Contacts
  const loadRegistries = useCallback(async () => {
    const [actRes, evRes, whRes, exRes, ctRes] = await Promise.all([
      api.getWorkflowV2Actions(tenantId).catch(() => ({ actions: [], connectedAccounts: [] })),
      api.getAutomationEvents(tenantId).catch(() => ({ events: [], categories: [] })),
      api.getWebhookTriggers(tenantId).catch(() => ({ webhooks: [] })),
      api.getWorkflowV2Executions(tenantId).catch(() => ({ executions: [], migrationBackups: [] })),
      api.getWorkspace(tenantId).catch(() => null),
    ]);
    setActions(actRes.actions || []);
    setConnectedAccounts(actRes.connectedAccounts || []);
    setEvents(evRes.events || []);
    setTriggerCategories(evRes.categories || []);
    setWebhooks(whRes.webhooks || []);
    setDurableExecutions(exRes.executions || []);
    if (ctRes?.contacts) setContacts(ctRes.contacts);
  }, [tenantId]);

  useEffect(() => {
    void loadRegistries();
  }, [loadRegistries]);

  useEffect(() => {
    if (!workflows.find((w) => w.id === selectedWorkflowId)) {
      setSelectedWorkflowId(workflows[0]?.id || '');
    }
  }, [workflows, selectedWorkflowId]);

  // Load active workflow graph + versions
  useEffect(() => {
    if (!activeWorkflow) {
      setGraph(EMPTY_GRAPH);
      setVersions([]);
      return;
    }
    let cancelled = false;
    setLoadingGraph(true);
    setSelectedNodeId(null);
    setActiveTrace(null);
    setUndoStack([]);
    setRedoStack([]);
    api
      .getWorkflowV2Graph(tenantId, activeWorkflow.id)
      .then((res) => {
        if (cancelled) return;
        setGraph(res.graph);
        setVersions(res.versions || []);
        setMigratedBanner(Boolean(res.migrated));
        setDirty(false);
      })
      .catch(() => {
        if (!cancelled) setGraph(activeWorkflow.graph || EMPTY_GRAPH);
      })
      .finally(() => {
        if (!cancelled) setLoadingGraph(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeWorkflow?.id, tenantId]);

  // Load contextual variables for selected node
  useEffect(() => {
    if (!activeWorkflow) return;
    api
      .getWorkflowV2Variables(tenantId, activeWorkflow.id, selectedNodeId || undefined)
      .then((res) => setVariables(res.variables || []))
      .catch(() => {});
  }, [tenantId, activeWorkflow?.id, selectedNodeId, graph.edges.length]);

  const mutateGraph = useCallback(
    (updater: (prev: WorkflowGraphDefinition) => WorkflowGraphDefinition) => {
      setGraph((prev) => {
        const next = updater(prev);
        setUndoStack((u) => [...u.slice(-24), prev]);
        setRedoStack([]);
        setDirty(true);
        return next;
      });
    },
    []
  );

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r, graph]);
    setGraph(prev);
    setDirty(true);
  }, [undoStack, graph]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, graph]);
    setGraph(next);
    setDirty(true);
  }, [redoStack, graph]);

  // Keyboard shortcuts for Undo / Redo (skip when editing text fields)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleUndo, handleRedo]);

  const handleAddControlNode = (
    kind: WorkflowNodeKind,
    label: string,
    subtitle: string,
    config: Record<string, any> = {}
  ) => {
    const id = `n_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const yMax = graph.nodes.reduce((m, n) => Math.max(m, n.position?.y || 0), 40);
    const newNode: WorkflowNode = {
      id,
      kind,
      label,
      subtitle,
      enabled: true,
      retries: 1,
      onError: 'fail',
      position: { x: 260, y: yMax + 140 },
      config: JSON.parse(JSON.stringify(config)),
    };
    mutateGraph((prev) => ({
      ...prev,
      nodes: [...prev.nodes, newNode],
    }));
    setSelectedNodeId(id);
  };

  const handleAddActionNode = (action: WorkflowActionDefinitionPublic) => {
    const id = `act_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const yMax = graph.nodes.reduce((m, n) => Math.max(m, n.position?.y || 0), 40);
    const newNode: WorkflowNode = {
      id,
      kind: action.id === 'http.request' ? 'http_request' : 'action',
      label: action.displayName,
      subtitle: action.category,
      actionId: action.id,
      enabled: true,
      retries: action.retryPolicy.maxRetries,
      onError: action.errorHandling === 'skip_continue' ? 'skip_continue' : 'fail',
      position: { x: 260, y: yMax + 140 },
      config: { params: {} },
    };
    mutateGraph((prev) => ({
      ...prev,
      nodes: [...prev.nodes, newNode],
    }));
    setSelectedNodeId(id);
  };

  const handleMoveNode = (nodeId: string, position: { x: number; y: number }) => {
    setGraph((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, position } : n)),
    }));
    setDirty(true);
  };

  const handleUpdateNode = (nodeId: string, patch: Partial<WorkflowNode>) => {
    mutateGraph((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === nodeId ? { ...n, ...patch } : n)),
    }));
  };

  const handleDeleteNode = (nodeId: string) => {
    mutateGraph((prev) => ({
      ...prev,
      nodes: prev.nodes.filter((n) => n.id !== nodeId),
      edges: prev.edges.filter((e) => e.sourceNodeId !== nodeId && e.targetNodeId !== nodeId),
    }));
    if (selectedNodeId === nodeId) setSelectedNodeId(null);
  };

  const handleDuplicateNode = (nodeId: string) => {
    const source = graph.nodes.find((n) => n.id === nodeId);
    if (!source || source.kind === 'trigger') return;
    const newId = `${source.kind}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const clone: WorkflowNode = JSON.parse(JSON.stringify(source));
    clone.id = newId;
    clone.label = `${source.label} (Copy)`;
    clone.position = {
      x: (source.position?.x ?? 260) + 30,
      y: (source.position?.y ?? 120) + 90,
    };
    mutateGraph((prev) => ({
      ...prev,
      nodes: [...prev.nodes, clone],
    }));
    setSelectedNodeId(newId);
    toast(isAr ? 'تم نسخ الخطوة.' : 'Duplicated step.');
  };

  const handleReorderNode = (nodeId: string, direction: 'up' | 'down') => {
    mutateGraph((prev) => {
      const sorted = [...prev.nodes].sort((a, b) => (a.position?.y ?? 0) - (b.position?.y ?? 0));
      const idx = sorted.findIndex((n) => n.id === nodeId);
      if (idx === -1) return prev;
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= sorted.length) return prev;
      const current = sorted[idx];
      const neighbor = sorted[swapIdx];
      if (current.kind === 'trigger' || neighbor.kind === 'trigger') return prev;
      const curY = current.position?.y ?? 0;
      const nbrY = neighbor.position?.y ?? 0;
      return {
        ...prev,
        nodes: prev.nodes.map((n) => {
          if (n.id === current.id) return { ...n, position: { x: n.position?.x ?? 260, y: nbrY } };
          if (n.id === neighbor.id) return { ...n, position: { x: n.position?.x ?? 260, y: curY } };
          return n;
        }),
      };
    });
  };

  const handleTestAction = async (actionId: string, params: Record<string, unknown>) => {
    const res = await api.testWorkflowV2Action(tenantId, actionId, { params, testMode: true });
    return res.result;
  };

  const handleConnect = (sourceNodeId: string, sourceHandle: string, targetNodeId: string, label?: string) => {
    mutateGraph((prev) => {
      const filtered = prev.edges.filter(
        (e) => !(e.sourceNodeId === sourceNodeId && e.sourceHandle === sourceHandle)
      );
      return {
        ...prev,
        edges: [
          ...filtered,
          { id: `e_${sourceNodeId}_${sourceHandle}_${targetNodeId}`, sourceNodeId, sourceHandle, targetNodeId, label },
        ],
      };
    });
  };

  const handleDeleteEdge = (edgeId: string) => {
    mutateGraph((prev) => ({ ...prev, edges: prev.edges.filter((e) => e.id !== edgeId) }));
  };

  const handleSaveDraft = async () => {
    if (!activeWorkflow) return;
    setSaving(true);
    try {
      const res = await api.saveWorkflowV2Graph(tenantId, activeWorkflow.id, { graph });
      setVersions(res.versions || []);
      setDirty(false);
      toast(isAr ? 'تم حفظ مسودة المخطط.' : `Saved draft v${res.workflow.version}.`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  const autosave = useAutosave<WorkflowGraphDefinition>({
    value: graph,
    enabled: Boolean(activeWorkflow) && !loadingGraph && dirty,
    draftKey: activeWorkflow ? `wf_draft_${tenantId}_${activeWorkflow.id}` : `wf_draft_${tenantId}_none`,
    delayMs: 1600,
    version: activeWorkflow?.version,
    onSave: async (nextGraph) => {
      if (!activeWorkflow) return;
      const res = await api.saveWorkflowV2Graph(tenantId, activeWorkflow.id, { graph: nextGraph });
      setVersions(res.versions || []);
      setDirty(false);
    },
  });

  const handleRetryExecution = async (execId: string) => {
    setRetryingExecId(execId);
    try {
      const res = await productivityApi.retryExecution(execId);
      const cls = res.classification;
      const skippedCount = res.skippedCompletedNodes?.length || 0;
      const msg = isAr
        ? `تمت إعادة التشغيل (${cls.kind === 'temporary' ? 'خطأ مؤقت' : 'خطأ دائم'}). تم تخطي ${skippedCount} خطوة مكتملة.`
        : `Retried (${cls.kind} error). Skipped ${skippedCount} completed node(s).`;
      onToast?.(msg, 'ok');
      toast(msg);
      await loadRegistries();
    } catch (err) {
      const msg = err instanceof Error ? err.message : isAr ? 'فشلت إعادة المحاولة.' : 'Retry failed.';
      onToast?.(msg, 'err');
      toast(msg);
    } finally {
      setRetryingExecId(null);
    }
  };

  const handleValidate = async () => {
    if (!activeWorkflow) return;
    const res = await api.validateWorkflowV2(tenantId, activeWorkflow.id, graph);
    setValidationResult(res);
  };

  const handlePublish = async () => {
    if (!activeWorkflow) return;
    setPublishing(true);
    try {
      await api.saveWorkflowV2Graph(tenantId, activeWorkflow.id, { graph });
      const res = await api.publishWorkflowV2(tenantId, activeWorkflow.id);
      setVersions(res.versions || []);
      setDirty(false);
      toast(isAr ? `تم نشر النسخة v${res.snapshot.version}` : `Published workflow v${res.snapshot.version}.`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Publish failed.');
      await handleValidate();
    } finally {
      setPublishing(false);
    }
  };

  const handleTestRun = async (opts: { contactId?: string; payload: Record<string, unknown> }) => {
    if (!activeWorkflow) return;
    if (dirty) await api.saveWorkflowV2Graph(tenantId, activeWorkflow.id, { graph });
    const res = await api.testWorkflowV2(tenantId, activeWorkflow.id, opts);
    setActiveTrace(res.execution);
    await loadRegistries();
    toast(`Dry-run trace loaded (${res.execution.status}, ${res.execution.nodeTraces.length} nodes).`);
  };

  const handleRestoreVersion = async (version: number) => {
    if (!activeWorkflow) return;
    const res = await api.restoreWorkflowV2Version(tenantId, activeWorkflow.id, version);
    setGraph(res.graph);
    setVersions(res.versions || []);
    setDirty(false);
    toast(`Restored v${version} as draft.`);
  };

  return (
    <div className="h-full flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--ar-bg)' }}>
      {/* Top Bar */}
      <div
        className="px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-0.5 rounded-lg" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
            {(
              [
                ['explorer', isAr ? 'المجلدات والملفات' : 'Explorer', FolderOpen],
                ['builder', isAr ? 'مصمم المخططات' : 'Visual Builder', WorkflowIcon],
                ['templates', isAr ? 'القوالب والاقتراحات' : 'Templates & Ideas', Sparkles],
                ['executions', isAr ? `السجلات (${durableExecutions.length})` : `Executions (${durableExecutions.length})`, Activity],
                ['triggers', isAr ? 'مكتبة المشغلات' : 'Trigger Library', Zap],
                ['webhooks', isAr ? 'ويب هوك' : 'Webhooks', Webhook],
              ] as const
            ).map(([k, label, Icon]) => (
              <button
                key={k}
                type="button"
                onClick={() => setSection(k)}
                className="px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                style={
                  section === k
                    ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                    : { color: 'var(--ar-text-muted)' }
                }
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            ))}
          </div>

          {section === 'builder' && (
            <>
              <button
                type="button"
                onClick={() => setSection('explorer')}
                className="px-2.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
                title={isAr ? 'العودة إلى مستكشف المجلدات' : 'Back to Explorer'}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{isAr ? 'المجلدات' : 'Explorer'}</span>
              </button>
              <select
                value={activeWorkflow?.id || ''}
                onChange={(e) => setSelectedWorkflowId(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border text-xs font-medium max-w-[220px]"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              >
                {workflows.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} (v{w.version} · {w.status})
                  </option>
                ))}
              </select>
              {activeWorkflow && (
                <>
                  <button
                    type="button"
                    onClick={() => setRenameTarget(activeWorkflow)}
                    className="px-2 py-1.5 rounded-lg border text-xs inline-flex items-center gap-1 cursor-pointer"
                    style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
                    title={isAr ? 'إعادة تسمية الـ Workflow' : 'Rename Workflow'}
                  >
                    <Pencil className="w-3 h-3" />
                    <span className="hidden sm:inline">{isAr ? 'تسمية' : 'Rename'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMoveTarget(activeWorkflow)}
                    className="p-1.5 rounded-lg border cursor-pointer"
                    style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
                    title={isAr ? 'نقل إلى مجلد' : 'Move to Folder'}
                  >
                    <FolderInput className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() =>
                  void onCreateWorkflow({
                    name: `Workflow ${workflows.length + 1}`,
                    triggerType: 'message.incoming.received',
                    folderId: selectedFolder !== 'all' && selectedFolder !== 'general' ? selectedFolder : null,
                  })
                }
                className="px-2.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              >
                <Plus className="w-3.5 h-3.5" /> {isAr ? 'جديد' : 'New'}
              </button>
            </>
          )}
        </div>

        {section === 'builder' && activeWorkflow && (
          <div className="flex flex-wrap items-center gap-1.5">
            {statusMsg && (
              <span className="text-[11px] font-medium px-2" style={{ color: 'var(--ar-success)' }}>
                {statusMsg}
              </span>
            )}
            <AutosaveIndicator
              status={autosave.status}
              errorMessage={autosave.errorMessage}
              onRetry={() => autosave.retryNow()}
              lang={lang}
            />
            <button type="button" onClick={() => setExplainWorkflowId(activeWorkflow.id)} className="px-2.5 py-1.5 rounded border text-xs font-medium inline-flex items-center gap-1 cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-primary-ink)' }} title={isAr ? 'شرح سير العمل' : 'Explain Workflow'}>
              <Sparkles className="w-3.5 h-3.5" /> {isAr ? 'شرح' : 'Explain'}
            </button>
            <button type="button" onClick={handleUndo} disabled={undoStack.length === 0} className="p-1.5 rounded border cursor-pointer disabled:opacity-40" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} title="Undo">
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={handleRedo} disabled={redoStack.length === 0} className="p-1.5 rounded border cursor-pointer disabled:opacity-40" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} title="Redo">
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={() => setShowVersionsModal(true)} className="px-2 py-1.5 rounded border text-xs inline-flex items-center gap-1 cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}>
              <History className="w-3.5 h-3.5" /> v{activeWorkflow.version}
            </button>
            <button type="button" onClick={() => void onDuplicateWorkflow(activeWorkflow.id)} className="p-1.5 rounded border cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }} title={isAr ? 'نسخ' : 'Duplicate'}>
              <Copy className="w-3.5 h-3.5" />
            </button>
            {activeWorkflow.status === 'archived' ? (
              <button type="button" onClick={() => void handleRestoreWorkflow(activeWorkflow.id)} className="p-1.5 rounded border cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-success)' }} title={isAr ? 'استعادة' : 'Restore'}>
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button type="button" onClick={() => void handleArchiveWorkflow(activeWorkflow.id)} className="p-1.5 rounded border cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }} title={isAr ? 'أرشفة' : 'Archive'}>
                <Archive className="w-3.5 h-3.5" />
              </button>
            )}
            <button type="button" onClick={() => setDeleteTarget(activeWorkflow)} className="p-1.5 rounded border cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-danger)' }} title={isAr ? 'حذف' : 'Delete'}>
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            <button type="button" onClick={() => void handleValidate()} className="px-2.5 py-1.5 rounded border text-xs font-medium inline-flex items-center gap-1 cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
              <ShieldCheck className="w-3.5 h-3.5" /> Validate
            </button>
            <button type="button" onClick={() => setShowTestModal(true)} className="px-2.5 py-1.5 rounded border text-xs font-medium inline-flex items-center gap-1 cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-primary-ink)' }}>
              <Play className="w-3.5 h-3.5" /> Test
            </button>
            <button type="button" onClick={() => void handleSaveDraft()} disabled={saving} className="px-2.5 py-1.5 rounded border text-xs font-medium inline-flex items-center gap-1 cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              {dirty ? 'Save*' : 'Save'}
            </button>
            <button type="button" onClick={() => void handlePublish()} disabled={publishing} className="px-3 py-1.5 rounded text-xs font-medium inline-flex items-center gap-1 cursor-pointer" style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}>
              {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
              Publish
            </button>
          </div>
        )}
      </div>

      {/* Main Content */}
      <div className="flex-1 min-h-0 overflow-hidden flex">
        {section === 'explorer' ? (
          <div className="flex-1 min-w-0 min-h-0 overflow-hidden p-3 flex flex-col">
            <WorkflowExplorer
              lang={lang}
              folders={folders}
              workflows={workflows}
              location={selectedFolder}
              onChangeLocation={setSelectedFolder}
              onRefresh={async () => {
                await Promise.all([loadFolders(), loadRegistries()]);
              }}
              onOpenWorkflow={(id) => {
                setSelectedWorkflowId(id);
                setSection('builder');
              }}
              onCreateFolder={handleCreateFolder}
              onUpdateFolder={handleUpdateFolder}
              onDeleteFolder={handleDeleteFolder}
              onCreateWorkflow={async (folderId) => {
                await onCreateWorkflow({
                  name: `Workflow ${workflows.length + 1}`,
                  triggerType: 'message.incoming.received',
                  folderId,
                });
              }}
              onRenameWorkflow={handleRenameWorkflow}
              onMoveWorkflow={handleMoveWorkflow}
              onRequestMoveWorkflow={setMoveTarget}
              onDuplicateWorkflow={onDuplicateWorkflow}
              onArchiveWorkflow={handleArchiveWorkflow}
              onRestoreWorkflow={handleRestoreWorkflow}
              onRequestDeleteWorkflow={setDeleteTarget}
            />
          </div>
        ) : (
        <div className="flex-1 min-w-0 min-h-0 overflow-hidden p-3 flex flex-col gap-2">
        {section === 'builder' && (
          <>
            {migratedBanner && (
              <div className="px-3 py-1.5 rounded-lg border text-[11px]" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}>
                Legacy linear workflow safely migrated to directed graph. Original linear backup preserved in PostgreSQL.
              </div>
            )}
            {activeTrace && <ExecutionTraceBanner execution={activeTrace} onClear={() => setActiveTrace(null)} />}

            {!activeWorkflow ? (
              <div className="flex-1 flex items-center justify-center p-4">
                <SmartEmptyState
                  icon={WorkflowIcon}
                  title={isAr ? 'لا توجد أتمتة محددة' : 'No workflow yet'}
                  description={
                    isAr
                      ? 'ابدأ من قالب جاهز أو أنشئ سير عمل جديدًا لربط الرسائل والمبيعات والمهام تلقائيًا.'
                      : 'Start from a ready-to-use template or create a blank workflow to automate follow-ups safely.'
                  }
                  primaryLabel={isAr ? 'استعراض القوالب' : 'Browse Templates'}
                  onPrimary={() => setSection('templates')}
                  secondaryLabel={isAr ? 'إنشاء سير عمل' : 'Create Workflow'}
                  onSecondary={() =>
                    void onCreateWorkflow({
                      name: `Workflow ${workflows.length + 1}`,
                      triggerType: 'message.incoming.received',
                    })
                  }
                />
              </div>
            ) : loadingGraph ? (
              <div className="flex-1 flex items-center justify-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                <Loader2 className="w-4 h-4 animate-spin me-2" /> Loading workflow graph...
              </div>
            ) : (
              <div className={`flex-1 min-h-0 grid gap-3 ${selectedNode ? 'grid-cols-1 lg:grid-cols-[248px_1fr_320px]' : 'grid-cols-1 lg:grid-cols-[248px_1fr]'}`}>
                <NodeLibraryPanel
                  actions={actions}
                  onAddControlNode={handleAddControlNode}
                  onAddActionNode={handleAddActionNode}
                />
                <WorkflowCanvas
                  key={activeWorkflow.id}
                  graph={graph}
                  selectedNodeId={selectedNodeId}
                  traceByNodeId={activeTrace ? traceByNodeId : undefined}
                  onSelectNode={setSelectedNodeId}
                  onMoveNode={handleMoveNode}
                  onConnect={handleConnect}
                  onDeleteEdge={handleDeleteEdge}
                  onDeleteNode={handleDeleteNode}
                  onDuplicateNode={handleDuplicateNode}
                />
                {selectedNode && (
                  <NodeConfigDrawer
                    node={selectedNode}
                    actions={actions}
                    events={events}
                    variables={variables}
                    tags={tags}
                    users={users}
                    pipelines={pipelines}
                    workflows={workflows}
                    connectedAccounts={connectedAccounts}
                    tenantId={tenantId}
                    trace={traceByNodeId.get(selectedNode.id)}
                    onUpdateNode={handleUpdateNode}
                    onDuplicateNode={handleDuplicateNode}
                    onReorderNode={handleReorderNode}
                    onTestAction={handleTestAction}
                    onClose={() => setSelectedNodeId(null)}
                  />
                )}
              </div>
            )}
          </>
        )}

        {section === 'templates' && (
          <div className="flex-1 overflow-y-auto p-1 space-y-4">
            <ContextualTipBanner
              tipId="automation_templates_tip"
              titleEn="Safe installation"
              titleAr="تثبيت آمن"
              bodyEn="Templates always install in Paused status. Review, explain, and test-run them before activating."
              bodyAr="تُثبّت القوالب دائمًا بحالة متوقفة مؤقتًا (Paused). راجعها واشرح خطواتها واختبرها قبل التفعيل."
              lang={lang}
            />
            <AutomationTemplatesPanel
              lang={lang}
              onInstalled={(wf) => {
                onWorkflowInstalled?.(wf);
                setSelectedWorkflowId(wf.id);
                setSection('builder');
              }}
              onToast={onToast}
            />
          </div>
        )}

        {section === 'executions' && (
          <div className="flex-1 overflow-y-auto space-y-2">
            {durableExecutions.length === 0 ? (
              <SmartEmptyState
                compact
                icon={Activity}
                title={isAr ? 'لا توجد سجلات تنفيذ بعد' : 'No executions yet'}
                description={
                  isAr
                    ? 'شغّل اختبارًا (Test Run) من مصمم المخططات لعرض تفاصيل التنفيذ وتتبع كل خطوة.'
                    : 'Run a Test Run from the Visual Builder to inspect node-by-node execution traces.'
                }
                primaryLabel={isAr ? 'فتح مصمم المخططات' : 'Open Visual Builder'}
                onPrimary={() => setSection('builder')}
              />
            ) : (
              durableExecutions.map((ex) => (
                <div
                  key={ex.id}
                  className="rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3"
                  style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>{ex.workflowName}</span>
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                        v{ex.pinnedVersion}
                      </span>
                      <span className="text-[11px] font-medium" style={{ color: ex.status === 'failed' ? 'var(--ar-danger)' : ex.status === 'completed' || ex.status === 'exited_goal' ? 'var(--ar-success)' : 'var(--ar-primary-ink)' }}>
                        {ex.status}
                      </span>
                      {ex.testMode && <span className="text-[10px] font-mono px-1.5 rounded bg-black/10">DRY-RUN</span>}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {ex.triggerEvent} · {ex.contactName || 'no contact'} · {ex.nodeTraces.length} nodes · {ex.durationMs}ms · {formatRelativeTime(ex.startedAt)}
                    </div>
                    {ex.error && <div className="text-[11px]" style={{ color: 'var(--ar-danger)' }}>{ex.error}</div>}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedWorkflowId(ex.workflowId);
                        setActiveTrace(ex);
                        setSection('builder');
                      }}
                      className="px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer"
                      style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-primary-ink)' }}
                    >
                      Inspect Trace
                    </button>
                    {ex.deadLettered && (
                      <span
                        className="px-2 py-0.5 rounded border text-[10px] font-semibold"
                        style={{ borderColor: 'var(--ar-danger)', color: 'var(--ar-danger)' }}
                      >
                        DLQ
                      </span>
                    )}
                    {ex.replayedFromExecutionId && (
                      <span
                        className="px-2 py-0.5 rounded border text-[10px] font-medium"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                      >
                        {isAr ? 'معاد تشغيله' : 'Replayed'}
                      </span>
                    )}
                    {ex.status === 'failed' && (
                      <button
                        type="button"
                        disabled={retryingExecId === ex.id}
                        onClick={async () => {
                          setRetryingExecId(ex.id);
                          try {
                            const res = await api.replayWorkflowV2Execution(tenantId, ex.id, ex.failedNodeId);
                            setActiveTrace(res.execution);
                            await loadRegistries();
                          } catch {
                            await handleRetryExecution(ex.id);
                          } finally {
                            setRetryingExecId(null);
                          }
                        }}
                        className="px-2.5 py-1 rounded border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        style={{ borderColor: 'var(--ar-primary)', color: 'var(--ar-primary-ink)', backgroundColor: 'var(--ar-primary-soft)' }}
                      >
                        {retryingExecId === ex.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <RotateCcw className="w-3 h-3" />
                        )}
                        {isAr ? 'إعادة من نقطة الفشل' : 'Replay Failed Node'}
                      </button>
                    )}
                    {(ex.status === 'waiting' || ex.status === 'running') && (
                      <button
                        type="button"
                        onClick={() => void api.pauseWorkflowV2Execution(tenantId, ex.id).then(loadRegistries)}
                        className="p-1.5 rounded border cursor-pointer"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                        title="Pause"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {ex.status === 'paused' && (
                      <button
                        type="button"
                        onClick={() => void api.resumeWorkflowV2Execution(tenantId, ex.id).then(loadRegistries)}
                        className="p-1.5 rounded border cursor-pointer"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-success)' }}
                        title="Resume"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(ex.status === 'waiting' || ex.status === 'paused' || ex.status === 'running') && (
                      <button
                        type="button"
                        onClick={() => void api.cancelWorkflowV2Execution(tenantId, ex.id).then(loadRegistries)}
                        className="px-2 py-1 rounded border text-[11px] cursor-pointer"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-danger)' }}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {section === 'triggers' && (
          <div className="flex-1 overflow-y-auto">
            <TriggerLibraryPanel
              events={events}
              categories={triggerCategories}
              categoryCounts={events.reduce<Record<string, number>>((acc, ev) => {
                acc[ev.category] = (acc[ev.category] || 0) + 1;
                acc['All Events'] = (acc['All Events'] || 0) + 1;
                return acc;
              }, {})}
              selectedEventId={String(graph.nodes.find((n) => n.kind === 'trigger')?.config?.eventType || '')}
              onRegisterCustomEvent={async (input) => {
                const res = await api.registerCustomEvent(tenantId, input);
                await loadRegistries();
                return res.event;
              }}
              onSelectEvent={(ev) => {
                if (activeWorkflow) {
                  mutateGraph((prev) => ({
                    ...prev,
                    nodes: prev.nodes.map((n) =>
                      n.kind === 'trigger'
                        ? { ...n, label: ev.displayName, config: { ...n.config, eventType: ev.eventId } }
                        : n
                    ),
                  }));
                  setSection('builder');
                  toast(`Trigger set to ${ev.displayName}`);
                }
              }}
            />
          </div>
        )}

        {section === 'webhooks' && (
          <div className="flex-1 overflow-y-auto">
            <WebhookTriggersPanel
              webhooks={webhooks}
              onRefresh={loadRegistries}
              onCreate={async (input) => {
                const res = await api.createWebhookTrigger(tenantId, input);
                await loadRegistries();
                return res;
              }}
              onToggleEnabled={async (id, enabled) => {
                await api.updateWebhookTrigger(tenantId, id, { enabled });
                await loadRegistries();
              }}
              onRotateSecret={async (id) => {
                const res = await api.rotateWebhookSecret(tenantId, id);
                await loadRegistries();
                return res;
              }}
              onDelete={async (id) => {
                await api.deleteWebhookTrigger(tenantId, id);
                await loadRegistries();
              }}
              onLoadLogs={async (id) => {
                const res = await api.getWebhookLogs(tenantId, id);
                return res.logs;
              }}
            />
          </div>
        )}
        </div>
        )}
      </div>

      {validationResult && (
        <ValidationModal result={validationResult} onClose={() => setValidationResult(null)} />
      )}
      {showTestModal && (
        <TestRunModal
          contacts={contacts}
          onRun={handleTestRun}
          onClose={() => setShowTestModal(false)}
        />
      )}
      {showVersionsModal && (
        <VersionHistoryModal
          versions={versions}
          onRestore={handleRestoreVersion}
          onClose={() => setShowVersionsModal(false)}
        />
      )}
      {renameTarget && (
        <RenameWorkflowModal
          workflow={renameTarget}
          lang={lang}
          onClose={() => setRenameTarget(null)}
          onSubmit={handleRenameWorkflow}
        />
      )}
      {moveTarget && (
        <MoveWorkflowModal
          workflow={moveTarget}
          folders={folders}
          lang={lang}
          onClose={() => setMoveTarget(null)}
          onSubmit={handleMoveWorkflow}
        />
      )}
      {deleteTarget && (
        <DeleteWorkflowModal
          tenantId={tenantId}
          workflow={deleteTarget}
          lang={lang}
          onClose={() => setDeleteTarget(null)}
          onArchive={handleArchiveWorkflow}
          onConfirmDelete={onDeleteWorkflow}
        />
      )}
      <WorkflowExplainModal
        workflowId={explainWorkflowId}
        lang={lang}
        onClose={() => setExplainWorkflowId(null)}
      />
    </div>
  );
}
