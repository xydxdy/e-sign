import { and, eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, getDb } from "@/db";
import {
  auditEvents,
  completionCertificates,
  documents,
  fieldValues,
  jobs,
  signatureRecords,
} from "@/db/schema";
import { sha256Hex } from "@/server/crypto";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { FontSet } from "@/server/pdf/fonts";
import { stampFields } from "@/server/pdf/render";
import { AppError } from "@/server/errors";
import { storeSignature, submitSigning } from "@/server/services/signing";
import { finalizeDocument } from "@/server/services/finalize";
import { processJobs, runWorker } from "@/server/services/worker";
import { getStorage, readObject } from "@/server/storage";
import {
  contextFor,
  field,
  makePdf,
  makeSignaturePng,
  sendScenario,
} from "../helpers/factories";
import { inspectPdf } from "../helpers/pdf-inspect";

afterAll(closeDb);

async function finalPdf(documentId: string) {
  const [doc] = await getDb().select().from(documents).where(eq(documents.id, documentId));
  expect(doc.status).toBe("completed");
  return { doc, bytes: await readObject(doc.finalizedFileKey!) };
}

describe("critical flow: two parties, two pages, two links, one PDF", () => {
  it("produces one final PDF with both parties' fields in the right positions", async () => {
    const s = await sendScenario({
      fieldsFor: (p) => [
        field(p.Employer, "name", { pageNumber: 1, label: "Employer name", x: 0.1, y: 0.1, width: 0.4, height: 0.04 }),
        field(p.Employer, "date", { pageNumber: 1, label: "Date", x: 0.6, y: 0.1, width: 0.2, height: 0.04 }),
        field(p.Employer, "signature", { pageNumber: 1, label: "Employer sig", x: 0.1, y: 0.8, width: 0.3, height: 0.1 }),
        field(p.Employee, "checkbox", { pageNumber: 2, label: "Agree", x: 0.1, y: 0.2, width: 0.04, height: 0.03 }),
        field(p.Employee, "text", { pageNumber: 2, label: "Title", x: 0.2, y: 0.2, width: 0.5, height: 0.04 }),
        field(p.Employee, "signature", { pageNumber: 2, label: "Employee sig", x: 0.5, y: 0.7, width: 0.4, height: 0.1 }),
      ],
    });
    expect(s.links.Employer).not.toBe(s.links.Employee);
    const [name, date, sigA, check, text, sigB] = s.fields;
    const png = await makeSignaturePng();

    const a = await contextFor(s.links.Employer);
    const sigValueA = await storeSignature(a.context, { fieldId: sigA.id, method: "draw", bytes: png }, a.request);

    // Neither party can touch the other's fields, in either direction.
    await expect(
      submitSigning(a.context, { values: { [text.id]: "forged by A" }, consent: true }, a.request),
    ).rejects.toMatchObject({ code: "field_forbidden" });
    const b = await contextFor(s.links.Employee);
    await expect(
      submitSigning(b.context, { values: { [name.id]: "forged by B" }, consent: true }, b.request),
    ).rejects.toMatchObject({ code: "field_forbidden" });

    await submitSigning(
      a.context,
      {
        values: { [name.id]: "Alice Employer", [date.id]: "2026-11-04", [sigA.id]: sigValueA },
        consent: true,
      },
      a.request,
    );
    expect((await getDb().select().from(documents).where(eq(documents.id, s.documentId)))[0].status).toBe(
      "partially_signed",
    );

    const b2 = await contextFor(s.links.Employee);
    const sigValueB = await storeSignature(b2.context, { fieldId: sigB.id, method: "type", bytes: png }, b2.request);
    const result = await submitSigning(
      b2.context,
      {
        values: { [check.id]: true, [text.id]: "Bob Employee Title", [sigB.id]: sigValueB },
        consent: true,
      },
      b2.request,
    );
    expect(result.documentComplete).toBe(true);

    await runWorker();
    const { bytes, doc } = await finalPdf(s.documentId);
    const pages = await inspectPdf(bytes);

    // Two original pages at their original size, then the certificate.
    expect(pages.length).toBeGreaterThanOrEqual(3);
    expect(pages[0]).toMatchObject({ width: 612, height: 792 });
    expect(pages[1]).toMatchObject({ width: 612, height: 792 });

    const textOn = (page: number, str: string) => pages[page - 1].texts.find((t) => t.str.includes(str));

    // Page 1: Party A. Stored rects converted to points: x = 0.1 * 612, field spans y 0.1-0.14.
    const nameText = textOn(1, "Alice Employer")!;
    expect(nameText).toBeDefined();
    expect(nameText.x).toBeCloseTo(0.1 * 612 + 2, 0);
    expect(nameText.y).toBeGreaterThan(792 * (1 - 0.14));
    expect(nameText.y).toBeLessThan(792 * (1 - 0.1));
    const dateText = textOn(1, "2026-11-04")!;
    expect(dateText.x).toBeCloseTo(0.6 * 612 + 2, 0);

    // Page 2: Party B.
    const titleText = textOn(2, "Bob Employee Title")!;
    expect(titleText.x).toBeCloseTo(0.2 * 612 + 2, 0);
    expect(titleText.y).toBeGreaterThan(792 * (1 - 0.24));
    expect(titleText.y).toBeLessThan(792 * (1 - 0.2));

    // Each party's values are only on their own page.
    expect(textOn(1, "Bob Employee")).toBeUndefined();
    expect(textOn(2, "Alice Employer")).toBeUndefined();

    // Signatures: inside their fields, aspect ratio kept (the source image is 3:1).
    expect(pages[0].images).toHaveLength(1);
    const imageA = pages[0].images[0];
    const boxA = { x: 0.1 * 612, y: 792 * (1 - 0.9), width: 0.3 * 612, height: 79.2 };
    expect(imageA.x).toBeGreaterThanOrEqual(boxA.x - 0.01);
    expect(imageA.y).toBeGreaterThanOrEqual(boxA.y - 0.01);
    expect(imageA.x + imageA.width).toBeLessThanOrEqual(boxA.x + boxA.width + 0.01);
    expect(imageA.y + imageA.height).toBeLessThanOrEqual(boxA.y + boxA.height + 0.01);
    expect(imageA.width / imageA.height).toBeCloseTo(3, 1);

    expect(pages[1].images).toHaveLength(1);
    const imageB = pages[1].images[0];
    const boxB = { x: 0.5 * 612, y: 792 * (1 - 0.8), width: 0.4 * 612, height: 79.2 };
    expect(imageB.x).toBeGreaterThanOrEqual(boxB.x - 0.01);
    expect(imageB.x + imageB.width).toBeLessThanOrEqual(boxB.x + boxB.width + 0.01);
    expect(imageB.y).toBeGreaterThanOrEqual(boxB.y - 0.01);

    // Certificate names both parties and the integrity hashes.
    const certificate = pages.slice(2).flatMap((p) => p.texts.map((t) => t.str)).join(" ");
    expect(certificate).toContain("Certificate of Completion");
    expect(certificate).toContain("Employer Person");
    expect(certificate).toContain("Employee Person");
    expect(certificate).toContain("not a certificate-based");

    // Integrity: the stored hash matches the file that was saved.
    const [cert] = await getDb()
      .select()
      .from(completionCertificates)
      .where(eq(completionCertificates.documentId, s.documentId));
    expect(cert.finalSha256).toBe(sha256Hex(bytes));
    expect(certificate).toContain(cert.originalSha256);
    expect(doc.finalizedFileKey).toContain(cert.finalSha256.slice(0, 32));

    // Evidence recorded per signature.
    const records = await getDb()
      .select()
      .from(signatureRecords)
      .where(eq(signatureRecords.documentId, s.documentId));
    expect(records.map((r) => r.method).sort()).toEqual(["draw", "type"]);
    for (const record of records) {
      expect(record.documentVersion).toBe(1);
      expect(record.documentSha256).toBe(cert.originalSha256);
      expect(record.consentText).toContain("sign this document electronically");
      expect(record.signedAt).toBeInstanceOf(Date);
    }

    // The completed document can't be changed.
    await expect(
      submitSigning((await contextFor(s.links.Employer)).context, { values: {}, consent: true }, a.request),
    ).rejects.toBeInstanceOf(AppError);
    expect(await finalizeDocument(s.documentId)).toBe("skipped");
    const again = await finalPdf(s.documentId);
    expect(sha256Hex(again.bytes)).toBe(cert.finalSha256);
  });
});

