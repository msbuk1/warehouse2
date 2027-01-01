import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { yearBudgetsQueryOptions } from "@/features/budgets/queries";
import type { FiscalYearOut } from "@/features/ledger/api";
import { fiscalYearLabel, formatDate, formatMoneyGBP, formatPeriod } from "@/features/ledger/format";
import { fiscalYearsQueryOptions } from "@/features/ledger/queries";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";
import type { BudgetVarianceRowOut, VarianceFiguresOut } from "./api";
import { DimensionControls } from "./dimension-controls";
import { cleanExportParams } from "./format";
import { GlTreeTable, TotalsStrip } from "./gl-tree-table";
import { budgetVarianceQueryOptions } from "./queries";
import {
  AccountDrill,
  ParamActions,
  ReportError,
  ReportLoading,
  ToggleField,
  type ReportSearchProps,
} from "./report-page-bits";
import { ReportShell } from "./report-shell";

export interface BudgetVarianceSearch {
  fiscalYearId: string;
  budgetId: string;
  periodFrom: string;
  periodTo: string;
  view: "period" | "ytd";
  showZeros: boolean;
  dimensionId: string;
  dimensionMode: string;
  dimensionValueId: string;
  page: number;
}

const PAGE_SIZE = 20;
const TITLE = t("reporting.budget-vs-actual", "Budget vs actual");

/** Follows the server: the year and period that today falls in. */
function currentChoice(years: FiscalYearOut[]) {
  const today = new Date().toISOString().slice(0, 10);
  const holds = (span: { start_date: string; end_date: string }) =>
    span.start_date <= today && today <= span.end_date;
  const year = years.find(holds);
  const period = year?.periods.find(holds);
  return { yearId: year?.id ?? "", period: period ? String(period.period_number) : "" };
}

function outcomeLabel(outcome: VarianceFiguresOut["outcome"]): string {
  if (outcome === "FAVOURABLE") return t("reporting.favourable", "Favourable");
  if (outcome === "ADVERSE") return t("reporting.adverse", "Adverse");
  return "—";
}

function percentage(figures: VarianceFiguresOut): string {
  return figures.variance_percentage === null ? "—" : `${figures.variance_percentage}%`;
}

function money(amount: string | null): string {
  return amount === null ? "—" : formatMoneyGBP(amount);
}

