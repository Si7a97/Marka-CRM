import type {
  ConditionEvaluationTrace,
  EventConditionOperator,
  EventFieldSchema,
  EventFieldType,
  TriggerConditionGroup,
  TriggerConditionRule,
} from '../src/types.ts';

const FORBIDDEN_PATH_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const URL_REGEX = /https?:\/\/[^\s<>'"]+|www\.[^\s<>'"]+/i;
export const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
export const PHONE_REGEX = /(?:\+?\d[\d\s\-()]{6,}\d)/;
export const NUMBER_REGEX = /(?:^|\s|[^\w])(-?\d+(?:[.,]\d+)?)(?:$|\s|[^\w])/;

export const OPERATORS_BY_TYPE: Record<EventFieldType, EventConditionOperator[]> = {
  string: [
    'equals',
    'not_equals',
    'contains',
    'not_contains',
    'starts_with',
    'ends_with',
    'matches_regex',
    'contains_url',
    'contains_phone',
    'contains_email',
    'contains_number',
    'in',
    'not_in',
    'exists',
    'not_exists',
    'is_empty',
    'is_not_empty',
  ],
  number: [
    'equals',
    'not_equals',
    'greater_than',
    'gte',
    'less_than',
    'lte',
    'between',
    'in',
    'not_in',
    'exists',
    'not_exists',
  ],
  boolean: ['equals', 'not_equals', 'exists', 'not_exists'],
  datetime: [
    'before',
    'after',
    'between',
    'older_than_minutes',
    'outside_business_hours',
    'exists',
    'not_exists',
  ],
  array: [
    'array_contains',
    'array_not_contains',
    'has_tag',
    'not_has_tag',
    'has_any_tag',
    'has_all_tags',
    'has_none_of_tags',
    'tag_count',
    'contains',
    'not_contains',
    'is_empty',
    'is_not_empty',
    'exists',
    'not_exists',
  ],
  object: ['exists', 'not_exists', 'is_empty', 'is_not_empty'],
  null: ['exists', 'not_exists', 'is_empty', 'is_not_empty'],
};

export const ALL_OPERATORS: EventConditionOperator[] = Array.from(
  new Set(Object.values(OPERATORS_BY_TYPE).flat())
);

export function getOperatorsForFieldType(fieldType: EventFieldType): EventConditionOperator[] {
  return OPERATORS_BY_TYPE[fieldType] || OPERATORS_BY_TYPE.string;
}

/**
 * Resolves a nested JSON path safely (supports dot notation and bracket/numeric array indices).
 * Blocks prototype-pollution segments (`__proto__`, `constructor`, `prototype`).
 */
export function getByJsonPath(obj: unknown, rawPath: string): unknown {
  if (!obj || typeof obj !== 'object' || !rawPath) return undefined;
  const normalized = String(rawPath).trim().replace(/^\$\.?/, '').replace(/\[(\d+)\]/g, '.$1');
  if (!normalized) return undefined;

  // Map common legacy flat field aliases cleanly for backward compatibility
  const legacyMap: Record<string, string> = {
    message_text: 'messageText',
    contact_name: 'contactName',
    contact_tag: 'tags',
    ai_intent: 'aiIntent',
    opportunity_value: 'opportunityValue',
    conversation_status: 'conversationStatus',
    message_count: 'messageCount',
    assigned_user: 'assignedUser',
    message_type: 'messageType',
    message_direction: 'direction',
    sender_type: 'senderType',
    sender_id: 'senderId',
    sender_name: 'senderName',
    conversation_id: 'conversationId',
    contact_id: 'contactId',
    group_id: 'groupId',
    reply_to_message_id: 'replyToMessageId',
    delivery_status: 'deliveryStatus',
    attachment_mime: 'media.mimeType',
    attachment_filename: 'media.fileName',
    attachment_size: 'media.sizeBytes',
    ai_sentiment: 'aiSentiment',
    message_language: 'language',
  };

  const candidates = legacyMap[normalized] ? [normalized, legacyMap[normalized]] : [normalized];
  for (const pathCandidate of candidates) {
    const segments = pathCandidate.split('.').filter(Boolean);
    let current: unknown = obj;
    let found = true;
    for (const seg of segments) {
      if (FORBIDDEN_PATH_KEYS.has(seg)) {
        return undefined;
      }
      if (current === null || current === undefined) {
        found = false;
        break;
      }
      if (Array.isArray(current)) {
        const idx = Number(seg);
        if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
          found = false;
          break;
        }
        current = current[idx];
      } else if (typeof current === 'object') {
        if (!Object.prototype.hasOwnProperty.call(current, seg)) {
          found = false;
          break;
        }
        current = (current as Record<string, unknown>)[seg];
      } else {
        found = false;
        break;
      }
    }
    if (found) return current;
  }

  return undefined;
}

