import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { formatQuantity } from "@/features/inventory/format";
import { balancesQueryOptions } from "@/features/inventory/queries";
import {
  compareDecimalStrings,
  sumDecimalStrings,
} from "@/features/ledger/format";
import type { SalesOrderLineOut } from "@/features/sales/api";
import type {
  AllocationOut,
  AllocationRunOut,
  ShipmentListOut,
} from "./api";
import {
  ALLOCATABLE_STATUSES,
  allocationStateLabel,
  allocationStateTone,
  derivedLineAllocationState,
  derivedLineAllocationStateTone,
  lineAllocationPercent,
  lineOutstanding,
  lineShortfall,
  orderAllocationVerdict,
} from "./constants";
import { apiErrorMessage } from "./errors";
import {
  allocateSalesOrderAndInvalidate,
  allocationsQueryOptions,
  createShipmentsAndInvalidate,
  releaseAllocationAndInvalidate,
  shipmentsForOrderQueryOptions,
} from "./queries";
import { sentenceCase } from "@/lib/wording";

export interface AllocationSectionProps {
  salesOrderId: string;
  status: number | null;
  lines?: SalesOrderLineOut[];
  /** Header required date, shown in the order verdict strip. */
  requiredDate?: string | null;
  canViewAllocations: boolean;
  canAllocate: boolean;
  canRelease: boolean;
  canCreateShipment: boolean;
  canViewShipments: boolean;
  /** Show on-hand / reserved / available stock figures per line. */
  showStockFigures?: boolean;
}

interface StockFigures {
  onHand: string;
  allocated: string;
  available: string;
}

function productSkuForLine(
  linesById: Map<string, SalesOrderLineOut>,
  allocation: AllocationOut,
): string {
  const line = linesById.get(allocation.sales_order_line_id);
  return line?.product_sku ?? "—";
}

function lotSerialLabel(allocation: AllocationOut): string {
  return allocation.serial_number ?? allocation.lot_number ?? "—";
}

/**
 * Allocations and linked shipments for one sales order (feature 16).
 * Shared by the allocations worklist detail and the sales-order
 * screen: per-line ordered / allocated / fulfilled / outstanding with
 * the derived allocation state and plain shortfalls, the allocation
 * rows themselves (location, lot/serial, stock quantity, state), a
 * re-run of allocation, release of active rows, and shipment creation
 * from the active allocations. Allocation is a reservation only —
 * never shown as a stock movement.
 */
