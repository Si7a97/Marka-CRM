import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Braces,
  CheckCircle2,
  Copy,
  FlaskConical,
  HardDrive,
  Loader2,
  Plus,
  Search,
  Tag as TagIcon,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DurableNodeExecutionTrace,
  EventFieldSchema,
  Pipeline,
  RegisteredEventDefinition,
  StorageFileRecord,
  Tag,
  TeamUser,
  TriggerConditionGroup,
  Workflow,
  WorkflowActionDefinitionPublic,
  WorkflowActionFieldSpec,
  WorkflowConnectedAccountSummary,
  WorkflowNode,
  WorkflowVariableField,
} from '../../types.ts';
import { ConditionGroupBuilder, createEmptyConditionGroup } from '../ConditionGroupBuilder.tsx';
import { MarkaFilePickerModal } from '../storage/MarkaFilePickerModal.tsx';
import { api } from '../../lib/api.ts';

interface NodeConfigDrawerProps {
  node: WorkflowNode;
  actions: WorkflowActionDefinitionPublic[];
  events: RegisteredEventDefinition[];
  variables: WorkflowVariableField[];
  tags: Tag[];
  users: TeamUser[];
  pipelines: Pipeline[];
  workflows: Workflow[];
  connectedAccounts?: WorkflowConnectedAccountSummary[];
  tenantId?: string;
  trace?: DurableNodeExecutionTrace;
  onUpdateNode: (nodeId: string, patch: Partial<WorkflowNode>) => void;
  onDuplicateNode?: (nodeId: string) => void;
  onReorderNode?: (nodeId: string, direction: 'up' | 'down') => void;
  onTestAction?: (
    actionId: string,
    params: Record<string, unknown>
  ) => Promise<{ ok: boolean; output?: Record<string, unknown>; error?: string; simulated?: boolean }>;
  onClose: () => void;
}

