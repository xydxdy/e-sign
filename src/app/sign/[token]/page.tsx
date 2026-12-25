import type { Metadata } from "next";
import { Caveat } from "next/font/google";
import { cookies, headers } from "next/headers";
import { LinkProblem } from "@/components/signing/link-problem";
import { OtpGate } from "@/components/signing/otp-gate";
import { SigningRoom } from "@/components/signing/signing-room";
import { AppError } from "@/server/errors";
import { requestMeta } from "@/server/http";
import {
  buildSignerView,
  otpCookieName,
  recordOpen,
  resolveToken,
  type SignerContext,
} from "@/server/services/signing";

export const metadata: Metadata = {
  title: "Sign document",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const signatureFont = Caveat({ subsets: ["latin"], weight: "600" });

function maskEmail(email: string | null): string {
  if (!email) return "your email";
  const [name, domain] = email.split("@");
  return `${name.slice(0, 2)}${"•".repeat(Math.max(name.length - 2, 1))}@${domain}`;
}

const TERMINAL: Partial<Record<SignerContext["gate"], { title: string; body: string }>> = {
  doc_editing: {
    title: "This document is being updated",
    body: "The sender is making changes. Keep this link: it will work again once they send the updated document.",
  },
  doc_voided: { title: "This document was voided", body: "The sender cancelled it, so no action is needed." },
  doc_expired: { title: "This document has expired", body: "Contact the sender if you still need to sign it." },
  doc_declined: { title: "This document was declined", body: "A party declined to sign, so it can't be completed." },
  party_declined: { title: "You declined to sign", body: "The sender has been told. Contact them if this was a mistake." },
};

export default async function SignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [headerStore, cookieStore] = await Promise.all([headers(), cookies()]);
  const meta = requestMeta(new Request("http://internal", { headers: headerStore }));
  let context: SignerContext;
  try {
    context = await resolveToken(token, {
      meta,
      sessionFor: (partyId) => cookieStore.get(otpCookieName(partyId))?.value,
    });
  } catch (error) {
    if (error instanceof AppError) {
      return <LinkProblem title="This link can't be used" message={error.message} />;
    }
    throw error;
  }
  await recordOpen(context, meta);

  const terminal = TERMINAL[context.gate];
  if (terminal) return <LinkProblem title={terminal.title} message={terminal.body} />;
  if (context.gate === "otp_required") {
    // Nothing about the document's contents crosses to the browser before verification.
    return <OtpGate token={token} title={context.document.title} maskedEmail={maskEmail(context.party.email)} />;
  }
  const view = await buildSignerView(context);
  return <SigningRoom token={token} view={view} signatureFont={signatureFont.style.fontFamily} />;
}
