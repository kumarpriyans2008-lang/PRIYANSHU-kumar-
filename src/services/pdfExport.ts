import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { AnnotationItem } from '../types';

function hexToRgb(hex: string) {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return rgb(0.98, 0.8, 0.08);
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
}

export async function buildAnnotatedPdfBytes(
  rawBuffer: ArrayBuffer,
  annotations: AnnotationItem[]
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(rawBuffer);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const pages = pdfDoc.getPages();

  for (const ann of annotations) {
    const page = pages[ann.pageNumber - 1];
    if (!page) continue;
    const { width, height } = page.getSize();
    const color = hexToRgb(ann.color);

    if (ann.kind === 'text-highlight' && ann.rects.length > 0) {
      for (const r of ann.rects) {
        page.drawRectangle({
          x: r.x * width,
          y: height - (r.y + r.h) * height,
          width: r.w * width,
          height: r.h * height,
          color,
          opacity: 0.35,
        });
      }
    } else if ((ann.kind === 'pen' || ann.kind === 'highlighter') && ann.points.length > 1) {
      const thickness = Math.max(1, (ann.strokeWidth / 700) * width);
      for (let i = 1; i < ann.points.length; i++) {
        const p1 = ann.points[i - 1];
        const p2 = ann.points[i];
        page.drawLine({
          start: { x: p1.x * width, y: height - p1.y * height },
          end: { x: p2.x * width, y: height - p2.y * height },
          thickness,
          color,
          opacity: ann.kind === 'highlighter' ? 0.35 : ann.opacity,
        });
      }
    } else if (ann.kind === 'note' && ann.points.length > 0 && ann.noteText) {
      const pt = ann.points[0];
      const boxW = Math.min(180, width * 0.35);
      const boxH = 44;
      const x = Math.min(width - boxW - 12, Math.max(12, pt.x * width));
      const y = Math.min(height - boxH - 12, Math.max(12, height - pt.y * height - boxH));
      page.drawRectangle({
        x,
        y,
        width: boxW,
        height: boxH,
        color: rgb(1, 0.97, 0.78),
        borderColor: color,
        borderWidth: 1,
        opacity: 0.95,
      });
      page.drawText(ann.noteText.slice(0, 80), {
        x: x + 8,
        y: y + boxH - 18,
        size: 8.5,
        font,
        color: rgb(0.12, 0.14, 0.18),
        maxWidth: boxW - 16,
      });
    }
  }

  return pdfDoc.save();
}

export function createPdfBlobUrl(bytes: Uint8Array | ArrayBuffer): string {
  const safeBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = new Uint8Array(safeBytes.length);
  copy.set(safeBytes);
  const blob = new Blob([copy], { type: 'application/pdf' });
  return URL.createObjectURL(blob);
}

export function triggerBlobDownload(filename: string, bytes: Uint8Array | ArrayBuffer): string {
  const url = createPdfBlobUrl(bytes);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Keep URL alive 60s so mobile browsers / WebViews can finish streaming
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return url;
}

export async function sharePdfFile(
  filename: string,
  buffer: ArrayBuffer | Uint8Array,
  options?: { fallbackDownload?: boolean }
): Promise<'shared' | 'cancelled' | 'unsupported' | 'downloaded'> {
  const safeName = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const copy = new Uint8Array(u8.length);
  copy.set(u8);
  const file = new File([copy], safeName, { type: 'application/pdf' });

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [file] })
  ) {
    try {
      await navigator.share({
        title: safeName,
        files: [file],
      });
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'cancelled';
      }
      if (options?.fallbackDownload === false) {
        return 'unsupported';
      }
    }
  } else if (options?.fallbackDownload === false) {
    return 'unsupported';
  }

  triggerBlobDownload(safeName, copy);
  return 'downloaded';
}

export async function extractPdfText(buffer: ArrayBuffer): Promise<string> {
  const pdfjsLib = await import('pdfjs-dist');
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
  const copy = buffer.slice(0);
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(copy) });
  try {
    const doc = await loadingTask.promise;
    const parts: string[] = [];
    const maxPages = Math.min(doc.numPages, 15);
    for (let i = 1; i <= maxPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const line = tc.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (line) parts.push(`Page ${i}: ${line}`);
    }
    return parts.join('\n\n');
  } finally {
    void loadingTask.destroy();
  }
}
