import { NextResponse } from "next/server";
import { badRequest } from "@/server/errors";
import { resolveSigner, route } from "@/server/http";
import { storeSignature } from "@/server/services/signing";

export const POST = route<{ token: string }>(async (request, { params }) => {
  const { context, signer } = await resolveSigner(request, params.token);
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("Missing signature image");
  const value = await storeSignature(
    context,
    {
      fieldId: String(form.get("fieldId") ?? ""),
      method: String(form.get("method") ?? ""),
      bytes: new Uint8Array(await file.arrayBuffer()),
    },
    signer,
  );
  return NextResponse.json({ value }, { status: 201 });
});
