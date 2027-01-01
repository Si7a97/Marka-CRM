import ExcelJS from 'exceljs';
import type {
  AppStoreData,
  Contact,
  CustomField,
  Opportunity,
  Task,
  TaskPriority,
} from '../../src/types.ts';
import {
  getImportJob,
  updateImportJob,
  type ImportDuplicateStrategy,
  type ImportEntityType,
  type ImportJobRecord,
  type ImportRowError,
} from './productivityStore.ts';

export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024; // 10MB
export const MAX_IMPORT_ROWS = 5000;

export interface ParsedSpreadsheet {
  fileName: string;
  fileType: 'csv' | 'xlsx';
  delimiter?: string;
  worksheets: string[];
  selectedSheet: string;
  headers: string[];
  rows: Record<string, string>[];
  totalRows: number;
}

export interface TargetFieldOption {
  key: string;
  labelEn: string;
  labelAr: string;
  required?: boolean;
  isCustom?: boolean;
}

const CONTACT_TARGET_FIELDS: TargetFieldOption[] = [
  { key: 'id', labelEn: 'Record ID (for updates)', labelAr: 'معرف السجل (للتحديث)' },
  { key: 'name', labelEn: 'Full Name', labelAr: 'الاسم الكامل', required: true },
  { key: 'phone', labelEn: 'Phone Number', labelAr: 'رقم الهاتف', required: true },
  { key: 'email', labelEn: 'Email Address', labelAr: 'البريد الإلكتروني' },
  { key: 'whatsappName', labelEn: 'WhatsApp Name', labelAr: 'اسم واتساب' },
  { key: 'company', labelEn: 'Company', labelAr: 'الشركة' },
  { key: 'city', labelEn: 'City', labelAr: 'المدينة' },
  { key: 'budget', labelEn: 'Budget', labelAr: 'الميزانية' },
  { key: 'source', labelEn: 'Source', labelAr: 'المصدر' },
  { key: 'leadStatus', labelEn: 'Lead Status', labelAr: 'حالة العميل' },
  { key: 'tags', labelEn: 'Tags (comma separated)', labelAr: 'الوسوم (مفصولة بفاصلة)' },
  { key: 'assignedUserId', labelEn: 'Assigned User (name/email/id)', labelAr: 'المسؤول (الاسم أو البريد)' },
];

const OPPORTUNITY_TARGET_FIELDS: TargetFieldOption[] = [
  { key: 'id', labelEn: 'Record ID (for updates)', labelAr: 'معرف السجل (للتحديث)' },
  { key: 'title', labelEn: 'Opportunity Title', labelAr: 'عنوان الفرصة', required: true },
  { key: 'value', labelEn: 'Deal Value', labelAr: 'القيمة', required: true },
  { key: 'contactPhone', labelEn: 'Contact Phone / Email / ID', labelAr: 'هاتف أو بريد جهة الاتصال' },
  { key: 'pipelineId', labelEn: 'Pipeline (name or ID)', labelAr: 'المسار البيعي' },
  { key: 'stageId', labelEn: 'Stage (name or ID)', labelAr: 'المرحلة' },
  { key: 'status', labelEn: 'Status (open/won/lost)', labelAr: 'الحالة' },
  { key: 'expectedCloseDate', labelEn: 'Expected Close Date', labelAr: 'تاريخ الإغلاق المتوقع' },
  { key: 'assignedUserId', labelEn: 'Assigned Salesperson', labelAr: 'مندوب المبيعات' },
];

const TASK_TARGET_FIELDS: TargetFieldOption[] = [
  { key: 'id', labelEn: 'Record ID (for updates)', labelAr: 'معرف السجل (للتحديث)' },
  { key: 'title', labelEn: 'Task Title', labelAr: 'عنوان المهمة', required: true },
  { key: 'description', labelEn: 'Description', labelAr: 'الوصف' },
  { key: 'priority', labelEn: 'Priority (low/medium/high/urgent)', labelAr: 'الأولوية' },
  { key: 'status', labelEn: 'Status (open/in_progress/done)', labelAr: 'الحالة' },
  { key: 'dueAt', labelEn: 'Due Date', labelAr: 'تاريخ الاستحقاق' },
  { key: 'assignedUserId', labelEn: 'Assigned User', labelAr: 'المسؤول' },
  { key: 'contactPhone', labelEn: 'Contact Phone / Email / ID', labelAr: 'جهة الاتصال المرتبطة' },
];

