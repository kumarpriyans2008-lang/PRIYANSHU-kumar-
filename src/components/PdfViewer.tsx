import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import * as pdfjsLib from 'pdfjs-dist';
import {
  ArrowLeft,
  ChevronsUpDown,
  Download,
  Eraser,
  Hand,
  Highlighter,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Moon,
  MoreHorizontal,
  PenTool,
  Redo2,
  Sun,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import type {
  AnnotationItem,
  NormalizedPoint,
  NormalizedRect,
  NoteFileItem,
  ToolMode,
} from '../types';
import { buildAnnotatedPdfBytes, triggerBlobDownload } from '../services/pdfExport';
import { sanitizeId } from '../services/offlineDb';
import { AiSparkIcon, StudyBuddy, type PageContext } from './StudyBuddy';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

interface PdfViewerProps {
  file: NoteFileItem;
  pdfBuffer: ArrayBuffer;
  annotations: AnnotationItem[];
  previewOnly?: boolean;
  viewerLabel?: string;
  initialTool?: ToolMode;
  isDarkTheme: boolean;
  onClose: () => void;
  onAddAnnotation: (ann: AnnotationItem) => Promise<void>;
  onUpdateAnnotation: (ann: AnnotationItem) => Promise<void>;
  onDeleteAnnotation: (id: string) => Promise<void>;
  onOpenWith: (file: NoteFileItem) => void;
  onExportReady?: (filename: string, bytes: Uint8Array) => void;
}

const PEN_COLORS = [
  { id: 'yellow', hex: '#FACC15', label: 'Yellow' },
  { id: 'sky', hex: '#38BDF8', label: 'Sky Blue' },
  { id: 'rose', hex: '#FB7185', label: 'Rose' },
  { id: 'emerald', hex: '#34D399', label: 'Green' },
  { id: 'ink', hex: '#1E293B', label: 'Dark Ink' },
];

const STROKE_WIDTHS = [2, 4, 8];

const MIN_ZOOM = 1;
const MAX_ZOOM = 5;
const EMPTY_ANNOTATIONS: AnnotationItem[] = [];

const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

function isMobileViewport() {
  return typeof window !== 'undefined' && window.innerWidth < 768;
}

const PDF_LAYOUT_KEY = 'notes-pdf-layout';
type PdfLayoutMode = 'vertical' | 'horizontal';

function loadPdfLayout(): PdfLayoutMode {
  try {
    return localStorage.getItem(PDF_LAYOUT_KEY) === 'horizontal' ? 'horizontal' : 'vertical';
  } catch {
    return 'vertical';
  }
}

function fitScaleFor(availWidth: number, naturalWidth: number) {
  return Math.min(2.6, Math.max(0.15, availWidth / naturalWidth));
}

function pickDpr(cssWidth: number, cssHeight: number, forceOne = false) {
  if (forceOne) return 1;
  const mobile = isMobileViewport();
  const maxDpr = mobile ? 1.75 : 2;
  const maxPixels = mobile ? 4_500_000 : 12_000_000;
  let dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  const pixels = cssWidth * cssHeight * dpr * dpr;
  if (pixels > maxPixels) dpr = Math.sqrt(maxPixels / Math.max(1, cssWidth * cssHeight));
  return Math.max(0.75, dpr);
}

interface RenderJob {
  id: number;
  pageNumber: number;
  cancelled: boolean;
  run: () => Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

/**
 * Limits concurrent PDF.js rasterisations and always renders the page closest
 * to the reader's current viewport first so fast scrolling feels instant.
 */
class PdfRenderQueue {
  private queue: RenderJob[] = [];
  private activeCount = 0;
  private nextId = 1;
  private readonly maxConcurrent: number;
  private readonly getCurrentPage: () => number;

  constructor(maxConcurrent: number, getCurrentPage: () => number) {
    this.maxConcurrent = maxConcurrent;
    this.getCurrentPage = getCurrentPage;
  }

  enqueue(pageNumber: number, run: () => Promise<void>) {
    let job!: RenderJob;
    const promise = new Promise<void>((resolve, reject) => {
      job = { id: this.nextId++, pageNumber, cancelled: false, run, resolve, reject };
    });
    this.queue.push(job);
    this.pump();
    return {
      promise,
      cancel: () => {
        job.cancelled = true;
        const idx = this.queue.indexOf(job);
        if (idx >= 0) {
          this.queue.splice(idx, 1);
          job.resolve();
        }
      },
    };
  }

  private pump() {
    while (this.activeCount < this.maxConcurrent && this.queue.length > 0) {
      const target = this.getCurrentPage();
      let bestIdx = 0;
      let bestDist = Math.abs(this.queue[0].pageNumber - target);
      for (let i = 1; i < this.queue.length; i++) {
        const d = Math.abs(this.queue[i].pageNumber - target);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      const [job] = this.queue.splice(bestIdx, 1);
      if (job.cancelled) {
        job.resolve();
        continue;
      }
      this.activeCount += 1;
      job
        .run()
        .then(job.resolve, job.reject)
        .finally(() => {
          this.activeCount -= 1;
          this.pump();
        });
    }
  }
}

interface PageViewProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  renderQueue: PdfRenderQueue;
  pageNumber: number;
  initialActive: boolean;
  scrollRoot: HTMLElement;
  availWidth: number;
  availHeight?: number;
  layoutMode: PdfLayoutMode;
  /** Zoom used for layout (changes instantly while zooming). */
  zoom: number;
  /** Zoom used for rasterising (debounced so rapid zooming does not re-render every step). */
  renderZoom: number;
  defaultSize: { w: number; h: number };
  nightPaper: boolean;
  tool: ToolMode;
  color: string;
  strokeWidth: number;
  annotations: AnnotationItem[];
  fileId: string;
  onCommitAnnotation: (ann: AnnotationItem) => void;
  onDeleteAnnotation: (id: string) => void;
  onSelectNote: (ann: AnnotationItem) => void;
  onCreateNoteAt: (pageNumber: number, pt: NormalizedPoint) => void;
}

const PdfPageViewInner: React.FC<PageViewProps> = ({
  pdfDoc,
  renderQueue,
  pageNumber,
  initialActive,
  scrollRoot,
  availWidth,
  availHeight,
  layoutMode,
  zoom,
  renderZoom,
  defaultSize,
  nightPaper,
  tool,
  color,
  strokeWidth,
  annotations,
  fileId,
  onCommitAnnotation,
  onDeleteAnnotation,
  onSelectNote,
  onCreateNoteAt,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const pdfCanvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const inkCanvasRef = useRef<HTMLCanvasElement>(null);
  const pageProxyRef = useRef<pdfjsLib.PDFPageProxy | null>(null);
  const hasRenderedRef = useRef(false);
  const lastRenderKeyRef = useRef('');

  // Natural (scale 1) page size. Starts from page 1's size so the whole document can be laid out
  // instantly without loading every page; corrected when the page itself is first loaded.
  const [natural, setNatural] = useState(defaultSize);
  // A page is "active" while it is near the viewport. Inactive pages free their canvases & decoded RAM.
  const [active, setActive] = useState(initialActive);
  const [rendered, setRendered] = useState(false);
  const [renderFailed, setRenderFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  const isHoriz = layoutMode === 'horizontal';
  // Keep vertical slide stack cleanly fitted across the full landscape width (no cramped side margins)
  const fit = fitScaleFor(availWidth, natural.w);
  const layoutScale = fit * zoom;
  const renderScale = fit * renderZoom;
  const layoutW = natural.w * layoutScale;
  const layoutH = natural.h * layoutScale;
  const renderW = natural.w * renderScale;
  const renderH = natural.h * renderScale;

  const drawingRef = useRef<{
    active: boolean;
    pointerId: number | null;
    points: NormalizedPoint[];
  }>({ active: false, pointerId: null, points: [] });

  // Activate pages near the viewport (root MUST be the scroll container so rootMargin works properly).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const nearObserver = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last?.isIntersecting) setActive(true);
      },
      { root: scrollRoot, rootMargin: '850px 0px' }
    );
    const farObserver = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last && !last.isIntersecting) setActive(false);
      },
      { root: scrollRoot, rootMargin: '2600px 0px' }
    );
    nearObserver.observe(el);
    farObserver.observe(el);
    return () => {
      nearObserver.disconnect();
      farObserver.disconnect();
    };
  }, [scrollRoot]);

  // Rasterise through the priority queue. Uses direct canvas rendering on initial paint (zero double
  // allocation) and a detached buffer only when refreshing an already-rendered page (zoom).
  useEffect(() => {
    const canvas = pdfCanvasRef.current;
    if (!canvas) return;

    if (!active) {
      if (canvas.width > 1 || hasRenderedRef.current) {
        canvas.width = 0;
        canvas.height = 0;
        hasRenderedRef.current = false;
        lastRenderKeyRef.current = '';
        setRendered(false);
        setRenderFailed(false);
      }
      if (pageProxyRef.current) {
        try {
          pageProxyRef.current.cleanup();
        } catch {
          // ignore
        }
      }
      return;
    }

    const renderKey = `${Math.round(availWidth)}_${renderZoom.toFixed(2)}_${retryToken}`;
    if (hasRenderedRef.current && lastRenderKeyRef.current === renderKey) {
      return;
    }

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    setRenderFailed(false);

    const drawPage = async (forceLowDpr: boolean) => {
      const page = pageProxyRef.current ?? (await pdfDoc.getPage(pageNumber));
      pageProxyRef.current = page;
      if (cancelled) return;

      const base = page.getViewport({ scale: 1 });
      setNatural((prev) =>
        Math.abs(prev.w - base.width) > 2 || Math.abs(prev.h - base.height) > 2
          ? { w: base.width, h: base.height }
          : prev
      );

      const cssScale = fitScaleFor(availWidth, base.width) * renderZoom;
      const dpr = pickDpr(base.width * cssScale, base.height * cssScale, forceLowDpr);
      const viewport = page.getViewport({ scale: cssScale * dpr });
      const pxW = Math.max(1, Math.floor(viewport.width));
      const pxH = Math.max(1, Math.floor(viewport.height));

      const target = pdfCanvasRef.current;
      if (!target || cancelled) return;

      if (!hasRenderedRef.current) {
        // First paint: render straight into the visible canvas (fast, half the RAM)
        target.width = pxW;
        target.height = pxH;
        renderTask = page.render({ canvas: target, viewport });
        await renderTask.promise;
        if (cancelled) return;
      } else {
        // Re-render after zoom: double-buffer so the existing crisp page never flashes blank
        const off = document.createElement('canvas');
        off.width = pxW;
        off.height = pxH;
        try {
          renderTask = page.render({ canvas: off, viewport });
          await renderTask.promise;
          if (cancelled) return;
          const t = pdfCanvasRef.current;
          const tCtx = t?.getContext('2d');
          if (!t || !tCtx) return;
          t.width = pxW;
          t.height = pxH;
          tCtx.drawImage(off, 0, 0);
        } finally {
          off.width = 0;
          off.height = 0;
        }
      }

      hasRenderedRef.current = true;
      lastRenderKeyRef.current = renderKey;
      setRendered(true);
    };

    const handle = renderQueue.enqueue(pageNumber, async () => {
      if (cancelled) return;
      try {
        await drawPage(false);
      } catch (err) {
        if (cancelled) return;
        const name = (err as { name?: string } | null)?.name;
        if (name === 'RenderingCancelledException') return;
        // Retry once at 1× DPR in case mobile GPU/memory rejected the high-DPR canvas
        try {
          await drawPage(true);
        } catch (retryErr) {
          if (cancelled) return;
          const retryName = (retryErr as { name?: string } | null)?.name;
          if (retryName === 'RenderingCancelledException') return;
          console.error(`[PdfViewer] Failed rendering page ${pageNumber}:`, retryErr);
          setRenderFailed(true);
        }
      }
    });

    return () => {
      cancelled = true;
      handle.cancel();
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [pdfDoc, renderQueue, pageNumber, availWidth, availHeight, isHoriz, renderZoom, active, retryToken]);

  // Selectable text layer is only needed for the "Highlight" tool, so it is only built then.
  const wantText = tool === 'text-highlight';
  useEffect(() => {
    const textDiv = textLayerRef.current;
    if (!textDiv) return;
    if (!active || !wantText) {
      if (textDiv.firstChild) textDiv.textContent = '';
      return;
    }

    let cancelled = false;
    (async () => {
      const page = await pdfDoc.getPage(pageNumber);
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const computedScale = fitScaleFor(availWidth, base.width) * renderZoom;
      const viewport = page.getViewport({ scale: computedScale });
      const textContent = await page.getTextContent();
      if (cancelled) return;

      const frag = document.createDocumentFragment();
      for (const item of textContent.items) {
        if (!('str' in item) || !item.str) continue;
        const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
        const fontHeight = Math.hypot(tx[2], tx[3]);
        const span = document.createElement('span');
        span.textContent = item.str;
        span.style.left = `${tx[4]}px`;
        span.style.top = `${tx[5] - fontHeight}px`;
        span.style.fontSize = `${fontHeight}px`;
        span.style.fontFamily = 'sans-serif';
        const angle = Math.atan2(tx[1], tx[0]);
        if (Math.abs(angle) > 0.001) {
          span.style.transform = `rotate(${angle}rad)`;
        }
        if (item.width > 0) {
          span.style.width = `${item.width * computedScale}px`;
          span.style.display = 'inline-block';
        }
        frag.appendChild(span);
      }
      textDiv.textContent = '';
      textDiv.appendChild(frag);
    })().catch(() => {
      // ignore
    });

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, availWidth, availHeight, isHoriz, renderZoom, active, wantText]);

  const isInkInteractive =
    tool === 'pen' || tool === 'highlighter' || tool === 'eraser' || tool === 'note';
  const needsInk = active && (annotations.length > 0 || isInkInteractive);
  const drawSettingsRef = useRef({ tool, color, strokeWidth });
  drawSettingsRef.current = { tool, color, strokeWidth };

  // Draw persisted strokes + highlights on inkCanvas (does not re-run when only tool/color changes)
  const redrawInkCanvas = useCallback(
    (livePoints?: NormalizedPoint[]) => {
      const canvas = inkCanvasRef.current;
      if (!canvas) return;

      if (!needsInk) {
        if (canvas.width > 1) {
          canvas.width = 0;
          canvas.height = 0;
        }
        return;
      }

      const dpr = pickDpr(renderW, renderH);
      const pxW = Math.max(1, Math.floor(renderW * dpr));
      const pxH = Math.max(1, Math.floor(renderH * dpr));
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, renderW, renderH);

      const drawStroke = (
        pts: NormalizedPoint[],
        strokeColor: string,
        widthVal: number,
        alpha: number
      ) => {
        if (pts.length === 0) return;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = strokeColor;
        ctx.fillStyle = strokeColor;
        ctx.lineWidth = Math.max(1.2, widthVal * Math.max(0.55, renderScale));
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (pts.length === 1) {
          ctx.beginPath();
          ctx.arc(
            pts[0].x * renderW,
            pts[0].y * renderH,
            Math.max(1, (widthVal * Math.max(0.55, renderScale)) / 2),
            0,
            Math.PI * 2
          );
          ctx.fill();
          ctx.restore();
          return;
        }

        ctx.beginPath();
        ctx.moveTo(pts[0].x * renderW, pts[0].y * renderH);
        for (let i = 1; i < pts.length - 1; i++) {
          const xc = ((pts[i].x + pts[i + 1].x) / 2) * renderW;
          const yc = ((pts[i].y + pts[i + 1].y) / 2) * renderH;
          ctx.quadraticCurveTo(pts[i].x * renderW, pts[i].y * renderH, xc, yc);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last.x * renderW, last.y * renderH);
        ctx.stroke();
        ctx.restore();
      };

      for (const ann of annotations) {
        if (ann.kind === 'text-highlight') {
          ctx.save();
          ctx.globalAlpha = 0.36;
          ctx.fillStyle = ann.color;
          for (const r of ann.rects) {
            ctx.fillRect(r.x * renderW, r.y * renderH, r.w * renderW, r.h * renderH);
          }
          ctx.restore();
        } else if (ann.kind === 'pen' || ann.kind === 'highlighter') {
          drawStroke(ann.points, ann.color, ann.strokeWidth, ann.opacity);
        }
      }

      if (livePoints && livePoints.length > 0) {
        const ds = drawSettingsRef.current;
        const isMarker = ds.tool === 'highlighter';
        drawStroke(
          livePoints,
          ds.color,
          isMarker ? Math.max(14, ds.strokeWidth * 3.5) : ds.strokeWidth,
          isMarker ? 0.35 : 0.95
        );
      }
    },
    [annotations, needsInk, renderW, renderH, renderScale]
  );

  useEffect(() => {
    redrawInkCanvas();
  }, [redrawInkCanvas]);

  // Coalesce live-stroke redraws to one per animation frame
  const redrawRef = useRef(redrawInkCanvas);
  redrawRef.current = redrawInkCanvas;
  const rafRef = useRef(0);
  const livePtsRef = useRef<NormalizedPoint[] | undefined>(undefined);
  const scheduleLiveRedraw = (pts: NormalizedPoint[]) => {
    livePtsRef.current = pts;
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      redrawRef.current(livePtsRef.current);
    });
  };
  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    },
    []
  );

  const toNormalized = (clientX: number, clientY: number): NormalizedPoint => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const eraseNearPoint = (pt: NormalizedPoint) => {
    const hitRadius = 0.025;
    for (const ann of annotations) {
      if (ann.kind === 'text-highlight') {
        const hitRect = ann.rects.some(
          (r) =>
            pt.x >= r.x - 0.01 &&
            pt.x <= r.x + r.w + 0.01 &&
            pt.y >= r.y - 0.01 &&
            pt.y <= r.y + r.h + 0.01
        );
        if (hitRect) {
          onDeleteAnnotation(ann.id);
          return;
        }
      } else {
        const hitPt = ann.points.some(
          (p) => Math.hypot(p.x - pt.x, p.y - pt.y) <= hitRadius
        );
        if (hitPt) {
          onDeleteAnnotation(ann.id);
          return;
        }
      }
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (tool === 'hand' || tool === 'text-highlight') return;
    e.preventDefault();

    const pt = toNormalized(e.clientX, e.clientY);
    if (tool === 'note') {
      onCreateNoteAt(pageNumber, pt);
      return;
    }
    if (tool === 'eraser') {
      drawingRef.current = { active: true, pointerId: e.pointerId, points: [] };
      eraseNearPoint(pt);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = {
      active: true,
      pointerId: e.pointerId,
      points: [pt],
    };
    scheduleLiveRedraw([pt]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current.active || drawingRef.current.pointerId !== e.pointerId) return;
    const pt = toNormalized(e.clientX, e.clientY);

    if (tool === 'eraser') {
      eraseNearPoint(pt);
      return;
    }

    const pts = drawingRef.current.points;
    const last = pts[pts.length - 1];
    if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.0025) return;
    if (pts.length >= 490) return; // Bounded to stay well under Firestore 500-point limit

    pts.push(pt);
    scheduleLiveRedraw(pts);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current.active || drawingRef.current.pointerId !== e.pointerId) return;
    const pts = [...drawingRef.current.points];
    drawingRef.current = { active: false, pointerId: null, points: [] };

    if (tool === 'eraser' || pts.length === 0) return;

    const isMarker = tool === 'highlighter';
    const now = Date.now();
    onCommitAnnotation({
      id: sanitizeId('ann'),
      fileId,
      pageNumber,
      kind: isMarker ? 'highlighter' : 'pen',
      color,
      strokeWidth: isMarker ? Math.max(14, strokeWidth * 3.5) : strokeWidth,
      opacity: isMarker ? 0.35 : 0.95,
      points: pts,
      rects: [],
      noteText: '',
      createdAtMs: now,
      updatedAtMs: now,
      synced: false,
    });
  };

  // Handle text selection highlighting when tool === 'text-highlight'
  const handleTextMouseUp = () => {
    if (tool !== 'text-highlight') return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !containerRef.current) return;

    const containerRect = containerRef.current.getBoundingClientRect();
    const range = sel.getRangeAt(0);
    const clientRects = Array.from(range.getClientRects());
    const normalizedRects: NormalizedRect[] = [];

    for (const r of clientRects) {
      if (r.width < 2 || r.height < 2) continue;
      if (
        r.right < containerRect.left ||
        r.left > containerRect.right ||
        r.bottom < containerRect.top ||
        r.top > containerRect.bottom
      ) {
        continue;
      }
      normalizedRects.push({
        x: Math.max(0, (r.left - containerRect.left) / containerRect.width),
        y: Math.max(0, (r.top - containerRect.top) / containerRect.height),
        w: Math.min(1, r.width / containerRect.width),
        h: Math.min(1, r.height / containerRect.height),
      });
    }

    if (normalizedRects.length > 0) {
      const selectedText = sel.toString().trim().slice(0, 240);
      const now = Date.now();
      onCommitAnnotation({
        id: sanitizeId('hl'),
        fileId,
        pageNumber,
        kind: 'text-highlight',
        color,
        strokeWidth: 0,
        opacity: 0.36,
        points: [],
        rects: normalizedRects.slice(0, 50),
        noteText: selectedText,
        createdAtMs: now,
        updatedAtMs: now,
        synced: false,
      });
      sel.removeAllRanges();
    }
  };

  const notePins = annotations.filter((a) => a.kind === 'note' && a.points.length > 0);
  const textScale = renderScale > 0 ? layoutScale / renderScale : 1;

  return (
    <div
      ref={containerRef}
      data-page={pageNumber}
      onMouseUp={handleTextMouseUp}
      onTouchEnd={handleTextMouseUp}
      className={`relative mx-auto shadow-xl rounded-sm overflow-hidden select-none transition-colors duration-150 ${
        isHoriz ? 'my-2 sm:my-3' : 'my-3 sm:my-4'
      } ${
        rendered
          ? nightPaper
            ? 'bg-[#121216]'
            : 'bg-white'
          : 'bg-[#111115] border border-zinc-800/70'
      }`}
      style={{ width: layoutW, height: layoutH, contain: 'layout style paint' }}
    >
      {!rendered && !renderFailed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 pointer-events-none">
          <div className="w-5 h-5 rounded-full border-2 border-zinc-700 border-t-sky-500 animate-spin" />
          <span className="text-[11px] text-zinc-500 tabular-nums">Page {pageNumber}</span>
        </div>
      )}

      {renderFailed && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-[#141418] p-4 text-center">
          <span className="text-xs text-zinc-400">Could not load page {pageNumber}</span>
          <button
            type="button"
            onClick={() => setRetryToken((t) => t + 1)}
            className="px-3 py-1.5 rounded-lg bg-sky-500 text-white text-xs font-medium hover:bg-sky-600"
          >
            Tap to retry
          </button>
        </div>
      )}

      <canvas
        ref={pdfCanvasRef}
        className={`block w-full h-full transition-opacity duration-150 ${
          rendered ? 'opacity-100' : 'opacity-0'
        } ${nightPaper ? 'invert-[0.91] hue-rotate-180 contrast-[0.95]' : ''}`}
      />

      <div
        ref={textLayerRef}
        className={`pdf-text-layer ${
          tool === 'text-highlight' ? 'pointer-events-auto z-20' : 'pointer-events-none z-10'
        }`}
        style={{
          width: renderW,
          height: renderH,
          transform: Math.abs(textScale - 1) > 0.001 ? `scale(${textScale})` : undefined,
          transformOrigin: '0 0',
        }}
      />

      <canvas
        ref={inkCanvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`absolute inset-0 w-full h-full ${
          isInkInteractive ? 'z-30 touch-none cursor-crosshair' : 'z-10 pointer-events-none'
        }`}
      />

      {/* Note Pins */}
      {notePins.map((note) => (
        <button
          key={note.id}
          type="button"
          onClick={() => onSelectNote(note)}
          title={note.noteText || 'Note'}
          style={{
            left: `${note.points[0].x * 100}%`,
            top: `${note.points[0].y * 100}%`,
          }}
          className="absolute z-40 -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-amber-400 text-slate-950 shadow-md flex items-center justify-center hover:scale-110 transition-transform ring-2 ring-white"
        >
          <MessageSquarePlus className="w-4 h-4" />
        </button>
      ))}
    </div>
  );
};

