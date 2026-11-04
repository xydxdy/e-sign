import { NextResponse } from "next/server";
import { readJson, resolveSigner, route } from "@/server/http";
import { saveDraft } from "@/server/services/signing";

export const POST = route<{ token: string }>(async (request, { params }) => {
  const { context, signer } = await resolveSigner(request, params.token);
  const body = (await readJson(request)) as { values?: unknown };
  await saveDraft(context, body.values, signer);
  return NextResponse.json({ ok: true });
});
