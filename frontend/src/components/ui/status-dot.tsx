import { cn } from "@/lib/utils";

export type DotTone = "faint" | "dim" | "mid" | "bright";

export interface StatusDotProps {
  tone?: DotTone;
  className?: string;
  label?: string;
}

const TONE_CLASS: Record<DotTone, string> = {
  faint: "dot-faint",
  dim: "dot-dim",
  mid: "dot-mid",
  bright: "dot-bright",
};

export function StatusDot({ tone = "mid", className, label }: StatusDotProps) {
  return (
    <span
      className={cn("dot", TONE_CLASS[tone], className)}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? "img" : undefined}
    />
  );
}
