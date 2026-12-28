import type { RecordType } from "./api";
import { sentenceCase } from "@/lib/wording";

/** Same stamp shape the master-data form pages use for created/updated. */
export function formatStamp(value: string | undefined): string {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toISOString().replace("T", " ").slice(0, 16);
}

export function formatByteSize(byteSize: number): string {
  if (byteSize < 1024) {
    return `${byteSize} B`;
  }
  if (byteSize < 1024 * 1024) {
    return `${(byteSize / 1024).toFixed(1)} KB`;
  }
  return `${(byteSize / (1024 * 1024)).toFixed(1)} MB`;
}

export function recordTypeLabel(recordType: RecordType | string): string {
  return sentenceCase(recordType.toUpperCase());
}

export function recordLabel(recordType: RecordType | string, recordId: string): string {
  return `${recordTypeLabel(recordType)} · ${recordId.slice(0, 8)}`;
}

export function fileTypeLabel(mimeType: string, filename: string): string {
  const extension = filename.split(".").pop();
  if (mimeType) {
    return extension ? `${mimeType} · .${extension}` : mimeType;
  }
  return extension ? `.${extension}` : "—";
}
