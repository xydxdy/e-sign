import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, ilike, inArray, isNull, ne, sql } from "drizzle-orm";
import { EncryptedPDFError, PDFDocument } from "pdf-lib";
import { z } from "zod";
import { getDb, type DbOrTx } from "@/db";
import {
  auditEvents,
  documentFields,
  documentParties,
  documents,
  documentVersions,
  emailDeliveries,
  files,
  jobs,
  signingInvitations,
  type Document,
  type DocumentStatus,
  type PageInfo,
} from "@/db/schema";
import { partyColor, fieldInputSchema, type FieldInput } from "@/lib/fields";
import { sha256Hex } from "../crypto";
import { badRequest, conflict, notFound, AppError } from "../errors";
import { readPages } from "../pdf/render";
import { getStorage } from "../storage";
import { recordAudit, type RequestMeta } from "./audit";

export const MAX_DIRECT_UPLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_PDF_BYTES = 50 * 1024 * 1024;
const MAX_PAGES = 500;

export interface PdfInspection {
  sha256: string;
  pageCount: number;
  pages: PageInfo[];
}

export async function inspectPdf(bytes: Uint8Array): Promise<PdfInspection> {
  if (bytes.length === 0) throw badRequest("The file is empty");
  if (bytes.length > MAX_PDF_BYTES) {
    throw new AppError(413, "file_too_large", "PDFs can be at most 50 MB");
  }
  const header = Buffer.from(bytes.subarray(0, 1024)).toString("latin1");
  if (!header.includes("%PDF-")) throw badRequest("That file is not a PDF");
  let pages: PageInfo[];
  try {
    // A damaged file can load "successfully" and only fail once its page tree is read.
    pages = readPages(await PDFDocument.load(bytes, { updateMetadata: false }));
  } catch (error) {
    if (error instanceof EncryptedPDFError) {
      throw badRequest("Password-protected PDFs can't be signed. Remove the password and retry.");
    }
    throw badRequest("That PDF could not be read. It may be damaged.");
  }
  if (pages.length === 0) throw badRequest("That PDF has no pages");
  if (pages.length > MAX_PAGES) throw badRequest(`PDFs can have at most ${MAX_PAGES} pages`);
  return { sha256: sha256Hex(bytes), pageCount: pages.length, pages };
}

export function assertOwnedRow<T extends { ownerId: string; deletedAt: Date | null }>(
  row: T | undefined,
  userId: string,
): T {
  // Same response for "missing" and "someone else's", so IDs can't be probed.
  if (!row || row.ownerId !== userId || row.deletedAt) throw notFound("Document not found");
  return row;
}

export async function getOwnedDocument(
  db: DbOrTx,
  userId: string,
  documentId: string,
  options: { lock?: boolean } = {},
): Promise<Document> {
  if (!z.string().uuid().safeParse(documentId).success) throw notFound("Document not found");
  const query = db.select().from(documents).where(eq(documents.id, documentId));
  // NO KEY UPDATE: serializes writers, without blocking FK checks from audit inserts.
  const [row] = options.lock ? await query.for("no key update") : await query;
  return assertOwnedRow(row, userId);
}

export function assertEditable(doc: Document): void {
  if (doc.status !== "draft") {
    throw conflict(
      "document_locked",
      "This document has been sent, so it can't be edited. Duplicate it to make changes.",
    );
  }
}

export async function createDocument(input: {
  ownerId: string;
  title: string;
  fileName: string;
  bytes: Uint8Array;
  isTemplate?: boolean;
  /** Starts the document with one party, so fields can be placed straight away. */
  defaultParty?: boolean;
  /** Set when the file is already in storage, from a direct-to-Blob upload. */
  existingKey?: string;
  meta: RequestMeta;
}): Promise<Document> {
  const inspection = await inspectPdf(input.bytes);
  const id = randomUUID();
  const key = input.existingKey ?? `documents/${id}/original-${inspection.sha256.slice(0, 16)}.pdf`;
  if (!input.existingKey) {
    await getStorage().put(key, input.bytes, "application/pdf");
  }
  return getDb().transaction(async (tx) => {
    const [doc] = await tx
      .insert(documents)
      .values({
        id,
        ownerId: input.ownerId,
        title: input.title,
        isTemplate: input.isTemplate ?? false,
        originalFileKey: key,
      })
      .returning();
    await tx.insert(documentVersions).values({
      documentId: id,
      version: 1,
      fileKey: key,
      fileName: input.fileName,
      sha256: inspection.sha256,
      sizeBytes: input.bytes.length,
      pageCount: inspection.pageCount,
      pages: inspection.pages,
    });
    const actor = { documentId: id, actorUserId: input.ownerId, meta: input.meta };
    await recordAudit(tx, {
      ...actor,
      eventType: input.isTemplate ? "template_created" : "document_created",
      metadata: { title: input.title },
    });
    await recordAudit(tx, {
      ...actor,
      eventType: "pdf_uploaded",
      metadata: {
        fileName: input.fileName,
        sha256: inspection.sha256,
        pageCount: inspection.pageCount,
      },
    });
    if (input.defaultParty) {
      const [party] = await tx
        .insert(documentParties)
        .values({ documentId: id, role: "Party 1", color: partyColor(0), signingOrder: 1 })
        .returning();
      await recordAudit(tx, {
        ...actor,
        partyId: party.id,
        eventType: "party_added",
        metadata: { role: party.role, name: party.name, email: party.email },
      });
    }
    return doc;
  });
}

const settingsSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    signingMode: z.enum(["parallel", "sequential"]),
    message: z.string().trim().max(2000).nullable(),
    allowDrafts: z.boolean(),
    signerCanDownload: z.boolean(),
  })
  .partial()
  .strict();

export async function updateDocumentSettings(
  userId: string,
  documentId: string,
  rawInput: unknown,
  meta: RequestMeta,
): Promise<Document> {
  const parsed = settingsSchema.safeParse(rawInput);
  if (!parsed.success) throw badRequest("Invalid document settings");
  const input = parsed.data;
  return getDb().transaction(async (tx) => {
    const doc = await getOwnedDocument(tx, userId, documentId, { lock: true });
    const changesWorkflow = Object.keys(input).some((key) => key !== "title");
    if (changesWorkflow) assertEditable(doc);
    if (Object.keys(input).length === 0) return doc;
    const [updated] = await tx
      .update(documents)
      .set(input)
      .where(eq(documents.id, documentId))
      .returning();
    if (input.title && input.title !== doc.title) {
      await recordAudit(tx, {
        documentId,
        actorUserId: userId,
        meta,
        eventType: "document_renamed",
        metadata: { from: doc.title, to: input.title },
      });
    }
    return updated;
  });
}

/**
 * Deletion is soft so the audit trail survives; stored PDFs and signatures are purged
 * unless another document or template still uses the same underlying file.
 */
export async function deleteDocument(
  userId: string,
  documentId: string,
  meta: RequestMeta,
): Promise<void> {
  const keys = await getDb().transaction(async (tx) => {
    const doc = await getOwnedDocument(tx, userId, documentId, { lock: true });
    if (doc.status === "pending" || doc.status === "partially_signed") {
      throw conflict("document_active", "Void this document before deleting it.");
    }
    await tx
      .update(documents)
      .set({ deletedAt: new Date() })
      .where(eq(documents.id, documentId));
    await tx
      .update(signingInvitations)
      .set({ revokedAt: new Date(), tokenEncrypted: null })
      .where(
        and(eq(signingInvitations.documentId, documentId), isNull(signingInvitations.revokedAt)),
      );
    await recordAudit(tx, {
      documentId,
      actorUserId: userId,
      meta,
      eventType: "document_deleted",
    });

    const fileRows = await tx
      .select({ key: files.fileKey })
      .from(files)
      .where(eq(files.documentId, documentId));
    const toPurge = fileRows.map((row) => row.key);
    if (doc.finalizedFileKey) toPurge.push(doc.finalizedFileKey);
    const [shared] = await tx
      .select({ id: documents.id })
      .from(documents)
      .innerJoin(documentVersions, eq(documentVersions.documentId, documents.id))
      .where(
        and(
          eq(documentVersions.fileKey, doc.originalFileKey),
          ne(documents.id, documentId),
          isNull(documents.deletedAt),
        ),
      )
      .limit(1);
    if (!shared) toPurge.push(doc.originalFileKey);
    return toPurge;
  });
  // Committed first: a failed purge leaves an orphaned object, never a broken document.
  await Promise.allSettled(keys.map((key) => getStorage().delete(key)));
}

