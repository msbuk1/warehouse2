import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import type {
  ProductCategoryRecord,
  ProductRecord,
  ProductTypeRecord,
  UomRecord,
  ProductWarehouseRecord,
} from "@/lib/api/catalog";
import {
  createProduct,
  createProductWarehouse,
  deactivateProduct,
  updateProduct,
} from "@/lib/api/catalog";
import type { WarehouseRecord } from "@/lib/api/warehouse";
import {
  lotPolicies,
} from "@/features/master-data/constants";
import {
  apiErrorMessage,
  conflictField,
  isConflict,
} from "@/features/master-data/errors";
import {
  masterDataKeys,
  productCategoriesQueryOptions,
  productQueryOptions,
  productTypesQueryOptions,
  productWarehousesQueryOptions,
  uomsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import {
  productSchema,
  type ProductFormValues,
} from "@/features/master-data/schemas";

export interface ProductFormPageProps {
  productId?: string;
  canEdit: boolean;
  canViewUoms: boolean;
  canViewWarehouses: boolean;
}

function toThreeDp(value: string): string {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric.toFixed(3) : value;
}

function toFormValues(product: ProductRecord): ProductFormValues {
  return {
    sku: product.sku,
    description: product.description,
    categoryId: product.category_id,
    typeId: product.type_id,
    uomId: product.uom_id,
    retailPrice: product.retail_price,
    leadTimeDays: String(product.lead_time_days),
    netWeightKg: toThreeDp(product.net_weight_kg),
    grossWeightKg: toThreeDp(product.gross_weight_kg),
    unitVolumeM3: toThreeDp(product.unit_volume_m3),
    lotTracked: product.lot_tracked,
    lotPolicy: product.lot_policy ?? "",
    serialTracked: product.serial_tracked,
    isActive: product.is_active,
  };
}

const EMPTY_VALUES: ProductFormValues = {
  sku: "",
  description: "",
  categoryId: "",
  typeId: "",
  uomId: "",
  retailPrice: "0.00",
  leadTimeDays: "1",
  netWeightKg: "0.000",
  grossWeightKg: "0.000",
  unitVolumeM3: "0.000",
  lotTracked: false,
  lotPolicy: "",
  serialTracked: false,
  isActive: true,
};

function formatStamp(value: string | undefined): string {
  if (!value) {
    return "—";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toISOString().replace("T", " ").slice(0, 16);
}

export function ProductFormPage({
  productId,
  canEdit,
  canViewUoms,
  canViewWarehouses,
}: ProductFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = productId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [uomPickerOpen, setUomPickerOpen] = useState(false);
  const [categoryPickerOpen, setCategoryPickerOpen] = useState(false);
  const [typePickerOpen, setTypePickerOpen] = useState(false);
  const [warehousePickerOpen, setWarehousePickerOpen] = useState(false);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const productQuery = useQuery({
    ...productQueryOptions(productId ?? ""),
    enabled: editing,
  });
  const uomsQuery = useQuery({
    ...uomsQueryOptions({ pageSize: 100 }),
    enabled: canViewUoms,
  });
  const categoriesQuery = useQuery(
    productCategoriesQueryOptions({ pageSize: 100 }),
  );
  const productTypesQuery = useQuery(
    productTypesQueryOptions({ pageSize: 100 }),
  );
  const warehousesQuery = useQuery({
    ...warehousesQueryOptions({ pageSize: 100 }),
    enabled: editing && canViewWarehouses,
  });
  const linksQuery = useQuery({
    ...productWarehousesQueryOptions({
      productId: productId ?? "",
      pageSize: 100,
    }),
    enabled: editing && canViewWarehouses,
  });

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<ProductFormValues>({
    resolver: zodResolver(productSchema),
    defaultValues: EMPTY_VALUES,
  });

  const lotTracked = useWatch({ control, name: "lotTracked" });
  const serialTracked = useWatch({ control, name: "serialTracked" });
  const lotPolicy = useWatch({ control, name: "lotPolicy" });
  const selectedUomId = useWatch({ control, name: "uomId" });
  const selectedCategoryId = useWatch({ control, name: "categoryId" });
  const selectedTypeId = useWatch({ control, name: "typeId" });
  const isActive = useWatch({ control, name: "isActive" });

  const product = productQuery.data?.data;
  const selectedUom: UomRecord | undefined = uomsQuery.data?.data.find(
    (uom) => uom.id === selectedUomId,
  );
  const selectedCategory: ProductCategoryRecord | undefined =
    categoriesQuery.data?.data.find(
      (category) => category.id === selectedCategoryId,
    );
  const selectedType: ProductTypeRecord | undefined =
    productTypesQuery.data?.data.find(
      (productType) => productType.id === selectedTypeId,
    );
  const categoryDisplay = selectedCategory
    ? `${selectedCategory.code} · ${selectedCategory.name}`
    : product && product.category_id === selectedCategoryId
      ? `${product.category_code} · ${product.category_name}`
      : categoriesQuery.isPending
        ? "LOADING ..."
        : "";
  const typeDisplay = selectedType
    ? `${selectedType.code} · ${selectedType.name}`
    : product && product.type_id === selectedTypeId
      ? `${product.type_code} · ${product.type_name}`
      : productTypesQuery.isPending
        ? "LOADING ..."
        : "";

  useEffect(() => {
    if (!product) {
      return;
    }
    reset(toFormValues(product));
  }, [product, reset]);

  useEffect(() => {
    if (!lotTracked) {
      setValue("lotPolicy", "");
    }
  }, [lotTracked, setValue]);

  const linkedWarehouses = linksQuery.data?.data ?? [];
  const linkedWarehouseIds = new Set(
    linkedWarehouses.map((link) => link.warehouse_id),
  );
  const availableWarehouses = (warehousesQuery.data?.data ?? []).filter(
    (warehouse) => !linkedWarehouseIds.has(warehouse.id),
  );
  const warehouseNames = new Map(
    (warehousesQuery.data?.data ?? []).map((warehouse) => [
      warehouse.id,
      warehouse,
    ]),
  );

  const save = useMutation({
    mutationFn: async (values: ProductFormValues) => {
      const base = {
        description: values.description,
        category_id: values.categoryId,
        type_id: values.typeId,
        uom_id: values.uomId,
        retail_price: values.retailPrice,
        lead_time_days: Number(values.leadTimeDays),
        net_weight_kg: toThreeDp(values.netWeightKg),
        gross_weight_kg: toThreeDp(values.grossWeightKg),
        unit_volume_m3: toThreeDp(values.unitVolumeM3),
        lot_tracked: values.lotTracked,
        lot_policy: values.lotTracked
          ? (values.lotPolicy as "FEFO" | "FIFO")
          : null,
        serial_tracked: values.serialTracked,
        is_active: values.isActive,
      };
      if (editing && productId) {
        const currentEtag = productQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            "THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.",
          );
        }
        const result = await updateProduct(
          productId,
          { ...base, sku: values.sku },
          currentEtag,
        );
        return { mode: "update" as const, result };
      }
      const record = await createProduct({ ...base, sku: values.sku });
      return { mode: "create" as const, record };
    },
    onSuccess: (outcome) => {
      if (outcome.mode === "create") {
        void queryClient.invalidateQueries({
          queryKey: ["master-data", "products"],
        });
        showToast("PRODUCT CREATED. LINK WAREHOUSES BELOW.");
        void navigate({
          to: "/inventory/products/$productId",
          params: { productId: outcome.record.id },
        });
        return;
      }
      if (productId) {
        queryClient.setQueryData(
          masterDataKeys.product(productId),
          outcome.result,
        );
      }
      reset(toFormValues(outcome.result.data));
      setFormError(null);
      setConflictError(null);
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "products"],
      });
      showToast("PRODUCT UPDATED.");
    },
    onError: (error) => {
      if (error instanceof Error && !("status" in error)) {
        setFormError(error.message);
        return;
      }
      if (isConflict(error)) {
        const field = conflictField(error);
        if (field === "sku") {
          const message = apiErrorMessage(error, "THE SKU ALREADY EXISTS.");
          setError("sku", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "THE PRODUCT CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE PRODUCT COULD NOT BE SAVED."),
      );
    },
  });

  const linkWarehouse = useMutation({
    mutationFn: (warehouse: WarehouseRecord) => {
      if (!productId) {
        throw new Error("SAVE THE PRODUCT BEFORE LINKING A WAREHOUSE.");
      }
      return createProductWarehouse({
        product_id: productId,
        warehouse_id: warehouse.id,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-warehouses"],
      });
      showToast("PRODUCT LINKED TO WAREHOUSE.");
      setWarehousePickerOpen(false);
    },
    onError: (error) => {
      setFormError(
        apiErrorMessage(error, "THE WAREHOUSE LINK COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!productId) {
        throw new Error("NO PRODUCT SELECTED.");
      }
      return deactivateProduct(productId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "products"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product"],
      });
      showToast("PRODUCT DEACTIVATED. HISTORY AND STOCK REMAIN.");
      setDeactivateOpen(false);
      void navigate({ to: "/inventory/products" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE PRODUCT COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const onSubmit = handleSubmit((values) => {
    setFormError(null);
    setConflictError(null);
    if (!canEdit) {
      return;
    }
    if (!canViewUoms) {
      setFormError("THE UNIT CATALOGUE REQUIRES catalog:uom:view.");
      return;
    }
    save.mutate(values);
  });

  const reloadRecord = async () => {
    const result = await productQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing ? (product?.sku ?? "EDIT PRODUCT") : "NEW PRODUCT";
  const subtitle = editing
    ? `${product?.description ?? "PRODUCT MASTER"} · LAST UPDATED ${formatStamp(product?.updated_at)}`
    : "CREATE A PRODUCT MASTER RECORD";

  const linkColumns: DataTableColumn<ProductWarehouseRecord>[] = [
    {
      key: "warehouse",
      header: "WAREHOUSE",
      render: (link) => {
        const warehouse = warehouseNames.get(link.warehouse_id);
        return warehouse ? (
          <span>
            <span className="sku">{warehouse.code}</span> · {warehouse.name}
          </span>
        ) : (
          link.warehouse_id
        );
      },
    },
    {
      key: "created",
      header: "LINKED",
      render: (link) => formatStamp(link.created_at),
    },
    {
      key: "createdBy",
      header: "BY",
      render: (link) => link.created_by,
    },
  ];

  const uomPickerColumns = [
    {
      key: "code",
      header: "CODE",
      render: (uom: UomRecord) => <span className="sku">{uom.code}</span>,
    },
    {
      key: "description",
      header: "DESCRIPTION",
      render: (uom: UomRecord) => uom.description,
    },
    {
      key: "precision",
      header: "PRECISION",
      numeric: true,
      render: (uom: UomRecord) => `${uom.precision} DP`,
    },
    {
      key: "status",
      header: "STATUS",
      render: (uom: UomRecord) =>
        uom.is_active ? "ACTIVE" : "INACTIVE",
    },
  ];

  const categoryPickerColumns: EntityPickerColumn<ProductCategoryRecord>[] = [
    {
      key: "code",
      header: "CODE",
      render: (category) => <span className="sku">{category.code}</span>,
    },
    {
      key: "name",
      header: "CATEGORY",
      render: (category) => category.name,
    },
    {
      key: "description",
      header: "DESCRIPTION",
      render: (category) => category.description ?? "—",
    },
    {
      key: "status",
      header: "STATUS",
      render: (category) => (category.is_active ? "ACTIVE" : "INACTIVE"),
    },
  ];

  const typePickerColumns: EntityPickerColumn<ProductTypeRecord>[] = [
    {
      key: "code",
      header: "CODE",
      render: (productType) => <span className="sku">{productType.code}</span>,
    },
    {
      key: "name",
      header: "TYPE",
      render: (productType) => productType.name,
    },
    {
      key: "refrigeration",
      header: "REFRIGERATION",
      render: (productType) =>
        productType.requires_refrigeration ? "[ YES ]" : "[ NO ]",
    },
    {
      key: "status",
      header: "STATUS",
      render: (productType) => (productType.is_active ? "ACTIVE" : "INACTIVE"),
    },
  ];

  const warehousePickerColumns = [
    {
      key: "code",
      header: "CODE",
      render: (warehouse: WarehouseRecord) => (
        <span className="sku">{warehouse.code}</span>
      ),
    },
    {
      key: "name",
      header: "WAREHOUSE",
      render: (warehouse: WarehouseRecord) => warehouse.name,
    },
    {
      key: "status",
      header: "STATUS",
      render: (warehouse: WarehouseRecord) =>
        warehouse.is_active ? "ACTIVE" : "INACTIVE",
    },
  ];

  if (editing && productQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT PRODUCT"
          subtitle="LOADING PRODUCT MASTER RECORD"
          breadcrumbs={[
            { label: "INVENTORY" },
            { label: "PRODUCTS", to: "/inventory/products" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PRODUCT</strong>
          READING THE PRODUCT MASTER.
        </div>
      </>
    );
  }

  if (editing && productQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT PRODUCT"
          subtitle="THE PRODUCT COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "INVENTORY" },
            { label: "PRODUCTS", to: "/inventory/products" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="product-load-error">
          <PanelHead title="PRODUCT" id="product-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                productQuery.error,
                "THE PRODUCT COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void productQuery.refetch()}>
                [ RETRY ]
              </Button>
              <Link className="btn" to="/inventory/products">
                [ BACK TO PRODUCTS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle}
        breadcrumbs={[
          { label: "INVENTORY" },
          { label: "PRODUCTS", to: "/inventory/products" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/inventory/products">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="product-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="product-read-only">
                READ ONLY · catalog:product:edit REQUIRED
              </span>
            )}
          </>
        }
      />
      <form id="product-form" onSubmit={onSubmit} noValidate>
        <div className="editor-layout">
          <div>
            {formError ? (
              <div className="error-state" role="alert">
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="product-conflict"
              >
                [!] {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="product-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="product-identity">IDENTITY</h2>
                <span className="panel-meta">MASTER KEYS</span>
              </div>
              <div className="form-grid">
                <Field
                  label="SKU"
                  htmlFor="product-sku"
                  required
                  hint="IMMUTABLE AFTER FIRST USE"
                  error={errors.sku?.message}
                >
                  <Input
                    id="product-sku"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("sku")}
                  />
                </Field>
                <Field
                  label="DESCRIPTION"
                  htmlFor="product-description"
                  required
                  error={errors.description?.message}
                >
                  <Input
                    id="product-description"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("description")}
                  />
                </Field>
                <LookupField
                  id="product-category"
                  label="CATEGORY"
                  required
                  value={categoryDisplay}
                  placeholder="OPEN THE RECORD PICKER"
                  disabled={!canEdit}
                  hint="REQUIRED · USED BY DISCOUNT RESOLUTION · CODES ARE IMMUTABLE ONCE A PRODUCT USES THEM."
                  error={
                    errors.categoryId?.message ??
                    (categoriesQuery.isError
                      ? "THE CATEGORY CATALOGUE COULD NOT BE LOADED."
                      : undefined)
                  }
                  onBrowse={() => setCategoryPickerOpen(true)}
                  browseLabel="Browse product categories"
                  testId="product-category-display"
                />
                <LookupField
                  id="product-type"
                  label="TYPE"
                  required
                  value={typeDisplay}
                  placeholder="OPEN THE RECORD PICKER"
                  disabled={!canEdit}
                  hint="REQUIRED · USED BY DISCOUNT RESOLUTION · REFRIGERATION COMES FROM THE TYPE."
                  error={
                    errors.typeId?.message ??
                    (productTypesQuery.isError
                      ? "THE PRODUCT TYPE CATALOGUE COULD NOT BE LOADED."
                      : undefined)
                  }
                  onBrowse={() => setTypePickerOpen(true)}
                  browseLabel="Browse product types"
                  testId="product-type-display"
                />
                <Field
                  label="ACTIVE"
                  htmlFor="product-active"
                  hint="INACTIVE PRODUCTS BLOCK NEW LINES"
                >
                  <label className="check-control" htmlFor="product-active">
                    <input
                      id="product-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="product-units">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="product-units">UNITS &amp; VALUATION</h2>
                <span className="panel-meta">DECIMAL QUANTITIES</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="product-uom"
                  label="BASE UNIT OF MEASURE"
                  required
                  value={
                    selectedUom
                      ? `${selectedUom.code} · ${selectedUom.description}`
                      : canViewUoms && uomsQuery.isPending
                        ? "LOADING ..."
                        : ""
                  }
                  placeholder="OPEN THE RECORD PICKER"
                  disabled={!canEdit || !canViewUoms}
                  hint={
                    selectedUom
                      ? `PRECISION ${selectedUom.precision} DECIMAL PLACES`
                      : "FOREIGN KEYS ARE PICKED, NEVER TYPED."
                  }
                  error={
                    errors.uomId?.message ??
                    (canViewUoms
                      ? undefined
                      : "THE UNIT CATALOGUE REQUIRES catalog:uom:view.")
                  }
                  onBrowse={() => setUomPickerOpen(true)}
                  browseLabel="Browse units of measure"
                  testId="product-uom-display"
                />
                <Field
                  label="QUANTITY PRECISION"
                  htmlFor="product-precision"
                  hint="READ FROM THE BASE UOM"
                >
                  <Input
                    id="product-precision"
                    readOnly
                    disabled
                    value={
                      selectedUom ? `${selectedUom.precision} DP` : "—"
                    }
                  />
                </Field>
                <Field
                  label="RETAIL PRICE (GBP)"
                  htmlFor="product-retail"
                  required
                  error={errors.retailPrice?.message}
                >
                  <Input
                    id="product-retail"
                    inputMode="decimal"
                    disabled={!canEdit}
                    {...register("retailPrice")}
                  />
                </Field>
                <Field
                  label="WEIGHTED AVERAGE COST"
                  htmlFor="product-wac"
                  hint="CALCULATED AT GOODS RECEIPT"
                >
                  <Input
                    id="product-wac"
                    readOnly
                    disabled
                    value={product?.wac ?? "0.0000"}
                  />
                </Field>
                <Field
                  label="LEAD TIME (DAYS)"
                  htmlFor="product-lead"
                  required
                  hint="GREATER THAN ZERO"
                  error={errors.leadTimeDays?.message}
                >
                  <Input
                    id="product-lead"
                    type="number"
                    min={1}
                    step={1}
                    disabled={!canEdit}
                    {...register("leadTimeDays")}
                  />
                </Field>
                <Field
                  label="NET WEIGHT (KG)"
                  htmlFor="product-net-weight"
                  required
                  hint="PER STOCKING UOM · UP TO 3 DECIMAL PLACES"
                  error={errors.netWeightKg?.message}
                >
                  <Input
                    id="product-net-weight"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.001"
                    disabled={!canEdit}
                    {...register("netWeightKg")}
                  />
                </Field>
                <Field
                  label="GROSS WEIGHT (KG)"
                  htmlFor="product-gross-weight"
                  required
                  hint="PER STOCKING UOM · GREATER THAN OR EQUAL TO NET"
                  error={errors.grossWeightKg?.message}
                >
                  <Input
                    id="product-gross-weight"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.001"
                    disabled={!canEdit}
                    {...register("grossWeightKg")}
                  />
                </Field>
                <Field
                  label="UNIT VOLUME (M³)"
                  htmlFor="product-volume"
                  required
                  hint="PER STOCKING UOM · UP TO 3 DECIMAL PLACES"
                  error={errors.unitVolumeM3?.message}
                >
                  <Input
                    id="product-volume"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.001"
                    disabled={!canEdit}
                    {...register("unitVolumeM3")}
                  />
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="product-tracking">
              <div className="form-section-head">
                <span className="ordinal">03</span>
                <h2 id="product-tracking">TRACKING</h2>
                <span className="panel-meta">STOCK IDENTITY</span>
              </div>
              <div className="form-grid">
                <Field
                  label="LOT TRACKING"
                  htmlFor="product-lot"
                  hint="LOT MASTER REQUIRED FOR RECEIPTS"
                  error={errors.lotTracked?.message}
                >
                  <label className="check-control" htmlFor="product-lot">
                    <input
                      id="product-lot"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("lotTracked")}
                    />
                    <span>{lotTracked ? "TRACK LOT" : "NOT LOT TRACKED"}</span>
                  </label>
                </Field>
                <Field
                  label="LOT POLICY"
                  htmlFor="product-lot-policy"
                  required={lotTracked}
                  hint="ONLY ALLOWED ON A LOT-TRACKED PRODUCT"
                  error={errors.lotPolicy?.message}
                >
                  <Select
                    id="product-lot-policy"
                    disabled={!canEdit || !lotTracked}
                    {...register("lotPolicy")}
                  >
                    <option value="">NONE</option>
                    {lotPolicies.map((policy) => (
                      <option key={policy.value} value={policy.value}>
                        {policy.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="SERIAL TRACKING"
                  htmlFor="product-serial"
                  hint="ONE SERIAL PER UNIT · NOT WITH LOT TRACKING"
                  error={errors.serialTracked?.message}
                >
                  <label className="check-control" htmlFor="product-serial">
                    <input
                      id="product-serial"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("serialTracked")}
                    />
                    <span>
                      {serialTracked ? "TRACK SERIALS" : "NOT SERIAL TRACKED"}
                    </span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="product-warehouses">
              <div className="form-section-head">
                <span className="ordinal">04</span>
                <h2 id="product-warehouses">WAREHOUSES</h2>
                <span className="panel-meta">PLANNING KEYS</span>
              </div>
              {!editing ? (
                <div className="panel-body">
                  <div className="empty-state">
                    <strong>SAVE THE PRODUCT FIRST</strong>
                    WAREHOUSE LINKS BECOME AVAILABLE ONCE THE PRODUCT EXISTS.
                  </div>
                </div>
              ) : !canViewWarehouses ? (
                <div className="panel-body">
                  <div className="empty-state" data-testid="warehouse-link-scope">
                    THE WAREHOUSE CATALOGUE REQUIRES warehouse:warehouse:view.
                  </div>
                </div>
              ) : linksQuery.isPending ? (
                <div className="panel-body">
                  <div className="empty-state">LOADING WAREHOUSE LINKS ...</div>
                </div>
              ) : linksQuery.isError ? (
                <div className="panel-body">
                  <div className="error-state" role="alert">
                    [!]{" "}
                    {apiErrorMessage(
                      linksQuery.error,
                      "THE WAREHOUSE LINKS COULD NOT BE LOADED.",
                    )}
                  </div>
                  <div className="form-actions">
                    <Button onClick={() => void linksQuery.refetch()}>
                      [ RETRY ]
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <DataTable
                    columns={linkColumns}
                    rows={linkedWarehouses}
                    getRowKey={(link) => link.id}
                    caption="Warehouses linked to this product. Planning values are filled by the planning feature."
                    emptyTitle="NO WAREHOUSE LINKS"
                    emptyMessage="LINK A WAREHOUSE TO CREATE THE PLANNING KEY."
                  />
                  <PanelFoot>
                    <span>{linkedWarehouses.length} LINKED</span>
                    {canEdit ? (
                      <Button
                        disabled={
                          linkWarehouse.isPending ||
                          warehousesQuery.isError
                        }
                        onClick={() => setWarehousePickerOpen(true)}
                      >
                        [ LINK WAREHOUSE ]
                      </Button>
                    ) : null}
                  </PanelFoot>
                </>
              )}
            </section>
          </div>

          <aside className="rail" aria-label="Product record rail">
            <Panel aria-labelledby="product-status-title">
              <PanelHead
                title="STATUS"
                id="product-status-title"
                meta="MASTER DATA"
              />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>SKU</dt>
                    <dd>{product?.sku ?? "NEW"}</dd>
                  </div>
                  <div className="kv">
                    <dt>BASE UOM</dt>
                    <dd>{selectedUom?.code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CATEGORY</dt>
                    <dd>{categoryDisplay || "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>TYPE</dt>
                    <dd>{typeDisplay || "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CREATED</dt>
                    <dd>{formatStamp(product?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>UPDATED</dt>
                    <dd>{formatStamp(product?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            <Panel aria-labelledby="product-flags-title">
              <PanelHead
                title="FLAGS"
                id="product-flags-title"
                meta="TRACKING"
              />
              <PanelBody>
                <ul className="flag-list">
                  <li>
                    <span>LOT / LOT POLICY</span>
                    <span className={lotTracked ? "flag-on" : "flag-off"}>
                      {lotTracked
                        ? `[ ${lotPolicy || "FEFO"} ]`
                        : "[ OFF ]"}
                    </span>
                  </li>
                  <li>
                    <span>SERIAL</span>
                    <span className={serialTracked ? "flag-on" : "flag-off"}>
                      {serialTracked ? "[ ON ]" : "[ OFF ]"}
                    </span>
                  </li>
                  <li>
                    <span>NEGATIVE STOCK</span>
                    <span className="flag-off">[ OFF ]</span>
                  </li>
                </ul>
              </PanelBody>
            </Panel>

            {editing && canEdit && product?.is_active ? (
              <Panel aria-labelledby="product-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="product-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION BLOCKS NEW PO AND SO LINES. STOCK AND HISTORY
                    REMAIN.
                  </p>
                  <Button
                    variant="danger"
                    className="btn-block"
                    onClick={() => {
                      setDeactivateError(null);
                      setDeactivateOpen(true);
                    }}
                  >
                    [ DEACTIVATE ]
                  </Button>
                </div>
              </Panel>
            ) : null}
          </aside>
        </div>
      </form>

      <EntityPicker
        open={uomPickerOpen}
        title="SELECT UNIT OF MEASURE"
        searchLabel="Search units of measure"
        searchPlaceholder="SEARCH CODE OR DESCRIPTION"
        caption="Units of measure with code, description, precision and status."
        records={uomsQuery.data?.data ?? []}
        getKey={(uom) => uom.id}
        getSearchText={(uom) => `${uom.code} ${uom.description}`}
        columns={uomPickerColumns}
        loading={uomsQuery.isPending}
        error={
          uomsQuery.isError
            ? "THE UNIT CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={selectedUomId ? [selectedUomId] : []}
        onSelect={(uom) => {
          setValue("uomId", uom.id, { shouldValidate: true });
          setUomPickerOpen(false);
        }}
        onClose={() => setUomPickerOpen(false)}
      />

      <EntityPicker
        open={categoryPickerOpen}
        title="SELECT PRODUCT CATEGORY"
        searchLabel="Search product categories"
        searchPlaceholder="SEARCH CODE, NAME OR DESCRIPTION"
        caption="Product categories with code, name, description and status."
        records={categoriesQuery.data?.data ?? []}
        getKey={(category) => category.id}
        getSearchText={(category) =>
          `${category.code} ${category.name} ${category.description ?? ""}`
        }
        columns={categoryPickerColumns}
        loading={categoriesQuery.isPending}
        error={
          categoriesQuery.isError
            ? "THE CATEGORY CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={selectedCategoryId ? [selectedCategoryId] : []}
        onSelect={(category) => {
          setValue("categoryId", category.id, { shouldValidate: true });
          setCategoryPickerOpen(false);
        }}
        onClose={() => setCategoryPickerOpen(false)}
      />

      <EntityPicker
        open={typePickerOpen}
        title="SELECT PRODUCT TYPE"
        searchLabel="Search product types"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Product types with code, name, refrigeration requirement and status."
        records={productTypesQuery.data?.data ?? []}
        getKey={(productType) => productType.id}
        getSearchText={(productType) =>
          `${productType.code} ${productType.name}`
        }
        columns={typePickerColumns}
        loading={productTypesQuery.isPending}
        error={
          productTypesQuery.isError
            ? "THE PRODUCT TYPE CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={selectedTypeId ? [selectedTypeId] : []}
        onSelect={(productType) => {
          setValue("typeId", productType.id, { shouldValidate: true });
          setTypePickerOpen(false);
        }}
        onClose={() => setTypePickerOpen(false)}
      />

      <EntityPicker
        open={warehousePickerOpen}
        title="SELECT WAREHOUSE"
        searchLabel="Search warehouses"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Warehouses that can be linked to this product."
        records={availableWarehouses}
        getKey={(warehouse) => warehouse.id}
        getSearchText={(warehouse) => `${warehouse.code} ${warehouse.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? "THE WAREHOUSE CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        emptyMessage={
          (warehousesQuery.data?.data.length ?? 0) > 0
            ? "ALL WAREHOUSES ARE LINKED"
            : "NO MATCHES"
        }
        onSelect={(warehouse) => linkWarehouse.mutate(warehouse)}
        onClose={() => setWarehousePickerOpen(false)}
      />

      <ConfirmDialog
        open={deactivateOpen}
        title="DEACTIVATE PRODUCT"
        description={
          product
            ? `${product.sku} · ${product.description}. STOCK AND HISTORY REMAIN.`
            : undefined
        }
        confirmLabel="[ DEACTIVATE ]"
        busy={deactivate.isPending}
        error={deactivateError}
        onConfirm={() => deactivate.mutate()}
        onClose={() => {
          if (!deactivate.isPending) {
            setDeactivateOpen(false);
            setDeactivateError(null);
          }
        }}
      />
    </>
  );
}
