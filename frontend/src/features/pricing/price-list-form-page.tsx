import { useEffect, useMemo, useRef, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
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
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { customersQueryOptions } from "@/features/partners/queries";
import { t, tn } from "@/lib/labels";
import {
  createPriceList,
  deactivatePriceList,
  priceListBreakCount,
  priceListCustomerLabel,
  priceListProductCount,
  priceListRangeCount,
  rangePeriodLabel,
  updatePriceList,
  type PriceListCreateInput,
  type PriceListRangeInput,
} from "./api";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import { NewPriceListRangesEditor } from "./new-price-list-ranges-editor";
import { customerLabel, customerPickerColumns } from "./picker-columns";
import { PricingPreviewPanel } from "./pricing-preview-panel";
import { PriceListRangesSection } from "./price-list-ranges-section";
import {
  currentPriceListEtag,
  invalidatePriceListQueries,
  priceListQueryOptions,
  pricingCategoriesQueryOptions,
  pricingProductsQueryOptions,
  pricingProductTypesQueryOptions,
  replaceCachedPriceList,
} from "./queries";
import {
  makePriceListDetailsSchema,
  makePriceListSchema,
  type PriceListDetailsFormValues,
  type PriceListFormValues,
  type PriceListRangeFormValue,
} from "./schemas";

export type PriceListFormKind = "GENERAL" | "CUSTOMER";

export interface PriceListFormPageProps {
  priceListId?: string;
  canEdit: boolean;
  kind?: PriceListFormKind;
}

const EMPTY_VALUES: PriceListFormValues = {
  name: "",
  customerId: "",
  isActive: true,
  ranges: [],
};

function toRangesInput(
  ranges: PriceListRangeFormValue[],
): PriceListRangeInput[] {
  return ranges.map((range) => ({
    valid_from: range.validFrom.trim() || null,
    valid_to: range.validTo.trim() || null,
    products: range.products.map((product) => ({
      product_id: product.productId,
      unit_price: product.unitPrice.trim(),
      breaks: product.breaks.map((breakRow) => ({
        min_qty: breakRow.minQty.trim(),
        unit_price: breakRow.unitPrice.trim(),
      })),
    })),
  }));
}

function listLocation(kind: PriceListFormKind) {
  return kind === "CUSTOMER"
    ? {
        path: "/sales/customer-prices" as const,
        label: t("pricing.customer-prices", "Customer prices"),
        idPrefix: "customer-price",
      }
    : {
        path: "/sales/price-lists" as const,
        label: t("pricing.price-lists", "Price lists"),
        idPrefix: "price-list",
      };
}

export function PriceListFormPage({
  priceListId,
  canEdit,
  kind = "GENERAL",
}: PriceListFormPageProps) {
  if (priceListId !== undefined) {
    return (
      <EditPriceListPage
        priceListId={priceListId}
        canEdit={canEdit}
        kind={kind}
      />
    );
  }
  return <NewPriceListPage canEdit={canEdit} kind={kind} />;
}

function NewPriceListPage({
  canEdit,
  kind,
}: {
  canEdit: boolean;
  kind: PriceListFormKind;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const { path: listPath, label: listLabel, idPrefix } = listLocation(kind);

  const customersQuery = useQuery({
    ...customersQueryOptions({ pageSize: 100 }),
    enabled: kind === "CUSTOMER",
  });

  const schema = useMemo(
    () =>
      makePriceListSchema({
        requireName: kind === "GENERAL",
        requireCustomer: kind === "CUSTOMER",
      }),
    [kind],
  );
  const {
    register,
    handleSubmit,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<PriceListFormValues>({
    resolver: zodResolver(schema),
    defaultValues: EMPTY_VALUES,
  });
  const isActive = useWatch({ control, name: "isActive" });
  const selectedCustomerId = useWatch({ control, name: "customerId" }) ?? "";
  const watchedRanges = useWatch({ control, name: "ranges" }) ?? [];

  const selectedCustomer = (customersQuery.data?.data ?? []).find(
    (customer) => customer.id === selectedCustomerId,
  );
  const customerDisplay =
    kind === "CUSTOMER"
      ? selectedCustomer
        ? customerLabel(selectedCustomer)
        : selectedCustomerId && customersQuery.isPending
          ? t("common.loading-2", "Loading…")
          : ""
      : "";

  const save = useMutation({
    mutationFn: async (values: PriceListFormValues) => {
      const body: PriceListCreateInput = {
        name: values.name.trim() || null,
        customer_id: kind === "CUSTOMER" ? values.customerId : null,
        is_active: values.isActive,
        ranges: toRangesInput(values.ranges),
      };
      return createPriceList(body);
    },
    onSuccess: (created) => {
      invalidatePriceListQueries(queryClient);
      showToast(
        kind === "CUSTOMER"
          ? t(
            "pricing.customer-prices-created-add-products-to-a",
            "Customer prices created. Add products to a range.",
          )
          : t(
            "pricing.price-list-created-add-products-to-a",
            "Price list created. Add products to a range.",
          ),
      );
      if (kind === "CUSTOMER") {
        void navigate({
          to: "/sales/customer-prices/$customerPriceId",
          params: { customerPriceId: created.id },
        });
      } else {
        void navigate({
          to: "/sales/price-lists/$priceListId",
          params: { priceListId: created.id },
        });
      }
    },
    onError: (error) => {
      if (isConflict(error) && conflictField(error) === null) {
        setConflictError(
          apiErrorMessage(
            error,
            t(
              "pricing.the-price-list-changed-since-this-form",
              "The price list changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(
          error,
          kind === "CUSTOMER"
            ? t("pricing.the-customer-prices-could-not-be-saved", "The customer prices could not be saved.")
            : t("pricing.the-price-list-could-not-be-saved", "The price list could not be saved."),
        ),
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

  return (
    <>
      <PageHeader
        title={kind === "CUSTOMER" ? t("pricing.new-customer-prices", "New customer prices") : t("pricing.new-price-list", "New price list")}
        subtitle={
          kind === "CUSTOMER"
            ? t(
              "pricing.choose-a-customer-set-effective-ranges-then",
              "Choose a customer, set effective ranges, then add products in the grid",
            )
            : t(
              "pricing.set-effective-ranges-then-add-products-and",
              "Set effective ranges, then add products and quantity breaks in the grid",
            )
        }
        breadcrumbs={[
          { label: t("common.sales", "Sales") },
          { label: listLabel, to: listPath },
          { label: kind === "CUSTOMER" ? t("pricing.new-customer-prices", "New customer prices") : t("pricing.new-price-list", "New price list") },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to={listPath}>
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form={`${idPrefix}-form`}
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub">
                {t("pricing.read-only-sales-pricing-edit-required", "Read only · sales:pricing:edit required")}
              </span>
            )}
          </>
        }
      />
      <form id={`${idPrefix}-form`} onSubmit={onSubmit} noValidate>
        <div className="editor-layout">
          <div className="price-list-edit-main">
            {formError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="price-list-form-error"
              >
                {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid={
                  kind === "CUSTOMER"
                    ? "customer-price-conflict"
                    : "price-list-conflict"
                }
              >
                {conflictError}
              </div>
            ) : null}

            <section
              className="form-section"
              aria-labelledby="price-list-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="price-list-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">
                  {kind === "CUSTOMER"
                    ? t("pricing.customer-price-structure", "Customer price structure")
                    : t("pricing.price-list-master", "Price list master")}
                </span>
              </div>
              <div className="form-grid">
                {kind === "CUSTOMER" ? (
                  <LookupField
                    id={`${idPrefix}-customer`}
                    label={t("common.customer", "Customer")}
                    required
                    value={customerDisplay}
                    placeholder={t("common.open-the-record-picker", "Open the record picker")}
                    hint={t(
                      "pricing.one-customer-price-structure-per-customer",
                      "One customer price structure per customer.",
                    )}
                    error={errors.customerId?.message}
                    disabled={!canEdit}
                    onBrowse={() => setCustomerPickerOpen(true)}
                    onClear={
                      selectedCustomerId
                        ? () =>
                            setValue("customerId", "", {
                              shouldDirty: true,
                              shouldValidate: true,
                            })
                        : undefined
                    }
                    browseLabel={t("common.browse-customers", "Browse customers")}
                    testId="customer-price-customer-display"
                  />
                ) : null}
                <Field
                  label={t("common.name", "Name")}
                  htmlFor={`${idPrefix}-name`}
                  required={kind === "GENERAL"}
                  hint={
                    kind === "CUSTOMER"
                      ? t(
                        "pricing.optional-leave-blank-to-auto-name-from",
                        "Optional · Leave blank to auto-name from the customer code",
                      )
                      : undefined
                  }
                  error={errors.name?.message}
                >
                  <Input
                    id={`${idPrefix}-name`}
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor={`${idPrefix}-active`}
                  hint={t(
                    "pricing.inactive-lists-never-resolve-for-new-lines",
                    "Inactive lists never resolve for new lines",
                  )}
                >
                  <label
                    className="check-control"
                    htmlFor={`${idPrefix}-active`}
                  >
                    <input
                      id={`${idPrefix}-active`}
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section
              className="form-section"
              aria-labelledby="price-list-ranges"
            >
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="price-list-ranges">{t("pricing.effective-ranges", "Effective ranges")}</h2>
                <span className="panel-meta">{t("pricing.dates-products-after-save", "Dates · Products after save")}</span>
              </div>
              {errors.ranges?.message ? (
                <div
                  className="error-state"
                  role="alert"
                  data-testid="price-list-ranges-error"
                >
                  {errors.ranges.message}
                </div>
              ) : null}
              <Controller
                control={control}
                name="ranges"
                render={({ field }) => (
                  <NewPriceListRangesEditor
                    idPrefix={idPrefix}
                    value={field.value}
                    onChange={field.onChange}
                    errors={errors}
                    disabled={!canEdit}
                  />
                )}
              />
            </section>
          </div>

          <aside
            className="rail"
            aria-label={
              kind === "CUSTOMER"
                ? t("pricing.customer-price-structure-rail", "Customer price structure rail")
                : t("pricing.price-list-record-rail", "Price list record rail")
            }
          >
            <Panel aria-labelledby="price-list-status-title">
              <PanelHead
                title={t("common.status", "Status")}
                id="price-list-status-title"
                meta={t("pricing.pricing", "Pricing")}
              />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                <dl>
                  {kind === "CUSTOMER" ? (
                    <div className="kv">
                      <dt>{t("common.customer", "Customer")}</dt>
                      <dd>{customerDisplay || t("common.new", "New")}</dd>
                    </div>
                  ) : null}
                  <div className="kv">
                    <dt>{t("pricing.ranges", "Ranges")}</dt>
                    <dd>{String(watchedRanges.length).padStart(2, "0")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.products", "Products")}</dt>
                    <dd>{t("pricing.added-after-save", "Added after save")}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>
          </aside>
        </div>
      </form>

      {kind === "CUSTOMER" ? (
        <PricingPreviewPanel ordinal="03" initialCustomerId={selectedCustomerId} />
      ) : null}

      {kind === "CUSTOMER" ? (
        <EntityPicker
          open={customerPickerOpen}
          title={t("common.select-customer", "Select customer")}
          searchLabel={t("common.search-customers", "Search customers")}
          searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
          caption={t(
            "pricing.customers-that-can-have-one-price-structure",
            "Customers that can have one price structure.",
          )}
          records={customersQuery.data?.data ?? []}
          getKey={(row) => row.id}
          getSearchText={(row) => `${row.code} ${row.name}`}
          columns={customerPickerColumns}
          loading={customersQuery.isPending}
          error={
            customersQuery.isError
              ? t(
                "pricing.the-customer-catalogue-could-not-be-loaded",
                "The customer catalogue could not be loaded.",
              )
              : undefined
          }
          addedKeys={selectedCustomerId ? [selectedCustomerId] : []}
          onSelect={(row) => {
            setValue("customerId", row.id, {
              shouldDirty: true,
              shouldValidate: true,
            });
            setCustomerPickerOpen(false);
          }}
          onClose={() => setCustomerPickerOpen(false)}
        />
      ) : null}
    </>
  );
}

function EditPriceListPage({
  priceListId,
  canEdit,
  kind,
}: {
  priceListId: string;
  canEdit: boolean;
  kind: PriceListFormKind;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const { path: listPath, label: listLabel, idPrefix } = listLocation(kind);
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const initializedIdRef = useRef<string | null>(null);

  const listQuery = useQuery(
    priceListQueryOptions(priceListId, { includeProducts: false }),
  );
  const record = listQuery.data?.data;
  const productsQuery = useQuery(pricingProductsQueryOptions());
  const categoriesQuery = useQuery(pricingCategoriesQueryOptions());
  const productTypesQuery = useQuery(pricingProductTypesQueryOptions());

  const products = productsQuery.data ?? [];
  const categories = categoriesQuery.data ?? [];
  const productTypes = productTypesQuery.data ?? [];
  const catalogsLoading =
    productsQuery.isPending ||
    categoriesQuery.isPending ||
    productTypesQuery.isPending;
  const catalogsError = productsQuery.isError
    ? t(
      "pricing.the-product-catalogue-could-not-be-loaded",
      "The product catalogue could not be loaded.",
    )
    : categoriesQuery.isError
      ? t(
        "pricing.the-product-categories-could-not-be-loaded",
        "The product categories could not be loaded.",
      )
      : productTypesQuery.isError
        ? t("pricing.the-product-types-could-not-be-loaded", "The product types could not be loaded.")
        : null;

  const detailsSchema = useMemo(
    () =>
      makePriceListDetailsSchema({
        requireName: kind === "GENERAL",
      }),
    [kind],
  );
  const {
    register,
    handleSubmit,
    reset,
    control,
    formState: { errors, isDirty },
  } = useForm<PriceListDetailsFormValues>({
    resolver: zodResolver(detailsSchema),
    defaultValues: { name: "", isActive: true },
  });
  const isActive = useWatch({ control, name: "isActive" });

  useEffect(() => {
    if (!record) {
      return;
    }
    if (initializedIdRef.current === record.id) {
      return;
    }
    initializedIdRef.current = record.id;
    reset({ name: record.name, isActive: record.is_active });
  }, [record, reset]);

  const customerDisplay =
    kind === "CUSTOMER" && record ? priceListCustomerLabel(record) : "";

  const save = useMutation({
    mutationFn: async (values: PriceListDetailsFormValues) =>
      updatePriceList(
        priceListId,
        {
          name: values.name.trim(),
          is_active: values.isActive,
        },
        currentPriceListEtag(queryClient, priceListId),
      ),
    onSuccess: (result) => {
      replaceCachedPriceList(queryClient, priceListId, result);
      reset({
        name: result.data.name,
        isActive: result.data.is_active,
      });
      setFormError(null);
      setConflictError(null);
      showToast(
        kind === "CUSTOMER"
          ? t("pricing.customer-prices-updated", "Customer prices updated.")
          : t("pricing.price-list-updated", "Price list updated."),
      );
    },
    onError: (error) => {
      if (isConflict(error) && conflictField(error) === null) {
        setConflictError(
          apiErrorMessage(
            error,
            t(
              "pricing.the-price-list-changed-since-this-form",
              "The price list changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(
          error,
          kind === "CUSTOMER"
            ? t("pricing.the-customer-prices-could-not-be-saved", "The customer prices could not be saved.")
            : t("pricing.the-price-list-could-not-be-saved", "The price list could not be saved."),
        ),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () =>
      deactivatePriceList(
        priceListId,
        currentPriceListEtag(queryClient, priceListId),
      ),
    onSuccess: () => {
      invalidatePriceListQueries(queryClient);
      showToast(
        kind === "CUSTOMER"
          ? t(
            "pricing.customer-prices-deactivated-order-lines-keep-their",
            "Customer prices deactivated. Order lines keep their prices.",
          )
          : t(
            "pricing.price-list-deactivated-order-lines-keep-their",
            "Price list deactivated. Order lines keep their prices.",
          ),
      );
      setDeactivateOpen(false);
      void navigate({ to: listPath });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(
          error,
          kind === "CUSTOMER"
            ? t(
              "pricing.the-customer-prices-could-not-be-deactivated",
              "The customer prices could not be deactivated.",
            )
            : t("pricing.the-price-list-could-not-be-deactivated", "The price list could not be deactivated."),
        ),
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
    const result = await listQuery.refetch();
    if (result.data) {
      replaceCachedPriceList(queryClient, priceListId, result.data);
      reset({
        name: result.data.data.name,
        isActive: result.data.data.is_active,
      });
      setConflictError(null);
      setFormError(null);
      void queryClient.invalidateQueries({
        queryKey: ["pricing", "price-list", priceListId, "range"],
      });
    }
  };

  const title = record?.name
    ? record.name
    : kind === "CUSTOMER"
      ? t("pricing.edit-customer-prices", "Edit customer prices")
      : t("pricing.edit-price-list", "Edit price list");
  const rangeCount = record ? priceListRangeCount(record) : 0;
  const productCount = record ? priceListProductCount(record) : 0;
  const breakCount = record ? priceListBreakCount(record) : 0;
  const subtitle = record
    ? [
      tn("pricing.range-count", rangeCount, { one: "{count} range", other: "{count} ranges" }),
      tn("pricing.product-count", productCount, { one: "{count} product", other: "{count} products" }),
      tn("pricing.quantity-break-count", breakCount, { one: "{count} quantity break", other: "{count} quantity breaks" }),
      ...(kind === "CUSTOMER" ? [priceListCustomerLabel(record)] : []),
    ].join(" · ")
    : t("pricing.loading-price-list-record", "Loading price list record");

  if (listQuery.isPending) {
    return (
      <>
        <PageHeader
          title={
            kind === "CUSTOMER" ? t("pricing.edit-customer-prices", "Edit customer prices") : t("pricing.edit-price-list", "Edit price list")
          }
          subtitle={t("pricing.loading-price-list-record", "Loading price list record")}
          breadcrumbs={[
            { label: t("common.sales", "Sales") },
            { label: listLabel, to: listPath },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("pricing.loading-price-list", "Loading price list")}</strong>
          {t("pricing.reading-the-price-list-master", "Reading the price list master.")}
        </div>
      </>
    );
  }

  if (listQuery.isError) {
    return (
      <>
        <PageHeader
          title={
            kind === "CUSTOMER" ? t("pricing.edit-customer-prices", "Edit customer prices") : t("pricing.edit-price-list", "Edit price list")
          }
          subtitle={t("pricing.the-price-list-could-not-be-loaded", "The price list could not be loaded")}
          breadcrumbs={[
            { label: t("common.sales", "Sales") },
            { label: listLabel, to: listPath },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="price-list-load-error">
          <PanelHead title={t("pricing.price-list", "Price list")} id="price-list-load-error" meta="!" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                listQuery.error,
                t("pricing.the-price-list-could-not-be-loaded-2", "The price list could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void listQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              <Link className="btn" to={listPath}>
                {t("pricing.back-to-list-label", "Back to {listLabel}", { listLabel })}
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
          { label: listLabel, to: listPath },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to={listPath}>
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form={`${idPrefix}-form`}
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span
                className="cell-sub"
                data-testid={
                  kind === "CUSTOMER"
                    ? "customer-price-read-only"
                    : "price-list-read-only"
                }
              >
                {t("pricing.read-only-sales-pricing-edit-required", "Read only · sales:pricing:edit required")}
              </span>
            )}
          </>
        }
      />

      {formError ? (
        <div
          className="error-state"
          role="alert"
          data-testid="price-list-form-error"
        >
          {formError}
        </div>
      ) : null}
      {conflictError ? (
        <div
          className="error-state"
          role="alert"
          data-testid={
            kind === "CUSTOMER"
              ? "customer-price-conflict"
              : "price-list-conflict"
          }
        >
          {conflictError}
          <div className="form-actions">
            <Button onClick={() => void reloadRecord()}>{t("common.reload-record", "Reload record")}</Button>
          </div>
        </div>
      ) : null}

      <div className="editor-layout">
        <div className="price-list-edit-main">
          <form id={`${idPrefix}-form`} onSubmit={onSubmit} noValidate>
            <section
              className="form-section"
              aria-labelledby="price-list-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="price-list-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">
                  {kind === "CUSTOMER"
                    ? t("pricing.customer-price-structure", "Customer price structure")
                    : t("pricing.price-list-master", "Price list master")}
                </span>
              </div>
              <div className="form-grid">
                {kind === "CUSTOMER" ? (
                  <Field
                    label={t("common.customer", "Customer")}
                    htmlFor={`${idPrefix}-customer`}
                    hint={t(
                      "pricing.customer-is-fixed-on-this-price-structure",
                      "Customer is fixed on this price structure",
                    )}
                  >
                    <Input
                      id={`${idPrefix}-customer`}
                      data-testid="customer-price-customer-display"
                      value={customerDisplay}
                      readOnly
                      disabled
                    />
                  </Field>
                ) : null}
                <Field
                  label={t("common.name", "Name")}
                  htmlFor={`${idPrefix}-name`}
                  required={kind === "GENERAL"}
                  hint={
                    kind === "CUSTOMER"
                      ? t(
                        "pricing.optional-leave-blank-to-auto-name-from",
                        "Optional · Leave blank to auto-name from the customer code",
                      )
                      : undefined
                  }
                  error={errors.name?.message}
                >
                  <Input
                    id={`${idPrefix}-name`}
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor={`${idPrefix}-active`}
                  hint={t(
                    "pricing.inactive-lists-never-resolve-for-new-lines",
                    "Inactive lists never resolve for new lines",
                  )}
                >
                  <label
                    className="check-control"
                    htmlFor={`${idPrefix}-active`}
                  >
                    <input
                      id={`${idPrefix}-active`}
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>
          </form>

          <section
            className="form-section"
            aria-labelledby="price-list-ranges"
          >
            <div className="form-section-head">
              <span className="ordinal">02</span>
              <h2 id="price-list-ranges">{t("pricing.effective-ranges", "Effective ranges")}</h2>
              <span className="panel-meta">{t("pricing.dates-products-breaks", "Dates · Products · Breaks")}</span>
            </div>
            <PriceListRangesSection
              priceListId={priceListId}
              ranges={record?.ranges ?? []}
              canEdit={canEdit}
              idPrefix={idPrefix}
              products={products}
              categories={categories}
              productTypes={productTypes}
              catalogsLoading={catalogsLoading}
              catalogsError={catalogsError}
            />
          </section>
        </div>

        <aside
          className="rail"
          aria-label={
            kind === "CUSTOMER"
              ? t("pricing.customer-price-structure-rail", "Customer price structure rail")
              : t("pricing.price-list-record-rail", "Price list record rail")
          }
        >
          <Panel aria-labelledby="price-list-status-title">
            <PanelHead
              title={t("common.status", "Status")}
              id="price-list-status-title"
              meta={t("pricing.pricing", "Pricing")}
            />
            <PanelBody>
              <p className="rail-status">
                <StatusPill tone={record?.is_active ? "default" : "muted"}>
                  {record?.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                </StatusPill>
              </p>
              <dl>
                {kind === "CUSTOMER" ? (
                  <div className="kv">
                    <dt>{t("common.customer", "Customer")}</dt>
                    <dd>{customerDisplay || t("common.new", "New")}</dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>{t("pricing.ranges", "Ranges")}</dt>
                  <dd>
                    {String(record ? record.ranges.length : 0).padStart(2, "0")}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("common.products", "Products")}</dt>
                  <dd>
                    {String(record ? priceListProductCount(record) : 0).padStart(
                      2,
                      "0",
                    )}
                  </dd>
                </div>
                <div className="kv">
                  <dt>{t("pricing.quantity-breaks", "Quantity breaks")}</dt>
                  <dd>
                    {String(record ? priceListBreakCount(record) : 0).padStart(
                      2,
                      "0",
                    )}
                  </dd>
                </div>
                {record?.ranges.length ? (
                  <div className="kv">
                    <dt>{t("pricing.periods", "Periods")}</dt>
                    <dd>
                      {record.ranges
                        .map((range) =>
                          rangePeriodLabel(range.valid_from, range.valid_to),
                        )
                        .join(" · ")}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </PanelBody>
          </Panel>

          {canEdit && record?.is_active ? (
            <Panel aria-labelledby="price-list-danger-title">
              <PanelHead
                title={t("common.danger-zone", "Danger zone")}
                id="price-list-danger-title"
                meta={t("common.audited", "Audited")}
              />
              <div className="danger-zone">
                <p>
                  {t(
                    "pricing.deactivation-stops-this-list-resolving-for-new",
                    "Deactivation stops this list resolving for new lines. Order lines keep their prices.",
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

      {kind === "CUSTOMER" ? (
        <PricingPreviewPanel
          ordinal="03"
          initialCustomerId={record?.customer_id ?? ""}
        />
      ) : null}

      <ConfirmDialog
        open={deactivateOpen}
        title={
          kind === "CUSTOMER"
            ? t("pricing.deactivate-customer-prices", "Deactivate customer prices")
            : t("pricing.deactivate-price-list", "Deactivate price list")
        }
        description={
          record
            ? t("pricing.confirm-deactivate-price-list", "{name}. Order lines keep their prices.", { name: record.name })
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
