import crypto from 'node:crypto';
import type {
  AppStoreData,
  DurableNodeExecutionTrace,
  DurableWorkflowExecution,
  TriggerConditionGroup,
  Workflow,
  WorkflowEdge,
  WorkflowExplainReport,
  WorkflowGraphDefinition,
  WorkflowNode,
} from '../../src/types.ts';
import type { OutgoingDispatcher } from '../outgoingDispatcher.ts';
import { evaluateConditionGroup, getByJsonPath, normalizeToConditionGroup, setByJsonPath } from '../conditionEngine.ts';
import { executeWorkflowAction } from './actionRegistry.ts';
import {
  buildRuntimeVariableContext,
  redactSensitiveData,
  resolveTemplateString,
  resolveTemplateValue,
} from './variableEngine.ts';
import {
  countActiveTenantExecutions,
  createExecutionId,
  getDurableExecution,
  getWorkflowGraph,
  getWorkflowVersionSnapshot,
  hasProcessedTriggerIdempotency,
  listWaitingExecutions,
  saveDurableExecution,
} from './workflowStore.ts';
import {
  consumeMonthlyExecutionQuota,
  enqueueAutomationEventSafely,
} from '../subscriptions/entitlementService.ts';

export interface GraphExecutionDeps {
  store: AppStoreData;
  tenantId: string;
  userPermissions: string[];
  saveStore: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
  outgoingDispatcher?: OutgoingDispatcher;
  httpFetchOverride?: typeof fetch;
  nowOverride?: () => Date;
  onEmitDomainEvent?: (eventName: string, payload: Record<string, unknown>, idempotencyKey?: string) => void;
}

const MAX_STEPS_PER_RUN = 120;
const MAX_SUBWORKFLOW_DEPTH = 5;
const DEFAULT_MAX_RUN_DURATION_MS = 60_000;
const DEFAULT_TENANT_CONCURRENCY_LIMIT = 25;
const nodeRateLimitBuckets = new Map<string, number[]>();

export function resetGraphEngineRuntimeGuards(): void {
  nodeRateLimitBuckets.clear();
}

function applySafeTransform(
  op: string,
  inputVal: unknown,
  argRaw: unknown,
  now: Date
): unknown {
  const str = inputVal === undefined || inputVal === null ? '' : String(inputVal);
  const argStr = argRaw === undefined || argRaw === null ? '' : String(argRaw);
  switch (op) {
    case 'trim':
      return str.trim();
    case 'lower':
      return str.toLowerCase();
    case 'upper':
      return str.toUpperCase();
    case 'concat':
      return `${str}${argStr}`;
    case 'replace': {
      const [from, to = ''] = argStr.split('=>');
      return from ? str.split(from).join(to) : str;
    }
    case 'split':
      return str.split(argStr || ',').map((s) => s.trim()).filter(Boolean);
    case 'slice': {
      const [s, e] = argStr.split(',').map((n) => Number(n));
      return Number.isFinite(e) ? str.slice(s || 0, e) : str.slice(s || 0);
    }
    case 'add':
      return Number(inputVal || 0) + Number(argRaw || 0);
    case 'sub':
      return Number(inputVal || 0) - Number(argRaw || 0);
    case 'mul':
      return Number(inputVal || 0) * Number(argRaw || 0);
    case 'div': {
      const d = Number(argRaw || 0);
      return d === 0 ? 0 : Number(inputVal || 0) / d;
    }
    case 'round':
      return Math.round(Number(inputVal || 0));
    case 'min':
      return Math.min(Number(inputVal || 0), Number(argRaw || 0));
    case 'max':
      return Math.max(Number(inputVal || 0), Number(argRaw || 0));
    case 'now':
      return now.toISOString();
    case 'add_minutes': {
      const base = inputVal ? Date.parse(str) : now.getTime();
      const ms = Number.isFinite(base) ? base : now.getTime();
      return new Date(ms + Number(argRaw || 0) * 60_000).toISOString();
    }
    case 'add_hours': {
      const base = inputVal ? Date.parse(str) : now.getTime();
      const ms = Number.isFinite(base) ? base : now.getTime();
      return new Date(ms + Number(argRaw || 0) * 3_600_000).toISOString();
    }
    case 'add_days': {
      const base = inputVal ? Date.parse(str) : now.getTime();
      const ms = Number.isFinite(base) ? base : now.getTime();
      return new Date(ms + Number(argRaw || 0) * 86_400_000).toISOString();
    }
    case 'format_iso': {
      const ts = inputVal ? Date.parse(str) : now.getTime();
      return Number.isFinite(ts) ? new Date(ts).toISOString() : now.toISOString();
    }
    case 'count':
      return Array.isArray(inputVal) ? inputVal.length : str ? str.split(',').filter(Boolean).length : 0;
    case 'json_parse':
      try { return JSON.parse(str); } catch { return null; }
    case 'set':
    default:
      return inputVal;
  }
}

function findNextEdge(graph: WorkflowGraphDefinition, sourceNodeId: string, handle: string): WorkflowEdge | undefined {
  return (
    graph.edges.find((e) => e.sourceNodeId === sourceNodeId && e.sourceHandle === handle) ||
    (handle === 'default'
      ? graph.edges.find((e) => e.sourceNodeId === sourceNodeId && (!e.sourceHandle || e.sourceHandle === 'default'))
      : undefined)
  );
}

/**
 * Evaluates timezone-aware business hours using Intl.DateTimeFormat (no external deps).
 */
export function isWithinBusinessHours(
  now: Date,
  config: {
    timezone?: string;
    startTime?: string; // "09:00"
    endTime?: string; // "18:00"
    days?: string[]; // ["Mon","Tue",...]
  }
): { open: boolean; localDay: string; localTime: string; timezone: string } {
  const tz = config.timezone || 'UTC';
  let localDay = 'Mon';
  let localTime = '12:00';
  try {
    const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' });
    const timeFmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    localDay = dayFmt.format(now);
    localTime = timeFmt.format(now);
  } catch {
    localDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }).format(now);
    localTime = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);
  }
  const activeDays = Array.isArray(config.days) && config.days.length > 0 ? config.days : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const start = String(config.startTime || '09:00');
  const end = String(config.endTime || '18:00');
  const dayAllowed = activeDays.some((d) => d.toLowerCase().startsWith(localDay.toLowerCase().slice(0, 3)));
  const open = dayAllowed && localTime >= start && localTime <= end;
  return { open, localDay, localTime, timezone: tz };
}

function getWaitDurationMs(cfg: Record<string, any>): number {
  const days = Math.max(0, Number(cfg.delayDays || 0));
  const hours = Math.max(0, Number(cfg.delayHours || 0));
  const minutes = Math.max(0, Number(cfg.delayMinutes || 0));
  const seconds = Math.max(0, Number(cfg.delaySeconds || 0));
  return (days * 86400 + hours * 3600 + minutes * 60 + seconds) * 1000;
}

function resolveLegacyActionId(cfg: Record<string, any>): string | undefined {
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
  return typeof cfg.actionType === 'string' ? map[cfg.actionType] : undefined;
}

function pickWeightedBranch(
  nodeId: string,
  execId: string,
  options: Array<{ id: string; weight: number }>
): string {
  const valid = options.filter((o) => o && o.id && Number(o.weight) > 0);
  if (valid.length === 0) return 'default';
  const total = valid.reduce((acc, o) => acc + Number(o.weight), 0);
  const hash = crypto.createHash('sha256').update(`${execId}:${nodeId}`).digest();
  const bucket = (hash.readUInt32BE(0) / 0xffffffff) * total;
  let cursor = 0;
  for (const o of valid) {
    cursor += Number(o.weight);
    if (bucket <= cursor) return o.id;
  }
  return valid[valid.length - 1].id;
}

function resolveExecutionGraph(wf: Workflow, pinnedVersion: number): WorkflowGraphDefinition {
  const snap = getWorkflowVersionSnapshot(wf.id, pinnedVersion);
  if (snap?.graph) return snap.graph;
  return getWorkflowGraph(wf);
}