/** Copies a document's PDF, parties, and fields into a new draft or template. */
export async function duplicateDocument(
  userId: string,
  sourceId: string,
  options: { asTemplate?: boolean; title?: string; meta: RequestMeta },
): Promise<Document> {
  return getDb().transaction(async (tx) => {
    const source = await getOwnedDocument(tx, userId, sourceId);
    const [version] = await tx
      .select()
      .from(documentVersions)
      .where(eq(documentVersions.documentId, sourceId))
      .orderBy(desc(documentVersions.version))
      .limit(1);
    const isTemplate = options.asTemplate ?? source.isTemplate;
    const [copy] = await tx
      .insert(documents)
      .values({
        ownerId: userId,
        title:
          options.title ??
          (source.isTemplate && !isTemplate ? source.title : `${source.title} (copy)`),
        isTemplate,
        sourceTemplateId: source.isTemplate ? source.id : null,
        originalFileKey: source.originalFileKey,
        signingMode: source.signingMode,
        deliveryMode: source.deliveryMode,
        message: source.message,
        allowDrafts: source.allowDrafts,
        signerCanDownload: source.signerCanDownload,
      })
      .returning();
    await tx.insert(documentVersions).values({
      documentId: copy.id,
      version: 1,
      fileKey: version.fileKey,
      fileName: version.fileName,
      sha256: version.sha256,
      sizeBytes: version.sizeBytes,
      pageCount: version.pageCount,
      pages: version.pages,
    });
    const parties = await tx
      .select()
      .from(documentParties)
      .where(eq(documentParties.documentId, sourceId))
      .orderBy(asc(documentParties.signingOrder));
    const partyIds = new Map<string, string>();
    for (const party of parties) {
      const [created] = await tx
        .insert(documentParties)
        .values({
          documentId: copy.id,
          name: party.name,
          email: party.email,
          role: party.role,
          color: party.color,
          signingOrder: party.signingOrder,
          required: party.required,
          verification: party.verification,
        })
        .returning({ id: documentParties.id });
      partyIds.set(party.id, created.id);
    }
    const fields = await tx
      .select()
      .from(documentFields)
      .where(eq(documentFields.documentId, sourceId));
    if (fields.length > 0) {
      await tx.insert(documentFields).values(
        fields.map((field) => ({
          documentId: copy.id,
          partyId: partyIds.get(field.partyId)!,
          pageNumber: field.pageNumber,
          fieldType: field.fieldType,
          label: field.label,
          x: field.x,
          y: field.y,
          width: field.width,
          height: field.height,
          required: field.required,
          sortOrder: field.sortOrder,
          configuration: field.configuration,
        })),
      );
    }
    await recordAudit(tx, {
      documentId: copy.id,
      actorUserId: userId,
      meta: options.meta,
      eventType: "document_duplicated",
      metadata: { sourceDocumentId: sourceId },
    });
    return copy;
  });
}

const partySchema = z.object({
  role: z.string().trim().min(1, "Role is required").max(100),
  name: z.string().trim().max(200).default(""),
  email: z
    .union([z.literal(""), z.string().trim().toLowerCase().email("Enter a valid email address")])
    .nullable()
    .default(null)
    .transform((value) => value || null),
  required: z.boolean().default(true),
  verification: z.enum(["none", "email_otp"]).default("none"),
});

function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Invalid input";
}

export async function addParty(
  userId: string,
  documentId: string,
  raw: unknown,
  meta: RequestMeta,
) {
  const parsed = partySchema.safeParse(raw);
  if (!parsed.success) throw badRequest(firstIssue(parsed.error));
  return getDb().transaction(async (tx) => {
    const doc = await getOwnedDocument(tx, userId, documentId, { lock: true });
    assertEditable(doc);
    const [{ count, maxOrder }] = await tx
      .select({
        count: sql<number>`count(*)::int`,
        maxOrder: sql<number>`coalesce(max(${documentParties.signingOrder}), 0)::int`,
      })
      .from(documentParties)
      .where(eq(documentParties.documentId, documentId));
    if (count >= 50) throw badRequest("A document can have at most 50 parties");
    const [party] = await tx
      .insert(documentParties)
      .values({
        ...parsed.data,
        documentId,
        color: partyColor(count),
        signingOrder: maxOrder + 1,
      })
      .returning();
    await recordAudit(tx, {
      documentId,
      partyId: party.id,
      actorUserId: userId,
      meta,
      eventType: "party_added",
      metadata: { role: party.role, name: party.name, email: party.email },
    });
    return party;
  });
}

async function getOwnedParty(db: DbOrTx, documentId: string, partyId: string) {
  if (!z.string().uuid().safeParse(partyId).success) throw notFound("Party not found");
  const [party] = await db
    .select()
    .from(documentParties)
    .where(and(eq(documentParties.id, partyId), eq(documentParties.documentId, documentId)));
  if (!party) throw notFound("Party not found");
  return party;
}

