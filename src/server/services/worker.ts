import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  documentParties,
  documents,
  emailDeliveries,
  jobs,
  users,
} from "@/db/schema";
import { appUrl, getEmailDriver, renderEmail } from "../email";
import { pruneRateLimits } from "../rate-limit";
import { recordAudit } from "./audit";
import { finalizeDocument } from "./finalize";
import { mintInvitation, reuseOrMintInvitation, signingUrl } from "./invitations";
import { expireIfDue } from "./signing";

const MAX_JOB_ATTEMPTS = 5;
const MAX_EMAIL_ATTEMPTS = 6;
const backoffMs = (attempt: number) => Math.min(30_000 * 2 ** (attempt - 1), 3600_000);

/**
 * Claims work with FOR UPDATE SKIP LOCKED plus a lease, so concurrent workers never take
 * the same row and work from a crashed worker is picked up once its lease lapses.
 */
async function claimJobs(limit: number) {
  const db = getDb();
  const now = new Date();
  const claimable = db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      or(
        and(eq(jobs.status, "pending"), lte(jobs.availableAt, now)),
        and(eq(jobs.status, "running"), lt(jobs.lockedUntil, now)),
      ),
    )
    .orderBy(asc(jobs.availableAt))
    .limit(limit)
    .for("update", { skipLocked: true });
  return db
    .update(jobs)
    .set({
      status: "running",
      attempts: sql`${jobs.attempts} + 1`,
      lockedUntil: new Date(now.getTime() + 5 * 60_000),
    })
    .where(inArray(jobs.id, claimable))
    .returning();
}

