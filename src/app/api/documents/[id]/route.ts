import { NextResponse } from "next/server";
import { requireUserId } from "@/server/auth";
import { readJson, requestMeta, route } from "@/server/http";
import { deleteDocument, updateDocumentSettings } from "@/server/services/documents";

type Params = { id: string };

export const PATCH = route<Params>(async (request, { params }) => {
  const userId = await requireUserId();
  const document = await updateDocumentSettings(
    userId,
    params.id,
    await readJson(request),
    requestMeta(request),
  );
  return NextResponse.json({ id: document.id, title: document.title });
});

export const DELETE = route<Params>(async (request, { params }) => {
  const userId = await requireUserId();
  await deleteDocument(userId, params.id, requestMeta(request));
  return NextResponse.json({ ok: true });
});