/**
 * Starts a new durable graph workflow execution pinned to the published version
 * (or current draft version when testMode=true).
 */
export async function startWorkflowGraphExecution(params: {
  workflow: Workflow;
  triggerEvent: string;
  triggerPayload: Record<string, unknown>;
  contactId?: string;
  conversationId?: string;
  idempotencyKey?: string;
  testMode?: boolean;
  startNodeId?: string;
  depth?: number;
  visitedWorkflowIds?: string[];
  parentExecutionId?: string;
  deps: GraphExecutionDeps;
}): Promise<DurableWorkflowExecution> {
  const { workflow, deps } = params;
  const now = deps.nowOverride ? deps.nowOverride() : new Date();
  const testMode = Boolean(params.testMode);
  const depth = Number(params.depth || 0);
  const visitedWorkflowIds = Array.isArray(params.visitedWorkflowIds) ? [...params.visitedWorkflowIds] : [];

  // Strict tenant isolation
  if (workflow.tenantId !== deps.tenantId) {
    throw new Error('Cross-tenant workflow execution rejected.');
  }

  // Recursion depth & cycle guard across sub-workflows and enrollments
  if (depth > MAX_SUBWORKFLOW_DEPTH || visitedWorkflowIds.includes(workflow.id)) {
    const blockedExec: DurableWorkflowExecution = {
      id: createExecutionId(),
      tenantId: deps.tenantId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      pinnedVersion: workflow.publishedVersion || workflow.version,
      contactId: params.contactId,
      conversationId: params.conversationId,
      triggerEvent: params.triggerEvent,
      testMode,
      depth,
      visitedWorkflowIds,
      parentExecutionId: params.parentExecutionId,
      status: 'failed',
      variables: {},
      actionOutputs: {},
      loopCounters: {},
      executedIdempotencyKeys: [],
      nodeTraces: [],
      retryCount: 0,
      error: visitedWorkflowIds.includes(workflow.id)
        ? `Recursion cycle rejected: workflow "${workflow.id}" is already on the call stack.`
        : `Maximum sub-workflow depth (${MAX_SUBWORKFLOW_DEPTH}) exceeded.`,
      deadLettered: workflow.settings?.deadLetterQueueEnabled !== false,
      deadLetterReason: 'recursion_guard',
      startedAt: now.toISOString(),
      updatedAt: now.toISOString(),
      completedAt: now.toISOString(),
      durationMs: 0,
    };
    saveDurableExecution(blockedExec);
    return blockedExec;
  }

  // Per-tenant active concurrency guard (skipped in testMode)
  if (!testMode) {
    const limit = Math.max(5, Number(workflow.settings?.concurrencyLimit || DEFAULT_TENANT_CONCURRENCY_LIMIT));
    if (countActiveTenantExecutions(deps.tenantId) >= limit) {
      const throttled: DurableWorkflowExecution = {
        id: createExecutionId(),
        tenantId: deps.tenantId,
        workflowId: workflow.id,
        workflowName: workflow.name,
        pinnedVersion: workflow.publishedVersion || workflow.version,
        contactId: params.contactId,
        conversationId: params.conversationId,
        triggerEvent: params.triggerEvent,
        testMode: false,
        status: 'paused',
        variables: {},
        actionOutputs: {},
        loopCounters: {},
        executedIdempotencyKeys: [],
        nodeTraces: [],
        retryCount: 0,
        finalOutcome: 'tenant_concurrency_limit_paused',
        startedAt: now.toISOString(),
        updatedAt: now.toISOString(),
        durationMs: 0,
      };
      saveDurableExecution(throttled);
      return throttled;
    }
  }

  // Duplicate trigger prevention
  if (!testMode && params.idempotencyKey && hasProcessedTriggerIdempotency(deps.tenantId, workflow.id, params.idempotencyKey)) {
    const existing: DurableWorkflowExecution = {
      id: createExecutionId(),
      tenantId: deps.tenantId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      pinnedVersion: workflow.publishedVersion || workflow.version,
      contactId: params.contactId,
      conversationId: params.conversationId,
      triggerEvent: params.triggerEvent,
      triggerIdempotencyKey: params.idempotencyKey,
      testMode: false,
      status: 'cancelled',
      variables: {},
      actionOutputs: {},
      loopCounters: {},
      executedIdempotencyKeys: [],
      nodeTraces: [],
      retryCount: 0,
      finalOutcome: 'deduplicated_trigger',
      startedAt: now.toISOString(),
      updatedAt: now.toISOString(),
      completedAt: now.toISOString(),
      durationMs: 0,
    };
    return existing;
  }

  // Version pinning: live executions pin to publishedVersion; testMode runs current draft
  const pinnedVersion = testMode ? workflow.version : (workflow.publishedVersion || workflow.version);
  const graph = testMode ? getWorkflowGraph(workflow) : resolveExecutionGraph(workflow, pinnedVersion);
  const incomingTargets = new Set(graph.edges.map((e) => e.targetNodeId));
  const startNode =
    (params.startNodeId ? graph.nodes.find((n) => n.id === params.startNodeId) : undefined) ||
    graph.nodes.find((n) => n.kind === 'trigger' && n.enabled !== false) ||
    graph.nodes.find((n) => n.kind !== 'end' && !incomingTargets.has(n.id)) ||
    graph.nodes.find((n) => n.kind !== 'end') ||
    graph.nodes[0];

  const execId = createExecutionId();

  if (!testMode) {
    const quotaKey = params.idempotencyKey
      ? `graph:${workflow.id}:${params.idempotencyKey}`
      : `graph:${workflow.id}:${execId}`;
    const quota = consumeMonthlyExecutionQuota(deps.store, deps.tenantId, quotaKey);
    if (!quota.allowed) {
      const qReason =
        quota.reason === 'subscription_expired' || quota.reason === 'subscription_suspended'
          ? quota.reason
          : 'monthly_limit_reached';
      enqueueAutomationEventSafely(
        deps.tenantId,
        params.triggerEvent,
        params.triggerPayload || {},
        qReason
      );
      const queuedExec: DurableWorkflowExecution = {
        id: execId,
        tenantId: deps.tenantId,
        workflowId: workflow.id,
        workflowName: workflow.name,
        pinnedVersion: workflow.publishedVersion || workflow.version,
        contactId: params.contactId,
        conversationId: params.conversationId,
        triggerEvent: params.triggerEvent,
        triggerIdempotencyKey: params.idempotencyKey,
        testMode: false,
        status: 'paused',
        variables: {},
        actionOutputs: {},
        loopCounters: {},
        executedIdempotencyKeys: [],
        nodeTraces: [],
        retryCount: 0,
        finalOutcome: `${qReason}_queued`,
        startedAt: now.toISOString(),
        updatedAt: now.toISOString(),
        durationMs: 0,
      };
      saveDurableExecution(queuedExec);
      return queuedExec;
    }
  }

  const runtimeVars = buildRuntimeVariableContext({
    store: deps.store,
    tenantId: deps.tenantId,
    workflow,
    executionId: execId,
    triggerEvent: params.triggerEvent,
    triggerPayload: params.triggerPayload || {},
    contactId: params.contactId || (params.triggerPayload?.contactId ? String(params.triggerPayload.contactId) : undefined),
    conversationId:
      params.conversationId || (params.triggerPayload?.conversationId ? String(params.triggerPayload.conversationId) : undefined),
    actionOutputs: {},
    extraVars: {},
  });

  const exec: DurableWorkflowExecution = {
    id: execId,
    tenantId: deps.tenantId,
    workflowId: workflow.id,
    workflowName: workflow.name,
    pinnedVersion,
    contactId: String((runtimeVars.contact as any)?.id || '') || undefined,
    contactName: String((runtimeVars.contact as any)?.name || '') || undefined,
    conversationId: String((runtimeVars.conversation as any)?.id || '') || undefined,
    triggerEvent: params.triggerEvent,
    triggerIdempotencyKey: params.idempotencyKey,
    testMode,
    status: 'running',
    currentNodeId: startNode?.id,
    variables: redactSensitiveData(runtimeVars) as Record<string, unknown>,
    actionOutputs: {},
    loopCounters: {},
    executedIdempotencyKeys: [],
    nodeTraces: [],
    retryCount: 0,
    depth,
    visitedWorkflowIds: [...visitedWorkflowIds, workflow.id],
    parentExecutionId: params.parentExecutionId,
    startedAt: now.toISOString(),
    updatedAt: now.toISOString(),
    durationMs: 0,
  };

  saveDurableExecution(exec);
  return continueExecution(exec, workflow, graph, runtimeVars, deps, { resumeFromWait: false });
}