/**
 * Safely assigns a nested JSON path on a target object while preventing prototype pollution.
 */
export function setByJsonPath(target: Record<string, unknown>, rawPath: string, value: unknown): boolean {
  const normalized = String(rawPath).trim().replace(/^\$\.?/, '').replace(/\[(\d+)\]/g, '.$1');
  if (!normalized) return false;
  const segments = normalized.split('.').filter(Boolean);
  if (segments.length === 0 || segments.length > 10) return false;
  if (segments.some((s) => FORBIDDEN_PATH_KEYS.has(s))) return false;

  let cur: Record<string, unknown> = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const key = segments[i];
    const next = cur[key];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      cur[key] = {};
    }
    cur = cur[key] as Record<string, unknown>;
  }
  cur[segments[segments.length - 1]] = value;
  return true;
}

/**
 * Guarded regex compilation to reduce ReDoS exposure on user-defined rules.
 */
export function compileSafeRegex(pattern: string, caseSensitive = false): RegExp | null {
  if (!pattern || pattern.length > 200) return null;
  // Reject obvious catastrophic nested quantifiers e.g. (a+)+, (.*)*, ([a-z]+)+
  if (/(\([^)]*[+*][^)]*\)[+*])|(\.\*){3,}/.test(pattern)) {
    return null;
  }
  try {
    return new RegExp(pattern, caseSensitive ? '' : 'i');
  } catch {
    return null;
  }
}

export function isValueEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length === 0;
  return false;
}

