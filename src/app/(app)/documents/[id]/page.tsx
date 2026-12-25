import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { DocumentActions } from "@/components/documents/document-actions";
import { RefreshWhileFinalizing } from "@/components/documents/refresh-while-finalizing";
import { DocumentStatusBadge, PartyStatusBadge } from "@/components/status-badge";
import { getDb } from "@/db";
import { completionCertificates } from "@/db/schema";
import { formatDateTime } from "@/lib/status";
import { requirePageUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { AUDIT_EVENT_LABELS } from "@/server/services/audit";
import { getDocumentDetail } from "@/server/services/documents";

export const metadata: Metadata = { title: "Document" };

async function load(userId: string, id: string) {
  if (!z.string().uuid().safeParse(id).success) notFound();
  try {
    return await getDocumentDetail(userId, id);
  } catch (error) {
    if (error instanceof AppError && error.status === 404) notFound();
    throw error;
  }
}

export default async function DocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const detail = await load(user.id, id);
  const { document, version, parties, fields, events, files, finalizationJob } = detail;
  if (document.isTemplate) notFound();
  const [certificate] = await getDb()
    .select()
    .from(completionCertificates)
    .where(eq(completionCertificates.documentId, id));
  const partyById = new Map(parties.map((party) => [party.id, party]));
  const finalizing =
    document.status !== "completed" &&
    (finalizationJob?.status === "pending" || finalizationJob?.status === "running");
  const attachments = files.filter((file) => file.kind === "attachment");

  return (
    <div className="space-y-8">
      <RefreshWhileFinalizing active={finalizing} />
      <div className="space-y-4">
        <p className="text-sm text-zinc-500">
          <Link href="/documents" className="hover:underline">Documents</Link>
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 text-2xl font-semibold tracking-tight break-words">{document.title}</h1>
          <DocumentStatusBadge status={document.status} />
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-zinc-600">
          <div><dt className="inline">Created </dt><dd className="inline text-zinc-900">{formatDateTime(document.createdAt)}</dd></div>
          {document.sentAt && <div><dt className="inline">Sent </dt><dd className="inline text-zinc-900">{formatDateTime(document.sentAt)}</dd></div>}
          {document.status !== "completed" && document.expiresAt && <div><dt className="inline">Expires </dt><dd className="inline text-zinc-900">{formatDateTime(document.expiresAt)}</dd></div>}
          {document.completedAt && <div><dt className="inline">Completed </dt><dd className="inline text-zinc-900">{formatDateTime(document.completedAt)}</dd></div>}
          <div><dt className="inline">Signing order </dt><dd className="inline text-zinc-900">{document.signingMode === "sequential" ? "Sequential" : "Parallel"}</dd></div>
          <div><dt className="inline">Pages </dt><dd className="inline text-zinc-900">{version.pageCount}</dd></div>
        </dl>
        <DocumentActions
          id={document.id}
          title={document.title}
          status={document.status}
          hasFinal={Boolean(document.finalizedFileKey)}
          finalizationFailed={finalizationJob?.status === "failed"}
          signedCount={parties.filter((party) => party.status === "signed").length}
        />
        {finalizing && (
          <p role="status" className="rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-800">
            Everyone has signed. The final PDF is being generated.
          </p>
        )}
        {finalizationJob?.status === "failed" && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            The final PDF couldn&apos;t be generated. All signatures are safe; you can retry.
          </p>
        )}
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-zinc-600">Signing parties</h2>
        {parties.length === 0 ? (
          <p className="rounded-xl border border-dashed bg-white px-4 py-8 text-center text-sm text-zinc-600">No parties yet.</p>
        ) : (
          <ul className="divide-y rounded-xl border bg-white">
            {parties.map((party) => (
              <li key={party.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
                <span className="size-2.5 rounded-full" style={{ background: party.color }} aria-hidden />
                <span className="font-medium">{party.name || party.role}</span>
                <span className="text-zinc-500">{party.role}</span>
                <span className="text-zinc-500">{party.email}</span>
                <span className="text-zinc-500">
                  {fields.filter((field) => field.partyId === party.id).length} fields
                </span>
                <span className="ml-auto flex items-center gap-3">
                  {party.signedAt && <span className="text-xs text-zinc-500">{formatDateTime(party.signedAt)}</span>}
                  <PartyStatusBadge status={party.status} />
                </span>
                {party.declineReason && (
                  <p className="w-full text-zinc-600">Reason given: {party.declineReason}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {attachments.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-zinc-600">Attachments</h2>
          <ul className="divide-y rounded-xl border bg-white">
            {attachments.map((file) => (
              <li key={file.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <a className="truncate underline underline-offset-2" href={`/api/documents/${id}/files/${file.id}`}>{file.fileName}</a>
                <span className="shrink-0 text-zinc-500">{partyById.get(file.partyId)?.role}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-zinc-600">Integrity</h2>
        <dl className="space-y-3 rounded-xl border bg-white px-4 py-3.5 text-sm">
          <Hash label="Original PDF (SHA-256)" value={version.sha256} />
          {certificate && (
            <>
              <Hash label="Signed pages, before the certificate (SHA-256)" value={certificate.signedContentSha256} />
              <Hash label="Final PDF (SHA-256)" value={certificate.finalSha256} />
            </>
          )}
          <p className="text-xs text-zinc-500">
            These hashes detect any later change to the files. They aren&apos;t a certificate-based digital signature.
          </p>
        </dl>
        <p className="text-sm text-zinc-600">
          <a className="underline underline-offset-2" href={`/api/documents/${id}/file?download`}>Download the original PDF</a>
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-zinc-600">Audit history</h2>
        <ol className="divide-y rounded-xl border bg-white">
          {events.map((event) => (
            <li key={event.id} className="flex flex-col gap-0.5 px-4 py-2.5 text-sm sm:flex-row sm:items-baseline sm:gap-4">
              <time className="shrink-0 text-xs text-zinc-500 tabular-nums sm:w-44">{formatDateTime(event.timestamp)}</time>
              <span className="flex-1">
                {AUDIT_EVENT_LABELS[event.eventType] ?? event.eventType}
                {event.partyId && partyById.get(event.partyId) && (
                  <span className="text-zinc-500"> · {partyById.get(event.partyId)!.role}</span>
                )}
              </span>
              {event.ipAddress && <span className="font-mono text-xs text-zinc-400">{event.ipAddress}</span>}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Hash({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-zinc-500">{label}</dt>
      <dd className="mt-0.5 font-mono text-xs break-all">{value}</dd>
    </div>
  );
}
