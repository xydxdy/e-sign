import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Tx } from "@/db";
import {
  documentFields,
  documentParties,
  documents,
  emailDeliveries,
  signingInvitations,
  type Document,
  type Party,
} from "@/db/schema";
import { decryptToken, encryptToken, generateToken, hashToken } from "../crypto";
import { appUrl } from "../email";
import { badRequest, conflict, notFound } from "../errors";
import { enforceRateLimit } from "../rate-limit";
import { recordAudit, NO_META, type RequestMeta } from "./audit";
import { getOwnedDocument } from "./documents";

export function signingUrl(token: string): string {
  return `${appUrl()}/sign/${token}`;
}

/** Revokes any live link for the party and creates a new one. Returns the raw token. */
export async function mintInvitation(
  tx: Tx,
  input: {
    documentId: string;
    partyId: string;
    expiresAt: Date;
    delivery: "email" | "manual";
    actorUserId?: string | null;
    meta?: RequestMeta;
  },
): Promise<string> {
  await tx
    .update(signingInvitations)
    .set({ revokedAt: new Date(), tokenEncrypted: null })
    .where(
      and(eq(signingInvitations.partyId, input.partyId), isNull(signingInvitations.revokedAt)),
    );
  const token = generateToken();
  await tx.insert(signingInvitations).values({
    documentId: input.documentId,
    partyId: input.partyId,
    tokenHash: hashToken(token),
    tokenEncrypted: encryptToken(token),
    expiresAt: input.expiresAt,
  });
  await recordAudit(tx, {
    documentId: input.documentId,
    partyId: input.partyId,
    actorUserId: input.actorUserId,
    meta: input.meta ?? NO_META,
    eventType: "invitation_generated",
    metadata: { delivery: input.delivery, expiresAt: input.expiresAt.toISOString() },
  });
  return token;
}

/**
 * Returns the party's live link if it can be read back, extending it to `expiresAt`;
 * otherwise mints a new one. Used so that links survive a document being edited.
 */
export async function reuseOrMintInvitation(
  tx: Tx,
  input: Parameters<typeof mintInvitation>[1],
): Promise<{ token: string; reusedFrom: Date | null }> {
  const [live] = await tx
    .select({
      id: signingInvitations.id,
      tokenEncrypted: signingInvitations.tokenEncrypted,
      createdAt: signingInvitations.createdAt,
    })
    .from(signingInvitations)
    .where(
      and(eq(signingInvitations.partyId, input.partyId), isNull(signingInvitations.revokedAt)),
    );
  const token = live?.tokenEncrypted ? decryptToken(live.tokenEncrypted) : null;
  if (live && token) {
    await tx
      .update(signingInvitations)
      .set({ expiresAt: input.expiresAt })
      .where(eq(signingInvitations.id, live.id));
    return { token, reusedFrom: live.createdAt };
  }
  return { token: await mintInvitation(tx, input), reusedFrom: null };
}

export async function enqueueEmail(
  tx: Tx,
  input: {
    idempotencyKey: string;
    kind: string;
    documentId: string;
    partyId?: string | null;
    toEmail: string;
  },
): Promise<void> {
  await tx
    .insert(emailDeliveries)
    .values({ ...input, partyId: input.partyId ?? null })
    .onConflictDoNothing({ target: emailDeliveries.idempotencyKey });
}

/** Tells one round of sending apart from the next, after a recall for editing. */
export function sendRound(doc: Pick<Document, "sentAt">): number {
  return doc.sentAt?.getTime() ?? 0;
}

/**
 * Parties whose turn it is. In sequential mode a party may act once no *required*
 * party ahead of it is outstanding. Parties sharing an order number act together.
 */
export function eligibleParties(doc: Pick<Document, "signingMode">, parties: Party[]): Party[] {
  const open = parties.filter((p) => p.status !== "signed" && p.status !== "declined");
  if (doc.signingMode === "parallel") return open;
  const blocking = open.filter((p) => p.required).map((p) => p.signingOrder);
  if (blocking.length === 0) return open;
  const turn = Math.min(...blocking);
  return open.filter((p) => p.signingOrder <= turn);
}

export function isPartysTurn(
  doc: Pick<Document, "signingMode">,
  parties: Party[],
  party: Party,
): boolean {
  return eligibleParties(doc, parties).some((p) => p.id === party.id);
}

const sendSchema = z.object({
  mode: z.enum(["email", "links"]).default("email"),
  message: z.string().trim().max(2000).nullish(),
  expiresInDays: z.number().int().min(1).max(365).default(30),
});

