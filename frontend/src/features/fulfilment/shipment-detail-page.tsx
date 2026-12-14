import { Fragment, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  downloadPdfBlob,
  generatePackageLabelPdf,
} from "@/features/documents/api";
import { formatQuantity, formatTimestamp } from "@/features/inventory/format";
import { formatMoneyGBP, sumDecimalStrings, todayISODate } from "@/features/ledger/format";
import { journalQueryOptions } from "@/features/ledger/queries";
import { trimDecimalZeros } from "@/features/charges/constants";
import { isUnauthenticated } from "@/features/sales/errors";
import { salesOrderQueryOptions } from "@/features/sales/queries";
import { salesInvoicesQueryOptions } from "@/features/sales-invoicing/queries";
import type {
  AllocationOut,
  ShipmentLineOut,
  ShipmentOut,
  ShipmentPackageOut,
} from "./api";
import { shipmentStatusTone } from "./constants";
import { apiErrorMessage } from "./errors";
import {
  allocationsQueryOptions,
  dispatchShipmentAndInvalidate,
  recordPickAndInvalidate,
  registerPackagesAndInvalidate,
  shipmentQueryOptions,
} from "./queries";
import {
  isValidDimension,
  isValidDispatchDate,
  isValidWeight,
  pickLineError,
  type PickDraftLine,
} from "./schemas";

export interface ShipmentDetailPageProps {
  shipmentId: string;
  canPick: boolean;
  canDispatch: boolean;
  canViewAllocations: boolean;
  /** Feature 17: invoice entry from a DISPATCHED shipment. */
  canCreateInvoice?: boolean;
  canViewInvoices?: boolean;
}

function allocationForLine(
  allocationsById: Map<string, AllocationOut>,
  line: ShipmentLineOut,
): AllocationOut | undefined {
  return allocationsById.get(line.sales_order_allocation_id);
}

function dimensionsLabel(pkg: ShipmentPackageOut): string {
  const parts = [pkg.length_m, pkg.width_m, pkg.height_m].map((value) =>
    value ? formatQuantity(value) : null,
  );
  const joined = parts.filter(Boolean).join(" × ");
  if (joined) return `${joined} m`;
  return pkg.dimensions_text ?? "—";
}

function addressLabel(shipment: ShipmentOut): string {
  const text = [
    shipment.delivery_address_line1,
    shipment.delivery_address_line2,
    shipment.delivery_city,
    shipment.delivery_county,
    shipment.delivery_postcode,
    shipment.delivery_country_code,
  ]
    .filter(Boolean)
    .join(", ");
  return text || "—";
}

/**
 * Shipment screen (feature 16): lines with the allocation's location,
 * lot/serial, picked/shipped quantities and any short-pick reason;
 * the pick station grouped by location then lot (barcode scan is
 * accepted by the pick endpoint and offered as an optional field);
 * the pack station with package weights and label downloads; stored
 * shipment charges; and dispatch, which posts the stock OUT and the
 * COGS journal and makes the shipment invoiceable.
 */
