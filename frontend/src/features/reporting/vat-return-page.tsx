import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { formatDate, formatMoneyGBP } from "@/features/ledger/format";
import { cleanExportParams } from "./format";
import {
  DateField,
  ParamActions,
  ReportError,
  ReportLoading,
  type ReportSearchProps,
} from "./report-page-bits";
import { ReportShell } from "./report-shell";
import { vatReturnQueryOptions } from "./queries";
import { t } from "@/lib/labels";
import { plainCase, sentenceCase } from "@/lib/wording";

export interface VatReturnSearch {
  fromDate: string;
  toDate: string;
}

const DATE_RANGE_ERROR = t("reporting.from-date-must-be-on-or-before", "From date must be on or before to date.");

const BOX_LABELS: { key: keyof VatBoxes; label: string }[] = [
  { key: "box1", label: t("reporting.box-1-output-vat-on-sales", "Box 1 — output VAT on sales") },
  { key: "box2", label: t("reporting.box-2-vat-on-ec-acquisitions", "Box 2 — VAT on EC acquisitions") },
  { key: "box3", label: t("reporting.box-3-total-vat-due", "Box 3 — total VAT due") },
  { key: "box4", label: t("reporting.box-4-input-vat-on-purchases", "Box 4 — input VAT on purchases") },
  { key: "box5", label: t("reporting.box-5", "Box 5") },
  { key: "box6", label: t("reporting.box-6-net-sales-value", "Box 6 — net sales value") },
  { key: "box7", label: t("reporting.box-7-net-purchases-value", "Box 7 — net purchases value") },
  { key: "box8", label: t("reporting.box-8-ec-supplies-value", "Box 8 — EC supplies value") },
  { key: "box9", label: t("reporting.box-9-ec-acquisitions-value", "Box 9 — EC acquisitions value") },
];

type VatBoxes = Pick<
  import("./api").VatReturnOut,
  "box1" | "box2" | "box3" | "box4" | "box5" | "box6" | "box7" | "box8" | "box9"
>;

