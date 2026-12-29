import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { z } from "zod";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { productsQueryOptions } from "@/features/master-data/queries";
import { itemSupplierSchema } from "@/features/master-data/schemas";
import { conflictField, isConflict } from "@/features/partners/errors";
import {
  cleanIncoterm,
  incotermOf,
  NO_INCOTERM,
} from "@/features/partners/incoterm";
import { IncotermFields } from "@/features/partners/incoterm-fields";
import {
  supplierQueryOptions,
  suppliersQueryOptions,
} from "@/features/partners/queries";
import { incotermSchema } from "@/features/partners/schemas";
import { formatApiErrorMessage } from "@/lib/api/client";
import { t } from "@/lib/labels";
import {
  createSupplierItem,
  updateSupplierItem,
  type SupplierItemOut,
} from "./api";
import { invalidateSupplierItems, supplierItemQueryOptions } from "./queries";

export interface SupplierItemFormPageProps {
  supplierItemId?: string;
  /** Preset when the form is opened from a supplier. */
  initialSupplierId?: string;
  /** catalog:product:edit */
  canEdit: boolean;
  /** catalog:supplier-price:edit (SIT-07) */
  canEditPrice: boolean;
  /** partners:supplier:view */
  canViewSuppliers: boolean;
}

const schema = itemSupplierSchema.extend({
  productId: z.string().min(1, t("common.product-is-required", "Product is required.")),
  isActive: z.boolean(),
  incoterm: incotermSchema,
});

type FormValues = z.infer<typeof schema>;

const PICKER_SIZE = 50;
const LIST_PATH = "/master-data/supplier-items" as const;

function toFormValues(item: SupplierItemOut): FormValues {
  return {
    productId: item.product_id,
    supplierId: item.supplier_id,
    supplierPartNumber: item.supplier_part_number ?? "",
    leadTimeDays: item.lead_time_days === null ? "" : String(item.lead_time_days),
    unitCost: item.unit_cost ?? "",
    moq: item.moq ?? "",
    orderMultiple: item.order_multiple ?? "",
    incoterm: incotermOf(item),
    isDefault: item.is_default,
    isActive: item.is_active,
  };
}

function capNote(shown: number, total: number | undefined): string | undefined {
  return total !== undefined && total > shown
    ? t(
      "supplier-items.showing-the-first-shown-of-total-search",
      "Showing the first {shown} of {total}. Search to narrow the list.",
      { shown, total },
    )
    : undefined;
}

