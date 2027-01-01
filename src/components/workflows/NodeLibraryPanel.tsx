import { useMemo, useState } from 'react';
import {
  Activity,
  Clock,
  Flag,
  GitBranch,
  Globe,
  LogOut,
  Plus,
  Repeat,
  Search,
  ShieldAlert,
  ShieldOff,
  Split,
  Square,
  Timer,
  Workflow as WorkflowIcon,
  Zap,
} from 'lucide-react';
import type { WorkflowActionDefinitionPublic, WorkflowNodeKind } from '../../types.ts';

interface NodeLibraryPanelProps {
  actions: WorkflowActionDefinitionPublic[];
  onAddControlNode: (kind: WorkflowNodeKind, label: string, subtitle: string, config?: Record<string, any>) => void;
  onAddActionNode: (action: WorkflowActionDefinitionPublic) => void;
}

const CONTROL_NODES: Array<{
  kind: WorkflowNodeKind;
  label: string;
  subtitle: string;
  icon: typeof GitBranch;
  config: Record<string, any>;
}> = [
  { kind: 'trigger', label: 'Trigger (Optional)', subtitle: 'Event start or empty for AI / on-demand', icon: Zap, config: { eventType: '' } },
  { kind: 'if_else', label: 'IF / ELSE IF / ELSE', subtitle: 'Multi-branch nested AND/OR/NOT conditions', icon: GitBranch, config: { branches: [{ id: 'if_1', label: 'IF', conditionGroup: { id: 'g_1', logic: 'AND', items: [] } }] } },
  { kind: 'wait', label: 'Wait / Delay', subtitle: 'Duration, condition, event, or date', icon: Clock, config: { waitMode: 'duration', delayMinutes: 5, cancelIfCustomerReplies: false } },
  { kind: 'goal', label: 'Goal', subtitle: 'Exit workflow early when met', icon: Flag, config: { exitOnGoal: true, conditionGroup: { id: 'g_goal', logic: 'AND', items: [] } } },
  { kind: 'stop_on_reply', label: 'Stop on Reply', subtitle: 'Arm customer reply exit guard', icon: ShieldAlert, config: {} },
  { kind: 'business_hours', label: 'Business Hours', subtitle: 'Timezone-aware open/closed branch', icon: Timer, config: { timezone: 'Africa/Cairo', startTime: '09:00', endTime: '18:00', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] } },
  { kind: 'split_traffic', label: 'Split / A/B Test', subtitle: 'Weighted traffic split branches', icon: Split, config: { variants: [{ id: 'variant_a', label: 'A', weight: 50 }, { id: 'variant_b', label: 'B', weight: 50 }] } },
  { kind: 'loop', label: 'Bounded Loop', subtitle: 'Safe loop (max 1–50 iterations)', icon: Repeat, config: { maxIterations: 3 } },
  { kind: 'add_to_workflow', label: 'Add to Workflow', subtitle: 'Enroll contact into another flow', icon: WorkflowIcon, config: {} },
  { kind: 'remove_from_workflow', label: 'Remove from Workflow', subtitle: 'Cancel active waits for contact', icon: WorkflowIcon, config: {} },
  { kind: 'http_request', label: 'HTTP Request', subtitle: 'SSRF-safe webhook & JSON mapping', icon: Globe, config: { method: 'POST', url: '', timeoutMs: 10000, responseMappings: [] } },
  { kind: 'switch', label: 'Switch / Multi-Branch', subtitle: 'Match named cases plus default branch', icon: GitBranch, config: { field: '', cases: [{ id: 'case_1', label: 'Case 1', value: '' }] } },
  { kind: 'for_each', label: 'For Each Loop', subtitle: 'Iterate bounded array (max 50 items)', icon: Repeat, config: { itemsPath: 'trigger.payload.items', maxItems: 20 } },
  { kind: 'parallel', label: 'Parallel Branches', subtitle: 'Run independent branches concurrently', icon: Split, config: { branches: [{ id: 'branch_a', label: 'Branch A' }, { id: 'branch_b', label: 'Branch B' }] } },
  { kind: 'join', label: 'Parallel Join', subtitle: 'Converge parallel execution branches', icon: Split, config: {} },
  { kind: 'transform', label: 'Transform & Variables', subtitle: 'Safe text, math, date & variable ops', icon: Activity, config: { operation: 'trim', inputExpression: '', targetVar: 'result', arg: '' } },
  { kind: 'jump_to_goal', label: 'Jump to Goal', subtitle: 'Jump directly to a Goal node', icon: Flag, config: { targetGoalNodeId: '' } },
  { kind: 'sub_workflow', label: 'Call Sub-Workflow', subtitle: 'Invoke another workflow with I/O mapping', icon: WorkflowIcon, config: { targetWorkflowId: '', inputMapping: {}, outputMapping: {} } },
  { kind: 'return_output', label: 'Return Output', subtitle: 'Return output vars to caller workflow', icon: Square, config: { outputs: {} } },
  { kind: 'rate_limit', label: 'Rate Limit', subtitle: 'Throttle execution throughput', icon: Activity, config: { limitPerMinute: 30 } },
  { kind: 'retry', label: 'Retry Policy', subtitle: 'Set retry attempts for next step', icon: Repeat, config: { maxRetries: 2 } },
  { kind: 'error_handler', label: 'Error Handler', subtitle: 'Guard downstream failure path', icon: ShieldAlert, config: {} },
  { kind: 'exit', label: 'Exit Workflow', subtitle: 'Stop execution immediately', icon: LogOut, config: {} },
  { kind: 'end', label: 'End Node', subtitle: 'Clean terminal node', icon: Square, config: {} },
];

