import { useMemo, useState } from 'react';
import { Check, Code2, Lock, Plus, Search, X, Zap } from 'lucide-react';
import type { RegisteredEventDefinition, TriggerLibraryCategory } from '../types.ts';

interface TriggerLibraryPanelProps {
  categories: TriggerLibraryCategory[];
  events: RegisteredEventDefinition[];
  categoryCounts: Record<string, number>;
  selectedEventId: string;
  onSelectEvent: (ev: RegisteredEventDefinition) => void;
  onRegisterCustomEvent: (input: {
    eventId: string;
    displayName: string;
    description?: string;
    category?: string;
    examplePayload?: Record<string, unknown>;
  }) => Promise<RegisteredEventDefinition>;
  onClose?: () => void;
}

export function TriggerLibraryPanel({
  categories,
  events,
  categoryCounts,
  selectedEventId,
  onSelectEvent,
  onRegisterCustomEvent,
  onClose,
}: TriggerLibraryPanelProps) {
  const [activeCategory, setActiveCategory] = useState<TriggerLibraryCategory>('All Events');
  const [search, setSearch] = useState('');
  const [previewEvent, setPreviewEvent] = useState<RegisteredEventDefinition | null>(
    () => events.find((e) => e.eventId === selectedEventId) || events[0] || null
  );
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customId, setCustomId] = useState('');
  const [customName, setCustomName] = useState('');
  const [customDesc, setCustomDesc] = useState('');
  const [customJson, setCustomJson] = useState('{\n  "orderId": "ord_101",\n  "amount": 1500,\n  "customerTier": "vip"\n}');
  const [customErr, setCustomErr] = useState('');
  const [savingCustom, setSavingCustom] = useState(false);

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events.filter((ev) => {
      if (activeCategory !== 'All Events' && ev.category !== activeCategory) return false;
      if (!q) return true;
      return (
        ev.displayName.toLowerCase().includes(q) ||
        ev.eventId.toLowerCase().includes(q) ||
        ev.description.toLowerCase().includes(q) ||
        ev.category.toLowerCase().includes(q) ||
        (ev.subcategory || '').toLowerCase().includes(q)
      );
    });
  }, [events, activeCategory, search]);

  const handleRegisterCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    setCustomErr('');
    if (!customId.trim() || !customName.trim()) {
      setCustomErr('Event ID and Display Name are required.');
      return;
    }
    let parsed: Record<string, unknown> = {};
    try {
      const obj = JSON.parse(customJson || '{}');
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        setCustomErr('Example payload must be a JSON object.');
        return;
      }
      parsed = obj;
    } catch {
      setCustomErr('Invalid JSON in example payload.');
      return;
    }
    setSavingCustom(true);
    try {
      const created = await onRegisterCustomEvent({
        eventId: customId.trim(),
        displayName: customName.trim(),
        description: customDesc.trim() || undefined,
        category: 'Custom Events',
        examplePayload: parsed,
      });
      setShowCustomForm(false);
      setCustomId('');
      setCustomName('');
      setCustomDesc('');
      setPreviewEvent(created);
      onSelectEvent(created);
    } catch (err) {
      setCustomErr(err instanceof Error ? err.message : 'Failed to register custom event.');
    } finally {
      setSavingCustom(false);
    }
  };

  return (
    <div className="ar-surface flex flex-col max-h-[82vh] w-full max-w-5xl rounded-2xl overflow-hidden shadow-2xl">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--ar-border)] bg-[var(--ar-surface)]">
        <div>
          <h3 className="text-sm font-bold text-[var(--ar-text)] flex items-center gap-2">
            <Zap className="h-4 w-4 text-[var(--ar-primary)]" />
            Trigger Library
            <span className="text-[11px] font-normal text-[var(--ar-text-muted)]">
              ({events.length} registered events)
            </span>
          </h3>
          <p className="text-[11px] text-[var(--ar-text-muted)]">
            Dynamically loaded from the Universal Event Registry with typed field schemas.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCustomForm((v) => !v)}
            className="ar-btn-secondary px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
          >
            <Plus className="h-3.5 w-3.5" />
            Register Custom Event
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[var(--ar-surface-muted)] text-[var(--ar-text-muted)]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {showCustomForm && (
        <form
          onSubmit={handleRegisterCustom}
          className="px-5 py-3 border-b border-[var(--ar-border)] bg-[var(--ar-surface-muted)]/60 space-y-2.5"
        >
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <input
              value={customId}
              onChange={(e) => setCustomId(e.target.value)}
              placeholder="Event ID (e.g. billing.invoice_paid)"
              className="ar-input text-xs font-mono"
            />
            <input
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="Display Name (e.g. Invoice Paid)"
              className="ar-input text-xs"
            />
            <input
              value={customDesc}
              onChange={(e) => setCustomDesc(e.target.value)}
              placeholder="Short description (optional)"
              className="ar-input text-xs"
            />
          </div>
          <textarea
            rows={3}
            value={customJson}
            onChange={(e) => setCustomJson(e.target.value)}
            className="ar-input w-full text-[11px] font-mono"
            placeholder='{"orderId": "ord_1", "amount": 500}'
          />
          {customErr && <p className="text-[11px] text-[var(--ar-danger)]">{customErr}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowCustomForm(false)} className="ar-btn-secondary px-3 py-1 text-xs">
              Cancel
            </button>
            <button type="submit" disabled={savingCustom} className="ar-btn-primary px-3 py-1 text-xs">
              {savingCustom ? 'Registering...' : 'Register & Select'}
            </button>
          </div>
        </form>
      )}

      {/* Body */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Categories Sidebar */}
        <aside className="w-52 shrink-0 border-r border-[var(--ar-border)] overflow-y-auto p-2 space-y-0.5 bg-[var(--ar-surface-muted)]/30">
          {categories.map((cat) => {
            const count = categoryCounts[cat] || 0;
            const active = activeCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setActiveCategory(cat)}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left text-xs transition-colors ${
                  active
                    ? 'bg-[var(--ar-primary-soft)] text-[var(--ar-primary)] font-semibold'
                    : 'text-[var(--ar-text-secondary)] hover:bg-[var(--ar-surface-muted)]'
                }`}
              >
                <span className="truncate">{cat}</span>
                <span className="text-[10px] opacity-75 ml-1.5 tabular-nums">{count}</span>
              </button>
            );
          })}
        </aside>

        {/* Event List */}
        <div className="flex-1 flex flex-col min-w-0 border-r border-[var(--ar-border)]">
          <div className="p-3 border-b border-[var(--ar-border-subtle)]">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-[var(--ar-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search triggers (e.g. voice, failed, stage, webhook, regex)..."
                className="ar-input w-full pl-8 text-xs"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
            {filteredEvents.length === 0 ? (
              <div className="text-center py-10 text-xs text-[var(--ar-text-muted)]">
                No registered events match this filter.
              </div>
            ) : (
              filteredEvents.map((ev) => {
                const isSelected = ev.eventId === selectedEventId;
                const isPreview = previewEvent?.eventId === ev.eventId;
                return (
                  <button
                    key={ev.eventId}
                    type="button"
                    onClick={() => setPreviewEvent(ev)}
                    className={`w-full text-left rounded-xl border p-2.5 transition-colors ${
                      isPreview
                        ? 'border-[var(--ar-primary)] bg-[var(--ar-primary-soft)]/50'
                        : 'border-[var(--ar-border-subtle)] bg-[var(--ar-surface)] hover:border-[var(--ar-border)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold text-[var(--ar-text)]">{ev.displayName}</span>
                          {ev.subcategory && (
                            <span className="text-[10px] text-[var(--ar-text-muted)]">· {ev.subcategory}</span>
                          )}
                          {isSelected && <Check className="h-3.5 w-3.5 text-[var(--ar-success)]" />}
                        </div>
                        <p className="text-[11px] text-[var(--ar-text-secondary)] mt-0.5 line-clamp-2">
                          {ev.description}
                        </p>
                      </div>
                      <div className="shrink-0 flex flex-col items-end gap-1">
                        {!ev.available && (
                          <span
                            className="inline-flex items-center gap-0.5 text-[10px] font-medium"
                            style={{
                              color:
                                ev.availabilityStatus === 'unsupported'
                                  ? 'var(--ar-danger)'
                                  : 'var(--ar-warning)',
                            }}
                          >
                            <Lock className="h-3 w-3" />
                            {ev.requiresApproval || ev.availabilityStatus === 'requires_approval'
                              ? 'Needs Approval'
                              : ev.availabilityStatus === 'unsupported'
                                ? 'Unsupported'
                                : 'Not Connected'}
                          </span>
                        )}
                        <span className="text-[10px] font-mono text-[var(--ar-text-muted)]">
                          v{ev.schemaVersion}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Field Explorer & Example Payload Preview */}
        <aside className="w-80 shrink-0 hidden lg:flex flex-col min-h-0 bg-[var(--ar-surface-muted)]/20">
          {previewEvent ? (
            <>
              <div className="p-4 border-b border-[var(--ar-border-subtle)] space-y-2">
                <div className="text-[10px] font-mono text-[var(--ar-primary)] break-all">
                  {previewEvent.eventId}
                </div>
                <h4 className="text-sm font-bold text-[var(--ar-text)]">{previewEvent.displayName}</h4>
                <p className="text-[11px] text-[var(--ar-text-secondary)]">{previewEvent.description}</p>
                <div className="text-[10px] text-[var(--ar-text-muted)]">
                  Channels: {previewEvent.supportedChannels.join(', ')} · Source: {previewEvent.source}
                </div>
                {!previewEvent.available && previewEvent.unavailableReason && (
                  <p className="text-[11px] text-[var(--ar-warning)] bg-[var(--ar-warning)]/10 border border-[var(--ar-warning)]/20 rounded-lg p-2">
                    {previewEvent.unavailableReason}
                  </p>
                )}
                <button
                  type="button"
                  disabled={!previewEvent.available}
                  onClick={() => onSelectEvent(previewEvent)}
                  className="ar-btn-primary w-full py-1.5 text-xs disabled:opacity-50"
                >
                  {previewEvent.available ? 'Use This Trigger' : 'Connector Required'}
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                <div>
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ar-text-muted)] mb-1.5">
                    Available Fields ({previewEvent.payloadFields.length})
                  </div>
                  <div className="space-y-1">
                    {previewEvent.payloadFields.slice(0, 24).map((f) => (
                      <div
                        key={f.path}
                        className="flex items-center justify-between gap-2 text-[11px] px-2 py-1 rounded bg-[var(--ar-surface)] border border-[var(--ar-border-subtle)]"
                      >
                        <span className="font-mono text-[var(--ar-text)] truncate">{f.path}</span>
                        <span className="text-[10px] text-[var(--ar-text-muted)] shrink-0">{f.type}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--ar-text-muted)] mb-1.5 flex items-center gap-1">
                    <Code2 className="h-3 w-3" /> Example Payload
                  </div>
                  <pre className="text-[10px] font-mono bg-[var(--ar-surface)] border border-[var(--ar-border-subtle)] rounded-lg p-2.5 overflow-x-auto text-[var(--ar-text-secondary)]">
                    {JSON.stringify(previewEvent.examplePayload, null, 2)}
                  </pre>
                </div>
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center p-6 text-xs text-[var(--ar-text-muted)] text-center">
              Select an event to inspect its fields and example payload.
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
