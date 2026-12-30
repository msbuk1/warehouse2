import { StatusPill } from "@/components/ui/status-pill";
import { sentenceCase } from "@/lib/wording";
import type { BudgetStatus } from "./api";

export function BudgetStatusPill({ status }: { status: BudgetStatus }) {
  return (
    <StatusPill tone={status === "ACTIVE" ? "success" : "muted"}>{sentenceCase(status)}</StatusPill>
  );
}