async function continueExecution(
  exec: DurableWorkflowExecution,
  workflow: Workflow,
  graph: WorkflowGraphDefinition,
  liveVars: Record<string, unknown>,
  deps: GraphExecutionDeps,
  opts: { resumeFromWait: boolean; resumeHandleOverride?: string }
): Promise<DurableWorkflowExecution> {
  const nowFn = deps.nowOverride || (() => new Date());
  const runStartMs = nowFn().getTime();
  let stepsExecuted = 0;
  let currentId = exec.currentNodeId;
  let resumingWait = opts.resumeFromWait;
  let activeRetryOverride: number | undefined;
  let activeErrorFallbackTarget: string | undefined;
  const maxDurationMs = Math.max(5_000, Number((workflow.settings as any)?.maxDurationMs || DEFAULT_MAX_RUN_DURATION_MS));

  while (currentId && stepsExecuted < MAX_STEPS_PER_RUN) {
    if (exec.status === 'paused' || exec.status === 'cancelled') break;
    if (nowFn().getTime() - runStartMs > maxDurationMs) {
      exec.status = 'failed';
      exec.timedOut = true;
      exec.error = `Execution exceeded maximum duration (${maxDurationMs}ms).`;
      exec.failedNodeId = currentId;
      break;
    }
    const node: WorkflowNode | undefined = graph.nodes.find((n) => n.id === currentId);
    if (!node) {
      exec.status = 'failed';
      exec.error = `Node "${currentId}" not found in pinned workflow v${exec.pinnedVersion}.`;
      exec.failedNodeId = currentId;
      break;
    }

    stepsExecuted += 1;
    const nodeStart = nowFn().getTime();
    const cfg = node.config || {};

    if (node.enabled === false) {
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'skipped',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nodeStart).toISOString(),
        durationMs: 0,
        attempts: 0,
        output: { skipped: true, reason: 'node_disabled' },
      });
      const nxt = findNextEdge(graph, node.id, 'default');
      currentId = nxt?.targetNodeId;
      continue;
    }

    // If resuming from a durable wait node, jump directly out its resume/timeout handle
    if (resumingWait && (node.kind === 'wait' || node.kind === 'delay')) {
      resumingWait = false;
      const outHandle = opts.resumeHandleOverride || exec.waitState?.nextHandle || 'default';
      exec.waitState = undefined;
      exec.status = 'running';
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        branchTaken: outHandle,
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: nowFn().getTime() - nodeStart,
        attempts: 1,
        output: { resumed: true, handle: outHandle },
      });
      const nxt = findNextEdge(graph, node.id, outHandle) || findNextEdge(graph, node.id, 'default');
      currentId = nxt?.targetNodeId;
      exec.currentNodeId = currentId;
      saveDurableExecution(exec);
      continue;
    }

    // --- TRIGGER NODE ---
    if (node.kind === 'trigger') {
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        input: redactSensitiveData(liveVars.trigger) as Record<string, unknown>,
        output: { matched: true, event: exec.triggerEvent },
      });
      const nxt = findNextEdge(graph, node.id, 'default');
      currentId = nxt?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- IF / ELSE IF / ELSE & CONDITION / BRANCH ---
    if (node.kind === 'if_else' || node.kind === 'condition' || node.kind === 'branch') {
      let chosenHandle = 'else';
      let conditionTrace: unknown = undefined;

      if (node.kind === 'if_else' && Array.isArray(cfg.branches) && cfg.branches.length > 0) {
        let matched = false;
        for (const branch of cfg.branches) {
          const group: TriggerConditionGroup = branch.conditionGroup || normalizeToConditionGroup({ rules: branch.rules || [] }) || { id: 'empty', logic: 'AND', items: [] };
          const evalRes = evaluateConditionGroup(group, liveVars, { now: nowFn() });
          if (evalRes.passed) {
            chosenHandle = String(branch.id || 'true');
            conditionTrace = evalRes.trace;
            matched = true;
            break;
          }
        }
        if (!matched) {
          chosenHandle = findNextEdge(graph, node.id, 'else') ? 'else' : 'false';
        }
      } else if (node.kind === 'branch' && Array.isArray(cfg.routes) && cfg.routes.length > 0) {
        let matched = false;
        for (const route of cfg.routes) {
          const group = normalizeToConditionGroup({ rules: [route] }) || { id: 'empty', logic: 'AND', items: [] };
          const evalRes = evaluateConditionGroup(group, liveVars, { now: nowFn() });
          if (evalRes.passed) {
            chosenHandle = String(route.id || 'default');
            conditionTrace = evalRes.trace;
            matched = true;
            break;
          }
        }
        if (!matched) chosenHandle = 'else';
      } else {
        const group: TriggerConditionGroup = cfg.conditionGroup || normalizeToConditionGroup({ rules: cfg.rules || [], logic: cfg.logic || 'AND' }) || { id: 'empty', logic: 'AND', items: [] };
        const evalRes = evaluateConditionGroup(group, liveVars, { now: nowFn() });
        chosenHandle = evalRes.passed ? 'true' : 'false';
        conditionTrace = evalRes.trace;
      }

      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        branchTaken: chosenHandle,
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: nowFn().getTime() - nodeStart,
        attempts: 1,
        conditionTrace,
        output: { branch: chosenHandle },
      });

      const nxt =
        findNextEdge(graph, node.id, chosenHandle) ||
        (chosenHandle === 'else' ? findNextEdge(graph, node.id, 'false') : undefined);
      currentId = nxt?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- BUSINESS HOURS (TIMEZONE-AWARE) ---
    if (node.kind === 'business_hours') {
      const check = isWithinBusinessHours(nowFn(), {
        timezone: cfg.timezone || workflow.settings?.timezone || 'UTC',
        startTime: cfg.startTime || workflow.settings?.activeWindowStart || '09:00',
        endTime: cfg.endTime || workflow.settings?.activeWindowEnd || '18:00',
        days: cfg.days || workflow.settings?.activeDays,
      });
      const handle = check.open ? 'open' : 'closed';
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        branchTaken: handle,
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: nowFn().getTime() - nodeStart,
        attempts: 1,
        output: check,
      });
      const nxt = findNextEdge(graph, node.id, handle) || findNextEdge(graph, node.id, 'default');
      currentId = nxt?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- SPLIT TRAFFIC / A/B TEST ---
    if (node.kind === 'split_traffic' || node.kind === 'ab_test') {
      const variants = Array.isArray(cfg.variants) && cfg.variants.length > 0
        ? cfg.variants
        : [
            { id: 'variant_a', label: 'A', weight: 50 },
            { id: 'variant_b', label: 'B', weight: 50 },
          ];
      const chosen = pickWeightedBranch(node.id, exec.id, variants);
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        branchTaken: chosen,
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        output: { selectedVariant: chosen },
      });
      const nxt = findNextEdge(graph, node.id, chosen) || findNextEdge(graph, node.id, 'default');
      currentId = nxt?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- BOUNDED LOOP ---
    if (node.kind === 'loop') {
      const maxIter = Math.min(50, Math.max(1, Number(cfg.maxIterations || 3)));
      const curCount = exec.loopCounters[node.id] || 0;
      if (curCount < maxIter) {
        exec.loopCounters[node.id] = curCount + 1;
        exec.nodeTraces.push({
          nodeId: node.id,
          nodeLabel: node.label,
          nodeKind: node.kind,
          status: 'completed',
          branchTaken: 'loop_body',
          startedAt: new Date(nodeStart).toISOString(),
          finishedAt: new Date(nowFn().getTime()).toISOString(),
          durationMs: 1,
          attempts: 1,
          output: { iteration: curCount + 1, maxIterations: maxIter },
        });
        const bodyEdge = findNextEdge(graph, node.id, 'loop_body') || findNextEdge(graph, node.id, 'default');
        currentId = bodyEdge?.targetNodeId;
      } else {
        exec.nodeTraces.push({
          nodeId: node.id,
          nodeLabel: node.label,
          nodeKind: node.kind,
          status: 'completed',
          branchTaken: 'loop_done',
          startedAt: new Date(nodeStart).toISOString(),
          finishedAt: new Date(nowFn().getTime()).toISOString(),
          durationMs: 1,
          attempts: 1,
          output: { completedIterations: curCount, maxIterations: maxIter },
        });
        const doneEdge = findNextEdge(graph, node.id, 'loop_done');
        currentId = doneEdge?.targetNodeId;
      }
      exec.currentNodeId = currentId;
      continue;
    }

    // --- WAIT / DELAY (DURABLE POSTGRESQL STATE — NO SETTIMEOUT) ---
    if (node.kind === 'wait' || node.kind === 'delay') {
      const waitMode = String(cfg.waitMode || cfg.delayMode || 'duration');
      const nowMs = nowFn().getTime();
      let resumeAt: string | undefined;
      let timeoutAt: string | undefined;

      if (waitMode === 'until_condition') {
        const group: TriggerConditionGroup = cfg.conditionGroup || normalizeToConditionGroup({ rules: cfg.rules || [] }) || { id: 'empty', logic: 'AND', items: [] };
        const check = evaluateConditionGroup(group, liveVars, { now: nowFn() });
        if (check.passed) {
          exec.nodeTraces.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeKind: node.kind,
            status: 'completed',
            branchTaken: 'default',
            startedAt: new Date(nodeStart).toISOString(),
            finishedAt: new Date(nowMs).toISOString(),
            durationMs: 1,
            attempts: 1,
            conditionTrace: check.trace,
            output: { conditionAlreadyMet: true },
          });
          currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
          exec.currentNodeId = currentId;
          continue;
        }
        const timeoutMs = Math.max(60_000, Number(cfg.timeoutMinutes || 60) * 60_000);
        timeoutAt = new Date(nowMs + timeoutMs).toISOString();
      } else if (waitMode === 'until_date') {
        const parsed = Date.parse(String(resolveTemplateString(String(cfg.targetDate || ''), liveVars)));
        if (Number.isFinite(parsed) && parsed <= nowMs) {
          exec.nodeTraces.push({
            nodeId: node.id,
            nodeLabel: node.label,
            nodeKind: node.kind,
            status: 'completed',
            startedAt: new Date(nodeStart).toISOString(),
            finishedAt: new Date(nowMs).toISOString(),
            durationMs: 1,
            attempts: 1,
            output: { targetDateReached: true },
          });
          currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
          exec.currentNodeId = currentId;
          continue;
        }
        resumeAt = Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date(nowMs + 60_000).toISOString();
      } else if (waitMode === 'until_event') {
        const timeoutMs = Math.max(60_000, Number(cfg.timeoutMinutes || 1440) * 60_000);
        timeoutAt = new Date(nowMs + timeoutMs).toISOString();
      } else {
        const durMs = getWaitDurationMs(cfg);
        resumeAt = new Date(nowMs + durMs).toISOString();
      }

      exec.status = 'waiting';
      exec.currentNodeId = node.id;
      exec.waitState = {
        kind: (['until_condition', 'until_event', 'until_date'].includes(waitMode) ? waitMode : 'duration') as any,
        nodeId: node.id,
        resumeAt,
        timeoutAt,
        expectedEvent: cfg.expectedEvent ? String(cfg.expectedEvent) : undefined,
        conditionGroup: cfg.conditionGroup,
        nextHandle: 'default',
        timeoutHandle: 'timeout',
        cancelOnReply: Boolean(cfg.cancelIfCustomerReplies || cfg.cancelOnReply),
      };
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'waiting',
        startedAt: new Date(nodeStart).toISOString(),
        durationMs: nowFn().getTime() - nodeStart,
        attempts: 1,
        output: redactSensitiveData(exec.waitState) as Record<string, unknown>,
      });
      saveDurableExecution(exec);
      return exec;
    }

    // --- GOAL ---
    if (node.kind === 'goal') {
      const group: TriggerConditionGroup = cfg.conditionGroup || normalizeToConditionGroup({ rules: cfg.rules || [] }) || { id: 'empty', logic: 'AND', items: [] };
      const evalRes = evaluateConditionGroup(group, liveVars, { now: nowFn() });
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        branchTaken: evalRes.passed ? 'goal_met' : 'default',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        conditionTrace: evalRes.trace,
        output: { goalMet: evalRes.passed },
      });
      if (evalRes.passed && cfg.exitOnGoal !== false) {
        exec.status = 'exited_goal';
        exec.finalOutcome = `Goal "${node.label}" achieved`;
        exec.completedAt = new Date(nowFn().getTime()).toISOString();
        exec.currentNodeId = undefined;
        exec.durationMs = nowFn().getTime() - runStartMs;
        saveDurableExecution(exec);
        return exec;
      }
      currentId = findNextEdge(graph, node.id, evalRes.passed ? 'goal_met' : 'default')?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- STOP ON REPLY ---
    if (node.kind === 'stop_on_reply') {
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        output: { stopOnReplyArmed: true },
      });
      currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- ADD / REMOVE WORKFLOW ---
    if (node.kind === 'add_to_workflow' || node.kind === 'remove_from_workflow') {
      const actionId = node.kind === 'add_to_workflow' ? 'workflow.add_contact' : 'workflow.remove_contact';
      const res = await executeWorkflowAction(actionId, cfg, {
        store: deps.store,
        tenantId: deps.tenantId,
        workflowId: workflow.id,
        executionId: exec.id,
        contactId: exec.contactId,
        conversationId: exec.conversationId,
        userPermissions: deps.userPermissions,
        variables: liveVars,
        testMode: exec.testMode,
        saveStore: deps.saveStore,
        auditLogger: deps.auditLogger,
        outgoingDispatcher: deps.outgoingDispatcher,
        onEmitDomainEvent: deps.onEmitDomainEvent,
        onAddToWorkflow: async (targetWfId, cid, vars) => {
          const targetWf = deps.store.workflows.find((w) => w.id === targetWfId && w.tenantId === deps.tenantId);
          if (!targetWf) throw new Error('Target workflow not found in tenant.');
          const child = await startWorkflowGraphExecution({
            workflow: targetWf,
            triggerEvent: `workflow.enrolled_from:${workflow.id}`,
            triggerPayload: vars || {},
            contactId: cid,
            testMode: exec.testMode,
            depth: (exec.depth || 0) + 1,
            visitedWorkflowIds: exec.visitedWorkflowIds || [workflow.id],
            parentExecutionId: exec.id,
            deps,
          });
          return { execution_id: child.id, status: child.status };
        },
        onRemoveFromWorkflow: (targetWfId, cid) => {
          let cancelled = 0;
          for (const wex of listWaitingExecutions({ tenantId: deps.tenantId })) {
            if ((!targetWfId || wex.workflowId === targetWfId) && (!cid || wex.contactId === cid)) {
              wex.status = 'cancelled';
              wex.finalOutcome = 'Removed by workflow action';
              saveDurableExecution(wex);
              cancelled += 1;
            }
          }
          return { cancelled_count: cancelled };
        },
      });
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        actionId,
        status: res.ok ? 'completed' : 'failed',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: nowFn().getTime() - nodeStart,
        attempts: 1,
        output: redactSensitiveData(res.output) as Record<string, unknown>,
        error: res.error,
      });
      currentId = findNextEdge(graph, node.id, res.ok ? 'default' : 'error')?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- EXIT / END ---
    if (node.kind === 'exit' || node.kind === 'end') {
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        output: { ended: true },
      });
      exec.status = 'completed';
      exec.finalOutcome = node.kind === 'exit' ? 'Exited workflow' : 'Completed';
      exec.completedAt = new Date(nowFn().getTime()).toISOString();
      exec.currentNodeId = undefined;
      exec.durationMs = nowFn().getTime() - runStartMs;
      saveDurableExecution(exec);
      return exec;
    }

    // --- SWITCH / MULTI-BRANCH ---
    if (node.kind === 'switch') {
      const cases = Array.isArray(cfg.cases) ? cfg.cases : [];
      const exprValue = cfg.field ? getByJsonPath(liveVars, String(cfg.field)) : resolveTemplateString(String(cfg.expression || ''), liveVars);
      let matchedHandle = 'default';
      for (const c of cases) {
        if (!c || typeof c !== 'object') continue;
        if (c.conditionGroup) {
          const ev = evaluateConditionGroup(c.conditionGroup as TriggerConditionGroup, liveVars, { now: nowFn() });
          if (ev.passed) {
            matchedHandle = String(c.id || c.handle || c.label || 'default');
            break;
          }
        } else if (String(exprValue ?? '').trim().toLowerCase() === String(c.value ?? '').trim().toLowerCase()) {
          matchedHandle = String(c.id || c.handle || c.label || 'default');
          break;
        }
      }
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        branchTaken: matchedHandle,
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: nowFn().getTime() - nodeStart,
        attempts: 1,
        output: { matchedHandle, evaluatedValue: exprValue },
      });
      currentId = (findNextEdge(graph, node.id, matchedHandle) || findNextEdge(graph, node.id, 'default'))?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- FOR EACH (BOUNDED ARRAY LOOP) ---
    if (node.kind === 'for_each') {
      const rawItems = getByJsonPath(liveVars, String(cfg.itemsPath || ''));
      const arr = Array.isArray(rawItems) ? rawItems : [];
      const maxItems = Math.min(50, Math.max(1, Number(cfg.maxItems || 20)));
      const bounded = arr.slice(0, maxItems);
      const cursor = exec.loopCounters[node.id] || 0;
      if (cursor < bounded.length) {
        const currentItem = bounded[cursor];
        exec.loopCounters[node.id] = cursor + 1;
        exec.loopItem = currentItem;
        liveVars.loop = { item: currentItem, index: cursor, total: bounded.length };
        exec.nodeTraces.push({
          nodeId: node.id,
          nodeLabel: node.label,
          nodeKind: node.kind,
          status: 'completed',
          branchTaken: 'loop_body',
          startedAt: new Date(nodeStart).toISOString(),
          finishedAt: new Date(nowFn().getTime()).toISOString(),
          durationMs: nowFn().getTime() - nodeStart,
          attempts: 1,
          output: { index: cursor, total: bounded.length, item: redactSensitiveData(currentItem) },
        });
        currentId = findNextEdge(graph, node.id, 'loop_body')?.targetNodeId;
        exec.currentNodeId = currentId;
        continue;
      }
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        branchTaken: 'loop_done',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: nowFn().getTime() - nodeStart,
        attempts: 1,
        output: { completedIterations: cursor, total: bounded.length },
      });
      currentId = (findNextEdge(graph, node.id, 'loop_done') || findNextEdge(graph, node.id, 'default'))?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- PARALLEL & JOIN ---
    if (node.kind === 'parallel') {
      const branchEdges = graph.edges.filter((e) => e.sourceNodeId === node.id && e.sourceHandle !== 'join');
      const joinEdge = findNextEdge(graph, node.id, 'join');
      const results = await Promise.allSettled(
        branchEdges.map(async (edge) => {
          const bNode = graph.nodes.find((n) => n.id === edge.targetNodeId);
          if (!bNode || bNode.kind === 'join') return { handle: edge.sourceHandle, ok: true, skipped: true };
          const bActionId = bNode.kind === 'http_request' ? 'http.request' : bNode.actionId || resolveLegacyActionId(bNode.config || {});
          if (!bActionId) return { handle: edge.sourceHandle, ok: true, nodeId: bNode.id };
          const bParams = bNode.config?.params && typeof bNode.config.params === 'object' ? { ...bNode.config, ...bNode.config.params } : (bNode.config || {});
          const res = await executeWorkflowAction(bActionId, bParams, {
            store: deps.store,
            tenantId: deps.tenantId,
            workflowId: workflow.id,
            executionId: exec.id,
            contactId: exec.contactId,
            conversationId: exec.conversationId,
            userPermissions: deps.userPermissions,
            variables: liveVars,
            testMode: exec.testMode,
            saveStore: deps.saveStore,
            auditLogger: deps.auditLogger,
            outgoingDispatcher: deps.outgoingDispatcher,
            httpFetchOverride: deps.httpFetchOverride,
            onEmitDomainEvent: deps.onEmitDomainEvent,
          });
          if (res.ok && res.output) {
            exec.actionOutputs[bNode.id] = { output: res.output };
            liveVars.nodes = exec.actionOutputs;
          }
          return { handle: edge.sourceHandle, nodeId: bNode.id, ok: res.ok, output: res.output, error: res.error };
        })
      );
      const summary = results.map((r) => (r.status === 'fulfilled' ? r.value : { ok: false, error: String(r.reason) }));
      const anyFailed = summary.some((s: any) => !s.ok);
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: anyFailed ? 'failed' : 'completed',
        branchTaken: 'join',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: nowFn().getTime() - nodeStart,
        attempts: 1,
        output: { branches: redactSensitiveData(summary) },
      });
      const joinNode = joinEdge
        ? graph.nodes.find((n) => n.id === joinEdge.targetNodeId)
        : graph.nodes.find((n) => n.kind === 'join');
      currentId = joinNode?.id;
      exec.currentNodeId = currentId;
      continue;
    }

    if (node.kind === 'join') {
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        output: { joined: true },
      });
      currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- TRANSFORM & VARIABLES ---
    if (node.kind === 'transform') {
      const targetVar = String(cfg.targetVar || '').trim();
      const op = String(cfg.operation || 'set');
      const rawInput = cfg.inputExpression !== undefined
        ? resolveTemplateValue(cfg.inputExpression, liveVars)
        : cfg.inputPath
          ? getByJsonPath(liveVars, String(cfg.inputPath))
          : '';
      const argVal = cfg.arg !== undefined ? resolveTemplateValue(cfg.arg, liveVars) : undefined;
      const resultVal = applySafeTransform(op, rawInput, argVal, nowFn());
      if (targetVar && !/(__proto__|constructor|prototype)/.test(targetVar)) {
        const varsObj = ((liveVars.vars && typeof liveVars.vars === 'object') ? liveVars.vars : {}) as Record<string, unknown>;
        setByJsonPath(varsObj, targetVar, resultVal);
        liveVars.vars = varsObj;
      }
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: nowFn().getTime() - nodeStart,
        attempts: 1,
        output: { targetVar, operation: op, value: redactSensitiveData(resultVal) },
      });
      currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- JUMP TO GOAL ---
    if (node.kind === 'jump_to_goal') {
      const targetGoalId = String(cfg.targetGoalNodeId || '').trim();
      const goalNode = graph.nodes.find((n) => n.id === targetGoalId && n.kind === 'goal');
      if (!goalNode) {
        exec.status = 'failed';
        exec.failedNodeId = node.id;
        exec.error = `Jump target goal "${targetGoalId}" not found.`;
        break;
      }
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        branchTaken: goalNode.id,
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        output: { jumpedToGoal: goalNode.id },
      });
      currentId = goalNode.id;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- SUB-WORKFLOW ---
    if (node.kind === 'sub_workflow') {
      const targetWfId = String(cfg.targetWorkflowId || '').trim();
      const targetWf = deps.store.workflows.find((w) => w.id === targetWfId && w.tenantId === deps.tenantId);
      if (!targetWf) {
        exec.nodeTraces.push({
          nodeId: node.id,
          nodeLabel: node.label,
          nodeKind: node.kind,
          status: 'failed',
          startedAt: new Date(nodeStart).toISOString(),
          finishedAt: new Date(nowFn().getTime()).toISOString(),
          durationMs: 1,
          attempts: 1,
          error: `Sub-workflow "${targetWfId}" not found in this tenant.`,
        });
        exec.status = 'failed';
        exec.failedNodeId = node.id;
        exec.error = `Sub-workflow "${targetWfId}" not found in this tenant.`;
        break;
      }
      const mappedInput =
        cfg.inputMapping && typeof cfg.inputMapping === 'object'
          ? (resolveTemplateValue(cfg.inputMapping, liveVars) as Record<string, unknown>)
          : {};
      const child = await startWorkflowGraphExecution({
        workflow: targetWf,
        triggerEvent: `sub_workflow:${workflow.id}`,
        triggerPayload: mappedInput,
        contactId: exec.contactId,
        conversationId: exec.conversationId,
        testMode: exec.testMode,
        depth: (exec.depth || 0) + 1,
        visitedWorkflowIds: exec.visitedWorkflowIds || [workflow.id],
        parentExecutionId: exec.id,
        deps,
      });
      if (child.output && cfg.outputMapping && typeof cfg.outputMapping === 'object') {
        const varsObj = ((liveVars.vars && typeof liveVars.vars === 'object') ? liveVars.vars : {}) as Record<string, unknown>;
        for (const [parentVar, childKey] of Object.entries(cfg.outputMapping as Record<string, string>)) {
          if (!/(__proto__|constructor|prototype)/.test(parentVar)) {
            setByJsonPath(varsObj, parentVar, getByJsonPath(child.output, String(childKey)));
          }
        }
        liveVars.vars = varsObj;
      }
      exec.actionOutputs[node.id] = { output: { childExecutionId: child.id, status: child.status, output: child.output || {} } };
      liveVars.nodes = exec.actionOutputs;
      const ok = child.status !== 'failed';
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: ok ? 'completed' : 'failed',
        branchTaken: ok ? 'default' : 'error',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: nowFn().getTime() - nodeStart,
        attempts: 1,
        output: { childExecutionId: child.id, status: child.status, output: redactSensitiveData(child.output || {}) },
        error: ok ? undefined : child.error,
      });
      if (!ok) {
        const errEdge = findNextEdge(graph, node.id, 'error');
        if (errEdge) {
          currentId = errEdge.targetNodeId;
          exec.currentNodeId = currentId;
          continue;
        }
        exec.status = 'failed';
        exec.failedNodeId = node.id;
        exec.error = child.error || 'Sub-workflow failed.';
        break;
      }
      currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- RETURN OUTPUT ---
    if (node.kind === 'return_output') {
      const outputs =
        cfg.outputs && typeof cfg.outputs === 'object'
          ? (resolveTemplateValue(cfg.outputs, liveVars) as Record<string, unknown>)
          : {};
      exec.output = { ...(exec.output || {}), ...(redactSensitiveData(outputs) as Record<string, unknown>) };
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        output: exec.output,
      });
      exec.status = 'completed';
      exec.finalOutcome = 'Returned output';
      exec.completedAt = new Date(nowFn().getTime()).toISOString();
      exec.currentNodeId = undefined;
      exec.durationMs = nowFn().getTime() - runStartMs;
      saveDurableExecution(exec);
      return exec;
    }

    // --- RATE LIMIT (REAL SLIDING WINDOW) ---
    if (node.kind === 'rate_limit') {
      const limitPerMin = Math.max(1, Number(cfg.limitPerMinute || workflow.settings?.rateLimitPerMinute || 30));
      const key = `${deps.tenantId}:${workflow.id}:${node.id}`;
      const nowMs = nowFn().getTime();
      const recent = (nodeRateLimitBuckets.get(key) || []).filter((ts) => nowMs - ts < 60_000);
      const exceeded = !exec.testMode && recent.length >= limitPerMin;
      if (!exceeded && !exec.testMode) {
        recent.push(nowMs);
        nodeRateLimitBuckets.set(key, recent);
      }
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: exceeded ? 'skipped' : 'completed',
        branchTaken: exceeded ? 'rate_limited' : 'default',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowMs).toISOString(),
        durationMs: 1,
        attempts: 1,
        output: { limitPerMin, currentCount: recent.length, exceeded },
      });
      if (exceeded) {
        const limitedEdge = findNextEdge(graph, node.id, 'rate_limited') || findNextEdge(graph, node.id, 'error');
        if (limitedEdge) {
          currentId = limitedEdge.targetNodeId;
          exec.currentNodeId = currentId;
          continue;
        }
        exec.status = 'paused';
        exec.finalOutcome = `Rate limited (${limitPerMin}/min)`;
        saveDurableExecution(exec);
        return exec;
      }
      currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- RETRY POLICY (APPLIED TO NEXT STEP) ---
    if (node.kind === 'retry') {
      activeRetryOverride = Math.min(3, Math.max(0, Number(cfg.maxRetries ?? workflow.settings?.maxRetries ?? 2)));
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        output: { maxRetriesArmed: activeRetryOverride },
      });
      currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- ERROR HANDLER (ARMS FALLBACK BRANCH) ---
    if (node.kind === 'error_handler') {
      activeErrorFallbackTarget =
        (cfg.fallbackNodeId ? String(cfg.fallbackNodeId) : undefined) ||
        findNextEdge(graph, node.id, 'error')?.targetNodeId;
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        output: { fallbackArmed: activeErrorFallbackTarget || null },
      });
      currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    // --- ACTION & HTTP REQUEST NODES ---
    const actionId = node.kind === 'http_request' ? 'http.request' : node.actionId || resolveLegacyActionId(cfg);
    if (!actionId) {
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'failed',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        error: 'Action node has no registered actionId.',
      });
      exec.status = 'failed';
      exec.error = `Action node "${node.label}" has no registered actionId.`;
      break;
    }

    const params = cfg.params && typeof cfg.params === 'object' ? { ...cfg, ...cfg.params } : cfg;
    const nodeIdempKey = `${node.id}:${exec.loopCounters[node.id] || 0}`;
    const alreadyRan = !exec.executedIdempotencyKeys.includes(nodeIdempKey) ? false : true;
    if (alreadyRan && node.kind === 'action' && actionId.startsWith('message.')) {
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        actionId,
        status: 'skipped',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 0,
        attempts: 0,
        output: { skipped: true, reason: 'idempotent_already_executed' },
      });
      currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
      exec.currentNodeId = currentId;
      continue;
    }

    const effectiveRetries = activeRetryOverride ?? node.retries;
    activeRetryOverride = undefined;
    const res = await executeWorkflowAction(
      actionId,
      params,
      {
        store: deps.store,
        tenantId: deps.tenantId,
        workflowId: workflow.id,
        executionId: exec.id,
        contactId: exec.contactId,
        conversationId: exec.conversationId,
        userPermissions: deps.userPermissions,
        variables: liveVars,
        testMode: exec.testMode,
        saveStore: deps.saveStore,
        auditLogger: deps.auditLogger,
        outgoingDispatcher: deps.outgoingDispatcher,
        httpFetchOverride: deps.httpFetchOverride,
        onEmitDomainEvent: deps.onEmitDomainEvent,
      },
      { maxRetriesOverride: effectiveRetries }
    );

    if (res.ok) {
      exec.executedIdempotencyKeys.push(nodeIdempKey);
      const slug = actionId.replace(/[^a-zA-Z0-9_]/g, '_');
      const outObj = res.output || {};
      exec.actionOutputs[slug] = { output: outObj };
      exec.actionOutputs[node.id] = { output: outObj };
      liveVars.action = exec.actionOutputs;
      liveVars.nodes = exec.actionOutputs;
      // Map HTTP response variables into vars.*
      if (node.kind === 'http_request' && outObj.mapped && typeof outObj.mapped === 'object') {
        liveVars.vars = { ...(liveVars.vars as Record<string, unknown> || {}), ...(outObj.mapped as Record<string, unknown>) };
      }
      if (outObj.contact_id && !exec.contactId) exec.contactId = String(outObj.contact_id);
      if (outObj.conversation_id && !exec.conversationId) exec.conversationId = String(outObj.conversation_id);
    }

    exec.nodeTraces.push({
      nodeId: node.id,
      nodeLabel: node.label,
      nodeKind: node.kind,
      actionId,
      status: res.ok ? 'completed' : 'failed',
      branchTaken: res.ok ? 'default' : 'error',
      startedAt: new Date(nodeStart).toISOString(),
      finishedAt: new Date(nowFn().getTime()).toISOString(),
      durationMs: nowFn().getTime() - nodeStart,
      attempts: 1,
      input: redactSensitiveData(params) as Record<string, unknown>,
      output: redactSensitiveData(res.output) as Record<string, unknown>,
      error: res.error,
    });

    if (!res.ok) {
      const errorEdge = findNextEdge(graph, node.id, 'error');
      if (errorEdge) {
        currentId = errorEdge.targetNodeId;
        exec.currentNodeId = currentId;
        continue;
      }
      if (activeErrorFallbackTarget) {
        const fb = activeErrorFallbackTarget;
        activeErrorFallbackTarget = undefined;
        currentId = fb;
        exec.currentNodeId = currentId;
        continue;
      }
      if (node.onError === 'skip_continue') {
        currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
        exec.currentNodeId = currentId;
        continue;
      }
      exec.status = 'failed';
      exec.failedNodeId = node.id;
      exec.error = res.error || `Action "${actionId}" failed.`;
      break;
    }

    currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
    exec.currentNodeId = currentId;
  }

  if (stepsExecuted >= MAX_STEPS_PER_RUN && exec.status === 'running') {
    exec.status = 'failed';
    exec.error = `Execution stopped after exceeding ${MAX_STEPS_PER_RUN} steps (safety guard).`;
  } else if (exec.status === 'running') {
    exec.status = 'completed';
    exec.finalOutcome = exec.finalOutcome || 'Completed';
    exec.completedAt = new Date(nowFn().getTime()).toISOString();
  }

  if (exec.status === 'failed' && workflow.settings?.deadLetterQueueEnabled !== false) {
    exec.deadLettered = true;
    exec.deadLetterReason = exec.error || 'execution_failed';
    deps.onEmitDomainEvent?.(
      'system.workflow_failed',
      {
        failedWorkflowId: workflow.id,
        failedExecutionId: exec.id,
        failedNodeId: exec.failedNodeId,
        error: exec.error,
      },
      `dlq:${exec.id}`
    );
  }

  exec.variables = redactSensitiveData(liveVars) as Record<string, unknown>;
  exec.durationMs = nowFn().getTime() - runStartMs;
  saveDurableExecution(exec);
  return exec;
}

