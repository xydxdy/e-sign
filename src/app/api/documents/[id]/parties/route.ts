import { NextResponse } from "next/server";
import { requireUserId } from "@/server/auth";
import { readJson, requestMeta, route } from "@/server/http";
import { addParty } from "@/server/services/documents";

export const POST = route<{ id: string }>(async (request, { params }) => {
  const userId = await requireUserId();
  const party = await addParty(userId, params.id, await readJson(request), requestMeta(request));
  return NextResponse.json({ party }, { status: 201 });
});
