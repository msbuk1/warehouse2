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
import { invalidateSupplierItems } from "@/features/supplier-items/queries";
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
import { sentenceCase } from "@/lib/wording";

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
  /** catalog:supplier-price:edit — changes the agreed price (SIT-07). */
  canEditSupplierPrice?: boolean;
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
  canEditSupplierPrice = false,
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
      supplierPartNumber: "",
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
        ? "Loading…"
        : "";
  const typeDisplay = selectedType
    ? `${selectedType.code} · ${selectedType.name}`
    : product && product.type_id === selectedTypeId
      ? `${product.type_code} · ${product.type_name}`
      : productTypesQuery.isPending
        ? "Loading…"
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
            "The record ETag is not available. Reload the record and try again.",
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
        showToast("Product created. Link warehouses below.");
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
      showToast("Product updated.");
    },
    onError: (error) => {
      if (error instanceof Error && !("status" in error)) {
        setFormError(error.message);
        return;
      }
      if (isConflict(error)) {
        const field = conflictField(error);
        if (field === "sku") {
          const message = apiErrorMessage(error, "The SKU already exists.");
          setError("sku", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "The product changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "The product could not be saved."),
      );
    },
  });

  const linkWarehouse = useMutation({
    mutationFn: (warehouse: WarehouseRecord) => {
      if (!productId) {
        throw new Error("Save the product before linking a warehouse.");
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
      showToast("Product linked to warehouse.");
      setWarehousePickerOpen(false);
    },
    onError: (error) => {
      setFormError(
        apiErrorMessage(error, "The warehouse link could not be saved."),
      );
    },
  });

  const addBarcode = useMutation({
    mutationFn: (values: BarcodeFormValues) => {
      if (!productId) {
        throw new Error("Save the product before adding a barcode.");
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
      showToast("Barcode added.");
      resetBarcode({ barcode: "", uomId: "", isPrimary: false });
      setBarcodeUomId("");
      setBarcodeError(null);
    },
    onError: (error) => {
      setBarcodeError(apiErrorMessage(error, "The barcode could not be added."));
    },
  });

  const removeBarcode = useMutation({
    mutationFn: (barcode: ProductBarcodeRecord) => {
      if (!productId) {
        throw new Error("No product selected.");
      }
      return deleteProductBarcode(productId, barcode.id);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-barcodes"],
      });
      showToast("Barcode removed.");
      setBarcodeError(null);
    },
    onError: (error) => {
      setBarcodeError(
        apiErrorMessage(error, "The barcode could not be removed."),
      );
    },
  });

  const saveItemSupplier = useMutation({
    mutationFn: (values: ItemSupplierFormValues) => {
      if (!productId) {
        throw new Error("Save the product before linking a supplier.");
      }
      const fields = {
        supplier_part_number: values.supplierPartNumber || null,
        lead_time_days: values.leadTimeDays.trim()
          ? Number(values.leadTimeDays)
          : null,
        // Left out without the permission, so the agreed price stays as it is.
        ...(canEditSupplierPrice
          ? { unit_cost: values.unitCost.trim() || null }
          : {}),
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
      invalidateSupplierItems(queryClient);
      showToast(
        editingItemSupplierId ? "Supplier link updated." : "Supplier linked.",
      );
      setEditingItemSupplierId(null);
      setEditingItemSupplierVersion(undefined);
      resetItemSupplier({
        supplierId: "",
        supplierPartNumber: "",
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
        apiErrorMessage(error, "The supplier link could not be saved."),
      );
    },
  });

  const deactivateItemSupplierRow = useMutation({
    mutationFn: (row: ItemSupplierRecord) => {
      if (!productId) {
        throw new Error("No product selected.");
      }
      return deactivateItemSupplier(productId, row.id);
    },
    onSuccess: () => {
      invalidateSupplierItems(queryClient);
      showToast("Supplier link deactivated.");
      setItemSupplierError(null);
    },
    onError: (error) => {
      setItemSupplierError(
        apiErrorMessage(error, "The supplier link could not be deactivated."),
      );
    },
  });

  const saveProductWarehouseSettings = useMutation({
    mutationFn: () => {
      if (!pwEditLink) {
        throw new Error("No warehouse link selected.");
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
      showToast("Warehouse link updated.");
      setPwEditLink(null);
      setPwError(null);
    },
    onError: (error) => {
      setPwError(
        apiErrorMessage(error, "The warehouse link could not be updated."),
      );
    },
  });

  const savePlanningPolicy = useMutation({
    mutationFn: () => {
      if (!pwEditLink || !pwPolicy) {
        throw new Error("No planning policy selected.");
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
      showToast("Planning policy updated.");
      setPwPolicyError(null);
    },
    onError: (error) => {
      if (isStaleVersion(error)) {
        setPwPolicyError(
          apiErrorMessage(
            error,
            "The planning policy changed since this panel was loaded.",
          ),
        );
        return;
      }
      setPwPolicyError(
        apiErrorMessage(error, "The planning policy could not be saved."),
      );
    },
  });

  const handleSavePlanningPolicy = () => {
    setPwPolicyError(null);
    if (!canEditPlanningPolicy) {
      setPwPolicyError("planning:policy:edit is required to change planning values.");
      return;
    }
    const checks: Array<[string, string]> = [
      ["Reorder point", policyDraft.reorderPoint],
      ["Safety stock", policyDraft.safetyStock],
      ["MOQ", policyDraft.moq],
      ["Order multiple", policyDraft.orderMultiple],
    ];
    for (const [label, value] of checks) {
      const isNullable = label === "Reorder point" || label === "Order multiple";
      const trimmed = value.trim();
      if (trimmed === "") {
        if (!isNullable) {
          setPwPolicyError(`${label} is required.`);
          return;
        }
        continue;
      }
      if (!isValidUnsignedDecimal(trimmed, 4)) {
        setPwPolicyError(`${label} must be a number with at most 4 decimals.`);
        return;
      }
    }
    const leadTime = policyDraft.leadTimeDays.trim();
    if (leadTime !== "" && !/^\d+$/.test(leadTime)) {
      setPwPolicyError("Lead time, days, must be a whole number or blank.");
      return;
    }
    savePlanningPolicy.mutate();
  };

  const deactivate = useMutation({
    mutationFn: () => {
      if (!productId) {
        throw new Error("No product selected.");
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
      showToast("Product deactivated. History and stock remain.");
      setDeactivateOpen(false);
      void navigate({ to: "/inventory/products" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The product could not be deactivated."),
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
      setFormError("The unit catalogue requires catalog:uom:view.");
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

  const title = editing ? (product?.sku ?? "Edit product") : "New product";
  const subtitle = editing
    ? `${product?.description ?? "Product master"} · Last updated ${formatStamp(product?.updated_at)}`
    : "Create a product master record";

  const linkColumns: DataTableColumn<ProductWarehouseRecord>[] = [
    {
      key: "warehouse",
      header: "Warehouse",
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
      header: "Negative stock",
      render: (link) =>
        link.allow_negative_stock ? (
          <StatusPill tone="warning">Allowed</StatusPill>
        ) : (
          <StatusPill tone="muted">Blocked</StatusPill>
        ),
    },
    {
      key: "defaultLocation",
      header: "Default location",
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
      header: "Linked",
      render: (link) => formatStamp(link.created_at),
    },
    {
      key: "createdBy",
      header: "By",
      render: (link) => link.created_by,
    },
    {
      key: "actions",
      header: "Action",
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
            Edit
          </button>
        ) : null,
    },
  ];

  const barcodeColumns: DataTableColumn<ProductBarcodeRecord>[] = [
    {
      key: "barcode",
      header: "Barcode",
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
      header: "Primary",
      render: (row) =>
        row.is_primary ? (
          <StatusPill tone="default">Primary</StatusPill>
        ) : (
          "—"
        ),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) =>
        canEdit ? (
          <button
            type="button"
            className="row-action"
            disabled={removeBarcode.isPending}
            onClick={() => removeBarcode.mutate(row)}
          >
            Remove
          </button>
        ) : null,
    },
  ];

  const itemSupplierColumns: DataTableColumn<ItemSupplierRecord>[] = [
    {
      key: "supplier",
      header: "Supplier",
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
      key: "partNumber",
      header: "Supplier part number",
      render: (row) => row.supplier_part_number ?? "—",
    },
    {
      key: "leadTime",
      header: "Lead, days",
      numeric: true,
      render: (row) => (row.lead_time_days === null ? "—" : `${row.lead_time_days}`),
    },
    {
      key: "unitCost",
      header: "Agreed price",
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
      header: "Order multiple",
      numeric: true,
      render: (row) =>
        row.order_multiple === null ? "—" : `${row.order_multiple}`,
    },
    {
      key: "default",
      header: "Default",
      render: (row) =>
        row.is_default ? <StatusPill tone="default">Default</StatusPill> : "—",
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Action",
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
                  supplierPartNumber: row.supplier_part_number ?? "",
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
              Edit
            </button>
          ) : null}
          {canEdit && row.is_active ? (
            <button
              type="button"
              className="row-action"
              disabled={deactivateItemSupplierRow.isPending}
              onClick={() => deactivateItemSupplierRow.mutate(row)}
            >
              Deactivate
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const uomPickerColumns = [
    {
      key: "code",
      header: "Code",
      render: (uom: UomRecord) => <span className="sku">{uom.code}</span>,
    },
    {
      key: "description",
      header: "Description",
      render: (uom: UomRecord) => uom.description,
    },
    {
      key: "precision",
      header: "Precision",
      numeric: true,
      render: (uom: UomRecord) => `${uom.precision} dp`,
    },
    {
      key: "status",
      header: "Status",
      render: (uom: UomRecord) =>
        uom.is_active ? "Active" : "Inactive",
    },
  ];

  const categoryPickerColumns: EntityPickerColumn<ProductCategoryRecord>[] = [
    {
      key: "code",
      header: "Code",
      render: (category) => <span className="sku">{category.code}</span>,
    },
    {
      key: "name",
      header: "Category",
      render: (category) => category.name,
    },
    {
      key: "description",
      header: "Description",
      render: (category) => category.description ?? "—",
    },
    {
      key: "status",
      header: "Status",
      render: (category) => (category.is_active ? "Active" : "Inactive"),
    },
  ];

  const typePickerColumns: EntityPickerColumn<ProductTypeRecord>[] = [
    {
      key: "code",
      header: "Code",
      render: (productType) => <span className="sku">{productType.code}</span>,
    },
    {
      key: "name",
      header: "Type",
      render: (productType) => productType.name,
    },
    {
      key: "refrigeration",
      header: "Refrigeration",
      render: (productType) =>
        productType.requires_refrigeration ? "Yes" : "No",
    },
    {
      key: "status",
      header: "Status",
      render: (productType) => (productType.is_active ? "Active" : "Inactive"),
    },
  ];

  const warehousePickerColumns = [
    {
      key: "code",
      header: "Code",
      render: (warehouse: WarehouseRecord) => (
        <span className="sku">{warehouse.code}</span>
      ),
    },
    {
      key: "name",
      header: "Warehouse",
      render: (warehouse: WarehouseRecord) => warehouse.name,
    },
    {
      key: "status",
      header: "Status",
      render: (warehouse: WarehouseRecord) =>
        warehouse.is_active ? "Active" : "Inactive",
    },
  ];

  if (editing && productQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Edit product"
          subtitle="Loading product master record"
          breadcrumbs={[
            { label: "Inventory" },
            { label: "Products", to: "/inventory/products" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading product</strong>
          Reading the product master.
        </div>
      </>
    );
  }

  if (editing && productQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit product"
          subtitle="The product could not be loaded"
          breadcrumbs={[
            { label: "Inventory" },
            { label: "Products", to: "/inventory/products" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="product-load-error">
          <PanelHead title="Product" id="product-load-error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                productQuery.error,
                "The product could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void productQuery.refetch()}>
                Retry
              </Button>
              <Link className="btn" to="/inventory/products">
                Back to products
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
          { label: "Inventory" },
          { label: "Products", to: "/inventory/products" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/inventory/products">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="product-form"
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="product-read-only">
                Read only · catalog:product:edit required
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
                {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="product-conflict"
              >
                {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    Reload record
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="product-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="product-identity">Identity</h2>
                <span className="panel-meta">Master keys</span>
              </div>
              <div className="form-grid">
                <Field
                  label="SKU"
                  htmlFor="product-sku"
                  required
                  hint="Immutable after first use"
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
                  label="Description"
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
                  label="Category"
                  required
                  value={categoryDisplay}
                  placeholder="Open the record picker"
                  disabled={!canEdit}
                  hint="Required · Used by discount resolution · Codes are immutable once a product uses them."
                  error={
                    errors.categoryId?.message ??
                    (categoriesQuery.isError
                      ? "The category catalogue could not be loaded."
                      : undefined)
                  }
                  onBrowse={() => setCategoryPickerOpen(true)}
                  browseLabel="Browse product categories"
                  testId="product-category-display"
                />
                <LookupField
                  id="product-type"
                  label="Type"
                  required
                  value={typeDisplay}
                  placeholder="Open the record picker"
                  disabled={!canEdit}
                  hint="Required · Used by discount resolution · Refrigeration comes from the type."
                  error={
                    errors.typeId?.message ??
                    (productTypesQuery.isError
                      ? "The product type catalogue could not be loaded."
                      : undefined)
                  }
                  onBrowse={() => setTypePickerOpen(true)}
                  browseLabel="Browse product types"
                  testId="product-type-display"
                />
                <Field
                  label="Active"
                  htmlFor="product-active"
                  hint="Inactive products block new lines"
                >
                  <label className="check-control" htmlFor="product-active">
                    <input
                      id="product-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "On" : "Off"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="product-units">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="product-units">Units &amp; valuation</h2>
                <span className="panel-meta">Decimal quantities</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="product-uom"
                  label="Base unit of measure"
                  required
                  value={
                    selectedUom
                      ? `${selectedUom.code} · ${selectedUom.description}`
                      : canViewUoms && uomsQuery.isPending
                        ? "LOADING ..."
                        : ""
                  }
                  placeholder="Open the record picker"
                  disabled={!canEdit || !canViewUoms}
                  hint={
                    selectedUom
                      ? `Precision ${selectedUom.precision} decimal places`
                      : "Foreign keys are picked, never typed."
                  }
                  error={
                    errors.uomId?.message ??
                    (canViewUoms
                      ? undefined
                      : "The unit catalogue requires catalog:uom:view.")
                  }
                  onBrowse={() => setUomPickerOpen(true)}
                  browseLabel="Browse units of measure"
                  testId="product-uom-display"
                />
                <Field
                  label="Quantity precision"
                  htmlFor="product-precision"
                  hint="Read from the base UOM"
                >
                  <Input
                    id="product-precision"
                    readOnly
                    disabled
                    value={
                      selectedUom ? `${selectedUom.precision} dp` : "—"
                    }
                  />
                </Field>
                <LookupField
                  id="product-sales-uom"
                  label="Sales unit of measure"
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
                  placeholder="No sales UOM"
                  disabled={!canEdit || !canViewUoms}
                  hint="Optional · Requires a conversion together"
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
                  label="Sales UOM conversion"
                  htmlFor="product-sales-uom-conversion"
                  hint="Base units per 1 sales UOM · Required together with the sales UOM · Greater than zero"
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
                  label="VAT code"
                  value={selectedVatCodeId}
                  onChange={(id) =>
                    setValue("vatCodeId", id, { shouldValidate: true })
                  }
                  canViewVatCodes={canViewVatCodes}
                  disabled={!canEdit}
                  placeholder="No VAT code"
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
                  label="Retail price, GBP"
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
                  label="Weighted average cost"
                  htmlFor="product-wac"
                  hint="Calculated at goods receipt"
                >
                  <Input
                    id="product-wac"
                    readOnly
                    disabled
                    value={product?.wac ?? "0.0000"}
                  />
                </Field>
                <Field
                  label="Lead time, days"
                  htmlFor="product-lead"
                  required
                  hint="Greater than zero"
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
                  label="Net weight, kg"
                  htmlFor="product-net-weight"
                  required
                  hint="Per stocking UOM · Up to 3 decimal places"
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
                  label="Gross weight, kg"
                  htmlFor="product-gross-weight"
                  required
                  hint="Per stocking UOM · Greater than or equal to net"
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
                  label="Unit volume, m³"
                  htmlFor="product-volume"
                  required
                  hint="Per stocking UOM · Up to 3 decimal places"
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
                <h2 id="product-tracking">Tracking</h2>
                <span className="panel-meta">Stock identity</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Lot tracking"
                  htmlFor="product-lot"
                  hint="Lot master required for receipts"
                  error={errors.lotTracked?.message}
                >
                  <label className="check-control" htmlFor="product-lot">
                    <input
                      id="product-lot"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("lotTracked")}
                    />
                    <span>{lotTracked ? "Track lot" : "Not lot tracked"}</span>
                  </label>
                </Field>
                <Field
                  label="Lot policy"
                  htmlFor="product-lot-policy"
                  required={lotTracked}
                  hint="Only allowed on a lot-tracked product"
                  error={errors.lotPolicy?.message}
                >
                  <Select
                    id="product-lot-policy"
                    disabled={!canEdit || !lotTracked}
                    {...register("lotPolicy")}
                  >
                    <option value="">None</option>
                    {lotPolicies.map((policy) => (
                      <option key={policy.value} value={policy.value}>
                        {policy.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="Serial tracking"
                  htmlFor="product-serial"
                  hint="One serial per unit · Not with lot tracking"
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
                      {serialTracked ? "Track serials" : "Not serial tracked"}
                    </span>
                  </label>
                </Field>
                <Field
                  label="Expiry tracking"
                  htmlFor="product-expiry"
                  hint="Requires lot tracking · FEFO picks by expiry"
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
                      {expiryTracked ? "Track expiry" : "Not expiry tracked"}
                    </span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="product-warehouses">
              <div className="form-section-head">
                <span className="ordinal">04</span>
                <h2 id="product-warehouses">Warehouses</h2>
                <span className="panel-meta">Planning keys</span>
              </div>
              {!editing ? (
                <div className="panel-body">
                  <div className="empty-state">
                    <strong>Save the product first</strong>
                    Warehouse links become available once the product exists.
                  </div>
                </div>
              ) : !canViewWarehouses ? (
                <div className="panel-body">
                  <div className="empty-state" data-testid="warehouse-link-scope">
                    The warehouse catalogue requires warehouse:warehouse:view.
                  </div>
                </div>
              ) : linksQuery.isPending ? (
                <div className="panel-body">
                  <div className="empty-state">Loading warehouse links…</div>
                </div>
              ) : linksQuery.isError ? (
                <div className="panel-body">
                  <div className="error-state" role="alert">
                    {apiErrorMessage(
                      linksQuery.error,
                      "The warehouse links could not be loaded.",
                    )}
                  </div>
                  <div className="form-actions">
                    <Button onClick={() => void linksQuery.refetch()}>
                      Retry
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
                    emptyTitle="No warehouse links"
                    emptyMessage="Link a warehouse to create the planning key."
                  />
                  <PanelFoot>
                    <span>{linkedWarehouses.length} linked</span>
                    {canEdit ? (
                      <Button
                        disabled={
                          linkWarehouse.isPending ||
                          warehousesQuery.isError
                        }
                        onClick={() => setWarehousePickerOpen(true)}
                      >
                        Link warehouse
                      </Button>
                    ) : null}
                  </PanelFoot>
                  {pwEditLink ? (
                    <div className="panel-body" data-testid="product-warehouse-edit">
                      {pwError ? (
                        <div className="error-state" role="alert">
                          {pwError}
                        </div>
                      ) : null}
                      <div className="form-grid">
                        <Field
                          label="Allow negative stock"
                          htmlFor="pw-allow-negative"
                          hint="This warehouse link only"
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
                            <span>{pwAllowNegative ? "Allowed" : "Blocked"}</span>
                          </label>
                        </Field>
                        <LookupField
                          id="pw-default-location"
                          label="Default location"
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
                          placeholder="No default location"
                          disabled={!canEdit || !canViewWarehouses}
                          hint={`Scoped to ${warehouseNames.get(pwEditLink.warehouse_id)?.code ?? "this warehouse"}`}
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
                          Planning values require planning:policy:view.
                        </div>
                      ) : pwPolicyQuery.isPending ? (
                        <div className="empty-state">
                          Loading planning values…
                        </div>
                      ) : pwPolicyQuery.isError ? (
                        <div className="error-state" role="alert">
                          {apiErrorMessage(
                            pwPolicyQuery.error,
                            "The planning values could not be loaded.",
                          )}
                          <div className="form-actions">
                            <Button onClick={() => void pwPolicyQuery.refetch()}>
                              Retry
                            </Button>
                          </div>
                        </div>
                      ) : pwPolicy ? (
                        <div data-testid="policy-panel">
                          {pwPolicyError ? (
                            <div className="error-state" role="alert" data-testid="policy-error">
                              {pwPolicyError}
                            </div>
                          ) : null}
                          <div className="form-grid">
                            <Field
                              label="Reorder point"
                              htmlFor="pw-reorder-point"
                              hint="Blank = none · In product UOM"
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
                              label="Safety stock"
                              htmlFor="pw-safety-stock"
                              required
                              hint="In product UOM"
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
                              hint="Minimum order quantity"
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
                              label="Order multiple"
                              htmlFor="pw-order-multiple"
                              hint="Blank = none"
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
                              label="Lead time, days"
                              htmlFor="pw-lead-time-days"
                              hint="Blank = none"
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
                              label="Planning method"
                              htmlFor="pw-planning-method"
                              hint="Manual uses the reorder point above"
                            >
                              <SegmentedControl
                                label="Planning method"
                                options={[
                                  { value: "MANUAL", label: "Manual" },
                                  { value: "CALCULATED", label: "Calculated" },
                                ]}
                                value={policyDraft.planningMethod}
                                onChange={(value) =>
                                  patchPolicyDraft({ planningMethod: value as PlanningMethod })
                                }
                              />
                            </Field>
                          </div>
                          <p className="field-hint" data-testid="policy-derived">
                            Effective ROP{" "}
                            {formatQuantity(pwPolicy.effective_reorder_point)} ·
                            actual lead time{" "}
                            {formatQuantity(pwPolicy.actual_lead_time_days)}
                          </p>
                          <span data-testid="policy-rop-flags">
                            {pwPolicy.rop_flags.map((flag) => (
                              <StatusPill key={flag} tone="warning">
                                {flag}
                              </StatusPill>
                            ))}
                            {pwPolicy.is_incomplete ? (
                              <StatusPill tone="muted">Incomplete</StatusPill>
                            ) : null}
                          </span>
                          {!canEditPlanningPolicy ? (
                            <span className="cell-sub" data-testid="policy-read-only-hint">
                              Read only · planning:policy:edit required to change
                              planning values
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
                            ? "Saving…"
                            : "Save link"}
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
                            ? "Saving…"
                            : "Save planning"}
                        </Button>
                        <Button
                          type="button"
                          onClick={() => setPwEditLink(null)}
                        >
                          Cancel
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
                <h2 id="product-barcodes">Barcodes</h2>
                <span className="panel-meta">Lookup keys</span>
              </div>
              {!editing ? (
                <div className="panel-body">
                  <div className="empty-state">
                    <strong>Save the product first</strong>
                    Barcodes become available once the product exists.
                  </div>
                </div>
              ) : barcodesQuery.isPending ? (
                <div className="panel-body">
                  <div className="empty-state">Loading barcodes…</div>
                </div>
              ) : barcodesQuery.isError ? (
                <div className="panel-body">
                  <div className="error-state" role="alert">
                    {apiErrorMessage(
                      barcodesQuery.error,
                      "The barcodes could not be loaded.",
                    )}
                  </div>
                  <div className="form-actions">
                    <Button onClick={() => void barcodesQuery.refetch()}>
                      Retry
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
                    emptyTitle="No barcodes"
                    emptyMessage="Add a barcode so scanning resolves to this product."
                  />
                  {barcodeError ? (
                    <div className="panel-body">
                      <div className="error-state" role="alert">
                        {barcodeError}
                      </div>
                    </div>
                  ) : null}
                  {canEdit ? (
                    // Not a <form>: this section lives inside the product form,
                    // and a nested form's submit would drive the outer form.
                    <div>
                      <div className="form-grid">
                        <Field
                          label="Barcode"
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
                          label="Barcode UOM"
                          value={
                            barcodeUom
                              ? `${barcodeUom.code} · ${barcodeUom.description}`
                              : barcodeUomId || ""
                          }
                          placeholder="No UOM"
                          disabled={!canViewUoms || addBarcode.isPending}
                          hint={
                            canViewUoms
                              ? "Optional · The unit this barcode is scanned in"
                              : "The unit catalogue requires catalog:uom:view."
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
                          label="Primary barcode"
                          htmlFor="product-barcode-primary"
                          hint="The default scan code for this product"
                        >
                          <label className="check-control" htmlFor="product-barcode-primary">
                            <input
                              id="product-barcode-primary"
                              type="checkbox"
                              disabled={addBarcode.isPending}
                              {...registerBarcode("isPrimary")}
                            />
                            <span>Primary</span>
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
                          {addBarcode.isPending ? "Adding…" : "Add barcode"}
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
                <h2 id="product-item-suppliers">Suppliers</h2>
                <span className="panel-meta">Default {defaultSupplierLabel !== "—" ? `· ${defaultSupplierLabel}` : ""}</span>
              </div>
              {!editing ? (
                <div className="panel-body">
                  <div className="empty-state">
                    <strong>Save the product first</strong>
                    Supplier links become available once the product exists.
                  </div>
                </div>
              ) : !canViewSuppliers ? (
                <div className="panel-body">
                  <div className="empty-state" data-testid="item-supplier-scope">
                    The supplier catalogue requires partners:supplier:view.
                  </div>
                </div>
              ) : itemSuppliersQuery.isPending ? (
                <div className="panel-body">
                  <div className="empty-state">Loading supplier links…</div>
                </div>
              ) : itemSuppliersQuery.isError ? (
                <div className="panel-body">
                  <div className="error-state" role="alert">
                    {apiErrorMessage(
                      itemSuppliersQuery.error,
                      "The supplier links could not be loaded.",
                    )}
                  </div>
                  <div className="form-actions">
                    <Button onClick={() => void itemSuppliersQuery.refetch()}>
                      Retry
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <DataTable
                    columns={itemSupplierColumns}
                    rows={itemSuppliersQuery.data?.data ?? []}
                    getRowKey={(row) => row.id}
                    caption="Suppliers linked to this product, with part number, lead time, agreed price, minimum order quantity, order multiple and default flag."
                    emptyTitle="No supplier links"
                    emptyMessage="Link a supplier to record its part number, lead time and price."
                  />
                  {itemSupplierError ? (
                    <div className="panel-body">
                      <div className="error-state" role="alert">
                        {itemSupplierError}
                      </div>
                    </div>
                  ) : null}
                  {canEdit ? (
                    // Not a <form> for the same nested-form reason as barcodes.
                    <div>
                      <div className="form-grid">
                        <LookupField
                          id="item-supplier-supplier"
                          label="Supplier"
                          required
                          value={
                            selectedItemSupplier
                              ? `${selectedItemSupplier.code} · ${selectedItemSupplier.name}`
                              : selectedItemSupplierId || ""
                          }
                          placeholder="Open the record picker"
                          disabled={saveItemSupplier.isPending}
                          hint="Foreign keys are picked, never typed."
                          error={itemSupplierErrors.supplierId?.message}
                          onBrowse={() => setItemSupplierPickerOpen(true)}
                          browseLabel="Browse suppliers"
                          testId="item-supplier-display"
                        />
                        <Field
                          label="Supplier part number"
                          htmlFor="item-supplier-part-number"
                          hint="Optional · The supplier's own code for this product"
                          error={itemSupplierErrors.supplierPartNumber?.message}
                        >
                          <Input
                            id="item-supplier-part-number"
                            autoComplete="off"
                            disabled={saveItemSupplier.isPending}
                            {...registerItemSupplier("supplierPartNumber")}
                          />
                        </Field>
                        <Field
                          label="Lead time, days"
                          htmlFor="item-supplier-lead"
                          hint="Optional · Whole days"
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
                          label="Agreed price, GBP"
                          htmlFor="item-supplier-cost"
                          hint={
                            canEditSupplierPrice
                              ? "Optional · Excluding VAT, up to 4 decimal places"
                              : "Read only · catalog:supplier-price:edit required"
                          }
                          error={itemSupplierErrors.unitCost?.message}
                        >
                          <Input
                            id="item-supplier-cost"
                            inputMode="decimal"
                            autoComplete="off"
                            readOnly={!canEditSupplierPrice}
                            disabled={saveItemSupplier.isPending}
                            {...registerItemSupplier("unitCost")}
                          />
                        </Field>
                        <Field
                          label="MOQ"
                          htmlFor="item-supplier-moq"
                          hint="Optional · Minimum order quantity · Decimal string"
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
                          label="Order multiple"
                          htmlFor="item-supplier-multiple"
                          hint="Optional · Order in multiples of · Greater than zero"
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
                          label="Default supplier"
                          htmlFor="item-supplier-default"
                          hint="At most one default per product"
                        >
                          <label className="check-control" htmlFor="item-supplier-default">
                            <input
                              id="item-supplier-default"
                              type="checkbox"
                              disabled={saveItemSupplier.isPending}
                              {...registerItemSupplier("isDefault")}
                            />
                            <span>Default</span>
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
                            ? "Saving…"
                            : editingItemSupplierId
                              ? "Save supplier link"
                              : "Add supplier"}
                        </Button>
                        {editingItemSupplierId ? (
                          <Button
                            type="button"
                            onClick={() => {
                              setEditingItemSupplierId(null);
                              setEditingItemSupplierVersion(undefined);
                              resetItemSupplier({
                                supplierId: "",
                                supplierPartNumber: "",
                                leadTimeDays: "",
                                unitCost: "",
                                moq: "",
                                orderMultiple: "",
                                isDefault: false,
                              });
                            }}
                          >
                            Cancel edit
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
                title="Status"
                id="product-status-title"
                meta="Master data"
              />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "Active" : "Inactive"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>SKU</dt>
                    <dd>{product?.sku ?? "New"}</dd>
                  </div>
                  <div className="kv">
                    <dt>Base UOM</dt>
                    <dd>{selectedUom?.code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>Category</dt>
                    <dd>{categoryDisplay || "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>Type</dt>
                    <dd>{typeDisplay || "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>Default supplier</dt>
                    <dd data-testid="product-default-supplier">
                      {defaultSupplierLabel}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>Created</dt>
                    <dd>{formatStamp(product?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>Updated</dt>
                    <dd>{formatStamp(product?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            <Panel aria-labelledby="product-flags-title">
              <PanelHead
                title="Flags"
                id="product-flags-title"
                meta="Tracking"
              />
              <PanelBody>
                <ul className="flag-list">
                  <li>
                    <span>Lot / lot policy</span>
                    <span className={lotTracked ? "flag-on" : "flag-off"}>
                      {lotTracked
                        ? `${lotPolicy || "FEFO"}`
                        : "Off"}
                    </span>
                  </li>
                  <li>
                    <span>Serial</span>
                    <span className={serialTracked ? "flag-on" : "flag-off"}>
                      {serialTracked ? "On" : "Off"}
                    </span>
                  </li>
                  <li>
                    <span>Expiry</span>
                    <span className={expiryTracked ? "flag-on" : "flag-off"}>
                      {expiryTracked ? "On" : "Off"}
                    </span>
                  </li>
                  <li>
                    <span>Negative stock</span>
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
                        ? "Any link"
                        : "Off"}
                    </span>
                  </li>
                </ul>
              </PanelBody>
            </Panel>

            {editing && canEdit && product?.is_active ? (
              <Panel aria-labelledby="product-danger-title">
                <PanelHead
                  title="Danger zone"
                  id="product-danger-title"
                  meta="Audited"
                />
                <div className="danger-zone">
                  <p>
                    Deactivation blocks new PO and SO lines. Stock and history
                    remain.
                  </p>
                  <Button
                    variant="danger"
                    className="btn-block"
                    onClick={() => {
                      setDeactivateError(null);
                      setDeactivateOpen(true);
                    }}
                  >
                    Deactivate
                  </Button>
                </div>
              </Panel>
            ) : null}
          </aside>
        </div>
      </form>

      <EntityPicker
        open={uomPickerOpen}
        title="Select unit of measure"
        searchLabel="Search units of measure"
        searchPlaceholder="Search code or description"
        caption="Units of measure with code, description, precision and status."
        records={uomsQuery.data?.data ?? []}
        getKey={(uom) => uom.id}
        getSearchText={(uom) => `${uom.code} ${uom.description}`}
        columns={uomPickerColumns}
        loading={uomsQuery.isPending}
        error={
          uomsQuery.isError
            ? "The unit catalogue could not be loaded."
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
        title="Select product category"
        searchLabel="Search product categories"
        searchPlaceholder="Search code, name or description"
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
            ? "The category catalogue could not be loaded."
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
        title="Select product type"
        searchLabel="Search product types"
        searchPlaceholder="Search code or name"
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
            ? "The product type catalogue could not be loaded."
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
        title="Select warehouse"
        searchLabel="Search warehouses"
        searchPlaceholder="Search code or name"
        caption="Warehouses that can be linked to this product."
        records={availableWarehouses}
        getKey={(warehouse) => warehouse.id}
        getSearchText={(warehouse) => `${warehouse.code} ${warehouse.name}`}
        columns={warehousePickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? "The warehouse catalogue could not be loaded."
            : undefined
        }
        emptyMessage={
          (warehousesQuery.data?.data.length ?? 0) > 0
            ? "All warehouses are linked"
            : "No matches"
        }
        onSelect={(warehouse) => linkWarehouse.mutate(warehouse)}
        onClose={() => setWarehousePickerOpen(false)}
      />

      <EntityPicker
        open={salesUomPickerOpen}
        title="Select sales unit of measure"
        searchLabel="Search sales units of measure"
        searchPlaceholder="Search code or description"
        caption="Units of measure that can be used as the sales unit."
        records={uomsQuery.data?.data ?? []}
        getKey={(uom) => uom.id}
        getSearchText={(uom) => `${uom.code} ${uom.description}`}
        columns={uomPickerColumns}
        loading={uomsQuery.isPending}
        error={
          uomsQuery.isError
            ? "The unit catalogue could not be loaded."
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
        title="Select barcode unit of measure"
        searchLabel="Search barcode units of measure"
        searchPlaceholder="Search code or description"
        caption="Units of measure that can be stamped on a barcode."
        records={uomsQuery.data?.data ?? []}
        getKey={(uom) => uom.id}
        getSearchText={(uom) => `${uom.code} ${uom.description}`}
        columns={uomPickerColumns}
        loading={uomsQuery.isPending}
        error={
          uomsQuery.isError
            ? "The unit catalogue could not be loaded."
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
        title="Select supplier"
        searchLabel="Search suppliers"
        searchPlaceholder="Search code or name"
        caption="Suppliers that can be linked to this product."
        records={suppliersQuery.data?.data ?? []}
        getKey={(supplier) => supplier.id}
        getSearchText={(supplier) => `${supplier.code} ${supplier.name}`}
        columns={[
          {
            key: "code",
            header: "Code",
            render: (supplier) => <span className="sku">{supplier.code}</span>,
          },
          {
            key: "name",
            header: "Supplier",
            render: (supplier) => supplier.name,
          },
          {
            key: "status",
            header: "Status",
            render: (supplier) =>
              supplier.is_active ? "Active" : "Inactive",
          },
        ]}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError
            ? "The supplier catalogue could not be loaded."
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
        title="Select default location"
        searchLabel="Search locations"
        searchPlaceholder="Search code or name"
        caption="Locations in the linked warehouse that can be the default location."
        records={pwLocationsQuery.data?.data ?? []}
        getKey={(location) => location.id}
        getSearchText={(location) =>
          `${location.code} ${location.name ?? ""}`
        }
        columns={[
          {
            key: "code",
            header: "Code",
            render: (location) => <span className="sku">{location.code}</span>,
          },
          {
            key: "name",
            header: "Location",
            render: (location) => location.name ?? "—",
          },
          {
            key: "type",
            header: "Type",
            render: (location) =>
              location.location_type
                ? sentenceCase(location.location_type)
                : location.is_virtual
                  ? "Virtual"
                  : "Sellable",
          },
        ]}
        loading={pwLocationsQuery.isPending && Boolean(pwEditLink)}
        error={
          pwLocationsQuery.isError
            ? "The location catalogue could not be loaded."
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
        title="Deactivate product"
        description={
          product
            ? `${product.sku} · ${product.description}. Stock and history remain.`
            : undefined
        }
        confirmLabel="Deactivate"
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