/**
 * Restart-safe poller that resumes persisted `waiting` executions whose
 * `resumeAt` or `timeoutAt` has elapsed, or whose `until_condition` now passes.
 */
export async function resumeDueWorkflowExecutions(
  deps: Omit<GraphExecutionDeps, 'tenantId'> & { tenantId?: string }
): Promise<{ resumed: number; timedOut: number; failed: number }> {
  const now = deps.nowOverride ? deps.nowOverride() : new Date();
  const nowMs = now.getTime();
  let resumed = 0;
  let timedOut = 0;
  let failed = 0;

  for (const exec of listWaitingExecutions(deps.tenantId ? { tenantId: deps.tenantId } : undefined)) {
    if (!exec.waitState) continue;
    const wf = deps.store.workflows.find((w) => w.id === exec.workflowId && w.tenantId === exec.tenantId);
    if (!wf) continue;
    const graph = resolveExecutionGraph(wf, exec.pinnedVersion);
    const liveVars = buildRuntimeVariableContext({
      store: deps.store,
      tenantId: exec.tenantId,
      workflow: wf,
      executionId: exec.id,
      triggerEvent: exec.triggerEvent,
      triggerPayload: ((exec.variables.trigger as any)?.payload as Record<string, unknown>) || {},
      contactId: exec.contactId,
      conversationId: exec.conversationId,
      actionOutputs: exec.actionOutputs,
      extraVars: (exec.variables.vars as Record<string, unknown>) || {},
    });

    const isResumeDue = exec.waitState.resumeAt && Date.parse(exec.waitState.resumeAt) <= nowMs;
    const isTimedOut = exec.waitState.timeoutAt && Date.parse(exec.waitState.timeoutAt) <= nowMs;
    let conditionMet = false;
    if (exec.waitState.kind === 'until_condition' && exec.waitState.conditionGroup) {
      conditionMet = evaluateConditionGroup(exec.waitState.conditionGroup as TriggerConditionGroup, liveVars, { now }).passed;
    }

    if (!isResumeDue && !isTimedOut && !conditionMet) continue;
    try {
      const handle = isTimedOut && !isResumeDue && !conditionMet ? exec.waitState.timeoutHandle || 'timeout' : exec.waitState.nextHandle || 'default';
      await continueExecution(exec, wf, graph, liveVars, { ...deps, tenantId: exec.tenantId }, {
        resumeFromWait: true,
        resumeHandleOverride: handle,
      });
      if (isTimedOut && !isResumeDue && !conditionMet) timedOut += 1;
      else resumed += 1;
    } catch (err) {
      exec.status = 'failed';
      exec.error = err instanceof Error ? err.message : String(err);
      saveDurableExecution(exec);
      failed += 1;
    }
  }
  return { resumed, timedOut, failed };
}

