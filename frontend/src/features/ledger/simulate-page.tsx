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
      product_category_id: dimensions.productCategoryId || null,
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
      header: "Rule",
      render: (row) => row.rule_id ?? "—",
    },
    {
      key: "outcome",
      header: "Outcome",
      render: (row) => sentenceCase(row.outcome),
    },
    {
      key: "source",
      header: "Source",
      render: (row) => sourceLabel(row.source),
    },
    {
      key: "account",
      header: "Account ID",
      render: (row) => row.account_id ?? "—",
    },
    {
      key: "specificity",
      header: "Specificity",
      numeric: true,
      render: (row) =>
        row.specificity === null || row.specificity === undefined
          ? "—"
          : String(row.specificity),
    },
    {
      key: "priority",
      header: "Priority",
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
        title="Simulate posting"
        subtitle="Resolve one account without writing · Every simulation is audited"
        breadcrumbs={[
          { label: "Finance" },
          { label: "Account determination", to: "/finance/determination" },
          { label: "Simulate posting" },
        ]}
        actions={
          <>
            <Link className="btn" to="/finance/determination">
              Cancel
            </Link>
          </>
        }
      />

      <Panel aria-labelledby="simulate-title">
        <PanelHead title="Simulation" id="simulate-title" meta="No posting" />
        <PanelBody>
          <div className="form-grid">
            <Field
              label="Role"
              htmlFor="simulate-role"
              required
              hint="The posting role to resolve"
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
              label="Transaction type"
              htmlFor="simulate-transaction-type"
              required
              hint="Generic falls back to company defaults"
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
              {simulate.isPending ? "Simulating…" : "Simulate"}
            </Button>
          </div>
        </PanelBody>
      </Panel>

      <Panel aria-labelledby="simulate-result-title">
        <PanelHead title="Result" id="simulate-result-title" meta="Trace" />
        <div data-testid="simulate-result">
          {simulate.isPending ? (
            <div className="empty-state">
              <strong>Simulating</strong>
              Resolving the account through the rule table.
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
                  "The simulation could not be completed.",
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
                    Not set · No account resolves this role.
                  </div>
                )}
                <p className="cell-sub">
                  Source · {sourceLabel(result.source)} · Role · {sentenceCase(result.role)}{" "}
                  · Transaction type · {sentenceCase(result.transaction_type)}
                </p>
                <p className="cell-sub">
                  The determination service returns the resolved account and
                  trace only; no proposed debit/credit lines are returned.
                </p>
              </PanelBody>
              <DataTable
                columns={traceColumns}
                rows={result.trace}
                getRowKey={(row) =>
                  `${row.rule_id ?? "none"}-${row.outcome}-${row.account_id ?? "none"}`
                }
                caption="Rules considered by the determination service, in rank order, with outcome, source, account, specificity and priority."
                emptyTitle="No trace"
                emptyMessage="The service returned no trace entries."
              />
            </>
          ) : (
            <div className="empty-state">
              <strong>Not simulated yet</strong>
              Choose a role and dimensions, then run the simulation.
            </div>
          )}
        </div>
      </Panel>
    </>
  );
}
