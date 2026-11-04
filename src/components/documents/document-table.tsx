import Link from "next/link";
import { DocumentStatusBadge } from "@/components/status-badge";
import { formatDate } from "@/lib/status";
import type { DocumentListItem } from "@/server/services/documents";

export function DocumentTable({ items }: { items: DocumentListItem[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border bg-white">
      <table className="w-full min-w-[720px] text-sm">
        <thead>
          <tr className="border-b text-left text-xs font-medium text-zinc-500">
            <th className="px-4 py-2.5 font-medium">Document</th>
            <th className="px-4 py-2.5 font-medium">Recipients</th>
            <th className="px-4 py-2.5 font-medium">Status</th>
            <th className="px-4 py-2.5 font-medium">Created</th>
            <th className="px-4 py-2.5 font-medium">Completed</th>
          </tr>
        </thead>
        <tbody>
          {items.map(({ document, parties }) => (
            <tr key={document.id} className="border-b last:border-0 hover:bg-zinc-50">
              <td className="max-w-72 px-4 py-3">
                <Link href={`/documents/${document.id}`} className="block truncate font-medium hover:underline">
                  {document.title}
                </Link>
              </td>
              <td className="px-4 py-3">
                {parties.length === 0 ? (
                  <span className="text-zinc-400">None yet</span>
                ) : (
                  <ul className="flex flex-wrap gap-x-3 gap-y-1">
                    {parties.map((party) => (
                      <li key={party.id} className="flex items-center gap-1.5 text-zinc-700">
                        <span className="size-2 rounded-full" style={{ background: party.color }} aria-hidden />
                        {party.name || party.role}
                        {party.status === "signed" && <span className="text-emerald-600" title="Signed">✓</span>}
                        {party.status === "declined" && <span className="text-red-600" title="Declined">✕</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </td>
              <td className="px-4 py-3">
                <DocumentStatusBadge status={document.status} />
              </td>
              <td className="px-4 py-3 whitespace-nowrap text-zinc-600">{formatDate(document.createdAt)}</td>
              <td className="px-4 py-3 whitespace-nowrap text-zinc-600">{formatDate(document.completedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