export function parseCsvList(raw: string): string[] {
  return String(raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface ConditionEvalContext {
  now?: Date;
  timezone?: string;
  businessHours?: {
    start?: string; // "HH:MM"
    end?: string; // "HH:MM"
    days?: string[]; // ["Sun", "Mon", ...]
  };
}

function isOutsideBusinessHours(dateInput: Date, context?: ConditionEvalContext): boolean {
  const tz = context?.timezone || 'Africa/Cairo';
  const startStr = context?.businessHours?.start || '09:00';
  const endStr = context?.businessHours?.end || '21:00';
  const activeDays = context?.businessHours?.days || ['Sun', 'Mon', 'Tue', 'Wed', 'Thu'];

  let weekday = 'Mon';
  let hhmm = '12:00';
  try {
    const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' });
    const timeFmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    weekday = dayFmt.format(dateInput);
    hhmm = timeFmt.format(dateInput);
  } catch {
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    weekday = days[dateInput.getUTCDay()];
    hhmm = `${String(dateInput.getUTCHours()).padStart(2, '0')}:${String(dateInput.getUTCMinutes()).padStart(2, '0')}`;
  }

  if (!activeDays.some((d) => d.toLowerCase().startsWith(weekday.toLowerCase().slice(0, 3)))) {
    return true;
  }
  const toMinutes = (s: string) => {
    const [h, m] = s.split(':').map((n) => Number(n) || 0);
    return h * 60 + m;
  };
  const currentMin = toMinutes(hhmm);
  const startMin = toMinutes(startStr);
  const endMin = toMinutes(endStr);
  if (endMin >= startMin) {
    return currentMin < startMin || currentMin > endMin;
  }
  // Overnight window
  return currentMin < startMin && currentMin > endMin;
}

export function evaluateSingleOperator(
  fieldValue: unknown,
  operator: string,
  expectedRaw: string,
  options?: { valueTo?: string; caseSensitive?: boolean; context?: ConditionEvalContext }
): { passed: boolean; reason?: string } {
  const caseSensitive = Boolean(options?.caseSensitive);
  const expectedStr = String(expectedRaw ?? '');
  const expectedCmp = caseSensitive ? expectedStr : expectedStr.toLowerCase();

  const actualStr =
    fieldValue === undefined || fieldValue === null
      ? ''
      : Array.isArray(fieldValue)
        ? fieldValue.map((v) => String(v)).join(', ')
        : typeof fieldValue === 'object'
          ? JSON.stringify(fieldValue)
          : String(fieldValue);
  const actualCmp = caseSensitive ? actualStr : actualStr.toLowerCase();

  switch (operator) {
    case 'exists':
      return { passed: fieldValue !== undefined && fieldValue !== null };
    case 'not_exists':
      return { passed: fieldValue === undefined || fieldValue === null };
    case 'is_empty':
      return { passed: isValueEmpty(fieldValue) };
    case 'is_not_empty':
      return { passed: !isValueEmpty(fieldValue) };
    case 'equals': {
      if (typeof fieldValue === 'boolean') {
        return { passed: fieldValue === (expectedStr.trim().toLowerCase() === 'true') };
      }
      if (typeof fieldValue === 'number' && expectedStr.trim() !== '' && Number.isFinite(Number(expectedStr))) {
        return { passed: fieldValue === Number(expectedStr) };
      }
      return { passed: actualCmp === expectedCmp };
    }
    case 'not_equals': {
      if (typeof fieldValue === 'boolean') {
        return { passed: fieldValue !== (expectedStr.trim().toLowerCase() === 'true') };
      }
      if (typeof fieldValue === 'number' && expectedStr.trim() !== '' && Number.isFinite(Number(expectedStr))) {
        return { passed: fieldValue !== Number(expectedStr) };
      }
      return { passed: actualCmp !== expectedCmp };
    }
    case 'contains':
      return { passed: actualCmp.includes(expectedCmp) };
    case 'not_contains':
      return { passed: !actualCmp.includes(expectedCmp) };
    case 'starts_with':
      return { passed: actualCmp.startsWith(expectedCmp) };
    case 'ends_with':
      return { passed: actualCmp.endsWith(expectedCmp) };
    case 'matches_regex': {
      const re = compileSafeRegex(expectedStr, caseSensitive);
      if (!re) {
        return { passed: false, reason: 'Invalid or unsafe regular expression pattern.' };
      }
      // Cap tested input length to keep evaluation strictly bounded
      return { passed: re.test(actualStr.slice(0, 4000)) };
    }
    case 'contains_url':
      return { passed: URL_REGEX.test(actualStr.slice(0, 4000)) };
    case 'contains_phone':
      return { passed: PHONE_REGEX.test(actualStr.slice(0, 4000)) };
    case 'contains_email':
      return { passed: EMAIL_REGEX.test(actualStr.slice(0, 4000)) };
    case 'contains_number':
      return { passed: NUMBER_REGEX.test(actualStr.slice(0, 4000)) };
    case 'greater_than': {
      const a = Number(fieldValue);
      const b = Number(expectedStr);
      return { passed: Number.isFinite(a) && Number.isFinite(b) && a > b };
    }
    case 'gte': {
      const a = Number(fieldValue);
      const b = Number(expectedStr);
      return { passed: Number.isFinite(a) && Number.isFinite(b) && a >= b };
    }
    case 'less_than': {
      const a = Number(fieldValue);
      const b = Number(expectedStr);
      return { passed: Number.isFinite(a) && Number.isFinite(b) && a < b };
    }
    case 'lte': {
      const a = Number(fieldValue);
      const b = Number(expectedStr);
      return { passed: Number.isFinite(a) && Number.isFinite(b) && a <= b };
    }
    case 'between': {
      const rawTo = String(options?.valueTo ?? '');
      // Handle both numeric and datetime ranges
      if (fieldValue instanceof Date || /^\d{4}-\d{2}-\d{2}/.test(actualStr)) {
        const ts = new Date(actualStr).getTime();
        const startTs = new Date(expectedStr).getTime();
        const endTs = new Date(rawTo).getTime();
        return {
          passed:
            Number.isFinite(ts) &&
            Number.isFinite(startTs) &&
            Number.isFinite(endTs) &&
            ts >= startTs &&
            ts <= endTs,
        };
      }
      const a = Number(fieldValue);
      const low = Number(expectedStr);
      const high = Number(rawTo);
      return { passed: Number.isFinite(a) && Number.isFinite(low) && Number.isFinite(high) && a >= low && a <= high };
    }
    case 'in': {
      const list = parseCsvList(expectedStr).map((v) => (caseSensitive ? v : v.toLowerCase()));
      return { passed: list.includes(actualCmp) };
    }
    case 'not_in': {
      const list = parseCsvList(expectedStr).map((v) => (caseSensitive ? v : v.toLowerCase()));
      return { passed: !list.includes(actualCmp) };
    }
    case 'array_contains': {
      const arr = Array.isArray(fieldValue)
        ? fieldValue.map((x) => (caseSensitive ? String(x) : String(x).toLowerCase()))
        : parseCsvList(actualStr).map((x) => (caseSensitive ? x : x.toLowerCase()));
      return { passed: arr.includes(expectedCmp) };
    }
    case 'array_not_contains': {
      const arr = Array.isArray(fieldValue)
        ? fieldValue.map((x) => (caseSensitive ? String(x) : String(x).toLowerCase()))
        : parseCsvList(actualStr).map((x) => (caseSensitive ? x : x.toLowerCase()));
      return { passed: !arr.includes(expectedCmp) };
    }
    case 'has_tag': {
      const tags = (Array.isArray(fieldValue) ? fieldValue.map((x) => String(x)) : parseCsvList(actualStr))
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => (caseSensitive ? x : x.toLowerCase()));
      const needle = (caseSensitive ? expectedStr : expectedStr.toLowerCase()).trim();
      if (!needle) return { passed: false, reason: 'Tag name is required.' };
      return { passed: tags.includes(needle) };
    }
    case 'not_has_tag': {
      const tags = (Array.isArray(fieldValue) ? fieldValue.map((x) => String(x)) : parseCsvList(actualStr))
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => (caseSensitive ? x : x.toLowerCase()));
      const needle = (caseSensitive ? expectedStr : expectedStr.toLowerCase()).trim();
      if (!needle) return { passed: true };
      return { passed: !tags.includes(needle) };
    }
    case 'has_any_tag': {
      const tags = new Set(
        (Array.isArray(fieldValue) ? fieldValue.map((x) => String(x)) : parseCsvList(actualStr))
          .map((x) => x.trim())
          .filter(Boolean)
          .map((x) => (caseSensitive ? x : x.toLowerCase()))
      );
      const wanted = parseCsvList(expectedStr).map((x) => (caseSensitive ? x : x.toLowerCase()));
      if (wanted.length === 0) return { passed: false, reason: 'At least one tag is required.' };
      return { passed: wanted.some((t) => tags.has(t)) };
    }
    case 'has_all_tags': {
      const tags = new Set(
        (Array.isArray(fieldValue) ? fieldValue.map((x) => String(x)) : parseCsvList(actualStr))
          .map((x) => x.trim())
          .filter(Boolean)
          .map((x) => (caseSensitive ? x : x.toLowerCase()))
      );
      const wanted = parseCsvList(expectedStr).map((x) => (caseSensitive ? x : x.toLowerCase()));
      if (wanted.length === 0) return { passed: false, reason: 'At least one tag is required.' };
      return { passed: wanted.every((t) => tags.has(t)) };
    }
    case 'has_none_of_tags': {
      const tags = new Set(
        (Array.isArray(fieldValue) ? fieldValue.map((x) => String(x)) : parseCsvList(actualStr))
          .map((x) => x.trim())
          .filter(Boolean)
          .map((x) => (caseSensitive ? x : x.toLowerCase()))
      );
      const wanted = parseCsvList(expectedStr).map((x) => (caseSensitive ? x : x.toLowerCase()));
      return { passed: wanted.every((t) => !tags.has(t)) };
    }
    case 'tag_count': {
      const count = Array.isArray(fieldValue)
        ? fieldValue.map((x) => String(x).trim()).filter(Boolean).length
        : parseCsvList(actualStr).length;
      const expr = expectedStr.trim();
      const m = /^(>=|<=|>|<|=|==)?\s*(\d+(?:\.\d+)?)$/.exec(expr);
      if (!m) return { passed: false, reason: `Invalid tag_count expression: "${expr}". Use e.g. 2, >=3, <5.` };
      const op = m[1] || '=';
      const target = Number(m[2]);
      if (op === '>=') return { passed: count >= target };
      if (op === '<=') return { passed: count <= target };
      if (op === '>') return { passed: count > target };
      if (op === '<') return { passed: count < target };
      return { passed: count === target };
    }
    case 'before': {
      const ts = new Date(actualStr).getTime();
      const targetTs = new Date(expectedStr).getTime();
      return { passed: Number.isFinite(ts) && Number.isFinite(targetTs) && ts < targetTs };
    }
    case 'after': {
      const ts = new Date(actualStr).getTime();
      const targetTs = new Date(expectedStr).getTime();
      return { passed: Number.isFinite(ts) && Number.isFinite(targetTs) && ts > targetTs };
    }
    case 'older_than_minutes': {
      const ts = new Date(actualStr).getTime();
      const minutes = Number(expectedStr);
      const nowMs = (options?.context?.now || new Date()).getTime();
      if (!Number.isFinite(ts) || !Number.isFinite(minutes)) return { passed: false };
      return { passed: (nowMs - ts) / 60_000 >= minutes };
    }
    case 'outside_business_hours': {
      const dt = actualStr ? new Date(actualStr) : options?.context?.now || new Date();
      if (!Number.isFinite(dt.getTime())) return { passed: false };
      const wantOutside = expectedStr.trim() === '' ? true : expectedStr.trim().toLowerCase() !== 'false';
      const isOutside = isOutsideBusinessHours(dt, options?.context);
      return { passed: wantOutside ? isOutside : !isOutside };
    }
    default:
      return { passed: false, reason: `Unsupported operator: ${operator}` };
  }
}

