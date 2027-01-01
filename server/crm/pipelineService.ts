import type {
  AppStoreData,
  Pipeline,
  PipelineDependencies,
  PipelineStage,
  PipelineWorkflowRef,
  StageDependencies,
} from '../../src/types.js';

function scanWorkflowsForIds(
  store: AppStoreData,
  tenantId: string,
  ids: string[]
): { active: PipelineWorkflowRef[]; inactive: PipelineWorkflowRef[] } {
  const active: PipelineWorkflowRef[] = [];
  const inactive: PipelineWorkflowRef[] = [];
  const cleanIds = ids.filter(Boolean);
  if (cleanIds.length === 0) return { active, inactive };

  for (const wf of store.workflows || []) {
    if (wf.tenantId !== tenantId) continue;
    const nodes = wf.graph?.nodes?.length ? wf.graph.nodes : wf.nodes || [];
    const serialized = JSON.stringify(nodes).toLowerCase();
    const matchedIds = cleanIds.filter((id) => serialized.includes(id.toLowerCase()));
    if (matchedIds.length === 0) continue;
    const ref: PipelineWorkflowRef = {
      workflowId: wf.id,
      workflowName: wf.name,
      status: wf.status,
      matchedIds,
    };
    if (wf.status === 'active') active.push(ref);
    else inactive.push(ref);
  }
  return { active, inactive };
}

export function analyzePipelineDependencies(
  store: AppStoreData,
  tenantId: string,
  pipeline: Pipeline
): PipelineDependencies {
  const dealsByStage: Record<string, number> = {};
  let dealsCount = 0;
  for (const opp of store.opportunities || []) {
    if (opp.tenantId !== tenantId || opp.pipelineId !== pipeline.id) continue;
    dealsCount += 1;
    dealsByStage[opp.stageId] = (dealsByStage[opp.stageId] || 0) + 1;
  }

  const allIds = [pipeline.id, ...pipeline.stages.map((s) => s.id)];
  const wfRefs = scanWorkflowsForIds(store, tenantId, allIds);

  const savedViewRefs: Array<{ id: string; name: string }> = [];
  const rawSavedViews = (store as unknown as Record<string, unknown>).savedViews;
  if (Array.isArray(rawSavedViews)) {
    for (const sv of rawSavedViews as Array<Record<string, unknown>>) {
      if (sv.tenantId !== tenantId) continue;
      if (JSON.stringify(sv.filters || {}).includes(pipeline.id)) {
        savedViewRefs.push({ id: String(sv.id || ''), name: String(sv.name || 'Saved View') });
      }
    }
  }

  const activeStageCount = pipeline.stages.filter((s) => s.status !== 'archived').length;
  const blockingReasons: string[] = [];
  if (dealsCount > 0) {
    blockingReasons.push(`Contains ${dealsCount} deal(s). Migrate them to another pipeline or archive instead.`);
  }
  if (wfRefs.active.length > 0) {
    blockingReasons.push(
      `Referenced by ${wfRefs.active.length} active workflow(s): ${wfRefs.active.map((w) => w.workflowName).join(', ')}.`
    );
  }

  return {
    pipelineId: pipeline.id,
    dealsCount,
    stageCount: pipeline.stages.length,
    activeStageCount,
    dealsByStage,
    activeWorkflowRefs: wfRefs.active,
    inactiveWorkflowRefs: wfRefs.inactive,
    savedViewRefs,
    canArchive: true,
    canHardDelete: blockingReasons.length === 0,
    blockingReasons,
  };
}

export function analyzeStageDependencies(
  store: AppStoreData,
  tenantId: string,
  pipeline: Pipeline,
  stage: PipelineStage
): StageDependencies {
  let dealsCount = 0;
  for (const opp of store.opportunities || []) {
    if (opp.tenantId !== tenantId || opp.pipelineId !== pipeline.id || opp.stageId !== stage.id) continue;
    dealsCount += 1;
  }

  const wfRefs = scanWorkflowsForIds(store, tenantId, [stage.id]);
  const activeStages = pipeline.stages.filter((s) => s.status !== 'archived');
  const blockingReasons: string[] = [];
  if (activeStages.length <= 1 && stage.status !== 'archived') {
    blockingReasons.push('A pipeline must keep at least one active stage.');
  }
  if (dealsCount > 0) {
    blockingReasons.push(`Contains ${dealsCount} deal(s). Choose a target stage to migrate them first.`);
  }
  if (wfRefs.active.length > 0) {
    blockingReasons.push(
      `Referenced by ${wfRefs.active.length} active workflow(s): ${wfRefs.active.map((w) => w.workflowName).join(', ')}.`
    );
  }

  return {
    pipelineId: pipeline.id,
    stageId: stage.id,
    dealsCount,
    activeWorkflowRefs: wfRefs.active,
    inactiveWorkflowRefs: wfRefs.inactive,
    canArchive: !(activeStages.length <= 1 && stage.status !== 'archived'),
    canHardDelete: blockingReasons.length === 0,
    blockingReasons,
  };
}

export function migratePipelineDeals(
  store: AppStoreData,
  tenantId: string,
  params: {
    fromPipelineId: string;
    toPipelineId: string;
    toStageId: string;
    fromStageId?: string;
  }
): { moved: number; movedIds: string[]; targetPipeline: Pipeline; targetStage: PipelineStage } {
  const targetPipeline = (store.pipelines || []).find(
    (p) => p.id === params.toPipelineId && p.tenantId === tenantId
  );
  if (!targetPipeline) {
    throw new Error('Target pipeline not found in this workspace.');
  }
  const targetStage = targetPipeline.stages.find(
    (s) => s.id === params.toStageId && s.status !== 'archived'
  );
  if (!targetStage) {
    throw new Error('Target stage not found or is archived.');
  }
  if (params.fromPipelineId === params.toPipelineId && params.fromStageId === params.toStageId) {
    throw new Error('Target stage must be different from the source stage.');
  }

  const movedIds: string[] = [];
  const nowIso = new Date().toISOString();
  for (const opp of store.opportunities || []) {
    if (opp.tenantId !== tenantId || opp.pipelineId !== params.fromPipelineId) continue;
    if (params.fromStageId && opp.stageId !== params.fromStageId) continue;
    opp.pipelineId = targetPipeline.id;
    opp.stageId = targetStage.id;
    opp.updatedAt = nowIso;
    movedIds.push(opp.id);
  }

  return { moved: movedIds.length, movedIds, targetPipeline, targetStage };
}