async function singleField(options: {
  pdf?: Uint8Array;
  type: Parameters<typeof field>[1];
  value?: unknown;
  overrides?: Parameters<typeof field>[2];
  name?: string;
}) {
  const s = await sendScenario({
    roles: ["A"],
    pdf: options.pdf,
    partyOverrides: options.name ? { A: { name: options.name } } : undefined,
    fieldsFor: (p) => [field(p.A, options.type, options.overrides)],
  });
  const { context, request } = await contextFor(s.links.A);
  await submitSigning(context, { values: { [s.fields[0].id]: options.value }, consent: true }, request);
  await runWorker();
  return inspectPdf((await finalPdf(s.documentId)).bytes);
}

describe("page handling", () => {
  it("keeps mixed page sizes unchanged", async () => {
    const pages = await singleField({
      pdf: await makePdf([{ width: 300, height: 400 }, { width: 842, height: 595 }]),
      type: "text",
      value: "Hello",
    });
    expect(pages[0]).toMatchObject({ width: 300, height: 400 });
    expect(pages[1]).toMatchObject({ width: 842, height: 595 });
  });

  it("places text correctly on a rotated page", async () => {
    const pages = await singleField({
      pdf: await makePdf([{ rotate: 90 }]),
      type: "text",
      value: "Rotated",
      overrides: { x: 0.25, y: 0.5, width: 0.5, height: 0.1 },
    });
    // Displayed as 792 x 612. pdf.js applies the rotation to give viewport coordinates,
    // so here we check the raw user-space anchor: displayed (u, v) maps to (v, u).
    expect(pages[0]).toMatchObject({ width: 792, height: 612 });
    const text = pages[0].texts.find((t) => t.str.includes("Rotated"))!;
    expect(text).toBeDefined();
    const displayedU = text.y;
    const displayedV = text.x;
    expect(displayedU).toBeCloseTo(0.25 * 792 + 2, 0);
    expect(displayedV).toBeGreaterThan(0.5 * 612);
    expect(displayedV).toBeLessThan(0.6 * 612);
  });

  it("honours a non-zero crop box", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    page.setCropBox(100, 200, 400, 500);
    const pages = await singleField({
      pdf: await doc.save(),
      type: "text",
      value: "Cropped",
      overrides: { x: 0, y: 0, width: 0.5, height: 0.1 },
    });
    const text = pages[0].texts.find((t) => t.str.includes("Cropped"))!;
    expect(text.x).toBeCloseTo(100 + 2, 0);
    expect(text.y).toBeGreaterThan(200 + 500 - 50);
    expect(text.y).toBeLessThan(200 + 500);
  });

  it("keeps a signature in its field when the crop box is larger than the page", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]).setCropBox(-50, -50, 800, 1000);
    const box = { x: 0.3, y: 0.4, width: 0.26, height: 0.06 };
    const bytes = await stampFields(
      await doc.save(),
      [
        {
          ...box,
          id: "f",
          pageNumber: 1,
          fieldType: "signature",
          configuration: {},
          value: { fileId: "signature", method: "draw" },
          partyName: "A",
          signedAt: null,
        },
      ],
      makeSignaturePng,
    );
    const [page] = await inspectPdf(bytes);
    // Viewers only show the part of the crop box that is on the page.
    expect(page).toMatchObject({ width: 612, height: 792 });
    const [image] = page.images;
    expect(image.x).toBeGreaterThanOrEqual(box.x * 612 - 0.01);
    expect(image.x + image.width).toBeLessThanOrEqual((box.x + box.width) * 612 + 0.01);
    expect(image.y).toBeGreaterThanOrEqual((1 - box.y - box.height) * 792 - 0.01);
    expect(image.y + image.height).toBeLessThanOrEqual((1 - box.y) * 792 + 0.01);
  });
});

