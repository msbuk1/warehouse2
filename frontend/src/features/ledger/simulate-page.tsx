import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Field } from "@/components/ui/field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import {
  simulateDetermination,
  type DeterminationTraceEntry,
  type SimulateDeterminationInput,
} from "./api";
import {
  ACCOUNT_ROLES,
  DETERMINATION_TRANSACTION_TYPES,
  EMPTY_DIMENSIONS,
  sourceLabel,
  type AccountRole,
  type DeterminationDimensionValues,
  type DeterminationTransactionType,
} from "./constants";
import { DeterminationDimensionFields } from "./determination-pickers";
import { apiErrorMessage } from "./errors";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

/**
 * "Simulate posting" (GLD-10): resolves one role against the rule table and
 * shows the account, its source and the trace of rules considered, without
 * writing a posting. The service returns no amounts, so no debit/credit
 * lines are proposed here.
 */
export function SimulatePage() {
  const [role, setRole] = useState<AccountRole>("INVENTORY");
  const [transactionType, setTransactionType] =
    useState<DeterminationTransactionType>("GENERIC");
  const [dimensions, setDimensions] =
    useState<DeterminationDimensionValues>(EMPTY_DIMENSIONS);

  const simulate = useMutation({
    mutationFn: (input: SimulateDeterminationInput) =>
      simulateDetermination(input),
  });

  const onSimulate = () => {
    simulate.mutate({
      transaction_type: transactionType,
      role,
      warehouse_id: dimensions.warehouseId || null,
      product_category_code: dimensions.productCategoryCode || null,
      product_id: dimensions.productId || null,
      supplier_id: dimensions.supplierId || null,
      customer_id: dimensions.customerId || null,
      country: dimensions.country.trim().toUpperCase() || null,
    });
  };

  const result = simulate.data;

  const traceColumns: DataTableColumn<DeterminationTraceEntry>[] = [
    {
      key: "rule",
      header: t("ledger.rule", "Rule"),
      render: (row) => row.rule_id ?? "—",
    },
    {
      key: "outcome",
      header: t("ledger.outcome", "Outcome"),
      render: (row) => sentenceCase(row.outcome),
    },
    {
      key: "source",
      header: t("common.source", "Source"),
      render: (row) => sourceLabel(row.source),
    },
    {
      key: "account",
      header: t("ledger.account-id", "Account ID"),
      render: (row) => row.account_id ?? "—",
    },
    {
      key: "specificity",
      header: t("ledger.specificity", "Specificity"),
      numeric: true,
      render: (row) =>
        row.specificity === null || row.specificity === undefined
          ? "—"
          : String(row.specificity),
    },
    {
      key: "priority",
      header: t("ledger.priority", "Priority"),
      numeric: true,
      render: (row) =>
        row.priority === null || row.priority === undefined
          ? "—"
          : String(row.priority),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("ledger.simulate-posting", "Simulate posting")}
        subtitle={t(
          "ledger.resolve-one-account-without-writing-every-simulation",
          "Resolve one account without writing · Every simulation is audited",
        )}
        breadcrumbs={[
          { label: t("ledger.finance", "Finance") },
          { label: t("ledger.account-determination", "Account determination"), to: "/finance/determination" },
          { label: t("ledger.simulate-posting", "Simulate posting") },
        ]}
        actions={
          <>
            <Link className="btn" to="/finance/determination">
              {t("common.cancel", "Cancel")}
            </Link>
          </>
        }
      />

      <Panel aria-labelledby="simulate-title">
        <PanelHead title={t("ledger.simulation", "Simulation")} id="simulate-title" meta={t("ledger.no-posting", "No posting")} />
        <PanelBody>
          <div className="form-grid">
            <Field
              label={t("common.role", "Role")}
              htmlFor="simulate-role"
              required
              hint={t("ledger.the-posting-role-to-resolve", "The posting role to resolve")}
            >
              <Select
                id="simulate-role"
                value={role}
                disabled={simulate.isPending}
                onChange={(event) =>
                  setRole(event.target.value as AccountRole)
                }
              >
                {ACCOUNT_ROLES.map((entry) => (
                  <option key={entry} value={entry}>
                    {sentenceCase(entry)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label={t("ledger.transaction-type", "Transaction type")}
              htmlFor="simulate-transaction-type"
              required
              hint={t("ledger.generic-falls-back-to-company-defaults", "Generic falls back to company defaults")}
            >
              <Select
                id="simulate-transaction-type"
                value={transactionType}
                disabled={simulate.isPending}
                onChange={(event) =>
                  setTransactionType(
                    event.target.value as DeterminationTransactionType,
                  )
                }
              >
                {DETERMINATION_TRANSACTION_TYPES.map((entry) => (
                  <option key={entry} value={entry}>
                    {sentenceCase(entry)}
                  </option>
                ))}
              </Select>
            </Field>
            <DeterminationDimensionFields
              idPrefix="simulate"
              value={dimensions}
              disabled={simulate.isPending}
              includeCustomerGroup={false}
              onChange={(field, dimensionValue) =>
                setDimensions((prev) => ({ ...prev, [field]: dimensionValue }))
              }
            />
          </div>
          <div className="form-actions">
            <Button
              variant="primary"
              disabled={simulate.isPending}
              onClick={onSimulate}
            >
              {simulate.isPending ? t("ledger.action-simulating", "Simulating…") : t("ledger.action-simulate", "Simulate")}
            </Button>
          </div>
        </PanelBody>
      </Panel>

      <Panel aria-labelledby="simulate-result-title">
        <PanelHead title={t("ledger.result", "Result")} id="simulate-result-title" meta={t("ledger.trace", "Trace")} />
        <div data-testid="simulate-result">
          {simulate.isPending ? (
            <div className="empty-state">
              <strong>{t("ledger.simulating", "Simulating")}</strong>
              {t(
                "ledger.resolving-the-account-through-the-rule-table",
                "Resolving the account through the rule table.",
              )}
            </div>
          ) : simulate.isError ? (
            <PanelBody>
              <div
                className="error-state"
                role="alert"
                data-testid="simulate-error"
              >
                {apiErrorMessage(
                  simulate.error,
                  t("ledger.the-simulation-could-not-be-completed", "The simulation could not be completed."),
                )}
              </div>
            </PanelBody>
          ) : result ? (
            <>
              <PanelBody>
                {result.code ? (
                  <p data-testid="simulate-account">
                    <span className="sku">{result.code}</span> — {result.name}
                  </p>
                ) : (
                  <div className="error-state" role="alert">
                    {t("ledger.not-set-no-account-resolves-this-role", "Not set · No account resolves this role.")}
                  </div>
                )}
                <p className="cell-sub">
                  {t(
                    "ledger.source-source-role-role-transaction-type-transaction-type",
                    "Source · {source} · Role · {role} · Transaction type · {transactionType}",
                    { source: sourceLabel(result.source), role: sentenceCase(result.role), transactionType: sentenceCase(result.transaction_type) },
                  )}
                </p>
                <p className="cell-sub">
                  {t(
                    "ledger.the-determination-service-returns-the-resolved-account",
                    "The determination service returns the resolved account and trace only; no proposed debit/credit lines are returned.",
                  )}
                </p>
              </PanelBody>
              <DataTable
                columns={traceColumns}
                rows={result.trace}
                getRowKey={(row) =>
                  `${row.rule_id ?? "none"}-${row.outcome}-${row.account_id ?? "none"}`
                }
                caption={t(
                  "ledger.rules-considered-by-the-determination-service-in",
                  "Rules considered by the determination service, in rank order, with outcome, source, account, specificity and priority.",
                )}
                emptyTitle={t("ledger.no-trace", "No trace")}
                emptyMessage={t("ledger.the-service-returned-no-trace-entries", "The service returned no trace entries.")}
              />
            </>
          ) : (
            <div className="empty-state">
              <strong>{t("ledger.not-simulated-yet", "Not simulated yet")}</strong>
              {t(
                "ledger.choose-a-role-and-dimensions-then-run",
                "Choose a role and dimensions, then run the simulation.",
              )}
            </div>
          )}
        </div>
      </Panel>
    </>
  );
}
