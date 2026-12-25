import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import {
  documentParties,
  documents,
  emailDeliveries,
  fieldValues,
  files,
  jobs,
  signatureRecords,
  signingInvitations,
  signingSessions,
  verificationCodes,
} from "@/db/schema";
import { conflict } from "../errors";
import { getStorage } from "../storage";
import { recordAudit, type RequestMeta } from "./audit";
import { getOwnedDocument } from "./documents";
import { enqueueEmail } from "./invitations";

export async function voidDocument(
  userId: string,
  documentId: string,
  reason: string | undefined,
  meta: RequestMeta,
): Promise<void> {
  await getDb().transaction(async (tx) => {
    const doc = await getOwnedDocument(tx, userId, documentId, { lock: true });
    if (doc.status !== "pending" && doc.status !== "partially_signed") {
      throw conflict("document_not_active", "Only a document out for signature can be voided.");
    }
    const now = new Date();
    await tx
      .update(documents)
      .set({ status: "voided", voidedAt: now })
      .where(eq(documents.id, documentId));
    await tx
      .update(signingInvitations)
      .set({ revokedAt: now, tokenEncrypted: null })
      .where(
        and(eq(signingInvitations.documentId, documentId), isNull(signingInvitations.revokedAt)),
      );
    await recordAudit(tx, {
      documentId,
      actorUserId: userId,
      meta,
      eventType: "document_voided",
      metadata: { reason: reason ?? null },
    });
    const parties = await tx
      .select()
      .from(documentParties)
      .where(
        and(
          eq(documentParties.documentId, documentId),
          inArray(documentParties.status, ["invited", "opened", "signed"]),
        ),
      );
    for (const party of parties) {
      if (!party.email) continue;
      await enqueueEmail(tx, {
        idempotencyKey: `document_voided:${party.id}`,
        kind: "document_voided",
        documentId,
        partyId: party.id,
        toEmail: party.email,
      });
    }
  });
}

/**
 * Takes a document that is out for signature back to draft so its owner can edit it.
 * Anything signers entered, including completed signatures, is discarded: they signed
 * a version that is about to change. Signing links are kept: while the document is a
 * draft they say it is being updated, and they work again once it is sent.
 */
export async function recallDocument(
  userId: string,
  documentId: string,
  meta: RequestMeta,
): Promise<void> {
  const keys = await getDb().transaction(async (tx) => {
    const doc = await getOwnedDocument(tx, userId, documentId, { lock: true });
    if (doc.status !== "pending" && doc.status !== "partially_signed") {
      throw conflict("document_not_active", "Only a document out for signature can be edited.");
    }
    const [job] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.documentId, documentId), eq(jobs.type, "finalize")));
    if (job) {
      throw conflict("document_finalizing", "Everyone has signed, so this document can't be edited.");
    }
    const parties = await tx
      .select({ id: documentParties.id, status: documentParties.status })
      .from(documentParties)
      .where(eq(documentParties.documentId, documentId));
    const partyIds = parties.map((party) => party.id);

    // Opens are tracked again for the next round.
    await tx
      .update(signingInvitations)
      .set({ firstOpenedAt: null })
      .where(
        and(eq(signingInvitations.documentId, documentId), isNull(signingInvitations.revokedAt)),
      );
    // Unsent mail from this round would otherwise go out once the document is active again.
    await tx
      .update(emailDeliveries)
      .set({ status: "skipped", lockedUntil: null })
      .where(
        and(eq(emailDeliveries.documentId, documentId), eq(emailDeliveries.status, "pending")),
      );
    const fileRows = await tx
      .delete(files)
      .where(eq(files.documentId, documentId))
      .returning({ key: files.fileKey });
    await tx.delete(signatureRecords).where(eq(signatureRecords.documentId, documentId));
    if (partyIds.length > 0) {
      await tx.delete(fieldValues).where(inArray(fieldValues.partyId, partyIds));
      await tx.delete(signingSessions).where(inArray(signingSessions.partyId, partyIds));
      await tx.delete(verificationCodes).where(inArray(verificationCodes.partyId, partyIds));
      await tx
        .update(documentParties)
        .set({
          status: "waiting",
          verifiedAt: null,
          consentAt: null,
          consentText: null,
          signedAt: null,
          declinedAt: null,
          declineReason: null,
        })
        .where(inArray(documentParties.id, partyIds));
    }
    await tx
      .update(documents)
      .set({ status: "draft", sentAt: null, expiresAt: null })
      .where(eq(documents.id, documentId));
    await recordAudit(tx, {
      documentId,
      actorUserId: userId,
      meta,
      eventType: "document_recalled",
      metadata: {
        fromStatus: doc.status,
        discardedSignatures: parties.filter((party) => party.status === "signed").length,
      },
    });
    return fileRows.map((row) => row.key);
  });
  // Committed first: a failed purge leaves an orphaned object, never a broken document.
  await Promise.allSettled(keys.map((key) => getStorage().delete(key)));
}