/**
 * Notifies waiting executions when an incoming event arrives (handles
 * `wait_until_event` and `stop_on_reply` / `cancelOnReply`).
 */
export async function notifyWaitingWorkflowsOfEvent(params: {
  tenantId: string;
  eventName: string;
  contactId?: string;
  conversationId?: string;
  payload?: Record<string, unknown>;
  deps: Omit<GraphExecutionDeps, 'tenantId'>;
}): Promise<{ resumed: number; cancelledOnReply: number }> {
  let resumed = 0;
  let cancelledOnReply = 0;
  const isInboundReply = /message.*received|customer.*reply|incoming/i.test(params.eventName);

  for (const exec of listWaitingExecutions({ tenantId: params.tenantId })) {
    const sameContact = params.contactId && exec.contactId === params.contactId;
    const sameConv = params.conversationId && exec.conversationId === params.conversationId;
    if (!sameContact && !sameConv) continue;

    // Stop on Reply cancels waiting execution immediately
    if (isInboundReply && exec.waitState?.cancelOnReply) {
      exec.status = 'cancelled';
      exec.finalOutcome = 'Stopped on customer reply';
      exec.completedAt = new Date().toISOString();
      exec.waitState = undefined;
      saveDurableExecution(exec);
      cancelledOnReply += 1;
      continue;
    }

    // Wait Until Event resumes from waiting node
    if (exec.waitState?.kind === 'until_event' && exec.waitState.expectedEvent === params.eventName) {
      const wf = params.deps.store.workflows.find((w) => w.id === exec.workflowId && w.tenantId === params.tenantId);
      if (!wf) continue;
      const graph = resolveExecutionGraph(wf, exec.pinnedVersion);
      const liveVars = buildRuntimeVariableContext({
        store: params.deps.store,
        tenantId: params.tenantId,
        workflow: wf,
        executionId: exec.id,
        triggerEvent: exec.triggerEvent,
        triggerPayload: params.payload || {},
        contactId: exec.contactId,
        conversationId: exec.conversationId,
        actionOutputs: exec.actionOutputs,
      });
      await continueExecution(exec, wf, graph, liveVars, { ...params.deps, tenantId: params.tenantId }, {
        resumeFromWait: true,
        resumeHandleOverride: exec.waitState.nextHandle || 'default',
      });
      resumed += 1;
    }
  }
  return { resumed, cancelledOnReply };
}

