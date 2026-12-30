import { sessionCanCommit } from "./import-words";
import type { LoadSession, LoadSessionFile } from "./api";

export const LOAD_STEPS = [
  "template",
  "upload",
  "validate",
  "fix",
  "commit",
] as const;

export type LoadStep = (typeof LOAD_STEPS)[number];

export interface LoadDerivation {
  step: LoadStep;
  fileId: string | null;
}

export function liveFiles(session: LoadSession | null): LoadSessionFile[] {
  return (session?.files ?? [])
    .filter((file) => file.status !== "DISCARDED")
    .slice()
    .sort((a, b) => a.position - b.position);
}

export function fileHasActionableIssues(file: LoadSessionFile): boolean {
  return file.error_count > 0 || file.warning_count > 0;
}

export function allFilesCommitted(files: LoadSessionFile[]): boolean {
  return files.length > 0 && files.every((file) => file.status === "COMMITTED");
}

/** Resume at the first real work item, while keeping completed batches visible. */
export function deriveLoadStep(session: LoadSession | null): LoadDerivation {
  if (!session) return { step: "template", fileId: null };
  const files = liveFiles(session);
  if (files.length === 0) return { step: "upload", fileId: null };
  if (allFilesCommitted(files)) {
    return { step: "commit", fileId: files.at(-1)?.id ?? null };
  }

  const failed = files.find((file) => file.status === "FAILED");
  if (failed) return { step: "fix", fileId: failed.id };

  const waiting = files.find((file) =>
    ["UPLOADED", "PROFILED", "VALIDATING"].includes(file.status),
  );
  if (waiting) return { step: "validate", fileId: waiting.id };

  const review = files.find(
    (file) => file.status === "VALIDATED" && fileHasActionableIssues(file),
  );
  if (review) return { step: "fix", fileId: review.id };

  if (sessionCanCommit(files)) {
    const selected = files.find((file) => file.status === "VALIDATED") ?? files[0];
    return { step: "commit", fileId: selected?.id ?? null };
  }

  const fallback = files.find((file) => file.status !== "COMMITTED") ?? files[0];
  return { step: "validate", fileId: fallback?.id ?? null };
}

export function stepIndex(step: LoadStep): number {
  return LOAD_STEPS.indexOf(step);
}

/** A step can be visited once the workflow has reached it. That allows
 * going back to earlier steps and returning to later ones, but never
 * skipping ahead of the work: commit is reachable only once every file
 * is validated, for example. */
export function canVisitStep(
  target: LoadStep,
  files: LoadSessionFile[],
): boolean {
  switch (target) {
    case "template":
    case "upload":
      return true;
    case "validate":
      return files.length > 0;
    case "fix":
      return files.some((file) =>
        ["VALIDATED", "FAILED", "COMMITTED"].includes(file.status),
      );
    case "commit":
      return sessionCanCommit(files);
  }
}
