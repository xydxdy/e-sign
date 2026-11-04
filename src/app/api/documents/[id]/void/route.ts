import { after, NextResponse } from "next/server";
import { requireUserId } from "@/server/auth";
import { readJson, requestMeta, route } from "@/server/http";
import { voidDocument } from "@/server/services/lifecycle";
import { runWorker } from "@/server/services/worker";

export const POST = route<{ id: string }>(async (request, { params }) => {
  const userId = await requireUserId();
  const body = (await readJson(request)) as { reason?: unknown };
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 1000) : undefined;
  await voidDocument(userId, params.id, reason, requestMeta(request));
  after(() => runWorker());
  return NextResponse.json({ ok: true });
});
