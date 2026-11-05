"use client";

import { CheckCircle2, ChevronRight, Download, FileText, Loader2, Paperclip, Stamp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Logo } from "@/components/logo";
import { PdfPage, useElementWidth, usePdfDocument } from "@/components/pdf/pdf-pages";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { CheckMark } from "@/components/check-mark";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError, errorMessage } from "@/lib/api";
import { displayedSize } from "@/lib/coordinates";
import {
  ALIGN_TO_JUSTIFY,
  DEFAULT_CHECK_STYLE,
  DEFAULT_DATE_FORMAT,
  DEFAULT_FONT_SIZE,
  FIELD_META,
  formatDate,
  type AttachmentValue,
  type SignatureValue,
} from "@/lib/fields";
import { cn } from "@/lib/utils";
import type { CompletedField, SignerField, SignerView } from "@/server/services/signing";
import { SignatureDialog, type AppliedSignature } from "./signature-dialog";

const isFilled = (value: unknown) =>
  value !== null && value !== undefined && value !== "" && value !== false;

export function SigningRoom({
  token,
  view,
  signatureFont,
}: {
  token: string;
  view: SignerView;
  signatureFont: string;
}) {
  const router = useRouter();
  const editable = view.gate === "ready";
  const finished = view.gate === "signed" || view.gate === "doc_finalizing" || view.gate === "doc_completed";
  const [reviewing, setReviewing] = useState(false);

  useEffect(() => {
    if (view.gate !== "doc_finalizing" && view.gate !== "signed") return;
    const timer = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(timer);
  }, [view.gate, router]);

  if (finished && !reviewing) {
    return <Confirmation token={token} view={view} onReview={() => setReviewing(true)} />;
  }
  return (
    <Room
      token={token}
      view={view}
      signatureFont={signatureFont}
      editable={editable}
      onBack={finished ? () => setReviewing(false) : undefined}
    />
  );
}

function Confirmation({
  token,
  view,
  onReview,
}: {
  token: string;
  view: SignerView;
  onReview: () => void;
}) {
  const waiting = view.otherParties.filter((p) => p.status !== "signed" && p.status !== "declined");
  const complete = view.document.status === "completed";
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-10">
      <div className="w-full max-w-md rounded-xl border bg-white p-6 text-center shadow-sm">
        <CheckCircle2 className="mx-auto size-10 text-emerald-600" />
        <h1 className="mt-3 text-lg font-semibold">
          {complete ? "This document is complete" : "Thanks, you've signed"}
        </h1>
        <p className="mt-2 text-sm text-zinc-600">
          {complete
            ? `Every party has signed "${view.document.title}".`
            : waiting.length > 0
              ? `Your part of "${view.document.title}" is done. Still waiting for: ${waiting.map((p) => p.name || p.role).join(", ")}.`
              : `The final copy of "${view.document.title}" is being prepared.`}
        </p>
        <div className="mt-5 flex flex-col gap-2">
          {view.document.canDownload && (
            <Button size="lg" nativeButton={false} render={<a href={`/api/sign/${token}/final`} />}>
              <Download /> Download signed PDF
            </Button>
          )}
          <Button size="lg" variant="outline" onClick={onReview}>
            <FileText /> Review what you signed
          </Button>
        </div>
      </div>
    </div>
  );
}

