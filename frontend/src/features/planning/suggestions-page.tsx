import { useId, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { EntityPicker } from "@/components/ui/entity-picker";
import { IconButton } from "@/components/ui/icon-button";
import { KpiStrip } from "@/components/ui/kpi";
import { LookupField } from "@/components/ui/lookup-field";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatQuantity, formatTimestamp } from "@/features/inventory/format";
import { ApiError } from "@/lib/api/client";
import {
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import { suppliersQueryOptions } from "@/features/partners/queries";
import type { SuggestionOut, SuggestionStatus } from "./api";
import {
  SUGGESTION_PAGE_SIZE,
  SUGGESTION_REVIEW_PERMISSION,
  SUGGESTION_STATUS_FILTER_OPTIONS,
  convertHint,
  isConvertibleSuggestion,
  suggestionStatusTone,
  suppressionReasonLabel,
} from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { HorizonBanner } from "./horizon-banner";
import {
  productLabel,
  supplierLabel,
  supplierPickerColumns,
  warehouseLabel,
  warehousePickerColumns,
} from "./pickers";
import {
  convertSuggestionsAndInvalidate,
  generateSuggestionsAndInvalidate,
  reviewSuggestionAndInvalidate,
  suggestionsQueryOptions,
} from "./queries";
import { sentenceCase } from "@/lib/wording";

export interface SuggestionsPageProps {
  canReview: boolean;
  /** `purchasing:planned_po:create` — shows selection and CONVERT (feature 19). */
  canConvert?: boolean;
}

function convertErrorMessage(error: unknown): string {
  const base = apiErrorMessage(
    error,
    "The suggestions could not be converted.",
  );
  if (error instanceof ApiError) {
    const ids = error.details?.ineligible_suggestion_ids;
    if (Array.isArray(ids) && ids.length > 0) {
      return `${base} Ineligible: ${ids.map((id) => String(id)).join(", ")}`;
    }
  }
  return base;
}

interface AppliedFilters {
  status: SuggestionStatus | "";
  warehouseId: string;
  supplierId: string;
  noSupplier: string;
}

const EMPTY_FILTERS: AppliedFilters = {
  status: "",
  warehouseId: "",
  supplierId: "",
  noSupplier: "",
};

function supplierSortKey(
  row: SuggestionOut,
  supplierById: Map<string, { code: string }>,
): string {
  if (!row.supplier_id) {
    return "￿";
  }
  return supplierById.get(row.supplier_id)?.code ?? "￿";
}

/**
 * Reorder-suggestion worklist (feature 18): generated snapshots grouped by
 * supplier (no-supplier last), warehouse and product. GENERATE and REVIEW
 * are silent-state changes behind confirmations. CONVERT (feature 19,
 * `purchasing:planned_po:create`) groups the selected eligible suggestions
 * into one DRAFT planned PO per supplier + warehouse.
 */
export function SuggestionsPage({ canReview, canConvert = false }: SuggestionsPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const detailsTitleId = useId();
  const [statusInput, setStatusInput] = useState<SuggestionStatus | "">("");
  const [warehouseInput, setWarehouseInput] = useState("");
  const [supplierInput, setSupplierInput] = useState("");
  const [noSupplierInput, setNoSupplierInput] = useState("");
  const [applied, setApplied] = useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [warehousePickerOpen, setWarehousePickerOpen] = useState(false);
  const [supplierPickerOpen, setSupplierPickerOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [pendingReview, setPendingReview] = useState<SuggestionOut | null>(
    null,
  );
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [detailRow, setDetailRow] = useState<SuggestionOut | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [convertOpen, setConvertOpen] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);

  const query = useQuery(
    suggestionsQueryOptions({
      page,
      pageSize: SUGGESTION_PAGE_SIZE,
      status: applied.status || undefined,
      warehouseId: applied.warehouseId || undefined,
      supplierId: applied.supplierId || undefined,
      noSupplier:
        applied.noSupplier === ""
          ? undefined
          : applied.noSupplier === "true",
    }),
  );
  const openCountQuery = useQuery(
    suggestionsQueryOptions({ page: 1, pageSize: 1, status: "OPEN" }),
  );
  const suppressedCountQuery = useQuery(
    suggestionsQueryOptions({ page: 1, pageSize: 1, status: "SUPPRESSED" }),
  );
  const noSupplierCountQuery = useQuery(
    suggestionsQueryOptions({ page: 1, pageSize: 1, noSupplier: true }),
  );
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const suppliersQuery = useQuery(suppliersQueryOptions({ pageSize: 100 }));

  const productById = useMemo(
    () => new Map((productsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [productsQuery.data?.data],
  );
  const warehouseById = useMemo(
    () =>
      new Map((warehousesQuery.data?.data ?? []).map((row) => [row.id, row])),
    [warehousesQuery.data?.data],
  );
  const supplierById = useMemo(
    () => new Map((suppliersQuery.data?.data ?? []).map((row) => [row.id, row])),
    [suppliersQuery.data?.data],
  );
  const selectedWarehouse = warehouseById.get(warehouseInput);
  const selectedSupplier = supplierById.get(supplierInput);

  const rows = useMemo(() => {
    const sorted = [...(query.data?.data ?? [])];
    sorted.sort((a, b) => {
      const supplierA = supplierSortKey(a, supplierById);
      const supplierB = supplierSortKey(b, supplierById);
      if (supplierA !== supplierB) {
        return supplierA.localeCompare(supplierB);
      }
      const warehouseA =
        warehouseById.get(a.warehouse_id)?.code ?? a.warehouse_id;
      const warehouseB =
        warehouseById.get(b.warehouse_id)?.code ?? b.warehouse_id;
      if (warehouseA !== warehouseB) {
        return warehouseA.localeCompare(warehouseB);
      }
      const productA = productById.get(a.product_id)?.sku ?? a.product_id;
      const productB = productById.get(b.product_id)?.sku ?? b.product_id;
      return productA.localeCompare(productB);
    });
    return sorted;
  }, [query.data?.data, productById, supplierById, warehouseById]);

  const generateScopeLabel = (() => {
    const parts: string[] = [];
    const warehouse = warehouseById.get(applied.warehouseId);
    const supplier = supplierById.get(applied.supplierId);
    if (warehouse) {
      parts.push(`Warehouse ${warehouse.code}`);
    }
    if (supplier) {
      parts.push(`Supplier ${supplier.code}`);
    }
    return parts.length > 0
      ? `Scope: ${parts.join(" · ")}`
      : "Scope: all warehouses and suppliers";
  })();

  const generate = useMutation({
    mutationFn: () =>
      generateSuggestionsAndInvalidate(queryClient, {
        warehouse_id: applied.warehouseId || null,
        supplier_id: applied.supplierId || null,
      }),
    onSuccess: (result) => {
      setGenerateOpen(false);
      setGenerateError(null);
      showToast(
        `Generated: ${result.data.open} open · ${result.data.suppressed} suppressed · ${result.data.deleted_stale} stale deleted · ${result.data.skipped_no_rop} skipped (no ROP).`,
      );
    },
    onError: (error) => {
      setGenerateError(
        apiErrorMessage(error, "The suggestions could not be generated."),
      );
    },
  });

  const review = useMutation({
    mutationFn: (row: SuggestionOut) =>
      reviewSuggestionAndInvalidate(queryClient, row.id, row.version),
    onSuccess: () => {
      setPendingReview(null);
      setReviewError(null);
      showToast("Suggestion reviewed.");
    },
    onError: (error) => {
      setReviewError(
        apiErrorMessage(error, "The suggestion could not be reviewed."),
      );
    },
  });

  const selectedRows = useMemo(
    () =>
      rows.filter((row) => selectedIds.includes(row.id)),
    [rows, selectedIds],
  );
  const convertGroups = useMemo(() => {
    const groups = new Map<string, { supplier: string; warehouse: string; count: number }>();
    for (const row of selectedRows) {
      const supplier = row.supplier_id
        ? supplierById.get(row.supplier_id)
        : undefined;
      const warehouse = warehouseById.get(row.warehouse_id);
      const supplierLabelText = supplier
        ? `${supplier.code} · ${supplier.name}`
        : "—";
      const warehouseLabelText = warehouse
        ? `${warehouse.code} · ${warehouse.name}`
        : "—";
      const key = `${row.supplier_id ?? ""}|${row.warehouse_id}`;
      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        groups.set(key, {
          supplier: supplierLabelText,
          warehouse: warehouseLabelText,
          count: 1,
        });
      }
    }
    return [...groups.values()];
  }, [selectedRows, supplierById, warehouseById]);

  const convert = useMutation({
    mutationFn: () =>
      convertSuggestionsAndInvalidate(queryClient, selectedIds),
    onSuccess: (result) => {
      const created = result.data.planned_purchase_orders;
      const numbers = created.map((po) => po.document_number).join(", ");
      setConvertOpen(false);
      setConvertError(null);
      setSelectedIds([]);
      showToast(
        `Converted: created ${created.length} planned PO${created.length === 1 ? "" : "s"} (${numbers}).`,
      );
    },
    onError: (error) => {
      setConvertError(convertErrorMessage(error));
    },
  });

  const columns: DataTableColumn<SuggestionOut>[] = [
    {
      key: "supplier",
      header: "Supplier",
      render: (row) => {
        const supplier = row.supplier_id
          ? supplierById.get(row.supplier_id)
          : undefined;
        if (!row.supplier_id || row.no_supplier) {
          return (
            <StatusPill tone="warning">
              <span data-testid={`suggestion-no-supplier-${row.id}`}>
                No supplier
              </span>
            </StatusPill>
          );
        }
        return supplier ? (
          <span>
            <span className="sku">{supplier.code}</span> · {supplier.name}
          </span>
        ) : (
          "—"
        );
      },
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => {
        const warehouse = warehouseById.get(row.warehouse_id);
        return warehouse ? (
          <span>
            <span className="sku">{warehouse.code}</span> · {warehouse.name}
          </span>
        ) : (
          "—"
        );
      },
    },
    {
      key: "product",
      header: "Product",
      render: (row) => {
        const product = productById.get(row.product_id);
        return product ? (
          <span>
            <span className="sku">{product.sku}</span> · {product.description}
          </span>
        ) : (
          "—"
        );
      },
    },
    {
      key: "position",
      header: "Position",
      numeric: true,
      render: (row) => formatQuantity(row.inventory_position),
    },
    {
      key: "ropUsed",
      header: "ROP used",
      numeric: true,
      render: (row) => formatQuantity(row.rop_used),
    },
    {
      key: "recommended",
      header: "Recommended",
      numeric: true,
      render: (row) => formatQuantity(row.recommended_qty),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <span>
          <StatusPill tone={suggestionStatusTone(row.status)}>
            <span data-testid={`suggestion-status-${row.id}`}>{sentenceCase(row.status)}</span>
          </StatusPill>
          {row.suppression_reason ? (
            <span className="cell-sub" data-testid={`suggestion-reason-${row.id}`}>
              {" "}
              <StatusPill tone="muted">
                {suppressionReasonLabel(row.suppression_reason)}
              </StatusPill>
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: "horizon",
      header: "Horizon",
      render: (row) => row.horizon_as_at,
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          {canReview && (row.status === "OPEN" || row.status === "SUPPRESSED") ? (
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setReviewError(null);
                setPendingReview(row);
              }}
            >
              Review
            </button>
          ) : null}
          <button
            type="button"
            className="row-action"
            onClick={() => setDetailRow(row)}
          >
            Details
          </button>
        </span>
      ),
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title="Reorder suggestions"
        subtitle="Generated replenishment proposals from the current snapshot"
        breadcrumbs={[{ label: "Planning" }, { label: "Suggestions" }]}
        actions={
          canReview ? (
            <Button
              variant="primary"
              onClick={() => {
                setGenerateError(null);
                setGenerateOpen(true);
              }}
            >
              Generate
            </Button>
          ) : (
            <span className="cell-sub" data-testid="suggestion-list-read-only">
              Read only · {SUGGESTION_REVIEW_PERMISSION} required to generate or
              review
            </span>
          )
        }
      />
      <HorizonBanner />
      <KpiStrip
        label="Reorder suggestion counts"
        items={[
          {
            index: "01",
            label: "Open",
            value: openCountQuery.data
              ? `${openCountQuery.data.pagination.total}`
              : "—",
            meta: "Awaiting review",
            tone: "warn",
          },
          {
            index: "02",
            label: "Suppressed",
            value: suppressedCountQuery.data
              ? `${suppressedCountQuery.data.pagination.total}`
              : "—",
            meta: "Covered by open or planned PO",
            tone: "primary",
          },
          {
            index: "03",
            label: "No supplier",
            value: noSupplierCountQuery.data
              ? `${noSupplierCountQuery.data.pagination.total}`
              : "—",
            meta: "Needs a supplier link first",
            tone: "info",
          },
        ]}
      />
      <Panel aria-labelledby="suggestions-title">
        <PanelHead
          title="Suggestion worklist"
          id="suggestions-title"
          meta={query.data ? `${query.data.pagination.total} records` : "Loading"}
        />
        <form
          className="filter-bar"
          aria-label="Reorder suggestion filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setSelectedIds([]);
            setApplied({
              status: statusInput,
              warehouseId: warehouseInput,
              supplierId: supplierInput,
              noSupplier: noSupplierInput,
            });
          }}
        >
          <div className="filter-field">
            <label htmlFor="suggestion-filter-status">Status</label>
            <Select
              id="suggestion-filter-status"
              aria-label="Suggestion status filter"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as SuggestionStatus | "")
              }
            >
              {SUGGESTION_STATUS_FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
          <LookupField
            id="suggestion-filter-warehouse"
            label="Warehouse"
            value={selectedWarehouse ? warehouseLabel(selectedWarehouse) : ""}
            placeholder="All warehouses"
            onBrowse={() => setWarehousePickerOpen(true)}
            onClear={warehouseInput ? () => setWarehouseInput("") : undefined}
            browseLabel="Browse suggestion filter warehouses"
            testId="suggestion-filter-warehouse-display"
          />
          <LookupField
            id="suggestion-filter-supplier"
            label="Supplier"
            value={selectedSupplier ? supplierLabel(selectedSupplier) : ""}
            placeholder="All suppliers"
            onBrowse={() => setSupplierPickerOpen(true)}
            onClear={supplierInput ? () => setSupplierInput("") : undefined}
            browseLabel="Browse suggestion filter suppliers"
            testId="suggestion-filter-supplier-display"
          />
          <div className="filter-field">
            <label htmlFor="suggestion-filter-no-supplier">Supplier cover</label>
            <Select
              id="suggestion-filter-no-supplier"
              aria-label="Suggestion supplier cover filter"
              value={noSupplierInput}
              onChange={(event) => setNoSupplierInput(event.target.value)}
            >
              <option value="">All</option>
              <option value="true">No supplier only</option>
              <option value="false">With supplier only</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">Apply</Button>
            <Button
              onClick={() => {
                setStatusInput("");
                setWarehouseInput("");
                setSupplierInput("");
                setNoSupplierInput("");
                setApplied(EMPTY_FILTERS);
                setPage(1);
                setSelectedIds([]);
              }}
            >
              Reset
            </Button>
          </div>
        </form>
        {canConvert && selectedIds.length > 0 ? (
          <div className="bulk-bar" data-testid="suggestion-convert-bar">
            <span className="bulk-count" aria-live="polite" aria-atomic="true">
              Selected {selectedIds.length}
            </span>
            <div className="bulk-actions" role="group" aria-label="Bulk actions">
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setConvertError(null);
                  setConvertOpen(true);
                }}
              >
                Convert
              </Button>
              <Button size="sm" onClick={() => setSelectedIds([])}>
                Clear
              </Button>
            </div>
          </div>
        ) : null}
        {query.isPending ? (
          <div className="empty-state">
            <strong>Loading suggestions</strong>
            Reading the suggestion worklist.
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                "The suggestion list could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.id}
            caption="Reorder suggestions with supplier, warehouse, product, inventory position, reorder point used, recommended quantity, status and horizon date."
            emptyTitle={filterActive ? "No matching suggestions" : "No suggestions"}
            emptyMessage={
              filterActive
                ? "No matches for the current filters."
                : "Generate suggestions to fill this worklist."
            }
            selectable={canConvert}
            selectedKeys={selectedIds}
            onSelectionChange={setSelectedIds}
            isRowSelectable={isConvertibleSuggestion}
            rowSelectionHint={convertHint}
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={(next) => {
                setPage(next);
                setSelectedIds([]);
              }}
              unit="suggestions"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={generateOpen}
        title="Generate reorder suggestions"
        description={`${generateScopeLabel}. Existing open and suppressed rows in scope are replaced by the current snapshot.`}
        confirmLabel="Generate"
        busy={generate.isPending}
        error={generateError}
        onConfirm={() => generate.mutate()}
        onClose={() => {
          if (!generate.isPending) {
            setGenerateOpen(false);
            setGenerateError(null);
          }
        }}
      />
      <ConfirmDialog
        open={pendingReview !== null}
        title="Review suggestion"
        description={
          pendingReview
            ? `Mark the ${productById.get(pendingReview.product_id)?.sku ?? "product"} suggestion as reviewed. This does not create a purchase order.`
            : undefined
        }
        confirmLabel="Review"
        busy={review.isPending}
        error={reviewError}
        onConfirm={() => {
          if (pendingReview) {
            review.mutate(pendingReview);
          }
        }}
        onClose={() => {
          if (!review.isPending) {
            setPendingReview(null);
            setReviewError(null);
          }
        }}
      />
      <ConfirmDialog
        open={convertOpen}
        title="Convert suggestions"
        description={
          <>
            Create {convertGroups.length} draft planned PO
            {convertGroups.length === 1 ? "" : "s"} from {selectedIds.length}{" "}
            selected suggestion{selectedIds.length === 1 ? "" : "s"} — one
            draft planned PO per supplier and warehouse.
            {convertGroups.length > 0 ? (
              <>
                {" "}
                {convertGroups.map((group) => (
                  <span key={`${group.supplier}|${group.warehouse}`}>
                    {group.supplier} · {group.warehouse} ({group.count} line
                    {group.count === 1 ? "" : "s"});{" "}
                  </span>
                ))}
              </>
            ) : null}
          </>
        }
        confirmLabel="Convert"
        busyLabel="Converting…"
        busy={convert.isPending}
        error={convertError}
        onConfirm={() => convert.mutate()}
        onClose={() => {
          if (!convert.isPending) {
            setConvertOpen(false);
            setConvertError(null);
          }
        }}
      />
      <Dialog
        open={detailRow !== null}
        onClose={() => setDetailRow(null)}
        aria-labelledby={detailsTitleId}
      >
        {detailRow ? (
          <SuggestionDetailsBody
            row={detailRow}
            titleId={detailsTitleId}
            productLabelText={
              detailRow.product_id
                ? (() => {
                    const product = productById.get(detailRow.product_id);
                    return product ? productLabel(product) : "—";
                  })()
                : "—"
            }
            warehouseLabelText={
              (() => {
                const warehouse = warehouseById.get(detailRow.warehouse_id);
                return warehouse ? warehouseLabel(warehouse) : "—";
              })()
            }
            supplierLabelText={
              detailRow.supplier_id
                ? (() => {
                    const supplier = supplierById.get(detailRow.supplier_id);
                    return supplier ? supplierLabel(supplier) : "—";
                  })()
                : "No supplier"
            }
            onClose={() => setDetailRow(null)}
          />
        ) : null}
      </Dialog>
      <EntityPicker
        open={warehousePickerOpen}
        title="Select warehouse"
        searchLabel="Search warehouses"
        searchPlaceholder="Search code or name"
        caption="Warehouses for the suggestion filter."
        records={warehousesQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? apiErrorMessage(warehousesQuery.error, "The warehouse list could not be loaded.")
            : undefined
        }
        onSelect={(row) => setWarehouseInput(row.id)}
        onClose={() => setWarehousePickerOpen(false)}
      />
      <EntityPicker
        open={supplierPickerOpen}
        title="Select supplier"
        searchLabel="Search suppliers"
        searchPlaceholder="Search code or name"
        caption="Suppliers for the suggestion filter."
        records={suppliersQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={supplierPickerColumns}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? apiErrorMessage(suppliersQuery.error, "The supplier list could not be loaded.")
            : undefined
        }
        onSelect={(row) => setSupplierInput(row.id)}
        onClose={() => setSupplierPickerOpen(false)}
      />
    </>
  );
}

