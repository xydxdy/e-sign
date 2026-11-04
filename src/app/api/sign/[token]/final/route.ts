import { AppError } from "@/server/errors";
import { getDb } from "@/db";
import { pdfFileName, resolveSigner, route, streamObject } from "@/server/http";
import { recordAudit } from "@/server/services/audit";

export const maxDuration = 120;

export const GET = route<{ token: string }>(async (request, { params }) => {
  const { context, signer } = await resolveSigner(request, params.token);
  const { document, party, gate } = context;
  if (gate === "otp_required") throw new AppError(403, "verification_required", "Verify your email first.");
  if (!document.finalizedFileKey || document.status !== "completed") {
    throw new AppError(404, "not_finalized", "The signed document isn't ready yet.");
  }
  // Per the owner's setting. A party who didn't sign never gets the completed copy.
  if (!document.signerCanDownload || party.status !== "signed") {
    throw new AppError(403, "download_disabled", "The sender hasn't enabled downloads.");
  }
  await recordAudit(getDb(), {
    documentId: document.id,
    partyId: party.id,
    meta: signer.meta,
    eventType: "final_downloaded",
  });
  return streamObject(document.finalizedFileKey, {
    contentType: "application/pdf",
    fileName: pdfFileName(document.title, " (signed)"),
    disposition: "attachment",
  });
});