export function SupplierItemFormPage({
  supplierItemId,
  initialSupplierId = "",
  canEdit,
  canEditPrice,
  canViewSuppliers,
}: SupplierItemFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = supplierItemId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [picker, setPicker] = useState<"supplier" | "product" | null>(null);
  const [pickerSearch, setPickerSearch] = useState("");
  const [chosenSupplier, setChosenSupplier] = useState<string | null>(null);
  const [chosenProduct, setChosenProduct] = useState<string | null>(null);

  const itemQuery = useQuery(supplierItemQueryOptions(supplierItemId ?? ""));
  const item = itemQuery.data?.data;
  const initialSupplierQuery = useQuery({
    ...supplierQueryOptions(initialSupplierId),
    enabled: !editing && canViewSuppliers && initialSupplierId !== "",
  });
  const initialSupplier = initialSupplierQuery.data?.data;
  const pickerParams = {
    pageSize: PICKER_SIZE,
    search: pickerSearch.trim() || undefined,
    isActive: true,
  };
  const suppliersQuery = useQuery({
    ...suppliersQueryOptions(pickerParams),
    enabled: picker === "supplier" && canViewSuppliers,
    placeholderData: keepPreviousData,
  });
  const productsQuery = useQuery({
    ...productsQueryOptions(pickerParams),
    enabled: picker === "product",
    placeholderData: keepPreviousData,
  });

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      productId: "",
      supplierId: initialSupplierId,
      supplierPartNumber: "",
      leadTimeDays: "",
      unitCost: "",
      moq: "",
      orderMultiple: "",
      incoterm: NO_INCOTERM,
      isDefault: false,
      isActive: true,
    },
  });
  const [supplierId, productId, isActive, incoterm] = useWatch({
    control,
    name: ["supplierId", "productId", "isActive", "incoterm"],
  });

  useEffect(() => {
    if (item) {
      reset(toFormValues(item));
    }
  }, [reset, item]);

  const save = useMutation({
    mutationFn: async (values: FormValues): Promise<SupplierItemOut> => {
      const fields = {
        supplier_part_number: values.supplierPartNumber || null,
        lead_time_days: values.leadTimeDays.trim()
          ? Number(values.leadTimeDays)
          : null,
        moq: values.moq.trim() || null,
        order_multiple: values.orderMultiple.trim() || null,
        is_default: values.isDefault,
        // The list can't be read without the permission, so the terms stay as they are.
        ...(canViewSuppliers ? cleanIncoterm(values.incoterm) : {}),
        // Left out without the permission, so the agreed price stays as it is.
        ...(canEditPrice ? { unit_cost: values.unitCost.trim() || null } : {}),
      };
      if (!supplierItemId) {
        return createSupplierItem({
          product_id: values.productId,
          supplier_id: values.supplierId,
          ...fields,
        });
      }
      const etag = itemQuery.data?.etag;
      if (!etag) {
        throw new Error(t("supplier-items.reload-the-record-and-try-again", "Reload the record and try again."));
      }
      const saved = await updateSupplierItem(
        supplierItemId,
        { ...fields, is_active: values.isActive },
        etag,
      );
      return saved.data;
    },
    onSuccess: (saved) => {
      invalidateSupplierItems(queryClient);
      const repeats = saved.repeated_part_number_skus;
      showToast(
        repeats.length > 0
          ? t(
            "supplier-items.supplier-item-saved-part-number-also-used",
            "Supplier item saved. Part number also used on {repeats}.",
            { repeats: repeats.join(", ") },
          )
          : t("supplier-items.supplier-item-saved", "Supplier item saved."),
      );
      // A repeated part number is worth a second look, so stay on the record.
      void (repeats.length > 0
        ? navigate({
            to: "/master-data/supplier-items/$supplierItemId",
            params: { supplierItemId: saved.id },
          })
        : navigate({ to: LIST_PATH }));
    },
    onError: (error) => {
      const message = formatApiErrorMessage(
        error,
        t(
          "supplier-items.the-supplier-item-could-not-be-saved",
          "The supplier item could not be saved.",
        ),
      );
      if (editing && isConflict(error) && conflictField(error) === null) {
        setConflictError(message);
        return;
      }
      if (isConflict(error)) {
        setError("supplierId", { type: "server", message });
      }
      setFormError(message);
    },
  });

  const reloadRecord = async () => {
    const result = await itemQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing
    ? item
      ? `${item.supplier_code} · ${item.product_sku}`
      : t("supplier-items.supplier-item", "Supplier item")
    : t("supplier-items.new-supplier-item", "New supplier item");
  const breadcrumbs = [
    { label: t("common.master-data-2", "Master data") },
    { label: t("supplier-items.supplier-items", "Supplier items"), to: LIST_PATH },
    { label: editing ? t("common.edit", "Edit") : t("common.new", "New") },
  ];

  if (editing && !item) {
    return (
      <>
        <PageHeader
          title={title}
          subtitle={
            itemQuery.isError
              ? t(
                "supplier-items.the-supplier-item-could-not-be-loaded",
                "The supplier item could not be loaded",
              )
              : t("supplier-items.loading-supplier-item", "Loading supplier item")
          }
          breadcrumbs={breadcrumbs}
        />
        {itemQuery.isError ? (
          <Panel aria-labelledby="supplier-item-load-error">
            <PanelHead
              title={t("supplier-items.supplier-item", "Supplier item")}
              id="supplier-item-load-error"
              meta={t("common.error", "Error")}
            />
            <PanelBody>
              <div className="error-state" role="alert">
                {formatApiErrorMessage(
                  itemQuery.error,
                  t(
                    "supplier-items.the-supplier-item-could-not-be-loaded-2",
                    "The supplier item could not be loaded.",
                  ),
                )}
              </div>
              <div className="form-actions">
                <Button onClick={() => void itemQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
                <Link className="btn" to={LIST_PATH}>
                  {t("supplier-items.back-to-supplier-items", "Back to supplier items")}
                </Link>
              </div>
            </PanelBody>
          </Panel>
        ) : (
          <div className="empty-state">
            <strong>{t("supplier-items.loading-supplier-item", "Loading supplier item")}</strong>
            {t("supplier-items.reading-the-supplier-item", "Reading the supplier item.")}
          </div>
        )}
      </>
    );
  }

  const supplierLabel = item
    ? `${item.supplier_code} · ${item.supplier_name}`
    : (chosenSupplier ??
      (initialSupplier
        ? `${initialSupplier.code} · ${initialSupplier.name}`
        : supplierId));
  const productLabel = item
    ? `${item.product_sku} · ${item.product_description}`
    : (chosenProduct ?? productId);
  const repeatedSkus = item?.repeated_part_number_skus ?? [];
  const locked = !canEdit || save.isPending;

  const closePicker = () => {
    setPicker(null);
    setPickerSearch("");
  };

  return (
    <>
      <PageHeader
        title={title}
        subtitle={
          item
            ? `${item.supplier_name} · ${item.product_description}`
            : t(
              "supplier-items.record-how-a-supplier-sells-one-of",
              "Record how a supplier sells one of our products",
            )
        }
        breadcrumbs={breadcrumbs}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to={LIST_PATH}>
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="supplier-item-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="supplier-item-read-only">
                {t(
                  "supplier-items.read-only-catalog-product-edit-required",
                  "Read only · catalog:product:edit required",
                )}
              </span>
            )}
          </>
        }
      />
      <form
        id="supplier-item-form"
        noValidate
        onSubmit={handleSubmit((values) => {
          setFormError(null);
          setConflictError(null);
          if (canEdit) {
            save.mutate(values);
          }
        })}
      >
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
                data-testid="supplier-item-conflict"
              >
                {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    {t("common.reload-record", "Reload record")}
                  </Button>
                </div>
              </div>
            ) : null}

            <section
              className="form-section"
              aria-labelledby="supplier-item-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="supplier-item-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("supplier-items.supplier-and-product", "Supplier and product")}</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="supplier-item-supplier"
                  label={t("common.supplier", "Supplier")}
                  required
                  value={supplierLabel}
                  disabled={locked || editing || !canViewSuppliers}
                  hint={
                    editing
                      ? t("supplier-items.fixed-once-created", "Fixed once created")
                      : canViewSuppliers
                        ? undefined
                        : t(
                          "supplier-items.choosing-a-supplier-requires-partners-supplier-view",
                          "Choosing a supplier requires partners:supplier:view.",
                        )
                  }
                  error={errors.supplierId?.message}
                  onBrowse={() => setPicker("supplier")}
                  browseLabel={t("common.browse-suppliers", "Browse suppliers")}
                  testId="supplier-item-supplier"
                />
                <LookupField
                  id="supplier-item-product"
                  label={t("common.product", "Product")}
                  required
                  value={productLabel}
                  disabled={locked || editing}
                  hint={editing ? t("supplier-items.fixed-once-created", "Fixed once created") : undefined}
                  error={errors.productId?.message}
                  onBrowse={() => setPicker("product")}
                  browseLabel={t("common.browse-products", "Browse products")}
                  testId="supplier-item-product"
                />
                <Field
                  label={t("supplier-items.supplier-part-number", "Supplier part number")}
                  htmlFor="supplier-item-part-number"
                  hint={t(
                    "supplier-items.optional-the-suppliers-own-code-for-this",
                    "Optional · The supplier's own code for this product",
                  )}
                  error={errors.supplierPartNumber?.message}
                >
                  <Input
                    id="supplier-item-part-number"
                    autoComplete="off"
                    disabled={locked}
                    {...register("supplierPartNumber")}
                  />
                </Field>
              </div>
              {repeatedSkus.length > 0 ? (
                <div className="panel-body">
                  <p
                    className="doc-summary-note"
                    role="status"
                    data-testid="repeated-part-number"
                  >
                    {t(
                      "supplier-items.check-the-part-number-this-supplier-also",
                      "Check the part number: this supplier also has it on {repeatedSkus}.",
                      { repeatedSkus: repeatedSkus.join(", ") },
                    )}
                  </p>
                </div>
              ) : null}
            </section>

            <section
              className="form-section"
              aria-labelledby="supplier-item-terms"
            >
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="supplier-item-terms">{t("supplier-items.price-and-ordering", "Price and ordering")}</h2>
                <span className="panel-meta">{t("supplier-items.leave-blank-to-use-the-general-value", "Leave blank to use the general value")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("supplier-items.agreed-price", "Agreed price")}
                  htmlFor="supplier-item-price"
                  hint={
                    canEditPrice
                      ? t(
                        "supplier-items.optional-excluding-vat-up-to-4-decimal",
                        "Optional · Excluding VAT, up to 4 decimal places",
                      )
                      : t(
                        "supplier-items.read-only-catalog-supplier-price-edit-required",
                        "Read only · catalog:supplier-price:edit required",
                      )
                  }
                  error={errors.unitCost?.message}
                >
                  <Input
                    id="supplier-item-price"
                    inputMode="decimal"
                    autoComplete="off"
                    readOnly={!canEditPrice}
                    disabled={locked}
                    {...register("unitCost")}
                  />
                </Field>
                <Field
                  label={t("common.currency", "Currency")}
                  htmlFor="supplier-item-currency"
                  hint={t("supplier-items.always-gbp-for-now", "Always GBP for now")}
                >
                  <Input
                    id="supplier-item-currency"
                    value={item?.currency_code ?? "GBP"}
                    disabled
                    readOnly
                  />
                </Field>
                <Field
                  label={t("common.lead-time-days", "Lead time, days")}
                  htmlFor="supplier-item-lead"
                  hint={t("supplier-items.optional-whole-days", "Optional · Whole days")}
                  error={errors.leadTimeDays?.message}
                >
                  <Input
                    id="supplier-item-lead"
                    type="number"
                    min={0}
                    step={1}
                    disabled={locked}
                    {...register("leadTimeDays")}
                  />
                </Field>
                <Field
                  label={t("supplier-items.minimum-order-quantity", "Minimum order quantity")}
                  htmlFor="supplier-item-moq"
                  hint={t("common.optional", "Optional")}
                  error={errors.moq?.message}
                >
                  <Input
                    id="supplier-item-moq"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={locked}
                    {...register("moq")}
                  />
                </Field>
                <Field
                  label={t("common.order-multiple", "Order multiple")}
                  htmlFor="supplier-item-multiple"
                  hint={t("supplier-items.optional-order-in-multiples-of", "Optional · Order in multiples of")}
                  error={errors.orderMultiple?.message}
                >
                  <Input
                    id="supplier-item-multiple"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={locked}
                    {...register("orderMultiple")}
                  />
                </Field>
                <Field
                  label={t("supplier-items.default-supplier", "Default supplier")}
                  htmlFor="supplier-item-default"
                  hint={t("supplier-items.at-most-one-default-for-each-product", "At most one default for each product")}
                >
                  <label className="check-control" htmlFor="supplier-item-default">
                    <input
                      id="supplier-item-default"
                      type="checkbox"
                      disabled={locked}
                      {...register("isDefault")}
                    />
                    <span>{t("common.default", "Default")}</span>
                  </label>
                </Field>
                <IncotermFields
                  idPrefix="supplier-item"
                  value={incoterm}
                  onChange={(next) =>
                    setValue("incoterm", next, { shouldDirty: true })
                  }
                  canView={canViewSuppliers}
                  disabled={locked}
                  hint={t(
                    "supplier-items.optional-blank-uses-the-suppliers-own-terms",
                    "Optional · Blank uses the supplier's own terms",
                  )}
                />
              </div>
            </section>
          </div>

          <aside className="rail" aria-label={t("supplier-items.supplier-item-record-rail", "Supplier item record rail")}>
            <Panel aria-labelledby="supplier-item-status-title">
              <PanelHead
                title={t("common.status", "Status")}
                id="supplier-item-status-title"
                meta={t("common.master-data-2", "Master data")}
              />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                {editing ? (
                  <label className="check-control" htmlFor="supplier-item-active">
                    <input
                      id="supplier-item-active"
                      type="checkbox"
                      disabled={locked}
                      {...register("isActive")}
                    />
                    <span>{t("common.active", "Active")}</span>
                  </label>
                ) : null}
              </PanelBody>
            </Panel>
          </aside>
        </div>
      </form>

      <EntityPicker
        open={picker === "supplier"}
        title={t("common.select-supplier", "Select supplier")}
        searchLabel={t("common.search-suppliers", "Search suppliers")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("supplier-items.active-suppliers-with-code-and-name", "Active suppliers with code and name.")}
        records={suppliersQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={[
          {
            key: "code",
            header: t("common.code", "Code"),
            render: (row) => <span className="sku">{row.code}</span>,
          },
          { key: "name", header: t("common.name", "Name"), render: (row) => row.name },
        ]}
        onSearchChange={setPickerSearch}
        capNote={capNote(PICKER_SIZE, suppliersQuery.data?.pagination.total)}
        loading={suppliersQuery.isPending}
        error={
          suppliersQuery.isError ? t("supplier-items.the-suppliers-could-not-be-loaded", "The suppliers could not be loaded.") : undefined
        }
        addedKeys={supplierId ? [supplierId] : []}
        onSelect={(row) => {
          setValue("supplierId", row.id, {
            shouldDirty: true,
            shouldValidate: true,
          });
          setChosenSupplier(`${row.code} · ${row.name}`);
          closePicker();
        }}
        onClose={closePicker}
      />
      <EntityPicker
        open={picker === "product"}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t(
          "supplier-items.active-products-with-sku-and-description",
          "Active products with SKU and description.",
        )}
        records={productsQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={[
          {
            key: "sku",
            header: t("common.sku", "SKU"),
            render: (row) => <span className="sku">{row.sku}</span>,
          },
          {
            key: "description",
            header: t("common.description", "Description"),
            render: (row) => row.description,
          },
        ]}
        onSearchChange={setPickerSearch}
        capNote={capNote(PICKER_SIZE, productsQuery.data?.pagination.total)}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError ? t("supplier-items.the-products-could-not-be-loaded", "The products could not be loaded.") : undefined
        }
        addedKeys={productId ? [productId] : []}
        onSelect={(row) => {
          setValue("productId", row.id, {
            shouldDirty: true,
            shouldValidate: true,
          });
          setChosenProduct(`${row.sku} · ${row.description}`);
          closePicker();
        }}
        onClose={closePicker}
      />
    </>
  );
}
