import type { StatusPillTone } from "@/components/ui/status-pill";
import { t } from "@/lib/labels";

/** The five merge tokens a message template may use (backend-validated). */
export const TEMPLATE_TOKENS = [
  "customer_name",
  "closing_balance",
  "overdue_amount",
  "oldest_due_date",
  "statement_period",
] as const;

export const TEMPLATE_TOKEN_HINT =
  t(
    "credit-control.merge-fields-customer-name-closing-balance-overdue",
    "Merge fields: {{customer_name}} {{closing_balance}} {{overdue_amount}} {{oldest_due_date}} {{statement_period}}",
  );

export function statementStatusTone(status: string): StatusPillTone {
  if (status === "RENDERED") return "success";
  if (status === "FAILED") return "danger";
  return "warning";
}

export function reminderStatusTone(status: string): StatusPillTone {
  if (status === "ISSUED") return "success";
  if (status === "CANCELLED") return "danger";
  return "warning";
}

export function promiseStatusTone(status: string): StatusPillTone {
  if (status === "ACTIVE") return "warning";
  if (status === "FULFILLED") return "success";
  return "muted";
}

/** Job statuses that keep the statement-run banner polling. */
export function isJobActive(status: string | null | undefined): boolean {
  return status === "QUEUED" || status === "RUNNING";
}
