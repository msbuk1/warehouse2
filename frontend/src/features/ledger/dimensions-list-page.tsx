import { useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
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
      return "NOT SET";
    }
    return valueLabelById.get(dimension.default_value_id) ?? "—";
  };

  const columns: DataTableColumn<DimensionOut>[] = [
    {
      key: "code",
      header: "CODE",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "NAME",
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
      header: "REQUIRED FOR",
      render: (row) => row.required_for,
    },
    {
      key: "defaultValue",
      header: "DEFAULT VALUE",
      render: (row) => defaultLabel(row),
    },
    {
      key: "active",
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
            to="/finance/dimensions/$dimensionId"
            params={{ dimensionId: row.id }}
          >
            {canEdit ? "[ EDIT ]" : "[ VIEW ]"}
          </Link>
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="DIMENSIONS"
        subtitle="ANALYSIS SEGMENTS FOR EVERY POSTING LINE"
        breadcrumbs={[{ label: "FINANCE" }, { label: "DIMENSIONS" }]}
        actions={
          canEdit ? (
            <Link className="btn btn-primary" to="/finance/dimensions/new">
              [ NEW DIMENSION ]
            </Link>
          ) : (
            <span className="cell-sub" data-testid="dimensions-read-only">
              READ ONLY · accounting:dimension:edit REQUIRED
            </span>
          )
        }
      />
      <Panel aria-labelledby="dimensions-title">
        <PanelHead
          title="DIMENSION REGISTRY"
          id="dimensions-title"
          meta={query.data ? `${query.data.data.length} RECORDS` : "LOADING"}
        />
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING DIMENSIONS</strong>
            READING THE DIMENSION REGISTRY.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE DIMENSION LIST COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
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
            emptyTitle="NO DIMENSIONS"
            emptyMessage="NO DIMENSIONS HAVE BEEN CREATED YET."
          />
        )}
      </Panel>
    </>
  );
}
