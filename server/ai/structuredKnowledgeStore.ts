import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  StructuredColumnSemanticField,
  StructuredKnowledgeDataset,
  StructuredKnowledgeRecord,
} from '../../src/types.ts';
import { getAppMeta, isPostgresConfigured, saveAppMeta } from '../postgresStore.ts';
import { resolvePersistencePaths } from '../persistence.ts';
import { parseNumericPrice, sanitizeCellString } from './documentParser.ts';

const META_STRUCTURED_KB_KEY = 'marka_structured_kb_v1';

interface PersistedStructuredKB {
  version: 1;
  datasets: StructuredKnowledgeDataset[];
  records: StructuredKnowledgeRecord[];
}

let state: PersistedStructuredKB = { version: 1, datasets: [], records: [] };
let hydrated = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let pendingWrite: Promise<void> | null = null;

function getFallbackPath(): string {
  const dir = path.dirname(resolvePersistencePaths().storeFile);
  return path.join(dir, 'structured_kb.json');
}

export async function hydrateStructuredKBStore(): Promise<void> {
  if (hydrated) return;
  try {
    if (isPostgresConfigured()) {
      const saved = await getAppMeta<PersistedStructuredKB>(META_STRUCTURED_KB_KEY);
      if (saved && typeof saved === 'object') {
        state = {
          version: 1,
          datasets: Array.isArray(saved.datasets) ? saved.datasets : [],
          records: Array.isArray(saved.records) ? saved.records : [],
        };
      }
    } else {
      const file = getFallbackPath();
      if (fs.existsSync(file)) {
        const saved = JSON.parse(fs.readFileSync(file, 'utf-8')) as Partial<PersistedStructuredKB>;
        state = {
          version: 1,
          datasets: Array.isArray(saved.datasets) ? saved.datasets : [],
          records: Array.isArray(saved.records) ? saved.records : [],
        };
      }
    }
  } catch (err) {
    console.warn('[StructuredKB] Hydration warning:', err instanceof Error ? err.message : err);
  } finally {
    hydrated = true;
  }
}

async function persistNow(): Promise<void> {
  try {
    const snapshot = structuredClone(state);
    if (isPostgresConfigured()) {
      await saveAppMeta(META_STRUCTURED_KB_KEY, snapshot);
    } else {
      const file = getFallbackPath();
      const dir = path.dirname(file);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot), 'utf-8');
      fs.renameSync(tmp, file);
    }
  } catch (err) {
    console.warn('[StructuredKB] Persist warning:', err instanceof Error ? err.message : err);
  }
}

function schedulePersist(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    pendingWrite = persistNow().finally(() => {
      pendingWrite = null;
    });
  }, 150);
  if (typeof flushTimer.unref === 'function') flushTimer.unref();
}

export async function flushStructuredKBStore(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
    await persistNow();
  }
  if (pendingWrite) await pendingWrite;
}

