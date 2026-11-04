import { after, NextResponse } from "next/server";
import { readJson, resolveSigner, route } from "@/server/http";
import { declineSigning } from "@/server/services/signing";
import { runWorker } from "@/server/services/worker";

export const maxDuration = 300;

export const POST = route<{ token: string }>(async (request, { params }) => {
  const { context, signer } = await resolveSigner(request, params.token);
  await declineSigning(context, await readJson(request), signer);
  after(() => runWorker());
  return NextResponse.json({ ok: true });
});
