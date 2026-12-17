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
        `${kind} ${labels.get(id) ?? (mastersPending ? "…" : "UNKNOWN")}`,
      );
    }
  };
  add("PRODUCT", rule.product_id);
  add("CATEGORY", rule.product_category_id);
  add("WAREHOUSE", rule.warehouse_id);
  add("SUPPLIER", rule.supplier_id);
  add("CUSTOMER", rule.customer_id);
  add("GROUP", rule.customer_group_id);
  if (rule.country) {
    parts.push(`COUNTRY ${rule.country}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "COMPANY DEFAULT";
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
      showToast("DETERMINATION RULE DEACTIVATED.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE RULE COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const columns: DataTableColumn<DeterminationRuleOut>[] = [
    {
      key: "role",
      header: "ROLE",
      render: (row) => (
        <Link
          className="row-link"
          to="/finance/determination/$ruleId"
          params={{ ruleId: row.id }}
        >
          {row.role}
        </Link>
      ),
    },
    {
      key: "transactionType",
      header: "TRANSACTION TYPE",
      render: (row) => row.transaction_type,
    },
    {
      key: "scope",
      header: "SCOPE",
      render: (row) => scopeLabel(row, dimensionLabels, mastersPending),
    },
    {
      key: "account",
      header: "ACCOUNT",
      render: (row) => `${row.account_code} — ${row.account_name}`,
    },
    {
      key: "priority",
      header: "PRIORITY",
      numeric: true,
      render: (row) => String(row.priority),
    },
    {
      key: "validity",
      header: "VALIDITY",
      render: (row) =>
        `${formatDate(row.valid_from)} TO ${row.valid_to ? formatDate(row.valid_to) : "OPEN"}`,
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "ACTIVE" : "INACTIVE"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/finance/determination/$ruleId"
            params={{ ruleId: row.id }}
          >
            {canEdit ? "[ EDIT ]" : "[ VIEW ]"}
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
              [ DEACTIVATE ]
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
        title="ACCOUNT DETERMINATION"
        subtitle="GL ACCOUNT RULES · MOST SPECIFIC ACTIVE RULE WINS · AMBIGUOUS RULES ARE REJECTED"
        breadcrumbs={[{ label: "FINANCE" }, { label: "ACCOUNT DETERMINATION" }]}
        actions={
          <>
            {canSimulate ? (
              <Link className="btn" to="/finance/simulate">
                [ SIMULATE POSTING ]
              </Link>
            ) : null}
            {canEdit ? (
              <Link className="btn btn-primary" to="/finance/determination/new">
                [ NEW RULE ]
              </Link>
            ) : (
              <span className="cell-sub" data-testid="determination-list-read-only">
                READ ONLY · accounting:determination:edit REQUIRED
              </span>
            )}
          </>
        }
      />
      <Panel aria-labelledby="determination-title">
        <PanelHead
          title="DETERMINATION RULES"
          id="determination-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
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
            <label htmlFor="determination-filter-role">ROLE</label>
            <Select
              id="determination-filter-role"
              value={roleInput}
              onChange={(event) => setRoleInput(event.target.value)}
            >
              <option value="">ALL ROLES</option>
              {ACCOUNT_ROLES.map((role) => (
                <option key={role} value={role}>
                  {role}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="determination-filter-type">TRANSACTION TYPE</label>
            <Select
              id="determination-filter-type"
              value={typeInput}
              onChange={(event) => setTypeInput(event.target.value)}
            >
              <option value="">ALL TYPES</option>
              {DETERMINATION_TRANSACTION_TYPES.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="determination-filter-status">STATUS</label>
            <Select
              id="determination-filter-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StatusFilter)
              }
            >
              <option value="all">ALL</option>
              <option value="active">ACTIVE</option>
              <option value="inactive">INACTIVE</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setRoleInput("");
                setTypeInput("");
                setStatusInput("all");
                setApplied({ role: "", transactionType: "", isActive: undefined });
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING RULES</strong>
            READING THE ACCOUNT DETERMINATION RULES.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                query.error,
                "THE RULE LIST COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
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
            emptyTitle={filterActive ? "NO MATCHING RULES" : "NO RULES"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO DETERMINATION RULES HAVE BEEN CREATED YET."
            }
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="DEACTIVATE RULE"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.role} · ${pendingDeactivate.account_code} — ${pendingDeactivate.account_name}. THE RULE IS DEACTIVATED, NOT DELETED, AND STOPS RESOLVING NEW POSTINGS.`
            : undefined
        }
        confirmLabel="[ DEACTIVATE ]"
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