function normalizeForSearch(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[،,.?!؟:؛"'()[\]{}<>/\\|_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function listStructuredDatasets(tenantId: string): StructuredKnowledgeDataset[] {
  return state.datasets
    .filter((d) => d.tenantId === tenantId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getStructuredDataset(tenantId: string, datasetId: string): StructuredKnowledgeDataset | undefined {
  return state.datasets.find((d) => d.tenantId === tenantId && d.id === datasetId);
}

export function getStructuredDatasetByDocId(tenantId: string, docId: string): StructuredKnowledgeDataset | undefined {
  return state.datasets.find((d) => d.tenantId === tenantId && d.docId === docId);
}

export function listDatasetRecords(
  tenantId: string,
  datasetId: string,
  opts: { search?: string; page?: number; pageSize?: number } = {}
): { records: StructuredKnowledgeRecord[]; total: number } {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, opts.pageSize ?? 50));
  const q = normalizeForSearch(opts.search || '');
  let items = state.records.filter((r) => r.tenantId === tenantId && r.datasetId === datasetId);
  if (q) {
    const terms = q.split(' ').filter(Boolean);
    items = items.filter((r) => {
      const hay = normalizeForSearch(
        `${r.name} ${r.sku || ''} ${r.category || ''} ${r.description || ''} ${r.variants || ''} ${Object.values(r.attributes).join(' ')}`
      );
      return terms.every((t) => hay.includes(t));
    });
  }
  const total = items.length;
  const start = (page - 1) * pageSize;
  return { records: items.slice(start, start + pageSize), total };
}

export function updateStructuredDatasetMeta(
  tenantId: string,
  datasetId: string,
  patch: Partial<Pick<StructuredKnowledgeDataset, 'name' | 'active' | 'authorizedAgentIds' | 'defaultCurrency'>>
): StructuredKnowledgeDataset | null {
  const ds = getStructuredDataset(tenantId, datasetId);
  if (!ds) return null;
  Object.assign(ds, patch, { updatedAt: new Date().toISOString() });
  schedulePersist();
  return ds;
}

export function deleteStructuredDataset(tenantId: string, datasetId: string): boolean {
  const idx = state.datasets.findIndex((d) => d.tenantId === tenantId && d.id === datasetId);
  if (idx === -1) return false;
  state.datasets.splice(idx, 1);
  state.records = state.records.filter((r) => !(r.tenantId === tenantId && r.datasetId === datasetId));
  schedulePersist();
  return true;
}

/**
 * Atomically ingests or replaces a structured dataset from parsed spreadsheet sheets.
 * Outdated records from the previous version are completely removed so stale prices never leak.
 */
export function ingestStructuredDatasetFromSheets(params: {
  tenantId: string;
  docId: string;
  existingDatasetId?: string;
  name: string;
  fileName: string;
  storageFileId?: string;
  sourceType: 'XLSX' | 'CSV' | 'XLS';
  sheets: Array<{ name: string; rows: string[][] }>;
  selectedSheetNames: string[];
  headerRowIndex?: number;
  columnMapping: Record<string, { field: StructuredColumnSemanticField; customLabel?: string }>;
  defaultCurrency?: string;
  authorizedAgentIds?: string[];
  active?: boolean;
}): { dataset: StructuredKnowledgeDataset; recordsCount: number; warnings: string[] } {
  const nowIso = new Date().toISOString();
  const warnings: string[] = [];
  const existing = params.existingDatasetId ? getStructuredDataset(params.tenantId, params.existingDatasetId) : undefined;
  const datasetId = existing?.id || `skb_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const version = (existing?.version || 0) + 1;

  const newRecords: StructuredKnowledgeRecord[] = [];
  const seenKeys = new Set<string>();
  const targetSheets = params.sheets.filter((s) =>
    params.selectedSheetNames.length === 0 ? true : params.selectedSheetNames.includes(s.name)
  );

  for (const sheet of targetSheets) {
    if (sheet.rows.length < 2) continue;
    const hIdx = Math.min(Math.max(0, params.headerRowIndex ?? 0), sheet.rows.length - 1);
    const headers = sheet.rows[hIdx].map((h, i) => sanitizeCellString(h) || `Column ${i + 1}`);

    for (let rIdx = hIdx + 1; rIdx < sheet.rows.length; rIdx += 1) {
      const row = sheet.rows[rIdx];
      const rawFields: Record<string, string> = {};
      const attributes: Record<string, string> = {};
      let name = '';
      let sku = '';
      let description = '';
      let priceRaw = '';
      let price: number | null = null;
      let currency = params.defaultCurrency?.trim().toUpperCase() || '';
      let category = '';
      let stockRaw = '';
      let stock: number | null = null;
      let availability = '';
      let variants = '';
      let hasAny = false;

      headers.forEach((h, cIdx) => {
        const val = sanitizeCellString(row[cIdx] ?? '');
        if (val) hasAny = true;
        rawFields[h] = val;
        const map = params.columnMapping[h];
        const field = map?.field || 'ignore';
        if (field === 'ignore' || !val) return;
        if (field === 'name') name = name ? `${name} ${val}` : val;
        else if (field === 'sku') sku = val;
        else if (field === 'description') description = description ? `${description} | ${val}` : val;
        else if (field === 'price') {
          priceRaw = val;
          const p = parseNumericPrice(val);
          price = p.value;
          if (!currency && p.detectedCurrency) currency = p.detectedCurrency;
        } else if (field === 'currency') currency = val.toUpperCase().slice(0, 12);
        else if (field === 'category') category = val;
        else if (field === 'stock') {
          stockRaw = val;
          const n = Number(val.replace(/[^\d.-]/g, ''));
          stock = Number.isFinite(n) ? n : null;
        } else if (field === 'availability') availability = val;
        else if (field === 'variants') variants = variants ? `${variants}, ${val}` : val;
        else if (field === 'attributes' || field === 'custom') {
          const label = map?.customLabel?.trim() || h;
          attributes[label] = val;
        }
      });

      if (!hasAny) continue;
      if (!name) {
        name = sku || Object.values(rawFields).find(Boolean) || `Row ${rIdx + 1}`;
      }
      const dedupeKey = (sku ? `sku:${sku}` : `name:${name}:${variants}`).toLowerCase().trim();
      if (seenKeys.has(dedupeKey)) {
        warnings.push(`Duplicate row skipped/updated in "${sheet.name}" row ${rIdx + 1}: "${name}"`);
        const dupIdx = newRecords.findIndex((r) => r.recordKey === dedupeKey);
        if (dupIdx >= 0) newRecords.splice(dupIdx, 1);
      }
      seenKeys.add(dedupeKey);

      newRecords.push({
        id: `skbr_${datasetId}_${newRecords.length}_${crypto.randomBytes(2).toString('hex')}`,
        tenantId: params.tenantId,
        datasetId,
        recordKey: dedupeKey,
        sheetName: sheet.name,
        name,
        ...(sku ? { sku } : {}),
        ...(description ? { description } : {}),
        price,
        ...(priceRaw ? { priceRaw } : {}),
        ...(currency ? { currency } : {}),
        ...(category ? { category } : {}),
        stock,
        ...(stockRaw ? { stockRaw } : {}),
        ...(availability ? { availability } : {}),
        ...(variants ? { variants } : {}),
        attributes,
        rawFields,
        updatedAt: nowIso,
      });
    }
  }

  // Atomic replacement: drop previous records for this dataset
  state.records = state.records.filter((r) => !(r.tenantId === params.tenantId && r.datasetId === datasetId));
  state.records.push(...newRecords);

  const dataset: StructuredKnowledgeDataset = {
    id: datasetId,
    tenantId: params.tenantId,
    docId: params.docId,
    name: params.name,
    fileName: params.fileName,
    storageFileId: params.storageFileId,
    sourceType: params.sourceType,
    sheetNames: targetSheets.map((s) => s.name),
    columnMapping: params.columnMapping,
    defaultCurrency: params.defaultCurrency?.trim().toUpperCase() || undefined,
    version,
    recordsCount: newRecords.length,
    active: params.active ?? existing?.active ?? true,
    authorizedAgentIds: params.authorizedAgentIds ?? existing?.authorizedAgentIds ?? [],
    validationWarnings: warnings.slice(0, 30),
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  const dsIdx = state.datasets.findIndex((d) => d.id === datasetId && d.tenantId === params.tenantId);
  if (dsIdx >= 0) state.datasets[dsIdx] = dataset;
  else state.datasets.unshift(dataset);

  schedulePersist();
  return { dataset, recordsCount: newRecords.length, warnings: warnings.slice(0, 30) };
}

const QUERY_STOP_WORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'for', 'to', 'in', 'of', 'with',
  'can', 'you', 'me', 'my', 'your', 'about', 'what', 'how', 'much', 'does', 'cost', 'price',
  'do', 'have', 'are', 'this', 'that', 'it', 'please', 'list', 'offer', 'available', 'show',
  'من', 'في', 'على', 'إلى', 'عن', 'مع', 'هل', 'ما', 'كم', 'سعر', 'بكم', 'هو', 'هي', 'انا',
  'ممكن', 'لو', 'سمحت', 'عايز', 'اريد', 'بخصوص', 'عندي', 'متاح', 'متوفر', 'تفاصيل', 'المنتجات',
]);

export function queryStructuredKnowledge(params: {
  tenantId: string;
  query: string;
  agentId?: string;
  authorizedDocIds?: string[];
  maxResults?: number;
}): {
  matched: boolean;
  records: Array<{ record: StructuredKnowledgeRecord; datasetName: string; score: number }>;
  contextText: string;
  sources: string[];
  totalCatalogCount: number;
} {
  const activeDatasets = state.datasets.filter((d) => {
    if (d.tenantId !== params.tenantId || !d.active) return false;
    if (params.authorizedDocIds && params.authorizedDocIds.length > 0 && !params.authorizedDocIds.includes(d.docId)) {
      return false;
    }
    if (params.agentId && d.authorizedAgentIds.length > 0 && !d.authorizedAgentIds.includes(params.agentId)) {
      return false;
    }
    return true;
  });

  if (activeDatasets.length === 0) {
    return { matched: false, records: [], contextText: '', sources: [], totalCatalogCount: 0 };
  }

  const dsMap = new Map(activeDatasets.map((d) => [d.id, d]));
  const pool = state.records.filter((r) => r.tenantId === params.tenantId && dsMap.has(r.datasetId));
  if (pool.length === 0) {
    return { matched: false, records: [], contextText: '', sources: [], totalCatalogCount: 0 };
  }

  const normQ = normalizeForSearch(params.query);
  const terms = Array.from(new Set(normQ.split(' ').filter((t) => t.length >= 2 && !QUERY_STOP_WORDS.has(t))));
  const isCatalogOverview = /products|catalog|services|menu|price list|all items|what do you|المنتجات|الخدمات|الاسعار|قائمة|عندكم ايه|بتبيعو|بتبيعوا/.test(normQ);

  const scored: Array<{ record: StructuredKnowledgeRecord; datasetName: string; score: number }> = [];

  for (const r of pool) {
    const ds = dsMap.get(r.datasetId)!;
    const normName = normalizeForSearch(r.name);
    const normSku = normalizeForSearch(r.sku || '');
    const normCat = normalizeForSearch(r.category || '');
    const normAll = normalizeForSearch(
      `${r.name} ${r.sku || ''} ${r.category || ''} ${r.description || ''} ${r.variants || ''} ${Object.entries(r.attributes).map(([k, v]) => `${k} ${v}`).join(' ')}`
    );

    let score = 0;
    if (normSku && normQ.includes(normSku)) score += 20;
    if (normName && normName.length >= 3 && normQ.includes(normName)) score += 14;
    for (const term of terms) {
      if (normSku === term) score += 18;
      else if (normSku && normSku.includes(term)) score += 8;
      if (normName.includes(term)) score += 6;
      if (normCat.includes(term)) score += 4;
      if (normAll.includes(term)) score += 2;
    }

    if (score > 0) {
      scored.push({ record: r, datasetName: ds.name, score });
    }
  }

  let selected = scored.sort((a, b) => b.score - a.score).slice(0, params.maxResults ?? 8);

  if (selected.length === 0 && isCatalogOverview) {
    selected = pool.slice(0, params.maxResults ?? 10).map((r) => ({
      record: r,
      datasetName: dsMap.get(r.datasetId)!.name,
      score: 1,
    }));
  }

  if (selected.length === 0) {
    return { matched: false, records: [], contextText: '', sources: [], totalCatalogCount: pool.length };
  }

  const lines = selected.map((s) => {
    const r = s.record;
    const parts: string[] = [`- Name: ${r.name}`];
    if (r.sku) parts.push(`SKU: ${r.sku}`);
    if (r.price !== null && r.price !== undefined) {
      parts.push(`Price: ${r.price}${r.currency ? ` ${r.currency}` : ''}`);
    } else if (r.priceRaw) {
      parts.push(`Price: ${r.priceRaw}${r.currency ? ` ${r.currency}` : ''}`);
    }
    if (r.category) parts.push(`Category: ${r.category}`);
    if (r.stock !== null && r.stock !== undefined) parts.push(`Stock: ${r.stock}`);
    else if (r.stockRaw) parts.push(`Stock: ${r.stockRaw}`);
    if (r.availability) parts.push(`Availability: ${r.availability}`);
    if (r.variants) parts.push(`Variants: ${r.variants}`);
    if (r.description) parts.push(`Description: ${r.description}`);
    const attrEntries = Object.entries(r.attributes || {});
    if (attrEntries.length > 0) {
      parts.push(`Attributes: ${attrEntries.map(([k, v]) => `${k}=${v}`).join('; ')}`);
    }
    parts.push(`[Source: ${s.datasetName}]`);
    return parts.join(' | ');
  });

  const sources = Array.from(new Set(selected.map((s) => s.datasetName)));
  return {
    matched: true,
    records: selected,
    contextText: lines.join('\n'),
    sources,
    totalCatalogCount: pool.length,
  };
}
