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
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import type {
  ItemSupplierRecord,
  ProductBarcodeRecord,
  ProductCategoryRecord,
  ProductRecord,
  ProductTypeRecord,
  UomRecord,
  ProductWarehouseRecord,
} from "@/lib/api/catalog";
import {
  createItemSupplier,
  createProduct,
  createProductBarcode,
  createProductWarehouse,
  deactivateItemSupplier,
  deactivateProduct,
  deleteProductBarcode,
  updateItemSupplier,
  updateProduct,
  updateProductWarehouse,
} from "@/lib/api/catalog";
import {
  isValidUnsignedDecimal,
  normalizeDecimalText,
} from "@/features/ledger/format";
import { formatQuantity } from "@/features/inventory/format";
import { VatCodePicker } from "@/features/ledger/vat-code-picker";
import { PostingAccountsPanel } from "@/features/ledger/posting-accounts-panel";
import { DimensionDefaultsPanel } from "@/features/ledger/dimension-defaults-panel";
import type { PlanningMethod } from "@/features/planning/api";
import { isStaleVersion } from "@/features/planning/errors";
import {
  policyQueryOptions,
  updatePolicyAndInvalidate,
} from "@/features/planning/queries";
import type { SupplierOut } from "@/features/partners/api";
import { suppliersQueryOptions } from "@/features/partners/queries";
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
  itemSuppliersQueryOptions,
  locationsQueryOptions,
  masterDataKeys,
  productBarcodesQueryOptions,
  productCategoriesQueryOptions,
  productQueryOptions,
  productTypesQueryOptions,
  productWarehousesQueryOptions,
  uomsQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import {
  barcodeSchema,
  itemSupplierSchema,
  productSchema,
  type BarcodeFormValues,
  type ItemSupplierFormValues,
  type ProductFormValues,
} from "@/features/master-data/schemas";

export interface ProductFormPageProps {
  productId?: string;
  canEdit: boolean;
  canViewUoms: boolean;
  canViewWarehouses: boolean;
  canViewVatCodes: boolean;
  canViewSuppliers: boolean;
  /** accounting:determination:view — gates the posting-accounts panel. */
  canViewPostingAccounts?: boolean;
  /** accounting:determination:edit — gates CHANGE on the panel. */
  canEditPostingAccounts?: boolean;
  /** planning:policy:view — gates loading the planning values in §04. */
  canViewPlanningPolicy?: boolean;
  /** planning:policy:edit — gates editing the planning values in §04. */
  canEditPlanningPolicy?: boolean;
}

interface PolicyDraft {
  reorderPoint: string;
  safetyStock: string;
  moq: string;
  orderMultiple: string;
  leadTimeDays: string;
  planningMethod: PlanningMethod;
}

