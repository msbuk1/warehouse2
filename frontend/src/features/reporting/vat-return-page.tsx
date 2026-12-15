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

export interface VatReturnSearch {
  fromDate: string;
  toDate: string;
}

const BOX_LABELS: { key: keyof VatBoxes; label: string }[] = [
  { key: "box1", label: "BOX 1 — OUTPUT VAT ON SALES" },
  { key: "box2", label: "BOX 2 — VAT ON EC ACQUISITIONS" },
  { key: "box3", label: "BOX 3 — TOTAL VAT DUE" },
  { key: "box4", label: "BOX 4 — INPUT VAT ON PURCHASES" },
  { key: "box5", label: "BOX 5" },
  { key: "box6", label: "BOX 6 — NET SALES VALUE" },
  { key: "box7", label: "BOX 7 — NET PURCHASES VALUE" },
  { key: "box8", label: "BOX 8 — EC SUPPLIES VALUE" },
  { key: "box9", label: "BOX 9 — EC ACQUISITIONS VALUE" },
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
        { label: "SALES OUTPUT VAT", value: data.sales_output_vat },
        { label: "CREDIT NOTE OUTPUT VAT", value: data.credit_note_output_vat },
        { label: "PURCHASE INPUT VAT", value: data.purchase_input_vat },
        { label: "DEBIT NOTE INPUT VAT", value: data.debit_note_input_vat },
        { label: "BOX 6 NET (RAW)", value: data.box6_net_raw },
        { label: "BOX 7 NET (RAW)", value: data.box7_net_raw },
      ]
    : [];

  return (
    <ReportShell
      title="VAT RETURN"
      subtitle={
        data
          ? `${formatDate(data.from_date)} TO ${formatDate(data.to_date)} · FILING DUE ${formatDate(data.due_date)}`
          : "DEFAULTS TO THE CURRENT FISCAL PERIOD"
      }
      printSummary={
        data
          ? `${formatDate(data.from_date)} TO ${formatDate(data.to_date)} · DUE ${formatDate(data.due_date)} · BOX 5 ${data.box5_label}`
          : "LOADING"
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
              label="FROM"
              value={fromInput}
              onChange={setFromInput}
            />
            <DateField
              id="vat-to"
              label="TO"
              value={toInput}
              onChange={setToInput}
            />
            <ParamActions onReset={reset} />
            {canExport ? (
              <span className="cell-sub">
                THE CSV EXPORT BELOW CARRIES THE SAME PERIOD, DUE DATE,
                BOXES 1–9 AND BREAKDOWN FOR THE ACCOUNTANT.
              </span>
            ) : null}
          </form>
        </Panel>
      }
    >
      {query.isPending ? (
        <ReportLoading label="READING POSTED SALES AND PURCHASE INVOICES." />
      ) : query.isError ? (
        <Panel aria-labelledby="vat-error-title">
          <PanelHead title="VAT RETURN" id="vat-error-title" meta="ERROR" />
          <ReportError
            error={query.error}
            fallback="THE VAT RETURN COULD NOT BE LOADED."
            onRetry={() => void query.refetch()}
          />
        </Panel>
      ) : data ? (
        <>
          <Panel aria-labelledby="vat-boxes-title">
            <PanelHead
              title="VAT RETURN BOXES"
              id="vat-boxes-title"
              meta={`DUE ${formatDate(data.due_date)}`}
              actions={
                data.is_repayment ? (
                  <StatusPill tone="warning">REPAYMENT</StatusPill>
                ) : (
                  <StatusPill tone="default">PAYABLE</StatusPill>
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
                          ? `BOX 5 — ${data.box5_label}${
                              data.is_repayment ? " (REPAYMENT)" : ""
                            }`
                          : box.label}
                      </span>
                      <span className="vat-box-value">
                        {formatMoneyGBP(data[box.key])}
                      </span>
                      {isBox5 && data.is_repayment ? (
                        <span className="cell-sub">REPAYMENT DUE TO YOU</span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <div className="form-actions">
                <span className="cell-sub" data-testid="vat-due-date">
                  FILING DUE DATE: {formatDate(data.due_date)}
                </span>
                <span className="cell-sub" data-testid="vat-period">
                  PERIOD: {formatDate(data.from_date)} TO{" "}
                  {formatDate(data.to_date)}
                </span>
                <span className="cell-sub" data-testid="vat-box5-label">
                  BOX 5: {data.box5_label}
                </span>
              </div>
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="vat-breakdown-title">
            <PanelHead
              title="FIGURES BEHIND THE BOXES"
              id="vat-breakdown-title"
              meta="BREAKDOWN"
            />
            <div className="table-scroll">
              <table className="data-table" data-testid="vat-breakdown">
                <caption className="sr-only">
                  VAT breakdown figures behind boxes 1, 4, 6 and 7.
                </caption>
                <thead>
                  <tr>
                    <th scope="col">DESCRIPTION</th>
                    <th scope="col" className="num">AMOUNT</th>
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
                  [ PRINT ]
                </Button>
                <span className="cell-sub">
                  NO HMRC SUBMISSION IN V1 — EXPORT THE CSV FOR THE
                  ACCOUNTANT OR BRIDGING SOFTWARE.
                </span>
              </div>
            </PanelBody>
          </Panel>
        </>
      ) : null}
    </ReportShell>
  );
}