export function NodeConfigDrawer({
  node,
  actions,
  events,
  variables,
  tags,
  users,
  pipelines,
  workflows,
  connectedAccounts = [],
  tenantId,
  trace,
  onUpdateNode,
  onDuplicateNode,
  onReorderNode,
  onTestAction,
  onClose,
}: NodeConfigDrawerProps) {
  const [varPickerFieldKey, setVarPickerFieldKey] = useState<string | null>(null);
  const [storagePickerFieldKey, setStoragePickerFieldKey] = useState<string | null>(null);
  const [testingAction, setTestingAction] = useState(false);
  const [tagSearch, setTagSearch] = useState<Record<string, string>>({});
  const [newTagName, setNewTagName] = useState('');
  const [creatingTag, setCreatingTag] = useState(false);
  const [tagCreateError, setTagCreateError] = useState<string | null>(null);
  const [createdTags, setCreatedTags] = useState<Tag[]>([]);
  const [actionTestResult, setActionTestResult] = useState<{
    ok: boolean;
    output?: Record<string, unknown>;
    error?: string;
    simulated?: boolean;
  } | null>(null);
  const cfg = node.config || {};

  useEffect(() => {
    setActionTestResult(null);
    setVarPickerFieldKey(null);
  }, [node.id]);

  const actionDef = useMemo(
    () => (node.actionId ? actions.find((a) => a.id === node.actionId) : undefined),
    [actions, node.actionId]
  );

  const groupedVariables = useMemo(() => {
    const groups = new Map<string, WorkflowVariableField[]>();
    for (const v of variables) {
      const key = v.group || 'Other';
      const arr = groups.get(key) || [];
      arr.push(v);
      groups.set(key, arr);
    }
    return Array.from(groups.entries());
  }, [variables]);

  const conditionFields: EventFieldSchema[] = useMemo(() => {
    const base: EventFieldSchema[] = [
      { path: 'message.text', label: 'Message Text', type: 'string' },
      { path: 'message.type', label: 'Message Type', type: 'string' },
      { path: 'message.language', label: 'Language', type: 'string' },
      { path: 'message.has_url', label: 'Contains URL', type: 'boolean' },
      { path: 'contact.name', label: 'Contact Name', type: 'string' },
      { path: 'contact.phone', label: 'Contact Phone', type: 'string' },
      { path: 'contact.email', label: 'Contact Email', type: 'string' },
      { path: 'contact.lead_status', label: 'Lead Status', type: 'string' },
      { path: 'contact.tags', label: 'Contact Tags', type: 'array' },
      { path: 'opportunity.value', label: 'Opportunity Value', type: 'number' },
      { path: 'opportunity.status', label: 'Opportunity Status', type: 'string' },
      { path: 'conversation.status', label: 'Conversation Status', type: 'string' },
      { path: 'conversation.type', label: 'Channel Type', type: 'string' },
    ];
    for (const v of variables) {
      if (!base.some((b) => b.path === v.path)) {
        base.push({
          path: v.path,
          label: `${v.group}: ${v.label}`,
          type: (['string', 'number', 'boolean', 'date', 'array', 'object'].includes(v.type) ? v.type : 'string') as EventFieldSchema['type'],
        });
      }
    }
    return base;
  }, [variables]);

  const setCfg = (patch: Record<string, any>) => {
    onUpdateNode(node.id, { config: { ...cfg, ...patch } });
  };

  const setActionParam = (key: string, val: unknown) => {
    const curParams = cfg.params && typeof cfg.params === 'object' ? cfg.params : {};
    setCfg({ params: { ...curParams, [key]: val }, [key]: val });
  };

  const insertVariable = (fieldKey: string, token: string) => {
    const cur = String(cfg.params?.[fieldKey] ?? cfg[fieldKey] ?? '');
    setActionParam(fieldKey, `${cur}${token}`);
    setVarPickerFieldKey(null);
  };

  const renderFieldInput = (field: WorkflowActionFieldSpec) => {
    const rawVal = cfg.params?.[field.key] ?? cfg[field.key] ?? field.defaultValue ?? '';

    const matchingAccounts = (() => {
      if (field.dynamicSource !== 'social_accounts') return [];
      return connectedAccounts.filter((acc) => {
        if (!field.accountPlatform) return true;
        if (field.accountPlatform === 'instagram') {
          return acc.platform === 'instagram' || acc.accountType === 'instagram_login';
        }
        return acc.platform === field.accountPlatform;
      });
    })();

    const selectedAccount =
      field.dynamicSource === 'social_accounts' && rawVal
        ? matchingAccounts.find((a) => a.id === String(rawVal))
        : undefined;

    const missingSelectedScopes =
      selectedAccount && actionDef?.requiredScopes?.length
        ? actionDef.requiredScopes.filter((s) => !(selectedAccount.grantedScopes || []).includes(s))
        : [];

    const mergedTags = (() => {
      const seen = new Set<string>();
      const out: Tag[] = [];
      for (const t of [...tags, ...createdTags]) {
        const key = t.name.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push(t);
        }
      }
      return out;
    })();

    const dynamicOptions = (() => {
      if (field.options) return field.options;
      if (field.dynamicSource === 'social_accounts') {
        return matchingAccounts.map((a) => ({
          value: a.id,
          label: `${a.accountName}${a.accountType === 'instagram_login' ? ' (IG Login)' : ''} — ${a.status}`,
        }));
      }
      if (field.dynamicSource === 'tags') return mergedTags.map((t) => ({ value: t.name, label: t.name }));
      if (field.dynamicSource === 'users') return users.map((u) => ({ value: u.id, label: u.name }));
      if (field.dynamicSource === 'pipelines') {
        return pipelines
          .filter((p) => p.status !== 'archived' || p.id === String(rawVal || ''))
          .map((p) => ({ value: p.id, label: p.status === 'archived' ? `${p.name} (Archived)` : p.name }));
      }
      if (field.dynamicSource === 'stages') {
        return pipelines
          .filter((p) => p.status !== 'archived')
          .flatMap((p) =>
            p.stages
              .filter((s) => s.status !== 'archived' || s.id === String(rawVal || ''))
              .map((s) => ({
                value: s.id,
                label: `${p.name} → ${s.name}${s.status === 'archived' ? ' (Archived)' : ''}`,
              }))
          );
      }
      if (field.dynamicSource === 'workflows') return workflows.map((w) => ({ value: w.id, label: w.name }));
      return null;
    })();

    const handleInlineCreateTag = async (fieldKey: string, isMulti: boolean) => {
      const trimmed = newTagName.trim();
      if (!trimmed || !tenantId || creatingTag) return;
      setCreatingTag(true);
      setTagCreateError(null);
      try {
        const res = await api.createTag(tenantId, trimmed, '#6366F1');
        if (res.tag) {
          setCreatedTags((prev) => [...prev, res.tag]);
          if (isMulti) {
            const existing = String(cfg.params?.[fieldKey] ?? cfg[fieldKey] ?? '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
            if (!existing.some((x) => x.toLowerCase() === res.tag.name.toLowerCase())) {
              setActionParam(fieldKey, [...existing, res.tag.name].join(', '));
            }
          } else {
            setActionParam(fieldKey, res.tag.name);
          }
          setNewTagName('');
        }
      } catch (err: any) {
        setTagCreateError(err?.message || 'Failed to create tag');
      } finally {
        setCreatingTag(false);
      }
    };

    return (
      <div key={field.key} className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label className="text-[11px] font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
            {field.label} {field.required ? '*' : ''}
          </label>
          <div className="flex items-center gap-1">
            {(field.type === 'url' || /media|file|attachment|image|video|document/i.test(field.key)) && (
              <button
                type="button"
                onClick={() => setStoragePickerFieldKey(field.key)}
                className="text-[10px] inline-flex items-center gap-1 px-1.5 py-0.5 rounded border cursor-pointer"
                style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-primary-ink)' }}
                title="Pick from MARKA Storage"
              >
                <HardDrive className="w-2.5 h-2.5" />
                Storage
              </button>
            )}
            {field.supportsVariables && (
              <button
                type="button"
                onClick={() => setVarPickerFieldKey(varPickerFieldKey === field.key ? null : field.key)}
                className="text-[10px] font-mono inline-flex items-center gap-1 px-1.5 py-0.5 rounded border cursor-pointer"
                style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-primary-ink)' }}
              >
                <Braces className="w-2.5 h-2.5" />
                Vars
              </button>
            )}
          </div>
        </div>

        {field.dynamicSource === 'tags' ? (
          (() => {
            const isMulti = /tags$/i.test(field.key) || field.key === 'tagList' || field.key === 'newTags';
            const q = (tagSearch[field.key] || '').trim().toLowerCase();
            const currentStr = Array.isArray(rawVal) ? rawVal.join(', ') : String(rawVal ?? '');
            const selectedSet = new Set(
              isMulti
                ? currentStr.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
                : currentStr.trim()
                ? [currentStr.trim().toLowerCase()]
                : []
            );
            const filteredTags = mergedTags.filter((t) => !q || t.name.toLowerCase().includes(q));
            const toggleTag = (name: string) => {
              if (!isMulti) {
                setActionParam(field.key, name);
                return;
              }
              const list = currentStr.split(',').map((s) => s.trim()).filter(Boolean);
              const idx = list.findIndex((x) => x.toLowerCase() === name.toLowerCase());
              if (idx >= 0) list.splice(idx, 1);
              else list.push(name);
              setActionParam(field.key, list.join(', '));
            };
            return (
              <div className="space-y-1.5 rounded-lg border p-2" style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)' }}>
                <input
                  type="text"
                  value={currentStr}
                  onChange={(e) => setActionParam(field.key, e.target.value)}
                  placeholder={isMulti ? 'tag1, tag2 or {{...}}' : 'Select tag or {{...}}'}
                  dir="auto"
                  className="w-full px-2 py-1 rounded border text-xs"
                  style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text)' }}
                />
                <div className="relative">
                  <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--ar-text-muted)' }} />
                  <input
                    type="text"
                    value={tagSearch[field.key] || ''}
                    onChange={(e) => setTagSearch((prev) => ({ ...prev, [field.key]: e.target.value }))}
                    placeholder="Search tags..."
                    className="w-full pl-6 pr-2 py-1 rounded border text-[11px]"
                    style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text)' }}
                  />
                </div>
                <div className="flex flex-wrap gap-1 max-h-[110px] overflow-y-auto">
                  {filteredTags.length === 0 ? (
                    <span className="text-[10px] px-1 py-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                      No matching tags.
                    </span>
                  ) : (
                    filteredTags.map((t) => {
                      const active = selectedSet.has(t.name.toLowerCase());
                      return (
                        <button
                          key={t.id || t.name}
                          type="button"
                          onClick={() => toggleTag(t.name)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] border cursor-pointer transition-opacity hover:opacity-90"
                          style={{
                            borderColor: active ? (t.color || 'var(--ar-primary)') : 'var(--ar-border)',
                            backgroundColor: active ? (t.color || 'var(--ar-primary)') : 'var(--ar-surface)',
                            color: active ? '#FFFFFF' : 'var(--ar-text)',
                          }}
                        >
                          <TagIcon className="w-2.5 h-2.5" />
                          {t.name}
                        </button>
                      );
                    })
                  )}
                </div>
                {tenantId && (
                  <div className="pt-1 border-t space-y-1" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={newTagName}
                        onChange={(e) => setNewTagName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleInlineCreateTag(field.key, isMulti);
                          }
                        }}
                        placeholder="New tag name..."
                        className="flex-1 min-w-0 px-2 py-1 rounded border text-[11px]"
                        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text)' }}
                      />
                      <button
                        type="button"
                        disabled={!newTagName.trim() || creatingTag}
                        onClick={() => void handleInlineCreateTag(field.key, isMulti)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium cursor-pointer disabled:opacity-50"
                        style={{ backgroundColor: 'var(--ar-primary)', color: '#FFFFFF' }}
                      >
                        {creatingTag ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <Plus className="w-2.5 h-2.5" />}
                        Create
                      </button>
                    </div>
                    {tagCreateError && (
                      <div className="text-[10px]" style={{ color: 'var(--ar-danger)' }}>
                        {tagCreateError}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()
        ) : field.type === 'boolean' ? (
          <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text)' }}>
            <input type="checkbox" checked={Boolean(rawVal)} onChange={(e) => setActionParam(field.key, e.target.checked)} />
            <span>{rawVal ? 'True' : 'False'}</span>
          </label>
        ) : field.type === 'select' || (dynamicOptions && field.type === 'string' && !field.supportsVariables) ? (
          <select
            value={String(rawVal || '')}
            onChange={(e) => setActionParam(field.key, e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            <option value="">Select...</option>
            {(dynamicOptions || []).map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        ) : field.type === 'text' || field.type === 'json' ? (
          <textarea
            rows={field.type === 'json' ? 4 : 3}
            value={typeof rawVal === 'string' ? rawVal : rawVal === undefined ? '' : JSON.stringify(rawVal, null, 2)}
            onChange={(e) => {
              if (field.type === 'json') {
                try {
                  setActionParam(field.key, JSON.parse(e.target.value));
                } catch {
                  setActionParam(field.key, e.target.value);
                }
              } else {
                setActionParam(field.key, e.target.value);
              }
            }}
            dir="auto"
            className={`w-full px-2.5 py-1.5 rounded-lg border text-xs ${field.type === 'json' ? 'font-mono' : ''}`}
            style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          />
        ) : (
          <input
            type={field.type === 'number' ? 'number' : field.secret ? 'password' : 'text'}
            value={String(rawVal ?? '')}
            onChange={(e) => setActionParam(field.key, field.type === 'number' ? Number(e.target.value) : e.target.value)}
            dir="auto"
            className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          />
        )}

        {field.dynamicSource === 'social_accounts' && matchingAccounts.length === 0 && (
          <div className="text-[10px] flex items-center gap-1" style={{ color: 'var(--ar-danger)' }}>
            <AlertTriangle className="w-3 h-3 shrink-0" />
            No connected {field.accountPlatform || 'social'} accounts found for this workspace.
          </div>
        )}
        {selectedAccount && selectedAccount.status !== 'connected' && (
          <div className="text-[10px] flex items-center gap-1" style={{ color: 'var(--ar-danger)' }}>
            <AlertTriangle className="w-3 h-3 shrink-0" />
            Selected account status: {selectedAccount.status}. Reconnect before publishing.
          </div>
        )}
        {missingSelectedScopes.length > 0 && (
          <div className="text-[10px] rounded border px-2 py-1" style={{ borderColor: 'var(--ar-warning, #A86A00)', color: 'var(--ar-warning, #A86A00)' }}>
            Missing granted scopes: <span className="font-mono">{missingSelectedScopes.join(', ')}</span>
          </div>
        )}

        {varPickerFieldKey === field.key && (
          <div
            className="max-h-[200px] overflow-y-auto rounded-lg border p-1.5 space-y-2"
            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
          >
            {groupedVariables.map(([groupName, groupVars]) => (
              <div key={groupName} className="space-y-1">
                <div className="px-1 text-[9px] font-mono uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
                  {groupName}
                </div>
                {groupVars.map((v) => (
                  <button
                    key={v.path}
                    type="button"
                    onClick={() => insertVariable(field.key, v.token)}
                    className="w-full text-start px-2 py-1 rounded text-[10px] hover:opacity-80 flex items-center justify-between gap-2 cursor-pointer"
                    style={{ backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }}
                  >
                    <span className="truncate">{v.label}</span>
                    <span className="font-mono shrink-0" style={{ color: 'var(--ar-primary-ink)' }}>{v.token}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="h-full flex flex-col rounded-xl border overflow-hidden"
      style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
    >
      <div className="px-3.5 py-3 border-b flex items-center justify-between gap-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
        <div className="min-w-0">
          <div className="text-[10px] font-mono uppercase" style={{ color: 'var(--ar-primary-ink)' }}>
            {node.kind} {node.actionId ? `· ${node.actionId}` : ''}
          </div>
          <div className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
            {node.label}
          </div>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {node.kind !== 'trigger' && onReorderNode && (
            <>
              <button
                type="button"
                onClick={() => onReorderNode(node.id, 'up')}
                className="p-1 rounded hover:opacity-80 cursor-pointer"
                style={{ color: 'var(--ar-text-muted)' }}
                title="Move step up"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onReorderNode(node.id, 'down')}
                className="p-1 rounded hover:opacity-80 cursor-pointer"
                style={{ color: 'var(--ar-text-muted)' }}
                title="Move step down"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          {node.kind !== 'trigger' && onDuplicateNode && (
            <button
              type="button"
              onClick={() => onDuplicateNode(node.id)}
              className="p-1 rounded hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--ar-text-muted)' }}
              title="Duplicate step"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
          )}
          <button type="button" onClick={onClose} className="p-1 rounded cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        <div className="space-y-2">
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Node Label</label>
            <input
              value={node.label}
              onChange={(e) => onUpdateNode(node.id, { label: e.target.value })}
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
          </div>
          <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text)' }}>
            <input
              type="checkbox"
              checked={node.enabled !== false}
              onChange={(e) => onUpdateNode(node.id, { enabled: e.target.checked })}
            />
            Enabled
          </label>
        </div>

        {/* TRIGGER */}
        {node.kind === 'trigger' && (
          <div className="space-y-3 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div>
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Trigger Event</label>
              <select
                value={String(cfg.eventType || '')}
                onChange={(e) => setCfg({ eventType: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              >
                <option value="">None — Empty Trigger (On-Demand / AI)</option>
                {events.map((ev) => (
                  <option key={ev.eventId} value={ev.eventId}>{ev.category} — {ev.displayName}</option>
                ))}
              </select>
              {!String(cfg.eventType || '').trim() && (
                <p
                  className="mt-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] leading-relaxed"
                  style={{
                    backgroundColor: 'var(--ar-surface-muted)',
                    borderColor: 'var(--ar-border)',
                    color: 'var(--ar-text-secondary)',
                  }}
                >
                  Empty trigger enabled — you can save and publish this workflow without an event. It will only run when triggered manually, as a Sub-Workflow, or by AI on demand.
                </p>
              )}
            </div>
            {String(cfg.eventType || '').trim() ? (
              <ConditionGroupBuilder
                label="Trigger Filter Conditions"
                group={(cfg.conditionGroup as TriggerConditionGroup) || createEmptyConditionGroup()}
                fields={conditionFields}
                tags={tags.map((t) => t.name)}
                onChange={(conditionGroup) => setCfg({ conditionGroup })}
              />
            ) : null}
          </div>
        )}

        {/* IF / ELSE IF / ELSE */}
        {(node.kind === 'if_else' || node.kind === 'condition') && (
          <div className="space-y-3 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>Branches (IF / ELSE IF / ELSE)</span>
              {node.kind === 'if_else' && (
                <button
                  type="button"
                  onClick={() => {
                    const branches = Array.isArray(cfg.branches) ? [...cfg.branches] : [];
                    branches.push({
                      id: `elseif_${Date.now()}`,
                      label: `ELSE IF ${branches.length}`,
                      conditionGroup: createEmptyConditionGroup(),
                    });
                    setCfg({ branches });
                  }}
                  className="text-[10px] px-2 py-1 rounded border inline-flex items-center gap-1 cursor-pointer"
                  style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-primary-ink)' }}
                >
                  <Plus className="w-3 h-3" /> Add ELSE IF
                </button>
              )}
            </div>

            {node.kind === 'if_else' && Array.isArray(cfg.branches) && cfg.branches.length > 0 ? (
              cfg.branches.map((b: any, idx: number) => (
                <div key={b.id} className="p-2.5 rounded-lg border space-y-2" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-bg)' }}>
                  <div className="flex items-center gap-2">
                    <input
                      value={b.label || ''}
                      onChange={(e) => {
                        const next = [...cfg.branches];
                        next[idx] = { ...next[idx], label: e.target.value };
                        setCfg({ branches: next });
                      }}
                      className="flex-1 px-2 py-1 rounded border text-xs font-medium"
                      style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    />
                    {cfg.branches.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setCfg({ branches: cfg.branches.filter((_: any, i: number) => i !== idx) })}
                        className="p-1 cursor-pointer"
                        style={{ color: 'var(--ar-danger)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <ConditionGroupBuilder
                    group={b.conditionGroup || createEmptyConditionGroup()}
                    fields={conditionFields}
                    tags={tags.map((t) => t.name)}
                    onChange={(conditionGroup) => {
                      const next = [...cfg.branches];
                      next[idx] = { ...next[idx], conditionGroup };
                      setCfg({ branches: next });
                    }}
                  />
                </div>
              ))
            ) : (
              <ConditionGroupBuilder
                group={(cfg.conditionGroup as TriggerConditionGroup) || createEmptyConditionGroup()}
                fields={conditionFields}
                tags={tags.map((t) => t.name)}
                onChange={(conditionGroup) => setCfg({ conditionGroup })}
              />
            )}
          </div>
        )}

        {/* WAIT / DELAY */}
        {(node.kind === 'wait' || node.kind === 'delay') && (
          <div className="space-y-3 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div>
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Wait Mode</label>
              <select
                value={String(cfg.waitMode || 'duration')}
                onChange={(e) => setCfg({ waitMode: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              >
                <option value="duration">Wait for Duration</option>
                <option value="until_condition">Wait Until Condition</option>
                <option value="until_event">Wait Until Event</option>
                <option value="until_date">Wait Until Date</option>
              </select>
            </div>
            {(cfg.waitMode || 'duration') === 'duration' && (
              <div className="grid grid-cols-2 gap-2">
                {(['delayDays', 'delayHours', 'delayMinutes', 'delaySeconds'] as const).map((k) => (
                  <div key={k}>
                    <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                      {k.replace('delay', '')}
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={Number(cfg[k] || 0)}
                      onChange={(e) => setCfg({ [k]: Number(e.target.value) })}
                      className="w-full px-2 py-1 rounded border text-xs font-mono"
                      style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    />
                  </div>
                ))}
              </div>
            )}
            {cfg.waitMode === 'until_date' && (
              <input
                type="datetime-local"
                value={String(cfg.targetDate || '')}
                onChange={(e) => setCfg({ targetDate: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              />
            )}
            {cfg.waitMode === 'until_event' && (
              <select
                value={String(cfg.expectedEvent || '')}
                onChange={(e) => setCfg({ expectedEvent: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              >
                <option value="">Select event...</option>
                {events.map((ev) => (
                  <option key={ev.eventId} value={ev.eventId}>{ev.displayName}</option>
                ))}
              </select>
            )}
            {cfg.waitMode === 'until_condition' && (
              <ConditionGroupBuilder
                group={(cfg.conditionGroup as TriggerConditionGroup) || createEmptyConditionGroup()}
                fields={conditionFields}
                tags={tags.map((t) => t.name)}
                onChange={(conditionGroup) => setCfg({ conditionGroup })}
              />
            )}
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text)' }}>
              <input
                type="checkbox"
                checked={Boolean(cfg.cancelIfCustomerReplies || cfg.cancelOnReply)}
                onChange={(e) => setCfg({ cancelIfCustomerReplies: e.target.checked, cancelOnReply: e.target.checked })}
              />
              Stop wait if customer replies
            </label>
          </div>
        )}

        {/* BUSINESS HOURS */}
        {node.kind === 'business_hours' && (
          <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div>
              <label className="block text-[11px] mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Timezone (IANA)</label>
              <input
                value={String(cfg.timezone || 'Africa/Cairo')}
                onChange={(e) => setCfg({ timezone: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="time"
                value={String(cfg.startTime || '09:00')}
                onChange={(e) => setCfg({ startTime: e.target.value })}
                className="px-2 py-1 rounded border text-xs font-mono"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              />
              <input
                type="time"
                value={String(cfg.endTime || '18:00')}
                onChange={(e) => setCfg({ endTime: e.target.value })}
                className="px-2 py-1 rounded border text-xs font-mono"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              />
            </div>
          </div>
        )}

        {/* LOOP */}
        {node.kind === 'loop' && (
          <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <label className="block text-[11px] font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
              Max Iterations (1–50 bounded)
            </label>
            <input
              type="number"
              min="1"
              max="50"
              value={Number(cfg.maxIterations || 3)}
              onChange={(e) => setCfg({ maxIterations: Number(e.target.value) })}
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
          </div>
        )}

        {/* GOAL */}
        {node.kind === 'goal' && (
          <div className="space-y-3 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <ConditionGroupBuilder
              label="Goal Achieved When"
              group={(cfg.conditionGroup as TriggerConditionGroup) || createEmptyConditionGroup()}
              fields={conditionFields}
              tags={tags.map((t) => t.name)}
              onChange={(conditionGroup) => setCfg({ conditionGroup })}
            />
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text)' }}>
              <input
                type="checkbox"
                checked={cfg.exitOnGoal !== false}
                onChange={(e) => setCfg({ exitOnGoal: e.target.checked })}
              />
              Exit workflow immediately when met
            </label>
          </div>
        )}

        {/* ACTION / HTTP REQUEST */}
        {(node.kind === 'action' || node.kind === 'http_request') && actionDef && (
          <div className="space-y-3 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            {actionDef.availability !== 'implemented' && (
              <div
                className="p-2.5 rounded-lg border text-[11px] space-y-1"
                style={{
                  borderColor: actionDef.availability === 'requires_approval' ? '#A86A00' : 'var(--ar-danger)',
                  color: actionDef.availability === 'requires_approval' ? '#A86A00' : 'var(--ar-danger)',
                }}
              >
                <div className="font-mono text-[10px] uppercase">
                  {actionDef.availability.replace(/_/g, ' ')}
                </div>
                <div>{actionDef.approvalNote || actionDef.unavailableReason || `Status: ${actionDef.availability}`}</div>
              </div>
            )}
            {actionDef.requiredScopes && actionDef.requiredScopes.length > 0 && (
              <div className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                Required scopes: {actionDef.requiredScopes.join(', ')}
              </div>
            )}
            {actionDef.inputFields.map((field) => renderFieldInput(field))}
            {onTestAction && (
              <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                <button
                  type="button"
                  disabled={testingAction}
                  onClick={async () => {
                    setTestingAction(true);
                    try {
                      const params = (cfg.params && typeof cfg.params === 'object' ? cfg.params : {}) as Record<string, unknown>;
                      const res = await onTestAction(actionDef.id, params);
                      setActionTestResult(res);
                    } catch (err) {
                      setActionTestResult({
                        ok: false,
                        error: err instanceof Error ? err.message : 'Action test failed.',
                      });
                    } finally {
                      setTestingAction(false);
                    }
                  }}
                  className="w-full px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-primary-ink)', backgroundColor: 'var(--ar-bg)' }}
                >
                  {testingAction ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FlaskConical className="w-3.5 h-3.5" />}
                  Test This Action (Dry-Run)
                </button>
                {actionTestResult && (
                  <div
                    className="rounded-lg border p-2 text-[10px] space-y-1"
                    style={{
                      borderColor: actionTestResult.ok ? 'var(--ar-success)' : 'var(--ar-danger)',
                      backgroundColor: 'var(--ar-bg)',
                    }}
                  >
                    <div
                      className="flex items-center gap-1 font-medium"
                      style={{ color: actionTestResult.ok ? 'var(--ar-success)' : 'var(--ar-danger)' }}
                    >
                      {actionTestResult.ok ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                      {actionTestResult.ok ? (actionTestResult.simulated ? 'OK (Dry-Run Simulated)' : 'OK') : 'Failed'}
                    </div>
                    {actionTestResult.error && (
                      <div style={{ color: 'var(--ar-danger)' }}>{actionTestResult.error}</div>
                    )}
                    {actionTestResult.output && (
                      <pre className="font-mono max-h-[120px] overflow-auto" style={{ color: 'var(--ar-text-secondary)' }}>
                        {JSON.stringify(actionTestResult.output, null, 2)}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* SWITCH / MULTI-BRANCH */}
        {node.kind === 'switch' && (
          <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>Switch Cases</div>
            <input
              value={String(cfg.field || '')}
              onChange={(e) => setCfg({ field: e.target.value })}
              placeholder="Field path (e.g. contact.leadStatus)"
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
            {((Array.isArray(cfg.cases) ? cfg.cases : []) as Array<{ id: string; label: string; value: string }>).map((c, idx) => (
              <div key={c.id || idx} className="grid grid-cols-2 gap-1.5">
                <input
                  value={c.label || ''}
                  placeholder="Label"
                  onChange={(e) => {
                    const next = [...(cfg.cases || [])];
                    next[idx] = { ...next[idx], label: e.target.value };
                    setCfg({ cases: next });
                  }}
                  className="px-2 py-1 rounded border text-xs"
                  style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                />
                <input
                  value={c.value || ''}
                  placeholder="Match value"
                  onChange={(e) => {
                    const next = [...(cfg.cases || [])];
                    next[idx] = { ...next[idx], value: e.target.value };
                    setCfg({ cases: next });
                  }}
                  className="px-2 py-1 rounded border text-xs font-mono"
                  style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                />
              </div>
            ))}
            <button
              type="button"
              onClick={() => {
                const cases = Array.isArray(cfg.cases) ? cfg.cases : [];
                setCfg({ cases: [...cases, { id: `case_${Date.now()}`, label: `Case ${cases.length + 1}`, value: '' }] });
              }}
              className="px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer"
              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-primary-ink)' }}
            >
              + Add Case
            </button>
          </div>
        )}

        {/* FOR EACH */}
        {node.kind === 'for_each' && (
          <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>For Each Settings</div>
            <input
              value={String(cfg.itemsPath || '')}
              onChange={(e) => setCfg({ itemsPath: e.target.value })}
              placeholder="Array path (e.g. trigger.payload.items)"
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
            <input
              type="number"
              min="1"
              max="50"
              value={Number(cfg.maxItems || 20)}
              onChange={(e) => setCfg({ maxItems: Math.min(50, Math.max(1, Number(e.target.value) || 20)) })}
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
            <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
              Inside loop body use {'{{loop.item}}'}, {'{{loop.index}}'}, {'{{loop.total}}'}.
            </div>
          </div>
        )}

        {/* TRANSFORM */}
        {node.kind === 'transform' && (
          <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>Transform & Variable Mapping</div>
            <select
              value={String(cfg.operation || 'set')}
              onChange={(e) => setCfg({ operation: e.target.value })}
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            >
              {['set', 'trim', 'lower', 'upper', 'concat', 'replace', 'split', 'slice', 'add', 'sub', 'mul', 'div', 'round', 'min', 'max', 'now', 'add_minutes', 'add_hours', 'add_days', 'format_iso', 'count', 'json_parse'].map((op) => (
                <option key={op} value={op}>{op}</option>
              ))}
            </select>
            <input
              value={String(cfg.inputExpression || '')}
              onChange={(e) => setCfg({ inputExpression: e.target.value })}
              placeholder="Input value or {{variable}}"
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
            <input
              value={String(cfg.arg || '')}
              onChange={(e) => setCfg({ arg: e.target.value })}
              placeholder="Argument (optional, e.g. from=>to or 7)"
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
            <input
              value={String(cfg.targetVar || '')}
              onChange={(e) => setCfg({ targetVar: e.target.value })}
              placeholder="Target variable name (saved to vars.*)"
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
          </div>
        )}

        {/* JUMP TO GOAL */}
        {node.kind === 'jump_to_goal' && (
          <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>Target Goal Node ID</div>
            <input
              value={String(cfg.targetGoalNodeId || '')}
              onChange={(e) => setCfg({ targetGoalNodeId: e.target.value })}
              placeholder="goal node ID"
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
          </div>
        )}

        {/* SUB-WORKFLOW */}
        {node.kind === 'sub_workflow' && (
          <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>Sub-Workflow Settings</div>
            <select
              value={String(cfg.targetWorkflowId || '')}
              onChange={(e) => setCfg({ targetWorkflowId: e.target.value })}
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            >
              <option value="">Select workflow...</option>
              {workflows.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
            <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
              Recursion limit: 5 levels max with cycle protection.
            </div>
          </div>
        )}

        {/* RATE LIMIT / RETRY */}
        {node.kind === 'rate_limit' && (
          <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>Rate Limit (runs / minute)</div>
            <input
              type="number"
              min="1"
              max="600"
              value={Number(cfg.limitPerMinute || 30)}
              onChange={(e) => setCfg({ limitPerMinute: Math.max(1, Number(e.target.value) || 30) })}
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
          </div>
        )}

        {node.kind === 'retry' && (
          <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>Max Retries for Next Step (0–3)</div>
            <input
              type="number"
              min="0"
              max="3"
              value={Number(cfg.maxRetries ?? 2)}
              onChange={(e) => setCfg({ maxRetries: Math.min(3, Math.max(0, Number(e.target.value) || 0)) })}
              className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
          </div>
        )}

        {/* RETRY / ERROR POLICY */}
        <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>Error Handling & Retries</div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>Retries</label>
              <input
                type="number"
                min="0"
                max="3"
                value={Number(node.retries ?? 1)}
                onChange={(e) => onUpdateNode(node.id, { retries: Number(e.target.value) })}
                className="w-full px-2 py-1 rounded border text-xs font-mono"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              />
            </div>
            <div>
              <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>On Error</label>
              <select
                value={node.onError || 'fail'}
                onChange={(e) => onUpdateNode(node.id, { onError: e.target.value as WorkflowNode['onError'] })}
                className="w-full px-2 py-1 rounded border text-xs"
                style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              >
                <option value="fail">Fail / Error Edge</option>
                <option value="skip_continue">Skip & Continue</option>
              </select>
            </div>
          </div>
        </div>

        {/* Visual trace inspection if active */}
        {trace && (
          <div className="space-y-1.5 border-t pt-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>
              Execution Trace ({trace.status} · {trace.durationMs}ms)
            </div>
            {trace.error && <div className="text-[11px]" style={{ color: 'var(--ar-danger)' }}>{trace.error}</div>}
            <pre
              className="text-[10px] font-mono p-2 rounded border max-h-[160px] overflow-auto"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
            >
              {JSON.stringify({ branchTaken: trace.branchTaken, output: trace.output }, null, 2)}
            </pre>
          </div>
        )}
      </div>

      <MarkaFilePickerModal
        open={Boolean(storagePickerFieldKey)}
        onClose={() => setStoragePickerFieldKey(null)}
        title="Select Workflow File from MARKA Storage"
        onSelect={(picked: StorageFileRecord[]) => {
          const f = picked[0];
          if (!f || !storagePickerFieldKey) return;
          const url = f.previewUrl
            ? f.previewUrl.startsWith('http')
              ? f.previewUrl
              : `${window.location.origin}${f.previewUrl}`
            : f.id;
          setActionParam(storagePickerFieldKey, url);
          setStoragePickerFieldKey(null);
        }}
      />
    </div>
  );
}
