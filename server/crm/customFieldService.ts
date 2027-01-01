import type {
  AppStoreData,
  CustomField,
  CustomFieldDependencies,
  CustomFieldType,
  CustomFieldTypeConversionPreview,
  CustomFieldWorkflowRef,
} from '../../src/types.js';

const PROTECTED_CORE_KEYS = new Set([
  'id',
  'tenantId',
  'name',
  'phone',
  'secondaryPhone',
  'email',
  'whatsappId',
  'company',
  'tags',
  'leadStatus',
  'assignedUserId',
  'createdAt',
  'updatedAt',
]);

export const SUPPORTED_CUSTOM_FIELD_TYPES: CustomFieldType[] = [
  'text',
  'long_text',
  'number',
  'currency',
  'date',
  'datetime',
  'dropdown',
  'multi_select',
  'checkbox',
  'radio',
  'url',
  'email',
  'phone',
];

export function isProtectedCustomField(field: CustomField): boolean {
  return Boolean(field.isSystem) || PROTECTED_CORE_KEYS.has(field.key);
}

function isNonEmptyValue(val: unknown): boolean {
  if (val === undefined || val === null) return false;
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  return true;
}

function scanWorkflowForField(
  wf: AppStoreData['workflows'][number],
  fieldKey: string,
  fieldId: string
): string[] {
  const matchedLabels = new Set<string>();
  const keyLower = fieldKey.toLowerCase();
  const idLower = fieldId.toLowerCase();
  const patterns = [
    `customfields.${keyLower}`,
    `custom_field.${keyLower}`,
    `custom.${keyLower}`,
    `"${keyLower}"`,
    idLower,
  ];
  const nodes = wf.graph?.nodes?.length ? wf.graph.nodes : wf.nodes || [];
  for (const node of nodes) {
    const raw = JSON.stringify({
      label: node.label,
      config: node.config || {},
    }).toLowerCase();
    if (
      patterns.some((p) => p.length > 2 && raw.includes(p)) ||
      new RegExp(`\\{\\{[^}]*${keyLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^}]*\\}\\}`, 'i').test(raw)
    ) {
      matchedLabels.add(node.label || node.id);
    }
  }
  return Array.from(matchedLabels);
}

export function analyzeCustomFieldDependencies(
  store: AppStoreData,
  tenantId: string,
  field: CustomField
): CustomFieldDependencies {
  let affectedRecordsCount = 0;
  for (const contact of store.contacts || []) {
    if (contact.tenantId !== tenantId) continue;
    if (isNonEmptyValue(contact.customFields?.[field.key])) {
      affectedRecordsCount += 1;
    }
  }

  const activeWorkflowRefs: CustomFieldWorkflowRef[] = [];
  const inactiveWorkflowRefs: CustomFieldWorkflowRef[] = [];

  for (const wf of store.workflows || []) {
    if (wf.tenantId !== tenantId) continue;
    const nodeLabels = scanWorkflowForField(wf, field.key, field.id);
    if (nodeLabels.length === 0) continue;
    const ref: CustomFieldWorkflowRef = {
      workflowId: wf.id,
      workflowName: wf.name,
      status: wf.status,
      nodeLabels,
    };
    if (wf.status === 'active') activeWorkflowRefs.push(ref);
    else inactiveWorkflowRefs.push(ref);
  }

  const savedViewRefs: Array<{ id: string; name: string }> = [];
  const rawSavedViews = (store as unknown as Record<string, unknown>).savedViews;
  if (Array.isArray(rawSavedViews)) {
    for (const sv of rawSavedViews as Array<Record<string, unknown>>) {
      if (sv.tenantId !== tenantId) continue;
      if (JSON.stringify(sv.filters || {}).toLowerCase().includes(field.key.toLowerCase())) {
        savedViewRefs.push({ id: String(sv.id || ''), name: String(sv.name || 'Saved View') });
      }
    }
  }

  const bookingPageRefs: Array<{ id: string; name: string }> = [];
  const rawBookingPages = (store as unknown as Record<string, unknown>).bookingPages;
  if (Array.isArray(rawBookingPages)) {
    for (const bp of rawBookingPages as Array<Record<string, unknown>>) {
      if (bp.tenantId !== tenantId) continue;
      const fields = Array.isArray(bp.customFields) ? (bp.customFields as Array<Record<string, unknown>>) : [];
      if (fields.some((f) => String(f.key || '').toLowerCase() === field.key.toLowerCase())) {
        bookingPageRefs.push({ id: String(bp.id || ''), name: String(bp.title || bp.name || 'Booking Page') });
      }
    }
  }

  const protectedFlag = isProtectedCustomField(field);
  const blockingReasons: string[] = [];
  if (protectedFlag) {
    blockingReasons.push('This is a protected system/core field and cannot be deleted.');
  }
  if (activeWorkflowRefs.length > 0) {
    blockingReasons.push(
      `Used by ${activeWorkflowRefs.length} active workflow(s): ${activeWorkflowRefs.map((w) => w.workflowName).join(', ')}.`
    );
  }

  return {
    fieldId: field.id,
    fieldKey: field.key,
    isSystem: protectedFlag,
    affectedRecordsCount,
    activeWorkflowRefs,
    inactiveWorkflowRefs,
    savedViewRefs,
    bookingPageRefs,
    canArchive: !protectedFlag,
    canHardDelete: blockingReasons.length === 0,
    blockingReasons,
  };
}

