import type { ReactNode } from "react";

import { EmptyState } from "@/components/ui/empty-state";
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill";
import { formatMoneyGBP } from "@/features/ledger/format";
import type { GlRowBase } from "./api";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface TotalsStripItem {
  label: string;
  value: ReactNode;
  testId?: string;
}

/** Full-set totals as a meta grid above the results table. */
export function TotalsStrip({ items }: { items: TotalsStripItem[] }) {
  return (
    <div className="doc-meta-grid" data-testid="report-totals-strip">
      {items.map((item) => (
        <div className="doc-meta-cell" key={item.label}>
          <span className="doc-meta-label">{item.label}</span>
          <span
            className="doc-meta-value"
            {...(item.testId ? { "data-testid": item.testId } : {})}
          >
            {item.value}
          </span>
        </div>
      ))}
    </div>
  );
}

export type GlRowKind = "DETAIL" | "SUBTOTAL" | "SECTION_TOTAL" | "COMPUTED";

const ROW_KIND_LABEL: Record<string, string> = {
  SUBTOTAL: t("common.subtotal", "Subtotal"),
  SECTION_TOTAL: t("reporting.section-total", "Section total"),
  COMPUTED: t("reporting.computed", "Computed"),
};

const ROW_KIND_TONE: Record<string, StatusPillTone> = {
  SUBTOTAL: "muted",
  SECTION_TOTAL: "default",
  COMPUTED: "warning",
};

export interface GlAmountColumn<Row> {
  key: string;
  header: ReactNode;
  /** Decimal string rendered as GBP; null renders an em dash. */
  value: (row: Row) => string | null;
  /** Blank instead of £0.00 on an exact zero (trial-balance Dr/Cr). */
  blankZero?: boolean;
  /** Replaces the money text, for a percentage or a word. */
  render?: (row: Row) => ReactNode;
}

export interface GlTreeTableProps<Row extends GlRowBase> {
  rows: Row[];
  columns: GlAmountColumn<Row>[];
  caption: string;
  renderAccount: (row: Row) => ReactNode;
  emptyTitle?: string;
  emptyMessage?: ReactNode;
  testId?: string;
}

/**
 * GL report tree table: account names indent by depth, and
 * SUBTOTAL / SECTION_TOTAL / COMPUTED rows carry a weight ramp plus a
 * pill label so the kind never relies on colour alone.
 */
export function GlTreeTable<Row extends GlRowBase>({
  rows,
  columns,
  caption,
  renderAccount,
  emptyTitle = t("reporting.no-data-for-period", "No data for period"),
  emptyMessage = t("reporting.no-data-for-the-current-parameters", "No data for the current parameters."),
  testId = "report-gl-table",
}: GlTreeTableProps<Row>) {
  return (
    <div className="table-scroll">
      <table className="data-table" data-testid={testId}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{t("common.account", "Account")}</th>
            <th scope="col">{t("common.section", "Section")}</th>
            {columns.map((column) => (
              <th key={column.key} scope="col" className="num">
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr className="empty-row">
              <td colSpan={2 + columns.length}>
                <EmptyState title={emptyTitle}>{emptyMessage}</EmptyState>
              </td>
            </tr>
          ) : (
            rows.map((row, index) => {
              const kindLabel = ROW_KIND_LABEL[row.row_kind];
              return (
                <tr
                  key={`${row.account_id ?? row.account_name}-${row.dimension_value_id ?? ""}-${index}`}
                  className={`gl-row-${row.row_kind.toLowerCase()}`}
                  data-testid={`report-row-${index}`}
                >
                  <td>
                    <span style={{ paddingLeft: `${row.depth * 18}px` }}>
                      {renderAccount(row)}
                      {row.dimension_bucket_label ? (
                        <>
                          {" "}
                          <span className="cell-sub">
                            {row.dimension_bucket_label}
                          </span>
                        </>
                      ) : null}
                      {kindLabel ? (
                        <>
                          {" "}
                          <span className="row-flags">
                            <StatusPill tone={ROW_KIND_TONE[row.row_kind] ?? "muted"}>
                              {kindLabel}
                            </StatusPill>
                          </span>
                        </>
                      ) : null}
                    </span>
                  </td>
                  <td>{row.section ? sentenceCase(row.section) : "—"}</td>
                  {columns.map((column) => {
                    if (column.render) {
                      return (
                        <td key={column.key} className="num">
                          {column.render(row)}
                        </td>
                      );
                    }
                    const raw = column.value(row);
                    const formatted =
                      raw === null ? "—" : formatMoneyGBP(raw);
                    return (
                      <td key={column.key} className="num">
                        {column.blankZero && formatted === "£0.00" ? "" : formatted}
                      </td>
                    );
                  })}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
