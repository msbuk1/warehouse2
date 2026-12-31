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
import { t } from "@/lib/labels";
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
        `${kind} ${labels.get(id) ?? (mastersPending ? "…" : t("ledger.scope-unknown", "unknown"))}`,
      );
    }
  };
  add(t("ledger.scope-product", "Product"), rule.product_id);
  add(t("ledger.scope-category", "Category"), rule.product_category_code);
  add(t("ledger.scope-warehouse", "Warehouse"), rule.warehouse_id);
  add(t("ledger.scope-supplier", "Supplier"), rule.supplier_id);
  add(t("ledger.scope-customer", "Customer"), rule.customer_id);
  add(t("ledger.scope-group", "Group"), rule.customer_group_id);
  if (rule.country) {
    parts.push(t("ledger.country-code", "Country {code}", { code: rule.country }));
  }
  return parts.length > 0 ? parts.join(" · ") : t("common.company-default", "Company default");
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
      labels.set(row.code, `${row.code} · ${row.name}`);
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
      showToast(t("ledger.determination-rule-deactivated", "Determination rule deactivated."));
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("ledger.the-rule-could-not-be-deactivated", "The rule could not be deactivated.")),
      );
    },
  });

  const columns: DataTableColumn<DeterminationRuleOut>[] = [
    {
      key: "role",
      header: t("common.role", "Role"),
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
      header: t("ledger.transaction-type", "Transaction type"),
      render: (row) => sentenceCase(row.transaction_type),
    },
    {
      key: "scope",
      header: t("common.scope", "Scope"),
      render: (row) => scopeLabel(row, dimensionLabels, mastersPending),
    },
    {
      key: "account",
      header: t("common.account", "Account"),
      render: (row) => `${row.account_code} — ${row.account_name}`,
    },
    {
      key: "priority",
      header: t("ledger.priority", "Priority"),
      numeric: true,
      render: (row) => String(row.priority),
    },
    {
      key: "validity",
      header: t("ledger.validity", "Validity"),
      render: (row) =>
        t(
          "ledger.valid-from-to-valid-to",
          "{validFrom} to {validTo}",
          { validFrom: formatDate(row.valid_from), validTo: row.valid_to ? formatDate(row.valid_to) : t("ledger.open", "open") },
        ),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/finance/determination/$ruleId"
            params={{ ruleId: row.id }}
          >
            {canEdit ? t("common.edit", "Edit") : t("common.view", "View")}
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
              {t("common.action-deactivate", "Deactivate")}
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
        title={t("ledger.account-determination", "Account determination")}
        subtitle={t(
          "ledger.gl-account-rules-most-specific-active-rule",
          "GL account rules · Most specific active rule wins · Ambiguous rules are rejected",
        )}
        breadcrumbs={[{ label: t("ledger.finance", "Finance") }, { label: t("ledger.account-determination", "Account determination") }]}
        actions={
          <>
            {canSimulate ? (
              <Link className="btn" to="/finance/simulate">
                {t("ledger.simulate-posting", "Simulate posting")}
              </Link>
            ) : null}
            {canEdit ? (
              <Link className="btn btn-primary" to="/finance/determination/new">
                {t("ledger.new-rule", "New rule")}
              </Link>
            ) : (
              <span className="cell-sub" data-testid="determination-list-read-only">
                {t(
                  "ledger.read-only-accounting-determination-edit-required",
                  "Read only · accounting:determination:edit required",
                )}
              </span>
            )}
          </>
        }
      />
      <Panel aria-labelledby="determination-title">
        <PanelHead
          title={t("ledger.determination-rules", "Determination rules")}
          id="determination-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("ledger.determination-rule-filters", "Determination rule filters")}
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
            <label htmlFor="determination-filter-role">{t("common.role", "Role")}</label>
            <Select
              id="determination-filter-role"
              value={roleInput}
              onChange={(event) => setRoleInput(event.target.value)}
            >
              <option value="">{t("ledger.all-roles", "All roles")}</option>
              {ACCOUNT_ROLES.map((role) => (
                <option key={role} value={role}>
                  {sentenceCase(role)}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="determination-filter-type">{t("ledger.transaction-type", "Transaction type")}</label>
            <Select
              id="determination-filter-type"
              value={typeInput}
              onChange={(event) => setTypeInput(event.target.value)}
            >
              <option value="">{t("ledger.all-types", "All types")}</option>
              {DETERMINATION_TRANSACTION_TYPES.map((entry) => (
                <option key={entry} value={entry}>
                  {sentenceCase(entry)}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="determination-filter-status">{t("common.status", "Status")}</label>
            <Select
              id="determination-filter-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as StatusFilter)
              }
            >
              <option value="all">{t("common.all", "All")}</option>
              <option value="active">{t("common.active", "Active")}</option>
              <option value="inactive">{t("common.inactive", "Inactive")}</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setRoleInput("");
                setTypeInput("");
                setStatusInput("all");
                setApplied({ role: "", transactionType: "", isActive: undefined });
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("ledger.loading-rules", "Loading rules")}</strong>
            {t("ledger.reading-the-account-determination-rules", "Reading the account determination rules.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t("ledger.the-rule-list-could-not-be-loaded", "The rule list could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption={t(
              "ledger.account-determination-rules-with-role-transaction-type",
              "Account determination rules with role, transaction type, scope, account, priority, validity and status.",
            )}
            emptyTitle={filterActive ? t("ledger.no-matching-rules", "No matching rules") : t("ledger.no-rules", "No rules")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "ledger.no-determination-rules-have-been-created-yet",
                  "No determination rules have been created yet.",
                )
            }
          />
        )}
      </Panel>
      <ConfirmDialog
        open={pendingDeactivate !== null}
        title={t("ledger.deactivate-rule", "Deactivate rule")}
        description={
          pendingDeactivate
            ? t(
              "ledger.role-account-code-account-name-the-rule-is-deactivated",
              "{role} · {accountCode} — {accountName}. The rule is deactivated, not deleted, and stops resolving new postings.",
              { role: sentenceCase(pendingDeactivate.role), accountCode: pendingDeactivate.account_code, accountName: pendingDeactivate.account_name },
            )
            : undefined
        }
        confirmLabel={t("common.action-deactivate", "Deactivate")}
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
