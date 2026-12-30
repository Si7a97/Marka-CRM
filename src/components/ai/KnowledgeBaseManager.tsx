import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Database,
  Eye,
  FileSpreadsheet,
  FileText,
  HardDrive,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ToggleLeft,
  ToggleRight,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AIAgent,
  KnowledgeDocument,
  SpreadsheetPreviewResult,
  StorageFileRecord,
  StructuredColumnSemanticField,
  StructuredKnowledgeRecord,
} from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { fileToDataBase64, knowledgeApi } from '../../lib/storageApi.ts';
import { formatRelativeTime } from '../../lib/format.ts';
import { MarkaFilePickerModal } from '../storage/MarkaFilePickerModal.tsx';

interface KnowledgeBaseManagerProps {
  docs: KnowledgeDocument[];
  agents: AIAgent[];
  lang: Lang;
  onCreateManualDoc: (body: Partial<KnowledgeDocument>) => Promise<void>;
  onDeleteDoc: (id: string) => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onDocsChanged?: () => void;
}

const SEMANTIC_FIELD_OPTIONS: Array<{ value: StructuredColumnSemanticField; en: string; ar: string }> = [
  { value: 'ignore', en: 'Ignore column', ar: 'تجاهل العمود' },
  { value: 'name', en: 'Product / Service Name', ar: 'اسم المنتج / الخدمة' },
  { value: 'sku', en: 'SKU / Code', ar: 'الكود / SKU' },
  { value: 'price', en: 'Price', ar: 'السعر' },
  { value: 'currency', en: 'Currency', ar: 'العملة' },
  { value: 'category', en: 'Category', ar: 'التصنيف' },
  { value: 'stock', en: 'Stock / Quantity', ar: 'المخزون / الكمية' },
  { value: 'availability', en: 'Availability / Status', ar: 'التوفر / الحالة' },
  { value: 'variants', en: 'Variants (Size/Color)', ar: 'المتغيرات (مقاس/لون)' },
  { value: 'description', en: 'Description', ar: 'الوصف' },
  { value: 'attributes', en: 'Extra Attribute', ar: 'سمة إضافية' },
];

