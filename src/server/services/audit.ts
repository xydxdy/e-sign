import type { DbOrTx } from "@/db";
import { auditEvents } from "@/db/schema";

export interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

export const NO_META: RequestMeta = { ipAddress: null, userAgent: null };

export const AUDIT_EVENT_LABELS: Record<string, string> = {
  document_created: "Document created",
  template_created: "Template created",
  pdf_uploaded: "PDF uploaded",
  document_renamed: "Document renamed",
  document_duplicated: "Duplicated from another document",
  document_deleted: "Document deleted",
  fields_saved: "Fields saved",
  party_added: "Party added",
  party_updated: "Party updated",
  party_removed: "Party removed",
  document_sent: "Document sent for signing",
  invitation_generated: "Signing link generated",
  invitation_link_copied: "Signing link copied by the owner",
  invitation_sent: "Invitation email sent",
  invitation_send_failed: "Invitation email failed",
  invitation_revoked: "Signing link revoked",
  invitation_opened: "Signing link opened",
  otp_sent: "Verification code sent",
  otp_failed: "Incorrect verification code",
  identity_verified: "Email verified with a one-time code",
  draft_saved: "Draft saved",
  consent_accepted: "Consent to sign electronically accepted",
  party_completed: "Party completed signing",
  party_declined: "Party declined to sign",
  party_unlocked: "Party's turn to sign",
  field_access_denied: "Blocked attempt to change another party's field",
  document_finalized: "Document finalized",
  finalization_failed: "Finalization attempt failed",
  final_downloaded: "Finalized PDF downloaded",
  document_voided: "Document voided",
  document_recalled: "Recalled to draft for editing",
  document_expired: "Document expired",
};

export async function recordAudit(
  db: DbOrTx,
  event: {
    documentId: string;
    eventType: keyof typeof AUDIT_EVENT_LABELS;
    partyId?: string | null;
    actorUserId?: string | null;
    meta?: RequestMeta;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await db.insert(auditEvents).values({
    documentId: event.documentId,
    eventType: event.eventType,
    partyId: event.partyId ?? null,
    actorUserId: event.actorUserId ?? null,
    ipAddress: event.meta?.ipAddress ?? null,
    userAgent: event.meta?.userAgent ?? null,
    metadata: event.metadata ?? {},
  });
}