export function convertCustomFieldValue(
  raw: unknown,
  targetType: CustomFieldType,
  options?: string[]
): { ok: boolean; value: string | number | boolean | null } {
  if (!isNonEmptyValue(raw)) return { ok: true, value: null };
  const str = String(raw).trim();
  const normalizedOptions = (options || []).map((o) => o.trim().toLowerCase()).filter(Boolean);

  switch (targetType) {
    case 'text':
    case 'long_text':
      return { ok: true, value: str };
    case 'number':
    case 'currency': {
      const cleaned = str.replace(/[,$\s]/g, '');
      const num = Number(cleaned);
      if (!Number.isFinite(num)) return { ok: false, value: null };
      return { ok: true, value: num };
    }
    case 'checkbox': {
      const lower = str.toLowerCase();
      if (['true', '1', 'yes', 'y', 'نعم', 'صح'].includes(lower) || raw === true) return { ok: true, value: true };
      if (['false', '0', 'no', 'n', 'لا', 'خطأ'].includes(lower) || raw === false) return { ok: true, value: false };
      return { ok: false, value: null };
    }
    case 'date': {
      const d = new Date(str);
      if (Number.isNaN(d.getTime())) return { ok: false, value: null };
      return { ok: true, value: d.toISOString().slice(0, 10) };
    }
    case 'datetime': {
      const d = new Date(str);
      if (Number.isNaN(d.getTime())) return { ok: false, value: null };
      return { ok: true, value: d.toISOString() };
    }
    case 'url': {
      try {
        const u = new URL(str.startsWith('http') ? str : `https://${str}`);
        if (!['http:', 'https:'].includes(u.protocol)) return { ok: false, value: null };
        return { ok: true, value: u.toString() };
      } catch {
        return { ok: false, value: null };
      }
    }
    case 'email': {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str)) return { ok: false, value: null };
      return { ok: true, value: str.toLowerCase() };
    }
    case 'phone': {
      const digits = str.replace(/[^\d+]/g, '');
      if (digits.replace(/\D/g, '').length < 6) return { ok: false, value: null };
      return { ok: true, value: digits };
    }
    case 'dropdown':
    case 'radio': {
      if (normalizedOptions.length === 0) return { ok: true, value: str };
      const match = (options || []).find((o) => o.trim().toLowerCase() === str.toLowerCase());
      if (!match) return { ok: false, value: null };
      return { ok: true, value: match };
    }
    case 'multi_select': {
      const parts = str
        .split(/[,;|]/)
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length === 0) return { ok: true, value: '' };
      if (normalizedOptions.length === 0) return { ok: true, value: parts.join(', ') };
      const allValid = parts.every((p) => normalizedOptions.includes(p.toLowerCase()));
      if (!allValid) return { ok: false, value: null };
      const canonical = parts.map((p) => (options || []).find((o) => o.trim().toLowerCase() === p.toLowerCase()) || p);
      return { ok: true, value: canonical.join(', ') };
    }
    default:
      return { ok: true, value: str };
  }
}

export function previewCustomFieldTypeConversion(
  store: AppStoreData,
  tenantId: string,
  field: CustomField,
  targetType: CustomFieldType,
  options?: string[]
): CustomFieldTypeConversionPreview {
  let totalValues = 0;
  let convertibleCount = 0;
  let unconvertibleCount = 0;
  const sampleUnconvertible: Array<{ recordId: string; recordName: string; value: string }> = [];

  for (const contact of store.contacts || []) {
    if (contact.tenantId !== tenantId) continue;
    const raw = contact.customFields?.[field.key];
    if (!isNonEmptyValue(raw)) continue;
    totalValues += 1;
    const conv = convertCustomFieldValue(raw, targetType, options ?? field.options);
    if (conv.ok) {
      convertibleCount += 1;
    } else {
      unconvertibleCount += 1;
      if (sampleUnconvertible.length < 10) {
        sampleUnconvertible.push({
          recordId: contact.id,
          recordName: contact.name,
          value: String(raw).slice(0, 60),
        });
      }
    }
  }

  return {
    fieldId: field.id,
    fromType: field.fieldType,
    toType: targetType,
    totalValues,
    convertibleCount,
    unconvertibleCount,
    isLossless: unconvertibleCount === 0,
    sampleUnconvertible,
  };
}
