import type { DocumentStatus, PartyStatus } from "@/db/schema";
import { DOCUMENT_STATUS, PARTY_STATUS } from "@/lib/status";
import { cn } from "@/lib/utils";

const base = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap";

export function DocumentStatusBadge({ status }: { status: DocumentStatus }) {
  const meta = DOCUMENT_STATUS[status];
  return <span className={cn(base, meta.className)}>{meta.label}</span>;
}

export function PartyStatusBadge({ status }: { status: PartyStatus }) {
  const meta = PARTY_STATUS[status];
  return <span className={cn(base, meta.className)}>{meta.label}</span>;
}