export function getTargetFieldsForEntity(
  entity: ImportEntityType,
  customFields: CustomField[] = []
): TargetFieldOption[] {
  if (entity === 'opportunities') return OPPORTUNITY_TARGET_FIELDS;
  if (entity === 'tasks') return TASK_TARGET_FIELDS;
  const extras: TargetFieldOption[] = customFields.map((cf) => ({
    key: `cf:${cf.id}`,
    labelEn: `${cf.name} (Custom)`,
    labelAr: `${cf.name} (حقل مخصص)`,
    isCustom: true,
  }));
  return [...CONTACT_TARGET_FIELDS, ...extras];
}

function detectDelimiter(sample: string): string {
  const firstLine = sample.split(/\r?\n/)[0] || '';
  const counts = [
    { d: ',', c: (firstLine.match(/,/g) || []).length },
    { d: ';', c: (firstLine.match(/;/g) || []).length },
    { d: '\t', c: (firstLine.match(/\t/g) || []).length },
  ];
  counts.sort((a, b) => b.c - a.c);
  return counts[0].c > 0 ? counts[0].d : ',';
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function cellValueToString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text.trim();
    if (typeof obj.result === 'string' || typeof obj.result === 'number') return String(obj.result).trim();
    if (Array.isArray(obj.richText)) {
      return obj.richText.map((part) => String((part as { text?: string }).text || '')).join('').trim();
    }
  }
  return String(val).trim();
}

export async function parseImportBuffer(
  buffer: Buffer,
  fileName: string,
  requestedSheet?: string
): Promise<ParsedSpreadsheet> {
  if (buffer.length > MAX_IMPORT_FILE_BYTES) {
    throw new Error('File exceeds the 10MB import limit.');
  }
  const lowerName = fileName.toLowerCase();
  const isCsv = lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerName.endsWith('.txt');

  if (isCsv) {
    let text = buffer.toString('utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // Strip UTF-8 BOM
    const delimiter = lowerName.endsWith('.tsv') ? '\t' : detectDelimiter(text);
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) {
      return { fileName, fileType: 'csv', delimiter, worksheets: ['CSV'], selectedSheet: 'CSV', headers: [], rows: [], totalRows: 0 };
    }
    const rawHeaders = parseCsvLine(lines[0], delimiter);
    const headers = rawHeaders.map((h, i) => h || `Column ${i + 1}`);
    const dataLines = lines.slice(1, MAX_IMPORT_ROWS + 1);
    const rows = dataLines.map((line) => {
      const cells = parseCsvLine(line, delimiter);
      const row: Record<string, string> = {};
      headers.forEach((h, i) => {
        row[h] = cells[i] ?? '';
      });
      return row;
    });
    return {
      fileName,
      fileType: 'csv',
      delimiter,
      worksheets: ['CSV'],
      selectedSheet: 'CSV',
      headers,
      rows,
      totalRows: rows.length,
    };
  }

  // Excel (.xlsx) via ExcelJS
  const workbook = new ExcelJS.Workbook();
  const arrBuf = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
  await workbook.xlsx.load(arrBuf);
  const worksheets = workbook.worksheets.map((ws) => ws.name);
  if (worksheets.length === 0) {
    throw new Error('Workbook contains no worksheets.');
  }
  const selectedSheet = requestedSheet && worksheets.includes(requestedSheet) ? requestedSheet : worksheets[0];
  const ws = workbook.getWorksheet(selectedSheet)!;

  const headerRow = ws.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
    const label = cellValueToString(cell.value) || `Column ${colNumber}`;
    headers[colNumber - 1] = label;
  });
  const normalizedHeaders = headers.map((h, i) => h || `Column ${i + 1}`);
  const rows: Record<string, string>[] = [];

  for (let r = 2; r <= ws.rowCount && rows.length < MAX_IMPORT_ROWS; r++) {
    const row = ws.getRow(r);
    const obj: Record<string, string> = {};
    let hasValue = false;
    normalizedHeaders.forEach((h, idx) => {
      const v = cellValueToString(row.getCell(idx + 1).value);
      obj[h] = v;
      if (v) hasValue = true;
    });
    if (hasValue) rows.push(obj);
  }

  return {
    fileName,
    fileType: 'xlsx',
    worksheets,
    selectedSheet,
    headers: normalizedHeaders.filter(Boolean),
    rows,
    totalRows: rows.length,
  };
}

