import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { TemplateRowActions } from "@/components/documents/template-actions";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/status";
import { requirePageUser } from "@/server/auth";
import { listDocuments } from "@/server/services/documents";

export const metadata: Metadata = { title: "Templates" };

export default async function TemplatesPage() {
  const user = await requirePageUser();
  const templates = await listDocuments(user.id, { templates: true });
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Templates</h1>
        <Button size="lg" nativeButton={false} render={<Link href="/templates/new" />}>
          <Plus /> New template
        </Button>
      </div>
      {templates.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-white px-6 py-14 text-center">
          <p className="font-medium">No templates yet</p>
          <p className="mt-1 text-sm text-zinc-600">Templates save a PDF with its parties and fields, ready to reuse.</p>
        </div>
      ) : (
        <ul className="divide-y rounded-xl border bg-white">
          {templates.map(({ document, parties }) => (
            <li key={document.id} className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <Link href={`/templates/${document.id}/edit`} className="block truncate font-medium hover:underline">
                  {document.title}
                </Link>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
                  {parties.map((party) => (
                    <span key={party.id} className="flex items-center gap-1.5">
                      <span className="size-2 rounded-full" style={{ background: party.color }} aria-hidden />
                      {party.role}
                    </span>
                  ))}
                  <span>Created {formatDate(document.createdAt)}</span>
                </p>
              </div>
              <TemplateRowActions templateId={document.id} title={document.title} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
