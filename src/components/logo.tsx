import { cn } from "@/lib/utils";

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 font-semibold tracking-tight", className)}>
      <svg viewBox="0 0 24 24" className="size-5" aria-hidden fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 17c3-1 4-9 6-9s1 8 3 8 2-4 4-4 1 3 5 3" />
        <path d="M3 21h18" />
      </svg>
      Countersign
    </span>
  );
}
