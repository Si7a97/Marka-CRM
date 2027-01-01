import { useEffect, useMemo, useState } from 'react';
import { BarChart3, Calendar, FileSpreadsheet, FileText, Kanban, Package, Plus, Receipt, Search, Trash2, X } from 'lucide-react';
import type { Contact, Opportunity, Pipeline, TeamUser } from '../types.ts';
import { formatCurrency } from '../lib/format.ts';
import { t, type Lang } from '../lib/i18n.ts';
import { productivityApi, type SavedViewFilters } from '../lib/productivityApi.ts';
import { SalesCatalogTab } from '../components/sales/SalesCatalogTab.tsx';
import { SalesQuotesInvoicesTab } from '../components/sales/SalesQuotesInvoicesTab.tsx';
import { SalesRevenueTab } from '../components/sales/SalesRevenueTab.tsx';
import { ContextualTipBanner } from '../components/productivity/ContextualHelp.tsx';
import { SavedViewsBar } from '../components/productivity/SavedViewsBar.tsx';
import { BulkActionsBar, type BulkActionControl } from '../components/productivity/BulkActionsBar.tsx';
import { SmartEmptyState } from '../components/productivity/SmartEmptyState.tsx';
import { ImportAssistantModal } from '../components/productivity/ImportAssistantModal.tsx';

type SalesTab = 'pipelines' | 'catalog' | 'quotes' | 'invoices' | 'revenue';

interface OpportunitiesPageProps {
  tenantId?: string;
  pipelines: Pipeline[];
  opportunities: Opportunity[];
  contacts: Contact[];
  users: TeamUser[];
  currency: string;
  lang: Lang;
  onCreateOpportunity: (body: Partial<Opportunity>) => Promise<void>;
  onUpdateOpportunity: (id: string, body: Partial<Opportunity>) => Promise<void>;
  onDeleteOpportunity: (id: string) => Promise<void>;
  onRefresh?: () => void;
  onToast?: (msg: string, tone?: 'ok' | 'err') => void;
}

