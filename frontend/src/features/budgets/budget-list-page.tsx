import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { fiscalYearLabel, formatDate } from "@/features/ledger/format";
import { fiscalYearsQueryOptions } from "@/features/ledger/queries";
import type { ApiResult } from "@/lib/api/client";
import { t } from "@/lib/labels";
import {
  copyBudget,
  createBudget,
  type BudgetCopyInput,
  type BudgetDetail,
  type BudgetOut,
  type BudgetStatus,
} from "./api";
import { CopyBudgetDialog, NewBudgetDialog } from "./dialogs";
import { budgetKeys, budgetsQueryOptions } from "./queries";
import { BudgetStatusPill } from "./status";

export function BudgetListPage({ canEdit }: { canEdit: boolean }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [yearInput, setYearInput] = useState("");
  const [statusInput, setStatusInput] = useState<BudgetStatus | "">("");
  const [params, setParams] = useState({ page: 1, fiscalYearId: "", status: "" as BudgetStatus | "" });
  const [creating, setCreating] = useState(false);
  const [copying, setCopying] = useState<BudgetOut | null>(null);

  const query = useQuery(budgetsQueryOptions(params));
  const years = useQuery(fiscalYearsQueryOptions()).data ?? [];
  const yearLabel = (row: BudgetOut) => {
    const year = years.find((item) => item.id === row.fiscal_year_id);
    return year ? fiscalYearLabel(year) : (row.fiscal_year_name ?? "—");
  };

  const openDraft = async (result: ApiResult<BudgetDetail>) => {
    await queryClient.invalidateQueries({ queryKey: budgetKeys.lists });
    showToast(t("budgets.draft-created", "Draft created."));
    await navigate({ to: "/finance/budgets/$budgetId", params: { budgetId: result.data.id } });
  };
  const create = useMutation({ mutationFn: createBudget, onSuccess: openDraft });
  const copy = useMutation({
    mutationFn: ({ id, input }: { id: string; input: BudgetCopyInput }) => copyBudget(id, input),
    onSuccess: openDraft,
  });
  const notCreated = t("budgets.draft-not-created", "The draft could not be created.");

  const columns: DataTableColumn<BudgetOut>[] = [
    {
      key: "name",
      header: t("common.name", "Name"),
      render: (row) => (
        <Link className="row-link" to="/finance/budgets/$budgetId" params={{ budgetId: row.id }}>
          {row.name}
        </Link>
      ),
    },
    { key: "year", header: t("budgets.fiscal-year", "Fiscal year"), render: yearLabel },
    {
      key: "version",
      header: t("budgets.version", "Version"),
      numeric: true,
      render: (row) => row.version_number,
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => <BudgetStatusPill status={row.status} />,
    },
    {
      key: "activated",
      header: t("budgets.activated", "Activated"),
      render: (row) =>
        row.activated_at ? `${formatDate(row.activated_at)} · ${row.activated_by}` : "—",
    },
    {
      key: "changed",
      header: t("budgets.last-changed", "Last changed"),
      render: (row) => `${formatDate(row.updated_at)} · ${row.updated_by}`,
    },
    ...(canEdit
      ? [
          {
            key: "actions",
            header: t("common.action", "Action"),
            render: (row: BudgetOut) => (
              <button
                type="button"
                className="row-action"
                aria-label={t("budgets.copy-named", "Copy {name}, version {version}", {
                  name: row.name,
                  version: row.version_number,
                })}
                onClick={() => {
                  copy.reset();
                  setCopying(row);
                }}
              >
                {t("budgets.copy", "Copy")}
              </button>
            ),
          },
        ]
      : []),
  ];

  const filtered = params.fiscalYearId !== "" || params.status !== "";

  return (
    <>
      <PageHeader
        title={t("budgets.budgets", "Budgets")}
        subtitle={t(
          "budgets.list-subtitle",
          "One active budget for each fiscal year. Budgets never post to the accounts.",
        )}
        breadcrumbs={[
          { label: t("common.finance", "Finance") },
          { label: t("budgets.budgets", "Budgets") },
        ]}
        actions={
          canEdit ? (
            <Button
              variant="primary"
              onClick={() => {
                create.reset();
                setCreating(true);
              }}
            >
              {t("budgets.new-budget", "New budget")}
            </Button>
          ) : null
        }
      />
      <Panel aria-labelledby="budgets-title">
        <PanelHead
          title={t("budgets.versions", "Budget versions")}
          id="budgets-title"
          meta={
            query.data
              ? t("common.total-records", "{total} records", { total: query.data.pagination.total })
              : t("common.loading", "Loading")
          }
        />
        <form
          className="filter-bar"
          aria-label={t("budgets.filters", "Budget filters")}
          onSubmit={(event) => {
            event.preventDefault();
            setParams({ page: 1, fiscalYearId: yearInput, status: statusInput });
          }}
        >
          <div className="filter-field">
            <label htmlFor="budget-year">{t("budgets.fiscal-year", "Fiscal year")}</label>
            <Select id="budget-year" value={yearInput} onChange={(event) => setYearInput(event.target.value)}>
              <option value="">{t("common.all", "All")}</option>
              {years.map((year) => (
                <option key={year.id} value={year.id}>
                  {fiscalYearLabel(year)}
                </option>
              ))}
            </Select>
          </div>
          <div className="filter-field">
            <label htmlFor="budget-status">{t("common.status", "Status")}</label>
            <Select
              id="budget-status"
              value={statusInput}
              onChange={(event) => setStatusInput(event.target.value as BudgetStatus | "")}
            >
              <option value="">{t("common.all", "All")}</option>
              <option value="DRAFT">{t("budgets.draft", "Draft")}</option>
              <option value="ACTIVE">{t("common.active", "Active")}</option>
              <option value="ARCHIVED">{t("budgets.archived", "Archived")}</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
            <Button
              onClick={() => {
                setYearInput("");
                setStatusInput("");
                setParams({ page: 1, fiscalYearId: "", status: "" });
              }}
            >
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("budgets.loading-budgets", "Loading budgets")}</strong>
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("budgets.list-not-loaded", "The budgets could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
            </div>
          </PanelBody>
        ) : (
          <>
            <DataTable
              columns={columns}
              rows={query.data.data}
              getRowKey={(row) => row.id}
              caption={t(
                "budgets.list-caption",
                "Budget versions with fiscal year, status and who last changed them.",
              )}
              emptyTitle={
                filtered
                  ? t("budgets.no-matching-budgets", "No matching budgets")
                  : t("budgets.no-budgets", "No budgets yet")
              }
              emptyMessage={
                filtered
                  ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                  : t("budgets.no-budgets-note", "Create a draft for a fiscal year to start planning.")
              }
            />
            <PanelFoot>
              <Pagination
                page={query.data.pagination.page}
                pageSize={query.data.pagination.page_size}
                total={query.data.pagination.total}
                unit={t("budgets.unit", "budgets")}
                onPageChange={(page) => setParams({ ...params, page })}
              />
            </PanelFoot>
          </>
        )}
      </Panel>
      {creating ? (
        <NewBudgetDialog
          busy={create.isPending}
          error={create.isError ? apiErrorMessage(create.error, notCreated) : null}
          onSubmit={(input) => create.mutate(input)}
          onClose={() => setCreating(false)}
        />
      ) : null}
      {copying ? (
        <CopyBudgetDialog
          budget={copying}
          busy={copy.isPending}
          error={copy.isError ? apiErrorMessage(copy.error, notCreated) : null}
          onSubmit={(input) => copy.mutate({ id: copying.id, input })}
          onClose={() => setCopying(null)}
        />
      ) : null}
    </>
  );
}