export function AllocationSection({
  salesOrderId,
  status,
  lines,
  requiredDate,
  canViewAllocations,
  canAllocate,
  canRelease,
  canCreateShipment,
  canViewShipments,
  showStockFigures = false,
}: AllocationSectionProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [lastRun, setLastRun] = useState<AllocationRunOut | null>(null);
  const [allocateBusy, setAllocateBusy] = useState(false);
  const [allocateError, setAllocateError] = useState<string | null>(null);
  const [releaseTarget, setReleaseTarget] =
    useState<AllocationOut | null>(null);
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdNumbers, setCreatedNumbers] = useState<
    Array<{ id: string; documentNumber: string }>
  >([]);

  const allocationsQuery = useQuery(
    allocationsQueryOptions(salesOrderId, canViewAllocations),
  );
  const shipmentsQuery = useQuery(
    shipmentsForOrderQueryOptions(salesOrderId, canViewShipments),
  );

  const stockPairs = useMemo(() => {
    if (!showStockFigures || !lines) {
      return [] as Array<{ key: string; productId: string; warehouseId: string }>;
    }
    const seen = new Map<string, { productId: string; warehouseId: string }>();
    for (const line of lines) {
      const warehouseId = line.warehouse_id;
      if (!warehouseId) continue;
      const key = `${line.product_id}|${warehouseId}`;
      if (!seen.has(key)) {
        seen.set(key, { productId: line.product_id, warehouseId });
      }
    }
    return [...seen.entries()].map(([key, pair]) => ({ key, ...pair }));
  }, [lines, showStockFigures]);

  const balanceQueries = useQueries({
    queries: stockPairs.map((pair) => ({
      ...balancesQueryOptions({
        productId: pair.productId,
        warehouseId: pair.warehouseId,
        pageSize: 100,
      }),
      retry: false,
    })),
  });

  const stockByPair = useMemo(() => {
    const figures = new Map<string, StockFigures>();
    stockPairs.forEach((pair, index) => {
      const rows = balanceQueries[index]?.data?.data ?? [];
      const scoped = rows.filter((row) => row.warehouse_id === pair.warehouseId);
      figures.set(pair.key, {
        onHand: sumDecimalStrings(scoped.map((row) => row.on_hand)),
        allocated: sumDecimalStrings(scoped.map((row) => row.allocated)),
        available: sumDecimalStrings(scoped.map((row) => row.available)),
      });
    });
    return figures;
  }, [balanceQueries, stockPairs]);

  const linesById = useMemo(
    () => new Map((lines ?? []).map((line) => [line.id, line])),
    [lines],
  );

  const verdict = useMemo(() => orderAllocationVerdict(lines ?? []), [lines]);
  const verdictText = `Fully allocated ${verdict.fullyAllocated} · Partly ${verdict.partlyAllocated} · Short ${verdict.short}${
    compareDecimalStrings(verdict.shortfall, "0") > 0
      ? ` (short ${formatQuantity(verdict.shortfall)} units)`
      : ""
  }`;
  const shipmentRows = shipmentsQuery.data?.data ?? [];

  const allocations = useMemo(() => {
    const rows = [...(allocationsQuery.data?.data ?? [])];
    rows.sort((a, b) => {
      const lineA = a.line_number ?? 0;
      const lineB = b.line_number ?? 0;
      if (lineA !== lineB) return lineA - lineB;
      const loc = (a.location_code ?? "").localeCompare(b.location_code ?? "");
      if (loc !== 0) return loc;
      return lotSerialLabel(a).localeCompare(lotSerialLabel(b));
    });
    return rows;
  }, [allocationsQuery.data?.data]);

  const activeAllocations = useMemo(
    () => allocations.filter((row) => row.state === "ACTIVE"),
    [allocations],
  );

  const allocatable = status !== null && ALLOCATABLE_STATUSES.includes(status);
  const showAllocate = canAllocate && allocatable;
  const showCreateShipment = canCreateShipment && allocatable;

  const handleAllocate = async () => {
    if (allocateBusy) return;
    setAllocateBusy(true);
    setAllocateError(null);
    try {
      const run = await allocateSalesOrderAndInvalidate(
        queryClient,
        salesOrderId,
      );
      setLastRun(run);
    } catch (error) {
      setAllocateError(
        apiErrorMessage(error, "The allocation could not be run."),
      );
    } finally {
      setAllocateBusy(false);
    }
  };

  const handleReleaseConfirm = async () => {
    if (!releaseTarget || releaseBusy) return;
    setReleaseBusy(true);
    setReleaseError(null);
    try {
      await releaseAllocationAndInvalidate(
        queryClient,
        releaseTarget.id,
        salesOrderId,
        null,
      );
      setReleaseTarget(null);
      setLastRun(null);
    } catch (error) {
      setReleaseError(
        apiErrorMessage(error, "The allocation could not be released."),
      );
    } finally {
      setReleaseBusy(false);
    }
  };

  const handleCreateConfirm = async () => {
    if (createBusy) return;
    setCreateBusy(true);
    setCreateError(null);
    try {
      const created = await createShipmentsAndInvalidate(
        queryClient,
        salesOrderId,
      );
      setCreatedNumbers(
        created.data.map((shipment) => ({
          id: shipment.id,
          documentNumber: shipment.document_number,
        })),
      );
      setCreateOpen(false);
      if (created.data.length === 1) {
        void navigate({
          to: "/sales/shipments/$shipmentId",
          params: { shipmentId: created.data[0].id },
        });
      }
    } catch (error) {
      setCreateError(
        apiErrorMessage(error, "The shipment could not be created."),
      );
    } finally {
      setCreateBusy(false);
    }
  };

  const lineColumns: DataTableColumn<SalesOrderLineOut>[] = [
    {
      key: "lineNumber",
      header: "Line",
      render: (row) => String(row.line_number).padStart(2, "0"),
    },
    {
      key: "sku",
      header: "SKU",
      render: (row) => (
        <span>
          <span className="sku">{row.product_sku}</span>
          {row.product_description ? (
            <span
              className="line-product-name"
              data-testid={`line-product-${row.id}`}
            >
              {" "}
              {row.product_description}
            </span>
          ) : null}
          {showStockFigures ? (
            <span className="cell-sub" data-testid={`stock-figures-${row.id}`}>
              {(() => {
                const key = `${row.product_id}|${row.warehouse_id ?? ""}`;
                const figures = stockByPair.get(key);
                return figures
                  ? `On hand ${formatQuantity(figures.onHand)} · Reserved (all orders) ${formatQuantity(figures.allocated)} · Available ${formatQuantity(figures.available)}`
                  : "On hand — · Reserved (all orders) — · Available —";
              })()}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: "ordered",
      header: "Ordered",
      numeric: true,
      render: (row) => formatQuantity(row.quantity),
    },
    {
      key: "allocated",
      header: "Allocated",
      numeric: true,
      render: (row) => formatQuantity(row.quantity_allocated),
    },
    {
      key: "fulfilled",
      header: "Fulfilled",
      numeric: true,
      render: (row) => formatQuantity(row.quantity_fulfilled),
    },
    {
      key: "outstanding",
      header: "Outstanding",
      numeric: true,
      render: (row) => formatQuantity(lineOutstanding(row)),
    },
    {
      key: "state",
      header: "Allocation state",
      render: (row) => {
        const state = derivedLineAllocationState(row);
        const percent = lineAllocationPercent(row);
        return (
          <span
            className="allocation-state-cell"
            data-testid={`line-state-${row.line_number}`}
          >
            <StatusPill tone={derivedLineAllocationStateTone(state)}>
              {state.toUpperCase()}
            </StatusPill>
            <span
              className="allocation-progress"
              role="progressbar"
              aria-label={`Allocated ${percent}% of line ${row.line_number}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              data-testid={`line-progress-${row.line_number}`}
            >
              <span
                className="allocation-progress-fill"
                style={{ width: `${percent}%` }}
              />
            </span>
          </span>
        );
      },
    },
    {
      key: "shortfall",
      header: "Shortfall",
      render: (row) => {
        const shortfall = lineShortfall(row);
        return compareDecimalStrings(shortfall, "0") > 0 ? (
          <span data-testid={`line-shortfall-${row.line_number}`}>
            <StatusPill tone="danger">
              Short {formatQuantity(shortfall)}
            </StatusPill>
          </span>
        ) : (
          "—"
        );
      },
    },
  ];

  const allocationColumns: DataTableColumn<AllocationOut>[] = [
    {
      key: "lineNumber",
      header: "Line",
      render: (row) =>
        row.line_number !== null
          ? String(row.line_number).padStart(2, "0")
          : "—",
    },
    {
      key: "sku",
      header: "SKU",
      render: (row) => (
        <span className="sku">{productSkuForLine(linesById, row)}</span>
      ),
    },
    {
      key: "location",
      header: "Location",
      render: (row) => row.location_code ?? "—",
    },
    {
      key: "lotSerial",
      header: "Lot / serial",
      render: (row) => lotSerialLabel(row),
    },
    {
      key: "quantity",
      header: "Qty (stock)",
      numeric: true,
      render: (row) => formatQuantity(row.quantity),
    },
    {
      key: "lineState",
      header: "Line state",
      render: (row) => (
        <span className="cell-sub">
          {row.line_allocation_state
            ? sentenceCase(row.line_allocation_state.toUpperCase())
            : "—"}
        </span>
      ),
    },
    {
      key: "state",
      header: "State",
      render: (row) => (
        <StatusPill tone={allocationStateTone(row.state)}>
          {allocationStateLabel(row.state)}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      render: (row) =>
        canRelease && row.state === "ACTIVE" ? (
          <Button
            type="button"
            size="sm"
            aria-label={`Release allocation on line ${row.line_number ?? ""} at ${row.location_code ?? ""}`}
            onClick={() => {
              setReleaseError(null);
              setReleaseTarget(row);
            }}
          >
            Release
          </Button>
        ) : (
          "—"
        ),
    },
  ];

  const shipmentColumns: DataTableColumn<ShipmentListOut>[] = [
    {
      key: "documentNumber",
      header: "Shipment #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.status === "DISPATCHED" ? "success" : "warning"}>
          {sentenceCase(row.status)}
        </StatusPill>
      ),
    },
    {
      key: "carrier",
      header: "Carrier / tracking",
      render: (row) =>
        [row.carrier, row.tracking_number].filter(Boolean).join(" · ") || "—",
    },
    {
      key: "dispatchDate",
      header: "Dispatched",
      render: (row) => row.dispatch_date ?? "—",
    },
    {
      key: "invoiceable",
      header: "Invoiceable",
      render: (row) => (
        <span data-testid={`so-shipment-invoiceable-${row.id}`}>
          {row.is_invoiceable ? "Yes" : "No"}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      render: (row) => (
        <Link
          className="row-action"
          to="/sales/shipments/$shipmentId"
          params={{ shipmentId: row.id }}
          aria-label={`Open shipment ${row.document_number}`}
        >
          Open
        </Link>
      ),
    },
  ];

  if (!canViewAllocations && !canViewShipments && !lines) {
    return null;
  }

  return (
    <>
      <Panel aria-labelledby="fulfilment-allocations-title">
        <PanelHead
          title="Allocations"
          id="fulfilment-allocations-title"
          meta={
            canViewAllocations
              ? `${activeAllocations.length} active · Reservation only`
              : "Reservation only"
          }
        />
        <PanelBody>
          {lines && lines.length > 0 ? (
            <div className="allocation-verdict" data-testid="allocation-verdict">
              <p
                className="allocation-verdict-counts"
                data-testid="allocation-verdict-counts"
              >
                {verdictText}
              </p>
              <span
                className="allocation-verdict-date"
                data-testid="allocation-required-date"
              >
                Required date {requiredDate ?? "—"}
              </span>
            </div>
          ) : null}
          <p className="cell-sub">
            Allocation is a reservation only — no stock movement. On hand,
            reserved (all orders) and available are different figures and are
            shown separately.
          </p>
          {lines && lines.length > 0 ? (
            <div data-testid="allocation-line-summary">
              <DataTable
                columns={lineColumns}
                rows={lines}
                getRowKey={(row) => row.id}
                caption="Sales order lines with ordered, allocated, fulfilled and outstanding quantities, derived allocation state and shortfall."
                emptyTitle="No lines"
                emptyMessage="This order has no lines."
              />
            </div>
          ) : null}

          {lastRun ? (
            <div data-testid="allocation-run-results">
              <p className="cell-sub">
                <strong>Last allocate run</strong> — shortfalls never block;
                outstanding lines stay backordered.
              </p>
              <ul className="checks-list">
                {lastRun.results.map((result) => (
                  <li key={result.line_id}>
                    <span>
                      Line {String(result.line_number).padStart(2, "0")}:
                      requested {formatQuantity(result.requested_quantity)} ·
                      allocated {formatQuantity(result.allocated_quantity)} ·
                      shortfall {formatQuantity(result.shortfall_quantity)}
                      {compareDecimalStrings(result.shortfall_quantity, "0") >
                      0
                        ? ` — shortfall ${formatQuantity(result.shortfall_quantity)} on line ${result.line_number}`
                        : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {allocateError ? (
            <div className="error-state" role="alert" data-testid="allocate-error">
              {allocateError}
            </div>
          ) : null}
          {createError ? (
            <div className="error-state" role="alert" data-testid="create-shipment-error">
              {createError}
            </div>
          ) : null}

          {createdNumbers.length > 0 ? (
            <div data-testid="created-shipments">
              <p className="cell-sub">
                <strong>Shipments created</strong>
              </p>
              <ul className="checks-list">
                {createdNumbers.map((shipment) => (
                  <li key={shipment.id}>
                    <Link
                      className="row-link"
                      to="/sales/shipments/$shipmentId"
                      params={{ shipmentId: shipment.id }}
                    >
                      {shipment.documentNumber}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="form-actions">
            {showAllocate ? (
              <Button
                type="button"
                variant="primary"
                disabled={allocateBusy}
                onClick={() => void handleAllocate()}
              >
                {allocateBusy ? "Allocating…" : "Allocate"}
              </Button>
            ) : null}
            {showCreateShipment ? (
              <Button
                type="button"
                disabled={createBusy}
                onClick={() => {
                  setCreateError(null);
                  setCreateOpen(true);
                }}
              >
                Create shipment
              </Button>
            ) : null}
          </div>

          <details
            className="allocation-section"
            data-testid="allocations-reservations-section"
          >
            <summary data-testid="allocations-reservations-toggle">
              <span>Reservations</span>
              <span className="cell-sub">
                {canViewAllocations
                  ? allocationsQuery.isPending
                    ? "Loading"
                    : `${allocations.length} ${allocations.length === 1 ? "row" : "rows"}`
                  : "Permission needed"}
              </span>
            </summary>
            {canViewAllocations ? (
              allocationsQuery.isPending ? (
                <div className="empty-state">
                  <strong>Loading allocations</strong>
                  Reading reservations for this order.
                </div>
              ) : allocationsQuery.isError ? (
                <div className="error-state" role="alert">
                  {" "}
                  {apiErrorMessage(
                    allocationsQuery.error,
                    "The allocations could not be loaded.",
                  )}
                </div>
              ) : (
                <DataTable
                  columns={allocationColumns}
                  rows={allocations}
                  getRowKey={(row) => row.id}
                  caption="Allocation reservations with line, SKU, location, lot or serial, stock quantity and state."
                  emptyTitle="No allocations"
                  emptyMessage="No stock has been reserved for this order yet. Run allocation to reserve outstanding lines."
                />
              )
            ) : (
              <p className="cell-sub">
                Allocation rows need sales:allocation:view.
              </p>
            )}
          </details>

          {canViewShipments ? (
            <details
              className="allocation-section"
              data-testid="allocations-shipments-section"
            >
              <summary data-testid="allocations-shipments-toggle">
                <span>Shipments</span>
                <span className="cell-sub">
                  {shipmentsQuery.isPending
                    ? "Loading"
                    : `${shipmentRows.length} ${shipmentRows.length === 1 ? "shipment" : "shipments"}`}
                </span>
              </summary>
              {shipmentsQuery.isPending ? (
                <div className="empty-state">
                  <strong>Loading shipments</strong>
                  Reading shipments for this order.
                </div>
              ) : shipmentsQuery.isError ? (
                <div className="error-state" role="alert">
                  {" "}
                  {apiErrorMessage(
                    shipmentsQuery.error,
                    "The shipments could not be loaded.",
                  )}
                </div>
              ) : (
                <DataTable
                  columns={shipmentColumns}
                  rows={shipmentRows}
                  getRowKey={(row) => row.id}
                  caption="Shipments raised from this sales order with warehouse, status, carrier, tracking, dispatch date and invoiceable state."
                  emptyTitle="No shipments"
                  emptyMessage="No shipment has been created from these allocations yet."
                />
              )}
            </details>
          ) : null}
        </PanelBody>
      </Panel>

      <ConfirmDialog
        open={releaseTarget !== null}
        title="Release allocation"
        description={
          releaseTarget
            ? `Release ${formatQuantity(releaseTarget.quantity)} from ${releaseTarget.location_code ?? "this location"}${releaseTarget.line_number !== null ? ` · Line ${releaseTarget.line_number}` : ""}? The quantity returns to available stock. This is not a stock movement.`
            : undefined
        }
        confirmLabel="Release"
        busyLabel="Releasing…"
        busy={releaseBusy}
        error={releaseError}
        onConfirm={() => void handleReleaseConfirm()}
        onClose={() => {
          if (!releaseBusy) {
            setReleaseTarget(null);
            setReleaseError(null);
          }
        }}
      />

      <ConfirmDialog
        open={createOpen}
        title="Create shipment"
        description={`Create one packed shipment per warehouse from the active allocations on this order (${activeAllocations.length} active allocations). Picking and packing happen on each shipment.`}
        confirmLabel="Create shipment"
        busyLabel="Creating…"
        busy={createBusy}
        error={createError}
        onConfirm={() => void handleCreateConfirm()}
        onClose={() => {
          if (!createBusy) {
            setCreateOpen(false);
            setCreateError(null);
          }
        }}
      />
    </>
  );
}
