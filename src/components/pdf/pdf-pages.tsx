"use client";

import { Loader2 } from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import { displayedSize, type PageGeometry } from "@/lib/coordinates";

export function usePdfDocument(url: string) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let destroy: (() => void) | undefined;
    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
        const task = pdfjs.getDocument({
          url,
          cMapUrl: "/pdfjs/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "/pdfjs/standard_fonts/",
        });
        destroy = () => void task.destroy();
        const doc = await task.promise;
        if (!cancelled) setPdf(doc);
      } catch (error) {
        console.error("Could not load PDF", error);
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [url]);

  return { pdf, failed };
}

/**
 * One page. Its box is sized from stored geometry right away, so overlays are correctly
 * placed before the canvas is painted. Canvases render only when near the viewport.
 */
export function PdfPage({
  pdf,
  pageNumber,
  geometry,
  scale,
  children,
  onPointerDown,
}: {
  pdf: PDFDocumentProxy | null;
  pageNumber: number;
  geometry: PageGeometry;
  scale: number;
  children?: React.ReactNode;
  onPointerDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
}) {
  const size = displayedSize(geometry);
  const width = size.width * scale;
  const height = size.height * scale;
  const wrapper = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [painted, setPainted] = useState(false);

  useEffect(() => {
    const node = wrapper.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible(true);
      },
      { rootMargin: "800px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!pdf || !visible) return;
    let task: RenderTask | undefined;
    let cancelled = false;
    (async () => {
      const page = await pdf.getPage(pageNumber);
      if (cancelled || !canvas.current) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: scale * ratio });
      const target = canvas.current;
      target.width = Math.floor(viewport.width);
      target.height = Math.floor(viewport.height);
      task = page.render({ canvas: target, viewport });
      try {
        await task.promise;
        if (!cancelled) setPainted(true);
      } catch {
        // A cancelled render, superseded by a new zoom level.
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber, scale, visible]);

  return (
    <div
      ref={wrapper}
      data-page-number={pageNumber}
      onPointerDown={onPointerDown}
      className="relative mx-auto bg-white shadow-sm ring-1 ring-zinc-200"
      style={{ width, height }}
    >
      <canvas ref={canvas} className="absolute inset-0 size-full" aria-label={`Page ${pageNumber}`} />
      {!painted && (
        <div className="absolute inset-0 flex items-center justify-center text-zinc-300">
          <Loader2 className="size-6 animate-spin" />
        </div>
      )}
      {children}
    </div>
  );
}

/** Tracks an element's width, to fit pages to the available space. */
export function useElementWidth(ref: React.RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}
