import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { NextResponse } from "next/server";
import { requireUserId } from "@/server/auth";
import { AppError } from "@/server/errors";
import { readJson, route } from "@/server/http";
import { MAX_PDF_BYTES } from "@/server/services/documents";

/** Issues a short-lived token so the browser can upload large PDFs straight to private Blob. */
export const POST = route(async (request) => {
  const body = (await readJson(request)) as HandleUploadBody;
  const result = await handleUpload({
    request,
    body,
    onBeforeGenerateToken: async (pathname) => {
      const userId = await requireUserId();
      if (!pathname.startsWith(`uploads/${userId}/`)) {
        throw new AppError(403, "forbidden", "Invalid upload path");
      }
      return {
        allowedContentTypes: ["application/pdf"],
        maximumSizeInBytes: MAX_PDF_BYTES,
        addRandomSuffix: true,
      };
    },
    // The file is validated when the client calls /api/documents/from-blob.
    onUploadCompleted: async () => {},
  });
  return NextResponse.json(result);
});