export async function updateParty(
  userId: string,
  documentId: string,
  partyId: string,
  raw: unknown,
  meta: RequestMeta,
) {
  const parsed = partySchema.partial().safeParse(raw);
  if (!parsed.success) throw badRequest(firstIssue(parsed.error));
  // A .partial() with defaults would otherwise overwrite fields the caller left out.
  const provided = Object.fromEntries(
    Object.entries(parsed.data).filter(([key]) => key in (raw as object)),
  );
  return getDb().transaction(async (tx) => {
    const doc = await getOwnedDocument(tx, userId, documentId, { lock: true });
    const party = await getOwnedParty(tx, documentId, partyId);
    if (doc.status !== "draft") {
      // After sending, only contact details of a party yet to act can be corrected.
      const contactOnly = Object.keys(provided).every((key) => key === "name" || key === "email");
      const active = doc.status === "pending" || doc.status === "partially_signed";
      if (!contactOnly || !active || party.status === "signed" || party.status === "declined") {
        throw conflict("document_locked", "This party can no longer be changed.");
      }
    }
    if (Object.keys(provided).length === 0) return party;
    const [updated] = await tx
      .update(documentParties)
      .set(provided)
      .where(eq(documentParties.id, partyId))
      .returning();
    if (doc.status === "draft" && "email" in provided && provided.email !== party.email) {
      // A link kept from before an edit must not stay with the previous recipient.
      await tx
        .update(signingInvitations)
        .set({ revokedAt: new Date(), tokenEncrypted: null })
        .where(and(eq(signingInvitations.partyId, partyId), isNull(signingInvitations.revokedAt)));
    }
    await recordAudit(tx, {
      documentId,
      partyId,
      actorUserId: userId,
      meta,
      eventType: "party_updated",
      metadata: provided,
    });
    return updated;
  });
}

export async function removeParty(
  userId: string,
  documentId: string,
  partyId: string,
  meta: RequestMeta,
) {
  await getDb().transaction(async (tx) => {
    const doc = await getOwnedDocument(tx, userId, documentId, { lock: true });
    assertEditable(doc);
    const party = await getOwnedParty(tx, documentId, partyId);
    await tx.delete(documentParties).where(eq(documentParties.id, partyId));
    await recordAudit(tx, {
      documentId,
      partyId,
      actorUserId: userId,
      meta,
      eventType: "party_removed",
      metadata: { role: party.role, name: party.name },
    });
  });
}

export async function reorderParties(
  userId: string,
  documentId: string,
  rawOrder: unknown,
) {
  const parsed = z.array(z.string().uuid()).min(1).safeParse(rawOrder);
  if (!parsed.success) throw badRequest("Invalid party order");
  await getDb().transaction(async (tx) => {
    const doc = await getOwnedDocument(tx, userId, documentId, { lock: true });
    assertEditable(doc);
    const parties = await tx
      .select({ id: documentParties.id })
      .from(documentParties)
      .where(eq(documentParties.documentId, documentId));
    const known = new Set(parties.map((party) => party.id));
    if (known.size !== parsed.data.length || parsed.data.some((id) => !known.has(id))) {
      throw badRequest("The order must list every party exactly once");
    }
    for (const [index, id] of parsed.data.entries()) {
      await tx
        .update(documentParties)
        .set({ signingOrder: index + 1 })
        .where(eq(documentParties.id, id));
    }
  });
}

/** Replaces all fields of a draft. Drafts have no values yet, so nothing is lost. */
export async function saveFields(
  userId: string,
  documentId: string,
  rawFields: unknown,
  meta: RequestMeta,
) {
  const parsed = z.array(fieldInputSchema).max(2000).safeParse(rawFields);
  if (!parsed.success) throw badRequest(firstIssue(parsed.error));
  const fields: FieldInput[] = parsed.data;
  return getDb().transaction(async (tx) => {
    const doc = await getOwnedDocument(tx, userId, documentId, { lock: true });
    assertEditable(doc);
    const [version] = await tx
      .select({ pageCount: documentVersions.pageCount })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, documentId))
      .orderBy(desc(documentVersions.version))
      .limit(1);
    const parties = await tx
      .select({ id: documentParties.id })
      .from(documentParties)
      .where(eq(documentParties.documentId, documentId));
    const partyIds = new Set(parties.map((party) => party.id));
    for (const field of fields) {
      if (!partyIds.has(field.partyId)) {
        throw badRequest("A field is assigned to a party that isn't on this document");
      }
      if (field.pageNumber > version.pageCount) {
        throw badRequest(`A field is placed on page ${field.pageNumber}, which doesn't exist`);
      }
    }
    await tx.delete(documentFields).where(eq(documentFields.documentId, documentId));
    const inserted = fields.length
      ? await tx
          .insert(documentFields)
          .values(fields.map((field, index) => ({ ...field, documentId, sortOrder: index })))
          .returning()
      : [];
    await recordAudit(tx, {
      documentId,
      actorUserId: userId,
      meta,
      eventType: "fields_saved",
      metadata: { count: inserted.length },
    });
    return inserted;
  });
}

