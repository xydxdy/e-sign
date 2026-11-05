import { describe, expect, it } from "vitest";
import {
  coerceFieldValue,
  fieldConfigSchema,
  fieldInputSchema,
  formatDate,
  initialFieldValue,
  validateFieldValue,
  type ValidatableField,
} from "@/lib/fields";

const make = (fieldType: ValidatableField["fieldType"], extra: Partial<ValidatableField> = {}) => ({
  fieldType,
  label: "Field",
  required: true,
  configuration: {},
  ...extra,
});

describe("validateFieldValue", () => {
  it("requires required fields, including an unticked checkbox", () => {
    for (const type of ["text", "date", "name", "signature", "stamp", "attachment"] as const) {
      expect(validateFieldValue(make(type), "").ok).toBe(false);
    }
    expect(validateFieldValue(make("checkbox"), false).ok).toBe(false);
    expect(validateFieldValue(make("checkbox"), true).ok).toBe(true);
  });

  it("lets optional fields stay empty", () => {
    expect(validateFieldValue(make("text", { required: false }), "")).toEqual({
      ok: true,
      value: null,
    });
    expect(validateFieldValue(make("checkbox", { required: false }), false)).toEqual({
      ok: true,
      value: false,
    });
  });

  it("checks email, number, and date formats", () => {
    expect(validateFieldValue(make("email"), "not-an-email").ok).toBe(false);
    expect(validateFieldValue(make("email"), "a@b.co").ok).toBe(true);
    expect(validateFieldValue(make("number"), "12a").ok).toBe(false);
    expect(validateFieldValue(make("number"), "-12.5").ok).toBe(true);
    expect(validateFieldValue(make("date"), "2026-02-30").ok).toBe(false);
    expect(validateFieldValue(make("date"), "2026-02-28").ok).toBe(true);
  });

  it("applies configured rules", () => {
    const number = make("number", { configuration: { validation: { min: 1, max: 5 } } });
    expect(validateFieldValue(number, "0").ok).toBe(false);
    expect(validateFieldValue(number, "5").ok).toBe(true);
    const text = make("text", {
      configuration: { validation: { minLength: 2, maxLength: 3, preset: "digits" } },
    });
    expect(validateFieldValue(text, "1").ok).toBe(false);
    expect(validateFieldValue(text, "1234").ok).toBe(false);
    expect(validateFieldValue(text, "ab").ok).toBe(false);
    expect(validateFieldValue(text, "12").ok).toBe(true);
    const date = make("date", { configuration: { validation: { minDate: "2026-01-01" } } });
    expect(validateFieldValue(date, "2025-12-31").ok).toBe(false);
  });

  it("only accepts configured options", () => {
    const radio = make("radio", { configuration: { options: ["Yes", "No"] } });
    expect(validateFieldValue(radio, "Maybe").ok).toBe(false);
    expect(validateFieldValue(radio, "Yes").ok).toBe(true);
  });

  it("rejects malformed signature values and wrong types", () => {
    expect(validateFieldValue(make("signature"), { fileId: "x", method: "draw" }).ok).toBe(false);
    expect(validateFieldValue(make("text"), { evil: true }).ok).toBe(false);
    expect(validateFieldValue(make("checkbox"), "true").ok).toBe(false);
  });

  it("keeps single-line fields to one line", () => {
    expect(validateFieldValue(make("text"), "a\nb").ok).toBe(false);
    expect(validateFieldValue(make("textarea"), "a\nb").ok).toBe(true);
  });

  it("strips control characters and trims", () => {
    expect(coerceFieldValue(make("text"), "  a\u0000b\u0007 ")).toEqual({ ok: true, value: "ab" });
  });

  it("caps text length", () => {
    expect(coerceFieldValue(make("textarea"), "x".repeat(10_001)).ok).toBe(false);
  });
});

describe("initialFieldValue", () => {
  const party = { name: "Somchai", email: "s@example.com" };
  it("prefills name and email from the party", () => {
    expect(initialFieldValue(make("name"), party)).toBe("Somchai");
    expect(initialFieldValue(make("email"), party)).toBe("s@example.com");
  });
  it("resolves today's date", () => {
    const value = initialFieldValue(make("date", { configuration: { defaultValue: "today" } }), party);
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("fieldInputSchema", () => {
  const base = {
    partyId: "6f3c0a53-3f1a-4a8e-9e0f-111111111111",
    pageNumber: 1,
    fieldType: "text",
    label: "A",
    x: 0.1,
    y: 0.1,
    width: 0.2,
    height: 0.1,
    required: true,
    configuration: {},
  };
  it("rejects fields past the page edge", () => {
    expect(fieldInputSchema.safeParse({ ...base, x: 0.9 }).success).toBe(false);
  });
  it("requires options on radio and dropdown fields", () => {
    expect(fieldInputSchema.safeParse({ ...base, fieldType: "select" }).success).toBe(false);
    expect(
      fieldInputSchema.safeParse({
        ...base,
        fieldType: "select",
        configuration: { options: ["A"] },
      }).success,
    ).toBe(true);
  });
  it("requires a default on a required read-only field", () => {
    expect(
      fieldInputSchema.safeParse({ ...base, configuration: { readOnly: true } }).success,
    ).toBe(false);
  });
  it("rejects unknown configuration keys", () => {
    expect(
      fieldInputSchema.safeParse({ ...base, configuration: { pattern: "(a+)+$" } }).success,
    ).toBe(false);
  });
});

describe("textAlign configuration", () => {
  it("accepts left, center, and right, and rejects anything else", () => {
    for (const textAlign of ["left", "center", "right"]) {
      expect(fieldConfigSchema.safeParse({ textAlign }).success).toBe(true);
    }
    expect(fieldConfigSchema.safeParse({ textAlign: "justify" }).success).toBe(false);
  });
});

describe("formatDate", () => {
  it.each([
    ["YYYY-MM-DD", "2026-03-05"],
    ["DD/MM/YYYY", "05/03/2026"],
    ["MM/DD/YYYY", "03/05/2026"],
    ["DD MMM YYYY", "05 Mar 2026"],
    ["D MMMM YYYY", "5 March 2026"],
    ["MMMM D, YYYY", "March 5, 2026"],
  ] as const)("formats %s", (format, expected) => {
    expect(formatDate("2026-03-05", format)).toBe(expected);
  });

  it("defaults to the stored form, and leaves values that aren't dates alone", () => {
    expect(formatDate("2026-03-05")).toBe("2026-03-05");
    expect(formatDate("today", "DD/MM/YYYY")).toBe("today");
    expect(formatDate("2026-13-05", "D MMMM YYYY")).toBe("2026-13-05");
  });

  it("is accepted in a field's configuration only with a known format", () => {
    expect(fieldConfigSchema.safeParse({ dateFormat: "DD/MM/YYYY" }).success).toBe(true);
    expect(fieldConfigSchema.safeParse({ dateFormat: "YY/M/D" }).success).toBe(false);
  });
});
