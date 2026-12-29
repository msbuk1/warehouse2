import { t, tn } from "@/lib/labels";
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
    t("planning.the-suggestions-could-not-be-converted", "The suggestions could not be converted."),
  );
  if (error instanceof ApiError) {
    const ids = error.details?.ineligible_suggestion_ids;
    if (Array.isArray(ids) && ids.length > 0) {
      return t(
        "planning.base-ineligible-value",
        "{base} Ineligible: {value}",
        { base, value: ids.map((id) => String(id)).join(", ") },
      );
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
      parts.push(t("planning.warehouse-code", "Warehouse {code}", { code: warehouse.code }));
    }
    if (supplier) {
      parts.push(t("planning.supplier-code", "Supplier {code}", { code: supplier.code }));
    }
    return parts.length > 0
      ? t("planning.scope", "Scope: {scope}", { scope: parts.join(" · ") })
      : t("planning.scope-all", "Scope: all warehouses and suppliers");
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
        t(
          "planning.generated-open-open-suppressed-suppressed-deleted-stale-stal",
          "Generated: {open} open · {suppressed} suppressed · {deletedStale} stale deleted · {skippedNoRop} skipped (no ROP).",
          { open: result.data.open, suppressed: result.data.suppressed, deletedStale: result.data.deleted_stale, skippedNoRop: result.data.skipped_no_rop },
        ),
      );
    },
    onError: (error) => {
      setGenerateError(
        apiErrorMessage(error, t("planning.the-suggestions-could-not-be-generated", "The suggestions could not be generated.")),
      );
    },
  });

  const review = useMutation({
    mutationFn: (row: SuggestionOut) =>
      reviewSuggestionAndInvalidate(queryClient, row.id, row.version),
    onSuccess: () => {
      setPendingReview(null);
      setReviewError(null);
      showToast(t("planning.suggestion-reviewed", "Suggestion reviewed."));
    },
    onError: (error) => {
      setReviewError(
        apiErrorMessage(error, t("planning.the-suggestion-could-not-be-reviewed", "The suggestion could not be reviewed.")),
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
        tn("planning.converted-created-count-planned-pos-numbers", created.length, { one: "Converted: created {count} planned PO ({numbers}).", other: "Converted: created {count} planned POs ({numbers})." }, { numbers }),
      );
    },
    onError: (error) => {
      setConvertError(convertErrorMessage(error));
    },
  });

  const columns: DataTableColumn<SuggestionOut>[] = [
    {
      key: "supplier",
      header: t("common.supplier", "Supplier"),
      render: (row) => {
        const supplier = row.supplier_id
          ? supplierById.get(row.supplier_id)
          : undefined;
        if (!row.supplier_id || row.no_supplier) {
          return (
            <StatusPill tone="warning">
              <span data-testid={`suggestion-no-supplier-${row.id}`}>
                {t("planning.no-supplier", "No supplier")}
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
      header: t("common.warehouse", "Warehouse"),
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
      header: t("common.product", "Product"),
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
      header: t("common.position", "Position"),
      numeric: true,
      render: (row) => formatQuantity(row.inventory_position),
    },
    {
      key: "ropUsed",
      header: t("planning.rop-used", "ROP used"),
      numeric: true,
      render: (row) => formatQuantity(row.rop_used),
    },
    {
      key: "recommended",
      header: t("planning.recommended", "Recommended"),
      numeric: true,
      render: (row) => formatQuantity(row.recommended_qty),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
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
      header: t("planning.horizon", "Horizon"),
      render: (row) => row.horizon_as_at,
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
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
              {t("planning.action-review", "Review")}
            </button>
          ) : null}
          <button
            type="button"
            className="row-action"
            onClick={() => setDetailRow(row)}
          >
            {t("planning.action-details", "Details")}
          </button>
        </span>
      ),
    },
  ];

  const filterActive = Object.values(applied).some((value) => value !== "");

  return (
    <>
      <PageHeader
        title={t("planning.reorder-suggestions", "Reorder suggestions")}
        subtitle={t(
          "planning.generated-replenishment-proposals-from-the-current-snapshot",
          "Generated replenishment proposals from the current snapshot",
        )}
        breadcrumbs={[{ label: t("planning.planning", "Planning") }, { label: t("planning.suggestions", "Suggestions") }]}
        actions={
          canReview ? (
            <Button
              variant="primary"
              onClick={() => {
                setGenerateError(null);
                setGenerateOpen(true);
              }}
            >
              {t("planning.action-generate", "Generate")}
            </Button>
          ) : (
            <span className="cell-sub" data-testid="suggestion-list-read-only">
              {t(
                "planning.read-only-permission-required-to-generate-or",
                "Read only · {permission} required to generate or review",
                { permission: SUGGESTION_REVIEW_PERMISSION },
              )}
            </span>
          )
        }
      />
      <HorizonBanner />
      <KpiStrip
        label={t("planning.reorder-suggestion-counts", "Reorder suggestion counts")}
        items={[
          {
            index: "01",
            label: t("common.open", "Open"),
            value: openCountQuery.data
              ? `${openCountQuery.data.pagination.total}`
              : "—",
            meta: t("planning.awaiting-review", "Awaiting review"),
            tone: "warn",
          },
          {
            index: "02",
            label: t("planning.suppressed", "Suppressed"),
            value: suppressedCountQuery.data
              ? `${suppressedCountQuery.data.pagination.total}`
              : "—",
            meta: t("planning.covered-by-open-or-planned-po", "Covered by open or planned PO"),
            tone: "primary",
          },
          {
            index: "03",
            label: t("planning.no-supplier", "No supplier"),
            value: noSupplierCountQuery.data
              ? `${noSupplierCountQuery.data.pagination.total}`
              : "—",
            meta: t("planning.needs-a-supplier-link-first", "Needs a supplier link first"),
            tone: "info",
          },
        ]}
      />
      <Panel aria-labelledby="suggestions-title">
        <PanelHead
          title={t("planning.suggestion-worklist", "Suggestion worklist")}
          id="suggestions-title"
          meta={query.data ? t("common.total-records", "{total} records", { total: query.data.pagination.total }) : t("common.loading", "Loading")}
        />
        <form
          className="filter-bar"
          aria-label={t("planning.reorder-suggestion-filters", "Reorder suggestion filters")}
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
            <label htmlFor="suggestion-filter-status">{t("common.status", "Status")}</label>
            <Select
              id="suggestion-filter-status"
              aria-label={t("planning.suggestion-status-filter", "Suggestion status filter")}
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
            label={t("common.warehouse", "Warehouse")}
            value={selectedWarehouse ? warehouseLabel(selectedWarehouse) : ""}
            placeholder={t("planning.all-warehouses", "All warehouses")}
            onBrowse={() => setWarehousePickerOpen(true)}
            onClear={warehouseInput ? () => setWarehouseInput("") : undefined}
            browseLabel={t("planning.browse-suggestion-filter-warehouses", "Browse suggestion filter warehouses")}
            testId="suggestion-filter-warehouse-display"
          />
          <LookupField
            id="suggestion-filter-supplier"
            label={t("common.supplier", "Supplier")}
            value={selectedSupplier ? supplierLabel(selectedSupplier) : ""}
            placeholder={t("common.all-suppliers", "All suppliers")}
            onBrowse={() => setSupplierPickerOpen(true)}
            onClear={supplierInput ? () => setSupplierInput("") : undefined}
            browseLabel={t("planning.browse-suggestion-filter-suppliers", "Browse suggestion filter suppliers")}
            testId="suggestion-filter-supplier-display"
          />
          <div className="filter-field">
            <label htmlFor="suggestion-filter-no-supplier">{t("planning.supplier-cover", "Supplier cover")}</label>
            <Select
              id="suggestion-filter-no-supplier"
              aria-label={t("planning.suggestion-supplier-cover-filter", "Suggestion supplier cover filter")}
              value={noSupplierInput}
              onChange={(event) => setNoSupplierInput(event.target.value)}
            >
              <option value="">{t("common.all", "All")}</option>
              <option value="true">{t("planning.no-supplier-only", "No supplier only")}</option>
              <option value="false">{t("planning.with-supplier-only", "With supplier only")}</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">{t("common.action-apply", "Apply")}</Button>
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
              {t("common.action-reset", "Reset")}
            </Button>
          </div>
        </form>
        {canConvert && selectedIds.length > 0 ? (
          <div className="bulk-bar" data-testid="suggestion-convert-bar">
            <span className="bulk-count" aria-live="polite" aria-atomic="true">
              {t(
                "planning.selected-selected-ids",
                "Selected {selectedIds}",
                { selectedIds: selectedIds.length },
              )}
            </span>
            <div className="bulk-actions" role="group" aria-label={t("common.bulk-actions", "Bulk actions")}>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setConvertError(null);
                  setConvertOpen(true);
                }}
              >
                {t("planning.action-convert", "Convert")}
              </Button>
              <Button size="sm" onClick={() => setSelectedIds([])}>
                {t("common.action-clear", "Clear")}
              </Button>
            </div>
          </div>
        ) : null}
        {query.isPending ? (
          <div className="empty-state">
            <strong>{t("planning.loading-suggestions", "Loading suggestions")}</strong>
            {t("planning.reading-the-suggestion-worklist", "Reading the suggestion worklist.")}
          </div>
        ) : query.isError ? (
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                query.error,
                t(
                  "planning.the-suggestion-list-could-not-be-loaded",
                  "The suggestion list could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>{t("common.action-retry", "Retry")}</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </PanelBody>
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.id}
            caption={t(
              "planning.reorder-suggestions-with-supplier-warehouse-product-inventor",
              "Reorder suggestions with supplier, warehouse, product, inventory position, reorder point used, recommended quantity, status and horizon date.",
            )}
            emptyTitle={filterActive ? t("planning.no-matching-suggestions", "No matching suggestions") : t("planning.no-suggestions", "No suggestions")}
            emptyMessage={
              filterActive
                ? t("common.no-matches-for-the-current-filters", "No matches for the current filters.")
                : t(
                  "planning.generate-suggestions-to-fill-this-worklist",
                  "Generate suggestions to fill this worklist.",
                )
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
              unit={t("planning.suggestions-2", "suggestions")}
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ConfirmDialog
        open={generateOpen}
        title={t("planning.generate-reorder-suggestions", "Generate reorder suggestions")}
        description={t("planning.confirm-generate", "{scope}. Existing open and suppressed rows in scope are replaced by the current snapshot.", { scope: generateScopeLabel })}
        confirmLabel={t("planning.action-generate", "Generate")}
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
        title={t("planning.review-suggestion", "Review suggestion")}
        description={
          pendingReview
            ? t(
              "planning.mark-the-sku-suggestion-as-reviewed-this",
              "Mark the {sku} suggestion as reviewed. This does not create a purchase order.",
              { sku: productById.get(pendingReview.product_id)?.sku ?? t("planning.product", "product") },
            )
            : undefined
        }
        confirmLabel={t("planning.action-review", "Review")}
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
        title={t("planning.convert-suggestions", "Convert suggestions")}
        description={
          <>
            {t(
              "planning.create-planned-pos-from-suggestions",
              "Create {plannedPos} from {suggestions} — one draft planned PO per supplier and warehouse.",
              {
                plannedPos: tn("planning.draft-planned-po-count", convertGroups.length, { one: "{count} draft planned PO", other: "{count} draft planned POs" }),
                suggestions: tn("planning.selected-suggestion-count", selectedIds.length, { one: "{count} selected suggestion", other: "{count} selected suggestions" }),
              },
            )}
            {convertGroups.length > 0 ? (
              <>
                {" "}
                {convertGroups.map((group) => (
                  <span key={`${group.supplier}|${group.warehouse}`}>
                    {group.supplier} · {tn("planning.warehouse-count-lines", group.count, { one: "{warehouse} ({count} line);", other: "{warehouse} ({count} lines);" }, { warehouse: group.warehouse })}{" "}
                  </span>
                ))}
              </>
            ) : null}
          </>
        }
        confirmLabel={t("planning.action-convert", "Convert")}
        busyLabel={t("planning.action-converting", "Converting…")}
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
                : t("planning.no-supplier", "No supplier")
            }
            onClose={() => setDetailRow(null)}
          />
        ) : null}
      </Dialog>
      <EntityPicker
        open={warehousePickerOpen}
        title={t("common.select-warehouse", "Select warehouse")}
        searchLabel={t("planning.search-warehouses", "Search warehouses")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("planning.warehouses-for-the-suggestion-filter", "Warehouses for the suggestion filter.")}
        records={warehousesQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? apiErrorMessage(warehousesQuery.error, t("planning.the-warehouse-list-could-not-be-loaded", "The warehouse list could not be loaded."))
            : undefined
        }
        onSelect={(row) => setWarehouseInput(row.id)}
        onClose={() => setWarehousePickerOpen(false)}
      />
      <EntityPicker
        open={supplierPickerOpen}
        title={t("common.select-supplier", "Select supplier")}
        searchLabel={t("common.search-suppliers", "Search suppliers")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("planning.suppliers-for-the-suggestion-filter", "Suppliers for the suggestion filter.")}
        records={suppliersQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={supplierPickerColumns}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? apiErrorMessage(suppliersQuery.error, t("common.the-supplier-list-could-not-be-loaded", "The supplier list could not be loaded."))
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
    [t("planning.explain-product", "Product"), productLabelText],
    [t("planning.explain-warehouse", "Warehouse"), warehouseLabelText],
    [t("planning.explain-supplier", "Supplier"), supplierLabelText],
    [t("planning.explain-status", "Status"), sentenceCase(row.status)],
    [t("planning.explain-suppression-reason", "Suppression reason"), suppressionReasonLabel(row.suppression_reason) || "—"],
    [t("planning.explain-sellable-on-hand", "Sellable on hand"), formatQuantity(row.sellable_on_hand)],
    [t("planning.explain-allocated", "Allocated"), formatQuantity(row.allocated)],
    [t("planning.explain-available", "Available"), formatQuantity(row.available)],
    [t("planning.explain-backordered", "Backordered"), formatQuantity(row.backordered)],
    [t("planning.explain-committed", "Committed"), formatQuantity(row.committed)],
    [t("planning.explain-on-order", "On order"), formatQuantity(row.on_order)],
    [t("planning.explain-inventory-position", "Inventory position"), formatQuantity(row.inventory_position)],
    [t("planning.explain-rop-used", "ROP used"), formatQuantity(row.rop_used)],
    [t("planning.explain-safety-stock", "Safety stock"), formatQuantity(row.safety_stock)],
    [t("planning.explain-moq", "MOQ"), formatQuantity(row.moq)],
    [t("planning.explain-order-multiple", "Order multiple"), formatQuantity(row.order_multiple)],
    [
      t("common.lead-time-days", "Lead time, days"),
      row.lead_time_days === null ? "—" : `${row.lead_time_days}`,
    ],
    [
      t("planning.forecast-used", "Forecast used"),
      row.forecast_period_type || row.forecast_period_start
        ? `${row.forecast_period_type ? sentenceCase(row.forecast_period_type) : "—"} · ${row.forecast_period_start ?? "—"} · ${formatQuantity(row.forecast_quantity)}`
        : "—",
    ],
    [t("planning.explain-recommended-qty", "Recommended qty"), formatQuantity(row.recommended_qty)],
    [t("planning.explain-horizon-as-at", "Horizon as at"), row.horizon_as_at],
    [t("planning.explain-generated-at", "Generated at"), formatTimestamp(row.generated_at)],
    [t("planning.explain-generated-by", "Generated by"), row.generated_by],
  ];
  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{t("planning.snapshot", "Snapshot")}</span>
          <h2 id={titleId} className="dialog-title">
            {t("planning.suggestion-details", "Suggestion details")}
          </h2>
          <p className="dialog-sub">
            {t(
              "planning.inputs-captured-when-this-suggestion-was-generated",
              "Inputs captured when this suggestion was generated.",
            )}
          </p>
        </div>
        <IconButton label={t("planning.close-suggestion-details", "Close suggestion details")} size="sm" onClick={onClose}>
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
        <Button onClick={onClose}>{t("common.action-close", "Close")}</Button>
      </div>
    </>
  );
}
