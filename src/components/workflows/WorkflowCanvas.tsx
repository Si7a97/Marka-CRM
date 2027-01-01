import { useCallback, useEffect, useRef, useState } from 'react';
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
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2.5;
const DEFAULT_PAN = { x: 40, y: 20 };
const DEFAULT_ZOOM = 0.92;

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
  const [pan, setPan] = useState(
    graph.viewport ? { x: graph.viewport.x, y: graph.viewport.y } : DEFAULT_PAN
  );
  const [zoom, setZoom] = useState(graph.viewport?.zoom || DEFAULT_ZOOM);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [connectingFrom, setConnectingFrom] = useState<{ nodeId: string; handle: string; label?: string } | null>(null);
  void draggingNodeId;

  const panRef = useRef(pan);
  const zoomRef = useRef(zoom);
  const panStartRef = useRef({ x: 0, y: 0 });
  const draggingNodeRef = useRef<{ id: string; offsetX: number; offsetY: number } | null>(null);
  const isPanningRef = useRef(false);

  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(z.toFixed(3))));

  const applyZoomAtClientPoint = useCallback(
    (nextZoomRaw: number, clientX: number, clientY: number) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const prevZoom = zoomRef.current;
      const nextZoom = clampZoom(nextZoomRaw);
      if (nextZoom === prevZoom) return;
      const pointerX = clientX - rect.left;
      const pointerY = clientY - rect.top;
      const worldX = (pointerX - panRef.current.x) / prevZoom;
      const worldY = (pointerY - panRef.current.y) / prevZoom;
      const nextPan = {
        x: pointerX - worldX * nextZoom,
        y: pointerY - worldY * nextZoom,
      };
      zoomRef.current = nextZoom;
      panRef.current = nextPan;
      setZoom(nextZoom);
      setPan(nextPan);
      onViewportChange?.({ x: nextPan.x, y: nextPan.y, zoom: nextZoom });
    },
    [onViewportChange]
  );

  const updateZoom = useCallback(
    (nextZoom: number) => {
      const el = containerRef.current;
      if (!el) {
        const clamped = clampZoom(nextZoom);
        setZoom(clamped);
        onViewportChange?.({ x: panRef.current.x, y: panRef.current.y, zoom: clamped });
        return;
      }
      const rect = el.getBoundingClientRect();
      applyZoomAtClientPoint(nextZoom, rect.left + rect.width / 2, rect.top + rect.height / 2);
    },
    [applyZoomAtClientPoint, onViewportChange]
  );

  // Smooth mouse-wheel & trackpad pinch zoom centered on cursor
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // Normalize trackpad pinch (ctrlKey) and normal wheel delta
      const sensitivity = e.ctrlKey || e.metaKey ? 0.01 : 0.0018;
      const factor = Math.exp(-e.deltaY * sensitivity);
      applyZoomAtClientPoint(zoomRef.current * factor, e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [applyZoomAtClientPoint]);

  // Global mouse move / up tracking so panning & node dragging never stall outside the container
  useEffect(() => {
    const onWindowMouseMove = (e: MouseEvent) => {
      if (isPanningRef.current) {
        const nextPan = {
          x: e.clientX - panStartRef.current.x,
          y: e.clientY - panStartRef.current.y,
        };
        panRef.current = nextPan;
        setPan(nextPan);
        return;
      }
      if (draggingNodeRef.current && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const curZoom = zoomRef.current;
        const curPan = panRef.current;
        const x = Math.round((e.clientX - rect.left - curPan.x) / curZoom - draggingNodeRef.current.offsetX);
        const y = Math.round((e.clientY - rect.top - curPan.y) / curZoom - draggingNodeRef.current.offsetY);
        onMoveNode(draggingNodeRef.current.id, { x, y });
      }
    };
    const onWindowMouseUp = () => {
      if (isPanningRef.current) {
        isPanningRef.current = false;
        setIsPanning(false);
        onViewportChange?.({ x: panRef.current.x, y: panRef.current.y, zoom: zoomRef.current });
      }
      if (draggingNodeRef.current) {
        draggingNodeRef.current = null;
        setDraggingNodeId(null);
      }
    };
    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => {
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
    };
  }, [onMoveNode, onViewportChange]);

  const handleFitView = () => {
    const el = containerRef.current;
    if (!el || graph.nodes.length === 0) {
      setPan(DEFAULT_PAN);
      setZoom(DEFAULT_ZOOM);
      onViewportChange?.({ ...DEFAULT_PAN, zoom: DEFAULT_ZOOM });
      return;
    }
    const rect = el.getBoundingClientRect();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of graph.nodes) {
      const p = n.position || { x: 240, y: 80 };
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + NODE_WIDTH);
      maxY = Math.max(maxY, p.y + NODE_HEIGHT + 36);
    }
    const padding = 64;
    const contentW = Math.max(240, maxX - minX);
    const contentH = Math.max(160, maxY - minY);
    const fitZoom = clampZoom(
      Math.min(
        (rect.width - padding * 2) / contentW,
        (rect.height - padding * 2) / contentH,
        1.05
      )
    );
    const nextPan = {
      x: Math.round((rect.width - contentW * fitZoom) / 2 - minX * fitZoom),
      y: Math.round((rect.height - contentH * fitZoom) / 2 - minY * fitZoom),
    };
    panRef.current = nextPan;
    zoomRef.current = fitZoom;
    setPan(nextPan);
    setZoom(fitZoom);
    onViewportChange?.({ ...nextPan, zoom: fitZoom });
  };

  const handleMouseDownCanvas = (e: React.MouseEvent) => {
    // Allow left-click on empty canvas OR middle-click anywhere to pan freely
    if (e.button !== 0 && e.button !== 1) return;
    if (e.button === 1) e.preventDefault();
    onSelectNode(null);
    setConnectingFrom(null);
    isPanningRef.current = true;
    panStartRef.current = { x: e.clientX - panRef.current.x, y: e.clientY - panRef.current.y };
    setIsPanning(true);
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
        onMouseDown={(e) => e.stopPropagation()}
        className="absolute top-3 start-3 z-20 flex items-center gap-1 p-1 rounded-lg border"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <button
          type="button"
          onClick={() => updateZoom(zoom * 1.18)}
          className="p-1.5 rounded hover:opacity-80 cursor-pointer"
          style={{ color: 'var(--ar-text)' }}
          title="Zoom In"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => updateZoom(1)}
          className="text-[11px] font-mono px-1.5 tabular-nums hover:opacity-80 cursor-pointer"
          style={{ color: 'var(--ar-text-muted)' }}
          title="Reset zoom to 100%"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          onClick={() => updateZoom(zoom / 1.18)}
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
          onMouseDown={(e) => e.stopPropagation()}
          className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-2"
          style={{ backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-foreground)', borderColor: 'var(--ar-primary)' }}
        >
          <span>Click any target node to connect from "{connectingFrom.label || connectingFrom.handle}"</span>
          <button type="button" onClick={() => setConnectingFrom(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Transformed Graph Plane (pointer-events-none so dragging any empty space pans smoothly) */}
      <div
        className="absolute top-0 left-0 origin-top-left pointer-events-none"
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          width: 0,
          height: 0,
        }}
      >
        {/* SVG Edges Layer */}
        <svg
          width={1}
          height={1}
          className="absolute top-0 left-0 pointer-events-none"
          style={{ overflow: 'visible' }}
        >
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
                // Middle-click pans freely even when starting over a node
                if (e.button === 1) {
                  e.preventDefault();
                  e.stopPropagation();
                  isPanningRef.current = true;
                  panStartRef.current = { x: e.clientX - panRef.current.x, y: e.clientY - panRef.current.y };
                  setIsPanning(true);
                  return;
                }
                if (e.button !== 0) return;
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
                  const offsetX = (e.clientX - rect.left - panRef.current.x) / zoomRef.current - pos.x;
                  const offsetY = (e.clientY - rect.top - panRef.current.y) / zoomRef.current - pos.y;
                  draggingNodeRef.current = { id: node.id, offsetX, offsetY };
                  setDraggingNodeId(node.id);
                }
              }}
              className="pointer-events-auto absolute rounded-xl border p-2.5 flex flex-col justify-between transition-shadow"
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
                <div className="flex items-center gap-0.5 shrink-0">
                  {node.kind !== 'trigger' && onDuplicateNode && (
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
                    title={node.kind === 'trigger' ? 'Remove trigger node' : 'Delete node'}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>

              <div className="text-[10px] truncate mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                {node.kind === 'trigger'
                  ? String(node.config?.eventType || '').trim() || 'Empty trigger · On-Demand / AI'
                  : node.actionId || node.subtitle || 'Click to configure'}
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

      {/* Minimap (normalizes dynamically to support infinite pan / negative coordinates) */}
      <div
        className="absolute bottom-3 end-3 z-20 w-[132px] h-[92px] rounded-lg border overflow-hidden p-1.5 pointer-events-none"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', opacity: 0.9 }}
      >
        <div className="relative w-full h-full">
          {(() => {
            if (graph.nodes.length === 0) return null;
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const n of graph.nodes) {
              const p = n.position || { x: 200, y: 60 };
              minX = Math.min(minX, p.x);
              minY = Math.min(minY, p.y);
              maxX = Math.max(maxX, p.x + NODE_WIDTH);
              maxY = Math.max(maxY, p.y + NODE_HEIGHT);
            }
            const spanX = Math.max(600, maxX - minX);
            const spanY = Math.max(400, maxY - minY);
            return graph.nodes.map((n) => {
              const p = n.position || { x: 200, y: 60 };
              const visual = getNodeVisual(n.kind);
              const left = ((p.x - minX) / spanX) * 106;
              const top = ((p.y - minY) / spanY) * 70;
              return (
                <div
                  key={n.id}
                  className="absolute rounded-sm"
                  style={{
                    left: Math.min(108, Math.max(0, left)),
                    top: Math.min(72, Math.max(0, top)),
                    width: 12,
                    height: 6,
                    backgroundColor: visual.color,
                  }}
                />
              );
            });
          })()}
        </div>
      </div>
    </div>
  );
}
