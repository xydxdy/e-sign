import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";
import { z } from "zod";
import { getDb, type DbOrTx, type Tx } from "@/db";
import {
  documentFields,
  documentParties,
  documents,
  documentVersions,
  fieldValues,
  files,
  jobs,
  signatureRecords,
  signingInvitations,
  signingSessions,
  users,
  verificationCodes,
  type Document,
  type DocumentVersion,
  type Field,
  type Invitation,
  type Party,
} from "@/db/schema";
import {
  coerceFieldValue,
  initialFieldValue,
  readOnlyValue,
  SIGNATURE_METHODS,
  validateFieldValue,
  type AttachmentValue,
  type SignatureMethod,
  type SignatureValue,
} from "@/lib/fields";
import { CONSENT_TEXT } from "@/lib/consent";
import { inkBounds, removeBackground } from "@/lib/signature-background";
import {
  generateOtp,
  generateToken,
  hashOtp,
  hashToken,
  safeEqualHex,
  sha256Hex,
} from "../crypto";
import { appUrl, getEmailDriver, renderEmail } from "../email";
import { AppError, badRequest } from "../errors";
import { consumeRateLimit, enforceRateLimit, isRateLimited } from "../rate-limit";
import { getStorage } from "../storage";
import { recordAudit, type RequestMeta } from "./audit";
import { enqueueEmail, isPartysTurn, sendRound, unlockNextParties } from "./invitations";

export const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 12 * 3600 * 1000;

export type SignerGate =
  | "ready"
  | "otp_required"
  | "waiting_turn"
  | "signed"
  | "party_declined"
  | "doc_finalizing"
  | "doc_completed"
  | "doc_declined"
  | "doc_voided"
  | "doc_expired"
  /** The owner took the document back to edit it. The link works again once it's resent. */
  | "doc_editing";

export interface SignerRequest {
  meta: RequestMeta;
  /** Reads the HttpOnly verification cookie for a party, if the browser sent one. */
  sessionFor?: (partyId: string) => string | undefined;
}

export interface SignerContext {
  invitation: Invitation;
  document: Document;
  party: Party;
  parties: Party[];
  gate: SignerGate;
}

export function otpCookieName(partyId: string): string {
  return `esign_otp_${partyId}`;
}

/**
 * Turns a token into a signer identity. Every signing endpoint goes through this, and
 * none of them accepts a party ID from the client, so the token alone decides who is acting.
 */
export async function resolveToken(token: string, request: SignerRequest): Promise<SignerContext> {
  const ip = request.meta.ipAddress ?? "unknown";
  const db = getDb();
  if (await isRateLimited(`sign-bad:${ip}`, 20, 600)) {
    throw new AppError(429, "rate_limited", "Too many attempts. Please wait and try again.");
  }
  await enforceRateLimit(`sign:${ip}`, 300, 60);

  const invalid = async () => {
    await consumeRateLimit(`sign-bad:${ip}`, 20, 600);
    return new AppError(404, "invalid_link", "This signing link isn't valid.");
  };
  if (typeof token !== "string" || token.length !== 43) throw await invalid();

  const [row] = await db
    .select({ invitation: signingInvitations, document: documents, party: documentParties })
    .from(signingInvitations)
    .innerJoin(documents, eq(documents.id, signingInvitations.documentId))
    .innerJoin(documentParties, eq(documentParties.id, signingInvitations.partyId))
    .where(eq(signingInvitations.tokenHash, hashToken(token)));
  if (!row || row.document.deletedAt) throw await invalid();
  if (row.invitation.revokedAt) {
    throw new AppError(
      410,
      "link_revoked",
      row.document.status === "voided"
        ? "The sender voided this document, so it can no longer be signed."
        : row.document.status === "draft"
          ? "The sender is making changes to this document. You'll get a new link when it's ready."
          : "This signing link is no longer active. A newer link may have been sent to you.",
    );
  }
  if (row.invitation.expiresAt <= new Date()) {
    await expireIfDue(db, row.document);
    throw new AppError(410, "link_expired", "This signing link has expired.");
  }

  const document = (await expireIfDue(db, row.document)) ?? row.document;
  const parties = await db
    .select()
    .from(documentParties)
    .where(eq(documentParties.documentId, document.id))
    .orderBy(asc(documentParties.signingOrder));
  const verified = await isVerified(db, row.party, request);
  const finalizing = await hasFinalizationJob(db, document.id);
  return {
    invitation: row.invitation,
    document,
    party: row.party,
    parties,
    gate: computeGate(document, parties, row.party, verified, finalizing),
  };
}