export function pauseWorkflowExecution(tenantId: string, execId: string): DurableWorkflowExecution | null {
  const exec = getDurableExecution(tenantId, execId);
  if (!exec || (exec.status !== 'waiting' && exec.status !== 'running')) return null;
  exec.status = 'paused';
  saveDurableExecution(exec);
  return exec;
}

export async function resumeWorkflowExecution(
  execId: string,
  deps: GraphExecutionDeps
): Promise<DurableWorkflowExecution | null> {
  const exec = getDurableExecution(deps.tenantId, execId);
  if (!exec || exec.status !== 'paused') return null;
  const wf = deps.store.workflows.find((w) => w.id === exec.workflowId && w.tenantId === deps.tenantId);
  if (!wf) return null;
  const graph = resolveExecutionGraph(wf, exec.pinnedVersion);
  const liveVars = buildRuntimeVariableContext({
    store: deps.store,
    tenantId: deps.tenantId,
    workflow: wf,
    executionId: exec.id,
    triggerEvent: exec.triggerEvent,
    triggerPayload: ((exec.variables.trigger as any)?.payload as Record<string, unknown>) || {},
    contactId: exec.contactId,
    conversationId: exec.conversationId,
    actionOutputs: exec.actionOutputs,
  });
  exec.status = 'running';
  return continueExecution(exec, wf, graph, liveVars, deps, { resumeFromWait: Boolean(exec.waitState) });
}

