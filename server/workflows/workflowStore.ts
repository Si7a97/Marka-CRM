import crypto from 'node:crypto';
import type {
  DurableWorkflowExecution,
  Workflow,
  WorkflowEdge,
  WorkflowGraphDefinition,
  WorkflowNode,
  WorkflowVersionSnapshot,
} from '../../src/types.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';

const META_VERSIONS_KEY = 'wf_v2_versions_v1';
const META_EXECUTIONS_KEY = 'wf_v2_executions_v1';
const META_MIGRATION_BACKUP_KEY = 'wf_v2_migration_backup_v1';

interface MigrationBackupEntry {
  workflowId: string;
  tenantId: string;
  originalVersion: number;
  backedUpAt: string;
  originalNodes: WorkflowNode[];
  triggerType: string;
}

let versionsMap: Record<string, WorkflowVersionSnapshot[]> = {};
let executionsList: DurableWorkflowExecution[] = [];
let migrationBackups: Record<string, MigrationBackupEntry> = {};
let persistChain: Promise<void> = Promise.resolve();

function schedulePersist(key: string, value: unknown): void {
  if (!isPostgresConfigured()) return;
  persistChain = persistChain
    .then(() => saveAppMeta(key, value))
    .catch((err) => {
      console.error(`[WorkflowStore] Failed to persist ${key}:`, err instanceof Error ? err.message : err);
    });
}

export async function hydrateWorkflowV2Store(): Promise<void> {
  if (!isPostgresConfigured()) return;
  try {
    const [versions, execs, backups] = await Promise.all([
      getAppMeta<Record<string, WorkflowVersionSnapshot[]>>(META_VERSIONS_KEY),
      getAppMeta<DurableWorkflowExecution[]>(META_EXECUTIONS_KEY),
      getAppMeta<Record<string, MigrationBackupEntry>>(META_MIGRATION_BACKUP_KEY),
    ]);
    if (versions && typeof versions === 'object') versionsMap = versions;
    if (Array.isArray(execs)) executionsList = execs;
    if (backups && typeof backups === 'object') migrationBackups = backups;
    console.info(
      `[WorkflowStore] Hydrated ${Object.keys(versionsMap).length} versioned workflows, ${executionsList.length} durable executions, ${Object.keys(migrationBackups).length} migration backups.`
    );
  } catch (err) {
    console.error('[WorkflowStore] Hydration error:', err instanceof Error ? err.message : err);
  }
}

/**
 * Safely maps legacy linear WorkflowNode.config.actionType to canonical Action Registry ID.
 */
function mapLegacyActionType(actionType: unknown): string | undefined {
  const map: Record<string, string> = {
    add_tag: 'contact.add_tag',
    remove_tag: 'contact.remove_tag',
    create_opportunity: 'opportunity.create',
    change_stage: 'opportunity.move_stage',
    assign_user: 'conversation.assign',
    send_whatsapp_private: 'message.send_whatsapp',
    send_whatsapp_group: 'message.send_whatsapp',
    run_ai_agent: 'ai.classify_intent',
    update_field: 'contact.update_custom_field',
    create_task: 'task.create',
    add_note: 'conversation.add_note',
    webhook: 'http.request',
  };
  return typeof actionType === 'string' ? map[actionType] : undefined;
}

/**
 * Safely migrates a legacy linear Workflow into a directed WorkflowGraphDefinition
 * while preserving original node IDs, configs, and backing up the original definition.
 */
