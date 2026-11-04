import { NextResponse } from "next/server";
import { readJson, resolveSigner, route } from "@/server/http";
import { otpCookieName, verifyOtp } from "@/server/services/signing";

export const POST = route<{ token: string }>(async (request, { params }) => {
  const { context, signer } = await resolveSigner(request, params.token);
  const body = (await readJson(request)) as { code?: unknown };
  const { session, maxAgeSeconds } = await verifyOtp(context, body.code, signer);
  const response = NextResponse.json({ ok: true });
  response.cookies.set(otpCookieName(context.party.id), session, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeSeconds,
  });
  return response;
});
