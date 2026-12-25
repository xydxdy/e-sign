"use client";

import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SignatureMethod } from "@/lib/fields";
import { inkBounds, removeBackground } from "@/lib/signature-background";
import { drawStrokePoint, PEN_WIDTH, strokeBounds, type Stroke } from "@/lib/signature-strokes";

const INK = "#0d1738";

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not read the signature"))), "image/png"),
  );
}

/** Same limits as the server, so the preview matches what is stored. */
const UPLOAD_MAX = { width: 1500, height: 600 };

/** Removes the paper from an uploaded signature and crops to the ink. */
async function cleanUpload(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("That image could not be read");
  }
  const scale = Math.min(1, UPLOAD_MAX.width / bitmap.width, UPLOAD_MAX.height / bitmap.height);
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const image = ctx.getImageData(0, 0, width, height);
  removeBackground(image.data, width, height);
  const bounds = inkBounds(image.data, width, height);
  if (!bounds) throw new Error("No signature could be found in that image");
  const cropped = document.createElement("canvas");
  cropped.width = bounds.width;
  cropped.height = bounds.height;
  cropped
    .getContext("2d")!
    .putImageData(image, -bounds.x, -bounds.y, bounds.x, bounds.y, bounds.width, bounds.height);
  return canvasToBlob(cropped);
}

function preparePen(ctx: CanvasRenderingContext2D) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  ctx.lineWidth = PEN_WIDTH;
}