export const KnowledgeBaseManager: React.FC<KnowledgeBaseManagerProps> = ({
  docs: initialDocs,
  agents,
  lang,
  onCreateManualDoc,
  onDeleteDoc,
  onToast,
  onDocsChanged,
}) => {
  const isAr = lang === 'ar';
  const [docs, setDocs] = useState<KnowledgeDocument[]>(initialDocs);
  useEffect(() => {
    setDocs(initialDocs);
  }, [initialDocs]);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualContent, setManualContent] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Import Wizard state
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardLoading, setWizardLoading] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);
  const [wizardSource, setWizardSource] = useState<{
    storageFileId?: string;
    fileName: string;
    mimeType: string;
    dataBase64?: string;
  } | null>(null);
  const [preview, setPreview] = useState<SpreadsheetPreviewResult | null>(null);
  const [importName, setImportName] = useState('');
  const [replaceDocId, setReplaceDocId] = useState('');
  const [selectedSheets, setSelectedSheets] = useState<string[]>([]);
  const [columnMapping, setColumnMapping] = useState<Record<string, StructuredColumnSemanticField>>({});
  const [defaultCurrency, setDefaultCurrency] = useState('EGP');
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>([]);
  const [ingesting, setIngesting] = useState(false);

  // Records viewer modal
  const [recordsModal, setRecordsModal] = useState<{
    datasetId: string;
    name: string;
    records: StructuredKnowledgeRecord[];
    total: number;
    page: number;
    search: string;
    loading: boolean;
  } | null>(null);

  // Live query tester
  const [testQuery, setTestQuery] = useState('');
  const [testAgentId, setTestAgentId] = useState('');
  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<{
    matched: boolean;
    totalCatalogCount: number;
    records: Array<{ record: StructuredKnowledgeRecord; datasetName: string; score: number }>;
  } | null>(null);

  const openPreviewForSource = async (source: {
    storageFileId?: string;
    fileName: string;
    mimeType: string;
    dataBase64?: string;
  }) => {
    setWizardSource(source);
    setImportName(source.fileName.replace(/\.[^.]+$/, ''));
    setReplaceDocId('');
    setSelectedAgentIds([]);
    setPreview(null);
    setWizardError(null);
    setWizardOpen(true);
    setWizardLoading(true);
    try {
      const res = await knowledgeApi.previewFile(source);
      setPreview(res.preview);
      if (res.preview.sheets.length > 0) {
        const first = res.preview.sheets[0];
        setSelectedSheets([first.name]);
        setColumnMapping({ ...first.suggestedMapping });
      }
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : 'Unable to preview file.');
    } finally {
      setWizardLoading(false);
    }
  };

  const handleLocalUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataBase64 = await fileToDataBase64(file);
      await openPreviewForSource({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataBase64,
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not read file.', 'err');
    }
  };

  const handlePickedStorageFile = async (files: StorageFileRecord[]) => {
    const f = files[0];
    if (!f) return;
    await openPreviewForSource({
      storageFileId: f.id,
      fileName: f.name,
      mimeType: f.mimeType,
    });
  };

  const handleConfirmImport = async () => {
    if (!wizardSource || !preview) return;
    setIngesting(true);
    setWizardError(null);
    try {
      if (preview.sheets.length > 0) {
        const formattedMapping: Record<string, { field: StructuredColumnSemanticField }> = {};
        for (const [k, v] of Object.entries(columnMapping)) {
          formattedMapping[k] = { field: v };
        }
        const activeSheet = preview.sheets.find((s) => selectedSheets.includes(s.name)) || preview.sheets[0];
        const res = await knowledgeApi.ingestStructured({
          storageFileId: wizardSource.storageFileId,
          fileName: wizardSource.fileName,
          mimeType: wizardSource.mimeType,
          dataBase64: wizardSource.dataBase64,
          saveToStorage: true,
          name: importName.trim() || wizardSource.fileName,
          replaceDocId: replaceDocId || undefined,
          selectedSheetNames: selectedSheets.length ? selectedSheets : [activeSheet.name],
          headerRowIndex: activeSheet.headerRowIndex,
          columnMapping: formattedMapping,
          defaultCurrency: defaultCurrency.trim() || undefined,
          authorizedAgentIds: selectedAgentIds,
          active: true,
        });
        setDocs((prev) => {
          const filtered = prev.filter((d) => d.id !== res.doc.id);
          return [res.doc, ...filtered];
        });
        onToast(
          isAr
            ? `تم استيراد ${res.recordsCount} سجل منتج/خدمة (الإصدار v${res.dataset.version}).`
            : `Imported ${res.recordsCount} structured record(s) (v${res.dataset.version}).`,
          'ok'
        );
      } else {
        const res = await knowledgeApi.ingestDocument({
          storageFileId: wizardSource.storageFileId,
          fileName: wizardSource.fileName,
          mimeType: wizardSource.mimeType,
          dataBase64: wizardSource.dataBase64,
          saveToStorage: true,
          name: importName.trim() || wizardSource.fileName,
          authorizedAgentIds: selectedAgentIds,
          active: true,
        });
        setDocs((prev) => [res.doc, ...prev]);
        onToast(isAr ? 'تم استيراد المستند إلى قاعدة المعرفة.' : 'Document indexed in Knowledge Base.', 'ok');
      }
      setWizardOpen(false);
      onDocsChanged?.();
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setIngesting(false);
    }
  };

  const handleToggleActive = async (doc: KnowledgeDocument) => {
    setBusyId(doc.id);
    try {
      const res = await knowledgeApi.updateDoc(doc.id, { active: doc.active === false });
      setDocs((prev) => prev.map((d) => (d.id === doc.id ? res.doc : d)));
      onDocsChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update source.', 'err');
    } finally {
      setBusyId(null);
    }
  };

  const handleReprocess = async (doc: KnowledgeDocument) => {
    setBusyId(doc.id);
    try {
      const res = await knowledgeApi.reprocessDoc(doc.id);
      setDocs((prev) => prev.map((d) => (d.id === doc.id ? res.doc : d)));
      onToast(isAr ? 'تمت إعادة معالجة المصدر بنجاح.' : 'Knowledge source reprocessed.', 'ok');
      onDocsChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Reprocess failed.', 'err');
    } finally {
      setBusyId(null);
    }
  };

  const openRecordsViewer = async (doc: KnowledgeDocument, search = '', page = 1) => {
    if (!doc.structuredDatasetId) return;
    setRecordsModal({
      datasetId: doc.structuredDatasetId,
      name: doc.name,
      records: [],
      total: 0,
      page,
      search,
      loading: true,
    });
    try {
      const res = await knowledgeApi.getDatasetRecords(doc.structuredDatasetId, { search, page, pageSize: 30 });
      setRecordsModal({
        datasetId: doc.structuredDatasetId,
        name: doc.name,
        records: res.records,
        total: res.total,
        page: res.page,
        search,
        loading: false,
      });
    } catch (err) {
      setRecordsModal(null);
      onToast(err instanceof Error ? err.message : 'Could not load records.', 'err');
    }
  };

  const handleRunTestQuery = async () => {
    if (!testQuery.trim()) return;
    setTestLoading(true);
    try {
      const res = await knowledgeApi.queryTest(testQuery.trim(), testAgentId || undefined);
      setTestResult(res);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Test query failed.', 'err');
    } finally {
      setTestLoading(false);
    }
  };

  const handleManualSubmit = async () => {
    if (!manualTitle.trim() || !manualContent.trim()) return;
    await onCreateManualDoc({ name: manualTitle.trim(), content: manualContent.trim(), sourceType: 'Manual Text' });
    setManualTitle('');
    setManualContent('');
    setManualOpen(false);
  };

  const activeSheetPreview = preview?.sheets.find((s) => selectedSheets.includes(s.name)) || preview?.sheets[0];

  return (
    <div className="space-y-4">
      {/* Header Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'قاعدة المعرفة والكتالوجات الذكية' : 'AI Knowledge Base & Product Catalogs'}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'يدعم ملفات PDF و DOCX و TXT و CSV و Excel (.xlsx) مع قراءة دقيقة للأسعار والأكواد.'
              : 'Supports PDF, DOCX, TXT, CSV, and Excel (.xlsx) price lists with exact SKU/price grounding.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium border inline-flex items-center gap-1.5 cursor-pointer"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)', backgroundColor: 'var(--ar-surface)' }}
          >
            <HardDrive className="w-3.5 h-3.5" />
            {isAr ? 'من مساحة التخزين' : 'From Storage'}
          </button>
          <label
            className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
          >
            <Upload className="w-3.5 h-3.5" />
            {isAr ? 'رفع ملف / Excel' : 'Upload File / Excel'}
            <input
              type="file"
              accept=".xlsx,.xls,.csv,.tsv,.pdf,.docx,.txt,.md"
              onChange={(e) => void handleLocalUpload(e)}
              className="hidden"
            />
          </label>
          <button
            type="button"
            onClick={() => setManualOpen(true)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium border inline-flex items-center gap-1.5 cursor-pointer"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)', backgroundColor: 'var(--ar-surface)' }}
          >
            <Plus className="w-3.5 h-3.5" />
            {isAr ? 'نص يدوي' : 'Manual Text'}
          </button>
        </div>
      </div>

      {/* Live Product / Price Retrieval Tester */}
      <div
        className="rounded-xl border p-3.5 space-y-2.5"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
          <Search className="w-3.5 h-3.5" style={{ color: 'var(--ar-primary)' }} />
          {isAr ? 'اختبار استرجاع المنتجات والأسعار' : 'Test Structured Catalog Retrieval'}
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={testQuery}
            onChange={(e) => setTestQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void handleRunTestQuery()}
            placeholder={isAr ? 'اسأل عن منتج أو سعر أو SKU...' : 'Ask about a product name, SKU, or price...'}
            className="flex-1 min-w-[200px] h-8 px-3 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          />
          {agents.length > 0 && (
            <select
              value={testAgentId}
              onChange={(e) => setTestAgentId(e.target.value)}
              className="h-8 px-2.5 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            >
              <option value="">{isAr ? 'كل الوكلاء' : 'All Agents'}</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            disabled={testLoading}
            onClick={() => void handleRunTestQuery()}
            className="h-8 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
            style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
          >
            {testLoading && <Loader2 className="w-3 h-3 animate-spin" />}
            {isAr ? 'اختبار' : 'Test'}
          </button>
        </div>
        {testResult && (
          <div className="pt-1 text-xs space-y-1.5">
            {testResult.matched ? (
              <div className="space-y-1">
                {testResult.records.slice(0, 5).map((item, idx) => (
                  <div
                    key={idx}
                    className="p-2 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-[11px]"
                    style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
                  >
                    <div>
                      <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>
                        {item.record.name}
                      </span>
                      {item.record.sku && (
                        <span className="mx-1.5 font-mono opacity-75">[{item.record.sku}]</span>
                      )}
                      <span className="opacity-70">· {item.datasetName}</span>
                    </div>
                    <div className="font-semibold tabular-nums" style={{ color: 'var(--ar-primary)' }}>
                      {item.record.price !== null && item.record.price !== undefined
                        ? `${item.record.price} ${item.record.currency || ''}`
                        : item.record.priceRaw || '—'}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? `لم يتم العثور على تطابق من أصل ${testResult.totalCatalogCount} سجل نشط.`
                  : `No matching records found across ${testResult.totalCatalogCount} active catalog items.`}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Knowledge Sources List */}
      {docs.length === 0 ? (
        <div
          className="rounded-xl border p-8 text-center text-xs"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
        >
          <BookOpen className="w-8 h-8 mx-auto opacity-30 mb-2" />
          {isAr ? 'لا توجد مصادر معرفة بعد. ارفع ملف Excel أو PDF أو مستند نصي.' : 'No knowledge sources yet. Upload a price list (Excel/CSV), PDF, or DOCX.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {docs.map((doc) => {
            const isStructured = Boolean(doc.structuredDatasetId);
            const isActive = doc.active !== false;
            return (
              <div
                key={doc.id}
                className="rounded-xl border p-4 space-y-2.5 transition-opacity"
                style={{
                  backgroundColor: 'var(--ar-surface)',
                  borderColor: 'var(--ar-border)',
                  opacity: isActive ? 1 : 0.65,
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                      style={{ backgroundColor: 'var(--ar-surface-muted)' }}
                    >
                      {isStructured ? (
                        <FileSpreadsheet className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                      ) : (
                        <FileText className="w-4 h-4 text-blue-500" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="font-semibold text-xs truncate" style={{ color: 'var(--ar-text)' }}>
                        {doc.name}
                      </div>
                      <div className="text-[10px] font-mono mt-0.5 flex flex-wrap gap-1.5" style={{ color: 'var(--ar-text-muted)' }}>
                        <span>{doc.sourceType}</span>
                        <span>· {isStructured ? `${doc.recordsCount ?? doc.chunksCount} rows` : `${doc.chunksCount} chunks`}</span>
                        {doc.version ? <span>· v{doc.version}</span> : null}
                        <span>· {formatRelativeTime(doc.updatedAt)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={busyId === doc.id}
                      onClick={() => void handleToggleActive(doc)}
                      title={isActive ? (isAr ? 'تعطيل' : 'Disable') : isAr ? 'تفعيل' : 'Enable'}
                      className="p-1.5 rounded-lg border cursor-pointer"
                      style={{ borderColor: 'var(--ar-border)', color: isActive ? 'var(--ar-primary)' : 'var(--ar-text-muted)' }}
                    >
                      {isActive ? <ToggleRight className="w-4 h-4" /> : <ToggleLeft className="w-4 h-4" />}
                    </button>
                    {doc.storageFileId && (
                      <button
                        type="button"
                        disabled={busyId === doc.id}
                        onClick={() => void handleReprocess(doc)}
                        title={isAr ? 'إعادة المعالجة' : 'Reprocess from Storage'}
                        className="p-1.5 rounded-lg border cursor-pointer"
                        style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${busyId === doc.id ? 'animate-spin' : ''}`} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        await onDeleteDoc(doc.id);
                        setDocs((prev) => prev.filter((d) => d.id !== doc.id));
                        onDocsChanged?.();
                      }}
                      className="p-1.5 rounded-lg border cursor-pointer"
                      style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-danger)' }}
                      title={isAr ? 'حذف' : 'Delete'}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <p className="text-[11px] line-clamp-2 whitespace-pre-wrap" dir="auto" style={{ color: 'var(--ar-text-secondary)' }}>
                  {doc.content}
                </p>

                {isStructured && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void openRecordsViewer(doc)}
                      className="h-7 px-2.5 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                      style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    >
                      <Eye className="w-3 h-3" />
                      {isAr ? 'عرض السجلات' : 'View Records'}
                    </button>
                    <span className="text-[10px] inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                      <Database className="w-3 h-3" />
                      {isAr ? 'استرجاع منظم للأسعار' : 'Structured SKU/Price Index'}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Storage Picker */}
      <MarkaFilePickerModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={(files) => void handlePickedStorageFile(files)}
        allowedExtensions={['xlsx', 'xls', 'csv', 'tsv', 'pdf', 'docx', 'txt', 'md']}
        title={isAr ? 'اختر ملفًا لقاعدة المعرفة' : 'Select Knowledge Base Source File'}
        description={isAr ? 'يدعم PDF، DOCX، TXT، CSV، Excel (.xlsx)' : 'Supports PDF, DOCX, TXT, CSV, and Excel (.xlsx)'}
        language={lang}
      />

      {/* Manual Text Modal */}
      {manualOpen && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 p-4">
          <div
            className="w-full max-w-lg rounded-2xl border p-5 space-y-4 shadow-2xl"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{isAr ? 'إضافة نص يدوي لقاعدة المعرفة' : 'Add Manual Knowledge Entry'}</h3>
              <button type="button" onClick={() => setManualOpen(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              value={manualTitle}
              onChange={(e) => setManualTitle(e.target.value)}
              placeholder={isAr ? 'عنوان المصدر...' : 'Document title...'}
              className="w-full h-9 px-3 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
            <textarea
              value={manualContent}
              onChange={(e) => setManualContent(e.target.value)}
              rows={6}
              placeholder={isAr ? 'أدخل السياسات أو الأسعار أو التفاصيل...' : 'Enter policies, FAQs, or business facts...'}
              className="w-full p-3 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setManualOpen(false)} className="h-8 px-3 rounded-lg border text-xs" style={{ borderColor: 'var(--ar-border)' }}>
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => void handleManualSubmit()}
                className="h-8 px-4 rounded-lg text-xs font-medium"
                style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
              >
                {isAr ? 'حفظ' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Excel / CSV / Document Import Wizard */}
      {wizardOpen && (
        <div className="fixed inset-0 z-[92] flex items-center justify-center bg-black/60 p-4" dir={isAr ? 'rtl' : 'ltr'}>
          <div
            className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div
              className="flex items-center justify-between px-5 py-3.5 border-b"
              style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
            >
              <div>
                <h3 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'معالج استيراد قاعدة المعرفة' : 'Knowledge Base Import Wizard'}
                </h3>
                <p className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                  {wizardSource?.fileName}
                </p>
              </div>
              <button type="button" onClick={() => setWizardOpen(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              {wizardLoading ? (
                <div className="flex items-center justify-center py-12 gap-2 text-[var(--ar-text-muted)]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {isAr ? 'جارٍ قراءة وتحليل الملف بأمان...' : 'Safely parsing and previewing file...'}
                </div>
              ) : (
                <>
                  {wizardError && (
                    <div className="p-3 rounded-xl border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400">
                      {wizardError}
                    </div>
                  )}

                  {preview && (
                    <>
                      <div className="grid sm:grid-cols-3 gap-3">
                        <div className="sm:col-span-2">
                          <label className="block font-medium mb-1">{isAr ? 'اسم المصدر' : 'Source Name'}</label>
                          <input
                            type="text"
                            value={importName}
                            onChange={(e) => setImportName(e.target.value)}
                            className="w-full h-9 px-3 rounded-lg border text-xs"
                            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                          />
                        </div>
                        {preview.sheets.length > 0 && (
                          <div>
                            <label className="block font-medium mb-1">{isAr ? 'العملة الافتراضية' : 'Default Currency'}</label>
                            <input
                              type="text"
                              value={defaultCurrency}
                              onChange={(e) => setDefaultCurrency(e.target.value.toUpperCase())}
                              placeholder="EGP / USD / SAR"
                              className="w-full h-9 px-3 rounded-lg border text-xs"
                              style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                            />
                          </div>
                        )}
                      </div>

                      {preview.sheets.length > 0 && docs.some((d) => d.structuredDatasetId) && (
                        <div>
                          <label className="block font-medium mb-1">
                            {isAr ? 'استبدال قائمة أسعار حالية (اختياري — يمنع بقاء الأسعار القديمة)' : 'Replace existing price list (optional — atomically clears stale prices)'}
                          </label>
                          <select
                            value={replaceDocId}
                            onChange={(e) => setReplaceDocId(e.target.value)}
                            className="w-full h-9 px-3 rounded-lg border text-xs"
                            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                          >
                            <option value="">{isAr ? 'إنشاء كتالوج جديد' : 'Create new catalog source'}</option>
                            {docs
                              .filter((d) => d.structuredDatasetId)
                              .map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name} (v{d.version || 1})
                                </option>
                              ))}
                          </select>
                        </div>
                      )}

                      {preview.sheets.length > 1 && (
                        <div>
                          <label className="block font-medium mb-1.5">{isAr ? 'اختر أوراق العمل (Sheets)' : 'Select Worksheets'}</label>
                          <div className="flex flex-wrap gap-2">
                            {preview.sheets.map((s) => {
                              const checked = selectedSheets.includes(s.name);
                              return (
                                <button
                                  key={s.name}
                                  type="button"
                                  onClick={() => {
                                    setSelectedSheets((prev) =>
                                      prev.includes(s.name)
                                        ? prev.length > 1
                                          ? prev.filter((x) => x !== s.name)
                                          : prev
                                        : [...prev, s.name]
                                    );
                                    if (!checked) setColumnMapping({ ...s.suggestedMapping });
                                  }}
                                  className="px-3 py-1.5 rounded-lg border text-xs font-medium"
                                  style={{
                                    borderColor: checked ? 'var(--ar-primary)' : 'var(--ar-border)',
                                    backgroundColor: checked ? 'var(--ar-primary)' : 'var(--ar-surface-muted)',
                                    color: checked ? '#fff' : 'var(--ar-text)',
                                  }}
                                >
                                  {s.name} ({s.rowCount})
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {activeSheetPreview && (
                        <>
                          {activeSheetPreview.warnings.length > 0 && (
                            <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 space-y-1">
                              {activeSheetPreview.warnings.map((w, i) => (
                                <div key={i} className="flex items-center gap-1.5">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  <span>{w}</span>
                                </div>
                              ))}
                            </div>
                          )}

                          <div className="space-y-2">
                            <div className="font-semibold">
                              {isAr ? 'ربط الأعمدة (Column Mapping)' : 'Column Mapping'} ({activeSheetPreview.rowCount} rows)
                            </div>
                            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--ar-border)' }}>
                              <table className="w-full text-[11px]">
                                <thead style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                                  <tr>
                                    {activeSheetPreview.headers.map((h) => (
                                      <th key={h} className="p-2 text-start border-b border-e min-w-[140px]" style={{ borderColor: 'var(--ar-border)' }}>
                                        <div className="font-semibold truncate mb-1" title={h}>{h}</div>
                                        <select
                                          value={columnMapping[h] || 'attributes'}
                                          onChange={(e) =>
                                            setColumnMapping((prev) => ({
                                              ...prev,
                                              [h]: e.target.value as StructuredColumnSemanticField,
                                            }))
                                          }
                                          className="w-full h-7 px-1.5 rounded border text-[10px] font-normal"
                                          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                                        >
                                          {SEMANTIC_FIELD_OPTIONS.map((opt) => (
                                            <option key={opt.value} value={opt.value}>
                                              {isAr ? opt.ar : opt.en}
                                            </option>
                                          ))}
                                        </select>
                                        {(activeSheetPreview.missingValueCounts[h] || 0) > 0 && (
                                          <div className="text-[9px] text-amber-600 dark:text-amber-400 mt-0.5 font-normal">
                                            {activeSheetPreview.missingValueCounts[h]} {isAr ? 'فارغ' : 'missing'}
                                          </div>
                                        )}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody>
                                  {activeSheetPreview.sampleRows.slice(0, 6).map((row, rIdx) => (
                                    <tr key={rIdx} className="border-b" style={{ borderColor: 'var(--ar-border)' }}>
                                      {activeSheetPreview.headers.map((h) => (
                                        <td key={h} className="p-2 border-e truncate max-w-[180px]" style={{ borderColor: 'var(--ar-border)' }}>
                                          {row[h] || '—'}
                                        </td>
                                      ))}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        </>
                      )}

                      {preview.textPreview && preview.sheets.length === 0 && (
                        <div className="space-y-1.5">
                          <div className="font-semibold">{isAr ? 'معاينة النص المستخرج' : 'Extracted Text Preview'}</div>
                          <pre
                            className="max-h-56 overflow-y-auto p-3 rounded-xl border text-[11px] whitespace-pre-wrap"
                            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                          >
                            {preview.textPreview}
                          </pre>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
            </div>

            <div
              className="flex items-center justify-end gap-2 px-5 py-3 border-t"
              style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
            >
              <button type="button" onClick={() => setWizardOpen(false)} className="h-9 px-4 rounded-lg border text-xs" style={{ borderColor: 'var(--ar-border)' }}>
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={ingesting || wizardLoading || !preview}
                onClick={() => void handleConfirmImport()}
                className="h-9 px-4 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
              >
                {ingesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                {isAr ? 'استيراد وتفعيل' : 'Import & Index'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Records Browser Modal */}
      {recordsModal && (
        <div className="fixed inset-0 z-[92] flex items-center justify-center bg-black/60 p-4" dir={isAr ? 'rtl' : 'ltr'}>
          <div
            className="w-full max-w-4xl max-h-[85vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between px-5 py-3 border-b" style={{ borderColor: 'var(--ar-border)' }}>
              <div>
                <h3 className="text-sm font-semibold">{recordsModal.name}</h3>
                <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {recordsModal.total} {isAr ? 'سجل منظم' : 'structured records'}
                </p>
              </div>
              <button type="button" onClick={() => setRecordsModal(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto p-4">
              {recordsModal.loading ? (
                <div className="flex justify-center py-10">
                  <Loader2 className="w-5 h-5 animate-spin" />
                </div>
              ) : (
                <table className="w-full text-xs">
                  <thead style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                    <tr>
                      <th className="p-2 text-start">{isAr ? 'المنتج / الخدمة' : 'Name'}</th>
                      <th className="p-2 text-start">SKU</th>
                      <th className="p-2 text-start">{isAr ? 'السعر' : 'Price'}</th>
                      <th className="p-2 text-start">{isAr ? 'التصنيف' : 'Category'}</th>
                      <th className="p-2 text-start">{isAr ? 'المخزون' : 'Stock'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--ar-border)' }}>
                    {recordsModal.records.map((r) => (
                      <tr key={r.id}>
                        <td className="p-2 font-medium">{r.name}</td>
                        <td className="p-2 font-mono opacity-80">{r.sku || '—'}</td>
                        <td className="p-2 tabular-nums font-medium">
                          {r.price !== null && r.price !== undefined
                            ? `${r.price} ${r.currency || ''}`
                            : r.priceRaw || '—'}
                        </td>
                        <td className="p-2 opacity-80">{r.category || '—'}</td>
                        <td className="p-2 opacity-80">{r.stock ?? r.stockRaw ?? r.availability ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
