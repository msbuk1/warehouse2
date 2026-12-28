import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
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
      return "Not set";
    }
    return valueLabelById.get(dimension.default_value_id) ?? "—";
  };

  const columns: DataTableColumn<DimensionOut>[] = [
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "Name",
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
      header: "Required for",
      render: (row) => requiredForLabel(row.required_for),
    },
    {
      key: "defaultValue",
      header: "Default value",
      render: (row) => defaultLabel(row),
    },
    {
      key: "active",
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
            to="/finance/dimensions/$dimensionId"
            params={{ dimensionId: row.id }}
          >
            {canEdit ? "Edit" : "View"}
          </Link>
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Dimensions"
        subtitle="Analysis segments for every posting line"
        breadcrumbs={[{ label: "Finance" }, { label: "Dimensions" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/dimensions/new">
              New dimension
            </Link>
          ) : (
            <span className="cell-sub" data-testid="dimensions-read-only">
              Read only · accounting:dimension:edit required
            </span>
          )
        }
      />
      <Panel aria-labelledby="dimensions-title">
        <PanelHead
          title="Dimension registry"
          id="dimensions-title"
          meta={query.data ? `${query.data.data.length} records` : "Loading"}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading dimensions</strong>
            Reading the dimension registry.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The dimension list could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={dimensions}
            getRowKey={(row) => row.id}
            caption="Accounting dimensions with required-for rule, default value and active status."
            emptyTitle="No dimensions"
            emptyMessage="No dimensions have been created yet."
          />
        )}
      </Panel>
    </>
  );
}
