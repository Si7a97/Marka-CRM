import { useCallback, useRef, useState } from 'react';
import {
  Activity,
  Clock,
  Copy,
  Flag,
  GitBranch,
  Globe,
  LogOut,
  Play,
  Repeat,
  ShieldAlert,
  Split,
  Square,
  Timer,
  Trash2,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
  Maximize2,
} from 'lucide-react';
import type {
  DurableNodeExecutionTrace,
  DurableNodeTraceStatus,
  WorkflowEdge,
  WorkflowGraphDefinition,
  WorkflowNode,
} from '../../types.ts';

interface WorkflowCanvasProps {
  graph: WorkflowGraphDefinition;
  selectedNodeId: string | null;
  traceByNodeId?: Map<string, DurableNodeExecutionTrace>;
  onSelectNode: (nodeId: string | null) => void;
  onMoveNode: (nodeId: string, position: { x: number; y: number }) => void;
  onConnect: (sourceNodeId: string, sourceHandle: string, targetNodeId: string, label?: string) => void;
  onDeleteEdge: (edgeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onDuplicateNode?: (nodeId: string) => void;
  onViewportChange?: (vp: { x: number; y: number; zoom: number }) => void;
}

const NODE_WIDTH = 240;
const NODE_HEIGHT = 82;

export function getSourcePortsForNode(node: WorkflowNode): Array<{ handle: string; label: string }> {
  const cfg = node.config || {};
  switch (node.kind) {
    case 'end':
    case 'exit':
      return [];
    case 'if_else': {
      const branches = Array.isArray(cfg.branches) ? cfg.branches : [];
      if (branches.length > 0) {
        return [
          ...branches.map((b: any, i: number) => ({
            handle: String(b.id || `branch_${i}`),
            label: String(b.label || (i === 0 ? 'IF' : `ELSE IF ${i}`)),
          })),
          { handle: 'else', label: 'ELSE' },
        ];
      }
      return [
        { handle: 'true', label: 'IF True' },
        { handle: 'false', label: 'ELSE' },
      ];
    }
    case 'condition':
      return [
        { handle: 'true', label: 'True' },
        { handle: 'false', label: 'False' },
      ];
    case 'branch': {
      const routes = Array.isArray(cfg.routes) ? cfg.routes : [];
      return [
        ...routes.map((r: any, i: number) => ({
          handle: String(r.id || `r_${i}`),
          label: String(r.label || `Route ${i + 1}`),
        })),
        { handle: 'else', label: 'Else' },
      ];
    }
    case 'business_hours':
      return [
        { handle: 'open', label: 'Open' },
        { handle: 'closed', label: 'Closed' },
      ];
    case 'split_traffic':
    case 'ab_test': {
      const variants = Array.isArray(cfg.variants) && cfg.variants.length > 0
        ? cfg.variants
        : [
            { id: 'variant_a', label: 'Variant A', weight: 50 },
            { id: 'variant_b', label: 'Variant B', weight: 50 },
          ];
      return variants.map((v: any) => ({ handle: String(v.id), label: `${v.label} (${v.weight}%)` }));
    }
    case 'loop':
    case 'for_each':
      return [
        { handle: 'loop_body', label: 'Loop Body' },
        { handle: 'loop_done', label: 'Done' },
      ];
    case 'switch': {
      const cases = Array.isArray(cfg.cases) ? cfg.cases : [];
      return [
        ...cases.map((c: any, i: number) => ({
          handle: String(c.id || c.handle || `case_${i}`),
          label: String(c.label || c.value || `Case ${i + 1}`),
        })),
        { handle: 'default', label: 'Default' },
      ];
    }
    case 'parallel': {
      const branches = Array.isArray(cfg.branches) && cfg.branches.length > 0
        ? cfg.branches
        : [{ id: 'branch_a', label: 'Branch A' }, { id: 'branch_b', label: 'Branch B' }];
      return [
        ...branches.map((b: any, i: number) => ({
          handle: String(b.id || `branch_${i}`),
          label: String(b.label || `Branch ${i + 1}`),
        })),
        { handle: 'join', label: 'Join' },
      ];
    }
    case 'rate_limit':
      return [
        { handle: 'default', label: 'Allowed' },
        { handle: 'rate_limited', label: 'Limited' },
      ];
    case 'sub_workflow':
      return [
        { handle: 'default', label: 'Next' },
        { handle: 'error', label: 'On Error' },
      ];
    case 'jump_to_goal':
    case 'return_output':
      return [];
    case 'wait':
    case 'delay':
      return cfg.waitMode === 'until_condition' || cfg.waitMode === 'until_event'
        ? [
            { handle: 'default', label: 'Matched' },
            { handle: 'timeout', label: 'Timeout' },
          ]
        : [{ handle: 'default', label: 'Next' }];
    case 'goal':
      return [
        { handle: 'goal_met', label: 'Goal Met' },
        { handle: 'default', label: 'Continue' },
      ];
    case 'http_request':
    case 'action':
      return [
        { handle: 'default', label: 'Next' },
        { handle: 'error', label: 'On Error' },
      ];
    default:
      return [{ handle: 'default', label: 'Next' }];
  }
}

function getNodeVisual(kind: WorkflowNode['kind']) {
  switch (kind) {
    case 'trigger':
      return { icon: Zap, color: '#1C1B2E', badge: 'TRIGGER' };
    case 'if_else':
    case 'condition':
    case 'branch':
      return { icon: GitBranch, color: '#A86A00', badge: 'BRANCH' };
    case 'switch':
      return { icon: GitBranch, color: '#A86A00', badge: 'SWITCH' };
    case 'wait':
    case 'delay':
      return { icon: Clock, color: '#2A4FA8', badge: 'WAIT' };
    case 'goal':
    case 'jump_to_goal':
      return { icon: Flag, color: '#1E7B4B', badge: kind === 'goal' ? 'GOAL' : 'JUMP' };
    case 'exit':
      return { icon: LogOut, color: '#76728A', badge: 'EXIT' };
    case 'end':
    case 'return_output':
      return { icon: Square, color: '#4B4A60', badge: kind === 'end' ? 'END' : 'RETURN' };
    case 'stop_on_reply':
      return { icon: ShieldAlert, color: '#C8321E', badge: 'STOP' };
    case 'split_traffic':
    case 'ab_test':
    case 'parallel':
    case 'join':
      return { icon: Split, color: '#2A4FA8', badge: kind === 'parallel' ? 'PARALLEL' : kind === 'join' ? 'JOIN' : 'SPLIT' };
    case 'loop':
    case 'for_each':
      return { icon: Repeat, color: '#4B4A60', badge: kind === 'for_each' ? 'FOR EACH' : 'LOOP' };
    case 'transform':
      return { icon: Activity, color: '#2A4FA8', badge: 'TRANSFORM' };
    case 'sub_workflow':
      return { icon: Play, color: '#1C1B2E', badge: 'SUB-FLOW' };
    case 'business_hours':
      return { icon: Timer, color: '#1C1B2E', badge: 'HOURS' };
    case 'http_request':
      return { icon: Globe, color: '#E8432E', badge: 'HTTP' };
    case 'rate_limit':
    case 'error_handler':
    case 'retry':
      return { icon: Activity, color: '#C8321E', badge: kind === 'rate_limit' ? 'LIMIT' : kind === 'retry' ? 'RETRY' : 'GUARD' };
    default:
      return { icon: Play, color: '#1E7B4B', badge: 'ACTION' };
  }
}

function traceRingColor(status?: DurableNodeTraceStatus): string | undefined {
  switch (status) {
    case 'completed':
      return '#1E7B4B';
    case 'waiting':
      return '#2A4FA8';
    case 'running':
      return '#1C1B2E';
    case 'failed':
      return '#C8321E';
    case 'skipped':
    case 'cancelled':
      return '#76728A';
    case 'pending':
      return '#F4B731';
    default:
      return undefined;
  }
}

export function WorkflowCanvas({
  graph,
  selectedNodeId,
  traceByNodeId,
  onSelectNode,
  onMoveNode,
  onConnect,
  onDeleteEdge,
  onDeleteNode,
  onDuplicateNode,
  onViewportChange,
}: WorkflowCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState(graph.viewport ? { x: graph.viewport.x, y: graph.viewport.y } : { x: 40, y: 20 });
  const [zoom, setZoom] = useState(graph.viewport?.zoom || 0.92);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });
  const [connectingFrom, setConnectingFrom] = useState<{ nodeId: string; handle: string; label?: string } | null>(null);

  const updateZoom = useCallback(
    (nextZoom: number) => {
      const clamped = Math.min(1.6, Math.max(0.35, Number(nextZoom.toFixed(2))));
      setZoom(clamped);
      onViewportChange?.({ x: pan.x, y: pan.y, zoom: clamped });
    },
    [pan, onViewportChange]
  );

  const handleFitView = () => {
    setPan({ x: 40, y: 20 });
    setZoom(0.92);
    onViewportChange?.({ x: 40, y: 20, zoom: 0.92 });
  };

  const handleMouseDownCanvas = (e: React.MouseEvent) => {
    if (e.target !== e.currentTarget) return;
    onSelectNode(null);
    setConnectingFrom(null);
    setIsPanning(true);
    setPanStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isPanning) {
      const next = { x: e.clientX - panStart.x, y: e.clientY - panStart.y };
      setPan(next);
      return;
    }
    if (draggingNodeId && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const x = Math.round((e.clientX - rect.left - pan.x) / zoom - dragOffset.x);
      const y = Math.round((e.clientY - rect.top - pan.y) / zoom - dragOffset.y);
      onMoveNode(draggingNodeId, { x: Math.max(0, x), y: Math.max(0, y) });
    }
  };

  const handleMouseUp = () => {
    setIsPanning(false);
    setDraggingNodeId(null);
  };

  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));

  // Compute port anchor position for SVG Bezier edges
  const getEdgeCoords = (edge: WorkflowEdge) => {
    const src = nodeMap.get(edge.sourceNodeId);
    const tgt = nodeMap.get(edge.targetNodeId);
    if (!src || !tgt) return null;
    const sp = src.position || { x: 200, y: 60 };
    const tp = tgt.position || { x: 200, y: 220 };
    const ports = getSourcePortsForNode(src);
    const idx = Math.max(0, ports.findIndex((p) => p.handle === edge.sourceHandle));
    const portCount = Math.max(1, ports.length);
    const sx = sp.x + ((idx + 1) / (portCount + 1)) * NODE_WIDTH;
    const sy = sp.y + NODE_HEIGHT;
    const tx = tp.x + NODE_WIDTH / 2;
    const ty = tp.y;
    const midY = (sy + ty) / 2;
    const path = `M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty}`;
    return { path, lx: (sx + tx) / 2, ly: midY };
  };

  return (
    <div
      ref={containerRef}
      onMouseDown={handleMouseDownCanvas}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      className="relative w-full h-full min-h-[540px] overflow-hidden rounded-xl border select-none"
      style={{
        backgroundColor: 'var(--ar-bg)',
        borderColor: 'var(--ar-border)',
        backgroundImage: 'radial-gradient(var(--ar-border) 1px, transparent 1px)',
        backgroundSize: `${24 * zoom}px ${24 * zoom}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
        cursor: isPanning ? 'grabbing' : connectingFrom ? 'crosshair' : 'grab',
      }}
    >
      {/* Top toolbar */}
      <div
        className="absolute top-3 start-3 z-20 flex items-center gap-1 p-1 rounded-lg border"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <button
          type="button"
          onClick={() => updateZoom(zoom + 0.12)}
          className="p-1.5 rounded hover:opacity-80 cursor-pointer"
          style={{ color: 'var(--ar-text)' }}
          title="Zoom In"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <span className="text-[11px] font-mono px-1.5 tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => updateZoom(zoom - 0.12)}
          className="p-1.5 rounded hover:opacity-80 cursor-pointer"
          style={{ color: 'var(--ar-text)' }}
          title="Zoom Out"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={handleFitView}
          className="p-1.5 rounded hover:opacity-80 cursor-pointer border-s"
          style={{ color: 'var(--ar-text)', borderColor: 'var(--ar-border-subtle)' }}
          title="Fit View"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {connectingFrom && (
        <div
          className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-2"
          style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)', borderColor: 'var(--ar-primary)' }}
        >
          <span>Click any target node to connect from "{connectingFrom.label || connectingFrom.handle}"</span>
          <button type="button" onClick={() => setConnectingFrom(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Transformed Graph Plane */}
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          width: 3200,
          height: 3200,
        }}
      >
        {/* SVG Edges Layer */}
        <svg className="absolute inset-0 w-full h-full pointer-events-none" style={{ overflow: 'visible' }}>
          <defs>
            <marker id="wf-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#76728A" />
            </marker>
            <marker id="wf-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#1E7B4B" />
            </marker>
          </defs>
          {graph.edges.map((edge) => {
            const c = getEdgeCoords(edge);
            if (!c) return null;
            const srcTrace = traceByNodeId?.get(edge.sourceNodeId);
            const taken = srcTrace && (!srcTrace.branchTaken || srcTrace.branchTaken === edge.sourceHandle);
            return (
              <g key={edge.id}>
                <path
                  d={c.path}
                  fill="none"
                  stroke={taken ? '#1E7B4B' : '#76728A'}
                  strokeWidth={taken ? 2.5 : 1.75}
                  markerEnd={taken ? 'url(#wf-arrow-active)' : 'url(#wf-arrow)'}
                />
                <g
                  className="pointer-events-auto cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteEdge(edge.id);
                  }}
                >
                  <rect
                    x={c.lx - 32}
                    y={c.ly - 10}
                    width={64}
                    height={20}
                    rx={6}
                    fill="var(--ar-surface)"
                    stroke={taken ? '#1E7B4B' : 'var(--ar-border)'}
                  />
                  <text
                    x={c.lx}
                    y={c.ly + 4}
                    textAnchor="middle"
                    fontSize={9}
                    fontFamily="ui-monospace, monospace"
                    fill="var(--ar-text-secondary)"
                  >
                    {(edge.label || edge.sourceHandle).slice(0, 9)} ×
                  </text>
                </g>
              </g>
            );
          })}
        </svg>

        {/* Nodes Layer */}
        {graph.nodes.map((node) => {
          const pos = node.position || { x: 240, y: 80 };
          const visual = getNodeVisual(node.kind);
          const Icon = visual.icon;
          const isSelected = selectedNodeId === node.id;
          const trace = traceByNodeId?.get(node.id);
          const traceColor = traceRingColor(trace?.status);
          const ports = getSourcePortsForNode(node);

          return (
            <div
              key={node.id}
              onMouseDown={(e) => {
                e.stopPropagation();
                if (connectingFrom) {
                  if (connectingFrom.nodeId !== node.id) {
                    onConnect(connectingFrom.nodeId, connectingFrom.handle, node.id, connectingFrom.label);
                  }
                  setConnectingFrom(null);
                  return;
                }
                onSelectNode(node.id);
                if (containerRef.current) {
                  const rect = containerRef.current.getBoundingClientRect();
                  setDraggingNodeId(node.id);
                  setDragOffset({
                    x: (e.clientX - rect.left - pan.x) / zoom - pos.x,
                    y: (e.clientY - rect.top - pan.y) / zoom - pos.y,
                  });
                }
              }}
              className="absolute rounded-xl border p-2.5 flex flex-col justify-between transition-shadow"
              style={{
                left: pos.x,
                top: pos.y,
                width: NODE_WIDTH,
                minHeight: NODE_HEIGHT,
                backgroundColor: 'var(--ar-surface)',
                borderColor: traceColor || (isSelected ? 'var(--ar-primary)' : 'var(--ar-border)'),
                borderWidth: traceColor || isSelected ? 2 : 1,
                opacity: node.enabled === false ? 0.55 : 1,
                cursor: connectingFrom ? 'crosshair' : 'move',
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div
                    className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
                    style={{ backgroundColor: `${visual.color}1f`, color: visual.color }}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[9px] font-mono font-semibold uppercase tracking-wide" style={{ color: visual.color }}>
                      {visual.badge}
                      {trace ? ` · ${trace.status}` : ''}
                    </div>
                    <div className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                      {node.label}
                    </div>
                  </div>
                </div>
                {node.kind !== 'trigger' && (
                  <div className="flex items-center gap-0.5 shrink-0">
                    {onDuplicateNode && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDuplicateNode(node.id);
                        }}
                        className="p-1 rounded hover:opacity-80 cursor-pointer"
                        style={{ color: 'var(--ar-text-muted)' }}
                        title="Duplicate node"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteNode(node.id);
                      }}
                      className="p-1 rounded hover:opacity-80 cursor-pointer"
                      style={{ color: 'var(--ar-text-muted)' }}
                      title="Delete node"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>

              <div className="text-[10px] truncate mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                {node.actionId || node.subtitle || 'Click to configure'}
              </div>

              {/* Outgoing connect ports */}
              {ports.length > 0 && (
                <div className="flex flex-wrap justify-around gap-1 mt-2 pt-1.5 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  {ports.map((port) => (
                    <button
                      key={port.handle}
                      type="button"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConnectingFrom({ nodeId: node.id, handle: port.handle, label: port.label });
                      }}
                      className="px-1.5 py-0.5 rounded text-[9px] font-mono border cursor-pointer hover:opacity-80"
                      style={{
                        borderColor:
                          connectingFrom?.nodeId === node.id && connectingFrom.handle === port.handle
                            ? 'var(--ar-primary)'
                            : 'var(--ar-border)',
                        backgroundColor: 'var(--ar-bg)',
                        color: 'var(--ar-text-secondary)',
                      }}
                      title={`Connect from ${port.label}`}
                    >
                      ● {port.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Minimap */}
      <div
        className="absolute bottom-3 end-3 z-20 w-[132px] h-[92px] rounded-lg border overflow-hidden p-1 pointer-events-none"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', opacity: 0.9 }}
      >
        <div className="relative w-full h-full">
          {graph.nodes.map((n) => {
            const p = n.position || { x: 200, y: 60 };
            const visual = getNodeVisual(n.kind);
            return (
              <div
                key={n.id}
                className="absolute rounded-sm"
                style={{
                  left: Math.min(115, Math.max(0, (p.x / 1600) * 120)),
                  top: Math.min(78, Math.max(0, (p.y / 1400) * 80)),
                  width: 12,
                  height: 6,
                  backgroundColor: visual.color,
                }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
