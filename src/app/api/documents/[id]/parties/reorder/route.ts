import { NextResponse } from "next/server";
import { requireUserId } from "@/server/auth";
import { readJson, route } from "@/server/http";
import { reorderParties } from "@/server/services/documents";

export const PUT = route<{ id: string }>(async (request, { params }) => {
  const userId = await requireUserId();
  const body = (await readJson(request)) as { order?: unknown };
  await reorderParties(userId, params.id, body.order);
  return NextResponse.json({ ok: true });
});
