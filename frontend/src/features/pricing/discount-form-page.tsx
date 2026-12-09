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
  productTypeId: "",
  productTypeDisplay: "",
  categoryId: "",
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
    productTypeId: row.product_type_id ?? "",
    productTypeDisplay:
      row.scope_type === "TYPE" ? (row.product_type_name ?? "") : "",
    categoryId: row.category_id ?? "",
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
  const productTypeId = useWatch({ control, name: "productTypeId" });
  const productTypeDisplayValue = useWatch({
    control,
    name: "productTypeDisplay",
  });
  const categoryId = useWatch({ control, name: "categoryId" });
  const categoryDisplayValue = useWatch({ control, name: "categoryDisplay" });
  const record = discountQuery.data?.data;

  const selectedProduct = (productsQuery.data?.data ?? []).find(
    (row) => row.id === productId,
  );
  const productDisplay = selectedProduct
    ? productLabel(selectedProduct)
    : productDisplayValue ||
      (productId && productsQuery.isPending ? "LOADING ..." : "");
  const selectedType = (typesQuery.data?.data ?? []).find(
    (row) => row.id === productTypeId,
  );
  const productTypeDisplay = selectedType
    ? productTypeLabel(selectedType)
    : productTypeDisplayValue ||
      (productTypeId && typesQuery.isPending ? "LOADING ..." : "");
  const selectedCategory = (categoriesQuery.data?.data ?? []).find(
    (row) => row.id === categoryId,
  );
  const categoryDisplay = selectedCategory
    ? categoryLabel(selectedCategory)
    : categoryDisplayValue ||
      (categoryId && categoriesQuery.isPending ? "LOADING ..." : "");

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
        product_type_id:
          values.scopeType === "TYPE" ? values.productTypeId || null : null,
        category_id:
          values.scopeType === "CATEGORY" ? values.categoryId || null : null,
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
      showToast(editing ? "DISCOUNT UPDATED." : "DISCOUNT CREATED.");
      void navigate({ to: "/sales/discounts" });
    },
    onError: (error) => {
      if (isConflict(error)) {
        setConflictError(
          apiErrorMessage(
            error,
            "THE DISCOUNT CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(apiErrorMessage(error, "THE DISCOUNT COULD NOT BE SAVED."));
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!discountId) {
        throw new Error("NO DISCOUNT SELECTED.");
      }
      return deactivateDiscount(discountId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["pricing", "discounts"] });
      showToast("DISCOUNT DEACTIVATED. ORDER LINES KEEP THEIR DISCOUNTS.");
      setDeactivateOpen(false);
      void navigate({ to: "/sales/discounts" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE DISCOUNT COULD NOT BE DEACTIVATED."),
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
    setValue("productTypeId", "", { shouldDirty: true });
    setValue("productTypeDisplay", "", { shouldDirty: true });
    setValue("categoryId", "", { shouldDirty: true });
    setValue("categoryDisplay", "", { shouldDirty: true });
  };

  const clearScopeTarget = () => {
    if (scopeType === "PRODUCT") {
      setValue("productId", "", { shouldDirty: true, shouldValidate: true });
      setValue("productDisplay", "", { shouldDirty: true });
    } else if (scopeType === "TYPE") {
      setValue("productTypeId", "", {
        shouldDirty: true,
        shouldValidate: true,
      });
      setValue("productTypeDisplay", "", { shouldDirty: true });
    } else {
      setValue("categoryId", "", { shouldDirty: true, shouldValidate: true });
      setValue("categoryDisplay", "", { shouldDirty: true });
    }
  };

  const title = editing
    ? (record ? `${scopeLabel(record.scope_type)} DISCOUNT` : "EDIT DISCOUNT")
    : "NEW DISCOUNT";
  const subtitle = editing
    ? `${record ? discountTargetLabel(record) : "DISCOUNT"} · ${record?.discount_pct ?? "—"}%`
    : "CREATE A PERCENTAGE DISCOUNT FOR A PRODUCT, TYPE OR CATEGORY";

  if (editing && discountQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT DISCOUNT"
          subtitle="LOADING DISCOUNT RECORD"
          breadcrumbs={[
            { label: "SALES" },
            { label: "DISCOUNTS", to: "/sales/discounts" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING DISCOUNT</strong>
          READING THE DISCOUNT MASTER.
        </div>
      </>
    );
  }

  if (editing && discountQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT DISCOUNT"
          subtitle="THE DISCOUNT COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "SALES" },
            { label: "DISCOUNTS", to: "/sales/discounts" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="discount-load-error">
          <PanelHead title="DISCOUNT" id="discount-load-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(discountQuery.error, "THE DISCOUNT COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void discountQuery.refetch()}>[ RETRY ]</Button>
              <Link className="btn" to="/sales/discounts">
                [ BACK TO DISCOUNTS ]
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
          { label: "SALES" },
          { label: "DISCOUNTS", to: "/sales/discounts" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/sales/discounts">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="discount-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="discount-read-only">
                READ ONLY · sales:pricing:edit REQUIRED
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
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="discount-conflict"
              >
                [!] {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="discount-scope">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="discount-scope">SCOPE</h2>
                <span className="panel-meta">HIGHEST DISCOUNT WINS · NO STACKING</span>
              </div>
              <div className="form-grid">
                <Field
                  label="SCOPE"
                  htmlFor="discount-scope-type"
                  required
                  hint="SWITCHING SCOPE CLEARS THE PREVIOUS TARGET"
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
                    <option value="PRODUCT">PRODUCT</option>
                    <option value="TYPE">TYPE</option>
                    <option value="CATEGORY">CATEGORY</option>
                  </Select>
                </Field>
                {scopeType === "PRODUCT" ? (
                  <LookupField
                    id="discount-product"
                    label="PRODUCT"
                    required
                    value={productDisplay}
                    placeholder="OPEN THE RECORD PICKER"
                    hint="FOREIGN KEYS ARE PICKED, NEVER TYPED."
                    error={errors.productId?.message}
                    disabled={!canEdit}
                    onBrowse={() => setPickerOpen(true)}
                    onClear={productId ? clearScopeTarget : undefined}
                    browseLabel="Browse discount products"
                    testId="discount-product-display"
                  />
                ) : scopeType === "TYPE" ? (
                  <LookupField
                    id="discount-product-type"
                    label="PRODUCT TYPE"
                    required
                    value={productTypeDisplay}
                    placeholder="OPEN THE RECORD PICKER"
                    hint="APPLIES TO EVERY PRODUCT OF THIS TYPE."
                    error={errors.productTypeId?.message}
                    disabled={!canEdit}
                    onBrowse={() => setPickerOpen(true)}
                    onClear={productTypeId ? clearScopeTarget : undefined}
                    browseLabel="Browse product types"
                    testId="discount-product-type-display"
                  />
                ) : (
                  <LookupField
                    id="discount-category"
                    label="CATEGORY"
                    required
                    value={categoryDisplay}
                    placeholder="OPEN THE RECORD PICKER"
                    hint="APPLIES TO EVERY PRODUCT IN THIS CATEGORY."
                    error={errors.categoryId?.message}
                    disabled={!canEdit}
                    onBrowse={() => setPickerOpen(true)}
                    onClear={categoryId ? clearScopeTarget : undefined}
                    browseLabel="Browse categories"
                    testId="discount-category-display"
                  />
                )}
                <Field
                  label="ACTIVE"
                  htmlFor="discount-active"
                  hint="INACTIVE DISCOUNTS NEVER APPLY"
                >
                  <label className="check-control" htmlFor="discount-active">
                    <input
                      id="discount-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="discount-terms">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="discount-terms">TERMS</h2>
                <span className="panel-meta">PERCENTAGE · VALIDITY</span>
              </div>
              <div className="form-grid">
                <Field
                  label="DISCOUNT %"
                  htmlFor="discount-pct"
                  required
                  hint={
                    discountPct.trim()
                      ? `${discountPct.trim()}% · BETWEEN 0 AND 100`
                      : "DECIMAL STRING · BETWEEN 0 AND 100"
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
                  label="VALID FROM"
                  htmlFor="discount-valid-from"
                  hint="LEAVE BLANK FOR NO START BOUND"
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
                  label="VALID TO"
                  htmlFor="discount-valid-to"
                  hint="LEAVE BLANK FOR NO END BOUND"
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

          <aside className="rail" aria-label="Discount record rail">
            <Panel aria-labelledby="discount-status-title">
              <PanelHead title="STATUS" id="discount-status-title" meta="PRICING" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>SCOPE</dt>
                    <dd>{scopeLabel(scopeType)}</dd>
                  </div>
                  <div className="kv">
                    <dt>TARGET</dt>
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
                    <dt>DISCOUNT</dt>
                    <dd>{record ? `${record.discount_pct}%` : "—"}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && record?.is_active ? (
              <Panel aria-labelledby="discount-danger-title">
                <PanelHead title="DANGER ZONE" id="discount-danger-title" meta="AUDITED" />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION STOPS THIS DISCOUNT APPLYING TO NEW LINES.
                    ORDER LINES KEEP THEIR DISCOUNTS.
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

      {scopeType === "PRODUCT" ? (
        <EntityPicker
          open={pickerOpen}
          title="SELECT PRODUCT"
          searchLabel="Search products"
          searchPlaceholder="SEARCH SKU OR DESCRIPTION"
          caption="Products that can carry this discount."
          records={productsQuery.data?.data ?? []}
          getKey={(row) => row.id}
          getSearchText={(row) => `${row.sku} ${row.description}`}
          columns={productPickerColumns}
          loading={productsQuery.isPending}
          error={
            productsQuery.isError
              ? "THE PRODUCT CATALOGUE COULD NOT BE LOADED."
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
          title="SELECT PRODUCT TYPE"
          searchLabel="Search product types"
          searchPlaceholder="SEARCH CODE OR NAME"
          caption="Product types that can carry this discount."
          records={typesQuery.data?.data ?? []}
          getKey={(row) => row.id}
          getSearchText={(row) => `${row.code} ${row.name}`}
          columns={productTypePickerColumns}
          loading={typesQuery.isPending}
          error={
            typesQuery.isError
              ? "THE PRODUCT TYPE CATALOGUE COULD NOT BE LOADED."
              : undefined
          }
          addedKeys={productTypeId ? [productTypeId] : []}
          onSelect={(row) => {
            setValue("productTypeId", row.id, {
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
          title="SELECT PRODUCT CATEGORY"
          searchLabel="Search product categories"
          searchPlaceholder="SEARCH CODE, NAME OR DESCRIPTION"
          caption="Product categories that can carry this discount."
          records={categoriesQuery.data?.data ?? []}
          getKey={(row) => row.id}
          getSearchText={(row) =>
            `${row.code} ${row.name} ${row.description ?? ""}`
          }
          columns={categoryPickerColumns}
          loading={categoriesQuery.isPending}
          error={
            categoriesQuery.isError
              ? "THE CATEGORY CATALOGUE COULD NOT BE LOADED."
              : undefined
          }
          addedKeys={categoryId ? [categoryId] : []}
          onSelect={(row) => {
            setValue("categoryId", row.id, {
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
        title="DEACTIVATE DISCOUNT"
        description={
          record
            ? `${scopeLabel(record.scope_type)} · ${discountTargetLabel(record)} · ${record.discount_pct}%. ORDER LINES KEEP THEIR DISCOUNTS.`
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
