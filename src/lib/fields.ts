import { z } from "zod";

export const FIELD_TYPES = [
  "signature",
  "initials",
  "text",
  "textarea",
  "checkbox",
  "radio",
  "select",
  "date",
  "name",
  "email",
  "number",
  "attachment",
  "stamp",
] as const;
export type FieldKind = (typeof FIELD_TYPES)[number];

export const FIELD_META: Record<
  FieldKind,
  { label: string; width: number; height: number; hint: string }
> = {
  signature: { label: "Signature", width: 0.26, height: 0.06, hint: "Draw, type, or upload" },
  initials: { label: "Initials", width: 0.09, height: 0.045, hint: "Signer's initials" },
  text: { label: "Text", width: 0.24, height: 0.03, hint: "Single line" },
  textarea: { label: "Text area", width: 0.36, height: 0.09, hint: "Multiple lines" },
  checkbox: { label: "Checkbox", width: 0.03, height: 0.022, hint: "Yes or no" },
  radio: { label: "Radio group", width: 0.2, height: 0.075, hint: "Pick one option" },
  select: { label: "Dropdown", width: 0.22, height: 0.03, hint: "Pick from a list" },
  date: { label: "Date", width: 0.16, height: 0.03, hint: "Date picker" },
  name: { label: "Name", width: 0.24, height: 0.03, hint: "Full name" },
  email: { label: "Email", width: 0.28, height: 0.03, hint: "Email address" },
  number: { label: "Number", width: 0.14, height: 0.03, hint: "Numeric input" },
  attachment: { label: "Attachment", width: 0.24, height: 0.035, hint: "Supporting file" },
  stamp: { label: "Stamp", width: 0.2, height: 0.07, hint: "Configured stamp" },
};

export const TEXT_ALIGNS = ["left", "center", "right"] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];

/** Field types that show a typed or chosen value on one line or a text block. */
export const ALIGNABLE_FIELDS: readonly FieldKind[] = [
  "text",
  "textarea",
  "name",
  "email",
  "number",
  "date",
  "select",
];

/** The flexbox equivalent of a text alignment, for values laid out in a flex container. */
export const ALIGN_TO_JUSTIFY: Record<TextAlign, "flex-start" | "center" | "flex-end"> = {
  left: "flex-start",
  center: "center",
  right: "flex-end",
};

/** "check" is a tick alone (blank when unticked); "box" is a tick in a box (empty box when unticked). */
export const CHECK_STYLES = ["check", "box"] as const;
export type CheckStyle = (typeof CHECK_STYLES)[number];
export const DEFAULT_CHECK_STYLE: CheckStyle = "check";

export const DATE_FORMATS = [
  "YYYY-MM-DD",
  "DD/MM/YYYY",
  "MM/DD/YYYY",
  "DD MMM YYYY",
  "D MMMM YYYY",
  "MMMM D, YYYY",
] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export const DEFAULT_DATE_FORMAT: DateFormat = "YYYY-MM-DD";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** Displays a stored YYYY-MM-DD date. Anything else is returned as it is. */
export function formatDate(value: string, format: DateFormat = DEFAULT_DATE_FORMAT): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const month = match && MONTHS[Number(match[2]) - 1];
  if (!match || !month) return value;
  const [, yyyy, mm, dd] = match;
  const day = String(Number(dd));
  switch (format) {
    case "YYYY-MM-DD":
      return value;
    case "DD/MM/YYYY":
      return `${dd}/${mm}/${yyyy}`;
    case "MM/DD/YYYY":
      return `${mm}/${dd}/${yyyy}`;
    case "DD MMM YYYY":
      return `${dd} ${month.slice(0, 3)} ${yyyy}`;
    case "D MMMM YYYY":
      return `${day} ${month} ${yyyy}`;
    case "MMMM D, YYYY":
      return `${month} ${day}, ${yyyy}`;
  }
}

export const TEXT_PRESETS = ["email", "phone", "digits", "alphanumeric"] as const;

const PRESET_PATTERNS: Record<(typeof TEXT_PRESETS)[number], { re: RegExp; message: string }> = {
  email: { re: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, message: "Enter a valid email address" },
  phone: { re: /^\+?[0-9 ()\-.]{6,20}$/, message: "Enter a valid phone number" },
  digits: { re: /^[0-9]+$/, message: "Use digits only" },
  alphanumeric: { re: /^[\p{L}\p{N}]+$/u, message: "Use letters and numbers only" },
};

