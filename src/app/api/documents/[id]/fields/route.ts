import { NextResponse } from "next/server";
import { requireUserId } from "@/server/auth";
import { readJson, requestMeta, route } from "@/server/http";
import { saveFields } from "@/server/services/documents";

export const PUT = route<{ id: string }>(async (request, { params }) => {
  const userId = await requireUserId();
  const body = (await readJson(request)) as { fields?: unknown };
  const fields = await saveFields(userId, params.id, body.fields, requestMeta(request));
  return NextResponse.json({ fields });
});
