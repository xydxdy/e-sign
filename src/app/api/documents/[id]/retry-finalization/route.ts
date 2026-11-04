import { after, NextResponse } from "next/server";
import { getDb } from "@/db";
import { requireUserId } from "@/server/auth";
import { route } from "@/server/http";
import { getOwnedDocument } from "@/server/services/documents";
import { retryFinalization, runWorker } from "@/server/services/worker";

export const maxDuration = 300;

export const POST = route<{ id: string }>(async (_request, { params }) => {
  const userId = await requireUserId();
  const document = await getOwnedDocument(getDb(), userId, params.id);
  await retryFinalization(document.id);
  after(() => runWorker());
  return NextResponse.json({ ok: true });
});
