import { randomUUID } from "node:crypto";
import { PDFDocument, degrees, StandardFonts } from "pdf-lib";
import sharp from "sharp";
import { getDb } from "@/db";
import { users, type Field, type Party } from "@/db/schema";
import type { FieldInput } from "@/lib/fields";
import type { RequestMeta } from "@/server/services/audit";
import {
  addParty,
  createDocument,
  saveFields,
} from "@/server/services/documents";
import { sendDocument } from "@/server/services/invitations";
import { resolveToken, type SignerRequest } from "@/server/services/signing";

export const META: RequestMeta = { ipAddress: "203.0.113.10", userAgent: "vitest" };

export function signerRequest(): SignerRequest {
  // A unique IP keeps tests independent of each other's rate-limit counters.
  return { meta: { ipAddress: `test-${randomUUID()}`, userAgent: "vitest" } };
}

export async function makePdf(
  pages: { width?: number; height?: number; rotate?: number; text?: string }[] = [{}, {}],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [index, spec] of pages.entries()) {
    const page = doc.addPage([spec.width ?? 612, spec.height ?? 792]);
    page.drawText(spec.text ?? `Page ${index + 1}`, { x: 40, y: 40, size: 12, font });
    if (spec.rotate) page.setRotation(degrees(spec.rotate));
  }
  return doc.save();
}

export async function makeUser(name = "Owner") {
  const [user] = await getDb()
    .insert(users)
    .values({ name, email: `${randomUUID()}@example.com`, passwordHash: "scrypt$00$00" })
    .returning();
  return user;
}

/** A small signature-like PNG: black on transparent, wider than it is tall. */
export async function makeSignaturePng(): Promise<Uint8Array> {
  return sharp({
    create: { width: 300, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
  })
    .png()
    .toBuffer();
}

export function field(
  partyId: string,
  type: FieldInput["fieldType"],
  overrides: Partial<FieldInput> = {},
): FieldInput {
  return {
    partyId,
    pageNumber: 1,
    fieldType: type,
    label: type,
    x: 0.1,
    y: 0.1,
    width: 0.3,
    height: 0.05,
    required: true,
    configuration: {},
    ...overrides,
  };
}

export interface Scenario {
  ownerId: string;
  documentId: string;
  parties: Party[];
  fields: Field[];
  links: Record<string, string>;
}

export function tokenFrom(url: string): string {
  return url.split("/sign/")[1];
}

/**
 * Builds and sends a document. `fieldsFor` receives each role's party ID.
 * Sent in `links` mode, so every party's raw token is returned.
 */
export async function sendScenario(options: {
  roles?: string[];
  signingMode?: "parallel" | "sequential";
  fieldsFor?: (partyIds: Record<string, string>) => FieldInput[];
  pdf?: Uint8Array;
  allowDrafts?: boolean;
  partyOverrides?: Record<string, object>;
}): Promise<Scenario> {
  const roles = options.roles ?? ["Employer", "Employee"];
  const owner = await makeUser();
  const document = await createDocument({
    ownerId: owner.id,
    title: "Employment Agreement",
    fileName: "agreement.pdf",
    bytes: options.pdf ?? (await makePdf()),
    meta: META,
  });
  const parties: Party[] = [];
  for (const role of roles) {
    parties.push(
      await addParty(
        owner.id,
        document.id,
        {
          role,
          name: `${role} Person`,
          email: `${role.toLowerCase()}-${randomUUID().slice(0, 8)}@example.com`,
          ...options.partyOverrides?.[role],
        },
        META,
      ),
    );
  }
  const byRole = Object.fromEntries(parties.map((p) => [p.role, p.id]));
  const definitions =
    options.fieldsFor?.(byRole) ?? parties.map((p) => field(p.id, "text", { label: `${p.role} text` }));
  const fields = await saveFields(owner.id, document.id, definitions, META);
  const { updateDocumentSettings } = await import("@/server/services/documents");
  await updateDocumentSettings(
    owner.id,
    document.id,
    { signingMode: options.signingMode ?? "parallel", allowDrafts: options.allowDrafts ?? true },
    META,
  );
  const { links } = await sendDocument(owner.id, document.id, { mode: "links" }, META);
  return {
    ownerId: owner.id,
    documentId: document.id,
    parties,
    fields,
    links: Object.fromEntries(links.map((l) => [l.role, tokenFrom(l.url)])),
  };
}

export async function contextFor(token: string) {
  const request = signerRequest();
  return { request, context: await resolveToken(token, request) };
}
