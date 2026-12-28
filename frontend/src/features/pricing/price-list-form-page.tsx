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
        label: "Customer prices",
        idPrefix: "customer-price",
      }
    : {
        path: "/sales/price-lists" as const,
        label: "Price lists",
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
          ? "Loading…"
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
          ? "Customer prices created. Add products to a range."
          : "Price list created. Add products to a range.",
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
            "The price list changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(
          error,
          kind === "CUSTOMER"
            ? "The customer prices could not be saved."
            : "The price list could not be saved.",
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
        title={kind === "CUSTOMER" ? "New customer prices" : "New price list"}
        subtitle={
          kind === "CUSTOMER"
            ? "Choose a customer, set effective ranges, then add products in the grid"
            : "Set effective ranges, then add products and quantity breaks in the grid"
        }
        breadcrumbs={[
          { label: "Sales" },
          { label: listLabel, to: listPath },
          { label: kind === "CUSTOMER" ? "New customer prices" : "New price list" },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to={listPath}>
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form={`${idPrefix}-form`}
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub">
                Read only · sales:pricing:edit required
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
                <h2 id="price-list-identity">Identity</h2>
                <span className="panel-meta">
                  {kind === "CUSTOMER"
                    ? "Customer price structure"
                    : "Price list master"}
                </span>
              </div>
              <div className="form-grid">
                {kind === "CUSTOMER" ? (
                  <LookupField
                    id={`${idPrefix}-customer`}
                    label="Customer"
                    required
                    value={customerDisplay}
                    placeholder="Open the record picker"
                    hint="One customer price structure per customer."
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
                    browseLabel="Browse customers"
                    testId="customer-price-customer-display"
                  />
                ) : null}
                <Field
                  label="Name"
                  htmlFor={`${idPrefix}-name`}
                  required={kind === "GENERAL"}
                  hint={
                    kind === "CUSTOMER"
                      ? "Optional · Leave blank to auto-name from the customer code"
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
                  label="Active"
                  htmlFor={`${idPrefix}-active`}
                  hint="Inactive lists never resolve for new lines"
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
                    <span>{isActive ? "On" : "Off"}</span>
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
                <h2 id="price-list-ranges">Effective ranges</h2>
                <span className="panel-meta">Dates · Products after save</span>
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
                ? "Customer price structure rail"
                : "Price list record rail"
            }
          >
            <Panel aria-labelledby="price-list-status-title">
              <PanelHead
                title="Status"
                id="price-list-status-title"
                meta="Pricing"
              />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "Active" : "Inactive"}
                  </StatusPill>
                </p>
                <dl>
                  {kind === "CUSTOMER" ? (
                    <div className="kv">
                      <dt>Customer</dt>
                      <dd>{customerDisplay || "New"}</dd>
                    </div>
                  ) : null}
                  <div className="kv">
                    <dt>Ranges</dt>
                    <dd>{String(watchedRanges.length).padStart(2, "0")}</dd>
                  </div>
                  <div className="kv">
                    <dt>Products</dt>
                    <dd>Added after save</dd>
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
          title="Select customer"
          searchLabel="Search customers"
          searchPlaceholder="Search code or name"
          caption="Customers that can have one price structure."
          records={customersQuery.data?.data ?? []}
          getKey={(row) => row.id}
          getSearchText={(row) => `${row.code} ${row.name}`}
          columns={customerPickerColumns}
          loading={customersQuery.isPending}
          error={
            customersQuery.isError
              ? "The customer catalogue could not be loaded."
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
    ? "The product catalogue could not be loaded."
    : categoriesQuery.isError
      ? "The product categories could not be loaded."
      : productTypesQuery.isError
        ? "The product types could not be loaded."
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
          ? "Customer prices updated."
          : "Price list updated.",
      );
    },
    onError: (error) => {
      if (isConflict(error) && conflictField(error) === null) {
        setConflictError(
          apiErrorMessage(
            error,
            "The price list changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(
          error,
          kind === "CUSTOMER"
            ? "The customer prices could not be saved."
            : "The price list could not be saved.",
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
          ? "Customer prices deactivated. Order lines keep their prices."
          : "Price list deactivated. Order lines keep their prices.",
      );
      setDeactivateOpen(false);
      void navigate({ to: listPath });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(
          error,
          kind === "CUSTOMER"
            ? "The customer prices could not be deactivated."
            : "The price list could not be deactivated.",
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
      ? "Edit customer prices"
      : "Edit price list";
  const rangeCount = record ? priceListRangeCount(record) : 0;
  const productCount = record ? priceListProductCount(record) : 0;
  const breakCount = record ? priceListBreakCount(record) : 0;
  const subtitle = record
    ? `${rangeCount} range${rangeCount === 1 ? "" : "s"} · ${productCount} product${productCount === 1 ? "" : "s"} · ${breakCount} quantity break${breakCount === 1 ? "" : "s"}${
        kind === "CUSTOMER" ? ` · ${priceListCustomerLabel(record)}` : ""
      }`
    : "Loading price list record";

  if (listQuery.isPending) {
    return (
      <>
        <PageHeader
          title={
            kind === "CUSTOMER" ? "Edit customer prices" : "Edit price list"
          }
          subtitle="Loading price list record"
          breadcrumbs={[
            { label: "Sales" },
            { label: listLabel, to: listPath },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading price list</strong>
          Reading the price list master.
        </div>
      </>
    );
  }

  if (listQuery.isError) {
    return (
      <>
        <PageHeader
          title={
            kind === "CUSTOMER" ? "Edit customer prices" : "Edit price list"
          }
          subtitle="The price list could not be loaded"
          breadcrumbs={[
            { label: "Sales" },
            { label: listLabel, to: listPath },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="price-list-load-error">
          <PanelHead title="Price list" id="price-list-load-error" meta="!" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                listQuery.error,
                "The price list could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void listQuery.refetch()}>Retry</Button>
              <Link className="btn" to={listPath}>
                Back to {listLabel}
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
          { label: "Sales" },
          { label: listLabel, to: listPath },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to={listPath}>
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form={`${idPrefix}-form`}
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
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
                Read only · sales:pricing:edit required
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
            <Button onClick={() => void reloadRecord()}>Reload record</Button>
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
                <h2 id="price-list-identity">Identity</h2>
                <span className="panel-meta">
                  {kind === "CUSTOMER"
                    ? "Customer price structure"
                    : "Price list master"}
                </span>
              </div>
              <div className="form-grid">
                {kind === "CUSTOMER" ? (
                  <Field
                    label="Customer"
                    htmlFor={`${idPrefix}-customer`}
                    hint="Customer is fixed on this price structure"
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
                  label="Name"
                  htmlFor={`${idPrefix}-name`}
                  required={kind === "GENERAL"}
                  hint={
                    kind === "CUSTOMER"
                      ? "Optional · Leave blank to auto-name from the customer code"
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
                  label="Active"
                  htmlFor={`${idPrefix}-active`}
                  hint="Inactive lists never resolve for new lines"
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
                    <span>{isActive ? "On" : "Off"}</span>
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
              <h2 id="price-list-ranges">Effective ranges</h2>
              <span className="panel-meta">Dates · Products · Breaks</span>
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
              ? "Customer price structure rail"
              : "Price list record rail"
          }
        >
          <Panel aria-labelledby="price-list-status-title">
            <PanelHead
              title="Status"
              id="price-list-status-title"
              meta="Pricing"
            />
            <PanelBody>
              <p className="rail-status">
                <StatusPill tone={record?.is_active ? "default" : "muted"}>
                  {record?.is_active ? "Active" : "Inactive"}
                </StatusPill>
              </p>
              <dl>
                {kind === "CUSTOMER" ? (
                  <div className="kv">
                    <dt>Customer</dt>
                    <dd>{customerDisplay || "New"}</dd>
                  </div>
                ) : null}
                <div className="kv">
                  <dt>Ranges</dt>
                  <dd>
                    {String(record ? record.ranges.length : 0).padStart(2, "0")}
                  </dd>
                </div>
                <div className="kv">
                  <dt>Products</dt>
                  <dd>
                    {String(record ? priceListProductCount(record) : 0).padStart(
                      2,
                      "0",
                    )}
                  </dd>
                </div>
                <div className="kv">
                  <dt>Quantity breaks</dt>
                  <dd>
                    {String(record ? priceListBreakCount(record) : 0).padStart(
                      2,
                      "0",
                    )}
                  </dd>
                </div>
                {record?.ranges.length ? (
                  <div className="kv">
                    <dt>Periods</dt>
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
                title="Danger zone"
                id="price-list-danger-title"
                meta="Audited"
              />
              <div className="danger-zone">
                <p>
                  Deactivation stops this list resolving for new lines. Order
                  lines keep their prices.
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
            ? "Deactivate customer prices"
            : "Deactivate price list"
        }
        description={
          record
            ? `${record.name}. Order lines keep their prices.`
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