export function suggestColumnMappings(
  headers: string[],
  fields: TargetFieldOption[]
): Record<string, string> {
  const aliases: Record<string, string[]> = {
    id: ['id', 'record id', 'record_id', 'المعرف', 'معرف'],
    name: ['name', 'full name', 'fullname', 'contact name', 'customer', 'client', 'الاسم', 'اسم العميل'],
    whatsappName: ['whatsapp', 'whatsapp name', 'wa name', 'واتساب'],
    phone: ['phone', 'mobile', 'tel', 'telephone', 'whatsapp number', 'number', 'هاتف', 'الهاتف', 'موبايل', 'جوال', 'رقم'],
    email: ['email', 'e-mail', 'mail', 'بريد', 'البريد', 'ايميل'],
    company: ['company', 'organization', 'org', 'business', 'الشركة', 'شركة'],
    city: ['city', 'location', 'town', 'country', 'المدينة', 'مدينة', 'موقع'],
    budget: ['budget', 'الميزانية', 'ميزانية'],
    source: ['source', 'channel', 'lead source', 'المصدر', 'مصدر'],
    leadStatus: ['status', 'lead status', 'الحالة', 'حالة'],
    tags: ['tags', 'tag', 'labels', 'label', 'الوسوم', 'وسوم', 'تاجات'],
    assignedUserId: ['owner', 'assigned', 'assigned to', 'salesperson', 'assignee', 'المسؤول', 'مسؤول'],
    title: ['title', 'name', 'deal', 'deal name', 'opportunity', 'task', 'subject', 'العنوان', 'عنوان', 'المهمة'],
    value: ['value', 'amount', 'price', 'deal value', 'القيمة', 'المبلغ'],
    contactPhone: ['contact', 'contact phone', 'contact email', 'customer phone', 'phone', 'email', 'جهة الاتصال'],
    pipelineId: ['pipeline', 'المسار'],
    stageId: ['stage', 'المرحلة'],
    expectedCloseDate: ['close date', 'expected close', 'closing date', 'تاريخ الإغلاق'],
    description: ['description', 'details', 'notes', 'note', 'الوصف', 'ملاحظات'],
    priority: ['priority', 'الأولوية'],
    dueAt: ['due', 'due date', 'deadline', 'تاريخ الاستحقاق'],
    status: ['status', 'state', 'الحالة'],
  };

  const used = new Set<string>();
  const mapping: Record<string, string> = {};

  for (const h of headers) {
    const clean = h.trim().toLowerCase();
    let matched = '';
    for (const f of fields) {
      if (used.has(f.key)) continue;
      if (
        clean === f.key.toLowerCase() ||
        clean === f.labelEn.toLowerCase() ||
        clean === f.labelAr.toLowerCase()
      ) {
        matched = f.key;
        break;
      }
      const list = aliases[f.key] || [];
      if (list.some((a) => clean === a || clean.includes(a))) {
        matched = f.key;
        break;
      }
    }
    if (matched) {
      mapping[h] = matched;
      used.add(matched);
    } else {
      mapping[h] = '__ignore__';
    }
  }
  return mapping;
}

export function normalizePhoneValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 16) return '';
  return hasPlus ? `+${digits}` : digits;
}

function isValidEmail(raw: string): boolean {
  if (!raw.trim()) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim());
}

export interface ValidationResultSummary {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  errors: ImportRowError[];
  sampleValidated: Array<{
    rowNumber: number;
    mapped: Record<string, string>;
    status: 'valid' | 'invalid' | 'duplicate';
    reason?: string;
  }>;
}

function mapRow(raw: Record<string, string>, mapping: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [header, targetKey] of Object.entries(mapping)) {
    if (!targetKey || targetKey === '__ignore__') continue;
    const val = (raw[header] ?? '').trim();
    if (val !== '') out[targetKey] = val;
  }
  return out;
}

