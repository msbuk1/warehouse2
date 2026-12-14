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
  lineOutstanding,
  lineShortfall,
} from "./constants";
import { apiErrorMessage } from "./errors";
import {
  allocateSalesOrderAndInvalidate,
  allocationsQueryOptions,
  createShipmentsAndInvalidate,
  releaseAllocationAndInvalidate,
  shipmentsForOrderQueryOptions,
} from "./queries";

export interface AllocationSectionProps {
  salesOrderId: string;
  status: number | null;
  lines?: SalesOrderLineOut[];
  canViewAllocations: boolean;
  canAllocate: boolean;
  canRelease: boolean;
  canCreateShipment: boolean;
  canViewShipments: boolean;
  /** Show on-hand / allocated / available stock figures per line. */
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
        apiErrorMessage(error, "THE ALLOCATION COULD NOT BE RUN."),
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
        apiErrorMessage(error, "THE ALLOCATION COULD NOT BE RELEASED."),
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
        apiErrorMessage(error, "THE SHIPMENT COULD NOT BE CREATED."),
      );
    } finally {
      setCreateBusy(false);
    }
  };

  const lineColumns: DataTableColumn<SalesOrderLineOut>[] = [
    {
      key: "lineNumber",
      header: "LINE",
      render: (row) => String(row.line_number).padStart(2, "0"),
    },
    {
      key: "sku",
      header: "SKU",
      render: (row) => (
        <span>
          <span className="sku">{row.product_sku}</span>
          {showStockFigures ? (
            <span className="cell-sub" data-testid={`stock-figures-${row.id}`}>
              {" "}
              ·{" "}
              {(() => {
                const key = `${row.product_id}|${row.warehouse_id ?? ""}`;
                const figures = stockByPair.get(key);
                return figures
                  ? `ON HAND ${formatQuantity(figures.onHand)} · ALLOCATED ${formatQuantity(figures.allocated)} · AVAILABLE ${formatQuantity(figures.available)}`
                  : "ON HAND — · ALLOCATED — · AVAILABLE —";
              })()}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: "ordered",
      header: "ORDERED",
      numeric: true,
      render: (row) => formatQuantity(row.quantity),
    },
    {
      key: "allocated",
      header: "ALLOCATED",
      numeric: true,
      render: (row) => formatQuantity(row.quantity_allocated),
    },
    {
      key: "fulfilled",
      header: "FULFILLED",
      numeric: true,
      render: (row) => formatQuantity(row.quantity_fulfilled),
    },
    {
      key: "outstanding",
      header: "OUTSTANDING",
      numeric: true,
      render: (row) => formatQuantity(lineOutstanding(row)),
    },
    {
      key: "state",
      header: "ALLOCATION STATE",
      render: (row) => (
        <span className="cell-sub">
          [ {derivedLineAllocationState(row).toUpperCase()} ]
        </span>
      ),
    },
    {
      key: "shortfall",
      header: "SHORTFALL",
      render: (row) => {
        const shortfall = lineShortfall(row);
        return compareDecimalStrings(shortfall, "0") > 0 ? (
          <span data-testid={`line-shortfall-${row.line_number}`}>
            [!] SHORT {formatQuantity(shortfall)}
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
      header: "LINE",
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
      header: "LOCATION",
      render: (row) => row.location_code ?? "—",
    },
    {
      key: "lotSerial",
      header: "LOT / SERIAL",
      render: (row) => lotSerialLabel(row),
    },
    {
      key: "quantity",
      header: "QTY (STOCK)",
      numeric: true,
      render: (row) => formatQuantity(row.quantity),
    },
    {
      key: "lineState",
      header: "LINE STATE",
      render: (row) => (
        <span className="cell-sub">
          {row.line_allocation_state
            ? `[ ${row.line_allocation_state.toUpperCase()} ]`
            : "—"}
        </span>
      ),
    },
    {
      key: "state",
      header: "STATE",
      render: (row) => (
        <StatusPill tone={allocationStateTone(row.state)}>
          {allocationStateLabel(row.state)}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "ACTIONS",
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
            [ RELEASE ]
          </Button>
        ) : (
          "—"
        ),
    },
  ];

  const shipmentColumns: DataTableColumn<ShipmentListOut>[] = [
    {
      key: "documentNumber",
      header: "SHIPMENT #",
      render: (row) => <span className="sku">{row.document_number}</span>,
    },
    {
      key: "warehouse",
      header: "WAREHOUSE",
      render: (row) => row.warehouse_code ?? "—",
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.status === "DISPATCHED" ? "success" : "warning"}>
          {row.status}
        </StatusPill>
      ),
    },
    {
      key: "carrier",
      header: "CARRIER / TRACKING",
      render: (row) =>
        [row.carrier, row.tracking_number].filter(Boolean).join(" · ") || "—",
    },
    {
      key: "dispatchDate",
      header: "DISPATCHED",
      render: (row) => row.dispatch_date ?? "—",
    },
    {
      key: "invoiceable",
      header: "INVOICEABLE",
      render: (row) => (
        <span data-testid={`so-shipment-invoiceable-${row.id}`}>
          {row.is_invoiceable ? "YES" : "NO"}
        </span>
      ),
    },
    {
      key: "actions",
      header: "ACTIONS",
      render: (row) => (
        <Link
          className="row-action"
          to="/sales/shipments/$shipmentId"
          params={{ shipmentId: row.id }}
          aria-label={`Open shipment ${row.document_number}`}
        >
          [ OPEN ]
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
          title="ALLOCATIONS"
          id="fulfilment-allocations-title"
          meta={
            canViewAllocations
              ? `${activeAllocations.length} ACTIVE · RESERVATION ONLY`
              : "RESERVATION ONLY"
          }
        />
        <PanelBody>
          <p className="cell-sub">
            ALLOCATION IS A RESERVATION ONLY — NO STOCK MOVEMENT. ON HAND,
            ALLOCATED AND AVAILABLE ARE DIFFERENT FIGURES AND ARE SHOWN
            SEPARATELY.
          </p>
          {lines && lines.length > 0 ? (
            <DataTable
              columns={lineColumns}
              rows={lines}
              getRowKey={(row) => row.id}
              caption="Sales order lines with ordered, allocated, fulfilled and outstanding quantities, derived allocation state and shortfall."
              emptyTitle="NO LINES"
              emptyMessage="THIS ORDER HAS NO LINES."
            />
          ) : null}

          {lastRun ? (
            <div data-testid="allocation-run-results">
              <p className="cell-sub">
                <strong>LAST ALLOCATE RUN</strong> — SHORTFALLS NEVER BLOCK;
                OUTSTANDING LINES STAY BACKORDERED.
              </p>
              <ul className="checks-list">
                {lastRun.results.map((result) => (
                  <li key={result.line_id}>
                    <span>
                      LINE {String(result.line_number).padStart(2, "0")}:
                      REQUESTED {formatQuantity(result.requested_quantity)} ·
                      ALLOCATED {formatQuantity(result.allocated_quantity)} ·
                      SHORTFALL {formatQuantity(result.shortfall_quantity)}
                      {compareDecimalStrings(result.shortfall_quantity, "0") >
                      0
                        ? ` [!] SHORTFALL ${formatQuantity(result.shortfall_quantity)} ON LINE ${result.line_number}`
                        : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {allocateError ? (
            <div className="error-state" role="alert" data-testid="allocate-error">
              [!] {allocateError}
            </div>
          ) : null}
          {createError ? (
            <div className="error-state" role="alert" data-testid="create-shipment-error">
              [!] {createError}
            </div>
          ) : null}

          {createdNumbers.length > 0 ? (
            <div data-testid="created-shipments">
              <p className="cell-sub">
                <strong>SHIPMENTS CREATED</strong>
              </p>
              <ul className="checks-list">
                {createdNumbers.map((shipment) => (
                  <li key={shipment.id}>
                    <Link
                      className="row-link"
                      to="/sales/shipments/$shipmentId"
                      params={{ shipmentId: shipment.id }}
                    >
                      [ {shipment.documentNumber} ]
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
                {allocateBusy ? "[ ALLOCATING ... ]" : "[ ALLOCATE ]"}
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
                [ CREATE SHIPMENT ]
              </Button>
            ) : null}
          </div>

          {canViewAllocations ? (
            allocationsQuery.isPending ? (
              <div className="empty-state">
                <strong>LOADING ALLOCATIONS</strong>
                READING RESERVATIONS FOR THIS ORDER.
              </div>
            ) : allocationsQuery.isError ? (
              <div className="error-state" role="alert">
                [!]{" "}
                {apiErrorMessage(
                  allocationsQuery.error,
                  "THE ALLOCATIONS COULD NOT BE LOADED.",
                )}
              </div>
            ) : (
              <DataTable
                columns={allocationColumns}
                rows={allocations}
                getRowKey={(row) => row.id}
                caption="Allocation reservations with line, SKU, location, lot or serial, stock quantity and state."
                emptyTitle="NO ALLOCATIONS"
                emptyMessage="NO STOCK HAS BEEN RESERVED FOR THIS ORDER YET. RUN ALLOCATION TO RESERVE OUTSTANDING LINES."
              />
            )
          ) : (
            <p className="cell-sub">
              ALLOCATION ROWS NEED sales:allocation:view.
            </p>
          )}
        </PanelBody>
      </Panel>

      {canViewShipments ? (
        <Panel aria-labelledby="fulfilment-shipments-title">
          <PanelHead
            title="SHIPMENTS"
            id="fulfilment-shipments-title"
            meta="ONE PER WAREHOUSE"
          />
          <PanelBody>
            {shipmentsQuery.isPending ? (
              <div className="empty-state">
                <strong>LOADING SHIPMENTS</strong>
                READING SHIPMENTS FOR THIS ORDER.
              </div>
            ) : shipmentsQuery.isError ? (
              <div className="error-state" role="alert">
                [!]{" "}
                {apiErrorMessage(
                  shipmentsQuery.error,
                  "THE SHIPMENTS COULD NOT BE LOADED.",
                )}
              </div>
            ) : (
              <DataTable
                columns={shipmentColumns}
                rows={shipmentsQuery.data?.data ?? []}
                getRowKey={(row) => row.id}
                caption="Shipments raised from this sales order with warehouse, status, carrier, tracking, dispatch date and invoiceable state."
                emptyTitle="NO SHIPMENTS"
                emptyMessage="NO SHIPMENT HAS BEEN CREATED FROM THESE ALLOCATIONS YET."
              />
            )}
          </PanelBody>
        </Panel>
      ) : null}

      <ConfirmDialog
        open={releaseTarget !== null}
        title="RELEASE ALLOCATION"
        description={
          releaseTarget
            ? `RELEASE ${formatQuantity(releaseTarget.quantity)} FROM ${releaseTarget.location_code ?? "THIS LOCATION"}${releaseTarget.line_number !== null ? ` · LINE ${releaseTarget.line_number}` : ""}? THE QUANTITY RETURNS TO AVAILABLE STOCK. THIS IS NOT A STOCK MOVEMENT.`
            : undefined
        }
        confirmLabel="[ RELEASE ]"
        busyLabel="[ RELEASING ... ]"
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
        title="CREATE SHIPMENT"
        description={`CREATE ONE PACKED SHIPMENT PER WAREHOUSE FROM THE ACTIVE ALLOCATIONS ON THIS ORDER (${activeAllocations.length} ACTIVE ALLOCATIONS). PICKING AND PACKING HAPPEN ON EACH SHIPMENT.`}
        confirmLabel="[ CREATE SHIPMENT ]"
        busyLabel="[ CREATING ... ]"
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
