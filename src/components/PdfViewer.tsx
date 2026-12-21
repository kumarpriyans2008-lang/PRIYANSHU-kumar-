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
  Download,
  Eraser,
  Hand,
  Highlighter,
  MessageSquarePlus,
  Moon,
  MoreHorizontal,
  PenTool,
  Redo2,
  Sparkles,
  Sun,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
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
import { StudyBuddy, type PageContext } from './StudyBuddy';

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

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const MAX_DPR = 2;
const MAX_CANVAS_PIXELS = 14_000_000; // keeps big zoomed pages from exhausting phone memory
const EMPTY_ANNOTATIONS: AnnotationItem[] = [];

const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

function fitScaleFor(availWidth: number, naturalWidth: number) {
  return Math.min(2.0, Math.max(0.15, availWidth / naturalWidth));
}

function pickDpr(cssWidth: number, cssHeight: number) {
  let dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  const pixels = cssWidth * cssHeight * dpr * dpr;
  if (pixels > MAX_CANVAS_PIXELS) dpr = Math.sqrt(MAX_CANVAS_PIXELS / (cssWidth * cssHeight));
  return Math.max(0.5, dpr);
}

interface PageViewProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  scrollRoot: HTMLElement;
  availWidth: number;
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
  pageNumber,
  scrollRoot,
  availWidth,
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

  // Natural (scale 1) page size. Starts from page 1's size so the whole document can be laid out
  // instantly without loading every page; corrected when the page itself is first loaded.
  const [natural, setNatural] = useState(defaultSize);
  // A page is "active" while it is within a few screens of the viewport. Inactive pages free their canvases.
  const [active, setActive] = useState(pageNumber <= 2);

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

  // Activate pages near the viewport (root MUST be the scroll container, otherwise rootMargin is
  // clipped by it and pages only start rendering once they are already on screen).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const nearObserver = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last?.isIntersecting) setActive(true);
      },
      { root: scrollRoot, rootMargin: '1400px 0px' }
    );
    const farObserver = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last && !last.isIntersecting) setActive(false);
      },
      { root: scrollRoot, rootMargin: '4500px 0px' }
    );
    nearObserver.observe(el);
    farObserver.observe(el);
    return () => {
      nearObserver.disconnect();
      farObserver.disconnect();
    };
  }, [scrollRoot]);

  // Rasterise the page. Draws into an offscreen canvas first and then swaps it in, so zooming never
  // shows a blank flash.
  useEffect(() => {
    const canvas = pdfCanvasRef.current;
    if (!canvas) return;

    if (!active) {
      if (canvas.width > 1) {
        canvas.width = 1;
        canvas.height = 1;
      }
      return;
    }

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    (async () => {
      const page = await pdfDoc.getPage(pageNumber);
      if (cancelled) return;

      const base = page.getViewport({ scale: 1 });
      setNatural((prev) =>
        Math.abs(prev.w - base.width) > 0.5 || Math.abs(prev.h - base.height) > 0.5
          ? { w: base.width, h: base.height }
          : prev
      );

      const cssScale = fitScaleFor(availWidth, base.width) * renderZoom;
      const dpr = pickDpr(base.width * cssScale, base.height * cssScale);
      const viewport = page.getViewport({ scale: cssScale * dpr });

      const off = document.createElement('canvas');
      off.width = Math.max(1, Math.floor(viewport.width));
      off.height = Math.max(1, Math.floor(viewport.height));
      const offCtx = off.getContext('2d');
      if (!offCtx) return;

      renderTask = page.render({ canvasContext: offCtx, viewport, canvas: off });
      await renderTask.promise;
      if (cancelled) return;

      const target = pdfCanvasRef.current;
      const targetCtx = target?.getContext('2d');
      if (!target || !targetCtx) return;
      target.width = off.width;
      target.height = off.height;
      targetCtx.drawImage(off, 0, 0);
    })().catch(() => {
      // Render cancellation is expected when zoom/scroll changes quickly
    });

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [pdfDoc, pageNumber, availWidth, renderZoom, active]);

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
  }, [pdfDoc, pageNumber, availWidth, renderZoom, active, wantText]);

  const isInkInteractive =
    tool === 'pen' || tool === 'highlighter' || tool === 'eraser' || tool === 'note';
  const needsInk = active && (annotations.length > 0 || isInkInteractive);

  // Draw persisted strokes + highlights on inkCanvas
  const redrawInkCanvas = useCallback(
    (livePoints?: NormalizedPoint[]) => {
      const canvas = inkCanvasRef.current;
      if (!canvas) return;

      if (!needsInk) {
        if (canvas.width > 1) {
          canvas.width = 1;
          canvas.height = 1;
        }
        return;
      }

      const dpr = pickDpr(renderW, renderH);
      const pxW = Math.max(1, Math.floor(renderW * dpr));
      const pxH = Math.max(1, Math.floor(renderH * dpr));
      // Only resize when needed: assigning width/height reallocates and clears the bitmap.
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
        const isMarker = tool === 'highlighter';
        drawStroke(
          livePoints,
          color,
          isMarker ? Math.max(14, strokeWidth * 3.5) : strokeWidth,
          isMarker ? 0.35 : 0.95
        );
      }
    },
    [annotations, needsInk, renderW, renderH, renderScale, tool, color, strokeWidth]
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
      className="relative mx-auto my-4 shadow-xl rounded-sm overflow-hidden bg-white select-none"
      style={{ width: layoutW, height: layoutH }}
    >
      <canvas
        ref={pdfCanvasRef}
        className={`block w-full h-full ${
          nightPaper ? 'invert-[0.91] hue-rotate-180 contrast-[0.95]' : ''
        }`}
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
  const [pageInput, setPageInput] = useState<string | null>(null);
  const [availWidth, setAvailWidth] = useState(() =>
    typeof window !== 'undefined'
      ? Math.min(920, Math.max(280, window.innerWidth - (window.innerWidth < 640 ? 16 : 64)))
      : 720
  );
  const [tool, setTool] = useState<ToolMode>(previewOnly ? 'hand' : initialTool);
  const [color, setColor] = useState('#FACC15');
  const [strokeWidth, setStrokeWidth] = useState(4);
  const [nightPaper, setNightPaper] = useState(false);
  const [undoStack, setUndoStack] = useState<AnnotationItem[]>([]);
  const [redoStack, setRedoStack] = useState<AnnotationItem[]>([]);
  const [exporting, setExporting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isClosing, setIsClosing] = useState(false);
  const closingRef = useRef(false);
  const closeTimerRef = useRef(0);

  const handleAnimatedClose = useCallback(() => {
    if (closingRef.current) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      onClose();
      return;
    }
    closingRef.current = true;
    setIsClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      onClose();
    }, 220);
  }, [onClose]);

  useEffect(() => {
    return () => {
      window.clearTimeout(closeTimerRef.current);
    };
  }, []);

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

  // Measure container width so pages always fit edge-to-edge without cropping
  useEffect(() => {
    const el = scrollRoot;
    if (!el) return;
    const updateWidth = () => {
      const horizontalPadding = window.innerWidth < 640 ? 16 : 64;
      const w = Math.min(920, Math.max(280, el.clientWidth - horizontalPadding));
      setAvailWidth((prev) => (Math.abs(prev - w) < 1 ? prev : w));
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollRoot]);

  // Load the document. Only page 1 is touched up front (for the placeholder size); the rest load on demand.
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    setPdfDoc(null);
    const loadingTask = (pdfjsLib.getDocument as any)({ data: new Uint8Array(pdfBuffer.slice(0)), disableWorker: true });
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
    const t = window.setTimeout(() => setRenderZoom(zoomMultiplier), 180);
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

  // Zoom around a point, keeping the content under it in place
  const pendingAnchorRef = useRef<{
    idx: number;
    frac: number;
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
        const idx = findPageIndexAtClientY(rr.top + cy);
        const r = (wrap.children[idx] as HTMLElement).getBoundingClientRect();
        pendingAnchorRef.current = {
          idx,
          frac: (rr.top + cy - r.top) / Math.max(1, r.height),
          cx,
          cy,
          xFrac: (root.scrollLeft + cx) / Math.max(1, root.scrollWidth),
        };
      }
      zoomRef.current = clamped;
      if (sync) flushSync(() => setZoomMultiplier(clamped));
      else setZoomMultiplier(clamped);
    },
    [findPageIndexAtClientY]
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
    root.scrollLeft = a.xFrac * root.scrollWidth - a.cx;
  }, [zoomMultiplier]);

  // Page indicator + remember reading position
  const scrollRafRef = useRef(0);
  const saveTimerRef = useRef(0);
  const lastPageKey = `notes-pdf-lastpage:${file.id}`;
  const handleScroll = useCallback(() => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const root = viewportRef.current;
      if (!root) return;
      const rr = root.getBoundingClientRect();
      const page = findPageIndexAtClientY(rr.top + root.clientHeight * 0.35) + 1;
      setCurrentPage(page);
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        try {
          localStorage.setItem(lastPageKey, String(page));
        } catch {
          // storage unavailable
        }
      }, 500);
    });
  }, [findPageIndexAtClientY, lastPageKey]);

  useEffect(
    () => () => {
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
      window.clearTimeout(saveTimerRef.current);
    },
    []
  );

  const goToPage = useCallback((n: number) => {
    const root = viewportRef.current;
    const wrap = pagesRef.current;
    if (!root || !wrap || wrap.children.length === 0) return;
    const idx = Math.min(wrap.children.length, Math.max(1, Math.round(n))) - 1;
    const rr = root.getBoundingClientRect();
    const r = (wrap.children[idx] as HTMLElement).getBoundingClientRect();
    root.scrollTop = root.scrollTop + (r.top - rr.top) - 8;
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

  // Pinch-to-zoom (touch) and Ctrl+wheel / trackpad pinch (desktop)
  const canGesture = tool === 'hand';
  useEffect(() => {
    const el = scrollRoot;
    const wrap = pagesRef.current;
    if (!el || !wrap || !pdfDoc) return;

    let active = false;
    let startDist = 0;
    let startZoom = 1;
    let liveFactor = 1;
    let center = { x: 0, y: 0 };

    const dist = (t: TouchList) =>
      Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

    const resetTransform = () => {
      wrap.style.transform = '';
      wrap.style.transformOrigin = '';
      wrap.style.willChange = '';
    };

    const onTouchStart = (e: TouchEvent) => {
      if (!canGesture || e.touches.length !== 2) return;
      active = true;
      startDist = Math.max(1, dist(e.touches));
      startZoom = zoomRef.current;
      liveFactor = 1;
      const rr = el.getBoundingClientRect();
      center = {
        x: (e.touches[0].clientX + e.touches[1].clientX) / 2 - rr.left,
        y: (e.touches[0].clientY + e.touches[1].clientY) / 2 - rr.top,
      };
      wrap.style.transformOrigin = `${center.x + el.scrollLeft - wrap.offsetLeft}px ${
        center.y + el.scrollTop - wrap.offsetTop
      }px`;
      wrap.style.willChange = 'transform';
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!active || e.touches.length !== 2) return;
      e.preventDefault();
      liveFactor = clampZoom(startZoom * (dist(e.touches) / startDist)) / startZoom;
      wrap.style.transform = `scale(${liveFactor})`;
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!active || e.touches.length >= 2) return;
      active = false;
      resetTransform();
      applyZoom(startZoom * liveFactor, center, true);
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

    el.addEventListener('touchstart', onTouchStart, { passive: true });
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
  }, [scrollRoot, pdfDoc, canGesture, applyZoom]);

  // Double-tap / double-click to zoom in and out (Read mode only)
  const lastTapRef = useRef({ t: 0, x: 0, y: 0 });
  const handleMainClick = (e: React.MouseEvent<HTMLElement>) => {
    if (tool !== 'hand') return;
    if ((e.target as HTMLElement).closest('button, input, a')) return;
    const now = performance.now();
    const last = lastTapRef.current;
    if (now - last.t < 320 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
      lastTapRef.current = { t: 0, x: 0, y: 0 };
      const rr = e.currentTarget.getBoundingClientRect();
      applyZoom(zoomRef.current > 1.05 ? 1 : 2, {
        x: e.clientX - rr.left,
        y: e.clientY - rr.top,
      });
    } else {
      lastTapRef.current = { t: now, x: e.clientX, y: e.clientY };
    }
  };

  // Lets the study buddy "see" the page being read (rendered as a JPEG for the AI)
  const currentPageRef = useRef(1);
  currentPageRef.current = currentPage;
  const getPageContext = useCallback(async (): Promise<PageContext | null> => {
    if (!pdfDoc) return null;
    const pageNumber = Math.min(pdfDoc.numPages, Math.max(1, currentPageRef.current));
    const page = await pdfDoc.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(3, 1400 / base.width) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    return { imageB64: dataUrl.slice(dataUrl.indexOf(',') + 1), pageNumber };
  }, [pdfDoc]);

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

  return (
    <div
      className={`fixed inset-0 z-40 flex flex-col bg-slate-100 dark:bg-black text-slate-900 dark:text-white ${
        isClosing ? 'animate-pdf-exit' : 'animate-pdf-enter'
      }`}
    >
      {/* Top Reader Bar */}
      <header className="animate-pdf-header h-14 shrink-0 px-3 sm:px-5 flex items-center justify-between gap-2 border-b border-slate-200 dark:border-zinc-800 bg-white/95 dark:bg-[#0D0D10]/95 backdrop-blur-md">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={handleAnimatedClose}
            className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 min-w-[40px] min-h-[40px] flex items-center justify-center shrink-0"
            aria-label="Back to files"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-medium truncate">{file.name}</h1>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
              {numPages} {numPages === 1 ? 'page' : 'pages'} · {annotations.length}{' '}
              {annotations.length === 1 ? 'annotation' : 'annotations'}
              {viewerLabel ? ` · ${viewerLabel}` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => applyZoom(zoomRef.current / 1.2)}
            className="flex p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 min-w-[36px] min-h-[36px] items-center justify-center"
            aria-label="Zoom out"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="hidden sm:inline-block text-xs text-slate-500 dark:text-zinc-400 w-11 text-center">
            {Math.round(zoomMultiplier * 100)}%
          </span>
          <button
            type="button"
            onClick={() => applyZoom(zoomRef.current * 1.2)}
            className="flex p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 min-w-[36px] min-h-[36px] items-center justify-center"
            aria-label="Zoom in"
          >
            <ZoomIn className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setNightPaper((v) => !v)}
            className={`p-2 rounded-xl min-w-[36px] min-h-[36px] flex items-center justify-center transition-colors ${
              nightPaper
                ? 'bg-sky-500/15 text-sky-400'
                : 'hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-600 dark:text-zinc-300'
            }`}
            title="Invert page colors"
            aria-label="Invert page colors"
          >
            {nightPaper ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>

          <button
            type="button"
            disabled={exporting}
            onClick={handleExportAnnotated}
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl bg-sky-500 text-white text-xs font-medium hover:bg-sky-600 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[36px]"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{exporting ? 'Exporting...' : 'Export PDF'}</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenWith(file)}
            className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 min-w-[36px] min-h-[36px] flex items-center justify-center"
            aria-label="Open with options"
            title="Open with..."
          >
            <MoreHorizontal className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Scrollable PDF Pages Viewport */}
      <main
        ref={setViewportEl}
        onScroll={handleScroll}
        onClick={handleMainClick}
        className="relative flex-1 overflow-auto overscroll-contain px-2 sm:px-8 py-3 pb-28 [touch-action:pan-x_pan-y] [-webkit-overflow-scrolling:touch]"
      >
        {loadError ? (
          <div className="max-w-md mx-auto mt-16 p-6 rounded-2xl border border-red-500/30 bg-red-500/10 text-center space-y-3 animate-pdf-pages">
            <p className="text-sm font-medium text-red-500">{loadError}</p>
            <button
              type="button"
              onClick={handleAnimatedClose}
              className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-black text-xs font-medium"
            >
              Return to File Manager
            </button>
          </div>
        ) : !pdfDoc || !scrollRoot ? (
          <div className="flex flex-col items-center justify-center py-24 space-y-3 animate-pdf-pages">
            <div className="w-8 h-8 rounded-full border-2 border-sky-500 border-t-transparent animate-spin" />
            <p className="text-sm text-slate-500 dark:text-zinc-400">Opening PDF...</p>
          </div>
        ) : (
          <div ref={pagesRef} className="w-max min-w-full animate-pdf-pages">
            {Array.from({ length: numPages }, (_, idx) => idx + 1).map((pageNum) => (
              <PdfPageView
                key={pageNum}
                pdfDoc={pdfDoc}
                pageNumber={pageNum}
                scrollRoot={scrollRoot}
                availWidth={availWidth}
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

      {/* Page indicator: tap to jump to a page */}
      {pdfDoc && numPages > 1 && (
        <div className="fixed top-[64px] right-3 z-30">
          {pageInput === null ? (
            <button
              type="button"
              onClick={() => setPageInput(String(currentPage))}
              className="px-3 py-1.5 rounded-full text-xs font-medium tabular-nums bg-slate-900/70 dark:bg-white/15 text-white backdrop-blur-md shadow-md"
              aria-label="Jump to page"
            >
              {currentPage} / {numPages}
            </button>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const n = parseInt(pageInput, 10);
                if (!Number.isNaN(n)) goToPage(n);
                setPageInput(null);
              }}
              className="flex items-center gap-1 px-2 py-1 rounded-full bg-slate-900/85 dark:bg-zinc-800/95 backdrop-blur-md shadow-md"
            >
              <input
                autoFocus
                inputMode="numeric"
                pattern="[0-9]*"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={() => setPageInput(null)}
                className="w-10 bg-transparent text-white text-xs text-center tabular-nums outline-none"
                aria-label="Page number"
              />
              <span className="text-xs text-white/70 tabular-nums">/ {numPages}</span>
            </form>
          )}
        </div>
      )}

      {/* Gemini: voice study buddy (fades out when not in use) */}
      {pdfDoc && (
        <StudyBuddy fileName={file.name} getPageContext={getPageContext} hasDock={!previewOnly} />
      )}

      {/* Bottom Annotation Dock */}
      {!previewOnly && (
        <div className="animate-pdf-dock fixed bottom-4 left-1/2 -translate-x-1/2 z-40 max-w-[96vw] overflow-x-auto rounded-2xl bg-white/95 dark:bg-[#1C1C20]/95 backdrop-blur-md border border-slate-200 dark:border-zinc-800 shadow-2xl px-2.5 py-2 flex items-center gap-2">
          {/* Tools */}
          <div className="flex items-center gap-1">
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
                  className={`flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-[40px] ${
                    active
                      ? 'bg-sky-500 text-white'
                      : 'text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span className="hidden md:inline">{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* Colors & Stroke Width — expanded only when writing/highlighting */}
          {tool !== 'hand' && (
            <>
              <div className="flex items-center gap-1.5 pl-2 pr-2 border-l border-r border-slate-200 dark:border-zinc-800">
                {PEN_COLORS.map((swatch) => (
                  <button
                    key={swatch.id}
                    type="button"
                    onClick={() => setColor(swatch.hex)}
                    aria-label={swatch.label}
                    title={swatch.label}
                    className={`w-6 h-6 rounded-full transition-transform shrink-0 ${
                      color === swatch.hex
                        ? 'scale-115 ring-2 ring-sky-500 ring-offset-2 ring-offset-white dark:ring-offset-zinc-900'
                        : 'hover:scale-105'
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  />
                ))}
              </div>

              {(tool === 'pen' || tool === 'highlighter') && (
                <div className="flex items-center gap-1 pr-2 border-r border-slate-200 dark:border-zinc-800">
                  {STROKE_WIDTHS.map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setStrokeWidth(w)}
                      aria-label={`Stroke width ${w}px`}
                      className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                        strokeWidth === w
                          ? 'bg-slate-200 dark:bg-zinc-700'
                          : 'hover:bg-slate-100 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <span
                        className="rounded-full bg-slate-800 dark:bg-white"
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
                  className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-30 min-w-[38px] min-h-[38px] flex items-center justify-center"
                >
                  <Undo2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={redoStack.length === 0}
                  onClick={handleRedo}
                  aria-label="Redo"
                  className="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:opacity-30 min-w-[38px] min-h-[38px] flex items-center justify-center"
                >
                  <Redo2 className="w-4 h-4" />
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