const PLATFORM_ORDER = [
  'Tags',
  'Contacts',
  'Google Drive',
  'Storage',
  'WhatsApp Private',
  'WhatsApp Groups',
  'Facebook Messenger',
  'Facebook Pages',
  'Instagram',
  'TikTok',
  'CRM',
  'Conversations & Inbox',
  'Messages & Communication',
  'Opportunities & Pipelines',
  'Tasks',
  'Knowledge Base & AI',
  'Notifications',
  'Webhook & HTTP',
  'System',
  'WhatsApp',
  'Appointments & Calendar',
  'Products, Orders & Payments',
  'Google Workspace',
  'GHL Integration',
];

function getStatusBadge(avail: WorkflowActionDefinitionPublic['availability']) {
  if (avail === 'implemented') return { label: 'Live', color: 'var(--ar-success)' };
  if (avail === 'requires_approval') return { label: 'Needs Approval', color: 'var(--ar-warning)' };
  if (avail === 'disconnected') return { label: 'Disconnected', color: 'var(--ar-text-muted)' };
  if (avail === 'temporarily_unavailable') return { label: 'Unavailable', color: 'var(--ar-warning)' };
  if (avail === 'unsupported') return { label: 'Unsupported', color: 'var(--ar-danger)' };
  return { label: 'Not Connected', color: 'var(--ar-text-muted)' };
}

