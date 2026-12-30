import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FolderOpen,
  Loader2,
  StopCircle,
  Upload,
  X,
} from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';
import type { StorageFileRecord } from '../../types.ts';
import { fileToDataBase64 } from '../../lib/storageApi.ts';
import { MarkaFilePickerModal } from '../storage/MarkaFilePickerModal.tsx';
import {
  productivityApi,
  type ImportDuplicateStrategy,
  type ImportEntityType,
  type ImportJob,
  type ImportPreviewResponse,
  type ImportValidationResponse,
} from '../../lib/productivityApi.ts';

interface ImportAssistantModalProps {
  open: boolean;
  entity: ImportEntityType;
  lang: Lang;
  onClose: () => void;
  onCompleted?: (job: ImportJob) => void;
}

const STEPS = [
  { id: 1, en: 'Upload', ar: 'الرفع' },
  { id: 2, en: 'Preview', ar: 'المعاينة' },
  { id: 3, en: 'Mapping', ar: 'الربط' },
  { id: 4, en: 'Validate', ar: 'التحقق' },
  { id: 5, en: 'Duplicates', ar: 'التكرارات' },
  { id: 6, en: 'Import', ar: 'الاستيراد' },
  { id: 7, en: 'Report', ar: 'التقرير' },
] as const;

