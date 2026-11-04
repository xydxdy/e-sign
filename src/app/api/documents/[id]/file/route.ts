import { getDb } from "@/db";
import { requireUserId } from "@/server/auth";
import { pdfFileName, route, streamObject } from "@/server/http";
import { getOwnedDocument } from "@/server/services/documents";

export const maxDuration = 120;

export const GET = route<{ id: string }>(async (request, { params }) => {
  const userId = await requireUserId();
  const document = await getOwnedDocument(getDb(), userId, params.id);
  const download = request.nextUrl.searchParams.has("download");
  return streamObject(document.originalFileKey, {
    contentType: "application/pdf",
    fileName: pdfFileName(document.title),
    disposition: download ? "attachment" : "inline",
  });
});