export function NodeLibraryPanel({ actions, onAddControlNode, onAddActionNode }: NodeLibraryPanelProps) {
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'controls' | 'actions'>('actions');
  const [catFilter, setCatFilter] = useState('ALL');
  const [executableOnly, setExecutableOnly] = useState(false);

  const categories = useMemo(() => {
    const present = Array.from(new Set(actions.map((a) => a.category)));
    return present.sort((a, b) => {
      const ia = PLATFORM_ORDER.indexOf(a);
      const ib = PLATFORM_ORDER.indexOf(b);
      if (ia === -1 && ib === -1) return a.localeCompare(b);
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
  }, [actions]);

  const filteredActions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return actions.filter((a) => {
      if (executableOnly && a.availability !== 'implemented') return false;
      if (catFilter !== 'ALL' && a.category !== catFilter) return false;
      if (!q) return true;
      return (
        a.displayName.toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        (a.platform || '').toLowerCase().includes(q)
      );
    });
  }, [actions, search, catFilter, executableOnly]);

  const groupedActions = useMemo(() => {
    const groups = new Map<string, WorkflowActionDefinitionPublic[]>();
    for (const act of filteredActions) {
      const list = groups.get(act.category) || [];
      list.push(act);
      groups.set(act.category, list);
    }
    return categories
      .filter((c) => groups.has(c))
      .map((c) => ({ category: c, items: groups.get(c)! }));
  }, [filteredActions, categories]);

  const filteredControls = useMemo(() => {
    const q = search.trim().toLowerCase();
    return CONTROL_NODES.filter(
      (c) => !q || c.label.toLowerCase().includes(q) || c.subtitle.toLowerCase().includes(q)
    );
  }, [search]);

  return (
    <div
      className="h-full flex flex-col rounded-xl border overflow-hidden"
      style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
    >
      <div className="p-3 border-b space-y-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute start-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--ar-text-muted)' }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search platforms, actions..."
            className="w-full ps-8 pe-2.5 py-1.5 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          />
        </div>
        <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
          <button
            type="button"
            onClick={() => setTab('actions')}
            className="py-1 rounded text-[11px] font-medium cursor-pointer"
            style={tab === 'actions' ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' } : { color: 'var(--ar-text-muted)' }}
          >
            Actions ({actions.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('controls')}
            className="py-1 rounded text-[11px] font-medium cursor-pointer"
            style={tab === 'controls' ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' } : { color: 'var(--ar-text-muted)' }}
          >
            Flow Control
          </button>
        </div>
        {tab === 'actions' && (
          <div className="space-y-1.5">
            <select
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="w-full px-2 py-1 rounded-lg border text-[11px]"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            >
              <option value="ALL">All Platforms & Categories</option>
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <label className="flex items-center gap-1.5 text-[10px] px-1 cursor-pointer select-none" style={{ color: 'var(--ar-text-muted)' }}>
              <input
                type="checkbox"
                checked={executableOnly}
                onChange={(e) => setExecutableOnly(e.target.checked)}
                className="rounded"
              />
              Executable only (hide unconfigured)
            </label>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-2">
        {tab === 'controls' ? (
          filteredControls.map((c) => {
            const Icon = c.icon;
            return (
              <button
                key={c.kind}
                type="button"
                onClick={() => onAddControlNode(c.kind, c.label, c.subtitle, c.config)}
                className="w-full text-start p-2 rounded-lg border flex items-start gap-2 hover:opacity-90 cursor-pointer"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border-subtle)' }}
              >
                <Icon className="w-3.5 h-3.5 mt-0.5 shrink-0" style={{ color: 'var(--ar-primary-ink)' }} />
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold truncate" style={{ color: 'var(--ar-text)' }}>{c.label}</div>
                  <div className="text-[10px] truncate" style={{ color: 'var(--ar-text-muted)' }}>{c.subtitle}</div>
                </div>
                <Plus className="w-3 h-3 mt-1 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
              </button>
            );
          })
        ) : (
          groupedActions.map((group) => (
            <div key={group.category} className="space-y-1">
              <div className="px-1 pt-1 text-[10px] font-semibold uppercase tracking-wide flex items-center justify-between" style={{ color: 'var(--ar-text-muted)' }}>
                <span className="truncate">{group.category}</span>
                <span className="font-mono">{group.items.length}</span>
              </div>
              {group.items.map((act) => {
                const badge = getStatusBadge(act.availability);
                const isLive = act.availability === 'implemented';
                return (
                  <button
                    key={act.id}
                    type="button"
                    onClick={() => onAddActionNode(act)}
                    className="w-full text-start p-2 rounded-lg border flex items-start justify-between gap-2 hover:opacity-90 cursor-pointer"
                    style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border-subtle)', opacity: isLive ? 1 : 0.8 }}
                    title={act.unavailableReason || act.approvalNote || act.description}
                  >
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold truncate flex items-center gap-1" style={{ color: 'var(--ar-text)' }}>
                        {!isLive && <ShieldOff className="w-3 h-3 shrink-0" style={{ color: badge.color }} />}
                        <span className="truncate">{act.displayName}</span>
                      </div>
                      <div className="text-[9px] font-mono truncate flex items-center gap-1" style={{ color: 'var(--ar-text-muted)' }}>
                        <span style={{ color: badge.color }}>{badge.label}</span>
                        {act.requiresApproval && <span>· Approval</span>}
                        {act.requiredScopes?.length ? <span>· {act.requiredScopes[0]}</span> : null}
                      </div>
                    </div>
                    <Plus className="w-3 h-3 mt-1 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