function findExistingContact(store: AppStoreData, tenantId: string, mapped: Record<string, string>): Contact | undefined {
  const tenantContacts = store.contacts.filter((c) => c.tenantId === tenantId);
  if (mapped.id) {
    const byId = tenantContacts.find((c) => c.id === mapped.id);
    if (byId) return byId;
  }
  const email = (mapped.email || '').trim().toLowerCase();
  if (email) {
    const byEmail = tenantContacts.find((c) => (c.email || '').trim().toLowerCase() === email);
    if (byEmail) return byEmail;
  }
  const phone = normalizePhoneValue(mapped.phone || '').replace(/^\+/, '');
  if (phone) {
    const byPhone = tenantContacts.find((c) => c.phone.replace(/\D/g, '') === phone);
    if (byPhone) return byPhone;
  }
  return undefined;
}

function resolveUserByHint(store: AppStoreData, tenantId: string, hint?: string): string | undefined {
  if (!hint?.trim()) return undefined;
  const lower = hint.trim().toLowerCase();
  const hit = store.users.find(
    (u) =>
      u.tenantId === tenantId &&
      (u.id === hint.trim() || u.email.toLowerCase() === lower || u.name.toLowerCase() === lower)
  );
  return hit?.id;
}

function resolveContactByHint(store: AppStoreData, tenantId: string, hint?: string): Contact | undefined {
  if (!hint?.trim()) return undefined;
  const clean = hint.trim();
  const lower = clean.toLowerCase();
  const digits = clean.replace(/\D/g, '');
  return store.contacts.find(
    (c) =>
      c.tenantId === tenantId &&
      (c.id === clean ||
        (c.email && c.email.toLowerCase() === lower) ||
        (digits.length >= 7 && c.phone.replace(/\D/g, '') === digits) ||
        c.name.toLowerCase() === lower)
  );
}

export function validateImportRows(
  store: AppStoreData,
  tenantId: string,
  entity: ImportEntityType,
  rows: Record<string, string>[],
  mapping: Record<string, string>
): ValidationResultSummary {
  const errors: ImportRowError[] = [];
  const sampleValidated: ValidationResultSummary['sampleValidated'] = [];
  let validRows = 0;
  let invalidRows = 0;
  let duplicateRows = 0;
  const seenEmails = new Set<string>();
  const seenPhones = new Set<string>();

  rows.forEach((raw, idx) => {
    const rowNumber = idx + 2;
    const mapped = mapRow(raw, mapping);
    let reason = '';
    let isDup = false;

    if (entity === 'contacts') {
      if (!mapped.name?.trim()) reason = 'Missing required Name.';
      else if (!mapped.phone?.trim() || !normalizePhoneValue(mapped.phone)) {
        reason = 'Missing or invalid Phone number.';
      } else if (mapped.email && !isValidEmail(mapped.email)) {
        reason = `Invalid email format: ${mapped.email}`;
      } else {
        const existing = findExistingContact(store, tenantId, mapped);
        const emailLower = (mapped.email || '').trim().toLowerCase();
        const phoneNorm = normalizePhoneValue(mapped.phone).replace(/^\+/, '');
        if (existing || (emailLower && seenEmails.has(emailLower)) || (phoneNorm && seenPhones.has(phoneNorm))) {
          isDup = true;
          reason = existing ? `Matches existing contact "${existing.name}"` : 'Duplicate within file';
        }
        if (emailLower) seenEmails.add(emailLower);
        if (phoneNorm) seenPhones.add(phoneNorm);
      }
    } else if (entity === 'opportunities') {
      if (!mapped.title?.trim()) reason = 'Missing required Opportunity Title.';
      else if (mapped.value === undefined || !Number.isFinite(Number(String(mapped.value).replace(/[,$\s]/g, '')))) {
        reason = 'Missing or invalid numeric Deal Value.';
      } else if (mapped.id && store.opportunities.some((o) => o.tenantId === tenantId && o.id === mapped.id)) {
        isDup = true;
        reason = `Matches existing opportunity ID ${mapped.id}`;
      }
    } else if (entity === 'tasks') {
      if (!mapped.title?.trim()) reason = 'Missing required Task Title.';
      else if (mapped.id && store.tasks.some((t) => t.tenantId === tenantId && t.id === mapped.id)) {
        isDup = true;
        reason = `Matches existing task ID ${mapped.id}`;
      }
    }

    if (reason && !isDup) {
      invalidRows += 1;
      if (errors.length < 250) {
        errors.push({ rowNumber, reason, rawSummary: mapped.name || mapped.title || mapped.phone || '' });
      }
      if (sampleValidated.length < 50) sampleValidated.push({ rowNumber, mapped, status: 'invalid', reason });
    } else if (isDup) {
      duplicateRows += 1;
      if (sampleValidated.length < 50) sampleValidated.push({ rowNumber, mapped, status: 'duplicate', reason });
    } else {
      validRows += 1;
      if (sampleValidated.length < 50) sampleValidated.push({ rowNumber, mapped, status: 'valid' });
    }
  });

  return {
    totalRows: rows.length,
    validRows,
    invalidRows,
    duplicateRows,
    errors,
    sampleValidated,
  };
}