export function migrateLegacyWorkflowToGraph(wf: Workflow): {
  graph: WorkflowGraphDefinition;
  migrated: boolean;
} {
  if (wf.graph && Array.isArray(wf.graph.nodes) && Array.isArray(wf.graph.edges)) {
    return { graph: wf.graph, migrated: false };
  }

  // Backup untouched original linear workflow once before migrating
  if (!migrationBackups[wf.id]) {
    migrationBackups[wf.id] = {
      workflowId: wf.id,
      tenantId: wf.tenantId,
      originalVersion: wf.version,
      backedUpAt: new Date().toISOString(),
      originalNodes: JSON.parse(JSON.stringify(wf.nodes || [])),
      triggerType: wf.triggerType,
    };
    schedulePersist(META_MIGRATION_BACKUP_KEY, migrationBackups);
  }

  const rawNodes = Array.isArray(wf.nodes) ? wf.nodes : [];
  const graphNodes: WorkflowNode[] = [];
  const edges: WorkflowEdge[] = [];

  rawNodes.forEach((n, idx) => {
    const pos = n.position || { x: 320, y: 80 + idx * 145 };
    const mappedActionId = n.actionId || (n.kind === 'action' ? mapLegacyActionType(n.config?.actionType) : undefined);
    graphNodes.push({
      ...JSON.parse(JSON.stringify(n)),
      position: pos,
      actionId: mappedActionId,
    });
  });

  // Append an explicit End node if none exists
  const hasEnd = graphNodes.some((n) => n.kind === 'end' || n.kind === 'exit');
  if (graphNodes.length > 0 && !hasEnd) {
    graphNodes.push({
      id: `${wf.id}_end`,
      kind: 'end',
      label: 'End Workflow',
      subtitle: 'Execution finishes cleanly',
      position: { x: 320, y: 80 + graphNodes.length * 145 },
      config: {},
    });
  }

  // Wire sequential edges (handling branch targetNodeId where specified)
  for (let i = 0; i < graphNodes.length - 1; i++) {
    const cur = graphNodes[i];
    const next = graphNodes[i + 1];
    if (cur.kind === 'branch' && Array.isArray(cur.config?.routes)) {
      let wired = false;
      for (const route of cur.config.routes) {
        if (route?.targetNodeId && graphNodes.some((x) => x.id === route.targetNodeId)) {
          edges.push({
            id: `e_${cur.id}_${route.id}`,
            sourceNodeId: cur.id,
            sourceHandle: String(route.id || 'default'),
            targetNodeId: String(route.targetNodeId),
            label: String(route.label || route.id),
          });
          wired = true;
        }
      }
      if (!wired) {
        edges.push({
          id: `e_${cur.id}_${next.id}`,
          sourceNodeId: cur.id,
          sourceHandle: 'else',
          targetNodeId: next.id,
          label: 'Else',
        });
      }
    } else if (cur.kind === 'condition' || cur.kind === 'if_else') {
      edges.push({
        id: `e_${cur.id}_${next.id}_true`,
        sourceNodeId: cur.id,
        sourceHandle: 'true',
        targetNodeId: next.id,
        label: 'True',
      });
    } else {
      edges.push({
        id: `e_${cur.id}_${next.id}`,
        sourceNodeId: cur.id,
        sourceHandle: 'default',
        targetNodeId: next.id,
      });
    }
  }

  const graph: WorkflowGraphDefinition = {
    nodes: graphNodes,
    edges,
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  wf.graph = graph;
  return { graph, migrated: true };
}

export function getWorkflowGraph(wf: Workflow): WorkflowGraphDefinition {
  return migrateLegacyWorkflowToGraph(wf).graph;
}

export function saveWorkflowGraphDraft(
  wf: Workflow,
  graph: WorkflowGraphDefinition,
  actorName?: string
): Workflow {
  wf.graph = JSON.parse(JSON.stringify(graph));
  // Keep linear wf.nodes synced for backward compatibility with existing UI/endpoints
  wf.nodes = graph.nodes.filter((n) => n.kind !== 'end').map((n) => JSON.parse(JSON.stringify(n)));
  const triggerNode = graph.nodes.find((n) => n.kind === 'trigger');
  if (triggerNode?.config?.eventType) {
    wf.triggerType = String(triggerNode.config.eventType);
  }
  wf.updatedAt = new Date().toISOString();
  wf.version = (wf.version || 1) + 1;

  // Store draft snapshot
  const list = versionsMap[wf.id] || [];
  const draftIdx = list.findIndex((v) => v.status === 'draft');
  const snap: WorkflowVersionSnapshot = {
    version: wf.version,
    status: 'draft',
    name: wf.name,
    description: wf.description,
    triggerType: wf.triggerType,
    settings: wf.settings ? JSON.parse(JSON.stringify(wf.settings)) : undefined,
    graph: JSON.parse(JSON.stringify(graph)),
    publishedBy: actorName,
  };
  if (draftIdx >= 0) list[draftIdx] = snap;
  else list.unshift(snap);
  versionsMap[wf.id] = list.slice(0, 30);
  schedulePersist(META_VERSIONS_KEY, versionsMap);
  return wf;
}

export function publishWorkflowVersion(
  wf: Workflow,
  actorName: string,
  note?: string
): WorkflowVersionSnapshot {
  const graph = getWorkflowGraph(wf);
  const nextVersion = Math.max(wf.version || 1, (wf.publishedVersion || 0) + 1);
  const now = new Date().toISOString();

  const snapshot: WorkflowVersionSnapshot = {
    version: nextVersion,
    status: 'published',
    name: wf.name,
    description: wf.description,
    triggerType: wf.triggerType,
    settings: wf.settings ? JSON.parse(JSON.stringify(wf.settings)) : undefined,
    graph: JSON.parse(JSON.stringify(graph)),
    publishedAt: now,
    publishedBy: actorName,
    note,
  };

  const list = (versionsMap[wf.id] || []).map((v) =>
    v.status === 'published' ? { ...v, status: 'archived' as const } : v
  );
  // Remove stale draft matching this version
  const filtered = list.filter((v) => !(v.status === 'draft' && v.version === nextVersion));
  filtered.unshift(snapshot);
  versionsMap[wf.id] = filtered.slice(0, 30);

  wf.version = nextVersion;
  wf.publishedVersion = nextVersion;
  wf.status = 'active';
  wf.updatedAt = now;
  schedulePersist(META_VERSIONS_KEY, versionsMap);
  return snapshot;
}

export function listWorkflowVersions(workflowId: string): WorkflowVersionSnapshot[] {
  return (versionsMap[workflowId] || []).map((v) => JSON.parse(JSON.stringify(v)));
}

export function getWorkflowVersionSnapshot(
  workflowId: string,
  version?: number
): WorkflowVersionSnapshot | undefined {
  const list = versionsMap[workflowId] || [];
  if (version !== undefined) {
    return list.find((v) => v.version === version);
  }
  return list.find((v) => v.status === 'published') || list[0];
}

export function restoreWorkflowVersionAsDraft(
  wf: Workflow,
  version: number,
  actorName: string
): WorkflowVersionSnapshot | null {
  const snap = getWorkflowVersionSnapshot(wf.id, version);
  if (!snap) return null;
  wf.name = snap.name;
  wf.description = snap.description;
  wf.triggerType = snap.triggerType;
  if (snap.settings) wf.settings = JSON.parse(JSON.stringify(snap.settings));
  saveWorkflowGraphDraft(wf, snap.graph, actorName);
  return versionsMap[wf.id]?.find((v) => v.status === 'draft') || null;
}

export function getMigrationBackup(workflowId: string): MigrationBackupEntry | undefined {
  return migrationBackups[workflowId];
}

export function listMigrationBackups(tenantId: string): MigrationBackupEntry[] {
  return Object.values(migrationBackups).filter((b) => b.tenantId === tenantId);
}

// === DURABLE EXECUTIONS ===

export function saveDurableExecution(exec: DurableWorkflowExecution): void {
  exec.updatedAt = new Date().toISOString();
  const idx = executionsList.findIndex((e) => e.id === exec.id);
  if (idx >= 0) {
    executionsList[idx] = exec;
  } else {
    executionsList.unshift(exec);
  }
  if (executionsList.length > 1000) {
    // Keep active/waiting/paused executions even when pruning old completed ones
    const active = executionsList.filter(
      (e) => e.status === 'waiting' || e.status === 'running' || e.status === 'paused' || e.status === 'pending'
    );
    const done = executionsList
      .filter((e) => e.status !== 'waiting' && e.status !== 'running' && e.status !== 'paused' && e.status !== 'pending')
      .slice(0, 800);
    executionsList = [...active, ...done];
  }
  schedulePersist(META_EXECUTIONS_KEY, executionsList);
}

export function getDurableExecution(tenantId: string, execId: string): DurableWorkflowExecution | undefined {
  return executionsList.find((e) => e.id === execId && e.tenantId === tenantId);
}

export function listDurableExecutions(tenantId: string, options?: { workflowId?: string; limit?: number }): DurableWorkflowExecution[] {
  const limit = Math.min(250, Math.max(1, options?.limit || 100));
  return executionsList
    .filter((e) => e.tenantId === tenantId && (!options?.workflowId || e.workflowId === options.workflowId))
    .slice(0, limit);
}

export function listWaitingExecutions(options?: { tenantId?: string }): DurableWorkflowExecution[] {
  return executionsList.filter(
    (e) => e.status === 'waiting' && (!options?.tenantId || e.tenantId === options.tenantId)
  );
}

export function hasProcessedTriggerIdempotency(tenantId: string, workflowId: string, key: string): boolean {
  if (!key) return false;
  return executionsList.some(
    (e) => e.tenantId === tenantId && e.workflowId === workflowId && e.triggerIdempotencyKey === key
  );
}

export function createExecutionId(): string {
  return `wex_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

export function resetWorkflowV2StoreForTests(): void {
  versionsMap = {};
  executionsList = [];
  migrationBackups = {};
}
