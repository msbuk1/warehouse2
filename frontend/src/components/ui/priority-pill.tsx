import { t } from "@/lib/labels";
import { cn } from "@/lib/utils";

export type Priority = "high" | "medium" | "low";

export interface PriorityPillProps {
  priority: Priority;
  className?: string;
}

const LABELS: Record<Priority, string> = {
  high: t("common.high", "High"),
  medium: t("common.medium", "Medium"),
  low: t("common.low", "Low"),
};

export function PriorityPill({ priority, className }: PriorityPillProps) {
  return (
    <span className={cn("priority-pill", `is-${priority}`, className)}>
      {LABELS[priority]}
    </span>
  );
}
