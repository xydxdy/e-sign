import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { AppError, badRequest } from "@/server/errors";
import { readJson, requestMeta, route } from "@/server/http";
import { createDocument } from "@/server/services/documents";
import { getStorage, readObject } from "@/server/storage";

const schema = z.object({
  pathname: z.string().min(1).max(500),
  fileName: z.string().min(1).max(255),
  title: z.string().trim().max(200).optional(),
  isTemplate: z.boolean().optional(),
  defaultParty: z.boolean().optional(),
});

/** Finishes a direct-to-Blob upload by validating the file on the server. */
export const POST = route(async (request) => {
  const ownerId = await requireUserId();
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw badRequest("Invalid upload");
  const { pathname, fileName, title, isTemplate, defaultParty } = parsed.data;
  // Only paths under the caller's own prefix, so nobody can claim another user's upload.
  if (!pathname.startsWith(`uploads/${ownerId}/`) || pathname.includes("..")) {
    throw new AppError(403, "forbidden", "Invalid upload path");
  }
  const bytes = await readObject(pathname);
  try {
    const document = await createDocument({
      ownerId,
      title: title || fileName.replace(/\.pdf$/i, ""),
      fileName,
      bytes,
      isTemplate,
      defaultParty,
      existingKey: pathname,
      meta: requestMeta(request),
    });
    return NextResponse.json({ id: document.id }, { status: 201 });
  } catch (error) {
    await getStorage().delete(pathname).catch(() => {});
    throw error;
  }
});