async function hasFinalizationJob(db: DbOrTx, documentId: string): Promise<boolean> {
  const [job] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.documentId, documentId), eq(jobs.type, "finalize")));
  return Boolean(job);
}

async function isVerified(db: DbOrTx, party: Party, request: SignerRequest): Promise<boolean> {
  if (party.verification === "none") return true;
  const raw = request.sessionFor?.(party.id);
  if (!raw) return false;
  const [session] = await db
    .select({ id: signingSessions.id })
    .from(signingSessions)
    .where(
      and(
        eq(signingSessions.partyId, party.id),
        eq(signingSessions.sessionHash, hashToken(raw)),
        gt(signingSessions.expiresAt, new Date()),
      ),
    );
  return Boolean(session);
}

export function computeGate(
  document: Document,
  parties: Party[],
  party: Party,
  verified: boolean,
  finalizing: boolean,
): SignerGate {
  switch (document.status) {
    case "draft":
      return "doc_editing";
    case "voided":
      return "doc_voided";
    case "expired":
      return "doc_expired";
    case "declined":
      return "doc_declined";
    case "completed":
      return verified ? "doc_completed" : "otp_required";
    default:
      break;
  }
  if (!verified) return "otp_required";
  if (party.status === "signed") return finalizing ? "doc_finalizing" : "signed";
  if (party.status === "declined") return "party_declined";
  if (finalizing) return "doc_finalizing";
  return isPartysTurn(document, parties, party) ? "ready" : "waiting_turn";
}

/** Moves an overdue document to Expired, unless every signature is already in. */
export async function expireIfDue(db: DbOrTx, document: Document): Promise<Document | null> {
  const active = document.status === "pending" || document.status === "partially_signed";
  if (!active || !document.expiresAt || document.expiresAt > new Date()) return null;
  if (await hasFinalizationJob(db, document.id)) return null;
  const [expired] = await db
    .update(documents)
    .set({ status: "expired" })
    .where(and(eq(documents.id, document.id), eq(documents.status, document.status)))
    .returning();
  if (expired) {
    await recordAudit(db, { documentId: document.id, eventType: "document_expired" });
  }
  return expired ?? null;
}

/** Records the first open of a link. Later opens leave the audit trail untouched. */
export async function recordOpen(context: SignerContext, meta: RequestMeta): Promise<void> {
  // Opens are counted once the document is out for signature again.
  if (context.gate === "doc_editing") return;
  const db = getDb();
  const [first] = await db
    .update(signingInvitations)
    .set({ firstOpenedAt: new Date() })
    .where(
      and(
        eq(signingInvitations.id, context.invitation.id),
        isNull(signingInvitations.firstOpenedAt),
      ),
    )
    .returning({ id: signingInvitations.id });
  if (!first) return;
  await db
    .update(documentParties)
    .set({ status: "opened" })
    .where(and(eq(documentParties.id, context.party.id), eq(documentParties.status, "invited")));
  await recordAudit(db, {
    documentId: context.document.id,
    partyId: context.party.id,
    meta,
    eventType: "invitation_opened",
  });
}

export interface SignerField {
  id: string;
  pageNumber: number;
  fieldType: Field["fieldType"];
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  required: boolean;
  configuration: Field["configuration"];
  value: unknown;
}

export interface CompletedField extends Omit<SignerField, "required"> {
  partyRole: string;
  partyName: string;
  partyColor: string;
  signedAt: string | null;
}

export interface SignerView {
  document: {
    id: string;
    title: string;
    status: Document["status"];
    pages: DocumentVersion["pages"];
    allowDrafts: boolean;
    canDownload: boolean;
    message: string | null;
    expiresAt: string | null;
    senderName: string;
  };
  party: { name: string; email: string | null; role: string; color: string };
  otherParties: { role: string; name: string; status: Party["status"]; color: string }[];
  fields: SignerField[];
  completedFields: CompletedField[];
  gate: SignerGate;
  consentText: string;
}

/**
 * The only data a signer's browser receives. Other parties' drafts and unsubmitted
 * values are excluded, and other parties' emails are never included.
 */
