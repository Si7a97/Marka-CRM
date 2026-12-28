import { Plus, Trash2, Layers } from 'lucide-react';
import type {
  EventConditionOperator,
  EventFieldSchema,
  EventFieldType,
  TriggerConditionGroup,
  TriggerConditionRule,
} from '../types.ts';
import { isConditionGroup } from '../types.ts';

interface ConditionGroupBuilderProps {
  group: TriggerConditionGroup;
  fields: EventFieldSchema[];
  onChange: (next: TriggerConditionGroup) => void;
  depth?: number;
  maxDepth?: number;
  tags?: string[];
  allowNested?: boolean;
  label?: string;
}

const OPERATORS_BY_TYPE: Record<EventFieldType, Array<{ value: EventConditionOperator; label: string }>> = {
  string: [
    { value: 'contains', label: 'contains' },
    { value: 'not_contains', label: 'does not contain' },
    { value: 'equals', label: 'equals' },
    { value: 'not_equals', label: 'not equals' },
    { value: 'starts_with', label: 'starts with' },
    { value: 'ends_with', label: 'ends with' },
    { value: 'matches_regex', label: 'matches regex' },
    { value: 'contains_url', label: 'contains URL' },
    { value: 'contains_phone', label: 'contains phone' },
    { value: 'contains_email', label: 'contains email' },
    { value: 'contains_number', label: 'contains number' },
    { value: 'in', label: 'in list (comma)' },
    { value: 'not_in', label: 'not in list' },
    { value: 'is_empty', label: 'is empty' },
    { value: 'is_not_empty', label: 'is not empty' },
    { value: 'exists', label: 'exists' },
    { value: 'not_exists', label: 'does not exist' },
  ],
  number: [
    { value: 'equals', label: '=' },
    { value: 'not_equals', label: '≠' },
    { value: 'greater_than', label: '>' },
    { value: 'gte', label: '≥' },
    { value: 'less_than', label: '<' },
    { value: 'lte', label: '≤' },
    { value: 'between', label: 'between' },
    { value: 'exists', label: 'exists' },
    { value: 'not_exists', label: 'does not exist' },
  ],
  boolean: [
    { value: 'equals', label: 'is' },
    { value: 'not_equals', label: 'is not' },
    { value: 'exists', label: 'exists' },
    { value: 'not_exists', label: 'does not exist' },
  ],
  datetime: [
    { value: 'before', label: 'before' },
    { value: 'after', label: 'after' },
    { value: 'between', label: 'between' },
    { value: 'older_than_minutes', label: 'older than (min)' },
    { value: 'outside_business_hours', label: 'outside business hours' },
    { value: 'exists', label: 'exists' },
  ],
  array: [
    { value: 'array_contains', label: 'includes item' },
    { value: 'array_not_contains', label: 'excludes item' },
    { value: 'is_empty', label: 'is empty' },
    { value: 'is_not_empty', label: 'is not empty' },
    { value: 'exists', label: 'exists' },
  ],
  object: [
    { value: 'exists', label: 'exists' },
    { value: 'not_exists', label: 'does not exist' },
    { value: 'is_empty', label: 'is empty' },
    { value: 'is_not_empty', label: 'is not empty' },
  ],
  null: [
    { value: 'exists', label: 'exists' },
    { value: 'not_exists', label: 'does not exist' },
  ],
};

const NO_VALUE_OPS = new Set<string>([
  'exists',
  'not_exists',
  'is_empty',
  'is_not_empty',
  'contains_url',
  'contains_phone',
  'contains_email',
  'contains_number',
]);

