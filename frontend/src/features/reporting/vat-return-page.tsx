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
import { plainCase, sentenceCase } from "@/lib/wording";

export interface VatReturnSearch {
  fromDate: string;
  toDate: string;
}

const BOX_LABELS: { key: keyof VatBoxes; label: string }[] = [
  { key: "box1", label: "Box 1 — output VAT on sales" },
  { key: "box2", label: "Box 2 — VAT on EC acquisitions" },
  { key: "box3", label: "Box 3 — total VAT due" },
  { key: "box4", label: "Box 4 — input VAT on purchases" },
  { key: "box5", label: "Box 5" },
  { key: "box6", label: "Box 6 — net sales value" },
  { key: "box7", label: "Box 7 — net purchases value" },
  { key: "box8", label: "Box 8 — EC supplies value" },
  { key: "box9", label: "Box 9 — EC acquisitions value" },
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

  const query = useQuery(
    vatReturnQueryOptions({
      fromDate: search.fromDate || undefined,
      toDate: search.toDate || undefined,
    }),
  );
  const data = query.data;

  const apply = () =>
    onSearchChange({ fromDate: fromInput, toDate: toInput });
  const reset = () => {
    setFromInput("");
    setToInput("");
    onSearchChange({ fromDate: "", toDate: "" });
  };

  const breakdown: { label: string; value: string }[] = data
    ? [
        { label: "Sales output VAT", value: data.sales_output_vat },
        { label: "Credit note output VAT", value: data.credit_note_output_vat },
        { label: "Purchase input VAT", value: data.purchase_input_vat },
        { label: "Debit note input VAT", value: data.debit_note_input_vat },
        { label: "Box 6 net, raw", value: data.box6_net_raw },
        { label: "Box 7 net, raw", value: data.box7_net_raw },
      ]
    : [];

  return (
    <ReportShell
      title="VAT return"
      subtitle={
        data
          ? `${formatDate(data.from_date)} to ${formatDate(data.to_date)} · Filing due ${formatDate(data.due_date)}`
          : "Defaults to the current fiscal period"
      }
      printSummary={
        data
          ? `${formatDate(data.from_date)} to ${formatDate(data.to_date)} · Due ${formatDate(data.due_date)} · Box 5 ${plainCase(data.box5_label, false)}`
          : "Loading"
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
        <Panel aria-label="VAT return parameters">
          <form
            className="filter-bar"
            aria-label="VAT return parameters"
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <DateField
              id="vat-from"
              label="From"
              value={fromInput}
              onChange={setFromInput}
            />
            <DateField
              id="vat-to"
              label="To"
              value={toInput}
              onChange={setToInput}
            />
            <ParamActions onReset={reset} />
            {canExport ? (
              <span className="cell-sub">
                The CSV export below carries the same period, due date,
                boxes 1–9 and breakdown for the accountant.
              </span>
            ) : null}
          </form>
        </Panel>
      }
    >
      {query.isPending ? (
        <ReportLoading label="Reading posted sales and purchase invoices." />
      ) : query.isError ? (
        <Panel aria-labelledby="vat-error-title">
          <PanelHead title="VAT return" id="vat-error-title" meta="Error" />
          <ReportError
            error={query.error}
            fallback="The VAT return could not be loaded."
            onRetry={() => void query.refetch()}
          />
        </Panel>
      ) : data ? (
        <>
          <Panel aria-labelledby="vat-boxes-title">
            <PanelHead
              title="VAT return boxes"
              id="vat-boxes-title"
              meta={`Due ${formatDate(data.due_date)}`}
              actions={
                data.is_repayment ? (
                  <StatusPill tone="warning">Repayment</StatusPill>
                ) : (
                  <StatusPill tone="default">Payable</StatusPill>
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
                          ? `Box 5 — ${plainCase(data.box5_label, false)}`
                          : box.label}
                      </span>
                      <span className="vat-box-value">
                        {formatMoneyGBP(data[box.key])}
                      </span>
                      {isBox5 && data.is_repayment ? (
                        <span className="cell-sub">Repayment due to you</span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <div className="form-actions">
                <span className="cell-sub" data-testid="vat-due-date">
                  Filing due date: {formatDate(data.due_date)}
                </span>
                <span className="cell-sub" data-testid="vat-period">
                  Period: {formatDate(data.from_date)} to{" "}
                  {formatDate(data.to_date)}
                </span>
                <span className="cell-sub" data-testid="vat-box5-label">
                  Box 5: {sentenceCase(data.box5_label)}
                </span>
              </div>
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="vat-breakdown-title">
            <PanelHead
              title="Figures behind the boxes"
              id="vat-breakdown-title"
              meta="Breakdown"
            />
            <div className="table-scroll">
              <table className="data-table" data-testid="vat-breakdown">
                <caption className="sr-only">
                  VAT breakdown figures behind boxes 1, 4, 6 and 7.
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Description</th>
                    <th scope="col" className="num">Amount</th>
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
                  Print
                </Button>
                <span className="cell-sub">
                  No HMRC submission in V1 — export the CSV for the
                  accountant or bridging software.
                </span>
              </div>
            </PanelBody>
          </Panel>
        </>
      ) : null}
    </ReportShell>
  );
}
