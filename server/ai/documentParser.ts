import path from 'node:path';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import { extractText } from 'unpdf';
import type {
  SpreadsheetPreviewResult,
  SpreadsheetSheetPreview,
  StructuredColumnSemanticField,
} from '../../src/types.ts';

/**
 * Safe document & spreadsheet parser.
 * - Never executes macros or spreadsheet formulas (reads cached formula result only).
 * - Neutralizes CSV/formula injection characters (`=`, `+`, `-`, `@`) on display/export.
 * - Strips control characters and treats all extracted content as untrusted data.
 */

const MAX_PREVIEW_ROWS = 12;
const MAX_PARSE_ROWS_PER_SHEET = 5000;

export function sanitizeCellString(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  let str = '';
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if ('result' in obj && obj.result !== undefined) {
      str = String(obj.result ?? '');
    } else if ('richText' in obj && Array.isArray(obj.richText)) {
      str = obj.richText.map((r: { text?: string }) => r?.text || '').join('');
    } else if ('text' in obj && obj.text !== undefined) {
      str = String(obj.text ?? '');
    } else if (raw instanceof Date) {
      str = raw.toISOString().split('T')[0];
    } else {
      str = '';
    }
  } else {
    str = String(raw);
  }
  return str.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

export function neutralizeFormulaInjection(value: string): string {
  const s = String(value || '');
  if (/^[=+\-@\t\r]/.test(s)) return `'${s}`;
  return s;
}

export function suggestSemanticField(header: string): StructuredColumnSemanticField {
  const h = header.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  if (!h) return 'ignore';
  if (/^(sku|code|item code|product code|part number|barcode|كود|رمز|الرمز)$/.test(h) || h.includes('sku') || h.includes('كود الصنف')) {
    return 'sku';
  }
  if (/price|cost|amount|rate|سعر|السعر|تكلفة|ثمن|مبلغ/.test(h)) return 'price';
  if (/currency|curr|عملة|العملة/.test(h)) return 'currency';
  if (/stock|qty|quantity|inventory|count|مخزون|الكمية|كمية|متبقي|العدد/.test(h)) return 'stock';
  if (/availab|status|in stock|متاح|حالة|التوفر|متوفر/.test(h)) return 'availability';
  if (/variant|size|color|option|لون|مقاس|حجم|خيار|متغير/.test(h)) return 'variants';
  if (/category|group|type|department|تصنيف|فئة|القسم|نوع|المجموعة/.test(h)) return 'category';
  if (/desc|detail|spec|note|info|وصف|الوصف|تفاصيل|مواصفات|ملاحظ/.test(h)) return 'description';
  if (/product name|service name|item name|title|name|اسم|الاسم|المنتج|الخدمة|الصنف/.test(h)) return 'name';
  return 'attributes';
}

export function parseNumericPrice(raw: string): { value: number | null; detectedCurrency?: string } {
  const s = String(raw || '').trim();
  if (!s) return { value: null };
  let detectedCurrency: string | undefined;
  const upper = s.toUpperCase();
  if (/\bEGP\b|ج\.?م|جنيه/.test(upper)) detectedCurrency = 'EGP';
  else if (/\bSAR\b|ر\.?س|ريال/.test(upper)) detectedCurrency = 'SAR';
  else if (/\bAED\b|د\.?إ|درهم/.test(upper)) detectedCurrency = 'AED';
  else if (/\bUSD\b|\$/.test(upper)) detectedCurrency = 'USD';
  else if (/\bEUR\b|€/.test(upper)) detectedCurrency = 'EUR';
  else if (/\bGBP\b|£/.test(upper)) detectedCurrency = 'GBP';

  const cleaned = s.replace(/[^\d.,-]/g, '').replace(/,(?=\d{3}\b)/g, '').replace(/,/g, '.');
  const num = Number(cleaned);
  return {
    value: Number.isFinite(num) ? num : null,
    detectedCurrency,
  };
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === '\t' || ch === ';') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
    if (rows.length >= MAX_PARSE_ROWS_PER_SHEET + 5) break;
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

