import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { documentParties, documents, signingInvitations } from "@/db/schema";
import { conflict } from "../errors";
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