export function BudgetVariancePage({
  search,
  onSearchChange,
  canExport,
}: ReportSearchProps<BudgetVarianceSearch>) {
  // Undefined means "not touched": the field then shows what the report used.
  const [draft, setDraft] = useState<Partial<BudgetVarianceSearch>>({});
  const [periodError, setPeriodError] = useState(false);

  const query = useQuery(
    budgetVarianceQueryOptions({
      fiscalYearId: search.fiscalYearId,
      budgetId: search.budgetId,
      periodFrom: search.periodFrom,
      periodTo: search.periodTo,
      showZeros: search.showZeros,
      dimensionId: search.dimensionId || undefined,
      dimensionMode: (search.dimensionMode || undefined) as "group" | "filter" | undefined,
      dimensionValueId: search.dimensionValueId || undefined,
      page: search.page,
      pageSize: PAGE_SIZE,
    }),
  );
  // After a failed run the earlier figures belong to other choices.
  const data = query.isError ? undefined : query.data;
  const meta = data?.meta;

  const years = useQuery(fiscalYearsQueryOptions()).data ?? [];
  const current = currentChoice(years);
  const shownYearId = search.fiscalYearId || meta?.fiscal_year_id || current.yearId;
  const yearId = draft.fiscalYearId ?? shownYearId;
  const year = years.find((item) => item.id === yearId);
  const sameYear = yearId === shownYearId;
  const usedFrom = search.periodFrom || (meta ? String(meta.period_from) : current.period);
  const usedTo = search.periodTo || (meta ? String(meta.period_to) : current.period);
  const periodFrom = draft.periodFrom ?? (sameYear && usedFrom ? usedFrom : "1");
  const periodTo = draft.periodTo ?? (sameYear && usedTo ? usedTo : "12");
  const budgetId = draft.budgetId ?? (sameYear ? search.budgetId : "");
  const versionsQuery = useQuery(yearBudgetsQueryOptions(yearId));
  const showZeros = draft.showZeros ?? search.showZeros;
  const dimensionId = draft.dimensionId ?? search.dimensionId;
  const dimensionMode = draft.dimensionMode ?? search.dimensionMode;
  const dimensionValueId = draft.dimensionValueId ?? search.dimensionValueId;
  const change = (next: Partial<BudgetVarianceSearch>) => setDraft((old) => ({ ...old, ...next }));

  const apply = () => {
    if (Number(periodFrom) > Number(periodTo)) {
      setPeriodError(true);
      return;
    }
    setPeriodError(false);
    setDraft({});
    onSearchChange({
      ...search,
      fiscalYearId: yearId,
      budgetId,
      periodFrom,
      periodTo,
      showZeros,
      dimensionId,
      dimensionMode,
      dimensionValueId: dimensionMode === "filter" ? dimensionValueId : "",
      page: 1,
    });
  };
  const reset = () => {
    setPeriodError(false);
    setDraft({});
    onSearchChange({
      fiscalYearId: "",
      budgetId: "",
      periodFrom: "",
      periodTo: "",
      view: search.view,
      showZeros: false,
      dimensionId: "",
      dimensionMode: "",
      dimensionValueId: "",
      page: 1,
    });
  };

  const yearToDate = search.view === "ytd";
  const figures = (row: BudgetVarianceRowOut) => (yearToDate ? row.year_to_date : row.period);
  const fromDate = yearToDate ? meta?.year_start_date : meta?.from_date;
  const totals = data
    ? yearToDate
      ? {
          income: data.totals.year_to_date_income,
          expenses: data.totals.year_to_date_expenses,
          profit: data.totals.year_to_date_profit,
        }
      : {
          income: data.totals.period_income,
          expenses: data.totals.period_expenses,
          profit: data.totals.period_profit,
        }
    : null;

  const summary = meta
    ? t("reporting.budget-summary", "{from} to {to} · {budget}, version {version} ({status})", {
        from: formatDate(fromDate),
        to: formatDate(meta.to_date),
        budget: meta.budget_name,
        version: meta.budget_version_number,
        status: sentenceCase(meta.budget_status).toLowerCase(),
      })
    : t(
        "reporting.budget-defaults",
        "Uses the current period and the active budget unless you choose others",
      );
  const dimensionSummary = meta?.dimension_code
    ? ` · ${t("reporting.dimension-dimension-code-dimension-mode", "Dimension {dimensionCode}, {dimensionMode}", {
        dimensionCode: meta.dimension_code,
        dimensionMode: meta.dimension_mode ?? "",
      })}`
    : "";

  const periodSelect = (
    id: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
  ) => (
    <div className="filter-field">
      <label htmlFor={id}>{label}</label>
      <Select
        id={id}
        value={value}
        aria-invalid={periodError ? true : undefined}
        aria-describedby={periodError ? "bva-period-error" : undefined}
        onChange={(event) => onChange(event.target.value)}
      >
        {(year?.periods ?? []).map((period) => (
          <option key={period.id} value={String(period.period_number)}>
            {year ? formatPeriod(year, period.period_number) : String(period.period_number)}
          </option>
        ))}
      </Select>
    </div>
  );

  return (
    <ReportShell
      title={TITLE}
      subtitle={summary}
      printSummary={`${summary}${dimensionSummary}`}
      exportRequest={
        canExport && meta
          ? {
              reportKey: "budget_vs_actual",
              params: cleanExportParams({
                fiscal_year_id: meta.fiscal_year_id,
                budget_id: meta.budget_id,
                period_from: meta.period_from,
                period_to: meta.period_to,
                show_zeros: search.showZeros,
                dimension_id: search.dimensionId,
                dimension_mode: search.dimensionMode,
                dimension_value_id:
                  search.dimensionMode === "filter" ? search.dimensionValueId : undefined,
              }),
            }
          : null
      }
      paramsPanel={
        <Panel aria-label={t("reporting.budget-parameters", "Budget vs actual parameters")}>
          <form
            className="filter-bar"
            aria-label={t("reporting.budget-parameters", "Budget vs actual parameters")}
            onSubmit={(event) => {
              event.preventDefault();
              apply();
            }}
          >
            <div className="filter-field">
              <label htmlFor="bva-year">{t("budgets.fiscal-year", "Fiscal year")}</label>
              <Select
                id="bva-year"
                value={yearId}
                onChange={(event) =>
                  change({
                    fiscalYearId: event.target.value,
                    budgetId: undefined,
                    periodFrom: undefined,
                    periodTo: undefined,
                  })
                }
              >
                {year ? null : (
                  <option value="">
                    {t("budgets.choose-a-fiscal-year", "Choose a fiscal year")}
                  </option>
                )}
                {years.map((item) => (
                  <option key={item.id} value={item.id}>
                    {fiscalYearLabel(item)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="filter-field">
              <label htmlFor="bva-budget">{t("reporting.budget-version", "Budget version")}</label>
              <Select
                id="bva-budget"
                value={budgetId}
                onChange={(event) => change({ budgetId: event.target.value })}
              >
                <option value="">{t("reporting.active-budget", "Active budget")}</option>
                {(versionsQuery.data ?? []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {t("reporting.budget-option", "{version} · {name} ({status})", {
                      version: item.version_number,
                      name: item.name,
                      status: sentenceCase(item.status).toLowerCase(),
                    })}
                  </option>
                ))}
              </Select>
            </div>
            {periodSelect("bva-from", t("common.from", "From"), periodFrom, (value) =>
              change({ periodFrom: value }),
            )}
            {periodSelect("bva-to", t("common.to", "To"), periodTo, (value) =>
              change({ periodTo: value }),
            )}
            <ToggleField
              id="bva-show-zeros"
              label={t("reporting.show-zero-lines", "Show zero lines")}
              checked={showZeros}
              onChange={(value) => change({ showZeros: value })}
            />
            <DimensionControls
              idPrefix="bva"
              dimensionId={dimensionId}
              mode={dimensionMode}
              valueId={dimensionValueId}
              onDimensionChange={(value) => change({ dimensionId: value })}
              onModeChange={(value) => change({ dimensionMode: value })}
              onValueChange={(value) => change({ dimensionValueId: value })}
            />
            <ParamActions onReset={reset} />
          </form>
          {periodError ? (
            <PanelBody>
              <div className="error-state" id="bva-period-error" role="alert">
                {t("reporting.period-order", "The first period must not be after the last.")}
              </div>
            </PanelBody>
          ) : null}
        </Panel>
      }
    >
      <Panel aria-labelledby="budget-variance-title">
        <PanelHead
          title={TITLE}
          id="budget-variance-title"
          meta={
            data
              ? t("reporting.total-rows", "{total} rows", { total: data.pagination.total })
              : undefined
          }
          actions={
            <SegmentedControl
              label={t("reporting.figures-to-show", "Figures to show")}
              value={search.view}
              onChange={(view) =>
                onSearchChange({ ...search, view: view === "ytd" ? "ytd" : "period" })
              }
              options={[
                { value: "period", label: t("reporting.chosen-periods", "Chosen periods") },
                { value: "ytd", label: t("reporting.year-to-date", "Year to date") },
              ]}
            />
          }
        />
        {query.isPending ? (
          <ReportLoading
            label={t(
              "reporting.reading-budget",
              "Reading the budget and the posted journals.",
            )}
          />
        ) : query.isError ? (
          <ReportError
            error={query.error}
            fallback={t(
              "reporting.budget-report-not-loaded",
              "The budget vs actual report could not be loaded.",
            )}
            onRetry={() => void query.refetch()}
          />
        ) : data && totals ? (
          <>
            <PanelBody>
              <TotalsStrip
                items={(
                  [
                    ["income", t("reporting.income-total", "Income total")],
                    ["expenses", t("reporting.expenses-total", "Expenses total")],
                    ["profit", t("reporting.profit-for-period", "Profit for period")],
                  ] as const
                ).map(([key, label]) => ({
                  label,
                  testId: `bva-${key}`,
                  value: (
                    <>
                      {money(totals[key].actual)}
                      <span className="cell-sub">
                        {t("reporting.budget-amount", "Budget {budget}", {
                          budget: money(totals[key].budget),
                        })}
                      </span>
                      <span className="cell-sub">
                        {t("reporting.variance-amount", "Variance {variance} {outcome}", {
                          variance: money(totals[key].variance),
                          outcome: totals[key].outcome
                            ? `· ${outcomeLabel(totals[key].outcome)}`
                            : "",
                        })}
                      </span>
                    </>
                  ),
                }))}
              />
            </PanelBody>
            <GlTreeTable
              rows={data.data}
              caption={t(
                "reporting.budget-caption",
                "Budget, actual and variance for each income and expense account.",
              )}
              columns={[
                {
                  key: "budget",
                  header: t("reporting.budget", "Budget"),
                  value: (row) => figures(row).budget,
                },
                {
                  key: "actual",
                  header: t("reporting.actual", "Actual"),
                  value: (row) => figures(row).actual,
                },
                {
                  key: "variance",
                  header: t("reporting.variance", "Variance"),
                  value: (row) => figures(row).variance,
                },
                {
                  key: "percentage",
                  header: t("reporting.variance-percent", "Variance %"),
                  value: () => null,
                  render: (row) => percentage(figures(row)),
                },
                {
                  key: "outcome",
                  header: t("reporting.outcome", "Outcome"),
                  value: () => null,
                  render: (row) => outcomeLabel(figures(row).outcome),
                },
              ]}
              renderAccount={(row) => (
                <AccountDrill
                  accountId={row.account_id}
                  accountCode={row.account_code}
                  accountName={row.account_name}
                  filled={{ from: fromDate, to: meta?.to_date }}
                />
              )}
              emptyMessage={t(
                "reporting.no-budget-or-actuals",
                "Nothing was budgeted or posted in these periods.",
              )}
            />
            <PanelFoot>
              <Pagination
                page={data.pagination.page}
                pageSize={data.pagination.page_size}
                total={data.pagination.total}
                onPageChange={(page) => onSearchChange({ ...search, page })}
                unit={t("common.rows", "rows")}
              />
            </PanelFoot>
          </>
        ) : null}
      </Panel>
    </ReportShell>
  );
}
