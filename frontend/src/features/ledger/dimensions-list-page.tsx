import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { t } from "@/lib/labels";
import { requiredForLabel } from "./constants";
import type { DimensionOut } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  dimensionsQueryOptions,
  dimensionValuesQueryOptions,
} from "./queries";

export interface DimensionsPageProps {
  canEdit: boolean;
}

export function DimensionsPage({ canEdit }: DimensionsPageProps) {
  const query = useQuery(dimensionsQueryOptions());
  const dimensions = useMemo(
    () => query.data?.data ?? [],
    [query.data?.data],
  );

  // Default values are stored as ids; resolve each to its code/name from
  // that dimension's values so the list reads in codes.
  const valuesQueries = useQueries({
    queries: dimensions.map((dimension) =>
      dimensionValuesQueryOptions(dimension.id),
    ),
  });
  const valueLabelById = useMemo(() => {
    const map = new Map<string, string>();
    dimensions.forEach((_dimension, index) => {
      for (const value of valuesQueries[index]?.data?.data ?? []) {
        map.set(value.id, `${value.code} · ${value.name}`);
      }
    });
    return map;
  }, [dimensions, valuesQueries]);

  const defaultLabel = (dimension: DimensionOut) => {
    if (!dimension.default_value_id) {
      return t("common.not-set", "Not set");
    }
    return valueLabelById.get(dimension.default_value_id) ?? "—";
  };

  const columns: DataTableColumn<DimensionOut>[] = [
    {
      key: "code",
      header: t("common.code", "Code"),
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: t("common.name", "Name"),
      render: (row) => (
        <Link
          className="row-link"
          to="/finance/dimensions/$dimensionId"
          params={{ dimensionId: row.id }}
        >
          {row.name}
        </Link>
      ),
    },
    {
      key: "requiredFor",
      header: t("ledger.required-for", "Required for"),
      render: (row) => requiredForLabel(row.required_for),
    },
    {
      key: "defaultValue",
      header: t("ledger.default-value", "Default value"),
      render: (row) => defaultLabel(row),
    },
    {
      key: "active",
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
            to="/finance/dimensions/$dimensionId"
            params={{ dimensionId: row.id }}
          >
            {canEdit ? t("common.edit", "Edit") : t("common.view", "View")}
          </Link>
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("common.dimensions", "Dimensions")}
        subtitle={t("ledger.analysis-segments-for-every-posting-line", "Analysis segments for every posting line")}
        breadcrumbs={[{ label: t("ledger.finance", "Finance") }, { label: t("common.dimensions", "Dimensions") }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/dimensions/new">
              {t("ledger.new-dimension", "New dimension")}
            </Link>
          ) : (
            <span className="cell-sub" data-testid="dimensions-read-only">
              {t(
                "ledger.read-only-accounting-dimension-edit-required",
                "Read only · accounting:dimension:edit required",
              )}
            </span>
          )
        }
      />
      <Panel aria-labelledby="dimensions-title">
        <PanelHead
          title={t("ledger.dimension-registry", "Dimension registry")}
          id="dimensions-title"
          meta={query.data ? t("common.count-records", "{count} records", { count: query.data.data.length }) : t("common.loading", "Loading")}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("ledger.loading-dimensions", "Loading dimensions")}</strong>
            {t("ledger.reading-the-dimension-registry", "Reading the dimension registry.")}
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, t("ledger.the-dimension-list-could-not-be-loaded", "The dimension list could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={dimensions}
            getRowKey={(row) => row.id}
            caption={t(
              "ledger.accounting-dimensions-with-required-for-rule-default",
              "Accounting dimensions with required-for rule, default value and active status.",
            )}
            emptyTitle={t("ledger.no-dimensions", "No dimensions")}
            emptyMessage={t("ledger.no-dimensions-have-been-created-yet", "No dimensions have been created yet.")}
          />
        )}
      </Panel>
    </>
  );
}
