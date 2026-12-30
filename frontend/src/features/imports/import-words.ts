import type { StatusPillTone } from "@/components/ui/status-pill";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export function fileStatusWord(status: string): string {
  switch (status) {
    case "UPLOADED":
      return t("imports.status-uploaded", "Uploaded");
    case "PROFILED":
      return t("imports.status-profiled", "Profiled");
    case "VALIDATED":
      return t("imports.status-validated", "Validated");
    case "VALIDATING":
      return t("imports.status-validating", "Validating");
    case "FAILED":
      return t("imports.status-failed", "Failed");
    case "COMMITTED":
      return t("imports.status-committed", "Committed");
    case "DISCARDED":
      return t("imports.status-discarded", "Discarded");
    default:
      return sentenceCase(status);
  }
}

export function fileStatusTone(status: string): StatusPillTone {
  switch (status) {
    case "VALIDATED":
    case "COMMITTED":
      return "success";
    case "FAILED":
      return "danger";
    case "VALIDATING":
    case "UPLOADED":
      return "warning";
    case "DISCARDED":
      return "muted";
    default:
      return "default";
  }
}

export function batchStatusTone(status: string): StatusPillTone {
  switch (status) {
    case "COMMITTED":
      return "success";
    case "FAILED":
      return "danger";
    case "VALIDATING":
    case "QUEUED":
      return "warning";
    default:
      return "default";
  }
}

export function operationWord(operation: string | undefined): string {
  switch (operation) {
    case "create":
      return t("imports.operation-create", "Create");
    case "update":
      return t("imports.operation-update", "Update");
    case "skip":
      return t("imports.operation-skip", "Skip");
    default:
      return sentenceCase(operation ?? "");
  }
}

export function operationTone(operation: string | undefined): StatusPillTone {
  switch (operation) {
    case "create":
      return "default";
    case "update":
      return "success";
    case "skip":
      return "muted";
    default:
      return "default";
  }
}

/** Commit needs every live file validated at its current revision. */
export function sessionCanCommit(files: { status: string }[]): boolean {
  const active = files.filter((file) => file.status !== "DISCARDED");
  if (active.length === 0) return false;
  return active.every(
    (file) => file.status === "VALIDATED" || file.status === "COMMITTED",
  );
}