export interface SendResult {
  document: Document;
  /** Raw signing links, only for `links` mode. `getInvitationLink` can return them again. */
  links: { partyId: string; role: string; name: string; url: string }[];
}

export async function sendDocument(
  userId: string,
  documentId: string,
  raw: unknown,
  meta: RequestMeta,
): Promise<SendResult> {
  const parsed = sendSchema.safeParse(raw ?? {});
  if (!parsed.success) throw badRequest("Invalid send options");
  const { mode, message, expiresInDays } = parsed.data;

  return getDb().transaction(async (tx) => {
    const doc = await getOwnedDocument(tx, userId, documentId, { lock: true });
    if (doc.isTemplate) throw conflict("is_template", "Create a document from this template first.");
    if (doc.status !== "draft") throw conflict("already_sent", "This document was already sent.");

    const parties = await tx
      .select()
      .from(documentParties)
      .where(eq(documentParties.documentId, documentId))
      .orderBy(asc(documentParties.signingOrder));
    if (parties.length === 0) throw badRequest("Add at least one signing party before sending.");
    const fields = await tx
      .select({ partyId: documentFields.partyId })
      .from(documentFields)
      .where(eq(documentFields.documentId, documentId));
    const withFields = new Set(fields.map((field) => field.partyId));
    for (const party of parties) {
      if (!party.name.trim()) throw badRequest(`Enter a name for ${party.role}.`);
      if (!withFields.has(party.id)) {
        throw badRequest(`${party.role} has no fields. Assign a field or remove this party.`);
      }
      const needsEmail = mode === "email" || party.verification === "email_otp";
      if (needsEmail && !party.email) {
        throw badRequest(`Enter an email address for ${party.role}.`);
      }
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + expiresInDays * 24 * 3600 * 1000);
    const [updated] = await tx
      .update(documents)
      .set({
        status: "pending",
        deliveryMode: mode,
        message: message === undefined ? doc.message : message,
        expiresAt,
        sentAt: now,
      })
      .where(eq(documents.id, documentId))
      .returning();
    await recordAudit(tx, {
      documentId,
      actorUserId: userId,
      meta,
      eventType: "document_sent",
      metadata: {
        mode,
        signingMode: doc.signingMode,
        expiresAt: expiresAt.toISOString(),
        parties: parties.length,
      },
    });

    const eligible = new Set(eligibleParties(doc, parties).map((party) => party.id));
    const links: SendResult["links"] = [];
    for (const party of parties) {
      if (eligible.has(party.id)) {
        await tx
          .update(documentParties)
          .set({ status: "invited" })
          .where(eq(documentParties.id, party.id));
      }
      if (mode === "links") {
        // Every party gets a link now; the server still enforces the sequential turn.
        // A link from before the document was edited keeps working.
        const { token } = await reuseOrMintInvitation(tx, {
          documentId,
          partyId: party.id,
          expiresAt,
          delivery: "manual",
          actorUserId: userId,
          meta,
        });
        links.push({
          partyId: party.id,
          role: party.role,
          name: party.name,
          url: signingUrl(token),
        });
      } else {
        // Links kept from an earlier round must not outlive the new deadline.
        await tx
          .update(signingInvitations)
          .set({ expiresAt })
          .where(
            and(eq(signingInvitations.partyId, party.id), isNull(signingInvitations.revokedAt)),
          );
      }
      if (mode === "email" && eligible.has(party.id)) {
        await enqueueEmail(tx, {
          // Scoped by send time: a document recalled for editing can be sent again.
          idempotencyKey: `invitation:${party.id}:initial:${now.getTime()}`,
          kind: "invitation",
          documentId,
          partyId: party.id,
          toEmail: party.email!,
        });
      }
    }
    return { document: updated, links };
  });
}

/** Called in the signing transaction: opens the next turn after a party completes. */
export async function unlockNextParties(tx: Tx, doc: Document, parties: Party[]): Promise<void> {
  if (doc.signingMode !== "sequential") return;
  for (const party of eligibleParties(doc, parties)) {
    if (party.status !== "waiting") continue;
    await tx
      .update(documentParties)
      .set({ status: "invited" })
      .where(eq(documentParties.id, party.id));
    await recordAudit(tx, {
      documentId: doc.id,
      partyId: party.id,
      eventType: "party_unlocked",
    });
    if (!party.email) continue;
    // In links mode the party already holds their link, so we only say it's their turn.
    await enqueueEmail(tx, {
      idempotencyKey: `${doc.deliveryMode === "email" ? "invitation" : "your_turn"}:${party.id}:unlock:${sendRound(doc)}`,
      kind: doc.deliveryMode === "email" ? "invitation" : "your_turn",
      documentId: doc.id,
      partyId: party.id,
      toEmail: party.email,
    });
  }
}

