import type { ReactNode } from "react";
import { Circle, CircleCheck, CircleDashed, CircleX, TriangleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { sentenceCase } from "@/lib/wording";

export type StatusPillTone = "default" | "muted" | "warning" | "success" | "danger";

export interface StatusPillProps {
  children: ReactNode;
  tone?: StatusPillTone;
  done?: boolean;
  className?: string;
}

/** Every tone has its own icon, so status never depends on colour alone. */
const TONE_ICON = {
  default: Circle,
  muted: CircleDashed,
  warning: TriangleAlert,
  success: CircleCheck,
  danger: CircleX,
} as const;

export function StatusPill({
  children,
  tone = "default",
  done = false,
  className,
}: StatusPillProps) {
  const Icon = TONE_ICON[tone];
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
      <Icon aria-hidden="true" />
      <span className="status-text">
        {typeof children === "string" ? sentenceCase(children) : children}
      </span>
    </span>
  );
}