export function cancelWorkflowExecution(tenantId: string, execId: string): DurableWorkflowExecution | null {
  const exec = getDurableExecution(tenantId, execId);
  if (!exec || exec.status === 'completed' || exec.status === 'cancelled') return null;
  exec.status = 'cancelled';
  exec.finalOutcome = 'Cancelled by administrator';
  exec.completedAt = new Date().toISOString();
  exec.waitState = undefined;
  saveDurableExecution(exec);
  return exec;
}

/**
 * Safely replays a failed/DLQ execution from its failed node (or an explicit node ID),
 * preserving previous action outputs and idempotency keys so already-sent messages are not duplicated.
 */
export async function replayWorkflowExecution(
  execId: string,
  deps: GraphExecutionDeps,
  options?: { fromNodeId?: string }
): Promise<DurableWorkflowExecution | null> {
  const source = getDurableExecution(deps.tenantId, execId);
  if (!source) return null;
  const wf = deps.store.workflows.find((w) => w.id === source.workflowId && w.tenantId === deps.tenantId);
  if (!wf) return null;
  const graph = resolveExecutionGraph(wf, source.pinnedVersion);
  const startNodeId =
    options?.fromNodeId ||
    source.failedNodeId ||
    source.currentNodeId ||
    graph.nodes.find((n) => n.kind === 'trigger')?.id;
  if (!startNodeId || !graph.nodes.some((n) => n.id === startNodeId)) {
    return null;
  }

  const now = deps.nowOverride ? deps.nowOverride() : new Date();
  const replayed: DurableWorkflowExecution = {
    id: createExecutionId(),
    tenantId: deps.tenantId,
    workflowId: wf.id,
    workflowName: wf.name,
    pinnedVersion: source.pinnedVersion,
    contactId: source.contactId,
    contactName: source.contactName,
    conversationId: source.conversationId,
    triggerEvent: source.triggerEvent,
    testMode: source.testMode,
    status: 'running',
    currentNodeId: startNodeId,
    variables: JSON.parse(JSON.stringify(source.variables || {})),
    actionOutputs: JSON.parse(JSON.stringify(source.actionOutputs || {})),
    loopCounters: JSON.parse(JSON.stringify(source.loopCounters || {})),
    executedIdempotencyKeys: [...(source.executedIdempotencyKeys || [])],
    nodeTraces: [],
    retryCount: (source.retryCount || 0) + 1,
    replayedFromExecutionId: source.id,
    replayedFromNodeId: startNodeId,
    startedAt: now.toISOString(),
    updatedAt: now.toISOString(),
    durationMs: 0,
  };
  const liveVars = buildRuntimeVariableContext({
    store: deps.store,
    tenantId: deps.tenantId,
    workflow: wf,
    executionId: replayed.id,
    triggerEvent: source.triggerEvent,
    triggerPayload: ((source.variables.trigger as any)?.payload as Record<string, unknown>) || {},
    contactId: source.contactId,
    conversationId: source.conversationId,
    actionOutputs: replayed.actionOutputs,
    extraVars: (source.variables.vars as Record<string, unknown>) || {},
  });
  saveDurableExecution(replayed);
  return continueExecution(replayed, wf, graph, liveVars, deps, { resumeFromWait: false });
}