// Owners pick presets rather than writing a regex: a pattern run against signer
// input on the server would be a ReDoS vector.
export const validationRulesSchema = z
  .object({
    minLength: z.number().int().min(0).max(10_000).optional(),
    maxLength: z.number().int().min(1).max(10_000).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    minDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    maxDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    preset: z.enum(TEXT_PRESETS).optional(),
  })
  .strict();

export const fieldConfigSchema = z
  .object({
    placeholder: z.string().max(200).optional(),
    defaultValue: z.string().max(2000).optional(),
    fontSize: z.number().min(6).max(72).optional(),
    textAlign: z.enum(TEXT_ALIGNS).optional(),
    dateFormat: z.enum(DATE_FORMATS).optional(),
    checkStyle: z.enum(CHECK_STYLES).optional(),
    readOnly: z.boolean().optional(),
    options: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
    stampText: z.string().max(100).optional(),
    validation: validationRulesSchema.optional(),
  })
  .strict();
export type FieldConfig = z.infer<typeof fieldConfigSchema>;

export const DEFAULT_FONT_SIZE = 9;
export const MAX_TEXT_LENGTH = 10_000;

export const fieldInputSchema = z
  .object({
    partyId: z.string().uuid(),
    pageNumber: z.number().int().min(1),
    fieldType: z.enum(FIELD_TYPES),
    label: z.string().trim().max(200),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().positive().max(1),
    height: z.number().positive().max(1),
    required: z.boolean(),
    configuration: fieldConfigSchema,
  })
  .superRefine((field, ctx) => {
    if (field.x + field.width > 1.000001 || field.y + field.height > 1.000001) {
      ctx.addIssue({ code: "custom", message: "Field extends past the page edge" });
    }
    if (["radio", "select"].includes(field.fieldType) && !field.configuration.options?.length) {
      ctx.addIssue({
        code: "custom",
        message: `"${field.label || FIELD_META[field.fieldType].label}" needs at least one option`,
      });
    }
    if (
      field.configuration.readOnly &&
      field.required &&
      !field.configuration.defaultValue &&
      field.fieldType !== "stamp"
    ) {
      ctx.addIssue({
        code: "custom",
        message: `"${field.label || FIELD_META[field.fieldType].label}" is required and read-only, so it needs a default value`,
      });
    }
    const rules = field.configuration.validation;
    if (rules?.min !== undefined && rules.max !== undefined && rules.min > rules.max) {
      ctx.addIssue({ code: "custom", message: "Minimum is greater than maximum" });
    }
    if (
      rules?.minLength !== undefined &&
      rules.maxLength !== undefined &&
      rules.minLength > rules.maxLength
    ) {
      ctx.addIssue({ code: "custom", message: "Minimum length is greater than maximum length" });
    }
  });
export type FieldInput = z.infer<typeof fieldInputSchema>;

export const SIGNATURE_METHODS = ["draw", "type", "upload"] as const;
export type SignatureMethod = (typeof SIGNATURE_METHODS)[number];

export interface SignatureValue {
  fileId: string;
  method: SignatureMethod;
}
export interface AttachmentValue {
  fileId: string;
  fileName: string;
}

const signatureValueSchema = z.object({
  fileId: z.string().uuid(),
  method: z.enum(SIGNATURE_METHODS),
});
const attachmentValueSchema = z.object({
  fileId: z.string().uuid(),
  fileName: z.string().max(255),
});

export interface ValidatableField {
  fieldType: FieldKind;
  label: string;
  required: boolean;
  configuration: FieldConfig;
}

export type CoerceResult = { ok: true; value: unknown } | { ok: false; message: string };

function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === "" || value === false;
}

