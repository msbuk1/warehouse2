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
    { label: "PERMISSION", value: canRun ? "RUN" : "DENIED", ok: canRun },
    {
      label: "BANK ACCOUNT",
      value: bankAccountId ? "SET" : "NOT SET",
      ok: Boolean(bankAccountId),
    },
    {
      label: "RUN DATE",
      value: futureDate ? "IN THE FUTURE" : dateValid ? runDate : "NOT SET",
      ok: dateValid && !futureDate,
    },
    {
      label: "SUPPLIER FILTER",
      value: supplierId ? "ONE SUPPLIER" : "ALL SUPPLIERS",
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
      showToast("PAYMENT RUN PROPOSED.");
      void navigate({
        to: "/purchasing/payment-runs/$paymentRunId",
        params: { paymentRunId: created.data.id },
      });
    } catch (error) {
      setFormError(apiErrorMessage(error, "THE PAYMENT RUN COULD NOT BE PROPOSED."));
    } finally {
      setCreating(false);
    }
  };

  return (
    <>
      <PageHeader
        documentRail
        title="NEW PAYMENT RUN"
        subtitle="PROPOSES DUE INVOICES AS AT THE RUN DATE · NO PAYMENT POSTS UNTIL CONFIRMED"
        breadcrumbs={[
          { label: "PURCHASING" },
          { label: "PAYMENT RUNS", to: "/purchasing/payment-runs" },
          { label: "NEW RUN" },
        ]}
        actions={
          <Link className="btn" to="/purchasing/payment-runs">
            [ CANCEL ]
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert" data-testid="payment-run-form-error">
          [!] {formError}
        </div>
      ) : null}
      {!canRun ? (
        <div className="error-state" role="alert">
          [!] accounting:payment:run IS REQUIRED TO PROPOSE A PAYMENT RUN.
        </div>
      ) : null}

      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="payment-run-create-title">
            <PanelHead title="PAYMENT RUN" id="payment-run-create-title" meta="PROPOSAL" />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <label className="doc-meta-label" htmlFor="payment-run-bank-account">
                  BANK ACCOUNT *
                </label>
                <Select
                  id="payment-run-bank-account"
                  aria-label="Bank account"
                  value={bankAccountId}
                  disabled={!canRun}
                  onChange={(event) => {
                    setBankAccountId(event.target.value);
                    setFormError(null);
                  }}
                >
                  <option value="">
                    {bankAccountsQuery.isPending
                      ? "LOADING BANK ACCOUNTS"
                      : "SELECT BANK ACCOUNT"}
                  </option>
                  {activeBankAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </Select>
                <p className="field-hint">ACTIVE COMPANY BANK ACCOUNTS ONLY</p>
              </div>
              <div className="doc-meta-cell">
                <label className="doc-meta-label" htmlFor="payment-run-date">
                  RUN DATE *
                </label>
                <Input
                  id="payment-run-date"
                  aria-label="Run date"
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
                    [!] RUN DATE MUST NOT BE IN THE FUTURE
                  </p>
                ) : (
                  <p className="field-hint">
                    INVOICES DUE ON OR BEFORE THIS DATE ARE PROPOSED
                  </p>
                )}
              </div>
              <div className="doc-meta-cell">
                <label className="doc-meta-label" htmlFor="payment-run-supplier">
                  SUPPLIER FILTER
                </label>
                <Select
                  id="payment-run-supplier"
                  aria-label="Supplier filter"
                  value={supplierId}
                  disabled={!canRun}
                  onChange={(event) => setSupplierId(event.target.value)}
                >
                  <option value="">ALL SUPPLIERS</option>
                  {(suppliersQuery.data?.data ?? []).map((supplier) => (
                    <option key={supplier.id} value={supplier.id}>
                      {supplier.code} · {supplier.name}
                    </option>
                  ))}
                </Select>
                <p className="field-hint">BLANK PROPOSES EVERY ACTIVE SUPPLIER</p>
              </div>
            </div>
            <PanelBody>
              <p className="doc-summary-note">
                PROPOSING SNAPSHOTS EACH DUE INVOICE WITH ITS DEBIT-NOTE,
                CREDIT AND CASH SPLIT. INACTIVE SUPPLIERS, MISSING BANK
                DETAILS AND UNAPPLIED CREDITS ARE REPORTED AS EXCEPTIONS ON
                THE RUN — NEVER PAID SILENTLY ELSEWHERE.
              </p>
            </PanelBody>
          </Panel>
        </div>

        <aside className="rail" aria-label="Payment run checks">
          <Panel aria-labelledby="payment-run-create-checks-title">
            <PanelHead title="CHECKS" id="payment-run-create-checks-title" meta="BEFORE PROPOSING" />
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
                CONFIRMING THE RUN POSTS ONE BACS PAYMENT PER SUPPLIER
                THROUGH THE PAYMENT SERVICE. A PROPOSED RUN CAN BE ADJUSTED
                WITH A REASON OR CANCELLED BEFORE CONFIRMATION.
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canPropose}
                onClick={() => void handlePropose()}
              >
                {creating ? "[ PROPOSING ... ]" : "[ PROPOSE RUN ]"}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>
    </>
  );
}
