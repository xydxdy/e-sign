import { NextResponse } from "next/server";
import { badRequest } from "@/server/errors";
import { resolveSigner, route } from "@/server/http";
import { storeAttachment } from "@/server/services/signing";

export const POST = route<{ token: string }>(async (request, { params }) => {
  const { context, signer } = await resolveSigner(request, params.token);
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("Choose a file to attach");
  const value = await storeAttachment(
    context,
    {
      fieldId: String(form.get("fieldId") ?? ""),
      fileName: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
    },
    signer,
  );
  return NextResponse.json({ value }, { status: 201 });
});
