import { useState } from 'react';
import { CheckCircle2, History, Loader2, Play, RotateCcw, ShieldAlert, X } from 'lucide-react';
import type {
  Contact,
  DurableWorkflowExecution,
  WorkflowValidationResult,
  WorkflowVersionSnapshot,
} from '../../types.ts';
import { formatRelativeTime } from '../../lib/format.ts';

export function ValidationModal({
  result,
  onClose,
}: {
  result: WorkflowValidationResult;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <div
        className="w-full max-w-lg rounded-xl border p-4 space-y-3"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex items-center justify-between">
          <h4 className="font-semibold text-sm flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
            {result.valid ? (
              <CheckCircle2 className="w-4 h-4" style={{ color: 'var(--ar-success)' }} />
            ) : (
              <ShieldAlert className="w-4 h-4" style={{ color: 'var(--ar-danger)' }} />
            )}
            {result.valid ? 'Workflow Graph Valid' : 'Validation Issues Found'}
          </h4>
          <button type="button" onClick={onClose} className="cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>
        {result.issues.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
            No errors or warnings detected. Ready to publish.
          </p>
        ) : (
          <div className="max-h-[280px] overflow-y-auto space-y-1.5">
            {result.issues.map((iss, idx) => (
              <div
                key={idx}
                className="p-2.5 rounded-lg border text-xs"
                style={{
                  borderColor: iss.severity === 'error' ? 'var(--ar-danger)' : 'var(--ar-border)',
                  backgroundColor: 'var(--ar-bg)',
                  color: iss.severity === 'error' ? 'var(--ar-danger)' : 'var(--ar-text-secondary)',
                }}
              >
                <span className="font-mono uppercase text-[10px] me-1.5">[{iss.severity}]</span>
                {iss.message}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function TestRunModal({
  contacts,
  onRun,
  onClose,
}: {
  contacts: Contact[];
  onRun: (opts: { contactId?: string; payload: Record<string, unknown> }) => Promise<void>;
  onClose: () => void;
}) {
  const [contactId, setContactId] = useState(contacts[0]?.id || '');
  const [payloadText, setPayloadText] = useState(
    JSON.stringify(
      {
        messageText: 'كم سعر باقة Growth؟',
        messageType: 'text',
        channel: 'whatsapp_private',
        opportunityValue: 12000,
      },
      null,
      2
    )
  );
  const [running, setRunning] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(payloadText || '{}');
    } catch {
      return;
    }
    setRunning(true);
    try {
      await onRun({ contactId: contactId || undefined, payload });
      onClose();
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-xl border p-4 space-y-3"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex items-center justify-between">
          <h4 className="font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
            Safe Test Run (Dry-Run Mode)
          </h4>
          <button type="button" onClick={onClose} className="cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
          Simulates execution on the live graph without sending real WhatsApp messages or mutating contacts.
        </p>
        <div>
          <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Test Contact</label>
          <select
            value={contactId}
            onChange={(e) => setContactId(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            <option value="">No contact (payload only)</option>
            {contacts.slice(0, 60).map((c) => (
              <option key={c.id} value={c.id}>{c.name} ({c.phone})</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>Simulated Trigger Payload (JSON)</label>
          <textarea
            rows={6}
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            className="w-full px-2.5 py-2 rounded-lg border text-xs font-mono"
            style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={running}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)' }}
          >
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            Run Test & Highlight Trace
          </button>
        </div>
      </form>
    </div>
  );
}

export function VersionHistoryModal({
  versions,
  onRestore,
  onClose,
}: {
  versions: WorkflowVersionSnapshot[];
  onRestore: (version: number) => Promise<void>;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <div
        className="w-full max-w-lg rounded-xl border p-4 space-y-3"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex items-center justify-between">
          <h4 className="font-semibold text-sm flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
            <History className="w-4 h-4" /> Version History
          </h4>
          <button type="button" onClick={onClose} className="cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>
        {versions.length === 0 ? (
          <p className="text-xs py-4 text-center" style={{ color: 'var(--ar-text-muted)' }}>
            No saved version snapshots yet. Save draft or publish to create one.
          </p>
        ) : (
          <div className="max-h-[300px] overflow-y-auto space-y-2">
            {versions.map((v) => (
              <div
                key={`${v.version}-${v.status}`}
                className="p-3 rounded-lg border flex items-center justify-between gap-2"
                style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-bg)' }}
              >
                <div>
                  <div className="text-xs font-semibold flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
                    <span>v{v.version}</span>
                    <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--ar-border)', color: v.status === 'published' ? 'var(--ar-success)' : 'var(--ar-text-muted)' }}>
                      {v.status}
                    </span>
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                    {v.graph.nodes.length} nodes · {v.graph.edges.length} edges {v.publishedAt ? `· ${formatRelativeTime(v.publishedAt)}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void onRestore(v.version).then(onClose)}
                  className="px-2.5 py-1 rounded border text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                >
                  <RotateCcw className="w-3 h-3" /> Restore
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function ExecutionTraceBanner({
  execution,
  onClear,
}: {
  execution: DurableWorkflowExecution;
  onClear: () => void;
}) {
  return (
    <div
      className="px-3 py-2 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-xs"
      style={{ backgroundColor: 'var(--ar-primary-soft)', borderColor: 'var(--ar-primary)', color: 'var(--ar-text)' }}
    >
      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
        <span className="font-semibold">TRACE ACTIVE:</span>
        <span>{execution.status}</span>
        <span>v{execution.pinnedVersion}</span>
        <span>{execution.nodeTraces.length} nodes traced</span>
        <span>{execution.durationMs}ms</span>
        {execution.testMode && <span className="px-1.5 py-0.5 rounded bg-black/10">DRY-RUN</span>}
      </div>
      <button type="button" onClick={onClear} className="text-[11px] underline cursor-pointer">
        Clear Trace Overlay
      </button>
    </div>
  );
}
