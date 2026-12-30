import crypto from 'node:crypto';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import type {
  AppStoreData,
  AuthPermission,
  KnowledgeDocument,
  StructuredColumnSemanticField,
} from '../../src/types.ts';
import { hasPermission, type AuthService } from '../auth.ts';
import { classifyFileCategory, getFile, saveFile } from '../storage/storageStore.ts';
import { persistStorageFileBuffer, readStorageFileBuffer } from '../storage/driveSyncWorker.ts';
import {
  extractPlainTextFromDocument,
  previewFileForKnowledgeBase,
  readWorkbookSheets,
} from './documentParser.ts';
import {
  deleteStructuredDataset,
  getStructuredDataset,
  getStructuredDatasetByDocId,
  ingestStructuredDatasetFromSheets,
  listDatasetRecords,
  listStructuredDatasets,
  queryStructuredKnowledge,
  updateStructuredDatasetMeta,
} from './structuredKnowledgeStore.ts';

export interface KnowledgeRouteDeps {
  authService: AuthService;
  storeGetter: () => AppStoreData;
  storeSaver: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
}

const ALLOWED_KB_EXT = new Set(['pdf', 'docx', 'txt', 'md', 'csv', 'tsv', 'xlsx', 'xls']);

function parseBase64Buffer(raw: string): Buffer {
  const idx = raw.indexOf(',');
  const clean = idx >= 0 && raw.slice(0, idx).includes('base64') ? raw.slice(idx + 1) : raw;
  return Buffer.from(clean, 'base64');
}

function detectSourceType(fileName: string): KnowledgeDocument['sourceType'] {
  const ext = path.extname(fileName).replace(/^\./, '').toLowerCase();
  if (ext === 'pdf') return 'PDF';
  if (ext === 'docx') return 'DOCX';
  if (ext === 'xlsx') return 'XLSX';
  if (ext === 'xls') return 'XLS';
  if (ext === 'csv' || ext === 'tsv') return 'CSV';
  return 'TXT';
}

function getExtLower(fileName: string): string {
  return path.extname(fileName).replace(/^\./, '').toLowerCase();
}

function sanitizeColumnMapping(
  raw: unknown
): Record<string, { field: StructuredColumnSemanticField; customLabel?: string }> {
  const validFields = new Set<StructuredColumnSemanticField>([
    'ignore',
    'name',
    'sku',
    'description',
    'price',
    'currency',
    'category',
    'stock',
    'availability',
    'variants',
    'attributes',
    'custom',
  ]);
  const out: Record<string, { field: StructuredColumnSemanticField; customLabel?: string }> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [col, val] of Object.entries(raw as Record<string, unknown>)) {
    const cleanCol = String(col).trim();
    if (!cleanCol) continue;
    if (typeof val === 'string') {
      const f = validFields.has(val as StructuredColumnSemanticField)
        ? (val as StructuredColumnSemanticField)
        : 'attributes';
      out[cleanCol] = { field: f };
    } else if (val && typeof val === 'object') {
      const obj = val as { field?: string; customLabel?: string };
      const f = validFields.has((obj.field || '') as StructuredColumnSemanticField)
        ? (obj.field as StructuredColumnSemanticField)
        : 'attributes';
      out[cleanCol] = {
        field: f,
        ...(typeof obj.customLabel === 'string' && obj.customLabel.trim()
          ? { customLabel: obj.customLabel.trim().slice(0, 60) }
          : {}),
      };
    }
  }
  return out;
}