const EMPTY_POLICY_DRAFT: PolicyDraft = {
  reorderPoint: "",
  safetyStock: "",
  moq: "",
  orderMultiple: "",
  leadTimeDays: "",
  planningMethod: "MANUAL",
};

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
    salesUomId: product.sales_uom_id ?? "",
    salesUomConversion: product.sales_uom_conversion ?? "",
    vatCodeId: product.vat_code_id ?? "",
    expiryTracked: product.expiry_tracked ?? false,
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
  salesUomId: "",
  salesUomConversion: "",
  vatCodeId: "",
  expiryTracked: false,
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
  canViewVatCodes,
  canViewSuppliers,
  canViewPostingAccounts,
  canEditPostingAccounts,
  canViewPlanningPolicy = false,
  canEditPlanningPolicy = false,
}: ProductFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = productId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [uomPickerOpen, setUomPickerOpen] = useState(false);
  const [salesUomPickerOpen, setSalesUomPickerOpen] = useState(false);
  const [categoryPickerOpen, setCategoryPickerOpen] = useState(false);
  const [typePickerOpen, setTypePickerOpen] = useState(false);
  const [warehousePickerOpen, setWarehousePickerOpen] = useState(false);
  const [barcodeUomPickerOpen, setBarcodeUomPickerOpen] = useState(false);
  const [barcodeUomId, setBarcodeUomId] = useState("");
  const [barcodeError, setBarcodeError] = useState<string | null>(null);
  const [itemSupplierError, setItemSupplierError] = useState<string | null>(
    null,
  );
  const [itemSupplierPickerOpen, setItemSupplierPickerOpen] = useState(false);
  const [editingItemSupplierId, setEditingItemSupplierId] = useState<
    string | null
  >(null);
  const [editingItemSupplierVersion, setEditingItemSupplierVersion] = useState<
    number | undefined
  >(undefined);
  const [pwEditLink, setPwEditLink] = useState<ProductWarehouseRecord | null>(
    null,
  );
  const [pwAllowNegative, setPwAllowNegative] = useState(false);
  const [pwDefaultLocationId, setPwDefaultLocationId] = useState("");
  const [pwLocationPickerOpen, setPwLocationPickerOpen] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwPolicyDraft, setPwPolicyDraft] = useState<PolicyDraft>({
    reorderPoint: "",
    safetyStock: "",
    moq: "",
    orderMultiple: "",
    leadTimeDays: "",
    planningMethod: "MANUAL",
  });
  const [pwPolicyDraftFor, setPwPolicyDraftFor] = useState<string | null>(null);
  const [pwPolicyError, setPwPolicyError] = useState<string | null>(null);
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
  const barcodesQuery = useQuery({
    ...productBarcodesQueryOptions(productId ?? ""),
    enabled: editing,
  });
  const itemSuppliersQuery = useQuery({
    ...itemSuppliersQueryOptions(productId ?? ""),
    enabled: editing && canViewSuppliers,
  });
  const suppliersQuery = useQuery({
    ...suppliersQueryOptions({ pageSize: 100 }),
    enabled: editing && canViewSuppliers,
  });
  const pwLocationsQuery = useQuery({
    ...locationsQueryOptions({
      warehouseId: pwEditLink?.warehouse_id ?? "",
      pageSize: 100,
    }),
    enabled: Boolean(pwEditLink) && canViewWarehouses,
  });
  const pwPolicyQuery = useQuery({
    ...policyQueryOptions(pwEditLink?.id ?? ""),
    enabled: Boolean(pwEditLink) && canViewPlanningPolicy,
  });
  const pwPolicy = pwPolicyQuery.data?.data;
  // Draft derives from the loaded policy until the user edits a field; a
  // stale-version refetch clears pwPolicyDraftFor so fresh values win.
  const policyDraft: PolicyDraft =
    pwPolicy && pwPolicyDraftFor === pwPolicy.id
      ? pwPolicyDraft
      : pwPolicy
        ? {
            reorderPoint: pwPolicy.reorder_point ?? "",
            safetyStock: pwPolicy.safety_stock ?? "",
            moq: pwPolicy.moq ?? "",
            orderMultiple: pwPolicy.order_multiple ?? "",
            leadTimeDays:
              pwPolicy.lead_time_days === null
                ? ""
                : String(pwPolicy.lead_time_days),
            planningMethod: pwPolicy.planning_method,
          }
        : pwPolicyDraft;
  const patchPolicyDraft = (next: Partial<PolicyDraft>) => {
    setPwPolicyDraft((current) => ({ ...current, ...next }));
    setPwPolicyDraftFor(pwPolicy?.id ?? pwEditLink?.id ?? null);
  };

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

  const {
    register: registerBarcode,
    handleSubmit: handleBarcodeSubmit,
    reset: resetBarcode,
    formState: { errors: barcodeErrors },
  } = useForm<BarcodeFormValues>({
    resolver: zodResolver(barcodeSchema),
    defaultValues: { barcode: "", uomId: "", isPrimary: false },
  });

  const {
    register: registerItemSupplier,
    handleSubmit: handleItemSupplierSubmit,
    reset: resetItemSupplier,
    setValue: setItemSupplierValue,
    control: itemSupplierControl,
    formState: { errors: itemSupplierErrors },
  } = useForm<ItemSupplierFormValues>({
    resolver: zodResolver(itemSupplierSchema),
    defaultValues: {
      supplierId: "",
      leadTimeDays: "",
      unitCost: "",
      moq: "",
      orderMultiple: "",
      isDefault: false,
    },
  });
  const selectedItemSupplierId = useWatch({
    control: itemSupplierControl,
    name: "supplierId",
  });

  const lotTracked = useWatch({ control, name: "lotTracked" });
  const serialTracked = useWatch({ control, name: "serialTracked" });
  const lotPolicy = useWatch({ control, name: "lotPolicy" });
  const selectedUomId = useWatch({ control, name: "uomId" });
  const selectedCategoryId = useWatch({ control, name: "categoryId" });
  const selectedTypeId = useWatch({ control, name: "typeId" });
  const selectedSalesUomId = useWatch({ control, name: "salesUomId" });
  const selectedVatCodeId = useWatch({ control, name: "vatCodeId" });
  const expiryTracked = useWatch({ control, name: "expiryTracked" });
  const isActive = useWatch({ control, name: "isActive" });

  const product = productQuery.data?.data;
  const selectedUom: UomRecord | undefined = uomsQuery.data?.data.find(
    (uom) => uom.id === selectedUomId,
  );
  const selectedSalesUom: UomRecord | undefined = uomsQuery.data?.data.find(
    (uom) => uom.id === selectedSalesUomId,
  );
  const barcodeUom = (uomsQuery.data?.data ?? []).find(
    (uom) => uom.id === barcodeUomId,
  );
  const supplierById = new Map(
    (suppliersQuery.data?.data ?? []).map((supplier) => [supplier.id, supplier]),
  );
  const selectedItemSupplier = supplierById.get(selectedItemSupplierId);
  const defaultItemSupplier = (itemSuppliersQuery.data?.data ?? []).find(
    (row) => row.is_default && row.is_active,
  );
  const defaultSupplierLabel = (() => {
    const supplierId = product?.default_supplier_id ?? defaultItemSupplier?.supplier_id;
    if (!supplierId) {
      return "—";
    }
    const supplier = supplierById.get(supplierId);
    if (supplier) {
      return `${supplier.code} · ${supplier.name}`;
    }
    const row = (itemSuppliersQuery.data?.data ?? []).find(
      (item) => item.supplier_id === supplierId,
    );
    if (row?.supplier_code) {
      return row.supplier_name
        ? `${row.supplier_code} · ${row.supplier_name}`
        : row.supplier_code;
    }
    return "—";
  })();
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
      setValue("expiryTracked", false);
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
        sales_uom_id: values.salesUomId || null,
        sales_uom_conversion: values.salesUomConversion.trim() || null,
        vat_code_id: values.vatCodeId || null,
        expiry_tracked: values.expiryTracked,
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

  const addBarcode = useMutation({
    mutationFn: (values: BarcodeFormValues) => {
      if (!productId) {
        throw new Error("SAVE THE PRODUCT BEFORE ADDING A BARCODE.");
      }
      return createProductBarcode(productId, {
        barcode: values.barcode.trim(),
        uom_id: barcodeUomId || null,
        is_primary: values.isPrimary,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-barcodes"],
      });
      showToast("BARCODE ADDED.");
      resetBarcode({ barcode: "", uomId: "", isPrimary: false });
      setBarcodeUomId("");
      setBarcodeError(null);
    },
    onError: (error) => {
      setBarcodeError(apiErrorMessage(error, "THE BARCODE COULD NOT BE ADDED."));
    },
  });

  const removeBarcode = useMutation({
    mutationFn: (barcode: ProductBarcodeRecord) => {
      if (!productId) {
        throw new Error("NO PRODUCT SELECTED.");
      }
      return deleteProductBarcode(productId, barcode.id);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-barcodes"],
      });
      showToast("BARCODE REMOVED.");
      setBarcodeError(null);
    },
    onError: (error) => {
      setBarcodeError(
        apiErrorMessage(error, "THE BARCODE COULD NOT BE REMOVED."),
      );
    },
  });

  const saveItemSupplier = useMutation({
    mutationFn: (values: ItemSupplierFormValues) => {
      if (!productId) {
        throw new Error("SAVE THE PRODUCT BEFORE LINKING A SUPPLIER.");
      }
      const fields = {
        lead_time_days: values.leadTimeDays.trim()
          ? Number(values.leadTimeDays)
          : null,
        unit_cost: values.unitCost.trim() || null,
        moq: values.moq.trim() || null,
        order_multiple: values.orderMultiple.trim() || null,
        is_default: values.isDefault,
      };
      if (editingItemSupplierId) {
        // The update contract has no supplier_id: the link's supplier is fixed.
        return updateItemSupplier(
          productId,
          editingItemSupplierId,
          fields,
          editingItemSupplierVersion,
        );
      }
      return createItemSupplier(productId, {
        supplier_id: values.supplierId,
        ...fields,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "item-suppliers"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "products"],
      });
      showToast(
        editingItemSupplierId ? "SUPPLIER LINK UPDATED." : "SUPPLIER LINKED.",
      );
      setEditingItemSupplierId(null);
      setEditingItemSupplierVersion(undefined);
      resetItemSupplier({
        supplierId: "",
        leadTimeDays: "",
        unitCost: "",
        moq: "",
        orderMultiple: "",
        isDefault: false,
      });
      setItemSupplierError(null);
    },
    onError: (error) => {
      setItemSupplierError(
        apiErrorMessage(error, "THE SUPPLIER LINK COULD NOT BE SAVED."),
      );
    },
  });

  const deactivateItemSupplierRow = useMutation({
    mutationFn: (row: ItemSupplierRecord) => {
      if (!productId) {
        throw new Error("NO PRODUCT SELECTED.");
      }
      return deactivateItemSupplier(productId, row.id);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "item-suppliers"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product"],
      });
      showToast("SUPPLIER LINK DEACTIVATED.");
      setItemSupplierError(null);
    },
    onError: (error) => {
      setItemSupplierError(
        apiErrorMessage(error, "THE SUPPLIER LINK COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const saveProductWarehouseSettings = useMutation({
    mutationFn: () => {
      if (!pwEditLink) {
        throw new Error("NO WAREHOUSE LINK SELECTED.");
      }
      return updateProductWarehouse(
        pwEditLink.id,
        {
          allow_negative_stock: pwAllowNegative,
          default_location_id: pwDefaultLocationId || null,
        },
        pwEditLink.version,
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-warehouses"],
      });
      showToast("WAREHOUSE LINK UPDATED.");
      setPwEditLink(null);
      setPwError(null);
    },
    onError: (error) => {
      setPwError(
        apiErrorMessage(error, "THE WAREHOUSE LINK COULD NOT BE UPDATED."),
      );
    },
  });

  const savePlanningPolicy = useMutation({
    mutationFn: () => {
      if (!pwEditLink || !pwPolicy) {
        throw new Error("NO PLANNING POLICY SELECTED.");
      }
      const reorderPoint = policyDraft.reorderPoint.trim();
      const safetyStock = policyDraft.safetyStock.trim();
      const moq = policyDraft.moq.trim();
      const orderMultiple = policyDraft.orderMultiple.trim();
      const leadTime = policyDraft.leadTimeDays.trim();
      return updatePolicyAndInvalidate(
        queryClient,
        pwEditLink.id,
        {
          reorder_point:
            reorderPoint === "" ? null : normalizeDecimalText(reorderPoint),
          safety_stock: normalizeDecimalText(safetyStock),
          moq: normalizeDecimalText(moq),
          order_multiple:
            orderMultiple === "" ? null : normalizeDecimalText(orderMultiple),
          lead_time_days: leadTime === "" ? null : Number(leadTime),
          planning_method: policyDraft.planningMethod,
        },
        pwPolicy.version,
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-warehouses"],
      });
      showToast("PLANNING POLICY UPDATED.");
      setPwPolicyError(null);
    },
    onError: (error) => {
      if (isStaleVersion(error)) {
        setPwPolicyDraftFor(null);
        void linksQuery.refetch();
        void pwPolicyQuery.refetch();
        setPwPolicyError(
          "THE PLANNING POLICY CHANGED SINCE THIS PANEL WAS LOADED. VALUES WERE REFRESHED — CHECK AND SAVE AGAIN.",
        );
        return;
      }
      setPwPolicyError(
        apiErrorMessage(error, "THE PLANNING POLICY COULD NOT BE SAVED."),
      );
    },
  });

  const handleSavePlanningPolicy = () => {
    setPwPolicyError(null);
    if (!canEditPlanningPolicy) {
      setPwPolicyError("planning:policy:edit IS REQUIRED TO CHANGE PLANNING VALUES.");
      return;
    }
    const checks: Array<[string, string]> = [
      ["REORDER POINT", policyDraft.reorderPoint],
      ["SAFETY STOCK", policyDraft.safetyStock],
      ["MOQ", policyDraft.moq],
      ["ORDER MULTIPLE", policyDraft.orderMultiple],
    ];
    for (const [label, value] of checks) {
      const isNullable = label === "REORDER POINT" || label === "ORDER MULTIPLE";
      const trimmed = value.trim();
      if (trimmed === "") {
        if (!isNullable) {
          setPwPolicyError(`${label} IS REQUIRED.`);
          return;
        }
        continue;
      }
      if (!isValidUnsignedDecimal(trimmed, 4)) {
        setPwPolicyError(`${label} MUST BE A NUMBER WITH AT MOST 4 DECIMALS.`);
        return;
      }
    }
    const leadTime = policyDraft.leadTimeDays.trim();
    if (leadTime !== "" && !/^\d+$/.test(leadTime)) {
      setPwPolicyError("LEAD TIME (DAYS) MUST BE A WHOLE NUMBER OR BLANK.");
      return;
    }
    savePlanningPolicy.mutate();
  };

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
          "—"
        );
      },
    },
    {
      key: "allowNegative",
      header: "NEGATIVE STOCK",
      render: (link) =>
        link.allow_negative_stock ? (
          <StatusPill tone="warning">ALLOWED</StatusPill>
        ) : (
          <StatusPill tone="muted">BLOCKED</StatusPill>
        ),
    },
    {
      key: "defaultLocation",
      header: "DEFAULT LOCATION",
      render: (link) => {
        if (!link.default_location_id || !link.default_location_code) {
          return "—";
        }
        return link.default_location_name
          ? `${link.default_location_code} · ${link.default_location_name}`
          : link.default_location_code;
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
    {
      key: "actions",
      header: "ACTION",
      render: (link) =>
        canEdit ? (
          <button
            type="button"
            className="row-action"
            onClick={() => {
              setPwEditLink(link);
              setPwAllowNegative(link.allow_negative_stock ?? false);
              setPwDefaultLocationId(link.default_location_id ?? "");
              setPwError(null);
              setPwPolicyDraft(EMPTY_POLICY_DRAFT);
              setPwPolicyDraftFor(null);
              setPwPolicyError(null);
            }}
          >
            [ EDIT ]
          </button>
        ) : null,
    },
  ];

  const barcodeColumns: DataTableColumn<ProductBarcodeRecord>[] = [
    {
      key: "barcode",
      header: "BARCODE",
      render: (row) => <span className="sku">{row.barcode}</span>,
    },
    {
      key: "uom",
      header: "UOM",
      render: (row) => {
        if (!row.uom_id) {
          return "—";
        }
        const uom = (uomsQuery.data?.data ?? []).find(
          (entry) => entry.id === row.uom_id,
        );
        return uom ? `${uom.code} · ${uom.description}` : "—";
      },
    },
    {
      key: "primary",
      header: "PRIMARY",
      render: (row) =>
        row.is_primary ? (
          <StatusPill tone="default">PRIMARY</StatusPill>
        ) : (
          "—"
        ),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) =>
        canEdit ? (
          <button
            type="button"
            className="row-action"
            disabled={removeBarcode.isPending}
            onClick={() => removeBarcode.mutate(row)}
          >
            [ REMOVE ]
          </button>
        ) : null,
    },
  ];

  const itemSupplierColumns: DataTableColumn<ItemSupplierRecord>[] = [
    {
      key: "supplier",
      header: "SUPPLIER",
      render: (row) => {
        const supplier = supplierById.get(row.supplier_id);
        if (supplier) {
          return (
            <span>
              <span className="sku">{supplier.code}</span> · {supplier.name}
            </span>
          );
        }
        if (row.supplier_code) {
          return row.supplier_name
            ? `${row.supplier_code} · ${row.supplier_name}`
            : row.supplier_code;
        }
        return row.supplier_id;
      },
    },
    {
      key: "leadTime",
      header: "LEAD (DAYS)",
      numeric: true,
      render: (row) => (row.lead_time_days === null ? "—" : `${row.lead_time_days}`),
    },
    {
      key: "unitCost",
      header: "UNIT COST",
      numeric: true,
      render: (row) => row.unit_cost ?? "—",
    },
    {
      key: "moq",
      header: "MOQ",
      numeric: true,
      render: (row) => (row.moq === null ? "—" : `${row.moq}`),
    },
    {
      key: "multiple",
      header: "ORDER MULTIPLE",
      numeric: true,
      render: (row) =>
        row.order_multiple === null ? "—" : `${row.order_multiple}`,
    },
    {
      key: "default",
      header: "DEFAULT",
      render: (row) =>
        row.is_default ? <StatusPill tone="default">DEFAULT</StatusPill> : "—",
    },
    {
      key: "status",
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
          {canEdit ? (
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setEditingItemSupplierId(row.id);
                setEditingItemSupplierVersion(row.version);
                resetItemSupplier({
                  supplierId: row.supplier_id,
                  leadTimeDays:
                    row.lead_time_days === null ? "" : String(row.lead_time_days),
                  unitCost: row.unit_cost ?? "",
                  moq: row.moq === null ? "" : String(row.moq),
                  orderMultiple:
                    row.order_multiple === null ? "" : String(row.order_multiple),
                  isDefault: row.is_default,
                });
                setItemSupplierError(null);
              }}
            >
              [ EDIT ]
            </button>
          ) : null}
          {canEdit && row.is_active ? (
            <button
              type="button"
              className="row-action"
              disabled={deactivateItemSupplierRow.isPending}
              onClick={() => deactivateItemSupplierRow.mutate(row)}
            >
              [ DEACTIVATE ]
            </button>
          ) : null}
        </span>
      ),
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
                <LookupField
                  id="product-sales-uom"
                  label="SALES UNIT OF MEASURE"
                  value={
                    selectedSalesUom
                      ? `${selectedSalesUom.code} · ${selectedSalesUom.description}`
                      : selectedSalesUomId &&
                          product?.sales_uom_id === selectedSalesUomId
                        ? selectedSalesUomId
                        : canViewUoms && uomsQuery.isPending
                          ? "LOADING ..."
                          : ""
                  }
                  placeholder="NO SALES UOM"
                  disabled={!canEdit || !canViewUoms}
                  hint="OPTIONAL · REQUIRES A CONVERSION TOGETHER"
                  error={errors.salesUomId?.message}
                  onBrowse={() => setSalesUomPickerOpen(true)}
                  onClear={
                    selectedSalesUomId
                      ? () =>
                          setValue("salesUomId", "", { shouldValidate: true })
                      : undefined
                  }
                  browseLabel="Browse sales units of measure"
                  testId="product-sales-uom-display"
                />
                <Field
                  label="SALES UOM CONVERSION"
                  htmlFor="product-sales-uom-conversion"
                  hint="BASE UNITS PER 1 SALES UOM · REQUIRED TOGETHER WITH THE SALES UOM · GREATER THAN ZERO"
                  error={errors.salesUomConversion?.message}
                >
                  <Input
                    id="product-sales-uom-conversion"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("salesUomConversion")}
                  />
                </Field>
                <VatCodePicker
                  id="product-vat-code"
                  label="VAT CODE"
                  value={selectedVatCodeId}
                  onChange={(id) =>
                    setValue("vatCodeId", id, { shouldValidate: true })
                  }
                  canViewVatCodes={canViewVatCodes}
                  disabled={!canEdit}
                  placeholder="NO VAT CODE"
                  fallbackLabel={
                    selectedVatCodeId && product?.vat_code_id === selectedVatCodeId
                      ? selectedVatCodeId
                      : undefined
                  }
                  error={errors.vatCodeId?.message}
                  browseLabel="Browse VAT codes"
                  testId="product-vat-code-display"
                />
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
                <Field
                  label="EXPIRY TRACKING"
                  htmlFor="product-expiry"
                  hint="REQUIRES LOT TRACKING · FEFO PICKS BY EXPIRY"
                  error={errors.expiryTracked?.message}
                >
                  <label className="check-control" htmlFor="product-expiry">
                    <input
                      id="product-expiry"
                      type="checkbox"
                      disabled={!canEdit || !lotTracked}
                      {...register("expiryTracked")}
                    />
                    <span>
                      {expiryTracked ? "TRACK EXPIRY" : "NOT EXPIRY TRACKED"}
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
                    caption="Warehouses linked to this product. Planning values are edited per warehouse link below."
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
                  {pwEditLink ? (
                    <div className="panel-body" data-testid="product-warehouse-edit">
                      {pwError ? (
                        <div className="error-state" role="alert">
                          [!] {pwError}
                        </div>
                      ) : null}
                      <div className="form-grid">
                        <Field
                          label="ALLOW NEGATIVE STOCK"
                          htmlFor="pw-allow-negative"
                          hint="THIS WAREHOUSE LINK ONLY"
                        >
                          <label className="check-control" htmlFor="pw-allow-negative">
                            <input
                              id="pw-allow-negative"
                              type="checkbox"
                              disabled={!canEdit || saveProductWarehouseSettings.isPending}
                              checked={pwAllowNegative}
                              onChange={(event) =>
                                setPwAllowNegative(event.target.checked)
                              }
                            />
                            <span>{pwAllowNegative ? "ALLOWED" : "BLOCKED"}</span>
                          </label>
                        </Field>
                        <LookupField
                          id="pw-default-location"
                          label="DEFAULT LOCATION"
                          value={
                            pwDefaultLocationId
                              ? (() => {
                                  const location = (
                                    pwLocationsQuery.data?.data ?? []
                                  ).find((row) => row.id === pwDefaultLocationId);
                                  return location
                                    ? `${location.code}${location.name ? ` · ${location.name}` : ""}`
                                    : pwDefaultLocationId;
                                })()
                              : ""
                          }
                          placeholder="NO DEFAULT LOCATION"
                          disabled={!canEdit || !canViewWarehouses}
                          hint={`SCOPED TO ${warehouseNames.get(pwEditLink.warehouse_id)?.code ?? "THIS WAREHOUSE"}`}
                          onBrowse={() => setPwLocationPickerOpen(true)}
                          onClear={
                            pwDefaultLocationId
                              ? () => setPwDefaultLocationId("")
                              : undefined
                          }
                          browseLabel="Browse locations"
                          testId="pw-default-location-display"
                        />
                      </div>
                      {!canViewPlanningPolicy ? (
                        <div className="empty-state" data-testid="policy-scope">
                          PLANNING VALUES REQUIRE planning:policy:view.
                        </div>
                      ) : pwPolicyQuery.isPending ? (
                        <div className="empty-state">
                          LOADING PLANNING VALUES ...
                        </div>
                      ) : pwPolicyQuery.isError ? (
                        <div className="error-state" role="alert">
                          [!]{" "}
                          {apiErrorMessage(
                            pwPolicyQuery.error,
                            "THE PLANNING VALUES COULD NOT BE LOADED.",
                          )}
                          <div className="form-actions">
                            <Button onClick={() => void pwPolicyQuery.refetch()}>
                              [ RETRY ]
                            </Button>
                          </div>
                        </div>
                      ) : pwPolicy ? (
                        <div data-testid="policy-panel">
                          {pwPolicyError ? (
                            <div className="error-state" role="alert" data-testid="policy-error">
                              [!] {pwPolicyError}
                            </div>
                          ) : null}
                          <div className="form-grid">
                            <Field
                              label="REORDER POINT"
                              htmlFor="pw-reorder-point"
                              hint="BLANK = NONE · IN PRODUCT UOM"
                            >
                              <Input
                                id="pw-reorder-point"
                                aria-label="Planning reorder point"
                                inputMode="decimal"
                                autoComplete="off"
                                disabled={!canEditPlanningPolicy || savePlanningPolicy.isPending}
                                value={policyDraft.reorderPoint}
                                onChange={(event) => patchPolicyDraft({ reorderPoint: event.target.value })}
                              />
                            </Field>
                            <Field
                              label="SAFETY STOCK"
                              htmlFor="pw-safety-stock"
                              required
                              hint="IN PRODUCT UOM"
                            >
                              <Input
                                id="pw-safety-stock"
                                aria-label="Planning safety stock"
                                inputMode="decimal"
                                autoComplete="off"
                                disabled={!canEditPlanningPolicy || savePlanningPolicy.isPending}
                                value={policyDraft.safetyStock}
                                onChange={(event) => patchPolicyDraft({ safetyStock: event.target.value })}
                              />
                            </Field>
                            <Field
                              label="MOQ"
                              htmlFor="pw-moq"
                              required
                              hint="MINIMUM ORDER QUANTITY"
                            >
                              <Input
                                id="pw-moq"
                                aria-label="Planning minimum order quantity"
                                inputMode="decimal"
                                autoComplete="off"
                                disabled={!canEditPlanningPolicy || savePlanningPolicy.isPending}
                                value={policyDraft.moq}
                                onChange={(event) => patchPolicyDraft({ moq: event.target.value })}
                              />
                            </Field>
                            <Field
                              label="ORDER MULTIPLE"
                              htmlFor="pw-order-multiple"
                              hint="BLANK = NONE"
                            >
                              <Input
                                id="pw-order-multiple"
                                aria-label="Planning order multiple"
                                inputMode="decimal"
                                autoComplete="off"
                                disabled={!canEditPlanningPolicy || savePlanningPolicy.isPending}
                                value={policyDraft.orderMultiple}
                                onChange={(event) => patchPolicyDraft({ orderMultiple: event.target.value })}
                              />
                            </Field>
                            <Field
                              label="LEAD TIME (DAYS)"
                              htmlFor="pw-lead-time-days"
                              hint="BLANK = NONE"
                            >
                              <Input
                                id="pw-lead-time-days"
                                aria-label="Planning lead time days"
                                inputMode="numeric"
                                autoComplete="off"
                                disabled={!canEditPlanningPolicy || savePlanningPolicy.isPending}
                                value={policyDraft.leadTimeDays}
                                onChange={(event) => patchPolicyDraft({ leadTimeDays: event.target.value })}
                              />
                            </Field>
                            <Field
                              label="PLANNING METHOD"
                              htmlFor="pw-planning-method"
                              hint="MANUAL USES THE REORDER POINT ABOVE"
                            >
                              <SegmentedControl
                                label="Planning method"
                                options={[
                                  { value: "MANUAL", label: "MANUAL" },
                                  { value: "CALCULATED", label: "CALCULATED" },
                                ]}
                                value={policyDraft.planningMethod}
                                onChange={(value) =>
                                  patchPolicyDraft({ planningMethod: value as PlanningMethod })
                                }
                              />
                            </Field>
                          </div>
                          <p className="field-hint" data-testid="policy-derived">
                            EFFECTIVE ROP{" "}
                            {formatQuantity(pwPolicy.effective_reorder_point)} ·
                            ACTUAL LEAD TIME{" "}
                            {formatQuantity(pwPolicy.actual_lead_time_days)}
                          </p>
                          <span data-testid="policy-rop-flags">
                            {pwPolicy.rop_flags.map((flag) => (
                              <StatusPill key={flag} tone="warning">
                                {flag}
                              </StatusPill>
                            ))}
                            {pwPolicy.is_incomplete ? (
                              <StatusPill tone="muted">INCOMPLETE</StatusPill>
                            ) : null}
                          </span>
                          {!canEditPlanningPolicy ? (
                            <span className="cell-sub" data-testid="policy-read-only-hint">
                              READ ONLY · planning:policy:edit REQUIRED TO CHANGE
                              PLANNING VALUES
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                      <div className="form-actions">
                        <Button
                          type="button"
                          variant="primary"
                          disabled={saveProductWarehouseSettings.isPending}
                          onClick={() => saveProductWarehouseSettings.mutate()}
                        >
                          {saveProductWarehouseSettings.isPending
                            ? "[ SAVING ... ]"
                            : "[ SAVE LINK ]"}
                        </Button>
                        <Button
                          type="button"
                          disabled={
                            !canViewPlanningPolicy ||
                            !pwPolicy ||
                            savePlanningPolicy.isPending
                          }
                          onClick={handleSavePlanningPolicy}
                        >
                          {savePlanningPolicy.isPending
                            ? "[ SAVING ... ]"
                            : "[ SAVE PLANNING ]"}
                        </Button>
                        <Button
                          type="button"
                          onClick={() => setPwEditLink(null)}
                        >
                          [ CANCEL ]
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </section>

            <section className="form-section" aria-labelledby="product-barcodes">
              <div className="form-section-head">
                <span className="ordinal">05</span>
                <h2 id="product-barcodes">BARCODES</h2>
                <span className="panel-meta">LOOKUP KEYS</span>
              </div>
              {!editing ? (
                <div className="panel-body">
                  <div className="empty-state">
                    <strong>SAVE THE PRODUCT FIRST</strong>
                    BARCODES BECOME AVAILABLE ONCE THE PRODUCT EXISTS.
                  </div>
                </div>
              ) : barcodesQuery.isPending ? (
                <div className="panel-body">
                  <div className="empty-state">LOADING BARCODES ...</div>
                </div>
              ) : barcodesQuery.isError ? (
                <div className="panel-body">
                  <div className="error-state" role="alert">
                    [!]{" "}
                    {apiErrorMessage(
                      barcodesQuery.error,
                      "THE BARCODES COULD NOT BE LOADED.",
                    )}
                  </div>
                  <div className="form-actions">
                    <Button onClick={() => void barcodesQuery.refetch()}>
                      [ RETRY ]
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <DataTable
                    columns={barcodeColumns}
                    rows={barcodesQuery.data?.data ?? []}
                    getRowKey={(row) => row.id}
                    caption="Barcodes for this product, with optional unit of measure and primary flag."
                    emptyTitle="NO BARCODES"
                    emptyMessage="ADD A BARCODE SO SCANNING RESOLVES TO THIS PRODUCT."
                  />
                  {barcodeError ? (
                    <div className="panel-body">
                      <div className="error-state" role="alert">
                        [!] {barcodeError}
                      </div>
                    </div>
                  ) : null}
                  {canEdit ? (
                    // Not a <form>: this section lives inside the product form,
                    // and a nested form's submit would drive the outer form.
                    <div>
                      <div className="form-grid">
                        <Field
                          label="BARCODE"
                          htmlFor="product-barcode-value"
                          required
                          error={barcodeErrors.barcode?.message}
                        >
                          <Input
                            id="product-barcode-value"
                            autoComplete="off"
                            disabled={addBarcode.isPending}
                            {...registerBarcode("barcode")}
                          />
                        </Field>
                        <LookupField
                          id="product-barcode-uom"
                          label="BARCODE UOM"
                          value={
                            barcodeUom
                              ? `${barcodeUom.code} · ${barcodeUom.description}`
                              : barcodeUomId || ""
                          }
                          placeholder="NO UOM"
                          disabled={!canViewUoms || addBarcode.isPending}
                          hint={
                            canViewUoms
                              ? "OPTIONAL · THE UNIT THIS BARCODE IS SCANNED IN"
                              : "THE UNIT CATALOGUE REQUIRES catalog:uom:view."
                          }
                          onBrowse={() => setBarcodeUomPickerOpen(true)}
                          onClear={
                            barcodeUomId
                              ? () => setBarcodeUomId("")
                              : undefined
                          }
                          browseLabel="Browse barcode units of measure"
                          testId="product-barcode-uom-display"
                        />
                        <Field
                          label="PRIMARY BARCODE"
                          htmlFor="product-barcode-primary"
                          hint="THE DEFAULT SCAN CODE FOR THIS PRODUCT"
                        >
                          <label className="check-control" htmlFor="product-barcode-primary">
                            <input
                              id="product-barcode-primary"
                              type="checkbox"
                              disabled={addBarcode.isPending}
                              {...registerBarcode("isPrimary")}
                            />
                            <span>PRIMARY</span>
                          </label>
                        </Field>
                      </div>
                      <div className="form-actions">
                        <Button
                          type="button"
                          variant="primary"
                          disabled={addBarcode.isPending}
                          onClick={() =>
                            void handleBarcodeSubmit((values) =>
                              addBarcode.mutate(values),
                            )()
                          }
                        >
                          {addBarcode.isPending ? "[ ADDING ... ]" : "[ ADD BARCODE ]"}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </section>

            <section className="form-section" aria-labelledby="product-item-suppliers">
              <div className="form-section-head">
                <span className="ordinal">06</span>
                <h2 id="product-item-suppliers">SUPPLIERS</h2>
                <span className="panel-meta">DEFAULT {defaultSupplierLabel !== "—" ? `· ${defaultSupplierLabel}` : ""}</span>
              </div>
              {!editing ? (
                <div className="panel-body">
                  <div className="empty-state">
                    <strong>SAVE THE PRODUCT FIRST</strong>
                    SUPPLIER LINKS BECOME AVAILABLE ONCE THE PRODUCT EXISTS.
                  </div>
                </div>
              ) : !canViewSuppliers ? (
                <div className="panel-body">
                  <div className="empty-state" data-testid="item-supplier-scope">
                    THE SUPPLIER CATALOGUE REQUIRES partners:supplier:view.
                  </div>
                </div>
              ) : itemSuppliersQuery.isPending ? (
                <div className="panel-body">
                  <div className="empty-state">LOADING SUPPLIER LINKS ...</div>
                </div>
              ) : itemSuppliersQuery.isError ? (
                <div className="panel-body">
                  <div className="error-state" role="alert">
                    [!]{" "}
                    {apiErrorMessage(
                      itemSuppliersQuery.error,
                      "THE SUPPLIER LINKS COULD NOT BE LOADED.",
                    )}
                  </div>
                  <div className="form-actions">
                    <Button onClick={() => void itemSuppliersQuery.refetch()}>
                      [ RETRY ]
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <DataTable
                    columns={itemSupplierColumns}
                    rows={itemSuppliersQuery.data?.data ?? []}
                    getRowKey={(row) => row.id}
                    caption="Suppliers linked to this product, with lead time, unit cost, minimum order quantity, order multiple and default flag."
                    emptyTitle="NO SUPPLIER LINKS"
                    emptyMessage="LINK A SUPPLIER TO RECORD LEAD TIME AND COST."
                  />
                  {itemSupplierError ? (
                    <div className="panel-body">
                      <div className="error-state" role="alert">
                        [!] {itemSupplierError}
                      </div>
                    </div>
                  ) : null}
                  {canEdit ? (
                    // Not a <form> for the same nested-form reason as barcodes.
                    <div>
                      <div className="form-grid">
                        <LookupField
                          id="item-supplier-supplier"
                          label="SUPPLIER"
                          required
                          value={
                            selectedItemSupplier
                              ? `${selectedItemSupplier.code} · ${selectedItemSupplier.name}`
                              : selectedItemSupplierId || ""
                          }
                          placeholder="OPEN THE RECORD PICKER"
                          disabled={saveItemSupplier.isPending}
                          hint="FOREIGN KEYS ARE PICKED, NEVER TYPED."
                          error={itemSupplierErrors.supplierId?.message}
                          onBrowse={() => setItemSupplierPickerOpen(true)}
                          browseLabel="Browse suppliers"
                          testId="item-supplier-display"
                        />
                        <Field
                          label="LEAD TIME (DAYS)"
                          htmlFor="item-supplier-lead"
                          hint="OPTIONAL · WHOLE DAYS"
                          error={itemSupplierErrors.leadTimeDays?.message}
                        >
                          <Input
                            id="item-supplier-lead"
                            type="number"
                            min={0}
                            step={1}
                            disabled={saveItemSupplier.isPending}
                            {...registerItemSupplier("leadTimeDays")}
                          />
                        </Field>
                        <Field
                          label="UNIT COST (GBP)"
                          htmlFor="item-supplier-cost"
                          hint="OPTIONAL · DECIMAL STRING, NEVER A FLOAT"
                          error={itemSupplierErrors.unitCost?.message}
                        >
                          <Input
                            id="item-supplier-cost"
                            inputMode="decimal"
                            autoComplete="off"
                            disabled={saveItemSupplier.isPending}
                            {...registerItemSupplier("unitCost")}
                          />
                        </Field>
                        <Field
                          label="MOQ"
                          htmlFor="item-supplier-moq"
                          hint="OPTIONAL · MINIMUM ORDER QUANTITY · DECIMAL STRING"
                          error={itemSupplierErrors.moq?.message}
                        >
                          <Input
                            id="item-supplier-moq"
                            inputMode="decimal"
                            autoComplete="off"
                            disabled={saveItemSupplier.isPending}
                            {...registerItemSupplier("moq")}
                          />
                        </Field>
                        <Field
                          label="ORDER MULTIPLE"
                          htmlFor="item-supplier-multiple"
                          hint="OPTIONAL · ORDER IN MULTIPLES OF · GREATER THAN ZERO"
                          error={itemSupplierErrors.orderMultiple?.message}
                        >
                          <Input
                            id="item-supplier-multiple"
                            inputMode="decimal"
                            autoComplete="off"
                            disabled={saveItemSupplier.isPending}
                            {...registerItemSupplier("orderMultiple")}
                          />
                        </Field>
                        <Field
                          label="DEFAULT SUPPLIER"
                          htmlFor="item-supplier-default"
                          hint="AT MOST ONE DEFAULT PER PRODUCT"
                        >
                          <label className="check-control" htmlFor="item-supplier-default">
                            <input
                              id="item-supplier-default"
                              type="checkbox"
                              disabled={saveItemSupplier.isPending}
                              {...registerItemSupplier("isDefault")}
                            />
                            <span>DEFAULT</span>
                          </label>
                        </Field>
                      </div>
                      <div className="form-actions">
                        <Button
                          type="button"
                          variant="primary"
                          disabled={saveItemSupplier.isPending}
                          onClick={() =>
                            void handleItemSupplierSubmit((values) =>
                              saveItemSupplier.mutate(values),
                            )()
                          }
                        >
                          {saveItemSupplier.isPending
                            ? "[ SAVING ... ]"
                            : editingItemSupplierId
                              ? "[ SAVE SUPPLIER LINK ]"
                              : "[ ADD SUPPLIER ]"}
                        </Button>
                        {editingItemSupplierId ? (
                          <Button
                            type="button"
                            onClick={() => {
                              setEditingItemSupplierId(null);
                              setEditingItemSupplierVersion(undefined);
                              resetItemSupplier({
                                supplierId: "",
                                leadTimeDays: "",
                                unitCost: "",
                                moq: "",
                                orderMultiple: "",
                                isDefault: false,
                              });
                            }}
                          >
                            [ CANCEL EDIT ]
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </section>

            <PostingAccountsPanel
              kind="product"
              productId={productId}
              canView={canViewPostingAccounts ?? false}
              canEdit={canEditPostingAccounts ?? false}
              ordinal="07"
            />

            <DimensionDefaultsPanel
              ownerType="product"
              ownerId={productId}
              canEdit={canEdit}
              ordinal="08"
            />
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
                    <dt>DEFAULT SUPPLIER</dt>
                    <dd data-testid="product-default-supplier">
                      {defaultSupplierLabel}
                    </dd>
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
                    <span>EXPIRY</span>
                    <span className={expiryTracked ? "flag-on" : "flag-off"}>
                      {expiryTracked ? "[ ON ]" : "[ OFF ]"}
                    </span>
                  </li>
                  <li>
                    <span>NEGATIVE STOCK</span>
                    <span
                      className={
                        linkedWarehouses.some(
                          (link) => link.allow_negative_stock,
                        )
                          ? "flag-on"
                          : "flag-off"
                      }
                    >
                      {linkedWarehouses.some(
                        (link) => link.allow_negative_stock,
                      )
                        ? "[ ANY LINK ]"
                        : "[ OFF ]"}
                    </span>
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

      <EntityPicker
        open={salesUomPickerOpen}
        title="SELECT SALES UNIT OF MEASURE"
        searchLabel="Search sales units of measure"
        searchPlaceholder="SEARCH CODE OR DESCRIPTION"
        caption="Units of measure that can be used as the sales unit."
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
        addedKeys={selectedSalesUomId ? [selectedSalesUomId] : []}
        onSelect={(uom) => {
          setValue("salesUomId", uom.id, { shouldValidate: true });
          setSalesUomPickerOpen(false);
        }}
        onClose={() => setSalesUomPickerOpen(false)}
      />

      <EntityPicker
        open={barcodeUomPickerOpen}
        title="SELECT BARCODE UNIT OF MEASURE"
        searchLabel="Search barcode units of measure"
        searchPlaceholder="SEARCH CODE OR DESCRIPTION"
        caption="Units of measure that can be stamped on a barcode."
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
        addedKeys={barcodeUomId ? [barcodeUomId] : []}
        onSelect={(uom) => {
          setBarcodeUomId(uom.id);
          setBarcodeUomPickerOpen(false);
        }}
        onClose={() => setBarcodeUomPickerOpen(false)}
      />

      <EntityPicker<SupplierOut>
        open={itemSupplierPickerOpen}
        title="SELECT SUPPLIER"
        searchLabel="Search suppliers"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Suppliers that can be linked to this product."
        records={suppliersQuery.data?.data ?? []}
        getKey={(supplier) => supplier.id}
        getSearchText={(supplier) => `${supplier.code} ${supplier.name}`}
        columns={[
          {
            key: "code",
            header: "CODE",
            render: (supplier) => <span className="sku">{supplier.code}</span>,
          },
          {
            key: "name",
            header: "SUPPLIER",
            render: (supplier) => supplier.name,
          },
          {
            key: "status",
            header: "STATUS",
            render: (supplier) =>
              supplier.is_active ? "ACTIVE" : "INACTIVE",
          },
        ]}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? "THE SUPPLIER CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={selectedItemSupplierId ? [selectedItemSupplierId] : []}
        onSelect={(supplier) => {
          setItemSupplierValue("supplierId", supplier.id, {
            shouldValidate: true,
          });
          setItemSupplierPickerOpen(false);
        }}
        onClose={() => setItemSupplierPickerOpen(false)}
      />

      <EntityPicker
        open={pwLocationPickerOpen}
        title="SELECT DEFAULT LOCATION"
        searchLabel="Search locations"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Locations in the linked warehouse that can be the default location."
        records={pwLocationsQuery.data?.data ?? []}
        getKey={(location) => location.id}
        getSearchText={(location) =>
          `${location.code} ${location.name ?? ""}`
        }
        columns={[
          {
            key: "code",
            header: "CODE",
            render: (location) => <span className="sku">{location.code}</span>,
          },
          {
            key: "name",
            header: "LOCATION",
            render: (location) => location.name ?? "—",
          },
          {
            key: "type",
            header: "TYPE",
            render: (location) =>
              location.location_type
                ? location.location_type.replaceAll("_", " ")
                : location.is_virtual
                  ? "VIRTUAL"
                  : "SELLABLE",
          },
        ]}
        loading={pwLocationsQuery.isPending && Boolean(pwEditLink)}
        error={
          pwLocationsQuery.isError
            ? "THE LOCATION CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={pwDefaultLocationId ? [pwDefaultLocationId] : []}
        onSelect={(location) => {
          setPwDefaultLocationId(location.id);
          setPwLocationPickerOpen(false);
        }}
        onClose={() => setPwLocationPickerOpen(false)}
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
