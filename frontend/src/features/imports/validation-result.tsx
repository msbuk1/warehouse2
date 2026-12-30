import { t, tn } from "@/lib/labels";

import { cleanlinessOf, type LoadSessionFile } from "./api";
import { Notice } from "./notice";

export interface CleanlinessFactsProps {
  file: LoadSessionFile;
}

/** Cleanliness score with its counts (DL-04). Guidance only; never blocks. */
export function CleanlinessFacts({ file }: CleanlinessFactsProps) {
  const cleanliness = cleanlinessOf(file);
  if (Object.keys(cleanliness).length === 0) return null;
  const scoreText =
    cleanliness.score === null || cleanliness.score === undefined
      ? t("imports.cleanliness-not-available", "Not available")
      : `${cleanliness.score}%`;

  return (
    <>
      <h3>{t("imports.cleanliness-heading", "Cleanliness")}</h3>
      <dl className="kv">
        <dt>{t("imports.cleanliness-score", "Score")}</dt>
        <dd data-testid="import-cleanliness-score">{scoreText}</dd>
      </dl>
      <dl className="kv">
        <dt>{t("imports.cleanliness-missing", "Missing cells")}</dt>
        <dd>{cleanliness.missing ?? 0}</dd>
      </dl>
      <dl className="kv">
        <dt>{t("imports.cleanliness-invalid", "Invalid cells")}</dt>
        <dd>{cleanliness.invalid ?? 0}</dd>
      </dl>
      <dl className="kv">
        <dt>{t("imports.cleanliness-inconsistent", "Inconsistent cells")}</dt>
        <dd>{cleanliness.inconsistent ?? 0}</dd>
      </dl>
      <dl className="kv">
        <dt>{t("imports.cleanliness-scored", "Scored cells")}</dt>
        <dd>{cleanliness.scored_cell_count ?? 0}</dd>
      </dl>
      <p className="cell-sub">
        {t(
          "imports.cleanliness-hint",
          "The score is for guidance only. It never blocks a load.",
        )}
      </p>
    </>
  );
}

export interface ValidationResultProps {
  file: LoadSessionFile;
}

/** The positive feedback after a successful validation: real row counts and
 * the cleanliness score with its counts. Shown on Validate and Commit. */
export function ValidationResult({ file }: ValidationResultProps) {
  return (
    <div className="imports-stack">
      <Notice
        tone="success"
        title={t("imports.file-is-valid", "File is valid")}
        testId="import-validation-success"
      >
        <p>
          {tn("imports.valid-rows-ready", file.valid_row_count, {
            one: "{count} valid row ready to load",
            other: "{count} valid rows ready to load",
          })}
        </p>
      </Notice>
      <dl className="kv">
        <dt>{t("imports.file-valid-rows", "Valid rows")}</dt>
        <dd>{file.valid_row_count}</dd>
      </dl>
      <dl className="kv">
        <dt>
          {tn("imports.error-count", file.error_count, {
            one: "Error",
            other: "Errors",
          })}
        </dt>
        <dd>{file.error_count}</dd>
      </dl>
      <dl className="kv">
        <dt>
          {tn("imports.warning-count", file.warning_count, {
            one: "Warning",
            other: "Warnings",
          })}
        </dt>
        <dd>{file.warning_count}</dd>
      </dl>
      <dl className="kv">
        <dt>{t("imports.file-skipped-rows", "Skipped rows")}</dt>
        <dd>{file.skip_count}</dd>
      </dl>
      <CleanlinessFacts file={file} />
    </div>
  );
}
