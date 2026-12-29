import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusDot } from "@/components/ui/status-dot";
import { useToast } from "@/components/ui/toast";
import { bankAccountsQueryOptions } from "@/features/banking/queries";
import { todayISODate } from "@/features/ledger/format";
import { suppliersQueryOptions } from "@/features/partners/queries";
import { t } from "@/lib/labels";
import { apiErrorMessage } from "./errors";
import { createPaymentRunAndInvalidate } from "./queries";

export interface PaymentRunCreatePageProps {
  canRun: boolean;
}

interface RunCheck {
  label: string;
  value: string;
  ok: boolean;
}

/**
 * Payment-run proposal (feature 24): one active bank account, one run
 * date (never in the future — the server 422 is shown plainly), and an
 * optional single-supplier filter. Proposing snapshots due invoices,
 * their debit-note/credit/cash splits and every exception.
 */
export function PaymentRunCreatePage({ canRun }: PaymentRunCreatePageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const today = todayISODate();

  const [bankAccountId, setBankAccountId] = useState("");
  const [runDate, setRunDate] = useState(() => todayISODate());
  const [supplierId, setSupplierId] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const bankAccountsQuery = useQuery({
    ...bankAccountsQueryOptions({ pageSize: 100, isActive: true }),
    retry: false,
  });
  const activeBankAccounts = useMemo(
    () => (bankAccountsQuery.data?.data ?? []).filter((row) => row.is_active),
    [bankAccountsQuery.data?.data],
  );
  const suppliersQuery = useQuery({
    ...suppliersQueryOptions({ pageSize: 100 }),
    retry: false,
  });

  const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(runDate);
  const futureDate = dateValid && runDate > today;

  const checks: RunCheck[] = [
    { label: t("common.permission", "Permission"), value: canRun ? t("common.run", "Run") : t("common.denied", "Denied"), ok: canRun },
    {
      label: t("common.bank-account", "Bank account"),
      value: bankAccountId ? t("common.set", "Set") : t("common.not-set", "Not set"),
      ok: Boolean(bankAccountId),
    },
    {
      label: t("payment-runs.run-date", "Run date"),
      value: futureDate ? t("payment-runs.in-the-future", "In the future") : dateValid ? runDate : t("common.not-set", "Not set"),
      ok: dateValid && !futureDate,
    },
    {
      label: t("payment-runs.supplier-filter", "Supplier filter"),
      value: supplierId ? t("payment-runs.one-supplier", "One supplier") : t("common.all-suppliers", "All suppliers"),
      ok: true,
    },
  ];
  const canPropose = checks.every((check) => check.ok) && !creating;

  const handlePropose = async () => {
    if (!canPropose) return;
    setFormError(null);
    setCreating(true);
    try {
      const created = await createPaymentRunAndInvalidate(queryClient, {
        bank_account_id: bankAccountId,
        run_date: runDate,
        ...(supplierId ? { supplier_id: supplierId } : {}),
      });
      showToast(t("payment-runs.payment-run-proposed", "Payment run proposed."));
      void navigate({
        to: "/purchasing/payment-runs/$paymentRunId",
        params: { paymentRunId: created.data.id },
      });
    } catch (error) {
      setFormError(apiErrorMessage(error, t(
        "payment-runs.the-payment-run-could-not-be-proposed",
        "The payment run could not be proposed.",
      )));
    } finally {
      setCreating(false);
    }
  };

  return (
    <>
      <PageHeader
        documentRail
        title={t("payment-runs.new-payment-run", "New payment run")}
        subtitle={t(
          "payment-runs.proposes-due-invoices-as-at-the-run",
          "Proposes due invoices as at the run date · No payment posts until confirmed",
        )}
        breadcrumbs={[
          { label: t("common.banking", "Banking") },
          { label: t("payment-runs.payment-runs", "Payment runs"), to: "/purchasing/payment-runs" },
          { label: t("payment-runs.new-run", "New run") },
        ]}
        actions={
          <Link className="btn" to="/purchasing/payment-runs">
            {t("common.cancel", "Cancel")}
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert" data-testid="payment-run-form-error">
          {formError}
        </div>
      ) : null}
      {!canRun ? (
        <div className="error-state" role="alert">
          {t(
            "payment-runs.accounting-payment-run-is-required-to-propose",
            "accounting:payment:run is required to propose a payment run.",
          )}
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="payment-run-create-title">
            <PanelHead title={t("payment-runs.payment-run", "Payment run")} id="payment-run-create-title" meta={t("payment-runs.proposal", "Proposal")} />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <label className="doc-meta-label" htmlFor="payment-run-bank-account">
                  {t("payment-runs.bank-account", "Bank account *")}
                </label>
                <Select
                  id="payment-run-bank-account"
                  aria-label={t("common.bank-account", "Bank account")}
                  value={bankAccountId}
                  disabled={!canRun}
                  onChange={(event) => {
                    setBankAccountId(event.target.value);
                    setFormError(null);
                  }}
                >
                  <option value="">
                    {bankAccountsQuery.isPending
                      ? t("common.loading-bank-accounts", "Loading bank accounts")
                      : t("payment-runs.select-bank-account", "Select bank account")}
                  </option>
                  {activeBankAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </Select>
                <p className="field-hint">{t("payment-runs.active-company-bank-accounts-only", "Active company bank accounts only")}</p>
              </div>
              <div className="doc-meta-cell">
                <label className="doc-meta-label" htmlFor="payment-run-date">
                  {t("payment-runs.run-date-2", "Run date *")}
                </label>
                <Input
                  id="payment-run-date"
                  aria-label={t("payment-runs.run-date", "Run date")}
                  type="date"
                  max={today}
                  value={runDate}
                  disabled={!canRun}
                  aria-invalid={futureDate ? true : undefined}
                  onChange={(event) => {
                    setRunDate(event.target.value);
                    setFormError(null);
                  }}
                />
                {futureDate ? (
                  <p className="field-error" data-testid="payment-run-future-date">
                    {t("payment-runs.run-date-must-not-be-in-the", "Run date must not be in the future")}
                  </p>
                ) : (
                  <p className="field-hint">
                    {t(
                      "payment-runs.invoices-due-on-or-before-this-date",
                      "Invoices due on or before this date are proposed",
                    )}
                  </p>
                )}
              </div>
              <div className="doc-meta-cell">
                <label className="doc-meta-label" htmlFor="payment-run-supplier">
                  {t("payment-runs.supplier-filter", "Supplier filter")}
                </label>
                <Select
                  id="payment-run-supplier"
                  aria-label={t("payment-runs.supplier-filter", "Supplier filter")}
                  value={supplierId}
                  disabled={!canRun}
                  onChange={(event) => setSupplierId(event.target.value)}
                >
                  <option value="">{t("common.all-suppliers", "All suppliers")}</option>
                  {(suppliersQuery.data?.data ?? []).map((supplier) => (
                    <option key={supplier.id} value={supplier.id}>
                      {supplier.code} · {supplier.name}
                    </option>
                  ))}
                </Select>
                <p className="field-hint">{t("payment-runs.blank-proposes-every-active-supplier", "Blank proposes every active supplier")}</p>
              </div>
            </div>
            <PanelBody>
              <p className="doc-summary-note">
                {t(
                  "payment-runs.proposing-snapshots-each-due-invoice-with-its",
                  "Proposing snapshots each due invoice with its debit-note, credit and cash split. Inactive suppliers, missing bank details and unapplied credits are reported as exceptions on the run — never paid silently elsewhere.",
                )}
              </p>
            </PanelBody>
          </Panel>
        </div>

        <aside className="rail" aria-label={t("payment-runs.payment-run-checks", "Payment run checks")}>
          <Panel aria-labelledby="payment-run-create-checks-title">
            <PanelHead title={t("common.checks", "Checks")} id="payment-run-create-checks-title" meta={t("payment-runs.before-proposing", "Before proposing")} />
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
              <p className="checks-note">
                {t(
                  "payment-runs.confirming-the-run-posts-one-bacs-payment",
                  "Confirming the run posts one BACS payment per supplier through the payment service. A proposed run can be adjusted with a reason or cancelled before confirmation.",
                )}
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canPropose}
                onClick={() => void handlePropose()}
              >
                {creating ? t("payment-runs.action-proposing", "Proposing…") : t("payment-runs.propose-run", "Propose run")}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