export function ShipmentDetailPage({
  shipmentId,
  canPick,
  canDispatch,
  canViewAllocations,
  canCreateInvoice = false,
  canViewInvoices = false,
}: ShipmentDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const shipmentQuery = useQuery(shipmentQueryOptions(shipmentId));
  const shipment = shipmentQuery.data?.data ?? null;
  const isPacked = shipment?.status === "PACKED";

  const soQuery = useQuery({
    ...salesOrderQueryOptions(shipment?.sales_order_id ?? ""),
    retry: false,
  });
  const soNumber = soQuery.data?.data.document_number ?? null;

  const allocationsQuery = useQuery(
    allocationsQueryOptions(
      shipment?.sales_order_id ?? "",
      canViewAllocations,
    ),
  );
  const allocationsById = useMemo(
    () =>
      new Map(
        (allocationsQuery.data?.data ?? []).map((row) => [row.id, row]),
      ),
    [allocationsQuery.data?.data],
  );

  const journalQuery = useQuery({
    ...journalQueryOptions(shipment?.journal_entry_id ?? ""),
    retry: false,
  });
  const journalNumber = journalQuery.data?.journal_number ?? null;

  // Feature 17 invoicing state: cumulative invoiced qty per SO line
  // (from the order payload) and invoices linked to this shipment.
  const linkedInvoicesQuery = useQuery({
    ...salesInvoicesQueryOptions({
      salesOrderId: shipment?.sales_order_id ?? "",
      invoiceType: "INVOICE",
      pageSize: 100,
    }),
    enabled: Boolean(shipment && canViewInvoices),
    retry: false,
  });
  const linkedInvoices = useMemo(
    () =>
      (linkedInvoicesQuery.data?.data ?? []).filter(
        (row) => row.shipment_id === shipmentId,
      ),
    [linkedInvoicesQuery.data?.data, shipmentId],
  );
  const invoicedBySoLine = useMemo(
    () =>
      new Map(
        (soQuery.data?.data.lines ?? []).map((row) => [
          row.id,
          row.quantity_invoiced,
        ]),
      ),
    [soQuery.data?.data.lines],
  );

  // Pick station drafts ------------------------------------------------------
  const [pickDrafts, setPickDrafts] = useState<Record<string, PickDraftLine>>(
    {},
  );
  const [pickAttempted, setPickAttempted] = useState(false);
  const [pickBusy, setPickBusy] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);

  const [pickDraftKey, setPickDraftKey] = useState<string | null>(null);
  const currentPickKey = shipment
    ? `${shipment.id}:${shipment.version}`
    : null;
  if (shipment && currentPickKey !== pickDraftKey) {
    const drafts: Record<string, PickDraftLine> = {};
    for (const line of shipment.lines) {
      drafts[line.id] = {
        shipmentLineId: line.id,
        quantityPicked: line.quantity_picked ?? line.quantity_allocated,
        shortPickReason: line.short_pick_reason ?? "",
        barcode: line.scanned_barcode ?? "",
      };
    }
    setPickDraftKey(currentPickKey);
    setPickDrafts(drafts);
    setPickAttempted(false);
  }

  const pickLinesSorted = useMemo(() => {
    if (!shipment) return [];
    return [...shipment.lines].sort((a, b) => {
      const allocA = allocationForLine(allocationsById, a);
      const allocB = allocationForLine(allocationsById, b);
      const loc = (allocA?.location_code ?? "").localeCompare(
        allocB?.location_code ?? "",
      );
      if (loc !== 0) return loc;
      const lot = (allocA?.lot_number ?? allocA?.serial_number ?? "").localeCompare(
        allocB?.lot_number ?? allocB?.serial_number ?? "",
      );
      if (lot !== 0) return lot;
      return a.line_number - b.line_number;
    });
  }, [allocationsById, shipment]);

  const updatePickDraft = (lineId: string, patch: Partial<PickDraftLine>) => {
    setPickDrafts((current) => ({
      ...current,
      [lineId]: { ...current[lineId], ...patch } as PickDraftLine,
    }));
  };

  const handleRecordPick = async () => {
    if (!shipment || pickBusy) return;
    setPickAttempted(true);
    setPickError(null);
    const drafts = shipment.lines
      .map((line) => pickDrafts[line.id])
      .filter(Boolean);
    const invalid = shipment.lines.some((line) => {
      const draft = pickDrafts[line.id];
      return !draft || pickLineError(draft, line.quantity_allocated) !== null;
    });
    if (invalid || drafts.length !== shipment.lines.length) {
      return;
    }
    setPickBusy(true);
    try {
      await recordPickAndInvalidate(
        queryClient,
        shipment.id,
        shipment.sales_order_id,
        drafts.map((draft) => ({
          shipment_line_id: draft.shipmentLineId,
          quantity_picked: draft.quantityPicked.trim(),
          short_pick_reason: draft.shortPickReason.trim() || null,
          barcode: draft.barcode.trim() || null,
        })),
      );
      showToast("PICK RECORDED.");
    } catch (error) {
      setPickError(apiErrorMessage(error, "THE PICK COULD NOT BE RECORDED."));
    } finally {
      setPickBusy(false);
    }
  };

  // Pack station -------------------------------------------------------------
  const [packageWeight, setPackageWeight] = useState("");
  const [packageLength, setPackageLength] = useState("");
  const [packageWidth, setPackageWidth] = useState("");
  const [packageHeight, setPackageHeight] = useState("");
  const [packageDimensionsText, setPackageDimensionsText] = useState("");
  const [packageError, setPackageError] = useState<string | null>(null);
  const [packageBusy, setPackageBusy] = useState(false);
  const [labelBusyId, setLabelBusyId] = useState<string | null>(null);
  const [labelError, setLabelError] = useState<string | null>(null);

  const handleAddPackage = async () => {
    if (!shipment || packageBusy) return;
    setPackageError(null);
    if (!isValidWeight(packageWeight)) {
      setPackageError("WEIGHT KG MUST BE GREATER THAN 0");
      return;
    }
    if (
      !isValidDimension(packageLength) ||
      !isValidDimension(packageWidth) ||
      !isValidDimension(packageHeight)
    ) {
      setPackageError("DIMENSIONS MUST BE 0 OR MORE");
      return;
    }
    setPackageBusy(true);
    try {
      await registerPackagesAndInvalidate(
        queryClient,
        shipment.id,
        shipment.sales_order_id,
        [
          {
            weight_kg: packageWeight.trim(),
            length_m: packageLength.trim() || null,
            width_m: packageWidth.trim() || null,
            height_m: packageHeight.trim() || null,
            dimensions_text: packageDimensionsText.trim() || null,
          },
        ],
      );
      setPackageWeight("");
      setPackageLength("");
      setPackageWidth("");
      setPackageHeight("");
      setPackageDimensionsText("");
      showToast("PACKAGE ADDED.");
    } catch (error) {
      setPackageError(
        apiErrorMessage(error, "THE PACKAGE COULD NOT BE ADDED."),
      );
    } finally {
      setPackageBusy(false);
    }
  };

  const handleDownloadLabel = async (pkg: ShipmentPackageOut) => {
    if (labelBusyId) return;
    setLabelBusyId(pkg.id);
    setLabelError(null);
    try {
      const blob = await generatePackageLabelPdf(pkg.id);
      downloadPdfBlob(blob, `package-${pkg.package_index}.pdf`);
      showToast("PACKAGE LABEL PDF GENERATED.");
    } catch (error) {
      setLabelError(
        apiErrorMessage(error, "THE PACKAGE LABEL COULD NOT BE GENERATED."),
      );
    } finally {
      setLabelBusyId(null);
    }
  };

  // Dispatch -----------------------------------------------------------------
  const [carrier, setCarrier] = useState("");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [dispatchDate, setDispatchDate] = useState(() => todayISODate());
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [dispatchBusy, setDispatchBusy] = useState(false);
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [dispatchFormError, setDispatchFormError] = useState<string | null>(
    null,
  );

  const openDispatchConfirm = () => {
    setDispatchError(null);
    setDispatchFormError(null);
    if (!isValidDispatchDate(dispatchDate)) {
      setDispatchFormError("DISPATCH DATE IS REQUIRED");
      return;
    }
    setDispatchOpen(true);
  };

  const handleDispatchConfirm = async () => {
    if (!shipment || dispatchBusy) return;
    setDispatchBusy(true);
    setDispatchError(null);
    try {
      await dispatchShipmentAndInvalidate(
        queryClient,
        shipment.id,
        shipment.sales_order_id,
        {
          carrier: carrier.trim() || null,
          tracking_number: trackingNumber.trim() || null,
          dispatch_date: dispatchDate || null,
        },
      );
      setDispatchOpen(false);
      showToast("SHIPMENT DISPATCHED.");
    } catch (error) {
      setDispatchError(
        apiErrorMessage(error, "THE SHIPMENT COULD NOT BE DISPATCHED."),
      );
    } finally {
      setDispatchBusy(false);
    }
  };

  const chargesTotal = shipment
    ? sumDecimalStrings(shipment.charges.map((charge) => charge.amount))
    : "0";

  const lineColumns: DataTableColumn<ShipmentLineOut>[] = [
    {
      key: "lineNumber",
      header: "LINE",
      render: (row) => String(row.line_number).padStart(2, "0"),
    },
    {
      key: "sku",
      header: "SKU",
      render: (row) => <span className="sku">{row.product_sku}</span>,
    },
    {
      key: "soLine",
      header: "SO LINE",
      render: (row) => {
        const allocation = allocationForLine(allocationsById, row);
        return allocation?.line_number !== null && allocation !== undefined
          ? String(allocation.line_number).padStart(2, "0")
          : "—";
      },
    },
    {
      key: "location",
      header: "LOCATION",
      render: (row) =>
        allocationForLine(allocationsById, row)?.location_code ?? "—",
    },
    {
      key: "lotSerial",
      header: "LOT / SERIAL",
      render: (row) => {
        const allocation = allocationForLine(allocationsById, row);
        return allocation?.serial_number ?? allocation?.lot_number ?? "—";
      },
    },
    {
      key: "type",
      header: "TYPE",
      render: (row) => row.product_type_code,
    },
    {
      key: "allocated",
      header: "ALLOCATED",
      numeric: true,
      render: (row) => formatQuantity(row.quantity_allocated),
    },
    {
      key: "picked",
      header: "PICKED",
      numeric: true,
      render: (row) =>
        row.quantity_picked !== null
          ? formatQuantity(row.quantity_picked)
          : "—",
    },
    {
      key: "shipped",
      header: "SHIPPED",
      numeric: true,
      render: (row) =>
        row.quantity_shipped !== null
          ? formatQuantity(row.quantity_shipped)
          : "—",
    },
    {
      key: "shortPickReason",
      header: "SHORT-PICK REASON",
      render: (row) => row.short_pick_reason ?? "—",
    },
    {
      key: "barcode",
      header: "BARCODE",
      render: (row) => row.scanned_barcode ?? "—",
    },
  ];

  const packageColumns: DataTableColumn<ShipmentPackageOut>[] = [
    {
      key: "index",
      header: "PACKAGE",
      render: (row) => String(row.package_index).padStart(2, "0"),
    },
    {
      key: "weight",
      header: "WEIGHT KG",
      numeric: true,
      render: (row) => formatQuantity(row.weight_kg),
    },
    {
      key: "dimensions",
      header: "DIMENSIONS",
      render: (row) => dimensionsLabel(row),
    },
    {
      key: "label",
      header: "LABEL",
      render: (row) => (
        <Button
          type="button"
          size="sm"
          disabled={labelBusyId === row.id}
          aria-label={`Download package label for package ${row.package_index}`}
          onClick={() => void handleDownloadLabel(row)}
        >
          {labelBusyId === row.id ? "[ WORKING ... ]" : "[ LABEL ]"}
        </Button>
      ),
    },
  ];

  if (shipmentQuery.isPending && !shipment) {
    return (
      <>
        <PageHeader
          title="SHIPMENT"
          subtitle="LOADING SHIPMENT"
          breadcrumbs={[
            { label: "SALES" },
            { label: "SHIPMENTS", to: "/sales/shipments" },
            { label: "SHIPMENT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING SHIPMENT</strong>
          READING THE SHIPMENT.
        </div>
      </>
    );
  }

  if (shipmentQuery.isError && !shipment) {
    return (
      <>
        <PageHeader
          title="SHIPMENT"
          subtitle="THE SHIPMENT COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "SALES" },
            { label: "SHIPMENTS", to: "/sales/shipments" },
            { label: "SHIPMENT" },
          ]}
        />
        <Panel aria-labelledby="shipment-load-error-title">
          <PanelHead title="SHIPMENT" id="shipment-load-error-title" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                shipmentQuery.error,
                "THE SHIPMENT COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void shipmentQuery.refetch()}>
                [ RETRY ]
              </Button>
              {isUnauthenticated(shipmentQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/sales/shipments">
                [ BACK TO SHIPMENTS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  if (!shipment) {
    return null;
  }

  const dispatchSummaryLines = shipment.lines
    .map((line) => {
      const qty =
        line.quantity_shipped ?? line.quantity_picked ?? line.quantity_allocated;
      return `${line.product_sku} × ${formatQuantity(qty)}`;
    })
    .join(" · ");

  return (
    <>
      <PageHeader
        title={shipment.document_number}
        subtitle={[
          "SHIPMENT",
          shipment.warehouse_code ?? undefined,
          shipment.customer_name ?? undefined,
        ]
          .filter(Boolean)
          .join(" · ")}
        breadcrumbs={[
          { label: "SALES" },
          { label: "SHIPMENTS", to: "/sales/shipments" },
          { label: shipment.document_number },
        ]}
        actions={
          <>
            <span className="doc-status-line">
              <StatusPill
                tone={shipmentStatusTone(shipment.status)}
                done={shipment.status === "DISPATCHED"}
              >
                {shipment.status}
              </StatusPill>
            </span>
            <Link className="btn" to="/sales/shipments">
              [ BACK ]
            </Link>
            {canCreateInvoice && shipment.status === "DISPATCHED" ? (
              <Link
                className="btn btn-primary"
                to="/sales/sales-invoices/from-shipment/$shipmentId"
                params={{ shipmentId: shipment.id }}
                data-testid="shipment-create-invoice"
              >
                [ CREATE INVOICE ]
              </Link>
            ) : null}
          </>
        }
      />

      <div className="stack">
        <Panel aria-labelledby="shipment-meta-title">
          <PanelHead
            title="SHIPMENT DETAIL"
            id="shipment-meta-title"
            meta={shipment.is_invoiceable ? "INVOICEABLE" : "NOT INVOICEABLE"}
          />
          <PanelBody>
            <dl>
              <div className="kv">
                <dt>SALES ORDER</dt>
                <dd>
                  {soNumber ? (
                    <Link
                      className="row-link"
                      to="/sales/sales-orders/$salesOrderId"
                      params={{ salesOrderId: shipment.sales_order_id }}
                    >
                      {soNumber}
                    </Link>
                  ) : (
                    "—"
                  )}
                </dd>
              </div>
              <div className="kv">
                <dt>CUSTOMER</dt>
                <dd>{shipment.customer_name ?? "—"}</dd>
              </div>
              <div className="kv">
                <dt>WAREHOUSE</dt>
                <dd>{shipment.warehouse_code ?? "—"}</dd>
              </div>
              <div className="kv">
                <dt>CARRIER</dt>
                <dd data-testid="shipment-carrier-display">
                  {shipment.carrier ?? "—"}
                </dd>
              </div>
              <div className="kv">
                <dt>TRACKING</dt>
                <dd data-testid="shipment-tracking-display">
                  {shipment.tracking_number ?? "—"}
                </dd>
              </div>
              <div className="kv">
                <dt>DISPATCH DATE</dt>
                <dd data-testid="shipment-dispatch-date-display">
                  {shipment.dispatch_date ?? "—"}
                </dd>
              </div>
              <div className="kv">
                <dt>STATUS</dt>
                <dd data-testid="shipment-status-display">{shipment.status}</dd>
              </div>
              <div className="kv">
                <dt>INVOICEABLE</dt>
                <dd data-testid="shipment-invoiceable-display">
                  {shipment.is_invoiceable ? "YES" : "NO"}
                </dd>
              </div>
              <div className="kv">
                <dt>COGS JOURNAL</dt>
                <dd data-testid="shipment-cogs-journal">
                  {shipment.journal_entry_id ? (
                    journalNumber ? (
                      <Link
                        className="row-link"
                        to="/finance/journals/$journalId"
                        params={{ journalId: shipment.journal_entry_id }}
                      >
                        {journalNumber}
                      </Link>
                    ) : (
                      "POSTED"
                    )
                  ) : (
                    "— POSTS AT DISPATCH"
                  )}
                </dd>
              </div>
              <div className="kv">
                <dt>STOCK OUT</dt>
                <dd>{shipment.stock_document_id ? "POSTED" : "—"}</dd>
              </div>
              <div className="kv">
                <dt>DELIVERY ADDRESS</dt>
                <dd>{addressLabel(shipment)}</dd>
              </div>
              {shipment.dispatched_at ? (
                <div className="kv">
                  <dt>DISPATCHED</dt>
                  <dd>
                    {formatTimestamp(shipment.dispatched_at)} ·{" "}
                    {shipment.dispatched_by ?? ""}
                  </dd>
                </div>
              ) : null}
            </dl>
            <p className="cell-sub">
              A SHIPMENT IS INVOICEABLE ONLY WHEN DISPATCHED. DISPATCH POSTS
              THE STOCK OUT AND ONE COGS JOURNAL FOR THIS SHIPMENT.
            </p>
          </PanelBody>
        </Panel>

        <Panel aria-labelledby="shipment-lines-title">
          <PanelHead
            title="SHIPMENT LINES"
            id="shipment-lines-title"
            meta={`${shipment.lines.length} LINES`}
          />
          <DataTable
            columns={lineColumns}
            rows={shipment.lines}
            getRowKey={(row) => row.id}
            caption="Shipment lines with SKU, sales order line, location, lot or serial, allocated, picked and shipped quantities and short-pick reason."
            emptyTitle="NO LINES"
            emptyMessage="THIS SHIPMENT HAS NO LINES."
          />
        </Panel>

        {canViewInvoices || canCreateInvoice ? (
          <Panel aria-labelledby="shipment-invoicing-title">
            <PanelHead
              title="INVOICING"
              id="shipment-invoicing-title"
              meta={
                shipment.status === "DISPATCHED"
                  ? "INVOICEABLE"
                  : "NOT INVOICEABLE UNTIL DISPATCHED"
              }
            />
            <PanelBody>
              <dl>
                {shipment.lines.map((line) => (
                  <div className="kv" key={line.id}>
                    <dt>
                      <span className="sku">{line.product_sku}</span> LINE{" "}
                      {line.line_number} INVOICED
                    </dt>
                    <dd data-testid={`shipment-invoiced-${line.id}`}>
                      {formatQuantity(
                        invoicedBySoLine.get(line.sales_order_line_id) ?? "0",
                      )}{" "}
                      OF {formatQuantity(line.quantity_shipped ?? "0")} SHIPPED
                    </dd>
                  </div>
                ))}
                <div className="kv">
                  <dt>LINKED INVOICES</dt>
                  <dd data-testid="shipment-linked-invoices">
                    {canViewInvoices && linkedInvoices.length > 0
                      ? linkedInvoices.map((row, index) => (
                          <span key={row.id}>
                            {index > 0 ? " · " : ""}
                            <Link
                              className="row-link"
                              to="/sales/sales-invoices/$salesInvoiceId"
                              params={{ salesInvoiceId: row.id }}
                            >
                              {row.document_number}
                            </Link>
                          </span>
                        ))
                      : "— NONE YET"}
                  </dd>
                </div>
              </dl>
            </PanelBody>
          </Panel>
        ) : null}

        {isPacked && canPick ? (
          <Panel aria-labelledby="pick-station-title">
            <PanelHead
              title="PICK STATION"
              id="pick-station-title"
              meta="BY LOCATION · LOT"
            />
            <PanelBody>
              <p className="cell-sub">
                PICK IN LOCATION ORDER. PICKING LESS THAN ALLOCATED IS A
                SHORT-PICK: THE UNFULFILLED ALLOCATION IS RELEASED AND THE
                LINE STAYS BACKORDERED.
              </p>
              {pickError ? (
                <div className="error-state" role="alert">
                  [!] {pickError}
                </div>
              ) : null}
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table">
                  <caption className="sr-only">
                    Pick list grouped by location then lot, with picked
                    quantity, short-pick reason and optional barcode scan per
                    line.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">SKU</th>
                      <th scope="col">LOT / SERIAL</th>
                      <th scope="col" className="num">ALLOCATED</th>
                      <th scope="col" className="num">PICKED QTY</th>
                      <th scope="col">SHORT-PICK REASON</th>
                      <th scope="col">BARCODE (OPTIONAL SCAN)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pickLinesSorted.map((line, index) => {
                      const allocation = allocationForLine(
                        allocationsById,
                        line,
                      );
                      const locationCode = allocation?.location_code ?? null;
                      const lotLabel =
                        allocation?.serial_number ??
                        allocation?.lot_number ??
                        null;
                      const previous = allocationForLine(
                        allocationsById,
                        pickLinesSorted[index - 1] ?? ({} as ShipmentLineOut),
                      );
                      const previousLocation =
                        index > 0 ? (previous?.location_code ?? null) : null;
                      const previousLot =
                        index > 0
                          ? (previous?.serial_number ??
                            previous?.lot_number ??
                            null)
                          : null;
                      const showGroupHeader =
                        locationCode !== previousLocation ||
                        (locationCode === previousLocation &&
                          lotLabel !== previousLot &&
                          lotLabel !== null);
                      const draft = pickDrafts[line.id] ?? {
                        shipmentLineId: line.id,
                        quantityPicked: line.quantity_allocated,
                        shortPickReason: "",
                        barcode: "",
                      };
                      const error = pickAttempted
                        ? pickLineError(draft, line.quantity_allocated)
                        : null;
                      const lineLabel = `${line.product_sku} line ${line.line_number}`;
                      return (
                        <Fragment key={line.id}>
                          {showGroupHeader ? (
                            <tr key={`group-${line.id}`}>
                              <td colSpan={6} data-testid={`pick-group-${line.id}`}>
                                <strong>
                                  {locationCode ?? "LOCATION —"}
                                  {lotLabel ? ` · LOT ${lotLabel}` : ""}
                                </strong>
                              </td>
                            </tr>
                          ) : null}
                          <tr key={line.id}>
                            <td className="col-sku">
                              <span className="sku">{line.product_sku}</span>
                              <span className="cell-sub">
                                {" "}
                                · SO LINE{" "}
                                {allocation?.line_number !== null &&
                                allocation !== undefined
                                  ? allocation.line_number
                                  : "—"}
                              </span>
                            </td>
                            <td>{lotLabel ?? "—"}</td>
                            <td className="num">
                              {formatQuantity(line.quantity_allocated)}
                            </td>
                            <td className="num col-qty">
                              <Input
                                id={`pick-qty-${line.id}`}
                                aria-label={`Picked quantity for ${lineLabel}`}
                                inputMode="decimal"
                                style={{ textAlign: "right" }}
                                value={draft.quantityPicked}
                                autoComplete="off"
                                aria-invalid={error ? true : undefined}
                                onChange={(event) =>
                                  updatePickDraft(line.id, {
                                    quantityPicked: event.target.value,
                                  })
                                }
                              />
                            </td>
                            <td>
                              <Input
                                id={`pick-reason-${line.id}`}
                                aria-label={`Short-pick reason for ${lineLabel}`}
                                value={draft.shortPickReason}
                                autoComplete="off"
                                maxLength={500}
                                placeholder="REQUIRED WHEN SHORT"
                                onChange={(event) =>
                                  updatePickDraft(line.id, {
                                    shortPickReason: event.target.value,
                                  })
                                }
                              />
                              {error ? (
                                <p className="field-error">[!] {error}</p>
                              ) : null}
                            </td>
                            <td>
                              <Input
                                id={`pick-barcode-${line.id}`}
                                aria-label={`Barcode for ${lineLabel}`}
                                value={draft.barcode}
                                autoComplete="off"
                                maxLength={100}
                                placeholder="SCAN (OPTIONAL)"
                                onChange={(event) =>
                                  updatePickDraft(line.id, {
                                    barcode: event.target.value,
                                  })
                                }
                              />
                            </td>
                          </tr>
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="form-actions">
                <Button
                  type="button"
                  variant="primary"
                  disabled={pickBusy}
                  onClick={() => void handleRecordPick()}
                >
                  {pickBusy ? "[ RECORDING ... ]" : "[ RECORD PICK ]"}
                </Button>
              </div>
            </PanelBody>
          </Panel>
        ) : isPacked ? (
          <Panel aria-labelledby="pick-station-title">
            <PanelHead title="PICK STATION" id="pick-station-title" meta="READ ONLY" />
            <PanelBody>
              <p className="cell-sub">
                RECORDING PICKS NEEDS warehouse:pick:execute.
              </p>
            </PanelBody>
          </Panel>
        ) : null}

        <Panel aria-labelledby="pack-station-title">
          <PanelHead
            title="PACK STATION"
            id="pack-station-title"
            meta={`${shipment.packages.length} PACKAGES`}
          />
          {labelError ? (
            <PanelBody>
              <div className="error-state" role="alert">
                [!] {labelError}
              </div>
            </PanelBody>
          ) : null}
          <DataTable
            columns={packageColumns}
            rows={shipment.packages}
            getRowKey={(row) => row.id}
            caption="Packages on this shipment with weight, dimensions and label download."
            emptyTitle="NO PACKAGES"
            emptyMessage="NO PACKAGES HAVE BEEN ADDED TO THIS SHIPMENT YET."
          />
          {isPacked && canPick ? (
            <PanelBody>
              {packageError ? (
                <div className="error-state" role="alert">
                  [!] {packageError}
                </div>
              ) : null}
              <form
                aria-label="Add package"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleAddPackage();
                }}
              >
                <div className="form-grid">
                  <Field label="WEIGHT KG" htmlFor="package-weight" required>
                    <Input
                      id="package-weight"
                      aria-label="Package weight kg"
                      inputMode="decimal"
                      value={packageWeight}
                      autoComplete="off"
                      placeholder="0.000"
                      onChange={(event) => setPackageWeight(event.target.value)}
                    />
                  </Field>
                  <Field label="LENGTH M" htmlFor="package-length">
                    <Input
                      id="package-length"
                      aria-label="Package length m"
                      inputMode="decimal"
                      value={packageLength}
                      autoComplete="off"
                      onChange={(event) => setPackageLength(event.target.value)}
                    />
                  </Field>
                  <Field label="WIDTH M" htmlFor="package-width">
                    <Input
                      id="package-width"
                      aria-label="Package width m"
                      inputMode="decimal"
                      value={packageWidth}
                      autoComplete="off"
                      onChange={(event) => setPackageWidth(event.target.value)}
                    />
                  </Field>
                  <Field label="HEIGHT M" htmlFor="package-height">
                    <Input
                      id="package-height"
                      aria-label="Package height m"
                      inputMode="decimal"
                      value={packageHeight}
                      autoComplete="off"
                      onChange={(event) => setPackageHeight(event.target.value)}
                    />
                  </Field>
                  <Field label="DIMENSIONS TEXT" htmlFor="package-dimensions-text">
                    <Input
                      id="package-dimensions-text"
                      aria-label="Package dimensions text"
                      value={packageDimensionsText}
                      autoComplete="off"
                      maxLength={200}
                      onChange={(event) =>
                        setPackageDimensionsText(event.target.value)
                      }
                    />
                  </Field>
                </div>
                <div className="form-actions">
                  <Button type="submit" disabled={packageBusy}>
                    {packageBusy ? "[ ADDING ... ]" : "[ ADD PACKAGE ]"}
                  </Button>
                </div>
              </form>
            </PanelBody>
          ) : (
            <PanelBody>
              <p className="cell-sub">
                PACKAGES ARE READ ONLY HERE
                {isPacked ? " — ADDING PACKAGES NEEDS warehouse:pick:execute." : " ONCE DISPATCHED."}
              </p>
            </PanelBody>
          )}
        </Panel>

        {shipment.charges.length > 0 ? (
          <Panel aria-labelledby="shipment-charges-title">
            <PanelHead
              title="SHIPMENT CHARGES"
              id="shipment-charges-title"
              meta="AT DISPATCH · NO GL"
            />
            <PanelBody>
              <p className="cell-sub">
                SHIPMENT-LEVEL CHARGES RECALCULATED ON THE SHIPPED LINES AT
                DISPATCH. NO GL IS POSTED FOR THESE CHARGES AT SHIPMENT; THE
                INVOICE COPIES THEM.
              </p>
              <DataTable
                columns={[
                  {
                    key: "definition",
                    header: "CHARGE",
                    render: (row) => (
                      <span>
                        {row.definition_name ?? row.definition_code}
                        <span className="cell-sub"> · {row.definition_code}</span>
                      </span>
                    ),
                  },
                  { key: "basis", header: "BASIS", render: (row) => row.basis },
                  {
                    key: "apply",
                    header: "APPLIES PER",
                    render: (row) => row.applies_per,
                  },
                  {
                    key: "rate",
                    header: "RATE",
                    numeric: true,
                    render: (row) => trimDecimalZeros(row.rate),
                  },
                  {
                    key: "basisQty",
                    header: "BASIS QTY",
                    numeric: true,
                    render: (row) => formatQuantity(row.basis_quantity),
                  },
                  {
                    key: "amount",
                    header: "AMOUNT",
                    numeric: true,
                    render: (row) => formatMoneyGBP(row.amount),
                  },
                  {
                    key: "vat",
                    header: "VAT %",
                    numeric: true,
                    render: (row) =>
                      row.vat_rate_pct ? trimDecimalZeros(row.vat_rate_pct) : "—",
                  },
                ]}
                rows={shipment.charges}
                getRowKey={(row) => row.id}
                caption="Shipment charges recalculated at dispatch with basis, rate, basis quantity, amount and VAT rate."
              />
            </PanelBody>
          </Panel>
        ) : null}

        {isPacked && canDispatch ? (
          <Panel aria-labelledby="dispatch-title">
            <PanelHead title="DISPATCH" id="dispatch-title" meta="POSTS COGS" />
            <PanelBody>
              {dispatchFormError ? (
                <div className="error-state" role="alert">
                  [!] {dispatchFormError}
                </div>
              ) : null}
              <form
                aria-label="Dispatch shipment"
                onSubmit={(event) => {
                  event.preventDefault();
                  openDispatchConfirm();
                }}
              >
                <div className="form-grid">
                  <Field label="CARRIER" htmlFor="dispatch-carrier">
                    <Input
                      id="dispatch-carrier"
                      aria-label="Carrier"
                      value={carrier}
                      autoComplete="off"
                      maxLength={100}
                      onChange={(event) => setCarrier(event.target.value)}
                    />
                  </Field>
                  <Field label="TRACKING NUMBER" htmlFor="dispatch-tracking">
                    <Input
                      id="dispatch-tracking"
                      aria-label="Tracking number"
                      value={trackingNumber}
                      autoComplete="off"
                      maxLength={100}
                      onChange={(event) => setTrackingNumber(event.target.value)}
                    />
                  </Field>
                  <Field label="DISPATCH DATE" htmlFor="dispatch-date" required>
                    <Input
                      id="dispatch-date"
                      aria-label="Dispatch date"
                      type="date"
                      value={dispatchDate}
                      onChange={(event) => setDispatchDate(event.target.value)}
                    />
                  </Field>
                </div>
                <p className="cell-sub" data-testid="dispatch-summary">
                  LINES: {dispatchSummaryLines || "—"}
                  {shipment.charges.length > 0
                    ? ` · SHIPMENT CHARGES ${formatMoneyGBP(chargesTotal)}`
                    : ""}
                </p>
                <div className="form-actions">
                  <Button type="submit" variant="primary">
                    [ DISPATCH ]
                  </Button>
                </div>
              </form>
            </PanelBody>
          </Panel>
        ) : null}
      </div>

      <ConfirmDialog
        open={dispatchOpen}
        title="DISPATCH SHIPMENT"
        description={`DISPATCH ${shipment.document_number}${carrier.trim() ? ` VIA ${carrier.trim()}` : ""}${trackingNumber.trim() ? ` · TRACKING ${trackingNumber.trim()}` : ""} ON ${dispatchDate}? LINES: ${dispatchSummaryLines || "—"}${shipment.charges.length > 0 ? ` · SHIPMENT CHARGES ${formatMoneyGBP(chargesTotal)}` : ""}. THIS POSTS THE STOCK OUT AND THE COGS JOURNAL AND MAKES THE SHIPMENT INVOICEABLE.`}
        confirmLabel="[ DISPATCH ]"
        busyLabel="[ DISPATCHING ... ]"
        busy={dispatchBusy}
        error={dispatchError}
        onConfirm={() => void handleDispatchConfirm()}
        onClose={() => {
          if (!dispatchBusy) {
            setDispatchOpen(false);
            setDispatchError(null);
          }
        }}
      />
    </>
  );
}
