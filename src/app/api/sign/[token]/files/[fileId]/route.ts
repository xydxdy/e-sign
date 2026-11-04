import { AppError, notFound } from "@/server/errors";
import { resolveSigner, route, streamObject } from "@/server/http";
import { getFileForSigner } from "@/server/services/signing";

export const GET = route<{ token: string; fileId: string }>(async (request, { params }) => {
  const { context } = await resolveSigner(request, params.token);
  if (context.gate === "otp_required") {
    throw new AppError(403, "verification_required", "Verify your email first.");
  }
  const file = await getFileForSigner(context, params.fileId);
  if (!file) throw notFound("File not found");
  return streamObject(file.fileKey, {
    contentType: file.mimeType,
    fileName: file.fileName,
    disposition: file.kind === "attachment" ? "attachment" : "inline",
  });
});
