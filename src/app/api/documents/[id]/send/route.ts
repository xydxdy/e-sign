import { after, NextResponse } from "next/server";
import { requireUserId } from "@/server/auth";
import { readJson, requestMeta, route } from "@/server/http";
import { sendDocument } from "@/server/services/invitations";
import { runWorker } from "@/server/services/worker";

export const POST = route<{ id: string }>(async (request, { params }) => {
  const userId = await requireUserId();
  const result = await sendDocument(userId, params.id, await readJson(request), requestMeta(request));
  after(() => runWorker());
  return NextResponse.json({ links: result.links });
});
