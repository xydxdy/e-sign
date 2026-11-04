import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { badRequest } from "@/server/errors";
import { readJson, requestMeta, route } from "@/server/http";
import { duplicateDocument } from "@/server/services/documents";

const schema = z.object({
  asTemplate: z.boolean().optional(),
  title: z.string().trim().min(1).max(200).optional(),
});

/** Duplicates a document or template, and creates a document from a template. */
export const POST = route<{ id: string }>(async (request, { params }) => {
  const userId = await requireUserId();
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw badRequest("Invalid options");
  const copy = await duplicateDocument(userId, params.id, {
    ...parsed.data,
    meta: requestMeta(request),
  });
  return NextResponse.json({ id: copy.id, isTemplate: copy.isTemplate }, { status: 201 });
});
