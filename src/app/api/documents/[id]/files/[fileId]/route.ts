import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { files } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { notFound } from "@/server/errors";
import { route, streamObject } from "@/server/http";
import { getOwnedDocument } from "@/server/services/documents";

export const GET = route<{ id: string; fileId: string }>(async (_request, { params }) => {
  const userId = await requireUserId();
  const db = getDb();
  const document = await getOwnedDocument(db, userId, params.id);
  if (!z.string().uuid().safeParse(params.fileId).success) throw notFound("File not found");
  const [file] = await db
    .select()
    .from(files)
    .where(and(eq(files.id, params.fileId), eq(files.documentId, document.id)));
  if (!file) throw notFound("File not found");
  return streamObject(file.fileKey, {
    contentType: file.mimeType,
    fileName: file.fileName,
    disposition: "attachment",
  });
});
