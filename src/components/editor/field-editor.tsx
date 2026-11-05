"use client";

import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  Minus,
  Plus,
  Save,
  Send,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CheckMark } from "@/components/check-mark";
import { PdfPage, useElementWidth, usePdfDocument } from "@/components/pdf/pdf-pages";
import { Button } from "@/components/ui/button";
import type { PageInfo, Party } from "@/db/schema";
import { api, errorMessage } from "@/lib/api";
import {
  clampRect,
  displayedSize,
  resizeRect,
  type Rect,
  type ResizeHandle,
} from "@/lib/coordinates";
import {
  ALIGN_TO_JUSTIFY,
  DEFAULT_CHECK_STYLE,
  DEFAULT_FONT_SIZE,
  FIELD_META,
  FIELD_TYPES,
  type FieldInput,
  type FieldKind,
} from "@/lib/fields";
import { cn } from "@/lib/utils";
import { FIELD_ICONS } from "./field-icons";
import { FieldProperties } from "./field-properties";
import { PartyPanel } from "./party-panel";

export type EditorField = FieldInput & { key: string };

const HANDLES: { handle: ResizeHandle; className: string }[] = [
  { handle: "nw", className: "-left-1 -top-1 cursor-nwse-resize" },
  { handle: "n", className: "left-1/2 -top-1 -translate-x-1/2 cursor-ns-resize" },
  { handle: "ne", className: "-right-1 -top-1 cursor-nesw-resize" },
  { handle: "e", className: "-right-1 top-1/2 -translate-y-1/2 cursor-ew-resize" },
  { handle: "se", className: "-right-1 -bottom-1 cursor-nwse-resize" },
  { handle: "s", className: "left-1/2 -bottom-1 -translate-x-1/2 cursor-ns-resize" },
  { handle: "sw", className: "-left-1 -bottom-1 cursor-nesw-resize" },
  { handle: "w", className: "-left-1 top-1/2 -translate-y-1/2 cursor-ew-resize" },
];

const newKey = () => crypto.randomUUID();
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;

/** The page under the pointer, if any. */
function pageAt(x: number, y: number): HTMLElement | null {
  return (
    (document
      .elementsFromPoint(x, y)
      .find((el) => el instanceof HTMLElement && el.dataset.pageNumber) as HTMLElement) ?? null
  );
}

