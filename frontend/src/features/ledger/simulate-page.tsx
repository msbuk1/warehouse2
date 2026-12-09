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
      header: "RULE",
      render: (row) => row.rule_id ?? "—",
    },
    {
      key: "outcome",
      header: "OUTCOME",
      render: (row) => row.outcome,
    },
    {
      key: "source",
      header: "SOURCE",
      render: (row) => sourceLabel(row.source),
    },
    {
      key: "account",
      header: "ACCOUNT ID",
      render: (row) => row.account_id ?? "—",
    },
    {
      key: "specificity",
      header: "SPECIFICITY",
      numeric: true,
      render: (row) =>
        row.specificity === null || row.specificity === undefined
          ? "—"
          : String(row.specificity),
    },
    {
      key: "priority",
      header: "PRIORITY",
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
        title="SIMULATE POSTING"
        subtitle="RESOLVE ONE ACCOUNT WITHOUT WRITING · EVERY SIMULATION IS AUDITED"
        breadcrumbs={[
          { label: "FINANCE" },
          { label: "ACCOUNT DETERMINATION", to: "/finance/determination" },
          { label: "SIMULATE POSTING" },
        ]}
        actions={
          <>
            <Link className="btn" to="/finance/determination">
              [ CANCEL ]
            </Link>
          </>
        }
      />

      <Panel aria-labelledby="simulate-title">
        <PanelHead title="SIMULATION" id="simulate-title" meta="NO POSTING" />
        <PanelBody>
          <div className="form-grid">
            <Field
              label="ROLE"
              htmlFor="simulate-role"
              required
              hint="THE POSTING ROLE TO RESOLVE"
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
                    {entry}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="TRANSACTION TYPE"
              htmlFor="simulate-transaction-type"
              required
              hint="GENERIC FALLS BACK TO COMPANY DEFAULTS"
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
                    {entry}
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
              {simulate.isPending ? "[ SIMULATING ... ]" : "[ SIMULATE ]"}
            </Button>
          </div>
        </PanelBody>
      </Panel>

      <Panel aria-labelledby="simulate-result-title">
        <PanelHead title="RESULT" id="simulate-result-title" meta="TRACE" />
        <div data-testid="simulate-result">
          {simulate.isPending ? (
            <div className="empty-state">
              <strong>SIMULATING</strong>
              RESOLVING THE ACCOUNT THROUGH THE RULE TABLE.
            </div>
          ) : simulate.isError ? (
            <PanelBody>
              <div
                className="error-state"
                role="alert"
                data-testid="simulate-error"
              >
                [!]{" "}
                {apiErrorMessage(
                  simulate.error,
                  "THE SIMULATION COULD NOT BE COMPLETED.",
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
                    [!] NOT SET · NO ACCOUNT RESOLVES THIS ROLE.
                  </div>
                )}
                <p className="cell-sub">
                  SOURCE · {sourceLabel(result.source)} · ROLE · {result.role}{" "}
                  · TRANSACTION TYPE · {result.transaction_type}
                </p>
                <p className="cell-sub">
                  THE DETERMINATION SERVICE RETURNS THE RESOLVED ACCOUNT AND
                  TRACE ONLY; NO PROPOSED DEBIT/CREDIT LINES ARE RETURNED.
                </p>
              </PanelBody>
              <DataTable
                columns={traceColumns}
                rows={result.trace}
                getRowKey={(row) =>
                  `${row.rule_id ?? "none"}-${row.outcome}-${row.account_id ?? "none"}`
                }
                caption="Rules considered by the determination service, in rank order, with outcome, source, account, specificity and priority."
                emptyTitle="NO TRACE"
                emptyMessage="THE SERVICE RETURNED NO TRACE ENTRIES."
              />
            </>
          ) : (
            <div className="empty-state">
              <strong>NOT SIMULATED YET</strong>
              CHOOSE A ROLE AND DIMENSIONS, THEN RUN THE SIMULATION.
            </div>
          )}
        </div>
      </Panel>
    </>
  );
}