export async function buildSignerView(context: SignerContext): Promise<SignerView> {
  const db = getDb();
  const { document, party, parties, gate } = context;
  const [version, owner, fields, values] = await Promise.all([
    currentVersion(db, document.id),
    db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, document.ownerId))
      .then((rows) => rows[0]),
    db
      .select()
      .from(documentFields)
      .where(eq(documentFields.documentId, document.id))
      .orderBy(asc(documentFields.pageNumber), asc(documentFields.sortOrder)),
    db
      .select({
        fieldId: fieldValues.fieldId,
        value: fieldValues.value,
        submittedAt: fieldValues.submittedAt,
      })
      .from(fieldValues)
      .innerJoin(documentFields, eq(documentFields.id, fieldValues.fieldId))
      .where(eq(documentFields.documentId, document.id)),
  ]);
  const byField = new Map(values.map((row) => [row.fieldId, row]));
  const partiesById = new Map(parties.map((p) => [p.id, p]));

  const mine: SignerField[] = [];
  const completed: CompletedField[] = [];
  for (const field of fields) {
    const stored = byField.get(field.id);
    if (field.partyId === party.id) {
      mine.push({
        id: field.id,
        pageNumber: field.pageNumber,
        fieldType: field.fieldType,
        label: field.label,
        x: field.x,
        y: field.y,
        width: field.width,
        height: field.height,
        required: field.required,
        configuration: field.configuration,
        value: stored
          ? stored.value
          : field.configuration.readOnly
            ? readOnlyValue(field)
            : initialFieldValue(field, party),
      });
    } else if (stored?.submittedAt) {
      const owner = partiesById.get(field.partyId)!;
      completed.push({
        id: field.id,
        pageNumber: field.pageNumber,
        fieldType: field.fieldType,
        label: field.label,
        x: field.x,
        y: field.y,
        width: field.width,
        height: field.height,
        configuration: field.configuration,
        value: stored.value,
        partyRole: owner.role,
        partyName: owner.name,
        partyColor: owner.color,
        signedAt: owner.signedAt?.toISOString() ?? null,
      });
    }
  }

  return {
    document: {
      id: document.id,
      title: document.title,
      status: document.status,
      pages: version.pages,
      allowDrafts: document.allowDrafts,
      canDownload: document.signerCanDownload && document.status === "completed",
      message: document.message,
      expiresAt: document.expiresAt?.toISOString() ?? null,
      senderName: owner?.name ?? "",
    },
    party: { name: party.name, email: party.email, role: party.role, color: party.color },
    otherParties: parties
      .filter((p) => p.id !== party.id)
      .map((p) => ({ role: p.role, name: p.name, status: p.status, color: p.color })),
    fields: mine,
    completedFields: completed,
    gate,
    consentText: CONSENT_TEXT,
  };
}

async function currentVersion(db: DbOrTx, documentId: string): Promise<DocumentVersion> {
  const [version] = await db
    .select()
    .from(documentVersions)
    .where(eq(documentVersions.documentId, documentId))
    .orderBy(desc(documentVersions.version))
    .limit(1);
  return version;
}

const GATE_MESSAGES: Record<Exclude<SignerGate, "ready">, { code: string; message: string; status: number }> = {
  otp_required: { status: 403, code: "verification_required", message: "Verify your email to continue." },
  waiting_turn: { status: 409, code: "not_your_turn", message: "It isn't your turn to sign yet." },
  signed: { status: 409, code: "already_signed", message: "You have already signed this document." },
  party_declined: { status: 409, code: "already_declined", message: "You declined to sign this document." },
  doc_finalizing: { status: 409, code: "already_signed", message: "This document has already been signed by everyone." },
  doc_completed: { status: 409, code: "document_completed", message: "This document is complete." },
  doc_declined: { status: 409, code: "document_declined", message: "This document was declined." },
  doc_voided: { status: 409, code: "document_voided", message: "This document was voided by its sender." },
  doc_expired: { status: 409, code: "document_expired", message: "This document has expired." },
  doc_editing: { status: 409, code: "document_editing", message: "The sender is making changes to this document." },
};

function assertReady(gate: SignerGate): void {
  if (gate === "ready") return;
  const { status, code, message } = GATE_MESSAGES[gate];
  throw new AppError(status, code, message);
}

