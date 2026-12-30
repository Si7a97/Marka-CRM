import crypto from 'node:crypto';
import type {
  AppStoreData,
  DurableNodeExecutionTrace,
  DurableWorkflowExecution,
  TriggerConditionGroup,
  Workflow,
  WorkflowEdge,
  WorkflowGraphDefinition,
  WorkflowNode,
} from '../../src/types.ts';
import type { OutgoingDispatcher } from '../outgoingDispatcher.ts';
import { evaluateConditionGroup, normalizeToConditionGroup } from '../conditionEngine.ts';
import { executeWorkflowAction } from './actionRegistry.ts';
import {
  buildRuntimeVariableContext,
  redactSensitiveData,
  resolveTemplateString,
} from './variableEngine.ts';
import {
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
}

const MAX_STEPS_PER_RUN = 120;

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
  deps: GraphExecutionDeps;
}): Promise<DurableWorkflowExecution> {
  const { workflow, deps } = params;
  const now = deps.nowOverride ? deps.nowOverride() : new Date();
  const testMode = Boolean(params.testMode);

  // Strict tenant isolation
  if (workflow.tenantId !== deps.tenantId) {
    throw new Error('Cross-tenant workflow execution rejected.');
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
  const startNode =
    (params.startNodeId ? graph.nodes.find((n) => n.id === params.startNodeId) : undefined) ||
    graph.nodes.find((n) => n.kind === 'trigger' && n.enabled !== false) ||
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

  while (currentId && stepsExecuted < MAX_STEPS_PER_RUN) {
    if (exec.status === 'paused' || exec.status === 'cancelled') break;
    const node: WorkflowNode | undefined = graph.nodes.find((n) => n.id === currentId);
    if (!node) {
      exec.status = 'failed';
      exec.error = `Node "${currentId}" not found in pinned workflow v${exec.pinnedVersion}.`;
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
        onAddToWorkflow: async (targetWfId, cid, vars) => {
          const targetWf = deps.store.workflows.find((w) => w.id === targetWfId && w.tenantId === deps.tenantId);
          if (!targetWf) throw new Error('Target workflow not found in tenant.');
          const child = await startWorkflowGraphExecution({
            workflow: targetWf,
            triggerEvent: `workflow.enrolled_from:${workflow.id}`,
            triggerPayload: vars || {},
            contactId: cid,
            testMode: exec.testMode,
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

    // --- RATE LIMIT / ERROR HANDLER / RETRY ---
    if (node.kind === 'rate_limit' || node.kind === 'error_handler' || node.kind === 'retry') {
      exec.nodeTraces.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeKind: node.kind,
        status: 'completed',
        startedAt: new Date(nodeStart).toISOString(),
        finishedAt: new Date(nowFn().getTime()).toISOString(),
        durationMs: 1,
        attempts: 1,
        output: { passed: true },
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
      },
      { maxRetriesOverride: node.retries }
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
      if (node.onError === 'skip_continue') {
        currentId = findNextEdge(graph, node.id, 'default')?.targetNodeId;
        exec.currentNodeId = currentId;
        continue;
      }
      exec.status = 'failed';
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
