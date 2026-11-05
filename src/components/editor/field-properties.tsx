"use client";

import { AlignCenter, AlignLeft, AlignRight, Copy, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { Party } from "@/db/schema";
import { clampRect } from "@/lib/coordinates";
import {
  ALIGNABLE_FIELDS,
  DATE_FORMATS,
  DEFAULT_CHECK_STYLE,
  DEFAULT_DATE_FORMAT,
  DEFAULT_FONT_SIZE,
  FIELD_META,
  formatDate,
  TEXT_PRESETS,
  type CheckStyle,
  type DateFormat,
  type FieldConfig,
  type TextAlign,
} from "@/lib/fields";
import type { EditorField } from "./field-editor";

const ALIGN_OPTIONS: { value: TextAlign; label: string; icon: typeof AlignLeft }[] = [
  { value: "left", label: "Align left", icon: AlignLeft },
  { value: "center", label: "Align center", icon: AlignCenter },
  { value: "right", label: "Align right", icon: AlignRight },
];

const num = (value: string) => (value === "" ? undefined : Number(value));

export function FieldProperties({
  field,
  parties,
  onChange,
  onDelete,
  onDuplicate,
}: {
  field: EditorField;
  parties: Party[];
  onChange: (patch: Partial<EditorField>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
}) {
  const config = field.configuration;
  const type = field.fieldType;
  const rules = config.validation ?? {};
  const setConfig = (patch: Partial<FieldConfig>) =>
    onChange({ configuration: { ...config, ...patch } });
  const setRules = (patch: NonNullable<FieldConfig["validation"]>) => {
    const next = { ...rules, ...patch };
    for (const key of Object.keys(next) as (keyof typeof next)[]) {
      if (next[key] === undefined) delete next[key];
    }
    setConfig({ validation: Object.keys(next).length ? next : undefined });
  };

  const isText = type === "text" || type === "textarea" || type === "name";
  const hasPlaceholder = isText || type === "email" || type === "number" || type === "select";
  const hasDefault = !["signature", "initials", "attachment", "stamp"].includes(type);
  const hasFont = !["signature", "initials", "checkbox"].includes(type);
  const hasOptions = type === "radio" || type === "select";

  const setPosition = (key: "x" | "y" | "width" | "height", percent: string) => {
    const value = Number(percent) / 100;
    if (Number.isNaN(value)) return;
    onChange(
      clampRect({ x: field.x, y: field.y, width: field.width, height: field.height, [key]: value }),
    );
  };

  return (
    <div className="space-y-3.5 p-4" key={field.key}>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">{FIELD_META[type].label} field</h2>
        <div className="flex gap-0.5">
          <Button variant="ghost" size="icon-sm" aria-label="Duplicate field" onClick={onDuplicate}>
            <Copy />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Delete field" onClick={onDelete}>
            <Trash2 />
          </Button>
        </div>
      </div>

      <Row label="Assigned to" id="prop-party">
        <NativeSelect id="prop-party" value={field.partyId} onChange={(e) => onChange({ partyId: e.target.value })}>
          {parties.map((party) => (
            <option key={party.id} value={party.id}>
              {party.role}
            </option>
          ))}
        </NativeSelect>
      </Row>

      <Row label="Label" id="prop-label">
        <Input id="prop-label" value={field.label} maxLength={200} onChange={(e) => onChange({ label: e.target.value })} />
      </Row>

      <div className="flex items-center justify-between">
        <Label htmlFor="prop-required">Required</Label>
        <Switch id="prop-required" checked={field.required} onCheckedChange={(required) => onChange({ required })} />
      </div>
      <div className="flex items-center justify-between">
        <Label htmlFor="prop-readonly">Read-only</Label>
        <Switch id="prop-readonly" checked={Boolean(config.readOnly)} onCheckedChange={(readOnly) => setConfig({ readOnly: readOnly || undefined })} />
      </div>

      {hasOptions && (
        <Row label="Options, one per line" id="prop-options">
          <Textarea
            id="prop-options"
            rows={4}
            defaultValue={(config.options ?? []).join("\n")}
            onChange={(e) =>
              setConfig({ options: e.target.value.split("\n").map((o) => o.trim()).filter(Boolean) })
            }
          />
        </Row>
      )}

      {type === "stamp" && (
        <Row label="Stamp text" id="prop-stamp">
          <Input id="prop-stamp" value={config.stampText ?? ""} maxLength={100} placeholder="APPROVED" onChange={(e) => setConfig({ stampText: e.target.value || undefined })} />
        </Row>
      )}

      {hasPlaceholder && (
        <Row label="Placeholder" id="prop-placeholder">
          <Input id="prop-placeholder" value={config.placeholder ?? ""} maxLength={200} onChange={(e) => setConfig({ placeholder: e.target.value || undefined })} />
        </Row>
      )}

      {type === "checkbox" && (
        <Row label="Checkbox style" id="prop-check-style">
          <NativeSelect
            id="prop-check-style"
            value={config.checkStyle ?? DEFAULT_CHECK_STYLE}
            onChange={(e) => {
              const checkStyle = e.target.value as CheckStyle;
              setConfig({ checkStyle: checkStyle === DEFAULT_CHECK_STYLE ? undefined : checkStyle });
            }}
          >
            <option value="check">✓ Tick only</option>
            <option value="box">☑ ☐ Box with tick</option>
          </NativeSelect>
        </Row>
      )}

      {type === "date" && (
        <Row label="Date format" id="prop-date-format">
          <NativeSelect
            id="prop-date-format"
            value={config.dateFormat ?? DEFAULT_DATE_FORMAT}
            onChange={(e) => {
              const dateFormat = e.target.value as DateFormat;
              setConfig({ dateFormat: dateFormat === DEFAULT_DATE_FORMAT ? undefined : dateFormat });
            }}
          >
            {DATE_FORMATS.map((format) => (
              <option key={format} value={format}>
                {formatDate("2026-12-31", format)}
              </option>
            ))}
          </NativeSelect>
        </Row>
      )}

      {hasDefault && (
        <Row label="Default value" id="prop-default" hint={type === "date" ? 'YYYY-MM-DD, or "today" for the signing date' : type === "checkbox" ? 'Enter "true" to start ticked' : undefined}>
          <Input id="prop-default" value={config.defaultValue ?? ""} maxLength={2000} onChange={(e) => setConfig({ defaultValue: e.target.value || undefined })} />
        </Row>
      )}

      {hasFont && (
        <Row label="Font size (pt)" id="prop-font">
          <Input id="prop-font" type="number" min={6} max={72} value={config.fontSize ?? DEFAULT_FONT_SIZE} onChange={(e) => setConfig({ fontSize: num(e.target.value) })} />
        </Row>
      )}

      {ALIGNABLE_FIELDS.includes(type) && (
        <div className="space-y-1">
          <p id="prop-align" className="text-xs font-medium text-zinc-600">Text alignment</p>
          <div role="group" aria-labelledby="prop-align" className="flex gap-1">
            {ALIGN_OPTIONS.map(({ value, label, icon: Icon }) => {
              const active = (config.textAlign ?? "left") === value;
              return (
                <Button
                  key={value}
                  type="button"
                  variant={active ? "default" : "outline"}
                  size="icon-sm"
                  aria-label={label}
                  aria-pressed={active}
                  title={label}
                  onClick={() => setConfig({ textAlign: value === "left" ? undefined : value })}
                >
                  <Icon />
                </Button>
              );
            })}
          </div>
        </div>
      )}

      {isText && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Validation</legend>
          <div className="grid grid-cols-2 gap-2">
            <Row label="Min length" id="rule-minlen">
              <Input id="rule-minlen" type="number" min={0} value={rules.minLength ?? ""} onChange={(e) => setRules({ minLength: num(e.target.value) })} />
            </Row>
            <Row label="Max length" id="rule-maxlen">
              <Input id="rule-maxlen" type="number" min={1} value={rules.maxLength ?? ""} onChange={(e) => setRules({ maxLength: num(e.target.value) })} />
            </Row>
          </div>
          <Row label="Format" id="rule-preset">
            <NativeSelect
              id="rule-preset"
              value={rules.preset ?? ""}
              onChange={(e) => setRules({ preset: (e.target.value || undefined) as (typeof TEXT_PRESETS)[number] | undefined })}
            >
              <option value="">Any</option>
              {TEXT_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {preset[0].toUpperCase() + preset.slice(1)}
                </option>
              ))}
            </NativeSelect>
          </Row>
        </fieldset>
      )}
      {type === "number" && (
        <fieldset className="grid grid-cols-2 gap-2">
          <legend className="mb-2 text-sm font-medium">Validation</legend>
          <Row label="Minimum" id="rule-min">
            <Input id="rule-min" type="number" value={rules.min ?? ""} onChange={(e) => setRules({ min: num(e.target.value) })} />
          </Row>
          <Row label="Maximum" id="rule-max">
            <Input id="rule-max" type="number" value={rules.max ?? ""} onChange={(e) => setRules({ max: num(e.target.value) })} />
          </Row>
        </fieldset>
      )}
      {type === "date" && (
        <fieldset className="grid grid-cols-2 gap-2">
          <legend className="mb-2 text-sm font-medium">Validation</legend>
          <Row label="Earliest" id="rule-mindate">
            <Input id="rule-mindate" type="date" value={rules.minDate ?? ""} onChange={(e) => setRules({ minDate: e.target.value || undefined })} />
          </Row>
          <Row label="Latest" id="rule-maxdate">
            <Input id="rule-maxdate" type="date" value={rules.maxDate ?? ""} onChange={(e) => setRules({ maxDate: e.target.value || undefined })} />
          </Row>
        </fieldset>
      )}

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Position on page {field.pageNumber} (%)</legend>
        <div className="grid grid-cols-2 gap-2">
          {(["x", "y", "width", "height"] as const).map((key) => (
            <Row key={key} label={key === "x" ? "Left" : key === "y" ? "Top" : key === "width" ? "Width" : "Height"} id={`pos-${key}`}>
              <Input
                id={`pos-${key}`}
                type="number"
                step={0.1}
                min={0}
                max={100}
                value={Math.round(field[key] * 1000) / 10}
                onChange={(e) => setPosition(key, e.target.value)}
              />
            </Row>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

function Row({
  label,
  id,
  hint,
  children,
}: {
  label: string;
  id: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs text-zinc-600">
        {label}
      </Label>
      {children}
      {hint && <p className="text-xs text-zinc-500">{hint}</p>}
    </div>
  );
}