export function startBackgroundImportJob(params: {
  jobId: string;
  tenantId: string;
  entity: ImportEntityType;
  rows: Record<string, string>[];
  mapping: Record<string, string>;
  duplicateStrategy: ImportDuplicateStrategy;
  excludeInvalidRows: boolean;
  storeGetter: () => AppStoreData;
  storeSaver: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
  actorName: string;
}): void {
  const BATCH_SIZE = 50;

  setImmediate(async () => {
    const job = getImportJob(params.tenantId, params.jobId);
    if (!job) return;
    job.status = 'running';
    updateImportJob(job);

    const store = params.storeGetter();
    const defaultPipeline =
      store.pipelines.find((p) => p.tenantId === params.tenantId && p.status !== 'archived') ||
      store.pipelines.find((p) => p.tenantId === params.tenantId);

    for (let i = 0; i < params.rows.length; i++) {
      if (job.cancelRequested) {
        job.status = 'cancelled';
        job.completedAt = new Date().toISOString();
        updateImportJob(job);
        params.storeSaver();
        return;
      }

      const raw = params.rows[i];
      const rowNumber = i + 2;
      const mapped = mapRow(raw, params.mapping);
      job.processedRows += 1;

      try {
        if (params.entity === 'contacts') {
          if (!mapped.name?.trim() || !mapped.phone?.trim() || !normalizePhoneValue(mapped.phone)) {
            job.invalidCount += 1;
            job.errors.push({ rowNumber, reason: 'Missing required name or valid phone.' });
            continue;
          }
          if (mapped.email && !isValidEmail(mapped.email)) {
            job.invalidCount += 1;
            job.errors.push({ rowNumber, reason: `Invalid email: ${mapped.email}` });
            continue;
          }
          const existing = findExistingContact(store, params.tenantId, mapped);
          const customFieldValues: Record<string, string> = {};
          for (const [k, v] of Object.entries(mapped)) {
            if (k.startsWith('cf:')) customFieldValues[k.slice(3)] = v;
          }
          const parsedTags = mapped.tags
            ? mapped.tags
                .split(/[,;|]/)
                .map((t) => t.trim())
                .filter(Boolean)
            : undefined;
          const assignedUserId = resolveUserByHint(store, params.tenantId, mapped.assignedUserId);

          if (existing && params.duplicateStrategy === 'skip') {
            job.skippedDuplicatesCount += 1;
            continue;
          }
          if (existing && params.duplicateStrategy === 'update') {
            if (mapped.name) existing.name = mapped.name.trim();
            if (mapped.whatsappName) existing.whatsappName = mapped.whatsappName.trim();
            if (mapped.email) existing.email = mapped.email.trim();
            if (mapped.company) existing.company = mapped.company.trim();
            if (mapped.city) existing.city = mapped.city.trim();
            if (mapped.budget) existing.budget = mapped.budget.trim();
            if (mapped.source) existing.source = mapped.source.trim();
            if (mapped.leadStatus) {
              const norm = mapped.leadStatus.trim().toLowerCase();
              const allowed = ['new', 'contacted', 'qualified', 'proposal', 'customer', 'lost'];
              existing.leadStatus = (allowed.includes(norm) ? norm : 'new') as NonNullable<Contact['leadStatus']>;
            }
            if (parsedTags && parsedTags.length > 0) {
              existing.tags = Array.from(new Set([...(existing.tags || []), ...parsedTags]));
            }
            if (assignedUserId) existing.assignedUserId = assignedUserId;
            if (Object.keys(customFieldValues).length > 0) {
              existing.customFields = { ...(existing.customFields || {}), ...customFieldValues };
            }
            job.updatedCount += 1;
          } else {
            const normStatus = (mapped.leadStatus || '').trim().toLowerCase();
            const allowedStatuses = ['new', 'contacted', 'qualified', 'proposal', 'customer', 'lost'];
            const resolvedLeadStatus = (allowedStatuses.includes(normStatus) ? normStatus : 'new') as NonNullable<Contact['leadStatus']>;
            const normalizedPhone = normalizePhoneValue(mapped.phone);
            const digitsOnly = normalizedPhone.replace(/\D/g, '');
            const newContact: Contact = {
              id: `c_imp_${Date.now()}_${i}`,
              tenantId: params.tenantId,
              name: mapped.name.trim(),
              whatsappName: mapped.whatsappName?.trim() || mapped.name.trim(),
              whatsappId: digitsOnly ? `${digitsOnly}@s.whatsapp.net` : `import_${Date.now()}_${i}`,
              phone: normalizedPhone,
              email: mapped.email?.trim() || undefined,
              company: mapped.company?.trim() || undefined,
              city: mapped.city?.trim() || undefined,
              budget: mapped.budget?.trim() || undefined,
              source: mapped.source?.trim() || 'Import',
              leadStatus: resolvedLeadStatus,
              tags: parsedTags && parsedTags.length > 0 ? parsedTags : ['Imported'],
              assignedUserId,
              customFields: customFieldValues,
              createdAt: new Date().toISOString(),
              lastActivityAt: new Date().toISOString(),
            };
            store.contacts.unshift(newContact);
            job.importedCount += 1;
          }
        } else if (params.entity === 'opportunities') {
          const valNum = Number(String(mapped.value || '').replace(/[,$\s]/g, ''));
          if (!mapped.title?.trim() || !Number.isFinite(valNum)) {
            job.invalidCount += 1;
            job.errors.push({ rowNumber, reason: 'Missing title or invalid deal value.' });
            continue;
          }
          if (!defaultPipeline || defaultPipeline.stages.length === 0) {
            job.failedCount += 1;
            job.errors.push({ rowNumber, reason: 'No sales pipeline configured for this tenant.' });
            continue;
          }
          const existing = mapped.id
            ? store.opportunities.find((o) => o.tenantId === params.tenantId && o.id === mapped.id)
            : store.opportunities.find(
                (o) => o.tenantId === params.tenantId && o.title.toLowerCase() === mapped.title.trim().toLowerCase()
              );
          if (existing && params.duplicateStrategy === 'skip') {
            job.skippedDuplicatesCount += 1;
            continue;
          }
          const matchedPipeline =
            store.pipelines.find(
              (p) =>
                p.tenantId === params.tenantId &&
                (p.id === mapped.pipelineId || p.name.toLowerCase() === (mapped.pipelineId || '').toLowerCase())
            ) || defaultPipeline;
          const matchedStage =
            matchedPipeline.stages.find(
              (s) => s.id === mapped.stageId || s.name.toLowerCase() === (mapped.stageId || '').toLowerCase()
            ) || matchedPipeline.stages[0];
          const matchedContact = resolveContactByHint(store, params.tenantId, mapped.contactPhone);
          const assignedUserId = resolveUserByHint(store, params.tenantId, mapped.assignedUserId);
          const safeStatus: Opportunity['status'] =
            mapped.status === 'won' || mapped.status === 'lost' ? mapped.status : 'open';

          if (existing && params.duplicateStrategy === 'update') {
            existing.title = mapped.title.trim();
            existing.value = valNum;
            existing.status = safeStatus;
            existing.pipelineId = matchedPipeline.id;
            existing.stageId = matchedStage.id;
            if (matchedContact) existing.contactId = matchedContact.id;
            if (assignedUserId) existing.assignedUserId = assignedUserId;
            if (mapped.expectedCloseDate) existing.expectedCloseDate = mapped.expectedCloseDate;
            existing.updatedAt = new Date().toISOString();
            job.updatedCount += 1;
          } else {
            const fallbackContactId =
              matchedContact?.id || store.contacts.find((c) => c.tenantId === params.tenantId)?.id || '';
            if (!fallbackContactId) {
              job.invalidCount += 1;
              job.errors.push({ rowNumber, reason: 'No matching contact found. Import contacts first.' });
              continue;
            }
            const now = new Date().toISOString();
            store.opportunities.unshift({
              id: `opp_imp_${Date.now()}_${i}`,
              tenantId: params.tenantId,
              title: mapped.title.trim(),
              value: valNum,
              contactId: fallbackContactId,
              pipelineId: matchedPipeline.id,
              stageId: matchedStage.id,
              status: safeStatus,
              assignedUserId,
              expectedCloseDate: mapped.expectedCloseDate || new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
              createdAt: now,
              updatedAt: now,
            });
            job.importedCount += 1;
          }
        } else if (params.entity === 'tasks') {
          if (!mapped.title?.trim()) {
            job.invalidCount += 1;
            job.errors.push({ rowNumber, reason: 'Missing required task title.' });
            continue;
          }
          const existing = mapped.id
            ? store.tasks.find((t) => t.tenantId === params.tenantId && t.id === mapped.id)
            : store.tasks.find(
                (t) => t.tenantId === params.tenantId && t.title.toLowerCase() === mapped.title.trim().toLowerCase()
              );
          if (existing && params.duplicateStrategy === 'skip') {
            job.skippedDuplicatesCount += 1;
            continue;
          }
          const assignedUserId = resolveUserByHint(store, params.tenantId, mapped.assignedUserId);
          const matchedContact = resolveContactByHint(store, params.tenantId, mapped.contactPhone);
          const prioRaw = (mapped.priority || 'medium').toLowerCase();
          const safePriority: TaskPriority =
            prioRaw === 'low' || prioRaw === 'high' || prioRaw === 'urgent' ? prioRaw : 'medium';
          const statusRaw = (mapped.status || 'open').toLowerCase();
          const safeStatus: Task['status'] =
            statusRaw === 'done' || statusRaw === 'in_progress' || statusRaw === 'cancelled' ? statusRaw : 'open';
          const parsedDue = mapped.dueAt && Number.isFinite(Date.parse(mapped.dueAt))
            ? new Date(Date.parse(mapped.dueAt)).toISOString()
            : new Date(Date.now() + 86_400_000).toISOString();

          if (existing && params.duplicateStrategy === 'update') {
            existing.title = mapped.title.trim();
            if (mapped.description) existing.description = mapped.description.trim();
            existing.priority = safePriority;
            existing.status = safeStatus;
            existing.dueAt = parsedDue;
            if (assignedUserId) existing.assignedUserId = assignedUserId;
            if (matchedContact) existing.contactId = matchedContact.id;
            job.updatedCount += 1;
          } else {
            store.tasks.unshift({
              id: `task_imp_${Date.now()}_${i}`,
              tenantId: params.tenantId,
              title: mapped.title.trim(),
              description: mapped.description?.trim() || undefined,
              priority: safePriority,
              status: safeStatus,
              dueAt: parsedDue,
              assignedUserId,
              contactId: matchedContact?.id,
              createdAt: new Date().toISOString(),
            });
            job.importedCount += 1;
          }
        }
      } catch (err) {
        job.failedCount += 1;
        job.errors.push({
          rowNumber,
          reason: err instanceof Error ? err.message : 'Row import failed.',
        });
      }

      if ((i + 1) % BATCH_SIZE === 0) {
        updateImportJob(job);
        params.storeSaver();
        await new Promise((r) => setTimeout(r, 15));
      }
    }

    job.status = 'completed';
    job.completedAt = new Date().toISOString();
    updateImportJob(job);
    params.storeSaver();
    params.auditLogger(
      params.tenantId,
      params.actorName,
      `Completed ${params.entity} import (${job.importedCount} imported, ${job.updatedCount} updated, ${job.skippedDuplicatesCount} skipped, ${job.invalidCount + job.failedCount} errors)`,
      'import_job',
      job.id
    );
  });
}

export function buildImportErrorCsv(job: ImportJobRecord): string {
  const esc = (s: string) => {
    const clean = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${clean.replace(/"/g, '""')}"`;
  };
  const header = 'Row,Error,Record Summary';
  const lines = job.errors.map(
    (e) => `${e.rowNumber},${esc(e.reason)},${esc(e.rawSummary || '')}`
  );
  return `\uFEFF${header}\n${lines.join('\n')}`;
}
