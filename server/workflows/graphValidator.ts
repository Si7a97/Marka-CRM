import type {
  WorkflowGraphDefinition,
  WorkflowValidationIssue,
  WorkflowValidationResult,
} from '../../src/types.ts';
import { getWorkflowAction } from './actionRegistry.ts';
import { extractTemplateVariables } from './variableEngine.ts';

function hasPermissionSet(userPermissions: string[], required: string[]): boolean {
  if (userPermissions.includes('*')) return true;
  return required.every((perm) => userPermissions.includes(perm));
}

/**
 * Validates a workflow graph before publishing or executing.
 * Checks start node, unreachable nodes, broken edges, unsupported actions,
 * permissions, required params, unbounded loops, and wait configs.
 */
export function validateWorkflowGraph(
  graph: WorkflowGraphDefinition,
  options?: { userPermissions?: string[] }
): WorkflowValidationResult {
  const issues: WorkflowValidationIssue[] = [];
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const nodeIds = new Set(nodes.map((n) => n.id));

  if (nodes.length === 0) {
    issues.push({ severity: 'error', code: 'empty_graph', message: 'Workflow graph has no nodes.' });
    return { valid: false, issues };
  }

  // 1. Trigger / Start node check (optional: empty/triggerless workflows are allowed for on-demand / AI execution)
  const triggers = nodes.filter((n) => n.kind === 'trigger');
  if (triggers.length === 0) {
    issues.push({
      severity: 'warning',
      code: 'no_trigger_node',
      message: 'No Trigger node configured. This workflow will only run when invoked manually, as a Sub-Workflow, or by AI on demand.',
    });
  }

  // 2. Invalid connections check
  for (const edge of edges) {
    if (!nodeIds.has(edge.sourceNodeId)) {
      issues.push({
        severity: 'error',
        code: 'invalid_edge_source',
        message: `Connection "${edge.id}" references missing source node "${edge.sourceNodeId}".`,
      });
    }
    if (!nodeIds.has(edge.targetNodeId)) {
      issues.push({
        severity: 'error',
        code: 'invalid_edge_target',
        message: `Connection "${edge.id}" references missing target node "${edge.targetNodeId}".`,
      });
    }
    if (edge.sourceNodeId === edge.targetNodeId) {
      issues.push({
        severity: 'error',
        code: 'self_loop_edge',
        nodeId: edge.sourceNodeId,
        message: `Node "${edge.sourceNodeId}" connects directly to itself.`,
      });
    }
  }

  // 3. Reachability from triggers (or zero in-degree entry nodes when triggerless)
  const incomingCount = new Map<string, number>();
  for (const node of nodes) incomingCount.set(node.id, 0);
  const reachable = new Set<string>();
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adjacency.get(edge.sourceNodeId) || [];
    list.push(edge.targetNodeId);
    adjacency.set(edge.sourceNodeId, list);
    if (incomingCount.has(edge.targetNodeId)) {
      incomingCount.set(edge.targetNodeId, (incomingCount.get(edge.targetNodeId) || 0) + 1);
    }
  }
  const entryNodes =
    triggers.length > 0
      ? triggers
      : nodes.filter((n) => n.kind !== 'end' && (incomingCount.get(n.id) || 0) === 0);
  const stack = entryNodes.map((t) => t.id);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (reachable.has(cur)) continue;
    reachable.add(cur);
    for (const nxt of adjacency.get(cur) || []) {
      if (!reachable.has(nxt)) stack.push(nxt);
    }
  }
  for (const node of nodes) {
    if (node.kind !== 'trigger' && !reachable.has(node.id)) {
      issues.push({
        severity: 'warning',
        code: 'unreachable_node',
        nodeId: node.id,
        message:
          triggers.length > 0
            ? `Node "${node.label}" is not reachable from any Trigger node.`
            : `Node "${node.label}" is not reachable from the start of the workflow.`,
      });
    }
  }

  // 4. Cycle detection (must pass through a bounded `loop` node)
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const dfsCycle = (id: string, pathHasLoop: boolean) => {
    if (inStack.has(id)) {
      if (!pathHasLoop) {
        issues.push({
          severity: 'error',
          code: 'unbounded_loop',
          nodeId: id,
          message: `Unbounded cycle detected involving node "${nodeMap.get(id)?.label || id}". Use a bounded Loop node.`,
        });
      }
      return;
    }
    if (visited.has(id)) return;
    visited.add(id);
    inStack.add(id);
    const nodeKind = nodeMap.get(id)?.kind;
    const hasLoop = pathHasLoop || nodeKind === 'loop' || nodeKind === 'for_each';
    for (const nxt of adjacency.get(id) || []) {
      dfsCycle(nxt, hasLoop);
    }
    inStack.delete(id);
  };
  for (const entry of entryNodes) dfsCycle(entry.id, false);
  for (const node of nodes) {
    if (!visited.has(node.id)) dfsCycle(node.id, false);
  }

  // 5. Per-node validation
  for (const node of nodes) {
    const cfg = node.config || {};
    const outEdges = edges.filter((e) => e.sourceNodeId === node.id);

    if (node.kind === 'trigger' && !String(cfg.eventType || '').trim()) {
      issues.push({
        severity: 'warning',
        code: 'empty_trigger_event',
        nodeId: node.id,
        message: `Trigger "${node.label}" has no event selected. This workflow will only run on demand (manual, Sub-Workflow, or AI).`,
      });
    }

    if (node.kind === 'action') {
      if (!node.actionId) {
        issues.push({
          severity: 'warning',
          code: 'legacy_action_node',
          nodeId: node.id,
          message: `Action "${node.label}" has no canonical Action Registry ID bound.`,
        });
      } else {
        const def = getWorkflowAction(node.actionId);
        if (!def) {
          issues.push({
            severity: 'error',
            code: 'unknown_action',
            nodeId: node.id,
            message: `Action "${node.actionId}" is not registered in the Action Registry.`,
          });
        } else {
          if (def.availability === 'unsupported') {
            issues.push({
              severity: 'error',
              code: 'unsupported_action',
              nodeId: node.id,
              message: `Action "${def.displayName}" is unsupported: ${def.unavailableReason || 'not available'}.`,
            });
          } else if (def.availability === 'configurable_not_connected') {
            issues.push({
              severity: 'warning',
              code: 'action_not_connected',
              nodeId: node.id,
              message: `Action "${def.displayName}" is not yet connected to a live integration.`,
            });
          }
          if (options?.userPermissions && !hasPermissionSet(options.userPermissions, def.requiredPermissions)) {
            issues.push({
              severity: 'error',
              code: 'missing_permission',
              nodeId: node.id,
              message: `Missing required permission(s) for "${def.displayName}": ${def.requiredPermissions.join(', ')}.`,
            });
          }
          for (const field of def.inputFields) {
            if (!field.required) continue;
            const val = cfg.params?.[field.key] ?? cfg[field.key];
            if (val === undefined || val === null || String(val).trim() === '') {
              issues.push({
                severity: 'error',
                code: 'missing_required_param',
                nodeId: node.id,
                message: `Action "${node.label}" is missing required field "${field.label}".`,
              });
            }
          }
        }
      }
    }

    if ((node.kind === 'wait' || node.kind === 'delay') && node.enabled !== false) {
      const mode = String(cfg.waitMode || cfg.delayMode || 'duration');
      if (mode === 'duration' || mode === 'relative') {
        const secs =
          Number(cfg.delayDays || 0) * 86400 +
          Number(cfg.delayHours || 0) * 3600 +
          Number(cfg.delayMinutes || 0) * 60 +
          Number(cfg.delaySeconds || 0);
        if (!Number.isFinite(secs) || secs < 0) {
          issues.push({
            severity: 'error',
            code: 'invalid_wait_duration',
            nodeId: node.id,
            message: `Wait node "${node.label}" has an invalid duration.`,
          });
        }
      } else if (mode === 'until_date' && !cfg.targetDate) {
        issues.push({
          severity: 'error',
          code: 'missing_wait_date',
          nodeId: node.id,
          message: `Wait Until Date node "${node.label}" requires a target date.`,
        });
      } else if (mode === 'until_event' && !cfg.expectedEvent) {
        issues.push({
          severity: 'error',
          code: 'missing_wait_event',
          nodeId: node.id,
          message: `Wait Until Event node "${node.label}" requires an event name.`,
        });
      }
    }

    if (node.kind === 'loop') {
      const maxIter = Number(cfg.maxIterations || 0);
      if (!Number.isFinite(maxIter) || maxIter < 1 || maxIter > 50) {
        issues.push({
          severity: 'error',
          code: 'invalid_loop_bound',
          nodeId: node.id,
          message: `Loop node "${node.label}" must specify maxIterations between 1 and 50.`,
        });
      }
    }

    if (node.kind === 'http_request') {
      if (!cfg.url || typeof cfg.url !== 'string' || !cfg.url.trim()) {
        issues.push({
          severity: 'error',
          code: 'missing_http_url',
          nodeId: node.id,
          message: `HTTP Request node "${node.label}" requires a URL.`,
        });
      }
    }

    if (node.kind === 'switch') {
      const cases = Array.isArray(cfg.cases) ? cfg.cases : [];
      if (cases.length === 0) {
        issues.push({
          severity: 'warning',
          code: 'switch_no_cases',
          nodeId: node.id,
          message: `Switch node "${node.label}" has no cases configured; only the default branch will run.`,
        });
      }
    }

    if (node.kind === 'for_each') {
      if (!cfg.itemsPath || typeof cfg.itemsPath !== 'string' || !cfg.itemsPath.trim()) {
        issues.push({
          severity: 'error',
          code: 'missing_foreach_path',
          nodeId: node.id,
          message: `For Each node "${node.label}" must specify an itemsPath (e.g. trigger.payload.items).`,
        });
      }
      const maxItems = Number(cfg.maxItems ?? 50);
      if (!Number.isFinite(maxItems) || maxItems < 1 || maxItems > 50) {
        issues.push({
          severity: 'error',
          code: 'invalid_foreach_bound',
          nodeId: node.id,
          message: `For Each node "${node.label}" must keep maxItems between 1 and 50.`,
        });
      }
    }

    if (node.kind === 'transform') {
      const targetVar = String(cfg.targetVar || '').trim();
      if (!targetVar) {
        issues.push({
          severity: 'error',
          code: 'missing_transform_target',
          nodeId: node.id,
          message: `Transform node "${node.label}" requires a targetVar name.`,
        });
      } else if (/(__proto__|constructor|prototype)/.test(targetVar)) {
        issues.push({
          severity: 'error',
          code: 'invalid_transform_target',
          nodeId: node.id,
          message: `Transform node "${node.label}" uses a forbidden variable name: "${targetVar}".`,
        });
      }
    }

    if (node.kind === 'jump_to_goal') {
      const targetId = String(cfg.targetGoalNodeId || '').trim();
      const targetNode = targetId ? nodeMap.get(targetId) : undefined;
      if (!targetNode || targetNode.kind !== 'goal') {
        issues.push({
          severity: 'error',
          code: 'invalid_goal_target',
          nodeId: node.id,
          message: `Jump to Goal node "${node.label}" must target an existing Goal node in this workflow.`,
        });
      }
    }

    if (node.kind === 'sub_workflow') {
      const targetWfId = String(cfg.targetWorkflowId || '').trim();
      if (!targetWfId) {
        issues.push({
          severity: 'error',
          code: 'missing_sub_workflow_target',
          nodeId: node.id,
          message: `Sub-Workflow node "${node.label}" must select a target workflow.`,
        });
      }
    }

    if (
      (node.kind === 'if_else' || node.kind === 'condition' || node.kind === 'business_hours' || node.kind === 'switch') &&
      outEdges.length === 0
    ) {
      issues.push({
        severity: 'warning',
        code: 'broken_branch',
        nodeId: node.id,
        message: `Branch node "${node.label}" has no outgoing paths.`,
      });
    }

    // Warn on suspicious variable syntax (prototype segments)
    const vars = extractTemplateVariables(cfg);
    for (const v of vars) {
      if (/(__proto__|constructor|prototype)/.test(v)) {
        issues.push({
          severity: 'error',
          code: 'invalid_variable',
          nodeId: node.id,
          message: `Node "${node.label}" contains a forbidden variable path: "${v}".`,
        });
      }
    }
  }

  return {
    valid: !issues.some((i) => i.severity === 'error'),
    issues,
  };
}
