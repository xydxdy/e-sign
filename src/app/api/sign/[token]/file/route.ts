import { AppError } from "@/server/errors";
import { pdfFileName, resolveSigner, route, streamObject } from "@/server/http";
import { getDb } from "@/db";
import { latestVersion } from "@/server/services/documents";

export const maxDuration = 120;

const NO_ACCESS = new Set(["otp_required", "doc_voided", "doc_expired", "doc_declined", "doc_editing"]);

/** The original PDF for the signing screen. The token alone grants access. */
export const GET = route<{ token: string }>(async (request, { params }) => {
  const { context } = await resolveSigner(request, params.token);
  if (NO_ACCESS.has(context.gate)) {
    throw new AppError(403, "no_access", "This document isn't available.");
  }
  const version = await latestVersion(getDb(), context.document.id);
  return streamObject(version.fileKey, {
    contentType: "application/pdf",
    fileName: pdfFileName(context.document.title),
    disposition: "inline",
  });
});