export function createEmptyConditionGroup(logic: 'AND' | 'OR' | 'NOT' = 'AND'): TriggerConditionGroup {
  return {
    id: `grp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    logic,
    items: [],
  };
}

export function ConditionGroupBuilder({
  group,
  fields,
  onChange,
  depth = 0,
  maxDepth = 4,
  tags = [],
  allowNested = true,
  label,
}: ConditionGroupBuilderProps) {
  const fieldByPath = new Map(fields.map((f) => [f.path, f]));

  const addRule = () => {
    const firstField = fields[0] || { path: 'messageText', label: 'Message Text', type: 'string' as EventFieldType };
    const newRule: TriggerConditionRule = {
      id: `r_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      field: firstField.path,
      fieldType: firstField.type,
      operator: firstField.type === 'number' ? 'greater_than' : firstField.type === 'array' ? 'array_contains' : 'contains',
      value: '',
    };
    onChange({ ...group, items: [...group.items, newRule] });
  };

  const addGroup = () => {
    const sub: TriggerConditionGroup = {
      id: `grp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      logic: group.logic === 'AND' ? 'OR' : 'AND',
      items: [
        {
          id: `r_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          field: fields[0]?.path || 'messageText',
          fieldType: fields[0]?.type || 'string',
          operator: 'contains',
          value: '',
        },
      ],
    };
    onChange({ ...group, items: [...group.items, sub] });
  };

  const updateItem = (idx: number, nextItem: TriggerConditionRule | TriggerConditionGroup) => {
    const items = group.items.map((it, i) => (i === idx ? nextItem : it));
    onChange({ ...group, items });
  };

  const removeItem = (idx: number) => {
    onChange({ ...group, items: group.items.filter((_, i) => i !== idx) });
  };

  const logicColor =
    group.logic === 'OR'
      ? 'border-[var(--ar-info)]/40 bg-[var(--ar-info)]/5'
      : group.logic === 'NOT'
        ? 'border-[var(--ar-danger)]/40 bg-[var(--ar-danger)]/5'
        : 'border-[var(--ar-border)] bg-[var(--ar-surface-muted)]/40';

  return (
    <div className={`rounded-lg border p-2.5 space-y-2 ${logicColor}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {label && depth === 0 && (
            <span className="text-[11px] font-semibold text-[var(--ar-text)]">{label}</span>
          )}
          <div className="inline-flex rounded-md border border-[var(--ar-border)] bg-[var(--ar-surface)] p-0.5">
            {(['AND', 'OR', 'NOT'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onChange({ ...group, logic: mode })}
                className={`px-2 py-0.5 text-[10px] font-bold rounded transition-colors ${
                  group.logic === mode
                    ? mode === 'NOT'
                      ? 'bg-[var(--ar-danger)] text-white'
                      : mode === 'OR'
                        ? 'bg-[var(--ar-info)] text-white'
                        : 'bg-[var(--ar-primary)] text-[var(--ar-primary-ink)]'
                    : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
          <span className="text-[10px] text-[var(--ar-text-muted)]">
            {group.logic === 'AND'
              ? 'All match'
              : group.logic === 'OR'
                ? 'Any matches'
                : 'None match'}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={addRule}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] font-medium bg-[var(--ar-surface)] border border-[var(--ar-border)] text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)]"
          >
            <Plus className="h-3 w-3" />
            Rule
          </button>
          {allowNested && depth < maxDepth && (
            <button
              type="button"
              onClick={addGroup}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] font-medium bg-[var(--ar-surface)] border border-[var(--ar-border)] text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)]"
            >
              <Layers className="h-3 w-3" />
              Group
            </button>
          )}
        </div>
      </div>

      {group.items.length === 0 ? (
        <p className="text-[11px] text-[var(--ar-text-muted)] italic py-1 px-1">
          No conditions added — matches every event of this type.
        </p>
      ) : (
        <div className="space-y-1.5">
          {group.items.map((item, idx) => {
            if (isConditionGroup(item)) {
              return (
                <div key={item.id} className="relative pl-2 border-l-2 border-[var(--ar-primary)]/30">
                  <div className="flex justify-end mb-0.5">
                    <button
                      type="button"
                      onClick={() => removeItem(idx)}
                      className="text-[10px] text-[var(--ar-danger)] hover:underline inline-flex items-center gap-0.5"
                    >
                      <Trash2 className="h-3 w-3" /> Remove group
                    </button>
                  </div>
                  <ConditionGroupBuilder
                    group={item}
                    fields={fields}
                    onChange={(nextSub) => updateItem(idx, nextSub)}
                    depth={depth + 1}
                    maxDepth={maxDepth}
                    tags={tags}
                    allowNested={allowNested}
                  />
                </div>
              );
            }

            const matchedSchema = fieldByPath.get(item.field);
            const effectiveType: EventFieldType = matchedSchema?.type || item.fieldType || 'string';
            const opOptions = OPERATORS_BY_TYPE[effectiveType] || OPERATORS_BY_TYPE.string;
            const hideVal = NO_VALUE_OPS.has(item.operator);
            const isTagField = item.field === 'tags' || item.field === 'addedTag';

            return (
              <div
                key={item.id}
                className="grid grid-cols-12 gap-1.5 items-center rounded-md bg-[var(--ar-surface)] border border-[var(--ar-border-subtle)] p-1.5"
              >
                <div className="col-span-4 min-w-0">
                  <input
                    list={`fields_${group.id}`}
                    value={item.field}
                    onChange={(e) => {
                      const path = e.target.value;
                      const f = fieldByPath.get(path);
                      const nextType = f?.type || 'string';
                      const nextOps = OPERATORS_BY_TYPE[nextType] || OPERATORS_BY_TYPE.string;
                      updateItem(idx, {
                        ...item,
                        field: path,
                        fieldType: nextType,
                        operator: nextOps.some((o) => o.value === item.operator) ? item.operator : nextOps[0].value,
                      });
                    }}
                    placeholder="field.path"
                    title="Select from Event Field Explorer or enter a nested JSON path (e.g. data.order.total)"
                    className="ar-input w-full py-1 px-2 text-[11px] font-mono"
                  />
                </div>

                <div className="col-span-3 min-w-0">
                  <select
                    value={item.operator}
                    onChange={(e) =>
                      updateItem(idx, { ...item, operator: e.target.value as EventConditionOperator })
                    }
                    className="ar-input w-full py-1 px-1.5 text-[11px]"
                  >
                    {opOptions.map((op) => (
                      <option key={op.value} value={op.value}>
                        {op.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="col-span-4 min-w-0">
                  {hideVal ? (
                    <span className="text-[10px] text-[var(--ar-text-muted)] px-1 italic">No value needed</span>
                  ) : item.operator === 'outside_business_hours' ? (
                    <select
                      value={item.value || 'true'}
                      onChange={(e) => updateItem(idx, { ...item, value: e.target.value })}
                      className="ar-input w-full py-1 px-2 text-[11px]"
                    >
                      <option value="true">Outside hours</option>
                      <option value="false">During hours</option>
                    </select>
                  ) : effectiveType === 'boolean' ? (
                    <select
                      value={item.value || 'true'}
                      onChange={(e) => updateItem(idx, { ...item, value: e.target.value })}
                      className="ar-input w-full py-1 px-2 text-[11px]"
                    >
                      <option value="true">true</option>
                      <option value="false">false</option>
                    </select>
                  ) : matchedSchema?.enumValues && matchedSchema.enumValues.length > 0 ? (
                    <select
                      value={item.value}
                      onChange={(e) => updateItem(idx, { ...item, value: e.target.value })}
                      className="ar-input w-full py-1 px-2 text-[11px]"
                    >
                      <option value="">Select...</option>
                      {matchedSchema.enumValues.map((ev) => (
                        <option key={ev} value={ev}>
                          {ev}
                        </option>
                      ))}
                    </select>
                  ) : isTagField && tags.length > 0 ? (
                    <select
                      value={item.value}
                      onChange={(e) => updateItem(idx, { ...item, value: e.target.value })}
                      className="ar-input w-full py-1 px-2 text-[11px]"
                    >
                      <option value="">Pick tag...</option>
                      {tags.map((tg) => (
                        <option key={tg} value={tg}>
                          {tg}
                        </option>
                      ))}
                    </select>
                  ) : item.operator === 'between' ? (
                    <div className="flex gap-1">
                      <input
                        value={item.value}
                        onChange={(e) => updateItem(idx, { ...item, value: e.target.value })}
                        placeholder="min"
                        className="ar-input w-1/2 py-1 px-1.5 text-[11px]"
                      />
                      <input
                        value={item.valueTo || ''}
                        onChange={(e) => updateItem(idx, { ...item, valueTo: e.target.value })}
                        placeholder="max"
                        className="ar-input w-1/2 py-1 px-1.5 text-[11px]"
                      />
                    </div>
                  ) : (
                    <input
                      value={item.value}
                      onChange={(e) => updateItem(idx, { ...item, value: e.target.value })}
                      placeholder={item.operator === 'matches_regex' ? '^price|سعر' : 'value'}
                      className="ar-input w-full py-1 px-2 text-[11px]"
                    />
                  )}
                </div>

                <div className="col-span-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => removeItem(idx)}
                    aria-label="Remove condition rule"
                    className="p-1 text-[var(--ar-text-muted)] hover:text-[var(--ar-danger)] rounded"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <datalist id={`fields_${group.id}`}>
        {fields.map((f) => (
          <option key={f.path} value={f.path}>
            {f.label} ({f.type})
          </option>
        ))}
      </datalist>
    </div>
  );
}