/** Re-reads state under a row lock so that every mutation sees a current, serialized view. */
async function lockForSigning(tx: Tx, context: SignerContext, request: SignerRequest) {
  const [document] = await tx
    .select()
    .from(documents)
    .where(eq(documents.id, context.document.id))
    .for("no key update");
  const parties = await tx
    .select()
    .from(documentParties)
    .where(eq(documentParties.documentId, document.id))
    .orderBy(asc(documentParties.signingOrder));
  const party = parties.find((p) => p.id === context.party.id)!;
  // The link may have been revoked or replaced since it was resolved outside this lock.
  const [invitation] = await tx
    .select({ id: signingInvitations.id })
    .from(signingInvitations)
    .where(
      and(eq(signingInvitations.id, context.invitation.id), isNull(signingInvitations.revokedAt)),
    );
  if (!invitation) {
    throw new AppError(410, "link_revoked", "This signing link is no longer active.");
  }
  const verified = await isVerified(tx, party, request);
  const finalizing = await hasFinalizationJob(tx, document.id);
  assertReady(computeGate(document, parties, party, verified, finalizing));
  return { document, parties, party };
}

const valuesSchema = z.record(z.string().uuid(), z.unknown());

async function loadOwnFields(tx: Tx, documentId: string, partyId: string): Promise<Field[]> {
  return tx
    .select()
    .from(documentFields)
    .where(and(eq(documentFields.documentId, documentId), eq(documentFields.partyId, partyId)));
}

/** Rejects the whole request if it names any field the signer doesn't own. */
async function assertOnlyOwnFields(
  context: SignerContext,
  ownFields: Field[],
  values: Record<string, unknown>,
  request: SignerRequest,
): Promise<void> {
  const own = new Set(ownFields.map((field) => field.id));
  const foreign = Object.keys(values).filter((id) => !own.has(id));
  if (foreign.length === 0) return;
  // Written outside the signing transaction so the record survives its rollback.
  await recordAudit(getDb(), {
    documentId: context.document.id,
    partyId: context.party.id,
    meta: request.meta,
    eventType: "field_access_denied",
    metadata: { fieldIds: foreign.slice(0, 20) },
  });
  throw new AppError(403, "field_forbidden", "You can only fill in fields assigned to you.");
}

/** Signature and attachment values must reference a file this party uploaded. */
async function assertFileReferences(
  tx: Tx,
  context: SignerContext,
  fieldsById: Map<string, Field>,
  values: Record<string, unknown>,
): Promise<Record<string, string>> {
  const errors: Record<string, string> = {};
  const wanted = new Map<string, { fieldId: string; kind: string }>();
  for (const [fieldId, value] of Object.entries(values)) {
    const field = fieldsById.get(fieldId)!;
    if (["signature", "initials", "attachment"].includes(field.fieldType) && value) {
      wanted.set((value as SignatureValue | AttachmentValue).fileId, {
        fieldId,
        kind: field.fieldType,
      });
    }
  }
  if (wanted.size === 0) return errors;
  const rows = await tx
    .select({ id: files.id, kind: files.kind })
    .from(files)
    .where(and(inArray(files.id, [...wanted.keys()]), eq(files.partyId, context.party.id)));
  const found = new Map(rows.map((row) => [row.id, row.kind]));
  for (const [fileId, { fieldId, kind }] of wanted) {
    if (found.get(fileId) !== kind) errors[fieldId] = "That file isn't available for this field.";
  }
  return errors;
}

async function upsertValue(
  tx: Tx,
  input: { fieldId: string; partyId: string; value: unknown; submittedAt: Date | null },
): Promise<void> {
  await tx
    .insert(fieldValues)
    .values(input)
    .onConflictDoUpdate({
      target: fieldValues.fieldId,
      set: { value: sql`excluded.value`, submittedAt: input.submittedAt, updatedAt: new Date() },
    });
}

