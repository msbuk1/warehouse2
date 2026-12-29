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
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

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
      showToast(t("fulfilment.pick-recorded", "Pick recorded."));
    } catch (error) {
      setPickError(apiErrorMessage(error, t("fulfilment.the-pick-could-not-be-recorded", "The pick could not be recorded.")));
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
      setPackageError(t("fulfilment.weight-kg-must-be-greater-than-0", "Weight kg must be greater than 0"));
      return;
    }
    if (
      !isValidDimension(packageLength) ||
      !isValidDimension(packageWidth) ||
      !isValidDimension(packageHeight)
    ) {
      setPackageError(t("fulfilment.dimensions-must-be-0-or-more", "Dimensions must be 0 or more"));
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
      showToast(t("fulfilment.package-added", "Package added."));
    } catch (error) {
      setPackageError(
        apiErrorMessage(error, t("fulfilment.the-package-could-not-be-added", "The package could not be added.")),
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
      showToast(t("fulfilment.package-label-pdf-generated", "Package label PDF generated."));
    } catch (error) {
      setLabelError(
        apiErrorMessage(error, t(
          "fulfilment.the-package-label-could-not-be-generated",
          "The package label could not be generated.",
        )),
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
      setDispatchFormError(t("fulfilment.dispatch-date-is-required", "Dispatch date is required"));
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
      showToast(t("fulfilment.shipment-dispatched", "Shipment dispatched."));
    } catch (error) {
      setDispatchError(
        apiErrorMessage(error, t("fulfilment.the-shipment-could-not-be-dispatched", "The shipment could not be dispatched.")),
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
      header: t("common.line", "Line"),
      render: (row) => String(row.line_number).padStart(2, "0"),
    },
    {
      key: "sku",
      header: t("common.sku", "SKU"),
      render: (row) => <span className="sku">{row.product_sku}</span>,
    },
    {
      key: "soLine",
      header: t("fulfilment.so-line", "SO line"),
      render: (row) => {
        const allocation = allocationForLine(allocationsById, row);
        return allocation?.line_number !== null && allocation !== undefined
          ? String(allocation.line_number).padStart(2, "0")
          : "—";
      },
    },
    {
      key: "location",
      header: t("common.location", "Location"),
      render: (row) =>
        allocationForLine(allocationsById, row)?.location_code ?? "—",
    },
    {
      key: "lotSerial",
      header: t("common.lot-serial", "Lot / serial"),
      render: (row) => {
        const allocation = allocationForLine(allocationsById, row);
        return allocation?.serial_number ?? allocation?.lot_number ?? "—";
      },
    },
    {
      key: "type",
      header: t("common.type", "Type"),
      render: (row) => row.product_type_code,
    },
    {
      key: "allocated",
      header: t("common.allocated", "Allocated"),
      numeric: true,
      render: (row) => formatQuantity(row.quantity_allocated),
    },
    {
      key: "picked",
      header: t("fulfilment.picked", "Picked"),
      numeric: true,
      render: (row) =>
        row.quantity_picked !== null
          ? formatQuantity(row.quantity_picked)
          : "—",
    },
    {
      key: "shipped",
      header: t("common.shipped", "Shipped"),
      numeric: true,
      render: (row) =>
        row.quantity_shipped !== null
          ? formatQuantity(row.quantity_shipped)
          : "—",
    },
    {
      key: "shortPickReason",
      header: t("fulfilment.short-pick-reason", "Short-pick reason"),
      render: (row) => row.short_pick_reason ?? "—",
    },
    {
      key: "barcode",
      header: t("common.barcode", "Barcode"),
      render: (row) => row.scanned_barcode ?? "—",
    },
  ];

  const packageColumns: DataTableColumn<ShipmentPackageOut>[] = [
    {
      key: "index",
      header: t("fulfilment.package", "Package"),
      render: (row) => String(row.package_index).padStart(2, "0"),
    },
    {
      key: "weight",
      header: t("fulfilment.weight-kg", "Weight kg"),
      numeric: true,
      render: (row) => formatQuantity(row.weight_kg),
    },
    {
      key: "dimensions",
      header: t("common.dimensions", "Dimensions"),
      render: (row) => dimensionsLabel(row),
    },
    {
      key: "label",
      header: t("fulfilment.label", "Label"),
      render: (row) => (
        <Button
          type="button"
          size="sm"
          disabled={labelBusyId === row.id}
          aria-label={t(
            "fulfilment.download-package-label-for-package-package-index",
            "Download package label for package {packageIndex}",
            { packageIndex: row.package_index },
          )}
          onClick={() => void handleDownloadLabel(row)}
        >
          {labelBusyId === row.id ? t("common.action-working", "Working…") : t("fulfilment.action-label", "Label")}
        </Button>
      ),
    },
  ];

  if (shipmentQuery.isPending && !shipment) {
    return (
      <>
        <PageHeader
          title={t("fulfilment.shipment-3", "Shipment")}
          subtitle={t("fulfilment.loading-shipment", "Loading shipment")}
          breadcrumbs={[
            { label: t("common.sales", "Sales") },
            { label: t("fulfilment.shipments", "Shipments"), to: "/sales/shipments" },
            { label: t("fulfilment.shipment-3", "Shipment") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("fulfilment.loading-shipment", "Loading shipment")}</strong>
          {t("fulfilment.reading-the-shipment", "Reading the shipment.")}
        </div>
      </>
    );
  }

  if (shipmentQuery.isError && !shipment) {
    return (
      <>
        <PageHeader
          title={t("fulfilment.shipment-3", "Shipment")}
          subtitle={t("fulfilment.the-shipment-could-not-be-loaded", "The shipment could not be loaded")}
          breadcrumbs={[
            { label: t("common.sales", "Sales") },
            { label: t("fulfilment.shipments", "Shipments"), to: "/sales/shipments" },
            { label: t("fulfilment.shipment-3", "Shipment") },
          ]}
        />
        <Panel aria-labelledby="shipment-load-error-title">
          <PanelHead title={t("fulfilment.shipment-3", "Shipment")} id="shipment-load-error-title" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                shipmentQuery.error,
                t("fulfilment.the-shipment-could-not-be-loaded-2", "The shipment could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void shipmentQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              {isUnauthenticated(shipmentQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/sales/shipments">
                {t("fulfilment.back-to-shipments", "Back to shipments")}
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
          t("fulfilment.shipment-name", "Shipment"),
          shipment.warehouse_code ?? undefined,
          shipment.customer_name ?? undefined,
        ]
          .filter(Boolean)
          .join(" · ")}
        breadcrumbs={[
          { label: t("common.sales", "Sales") },
          { label: t("fulfilment.shipments", "Shipments"), to: "/sales/shipments" },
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
              {t("common.back", "Back")}
            </Link>
            {canCreateInvoice && shipment.status === "DISPATCHED" ? (
              <Link
                className="btn btn-primary"
                to="/sales/sales-invoices/from-shipment/$shipmentId"
                params={{ shipmentId: shipment.id }}
                data-testid="shipment-create-invoice"
              >
                {t("fulfilment.create-invoice", "Create invoice")}
              </Link>
            ) : null}
          </>
        }
      />

      <div className="stack">
        <Panel aria-labelledby="shipment-meta-title">
          <PanelHead
            title={t("fulfilment.shipment-detail", "Shipment detail")}
            id="shipment-meta-title"
            meta={shipment.is_invoiceable ? t("fulfilment.invoiceable", "Invoiceable") : t("fulfilment.not-invoiceable", "Not invoiceable")}
          />
          <PanelBody>
            <dl>
              <div className="kv">
                <dt>{t("common.sales-order", "Sales order")}</dt>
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
                <dt>{t("common.customer", "Customer")}</dt>
                <dd>{shipment.customer_name ?? "—"}</dd>
              </div>
              <div className="kv">
                <dt>{t("common.warehouse", "Warehouse")}</dt>
                <dd>{shipment.warehouse_code ?? "—"}</dd>
              </div>
              <div className="kv">
                <dt>{t("fulfilment.carrier", "Carrier")}</dt>
                <dd data-testid="shipment-carrier-display">
                  {shipment.carrier ?? "—"}
                </dd>
              </div>
              <div className="kv">
                <dt>{t("fulfilment.tracking", "Tracking")}</dt>
                <dd data-testid="shipment-tracking-display">
                  {shipment.tracking_number ?? "—"}
                </dd>
              </div>
              <div className="kv">
                <dt>{t("fulfilment.dispatch-date", "Dispatch date")}</dt>
                <dd data-testid="shipment-dispatch-date-display">
                  {shipment.dispatch_date ?? "—"}
                </dd>
              </div>
              <div className="kv">
                <dt>{t("common.status", "Status")}</dt>
                <dd data-testid="shipment-status-display">{sentenceCase(shipment.status)}</dd>
              </div>
              <div className="kv">
                <dt>{t("fulfilment.invoiceable", "Invoiceable")}</dt>
                <dd data-testid="shipment-invoiceable-display">
                  {shipment.is_invoiceable ? t("common.yes", "Yes") : t("common.no", "No")}
                </dd>
              </div>
              <div className="kv">
                <dt>{t("fulfilment.cogs-journal", "COGS journal")}</dt>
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
                      t("common.posted", "Posted")
                    )
                  ) : (
                    t("fulfilment.posts-at-dispatch", "— posts at dispatch")
                  )}
                </dd>
              </div>
              <div className="kv">
                <dt>{t("fulfilment.stock-out", "Stock out")}</dt>
                <dd>{shipment.stock_document_id ? t("common.posted", "Posted") : "—"}</dd>
              </div>
              <div className="kv">
                <dt>{t("fulfilment.delivery-address", "Delivery address")}</dt>
                <dd>{addressLabel(shipment)}</dd>
              </div>
              {shipment.dispatched_at ? (
                <div className="kv">
                  <dt>{t("fulfilment.dispatched", "Dispatched")}</dt>
                  <dd>
                    {formatTimestamp(shipment.dispatched_at)} ·{" "}
                    {shipment.dispatched_by ?? ""}
                  </dd>
                </div>
              ) : null}
            </dl>
            <p className="cell-sub">
              {t(
                "fulfilment.a-shipment-is-invoiceable-only-when-dispatched",
                "A shipment is invoiceable only when dispatched. Dispatch posts the stock out and one COGS journal for this shipment.",
              )}
            </p>
          </PanelBody>
        </Panel>

        <Panel aria-labelledby="shipment-lines-title">
          <PanelHead
            title={t("fulfilment.shipment-lines", "Shipment lines")}
            id="shipment-lines-title"
            meta={t("fulfilment.lines-lines", "{lines} lines", { lines: shipment.lines.length })}
          />
          <DataTable
            columns={lineColumns}
            rows={shipment.lines}
            getRowKey={(row) => row.id}
            caption={t(
              "fulfilment.shipment-lines-with-sku-sales-order-line",
              "Shipment lines with SKU, sales order line, location, lot or serial, allocated, picked and shipped quantities and short-pick reason.",
            )}
            emptyTitle={t("common.no-lines", "No lines")}
            emptyMessage={t("fulfilment.this-shipment-has-no-lines", "This shipment has no lines.")}
          />
        </Panel>

        {canViewInvoices || canCreateInvoice ? (
          <Panel aria-labelledby="shipment-invoicing-title">
            <PanelHead
              title={t("fulfilment.invoicing", "Invoicing")}
              id="shipment-invoicing-title"
              meta={
                shipment.status === "DISPATCHED"
                  ? t("fulfilment.invoiceable", "Invoiceable")
                  : t("fulfilment.not-invoiceable-until-dispatched", "Not invoiceable until dispatched")
              }
            />
            <PanelBody>
              <dl>
                {shipment.lines.map((line) => (
                  <div className="kv" key={line.id}>
                    <dt>
                      <span className="sku">{line.product_sku}</span> {t(
                        "fulfilment.line-line-number-invoiced",
                        "line {lineNumber} invoiced",
                        { lineNumber: line.line_number },
                      )}
                    </dt>
                    <dd data-testid={`shipment-invoiced-${line.id}`}>
                      {t("fulfilment.value-of-quantity-shipped-shipped", "{value} of {quantityShipped} shipped", { value: formatQuantity(
                        invoicedBySoLine.get(line.sales_order_line_id) ?? "0",
                      ), quantityShipped: formatQuantity(line.quantity_shipped ?? "0") })}
                    </dd>
                  </div>
                ))}
                <div className="kv">
                  <dt>{t("fulfilment.linked-invoices", "Linked invoices")}</dt>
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
                      : t("fulfilment.none-yet", "— none yet")}
                  </dd>
                </div>
              </dl>
            </PanelBody>
          </Panel>
        ) : null}

        {isPacked && canPick ? (
          <Panel aria-labelledby="pick-station-title">
            <PanelHead
              title={t("fulfilment.pick-station", "Pick station")}
              id="pick-station-title"
              meta={t("fulfilment.by-location-lot", "By location · Lot")}
            />
            <PanelBody>
              <p className="cell-sub">
                {t(
                  "fulfilment.pick-in-location-order-picking-less-than",
                  "Pick in location order. Picking less than allocated is a short-pick: the unfulfilled allocation is released and the line stays backordered.",
                )}
              </p>
              {pickError ? (
                <div className="error-state" role="alert">
                  {pickError}
                </div>
              ) : null}
              <div className="table-scroll">
                <table className="data-table doc-table doc-edit-table">
                  <caption className="sr-only">
                    {t(
                      "fulfilment.pick-list-grouped-by-location-then-lot",
                      "Pick list grouped by location then lot, with picked quantity, short-pick reason and optional barcode scan per line.",
                    )}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("common.sku", "SKU")}</th>
                      <th scope="col">{t("common.lot-serial", "Lot / serial")}</th>
                      <th scope="col" className="num">{t("common.allocated", "Allocated")}</th>
                      <th scope="col" className="num">{t("fulfilment.picked-qty", "Picked qty")}</th>
                      <th scope="col">{t("fulfilment.short-pick-reason", "Short-pick reason")}</th>
                      <th scope="col">{t("fulfilment.barcode-optional", "Barcode, optional")}</th>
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
                      const lineLabel = t(
                        "fulfilment.product-sku-line-line-number",
                        "{productSku} line {lineNumber}",
                        { productSku: line.product_sku, lineNumber: line.line_number },
                      );
                      return (
                        <Fragment key={line.id}>
                          {showGroupHeader ? (
                            <tr key={`group-${line.id}`}>
                              <td colSpan={6} data-testid={`pick-group-${line.id}`}>
                                <strong>
                                  {locationCode ?? t("fulfilment.location", "Location —")}
                                  {lotLabel ? ` · ${t("fulfilment.lot-lot-label", "Lot {lotLabel}", { lotLabel })}` : ""}
                                </strong>
                              </td>
                            </tr>
                          ) : null}
                          <tr key={line.id}>
                            <td className="col-sku">
                              <span className="sku">{line.product_sku}</span>
                              <span className="cell-sub">
                                {" "}
                                · {t("fulfilment.so-line-line-number", "SO line {lineNumber}", { lineNumber: allocation?.line_number !== null &&
                                allocation !== undefined
                                  ? allocation.line_number
                                  : "—" })}
                              </span>
                            </td>
                            <td>{lotLabel ?? "—"}</td>
                            <td className="num">
                              {formatQuantity(line.quantity_allocated)}
                            </td>
                            <td className="num col-qty">
                              <Input
                                id={`pick-qty-${line.id}`}
                                aria-label={t("fulfilment.picked-quantity-for-line-label", "Picked quantity for {lineLabel}", { lineLabel })}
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
                                aria-label={t(
                                  "fulfilment.short-pick-reason-for-line-label",
                                  "Short-pick reason for {lineLabel}",
                                  { lineLabel },
                                )}
                                value={draft.shortPickReason}
                                autoComplete="off"
                                maxLength={500}
                                placeholder={t("fulfilment.required-when-short", "Required when short")}
                                onChange={(event) =>
                                  updatePickDraft(line.id, {
                                    shortPickReason: event.target.value,
                                  })
                                }
                              />
                              {error ? (
                                <p className="field-error">{error}</p>
                              ) : null}
                            </td>
                            <td>
                              <Input
                                id={`pick-barcode-${line.id}`}
                                aria-label={t("fulfilment.barcode-for-line-label", "Barcode for {lineLabel}", { lineLabel })}
                                value={draft.barcode}
                                autoComplete="off"
                                maxLength={100}
                                placeholder={t("fulfilment.scan-optional", "Scan, optional")}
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
                  {pickBusy ? t("common.action-recording", "Recording…") : t("fulfilment.record-pick", "Record pick")}
                </Button>
              </div>
            </PanelBody>
          </Panel>
        ) : isPacked ? (
          <Panel aria-labelledby="pick-station-title">
            <PanelHead title={t("fulfilment.pick-station", "Pick station")} id="pick-station-title" meta={t("common.read-only", "Read only")} />
            <PanelBody>
              <p className="cell-sub">
                {t(
                  "fulfilment.recording-picks-needs-warehouse-pick-execute",
                  "Recording picks needs warehouse:pick:execute.",
                )}
              </p>
            </PanelBody>
          </Panel>
        ) : null}

        <Panel aria-labelledby="pack-station-title">
          <PanelHead
            title={t("fulfilment.pack-station", "Pack station")}
            id="pack-station-title"
            meta={t("fulfilment.packages-packages", "{packages} packages", { packages: shipment.packages.length })}
          />
          {labelError ? (
            <PanelBody>
              <div className="error-state" role="alert">
                {labelError}
              </div>
            </PanelBody>
          ) : null}
          <DataTable
            columns={packageColumns}
            rows={shipment.packages}
            getRowKey={(row) => row.id}
            caption={t(
              "fulfilment.packages-on-this-shipment-with-weight-dimensions",
              "Packages on this shipment with weight, dimensions and label download.",
            )}
            emptyTitle={t("fulfilment.no-packages", "No packages")}
            emptyMessage={t(
              "fulfilment.no-packages-have-been-added-to-this",
              "No packages have been added to this shipment yet.",
            )}
          />
          {isPacked && canPick ? (
            <PanelBody>
              {packageError ? (
                <div className="error-state" role="alert">
                  {packageError}
                </div>
              ) : null}
              <form
                aria-label={t("fulfilment.add-package", "Add package")}
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleAddPackage();
                }}
              >
                <div className="form-grid">
                  <Field label={t("fulfilment.weight-kg", "Weight kg")} htmlFor="package-weight" required>
                    <Input
                      id="package-weight"
                      aria-label={t("fulfilment.package-weight-kg", "Package weight kg")}
                      inputMode="decimal"
                      value={packageWeight}
                      autoComplete="off"
                      placeholder="0.000"
                      onChange={(event) => setPackageWeight(event.target.value)}
                    />
                  </Field>
                  <Field label={t("fulfilment.length-m", "Length m")} htmlFor="package-length">
                    <Input
                      id="package-length"
                      aria-label={t("fulfilment.package-length-m", "Package length m")}
                      inputMode="decimal"
                      value={packageLength}
                      autoComplete="off"
                      onChange={(event) => setPackageLength(event.target.value)}
                    />
                  </Field>
                  <Field label={t("fulfilment.width-m", "Width m")} htmlFor="package-width">
                    <Input
                      id="package-width"
                      aria-label={t("fulfilment.package-width-m", "Package width m")}
                      inputMode="decimal"
                      value={packageWidth}
                      autoComplete="off"
                      onChange={(event) => setPackageWidth(event.target.value)}
                    />
                  </Field>
                  <Field label={t("fulfilment.height-m", "Height m")} htmlFor="package-height">
                    <Input
                      id="package-height"
                      aria-label={t("fulfilment.package-height-m", "Package height m")}
                      inputMode="decimal"
                      value={packageHeight}
                      autoComplete="off"
                      onChange={(event) => setPackageHeight(event.target.value)}
                    />
                  </Field>
                  <Field label={t("fulfilment.dimensions-text", "Dimensions text")} htmlFor="package-dimensions-text">
                    <Input
                      id="package-dimensions-text"
                      aria-label={t("fulfilment.package-dimensions-text", "Package dimensions text")}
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
                    {packageBusy ? t("common.action-adding", "Adding…") : t("fulfilment.add-package", "Add package")}
                  </Button>
                </div>
              </form>
            </PanelBody>
          ) : (
            <PanelBody>
              <p className="cell-sub">
                {isPacked ? t(
                  "fulfilment.packages-are-read-only-here-adding-packages",
                  "Packages are read only here — adding packages needs warehouse:pick:execute.",
                ) : t(
                  "fulfilment.packages-are-read-only-here-once-dispatched",
                  "Packages are read only here once dispatched.",
                )}
              </p>
            </PanelBody>
          )}
        </Panel>

        {shipment.charges.length > 0 ? (
          <Panel aria-labelledby="shipment-charges-title">
            <PanelHead
              title={t("fulfilment.shipment-charges", "Shipment charges")}
              id="shipment-charges-title"
              meta={t("fulfilment.at-dispatch-no-gl", "At dispatch · No GL")}
            />
            <PanelBody>
              <p className="cell-sub">
                {t(
                  "fulfilment.shipment-level-charges-recalculated-on-the-shipped",
                  "Shipment-level charges recalculated on the shipped lines at dispatch. No GL is posted for these charges at shipment; the invoice copies them.",
                )}
              </p>
              <DataTable
                columns={[
                  {
                    key: "definition",
                    header: t("common.charge", "Charge"),
                    render: (row) => (
                      <span>
                        {row.definition_name ?? row.definition_code}
                        <span className="cell-sub"> · {row.definition_code}</span>
                      </span>
                    ),
                  },
                  { key: "basis", header: t("common.basis", "Basis"), render: (row) => sentenceCase(row.basis) },
                  {
                    key: "apply",
                    header: t("common.applies-per", "Applies per"),
                    render: (row) => sentenceCase(row.applies_per),
                  },
                  {
                    key: "rate",
                    header: t("common.rate", "Rate"),
                    numeric: true,
                    render: (row) => trimDecimalZeros(row.rate),
                  },
                  {
                    key: "basisQty",
                    header: t("common.basis-qty", "Basis qty"),
                    numeric: true,
                    render: (row) => formatQuantity(row.basis_quantity),
                  },
                  {
                    key: "amount",
                    header: t("common.amount", "Amount"),
                    numeric: true,
                    render: (row) => formatMoneyGBP(row.amount),
                  },
                  {
                    key: "vat",
                    header: t("fulfilment.vat", "VAT %"),
                    numeric: true,
                    render: (row) =>
                      row.vat_rate_pct ? trimDecimalZeros(row.vat_rate_pct) : "—",
                  },
                ]}
                rows={shipment.charges}
                getRowKey={(row) => row.id}
                caption={t(
                  "fulfilment.shipment-charges-recalculated-at-dispatch-with-basis",
                  "Shipment charges recalculated at dispatch with basis, rate, basis quantity, amount and VAT rate.",
                )}
              />
            </PanelBody>
          </Panel>
        ) : null}

        {isPacked && canDispatch ? (
          <Panel aria-labelledby="dispatch-title">
            <PanelHead title={t("fulfilment.dispatch", "Dispatch")} id="dispatch-title" meta={t("fulfilment.posts-cogs", "Posts COGS")} />
            <PanelBody>
              {dispatchFormError ? (
                <div className="error-state" role="alert">
                  {dispatchFormError}
                </div>
              ) : null}
              <form
                aria-label={t("fulfilment.dispatch-shipment", "Dispatch shipment")}
                onSubmit={(event) => {
                  event.preventDefault();
                  openDispatchConfirm();
                }}
              >
                <div className="form-grid">
                  <Field label={t("fulfilment.carrier", "Carrier")} htmlFor="dispatch-carrier">
                    <Input
                      id="dispatch-carrier"
                      aria-label={t("fulfilment.carrier", "Carrier")}
                      value={carrier}
                      autoComplete="off"
                      maxLength={100}
                      onChange={(event) => setCarrier(event.target.value)}
                    />
                  </Field>
                  <Field label={t("fulfilment.tracking-number", "Tracking number")} htmlFor="dispatch-tracking">
                    <Input
                      id="dispatch-tracking"
                      aria-label={t("fulfilment.tracking-number", "Tracking number")}
                      value={trackingNumber}
                      autoComplete="off"
                      maxLength={100}
                      onChange={(event) => setTrackingNumber(event.target.value)}
                    />
                  </Field>
                  <Field label={t("fulfilment.dispatch-date", "Dispatch date")} htmlFor="dispatch-date" required>
                    <Input
                      id="dispatch-date"
                      aria-label={t("fulfilment.dispatch-date", "Dispatch date")}
                      type="date"
                      value={dispatchDate}
                      onChange={(event) => setDispatchDate(event.target.value)}
                    />
                  </Field>
                </div>
                <p className="cell-sub" data-testid="dispatch-summary">
                  {t("fulfilment.lines-dispatch-summary-lines-charges-total", "Lines: {dispatchSummaryLines}{chargesTotal}", { dispatchSummaryLines: dispatchSummaryLines || "—", chargesTotal: shipment.charges.length > 0
                    ? ` · ${t(
                      "fulfilment.shipment-charges-charges-total",
                      "Shipment charges {chargesTotal}",
                      { chargesTotal: formatMoneyGBP(chargesTotal) },
                    )}`
                    : "" })}
                </p>
                <div className="form-actions">
                  <Button type="submit" variant="primary">
                    {t("fulfilment.action-dispatch", "Dispatch")}
                  </Button>
                </div>
              </form>
            </PanelBody>
          </Panel>
        ) : null}
      </div>

      <ConfirmDialog
        open={dispatchOpen}
        title={t("fulfilment.dispatch-shipment", "Dispatch shipment")}
        description={t("fulfilment.dispatch-document-number-carrier-tracking-number-on-dispatch", "Dispatch {documentNumber}{carrier}{trackingNumber} on {dispatchDate}? Lines: {dispatchSummaryLines}{chargesTotal}. This posts the stock out and the COGS journal and makes the shipment invoiceable.", { documentNumber: shipment.document_number, carrier: carrier.trim() ? ` ${t("fulfilment.via-carrier", "via {carrier}", { carrier: carrier.trim() })}` : "", trackingNumber: trackingNumber.trim() ? ` · ${t(
          "fulfilment.tracking-tracking-number",
          "Tracking {trackingNumber}",
          { trackingNumber: trackingNumber.trim() },
        )}` : "", dispatchDate, dispatchSummaryLines: dispatchSummaryLines || "—", chargesTotal: shipment.charges.length > 0 ? ` · ${t(
          "fulfilment.shipment-charges-charges-total",
          "Shipment charges {chargesTotal}",
          { chargesTotal: formatMoneyGBP(chargesTotal) },
        )}` : "" })}
        confirmLabel={t("fulfilment.action-dispatch", "Dispatch")}
        busyLabel={t("fulfilment.action-dispatching", "Dispatching…")}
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
