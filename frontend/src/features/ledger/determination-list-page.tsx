import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  productCategoriesQueryOptions,
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import {
  customerGroupsQueryOptions,
  customersQueryOptions,
  suppliersQueryOptions,
} from "@/features/partners/queries";
import type { DeterminationRuleOut } from "./api";
import {
  ACCOUNT_ROLES,
  DETERMINATION_TRANSACTION_TYPES,
} from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { formatDate } from "./format";
import {
  deactivateDeterminationRuleAndInvalidate,
  determinationRulesQueryOptions,
} from "./queries";
import { sentenceCase } from "@/lib/wording";

export interface DeterminationListPageProps {
  canEdit: boolean;
  canSimulate: boolean;
}

type StatusFilter = "all" | "active" | "inactive";

function scopeLabel(
  rule: DeterminationRuleOut,
  labels: Map<string, string>,
  mastersPending: boolean,
): string {
  const parts: string[] = [];
  const add = (kind: string, id: string | null) => {
    if (id) {
      parts.push(
        `${kind} ${labels.get(id) ?? (mastersPending ? "…" : "unknown")}`,
      );
    }
  };
  add("Product", rule.product_id);
  add("Category", rule.product_category_id);
  add("Warehouse", rule.warehouse_id);
  add("Supplier", rule.supplier_id);
  add("Customer", rule.customer_id);
  add("Group", rule.customer_group_id);
  if (rule.country) {
    parts.push(`Country ${rule.country}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "Company default";
}

export function DeterminationListPage({
  canEdit,
  canSimulate,
}: DeterminationListPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [roleInput, setRoleInput] = useState("");
  const [typeInput, setTypeInput] = useState("");
  const [statusInput, setStatusInput] = useState<StatusFilter>("all");
  const [applied, setApplied] = useState<{
    role: string;
    transactionType: string;
    isActive: boolean | undefined;
  }>({ role: "", transactionType: "", isActive: undefined });
  const [pendingDeactivate, setPendingDeactivate] =
    useState<DeterminationRuleOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const query = useQuery(
    determinationRulesQueryOptions({
      page: 1,
      pageSize: 100,
      role: applied.role || undefined,
      transactionType: applied.transactionType || undefined,
      isActive: applied.isActive,
    }),
  );

  // Dimension labels for the scope column; lists are shared cache entries
  // with the pickers, and a missing label falls back to the record id.
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const categoriesQuery = useQuery(
    productCategoriesQueryOptions({ pageSize: 100 }),
  );
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));
  const customersQuery = useQuery(customersQueryOptions({ pageSize: 100 }));
  const customerGroupsQuery = useQuery(
    customerGroupsQueryOptions({ pageSize: 100 }),
  );

  const dimensionLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const row of warehousesQuery.data?.data ?? []) {
      labels.set(row.id, `${row.code} · ${row.name}`);
    }
    for (const row of categoriesQuery.data?.data ?? []) {
      labels.set(row.id, `${row.code} · ${row.name}`);
    }
    for (const row of productsQuery.data?.data ?? []) {
      labels.set(row.id, `${row.sku} · ${row.description}`);
    }
    for (const row of suppliersQuery.data?.data ?? []) {
      labels.set(row.id, `${row.code} · ${row.name}`);
    }
    for (const row of customersQuery.data?.data ?? []) {
      labels.set(row.id, `${row.code} · ${row.name}`);
    }
    for (const row of customerGroupsQuery.data?.data ?? []) {
      labels.set(row.id, `${row.code} · ${row.name}`);
    }
    return labels;
  }, [
    warehousesQuery.data?.data,
    categoriesQuery.data?.data,
    productsQuery.data?.data,
    suppliersQuery.data?.data,
    customersQuery.data?.data,
    customerGroupsQuery.data?.data,
  ]);

  const mastersPending =
    warehousesQuery.isPending ||
    categoriesQuery.isPending ||
    productsQuery.isPending ||
    suppliersQuery.isPending ||
    customersQuery.isPending ||
    customerGroupsQuery.isPending;

  const deactivate = useMutation({
    mutationFn: (rule: DeterminationRuleOut) =>
      deactivateDeterminationRuleAndInvalidate(queryClient, rule.id),
    onSuccess: () => {
      showToast("Determination rule deactivated.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The rule could not be deactivated."),
      );
    },
  });

  const columns: DataTableColumn<DeterminationRuleOut>[] = [
    {
      key: "role",
      header: "Role",
      render: (row) => (
        <Link
          className="row-link"
          to="/finance/determination/$ruleId"
          params={{ ruleId: row.id }}
        >
          {sentenceCase(row.role)}
        </Link>
      ),
    },
    {
      key: "transactionType",
      header: "Transaction type",
      render: (row) => sentenceCase(row.transaction_type),
    },
    {
      key: "scope",
      header: "Scope",
      render: (row) => scopeLabel(row, dimensionLabels, mastersPending),
    },
    {
      key: "account",
      header: "Account",
      render: (row) => `${row.account_code} — ${row.account_name}`,
    },
    {
      key: "priority",
      header: "Priority",
      numeric: true,
      render: (row) => String(row.priority),
    },
    {
      key: "validity",
      header: "Validity",
      render: (row) =>
        `${formatDate(row.valid_from)} to ${row.valid_to ? formatDate(row.valid_to) : "open"}`,
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/finance/determination/$ruleId"
            params={{ ruleId: row.id }}
          >
            {canEdit ? "Edit" : "View"}
          </Link>
          {canEdit && row.is_active ? (
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setDeactivateError(null);
                setPendingDeactivate(row);
              }}
            >
              Deactivate
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const filterActive =
    applied.role !== "" ||
    applied.transactionType !== "" ||
    applied.isActive !== undefined;

  return (
    <>
      <PageHeader
        title="Account determination"
        subtitle="GL account rules · Most specific active rule wins · Ambiguous rules are rejected"
        breadcrumbs={[{ label: "Finance" }, { label: "Account determination" }]}
        actions={
          <>
            {canSimulate ? (
              <Link className="btn" to="/finance/simulate">
                Simulate posting
              </Link>
            ) : null}
            {canEdit ? (
              <Link className="btn btn-primary" to="/finance/determination/new">
                New rule
              </Link>
            ) : (
              <span className="cell-sub" data-testid="determination-list-read-only">
                Read only · accounting:determination:edit required
              </span>
            )}
          </>
        }
      />
      <Panel aria-labelledby="determination-title">
        <PanelHead
          title="Determination rules"
          id="determination-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Determination rule filters"
          onSubmit={(event) => {
            event.preventDefault();
            setApplied({
              role: roleInput,
              transactionType: typeInput,
              isActive:
                statusInput === "active"
                  ? true
                  : statusInput === "inactive"
                    ? false
                    : undefined,
            });
          }}
        >
          <div className="filter-field">
            <label htmlFor="determination-filter-role">Role</label>
            <Select
              id="determination-filter-role"
              value={roleInput}
              onChange={(event) => setRoleInput(event.target.value)}
            >
              <option value="">All roles</option>
              {ACCOUNT_ROLES.map((role) => (
                <option key={role} value={role}>
                  {sentenceCase(role)}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="determination-filter-type">Transaction type</label>
            <Select
              id="determination-filter-type"
              value={typeInput}
              onChange={(event) => setTypeInput(event.target.value)}
            >
              <option value="">All types</option>
              {DETERMINATION_TRANSACTION_TYPES.map((entry) => (
                <option key={entry} value={entry}>
                  {sentenceCase(entry)}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="determination-filter-status">Status</label>
            <Select
              id="determination-filter-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StatusFilter)
              }
            >
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setRoleInput("");
                setTypeInput("");
                setStatusInput("all");
                setApplied({ role: "", transactionType: "", isActive: undefined });
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading rules</strong>
            Reading the account determination rules.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The rule list could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Account determination rules with role, transaction type, scope, account, priority, validity and status."
            emptyTitle={filterActive ? "No matching rules" : "No rules"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "No determination rules have been created yet."
            }
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="Deactivate rule"
        description={
          pendingDeactivate
            ? `${sentenceCase(pendingDeactivate.role)} · ${pendingDeactivate.account_code} — ${pendingDeactivate.account_name}. The rule is deactivated, not deleted, and stops resolving new postings.`
            : undefined
        }
        confirmLabel="Deactivate"
        busy={deactivate.isPending}
        error={deactivateError}
        onConfirm={() => {
          if (pendingDeactivate) {
            deactivate.mutate(pendingDeactivate);
          }
        }}
        onClose={() => {
          if (!deactivate.isPending) {
            setPendingDeactivate(null);
            setDeactivateError(null);
          }
        }}
      />
    </>
  );
}
