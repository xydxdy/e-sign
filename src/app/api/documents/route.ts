import { NextResponse } from "next/server";
import { requireUserId } from "@/server/auth";
import { AppError, badRequest } from "@/server/errors";
import { requestMeta, route } from "@/server/http";
import { createDocument, MAX_DIRECT_UPLOAD_BYTES } from "@/server/services/documents";

export const POST = route(async (request) => {
  const ownerId = await requireUserId();
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("Choose a PDF to upload");
  // Larger PDFs go directly to Blob: Vercel caps function request bodies at 4.5 MB.
  if (process.env.VERCEL && file.size > MAX_DIRECT_UPLOAD_BYTES) {
    throw new AppError(413, "file_too_large", "This PDF is too large for a direct upload");
  }
  const title = String(form.get("title") ?? "").trim() || file.name.replace(/\.pdf$/i, "");
  const document = await createDocument({
    ownerId,
    title: title.slice(0, 200),
    fileName: file.name.slice(0, 255),
    bytes: new Uint8Array(await file.arrayBuffer()),
    isTemplate: form.get("isTemplate") === "true",
    defaultParty: form.get("defaultParty") === "true",
    meta: requestMeta(request),
  });
  return NextResponse.json({ id: document.id }, { status: 201 });
});