function Room({
  token,
  view,
  signatureFont,
  editable,
  onBack,
}: {
  token: string;
  view: SignerView;
  signatureFont: string;
  editable: boolean;
  onBack?: () => void;
}) {
  const router = useRouter();
  const { pdf, failed } = usePdfDocument(`/api/sign/${token}/file`);
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    Object.fromEntries(view.fields.map((field) => [field.id, field.value])),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [signatureField, setSignatureField] = useState<SignerField | null>(null);
  const [signatureBusy, setSignatureBusy] = useState(false);
  const [signatureError, setSignatureError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ signature?: SignatureValue; initials?: SignatureValue }>({});
  const [finishOpen, setFinishOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [consent, setConsent] = useState(false);
  const [declineReason, setDeclineReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftDirty, setDraftDirty] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const areaWidth = useElementWidth(scroller);

  const pages = view.document.pages;
  const maxPageWidth = Math.max(...pages.map((p) => displayedSize(p).width));
  const scale = areaWidth > 0 ? Math.min((areaWidth - 16) / maxPageWidth, 1.5) : 1;

  const requiredFields = useMemo(
    () => view.fields.filter((f) => f.required && !f.configuration.readOnly),
    [view.fields],
  );
  const filledCount = requiredFields.filter((f) => isFilled(values[f.id])).length;
  const allFilled = filledCount === requiredFields.length;
  const progress = requiredFields.length ? (filledCount / requiredFields.length) * 100 : 100;

  const setValue = useCallback((id: string, value: unknown) => {
    setValues((current) => ({ ...current, [id]: value }));
    setErrors((current) => {
      if (!current[id]) return current;
      const rest = { ...current };
      delete rest[id];
      return rest;
    });
    setDraftDirty(true);
  }, []);

  const focusField = useCallback((field: SignerField) => {
    setActiveId(field.id);
    const node = scroller.current?.querySelector<HTMLElement>(`[data-field-id="${field.id}"]`);
    if (node) {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
      node.querySelector<HTMLElement>("input, textarea, select, button")?.focus({ preventScroll: true });
    } else {
      scroller.current
        ?.querySelector(`[data-page-number="${field.pageNumber}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  function nextField() {
    const order = view.fields.filter((f) => !f.configuration.readOnly);
    const start = Math.max(order.findIndex((f) => f.id === activeId), -1);
    const rotated = [...order.slice(start + 1), ...order.slice(0, start + 1)];
    const target =
      rotated.find((f) => f.required && !isFilled(values[f.id])) ??
      rotated.find((f) => !isFilled(values[f.id])) ??
      rotated[0];
    if (target) focusField(target);
  }

  async function saveDraft() {
    setSavingDraft(true);
    try {
      await api(`/api/sign/${token}/draft`, { json: { values: writableValues() } });
      setDraftDirty(false);
      toast.success("Draft saved. Open your link again to continue.");
    } catch (e) {
      handleSubmitError(e);
    } finally {
      setSavingDraft(false);
    }
  }

  function writableValues() {
    return Object.fromEntries(
      view.fields
        .filter((f) => !f.configuration.readOnly)
        .map((f) => [f.id, values[f.id] ?? null]),
    );
  }

  function handleSubmitError(e: unknown) {
    if (e instanceof ApiError && e.fieldErrors) {
      setErrors(e.fieldErrors);
      const first = view.fields.find((f) => e.fieldErrors![f.id]);
      if (first) focusField(first);
      toast.error("Some fields need attention.");
    } else {
      toast.error(errorMessage(e));
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) router.refresh();
    }
  }

  function startFinish() {
    if (!allFilled) {
      const first = requiredFields.find((f) => !isFilled(values[f.id]));
      setErrors(
        Object.fromEntries(
          requiredFields
            .filter((f) => !isFilled(values[f.id]))
            .map((f) => [f.id, `${f.label || FIELD_META[f.fieldType].label} is required`]),
        ),
      );
      if (first) focusField(first);
      return;
    }
    setConsent(false);
    setFinishOpen(true);
  }

  async function finish() {
    setSubmitting(true);
    try {
      await api(`/api/sign/${token}/submit`, { json: { values: writableValues(), consent: true } });
      setDraftDirty(false);
      setFinishOpen(false);
      router.refresh();
    } catch (e) {
      setFinishOpen(false);
      handleSubmitError(e);
    } finally {
      setSubmitting(false);
    }
  }

  async function decline() {
    setSubmitting(true);
    try {
      await api(`/api/sign/${token}/decline`, { json: { reason: declineReason.trim() || undefined } });
      setDeclineOpen(false);
      router.refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSubmitting(false);
    }
  }

  async function applySignature(signature: AppliedSignature) {
    if (!signatureField) return;
    setSignatureBusy(true);
    setSignatureError(null);
    try {
      const form = new FormData();
      form.set("fieldId", signatureField.id);
      form.set("method", signature.method);
      form.set("file", signature.blob, "signature.png");
      const { value } = await api<{ value: SignatureValue }>(`/api/sign/${token}/signature`, { form });
      setValue(signatureField.id, value);
      setSaved((current) => ({
        ...current,
        [signatureField.fieldType === "initials" ? "initials" : "signature"]: value,
      }));
      setSignatureField(null);
    } catch (e) {
      setSignatureError(errorMessage(e));
    } finally {
      setSignatureBusy(false);
    }
  }

  useEffect(() => {
    if (!draftDirty || !editable) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draftDirty, editable]);

  const savedForDialog =
    signatureField && saved[signatureField.fieldType === "initials" ? "initials" : "signature"];

  return (
    <div className="flex h-dvh flex-col bg-zinc-100">
      <header className="z-20 shrink-0 border-b bg-white">
        <div className="flex items-center gap-3 px-3 py-2">
          <Logo className="hidden text-sm sm:inline-flex" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{view.document.title}</p>
            <p className="truncate text-xs text-zinc-500">
              Signing as {view.party.name || view.party.role} ({view.party.role})
              {view.document.senderName && `, sent by ${view.document.senderName}`}
            </p>
          </div>
          {editable ? (
            <div className="flex items-center gap-1.5">
              <Button variant="ghost" className="hidden sm:inline-flex" onClick={() => setDeclineOpen(true)}>
                Decline
              </Button>
              {view.document.allowDrafts && (
                <Button variant="outline" onClick={saveDraft} disabled={savingDraft || !draftDirty}>
                  {savingDraft && <Loader2 className="animate-spin" />}
                  Save draft
                </Button>
              )}
              <Button onClick={startFinish}>Finish signing</Button>
            </div>
          ) : (
            onBack && (
              <Button variant="outline" onClick={onBack}>
                Back
              </Button>
            )
          )}
        </div>
        {editable && (
          <div className="flex items-center gap-3 border-t px-3 py-1.5">
            <Progress value={progress} className="flex-1" aria-label="Required fields completed" />
            <span className="text-xs whitespace-nowrap text-zinc-600 tabular-nums" data-testid="progress-text">
              {filledCount} of {requiredFields.length} required
            </span>
            <Button variant="secondary" size="sm" onClick={nextField} data-testid="next-field">
              Next field <ChevronRight />
            </Button>
          </div>
        )}
        {view.gate === "waiting_turn" && (
          <p role="status" className="border-t bg-amber-50 px-3 py-2 text-sm text-amber-900">
            It isn&apos;t your turn yet. You&apos;ll be able to sign after{" "}
            {view.otherParties.filter((p) => p.status !== "signed").map((p) => p.name || p.role).join(", ")}{" "}
            {view.otherParties.filter((p) => p.status !== "signed").length === 1 ? "has" : "have"} signed.
          </p>
        )}
        {editable && view.document.message && (
          <p className="border-t bg-zinc-50 px-3 py-2 text-sm text-zinc-700">
            <span className="font-medium">{view.document.senderName}:</span> {view.document.message}
          </p>
        )}
      </header>

      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-auto p-2 sm:p-4"
      >
        {failed && (
          <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            The document couldn&apos;t be displayed. Reload the page to try again.
          </p>
        )}
        <div className="flex flex-col gap-4 pb-16">
          {pages.map((page, index) => {
            const pageNumber = index + 1;
            return (
              <PdfPage key={pageNumber} pdf={pdf} pageNumber={pageNumber} geometry={page} scale={scale}>
                {view.completedFields
                  .filter((f) => f.pageNumber === pageNumber)
                  .map((field) => (
                    <CompletedOverlay key={field.id} field={field} token={token} scale={scale} />
                  ))}
                {view.fields
                  .filter((f) => f.pageNumber === pageNumber)
                  .map((field) => (
                    <FieldOverlay
                      key={field.id}
                      field={field}
                      value={values[field.id]}
                      error={errors[field.id]}
                      active={activeId === field.id}
                      editable={editable && !field.configuration.readOnly}
                      color={view.party.color}
                      partyName={view.party.name}
                      token={token}
                      scale={scale}
                      onFocus={() => setActiveId(field.id)}
                      onChange={(value) => setValue(field.id, value)}
                      onOpenSignature={() => {
                        setSignatureError(null);
                        setSignatureField(field);
                      }}
                    />
                  ))}
              </PdfPage>
            );
          })}
        </div>
        {editable && (
          <div className="pb-6 text-center sm:hidden">
            <Button variant="ghost" onClick={() => setDeclineOpen(true)}>
              Decline to sign
            </Button>
          </div>
        )}
      </div>

      {signatureField && (
        // Keyed by field, so each one opens with a clean slate.
        <SignatureDialog
          key={signatureField.id}
          title={signatureField.label || (signatureField.fieldType === "initials" ? "Initials" : "Signature")}
          kind={signatureField.fieldType === "initials" ? "initials" : "signature"}
          defaultText={
            signatureField.fieldType === "initials"
              ? view.party.name.split(/\s+/).map((part) => part[0] ?? "").join("").toUpperCase()
              : view.party.name
          }
          fontFamily={signatureFont}
          saved={savedForDialog ? { previewUrl: `/api/sign/${token}/files/${savedForDialog.fileId}` } : null}
          hasValue={isFilled(values[signatureField.id])}
          busy={signatureBusy}
          error={signatureError}
          onClose={() => setSignatureField(null)}
          onApply={applySignature}
          onUseSaved={() => {
            if (savedForDialog) setValue(signatureField.id, savedForDialog);
            setSignatureField(null);
          }}
          onClear={() => {
            setValue(signatureField.id, null);
            setSignatureField(null);
          }}
        />
      )}

      <Dialog open={finishOpen} onOpenChange={setFinishOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm your signature</DialogTitle>
            <DialogDescription>You can&apos;t change your entries after you finish.</DialogDescription>
          </DialogHeader>
          <div className="flex items-start gap-2.5 rounded-lg border bg-zinc-50 p-3">
            <Checkbox
              id="consent"
              className="mt-0.5"
              checked={consent}
              onCheckedChange={(checked) => setConsent(checked === true)}
            />
            <Label htmlFor="consent" className="block text-sm leading-relaxed font-normal">
              {view.consentText}
            </Label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFinishOpen(false)}>
              Keep reviewing
            </Button>
            <Button onClick={finish} disabled={!consent || submitting}>
              {submitting && <Loader2 className="animate-spin" />} Sign document
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={declineOpen} onOpenChange={setDeclineOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Decline to sign?</DialogTitle>
            <DialogDescription>
              {view.document.senderName || "The sender"} will be told. This can&apos;t be undone from your link.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="decline-reason">Reason (optional)</Label>
            <Textarea id="decline-reason" rows={3} maxLength={1000} value={declineReason} onChange={(e) => setDeclineReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeclineOpen(false)}>
              Go back
            </Button>
            <Button variant="destructive" onClick={decline} disabled={submitting}>
              Decline to sign
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function boxStyle(field: { x: number; y: number; width: number; height: number }) {
  return {
    left: `${field.x * 100}%`,
    top: `${field.y * 100}%`,
    width: `${field.width * 100}%`,
    height: `${field.height * 100}%`,
  };
}

const INPUT_CLASS =
  "size-full min-w-0 bg-transparent px-[2px] text-zinc-900 outline-none placeholder:text-zinc-500/80 disabled:cursor-default";

function FieldOverlay({
  field,
  value,
  error,
  active,
  editable,
  color,
  partyName,
  token,
  scale,
  onFocus,
  onChange,
  onOpenSignature,
}: {
  field: SignerField;
  value: unknown;
  error?: string;
  active: boolean;
  editable: boolean;
  color: string;
  partyName: string;
  token: string;
  scale: number;
  onFocus: () => void;
  onChange: (value: unknown) => void;
  onOpenSignature: () => void;
}) {
  const config = field.configuration;
  const fontSize = (config.fontSize ?? DEFAULT_FONT_SIZE) * scale;
  const label = field.label || FIELD_META[field.fieldType].label;
  const placeholder = config.placeholder ?? label;
  const showHighlight = editable;

  return (
    <div
      data-field-id={field.id}
      data-field-label={field.label}
      className={cn("absolute rounded-[3px]", error && "ring-2 ring-red-500", active && editable && "ring-2")}
      style={{
        ...boxStyle(field),
        fontSize,
        backgroundColor: showHighlight ? `${color}1f` : undefined,
        outline: showHighlight ? `1px solid ${color}` : undefined,
        ["--tw-ring-color" as string]: error ? undefined : color,
      }}
      onFocusCapture={onFocus}
      title={error ?? label}
    >
      <FieldControl
        field={field}
        value={value}
        editable={editable}
        color={color}
        label={label}
        placeholder={placeholder}
        partyName={partyName}
        token={token}
        scale={scale}
        fontSize={fontSize}
        onChange={onChange}
        onOpenSignature={onOpenSignature}
      />
      {error && (
        <p role="alert" className="absolute top-full left-0 z-10 mt-0.5 rounded bg-red-600 px-1.5 py-0.5 text-[11px] leading-tight whitespace-nowrap text-white">
          {error}
        </p>
      )}
    </div>
  );
}

function FieldControl({
  field,
  value,
  editable,
  color,
  label,
  placeholder,
  partyName,
  token,
  scale,
  fontSize,
  onChange,
  onOpenSignature,
}: {
  field: SignerField;
  value: unknown;
  editable: boolean;
  color: string;
  label: string;
  placeholder: string;
  partyName: string;
  token: string;
  scale: number;
  fontSize: number;
  onChange: (value: unknown) => void;
  onOpenSignature: () => void;
}) {
  const config = field.configuration;
  const text = (value ?? "") as string;
  const align = config.textAlign ?? "left";
  switch (field.fieldType) {
    case "signature":
    case "initials": {
      const signature = value as SignatureValue | null;
      return (
        <button
          type="button"
          disabled={!editable}
          onClick={onOpenSignature}
          aria-label={signature ? `Replace ${label}` : `Add ${label}`}
          className="flex size-full items-center justify-center overflow-hidden text-xs font-medium"
          style={{ color }}
        >
          {signature ? (
            // eslint-disable-next-line @next/next/no-img-element -- an authenticated API route
            <img src={`/api/sign/${token}/files/${signature.fileId}`} alt={label} className="max-h-full max-w-full object-contain" />
          ) : editable ? (
            <span className="truncate px-1">{field.fieldType === "initials" ? "Initial here" : "Sign here"}</span>
          ) : null}
        </button>
      );
    }
    case "checkbox":
      return (
        <label className={cn("relative flex size-full items-center justify-center text-zinc-900", editable && "cursor-pointer")}>
          <input
            type="checkbox"
            aria-label={label}
            disabled={!editable}
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
            className={cn("absolute inset-0 m-0 size-full opacity-0", editable && "cursor-pointer")}
          />
          <CheckMark checked={value === true} markStyle={config.checkStyle ?? DEFAULT_CHECK_STYLE} />
        </label>
      );
    case "radio":
      return (
        <div role="radiogroup" aria-label={label} className="flex size-full flex-col">
          {(config.options ?? []).map((option) => (
            <label key={option} className="flex min-h-0 flex-1 cursor-pointer items-center gap-1 overflow-hidden whitespace-nowrap text-zinc-900">
              <input
                type="radio"
                name={field.id}
                disabled={!editable}
                checked={value === option}
                onChange={() => onChange(option)}
                style={{ accentColor: color }}
                className="shrink-0"
              />
              {option}
            </label>
          ))}
        </div>
      );
    case "select":
      return (
        <select
          aria-label={label}
          disabled={!editable}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          className={cn(INPUT_CLASS, "appearance-none")}
          style={{ textAlign: align, textAlignLast: align }}
        >
          <option value="">{placeholder}</option>
          {(config.options ?? []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      );
    case "textarea":
      return (
        <textarea
          aria-label={label}
          disabled={!editable}
          value={text}
          placeholder={editable ? placeholder : undefined}
          onChange={(e) => onChange(e.target.value)}
          className={cn(INPUT_CLASS, "resize-none leading-tight")}
          style={{ textAlign: align }}
          maxLength={config.validation?.maxLength}
        />
      );
    case "attachment": {
      const attachment = value as AttachmentValue | null;
      return (
        <AttachmentControl
          field={field}
          attachment={attachment}
          editable={editable}
          token={token}
          color={color}
          label={label}
          onChange={onChange}
        />
      );
    }
    case "stamp":
      return (
        <button
          type="button"
          disabled={!editable}
          aria-pressed={value === true}
          aria-label={value === true ? `Remove ${label}` : `Apply ${label}`}
          onClick={() => onChange(value === true ? null : true)}
          className="flex size-full flex-col items-center justify-center overflow-hidden leading-tight"
          style={{ color: value === true ? "#b91c1c" : color, border: value === true ? "1.5px solid #b91c1c" : undefined }}
        >
          {value === true ? (
            <>
              <span className="font-semibold" style={{ fontSize: Math.min(fontSize * 1.5, 22 * scale) }}>
                {config.stampText || "APPROVED"}
              </span>
              <span style={{ fontSize: fontSize * 0.7 }}>{partyName}</span>
            </>
          ) : (
            <span className="flex items-center gap-1 text-xs font-medium">
              <Stamp className="size-3.5" /> Apply stamp
            </span>
          )}
        </button>
      );
    case "date":
      // A native date input always uses the browser's format, so its own text is hidden
      // and the value is shown as it will appear in the PDF.
      return (
        <div className="relative size-full">
          <input
            aria-label={label}
            disabled={!editable}
            type="date"
            value={text}
            min={config.validation?.minDate}
            max={config.validation?.maxDate}
            onChange={(e) => onChange(e.target.value)}
            onClick={(e) => {
              try {
                e.currentTarget.showPicker();
              } catch {
                // Not supported here: the browser's own date controls still work.
              }
            }}
            className={cn(INPUT_CLASS, "[&::-webkit-datetime-edit]:opacity-0")}
            style={{ color: "transparent" }}
          />
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 flex items-center overflow-hidden pr-6 pl-[2px] whitespace-nowrap text-zinc-900"
            style={{ justifyContent: ALIGN_TO_JUSTIFY[align] }}
          >
            {text ? (
              formatDate(text, config.dateFormat)
            ) : editable ? (
              <span className="text-zinc-500/80">{config.dateFormat ?? DEFAULT_DATE_FORMAT}</span>
            ) : null}
          </span>
        </div>
      );
    default:
      return (
        <input
          aria-label={label}
          disabled={!editable}
          type={field.fieldType === "email" ? "email" : "text"}
          inputMode={field.fieldType === "number" ? "decimal" : undefined}
          value={text}
          placeholder={editable ? placeholder : undefined}
          maxLength={config.validation?.maxLength}
          onChange={(e) => onChange(e.target.value)}
          className={INPUT_CLASS}
          style={{ textAlign: align }}
        />
      );
  }
}

function AttachmentControl({
  field,
  attachment,
  editable,
  token,
  color,
  label,
  onChange,
}: {
  field: SignerField;
  attachment: AttachmentValue | null;
  editable: boolean;
  token: string;
  color: string;
  label: string;
  onChange: (value: unknown) => void;
}) {
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        disabled={!editable || busy}
        aria-label={attachment ? `Replace ${label}` : `Attach ${label}`}
        onClick={() => input.current?.click()}
        className="flex size-full items-center gap-1 overflow-hidden px-1 text-xs font-medium"
        style={{ color }}
      >
        {busy ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : <Paperclip className="size-3.5 shrink-0" />}
        <span className="truncate">{attachment?.fileName ?? "Attach a file"}</span>
      </button>
      <input
        ref={input}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-label={`File for ${label}`}
        accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx"
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          setBusy(true);
          try {
            const form = new FormData();
            form.set("fieldId", field.id);
            form.set("file", file);
            const { value } = await api<{ value: AttachmentValue }>(`/api/sign/${token}/attachment`, { form });
            onChange(value);
          } catch (e) {
            toast.error(errorMessage(e));
          } finally {
            setBusy(false);
          }
        }}
      />
    </>
  );
}

/** A value another party has already submitted. Always read-only. */
function CompletedOverlay({ field, token, scale }: { field: CompletedField; token: string; scale: number }) {
  const config = field.configuration;
  const fontSize = (config.fontSize ?? DEFAULT_FONT_SIZE) * scale;
  const value = field.value;
  let content: React.ReactNode = null;
  switch (field.fieldType) {
    case "signature":
    case "initials":
      if (value) {
        content = (
          // eslint-disable-next-line @next/next/no-img-element -- an authenticated API route
          <img
            src={`/api/sign/${token}/files/${(value as SignatureValue).fileId}`}
            alt={`${field.partyRole} signature`}
            className="mx-auto max-h-full max-w-full object-contain"
          />
        );
      }
      break;
    case "checkbox":
      content = (
        <span className="flex size-full items-center justify-center" aria-label={value === true ? "Ticked" : "Not ticked"}>
          <CheckMark checked={value === true} markStyle={config.checkStyle ?? DEFAULT_CHECK_STYLE} />
        </span>
      );
      break;
    case "radio":
      content = (
        <div className="flex size-full flex-col">
          {(config.options ?? []).map((option) => (
            <span key={option} className="flex min-h-0 flex-1 items-center gap-1 overflow-hidden whitespace-nowrap">
              {option === value ? "●" : "○"} {option}
            </span>
          ))}
        </div>
      );
      break;
    case "attachment":
      content = value ? (
        <span className="flex items-center gap-1 truncate">
          <Paperclip className="size-3 shrink-0" /> {(value as AttachmentValue).fileName}
        </span>
      ) : null;
      break;
    case "stamp":
      content = value ? (
        <span className="flex size-full flex-col items-center justify-center border-[1.5px] border-red-700 text-red-700">
          <span className="font-semibold">{config.stampText || "APPROVED"}</span>
          <span style={{ fontSize: fontSize * 0.7 }}>{field.partyName}</span>
        </span>
      ) : null;
      break;
    default:
      content = (
        <span
          className={cn("block size-full px-[2px]", field.fieldType === "textarea" ? "leading-tight whitespace-pre-wrap" : "flex items-center truncate")}
          style={{ textAlign: config.textAlign ?? "left", justifyContent: ALIGN_TO_JUSTIFY[config.textAlign ?? "left"] }}
        >
          {value === null || value === undefined
            ? ""
            : field.fieldType === "date"
              ? formatDate(String(value), config.dateFormat)
              : String(value)}
        </span>
      );
  }
  return (
    <div
      data-completed-field={field.label}
      className="pointer-events-none absolute overflow-hidden text-zinc-900"
      title={`${field.partyRole}: ${field.partyName}`}
      style={{ ...boxStyle(field), fontSize }}
    >
      {content}
    </div>
  );
}
