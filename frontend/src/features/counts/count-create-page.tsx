import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import type { ProductRecord } from "@/lib/api/catalog";
import {
  isVirtualLocationType,
  type LocationRecord,
} from "@/lib/api/warehouse";
import {
  locationsQueryOptions,
  productsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import { createStockCount } from "./api";
import { apiErrorMessage } from "./errors";
import { countCreateSchema } from "./schemas";
import { countsKeys } from "./queries";
import { sentenceCase } from "@/lib/wording";

/**
 * Scope setup for a new stock count (feature 20). Creating only opens a
 * DRAFT session — the snapshot is taken when counting starts. Locations are
 * grouped sellable vs virtual: sellable locations are checked by default,
 * virtual locations stay unchecked unless ticked explicitly (the backend
 * contract is an explicit `scope_location_ids` list). Products are optional:
 * an empty selection counts every product.
 */
export function CountCreatePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [warehouseId, setWarehouseId] = useState("");
  const [locationSelection, setLocationSelection] = useState<{
    warehouseId: string;
    ids: string[];
  } | null>(null);
  const [productIds, setProductIds] = useState<string[]>([]);
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));
  const warehouses = warehousesQuery.data?.data ?? [];

  const locationsQuery = useQuery(
    locationsQueryOptions({
      pageSize: 100,
      warehouseId: warehouseId || undefined,
    }),
  );
  const warehouseLocations = useMemo<LocationRecord[]>(
    () =>
      (locationsQuery.data?.data ?? []).filter(
        (row) => !warehouseId || row.warehouse_id === warehouseId,
      ),
    [locationsQuery.data?.data, warehouseId],
  );
  const sellableLocations = useMemo(
    () =>
      warehouseLocations.filter(
        (row) => !isVirtualLocationType(row.location_type) && row.is_active,
      ),
    [warehouseLocations],
  );
  const virtualLocations = useMemo(
    () =>
      warehouseLocations.filter(
        (row) => isVirtualLocationType(row.location_type) && row.is_active,
      ),
    [warehouseLocations],
  );

  // Default for a freshly chosen warehouse: every sellable location checked.
  const selectedLocationIds =
    locationSelection && locationSelection.warehouseId === warehouseId
      ? locationSelection.ids
      : sellableLocations.map((row) => row.id);

  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const products = useMemo(
    () => (productsQuery.data?.data ?? []).filter((row) => row.is_active),
    [productsQuery.data?.data],
  );
  const productById = useMemo(
    () => new Map(products.map((row) => [row.id, row])),
    [products],
  );
  const selectedProducts = productIds
    .map((id) => productById.get(id))
    .filter((row): row is ProductRecord => Boolean(row));

  const toggleLocation = (id: string, checked: boolean) => {
    const next = new Set(selectedLocationIds);
    if (checked) {
      next.add(id);
    } else {
      next.delete(id);
    }
    setLocationSelection({ warehouseId, ids: [...next] });
  };

  const create = useMutation({
    mutationFn: async () => {
      const parsed = countCreateSchema.safeParse({
        warehouseId,
        scopeLocationIds: selectedLocationIds,
        scopeProductIds: productIds,
      });
      if (!parsed.success) {
        throw new Error(
          parsed.error.issues[0]?.message ?? "The stock count is incomplete.",
        );
      }
      return createStockCount({
        warehouse_id: parsed.data.warehouseId,
        scope_location_ids: parsed.data.scopeLocationIds,
        // Empty product selection means "all products": omit the field.
        ...(parsed.data.scopeProductIds.length > 0
          ? { scope_product_ids: parsed.data.scopeProductIds }
          : {}),
      });
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["stock-counts", "list"] });
      void queryClient.invalidateQueries({
        queryKey: countsKeys.session(result.data.id),
      });
      showToast("Stock count session opened.");
      void navigate({
        to: "/inventory/counts/$sessionId",
        params: { sessionId: result.data.id },
      });
    },
    onError: (error) => {
      setFormError(apiErrorMessage(error, "The stock count could not be opened."));
    },
  });

  const canSubmit = warehouseId !== "" && selectedLocationIds.length > 0;

  const renderLocationGroup = (
    title: string,
    locations: LocationRecord[],
    hint: string,
  ) => (
    <div>
      <span className="mini-label">{title}</span>
      {locations.length === 0 ? (
        <p className="cell-sub">None</p>
      ) : (
        locations.map((location) => (
          <label key={location.id} className="check-row">
            <input
              id={`count-location-${location.id}`}
              type="checkbox"
              aria-label={`Include location ${location.code}`}
              checked={selectedLocationIds.includes(location.id)}
              onChange={(event) =>
                toggleLocation(location.id, event.target.checked)
              }
            />
            <span>
              {location.code}
              {location.name ? ` · ${location.name}` : ""} ·{" "}
              {sentenceCase(location.location_type)}
            </span>
          </label>
        ))
      )}
      <p className="field-hint">{hint}</p>
    </div>
  );

  return (
    <>
      <PageHeader
        documentRail
        title="New stock count"
        subtitle="Opens a draft session · The snapshot is taken when counting starts"
        breadcrumbs={[
          { label: "Inventory" },
          { label: "Counts", to: "/inventory/counts" },
          { label: "New count" },
        ]}
        actions={
          <Link className="btn" to="/inventory/counts">
            Cancel
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert">
          {formError}
        </div>
      ) : null}
      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="count-create-scope-title">
            <PanelHead
              title="Scope"
              id="count-create-scope-title"
              meta="Step 01 · Open the session"
            />
            <PanelBody>
              <Field label="Warehouse" htmlFor="count-warehouse" required>
                <Select
                  id="count-warehouse"
                  aria-label="Warehouse"
                  value={warehouseId}
                  onChange={(event) => {
                    setWarehouseId(event.target.value);
                    setLocationSelection(null);
                  }}
                >
                  <option value="">Select warehouse</option>
                  {warehouses.map((warehouse) => (
                    <option key={warehouse.id} value={warehouse.id}>
                      {warehouse.code} · {warehouse.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {!warehouseId ? (
                <p className="form-hint" role="alert">
                  Warehouse is required.
                </p>
              ) : locationsQuery.isPending ? (
                <p className="cell-sub">Loading locations…</p>
              ) : (
                <>
                  {renderLocationGroup(
                    "Sellable locations · Ticked by default",
                    sellableLocations,
                    "Untick a location to leave it out of this count.",
                  )}
                  {renderLocationGroup(
                    "Virtual locations · Not ticked by default",
                    virtualLocations,
                    "Virtual stock is only counted when ticked explicitly.",
                  )}
                </>
              )}
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="count-create-products-title">
            <PanelHead
              title="Products"
              id="count-create-products-title"
              meta={
                selectedProducts.length === 0
                  ? "All products"
                  : `${selectedProducts.length} products`
              }
            />
            <PanelBody>
              <p className="cell-sub">
                {selectedProducts.length === 0
                  ? "No product limit — every active product in the selected locations is counted."
                  : "Only the products below are counted."}
              </p>
              <div className="dimension-list" aria-label="Selected products">
                {selectedProducts.map((product) => (
                  <span key={product.id} className="cell-sub">
                    {product.sku} · {product.description}
                    <button
                      type="button"
                      className="row-action"
                      aria-label={`Remove product ${product.sku}`}
                      onClick={() =>
                        setProductIds((current) =>
                          current.filter((id) => id !== product.id),
                        )
                      }
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <div className="form-actions">
                <Button type="button" onClick={() => setProductPickerOpen(true)}>
                  Add product
                </Button>
              </div>
            </PanelBody>
            <PanelFoot>
              <p className="cell-sub">
                {selectedLocationIds.length} locations in scope
                {warehouseId === "" ? " · No warehouse selected" : ""}
              </p>
            </PanelFoot>
          </Panel>
        </div>

        <aside className="rail" aria-label="Create stock count">
          <Panel aria-labelledby="count-create-title">
            <PanelHead title="Create" id="count-create-title" meta="Draft only" />
            <PanelBody>
              <p className="cell-sub">
                Creating opens a draft session. Nothing is counted or posted
                until you start counting from the session sheet.
              </p>
            </PanelBody>
            <PanelFoot>
              <Button
                variant="primary"
                className="btn-block"
                disabled={!canSubmit || create.isPending}
                onClick={() => {
                  setFormError(null);
                  create.mutate();
                }}
              >
                {create.isPending
                  ? "Creating…"
                  : "Create count session"}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>

      <EntityPicker
        open={productPickerOpen}
        title="Select product"
        searchLabel="Search products"
        searchPlaceholder="Search SKU or description"
        caption="Active products that can be limited to this count."
        records={products}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={[
          {
            key: "sku",
            header: "SKU",
            render: (row: ProductRecord) => (
              <span className="sku">{row.sku}</span>
            ),
          },
          {
            key: "description",
            header: "Description",
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? "The product list could not be loaded."
            : undefined
        }
        addedKeys={productIds}
        emptyMessage="No active products"
        onSelect={(row) => {
          setProductIds((current) =>
            current.includes(row.id) ? current : [...current, row.id],
          );
          setProductPickerOpen(false);
        }}
        onClose={() => setProductPickerOpen(false)}
      />
    </>
  );
}