export function isRuleGroup(
  item: TriggerConditionRule | TriggerConditionGroup
): item is TriggerConditionGroup {
  return Boolean(item && typeof item === 'object' && 'logic' in item && Array.isArray((item as TriggerConditionGroup).items));
}

export function evaluateConditionGroup(
  group: TriggerConditionGroup | null | undefined,
  payload: Record<string, unknown>,
  context?: ConditionEvalContext,
  depth = 0
): { passed: boolean; trace: ConditionEvaluationTrace } {
  if (!group || !Array.isArray(group.items) || group.items.length === 0) {
    return {
      passed: true,
      trace: {
        id: group?.id || 'root',
        kind: 'group',
        logic: group?.logic || 'AND',
        passed: true,
        reason: 'No conditions configured — passes automatically.',
        children: [],
      },
    };
  }

  if (depth > 8) {
    return {
      passed: false,
      trace: {
        id: group.id,
        kind: 'group',
        logic: group.logic,
        passed: false,
        reason: 'Maximum nesting depth exceeded (limit: 8).',
        children: [],
      },
    };
  }

  const children: ConditionEvaluationTrace[] = group.items.map((item) => {
    if (isRuleGroup(item)) {
      return evaluateConditionGroup(item, payload, context, depth + 1).trace;
    }
    const actual = getByJsonPath(payload, item.field);
    const res = evaluateSingleOperator(actual, item.operator, item.value, {
      valueTo: item.valueTo,
      caseSensitive: item.caseSensitive,
      context,
    });
    return {
      id: item.id,
      kind: 'rule',
      field: item.field,
      operator: item.operator,
      actual,
      expected: item.valueTo ? `${item.value} .. ${item.valueTo}` : item.value,
      passed: res.passed,
      reason: res.reason,
    };
  });

  let passed = true;
  if (group.logic === 'OR') {
    passed = children.some((c) => c.passed);
  } else if (group.logic === 'NOT') {
    // NOT passes only when none of its child conditions match
    passed = !children.some((c) => c.passed);
  } else {
    passed = children.every((c) => c.passed);
  }

  return {
    passed,
    trace: {
      id: group.id,
      kind: 'group',
      logic: group.logic,
      passed,
      children,
    },
  };
}

