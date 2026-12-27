import { cn } from "@/lib/utils";

export type Priority = "high" | "medium" | "low";

export interface PriorityPillProps {
  priority: Priority;
  className?: string;
}

const LABELS: Record<Priority, string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

export function PriorityPill({ priority, className }: PriorityPillProps) {
  return (
    <span className={cn("priority-pill", `is-${priority}`, className)}>
      {LABELS[priority]}
    </span>
  );
}