export function ImportAssistantModal({
  open,
  entity,
  lang,
  onClose,
  onCompleted,
}: ImportAssistantModalProps) {
  const isAr = lang === 'ar';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pollRef = useRef<number | null>(null);
  const notifiedJobRef = useRef<string | null>(null);

  const [step, setStep] = useState<number>(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [storagePickerOpen, setStoragePickerOpen] = useState(false);

  const [sourceInfo, setSourceInfo] = useState<{
    fileName: string;
    dataBase64?: string;
    storageFileId?: string;
  } | null>(null);
  const [preview, setPreview] = useState<ImportPreviewResponse | null>(null);
  const [selectedSheet, setSelectedSheet] = useState<string>('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [validation, setValidation] = useState<ImportValidationResponse | null>(null);
  const [duplicateStrategy, setDuplicateStrategy] = useState<ImportDuplicateStrategy>('skip');
  const [excludeInvalidRows, setExcludeInvalidRows] = useState(true);
  const [job, setJob] = useState<ImportJob | null>(null);

  const entityLabel = useMemo(() => {
    if (entity === 'contacts') return isAr ? 'جهات الاتصال' : 'Contacts';
    if (entity === 'opportunities') return isAr ? 'الفرص البيعية' : 'Opportunities';
    return isAr ? 'المهام' : 'Tasks';
  }, [entity, isAr]);

  const stopPolling = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      stopPolling();
      setStep(1);
      setBusy(false);
      setError(null);
      setStoragePickerOpen(false);
      setSourceInfo(null);
      setPreview(null);
      setSelectedSheet('');
      setMapping({});
      setValidation(null);
      setDuplicateStrategy('skip');
      setExcludeInvalidRows(true);
      setJob(null);
      notifiedJobRef.current = null;
    }
    return () => stopPolling();
  }, [open]);

  const loadPreview = async (input: {
    fileName: string;
    dataBase64?: string;
    storageFileId?: string;
    sheetName?: string;
  }) => {
    setBusy(true);
    setError(null);
    try {
      const res = await productivityApi.previewImport({
        entity,
        fileName: input.fileName,
        dataBase64: input.dataBase64,
        storageFileId: input.storageFileId,
        sheetName: input.sheetName,
      });
      setSourceInfo({
        fileName: res.fileName,
        dataBase64: input.dataBase64,
        storageFileId: input.storageFileId,
      });
      setPreview(res);
      setSelectedSheet(res.selectedSheet);
      setMapping(res.suggestedMapping || {});
      setValidation(null);
      setStep(2);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر قراءة الملف. تأكد أنه ملف Excel (.xlsx) أو CSV صالح.'
            : 'Unable to parse file. Please upload a valid .xlsx or .csv file.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (file.size > 10 * 1024 * 1024) {
      setError(isAr ? 'الحد الأقصى لحجم الملف هو 10 ميجابايت.' : 'Maximum file size is 10 MB.');
      return;
    }
    try {
      const dataBase64 = await fileToDataBase64(file);
      await loadPreview({ fileName: file.name, dataBase64 });
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'فشل قراءة الملف.' : 'Failed to read file.');
    }
  };

  const handleStoragePick = async (files: StorageFileRecord[]) => {
    const file = files[0];
    if (!file) return;
    await loadPreview({ fileName: file.name, storageFileId: file.id });
  };

  const handleChangeSheet = async (sheetName: string) => {
    if (!sourceInfo) return;
    await loadPreview({
      fileName: sourceInfo.fileName,
      dataBase64: sourceInfo.dataBase64,
      storageFileId: sourceInfo.storageFileId,
      sheetName,
    });
  };

  const handleValidate = async () => {
    if (!preview) return;
    const mappedValues = Object.values(mapping).filter(Boolean);
    if (mappedValues.length === 0) {
      setError(
        isAr
          ? 'يرجى ربط عمود واحد على الأقل قبل التحقق من البيانات.'
          : 'Please map at least one column before validating.'
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await productivityApi.validateImport({
        fileToken: preview.fileToken,
        entity,
        sheetName: selectedSheet || undefined,
        mapping,
      });
      setValidation(res);
      setStep(4);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'فشل التحقق من صحة البيانات.'
            : 'Validation failed.'
      );
    } finally {
      setBusy(false);
    }
  };

  const startPollingJob = (jobId: string) => {
    stopPolling();
    const tick = async () => {
      try {
        const res = await productivityApi.getImportJob(jobId);
        setJob(res.job);
        if (
          res.job.status === 'completed' ||
          res.job.status === 'cancelled' ||
          res.job.status === 'failed'
        ) {
          stopPolling();
          setStep(7);
          if (notifiedJobRef.current !== res.job.id) {
            notifiedJobRef.current = res.job.id;
            onCompleted?.(res.job);
          }
        }
      } catch {
        // transient polling error, keep trying
      }
    };
    void tick();
    pollRef.current = window.setInterval(() => {
      void tick();
    }, 1000);
  };

  const handleStartImport = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const idempotencyKey = `imp_${entity}_${preview.fileToken}_${selectedSheet}_${duplicateStrategy}`;
      const res = await productivityApi.startImport({
        fileToken: preview.fileToken,
        entity,
        sheetName: selectedSheet || undefined,
        mapping,
        duplicateStrategy,
        excludeInvalidRows,
        idempotencyKey,
      });
      setJob(res.job);
      setStep(6);
      if (
        res.job.status === 'completed' ||
        res.job.status === 'cancelled' ||
        res.job.status === 'failed'
      ) {
        setStep(7);
        if (notifiedJobRef.current !== res.job.id) {
          notifiedJobRef.current = res.job.id;
          onCompleted?.(res.job);
        }
      } else {
        startPollingJob(res.job.id);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر بدء عملية الاستيراد.'
            : 'Unable to start import.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCancelJob = async () => {
    if (!job) return;
    try {
      const res = await productivityApi.cancelImportJob(job.id);
      setJob(res.job);
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'تعذر الإلغاء.' : 'Failed to cancel.');
    }
  };

  const handleDownloadErrors = async () => {
    if (!job) return;
    try {
      await productivityApi.downloadImportErrorsCsv(job.id);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر تحميل تقرير الأخطاء.'
            : 'Failed to download error report.'
      );
    }
  };

  const requiredMissing = useMemo(() => {
    if (!preview) return [];
    const selected = new Set(Object.values(mapping).filter(Boolean));
    return preview.targetFields.filter((f) => f.required && !selected.has(f.key));
  }, [preview, mapping]);

  const progressPct = useMemo(() => {
    if (!job || job.totalRows <= 0) return 0;
    return Math.min(100, Math.round((job.processedRows / job.totalRows) * 100));
  }, [job]);

  if (!open) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/55 backdrop-blur-sm"
        dir={isAr ? 'rtl' : 'ltr'}
        onClick={() => {
          if (step !== 6) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl border-[1.5px] overflow-hidden"
          style={{
            backgroundColor: 'var(--ar-surface)',
            borderColor: 'var(--ar-text)',
            boxShadow: '6px 6px 0 var(--marka-red)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div
            className="flex items-center justify-between px-5 py-3.5 border-b"
            style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
              >
                <FileSpreadsheet className="w-4.5 h-4.5" />
              </div>
              <div className="min-w-0">
                <h2 className="font-display font-bold text-sm truncate" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? `مساعد استيراد ${entityLabel}` : `Import ${entityLabel} Assistant`}
                </h2>
                <p className="text-[11px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'يدعم Excel (.xlsx) و CSV مع ربط الأعمدة والتحقق وإدارة التكرارات'
                    : 'Supports Excel (.xlsx) and CSV with column mapping, validation, and duplicate handling'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={step === 6}
              className="p-1.5 rounded-lg disabled:opacity-40"
              style={{ color: 'var(--ar-text-muted)' }}
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Stepper */}
          <div
            className="px-5 py-2.5 border-b overflow-x-auto"
            style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface)' }}
          >
            <div className="flex items-center gap-2 min-w-max">
              {STEPS.map((s, idx) => {
                const active = s.id === step;
                const done = s.id < step;
                return (
                  <div key={s.id} className="flex items-center gap-2">
                    <div
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border"
                      style={{
                        backgroundColor: active
                          ? 'var(--ar-primary)'
                          : done
                            ? 'var(--ar-primary-soft)'
                            : 'transparent',
                        borderColor: active || done ? 'var(--ar-primary)' : 'var(--ar-border)',
                        color: active
                          ? '#fff'
                          : done
                            ? 'var(--ar-primary-ink)'
                            : 'var(--ar-text-muted)',
                      }}
                    >
                      <span>{s.id}</span>
                      <span>{isAr ? s.ar : s.en}</span>
                    </div>
                    {idx < STEPS.length - 1 && (
                      <span className="w-3 h-px" style={{ backgroundColor: 'var(--ar-border)' }} />
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {error && (
              <div
                className="flex items-start gap-2 px-3.5 py-2.5 rounded-xl border text-xs"
                style={{
                  backgroundColor: 'var(--ar-danger-soft)',
                  borderColor: 'var(--ar-danger)',
                  color: 'var(--ar-danger)',
                }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="flex-1">{error}</span>
                <button type="button" onClick={() => setError(null)} className="opacity-70 hover:opacity-100">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* STEP 1: Upload / Pick from Storage */}
            {step === 1 && (
              <div className="space-y-4">
                <div
                  className="rounded-2xl border-2 border-dashed p-8 text-center space-y-4"
                  style={{
                    borderColor: 'var(--ar-border)',
                    backgroundColor: 'var(--ar-surface-muted)',
                  }}
                >
                  <div
                    className="w-12 h-12 mx-auto rounded-2xl flex items-center justify-center"
                    style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
                  >
                    {busy ? <Loader2 className="w-6 h-6 animate-spin" /> : <Upload className="w-6 h-6" />}
                  </div>
                  <div>
                    <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'اختر ملف Excel أو CSV للاستيراد' : 'Choose an Excel or CSV file to import'}
                    </h3>
                    <p className="text-xs mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr
                        ? 'الحد الأقصى: 10 ميجابايت و 5,000 صف لكل عملية استيراد.'
                        : 'Max size: 10 MB and up to 5,000 rows per import.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => fileInputRef.current?.click()}
                      className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 disabled:opacity-60"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      {isAr ? 'رفع من الجهاز' : 'Upload from device'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setStoragePickerOpen(true)}
                      className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 disabled:opacity-60"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      {isAr ? 'اختيار من مساحة تخزين MARKA' : 'Pick from MARKA Storage'}
                    </button>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.tsv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </div>
              </div>
            )}

            {/* STEP 2: Preview & Sheet Select */}
            {step === 2 && preview && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {preview.fileName}
                    </div>
                    <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr
                        ? `تم اكتشاف ${preview.totalRows} صف · ${preview.headers.length} عمود`
                        : `Detected ${preview.totalRows} rows · ${preview.headers.length} columns`}
                    </div>
                  </div>
                  {preview.worksheets.length > 1 && (
                    <label className="flex items-center gap-2 text-xs" style={{ color: 'var(--ar-text)' }}>
                      <span className="font-medium">{isAr ? 'ورقة العمل:' : 'Worksheet:'}</span>
                      <select
                        value={selectedSheet}
                        onChange={(e) => void handleChangeSheet(e.target.value)}
                        className="ar-input h-8 text-xs"
                        disabled={busy}
                      >
                        {preview.worksheets.map((ws) => (
                          <option key={ws} value={ws}>
                            {ws}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                <div className="rounded-xl border overflow-x-auto" style={{ borderColor: 'var(--ar-border)' }}>
                  <table className="w-full text-xs">
                    <thead>
                      <tr style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                        {preview.headers.map((h) => (
                          <th
                            key={h}
                            className="px-3 py-2 text-start font-semibold whitespace-nowrap border-b"
                            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.previewRows.slice(0, 8).map((row, idx) => (
                        <tr key={idx} className="border-b last:border-b-0" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                          {preview.headers.map((h) => (
                            <td
                              key={h}
                              className="px-3 py-2 whitespace-nowrap max-w-[200px] truncate"
                              style={{ color: 'var(--ar-text-muted)' }}
                              title={row[h] || ''}
                            >
                              {row[h] || '—'}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* STEP 3: Column Mapping */}
            {step === 3 && preview && (
              <div className="space-y-3">
                <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'تم اقتراح الربط تلقائيًا. يمكنك تعديل أي عمود أو تجاهله.'
                    : 'Columns were auto-mapped where possible. Adjust any field or leave unmapped to skip.'}
                </div>
                {requiredMissing.length > 0 && (
                  <div
                    className="px-3 py-2 rounded-lg border text-xs"
                    style={{
                      backgroundColor: 'var(--ar-danger-soft)',
                      borderColor: 'var(--ar-danger)',
                      color: 'var(--ar-danger)',
                    }}
                  >
                    {isAr ? 'حقول مطلوبة غير مربوطة: ' : 'Unmapped required fields: '}
                    {requiredMissing.map((f) => (isAr ? f.labelAr : f.labelEn)).join(', ')}
                  </div>
                )}
                <div className="space-y-2">
                  {preview.headers.map((header) => (
                    <div
                      key={header}
                      className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-2.5 rounded-xl border"
                      style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
                    >
                      <div className="sm:col-span-5 min-w-0">
                        <div className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                          {header}
                        </div>
                        <div className="text-[11px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                          {preview.previewRows[0]?.[header] || (isAr ? 'فارغ في أول صف' : 'Empty in first row')}
                        </div>
                      </div>
                      <div className="sm:col-span-2 flex justify-center text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                        →
                      </div>
                      <div className="sm:col-span-5">
                        <select
                          value={mapping[header] || ''}
                          onChange={(e) =>
                            setMapping((prev) => ({
                              ...prev,
                              [header]: e.target.value,
                            }))
                          }
                          className="ar-input w-full h-8 text-xs"
                        >
                          <option value="">{isAr ? '— تجاهل العمود —' : '— Skip column —'}</option>
                          {preview.targetFields.map((tf) => (
                            <option key={tf.key} value={tf.key}>
                              {(isAr ? tf.labelAr : tf.labelEn)}
                              {tf.required ? ' *' : ''}
                              {tf.isCustom ? (isAr ? ' (حقل مخصص)' : ' (Custom)') : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* STEP 4: Validation */}
            {step === 4 && validation && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { label: isAr ? 'إجمالي الصفوف' : 'Total Rows', val: validation.totalRows, tone: 'var(--ar-text)' },
                    { label: isAr ? 'صالح' : 'Valid', val: validation.validRows, tone: 'var(--ar-success, #16a34a)' },
                    { label: isAr ? 'مكرر' : 'Duplicates', val: validation.duplicateRows, tone: '#d97706' },
                    { label: isAr ? 'غير صالح' : 'Invalid', val: validation.invalidRows, tone: 'var(--ar-danger)' },
                  ].map((card) => (
                    <div
                      key={card.label}
                      className="rounded-xl border p-3"
                      style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
                    >
                      <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                        {card.label}
                      </div>
                      <div className="text-xl font-display font-bold mt-0.5" style={{ color: card.tone }}>
                        {card.val}
                      </div>
                    </div>
                  ))}
                </div>

                {validation.errors.length > 0 && (
                  <div className="rounded-xl border overflow-hidden" style={{ borderColor: 'var(--ar-border)' }}>
                    <div
                      className="px-3 py-2 text-xs font-semibold border-b"
                      style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text)' }}
                    >
                      {isAr ? `أخطاء وملاحظات (${validation.errors.length})` : `Issues found (${validation.errors.length})`}
                    </div>
                    <div className="max-h-48 overflow-y-auto divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                      {validation.errors.slice(0, 50).map((err, i) => (
                        <div key={i} className="px-3 py-2 text-xs flex items-start gap-2">
                          <span className="font-mono font-semibold shrink-0" style={{ color: 'var(--ar-danger)' }}>
                            #{err.rowNumber}
                          </span>
                          <span style={{ color: 'var(--ar-text)' }}>{err.reason}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="rounded-xl border overflow-x-auto" style={{ borderColor: 'var(--ar-border)' }}>
                  <table className="w-full text-xs">
                    <thead>
                      <tr style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                        <th className="px-3 py-2 text-start border-b" style={{ borderColor: 'var(--ar-border)' }}>#</th>
                        <th className="px-3 py-2 text-start border-b" style={{ borderColor: 'var(--ar-border)' }}>
                          {isAr ? 'الحالة' : 'Status'}
                        </th>
                        <th className="px-3 py-2 text-start border-b" style={{ borderColor: 'var(--ar-border)' }}>
                          {isAr ? 'البيانات' : 'Preview'}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {validation.sampleValidated.slice(0, 10).map((r) => (
                        <tr key={r.rowNumber} className="border-b last:border-b-0" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                          <td className="px-3 py-2 font-mono">{r.rowNumber}</td>
                          <td className="px-3 py-2">
                            <span
                              className="px-2 py-0.5 rounded-full text-[10px] font-semibold"
                              style={{
                                backgroundColor:
                                  r.status === 'valid'
                                    ? 'rgba(22,163,74,0.12)'
                                    : r.status === 'duplicate'
                                      ? 'rgba(217,119,6,0.15)'
                                      : 'var(--ar-danger-soft)',
                                color:
                                  r.status === 'valid'
                                    ? '#16a34a'
                                    : r.status === 'duplicate'
                                      ? '#d97706'
                                      : 'var(--ar-danger)',
                              }}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td className="px-3 py-2 truncate max-w-[360px]" style={{ color: 'var(--ar-text-muted)' }}>
                            {Object.entries(r.mapped)
                              .slice(0, 4)
                              .map(([k, v]) => `${k}: ${v}`)
                              .join(' · ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* STEP 5: Duplicate Handling */}
            {step === 5 && (
              <div className="space-y-4">
                <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'اختر كيفية التعامل مع السجلات المكررة أثناء الاستيراد.'
                    : 'Choose how duplicate records should be handled during import.'}
                </div>
                <div className="space-y-2.5">
                  {(
                    [
                      {
                        value: 'skip',
                        titleEn: 'Skip duplicates',
                        titleAr: 'تجاهل المكرر',
                        descEn: 'Keep existing records untouched and only insert brand-new rows.',
                        descAr: 'الاحتفاظ بالسجلات الحالية كما هي واستيراد الصفوف الجديدة فقط.',
                      },
                      {
                        value: 'update',
                        titleEn: 'Update existing records',
                        titleAr: 'تحديث السجلات الحالية',
                        descEn: 'Merge imported values into matching existing records.',
                        descAr: 'دمج القيم المستوردة داخل السجلات المطابقة الموجودة مسبقًا.',
                      },
                      {
                        value: 'create',
                        titleEn: 'Always create new records',
                        titleAr: 'إنشاء سجلات جديدة دائمًا',
                        descEn: 'Insert every valid row even if a similar record already exists.',
                        descAr: 'إدراج كل صف صالح حتى لو كان هناك سجل مشابه.',
                      },
                    ] as const
                  ).map((opt) => {
                    const active = duplicateStrategy === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setDuplicateStrategy(opt.value)}
                        className="w-full text-start p-3.5 rounded-xl border-[1.5px] transition-colors"
                        style={{
                          borderColor: active ? 'var(--ar-primary)' : 'var(--ar-border)',
                          backgroundColor: active ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                        }}
                      >
                        <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                          {isAr ? opt.titleAr : opt.titleEn}
                        </div>
                        <div className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                          {isAr ? opt.descAr : opt.descEn}
                        </div>
                      </button>
                    );
                  })}
                </div>
                <label className="flex items-center gap-2 text-xs pt-2" style={{ color: 'var(--ar-text)' }}>
                  <input
                    type="checkbox"
                    checked={excludeInvalidRows}
                    onChange={(e) => setExcludeInvalidRows(e.target.checked)}
                  />
                  <span>
                    {isAr
                      ? 'استبعاد الصفوف غير الصالحة تلقائيًا وإكمال استيراد الصفوف السليمة'
                      : 'Automatically exclude invalid rows and continue importing valid rows'}
                  </span>
                </label>
              </div>
            )}

            {/* STEP 6: Background Progress */}
            {step === 6 && job && (
              <div className="py-6 text-center space-y-4">
                <Loader2 className="w-10 h-10 mx-auto animate-spin" style={{ color: 'var(--ar-primary)' }} />
                <div>
                  <h3 className="font-display font-bold text-base" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'جارٍ تنفيذ الاستيراد...' : 'Importing records...'}
                  </h3>
                  <p className="text-xs mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                    {job.processedRows} / {job.totalRows} ({progressPct}%)
                  </p>
                </div>
                <div className="max-w-md mx-auto h-2.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                  <div
                    className="h-full transition-all duration-300"
                    style={{ width: `${progressPct}%`, backgroundColor: 'var(--ar-primary)' }}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void handleCancelJob()}
                  className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <StopCircle className="w-3.5 h-3.5" />
                  {isAr ? 'إلغاء الاستيراد' : 'Cancel import'}
                </button>
              </div>
            )}

            {/* STEP 7: Final Report */}
            {step === 7 && job && (
              <div className="space-y-4">
                <div className="flex items-center gap-3 p-4 rounded-xl border" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}>
                  <CheckCircle2
                    className="w-7 h-7 shrink-0"
                    style={{
                      color:
                        job.status === 'completed'
                          ? '#16a34a'
                          : job.status === 'cancelled'
                            ? '#d97706'
                            : 'var(--ar-danger)',
                    }}
                  />
                  <div>
                    <div className="font-display font-bold text-sm" style={{ color: 'var(--ar-text)' }}>
                      {job.status === 'completed'
                        ? isAr
                          ? 'اكتمل الاستيراد بنجاح'
                          : 'Import completed'
                        : job.status === 'cancelled'
                          ? isAr
                            ? 'تم إلغاء الاستيراد'
                            : 'Import cancelled'
                          : isAr
                            ? 'انتهى الاستيراد مع أخطاء'
                            : 'Import failed'}
                    </div>
                    <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                      {job.fileName}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                  {[
                    { label: isAr ? 'تم استيرادها' : 'Imported', val: job.importedCount },
                    { label: isAr ? 'تم تحديثها' : 'Updated', val: job.updatedCount },
                    { label: isAr ? 'مكرر متجاهل' : 'Skipped', val: job.skippedDuplicatesCount },
                    { label: isAr ? 'غير صالح' : 'Invalid', val: job.invalidCount },
                    { label: isAr ? 'فشل' : 'Failed', val: job.failedCount },
                  ].map((m) => (
                    <div
                      key={m.label}
                      className="rounded-xl border p-3 text-center"
                      style={{ borderColor: 'var(--ar-border)' }}
                    >
                      <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                        {m.label}
                      </div>
                      <div className="text-lg font-display font-bold" style={{ color: 'var(--ar-text)' }}>
                        {m.val}
                      </div>
                    </div>
                  ))}
                </div>

                {job.errors.length > 0 && (
                  <div className="flex items-center justify-between gap-3 p-3 rounded-xl border" style={{ borderColor: 'var(--ar-border)' }}>
                    <span className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr
                        ? `تم تسجيل ${job.errors.length} خطأ. يمكنك تحميل التقرير بصيغة CSV.`
                        : `${job.errors.length} issue(s) recorded. Download the CSV error report to review.`}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleDownloadErrors()}
                      className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {isAr ? 'تحميل تقرير الأخطاء' : 'Error Report CSV'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Footer */}
          <div
            className="flex items-center justify-between px-5 py-3 border-t"
            style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
          >
            <div>
              {step >= 2 && step <= 5 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setStep((s) => Math.max(1, s - 1))}
                  className="ar-btn-secondary px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                >
                  {isAr ? <ArrowRight className="w-3.5 h-3.5" /> : <ArrowLeft className="w-3.5 h-3.5" />}
                  {isAr ? 'السابق' : 'Back'}
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              {step !== 6 && (
                <button
                  type="button"
                  onClick={onClose}
                  className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-semibold"
                >
                  {step === 7 ? (isAr ? 'إغلاق' : 'Done') : isAr ? 'إلغاء' : 'Cancel'}
                </button>
              )}
              {step === 2 && (
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                >
                  {isAr ? 'متابعة للربط' : 'Continue to Mapping'}
                  {isAr ? <ArrowLeft className="w-3.5 h-3.5" /> : <ArrowRight className="w-3.5 h-3.5" />}
                </button>
              )}
              {step === 3 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleValidate()}
                  className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {isAr ? 'تحقق من الصفوف' : 'Validate Rows'}
                </button>
              )}
              {step === 4 && (
                <button
                  type="button"
                  onClick={() => setStep(5)}
                  className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5"
                >
                  {isAr ? 'متابعة للتكرارات' : 'Duplicate Options'}
                  {isAr ? <ArrowLeft className="w-3.5 h-3.5" /> : <ArrowRight className="w-3.5 h-3.5" />}
                </button>
              )}
              {step === 5 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleStartImport()}
                  className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {isAr ? 'بدء الاستيراد' : 'Start Import'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <MarkaFilePickerModal
        open={storagePickerOpen}
        onClose={() => setStoragePickerOpen(false)}
        onSelect={(files) => void handleStoragePick(files)}
        multiple={false}
        allowedExtensions={['xlsx', 'csv', 'tsv']}
        language={lang}
        title={isAr ? 'اختر ملف Excel أو CSV' : 'Select Excel or CSV file'}
      />
    </>
  );
}