function detectHeaderRowIndex(rows: string[][]): number {
  const scanLimit = Math.min(8, rows.length);
  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < scanLimit; i += 1) {
    const nonEmpty = rows[i].filter((c) => c.trim().length > 0);
    if (nonEmpty.length < 2) continue;
    const textLike = nonEmpty.filter((c) => !/^\d+([.,]\d+)?$/.test(c.trim())).length;
    const score = textLike * 2 + nonEmpty.length;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function buildSheetPreview(name: string, rawRows: string[][]): SpreadsheetSheetPreview {
  const warnings: string[] = [];
  if (rawRows.length === 0) {
    return {
      name,
      rowCount: 0,
      headerRowIndex: 0,
      headers: [],
      sampleRows: [],
      suggestedMapping: {},
      missingValueCounts: {},
      duplicateKeyCount: 0,
      warnings: ['Sheet is empty.'],
    };
  }
  const headerRowIndex = detectHeaderRowIndex(rawRows);
  const rawHeaders = rawRows[headerRowIndex] || [];
  const headers = rawHeaders.map((h, i) => sanitizeCellString(h) || `Column ${i + 1}`);
  const dataRows = rawRows.slice(headerRowIndex + 1).slice(0, MAX_PARSE_ROWS_PER_SHEET);
  if (rawRows.length - headerRowIndex - 1 > MAX_PARSE_ROWS_PER_SHEET) {
    warnings.push(`Sheet exceeds ${MAX_PARSE_ROWS_PER_SHEET} rows; remaining rows were skipped.`);
  }

  const suggestedMapping: Record<string, StructuredColumnSemanticField> = {};
  const missingValueCounts: Record<string, number> = {};
  for (const h of headers) {
    suggestedMapping[h] = suggestSemanticField(h);
    missingValueCounts[h] = 0;
  }

  const skuHeader = headers.find((h) => suggestedMapping[h] === 'sku');
  const nameHeader = headers.find((h) => suggestedMapping[h] === 'name');
  const keyHeader = skuHeader || nameHeader;
  const seenKeys = new Set<string>();
  let duplicateKeyCount = 0;

  const sampleRows: Array<Record<string, string>> = [];
  for (let rIdx = 0; rIdx < dataRows.length; rIdx += 1) {
    const r = dataRows[rIdx];
    const obj: Record<string, string> = {};
    let hasAny = false;
    headers.forEach((h, cIdx) => {
      const val = sanitizeCellString(r[cIdx] ?? '');
      if (val) hasAny = true;
      else missingValueCounts[h] = (missingValueCounts[h] || 0) + 1;
      obj[h] = val;
    });
    if (!hasAny) continue;
    if (keyHeader) {
      const key = (obj[keyHeader] || '').toLowerCase().trim();
      if (key) {
        if (seenKeys.has(key)) duplicateKeyCount += 1;
        seenKeys.add(key);
      }
    }
    if (sampleRows.length < MAX_PREVIEW_ROWS) {
      sampleRows.push(obj);
    }
  }

  if (duplicateKeyCount > 0) {
    warnings.push(`${duplicateKeyCount} duplicate value(s) detected in "${keyHeader}".`);
  }

  return {
    name,
    rowCount: dataRows.length,
    headerRowIndex,
    headers,
    sampleRows,
    suggestedMapping,
    missingValueCounts,
    duplicateKeyCount,
    warnings,
  };
}

export async function readWorkbookSheets(buffer: Buffer, fileName: string): Promise<Array<{ name: string; rows: string[][] }>> {
  const ext = path.extname(fileName).replace(/^\./, '').toLowerCase();
  if (ext === 'csv' || ext === 'tsv') {
    const text = buffer.toString('utf-8');
    return [{ name: 'Sheet1', rows: parseCsvRows(text) }];
  }
  if (ext === 'xls') {
    // Reject OLE binary .xls safely while still supporting tab-delimited text .xls ERP exports
    const isOleBinary = buffer.length >= 4 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0;
    if (isOleBinary) {
      throw new Error('Legacy binary .xls format is not supported directly. Please save the file as .xlsx or .csv and upload again.');
    }
    return [{ name: 'Sheet1', rows: parseCsvRows(buffer.toString('utf-8')) }];
  }

  const workbook = new ExcelJS.Workbook();
  // ExcelJS expects Node Buffer/ArrayBuffer; pass buffer cleanly
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  const sheets: Array<{ name: string; rows: string[][] }> = [];
  workbook.eachSheet((ws) => {
    const rows: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      if (rows.length >= MAX_PARSE_ROWS_PER_SHEET + 10) return;
      const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
      rows.push(vals.map(sanitizeCellString));
    });
    sheets.push({ name: ws.name || `Sheet${sheets.length + 1}`, rows });
  });
  return sheets;
}

export async function extractPlainTextFromDocument(buffer: Buffer, fileName: string, mimeType?: string): Promise<string> {
  const ext = path.extname(fileName).replace(/^\./, '').toLowerCase();
  const mt = (mimeType || '').toLowerCase();

  if (ext === 'txt' || ext === 'md' || ext === 'csv' || mt === 'text/plain' || mt === 'text/csv') {
    return buffer.toString('utf-8').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  }

  if (ext === 'docx' || mt.includes('wordprocessingml')) {
    const res = await mammoth.extractRawText({ buffer });
    return (res.value || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  }

  if (ext === 'pdf' || mt === 'application/pdf') {
    const res = await extractText(new Uint8Array(buffer), { mergePages: true });
    const text = Array.isArray(res.text) ? res.text.join('\n\n') : String(res.text || '');
    return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  }

  if (ext === 'xlsx' || ext === 'xls' || mt.includes('spreadsheet')) {
    const sheets = await readWorkbookSheets(buffer, fileName);
    return sheets
      .map((s) => `## ${s.name}\n` + s.rows.slice(0, 300).map((r) => r.join(' | ')).join('\n'))
      .join('\n\n')
      .trim();
  }

  throw new Error(`Unsupported Knowledge Base file format: .${ext || 'unknown'}. Supported: PDF, DOCX, TXT, CSV, XLSX.`);
}

export async function previewFileForKnowledgeBase(params: {
  buffer: Buffer;
  fileName: string;
  mimeType?: string;
  storageFileId?: string;
}): Promise<SpreadsheetPreviewResult> {
  const ext = path.extname(params.fileName).replace(/^\./, '').toLowerCase();
  if (ext === 'xlsx' || ext === 'csv' || ext === 'xls' || ext === 'tsv') {
    const sheetsRaw = await readWorkbookSheets(params.buffer, params.fileName);
    const sheets = sheetsRaw.map((s) => buildSheetPreview(s.name, s.rows));
    return {
      fileName: params.fileName,
      storageFileId: params.storageFileId,
      fileType: ext === 'csv' || ext === 'tsv' ? 'csv' : ext === 'xls' ? 'xls' : 'xlsx',
      sheets,
    };
  }

  const text = await extractPlainTextFromDocument(params.buffer, params.fileName, params.mimeType);
  return {
    fileName: params.fileName,
    storageFileId: params.storageFileId,
    fileType: ext === 'pdf' ? 'pdf' : ext === 'docx' ? 'docx' : 'txt',
    sheets: [],
    textPreview: text.slice(0, 4000),
  };
}