export function FieldEditor({
  document: doc,
  pages,
  initialParties,
  initialFields,
}: {
  document: { id: string; title: string; isTemplate: boolean };
  pages: PageInfo[];
  initialParties: Party[];
  initialFields: (FieldInput & { id: string })[];
}) {
  const router = useRouter();
  const { pdf, failed } = usePdfDocument(`/api/documents/${doc.id}/file`);
  const [parties, setParties] = useState(initialParties);
  const [fields, setFields] = useState<EditorField[]>(() =>
    initialFields.map(({ id, ...field }) => ({ ...field, key: id })),
  );
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [activePartyId, setActivePartyId] = useState<string | null>(initialParties[0]?.id ?? null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState<number | null>(null);
  const [ghost, setGhost] = useState<{ type: FieldKind; x: number; y: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const areaWidth = useElementWidth(scroller);

  const partyById = useMemo(() => new Map(parties.map((p) => [p.id, p])), [parties]);
  const selected = fields.find((f) => f.key === selectedKey) ?? null;

  const maxPageWidth = Math.max(...pages.map((page) => displayedSize(page).width));
  const fitScale = areaWidth > 0 ? Math.min((areaWidth - 48) / maxPageWidth, 1.6) : 1;
  const scale = zoom ?? fitScale;

  const update = useCallback((key: string, patch: Partial<EditorField>) => {
    setFields((all) => all.map((f) => (f.key === key ? { ...f, ...patch } : f)));
    setDirty(true);
  }, []);

  const removeField = useCallback((key: string) => {
    setFields((all) => all.filter((f) => f.key !== key));
    setSelectedKey((current) => (current === key ? null : current));
    setDirty(true);
  }, []);

  const duplicateField = useCallback((field: EditorField) => {
    const key = newKey();
    const rect = clampRect({
      x: field.x + 0.02,
      y: field.y + 0.02,
      width: field.width,
      height: field.height,
    });
    setFields((all) => [...all, { ...field, ...rect, key }]);
    setSelectedKey(key);
    setDirty(true);
  }, []);

  const addField = useCallback(
    (type: FieldKind, pageNumber: number, centerX: number, centerY: number) => {
      const partyId = activePartyId ?? parties[0]?.id;
      if (!partyId) {
        toast.error("Add a signing party first.");
        return;
      }
      const meta = FIELD_META[type];
      const rect = clampRect({
        x: centerX - meta.width / 2,
        y: centerY - meta.height / 2,
        width: meta.width,
        height: meta.height,
      });
      const key = newKey();
      const label = `${meta.label} ${fields.filter((f) => f.fieldType === type).length + 1}`;
      const configuration: FieldInput["configuration"] = {};
      if (type === "radio" || type === "select") configuration.options = ["Option 1", "Option 2"];
      if (type === "stamp") configuration.stampText = "APPROVED";
      setFields((all) => [
        ...all,
        {
          key,
          partyId,
          pageNumber,
          fieldType: type,
          label,
          ...rect,
          required: type !== "checkbox" && type !== "attachment",
          configuration,
        },
      ]);
      setSelectedKey(key);
      setDirty(true);
    },
    [activePartyId, fields, parties],
  );

  /** Drag from the palette. A click without movement adds to the current page. */
  function startPaletteDrag(event: React.PointerEvent, type: FieldKind) {
    if (preview) return;
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY };
    let moved = false;
    const onMove = (e: PointerEvent) => {
      if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) return;
      moved = true;
      setGhost({ type, x: e.clientX, y: e.clientY });
    };
    const onUp = (e: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setGhost(null);
      if (!moved) {
        addField(type, currentPage, 0.5, 0.4);
        return;
      }
      const page = pageAt(e.clientX, e.clientY);
      if (!page) return;
      const rect = page.getBoundingClientRect();
      addField(
        type,
        Number(page.dataset.pageNumber),
        (e.clientX - rect.left) / rect.width,
        (e.clientY - rect.top) / rect.height,
      );
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  /** Moving a field, including from one page to another. */
  function startMove(event: React.PointerEvent, field: EditorField) {
    if (preview) return;
    event.preventDefault();
    event.stopPropagation();
    setSelectedKey(field.key);
    const page = (event.currentTarget as HTMLElement).closest<HTMLElement>("[data-page-number]")!;
    const bounds = page.getBoundingClientRect();
    const grabX = event.clientX - (bounds.left + field.x * bounds.width);
    const grabY = event.clientY - (bounds.top + field.y * bounds.height);
    const onMove = (e: PointerEvent) => {
      const target = pageAt(e.clientX, e.clientY) ?? page;
      const rect = target.getBoundingClientRect();
      const next = clampRect({
        x: (e.clientX - grabX - rect.left) / rect.width,
        y: (e.clientY - grabY - rect.top) / rect.height,
        width: field.width,
        height: field.height,
      });
      update(field.key, { ...next, pageNumber: Number(target.dataset.pageNumber) });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function startResize(event: React.PointerEvent, field: EditorField, handle: ResizeHandle) {
    event.preventDefault();
    event.stopPropagation();
    const page = (event.currentTarget as HTMLElement).closest<HTMLElement>("[data-page-number]")!;
    const bounds = page.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY };
    const origin: Rect = { x: field.x, y: field.y, width: field.width, height: field.height };
    const onMove = (e: PointerEvent) => {
      update(
        field.key,
        resizeRect(
          origin,
          handle,
          (e.clientX - start.x) / bounds.width,
          (e.clientY - start.y) / bounds.height,
        ),
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  const save = useCallback(async (): Promise<boolean> => {
    setSaving(true);
    try {
      const { fields: saved } = await api<{ fields: { id: string }[] }>(
        `/api/documents/${doc.id}/fields`,
        {
          method: "PUT",
          json: {
            fields: fields.map((field) => {
              const payload: Partial<EditorField> = { ...field };
              delete payload.key;
              return payload;
            }),
          },
        },
      );
      // Saved fields get server IDs in the order sent. Keep the selection across the swap.
      const index = fields.findIndex((f) => f.key === selectedKey);
      setFields((all) => all.map((f, i) => ({ ...f, key: saved[i]?.id ?? f.key })));
      if (index >= 0 && saved[index]) setSelectedKey(saved[index].id);
      setDirty(false);
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    } finally {
      setSaving(false);
    }
  }, [doc.id, fields, selectedKey]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if ((event.metaKey || event.ctrlKey) && event.key === "s") {
        event.preventDefault();
        void save();
        return;
      }
      if (!selected) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        removeField(selected.key);
      } else if ((event.metaKey || event.ctrlKey) && event.key === "d") {
        event.preventDefault();
        duplicateField(selected);
      } else if (event.key === "Escape") {
        setSelectedKey(null);
      } else if (event.key.startsWith("Arrow")) {
        event.preventDefault();
        const step = event.shiftKey ? 0.01 : 0.002;
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        update(
          selected.key,
          clampRect({ x: selected.x + dx, y: selected.y + dy, width: selected.width, height: selected.height }),
        );
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, removeField, duplicateField, update, save]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function goToPage(page: number) {
    const clamped = Math.min(Math.max(page, 1), pages.length);
    setCurrentPage(clamped);
    scroller.current
      ?.querySelector(`[data-page-number="${clamped}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function onScroll() {
    const area = scroller.current;
    if (!area) return;
    const middle = area.getBoundingClientRect().top + area.clientHeight / 3;
    for (const node of area.querySelectorAll<HTMLElement>("[data-page-number]")) {
      const rect = node.getBoundingClientRect();
      if (rect.top <= middle && rect.bottom >= middle) {
        setCurrentPage(Number(node.dataset.pageNumber));
        break;
      }
    }
  }

  async function goNext() {
    if (dirty && !(await save())) return;
    if (doc.isTemplate) {
      try {
        const { id } = await api<{ id: string }>(`/api/documents/${doc.id}/duplicate`, {
          json: { asTemplate: false },
        });
        router.push(`/documents/${id}/recipients`);
      } catch (e) {
        toast.error(errorMessage(e));
      }
    } else {
      router.push(`/documents/${doc.id}/recipients`);
    }
  }

  const changeZoom = (delta: number) =>
    setZoom(Math.round(Math.min(Math.max(scale + delta, MIN_ZOOM), MAX_ZOOM) * 100) / 100);

  return (
    <div className="flex h-dvh flex-col bg-zinc-100">
      <header className="flex h-13 shrink-0 items-center gap-2 border-b bg-white px-3">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Back"
          nativeButton={false}
          render={<Link href={doc.isTemplate ? "/templates" : `/documents/${doc.id}`} />}
        >
          <ArrowLeft />
        </Button>
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{doc.title}</p>
        <div className="flex items-center gap-0.5 text-sm" role="group" aria-label="Zoom">
          <Button variant="ghost" size="icon-sm" aria-label="Zoom out" onClick={() => changeZoom(-0.1)}>
            <Minus />
          </Button>
          <button className="w-12 text-center tabular-nums text-zinc-600 hover:text-zinc-900" title="Fit to width" onClick={() => setZoom(null)}>
            {Math.round(scale * 100)}%
          </button>
          <Button variant="ghost" size="icon-sm" aria-label="Zoom in" onClick={() => changeZoom(0.1)}>
            <Plus />
          </Button>
        </div>
        <div className="hidden items-center gap-0.5 text-sm sm:flex" role="group" aria-label="Page">
          <Button variant="ghost" size="icon-sm" aria-label="Previous page" disabled={currentPage <= 1} onClick={() => goToPage(currentPage - 1)}>
            <ChevronLeft />
          </Button>
          <span className="w-14 text-center tabular-nums text-zinc-600">
            {currentPage} / {pages.length}
          </span>
          <Button variant="ghost" size="icon-sm" aria-label="Next page" disabled={currentPage >= pages.length} onClick={() => goToPage(currentPage + 1)}>
            <ChevronRight />
          </Button>
        </div>
        <Button variant="outline" onClick={() => setPreview(!preview)} aria-pressed={preview}>
          {preview ? <EyeOff /> : <Eye />}
          <span className="hidden sm:inline">{preview ? "Exit preview" : "Preview"}</span>
        </Button>
        <Button variant="outline" onClick={() => void save()} disabled={saving || !dirty}>
          {saving ? <Loader2 className="animate-spin" /> : <Save />}
          <span className="hidden sm:inline">{dirty ? "Save" : "Saved"}</span>
        </Button>
        <Button onClick={() => void goNext()} disabled={saving}>
          <Send />
          <span className="hidden sm:inline">{doc.isTemplate ? "Use template" : "Send"}</span>
        </Button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {!preview && (
          <aside className="shrink-0 overflow-auto border-b bg-white p-2 lg:w-52 lg:border-r lg:border-b-0">
            <h2 className="hidden px-1.5 pb-1.5 text-xs font-medium text-zinc-500 lg:block">Drag onto the page</h2>
            <ul className="flex gap-1 lg:flex-col">
              {FIELD_TYPES.map((type) => {
                const Icon = FIELD_ICONS[type];
                return (
                  <li key={type}>
                    <button
                      type="button"
                      data-field-type={type}
                      onPointerDown={(event) => startPaletteDrag(event, type)}
                      className="flex w-full cursor-grab touch-none items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm whitespace-nowrap hover:bg-zinc-100 active:cursor-grabbing"
                      title={FIELD_META[type].hint}
                    >
                      <Icon className="size-4 text-zinc-500" />
                      {FIELD_META[type].label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>
        )}

        <div
          ref={scroller}
          onScroll={onScroll}
          onPointerDown={() => setSelectedKey(null)}
          className="min-h-0 min-w-0 flex-1 overflow-auto p-6"
        >
          {failed && (
            <p role="alert" className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
              This PDF couldn&apos;t be displayed. Reload the page to try again.
            </p>
          )}
          <div className="flex w-fit min-w-full flex-col gap-5">
            {pages.map((page, index) => {
              const pageNumber = index + 1;
              const size = displayedSize(page);
              return (
                <PdfPage key={pageNumber} pdf={pdf} pageNumber={pageNumber} geometry={page} scale={scale}>
                  {fields
                    .filter((field) => field.pageNumber === pageNumber)
                    .map((field) => (
                      <FieldBox
                        key={field.key}
                        field={field}
                        color={partyById.get(field.partyId)?.color ?? "#71717a"}
                        partyName={partyById.get(field.partyId)?.role ?? ""}
                        selected={!preview && field.key === selectedKey}
                        preview={preview}
                        pxPerPoint={(size.width * scale) / size.width}
                        onMove={startMove}
                        onResize={startResize}
                      />
                    ))}
                </PdfPage>
              );
            })}
          </div>
        </div>

        {!preview && (
          <aside className="max-h-[45dvh] shrink-0 overflow-auto border-t bg-white lg:max-h-none lg:w-80 lg:border-t-0 lg:border-l">
            <PartyPanel
              documentId={doc.id}
              isTemplate={doc.isTemplate}
              parties={parties}
              activePartyId={activePartyId}
              onActivate={(id) => {
                // Only picks who new fields go to. Reassigning uses the field's own "Assigned to".
                setActivePartyId(id);
                setSelectedKey(null);
              }}
              onPartiesChange={(next) => {
                setParties(next);
                setFields((all) => all.filter((field) => next.some((p) => p.id === field.partyId)));
                if (!next.some((p) => p.id === activePartyId)) setActivePartyId(next[0]?.id ?? null);
              }}
              fieldCount={(partyId) => fields.filter((f) => f.partyId === partyId).length}
            />
            {selected ? (
              <FieldProperties
                field={selected}
                parties={parties}
                onChange={(patch) => update(selected.key, patch)}
                onDelete={() => removeField(selected.key)}
                onDuplicate={() => duplicateField(selected)}
              />
            ) : (
              <p className="p-4 text-sm text-zinc-500">
                Select a field to edit it. New fields go to the highlighted party.
              </p>
            )}
          </aside>
        )}
      </div>

      {ghost && (
        <div
          className="pointer-events-none fixed z-50 flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-md border-2 bg-white/90 px-2 py-1 text-sm shadow-lg"
          style={{
            left: ghost.x,
            top: ghost.y,
            borderColor: activePartyId ? partyById.get(activePartyId)?.color : "#71717a",
          }}
        >
          {FIELD_META[ghost.type].label}
        </div>
      )}
    </div>
  );
}

function FieldBox({
  field,
  color,
  partyName,
  selected,
  preview,
  pxPerPoint,
  onMove,
  onResize,
}: {
  field: EditorField;
  color: string;
  partyName: string;
  selected: boolean;
  preview: boolean;
  pxPerPoint: number;
  onMove: (event: React.PointerEvent, field: EditorField) => void;
  onResize: (event: React.PointerEvent, field: EditorField, handle: ResizeHandle) => void;
}) {
  const Icon = FIELD_ICONS[field.fieldType];
  const fontSize = (field.configuration.fontSize ?? DEFAULT_FONT_SIZE) * pxPerPoint;
  return (
    <div
      data-field-key={field.key}
      data-field-label={field.label}
      onPointerDown={(event) => onMove(event, field)}
      title={`${field.label} (${partyName})`}
      className={cn(
        "absolute flex touch-none items-center gap-1 overflow-visible rounded-[3px] border select-none",
        preview ? "cursor-default" : "cursor-move",
      )}
      style={{
        left: `${field.x * 100}%`,
        top: `${field.y * 100}%`,
        width: `${field.width * 100}%`,
        height: `${field.height * 100}%`,
        borderColor: color,
        borderWidth: selected ? 2 : 1,
        backgroundColor: `${color}22`,
        color,
        fontSize: Math.min(fontSize, 14),
      }}
    >
      {field.fieldType === "checkbox" ? (
        <CheckMark checked markStyle={field.configuration.checkStyle ?? DEFAULT_CHECK_STYLE} />
      ) : (
        <div
          className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden px-1"
          style={{ justifyContent: ALIGN_TO_JUSTIFY[field.configuration.textAlign ?? "left"] }}
        >
          {field.fieldType !== "select" && <Icon className="size-3.5 shrink-0" />}
          <span className="truncate leading-none font-medium">
            {field.configuration.placeholder || field.label}
            {field.required && " *"}
          </span>
        </div>
      )}
      {selected &&
        HANDLES.map(({ handle, className }) => (
          <span
            key={handle}
            data-handle={handle}
            onPointerDown={(event) => onResize(event, field, handle)}
            className={cn("absolute size-2.5 touch-none rounded-[2px] border bg-white", className)}
            style={{ borderColor: color }}
          />
        ))}
    </div>
  );
}
