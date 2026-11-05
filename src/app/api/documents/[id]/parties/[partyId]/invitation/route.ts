import { after, NextResponse } from "next/server";
import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { badRequest } from "@/server/errors";
import { readJson, requestMeta, route } from "@/server/http";
import {
  getInvitationLink,
  regenerateInvitation,
  resendInvitation,
  revokeInvitation,
} from "@/server/services/invitations";
import { runWorker } from "@/server/services/worker";

const schema = z.object({ action: z.enum(["copy", "regenerate", "revoke", "resend"]) });

export const POST = route<{ id: string; partyId: string }>(async (request, { params }) => {
  const userId = await requireUserId();
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw badRequest("Unknown action");
  const meta = requestMeta(request);
  switch (parsed.data.action) {
    case "copy":
      return NextResponse.json(await getInvitationLink(userId, params.id, params.partyId, meta));
    case "regenerate":
      return NextResponse.json(await regenerateInvitation(userId, params.id, params.partyId, meta));
    case "revoke":
      await revokeInvitation(userId, params.id, params.partyId, meta);
      return NextResponse.json({ ok: true });
    case "resend":
      await resendInvitation(userId, params.id, params.partyId);
      after(() => runWorker());
      return NextResponse.json({ ok: true });
  }
});