/** Checks a value's shape only. Used for drafts, where incomplete input is allowed. */
export function coerceFieldValue(field: ValidatableField, raw: unknown): CoerceResult {
  if (raw === null || raw === undefined || raw === "") return { ok: true, value: null };
  switch (field.fieldType) {
    case "signature":
    case "initials": {
      const parsed = signatureValueSchema.safeParse(raw);
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, message: "Invalid signature" };
    }
    case "attachment": {
      const parsed = attachmentValueSchema.safeParse(raw);
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, message: "Invalid attachment" };
    }
    case "checkbox":
      return typeof raw === "boolean"
        ? { ok: true, value: raw }
        : { ok: false, message: "Invalid checkbox value" };
    case "stamp":
      return raw === true
        ? { ok: true, value: true }
        : { ok: false, message: "Invalid stamp value" };
    default:
      if (typeof raw !== "string") return { ok: false, message: "Expected text" };
      if (raw.length > MAX_TEXT_LENGTH) return { ok: false, message: "Text is too long" };
      // Control characters have no place on a signed page; keep newlines for text areas.
      return {
        ok: true,
        value: raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim(),
      };
  }
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/** Full validation, applied on the server to every value at submission. */
export function validateFieldValue(field: ValidatableField, raw: unknown): CoerceResult {
  const coerced = coerceFieldValue(field, raw);
  if (!coerced.ok) return coerced;
  const value = coerced.value;
  const name = field.label || FIELD_META[field.fieldType].label;

  if (isEmptyValue(value)) {
    if (field.required) return { ok: false, message: `${name} is required` };
    return { ok: true, value: field.fieldType === "checkbox" ? false : null };
  }

  const rules = field.configuration.validation ?? {};
  switch (field.fieldType) {
    case "email":
      if (!PRESET_PATTERNS.email.re.test(value as string)) {
        return { ok: false, message: PRESET_PATTERNS.email.message };
      }
      break;
    case "number": {
      const n = Number(value);
      if (!Number.isFinite(n) || !/^-?\d+(\.\d+)?$/.test(value as string)) {
        return { ok: false, message: `${name} must be a number` };
      }
      if (rules.min !== undefined && n < rules.min) {
        return { ok: false, message: `${name} must be at least ${rules.min}` };
      }
      if (rules.max !== undefined && n > rules.max) {
        return { ok: false, message: `${name} must be at most ${rules.max}` };
      }
      break;
    }
    case "date":
      if (!isRealDate(value as string)) {
        return { ok: false, message: `${name} must be a valid date` };
      }
      if (rules.minDate && (value as string) < rules.minDate) {
        return { ok: false, message: `${name} must be on or after ${rules.minDate}` };
      }
      if (rules.maxDate && (value as string) > rules.maxDate) {
        return { ok: false, message: `${name} must be on or before ${rules.maxDate}` };
      }
      break;
    case "radio":
    case "select":
      if (!field.configuration.options?.includes(value as string)) {
        return { ok: false, message: `Choose one of the options for ${name}` };
      }
      break;
    case "text":
    case "textarea":
    case "name": {
      const text = value as string;
      if (rules.minLength !== undefined && text.length < rules.minLength) {
        return { ok: false, message: `${name} must be at least ${rules.minLength} characters` };
      }
      if (rules.maxLength !== undefined && text.length > rules.maxLength) {
        return { ok: false, message: `${name} must be at most ${rules.maxLength} characters` };
      }
      if (rules.preset && !PRESET_PATTERNS[rules.preset].re.test(text)) {
        return { ok: false, message: PRESET_PATTERNS[rules.preset].message };
      }
      if (field.fieldType !== "textarea" && /[\r\n]/.test(text)) {
        return { ok: false, message: `${name} must be a single line` };
      }
      break;
    }
    default:
      break;
  }
  return { ok: true, value };
}

/** The value a read-only field carries, which signers cannot change. */
export function readOnlyValue(field: ValidatableField): unknown {
  const fallback = field.configuration.defaultValue ?? null;
  if (field.fieldType === "stamp") return true;
  if (field.fieldType === "checkbox") return fallback === "true";
  return fallback;
}

export function todayUtc(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Initial value offered to a signer. `today` is a date field's special default. */
export function initialFieldValue(
  field: ValidatableField,
  party: { name: string; email: string | null },
): unknown {
  const fallback = field.configuration.defaultValue;
  switch (field.fieldType) {
    case "name":
      return fallback || party.name || null;
    case "email":
      return fallback || party.email || null;
    case "date":
      return fallback === "today" ? todayUtc() : (fallback ?? null);
    case "checkbox":
      return fallback === "true";
    case "signature":
    case "initials":
    case "attachment":
    case "stamp":
      return null;
    default:
      return fallback ?? null;
  }
}

export const PARTY_COLORS = [
  "#2563eb", // blue
  "#9333ea", // purple
  "#ea580c", // orange
  "#059669", // emerald
  "#db2777", // pink
  "#0891b2", // cyan
  "#ca8a04", // amber
  "#4f46e5", // indigo
  "#dc2626", // red
  "#65a30d", // lime
] as const;

export function partyColor(index: number): string {
  return PARTY_COLORS[index % PARTY_COLORS.length];
}