const PdfPageView = React.memo(PdfPageViewInner);

export const PdfViewer: React.FC<PdfViewerProps> = ({
  file,
  pdfBuffer,
  annotations,
  previewOnly = false,
  viewerLabel,
  initialTool = 'hand',
  onClose,
  onAddAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onOpenWith,
  onExportReady,
}) => {
  const viewportRef = useRef<HTMLElement | null>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const [scrollRoot, setScrollRoot] = useState<HTMLElement | null>(null);
  const setViewportEl = useCallback((el: HTMLElement | null) => {
    viewportRef.current = el;
    setScrollRoot(el);
  }, []);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(file.pageCount || 1);
  const [defaultSize, setDefaultSize] = useState({ w: 595, h: 842 });
  const [zoomMultiplier, setZoomMultiplier] = useState(1);
  const [renderZoom, setRenderZoom] = useState(1);
  const zoomRef = useRef(1);
  const [currentPage, setCurrentPage] = useState(1);
  const currentPageRef = useRef(1);
  currentPageRef.current = currentPage;
  const [pageInput, setPageInput] = useState<string | null>(null);
  const [availWidth, setAvailWidth] = useState(() =>
    typeof window !== 'undefined'
      ? Math.max(280, window.innerWidth - (window.innerWidth < 640 ? 12 : 32))
      : 720
  );
  const [availHeight, setAvailHeight] = useState(() =>
    typeof window !== 'undefined' ? Math.max(260, window.innerHeight - 165) : 640
  );
  const [layoutMode, setLayoutMode] = useState<PdfLayoutMode>(loadPdfLayout);
  const isHorizontal = layoutMode === 'horizontal';
  const [chromeVisible, setChromeVisible] = useState(() => loadPdfLayout() !== 'horizontal');
  const [scrollFrac, setScrollFrac] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [aiOpenSignal, setAiOpenSignal] = useState(0);
  const [railVisible, setRailVisible] = useState(true);
  const railTimerRef = useRef(0);
  const wakeRail = useCallback(() => {
    setRailVisible(true);
    window.clearTimeout(railTimerRef.current);
    railTimerRef.current = window.setTimeout(() => {
      setRailVisible(false);
    }, 3500);
  }, []);
  useEffect(() => {
    wakeRail();
    return () => window.clearTimeout(railTimerRef.current);
  }, [wakeRail, isHorizontal, currentPage, chromeVisible]);
  const triggerAi = useCallback(() => {
    setAiOpenSignal((n) => n + 1);
    wakeRail();
  }, [wakeRail]);
  const layoutModeRef = useRef<PdfLayoutMode>(layoutMode);
  layoutModeRef.current = layoutMode;
  const [tool, setTool] = useState<ToolMode>(previewOnly ? 'hand' : initialTool);
  const [color, setColor] = useState('#FACC15');
  const [strokeWidth, setStrokeWidth] = useState(4);
  const [nightPaper, setNightPaper] = useState(false);
  const [undoStack, setUndoStack] = useState<AnnotationItem[]>([]);
  const [redoStack, setRedoStack] = useState<AnnotationItem[]>([]);
  const [exporting, setExporting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const lastPageKey = `notes-pdf-lastpage:${file.id}`;
  const initialPage = useMemo(() => {
    try {
      const saved = parseInt(localStorage.getItem(lastPageKey) || '1', 10) || 1;
      return Math.max(1, saved);
    } catch {
      return 1;
    }
  }, [lastPageKey]);

  const renderQueue = useMemo(
    () => new PdfRenderQueue(isMobileViewport() ? 1 : 2, () => currentPageRef.current),
    // Recreate queue per loaded document so cancelled/stale jobs never carry across files
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pdfDoc]
  );

  // Margin note modal state
  const [draftNote, setDraftNote] = useState<{
    existing?: AnnotationItem;
    pageNumber: number;
    point: NormalizedPoint;
    text: string;
  } | null>(null);

  // Latest props in a ref so callbacks passed to memoised pages stay referentially stable
  const latest = useRef({ onAddAnnotation, onDeleteAnnotation });
  latest.current = { onAddAnnotation, onDeleteAnnotation };

  // Group annotations per page and keep each page's array identity stable unless its contents change,
  // so unrelated pages never re-render or redraw when one annotation changes.
  const pageAnnCache = useRef(new Map<number, AnnotationItem[]>());
  const annotationsByPage = useMemo(() => {
    const grouped = new Map<number, AnnotationItem[]>();
    for (const a of annotations) {
      const list = grouped.get(a.pageNumber);
      if (list) list.push(a);
      else grouped.set(a.pageNumber, [a]);
    }
    const prev = pageAnnCache.current;
    const next = new Map<number, AnnotationItem[]>();
    for (const [page, list] of grouped) {
      const old = prev.get(page);
      next.set(
        page,
        old && old.length === list.length && old.every((x, i) => x === list[i]) ? old : list
      );
    }
    pageAnnCache.current = next;
    return next;
  }, [annotations]);

  // Measure container width so slides fill almost edge-to-edge in landscape fullscreen mode
  useEffect(() => {
    const el = scrollRoot;
    if (!el) return;
    const updateSize = () => {
      const horiz = layoutModeRef.current === 'horizontal';
      const horizontalPadding = horiz
        ? Math.max(132, Math.round(el.clientWidth * 0.16))
        : window.innerWidth < 640
          ? 20
          : 48;
      const cap = horiz ? 1600 : 1040;
      const w = Math.min(cap, Math.max(240, el.clientWidth - horizontalPadding));
      const h = Math.max(240, el.clientHeight - 40);
      setAvailWidth((prev) => (Math.abs(prev - w) < 4 ? prev : w));
      setAvailHeight((prev) => (Math.abs(prev - h) < 4 ? prev : h));
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollRoot, isHorizontal]);

  // Load the document. Only page 1 is touched up front (for the placeholder size); the rest load on demand.
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    setPdfDoc(null);
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(pdfBuffer.slice(0)),
      enableXfa: false,
    });
    (async () => {
      try {
        const doc = await loadingTask.promise;
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }
        const first = await doc.getPage(1);
        if (cancelled) return;
        const vp = first.getViewport({ scale: 1 });
        setDefaultSize({ w: vp.width, h: vp.height });
        setNumPages(doc.numPages);
        setPdfDoc(doc);
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Unable to parse PDF file.');
        }
      }
    })();

    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [pdfBuffer]);

  // Debounce rasterisation while the user is zooming; layout still follows the zoom instantly
  useEffect(() => {
    const t = window.setTimeout(() => setRenderZoom(zoomMultiplier), 140);
    return () => window.clearTimeout(t);
  }, [zoomMultiplier]);

  /** Index of the page whose box contains clientY (binary search; pages are in document order). */
  const findPageIndexAtClientY = useCallback((clientY: number) => {
    const wrap = pagesRef.current;
    if (!wrap || wrap.children.length === 0) return 0;
    let lo = 0;
    let hi = wrap.children.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if ((wrap.children[mid] as HTMLElement).getBoundingClientRect().top <= clientY) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }, []);

  /** Index of the page whose box contains clientX (binary search for horizontal mode). */
  const findPageIndexAtClientX = useCallback((clientX: number) => {
    const wrap = pagesRef.current;
    if (!wrap || wrap.children.length === 0) return 0;
    let lo = 0;
    let hi = wrap.children.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if ((wrap.children[mid] as HTMLElement).getBoundingClientRect().left <= clientX) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }, []);

  // Zoom around a point, keeping the content under it in place
  const pendingAnchorRef = useRef<{
    idx: number;
    frac: number;
    xFracInPage: number;
    cx: number;
    cy: number;
    xFrac: number;
  } | null>(null);

  const applyZoom = useCallback(
    (next: number, anchor?: { x: number; y: number }, sync = false) => {
      const clamped = clampZoom(next);
      if (Math.abs(clamped - zoomRef.current) < 0.001) return;
      const root = viewportRef.current;
      const wrap = pagesRef.current;
      if (root && wrap && wrap.children.length > 0) {
        const rr = root.getBoundingClientRect();
        const cx = anchor?.x ?? root.clientWidth / 2;
        const cy = anchor?.y ?? root.clientHeight / 2;
        const idx =
          layoutModeRef.current === 'horizontal'
            ? findPageIndexAtClientX(rr.left + cx)
            : findPageIndexAtClientY(rr.top + cy);
        const r = (wrap.children[idx] as HTMLElement).getBoundingClientRect();
        pendingAnchorRef.current = {
          idx,
          frac: (rr.top + cy - r.top) / Math.max(1, r.height),
          xFracInPage: (rr.left + cx - r.left) / Math.max(1, r.width),
          cx,
          cy,
          xFrac: (root.scrollLeft + cx) / Math.max(1, root.scrollWidth),
        };
      }
      zoomRef.current = clamped;
      if (sync) flushSync(() => setZoomMultiplier(clamped));
      else setZoomMultiplier(clamped);
    },
    [findPageIndexAtClientX, findPageIndexAtClientY]
  );

  useLayoutEffect(() => {
    const a = pendingAnchorRef.current;
    const root = viewportRef.current;
    const wrap = pagesRef.current;
    if (!a || !root || !wrap) return;
    pendingAnchorRef.current = null;
    const el = wrap.children[a.idx] as HTMLElement | undefined;
    if (!el) return;
    const rr = root.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    root.scrollTop = r.top - rr.top + root.scrollTop + a.frac * r.height - a.cy;
    if (layoutModeRef.current === 'horizontal') {
      root.scrollLeft = r.left - rr.left + root.scrollLeft + a.xFracInPage * r.width - a.cx;
    } else {
      root.scrollLeft = a.xFrac * root.scrollWidth - a.cx;
    }
  }, [zoomMultiplier]);

  // Page indicator + remember reading position + update right-edge scrubber thumb
  const scrollRafRef = useRef(0);
  const saveTimerRef = useRef(0);
  const handleScroll = useCallback(() => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const root = viewportRef.current;
      if (!root) return;
      const rr = root.getBoundingClientRect();
      const page = findPageIndexAtClientY(rr.top + Math.min(root.clientHeight * 0.35, 220)) + 1;
      setCurrentPage(page);
      const maxScroll = Math.max(1, root.scrollHeight - root.clientHeight);
      setScrollFrac(Math.min(1, Math.max(0, root.scrollTop / maxScroll)));
      wakeRail();
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        try {
          localStorage.setItem(lastPageKey, String(page));
        } catch {
          // storage unavailable
        }
      }, 500);
    });
  }, [findPageIndexAtClientY, lastPageKey, wakeRail]);

  useEffect(
    () => () => {
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
      window.clearTimeout(saveTimerRef.current);
    },
    []
  );

  const goToPage = useCallback((n: number, smooth = false) => {
    const root = viewportRef.current;
    const wrap = pagesRef.current;
    if (!root || !wrap || wrap.children.length === 0) return;
    const idx = Math.min(wrap.children.length, Math.max(1, Math.round(n))) - 1;
    const rr = root.getBoundingClientRect();
    const r = (wrap.children[idx] as HTMLElement).getBoundingClientRect();
    const targetTop = Math.max(0, root.scrollTop + (r.top - rr.top) - 8);
    root.scrollTo({ top: targetTop, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  const enterLandscapeLock = useCallback(() => {
    try {
      const el = document.documentElement;
      if (!document.fullscreenElement && el.requestFullscreen) {
        void el.requestFullscreen().then(() => {
          (screen.orientation as any)?.lock?.('landscape')?.catch(() => {});
        }).catch(() => {});
      } else {
        (screen.orientation as any)?.lock?.('landscape')?.catch(() => {});
      }
    } catch {
      // ignore unsupported browsers
    }
  }, []);

  const exitLandscapeLock = useCallback(() => {
    try {
      (screen.orientation as any)?.unlock?.();
      if (document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => {});
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (isHorizontal) {
      enterLandscapeLock();
    }
    return () => {
      exitLandscapeLock();
    };
  }, [isHorizontal, enterLandscapeLock, exitLandscapeLock]);

  const toggleLayoutMode = useCallback(() => {
    const targetPage = currentPageRef.current;
    setLayoutMode((prev) => {
      const next: PdfLayoutMode = prev === 'horizontal' ? 'vertical' : 'horizontal';
      layoutModeRef.current = next;
      setChromeVisible(next !== 'horizontal');
      try {
        localStorage.setItem(PDF_LAYOUT_KEY, next);
      } catch {
        // ignore storage errors
      }
      if (next === 'horizontal') enterLandscapeLock();
      else exitLandscapeLock();
      requestAnimationFrame(() => {
        requestAnimationFrame(() => goToPage(targetPage, false));
      });
      return next;
    });
  }, [enterLandscapeLock, exitLandscapeLock, goToPage]);

  // Right-edge draggable scroll handle (slim edge thumb inside dark margin)
  const handleScrubPointer = useCallback((clientY: number) => {
    const root = viewportRef.current;
    if (!root) return;
    const trackTop = 88;
    const trackBottom = window.innerHeight - 88;
    const frac = Math.min(1, Math.max(0, (clientY - trackTop) / Math.max(1, trackBottom - trackTop)));
    setScrollFrac(frac);
    const maxScroll = Math.max(0, root.scrollHeight - root.clientHeight);
    root.scrollTop = frac * maxScroll;
  }, []);

  // Resume where the reader left off (once per opened document)
  useLayoutEffect(() => {
    if (!pdfDoc || !scrollRoot) return;
    let saved = 1;
    try {
      saved = parseInt(localStorage.getItem(lastPageKey) || '1', 10) || 1;
    } catch {
      // ignore
    }
    if (saved > 1 && saved <= pdfDoc.numPages) {
      goToPage(saved);
      setCurrentPage(saved);
    }
  }, [pdfDoc, scrollRoot]);

  // Real, silky 60fps two-finger pinch-to-zoom with midpoint pan + zero-snap flushSync commit
  const canGesture = tool === 'hand';
  useEffect(() => {
    const el = scrollRoot;
    const wrap = pagesRef.current;
    if (!el || !wrap || !pdfDoc) return;

    let active = false;
    let startDist = 1;
    let startZoom = 1;
    let startMid = { x: 0, y: 0 };
    let curMid = { x: 0, y: 0 };
    let liveFactor = 1;

    const dist = (t: TouchList) =>
      Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const midpoint = (t: TouchList, rr: DOMRect) => ({
      x: (t[0].clientX + t[1].clientX) / 2 - rr.left,
      y: (t[0].clientY + t[1].clientY) / 2 - rr.top,
    });

    const resetTransform = () => {
      wrap.style.transform = '';
      wrap.style.transformOrigin = '';
      wrap.style.willChange = '';
    };

    const onTouchStart = (e: TouchEvent) => {
      if (!canGesture || e.touches.length !== 2) return;
      e.preventDefault();
      active = true;
      const rr = el.getBoundingClientRect();
      startDist = Math.max(12, dist(e.touches));
      startZoom = zoomRef.current;
      liveFactor = 1;
      startMid = midpoint(e.touches, rr);
      curMid = startMid;
      wrap.style.transformOrigin = `${startMid.x + el.scrollLeft - wrap.offsetLeft}px ${
        startMid.y + el.scrollTop - wrap.offsetTop
      }px`;
      wrap.style.willChange = 'transform';
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!active || e.touches.length !== 2) return;
      e.preventDefault();
      const rr = el.getBoundingClientRect();
      const newZoom = clampZoom(startZoom * (dist(e.touches) / startDist));
      liveFactor = newZoom / startZoom;
      curMid = midpoint(e.touches, rr);
      const panX = curMid.x - startMid.x;
      const panY = curMid.y - startMid.y;
      wrap.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${liveFactor})`;
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!active || e.touches.length >= 2) return;
      active = false;
      const finalZoom = clampZoom(startZoom * liveFactor);
      const panX = curMid.x - startMid.x;
      const panY = curMid.y - startMid.y;
      const rr = el.getBoundingClientRect();
      const anchorIdx = findPageIndexAtClientY(rr.top + startMid.y);
      const anchorEl = wrap.children[anchorIdx] as HTMLElement | undefined;
      let anchorFrac = 0;
      let anchorXFrac = 0.5;
      if (anchorEl) {
        const r = anchorEl.getBoundingClientRect();
        anchorFrac = (rr.top + startMid.y - r.top) / Math.max(1, r.height);
        anchorXFrac = (el.scrollLeft + startMid.x) / Math.max(1, el.scrollWidth);
      }
      resetTransform();
      zoomRef.current = finalZoom;
      flushSync(() => setZoomMultiplier(finalZoom));
      if (anchorEl) {
        const r2 = anchorEl.getBoundingClientRect();
        el.scrollTop = r2.top - rr.top + el.scrollTop + anchorFrac * r2.height - (startMid.y + panY);
        el.scrollLeft = anchorXFrac * el.scrollWidth - (startMid.x + panX);
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || !canGesture) return;
      e.preventDefault();
      const rr = el.getBoundingClientRect();
      applyZoom(zoomRef.current * Math.exp(-e.deltaY * 0.01), {
        x: e.clientX - rr.left,
        y: e.clientY - rr.top,
      });
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('wheel', onWheel);
      resetTransform();
    };
  }, [scrollRoot, pdfDoc, canGesture, applyZoom, findPageIndexAtClientY]);

  // Double-tap to zoom in/out; single-tap toggles chrome in Horizontal fullscreen mode
  const lastTapRef = useRef({ t: 0, x: 0, y: 0 });
  const singleTapTimerRef = useRef(0);
  const handleMainClick = (e: React.MouseEvent<HTMLElement>) => {
    if (tool !== 'hand') return;
    if ((e.target as HTMLElement).closest('button, input, a')) return;
    const now = performance.now();
    const last = lastTapRef.current;
    if (now - last.t < 290 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 32) {
      window.clearTimeout(singleTapTimerRef.current);
      lastTapRef.current = { t: 0, x: 0, y: 0 };
      const rr = e.currentTarget.getBoundingClientRect();
      applyZoom(zoomRef.current > 1.15 ? 1 : 2.2, {
        x: e.clientX - rr.left,
        y: e.clientY - rr.top,
      });
    } else {
      lastTapRef.current = { t: now, x: e.clientX, y: e.clientY };
      wakeRail();
      if (isHorizontal) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = window.setTimeout(() => {
          setChromeVisible((v) => !v);
        }, 260);
      }
    }
  };

  // Lets the study buddy "see" the page being read (cached per page for instant follow-up questions)
  const pageCtxCacheRef = useRef<Map<string, string>>(new Map());
  const getPageContext = useCallback(async (): Promise<PageContext | null> => {
    if (!pdfDoc) return null;
    const pageNumber = Math.min(pdfDoc.numPages, Math.max(1, currentPageRef.current));
    const cacheKey = `${file.id}:${pageNumber}`;
    const cached = pageCtxCacheRef.current.get(cacheKey);
    if (cached) return { imageB64: cached, pageNumber };

    const page = await pdfDoc.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(1.6, 768 / base.width) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, viewport }).promise;
      const dataUrl = canvas.toDataURL('image/jpeg', 0.62);
      const imageB64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      // Keep only a few recent pages in memory
      if (pageCtxCacheRef.current.size >= 5) {
        const firstKey = pageCtxCacheRef.current.keys().next().value;
        if (firstKey) pageCtxCacheRef.current.delete(firstKey);
      }
      pageCtxCacheRef.current.set(cacheKey, imageB64);
      return { imageB64, pageNumber };
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }, [pdfDoc, file.id]);

  const handleCommitAnnotation = useCallback(async (ann: AnnotationItem) => {
    setUndoStack((prev) => [...prev.slice(-24), ann]);
    setRedoStack([]);
    await latest.current.onAddAnnotation(ann);
  }, []);

  const handleDeleteFromPage = useCallback((id: string) => {
    void latest.current.onDeleteAnnotation(id);
  }, []);

  const handleSelectNote = useCallback((ann: AnnotationItem) => {
    setDraftNote({
      existing: ann,
      pageNumber: ann.pageNumber,
      point: ann.points[0] || { x: 0.5, y: 0.5 },
      text: ann.noteText,
    });
  }, []);

  const handleCreateNoteAt = useCallback((pNum: number, pt: NormalizedPoint) => {
    setDraftNote({ pageNumber: pNum, point: pt, text: '' });
  }, []);

  const handleUndo = async () => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev, last]);
    await onDeleteAnnotation(last.id);
  };

  const handleRedo = async () => {
    const item = redoStack[redoStack.length - 1];
    if (!item) return;
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev, item]);
    await onAddAnnotation(item);
  };

  const handleExportAnnotated = async () => {
    setExporting(true);
    try {
      const outBytes = await buildAnnotatedPdfBytes(pdfBuffer, annotations);
      const baseName = file.name.replace(/\.pdf$/i, '');
      const outName = `${baseName}-annotated.pdf`;
      triggerBlobDownload(outName, outBytes);
      onExportReady?.(outName, outBytes);
    } finally {
      setExporting(false);
    }
  };

  const saveDraftNote = async () => {
    if (!draftNote) return;
    const trimmed = draftNote.text.trim();
    if (!trimmed) {
      setDraftNote(null);
      return;
    }
    const now = Date.now();
    if (draftNote.existing) {
      await onUpdateAnnotation({
        ...draftNote.existing,
        noteText: trimmed.slice(0, 1000),
        updatedAtMs: now,
        synced: false,
      });
    } else {
      const newAnn: AnnotationItem = {
        id: sanitizeId('note'),
        fileId: file.id,
        pageNumber: draftNote.pageNumber,
        kind: 'note',
        color,
        strokeWidth: 0,
        opacity: 1,
        points: [draftNote.point],
        rects: [],
        noteText: trimmed.slice(0, 1000),
        createdAtMs: now,
        updatedAtMs: now,
        synced: false,
      };
      await handleCommitAnnotation(newAnn);
    }
    setDraftNote(null);
  };

  const showChrome = !isHorizontal || chromeVisible;

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[#0c0d14] text-white">
      {/* Top Reader Bar (auto-hides in Horizontal fullscreen mode; tap page to reveal) */}
      <header
        className={`h-14 sm:h-[60px] shrink-0 px-2.5 sm:px-5 flex items-center justify-between gap-2 border-b-2 border-zinc-700/90 bg-[#07080c]/98 backdrop-blur-md transition-all duration-200 z-30 shadow-lg ${
          showChrome
            ? 'opacity-100 translate-y-0'
            : 'opacity-0 -translate-y-full pointer-events-none fixed top-0 left-0 right-0'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-zinc-800/80 hover:bg-zinc-700 border-2 border-zinc-600/80 text-white min-w-[40px] min-h-[40px] flex items-center justify-center shrink-0 active:scale-95 transition-all"
            aria-label="Back to files"
          >
            <ArrowLeft className="w-5 h-5" strokeWidth={2.75} />
          </button>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-bold text-white tracking-tight truncate">
              {file.name}
            </h1>
            <p className="text-[11px] font-semibold text-zinc-300 truncate">
              {numPages} {numPages === 1 ? 'page' : 'pages'} · {annotations.length}{' '}
              {annotations.length === 1 ? 'annotation' : 'annotations'}
              {viewerLabel ? ` · ${viewerLabel}` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={toggleLayoutMode}
            className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl text-xs font-bold min-h-[40px] border-2 whitespace-nowrap shrink-0 transition-all active:scale-95 ${
              isHorizontal
                ? 'bg-sky-500/25 text-sky-100 border-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.28)]'
                : 'bg-zinc-800/90 hover:bg-zinc-700 text-white border-zinc-500/80'
            }`}
            title={isHorizontal ? 'Exit horizontal fullscreen' : 'Open horizontal fullscreen'}
            aria-label={isHorizontal ? 'Exit horizontal fullscreen' : 'Open horizontal fullscreen'}
          >
            {isHorizontal ? (
              <Minimize2 className="w-4 h-4 shrink-0" strokeWidth={2.6} />
            ) : (
              <Maximize2 className="w-4 h-4 shrink-0" strokeWidth={2.6} />
            )}
            <span>{isHorizontal ? 'Exit' : 'Horizontal'}</span>
          </button>

          <button
            type="button"
            onClick={triggerAi}
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl text-xs font-bold min-h-[40px] border-2 border-[#5B8DEF]/80 bg-gradient-to-r from-[#0F172A] via-[#131C31] to-[#1D1736] hover:from-[#17233D] hover:to-[#271F4A] text-[#E8F0FE] shadow-[0_4px_16px_rgba(66,133,244,0.28)] whitespace-nowrap shrink-0 transition-all active:scale-95"
            title="Open Gemini AI"
            aria-label="Open Gemini AI"
          >
            <AiSparkIcon className="w-4 h-4 shrink-0" variant="gemini" />
            <span>AI</span>
          </button>

          <button
            type="button"
            onClick={() => setNightPaper((v) => !v)}
            className={`p-2 rounded-xl min-w-[40px] min-h-[40px] border-2 flex items-center justify-center transition-all active:scale-95 ${
              nightPaper
                ? 'bg-sky-500/25 text-sky-200 border-sky-400/80'
                : 'bg-zinc-800/80 hover:bg-zinc-700 text-white border-zinc-600/80'
            }`}
            title="Invert page colors"
            aria-label="Invert page colors"
          >
            {nightPaper ? (
              <Moon className="w-4 h-4" strokeWidth={2.6} />
            ) : (
              <Sun className="w-4 h-4" strokeWidth={2.6} />
            )}
          </button>

          <button
            type="button"
            disabled={exporting}
            onClick={handleExportAnnotated}
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-2 rounded-xl bg-sky-500 border-2 border-sky-300/80 text-white text-xs font-bold hover:bg-sky-400 disabled:opacity-50 transition-all shadow-lg shadow-sky-500/25 whitespace-nowrap shrink-0 min-h-[40px] active:scale-95"
          >
            <Download className="w-4 h-4 shrink-0" strokeWidth={2.6} />
            <span className="hidden sm:inline">{exporting ? 'Exporting...' : 'Export PDF'}</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenWith(file)}
            className="p-2 rounded-xl bg-zinc-800/80 hover:bg-zinc-700 border-2 border-zinc-600/80 text-white min-w-[40px] min-h-[40px] flex items-center justify-center active:scale-95 transition-all"
            aria-label="Open with options"
            title="Open with..."
          >
            <MoreHorizontal className="w-5 h-5" strokeWidth={2.75} />
          </button>
        </div>
      </header>

      {/* Full-width Scrollable PDF Pages Viewport (symmetrical dark margins in horizontal mode) */}
      <main
        ref={setViewportEl}
        onScroll={handleScroll}
        onClick={handleMainClick}
        className={`relative flex-1 overflow-auto overscroll-contain [touch-action:pan-x_pan-y] [-webkit-overflow-scrolling:touch] ${
          isHorizontal ? 'px-16 py-2 pb-6' : 'px-2 sm:px-6 py-3 pb-28'
        }`}
      >
        {loadError ? (
          <div className="max-w-md mx-auto mt-16 p-6 rounded-2xl border border-red-500/30 bg-red-500/10 text-center space-y-3">
            <p className="text-sm font-medium text-red-500">{loadError}</p>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-white text-black text-xs font-medium"
            >
              Return to File Manager
            </button>
          </div>
        ) : !pdfDoc || !scrollRoot ? (
          <div className="flex flex-col items-center justify-center py-24 space-y-3">
            <div className="w-8 h-8 rounded-full border-2 border-sky-500 border-t-transparent animate-spin" />
            <p className="text-sm text-zinc-400">Opening PDF...</p>
          </div>
        ) : (
          <div ref={pagesRef} className="w-max min-w-full">
            {Array.from({ length: numPages }, (_, idx) => idx + 1).map((pageNum) => (
              <PdfPageView
                key={pageNum}
                pdfDoc={pdfDoc}
                renderQueue={renderQueue}
                pageNumber={pageNum}
                initialActive={Math.abs(pageNum - Math.min(numPages, initialPage)) <= 1}
                scrollRoot={scrollRoot}
                availWidth={availWidth}
                availHeight={availHeight}
                layoutMode={layoutMode}
                zoom={zoomMultiplier}
                renderZoom={renderZoom}
                defaultSize={defaultSize}
                nightPaper={nightPaper}
                tool={previewOnly ? 'hand' : tool}
                color={color}
                strokeWidth={strokeWidth}
                annotations={annotationsByPage.get(pageNum) ?? EMPTY_ANNOTATIONS}
                fileId={file.id}
                onCommitAnnotation={handleCommitAnnotation}
                onDeleteAnnotation={handleDeleteFromPage}
                onSelectNote={handleSelectNote}
                onCreateNoteAt={handleCreateNoteAt}
              />
            ))}
          </div>
        )}
      </main>

      {/* Standalone top-right Exit / Horizontal button (only when needed; never attached to counter or AI) */}
      {pdfDoc && ((isHorizontal && !showChrome) || (!isHorizontal && numPages <= 1)) && (
        <button
          type="button"
          onPointerEnter={wakeRail}
          onClick={toggleLayoutMode}
          aria-label={isHorizontal ? 'Exit horizontal fullscreen' : 'Open horizontal fullscreen'}
          title={isHorizontal ? 'Exit horizontal' : 'Horizontal mode'}
          className={`fixed right-2.5 z-30 w-10 h-10 rounded-full bg-[#121621]/92 border-2 border-white/35 text-white shadow-xl backdrop-blur-md flex items-center justify-center active:scale-95 transition-opacity duration-500 hover:opacity-100 focus-visible:opacity-100 ${
            showChrome ? 'top-[68px]' : 'top-2.5'
          } ${railVisible || isScrubbing ? 'opacity-100' : 'opacity-0'}`}
        >
          {isHorizontal ? (
            <Minimize2 className="w-4 h-4" strokeWidth={2.75} />
          ) : (
            <Maximize2 className="w-4 h-4" strokeWidth={2.75} />
          )}
        </button>
      )}

      {/* Exact Google Drive-style right-edge page counter pill + D-shaped scroll handle (tracks scroll, fades out when idle) */}
      {pdfDoc && numPages > 1 && (
        <div
          onPointerEnter={wakeRail}
          onPointerDown={wakeRail}
          style={{
            top: `${Math.min(window.innerHeight - 96, Math.max(96, 96 + scrollFrac * (window.innerHeight - 192)))}px`,
            transform: 'translateY(-50%)',
          }}
          className={`fixed right-0 z-30 flex items-center gap-2.5 select-none transition-opacity duration-500 hover:opacity-100 focus-within:opacity-100 ${
            railVisible || isScrubbing || pageInput !== null ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {pageInput === null ? (
            <button
              type="button"
              onClick={() => {
                wakeRail();
                setPageInput(String(currentPage));
              }}
              className="px-4 py-1.5 rounded-full text-[15px] font-medium tabular-nums bg-[#2f3136]/92 text-white shadow-[0_4px_16px_rgba(0,0,0,0.45)] backdrop-blur-sm active:scale-95 transition-transform whitespace-nowrap"
              aria-label="Jump to page"
            >
              {currentPage}/{numPages}
            </button>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const n = parseInt(pageInput, 10);
                if (!Number.isNaN(n)) goToPage(n);
                setPageInput(null);
              }}
              className="flex items-center gap-1 px-3 py-1 rounded-full bg-[#2f3136]/96 border border-white/30 shadow-[0_4px_16px_rgba(0,0,0,0.5)] backdrop-blur-sm"
            >
              <input
                autoFocus
                inputMode="numeric"
                pattern="[0-9]*"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={() => setPageInput(null)}
                className="w-10 bg-transparent text-white text-sm font-medium text-center tabular-nums outline-none"
                aria-label="Page number"
              />
              <span className="text-sm font-medium text-white/80 tabular-nums">/{numPages}</span>
            </form>
          )}

          <button
            type="button"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setIsScrubbing(true);
              wakeRail();
              handleScrubPointer(e.clientY);
            }}
            onPointerMove={(e) => {
              if (!isScrubbing) return;
              handleScrubPointer(e.clientY);
            }}
            onPointerUp={() => {
              setIsScrubbing(false);
              wakeRail();
            }}
            onPointerCancel={() => setIsScrubbing(false)}
            aria-label="Drag to scroll pages"
            className="w-11 h-14 rounded-l-full bg-[#2f3136]/92 text-white flex items-center justify-center shadow-[0_4px_18px_rgba(0,0,0,0.5)] backdrop-blur-sm touch-none active:bg-[#3f4249] transition-colors"
          >
            <ChevronsUpDown className="w-5 h-5" strokeWidth={2.25} />
          </button>
        </div>
      )}

      {/* Disha: independent movable Gemini light-theme orb — fades transparent after 30s idle */}
      {pdfDoc && (
        <StudyBuddy
          fileName={file.name}
          getPageContext={getPageContext}
          hasDock={!previewOnly && showChrome}
          inGutter={isHorizontal}
          openSignal={aiOpenSignal}
        />
      )}

      {/* Bottom Annotation Dock (hidden during chrome-free horizontal reading) */}
      {!previewOnly && showChrome && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 max-w-[96vw] overflow-x-auto rounded-2xl bg-white/98 dark:bg-[#0e1017]/98 backdrop-blur-md border-2 border-slate-300 dark:border-zinc-500/80 shadow-[0_16px_40px_rgba(0,0,0,0.7)] px-2.5 py-2 flex items-center gap-2">
          {/* Tools */}
          <div className="flex items-center gap-1.5">
            {[
              { id: 'hand' as ToolMode, icon: Hand, label: 'Read' },
              { id: 'text-highlight' as ToolMode, icon: Type, label: 'Highlight' },
              { id: 'pen' as ToolMode, icon: PenTool, label: 'Write' },
              { id: 'highlighter' as ToolMode, icon: Highlighter, label: 'Marker' },
              { id: 'note' as ToolMode, icon: MessageSquarePlus, label: 'Note' },
              { id: 'eraser' as ToolMode, icon: Eraser, label: 'Erase' },
            ].map((item) => {
              const Icon = item.icon;
              const active = tool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTool(item.id)}
                  title={item.label}
                  aria-label={item.label}
                  className={`flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap shrink-0 min-h-[42px] active:scale-95 ${
                    active
                      ? 'bg-sky-500 text-white ring-2 ring-sky-300/75 shadow-lg shadow-sky-500/30'
                      : 'text-slate-900 dark:text-zinc-100 hover:bg-slate-200 dark:hover:bg-zinc-800'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px] sm:w-5 sm:h-5" strokeWidth={2.6} />
                  <span className="hidden md:inline">{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* Colors & Stroke Width — expanded only when writing/highlighting */}
          {tool !== 'hand' && (
            <>
              <div className="flex items-center gap-2 pl-2.5 pr-2.5 border-l-2 border-r-2 border-slate-300 dark:border-zinc-700">
                {PEN_COLORS.map((swatch) => (
                  <button
                    key={swatch.id}
                    type="button"
                    onClick={() => setColor(swatch.hex)}
                    aria-label={swatch.label}
                    title={swatch.label}
                    className={`w-6 h-6 rounded-full transition-transform shrink-0 ring-1 ring-black/20 dark:ring-white/25 ${
                      color === swatch.hex
                        ? 'scale-115 ring-2 ring-sky-400 ring-offset-2 ring-offset-white dark:ring-offset-zinc-900'
                        : 'hover:scale-105'
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  />
                ))}
              </div>

              {(tool === 'pen' || tool === 'highlighter') && (
                <div className="flex items-center gap-1 pr-2 border-r-2 border-slate-300 dark:border-zinc-700">
                  {STROKE_WIDTHS.map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setStrokeWidth(w)}
                      aria-label={`Stroke width ${w}px`}
                      className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                        strokeWidth === w
                          ? 'bg-slate-300 dark:bg-zinc-700 ring-2 ring-sky-400/70'
                          : 'hover:bg-slate-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <span
                        className="rounded-full bg-slate-900 dark:bg-white"
                        style={{ width: w + 3, height: w + 3 }}
                      />
                    </button>
                  ))}
                </div>
              )}

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  aria-label="Undo"
                  className="p-2 rounded-xl text-slate-900 dark:text-white hover:bg-slate-200 dark:hover:bg-zinc-800 disabled:opacity-30 min-w-[40px] min-h-[40px] flex items-center justify-center"
                >
                  <Undo2 className="w-5 h-5" strokeWidth={2.6} />
                </button>
                <button
                  type="button"
                  disabled={redoStack.length === 0}
                  onClick={handleRedo}
                  aria-label="Redo"
                  className="p-2 rounded-xl text-slate-900 dark:text-white hover:bg-slate-200 dark:hover:bg-zinc-800 disabled:opacity-30 min-w-[40px] min-h-[40px] flex items-center justify-center"
                >
                  <Redo2 className="w-5 h-5" strokeWidth={2.6} />
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Margin Note Modal */}
      {draftNote && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setDraftNote(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#1C1C20] border border-slate-200 dark:border-zinc-800 p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {draftNote.existing ? 'Edit Page Note' : `Add Note · Page ${draftNote.pageNumber}`}
              </h3>
              {draftNote.existing && (
                <button
                  type="button"
                  onClick={async () => {
                    if (draftNote.existing) {
                      await onDeleteAnnotation(draftNote.existing.id);
                    }
                    setDraftNote(null);
                  }}
                  className="p-1.5 rounded-lg text-red-500 hover:bg-red-500/10"
                  aria-label="Delete note"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
            <textarea
              autoFocus
              rows={3}
              maxLength={1000}
              value={draftNote.text}
              onChange={(e) =>
                setDraftNote((prev) => (prev ? { ...prev, text: e.target.value } : null))
              }
              placeholder="Write a margin note or formula reminder..."
              className="w-full rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDraftNote(null)}
                className="px-3.5 py-2 rounded-xl text-xs font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={saveDraftNote}
                className="px-4 py-2 rounded-xl text-xs font-medium bg-sky-500 text-white hover:bg-sky-600"
              >
                Save Note
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