export async function processJobs(limit = 3): Promise<number> {
  const db = getDb();
  const claimed = await claimJobs(limit);
  for (const job of claimed) {
    try {
      if (job.type === "finalize") await finalizeDocument(job.documentId);
      await db
        .update(jobs)
        .set({ status: "done", completedAt: new Date(), lockedUntil: null, lastError: null })
        .where(eq(jobs.id, job.id));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Job ${job.id} failed (attempt ${job.attempts}):`, error);
      const gaveUp = job.attempts >= MAX_JOB_ATTEMPTS;
      await db
        .update(jobs)
        .set({
          status: gaveUp ? "failed" : "pending",
          availableAt: new Date(Date.now() + backoffMs(job.attempts)),
          lockedUntil: null,
          lastError: message.slice(0, 1000),
        })
        .where(eq(jobs.id, job.id));
      if (gaveUp) {
        await recordAudit(db, {
          documentId: job.documentId,
          eventType: "finalization_failed",
          metadata: { attempts: job.attempts },
        });
      }
    }
  }
  return claimed.length;
}

/** Lets the owner retry a finalization that used up its automatic attempts. */
export async function retryFinalization(documentId: string): Promise<void> {
  await getDb()
    .update(jobs)
    .set({ status: "pending", attempts: 0, availableAt: new Date() })
    .where(and(eq(jobs.documentId, documentId), eq(jobs.status, "failed")));
}

type Delivery = typeof emailDeliveries.$inferSelect;

/** Builds the message at send time. Returns null if it no longer applies. */
async function composeDelivery(delivery: Delivery) {
  const db = getDb();
  const [row] = await db
    .select({ document: documents, sender: users })
    .from(documents)
    .innerJoin(users, eq(users.id, documents.ownerId))
    .where(eq(documents.id, delivery.documentId));
  if (!row || row.document.deletedAt) return null;
  const { document, sender } = row;
  const [party] = delivery.partyId
    ? await db.select().from(documentParties).where(eq(documentParties.id, delivery.partyId))
    : [undefined];
  const active = document.status === "pending" || document.status === "partially_signed";
  const dashboardUrl = `${appUrl()}/documents/${document.id}`;
  const expiry = document.expiresAt
    ? `This link expires on ${document.expiresAt.toISOString().slice(0, 10)} (UTC).`
    : undefined;

  switch (delivery.kind) {
    case "invitation":
    case "invitation_resend": {
      if (!party || !active || party.status === "signed" || party.status === "declined") return null;
      // The token is minted here, right before sending, so no raw token is ever at rest.
      // A first invitation reuses a link the party already holds, e.g. from before the
      // document was edited; a resend always replaces it.
      const input = {
        documentId: document.id,
        partyId: party.id,
        expiresAt: document.expiresAt!,
        delivery: "email" as const,
      };
      const { token, reusedFrom } = await db.transaction((tx) =>
        delivery.kind === "invitation_resend"
          ? mintInvitation(tx, input).then((t) => ({ token: t, reusedFrom: null }))
          : reuseOrMintInvitation(tx, input),
      );
      // A link older than this round of sending dates from before the document was edited.
      const updated = Boolean(reusedFrom && document.sentAt && reusedFrom < document.sentAt);
      return {
        subject: updated
          ? `${sender.name} updated "${document.title}"`
          : `${sender.name} invited you to sign "${document.title}"`,
        ...renderEmail({
          heading: updated ? `"${document.title}" was updated` : `Please sign "${document.title}"`,
          paragraphs: [
            `Hi ${party.name},`,
            updated
              ? `${sender.name} made changes to this document. Please review it and sign as ${party.role}. Your link is the same as before.`
              : `${sender.name} has asked you to sign this document as ${party.role}.`,
            ...(document.message ? [`Message from ${sender.name}: ${document.message}`] : []),
          ],
          action: { label: "Review and sign", url: signingUrl(token) },
          footnote: `${expiry ?? ""} This link is personal to you; please don't forward it.`.trim(),
        }),
        auditEvent: "invitation_sent" as const,
      };
    }
    case "your_turn":
      if (!party || !active || party.status === "signed" || party.status === "declined") return null;
      return {
        subject: `It's your turn to sign "${document.title}"`,
        ...renderEmail({
          heading: "It's your turn to sign",
          paragraphs: [
            `Hi ${party.name},`,
            `Earlier parties have finished "${document.title}". Open the signing link ${sender.name} shared with you to sign as ${party.role}.`,
          ],
        }),
      };
    case "party_completed":
      if (!party) return null;
      return {
        subject: `${party.name} signed "${document.title}"`,
        ...renderEmail({
          heading: `${party.name} has signed`,
          paragraphs: [`${party.name} (${party.role}) completed their part of "${document.title}".`],
          action: { label: "View document", url: dashboardUrl },
        }),
      };
    case "party_declined":
      if (!party) return null;
      return {
        subject: `${party.name} declined to sign "${document.title}"`,
        ...renderEmail({
          heading: `${party.name} declined to sign`,
          paragraphs: [
            `${party.name} (${party.role}) declined "${document.title}".`,
            ...(party.declineReason ? [`Reason: ${party.declineReason}`] : []),
          ],
          action: { label: "View document", url: dashboardUrl },
        }),
      };
    case "document_completed":
      return {
        subject: `"${document.title}" is complete`,
        ...renderEmail({
          heading: "All parties have signed",
          paragraphs: party
            ? [
                `"${document.title}" is now complete.`,
                document.signerCanDownload
                  ? "You can download the signed copy from your signing link."
                  : `Contact ${sender.name} for a copy of the signed document.`,
              ]
            : [`"${document.title}" is complete and the finalized PDF is ready.`],
          action: party ? undefined : { label: "Download PDF", url: dashboardUrl },
        }),
      };
    case "document_voided":
      if (!party) return null;
      return {
        subject: `"${document.title}" was voided`,
        ...renderEmail({
          heading: "This document was voided",
          paragraphs: [
            `${sender.name} voided "${document.title}". Signing links for it no longer work, and no further action is needed from you.`,
          ],
        }),
      };
    default:
      return null;
  }
}

