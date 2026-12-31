import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  productCategoriesQueryOptions,
  productTypesQueryOptions,
  productsQueryOptions,
} from "@/features/master-data/queries";
import { t } from "@/lib/labels";
import {
  createDiscount,
  deactivateDiscount,
  discountTargetLabel,
  namedLabel,
  scopeLabel,
  updateDiscount,
  type DiscountOut,
  type DiscountScopeType,
} from "./api";
import { apiErrorMessage, isConflict } from "./errors";
import {
  categoryLabel,
  categoryPickerColumns,
  productLabel,
  productPickerColumns,
  productTypeLabel,
  productTypePickerColumns,
} from "./picker-columns";
import { discountQueryOptions } from "./queries";
import { discountSchema, type DiscountFormValues } from "./schemas";

export interface DiscountFormPageProps {
  discountId?: string;
  canEdit: boolean;
}

const EMPTY_VALUES: DiscountFormValues = {
  scopeType: "PRODUCT",
  productId: "",
  productDisplay: "",
  productTypeCode: "",
  productTypeDisplay: "",
  categoryCode: "",
  categoryDisplay: "",
  discountPct: "",
  validFrom: "",
  validTo: "",
  isActive: true,
};

function toFormValues(row: DiscountOut): DiscountFormValues {
  return {
    scopeType: row.scope_type,
    productId: row.product_id ?? "",
    productDisplay:
      row.scope_type === "PRODUCT"
        ? namedLabel(row.product_code, row.product_name, "")
        : "",
    productTypeCode: row.product_type_code ?? "",
    productTypeDisplay:
      row.scope_type === "TYPE" ? (row.product_type_name ?? "") : "",
    categoryCode: row.category_code ?? "",
    categoryDisplay:
      row.scope_type === "CATEGORY" ? (row.category_name ?? "") : "",
    discountPct: row.discount_pct,
    validFrom: row.valid_from ?? "",
    validTo: row.valid_to ?? "",
    isActive: row.is_active,
  };
}