export function VatReturnPage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<VatReturnSearch>) {
  const [fromInput, setFromInput] = useState(search.fromDate);
  const [toInput, setToInput] = useState(search.toDate);
  const [dateError, setDateError] = useState<string | null>(null);

  const query = useQuery(
    vatReturnQueryOptions({
      fromDate: search.fromDate || undefined,
      toDate: search.toDate || undefined,
    }),
  );
  const data = query.data;

  const apply = () => {
    if (fromInput && toInput && fromInput > toInput) {
      setDateError(DATE_RANGE_ERROR);
      return;
    }
    setDateError(null);
    onSearchChange({ fromDate: fromInput, toDate: toInput });
  };
  const reset = () => {
    setDateError(null);
    setFromInput("");
    setToInput("");
    onSearchChange({ fromDate: "", toDate: "" });
  };

  const breakdown: { label: string; value: string }[] = data
    ? [
        { label: t("reporting.sales-output-vat", "Sales output VAT"), value: data.sales_output_vat },
        { label: t("reporting.credit-note-output-vat", "Credit note output VAT"), value: data.credit_note_output_vat },
        { label: t("reporting.purchase-input-vat", "Purchase input VAT"), value: data.purchase_input_vat },
        { label: t("reporting.debit-note-input-vat", "Debit note input VAT"), value: data.debit_note_input_vat },
        { label: t("reporting.box-6-net-raw", "Box 6 net, raw"), value: data.box6_net_raw },
        { label: t("reporting.box-7-net-raw", "Box 7 net, raw"), value: data.box7_net_raw },
      ]
    : [];

  return (
    <ReportShell
      title={t("reporting.vat-return", "VAT return")}
      subtitle={
        data
          ? t(
            "reporting.from-date-to-to-date-filing-due-due-date",
            "{fromDate} to {toDate} · Filing due {dueDate}",
            { fromDate: formatDate(data.from_date), toDate: formatDate(data.to_date), dueDate: formatDate(data.due_date) },
          )
          : t("reporting.defaults-to-the-current-fiscal-period", "Defaults to the current fiscal period")
      }
      printSummary={
        data
          ? t(
            "reporting.from-date-to-to-date-due-due-date-box-5",
            "{fromDate} to {toDate} · Due {dueDate} · Box 5 {box5Label}",
            { fromDate: formatDate(data.from_date), toDate: formatDate(data.to_date), dueDate: formatDate(data.due_date), box5Label: plainCase(data.box5_label, false) },
          )
          : t("common.loading", "Loading")
      }
      exportRequest={
        canExport
          ? {
              reportKey: "vat_return",
              params: cleanExportParams({
                from: data?.from_date ?? search.fromDate,
                to: data?.to_date ?? search.toDate,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label={t("reporting.vat-return-parameters", "VAT return parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.vat-return-parameters", "VAT return parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="vat-from"
              label={t("common.from", "From")}
              value={fromInput}
              onChange={setFromInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "vat-date-error" : undefined}
            />
            <DateField
              id="vat-to"
              label={t("common.to", "To")}
              value={toInput}
              onChange={setToInput}
              invalid={Boolean(dateError)}
              describedBy={dateError ? "vat-date-error" : undefined}
            />
            <ParamActions onReset={reset} />
            {canExport ? (
              <span className="cell-sub">
                {t(
                  "reporting.the-csv-export-below-carries-the-same",
                  "The CSV export below carries the same period, due date, boxes 1–9 and breakdown for the accountant.",
                )}
              </span>
            ) : null}
          </form>
          {dateError ? (
            <PanelBody>
              <div
                className="error-state"
                id="vat-date-error"
                role="alert"
                data-testid="vat-date-error"
              >
                {dateError}
              </div>
            </PanelBody>
          ) : null}
        </Panel>
      }
    >
      {query.isPending ? (
        <ReportLoading label={t(
          "reporting.reading-posted-sales-and-purchase-invoices",
          "Reading posted sales and purchase invoices.",
        )} />
      ) : query.isError ? (
        <Panel aria-labelledby="vat-error-title">
          <PanelHead title={t("reporting.vat-return", "VAT return")} id="vat-error-title" meta={t("common.error", "Error")} />
          <ReportError
            error={query.error}
            fallback={t("reporting.the-vat-return-could-not-be-loaded", "The VAT return could not be loaded.")}
            onRetry={() => void query.refetch()}
          />
        </Panel>
      ) : data ? (
        <>
          <Panel aria-labelledby="vat-boxes-title">
            <PanelHead
              title={t("reporting.vat-return-boxes", "VAT return boxes")}
              id="vat-boxes-title"
              meta={t("reporting.due-due-date", "Due {dueDate}", { dueDate: formatDate(data.due_date) })}
              actions={
                data.is_repayment ? (
                  <StatusPill tone="warning">{t("reporting.repayment", "Repayment")}</StatusPill>
                ) : (
                  <StatusPill tone="default">{t("reporting.payable", "Payable")}</StatusPill>
                )
              }
            />
            <PanelBody>
              <div className="vat-boxes" data-testid="vat-boxes">
                {BOX_LABELS.map((box) => {
                  const isBox5 = box.key === "box5";
                  return (
                    <div
                      className="vat-box"
                      key={box.key}
                      data-testid={`vat-${box.key}`}
                    >
                      <span className="doc-meta-label">
                        {isBox5
                          ? t(
                            "reporting.box-5-box5label",
                            "Box 5 — {box5Label}",
                            { box5Label: plainCase(data.box5_label, false) },
                          )
                          : box.label}
                      </span>
                      <span className="vat-box-value">
                        {formatMoneyGBP(data[box.key])}
                      </span>
                      {isBox5 && data.is_repayment ? (
                        <span className="cell-sub">{t("reporting.repayment-due-to-you", "Repayment due to you")}</span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <div className="form-actions">
                <span className="cell-sub" data-testid="vat-due-date">
                  {t(
                    "reporting.filing-due-date-due-date",
                    "Filing due date: {dueDate}",
                    { dueDate: formatDate(data.due_date) },
                  )}
                </span>
                <span className="cell-sub" data-testid="vat-period">
                  {t(
                    "reporting.period-from-date-to-to-date",
                    "Period: {fromDate} to {toDate}",
                    { fromDate: formatDate(data.from_date), toDate: formatDate(data.to_date) },
                  )}
                </span>
                <span className="cell-sub" data-testid="vat-box5-label">
                  {t(
                    "reporting.box-5-box5label-2",
                    "Box 5: {box5Label}",
                    { box5Label: sentenceCase(data.box5_label) },
                  )}
                </span>
              </div>
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="vat-breakdown-title">
            <PanelHead
              title={t("reporting.figures-behind-the-boxes", "Figures behind the boxes")}
              id="vat-breakdown-title"
              meta={t("reporting.breakdown", "Breakdown")}
            />
            <div className="table-scroll">
              <table className="data-table" data-testid="vat-breakdown">
                <caption className="sr-only">
                  {t(
                    "reporting.vat-breakdown-figures-behind-boxes-1-4",
                    "VAT breakdown figures behind boxes 1, 4, 6 and 7.",
                  )}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{t("common.description", "Description")}</th>
                    <th scope="col" className="num">{t("common.amount", "Amount")}</th>
                  </tr>
                </thead>
                <tbody>
                  {breakdown.map((row) => (
                    <tr key={row.label}>
                      <td>{row.label}</td>
                      <td className="num">{formatMoneyGBP(row.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PanelBody>
              <div className="form-actions">
                <Button onClick={() => window.print()} data-testid="vat-print-button">
                  {t("common.action-print", "Print")}
                </Button>
                <span className="cell-sub">
                  {t(
                    "reporting.no-hmrc-submission-in-v1-export-the",
                    "No HMRC submission in V1 — export the CSV for the accountant or bridging software.",
                  )}
                </span>
              </div>
            </PanelBody>
          </Panel>
        </>
      ) : null}
    </ReportShell>
  );
}
