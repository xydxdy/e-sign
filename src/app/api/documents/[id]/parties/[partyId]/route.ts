import { NextResponse } from "next/server";
import { requireUserId } from "@/server/auth";
import { readJson, requestMeta, route } from "@/server/http";
import { removeParty, updateParty } from "@/server/services/documents";

type Params = { id: string; partyId: string };

export const PATCH = route<Params>(async (request, { params }) => {
  const userId = await requireUserId();
  const party = await updateParty(
    userId,
    params.id,
    params.partyId,
    await readJson(request),
    requestMeta(request),
  );
  return NextResponse.json({ party });
});

export const DELETE = route<Params>(async (request, { params }) => {
  const userId = await requireUserId();
  await removeParty(userId, params.id, params.partyId, requestMeta(request));
  return NextResponse.json({ ok: true });
});