export async function saveDraft(
  context: SignerContext,
  rawValues: unknown,
  request: SignerRequest,
): Promise<void> {
  const parsed = valuesSchema.safeParse(rawValues);
  if (!parsed.success) throw badRequest("Invalid field values");
  await getDb().transaction(async (tx) => {
    const { document, party } = await lockForSigning(tx, context, request);
    if (!document.allowDrafts) {
      throw new AppError(403, "drafts_disabled", "Saving a draft isn't enabled for this document.");
    }
    const ownFields = await loadOwnFields(tx, document.id, party.id);
    await assertOnlyOwnFields(context, ownFields, parsed.data, request);
    const byId = new Map(ownFields.map((field) => [field.id, field]));
    const cleaned: Record<string, unknown> = {};
    const errors: Record<string, string> = {};
    for (const [fieldId, raw] of Object.entries(parsed.data)) {
      const field = byId.get(fieldId)!;
      if (field.configuration.readOnly) continue;
      const result = coerceFieldValue(field, raw);
      if (result.ok) cleaned[fieldId] = result.value;
      else errors[fieldId] = result.message;
    }
    Object.assign(errors, await assertFileReferences(tx, context, byId, cleaned));
    if (Object.keys(errors).length > 0) {
      throw new AppError(422, "invalid_fields", "Some fields are invalid.", { fieldErrors: errors });
    }
    for (const [fieldId, value] of Object.entries(cleaned)) {
      await upsertValue(tx, { fieldId, partyId: party.id, value, submittedAt: null });
    }
    await recordAudit(tx, {
      documentId: document.id,
      partyId: party.id,
      meta: request.meta,
      eventType: "draft_saved",
      metadata: { fields: Object.keys(cleaned).length },
    });
  });
}

const submitSchema = z.object({
  values: valuesSchema,
  consent: z.literal(true, { error: "You must agree to sign electronically." }),
});

export async function submitSigning(
  context: SignerContext,
  raw: unknown,
  request: SignerRequest,
): Promise<{ documentComplete: boolean }> {
  const parsed = submitSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(422, "consent_required", parsed.error.issues[0]?.message ?? "Invalid submission");
  }
  const posted = parsed.data.values;

  return getDb().transaction(async (tx) => {
    const { document, parties, party } = await lockForSigning(tx, context, request);
    const ownFields = await loadOwnFields(tx, document.id, party.id);
    await assertOnlyOwnFields(context, ownFields, posted, request);

    const drafts = await tx.select().from(fieldValues).where(eq(fieldValues.partyId, party.id));
    const draftByField = new Map(drafts.map((row) => [row.fieldId, row.value]));
    const byId = new Map(ownFields.map((field) => [field.id, field]));

    const errors: Record<string, string> = {};
    const finalValues: Record<string, unknown> = {};
    for (const field of ownFields) {
      if (field.configuration.readOnly) {
        // Never taken from the client: read-only values come from the owner's configuration.
        finalValues[field.id] = readOnlyValue(field);
        continue;
      }
      const raw = field.id in posted ? posted[field.id] : draftByField.get(field.id);
      const result = validateFieldValue(field, raw);
      if (result.ok) finalValues[field.id] = result.value;
      else errors[field.id] = result.message;
    }
    if (Object.keys(errors).length === 0) {
      Object.assign(errors, await assertFileReferences(tx, context, byId, finalValues));
    }
    if (Object.keys(errors).length > 0) {
      throw new AppError(422, "invalid_fields", "Some fields need attention.", {
        fieldErrors: errors,
      });
    }

    const now = new Date();
    const version = await currentVersion(tx, document.id);
    for (const field of ownFields) {
      await upsertValue(tx, {
        fieldId: field.id,
        partyId: party.id,
        value: finalValues[field.id] ?? null,
        submittedAt: now,
      });
      const value = finalValues[field.id];
      if ((field.fieldType === "signature" || field.fieldType === "initials") && value) {
        await tx.insert(signatureRecords).values({
          documentId: document.id,
          partyId: party.id,
          fieldId: field.id,
          method: (value as SignatureValue).method,
          documentVersion: version.version,
          documentSha256: version.sha256,
          assuranceLevel: assuranceLevel(party),
          consentText: CONSENT_TEXT,
          ipAddress: request.meta.ipAddress,
          userAgent: request.meta.userAgent,
          signedAt: now,
        });
      }
    }

    const [signed] = await tx
      .update(documentParties)
      .set({ status: "signed", signedAt: now, consentAt: now, consentText: CONSENT_TEXT })
      .where(eq(documentParties.id, party.id))
      .returning();
    const updatedParties = parties.map((p) => (p.id === party.id ? signed : p));
    const allRequiredDone = updatedParties.every((p) => !p.required || p.status === "signed");

    await tx
      .update(documents)
      .set({ status: "partially_signed" })
      .where(eq(documents.id, document.id));

    const audit = { documentId: document.id, partyId: party.id, meta: request.meta };
    await recordAudit(tx, {
      ...audit,
      eventType: "consent_accepted",
      metadata: { consentText: CONSENT_TEXT },
    });
    await recordAudit(tx, {
      ...audit,
      eventType: "party_completed",
      metadata: {
        documentVersion: version.version,
        documentSha256: version.sha256,
        assuranceLevel: assuranceLevel(party),
      },
    });

    const [owner] = await tx
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, document.ownerId));
    await enqueueEmail(tx, {
      idempotencyKey: `party_completed:${party.id}:${sendRound(document)}`,
      kind: "party_completed",
      documentId: document.id,
      partyId: party.id,
      toEmail: owner.email,
    });

    if (allRequiredDone) {
      await tx
        .insert(jobs)
        .values({ type: "finalize", documentId: document.id })
        .onConflictDoNothing({ target: [jobs.type, jobs.documentId] });
    } else {
      await unlockNextParties(tx, document, updatedParties);
    }
    return { documentComplete: allRequiredDone };
  });
}

