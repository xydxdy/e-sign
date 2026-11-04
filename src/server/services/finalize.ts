import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import {
  auditEvents,
  completionCertificates,
  documentFields,
  documentParties,
  documents,
  fieldValues,
  files,
  signatureRecords,
  users,
} from "@/db/schema";
import { readOnlyValue } from "@/lib/fields";
import { sha256Hex } from "../crypto";
import { appendCertificate } from "../pdf/certificate";
import { stampFields, type RenderField } from "../pdf/render";
import { getStorage, readObject } from "../storage";
import { AUDIT_EVENT_LABELS, recordAudit } from "./audit";
import { latestVersion } from "./documents";
import { enqueueEmail } from "./invitations";
import { assuranceLevel } from "./signing";

/**
 * Builds the one shared final PDF. Safe to re-run after a crash: objects are keyed by
 * content hash, and only the transaction that finds the document unfinished commits it.
 */
export async function finalizeDocument(documentId: string): Promise<"completed" | "skipped"> {
  const db = getDb();
  const [document] = await db.select().from(documents).where(eq(documents.id, documentId));
  if (!document) throw new Error(`Document ${documentId} not found`);
  if (document.status === "completed") return "skipped";
  if (document.status === "voided" || document.status === "declined" || document.deletedAt) {
    return "skipped";
  }

  const [version, parties, fields, values, signatures, owner, fileRows] = await Promise.all([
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
      .orderBy(asc(documentFields.pageNumber), asc(documentFields.sortOrder)),
    db
      .select({ fieldId: fieldValues.fieldId, value: fieldValues.value })
      .from(fieldValues)
      .innerJoin(documentFields, eq(documentFields.id, fieldValues.fieldId))
      .where(and(eq(documentFields.documentId, documentId))),
    db.select().from(signatureRecords).where(eq(signatureRecords.documentId, documentId)),
    db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, document.ownerId))
      .then((rows) => rows[0]),
    db.select().from(files).where(eq(files.documentId, documentId)),
  ]);

  const outstanding = parties.filter((p) => p.required && p.status !== "signed");
  if (outstanding.length > 0) {
    throw new Error(`Cannot finalize: ${outstanding.length} required parties have not signed`);
  }

  const original = await readObject(version.fileKey);
  const originalSha256 = sha256Hex(original);
  if (originalSha256 !== version.sha256) {
    throw new Error("Original PDF does not match its recorded hash; refusing to finalize");
  }

  const partyById = new Map(parties.map((party) => [party.id, party]));
  const valueByField = new Map(values.map((row) => [row.fieldId, row.value]));
  const fileById = new Map(fileRows.map((file) => [file.id, file]));

  // Fields of a party that didn't sign (an optional party) stay blank.
  const renderable: RenderField[] = fields
    .filter((field) => partyById.get(field.partyId)?.status === "signed")
    .map((field) => {
      const party = partyById.get(field.partyId)!;
      return {
        id: field.id,
        pageNumber: field.pageNumber,
        fieldType: field.fieldType,
        x: field.x,
        y: field.y,
        width: field.width,
        height: field.height,
        configuration: field.configuration,
        value: field.configuration.readOnly ? readOnlyValue(field) : valueByField.get(field.id),
        partyName: party.name,
        signedAt: party.signedAt,
      };
    });

  const stamped = await stampFields(original, renderable, async (fileId) => {
    const file = fileById.get(fileId);
    if (!file) throw new Error(`Signature file ${fileId} is missing`);
    return readObject(file.fileKey);
  });
  const signedContentSha256 = sha256Hex(stamped);

  const events = await db
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.documentId, documentId))
    .orderBy(asc(auditEvents.sequence));
  const completedAt = new Date();
  const { bytes, certificatePageCount } = await appendCertificate(stamped, {
    documentId,
    title: document.title,
    version: version.version,
    owner,
    completedAt,
    originalSha256,
    signedContentSha256,
    parties: parties.map((party) => {
      const own = signatures.filter((record) => record.partyId === party.id);
      return {
        name: party.name,
        email: party.email,
        role: party.role,
        status: party.status,
        signedAt: party.signedAt,
        consentAt: party.consentAt,
        assuranceLevel: assuranceLevel(party),
        signatureMethods: [...new Set(own.map((record) => record.method))],
        ipAddress: own[0]?.ipAddress ?? null,
      };
    }),
    events: events
      .filter((event) => event.eventType !== "draft_saved" && event.eventType !== "fields_saved")
      .map((event) => ({
        timestamp: event.timestamp,
        label: AUDIT_EVENT_LABELS[event.eventType] ?? event.eventType,
        actor: event.partyId
          ? (partyById.get(event.partyId)?.role ?? null)
          : event.actorUserId
            ? "Sender"
            : null,
        ipAddress: event.ipAddress,
      })),
  });

  const finalSha256 = sha256Hex(bytes);
  const finalKey = `documents/${documentId}/final-${finalSha256.slice(0, 32)}.pdf`;
  await getStorage().put(finalKey, bytes, "application/pdf");

  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(documents)
      .where(eq(documents.id, documentId))
      .for("no key update");
    // Another worker won the race, or the document changed while this one was rendering.
    const active = locked.status === "pending" || locked.status === "partially_signed";
    if (!active || locked.finalizedFileKey || locked.deletedAt) {
      return "skipped" as const;
    }
    await tx
      .update(documents)
      .set({ status: "completed", finalizedFileKey: finalKey, completedAt })
      .where(and(eq(documents.id, documentId), isNull(documents.finalizedFileKey)));
    await tx.insert(completionCertificates).values({
      documentId,
      originalSha256,
      signedContentSha256,
      finalSha256,
      certificatePageCount,
    });
    await recordAudit(tx, {
      documentId,
      eventType: "document_finalized",
      metadata: { originalSha256, signedContentSha256, finalSha256, certificatePageCount },
    });
    await enqueueEmail(tx, {
      idempotencyKey: `document_completed:owner:${documentId}`,
      kind: "document_completed",
      documentId,
      toEmail: owner.email,
    });
    for (const party of parties) {
      if (!party.email || party.status !== "signed") continue;
      await enqueueEmail(tx, {
        idempotencyKey: `document_completed:${party.id}`,
        kind: "document_completed",
        documentId,
        partyId: party.id,
        toEmail: party.email,
      });
    }
    return "completed" as const;
  });
}