export function registerKnowledgeRoutes(app: Express, deps: KnowledgeRouteDeps): void {
  const { authService, storeGetter, storeSaver, auditLogger } = deps;
  const requireAuth = authService.requireAuth;

  const requirePerm = (perm: AuthPermission) => (req: Request, res: Response, next: () => void) => {
    if (!req.auth) return res.status(401).json({ error: 'Authentication required.' });
    if (!hasPermission(req.auth, perm)) {
      return res.status(403).json({ error: 'Insufficient permissions for Knowledge Base actions.' });
    }
    next();
  };

  async function resolveInputFile(
    tenantId: string,
    body: { storageFileId?: string; fileName?: string; mimeType?: string; dataBase64?: string }
  ): Promise<{ buffer: Buffer; fileName: string; mimeType: string; storageFileId?: string }> {
    if (body.storageFileId) {
      const file = getFile(tenantId, body.storageFileId);
      if (!file || file.trashedAt) {
        throw new Error('Selected Storage file was not found or is in Trash.');
      }
      const ext = getExtLower(file.name);
      if (!ALLOWED_KB_EXT.has(ext)) {
        throw new Error(`Unsupported file format (.${ext || 'unknown'}). Supported: PDF, DOCX, TXT, CSV, XLSX.`);
      }
      const buffer = await readStorageFileBuffer(file);
      if (!buffer) {
        throw new Error('File content is unavailable in Storage.');
      }
      return { buffer, fileName: file.name, mimeType: file.mimeType, storageFileId: file.id };
    }

    if (!body.fileName || !body.dataBase64) {
      throw new Error('Provide either a Storage file ID or an uploaded file (fileName + dataBase64).');
    }
    const ext = getExtLower(body.fileName);
    if (!ALLOWED_KB_EXT.has(ext)) {
      throw new Error(`Unsupported file format (.${ext || 'unknown'}). Supported: PDF, DOCX, TXT, CSV, XLSX.`);
    }
    const buffer = parseBase64Buffer(body.dataBase64);
    if (!buffer.length) throw new Error('Uploaded file is empty.');
    if (buffer.length > 25 * 1024 * 1024) {
      throw new Error('File exceeds the 25 MB Knowledge Base limit.');
    }
    return {
      buffer,
      fileName: body.fileName.trim(),
      mimeType: (body.mimeType || 'application/octet-stream').trim(),
    };
  }

  // ---- Preview Spreadsheet or Document before Ingestion ----
  app.post('/api/v1/knowledge/preview-file', requireAuth, requirePerm('ai:manage'), async (req, res) => {
    try {
      const tenantId = req.auth!.tenantId;
      const body = (req.body || {}) as {
        storageFileId?: string;
        fileName?: string;
        mimeType?: string;
        dataBase64?: string;
      };
      const resolved = await resolveInputFile(tenantId, body);
      const preview = await previewFileForKnowledgeBase({
        buffer: resolved.buffer,
        fileName: resolved.fileName,
        mimeType: resolved.mimeType,
        storageFileId: resolved.storageFileId,
      });
      res.json({ preview });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to preview file.' });
    }
  });

  // ---- Ingest Structured Spreadsheet (Excel/CSV) with atomic version replacement ----
  app.post('/api/v1/knowledge/ingest-structured', requireAuth, requirePerm('ai:manage'), async (req, res) => {
    try {
      const auth = req.auth!;
      const tenantId = auth.tenantId;
      const store = storeGetter();
      const body = (req.body || {}) as {
        storageFileId?: string;
        fileName?: string;
        mimeType?: string;
        dataBase64?: string;
        saveToStorage?: boolean;
        name?: string;
        replaceDocId?: string;
        selectedSheetNames?: string[];
        headerRowIndex?: number;
        columnMapping?: Record<string, { field: StructuredColumnSemanticField; customLabel?: string } | string>;
        defaultCurrency?: string;
        authorizedAgentIds?: string[];
        active?: boolean;
      };

      const resolved = await resolveInputFile(tenantId, body);
      const ext = getExtLower(resolved.fileName);
      if (ext !== 'xlsx' && ext !== 'xls' && ext !== 'csv' && ext !== 'tsv') {
        return res.status(400).json({ error: 'Structured ingestion supports .xlsx, .csv, .tsv, and text-based .xls files.' });
      }

      const sheets = await readWorkbookSheets(resolved.buffer, resolved.fileName);
      if (sheets.length === 0) {
        return res.status(400).json({ error: 'No readable worksheets were found in this file.' });
      }

      // Persist uploaded file into central Storage if not already linked
      let storageFileId = resolved.storageFileId;
      if (!storageFileId && body.saveToStorage !== false) {
        const saved = await persistStorageFileBuffer({
          tenantId,
          buffer: resolved.buffer,
          mimeType: resolved.mimeType,
          fileName: resolved.fileName,
          validateStrict: false,
        });
        const record = saveFile({
          id: `file_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`,
          tenantId,
          folderId: null,
          name: saved.safeFileName,
          originalName: saved.safeFileName,
          mimeType: saved.mimeType,
          extension: saved.extension,
          category: classifyFileCategory(saved.mimeType, saved.safeFileName),
          sizeBytes: saved.sizeBytes,
          sha256: saved.sha256,
          provider: 'local',
          storageKey: saved.storageKey,
          visibility: 'shared',
          ownerUserId: auth.id,
          ownerName: auth.name,
          starredByUserIds: [],
          tags: ['knowledge-base', 'price-list'],
          isKnowledgeSource: true,
          version: 1,
          driveSyncStatus: 'none',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        storageFileId = record.id;
      } else if (storageFileId) {
        const existingFile = getFile(tenantId, storageFileId);
        if (existingFile && !existingFile.isKnowledgeSource) {
          existingFile.isKnowledgeSource = true;
          existingFile.updatedAt = new Date().toISOString();
          saveFile(existingFile);
        }
      }

      const columnMapping = sanitizeColumnMapping(body.columnMapping);
      const selectedSheetNames = Array.isArray(body.selectedSheetNames)
        ? body.selectedSheetNames.filter((s) => typeof s === 'string' && s.trim())
        : [sheets[0].name];

      const nowIso = new Date().toISOString();
      const existingDoc = body.replaceDocId
        ? store.knowledgeDocs.find((d) => d.id === body.replaceDocId && d.tenantId === tenantId)
        : undefined;
      const existingDataset = existingDoc
        ? getStructuredDatasetByDocId(tenantId, existingDoc.id)
        : undefined;

      const docId = existingDoc?.id || `kb_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const docName = (body.name || existingDoc?.name || resolved.fileName.replace(/\.[^.]+$/, '')).trim().slice(0, 120);
      const sourceType: 'XLSX' | 'CSV' | 'XLS' = ext === 'csv' || ext === 'tsv' ? 'CSV' : ext === 'xls' ? 'XLS' : 'XLSX';

      const ingested = ingestStructuredDatasetFromSheets({
        tenantId,
        docId,
        existingDatasetId: existingDataset?.id,
        name: docName,
        fileName: resolved.fileName,
        storageFileId,
        sourceType,
        sheets,
        selectedSheetNames,
        headerRowIndex: typeof body.headerRowIndex === 'number' ? Math.max(0, Math.floor(body.headerRowIndex)) : 0,
        columnMapping,
        defaultCurrency: body.defaultCurrency,
        authorizedAgentIds: Array.isArray(body.authorizedAgentIds) ? body.authorizedAgentIds : undefined,
        active: body.active ?? true,
      });

      const summaryText = `Structured ${sourceType} catalog "${docName}" (v${ingested.dataset.version}) containing ${ingested.recordsCount} records across sheet(s): ${selectedSheetNames.join(', ')}.`;

      if (existingDoc) {
        existingDoc.name = docName;
        existingDoc.sourceType = sourceType;
        existingDoc.fileName = resolved.fileName;
        existingDoc.storageFileId = storageFileId;
        existingDoc.content = summaryText;
        existingDoc.chunksCount = ingested.recordsCount;
        existingDoc.recordsCount = ingested.recordsCount;
        existingDoc.version = ingested.dataset.version;
        existingDoc.structuredDatasetId = ingested.dataset.id;
        existingDoc.processingStatus = 'indexed';
        existingDoc.active = ingested.dataset.active;
        existingDoc.authorizedAgentIds = ingested.dataset.authorizedAgentIds;
        existingDoc.lastError = undefined;
        existingDoc.updatedAt = nowIso;
      } else {
        const doc: KnowledgeDocument = {
          id: docId,
          tenantId,
          name: docName,
          sourceType,
          fileName: resolved.fileName,
          storageFileId,
          content: summaryText,
          chunksCount: ingested.recordsCount,
          recordsCount: ingested.recordsCount,
          version: ingested.dataset.version,
          structuredDatasetId: ingested.dataset.id,
          processingStatus: 'indexed',
          active: ingested.dataset.active,
          authorizedAgentIds: ingested.dataset.authorizedAgentIds,
          updatedAt: nowIso,
        };
        store.knowledgeDocs.unshift(doc);
      }

      const finalDoc = store.knowledgeDocs.find((d) => d.id === docId && d.tenantId === tenantId)!;
      auditLogger(
        tenantId,
        auth.name,
        `${existingDoc ? 'Replaced' : 'Imported'} structured KB "${docName}" (${ingested.recordsCount} rows, v${ingested.dataset.version})`,
        'knowledge',
        docId
      );
      storeSaver();
      res.status(existingDoc ? 200 : 201).json({
        doc: finalDoc,
        dataset: ingested.dataset,
        recordsCount: ingested.recordsCount,
        warnings: ingested.warnings,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Structured ingestion failed.' });
    }
  });

  // ---- Ingest Unstructured Document (PDF, DOCX, TXT, CSV text) ----
  app.post('/api/v1/knowledge/ingest-document', requireAuth, requirePerm('ai:manage'), async (req, res) => {
    try {
      const auth = req.auth!;
      const tenantId = auth.tenantId;
      const store = storeGetter();
      const body = (req.body || {}) as {
        storageFileId?: string;
        fileName?: string;
        mimeType?: string;
        dataBase64?: string;
        saveToStorage?: boolean;
        name?: string;
        authorizedAgentIds?: string[];
        active?: boolean;
      };

      const resolved = await resolveInputFile(tenantId, body);
      const extractedText = await extractPlainTextFromDocument(resolved.buffer, resolved.fileName, resolved.mimeType);
      if (!extractedText.trim()) {
        return res.status(400).json({ error: 'No readable text could be extracted from this file.' });
      }

      let storageFileId = resolved.storageFileId;
      if (!storageFileId && body.saveToStorage !== false) {
        const saved = await persistStorageFileBuffer({
          tenantId,
          buffer: resolved.buffer,
          mimeType: resolved.mimeType,
          fileName: resolved.fileName,
          validateStrict: false,
        });
        const record = saveFile({
          id: `file_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`,
          tenantId,
          folderId: null,
          name: saved.safeFileName,
          originalName: saved.safeFileName,
          mimeType: saved.mimeType,
          extension: saved.extension,
          category: classifyFileCategory(saved.mimeType, saved.safeFileName),
          sizeBytes: saved.sizeBytes,
          sha256: saved.sha256,
          provider: 'local',
          storageKey: saved.storageKey,
          visibility: 'shared',
          ownerUserId: auth.id,
          ownerName: auth.name,
          starredByUserIds: [],
          tags: ['knowledge-base'],
          isKnowledgeSource: true,
          version: 1,
          driveSyncStatus: 'none',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        storageFileId = record.id;
      } else if (storageFileId) {
        const existingFile = getFile(tenantId, storageFileId);
        if (existingFile && !existingFile.isKnowledgeSource) {
          existingFile.isKnowledgeSource = true;
          existingFile.updatedAt = new Date().toISOString();
          saveFile(existingFile);
        }
      }

      const safeContent = extractedText.slice(0, 120_000);
      const docName = (body.name || resolved.fileName.replace(/\.[^.]+$/, '')).trim().slice(0, 120);
      const doc: KnowledgeDocument = {
        id: `kb_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        tenantId,
        name: docName,
        sourceType: detectSourceType(resolved.fileName),
        fileName: resolved.fileName,
        storageFileId,
        content: safeContent,
        chunksCount: Math.max(1, Math.ceil(safeContent.length / 650)),
        processingStatus: 'indexed',
        active: body.active ?? true,
        version: 1,
        authorizedAgentIds: Array.isArray(body.authorizedAgentIds) ? body.authorizedAgentIds : [],
        updatedAt: new Date().toISOString(),
      };
      store.knowledgeDocs.unshift(doc);
      auditLogger(tenantId, auth.name, `Ingested KB document "${docName}"`, 'knowledge', doc.id);
      storeSaver();
      res.status(201).json({ doc });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Document ingestion failed.' });
    }
  });

  // ---- Update KB Document (enable/disable, rename, authorized agents) ----
  app.patch('/api/v1/knowledge/:id', requireAuth, requirePerm('ai:manage'), (req, res) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const doc = store.knowledgeDocs.find((d) => d.id === req.params.id && d.tenantId === tenantId);
    if (!doc) return res.status(404).json({ error: 'Knowledge source not found.' });

    const body = (req.body || {}) as {
      name?: string;
      content?: string;
      active?: boolean;
      authorizedAgentIds?: string[];
    };
    if (typeof body.name === 'string' && body.name.trim()) {
      doc.name = body.name.trim().slice(0, 120);
    }
    if (typeof body.content === 'string' && body.content.trim() && !doc.structuredDatasetId) {
      doc.content = body.content.trim();
      doc.chunksCount = Math.max(1, Math.ceil(doc.content.length / 650));
    }
    if (typeof body.active === 'boolean') {
      doc.active = body.active;
    }
    if (Array.isArray(body.authorizedAgentIds)) {
      doc.authorizedAgentIds = body.authorizedAgentIds.filter((x) => typeof x === 'string' && x.trim());
    }
    doc.updatedAt = new Date().toISOString();

    if (doc.structuredDatasetId) {
      updateStructuredDatasetMeta(tenantId, doc.structuredDatasetId, {
        name: doc.name,
        active: doc.active ?? true,
        authorizedAgentIds: doc.authorizedAgentIds,
      });
    }

    auditLogger(tenantId, auth.name, `Updated KB source "${doc.name}"`, 'knowledge', doc.id);
    storeSaver();
    res.json({ doc });
  });

  // ---- Reprocess KB Document from linked Storage file ----
  app.post('/api/v1/knowledge/:id/reprocess', requireAuth, requirePerm('ai:manage'), async (req, res) => {
    try {
      const auth = req.auth!;
      const tenantId = auth.tenantId;
      const store = storeGetter();
      const doc = store.knowledgeDocs.find((d) => d.id === req.params.id && d.tenantId === tenantId);
      if (!doc) return res.status(404).json({ error: 'Knowledge source not found.' });
      if (!doc.storageFileId) {
        return res.status(400).json({ error: 'This knowledge source is not linked to a Storage file.' });
      }
      const file = getFile(tenantId, doc.storageFileId);
      if (!file || file.trashedAt) {
        return res.status(404).json({ error: 'Linked Storage file was not found or is in Trash.' });
      }
      const buffer = await readStorageFileBuffer(file);
      if (!buffer) {
        return res.status(404).json({ error: 'Linked file content is unavailable.' });
      }

      if (doc.structuredDatasetId) {
        const ds = getStructuredDataset(tenantId, doc.structuredDatasetId);
        if (!ds) return res.status(404).json({ error: 'Structured dataset metadata not found.' });
        const sheets = await readWorkbookSheets(buffer, file.name);
        const sourceType: 'XLSX' | 'CSV' | 'XLS' = ds.sourceType;
        const ingested = ingestStructuredDatasetFromSheets({
          tenantId,
          docId: doc.id,
          existingDatasetId: ds.id,
          name: doc.name,
          fileName: file.name,
          storageFileId: file.id,
          sourceType,
          sheets,
          selectedSheetNames: ds.sheetNames,
          columnMapping: ds.columnMapping,
          defaultCurrency: ds.defaultCurrency,
          authorizedAgentIds: doc.authorizedAgentIds,
          active: doc.active ?? true,
        });
        doc.recordsCount = ingested.recordsCount;
        doc.chunksCount = ingested.recordsCount;
        doc.version = ingested.dataset.version;
        doc.processingStatus = 'indexed';
        doc.lastError = undefined;
        doc.updatedAt = new Date().toISOString();
        storeSaver();
        return res.json({ doc, dataset: ingested.dataset, warnings: ingested.warnings });
      }

      const text = await extractPlainTextFromDocument(buffer, file.name, file.mimeType);
      doc.content = text.slice(0, 120_000);
      doc.chunksCount = Math.max(1, Math.ceil(doc.content.length / 650));
      doc.processingStatus = 'indexed';
      doc.version = (doc.version || 1) + 1;
      doc.lastError = undefined;
      doc.updatedAt = new Date().toISOString();
      storeSaver();
      res.json({ doc });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Reprocess failed.' });
    }
  });

  // ---- List Structured Datasets ----
  app.get('/api/v1/knowledge/datasets', requireAuth, requirePerm('ai:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    res.json({ datasets: listStructuredDatasets(tenantId) });
  });

  // ---- View Paginated Records of a Structured Dataset ----
  app.get('/api/v1/knowledge/datasets/:id/records', requireAuth, requirePerm('ai:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const ds = getStructuredDataset(tenantId, req.params.id);
    if (!ds) return res.status(404).json({ error: 'Structured dataset not found.' });
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const page = Number(req.query.page || 1);
    const pageSize = Number(req.query.pageSize || 50);
    const result = listDatasetRecords(tenantId, ds.id, { search, page, pageSize });
    res.json({ dataset: ds, ...result, page, pageSize });
  });

  // ---- Delete Structured Dataset directly (also cleans KB doc if present) ----
  app.delete('/api/v1/knowledge/datasets/:id', requireAuth, requirePerm('ai:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const ds = getStructuredDataset(tenantId, req.params.id);
    if (!ds) return res.status(404).json({ error: 'Structured dataset not found.' });
    deleteStructuredDataset(tenantId, ds.id);
    const store = storeGetter();
    store.knowledgeDocs = store.knowledgeDocs.filter((d) => !(d.tenantId === tenantId && d.structuredDatasetId === ds.id));
    storeSaver();
    res.json({ deleted: true });
  });

  // ---- Test Product / Catalog Retrieval ----
  app.post('/api/v1/knowledge/query-test', requireAuth, requirePerm('ai:manage'), (req, res) => {
    const tenantId = req.auth!.tenantId;
    const { query, agentId } = (req.body || {}) as { query?: string; agentId?: string };
    if (!query?.trim()) {
      return res.status(400).json({ error: 'Query text is required.' });
    }
    const result = queryStructuredKnowledge({
      tenantId,
      query: query.trim(),
      agentId: agentId?.trim() || undefined,
      maxResults: 10,
    });
    res.json(result);
  });
}
