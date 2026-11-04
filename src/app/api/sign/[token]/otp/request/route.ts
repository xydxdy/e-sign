import { NextResponse } from "next/server";
import { resolveSigner, route } from "@/server/http";
import { requestOtp } from "@/server/services/signing";

export const POST = route<{ token: string }>(async (request, { params }) => {
  const { context, signer } = await resolveSigner(request, params.token);
  await requestOtp(context, signer);
  return NextResponse.json({ ok: true });
});
