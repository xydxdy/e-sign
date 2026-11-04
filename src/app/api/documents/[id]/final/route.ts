import { getDb } from "@/db";
import { requireUserId } from "@/server/auth";
import { AppError } from "@/server/errors";
import { pdfFileName, requestMeta, route, streamObject } from "@/server/http";
import { recordAudit } from "@/server/services/audit";
import { getOwnedDocument } from "@/server/services/documents";

export const maxDuration = 120;

export const GET = route<{ id: string }>(async (request, { params }) => {
  const userId = await requireUserId();
  const db = getDb();
  const document = await getOwnedDocument(db, userId, params.id);
  if (!document.finalizedFileKey) {
    throw new AppError(404, "not_finalized", "This document hasn't been finalized yet.");
  }
  const download = request.nextUrl.searchParams.has("download");
  if (download) {
    await recordAudit(db, {
      documentId: document.id,
      actorUserId: userId,
      meta: requestMeta(request),
      eventType: "final_downloaded",
    });
  }
  return streamObject(document.finalizedFileKey, {
    contentType: "application/pdf",
    fileName: pdfFileName(document.title, " (signed)"),
    disposition: download ? "attachment" : "inline",
  });
});
