import type { DocumentStatus, PartyStatus } from "@/db/schema";

export const DOCUMENT_STATUS: Record<DocumentStatus, { label: string; className: string }> = {
  draft: { label: "Draft", className: "bg-zinc-100 text-zinc-700" },
  pending: { label: "Pending", className: "bg-amber-100 text-amber-800" },
  partially_signed: { label: "Partially Signed", className: "bg-blue-100 text-blue-800" },
  completed: { label: "Completed", className: "bg-emerald-100 text-emerald-800" },
  declined: { label: "Declined", className: "bg-red-100 text-red-800" },
  expired: { label: "Expired", className: "bg-orange-100 text-orange-800" },
  voided: { label: "Voided", className: "bg-zinc-200 text-zinc-600" },
};

export const PARTY_STATUS: Record<PartyStatus, { label: string; className: string }> = {
  waiting: { label: "Waiting", className: "bg-zinc-100 text-zinc-600" },
  invited: { label: "Invited", className: "bg-amber-100 text-amber-800" },
  opened: { label: "Opened", className: "bg-blue-100 text-blue-800" },
  signed: { label: "Signed", className: "bg-emerald-100 text-emerald-800" },
  declined: { label: "Declined", className: "bg-red-100 text-red-800" },
};

const dateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  dateStyle: "medium",
  timeStyle: "short",
});
const dateOnly = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium" });

/** Fixed locale and time zone, so server and client render the same text. */
export function formatDateTime(date: Date | string | null | undefined): string {
  return date ? `${dateTime.format(new Date(date))} UTC` : "—";
}
export function formatDate(date: Date | string | null | undefined): string {
  return date ? dateOnly.format(new Date(date)) : "—";
}
