import { useEffect, useState } from 'react';
import { Copy, KeyRound, Plus, RefreshCw, ShieldCheck, Trash2, Webhook } from 'lucide-react';
import type { WebhookDeliveryLog, WebhookTriggerPublic } from '../types.ts';
import { formatRelativeTime } from '../lib/format.ts';

interface WebhookTriggersPanelProps {
  webhooks: WebhookTriggerPublic[];
  onRefresh: () => Promise<void>;
  onCreate: (input: {
    name: string;
    description?: string;
    authMode: 'hmac' | 'bearer' | 'hmac_or_bearer';
    requiredFields: string[];
    fieldMappings: Array<{ sourcePath: string; targetField: string }>;
  }) => Promise<{ webhook: WebhookTriggerPublic; secret: string }>;
  onToggleEnabled: (id: string, enabled: boolean) => Promise<void>;
  onRotateSecret: (id: string) => Promise<{ webhook: WebhookTriggerPublic; secret: string }>;
  onDelete: (id: string) => Promise<void>;
  onLoadLogs: (id: string) => Promise<WebhookDeliveryLog[]>;
}

export function WebhookTriggersPanel({
  webhooks,
  onRefresh,
  onCreate,
  onToggleEnabled,
  onRotateSecret,
  onDelete,
  onLoadLogs,
}: WebhookTriggersPanelProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [authMode, setAuthMode] = useState<'hmac' | 'bearer' | 'hmac_or_bearer'>('hmac_or_bearer');
  const [requiredFieldsRaw, setRequiredFieldsRaw] = useState('');
  const [mappingRaw, setMappingRaw] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [secretOnce, setSecretOnce] = useState<{ webhookName: string; value: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(webhooks[0]?.id || null);
  const [logs, setLogs] = useState<WebhookDeliveryLog[]>([]);

  useEffect(() => {
    if (!selectedId) {
      setLogs([]);
      return;
    }
    void onLoadLogs(selectedId).then(setLogs).catch(() => setLogs([]));
  }, [selectedId, webhooks.length, onLoadLogs]);

  const copyText = (key: string, val: string) => {
    void navigator.clipboard?.writeText(val);
    setCopied(key);
    setTimeout(() => setCopied(null), 1800);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!name.trim()) {
      setError('Webhook name is required.');
      return;
    }
    const requiredFields = requiredFieldsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const fieldMappings = mappingRaw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [sourcePath, targetField] = line.split('=').map((p) => p.trim());
        return sourcePath && targetField ? { sourcePath, targetField } : null;
      })
      .filter((m): m is { sourcePath: string; targetField: string } => Boolean(m));

    setCreating(true);
    try {
      const res = await onCreate({
        name: name.trim(),
        description: description.trim() || undefined,
        authMode,
        requiredFields,
        fieldMappings,
      });
      setSecretOnce({ webhookName: res.webhook.name, value: res.secret });
      setName('');
      setDescription('');
      setRequiredFieldsRaw('');
      setMappingRaw('');
      setSelectedId(res.webhook.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create webhook trigger.');
    } finally {
      setCreating(false);
    }
  };

  const selected = webhooks.find((w) => w.id === selectedId) || null;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <div className="space-y-4">
      {secretOnce && (
        <div className="rounded-xl border border-[var(--ar-warning)]/40 bg-[var(--ar-warning)]/10 p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold text-[var(--ar-text)] flex items-center gap-1.5">
              <KeyRound className="h-4 w-4 text-[var(--ar-warning)]" />
              One-Time Signing Secret for “{secretOnce.webhookName}”
            </div>
            <button
              type="button"
              onClick={() => setSecretOnce(null)}
              className="text-[11px] text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]"
            >
              Dismiss
            </button>
          </div>
          <p className="text-[11px] text-[var(--ar-text-secondary)]">
            Copy this secret now. For security, AutoRebh encrypts it at rest and will never display it again.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 rounded-lg bg-[var(--ar-surface)] border border-[var(--ar-border)] px-3 py-2 text-xs font-mono break-all">
              {secretOnce.value}
            </code>
            <button
              type="button"
              onClick={() => copyText('secret', secretOnce.value)}
              className="ar-btn-primary px-3 py-2 text-xs inline-flex items-center gap-1"
            >
              <Copy className="h-3.5 w-3.5" />
              {copied === 'secret' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}

      {/* Create Form */}
      <form onSubmit={handleCreate} className="ar-surface rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-[var(--ar-text)] flex items-center gap-1.5">
              <Webhook className="h-4 w-4 text-[var(--ar-primary)]" />
              Create Custom Webhook Trigger
            </h3>
            <p className="text-[11px] text-[var(--ar-text-muted)]">
              Unique authenticated endpoint with HMAC-SHA256 verification, replay protection, and rate limiting.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="ar-btn-secondary px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Trigger Name (e.g. Shopify Order Paid)"
            className="ar-input text-xs"
          />
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Description (optional)"
            className="ar-input text-xs"
          />
          <select
            value={authMode}
            onChange={(e) => setAuthMode(e.target.value as any)}
            className="ar-input text-xs"
          >
            <option value="hmac_or_bearer">HMAC-SHA256 or Bearer Secret</option>
            <option value="hmac">HMAC-SHA256 Only (Strictest)</option>
            <option value="bearer">Bearer Secret Header</option>
          </select>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <input
            value={requiredFieldsRaw}
            onChange={(e) => setRequiredFieldsRaw(e.target.value)}
            placeholder="Required JSON paths (comma-separated, e.g. order.id, customer.phone)"
            className="ar-input text-xs font-mono"
          />
          <textarea
            rows={2}
            value={mappingRaw}
            onChange={(e) => setMappingRaw(e.target.value)}
            placeholder="Field mappings (one per line: customer.phone=contactPhone)"
            className="ar-input text-xs font-mono"
          />
        </div>

        {error && <p className="text-xs text-[var(--ar-danger)]">{error}</p>}

        <div className="flex justify-end">
          <button type="submit" disabled={creating} className="ar-btn-primary px-3.5 py-1.5 text-xs inline-flex items-center gap-1">
            <Plus className="h-3.5 w-3.5" />
            {creating ? 'Creating...' : 'Create Webhook Endpoint'}
          </button>
        </div>
      </form>

      {/* Active Endpoints + Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 space-y-2">
          {webhooks.length === 0 ? (
            <div className="ar-surface rounded-xl p-6 text-center text-xs text-[var(--ar-text-muted)]">
              No custom webhook endpoints configured yet.
            </div>
          ) : (
            webhooks.map((wh) => (
              <div
                key={wh.id}
                onClick={() => setSelectedId(wh.id)}
                className={`ar-surface rounded-xl p-3 cursor-pointer transition-colors ${
                  selectedId === wh.id ? 'border-[var(--ar-primary)] bg-[var(--ar-primary-soft)]/30' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[var(--ar-text)] truncate">{wh.name}</div>
                    <div className="text-[10px] font-mono text-[var(--ar-text-muted)] truncate mt-0.5">
                      {wh.endpointPath}
                    </div>
                  </div>
                  <span
                    className={`text-[10px] font-semibold shrink-0 ${
                      wh.enabled ? 'text-[var(--ar-success)]' : 'text-[var(--ar-text-muted)]'
                    }`}
                  >
                    {wh.enabled ? 'Active' : 'Paused'}
                  </span>
                </div>
                <div className="flex items-center gap-3 mt-2 text-[10px] text-[var(--ar-text-secondary)]">
                  <span>{wh.acceptedDeliveries} accepted</span>
                  <span>{wh.rejectedDeliveries} rejected</span>
                  <span className="font-mono">Secret: {wh.secretPrefix}</span>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="lg:col-span-7">
          {selected ? (
            <div className="ar-surface rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h4 className="text-sm font-bold text-[var(--ar-text)]">{selected.name}</h4>
                  <p className="text-[11px] text-[var(--ar-text-muted)] inline-flex items-center gap-1 mt-0.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--ar-success)]" />
                    Auth: {selected.authMode} · Replay window: {selected.replayWindowSeconds}s · Limit: {selected.rateLimitPerMinute}/min
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void onToggleEnabled(selected.id, !selected.enabled)}
                    className="ar-btn-secondary px-2 py-1 text-[11px]"
                  >
                    {selected.enabled ? 'Pause' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await onRotateSecret(selected.id);
                      setSecretOnce({ webhookName: res.webhook.name, value: res.secret });
                    }}
                    className="ar-btn-secondary px-2 py-1 text-[11px] inline-flex items-center gap-1"
                  >
                    <KeyRound className="h-3 w-3" /> Rotate Secret
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await onDelete(selected.id);
                      setSelectedId(null);
                    }}
                    className="p-1.5 text-[var(--ar-danger)] hover:bg-[var(--ar-danger)]/10 rounded-lg"
                    title="Delete webhook trigger"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <code className="flex-1 text-[11px] font-mono bg-[var(--ar-surface-muted)] border border-[var(--ar-border-subtle)] rounded-lg px-2.5 py-1.5 truncate">
                  POST {origin}{selected.endpointPath}
                </code>
                <button
                  type="button"
                  onClick={() => copyText('url', `${origin}${selected.endpointPath}`)}
                  className="ar-btn-secondary px-2.5 py-1.5 text-[11px]"
                >
                  {copied === 'url' ? 'Copied' : 'Copy URL'}
                </button>
              </div>

              {selected.inferredFields.length > 0 && (
                <div>
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ar-text-muted)] mb-1">
                    Discovered Payload Fields ({selected.inferredFields.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selected.inferredFields.slice(0, 16).map((f) => (
                      <span
                        key={f.path}
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--ar-surface-muted)] border border-[var(--ar-border-subtle)]"
                      >
                        {f.path}: {f.type}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ar-text-muted)] mb-1.5">
                  Recent Delivery Attempts ({logs.length})
                </div>
                {logs.length === 0 ? (
                  <p className="text-[11px] text-[var(--ar-text-muted)] italic">No deliveries logged yet.</p>
                ) : (
                  <div className="overflow-x-auto max-h-56 overflow-y-auto border border-[var(--ar-border-subtle)] rounded-lg">
                    <table className="w-full text-[11px]">
                      <thead className="bg-[var(--ar-surface-muted)] text-[var(--ar-text-muted)] text-left">
                        <tr>
                          <th className="py-1.5 px-2">Status</th>
                          <th className="py-1.5 px-2">HTTP</th>
                          <th className="py-1.5 px-2">Reason</th>
                          <th className="py-1.5 px-2">Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {logs.map((lg) => (
                          <tr key={lg.id} className="border-t border-[var(--ar-border-subtle)]">
                            <td
                              className={`py-1.5 px-2 font-semibold ${
                                lg.status === 'accepted'
                                  ? 'text-[var(--ar-success)]'
                                  : lg.status === 'duplicate'
                                    ? 'text-[var(--ar-warning)]'
                                    : 'text-[var(--ar-danger)]'
                              }`}
                            >
                              {lg.status}
                            </td>
                            <td className="py-1.5 px-2 font-mono">{lg.httpStatus}</td>
                            <td className="py-1.5 px-2 text-[var(--ar-text-secondary)] truncate max-w-[200px]">
                              {lg.reason}
                            </td>
                            <td className="py-1.5 px-2 text-[var(--ar-text-muted)] whitespace-nowrap">
                              {formatRelativeTime(lg.createdAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="ar-surface rounded-xl p-6 text-center text-xs text-[var(--ar-text-muted)]">
              Select a webhook endpoint to inspect its URL, discovered schema, and delivery logs.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