export function assuranceLevel(party: Pick<Party, "verification">): string {
  return party.verification === "email_otp"
    ? "L2: invitation link plus email one-time code"
    : "L1: invitation link";
}

const declineSchema = z.object({ reason: z.string().trim().max(1000).optional() });

export async function declineSigning(
  context: SignerContext,
  raw: unknown,
  request: SignerRequest,
): Promise<void> {
  const parsed = declineSchema.safeParse(raw ?? {});
  if (!parsed.success) throw badRequest("Invalid reason");
  await getDb().transaction(async (tx) => {
    const { document, party, parties } = await lockForSigning(tx, context, request);
    const now = new Date();
    const [declined] = await tx
      .update(documentParties)
      .set({
        status: "declined",
        declinedAt: now,
        declineReason: parsed.data.reason || null,
      })
      .where(eq(documentParties.id, party.id))
      .returning();
    await recordAudit(tx, {
      documentId: document.id,
      partyId: party.id,
      meta: request.meta,
      eventType: "party_declined",
      metadata: { reason: parsed.data.reason ?? null },
    });
    const [owner] = await tx
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, document.ownerId));
    await enqueueEmail(tx, {
      idempotencyKey: `party_declined:${party.id}:${sendRound(document)}`,
      kind: "party_declined",
      documentId: document.id,
      partyId: party.id,
      toEmail: owner.email,
    });
    if (party.required) {
      await tx
        .update(documents)
        .set({ status: "declined" })
        .where(eq(documents.id, document.id));
      return;
    }
    const updated = parties.map((p) => (p.id === party.id ? declined : p));
    const allRequiredDone = updated.every((p) => !p.required || p.status === "signed");
    if (allRequiredDone) {
      await tx
        .insert(jobs)
        .values({ type: "finalize", documentId: document.id })
        .onConflictDoNothing({ target: [jobs.type, jobs.documentId] });
    } else {
      await unlockNextParties(tx, document, updated);
    }
  });
}