describe("field rendering", () => {
  it("embeds non-Latin text without failing", async () => {
    const pages = await singleField({ type: "text", value: "สมชาย ใจดี Иван Ελληνικά Łódź" });
    const all = pages[0].texts.map((t) => t.str).join("").replace(/\s/g, "");
    expect(all).toContain("สมชาย");
    expect(all).toContain("Иван");
    expect(all).toContain("Ελληνικά");
    expect(all).toContain("Łódź");
  });

  it("gives stacked Thai marks no width, so they don't open gaps between letters", async () => {
    const doc = await PDFDocument.create();
    const fonts = new FontSet(doc);
    // น and ท only, against น + sara ii + mai tho + ท: the marks must add nothing.
    expect(await fonts.width("น\u0E35\u0E49ท", 10)).toBeCloseTo(await fonts.width("นท", 10), 5);
  });

  it("doesn't fail on a script with no bundled font", async () => {
    const pages = await singleField({ type: "text", value: "田中 Tanaka" });
    expect(pages[0].texts.map((t) => t.str).join("")).toContain("Tanaka");
  });

  it("shrinks long single-line text to stay inside its field", async () => {
    const pages = await singleField({
      type: "text",
      value: "A very long value that could not possibly fit at the configured size",
      overrides: { x: 0.1, y: 0.1, width: 0.2, height: 0.04, configuration: { fontSize: 24 } },
    });
    expect(pages[0].texts.some((t) => t.str.startsWith("A very long"))).toBe(true);
  });

  it("draws text at the field's chosen alignment", async () => {
    const box = { x: 0.1, y: 0.1, width: 0.5, height: 0.04 };
    const startOf = async (textAlign?: "center" | "right") => {
      const pages = await singleField({
        type: "name",
        value: "Aligned",
        overrides: { ...box, configuration: { textAlign } },
      });
      return pages[0].texts.find((t) => t.str.includes("Aligned"))!.x;
    };
    const left = await startOf();
    const center = await startOf("center");
    const right = await startOf("right");
    const fieldLeft = box.x * 612;
    const fieldWidth = box.width * 612;
    expect(left).toBeCloseTo(fieldLeft + 2, 0);
    expect(center).toBeGreaterThan(fieldLeft + fieldWidth * 0.3);
    expect(right).toBeGreaterThan(center);
    // Centered text has the same margin on both sides, and right-aligned text twice that margin.
    expect(right - left).toBeCloseTo((center - left) * 2, 0);
  });

  it("draws a checkbox in its chosen style", async () => {
    const countStrokes = async (value: boolean, checkStyle?: "check" | "box") => {
      const bytes = await stampFields(
        await makePdf(),
        [
          {
            id: "f",
            pageNumber: 1,
            fieldType: "checkbox",
            x: 0.1,
            y: 0.1,
            width: 0.05,
            height: 0.05,
            configuration: { checkStyle },
            value,
            partyName: "A",
            signedAt: null,
          },
        ],
        async () => new Uint8Array(),
      );
      const pdf = await getDocument({ data: new Uint8Array(bytes) }).promise;
      const { fnArray } = await (await pdf.getPage(1)).getOperatorList();
      return fnArray.filter((fn) => fn === OPS.stroke || fn === OPS.constructPath).length;
    };
    const blank = await countStrokes(false);
    const tick = await countStrokes(true);
    const emptyBox = await countStrokes(false, "box");
    const tickedBox = await countStrokes(true, "box");

    // The default is a tick alone, so an unticked box draws nothing beyond the original page.
    expect(await countStrokes(true, "check")).toBe(tick);
    expect(tick).toBeGreaterThan(blank);
    expect(emptyBox).toBeGreaterThan(blank);
    expect(tickedBox).toBe(emptyBox + (tick - blank));
  });

  it("draws a date in the field's chosen format", async () => {
    const pages = await singleField({
      type: "date",
      value: "2026-03-05",
      overrides: { width: 0.4, configuration: { dateFormat: "D MMMM YYYY" } },
    });
    const text = pages[0].texts.map((t) => t.str).join("");
    expect(text).toContain("5 March 2026");
    expect(text).not.toContain("2026-03-05");
  });

  it("aligns each wrapped line of a text area", async () => {
    const pages = await singleField({
      type: "textarea",
      value: "Short\nA much longer second line",
      overrides: { x: 0.1, y: 0.1, width: 0.5, height: 0.2, configuration: { textAlign: "right" } },
    });
    const short = pages[0].texts.find((t) => t.str.includes("Short"))!;
    const long = pages[0].texts.find((t) => t.str.includes("longer"))!;
    expect(short.x).toBeGreaterThan(long.x);
  });

  it("wraps a text area across lines, within the field", async () => {
    const pages = await singleField({
      type: "textarea",
      value: "Line one is here\nLine two is here and it wraps because it is much longer than the box",
      overrides: { x: 0.1, y: 0.1, width: 0.3, height: 0.2 },
    });
    const lines = pages[0].texts.filter((t) => t.y > 792 * 0.7);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) {
      expect(line.x).toBeGreaterThanOrEqual(0.1 * 612);
      expect(line.y).toBeLessThanOrEqual(792 * 0.9);
    }
  });

  it("renders radio, dropdown, stamp, and number fields", async () => {
    const s = await sendScenario({
      roles: ["A"],
      fieldsFor: (p) => [
        field(p.A, "radio", { y: 0.1, height: 0.1, configuration: { options: ["Red", "Blue"] } }),
        field(p.A, "select", { y: 0.3, configuration: { options: ["One", "Two"] } }),
        field(p.A, "number", { y: 0.4 }),
        field(p.A, "stamp", { y: 0.5, height: 0.1, configuration: { stampText: "PAID" } }),
        field(p.A, "text", {
          y: 0.7,
          configuration: { readOnly: true, defaultValue: "Owner's fixed text" },
        }),
        field(p.A, "text", { y: 0.8, required: false, label: "left blank" }),
      ],
    });
    const { context, request } = await contextFor(s.links.A);
    await submitSigning(
      context,
      {
        values: {
          [s.fields[0].id]: "Blue",
          [s.fields[1].id]: "Two",
          [s.fields[2].id]: "42.5",
          [s.fields[3].id]: true,
        },
        consent: true,
      },
      request,
    );
    await runWorker();
    const pages = await inspectPdf((await finalPdf(s.documentId)).bytes);
    const text = pages[0].texts.map((t) => t.str).join(" | ");
    for (const expected of ["Red", "Blue", "Two", "42.5", "PAID", "Owner's fixed text"]) {
      expect(text).toContain(expected);
    }
  });
});

