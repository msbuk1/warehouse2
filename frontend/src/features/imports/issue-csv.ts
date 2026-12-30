import { formatCellValue, issuesOf, type LoadSessionFile } from "./api";

// not a label: CSV column names and file name parts for the download.
const ISSUE_HEADERS =
  "kind,severity,stage,source_row,field,before,after,message,target_entity".split(
    ",",
  );

/** Match DL-02: ignore leading whitespace and controls when checking the first
 * meaningful character, then prefix formula-like user text with an apostrophe. */
function spreadsheetSafe(text: string): string {
  const firstMeaningful = text.search(/[^\s\p{Cc}]/u);
  if (firstMeaningful < 0) return text;
  const first = text[firstMeaningful];
  return first && ["=", "+", "-", "@"].includes(first) ? `'${text}` : text;
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const genuineNumber = typeof value === "number" && Number.isFinite(value);
  const text = genuineNumber ? String(value) : formatCellValue(value);
  const safe = genuineNumber ? text : spreadsheetSafe(text);
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function issuesCsv(file: LoadSessionFile): string {
  const rows = issuesOf(file).map((issue) =>
    [
      issue.kind,
      issue.severity,
      issue.stage,
      issue.source_row,
      issue.field,
      issue.before,
      issue.after,
      issue.message,
      issue.target_entity,
    ],
  );
  return [ISSUE_HEADERS, ...rows]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");
}

function issuesFileName(file: LoadSessionFile): string {
  const base = file.file_name
    .replace(/\.csv$/i, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  // not a label: a generated file name for the download.
  return `${base || "load-file"}-issues-r${file.revision}.csv`;
}

/** Create a short-lived local download. No pre-commit HTTP endpoint exists. */
export function downloadIssuesCsv(file: LoadSessionFile): void {
  const blob = new Blob([issuesCsv(file)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = issuesFileName(file);
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
