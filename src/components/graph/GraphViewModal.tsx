import React, { useEffect, useRef, useState } from 'react';
import { X, ZoomIn, ZoomOut, RotateCcw, Share2, ArrowUpRight } from 'lucide-react';
import { ArchiveItem } from '../../core/types/archive';
import { GraphData, GraphEngine, GraphNode } from '../../core/graph/graphEngine';

interface GraphViewModalProps {
  items: ArchiveItem[];
  isOpen: boolean;
  onClose: () => void;
  onSelectItem: (item: ArchiveItem) => void;
}

export const GraphViewModal: React.FC<GraphViewModalProps> = ({
  items,
  isOpen,
  onClose,
  onSelectItem,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [graphData, setGraphData] = useState<GraphData | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedEdgeType, setSelectedEdgeType] = useState<string>('all');
  const [hoveredNode, setHoveredNode] = useState<GraphNode | null>(null);
  const [focusedNode, setFocusedNode] = useState<GraphNode | null>(null);
  const [depthLimit, setDepthLimit] = useState<'all' | 1 | 2>('all');

  const [transform, setTransform] = useState({ x: 0, y: 0, scale: 1 });
  const isDragging = useRef(false);
  const hasDragged = useRef(false);
  const dragStart = useRef({ x: 0, y: 0 });

  useEffect(() => {
    if (!isOpen) {
      setFocusedNode(null);
      setDepthLimit('all');
      return;
    }
    const data = GraphEngine.generateGraph(items, 1000, 650);
    setGraphData(data);
  }, [items, isOpen]);

  useEffect(() => {
    if (!isOpen || !graphData || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const render = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.translate(transform.x, transform.y);
      ctx.scale(transform.scale, transform.scale);

      let depthNodeIds: Set<string> | null = null;
      if (focusedNode && depthLimit !== 'all') {
        depthNodeIds = GraphEngine.filterByDepth(graphData, focusedNode.id, depthLimit).nodeIds;
      }

      const filteredNodes = graphData.nodes.filter((n) => {
        if (selectedCategory !== 'all' && n.category !== selectedCategory) return false;
        if (depthNodeIds && !depthNodeIds.has(n.id)) return false;
        return true;
      });

      const nodeSet = new Set(filteredNodes.map((n) => n.id));
      const nodeLookup = new Map(graphData.nodes.map((n) => [n.id, n]));

      ctx.lineWidth = 1.3;
      graphData.edges.forEach((edge) => {
        if (selectedEdgeType !== 'all' && edge.relationType !== selectedEdgeType) return;
        if (!nodeSet.has(edge.source) || !nodeSet.has(edge.target)) return;
        const sourceNode = nodeLookup.get(edge.source);
        const targetNode = nodeLookup.get(edge.target);
        if (!sourceNode || !targetNode) return;

        const touchesFocused =
          focusedNode && (edge.source === focusedNode.id || edge.target === focusedNode.id);

        if (touchesFocused) {
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
          ctx.lineWidth = 2;
        } else if (edge.relationType === 'wiki_link') {
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
          ctx.lineWidth = 1.25;
        } else if (edge.relationType === 'version_of') {
          ctx.strokeStyle = 'rgba(16, 185, 129, 0.5)';
          ctx.lineWidth = 1.3;
        } else if (edge.relationType === 'collection_item') {
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
          ctx.lineWidth = 1.25;
        } else if (edge.relationType === 'shared_tag') {
          ctx.strokeStyle = 'rgba(167, 139, 250, 0.35)';
          ctx.lineWidth = 1.1;
        } else {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
          ctx.lineWidth = 1.1;
        }

        ctx.beginPath();
        ctx.moveTo(sourceNode.x, sourceNode.y);
        ctx.lineTo(targetNode.x, targetNode.y);
        ctx.stroke();
      });

      filteredNodes.forEach((node) => {
        const isHovered = hoveredNode?.id === node.id;
        const isFocused = focusedNode?.id === node.id;
        const color = GraphEngine.getCategoryColor(node.category);

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(
          node.x,
          node.y,
          isHovered || isFocused ? node.radius + 4 : node.radius,
          0,
          Math.PI * 2
        );
        ctx.fill();

        if (isHovered || isFocused) {
          ctx.strokeStyle = isFocused ? '#38bdf8' : '#ffffff';
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }

        ctx.font = isHovered || isFocused ? '600 12px sans-serif' : '10px sans-serif';
        ctx.fillStyle = isHovered || isFocused ? '#ffffff' : '#94a3b8';
        ctx.textAlign = 'center';
        ctx.fillText(node.title.slice(0, 24), node.x, node.y + node.radius + 14);
      });

      ctx.restore();
    };

    render();
  }, [graphData, transform, hoveredNode, focusedNode, selectedCategory, selectedEdgeType, depthLimit, isOpen]);

  if (!isOpen || !graphData) return null;

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    isDragging.current = true;
    hasDragged.current = false;
    dragStart.current = { x: e.clientX - transform.x, y: e.clientY - transform.y };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (isDragging.current) {
      hasDragged.current = true;
      setTransform((prev) => ({
        ...prev,
        x: e.clientX - dragStart.current.x,
        y: e.clientY - dragStart.current.y,
      }));
      return;
    }

    if (!canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const scaleX = canvasRef.current.width / rect.width;
    const scaleY = canvasRef.current.height / rect.height;
    const canvasX = (e.clientX - rect.left) * scaleX;
    const canvasY = (e.clientY - rect.top) * scaleY;
    const mouseX = (canvasX - transform.x) / transform.scale;
    const mouseY = (canvasY - transform.y) / transform.scale;

    const hit = graphData.nodes.find((n) => {
      const d = Math.hypot(n.x - mouseX, n.y - mouseY);
      return d <= n.radius + 6;
    });

    setHoveredNode(hit || null);
  };

  const handleMouseUp = () => {
    isDragging.current = false;
  };

  const handleClick = () => {
    if (hasDragged.current) return;
    if (hoveredNode) {
      setFocusedNode(hoveredNode);
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
    setTransform((prev) => ({
      ...prev,
      scale: Math.max(0.4, Math.min(2.5, prev.scale * zoomFactor)),
    }));
  };

  const nodeById = new Map(graphData.nodes.map((n) => [n.id, n]));
  const focusedEdges = focusedNode
    ? graphData.edges.filter(
        (e) =>
          (selectedEdgeType === 'all' || e.relationType === selectedEdgeType) &&
          (e.source === focusedNode.id || e.target === focusedNode.id)
      )
    : [];

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-6xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col h-[85vh]">
        {/* Header */}
        <div className="h-14 px-6 border-b border-slate-800 flex items-center justify-between gap-4 shrink-0 bg-slate-950/60">
          <div className="flex items-center gap-3">
            <div className="p-1.5 bg-indigo-500/10 text-indigo-400 rounded-lg">
              <Share2 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Interactive Graph View</h3>
              <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono">
                <span>{graphData.nodes.length} Düğüm</span>
                <span>·</span>
                <span>{graphData.totalConnections} İlişki</span>
                <span>·</span>
                <span>{graphData.orphanCount} Yetim İçerik</span>
              </div>
            </div>
          </div>

          {/* Category Filter, Depth & Controls */}
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center bg-slate-800 p-0.5 rounded-lg text-xs">
              {(
                [
                  ['all', 'Tümü'],
                  ['web', 'Web'],
                  ['software', 'Yazılım'],
                  ['media', 'Medya'],
                  ['documents', 'Belge'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  onClick={() => setSelectedCategory(key)}
                  className={`px-2.5 py-1 rounded-md transition-colors ${
                    selectedCategory === key
                      ? 'bg-slate-700 text-white font-medium'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <select
              value={selectedEdgeType}
              onChange={(e) => setSelectedEdgeType(e.target.value)}
              className="px-2 py-1 bg-slate-800 border border-slate-700 rounded-lg text-xs text-slate-200"
              title="İlişki türü filtresi"
            >
              <option value="all">Tüm İlişkiler</option>
              <option value="wiki_link">Wiki Bağlantısı</option>
              <option value="shared_tag">Ortak Etiket</option>
              <option value="shared_source">Ortak Kaynak</option>
              <option value="collection_item">Koleksiyon</option>
              <option value="version_of">Sürüm Bağı</option>
              <option value="media_ref">Medya Referansı</option>
            </select>

            {focusedNode && (
              <div className="flex items-center bg-slate-800 p-0.5 rounded-lg text-xs">
                {(['all', 1, 2] as const).map((d) => (
                  <button
                    key={String(d)}
                    onClick={() => setDepthLimit(d)}
                    className={`px-2 py-1 rounded-md transition-colors ${
                      depthLimit === d
                        ? 'bg-sky-600 text-white font-medium'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {d === 'all' ? 'Tüm Ağ' : `Derinlik ${d}`}
                  </button>
                ))}
              </div>
            )}

            <div className="h-4 w-px bg-slate-800 mx-1" />

            <button
              onClick={() => setTransform((prev) => ({ ...prev, scale: prev.scale * 1.2 }))}
              className="p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
              title="Yakınlaştır"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <button
              onClick={() => setTransform((prev) => ({ ...prev, scale: prev.scale * 0.8 }))}
              className="p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
              title="Uzaklaştır"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              onClick={() => {
                setTransform({ x: 0, y: 0, scale: 1 });
                setFocusedNode(null);
                setDepthLimit('all');
              }}
              className="p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
              title="Sıfırla"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors ml-2"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Canvas + Inspector */}
        <div className="flex-1 flex min-h-0 bg-[#090d16] relative overflow-hidden">
          <div className="flex-1 relative overflow-hidden">
            <canvas
              ref={canvasRef}
              width={1000}
              height={650}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onClick={handleClick}
              onWheel={handleWheel}
              className="w-full h-full cursor-grab active:cursor-grabbing block"
            />

            {hoveredNode && (
              <div className="absolute bottom-4 left-6 bg-slate-900/90 border border-slate-700/80 px-3 py-2 rounded-lg text-xs text-white backdrop-blur-xs pointer-events-none">
                <span className="font-semibold block">{hoveredNode.title}</span>
                <span className="text-[11px] text-slate-400 font-mono">
                  {hoveredNode.category} · {hoveredNode.degree} Bağlantı · Seçmek için tıkla
                </span>
              </div>
            )}
          </div>

          {focusedNode && (
            <aside className="w-72 border-l border-slate-800 bg-slate-950/90 p-4 flex flex-col justify-between overflow-y-auto text-xs text-slate-300">
              <div className="space-y-4">
                <div>
                  <span className="text-[10px] font-mono uppercase text-slate-500">
                    {focusedNode.category} · {focusedNode.subCategory}
                  </span>
                  <h4 className="text-sm font-semibold text-white mt-0.5 leading-snug">
                    {focusedNode.title}
                  </h4>
                  <p className="text-[11px] text-slate-400 font-mono mt-1">
                    {focusedNode.degree} bağlantı
                  </p>
                </div>

                {focusedNode.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 text-[11px] font-mono text-slate-400">
                    {focusedNode.tags.slice(0, 6).map((t) => (
                      <span key={t}>#{t}</span>
                    ))}
                  </div>
                )}

                <div className="space-y-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">
                    Bağlı Düğümler ({focusedEdges.length})
                  </span>
                  {focusedEdges.length === 0 ? (
                    <p className="text-[11px] text-slate-500">Bağlantı yok (Yetim içerik).</p>
                  ) : (
                    <div className="space-y-1.5">
                      {focusedEdges.map((edge) => {
                        const otherId = edge.source === focusedNode.id ? edge.target : edge.source;
                        const otherNode = nodeById.get(otherId);
                        return (
                          <button
                            key={edge.id}
                            onClick={() => otherNode && setFocusedNode(otherNode)}
                            className="w-full text-left p-2 rounded-lg bg-slate-900 border border-slate-800 hover:border-sky-500 transition-colors"
                          >
                            <div className="font-medium text-slate-200 truncate">
                              {otherNode?.title || otherId}
                            </div>
                            <div className="text-[10px] text-slate-500 font-mono">
                              {edge.relationType}
                              {edge.label ? ` · ${edge.label}` : ''}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <button
                onClick={() => {
                  const targetItem = items.find((it) => it.id === focusedNode.id);
                  if (targetItem) {
                    onSelectItem(targetItem);
                    onClose();
                  }
                }}
                className="mt-4 w-full py-2 px-3 bg-sky-600 hover:bg-sky-500 text-white rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
              >
                <span>Detay Panelinde Aç</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
};
