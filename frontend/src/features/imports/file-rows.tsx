import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import { t } from "@/lib/labels";

import type { ImportDefinition, LoadSessionFile } from "./api";
import { fileStatusTone, fileStatusWord } from "./import-words";

export interface LoadFileRowsProps {
  files: LoadSessionFile[];
  definitions: ImportDefinition[];
  onDiscard?: (file: LoadSessionFile) => void;
  discardBusy?: boolean;
}

/** Name, revision and status for each file in the load, in load order. */
export function LoadFileRows({
  files,
  definitions,
  onDiscard,
  discardBusy = false,
}: LoadFileRowsProps) {
  return (
    <ol
      className="imports-session-files"
      aria-label={t("imports.load-files", "Files in this load")}
    >
      {files.map((file) => {
        const definition = definitions.find(
          (item) => item.key === file.definition_key,
        );
        return (
          <li key={file.id}>
            <span className="imports-file-name">{file.file_name}</span>
            <span className="cell-sub">
              {definition?.label ?? file.definition_key}
            </span>
            <span className="imports-file-revision">
              {t("imports.file-revision", "Revision {revision}", {
                revision: file.revision,
              })}
            </span>
            <StatusPill tone={fileStatusTone(file.status)}>
              {fileStatusWord(file.status)}
            </StatusPill>
            {onDiscard &&
            file.status !== "COMMITTED" &&
            file.status !== "DISCARDED" ? (
              <span className="imports-file-actions">
                <Button
                  size="sm"
                  variant="danger"
                  disabled={discardBusy}
                  aria-label={t("imports.discard-file-named", "Discard file {name}", {
                    name: file.file_name,
                  })}
                  onClick={() => onDiscard(file)}
                >
                  <X aria-hidden="true" data-icon="inline-start" />
                  {t("imports.discard-file", "Discard file")}
                </Button>
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