function SuggestionDetailsBody({
  row,
  titleId,
  productLabelText,
  warehouseLabelText,
  supplierLabelText,
  onClose,
}: {
  row: SuggestionOut;
  titleId: string;
  productLabelText: string;
  warehouseLabelText: string;
  supplierLabelText: string;
  onClose: () => void;
}) {
  const entries: Array<[string, string]> = [
    ["Product", productLabelText],
    ["Warehouse", warehouseLabelText],
    ["Supplier", supplierLabelText],
    ["Status", sentenceCase(row.status)],
    ["Suppression reason", suppressionReasonLabel(row.suppression_reason) || "—"],
    ["Sellable on hand", formatQuantity(row.sellable_on_hand)],
    ["Allocated", formatQuantity(row.allocated)],
    ["Available", formatQuantity(row.available)],
    ["Backordered", formatQuantity(row.backordered)],
    ["Committed", formatQuantity(row.committed)],
    ["On order", formatQuantity(row.on_order)],
    ["Inventory position", formatQuantity(row.inventory_position)],
    ["ROP used", formatQuantity(row.rop_used)],
    ["Safety stock", formatQuantity(row.safety_stock)],
    ["MOQ", formatQuantity(row.moq)],
    ["Order multiple", formatQuantity(row.order_multiple)],
    [
      "Lead time, days",
      row.lead_time_days === null ? "—" : `${row.lead_time_days}`,
    ],
    [
      "Forecast used",
      row.forecast_period_type || row.forecast_period_start
        ? `${row.forecast_period_type ? sentenceCase(row.forecast_period_type) : "—"} · ${row.forecast_period_start ?? "—"} · ${formatQuantity(row.forecast_quantity)}`
        : "—",
    ],
    ["Recommended qty", formatQuantity(row.recommended_qty)],
    ["Horizon as at", row.horizon_as_at],
    ["Generated at", formatTimestamp(row.generated_at)],
    ["Generated by", row.generated_by],
  ];
  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">Snapshot</span>
          <h2 id={titleId} className="dialog-title">
            Suggestion details
          </h2>
          <p className="dialog-sub">
            Inputs captured when this suggestion was generated.
          </p>
        </div>
        <IconButton label="Close suggestion details" size="sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        <div data-testid="suggestion-details">
          {entries.map(([label, value]) => (
            <dl key={label} className="kv">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </dl>
          ))}
        </div>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose}>Close</Button>
      </div>
    </>
  );
}