/** Re-encodes to PNG, which drops metadata and anything hidden in the original file. */
export async function sanitizeSignatureImage(
  bytes: Uint8Array,
  options: { removeBackground?: boolean } = {},
): Promise<Buffer> {
  if (bytes.length === 0) throw badRequest("The signature image is empty");
  if (bytes.length > MAX_SIGNATURE_BYTES) {
    throw new AppError(413, "file_too_large", "Signature images can be at most 2 MB");
  }
  const type = await fileTypeFromBuffer(bytes);
  if (!type || !["image/png", "image/jpeg", "image/webp"].includes(type.mime)) {
    throw badRequest("Use a PNG, JPEG, or WebP image for your signature");
  }
  let image: { data: Buffer; info: { width: number; height: number } };
  try {
    image = await sharp(bytes, { limitInputPixels: 25_000_000 })
      .rotate()
      .resize({ width: 1500, height: 600, fit: "inside", withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw badRequest("That image could not be read");
  }
  const { data, info } = image;
  const raw = { raw: { width: info.width, height: info.height, channels: 4 as const } };
  if (!options.removeBackground) {
    return sharp(data, raw).png({ compressionLevel: 9 }).toBuffer();
  }
  // Photos and scans arrive on paper: keep only the ink, cropped to it.
  removeBackground(data, info.width, info.height);
  const bounds = inkBounds(data, info.width, info.height);
  if (!bounds) throw badRequest("No signature could be found in that image");
  return sharp(data, raw)
    .extract({ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

export async function storeSignature(
  context: SignerContext,
  input: { fieldId: string; method: string; bytes: Uint8Array },
  request: SignerRequest,
): Promise<SignatureValue> {
  if (!SIGNATURE_METHODS.includes(input.method as SignatureMethod)) {
    throw badRequest("Unknown signature method");
  }
  const png = await sanitizeSignatureImage(input.bytes, {
    removeBackground: input.method === "upload",
  });
  const fileId = randomUUID();
  const fileKey = `documents/${context.document.id}/parties/${context.party.id}/${fileId}.png`;
  const db = getDb();
  await db.transaction(async (tx) => {
    const { document, party } = await lockForSigning(tx, context, request);
    const field = await requireOwnField(tx, context, input.fieldId, request);
    if (field.fieldType !== "signature" && field.fieldType !== "initials") {
      throw badRequest("That field doesn't take a signature");
    }
    await getStorage().put(fileKey, png, "image/png");
    await tx.insert(files).values({
      id: fileId,
      documentId: document.id,
      partyId: party.id,
      kind: field.fieldType,
      fileKey,
      fileName: `${field.fieldType}.png`,
      mimeType: "image/png",
      sizeBytes: png.length,
      sha256: sha256Hex(png),
    });
  });
  return { fileId, method: input.method as SignatureMethod };
}

async function requireOwnField(
  tx: Tx,
  context: SignerContext,
  fieldId: string,
  request: SignerRequest,
): Promise<Field> {
  if (!z.string().uuid().safeParse(fieldId).success) throw badRequest("Invalid field");
  const [field] = await tx
    .select()
    .from(documentFields)
    .where(
      and(eq(documentFields.id, fieldId), eq(documentFields.documentId, context.document.id)),
    );
  if (!field || field.partyId !== context.party.id) {
    await recordAudit(getDb(), {
      documentId: context.document.id,
      partyId: context.party.id,
      meta: request.meta,
      eventType: "field_access_denied",
      metadata: { fieldIds: [fieldId] },
    });
    throw new AppError(403, "field_forbidden", "You can only fill in fields assigned to you.");
  }
  return field;
}

const ATTACHMENT_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

export function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/]/g, "_")
    .replace(/[\u0000-\u001F\u007F"<>|:*?]/g, "")
    .trim();
  return cleaned.slice(-200) || "attachment";
}

export async function storeAttachment(
  context: SignerContext,
  input: { fieldId: string; fileName: string; bytes: Uint8Array },
  request: SignerRequest,
): Promise<AttachmentValue> {
  if (input.bytes.length === 0) throw badRequest("The file is empty");
  if (input.bytes.length > MAX_ATTACHMENT_BYTES) {
    throw new AppError(413, "file_too_large", "Attachments can be at most 4 MB");
  }
  // Detected from the bytes: the browser-supplied type and extension are not trusted.
  const type = await fileTypeFromBuffer(input.bytes);
  if (!type || !ATTACHMENT_TYPES.has(type.mime)) {
    throw badRequest("Attach a PDF, image, Word, or Excel file");
  }
  const fileId = randomUUID();
  const fileName = safeFileName(input.fileName);
  const fileKey = `documents/${context.document.id}/parties/${context.party.id}/${fileId}.${type.ext}`;
  await getDb().transaction(async (tx) => {
    const { document, party } = await lockForSigning(tx, context, request);
    const field = await requireOwnField(tx, context, input.fieldId, request);
    if (field.fieldType !== "attachment") throw badRequest("That field doesn't take a file");
    await getStorage().put(fileKey, input.bytes, type.mime);
    await tx.insert(files).values({
      id: fileId,
      documentId: document.id,
      partyId: party.id,
      kind: "attachment",
      fileKey,
      fileName,
      mimeType: type.mime,
      sizeBytes: input.bytes.length,
      sha256: sha256Hex(input.bytes),
    });
  });
  return { fileId, fileName };
}

/** A signer may read their own files, and other parties' signatures once submitted. */
export async function getFileForSigner(context: SignerContext, fileId: string) {
  if (!z.string().uuid().safeParse(fileId).success) return null;
  const [file] = await getDb()
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.documentId, context.document.id)));
  if (!file) return null;
  if (file.partyId === context.party.id) return file;
  if (file.kind === "attachment") return null;
  const owner = context.parties.find((p) => p.id === file.partyId);
  return owner?.status === "signed" ? file : null;
}

export async function requestOtp(context: SignerContext, request: SignerRequest): Promise<void> {
  const { party, document } = context;
  if (party.verification !== "email_otp" || !party.email) {
    throw badRequest("Verification isn't required for this link");
  }
  await enforceRateLimit(`otp-send:${party.id}`, 5, 900);
  const code = generateOtp();
  const db = getDb();
  await db.transaction(async (tx) => {
    // A new code cancels older ones so only the latest works.
    await tx
      .update(verificationCodes)
      .set({ consumedAt: new Date() })
      .where(and(eq(verificationCodes.partyId, party.id), isNull(verificationCodes.consumedAt)));
    await tx.insert(verificationCodes).values({
      partyId: party.id,
      codeHash: hashOtp(party.id, code),
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    });
  });
  // Sent directly, never through the outbox, so the code isn't written to the database.
  const { html, text } = renderEmail({
    heading: `Your verification code: ${code}`,
    paragraphs: [
      `Enter this code to open "${document.title}". It expires in 10 minutes.`,
      "If you didn't try to open this document, you can ignore this email.",
    ],
    footnote: `Sent by ${appUrl()}`,
  });
  await getEmailDriver().send({
    to: party.email,
    subject: `Verification code for ${document.title}`,
    html,
    text,
    idempotencyKey: `otp:${party.id}:${hashOtp(party.id, code).slice(0, 24)}`,
  });
  await recordAudit(db, {
    documentId: document.id,
    partyId: party.id,
    meta: request.meta,
    eventType: "otp_sent",
  });
}

/** Verifies a code. On success returns a session secret for the HttpOnly cookie. */
export async function verifyOtp(
  context: SignerContext,
  rawCode: unknown,
  request: SignerRequest,
): Promise<{ session: string; maxAgeSeconds: number }> {
  const { party, document, invitation } = context;
  const code = z.string().regex(/^\d{6}$/).safeParse(rawCode);
  if (!code.success) throw badRequest("Enter the 6-digit code");
  await enforceRateLimit(`otp-verify:${party.id}`, 15, 900);
  const db = getDb();
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(verificationCodes)
      .where(
        and(
          eq(verificationCodes.partyId, party.id),
          isNull(verificationCodes.consumedAt),
          gt(verificationCodes.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(verificationCodes.createdAt))
      .limit(1)
      .for("update");
    if (!current || current.attempts >= OTP_MAX_ATTEMPTS) {
      throw new AppError(400, "otp_expired", "That code has expired. Request a new one.");
    }
    if (!safeEqualHex(current.codeHash, hashOtp(party.id, code.data))) {
      await tx
        .update(verificationCodes)
        .set({ attempts: current.attempts + 1 })
        .where(eq(verificationCodes.id, current.id));
      await recordAudit(tx, {
        documentId: document.id,
        partyId: party.id,
        meta: request.meta,
        eventType: "otp_failed",
      });
      // Returned rather than thrown, so the attempt counter commits with the transaction.
      return { failed: true as const };
    }
    await tx
      .update(verificationCodes)
      .set({ consumedAt: new Date() })
      .where(eq(verificationCodes.id, current.id));
    const session = generateToken();
    await tx.insert(signingSessions).values({
      partyId: party.id,
      invitationId: invitation.id,
      sessionHash: hashToken(session),
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      ipAddress: request.meta.ipAddress,
      userAgent: request.meta.userAgent,
    });
    await tx
      .update(documentParties)
      .set({ verifiedAt: new Date() })
      .where(eq(documentParties.id, party.id));
    await recordAudit(tx, {
      documentId: document.id,
      partyId: party.id,
      meta: request.meta,
      eventType: "identity_verified",
      metadata: { method: "email_otp" },
    });
    return { failed: false as const, session, maxAgeSeconds: SESSION_TTL_MS / 1000 };
  }).then((result) => {
    if (result.failed) throw badRequest("That code isn't correct");
    return { session: result.session, maxAgeSeconds: result.maxAgeSeconds };
  });
}
