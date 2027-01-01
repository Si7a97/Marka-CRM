import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  Copy,
  Edit3,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Opportunity,
  Pipeline,
  PipelineDependencies,
  PipelineStage,
  StageDependencies,
} from '../../types';
import { api } from '../../lib/api';

const STAGE_COLORS = ['#0F766E', '#2563EB', '#7C3AED', '#D97706', '#DC2626', '#16A34A', '#64748B'];

interface PipelinesManagerProps {
  tenantId: string;
  pipelines: Pipeline[];
  opportunities: Opportunity[];
  isAr: boolean;
  onToast: (msg: string, kind?: 'ok' | 'err') => void;
  onChanged: () => Promise<void>;
}

export function PipelinesManager({
  tenantId,
  pipelines,
  opportunities,
  isAr,
  onToast,
  onChanged,
}: PipelinesManagerProps) {
  const [activePipelineId, setActivePipelineId] = useState(pipelines[0]?.id || '');
  const [showNewPipeline, setShowNewPipeline] = useState(false);
  const [newPipelineName, setNewPipelineName] = useState('');
  const [newPipelineDesc, setNewPipelineDesc] = useState('');

  // Edit/Rename pipeline modal
  const [editingPipeline, setEditingPipeline] = useState<Pipeline | null>(null);
  const [editPipeName, setEditPipeName] = useState('');
  const [editPipeDesc, setEditPipeDesc] = useState('');

  // Delete pipeline modal
  const [deletePipeTarget, setDeletePipeTarget] = useState<Pipeline | null>(null);
  const [deletePipeDeps, setDeletePipeDeps] = useState<PipelineDependencies | null>(null);
  const [migTargetPipeId, setMigTargetPipeId] = useState('');
  const [migTargetStageId, setMigTargetStageId] = useState('');
  const [loadingPipeDeps, setLoadingPipeDeps] = useState(false);

  // Stage create & edit
  const [newStageName, setNewStageName] = useState('');
  const [newStageProb, setNewStageProb] = useState('50');
  const [newStageColor, setNewStageColor] = useState(STAGE_COLORS[0]);
  const [newStageDesc, setNewStageDesc] = useState('');
  const [editingStageId, setEditingStageId] = useState<string | null>(null);
  const [editStageName, setEditStageName] = useState('');
  const [editStageProb, setEditStageProb] = useState('50');
  const [editStageColor, setEditStageColor] = useState(STAGE_COLORS[0]);
  const [editStageDesc, setEditStageDesc] = useState('');

  // Delete stage modal
  const [deleteStageTarget, setDeleteStageTarget] = useState<PipelineStage | null>(null);
  const [deleteStageDeps, setDeleteStageDeps] = useState<StageDependencies | null>(null);
  const [migStageId, setMigStageId] = useState('');
  const [loadingStageDeps, setLoadingStageDeps] = useState(false);

  const sortedPipelines = useMemo(
    () => [...pipelines].sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999)),
    [pipelines]
  );

  const activePipeline = sortedPipelines.find((p) => p.id === activePipelineId) || sortedPipelines[0];
  const otherActivePipelines = useMemo(
    () => sortedPipelines.filter((p) => p.id !== deletePipeTarget?.id && p.status !== 'archived'),
    [sortedPipelines, deletePipeTarget]
  );
  const migTargetPipeline = otherActivePipelines.find((p) => p.id === migTargetPipeId) || otherActivePipelines[0];

  async function openDeletePipeline(p: Pipeline) {
    setDeletePipeTarget(p);
    setDeletePipeDeps(null);
    const others = sortedPipelines.filter((x) => x.id !== p.id && x.status !== 'archived');
    const firstOther = others[0];
    setMigTargetPipeId(firstOther?.id || '');
    setMigTargetStageId(firstOther?.stages.find((s) => s.status !== 'archived')?.id || '');
    setLoadingPipeDeps(true);
    try {
      const res = await api.getPipelineDependencies(tenantId, p.id);
      setDeletePipeDeps(res.dependencies);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load pipeline dependencies.', 'err');
    } finally {
      setLoadingPipeDeps(false);
    }
  }

  async function openDeleteStage(st: PipelineStage) {
    if (!activePipeline) return;
    setDeleteStageTarget(st);
    setDeleteStageDeps(null);
    const candidates = activePipeline.stages.filter((s) => s.id !== st.id && s.status !== 'archived');
    setMigStageId(candidates[0]?.id || '');
    setLoadingStageDeps(true);
    try {
      const res = await api.getPipelineStageDependencies(tenantId, activePipeline.id, st.id);
      setDeleteStageDeps(res.dependencies);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load stage dependencies.', 'err');
    } finally {
      setLoadingStageDeps(false);
    }
  }

  async function handleReorderPipeline(pipelineId: string, dir: 'up' | 'down') {
    const ids = sortedPipelines.map((p) => p.id);
    const idx = ids.indexOf(pipelineId);
    const swap = dir === 'up' ? idx - 1 : idx + 1;
    if (idx === -1 || swap < 0 || swap >= ids.length) return;
    [ids[idx], ids[swap]] = [ids[swap], ids[idx]];
    try {
      await api.reorderPipelines(tenantId, ids);
      await onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Reorder failed.', 'err');
    }
  }

  return (
    <div className="ar-surface rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'البايب لاين ومراحل المبيعات' : 'Pipelines & Stages'}
          </h3>
          <p className="text-[11px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'إدارة كاملة: إنشاء، إعادة تسمية، نسخ، ترتيب، أرشفة، وحذف آمن مع نقل الصفقات دون فقد بيانات.'
              : 'Full lifecycle: create, rename, duplicate, reorder, archive, and delete safely with deal migration.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowNewPipeline((v) => !v)}
          className="ar-btn-secondary flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{isAr ? 'بايب لاين جديد' : 'New Pipeline'}</span>
        </button>
      </div>

      {showNewPipeline && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!newPipelineName.trim()) return;
            try {
              const res = await api.createPipeline(tenantId, {
                name: newPipelineName.trim(),
                description: newPipelineDesc.trim() || undefined,
              });
              setActivePipelineId(res.pipeline.id);
              setNewPipelineName('');
              setNewPipelineDesc('');
              setShowNewPipeline(false);
              onToast(isAr ? 'تم إنشاء البايب لاين.' : 'Pipeline created.');
              await onChanged();
            } catch (err) {
              onToast(err instanceof Error ? err.message : 'Create failed.', 'err');
            }
          }}
          className="flex flex-wrap gap-2 p-3 rounded-lg border"
          style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
        >
          <input
            value={newPipelineName}
            onChange={(e) => setNewPipelineName(e.target.value)}
            placeholder={isAr ? 'اسم البايب لاين' : 'Pipeline name'}
            className="ar-input flex-1 min-w-[180px] rounded-lg px-3 py-1.5 text-xs"
          />
          <input
            value={newPipelineDesc}
            onChange={(e) => setNewPipelineDesc(e.target.value)}
            placeholder={isAr ? 'وصف (اختياري)' : 'Description (optional)'}
            className="ar-input flex-1 min-w-[160px] rounded-lg px-3 py-1.5 text-xs"
          />
          <button type="submit" className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer">
            {isAr ? 'إنشاء' : 'Create'}
          </button>
          <button type="button" onClick={() => setShowNewPipeline(false)} className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer">
            {isAr ? 'إلغاء' : 'Cancel'}
          </button>
        </form>
      )}

      {sortedPipelines.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg w-fit" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
          {sortedPipelines.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setActivePipelineId(p.id)}
              className="px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer flex items-center gap-1.5"
              style={
                p.id === activePipeline?.id
                  ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                  : { color: 'var(--ar-text-muted)' }
              }
            >
              <span>{p.name} ({p.stages.length})</span>
              {p.status === 'archived' && (
                <span className="text-[9px] px-1 rounded border" style={{ borderColor: 'var(--ar-border)' }}>
                  {isAr ? 'مؤرشف' : 'Archived'}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {activePipeline && (
        <>
          {/* Pipeline management toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg border text-xs" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}>
            <div className="min-w-0">
              <div className="font-semibold flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
                <span>{activePipeline.name}</span>
                {activePipeline.status === 'archived' && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'مؤرشف' : 'Archived'}
                  </span>
                )}
              </div>
              <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                {activePipeline.description || (isAr ? 'بدون وصف' : 'No description')} ·{' '}
                {opportunities.filter((o) => o.pipelineId === activePipeline.id).length} {isAr ? 'صفقة' : 'deal(s)'}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => handleReorderPipeline(activePipeline.id, 'up')} className="ar-btn-secondary p-1.5 rounded-md cursor-pointer" title={isAr ? 'تقديم' : 'Move up'}>
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button type="button" onClick={() => handleReorderPipeline(activePipeline.id, 'down')} className="ar-btn-secondary p-1.5 rounded-md cursor-pointer" title={isAr ? 'تأخير' : 'Move down'}>
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingPipeline(activePipeline);
                  setEditPipeName(activePipeline.name);
                  setEditPipeDesc(activePipeline.description || '');
                }}
                className="ar-btn-secondary px-2.5 py-1.5 rounded-md cursor-pointer inline-flex items-center gap-1"
              >
                <Edit3 className="w-3 h-3" /> {isAr ? 'تعديل الاسم' : 'Rename'}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await api.duplicatePipeline(tenantId, activePipeline.id);
                    setActivePipelineId(res.pipeline.id);
                    onToast(isAr ? 'تم نسخ البايب لاين.' : 'Pipeline duplicated.');
                    await onChanged();
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Duplicate failed.', 'err');
                  }
                }}
                className="ar-btn-secondary p-1.5 rounded-md cursor-pointer"
                title={isAr ? 'نسخ' : 'Duplicate'}
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              {activePipeline.status === 'archived' ? (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.restorePipeline(tenantId, activePipeline.id);
                      onToast(isAr ? 'تمت استعادة البايب لاين.' : 'Pipeline restored.');
                      await onChanged();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Restore failed.', 'err');
                    }
                  }}
                  className="ar-btn-secondary px-2.5 py-1.5 rounded-md cursor-pointer inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" /> {isAr ? 'استعادة' : 'Restore'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.archivePipeline(tenantId, activePipeline.id);
                      onToast(isAr ? 'تمت أرشفة البايب لاين.' : 'Pipeline archived.');
                      await onChanged();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Archive failed.', 'err');
                    }
                  }}
                  className="ar-btn-secondary px-2.5 py-1.5 rounded-md cursor-pointer inline-flex items-center gap-1"
                >
                  <Archive className="w-3 h-3" /> {isAr ? 'أرشفة' : 'Archive'}
                </button>
              )}
              <button
                type="button"
                onClick={() => openDeletePipeline(activePipeline)}
                className="px-2.5 py-1.5 rounded-md border cursor-pointer inline-flex items-center gap-1"
                style={{ color: 'var(--ar-danger)', borderColor: 'var(--ar-danger)' }}
              >
                <Trash2 className="w-3 h-3" /> {isAr ? 'حذف' : 'Delete'}
              </button>
            </div>
          </div>

          {/* Add stage form */}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newStageName.trim()) return;
              try {
                await api.addPipelineStage(tenantId, activePipeline.id, {
                  name: newStageName.trim(),
                  probability: Math.max(0, Math.min(100, Number(newStageProb) || 0)),
                  color: newStageColor,
                  description: newStageDesc.trim() || undefined,
                });
                setNewStageName('');
                setNewStageDesc('');
                setNewStageProb('50');
                onToast(isAr ? 'تمت إضافة المرحلة.' : 'Stage added.');
                await onChanged();
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'Add stage failed.', 'err');
              }
            }}
            className="flex flex-wrap gap-2"
          >
            <input
              value={newStageName}
              onChange={(e) => setNewStageName(e.target.value)}
              placeholder={isAr ? 'اسم المرحلة الجديدة' : 'New stage name'}
              className="ar-input flex-1 min-w-[160px] rounded-lg px-3 py-1.5 text-xs"
            />
            <input
              value={newStageDesc}
              onChange={(e) => setNewStageDesc(e.target.value)}
              placeholder={isAr ? 'وصف المرحلة (اختياري)' : 'Description (optional)'}
              className="ar-input flex-1 min-w-[140px] rounded-lg px-3 py-1.5 text-xs"
            />
            <div className="flex items-center gap-1">
              <span className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>%</span>
              <input
                type="number"
                min={0}
                max={100}
                value={newStageProb}
                onChange={(e) => setNewStageProb(e.target.value)}
                className="ar-input w-16 rounded-lg px-2 py-1.5 text-xs font-mono"
              />
            </div>
            <input
              type="color"
              value={newStageColor}
              onChange={(e) => setNewStageColor(e.target.value)}
              className="w-8 h-8 rounded border cursor-pointer"
              style={{ borderColor: 'var(--ar-border)' }}
              aria-label="Stage color"
            />
            <button type="submit" className="ar-btn-primary px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer flex items-center gap-1">
              <Plus className="w-3.5 h-3.5" /> {isAr ? 'إضافة مرحلة' : 'Add Stage'}
            </button>
          </form>

          {/* Stages list */}
          <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            {activePipeline.stages.map((st, idx) => {
              const count = opportunities.filter((o) => o.pipelineId === activePipeline.id && o.stageId === st.id).length;
              const isEditing = editingStageId === st.id;
              const isArchived = st.status === 'archived';
              return (
                <div key={st.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span className="w-5 text-center font-mono text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{idx + 1}.</span>
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: st.color || '#0F766E' }} />
                    {isEditing ? (
                      <div className="flex flex-wrap items-center gap-1.5 flex-1">
                        <input value={editStageName} onChange={(e) => setEditStageName(e.target.value)} className="ar-input rounded-md px-2 py-1 text-xs min-w-[120px] flex-1" />
                        <input value={editStageDesc} onChange={(e) => setEditStageDesc(e.target.value)} placeholder={isAr ? 'الوصف' : 'Description'} className="ar-input rounded-md px-2 py-1 text-xs min-w-[110px]" />
                        <input type="number" min={0} max={100} value={editStageProb} onChange={(e) => setEditStageProb(e.target.value)} className="ar-input rounded-md px-2 py-1 text-xs w-16 font-mono" />
                        <input type="color" value={editStageColor} onChange={(e) => setEditStageColor(e.target.value)} className="w-7 h-7 rounded cursor-pointer" />
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.updatePipelineStage(tenantId, activePipeline.id, st.id, {
                                name: editStageName,
                                probability: Number(editStageProb),
                                color: editStageColor,
                                description: editStageDesc,
                              });
                              setEditingStageId(null);
                              onToast(isAr ? 'تم تحديث المرحلة.' : 'Stage updated.');
                              await onChanged();
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : 'Update failed.', 'err');
                            }
                          }}
                          className="ar-btn-primary px-2.5 py-1 rounded-md text-[11px] cursor-pointer"
                        >
                          {isAr ? 'حفظ' : 'Save'}
                        </button>
                        <button type="button" onClick={() => setEditingStageId(null)} className="ar-btn-secondary px-2 py-1 rounded-md text-[11px] cursor-pointer">
                          {isAr ? 'إلغاء' : 'Cancel'}
                        </button>
                      </div>
                    ) : (
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-medium" style={{ color: 'var(--ar-text)' }}>{st.name}</span>
                          {isArchived && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                              {isAr ? 'مؤرشف' : 'Archived'}
                            </span>
                          )}
                          <span className="font-mono text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                            {st.probability}% · {count} {isAr ? 'صفقة' : 'deals'}
                          </span>
                        </div>
                        {st.description && <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>{st.description}</div>}
                      </div>
                    )}
                  </div>

                  {!isEditing && (
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button type="button" disabled={idx === 0} onClick={async () => { await api.updatePipelineStage(tenantId, activePipeline.id, st.id, { direction: 'up' }); await onChanged(); }} className="p-1 rounded disabled:opacity-30 cursor-pointer" style={{ color: 'var(--ar-text-secondary)' }}>
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button type="button" disabled={idx === activePipeline.stages.length - 1} onClick={async () => { await api.updatePipelineStage(tenantId, activePipeline.id, st.id, { direction: 'down' }); await onChanged(); }} className="p-1 rounded disabled:opacity-30 cursor-pointer" style={{ color: 'var(--ar-text-secondary)' }}>
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingStageId(st.id);
                          setEditStageName(st.name);
                          setEditStageProb(String(st.probability));
                          setEditStageColor(st.color || STAGE_COLORS[0]);
                          setEditStageDesc(st.description || '');
                        }}
                        className="p-1 rounded cursor-pointer"
                        style={{ color: 'var(--ar-text-secondary)' }}
                        title={isAr ? 'تعديل' : 'Edit'}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.updatePipelineStage(tenantId, activePipeline.id, st.id, {
                              status: isArchived ? 'active' : 'archived',
                            });
                            onToast(isArchived ? (isAr ? 'تمت استعادة المرحلة.' : 'Stage restored.') : (isAr ? 'تمت أرشفة المرحلة.' : 'Stage archived.'));
                            await onChanged();
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'Action failed.', 'err');
                          }
                        }}
                        className="p-1 rounded cursor-pointer"
                        style={{ color: 'var(--ar-text-secondary)' }}
                        title={isArchived ? (isAr ? 'استعادة' : 'Restore') : (isAr ? 'أرشفة' : 'Archive')}
                      >
                        {isArchived ? <RotateCcw className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                      </button>
                      <button type="button" onClick={() => openDeleteStage(st)} className="p-1 rounded cursor-pointer" style={{ color: 'var(--ar-danger)' }} title={isAr ? 'حذف' : 'Delete'}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Rename Pipeline Modal */}
      {editingPipeline && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="ar-surface rounded-xl w-full max-w-md p-5 space-y-3 border" style={{ borderColor: 'var(--ar-border)' }}>
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'تعديل / إعادة تسمية البايب لاين' : 'Rename / Edit Pipeline'}
              </h4>
              <button type="button" onClick={() => setEditingPipeline(null)} className="cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs">
              <input value={editPipeName} onChange={(e) => setEditPipeName(e.target.value)} placeholder={isAr ? 'اسم البايب لاين' : 'Pipeline name'} className="ar-input w-full rounded-lg px-3 py-1.5" />
              <input value={editPipeDesc} onChange={(e) => setEditPipeDesc(e.target.value)} placeholder={isAr ? 'وصف البايب لاين' : 'Description'} className="ar-input w-full rounded-lg px-3 py-1.5" />
              <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'سيتم الاحتفاظ بنفس المعرّف (ID) وجميع الصفقات والـ Workflows دون تغيير.'
                  : 'Keeps the same Pipeline ID; all deals and workflow references remain intact.'}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditingPipeline(null)} className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer">{isAr ? 'إلغاء' : 'Cancel'}</button>
              <button
                type="button"
                onClick={async () => {
                  if (!editPipeName.trim()) return;
                  try {
                    await api.updatePipeline(tenantId, editingPipeline.id, { name: editPipeName.trim(), description: editPipeDesc.trim() });
                    onToast(isAr ? 'تم تحديث البايب لاين.' : 'Pipeline updated.');
                    setEditingPipeline(null);
                    await onChanged();
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Update failed.', 'err');
                  }
                }}
                className="ar-btn-primary px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
              >
                {isAr ? 'حفظ' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Pipeline Modal */}
      {deletePipeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="ar-surface rounded-xl w-full max-w-md p-5 space-y-3 border" style={{ borderColor: 'var(--ar-border)' }}>
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-danger)' }} />
              <h4 className="font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                {isAr ? `حذف البايب لاين "${deletePipeTarget.name}"` : `Delete "${deletePipeTarget.name}"`}
              </h4>
            </div>
            {loadingPipeDeps ? (
              <div className="text-xs py-2" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'جاري فحص الصفقات والاعتماديات...' : 'Checking deals and dependencies...'}</div>
            ) : deletePipeDeps ? (
              <div className="space-y-2.5 text-xs">
                <div className="p-2.5 rounded-lg border space-y-1" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}>
                  <div>{isAr ? `الصفقات المرتبطة: ${deletePipeDeps.dealsCount}` : `Linked deals: ${deletePipeDeps.dealsCount}`}</div>
                  <div>{isAr ? `عدد المراحل: ${deletePipeDeps.stageCount}` : `Stages: ${deletePipeDeps.stageCount}`}</div>
                  <div>{isAr ? `Workflows نشطة مرتبطة: ${deletePipeDeps.activeWorkflowRefs.length}` : `Active workflow refs: ${deletePipeDeps.activeWorkflowRefs.length}`}</div>
                </div>
                {deletePipeDeps.activeWorkflowRefs.length > 0 && (
                  <div className="p-2.5 rounded-lg border text-[11px]" style={{ borderColor: 'var(--ar-danger)', color: 'var(--ar-danger)' }}>
                    {isAr
                      ? 'لا يمكن الحذف النهائي لأن هناك Workflows نشطة تشير لهذا البايب لاين. يمكنك أرشفته كبديل آمن.'
                      : 'Blocked by active workflows. Archive safely or update those workflows first.'}
                  </div>
                )}
                {deletePipeDeps.dealsCount > 0 && deletePipeDeps.activeWorkflowRefs.length === 0 && (
                  <div className="space-y-1.5">
                    <div className="font-medium" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'انقل الصفقات إلى بايب لاين ومرحلة أخرى قبل الحذف:' : 'Migrate deals to another pipeline & stage first:'}
                    </div>
                    {otherActivePipelines.length > 0 ? (
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={migTargetPipeId}
                          onChange={(e) => {
                            const nextPipe = otherActivePipelines.find((x) => x.id === e.target.value);
                            setMigTargetPipeId(e.target.value);
                            setMigTargetStageId(nextPipe?.stages.find((s) => s.status !== 'archived')?.id || '');
                          }}
                          className="ar-input rounded-lg px-2 py-1.5 text-xs"
                        >
                          {otherActivePipelines.map((op) => <option key={op.id} value={op.id}>{op.name}</option>)}
                        </select>
                        <select value={migTargetStageId} onChange={(e) => setMigTargetStageId(e.target.value)} className="ar-input rounded-lg px-2 py-1.5 text-xs">
                          {(migTargetPipeline?.stages || []).filter((s) => s.status !== 'archived').map((os) => (
                            <option key={os.id} value={os.id}>{os.name}</option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div className="text-[11px]" style={{ color: 'var(--ar-danger)' }}>
                        {isAr ? 'لا يوجد بايب لاين نشط آخر لنقل الصفقات إليه. أنشئ واحدًا أو اختر الأرشفة.' : 'No other active pipeline available. Create one or archive instead.'}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button type="button" onClick={() => setDeletePipeTarget(null)} className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer">{isAr ? 'إلغاء' : 'Cancel'}</button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await api.archivePipeline(tenantId, deletePipeTarget.id);
                    onToast(isAr ? 'تمت أرشفة البايب لاين بأمان.' : 'Pipeline archived safely.');
                    setDeletePipeTarget(null);
                    await onChanged();
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Archive failed.', 'err');
                  }
                }}
                className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
              >
                {isAr ? 'أرشفة بدلاً من الحذف' : 'Archive Instead'}
              </button>
              <button
                type="button"
                disabled={
                  !deletePipeDeps ||
                  deletePipeDeps.activeWorkflowRefs.length > 0 ||
                  (deletePipeDeps.dealsCount > 0 && (!migTargetPipeId || !migTargetStageId))
                }
                onClick={async () => {
                  try {
                    await api.deletePipeline(
                      tenantId,
                      deletePipeTarget.id,
                      deletePipeDeps && deletePipeDeps.dealsCount > 0
                        ? { migrateToPipelineId: migTargetPipeId, migrateToStageId: migTargetStageId }
                        : undefined
                    );
                    onToast(isAr ? 'تم حذف البايب لاين.' : 'Pipeline deleted.');
                    setDeletePipeTarget(null);
                    await onChanged();
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
                  }
                }}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white cursor-pointer disabled:opacity-40"
                style={{ backgroundColor: 'var(--ar-danger)' }}
              >
                {isAr ? 'حذف نهائي' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Stage Modal */}
      {deleteStageTarget && activePipeline && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="ar-surface rounded-xl w-full max-w-md p-5 space-y-3 border" style={{ borderColor: 'var(--ar-border)' }}>
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-danger)' }} />
              <h4 className="font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                {isAr ? `حذف المرحلة "${deleteStageTarget.name}"` : `Delete Stage "${deleteStageTarget.name}"`}
              </h4>
            </div>
            {loadingStageDeps ? (
              <div className="text-xs py-2" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'جاري فحص المرحلة...' : 'Checking stage dependencies...'}</div>
            ) : deleteStageDeps ? (
              <div className="space-y-2.5 text-xs">
                <div className="p-2.5 rounded-lg border" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}>
                  <div>{isAr ? `الصفقات داخل المرحلة: ${deleteStageDeps.dealsCount}` : `Deals in stage: ${deleteStageDeps.dealsCount}`}</div>
                  <div>{isAr ? `Workflows نشطة مرتبطة: ${deleteStageDeps.activeWorkflowRefs.length}` : `Active workflow refs: ${deleteStageDeps.activeWorkflowRefs.length}`}</div>
                </div>
                {deleteStageDeps.activeWorkflowRefs.length > 0 && (
                  <div className="text-[11px]" style={{ color: 'var(--ar-danger)' }}>
                    {isAr ? 'مرتبطة بـ Workflows نشطة — يوصى بالأرشفة.' : 'Referenced by active workflows — archive instead.'}
                  </div>
                )}
                {deleteStageDeps.dealsCount > 0 && deleteStageDeps.activeWorkflowRefs.length === 0 && (
                  <div className="space-y-1">
                    <label style={{ color: 'var(--ar-text)' }}>{isAr ? 'انقل الصفقات إلى المرحلة:' : 'Move deals to stage:'}</label>
                    <select value={migStageId} onChange={(e) => setMigStageId(e.target.value)} className="ar-input w-full rounded-lg px-2 py-1.5 text-xs">
                      {activePipeline.stages
                        .filter((s) => s.id !== deleteStageTarget.id && s.status !== 'archived')
                        .map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </div>
                )}
              </div>
            ) : null}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setDeleteStageTarget(null)} className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer">{isAr ? 'إلغاء' : 'Cancel'}</button>
              <button
                type="button"
                disabled={
                  !deleteStageDeps ||
                  deleteStageDeps.activeWorkflowRefs.length > 0 ||
                  (deleteStageDeps.dealsCount > 0 && !migStageId)
                }
                onClick={async () => {
                  try {
                    await api.deletePipelineStage(
                      tenantId,
                      activePipeline.id,
                      deleteStageTarget.id,
                      deleteStageDeps && deleteStageDeps.dealsCount > 0 ? { migrateToStageId: migStageId } : undefined
                    );
                    onToast(isAr ? 'تم حذف المرحلة.' : 'Stage deleted.');
                    setDeleteStageTarget(null);
                    await onChanged();
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
                  }
                }}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white cursor-pointer disabled:opacity-40"
                style={{ backgroundColor: 'var(--ar-danger)' }}
              >
                {isAr ? 'حذف نهائي' : 'Delete Stage'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