/** Pointer-based pad: works with mouse, touch, and stylus. */
function DrawPad({ onChange }: { onChange: (canvas: HTMLCanvasElement | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const strokes = useRef<Stroke[]>([]);

  useEffect(() => {
    const node = canvas.current!;
    const ratio = Math.max(window.devicePixelRatio || 1, 2);
    const rect = node.getBoundingClientRect();
    node.width = Math.floor(rect.width * ratio);
    node.height = Math.floor(rect.height * ratio);
    const ctx = node.getContext("2d")!;
    ctx.scale(ratio, ratio);
    preparePen(ctx);
  }, []);

  const point = (event: React.PointerEvent) => {
    const rect = canvas.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  /** Adds a point to the current stroke and paints it. */
  const extend = (event: React.PointerEvent) => {
    const stroke = strokes.current[strokes.current.length - 1];
    stroke.push(point(event));
    drawStrokePoint(canvas.current!.getContext("2d")!, stroke, stroke.length - 1);
  };

  /**
   * The drawing, cropped to its strokes so it fills the signature field well. It is redrawn
   * rather than copied from the pad, which loses any part drawn past the pad's edges.
   */
  const exportTrimmed = useCallback(() => {
    const bounds = strokeBounds(strokes.current);
    if (!bounds) return null;
    const source = canvas.current!;
    const ratio = source.width / source.getBoundingClientRect().width;
    const out = document.createElement("canvas");
    out.width = Math.ceil(bounds.width * ratio);
    out.height = Math.ceil(bounds.height * ratio);
    const ctx = out.getContext("2d")!;
    ctx.scale(ratio, ratio);
    ctx.translate(-bounds.x, -bounds.y);
    preparePen(ctx);
    for (const stroke of strokes.current) {
      stroke.forEach((_, index) => drawStrokePoint(ctx, stroke, index));
    }
    return out;
  }, []);

  return (
    <div className="space-y-1.5">
      <canvas
        ref={canvas}
        data-testid="signature-pad"
        aria-label="Signature drawing area"
        className="h-44 w-full touch-none rounded-lg border bg-zinc-50"
        onPointerDown={(event) => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drawing.current = true;
          strokes.current.push([]);
          extend(event);
        }}
        onPointerMove={(event) => {
          if (drawing.current) extend(event);
        }}
        onPointerUp={() => {
          drawing.current = false;
          onChange(exportTrimmed());
        }}
        onPointerCancel={() => {
          drawing.current = false;
        }}
      />
      <div className="flex justify-between text-xs text-zinc-500">
        <span>Sign with your mouse, finger, or stylus</span>
        <button
          type="button"
          className="underline underline-offset-2 hover:text-zinc-900"
          onClick={() => {
            const node = canvas.current!;
            node.getContext("2d")!.clearRect(0, 0, node.width, node.height);
            strokes.current = [];
            onChange(null);
          }}
        >
          Clear
        </button>
      </div>
    </div>
  );
}

/** Draws typed text onto a canvas, so it behaves like any other signature image. */
async function renderTyped(text: string, fontFamily: string): Promise<HTMLCanvasElement> {
  const size = 96;
  const family = `${fontFamily}, "Noto Sans Thai", "Thonburi", cursive, sans-serif`;
  await document.fonts.load(`${size}px ${fontFamily}`, text).catch(() => undefined);
  const measure = document.createElement("canvas").getContext("2d")!;
  measure.font = `${size}px ${family}`;
  const metrics = measure.measureText(text);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(metrics.width + 32);
  canvas.height = Math.ceil(size * 1.5);
  const ctx = canvas.getContext("2d")!;
  ctx.font = `${size}px ${family}`;
  ctx.fillStyle = INK;
  ctx.textBaseline = "middle";
  ctx.fillText(text, 16, canvas.height / 2);
  return canvas;
}

export interface AppliedSignature {
  blob: Blob;
  method: SignatureMethod;
}

export function SignatureDialog({
  title,
  kind,
  defaultText,
  fontFamily,
  saved,
  hasValue,
  busy,
  error,
  onClose,
  onApply,
  onUseSaved,
  onClear,
}: {
  title: string;
  kind: "signature" | "initials";
  defaultText: string;
  fontFamily: string;
  /** A signature adopted earlier in this session, offered for reuse. */
  saved: { previewUrl: string } | null;
  hasValue: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onApply: (signature: AppliedSignature) => void;
  onUseSaved: () => void;
  onClear: () => void;
}) {
  const [tab, setTab] = useState<SignatureMethod>("draw");
  const [drawn, setDrawn] = useState<HTMLCanvasElement | null>(null);
  const [typed, setTyped] = useState(defaultText);
  const [upload, setUpload] = useState<Blob | null>(null);
  const [uploadPreview, setUploadPreview] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  async function chooseUpload(file: File | null) {
    if (uploadPreview) URL.revokeObjectURL(uploadPreview);
    setUpload(null);
    setUploadPreview(null);
    setLocalError(null);
    if (!file) return;
    setCleaning(true);
    try {
      const cleaned = await cleanUpload(file);
      setUpload(cleaned);
      setUploadPreview(URL.createObjectURL(cleaned));
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "That image could not be read");
    } finally {
      setCleaning(false);
    }
  }

  const ready = tab === "draw" ? drawn !== null : tab === "type" ? typed.trim().length > 0 : upload !== null;

  async function apply() {
    setLocalError(null);
    try {
      if (tab === "upload") {
        onApply({ blob: upload!, method: "upload" });
      } else {
        const canvas = tab === "draw" ? drawn! : await renderTyped(typed.trim(), fontFamily);
        onApply({ blob: await canvasToBlob(canvas), method: tab });
      }
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "Could not read the signature");
    }
  }

  const message = localError ?? error;

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {kind === "signature" ? "Add your signature." : "Add your initials."} It&apos;s placed on the document when you finish signing.
          </DialogDescription>
        </DialogHeader>
        {saved && (
          <button
            type="button"
            onClick={onUseSaved}
            className="flex items-center gap-3 rounded-lg border p-2 text-left text-sm hover:bg-zinc-50"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- an authenticated API route, not a static image */}
            <img src={saved.previewUrl} alt="" className="h-10 max-w-40 object-contain" />
            <span>Use the one you just added</span>
          </button>
        )}
        <Tabs value={tab} onValueChange={(value) => setTab(value as SignatureMethod)}>
          <TabsList className="w-full">
            <TabsTrigger value="draw">Draw</TabsTrigger>
            <TabsTrigger value="type">Type</TabsTrigger>
            <TabsTrigger value="upload">Upload</TabsTrigger>
          </TabsList>
          <TabsContent value="draw" keepMounted className="data-[hidden]:hidden">
            <DrawPad onChange={setDrawn} />
          </TabsContent>
          <TabsContent value="type" className="space-y-3">
            <Input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              maxLength={100}
              aria-label={kind === "signature" ? "Type your name" : "Type your initials"}
            />
            <div
              data-testid="typed-preview"
              className="flex h-28 items-center justify-center overflow-hidden rounded-lg border bg-zinc-50 px-4 text-4xl whitespace-nowrap"
              style={{ fontFamily, color: INK }}
            >
              {typed}
            </div>
          </TabsContent>
          <TabsContent value="upload" className="space-y-3">
            <Input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="Signature image"
              onChange={(e) => chooseUpload(e.target.files?.[0] ?? null)}
            />
            <div className="flex h-28 items-center justify-center overflow-hidden rounded-lg border bg-zinc-50 text-sm text-zinc-500">
              {cleaning ? (
                <Loader2 className="size-5 animate-spin" aria-label="Removing the background" />
              ) : uploadPreview ? (
                // eslint-disable-next-line @next/next/no-img-element -- a local blob: preview
                <img src={uploadPreview} alt="Selected signature" className="max-h-full object-contain" />
              ) : (
                "PNG, JPEG, or WebP, up to 2 MB"
              )}
            </div>
            <p className="text-xs text-zinc-500">
              The paper behind your signature is removed, so only the ink appears on the document.
            </p>
          </TabsContent>
        </Tabs>
        {message && (
          <p role="alert" className="text-sm text-red-600">
            {message}
          </p>
        )}
        <DialogFooter className="sm:justify-between">
          {hasValue ? (
            <Button variant="ghost" onClick={onClear}>
              Clear current
            </Button>
          ) : (
            <span />
          )}
          <Button onClick={apply} disabled={!ready || busy}>
            {busy && <Loader2 className="animate-spin" />} Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
