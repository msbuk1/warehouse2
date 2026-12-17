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
          parsed.error.issues[0]?.message ?? "THE STOCK COUNT IS INCOMPLETE.",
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
      showToast("STOCK COUNT SESSION OPENED.");
      void navigate({
        to: "/inventory/counts/$sessionId",
        params: { sessionId: result.data.id },
      });
    },
    onError: (error) => {
      setFormError(apiErrorMessage(error, "THE STOCK COUNT COULD NOT BE OPENED."));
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
        <p className="cell-sub">NONE</p>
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
              {location.location_type.replaceAll("_", " ")}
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
        title="NEW STOCK COUNT"
        subtitle="OPENS A DRAFT SESSION · THE SNAPSHOT IS TAKEN WHEN COUNTING STARTS"
        breadcrumbs={[
          { label: "INVENTORY" },
          { label: "COUNTS", to: "/inventory/counts" },
          { label: "NEW COUNT" },
        ]}
        actions={
          <Link className="btn" to="/inventory/counts">
            [ CANCEL ]
          </Link>
        }
      />
      {formError ? (
        <div className="error-state" role="alert">
          [!] {formError}
        </div>
      ) : null}
      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="count-create-scope-title">
            <PanelHead
              title="SCOPE"
              id="count-create-scope-title"
              meta="STEP 01 · OPEN THE SESSION"
            />
            <PanelBody>
              <Field label="WAREHOUSE" htmlFor="count-warehouse" required>
                <Select
                  id="count-warehouse"
                  aria-label="Warehouse"
                  value={warehouseId}
                  onChange={(event) => {
                    setWarehouseId(event.target.value);
                    setLocationSelection(null);
                  }}
                >
                  <option value="">SELECT WAREHOUSE</option>
                  {warehouses.map((warehouse) => (
                    <option key={warehouse.id} value={warehouse.id}>
                      {warehouse.code} · {warehouse.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {!warehouseId ? (
                <p className="form-hint" role="alert">
                  [!] WAREHOUSE IS REQUIRED.
                </p>
              ) : locationsQuery.isPending ? (
                <p className="cell-sub">LOADING LOCATIONS ...</p>
              ) : (
                <>
                  {renderLocationGroup(
                    "SELLABLE LOCATIONS (CHECKED BY DEFAULT)",
                    sellableLocations,
                    "UNTICK A LOCATION TO LEAVE IT OUT OF THIS COUNT.",
                  )}
                  {renderLocationGroup(
                    "VIRTUAL LOCATIONS (UNCHECKED BY DEFAULT)",
                    virtualLocations,
                    "VIRTUAL STOCK IS ONLY COUNTED WHEN TICKED EXPLICITLY.",
                  )}
                </>
              )}
            </PanelBody>
          </Panel>

          <Panel aria-labelledby="count-create-products-title">
            <PanelHead
              title="PRODUCTS"
              id="count-create-products-title"
              meta={
                selectedProducts.length === 0
                  ? "ALL PRODUCTS"
                  : `${selectedProducts.length} PRODUCTS`
              }
            />
            <PanelBody>
              <p className="cell-sub">
                {selectedProducts.length === 0
                  ? "NO PRODUCT LIMIT — EVERY ACTIVE PRODUCT IN THE SELECTED LOCATIONS IS COUNTED."
                  : "ONLY THE PRODUCTS BELOW ARE COUNTED."}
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
                      [ X ]
                    </button>
                  </span>
                ))}
              </div>
              <div className="form-actions">
                <Button type="button" onClick={() => setProductPickerOpen(true)}>
                  [ ADD PRODUCT ]
                </Button>
              </div>
            </PanelBody>
            <PanelFoot>
              <p className="cell-sub">
                {selectedLocationIds.length} LOCATIONS IN SCOPE
                {warehouseId === "" ? " · NO WAREHOUSE SELECTED" : ""}
              </p>
            </PanelFoot>
          </Panel>
        </div>

        <aside className="rail" aria-label="Create stock count">
          <Panel aria-labelledby="count-create-title">
            <PanelHead title="CREATE" id="count-create-title" meta="DRAFT ONLY" />
            <PanelBody>
              <p className="cell-sub">
                CREATING OPENS A DRAFT SESSION. NOTHING IS COUNTED OR POSTED
                UNTIL YOU START COUNTING FROM THE SESSION SHEET.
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
                  ? "[ CREATING ... ]"
                  : "[ CREATE COUNT SESSION ]"}
              </Button>
            </PanelFoot>
          </Panel>
        </aside>
      </div>

      <EntityPicker
        open={productPickerOpen}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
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
            header: "DESCRIPTION",
            render: (row: ProductRecord) => row.description,
          },
        ]}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? "THE PRODUCT LIST COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={productIds}
        emptyMessage="NO ACTIVE PRODUCTS"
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