async function loadManageableParty(tx: Tx, userId: string, documentId: string, partyId: string) {
  const doc = await getOwnedDocument(tx, userId, documentId, { lock: true });
  if (!z.string().uuid().safeParse(partyId).success) throw notFound("Party not found");
  const [party] = await tx
    .select()
    .from(documentParties)
    .where(and(eq(documentParties.id, partyId), eq(documentParties.documentId, documentId)));
  if (!party) throw notFound("Party not found");
  if (doc.status !== "pending" && doc.status !== "partially_signed") {
    throw conflict("document_not_active", "This document is not out for signature.");
  }
  if (party.status === "signed" || party.status === "declined") {
    throw conflict("party_finished", "This party has already finished.");
  }
  return { doc, party };
}

/** Replaces the party's link, invalidating the previous one. Returns the new URL. */
export async function regenerateInvitation(
  userId: string,
  documentId: string,
  partyId: string,
  meta: RequestMeta,
): Promise<{ url: string }> {
  return getDb().transaction(async (tx) => {
    const { doc } = await loadManageableParty(tx, userId, documentId, partyId);
    const token = await mintInvitation(tx, {
      documentId,
      partyId,
      expiresAt: doc.expiresAt!,
      delivery: "manual",
      actorUserId: userId,
      meta,
    });
    return { url: signingUrl(token) };
  });
}

/** Returns the party's live link for its owner to copy, without changing the link. */
export async function getInvitationLink(
  userId: string,
  documentId: string,
  partyId: string,
  meta: RequestMeta,
): Promise<{ url: string }> {
  return getDb().transaction(async (tx) => {
    await loadManageableParty(tx, userId, documentId, partyId);
    const [invitation] = await tx
      .select({
        expiresAt: signingInvitations.expiresAt,
        tokenEncrypted: signingInvitations.tokenEncrypted,
      })
      .from(signingInvitations)
      .where(and(eq(signingInvitations.partyId, partyId), isNull(signingInvitations.revokedAt)));
    if (!invitation || invitation.expiresAt.getTime() <= Date.now()) {
      throw conflict("no_active_link", "This party has no active link.");
    }
    const token = invitation.tokenEncrypted ? decryptToken(invitation.tokenEncrypted) : null;
    if (!token) {
      throw conflict("link_unavailable", "This link can't be copied. Create a new link instead.");
    }
    await recordAudit(tx, {
      documentId,
      partyId,
      actorUserId: userId,
      meta,
      eventType: "invitation_link_copied",
    });
    return { url: signingUrl(token) };
  });
}

export async function revokeInvitation(
  userId: string,
  documentId: string,
  partyId: string,
  meta: RequestMeta,
): Promise<void> {
  await getDb().transaction(async (tx) => {
    await loadManageableParty(tx, userId, documentId, partyId);
    const revoked = await tx
      .update(signingInvitations)
      .set({ revokedAt: new Date(), tokenEncrypted: null })
      .where(and(eq(signingInvitations.partyId, partyId), isNull(signingInvitations.revokedAt)))
      .returning({ id: signingInvitations.id });
    if (revoked.length === 0) throw conflict("no_active_link", "This party has no active link.");
    await recordAudit(tx, {
      documentId,
      partyId,
      actorUserId: userId,
      meta,
      eventType: "invitation_revoked",
    });
  });
}

/**
 * Queues a fresh invitation. The worker mints a new link for it, so the earlier link
 * stops working: resending is also how an owner replaces a link that was forwarded.
 */
export async function resendInvitation(
  userId: string,
  documentId: string,
  partyId: string,
): Promise<void> {
  await enforceRateLimit(`resend:${partyId}`, 3, 300);
  await getDb().transaction(async (tx) => {
    const { doc, party } = await loadManageableParty(tx, userId, documentId, partyId);
    if (!party.email) throw badRequest("Add an email address for this party first.");
    const allParties = await tx
      .select()
      .from(documentParties)
      .where(eq(documentParties.documentId, documentId));
    if (!isPartysTurn(doc, allParties, party)) {
      throw conflict("not_their_turn", "This party's turn hasn't started yet.");
    }
    await enqueueEmail(tx, {
      idempotencyKey: `invitation:${partyId}:resend:${Date.now()}`,
      kind: "invitation_resend",
      documentId,
      partyId,
      toEmail: party.email,
    });
  });
}
