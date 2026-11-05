import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { RecipientsManager, type PartyRow } from "@/components/documents/recipients-manager";
import { DocumentStatusBadge } from "@/components/status-badge";
import { requirePageUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { getDocumentDetail } from "@/server/services/documents";

export const metadata: Metadata = { title: "Recipients" };

function isLive(invitation: { revokedAt: Date | null; expiresAt: Date }) {
  return !invitation.revokedAt && invitation.expiresAt.getTime() > Date.now();
}

export default async function RecipientsPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const detail = await getDocumentDetail(user.id, id).catch((error) => {
    if (error instanceof AppError && error.status === 404) notFound();
    throw error;
  });
  const { document, parties, fields, invitations, deliveries } = detail;
  if (document.isTemplate) notFound();
  const rows: PartyRow[] = parties.map((party) => {
    const link = invitations.find(
      (inv) => inv.partyId === party.id && isLive(inv),
    );
    const email = deliveries.find(
      (d) => d.partyId === party.id && (d.kind === "invitation" || d.kind === "your_turn"),
    );
    return {
      ...party,
      fieldCount: fields.filter((field) => field.partyId === party.id).length,
      link: link
        ? {
            expiresAt: link.expiresAt.toISOString(),
            openedAt: link.firstOpenedAt?.toISOString() ?? null,
            copyable: link.copyable,
          }
        : null,
      lastEmail: email ? { status: email.status, sentAt: email.sentAt?.toISOString() ?? null } : null,
    };
  });
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <p className="text-sm text-zinc-500">
          <Link href={`/documents/${id}`} className="hover:underline">{document.title}</Link>
        </p>
        <div className="mt-1 flex items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">Recipients</h1>
          <DocumentStatusBadge status={document.status} />
        </div>
      </div>
      <RecipientsManager
        document={document}
        parties={rows}
        emailConfigured={Boolean(process.env.RESEND_API_KEY) || process.env.EMAIL_DRIVER === "memory"}
      />
    </div>
  );
}
