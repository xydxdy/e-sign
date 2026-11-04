import { after, NextResponse } from "next/server";
import { readJson, resolveSigner, route } from "@/server/http";
import { submitSigning } from "@/server/services/signing";
import { runWorker } from "@/server/services/worker";

// The final signature can trigger PDF finalization in after().
export const maxDuration = 300;

export const POST = route<{ token: string }>(async (request, { params }) => {
  const { context, signer } = await resolveSigner(request, params.token);
  const result = await submitSigning(context, await readJson(request), signer);
  after(() => runWorker());
  return NextResponse.json(result);
});
