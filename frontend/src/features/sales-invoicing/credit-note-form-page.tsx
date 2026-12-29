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
import { t } from "@/lib/labels";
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
    if (!isValidQuantityText(qty)) return t("sales-invoicing.quantity-must-be-a-number", "Quantity must be a number");
    if (compareDecimalStrings(qty, remaining) > 0) {
      return t(
        "sales-invoicing.above-remaining-creditable-remaining",
        "Above remaining creditable {remaining}",
        { remaining: formatQuantity(remaining) },
      );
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
      setFormError(apiErrorMessage(error, t("sales-invoicing.the-credit-note-could-not-be-issued", "The credit note could not be issued.")));
    } finally {
      setBusy(false);
    }
  };

  const checks = [
    { label: t("common.permission", "Permission"), value: canIssue ? t("sales-invoicing.issue", "Issue") : t("common.denied", "Denied"), ok: canIssue },
    {
      label: t("sales-invoicing.original-invoice", "Original invoice"),
      value: original ? original.document_number : t("common.not-set", "Not set"),
      ok: Boolean(original),
    },
    {
      label: t("common.lines", "Lines"),
      value: included.length > 0 && !anyError ? t("sales-invoicing.included-lines", "{included} lines", { included: included.length }) : t("sales-invoicing.invalid", "Invalid"),
      ok: included.length > 0 && !anyError,
    },
    { label: t("common.document-date", "Document date"), value: dateValid ? documentDate : t("common.not-set", "Not set"), ok: dateValid },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={t("sales-invoicing.new-credit-note", "New credit note")}
        subtitle={original ? t(
          "sales-invoicing.against-document-number",
          "Against {documentNumber}",
          { documentNumber: original.document_number },
        ) : t("sales-invoicing.against-an-issued-sales-invoice", "Against an issued sales invoice")}
        breadcrumbs={[
          { label: t("common.sales", "Sales") },
          { label: t("sales-invoicing.credit-notes", "Credit notes"), to: "/sales/credit-notes" },
          { label: t("sales-invoicing.new-credit-note", "New credit note") },
        ]}
        actions={
          original ? (
            <Link
              className="btn"
              to="/sales/sales-invoices/$salesInvoiceId"
              params={{ salesInvoiceId: original.id }}
            >
              {t("sales-invoicing.back-to-invoice", "Back to invoice")}
            </Link>
          ) : (
            <Link className="btn" to="/sales/credit-notes">
              {t("common.cancel", "Cancel")}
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
          {t(
            "sales-invoicing.sales-creditnote-issue-is-required-to-issue",
            "sales:creditnote:issue is required to issue a credit note.",
          )}
        </div>
      ) : null}

      <Panel aria-labelledby="credit-note-meta-title">
        <PanelHead title={t("sales-invoicing.credit-note-2", "Credit note")} id="credit-note-meta-title" meta={t("sales-invoicing.issues-on-entry", "Issues on entry")} />
        <div className="doc-meta-grid">
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="credit-note-original">
              {t("sales-invoicing.original-invoice-2", "Original invoice *")}
            </label>
            <Select
              id="credit-note-original"
              aria-label={t("sales-invoicing.original-invoice", "Original invoice")}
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
                {invoicesQuery.isPending ? t("sales-invoicing.loading-invoices", "Loading invoices") : t("sales-invoicing.select-invoice", "Select invoice")}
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
                {t(
                  "sales-invoicing.open-balance-open-balance-due-due-date",
                  "Open balance {openBalance} · Due {dueDate}",
                  { openBalance: formatMoneyGBP(original.open_balance), dueDate: original.due_date },
                )}
              </p>
            ) : null}
          </div>
          <div className="doc-meta-cell">
            <label className="doc-meta-label" htmlFor="credit-note-date">
              {t("sales-invoicing.document-date", "Document date *")}
            </label>
            <Input
              id="credit-note-date"
              aria-label={t("sales-invoicing.credit-note-document-date", "Credit note document date")}
              type="date"
              value={documentDate}
              disabled={!canIssue}
              onChange={(event) => setDocumentDate(event.target.value)}
            />
            <p className="field-hint">
              {t(
                "sales-invoicing.document-date-accounting-date-ar-cutoff-prior",
                "Document date = accounting date. AR cutoff: prior-period dates are rejected after month end. VAT falls in the issue period.",
              )}
            </p>
          </div>
        </div>
      </Panel>

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="credit-note-lines-title">
            <PanelHead title={t("sales-invoicing.credit-lines", "Credit lines")} id="credit-note-lines-title" meta={t("sales-invoicing.remaining-creditable", "Remaining creditable")} />
            {!originalInvoiceId ? (
              <div className="empty-state">
                <strong>{t("sales-invoicing.no-invoice-selected", "No invoice selected")}</strong>
                {t(
                  "sales-invoicing.select-the-original-invoice-to-see-its",
                  "Select the original invoice to see its remaining creditable quantities.",
                )}
              </div>
            ) : originalQuery.isPending ? (
              <div className="empty-state">
                <strong>{t("sales-invoicing.loading-original-invoice", "Loading original invoice")}</strong>
              </div>
            ) : lines.length === 0 ? (
              <div className="empty-state">
                <strong>{t("common.no-lines", "No lines")}</strong>
                {t(
                  "sales-invoicing.this-invoice-has-no-creditable-lines-left",
                  "This invoice has no creditable lines left.",
                )}
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table">
                  <caption className="sr-only">
                    {t(
                      "sales-invoicing.original-invoice-lines-with-invoiced-quantity-already",
                      "Original invoice lines with invoiced quantity, already credited, remaining creditable and the quantity to credit now.",
                    )}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("common.sku", "SKU")}</th>
                      <th scope="col" className="num">{t("common.invoiced", "Invoiced")}</th>
                      <th scope="col" className="num">{t("sales-invoicing.already-credited", "Already credited")}</th>
                      <th scope="col" className="num">{t("sales-invoicing.remaining-creditable", "Remaining creditable")}</th>
                      <th scope="col" className="num">{t("sales-invoicing.credit-qty", "Credit qty")}</th>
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
                              {trimDecimalZeros(row.line.vat_rate_pct)}{t("sales-invoicing.vat", "% VAT")}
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
                              aria-label={t(
                                "sales-invoicing.credit-quantity-for-product-sku",
                                "Credit quantity for {productSku}",
                                { productSku: row.line.product_sku },
                              )}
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

        <aside className="rail" aria-label={t("sales-invoicing.credit-note-checks", "Credit note checks")}>
          <Panel aria-labelledby="credit-note-checks-title">
            <PanelHead title={t("common.checks", "Checks")} id="credit-note-checks-title" meta={t("sales-invoicing.before-issue", "Before issue")} />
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
                {t(
                  "sales-invoicing.on-issue-the-credit-applies-to-the",
                  "On issue the credit applies to the original invoice balance first. Any excess becomes unapplied customer credit.",
                )}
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
                {busy ? t("sales-invoicing.action-issuing", "Issuing…") : t("sales-invoicing.issue-credit-note", "Issue credit note")}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