export function DiscountFormPage({
  discountId,
  canEdit,
}: DiscountFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = discountId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const discountQuery = useQuery({
    ...discountQueryOptions(discountId ?? ""),
    enabled: editing,
  });
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));
  const typesQuery = useQuery(productTypesQueryOptions({ pageSize: 100 }));
  const categoriesQuery = useQuery(
    productCategoriesQueryOptions({ pageSize: 100 }),
  );

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<DiscountFormValues>({
    resolver: zodResolver(discountSchema),
    defaultValues: EMPTY_VALUES,
  });

  const scopeType = useWatch({ control, name: "scopeType" });
  const isActive = useWatch({ control, name: "isActive" });
  const discountPct = useWatch({ control, name: "discountPct" });
  const productId = useWatch({ control, name: "productId" });
  const productDisplayValue = useWatch({ control, name: "productDisplay" });
  const productTypeCode = useWatch({ control, name: "productTypeCode" });
  const productTypeDisplayValue = useWatch({
    control,
    name: "productTypeDisplay",
  });
  const categoryCode = useWatch({ control, name: "categoryCode" });
  const categoryDisplayValue = useWatch({ control, name: "categoryDisplay" });
  const record = discountQuery.data?.data;

  const selectedProduct = (productsQuery.data?.data ?? []).find(
    (row) => row.id === productId,
  );
  const productDisplay = selectedProduct
    ? productLabel(selectedProduct)
    : productDisplayValue ||
      (productId && productsQuery.isPending ? t("common.loading-2", "Loading…") : "");
  const selectedType = (typesQuery.data?.data ?? []).find(
    (row) => row.code === productTypeCode,
  );
  const productTypeDisplay = selectedType
    ? productTypeLabel(selectedType)
    : productTypeDisplayValue ||
      (productTypeCode && typesQuery.isPending ? t("common.loading-2", "Loading…") : "");
  const selectedCategory = (categoriesQuery.data?.data ?? []).find(
    (row) => row.code === categoryCode,
  );
  const categoryDisplay = selectedCategory
    ? categoryLabel(selectedCategory)
    : categoryDisplayValue ||
      (categoryCode && categoriesQuery.isPending ? t("common.loading-2", "Loading…") : "");

  useEffect(() => {
    if (!record) {
      return;
    }
    reset(toFormValues(record));
  }, [reset, record]);

  const save = useMutation({
    mutationFn: async (values: DiscountFormValues) => {
      const base = {
        scope_type: values.scopeType,
        product_id:
          values.scopeType === "PRODUCT" ? values.productId || null : null,
        product_type_code:
          values.scopeType === "TYPE" ? values.productTypeCode || null : null,
        category_code:
          values.scopeType === "CATEGORY" ? values.categoryCode || null : null,
        discount_pct: values.discountPct.trim(),
        valid_from: values.validFrom.trim() || null,
        valid_to: values.validTo.trim() || null,
        is_active: values.isActive,
      };
      if (editing && discountId) {
        return updateDiscount(discountId, base, discountQuery.data?.etag);
      }
      return createDiscount(base);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["pricing", "discounts"] });
      void queryClient.invalidateQueries({ queryKey: ["pricing", "discount"] });
      showToast(editing ? t("pricing.discount-updated", "Discount updated.") : t("pricing.discount-created", "Discount created."));
      void navigate({ to: "/sales/discounts" });
    },
    onError: (error) => {
      if (isConflict(error)) {
        setConflictError(
          apiErrorMessage(
            error,
            t(
              "pricing.the-discount-changed-since-this-form-was",
              "The discount changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(apiErrorMessage(error, t("pricing.the-discount-could-not-be-saved", "The discount could not be saved.")));
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!discountId) {
        throw new Error(t("pricing.no-discount-selected", "No discount selected."));
      }
      return deactivateDiscount(discountId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["pricing", "discounts"] });
      showToast(t(
        "pricing.discount-deactivated-order-lines-keep-their-discounts",
        "Discount deactivated. Order lines keep their discounts.",
      ));
      setDeactivateOpen(false);
      void navigate({ to: "/sales/discounts" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("pricing.the-discount-could-not-be-deactivated", "The discount could not be deactivated.")),
      );
    },
  });

  const onSubmit = handleSubmit((values) => {
    setFormError(null);
    setConflictError(null);
    if (!canEdit) {
      return;
    }
    save.mutate(values);
  });

  const reloadRecord = async () => {
    const result = await discountQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const changeScope = (next: DiscountScopeType) => {
    setValue("scopeType", next, { shouldDirty: true, shouldValidate: true });
    // The other scope targets are always posted as explicit nulls.
    setValue("productId", "", { shouldDirty: true });
    setValue("productDisplay", "", { shouldDirty: true });
    setValue("productTypeCode", "", { shouldDirty: true });
    setValue("productTypeDisplay", "", { shouldDirty: true });
    setValue("categoryCode", "", { shouldDirty: true });
    setValue("categoryDisplay", "", { shouldDirty: true });
  };

  const clearScopeTarget = () => {
    if (scopeType === "PRODUCT") {
      setValue("productId", "", { shouldDirty: true, shouldValidate: true });
      setValue("productDisplay", "", { shouldDirty: true });
    } else if (scopeType === "TYPE") {
      setValue("productTypeCode", "", {
        shouldDirty: true,
        shouldValidate: true,
      });
      setValue("productTypeDisplay", "", { shouldDirty: true });
    } else {
      setValue("categoryCode", "", { shouldDirty: true, shouldValidate: true });
      setValue("categoryDisplay", "", { shouldDirty: true });
    }
  };

  const title = editing
    ? (record ? t(
      "pricing.scope-type-discount",
      "{scopeType} discount",
      { scopeType: scopeLabel(record.scope_type) },
    ) : t("pricing.edit-discount", "Edit discount"))
    : t("pricing.new-discount", "New discount");
  const subtitle = editing
    ? `${record ? discountTargetLabel(record) : t("pricing.discount-2", "Discount")} · ${record?.discount_pct ?? "—"}%`
    : t(
      "pricing.create-a-percentage-discount-for-a-product",
      "Create a percentage discount for a product, type or category",
    );

  if (editing && discountQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("pricing.edit-discount", "Edit discount")}
          subtitle={t("pricing.loading-discount-record", "Loading discount record")}
          breadcrumbs={[
            { label: t("common.sales", "Sales") },
            { label: t("pricing.discounts", "Discounts"), to: "/sales/discounts" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("pricing.loading-discount", "Loading discount")}</strong>
          {t("pricing.reading-the-discount-master", "Reading the discount master.")}
        </div>
      </>
    );
  }

  if (editing && discountQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("pricing.edit-discount", "Edit discount")}
          subtitle={t("pricing.the-discount-could-not-be-loaded", "The discount could not be loaded")}
          breadcrumbs={[
            { label: t("common.sales", "Sales") },
            { label: t("pricing.discounts", "Discounts"), to: "/sales/discounts" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="discount-load-error">
          <PanelHead title={t("pricing.discount-2", "Discount")} id="discount-load-error" meta="!" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(discountQuery.error, t("pricing.the-discount-could-not-be-loaded-2", "The discount could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button onClick={() => void discountQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              <Link className="btn" to="/sales/discounts">
                {t("pricing.back-to-discounts", "Back to discounts")}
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
          { label: t("common.sales", "Sales") },
          { label: t("pricing.discounts", "Discounts"), to: "/sales/discounts" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/sales/discounts">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="discount-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="discount-read-only">
                {t("pricing.read-only-sales-pricing-edit-required", "Read only · sales:pricing:edit required")}
              </span>
            )}
          </>
        }
      />
      <form id="discount-form" onSubmit={onSubmit} noValidate>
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
                data-testid="discount-conflict"
              >
                {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    {t("common.reload-record", "Reload record")}
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="discount-scope">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="discount-scope">{t("common.scope", "Scope")}</h2>
                <span className="panel-meta">{t("pricing.highest-discount-wins-no-stacking", "Highest discount wins · No stacking")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.scope", "Scope")}
                  htmlFor="discount-scope-type"
                  required
                  hint={t(
                    "pricing.switching-scope-clears-the-previous-target",
                    "Switching scope clears the previous target",
                  )}
                  error={errors.scopeType?.message}
                >
                  <Select
                    id="discount-scope-type"
                    data-testid="discount-scope-select"
                    value={scopeType}
                    disabled={!canEdit}
                    onChange={(event) =>
                      changeScope(event.target.value as DiscountScopeType)
                    }
                  >
                    <option value="PRODUCT">{t("common.product", "Product")}</option>
                    <option value="TYPE">{t("common.type", "Type")}</option>
                    <option value="CATEGORY">{t("common.category", "Category")}</option>
                  </Select>
                </Field>
                {scopeType === "PRODUCT" ? (
                  <LookupField
                    id="discount-product"
                    label={t("common.product", "Product")}
                    required
                    value={productDisplay}
                    placeholder={t("common.open-the-record-picker", "Open the record picker")}
                    hint={t("pricing.foreign-keys-are-picked-never-typed", "Foreign keys are picked, never typed.")}
                    error={errors.productId?.message}
                    disabled={!canEdit}
                    onBrowse={() => setPickerOpen(true)}
                    onClear={productId ? clearScopeTarget : undefined}
                    browseLabel={t("pricing.browse-discount-products", "Browse discount products")}
                    testId="discount-product-display"
                  />
                ) : scopeType === "TYPE" ? (
                  <LookupField
                    id="discount-product-type"
                    label={t("pricing.product-type", "Product type")}
                    required
                    value={productTypeDisplay}
                    placeholder={t("common.open-the-record-picker", "Open the record picker")}
                    hint={t("pricing.applies-to-every-product-of-this-type", "Applies to every product of this type.")}
                    error={errors.productTypeCode?.message}
                    disabled={!canEdit}
                    onBrowse={() => setPickerOpen(true)}
                    onClear={productTypeCode ? clearScopeTarget : undefined}
                    browseLabel={t("pricing.browse-product-types", "Browse product types")}
                    testId="discount-product-type-display"
                  />
                ) : (
                  <LookupField
                    id="discount-category"
                    label={t("common.category", "Category")}
                    required
                    value={categoryDisplay}
                    placeholder={t("common.open-the-record-picker", "Open the record picker")}
                    hint={t(
                      "pricing.applies-to-every-product-in-this-category",
                      "Applies to every product in this category.",
                    )}
                    error={errors.categoryCode?.message}
                    disabled={!canEdit}
                    onBrowse={() => setPickerOpen(true)}
                    onClear={categoryCode ? clearScopeTarget : undefined}
                    browseLabel={t("pricing.browse-categories", "Browse categories")}
                    testId="discount-category-display"
                  />
                )}
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="discount-active"
                  hint={t("pricing.inactive-discounts-never-apply", "Inactive discounts never apply")}
                >
                  <label className="check-control" htmlFor="discount-active">
                    <input
                      id="discount-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="discount-terms">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="discount-terms">{t("common.terms", "Terms")}</h2>
                <span className="panel-meta">{t("pricing.percentage-validity", "Percentage · Validity")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("pricing.discount", "Discount %")}
                  htmlFor="discount-pct"
                  required
                  hint={
                    discountPct.trim()
                      ? t(
                        "pricing.discount-pct-between-0-and-100",
                        "{discountPct}% · Between 0 and 100",
                        { discountPct: discountPct.trim() },
                      )
                      : t("pricing.decimal-string-between-0-and-100", "Decimal string · Between 0 and 100")
                  }
                  error={errors.discountPct?.message}
                >
                  <Input
                    id="discount-pct"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("discountPct")}
                  />
                </Field>
                <Field
                  label={t("common.valid-from", "Valid from")}
                  htmlFor="discount-valid-from"
                  hint={t("pricing.leave-blank-for-no-start-bound", "Leave blank for no start bound")}
                  error={errors.validFrom?.message}
                >
                  <Input
                    id="discount-valid-from"
                    type="date"
                    disabled={!canEdit}
                    {...register("validFrom")}
                  />
                </Field>
                <Field
                  label={t("common.valid-to", "Valid to")}
                  htmlFor="discount-valid-to"
                  hint={t("pricing.leave-blank-for-no-end-bound", "Leave blank for no end bound")}
                  error={errors.validTo?.message}
                >
                  <Input
                    id="discount-valid-to"
                    type="date"
                    disabled={!canEdit}
                    {...register("validTo")}
                  />
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label={t("pricing.discount-record-rail", "Discount record rail")}>
            <Panel aria-labelledby="discount-status-title">
              <PanelHead title={t("common.status", "Status")} id="discount-status-title" meta={t("pricing.pricing", "Pricing")} />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>{t("common.scope", "Scope")}</dt>
                    <dd>{scopeLabel(scopeType)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("pricing.target", "Target")}</dt>
                    <dd>
                      {record
                        ? discountTargetLabel(record)
                        : scopeType === "PRODUCT"
                          ? productDisplay || "—"
                          : scopeType === "TYPE"
                            ? productTypeDisplay || "—"
                            : categoryDisplay || "—"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>{t("pricing.discount-2", "Discount")}</dt>
                    <dd>{record ? `${record.discount_pct}%` : "—"}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && record?.is_active ? (
              <Panel aria-labelledby="discount-danger-title">
                <PanelHead title={t("common.danger-zone", "Danger zone")} id="discount-danger-title" meta={t("common.audited", "Audited")} />
                <div className="danger-zone">
                  <p>
                    {t(
                      "pricing.deactivation-stops-this-discount-applying-to-new",
                      "Deactivation stops this discount applying to new lines. Order lines keep their discounts.",
                    )}
                  </p>
                  <Button
                    variant="danger"
                    className="btn-block"
                    onClick={() => {
                      setDeactivateError(null);
                      setDeactivateOpen(true);
                    }}
                  >
                    {t("common.action-deactivate", "Deactivate")}
                  </Button>
                </div>
              </Panel>
            ) : null}
          </aside>
        </div>
      </form>

      {scopeType === "PRODUCT" ? (
        <EntityPicker
          open={pickerOpen}
          title={t("common.select-product", "Select product")}
          searchLabel={t("common.search-products", "Search products")}
          searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
          caption={t("pricing.products-that-can-carry-this-discount", "Products that can carry this discount.")}
          records={productsQuery.data?.data ?? []}
          getKey={(row) => row.id}
          getSearchText={(row) => `${row.sku} ${row.description}`}
          columns={productPickerColumns}
          loading={productsQuery.isPending}
          error={
            productsQuery.isError
              ? t(
                "pricing.the-product-catalogue-could-not-be-loaded",
                "The product catalogue could not be loaded.",
              )
              : undefined
          }
          addedKeys={productId ? [productId] : []}
          onSelect={(row) => {
            setValue("productId", row.id, {
              shouldDirty: true,
              shouldValidate: true,
            });
            setValue("productDisplay", productLabel(row), {
              shouldDirty: true,
            });
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      ) : scopeType === "TYPE" ? (
        <EntityPicker
          open={pickerOpen}
          title={t("pricing.select-product-type", "Select product type")}
          searchLabel={t("pricing.search-product-types", "Search product types")}
          searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
          caption={t(
            "pricing.product-types-that-can-carry-this-discount",
            "Product types that can carry this discount.",
          )}
          records={typesQuery.data?.data ?? []}
          getKey={(row) => row.code}
          getSearchText={(row) => `${row.code} ${row.name}`}
          columns={productTypePickerColumns}
          loading={typesQuery.isPending}
          error={
            typesQuery.isError
              ? t(
                "pricing.the-product-type-catalogue-could-not-be",
                "The product type catalogue could not be loaded.",
              )
              : undefined
          }
          addedKeys={productTypeCode ? [productTypeCode] : []}
          onSelect={(row) => {
            setValue("productTypeCode", row.code, {
              shouldDirty: true,
              shouldValidate: true,
            });
            setValue("productTypeDisplay", productTypeLabel(row), {
              shouldDirty: true,
            });
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      ) : (
        <EntityPicker
          open={pickerOpen}
          title={t("common.select-product-category", "Select product category")}
          searchLabel={t("pricing.search-product-categories", "Search product categories")}
          searchPlaceholder={t("pricing.search-code-name-or-description", "Search code, name or description")}
          caption={t(
            "pricing.product-categories-that-can-carry-this-discount",
            "Product categories that can carry this discount.",
          )}
          records={categoriesQuery.data?.data ?? []}
          getKey={(row) => row.code}
          getSearchText={(row) =>
            `${row.code} ${row.name} ${row.description ?? ""}`
          }
          columns={categoryPickerColumns}
          loading={categoriesQuery.isPending}
          error={
            categoriesQuery.isError
              ? t(
                "pricing.the-category-catalogue-could-not-be-loaded",
                "The category catalogue could not be loaded.",
              )
              : undefined
          }
          addedKeys={categoryCode ? [categoryCode] : []}
          onSelect={(row) => {
            setValue("categoryCode", row.code, {
              shouldDirty: true,
              shouldValidate: true,
            });
            setValue("categoryDisplay", categoryLabel(row), {
              shouldDirty: true,
            });
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}

      <ConfirmDialog
        open={deactivateOpen}
        title={t("pricing.deactivate-discount", "Deactivate discount")}
        description={
          record
            ? t(
              "pricing.scope-type-record-discount-pct-order-lines-keep-their",
              "{scopeType} · {record} · {discountPct}%. Order lines keep their discounts.",
              { scopeType: scopeLabel(record.scope_type), record: discountTargetLabel(record), discountPct: record.discount_pct },
            )
            : undefined
        }
        confirmLabel={t("common.action-deactivate", "Deactivate")}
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
