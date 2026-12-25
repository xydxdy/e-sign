import { NextResponse } from "next/server";
import { requireUserId } from "@/server/auth";
import { requestMeta, route } from "@/server/http";
import { recallDocument } from "@/server/services/lifecycle";

/** Returns a document that is out for signature to draft, so it can be edited. */
export const POST = route<{ id: string }>(async (request, { params }) => {
  const userId = await requireUserId();
  await recallDocument(userId, params.id, requestMeta(request));
  return NextResponse.json({ ok: true });
});
