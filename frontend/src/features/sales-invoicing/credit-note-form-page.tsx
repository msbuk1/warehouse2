import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusDot } from "@/components/ui/status-dot";
import { formatQuantity, subtractDecimalStrings } from "@/features/inventory/format";
import { compareDecimalStrings, formatMoneyGBP, todayISODate } from "@/features/ledger/format";
import { trimDecimalZeros } from "@/features/charges/constants";
import { isPositiveQuantity, isValidQuantityText } from "@/features/purchasing/schemas";
import { apiErrorMessage } from "./errors";
import {
  createCreditNoteAndInvalidate,
  salesInvoiceQueryOptions,
  salesInvoicesQueryOptions,
} from "./queries";

export interface CreditNoteFormPageProps {
  canIssue: boolean;
  presetOriginalInvoiceId?: string;
}

/**
 * Credit note against one original sales invoice (feature 17).
 * Quantities are capped client-side at the remaining creditable
 * amount per original line (original quantity less live credits
 * already issued — summed from credit-note details, since the
 * invoice payload carries no credited field). On issue the credit
 * applies to the original balance first; any excess becomes
 * unapplied customer credit, shown on the credit-note detail.
 */
export function CreditNoteFormPage({ canIssue, presetOriginalInvoiceId }: CreditNoteFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [originalInvoiceId, setOriginalInvoiceId] = useState(presetOriginalInvoiceId ?? "");
  const [documentDate, setDocumentDate] = useState(() => todayISODate());
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [initializedFor, setInitializedFor] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const invoicesQuery = useQuery(
    salesInvoicesQueryOptions({ invoiceType: "INVOICE", pageSize: 100 }),
  );
  const originals = useMemo(
    () => (invoicesQuery.data?.data ?? []).filter((row) => row.status !== "VOID"),
    [invoicesQuery.data?.data],
  );

  const originalQuery = useQuery({
    ...salesInvoiceQueryOptions(originalInvoiceId),
    enabled: Boolean(originalInvoiceId),
    retry: false,
  });
  const original = originalQuery.data?.data ?? null;

  // Live credit notes against this original -> credited qty per line.
  const creditNotesQuery = useQuery({
    ...salesInvoicesQueryOptions({
      invoiceType: "CREDIT_NOTE",
      pageSize: 100,
    }),
    enabled: Boolean(originalInvoiceId),
    retry: false,
  });
  const liveCreditIds = useMemo(
    () =>
      (creditNotesQuery.data?.data ?? [])
        .filter(
          (row) =>
            row.original_invoice_id === originalInvoiceId && row.status !== "VOID",
        )
        .map((row) => row.id),
    [creditNotesQuery.data?.data, originalInvoiceId],
  );
  const creditDetailQueries = useQueries({
    queries: liveCreditIds.map((id) => salesInvoiceQueryOptions(id)),
  });
  const creditedByOriginalLine = useMemo(() => {
    const map = new Map<string, string>();
    for (const q of creditDetailQueries) {
      const detail = q.data?.data;
      if (!detail) continue;
      for (const line of detail.lines) {
        if (!line.original_invoice_line_id) continue;
        const current = map.get(line.original_invoice_line_id) ?? "0";
        map.set(
          line.original_invoice_line_id,
          subtractDecimalStrings(current, `-${line.quantity}`),
        );
      }
    }
    return map;
  }, [creditDetailQueries]);

  const lines = useMemo(
    () =>
      (original?.lines ?? []).map((line) => {
        const credited = creditedByOriginalLine.get(line.id) ?? "0";
        const remaining = subtractDecimalStrings(line.quantity, credited);
        const clamped = compareDecimalStrings(remaining, "0") > 0 ? remaining : "0";
        return { line, credited, remaining: clamped };
      }),
    [original?.lines, creditedByOriginalLine],
  );

  if (original && initializedFor !== original.id) {
    setInitializedFor(original.id);
    const seeded: Record<string, string> = {};
    for (const row of lines) seeded[row.line.id] = row.remaining;
    setDrafts(seeded);
  }

  const included = lines.filter((row) => {
    const qty = (drafts[row.line.id] ?? row.remaining).trim();
    return qty !== "" && qty !== "0";
  });
  const lineError = (lineId: string, remaining: string): string | null => {
    const qty = (drafts[lineId] ?? remaining).trim();
    if (qty === "") return null;
    if (!isValidQuantityText(qty)) return "Quantity must be a number";
    if (compareDecimalStrings(qty, remaining) > 0) {
      return `Above remaining creditable ${formatQuantity(remaining)}`;
    }
    return null;
  };
  const anyError = lines.some((row) => lineError(row.line.id, row.remaining) !== null);
  const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(documentDate);
  const canSubmit =
    canIssue &&
    Boolean(original) &&
    included.length > 0 &&
    included.every((row) => isPositiveQuantity(drafts[row.line.id] ?? row.remaining)) &&
    !anyError &&
    dateValid &&
    !busy;

  const handleSubmit = async () => {
    if (!canSubmit || !original) return;
    setBusy(true);
    setFormError(null);
    try {
      const created = await createCreditNoteAndInvalidate(queryClient, {
        original_invoice_id: original.id,
        document_date: documentDate,
        lines: included.map((row) => ({
          sales_invoice_line_id: row.line.id,
          quantity: trimDecimalZeros((drafts[row.line.id] ?? row.remaining).trim()),
        })),
      });
      void navigate({
        to: "/sales/sales-invoices/$salesInvoiceId",
        params: { salesInvoiceId: created.data.id },
      });
    } catch (error) {
      setFormError(apiErrorMessage(error, "The credit note could not be issued."));
    } finally {
      setBusy(false);
    }
  };

  const checks = [
    { label: "Permission", value: canIssue ? "Issue" : "Denied", ok: canIssue },
    {
      label: "Original invoice",
      value: original ? original.document_number : "Not set",
      ok: Boolean(original),
    },
    {
      label: "Lines",
      value: included.length > 0 && !anyError ? `${included.length} lines` : "Invalid",
      ok: included.length > 0 && !anyError,
    },
    { label: "Document date", value: dateValid ? documentDate : "Not set", ok: dateValid },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title="New credit note"
        subtitle={original ? `Against ${original.document_number}` : "Against an issued sales invoice"}
        breadcrumbs={[
          { label: "Sales" },
          { label: "Credit notes", to: "/sales/credit-notes" },
          { label: "New credit note" },
        ]}
        actions={
          original ? (
            <Link
              className="btn"
              to="/sales/sales-invoices/$salesInvoiceId"
              params={{ salesInvoiceId: original.id }}
            >
              Back to invoice
            </Link>
          ) : (
            <Link className="btn" to="/sales/credit-notes">
              Cancel
            </Link>
          )
        }
      />
      {formError ? (
        <div className="error-state" role="alert" data-testid="credit-note-form-error">
          {formError}
        </div>
      ) : null}
      {!canIssue ? (
        <div className="error-state" role="alert">
          sales:creditnote:issue is required to issue a credit note.
        </div>
      ) : null}

      <Panel aria-labelledby="credit-note-meta-title">
        <PanelHead title="Credit note" id="credit-note-meta-title" meta="Issues on entry" />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="credit-note-original">
              Original invoice *
            </label>
            <Select
              id="credit-note-original"
              aria-label="Original invoice"
              value={originalInvoiceId}
              disabled={!canIssue}
              onChange={(event) => {
                setOriginalInvoiceId(event.target.value);
                setInitializedFor(null);
                setDrafts({});
                setFormError(null);
              }}
            >
              <option value="">
                {invoicesQuery.isPending ? "Loading invoices" : "Select invoice"}
              </option>
              {originals.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.document_number} · {row.customer_code ?? ""} {row.customer_name ?? ""} ·{" "}
                  {formatMoneyGBP(row.grand_total)}
                </option>
              ))}
            </Select>
            {original ? (
              <p className="field-hint" data-testid="credit-note-original-context">
                Open balance {formatMoneyGBP(original.open_balance)} · Due{" "}
                {original.due_date}
              </p>
            ) : null}
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="credit-note-date">
              Document date *
            </label>
            <Input
              id="credit-note-date"
              aria-label="Credit note document date"
              type="date"
              value={documentDate}
              disabled={!canIssue}
              onChange={(event) => setDocumentDate(event.target.value)}
            />
            <p className="field-hint">
              Document date = accounting date. AR cutoff: prior-period dates
              are rejected after month end. VAT falls in the issue period.
            </p>
          </div>
        </div>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="credit-note-lines-title">
            <PanelHead title="Credit lines" id="credit-note-lines-title" meta="Remaining creditable" />
            {!originalInvoiceId ? (
              <div className="empty-state">
                <strong>No invoice selected</strong>
                Select the original invoice to see its remaining creditable
                quantities.
              </div>
            ) : originalQuery.isPending ? (
              <div className="empty-state">
                <strong>Loading original invoice</strong>
              </div>
            ) : lines.length === 0 ? (
              <div className="empty-state">
                <strong>No lines</strong>
                This invoice has no creditable lines left.
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table">
                  <caption className="sr-only">
                    Original invoice lines with invoiced quantity, already
                    credited, remaining creditable and the quantity to credit
                    now.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">SKU</th>
                      <th scope="col" className="num">Invoiced</th>
                      <th scope="col" className="num">Already credited</th>
                      <th scope="col" className="num">Remaining creditable</th>
                      <th scope="col" className="num">Credit qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((row, index) => {
                      const qty = drafts[row.line.id] ?? row.remaining;
                      const error = lineError(row.line.id, row.remaining);
                      return (
                        <tr key={row.line.id} data-testid={`credit-line-${index}`}>
                          <td className="col-sku">
                            <span className="sku">{row.line.product_sku}</span>
                            <span className="cell-sub">
                              {" "}
                              · {row.line.product_description} ·{" "}
                              {formatMoneyGBP(row.line.unit_price)} ·{" "}
                              {trimDecimalZeros(row.line.vat_rate_pct)}% VAT
                            </span>
                          </td>
                          <td className="num">
                            {formatQuantity(row.line.quantity)} {row.line.uom_code}
                          </td>
                          <td className="num">{formatQuantity(row.credited)}</td>
                          <td className="num" data-testid={`credit-line-remaining-${index}`}>
                            {formatQuantity(row.remaining)}
                          </td>
                          <td className="num col-qty">
                            <Input
                              id={`credit-line-${index}-qty`}
                              aria-label={`Credit quantity for ${row.line.product_sku}`}
                              inputMode="decimal"
                              style={{ textAlign: "right" }}
                              value={qty}
                              autoComplete="off"
                              disabled={!canIssue}
                              aria-invalid={error ? true : undefined}
                              onChange={(event) =>
                                setDrafts((current) => ({
                                  ...current,
                                  [row.line.id]: event.target.value,
                                }))
                              }
                            />
                            {error ? (
                              <p className="field-error" data-testid={`credit-line-error-${index}`}>
                                {error}
                              </p>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>

        <aside className="rail" aria-label="Credit note checks">
          <Panel aria-labelledby="credit-note-checks-title">
            <PanelHead title="Checks" id="credit-note-checks-title" meta="Before issue" />
            <PanelBody>
              <ul className="checks-list">
                {checks.map((check) => (
                  <li key={check.label} className={check.ok ? "check-ok" : "check-warn"}>
                    <StatusDot tone={check.ok ? "bright" : "faint"} />
                    <span className="check-label">{check.label}</span>
                    <span className="check-value">{check.value}</span>
                  </li>
                ))}
              </ul>
              <p className="checks-note" data-testid="credit-note-split-note">
                On issue the credit applies to the original invoice balance
                first. Any excess becomes unapplied customer credit.
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canSubmit}
                data-testid="credit-note-submit"
                onClick={() => void handleSubmit()}
              >
                {busy ? "Issuing…" : "Issue credit note"}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