describe("final PDF integrity and recovery", () => {
  it("refuses to finalize if the stored original was changed", async () => {
    const s = await sendScenario({ roles: ["A"] });
    const { context, request } = await contextFor(s.links.A);
    await submitSigning(context, { values: { [s.fields[0].id]: "x" }, consent: true }, request);

    const [doc] = await getDb().select().from(documents).where(eq(documents.id, s.documentId));
    const genuine = await readObject(doc.originalFileKey);
    await getStorage().put(doc.originalFileKey, await makePdf([{ text: "Tampered" }]), "application/pdf");

    await processJobs();
    const [job] = await getDb().select().from(jobs).where(eq(jobs.documentId, s.documentId));
    expect(job.status).toBe("pending");
    expect(job.lastError).toContain("hash");
    expect((await getDb().select().from(documents).where(eq(documents.id, s.documentId)))[0].status).toBe(
      "partially_signed",
    );

    // Once the file is restored, the retry succeeds.
    await getStorage().put(doc.originalFileKey, genuine, "application/pdf");
    await getDb().update(jobs).set({ availableAt: new Date() }).where(eq(jobs.id, job.id));
    await processJobs();
    expect((await getDb().select().from(documents).where(eq(documents.id, s.documentId)))[0].status).toBe(
      "completed",
    );
  });

  it("picks a job back up after a worker crashed mid-run", async () => {
    const s = await sendScenario({ roles: ["A"] });
    const { context, request } = await contextFor(s.links.A);
    await submitSigning(context, { values: { [s.fields[0].id]: "x" }, consent: true }, request);
    // As left behind by a crashed worker: running, with a lapsed lease.
    await getDb()
      .update(jobs)
      .set({ status: "running", attempts: 1, lockedUntil: new Date(Date.now() - 1000) })
      .where(eq(jobs.documentId, s.documentId));
    await processJobs();
    await finalPdf(s.documentId);
  });

  it("gives up after repeated failures and audits it", async () => {
    const s = await sendScenario({ roles: ["A"] });
    const { context, request } = await contextFor(s.links.A);
    await submitSigning(context, { values: { [s.fields[0].id]: "x" }, consent: true }, request);
    const [doc] = await getDb().select().from(documents).where(eq(documents.id, s.documentId));
    await getStorage().delete(doc.originalFileKey);
    await getDb().update(jobs).set({ attempts: 4 }).where(eq(jobs.documentId, s.documentId));
    await processJobs();
    const [job] = await getDb().select().from(jobs).where(eq(jobs.documentId, s.documentId));
    expect(job.status).toBe("failed");
    const events = await getDb()
      .select()
      .from(auditEvents)
      .where(
        and(eq(auditEvents.documentId, s.documentId), eq(auditEvents.eventType, "finalization_failed")),
      );
    expect(events).toHaveLength(1);
  });

  it("stores values with submission time", async () => {
    const s = await sendScenario({ roles: ["A"] });
    const { context, request } = await contextFor(s.links.A);
    await submitSigning(context, { values: { [s.fields[0].id]: "x" }, consent: true }, request);
    const [value] = await getDb().select().from(fieldValues).where(eq(fieldValues.fieldId, s.fields[0].id));
    expect(value.submittedAt).toBeInstanceOf(Date);
  });
});
