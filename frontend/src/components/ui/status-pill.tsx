import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { StatusDot, type DotTone } from "./status-dot";

export type StatusPillTone = "default" | "muted" | "warning" | "success" | "danger";

export interface StatusPillProps {
  children: ReactNode;
  tone?: StatusPillTone;
  done?: boolean;
  className?: string;
}

const DOT_TONE: Record<StatusPillTone, DotTone> = {
  default: "mid",
  muted: "dim",
  warning: "bright",
  success: "dim",
  danger: "bright",
};

export function StatusPill({
  children,
  tone = "default",
  done = false,
  className,
}: StatusPillProps) {
  return (
    <span
      className={cn(
        "status-pill",
        tone === "muted" && "is-muted",
        tone === "warning" && "is-warning",
        tone === "success" && "is-success",
        tone === "danger" && "is-danger",
        done && "status-done",
        className,
      )}
    >
      <StatusDot tone={DOT_TONE[tone]} />
      <span className="status-text">[ {children} ]</span>
    </span>
  );
}
