import type { CheckStyle } from "@/lib/fields";
import { cn } from "@/lib/utils";

/** A checkbox's mark, with the proportions the final PDF draws it at. */
export function CheckMark({
  checked,
  markStyle,
  className,
}: {
  checked: boolean;
  markStyle: CheckStyle;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      aria-hidden
      className={cn("pointer-events-none size-full", className)}
    >
      {markStyle === "box" && <rect x="0.75" y="0.75" width="22.5" height="22.5" strokeWidth="1.5" />}
      {checked && <path d="M4.8 12 10.1 18.2 19.7 5.3" strokeWidth="3.2" />}
    </svg>
  );
}
