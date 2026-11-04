import type { Metadata } from "next";
import Link from "next/link";
import { UploadForm } from "@/components/documents/upload-form";
import { UseTemplateButton } from "@/components/documents/template-actions";
import { requirePageUser } from "@/server/auth";
import { listDocuments } from "@/server/services/documents";
import { storageDriverName } from "@/server/storage";

export const metadata: Metadata = { title: "New document" };

export default async function NewDocumentPage() {
  const user = await requirePageUser();
  const templates = await listDocuments(user.id, { templates: true, limit: 20 });
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold tracking-tight">New document</h1>
      <UploadForm isTemplate={false} blobUploads={storageDriverName() === "blob" ? { userId: user.id } : null} />
      <section className="max-w-xl space-y-3">
        <h2 className="text-sm font-medium text-zinc-600">Or start from a template</h2>
        {templates.length === 0 ? (
          <p className="text-sm text-zinc-500">
            You have no templates yet. <Link href="/templates/new" className="underline">Create one</Link>.
          </p>
        ) : (
          <ul className="divide-y rounded-xl border bg-white">
            {templates.map(({ document, parties }) => (
              <li key={document.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{document.title}</p>
                  <p className="truncate text-xs text-zinc-500">{parties.map((p) => p.role).join(", ") || "No parties"}</p>
                </div>
                <UseTemplateButton templateId={document.id} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
