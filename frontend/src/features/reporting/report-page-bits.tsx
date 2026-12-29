import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/empty-state";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t } from "@/lib/labels";

export interface ReportSearchProps<Search> {
  search: Search;
  onSearchChange: (next: Search) => void;
  canExport: boolean;
}

export function ReportLoading({ label }: { label: string }) {
  return (
    <div className="empty-state" role="status">
      <strong>{t("reporting.loading-report", "Loading report")}</strong>
      {label}
    </div>
  );
}

export function ReportError({
  error,
  fallback,
  onRetry,
}: {
  error: unknown;
  fallback: string;
  onRetry: () => void;
}) {
  return (
    <div className="panel-body">
      <div className="error-state" role="alert">
        {apiErrorMessage(error, fallback)}
      </div>
      <div className="form-actions">
        <Button onClick={() => void onRetry()}>{t("common.action-retry", "Retry")}</Button>
      </div>
    </div>
  );
}

export interface DateFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** True when the field has a validation error (adds aria-invalid). */
  invalid?: boolean;
  /** Id of the message element that describes the error. */
  describedBy?: string;
}

export function DateField({
  id,
  label,
  value,
  onChange,
  invalid,
  describedBy,
}: DateFieldProps) {
  return (
    <div className="filter-field">
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        type="date"
        value={value}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

export interface ToggleFieldProps {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function ToggleField({
  id,
  label,
  checked,
  onChange,
}: ToggleFieldProps) {
  return (
    <div className="filter-field">
      <span className="mini-label" id={`${id}-label`}>
        {label}
      </span>
      <label
        className="check-control"
        htmlFor={id}
        aria-labelledby={`${id}-label`}
      >
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>{checked ? t("common.on", "On") : t("common.off", "Off")}</span>
      </label>
    </div>
  );
}

export interface NumberFieldProps {
  id: string;
  label: string;
  value: string;
  min?: number;
  placeholder?: string;
  onChange: (value: string) => void;
}

export function NumberField({
  id,
  label,
  value,
  min,
  placeholder,
  onChange,
}: NumberFieldProps) {
  return (
    <div className="filter-field">
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        type="number"
        min={min}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

/** APPLY/RUN + RESET actions closing a report parameter form. */
export function ParamActions({
  onReset,
  runLabel = t("common.run", "Run"),
}: {
  onReset: () => void;
  runLabel?: string;
}) {
  return (
    <div className="filter-actions">
      <Button type="submit" variant="primary">
        {runLabel}
      </Button>
      <Button type="button" onClick={onReset}>
        {t("common.action-reset", "Reset")}
      </Button>
    </div>
  );
}

/** Account drill used by the GL reports (account detail, prefilled). */
export function AccountDrill({
  accountId,
  accountCode,
  accountName,
  filled,
}: {
  accountId: string | null;
  accountCode: string | null;
  accountName: ReactNode;
  filled?: {
    from?: string;
    to?: string;
    asAt?: string;
  };
}) {
  if (!accountId) {
    return (
      <>
        {accountCode ? <span className="sku">{accountCode}</span> : null}{" "}
        {accountName}
      </>
    );
  }
  const search: Record<string, string> = {};
  if (filled?.from) search.from = filled.from;
  if (filled?.to) search.to = filled.to;
  if (filled?.asAt) search.as_at = filled.asAt;
  return (
    <>
      {accountCode ? <span className="sku">{accountCode}</span> : null}{" "}
      <Link
        className="row-link"
        to="/finance/accounts/$accountId"
        params={{ accountId }}
        search={search}
      >
        {accountName}
      </Link>
    </>
  );
}

export function SemanticsNote({ children }: { children: ReactNode }) {
  return (
    <div className="panel-body">
      <p className="page-sub">{children}</p>
    </div>
  );
}

export function ReportEmpty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <EmptyState title={title}>{children}</EmptyState>
  );
}
