import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { DocumentTable } from "@/components/documents/document-table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { documentStatus, type DocumentStatus } from "@/db/schema";
import { DOCUMENT_STATUS } from "@/lib/status";
import { cn } from "@/lib/utils";
import { requirePageUser } from "@/server/auth";
import { listDocuments } from "@/server/services/documents";

export const metadata: Metadata = { title: "Documents" };

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string }>;
}) {
  const user = await requirePageUser();
  const { status: rawStatus, q } = await searchParams;
  const status = documentStatus.enumValues.includes(rawStatus as DocumentStatus)
    ? (rawStatus as DocumentStatus)
    : undefined;
  const query = q?.trim().slice(0, 200) || undefined;
  const items = await listDocuments(user.id, { status, query });
  const withQuery = (next?: string) => {
    const params = new URLSearchParams();
    if (next) params.set("status", next);
    if (query) params.set("q", query);
    const search = params.toString();
    return search ? `/documents?${search}` : "/documents";
  };
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Documents</h1>
        <Button size="lg" nativeButton={false} render={<Link href="/documents/new" />}>
          <Plus /> New document
        </Button>
      </div>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-1">
          <FilterLink href={withQuery()} active={!status}>All</FilterLink>
          {documentStatus.enumValues.map((value) => (
            <FilterLink key={value} href={withQuery(value)} active={status === value}>
              {DOCUMENT_STATUS[value].label}
            </FilterLink>
          ))}
        </div>
        <form className="w-full lg:w-64">
          {status && <input type="hidden" name="status" value={status} />}
          <Input name="q" type="search" placeholder="Search by title" defaultValue={query} aria-label="Search by title" />
        </form>
      </div>
      {items.length > 0 ? (
        <DocumentTable items={items} />
      ) : (
        <div className="rounded-xl border border-dashed bg-white px-6 py-14 text-center text-sm text-zinc-600">
          {status || query ? "No documents match." : "Nothing here yet. Upload a PDF to get started."}
        </div>
      )}
    </div>
  );
}

function FilterLink({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "rounded-full px-3 py-1 text-sm",
        active ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-200",
      )}
    >
      {children}
    </Link>
  );
}