export async function latestVersion(db: DbOrTx, documentId: string) {
  const [version] = await db
    .select()
    .from(documentVersions)
    .where(eq(documentVersions.documentId, documentId))
    .orderBy(desc(documentVersions.version))
    .limit(1);
  return version;
}

export interface DocumentListItem {
  document: Document;
  parties: { id: string; name: string; role: string; color: string; status: string; email: string | null }[];
}

export async function listDocuments(
  userId: string,
  options: { templates?: boolean; status?: DocumentStatus; query?: string; limit?: number } = {},
): Promise<DocumentListItem[]> {
  const db = getDb();
  const conditions = [
    eq(documents.ownerId, userId),
    eq(documents.isTemplate, options.templates ?? false),
    isNull(documents.deletedAt),
  ];
  if (options.status) conditions.push(eq(documents.status, options.status));
  if (options.query) {
    const pattern = `%${options.query.replace(/[\\%_]/g, "\\$&")}%`;
    conditions.push(ilike(documents.title, pattern));
  }
  const rows = await db
    .select()
    .from(documents)
    .where(and(...conditions))
    .orderBy(desc(documents.createdAt))
    .limit(options.limit ?? 200);
  if (rows.length === 0) return [];
  const parties = await db
    .select({
      id: documentParties.id,
      documentId: documentParties.documentId,
      name: documentParties.name,
      role: documentParties.role,
      color: documentParties.color,
      status: documentParties.status,
      email: documentParties.email,
    })
    .from(documentParties)
    .where(
      inArray(
        documentParties.documentId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(asc(documentParties.signingOrder));
  return rows.map((document) => ({
    document,
    parties: parties.filter((party) => party.documentId === document.id),
  }));
}

export async function documentStatusCounts(userId: string) {
  const rows = await getDb()
    .select({ status: documents.status, count: sql<number>`count(*)::int` })
    .from(documents)
    .where(
      and(eq(documents.ownerId, userId), eq(documents.isTemplate, false), isNull(documents.deletedAt)),
    )
    .groupBy(documents.status);
  return Object.fromEntries(rows.map((row) => [row.status, row.count])) as Partial<
    Record<DocumentStatus, number>
  >;
}

export async function getDocumentDetail(userId: string, documentId: string) {
  const db = getDb();
  const document = await getOwnedDocument(db, userId, documentId);
  const [version, parties, fields, events, deliveries, fileRows, jobRows, invitations] =
    await Promise.all([
      latestVersion(db, documentId),
      db
        .select()
        .from(documentParties)
        .where(eq(documentParties.documentId, documentId))
        .orderBy(asc(documentParties.signingOrder)),
      db
        .select()
        .from(documentFields)
        .where(eq(documentFields.documentId, documentId))
        .orderBy(asc(documentFields.sortOrder)),
      db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.documentId, documentId))
        .orderBy(asc(auditEvents.sequence)),
      db
        .select()
        .from(emailDeliveries)
        .where(eq(emailDeliveries.documentId, documentId))
        .orderBy(desc(emailDeliveries.createdAt)),
      db.select().from(files).where(eq(files.documentId, documentId)),
      db.select().from(jobs).where(eq(jobs.documentId, documentId)),
      db
        .select({
          id: signingInvitations.id,
          partyId: signingInvitations.partyId,
          expiresAt: signingInvitations.expiresAt,
          revokedAt: signingInvitations.revokedAt,
          firstOpenedAt: signingInvitations.firstOpenedAt,
          // Whether it can be copied again. The encrypted token itself stays on the server.
          copyable: sql<boolean>`${signingInvitations.tokenEncrypted} is not null`,
          createdAt: signingInvitations.createdAt,
        })
        .from(signingInvitations)
        .where(eq(signingInvitations.documentId, documentId))
        .orderBy(desc(signingInvitations.createdAt)),
    ]);
  return {
    document,
    version,
    parties,
    fields,
    events,
    deliveries,
    files: fileRows,
    finalizationJob: jobRows.find((job) => job.type === "finalize") ?? null,
    invitations,
  };
}