async function claimEmails(limit: number) {
  const db = getDb();
  const now = new Date();
  const claimable = db
    .select({ id: emailDeliveries.id })
    .from(emailDeliveries)
    .where(
      or(
        and(eq(emailDeliveries.status, "pending"), lte(emailDeliveries.availableAt, now)),
        and(eq(emailDeliveries.status, "sending"), lt(emailDeliveries.lockedUntil, now)),
      ),
    )
    .orderBy(asc(emailDeliveries.availableAt))
    .limit(limit)
    .for("update", { skipLocked: true });
  return db
    .update(emailDeliveries)
    .set({
      status: "sending",
      attempts: sql`${emailDeliveries.attempts} + 1`,
      lockedUntil: new Date(now.getTime() + 2 * 60_000),
    })
    .where(inArray(emailDeliveries.id, claimable))
    .returning();
}

export async function processEmails(limit = 25): Promise<number> {
  const db = getDb();
  const claimed = await claimEmails(limit);
  for (const delivery of claimed) {
    try {
      const composed = await composeDelivery(delivery);
      if (!composed) {
        await db
          .update(emailDeliveries)
          .set({ status: "skipped", lockedUntil: null })
          .where(eq(emailDeliveries.id, delivery.id));
        continue;
      }
      // Scoped by attempt: an invitation retry carries a newly minted link, which the
      // provider would otherwise reject as a changed payload under a reused key.
      const { id } = await getEmailDriver().send({
        to: delivery.toEmail,
        subject: composed.subject,
        html: composed.html,
        text: composed.text,
        idempotencyKey: `${delivery.id}:${delivery.attempts}`,
      });
      await db
        .update(emailDeliveries)
        .set({ status: "sent", sentAt: new Date(), providerId: id, lockedUntil: null, lastError: null })
        .where(eq(emailDeliveries.id, delivery.id));
      if ("auditEvent" in composed) {
        await recordAudit(db, {
          documentId: delivery.documentId,
          partyId: delivery.partyId,
          eventType: composed.auditEvent,
          metadata: { deliveryId: delivery.id, to: delivery.toEmail },
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Email ${delivery.id} failed (attempt ${delivery.attempts}):`, message);
      const gaveUp = delivery.attempts >= MAX_EMAIL_ATTEMPTS;
      await db
        .update(emailDeliveries)
        .set({
          status: gaveUp ? "failed" : "pending",
          availableAt: new Date(Date.now() + backoffMs(delivery.attempts)),
          lockedUntil: null,
          lastError: message.slice(0, 1000),
        })
        .where(eq(emailDeliveries.id, delivery.id));
      if (gaveUp && delivery.kind.startsWith("invitation")) {
        await recordAudit(db, {
          documentId: delivery.documentId,
          partyId: delivery.partyId,
          eventType: "invitation_send_failed",
          metadata: { error: message.slice(0, 300) },
        });
      }
    }
  }
  return claimed.length;
}

export async function expireOverdueDocuments(): Promise<number> {
  const db = getDb();
  const overdue = await db
    .select()
    .from(documents)
    .where(
      and(
        inArray(documents.status, ["pending", "partially_signed"]),
        isNotNull(documents.expiresAt),
        lte(documents.expiresAt, new Date()),
        isNull(documents.deletedAt),
      ),
    )
    .limit(200);
  let expired = 0;
  for (const document of overdue) {
    if (await expireIfDue(db, document)) expired += 1;
  }
  return expired;
}

/** Runs one pass of everything pending. Called after requests and by the cron route. */
export async function runWorker(): Promise<{ jobs: number; emails: number; expired: number }> {
  const jobCount = await processJobs();
  // Finalization enqueues emails, so they're drained after it.
  const emails = await processEmails();
  const expired = await expireOverdueDocuments();
  return { jobs: jobCount, emails, expired };
}

export async function runMaintenance() {
  await pruneRateLimits();
  return runWorker();
}