/**
 * Normalizes legacy flat rule arrays (`{ logic, rules }`) into a unified `TriggerConditionGroup`
 * so Trigger Filters, IF/ELSE conditions, Branch routes, Wait Until, Goal, and Exit conditions
 * all run through the exact same evaluation engine.
 */
export function normalizeToConditionGroup(
  input: {
    conditionGroup?: TriggerConditionGroup;
    logic?: 'AND' | 'OR' | 'NOT';
    rules?: Array<{ id?: string; field: string; operator: string; value: string; valueTo?: string; caseSensitive?: boolean }>;
  } | null | undefined
): TriggerConditionGroup | null {
  if (!input) return null;
  if (input.conditionGroup && Array.isArray(input.conditionGroup.items)) {
    return input.conditionGroup;
  }
  if (Array.isArray(input.rules) && input.rules.length > 0) {
    return {
      id: 'legacy_root',
      logic: input.logic === 'OR' ? 'OR' : input.logic === 'NOT' ? 'NOT' : 'AND',
      items: input.rules.map((r, idx) => ({
        id: r.id || `rule_${idx + 1}`,
        field: r.field,
        operator: r.operator as EventConditionOperator,
        value: String(r.value ?? ''),
        valueTo: r.valueTo,
        caseSensitive: r.caseSensitive,
      })),
    };
  }
  return null;
}

