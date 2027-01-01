import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Loader2, Play, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import type {
  AIExecutionLogRecord,
  GroupLiveReplyJob,
  GroupLiveReplyLogRecord,
} from '../../types.ts';
import { formatRelativeTime } from '../../lib/format.ts';
import type { Lang } from '../../lib/i18n.ts';

interface AIExecutionLogsTabProps {
  logs: AIExecutionLogRecord[];
  groupLiveLogs?: GroupLiveReplyLogRecord[];
  groupLiveJobs?: GroupLiveReplyJob[];
  legacyBackup: unknown;
  loading: boolean;
  lang: Lang;
  onRefresh: () => Promise<void>;
  onProcessDueGroupJobs?: () => Promise<void>;
}

export function AIExecutionLogsTab({
  logs,
  groupLiveLogs = [],
  groupLiveJobs = [],
  legacyBackup,
  loading,
  lang,
  onRefresh,
  onProcessDueGroupJobs,
}: AIExecutionLogsTabProps) {
  const isAr = lang === 'ar';
  const [viewMode, setViewMode] = useState<'all' | 'group_live_reply'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | AIExecutionLogRecord['status']>('all');
  const [groupStatusFilter, setGroupStatusFilter] = useState<'all' | GroupLiveReplyLogRecord['aiStatus']>('all');
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [processingQueue, setProcessingQueue] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((l) => {
      if (statusFilter !== 'all' && l.status !== statusFilter) return false;
      if (!q) return true;
      return (
        l.incomingMessage.toLowerCase().includes(q) ||
        l.agentName.toLowerCase().includes(q) ||
        (l.contactName || '').toLowerCase().includes(q) ||
        (l.groupName || '').toLowerCase().includes(q) ||
        (l.senderName || '').toLowerCase().includes(q) ||
        l.model.toLowerCase().includes(q) ||
        (l.errorCategory || '').toLowerCase().includes(q)
      );
    });
  }, [logs, statusFilter, search]);

  const filteredGroupLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groupLiveLogs.filter((l) => {
      if (groupStatusFilter !== 'all' && l.aiStatus !== groupStatusFilter) return false;
      if (!q) return true;
      return (
        (l.groupName || '').toLowerCase().includes(q) ||
        l.groupId.toLowerCase().includes(q) ||
        l.senderName.toLowerCase().includes(q) ||
        (l.senderJid || '').toLowerCase().includes(q) ||
        l.activePolicy.toLowerCase().includes(q) ||
        l.qualificationReason.toLowerCase().includes(q) ||
        (l.failureReason || '').toLowerCase().includes(q)
      );
    });
  }, [groupLiveLogs, groupStatusFilter, search]);

  const jobCounts = useMemo(() => {
    const counts = { pending: 0, processing: 0, completed: 0, skipped: 0, failed: 0 };
    for (const job of groupLiveJobs) {
      counts[job.status] = (counts[job.status] || 0) + 1;
    }
    return counts;
  }, [groupLiveJobs]);

  const statusColor = (status: string) => {
    if (status === 'completed') return 'var(--ar-success)';
    if (status === 'handed_off' || status === 'queued') return 'var(--ar-primary-ink)';
    if (status === 'failed') return 'var(--ar-danger)';
    return 'var(--ar-text-muted)';
  };

  const hasBackup = Boolean(
    legacyBackup &&
    typeof legacyBackup === 'object' &&
    Array.isArray((legacyBackup as { agents?: unknown[] }).agents) &&
    (legacyBackup as { agents: unknown[] }).agents.length > 0
  );

  async function handleRunDueJobs() {
    if (!onProcessDueGroupJobs) return;
    setProcessingQueue(true);
    try {
      await onProcessDueGroupJobs();
    } finally {
      setProcessingQueue(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'سجلات تنفيذ الذكاء الاصطناعي والتشخيص' : 'AI Execution Logs & Diagnostics'}
          </h3>
          <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'تتبع كامل للمزود والموديل وقاعدة المعرفة والإجراءات وزمن الاستجابة وسياسات المجموعات بدون أسرار.'
              : 'Full trace of provider, model, KB retrieval, actions, latency, tokens, and WhatsApp group policy decisions — zero secrets.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-lg border p-0.5"
            style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
          >
            <button
              type="button"
              onClick={() => {
                setViewMode('all');
                setExpandedId(null);
              }}
              className="px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer"
              style={
                viewMode === 'all'
                  ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                  : { color: 'var(--ar-text-muted)' }
              }
            >
              {isAr ? `الكل (${logs.length})` : `AI Runs (${logs.length})`}
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode('group_live_reply');
                setExpandedId(null);
              }}
              className="px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
              style={
                viewMode === 'group_live_reply'
                  ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                  : { color: 'var(--ar-text-muted)' }
              }
            >
              <Users className="w-3 h-3" />
              {isAr ? `سياسة المجموعات (${groupLiveLogs.length})` : `Group Policy (${groupLiveLogs.length})`}
            </button>
          </div>

          <button
            type="button"
            onClick={() => void onRefresh()}
            className="px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)', backgroundColor: 'var(--ar-surface)' }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {isAr ? 'تحديث' : 'Refresh'}
          </button>
        </div>
      </div>

      {hasBackup && (
        <div
          className="rounded-lg border px-3 py-2 text-xs flex items-center gap-2"
          style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
        >
          <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-success)' }} />
          <span>
            {isAr
              ? 'تم حفظ نسخة احتياطية آمنة من إعدادات إجراءات الذكاء الاصطناعي القديمة قبل الترحيل.'
              : 'A safe backup of legacy AI agent action configurations was preserved before migration.'}
          </span>
        </div>
      )}

      {viewMode === 'group_live_reply' && (
        <div
          className="rounded-xl border p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface)' }}
        >
          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]" style={{ color: 'var(--ar-text-secondary)' }}>
            <span>Queue:</span>
            <span>pending: {jobCounts.pending}</span>
            <span>processing: {jobCounts.processing}</span>
            <span style={{ color: 'var(--ar-success)' }}>completed: {jobCounts.completed}</span>
            <span>skipped: {jobCounts.skipped}</span>
            <span style={{ color: jobCounts.failed > 0 ? 'var(--ar-danger)' : undefined }}>
              failed: {jobCounts.failed}
            </span>
          </div>
          {onProcessDueGroupJobs && jobCounts.pending > 0 && (
            <button
              type="button"
              disabled={processingQueue}
              onClick={() => void handleRunDueJobs()}
              className="px-2.5 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
            >
              {processingQueue ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
              {isAr ? 'معالجة المهام المستحقة' : 'Process Due Jobs'}
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={
            viewMode === 'group_live_reply'
              ? isAr
                ? 'ابحث بالمجموعة أو المرسل أو السياسة أو السبب...'
                : 'Search group, sender, policy, or reason...'
              : isAr
                ? 'ابحث في الرسالة أو الوكيل أو الموديل أو الخطأ...'
                : 'Search message, agent, group, model, or error...'
          }
          className="flex-1 min-w-[220px] px-3 py-1.5 rounded-lg border text-xs"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
        />
        {viewMode === 'all' ? (
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            className="px-3 py-1.5 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            <option value="all">{isAr ? 'كل الحالات' : 'All statuses'}</option>
            <option value="completed">completed</option>
            <option value="handed_off">handed_off</option>
            <option value="skipped">skipped</option>
            <option value="failed">failed</option>
          </select>
        ) : (
          <select
            value={groupStatusFilter}
            onChange={(e) => setGroupStatusFilter(e.target.value as typeof groupStatusFilter)}
            className="px-3 py-1.5 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            <option value="all">{isAr ? 'كل الحالات' : 'All statuses'}</option>
            <option value="completed">completed</option>
            <option value="queued">queued</option>
            <option value="handed_off">handed_off</option>
            <option value="skipped">skipped</option>
            <option value="failed">failed</option>
          </select>
        )}
      </div>

      {loading ? (
        <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
          <Loader2 className="w-4 h-4 animate-spin mx-auto mb-2" />
          {isAr ? 'جاري تحميل السجلات...' : 'Loading execution logs...'}
        </div>
      ) : viewMode === 'group_live_reply' ? (
        filteredGroupLogs.length === 0 ? (
          <div
            className="rounded-xl border p-8 text-center text-xs"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
          >
            {isAr ? 'لا توجد سجلات لسياسة المجموعات بعد.' : 'No WhatsApp Group Policy / Live Reply logs yet.'}
          </div>
        ) : (
          <div className="space-y-2">
            {filteredGroupLogs.map((gLog) => {
              const expanded = expandedId === gLog.id;
              return (
                <div
                  key={gLog.id}
                  className="rounded-xl border overflow-hidden"
                  style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
                >
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : gLog.id)}
                    className="w-full p-3 text-start flex flex-wrap items-center justify-between gap-2 cursor-pointer"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold" style={{ color: statusColor(gLog.aiStatus) }}>
                          {gLog.aiStatus}
                        </span>
                        <span className="font-medium" style={{ color: 'var(--ar-text)' }}>
                          {gLog.groupName || gLog.groupId}
                        </span>
                        <span className="font-mono text-[11px]" style={{ color: 'var(--ar-primary-ink)' }}>
                          {gLog.activePolicy}
                        </span>
                        <span className="text-[11px]" style={{ color: 'var(--ar-text-secondary)' }}>
                          {gLog.senderName}
                        </span>
                        {gLog.quotedSent && (
                          <span className="font-mono text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                            quoted
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] truncate" style={{ color: 'var(--ar-text-secondary)' }}>
                        {gLog.qualified ? 'qualified' : 'not qualified'} · {gLog.qualificationReason}
                        {gLog.failureReason ? ` · ${gLog.failureReason}` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 text-[11px] font-mono shrink-0" style={{ color: 'var(--ar-text-muted)' }}>
                      {gLog.outgoingStatus && <span>out: {gLog.outgoingStatus}</span>}
                      <span>{gLog.processingLatencyMs}ms</span>
                      <span>{formatRelativeTime(gLog.createdAt)}</span>
                      {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </div>
                  </button>

                  {expanded && (
                    <div
                      className="p-3.5 border-t space-y-2 text-xs"
                      style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}
                    >
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px] font-mono" style={{ color: 'var(--ar-text-secondary)' }}>
                        <div>Group ID: {gLog.groupId}</div>
                        <div>Sender JID: {gLog.senderJid || '—'}</div>
                        <div>Message ID: {gLog.externalMessageId}</div>
                        <div>Policy: {gLog.activePolicy}</div>
                        <div>Qualified: {String(gLog.qualified)} ({gLog.qualificationReason})</div>
                        <div>Model: {gLog.model || '—'}</div>
                        <div>KB Status: {gLog.kbRetrievalStatus || '—'}</div>
                        <div>Outgoing: {gLog.outgoingStatus || '—'}</div>
                        <div>Quoted Reply: {gLog.quotedSent ? 'yes' : 'no'}</div>
                      </div>

                      {gLog.actionsExecuted && gLog.actionsExecuted.length > 0 && (
                        <div>
                          <div className="text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                            {isAr ? 'الإجراءات المنفذة' : 'Actions Executed'}
                          </div>
                          <div className="space-y-1">
                            {gLog.actionsExecuted.map((a, idx) => (
                              <div
                                key={`${a.actionId}-${idx}`}
                                className="px-2.5 py-1.5 rounded border text-[11px] font-mono flex flex-wrap justify-between gap-2"
                                style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                              >
                                <span>
                                  {a.actionId} → {a.status}
                                </span>
                                <span style={{ color: 'var(--ar-text-muted)' }}>{a.durationMs}ms</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {gLog.failureReason && (
                        <div className="text-[11px]" style={{ color: 'var(--ar-danger)' }}>
                          Failure: {gLog.failureReason}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : filtered.length === 0 ? (
        <div
          className="rounded-xl border p-8 text-center text-xs"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
        >
          {isAr ? 'لا توجد سجلات مطابقة بعد.' : 'No matching AI execution logs yet.'}
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((log) => {
            const expanded = expandedId === log.id;
            return (
              <div
                key={log.id}
                className="rounded-xl border overflow-hidden"
                style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
              >
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : log.id)}
                  className="w-full p-3 text-start flex flex-wrap items-center justify-between gap-2 cursor-pointer"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold" style={{ color: statusColor(log.status) }}>
                        {log.status}
                      </span>
                      <span className="font-medium" style={{ color: 'var(--ar-text)' }}>
                        {log.agentName}
                      </span>
                      <span className="font-mono text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                        {log.providerName ? `${log.providerName} · ` : ''}
                        {log.model}
                      </span>
                      {log.groupPolicy && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono border" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-primary-ink)' }}>
                          {log.groupPolicy}
                        </span>
                      )}
                      {log.usedFallback && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono border" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-primary-ink)' }}>
                          fallback
                        </span>
                      )}
                      {log.errorCategory && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono" style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-danger)' }}>
                          {log.errorCategory}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] truncate" style={{ color: 'var(--ar-text-secondary)' }}>
                      {log.groupName ? `[${log.groupName}] ` : ''}
                      {log.senderName ? `${log.senderName}: ` : ''}
                      {log.incomingMessage || '—'}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 text-[11px] font-mono shrink-0" style={{ color: 'var(--ar-text-muted)' }}>
                    <span>KB: {log.kbRetrievalStatus}</span>
                    <span>{log.totalDurationMs}ms</span>
                    <span>{formatRelativeTime(log.createdAt)}</span>
                    {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </div>
                </button>

                {expanded && (
                  <div
                    className="p-3.5 border-t space-y-2.5 text-xs"
                    style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-bg)' }}
                  >
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px] font-mono" style={{ color: 'var(--ar-text-secondary)' }}>
                      <div>Contact: {log.contactName || log.contactId || '—'}</div>
                      <div>Conversation: {log.conversationId || 'sandbox'}</div>
                      <div>
                        Tokens: {log.tokenUsage?.totalTokens ?? '—'} (in {log.tokenUsage?.promptTokens ?? '—'} / out{' '}
                        {log.tokenUsage?.completionTokens ?? '—'}
                        {log.tokenUsage?.thoughtTokens ? ` / thought ${log.tokenUsage.thoughtTokens}` : ''})
                      </div>
                      <div>Gen time: {log.generationDurationMs}ms</div>
                      <div>Total time: {log.totalDurationMs}ms</div>
                      <div>KB Sources: {log.kbSources.length ? log.kbSources.join(', ') : 'none'}</div>
                      {log.groupId && <div>Group: {log.groupName || log.groupId}</div>}
                      {log.senderName && <div>Sender: {log.senderName} ({log.senderJid || '—'})</div>}
                      {log.outgoingStatus && <div>Outgoing: {log.outgoingStatus}</div>}
                    </div>

                    {log.errorMessage && (
                      <div
                        className="p-2.5 rounded-lg border text-[11px] leading-relaxed"
                        style={{
                          backgroundColor: 'var(--ar-surface)',
                          borderColor: log.status === 'failed' ? 'var(--ar-danger)' : 'var(--ar-border)',
                          color: log.status === 'failed' ? 'var(--ar-danger)' : 'var(--ar-text-secondary)',
                        }}
                      >
                        {log.status === 'failed' ? (isAr ? 'الخطأ: ' : 'Error: ') : isAr ? 'سبب الإلغاء: ' : 'Reason: '}
                        {log.errorMessage}
                      </div>
                    )}

                    {log.replyPreview?.trim() && (
                      <div>
                        <div className="text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                          {isAr ? 'معاينة الرد' : 'Reply Preview'}
                        </div>
                        <div
                          className="p-2.5 rounded-lg border text-xs whitespace-pre-wrap"
                          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                        >
                          {log.replyPreview}
                        </div>
                      </div>
                    )}

                    {log.actionsExecuted.length > 0 && (
                      <div>
                        <div className="text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                          {isAr ? 'الإجراءات المنفذة' : 'Actions Executed'}
                        </div>
                        <div className="space-y-1">
                          {log.actionsExecuted.map((a, idx) => (
                            <div
                              key={`${a.actionId}-${idx}`}
                              className="px-2.5 py-1.5 rounded border text-[11px] font-mono flex flex-wrap justify-between gap-2"
                              style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                            >
                              <span>
                                {a.actionId} → {a.status}
                              </span>
                              <span style={{ color: 'var(--ar-text-muted)' }}>
                                {a.durationMs}ms {a.summary ? `· ${a.summary}` : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