/**
 * Generates a structured plain-language explanation of any workflow graph for "Explain Workflow".
 */
export function explainWorkflowGraph(wf: Workflow): WorkflowExplainReport {
  const graph = getWorkflowGraph(wf);
  const triggers = graph.nodes.filter((n) => n.kind === 'trigger' && n.enabled !== false);
  const enrollmentMode: 'OR' | 'AND' =
    (wf.settings as any)?.enrollmentMode === 'AND' ||
    triggers.some((t) => t.config?.enrollmentMode === 'AND')
      ? 'AND'
      : 'OR';
  const integrations = new Set<string>();
  const warnings: string[] = [];

  const steps = graph.nodes
    .filter((n) => n.kind !== 'trigger')
    .map((n) => {
      const outHandles = graph.edges.filter((e) => e.sourceNodeId === n.id).map((e) => e.sourceHandle || 'default');
      if (n.actionId?.startsWith('drive.') || n.actionId?.includes('from_drive')) integrations.add('Google Drive');
      if (n.actionId?.startsWith('whatsapp.') || n.actionId?.includes('whatsapp')) integrations.add('WhatsApp');
      if (n.actionId?.startsWith('facebook.')) integrations.add('Facebook');
      if (n.actionId?.startsWith('instagram.')) integrations.add('Instagram');
      if (n.actionId?.startsWith('tiktok.')) integrations.add('TikTok');
      if (n.actionId === 'http.request' || n.actionId === 'webhook.send' || n.kind === 'http_request') integrations.add('HTTP / Webhook');
      if (n.actionId?.startsWith('ai.')) integrations.add('AI Provider');
      if (n.enabled === false) warnings.push(`Step "${n.label}" is disabled.`);
      return {
        id: n.id,
        kind: n.kind,
        label: n.label,
        summary: n.subtitle || n.actionId || n.kind,
        branches: outHandles.length > 0 ? Array.from(new Set(outHandles)) : undefined,
      };
    });

  const triggerSummaries = triggers.map((t) => {
    const ev = String(t.config?.eventType || '').trim();
    return {
      id: t.id,
      eventType: ev || 'on_demand',
      label: t.label,
      summary: ev
        ? t.config?.specificTag
          ? `Event ${ev} (tag: ${t.config.specificTag})`
          : ev
        : 'On-Demand / AI only (no automatic event)',
    };
  });

  if (triggers.length === 0) {
    warnings.push('No automatic trigger node configured — runs only when invoked manually, as a sub-workflow, or by AI on demand.');
  } else if (triggers.every((t) => !String(t.config?.eventType || '').trim())) {
    warnings.push('Trigger event is empty — runs only when invoked manually, as a sub-workflow, or by AI on demand.');
  }

  const safeguards: string[] = [
    `Loop guard: max ${MAX_STEPS_PER_RUN} steps per run`,
    `Sub-workflow recursion limit: ${MAX_SUBWORKFLOW_DEPTH} levels`,
    `Dead Letter Queue: ${wf.settings?.deadLetterQueueEnabled !== false ? 'enabled' : 'disabled'}`,
    `Rate limit: ${wf.settings?.rateLimitPerMinute || 60} runs/min`,
    `Tenant isolation enforced`,
  ];

  const summaryText = `Workflow "${wf.name}" (v${wf.publishedVersion || wf.version}, ${wf.status}) starts when ${
    triggerSummaries.length > 0
      ? triggerSummaries.map((t) => t.summary).join(enrollmentMode === 'AND' ? ' AND ' : ' OR ')
      : 'invoked on demand (manual / Sub-Workflow / AI)'
  }, then runs ${steps.length} step(s)${integrations.size > 0 ? ` using ${Array.from(integrations).join(', ')}` : ''}.`;

  return {
    workflowId: wf.id,
    workflowName: wf.name,
    version: wf.version,
    publishedVersion: wf.publishedVersion,
    status: wf.status,
    enrollmentMode,
    triggers: triggerSummaries,
    steps,
    integrationsUsed: Array.from(integrations),
    safeguards,
    warnings,
    summaryText,
  };
}