export function inferFieldType(value: unknown): EventFieldType {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})/.test(value) && Number.isFinite(Date.parse(value))) {
      return 'datetime';
    }
    return 'string';
  }
  if (typeof value === 'object') return 'object';
  return 'string';
}

/**
 * Dynamically extracts typed field definitions from any sample JSON payload
 * (used by Custom Event Schema registration and Custom Webhook Field Explorer).
 */
export function inferPayloadSchema(
  payload: unknown,
  group: EventFieldSchema['group'] = 'custom',
  prefix = '',
  depth = 0,
  maxFields = 80
): EventFieldSchema[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || depth > 4) {
    return [];
  }
  const fields: EventFieldSchema[] = [];
  for (const [key, val] of Object.entries(payload as Record<string, unknown>)) {
    if (fields.length >= maxFields) break;
    if (FORBIDDEN_PATH_KEYS.has(key)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    const type = inferFieldType(val);
    fields.push({
      path,
      label: path,
      type,
      group,
      example: type === 'object' ? undefined : val,
      supportedOperators: getOperatorsForFieldType(type),
    });
    if (type === 'object' && val !== null) {
      const nested = inferPayloadSchema(val, group, path, depth + 1, maxFields - fields.length);
      fields.push(...nested);
    }
  }
  return fields;
}
