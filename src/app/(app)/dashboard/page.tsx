import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { DocumentTable } from "@/components/documents/document-table";
import { Button } from "@/components/ui/button";
import { requirePageUser } from "@/server/auth";
import { documentStatusCounts, listDocuments } from "@/server/services/documents";

export const metadata: Metadata = { title: "Dashboard" };

export default async function DashboardPage() {
  const user = await requirePageUser();
  const [counts, recent] = await Promise.all([
    documentStatusCounts(user.id),
    listDocuments(user.id, { limit: 8 }),
  ]);
  const stats = [
    { label: "Drafts", value: counts.draft ?? 0, status: "draft" },
    { label: "Awaiting signatures", value: (counts.pending ?? 0) + (counts.partially_signed ?? 0), status: "pending" },
    { label: "Completed", value: counts.completed ?? 0, status: "completed" },
    {
      label: "Declined, expired or voided",
      value: (counts.declined ?? 0) + (counts.expired ?? 0) + (counts.voided ?? 0),
      status: "declined",
    },
  ];
  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
        <Button size="lg" nativeButton={false} render={<Link href="/documents/new" />}>
          <Plus /> New document
        </Button>
      </div>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stats.map((stat) => (
          <Link key={stat.label} href={`/documents?status=${stat.status}`} className="rounded-xl border bg-white p-4 hover:border-zinc-300">
            <dd className="text-2xl font-semibold tabular-nums">{stat.value}</dd>
            <dt className="mt-1 text-sm text-zinc-600">{stat.label}</dt>
          </Link>
        ))}
      </dl>
      <section className="space-y-3">
        <h2 className="text-sm font-medium text-zinc-600">Recent documents</h2>
        {recent.length > 0 ? (
          <DocumentTable items={recent} />
        ) : (
          <div className="rounded-xl border border-dashed bg-white px-6 py-14 text-center">
            <p className="font-medium">No documents yet</p>
            <p className="mt-1 text-sm text-zinc-600">Upload a PDF to place fields and send it for signing.</p>
          </div>
        )}
      </section>
    </div>
  );
}