export function OpportunitiesPage({
  tenantId = '',
  pipelines,
  opportunities,
  contacts,
  users,
  currency,
  lang,
  onCreateOpportunity,
  onUpdateOpportunity,
  onDeleteOpportunity,
  onRefresh,
  onToast,
}: OpportunitiesPageProps) {
  const isAr = lang === 'ar';
  const [salesTab, setSalesTab] = useState<SalesTab>('pipelines');
  const [activePipelineId, setActivePipelineId] = useState(pipelines[0]?.id || '');
  const [search, setSearch] = useState('');
  const [ownerFilter, setOwnerFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkOwner, setBulkOwner] = useState('');
  const [bulkStage, setBulkStage] = useState('');
  const [bulkStatus, setBulkStatus] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverStageId, setDragOverStageId] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [value, setValue] = useState('12000');
  const [contactId, setContactId] = useState(contacts[0]?.id || '');
  const [stageId, setStageId] = useState('');
  const [expectedCloseDate, setExpectedCloseDate] = useState(
    new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10)
  );
  const [saving, setSaving] = useState(false);

  const activePipelines = useMemo(() => {
    const nonArchived = pipelines.filter((p) => p.status !== 'archived');
    return nonArchived.length > 0 ? nonArchived : pipelines;
  }, [pipelines]);
  const pipeline = activePipelines.find((p) => p.id === activePipelineId) || activePipelines[0];
  const scopedOpps = useMemo(() => {
    if (!pipeline) return [];
    const q = search.trim().toLowerCase();
    return opportunities.filter((o) => {
      if (o.pipelineId !== pipeline.id) return false;
      if (ownerFilter !== 'all') {
        if (ownerFilter === 'unassigned' && o.assignedUserId) return false;
        if (ownerFilter !== 'unassigned' && o.assignedUserId !== ownerFilter) return false;
      }
      if (statusFilter !== 'all' && o.status !== statusFilter) return false;
      if (q && !o.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [pipeline, opportunities, search, ownerFilter, statusFilter]);

  const currentFilters: SavedViewFilters = useMemo(
    () => ({
      pipelineId: pipeline?.id || undefined,
      search: search || undefined,
      assignedUserId: ownerFilter !== 'all' ? ownerFilter : undefined,
      status: statusFilter !== 'all' ? statusFilter : undefined,
    }),
    [pipeline?.id, search, ownerFilter, statusFilter]
  );

  const bulkActions: BulkActionControl[] = [
    ...(bulkOwner
      ? [
          {
            id: 'assign',
            labelEn: 'Assign',
            labelAr: 'إسناد',
            onExecute: () =>
              productivityApi.bulkOpportunities(selectedIds, 'assign', {
                assignedUserId: bulkOwner === '__none__' ? null : bulkOwner,
              }),
          },
        ]
      : []),
    ...(bulkStage
      ? [
          {
            id: 'stage',
            labelEn: 'Move Stage',
            labelAr: 'نقل المرحلة',
            onExecute: () =>
              productivityApi.bulkOpportunities(selectedIds, 'stage', { stageId: bulkStage }),
          },
        ]
      : []),
    ...(bulkStatus
      ? [
          {
            id: 'status',
            labelEn: 'Set Status',
            labelAr: 'تغيير الحالة',
            onExecute: () =>
              productivityApi.bulkOpportunities(selectedIds, 'status', { status: bulkStatus }),
          },
        ]
      : []),
    {
      id: 'delete',
      labelEn: 'Delete',
      labelAr: 'حذف',
      destructive: true,
      onExecute: () => productivityApi.bulkOpportunities(selectedIds, 'delete'),
    },
  ];

  useEffect(() => {
    if (!showCreate) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setShowCreate(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showCreate]);

  async function handleMoveStage(opp: Opportunity, nextStageId: string) {
    if (opp.stageId === nextStageId) return;
    const targetStage = pipeline?.stages.find((s) => s.id === nextStageId);
    const isWon = targetStage?.probability === 100 || targetStage?.name.toLowerCase() === 'won';
    try {
      await onUpdateOpportunity(opp.id, {
        stageId: nextStageId,
        status: isWon ? 'won' : 'open',
      });
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to move opportunity stage.', 'err');
    }
  }

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    const fallbackStageId = pipeline?.stages[0]?.id;
    const resolvedStageId = stageId || fallbackStageId;
    if (!pipeline || !resolvedStageId || !title.trim() || !(contactId || contacts[0]?.id)) return;
    setSaving(true);
    try {
      await onCreateOpportunity({
        title: title.trim(),
        value: Number(value) || 0,
        contactId: contactId || contacts[0].id,
        pipelineId: pipeline.id,
        stageId: resolvedStageId,
        expectedCloseDate,
        assignedUserId: users[0]?.id,
      });
      setTitle('');
      setValue('12000');
      setShowCreate(false);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to create opportunity.', 'err');
    } finally {
      setSaving(false);
    }
  }

  if (!pipeline) {
    return (
      <div className="p-8 text-center text-sm" style={{ color: 'var(--ar-text-muted)' }}>
        No pipeline configured for this workspace.
      </div>
    );
  }

  const totalPipelineValue = scopedOpps.reduce((sum, o) => sum + o.value, 0);

  const salesTabs: Array<{ key: SalesTab; labelEn: string; labelAr: string; icon: typeof Kanban }> = [
    { key: 'pipelines', labelEn: 'Pipelines', labelAr: 'مسارات المبيعات', icon: Kanban },
    { key: 'catalog', labelEn: 'Catalog', labelAr: 'الكتالوج', icon: Package },
    { key: 'quotes', labelEn: 'Quotes', labelAr: 'عروض الأسعار', icon: FileText },
    { key: 'invoices', labelEn: 'Invoices', labelAr: 'الفواتير', icon: Receipt },
    { key: 'revenue', labelEn: 'Revenue', labelAr: 'الإيرادات', icon: BarChart3 },
  ];

  return (
    <div className="h-full flex flex-col p-4 sm:p-6 overflow-hidden">
      {/* Unified Sales & Revenue Sub-Navigation */}
      <div className="flex items-center gap-1 p-1 rounded-xl mb-4 shrink-0 overflow-x-auto" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
        {salesTabs.map((item) => {
          const Icon = item.icon;
          const active = salesTab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setSalesTab(item.key)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer"
              style={
                active
                  ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                  : { color: 'var(--ar-text-muted)' }
              }
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{isAr ? item.labelAr : item.labelEn}</span>
            </button>
          );
        })}
      </div>

      {salesTab !== 'pipelines' && (
        <div className="flex-1 overflow-y-auto pb-4">
          {salesTab === 'catalog' && (
            <SalesCatalogTab tenantId={tenantId} currency={currency} lang={lang} onToast={onToast} />
          )}
          {salesTab === 'quotes' && (
            <SalesQuotesInvoicesTab mode="quotes" contacts={contacts} opportunities={opportunities} currency={currency} lang={lang} onToast={onToast} />
          )}
          {salesTab === 'invoices' && (
            <SalesQuotesInvoicesTab mode="invoices" contacts={contacts} opportunities={opportunities} currency={currency} lang={lang} onToast={onToast} />
          )}
          {salesTab === 'revenue' && (
            <SalesRevenueTab currency={currency} lang={lang} onToast={onToast} />
          )}
        </div>
      )}

      {salesTab === 'pipelines' && (
      <>
      <div className="space-y-2.5 mb-3 shrink-0">
        <ContextualTipBanner
          tipId="opps_productivity_tip"
          titleEn="Pipeline shortcut"
          titleAr="اختصار الصفقات"
          bodyEn="Drag deals between stages, select multiple cards for bulk updates, or save filtered views for your sales team."
          bodyAr="اسحب الصفقات بين المراحل، وحدد عدة بطاقات لتعديلها جماعيًا، أو احفظ الفلاتر كعروض لفريق المبيعات."
          lang={lang}
        />
        <SavedViewsBar
          entity="opportunities"
          currentFilters={currentFilters}
          lang={lang}
          onApplyFilters={(filters) => {
            if (filters.pipelineId && pipelines.some((p) => p.id === filters.pipelineId)) {
              setActivePipelineId(filters.pipelineId);
            }
            setSearch(filters.search || '');
            setOwnerFilter(filters.assignedUserId || 'all');
            setStatusFilter(filters.status || 'all');
          }}
          onToast={onToast}
        />
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 rounded-lg" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
            {activePipelines.map((p) => (
              <button
                key={p.id}
                onClick={() => setActivePipelineId(p.id)}
                className="px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer"
                style={
                  p.id === pipeline.id
                    ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                    : { color: 'var(--ar-text-muted)' }
                }
              >
                {p.name}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute start-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--ar-text-muted)' }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isAr ? 'بحث في الصفقات...' : 'Search deals...'}
              className="ar-input h-8 rounded-lg ps-8 pe-2.5 text-xs w-44"
            />
          </div>
          <select
            value={ownerFilter}
            onChange={(e) => setOwnerFilter(e.target.value)}
            className="ar-input h-8 rounded-lg px-2 text-xs"
          >
            <option value="all">{isAr ? 'كل المسؤولين' : 'All owners'}</option>
            <option value="unassigned">{isAr ? 'غير مسند' : 'Unassigned'}</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>{u.name}</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="ar-input h-8 rounded-lg px-2 text-xs"
          >
            <option value="all">{isAr ? 'كل الحالات' : 'All statuses'}</option>
            <option value="open">{isAr ? 'مفتوحة' : 'Open'}</option>
            <option value="won">{isAr ? 'مكسوبة' : 'Won'}</option>
            <option value="lost">{isAr ? 'مفقودة' : 'Lost'}</option>
          </select>
          <span className="text-xs font-mono tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>
            {scopedOpps.length} deals · {formatCurrency(totalPipelineValue, currency)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="ar-btn-secondary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>{isAr ? 'استيراد' : 'Import'}</span>
          </button>
          <button
            onClick={() => {
              setContactId(contacts[0]?.id || '');
              setStageId(pipeline.stages[0]?.id || '');
              setShowCreate(true);
            }}
            className="ar-btn-primary flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('newOpportunity', lang)}</span>
          </button>
        </div>
      </div>

      <div className="mb-3 shrink-0">
        <BulkActionsBar
          selectedCount={selectedIds.length}
          totalMatchingCount={scopedOpps.length}
          onSelectAllMatching={() => setSelectedIds(scopedOpps.map((o) => o.id))}
          onClearSelection={() => setSelectedIds([])}
          actions={bulkActions}
          lang={lang}
          extraControls={
            <>
              <select
                value={bulkOwner}
                onChange={(e) => setBulkOwner(e.target.value)}
                className="ar-input h-7 rounded-md px-2 text-[11px]"
              >
                <option value="">{isAr ? 'المسؤول...' : 'Owner...'}</option>
                <option value="__none__">{isAr ? 'إلغاء الإسناد' : 'Unassign'}</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>{u.name}</option>
                ))}
              </select>
              <select
                value={bulkStage}
                onChange={(e) => setBulkStage(e.target.value)}
                className="ar-input h-7 rounded-md px-2 text-[11px]"
              >
                <option value="">{isAr ? 'المرحلة...' : 'Stage...'}</option>
                {pipeline.stages.map((st) => (
                  <option key={st.id} value={st.id}>{st.name}</option>
                ))}
              </select>
              <select
                value={bulkStatus}
                onChange={(e) => setBulkStatus(e.target.value)}
                className="ar-input h-7 rounded-md px-2 text-[11px]"
              >
                <option value="">{isAr ? 'الحالة...' : 'Status...'}</option>
                <option value="open">{isAr ? 'مفتوحة' : 'Open'}</option>
                <option value="won">{isAr ? 'مكسوبة' : 'Won'}</option>
                <option value="lost">{isAr ? 'مفقودة' : 'Lost'}</option>
              </select>
            </>
          }
          onComplete={(res) => {
            if (res.succeeded > 0) {
              setSelectedIds([]);
              onRefresh?.();
            }
          }}
        />
      </div>

      {/* Kanban Board */}
      {scopedOpps.length === 0 ? (
        <div className="py-8">
          <SmartEmptyState
            compact
            icon={Kanban}
            title={isAr ? 'لا توجد فرص بيعية مطابقة' : 'No opportunities match'}
            description={
              isAr
                ? 'أضف أول صفقة في هذا المسار أو استورد الفرص البيعية من ملف Excel أو CSV.'
                : 'Add your first deal to this pipeline or import opportunities from Excel/CSV.'
            }
            primaryLabel={isAr ? 'صفقة جديدة' : 'New Opportunity'}
            onPrimary={() => {
              setContactId(contacts[0]?.id || '');
              setStageId(pipeline.stages[0]?.id || '');
              setShowCreate(true);
            }}
            secondaryLabel={isAr ? 'استيراد Excel / CSV' : 'Import Excel / CSV'}
            onSecondary={() => setShowImport(true)}
          />
        </div>
      ) : (
      <div className="flex-1 overflow-x-auto pb-2">
        <div className="flex gap-4 h-full min-w-max items-stretch">
          {pipeline.stages.map((stage) => {
            const stageOpps = scopedOpps.filter((o) => o.stageId === stage.id);
            const stageTotal = stageOpps.reduce((sum, o) => sum + o.value, 0);
            const isDragOver = dragOverStageId === stage.id;
            return (
              <div
                key={stage.id}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverStageId(stage.id);
                }}
                onDragLeave={() => setDragOverStageId(null)}
                onDrop={async (e) => {
                  e.preventDefault();
                  setDragOverStageId(null);
                  const id = draggedId || e.dataTransfer.getData('text/plain');
                  const opp = scopedOpps.find((x) => x.id === id);
                  if (opp) await handleMoveStage(opp, stage.id);
                  setDraggedId(null);
                }}
                className="w-[272px] shrink-0 flex flex-col rounded-xl p-3 border transition-colors"
                style={{
                  backgroundColor: isDragOver ? 'var(--ar-primary-soft)' : 'var(--ar-surface-muted)',
                  borderColor: isDragOver ? 'var(--ar-primary)' : 'var(--ar-border-subtle)',
                }}
              >
                <div className="flex items-center justify-between px-1 pb-3 mb-2 border-b" style={{ borderColor: 'var(--ar-border)' }}>
                  <div className="min-w-0">
                    <div className="font-display font-semibold text-xs truncate" style={{ color: 'var(--ar-text)' }}>
                      {stage.name}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                      {stageOpps.length} · {formatCurrency(stageTotal, currency)}
                    </div>
                  </div>
                  <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                    {stage.probability}%
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto space-y-2.5 pr-0.5">
                  {stageOpps.length === 0 ? (
                    <div className="text-[11px] text-center py-8 px-3" style={{ color: 'var(--ar-text-muted)' }}>
                      Drop an opportunity here
                    </div>
                  ) : (
                    stageOpps.map((opp) => {
                      const contact = contacts.find((c) => c.id === opp.contactId);
                      const owner = users.find((u) => u.id === opp.assignedUserId);
                      return (
                        <div
                          key={opp.id}
                          draggable
                          onDragStart={(e) => {
                            setDraggedId(opp.id);
                            e.dataTransfer.setData('text/plain', opp.id);
                          }}
                          onDragEnd={() => {
                            setDraggedId(null);
                            setDragOverStageId(null);
                          }}
                          className="ar-surface rounded-lg p-3.5 space-y-2.5 cursor-grab active:cursor-grabbing"
                          style={{
                            outline: selectedIds.includes(opp.id) ? '2px solid var(--ar-primary)' : undefined,
                          }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <label className="flex items-start gap-2 min-w-0 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={selectedIds.includes(opp.id)}
                                onChange={() =>
                                  setSelectedIds((prev) =>
                                    prev.includes(opp.id) ? prev.filter((x) => x !== opp.id) : [...prev, opp.id]
                                  )
                                }
                                className="mt-0.5 shrink-0"
                                aria-label={`Select ${opp.title}`}
                              />
                              <h4 className="font-medium text-[13px] leading-snug" style={{ color: 'var(--ar-text)' }}>
                                {opp.title}
                              </h4>
                            </label>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await onDeleteOpportunity(opp.id);
                                } catch (err) {
                                  onToast?.(err instanceof Error ? err.message : 'Failed to delete opportunity.', 'err');
                                }
                              }}
                              className="opacity-50 hover:opacity-100 p-0.5 cursor-pointer shrink-0"
                              style={{ color: 'var(--ar-text-muted)' }}
                              aria-label="Delete opportunity"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                            {contact?.name || 'Unknown Contact'}
                            {owner ? ` · ${owner.name.split(' ')[0]}` : ''}
                          </div>

                          <div className="flex items-center justify-between pt-2 border-t text-xs" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                            <span className="font-mono font-semibold tabular-nums" style={{ color: 'var(--ar-text)' }}>
                              {formatCurrency(opp.value, currency)}
                            </span>
                            <span className="flex items-center gap-1 text-[10px] font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                              <Calendar className="w-3 h-3" />
                              {opp.expectedCloseDate}
                            </span>
                          </div>

                          <select
                            aria-label="Move stage"
                            value={opp.stageId}
                            onChange={(e) => handleMoveStage(opp, e.target.value)}
                            className="ar-input w-full rounded-md px-2 py-1 text-[11px] cursor-pointer"
                          >
                            {pipeline.stages.map((st) => (
                              <option key={st.id} value={st.id}>
                                Stage: {st.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      )}

      {/* Create Opportunity Modal */}
      {showCreate && (
        <div
          onClick={() => setShowCreate(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateSubmit}
            className="ar-surface rounded-xl w-full max-w-md p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                {t('newOpportunity', lang)}
              </h3>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                style={{ color: 'var(--ar-text-muted)' }}
                className="cursor-pointer p-1 rounded hover:opacity-80"
                aria-label={t('cancel', lang)}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Opportunity Title *</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                  placeholder="e.g. Vertex Clinics — Growth Plan"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Value ({currency})</label>
                  <input
                    type="number"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    className="ar-input w-full rounded-lg px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Expected Close</label>
                  <input
                    type="date"
                    value={expectedCloseDate}
                    onChange={(e) => setExpectedCloseDate(e.target.value)}
                    className="ar-input w-full rounded-lg px-3 py-2 text-sm font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Contact</label>
                <select value={contactId} onChange={(e) => setContactId(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-sm">
                  {contacts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.phone})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Initial Stage</label>
                <select value={stageId} onChange={(e) => setStageId(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-sm">
                  {pipeline.stages.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCreate(false)} className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer">
                {t('cancel', lang)}
              </button>
              <button type="submit" disabled={saving} className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer">
                {saving ? 'Saving...' : t('save', lang)}
              </button>
            </div>
          </form>
        </div>
      )}
      </>
      )}
      <ImportAssistantModal
        open={showImport}
        entity="opportunities"
        lang={lang}
        onClose={() => setShowImport(false)}
        onCompleted={() => {
          onRefresh?.();
        }}
      />
    </div>
  );
}
