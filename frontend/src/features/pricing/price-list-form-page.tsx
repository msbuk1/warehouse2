import { useEffect, useMemo, useState } from "react";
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
  priceListCustomerLabel,
  priceListProductCount,
  priceListRangeCount,
  rangePeriodLabel,
  updatePriceList,
  type PriceListCreateInput,
  type PriceListOut,
  type PriceListRangeInput,
  type PriceListUpdateInput,
} from "./api";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import { customerLabel, customerPickerColumns } from "./picker-columns";
import { PricingPreviewPanel } from "./pricing-preview-panel";
import { PriceListTreeEditor } from "./price-list-tree-editor";
import {
  invalidatePriceListQueries,
  priceListQueryOptions,
  pricingCategoriesQueryOptions,
  pricingProductsQueryOptions,
  pricingProductTypesQueryOptions,
} from "./queries";
import {
  makePriceListSchema,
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

function toFormValues(record: PriceListOut): PriceListFormValues {
  return {
    name: record.name,
    customerId: record.customer_id ?? "",
    isActive: record.is_active,
    ranges: record.ranges.map((range, rangeIndex) => ({
      key: range.id || `range-${rangeIndex}`,
      validFrom: range.valid_from ?? "",
      validTo: range.valid_to ?? "",
      products: range.products.map((product, productIndex) => ({
        key: product.id || `product-${rangeIndex}-${productIndex}`,
        productId: product.product_id,
        productCode: product.product_code ?? "",
        productName: product.product_name ?? "",
        productRrp: product.product_rrp ?? "",
        unitPrice: product.unit_price,
        breaks: product.breaks.map((breakRow, breakIndex) => ({
          key:
            breakRow.id ||
            `break-${rangeIndex}-${productIndex}-${breakIndex}`,
          minQty: breakRow.min_qty,
          unitPrice: breakRow.unit_price,
        })),
      })),
    })),
  };
}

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

export function PriceListFormPage({
  priceListId,
  canEdit,
  kind = "GENERAL",
}: PriceListFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = priceListId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);

  const idPrefix = kind === "CUSTOMER" ? "customer-price" : "price-list";
  const listPath:
    | "/sales/price-lists"
    | "/sales/customer-prices" =
    kind === "CUSTOMER" ? "/sales/customer-prices" : "/sales/price-lists";
  const listLabel = kind === "CUSTOMER" ? "CUSTOMER PRICES" : "PRICE LISTS";

  const listQuery = useQuery({
    ...priceListQueryOptions(priceListId ?? ""),
    enabled: editing,
  });
  const record = listQuery.data?.data;
  const customersQuery = useQuery({
    ...customersQueryOptions({ pageSize: 100 }),
    enabled: kind === "CUSTOMER" && !editing,
  });
  const productsQuery = useQuery(pricingProductsQueryOptions());
  const categoriesQuery = useQuery(pricingCategoriesQueryOptions());
  const productTypesQuery = useQuery(pricingProductTypesQueryOptions());

  const schema = useMemo(
    () =>
      makePriceListSchema({
        requireName: kind === "GENERAL",
        requireCustomer: kind === "CUSTOMER" && !editing,
      }),
    [editing, kind],
  );
  const {
    register,
    handleSubmit,
    reset,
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

  useEffect(() => {
    if (!record) {
      return;
    }
    reset(toFormValues(record));
  }, [record, reset]);

  const selectedCustomer = (customersQuery.data?.data ?? []).find(
    (customer) => customer.id === selectedCustomerId,
  );
  const customerDisplay =
    kind === "CUSTOMER"
      ? editing
        ? record
          ? priceListCustomerLabel(record)
          : ""
        : selectedCustomer
          ? customerLabel(selectedCustomer)
          : selectedCustomerId && customersQuery.isPending
            ? "LOADING ..."
            : ""
      : "";

  const products = productsQuery.data ?? [];
  const categories = categoriesQuery.data ?? [];
  const productTypes = productTypesQuery.data ?? [];
  const catalogsLoading =
    productsQuery.isPending ||
    categoriesQuery.isPending ||
    productTypesQuery.isPending;
  const catalogsError = productsQuery.isError
    ? "THE PRODUCT CATALOGUE COULD NOT BE LOADED."
    : categoriesQuery.isError
      ? "THE PRODUCT CATEGORIES COULD NOT BE LOADED."
      : productTypesQuery.isError
        ? "THE PRODUCT TYPES COULD NOT BE LOADED."
        : null;

  const save = useMutation({
    mutationFn: async (values: PriceListFormValues) => {
      const ranges = toRangesInput(values.ranges);
      if (editing && priceListId) {
        const body: PriceListUpdateInput = {
          name: values.name.trim(),
          is_active: values.isActive,
          ranges,
        };
        return updatePriceList(priceListId, body, listQuery.data?.etag);
      }
      const body: PriceListCreateInput = {
        name: values.name.trim() || null,
        customer_id: kind === "CUSTOMER" ? values.customerId : null,
        is_active: values.isActive,
        ranges,
      };
      return createPriceList(body);
    },
    onSuccess: () => {
      invalidatePriceListQueries(queryClient);
      showToast(
        kind === "CUSTOMER"
          ? editing
            ? "CUSTOMER PRICES UPDATED."
            : "CUSTOMER PRICES CREATED."
          : editing
            ? "PRICE LIST UPDATED."
            : "PRICE LIST CREATED.",
      );
      void navigate({ to: listPath });
    },
    onError: (error) => {
      if (isConflict(error) && conflictField(error) === null) {
        setConflictError(
          apiErrorMessage(
            error,
            "THE PRICE LIST CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(
          error,
          kind === "CUSTOMER"
            ? "THE CUSTOMER PRICES COULD NOT BE SAVED."
            : "THE PRICE LIST COULD NOT BE SAVED.",
        ),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!priceListId) {
        throw new Error("NO PRICE LIST SELECTED.");
      }
      return deactivatePriceList(priceListId, listQuery.data?.etag);
    },
    onSuccess: () => {
      invalidatePriceListQueries(queryClient);
      showToast(
        kind === "CUSTOMER"
          ? "CUSTOMER PRICES DEACTIVATED. ORDER LINES KEEP THEIR PRICES."
          : "PRICE LIST DEACTIVATED. ORDER LINES KEEP THEIR PRICES.",
      );
      setDeactivateOpen(false);
      void navigate({ to: listPath });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(
          error,
          kind === "CUSTOMER"
            ? "THE CUSTOMER PRICES COULD NOT BE DEACTIVATED."
            : "THE PRICE LIST COULD NOT BE DEACTIVATED.",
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
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const watchedProductCount = watchedRanges.reduce(
    (total, range) => total + range.products.length,
    0,
  );

  const title = editing
    ? record?.name ??
      (kind === "CUSTOMER" ? "EDIT CUSTOMER PRICES" : "EDIT PRICE LIST")
    : kind === "CUSTOMER"
      ? "NEW CUSTOMER PRICES"
      : "NEW PRICE LIST";
  const subtitle =
    editing && record
      ? `${priceListRangeCount(record)} RANGES · ${priceListProductCount(record)} PRODUCTS${
          kind === "CUSTOMER"
            ? ` · ${priceListCustomerLabel(record)}`
            : ""
        }`
      : kind === "CUSTOMER"
        ? "CHOOSE A CUSTOMER, THEN BUILD EFFECTIVE RANGES AND BREAKS"
        : "BUILD EFFECTIVE RANGES OF PRODUCTS AND QUANTITY BREAKS";

  if (editing && listQuery.isPending) {
    return (
      <>
        <PageHeader
          title={
            kind === "CUSTOMER" ? "EDIT CUSTOMER PRICES" : "EDIT PRICE LIST"
          }
          subtitle="LOADING PRICE LIST RECORD"
          breadcrumbs={[
            { label: "SALES" },
            { label: listLabel, to: listPath },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PRICE LIST</strong>
          READING THE PRICE LIST MASTER.
        </div>
      </>
    );
  }

  if (editing && listQuery.isError) {
    return (
      <>
        <PageHeader
          title={
            kind === "CUSTOMER" ? "EDIT CUSTOMER PRICES" : "EDIT PRICE LIST"
          }
          subtitle="THE PRICE LIST COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "SALES" },
            { label: listLabel, to: listPath },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="price-list-load-error">
          <PanelHead title="PRICE LIST" id="price-list-load-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                listQuery.error,
                "THE PRICE LIST COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void listQuery.refetch()}>[ RETRY ]</Button>
              <Link className="btn" to={listPath}>
                [ BACK TO {listLabel} ]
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
          { label: listLabel, to: listPath },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to={listPath}>
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form={`${idPrefix}-form`}
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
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
                READ ONLY · sales:pricing:edit REQUIRED
              </span>
            )}
          </>
        }
      />
      <form id={`${idPrefix}-form`} onSubmit={onSubmit} noValidate>
        <div className="editor-layout">
          <div>
            {formError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="price-list-form-error"
              >
                [!] {formError}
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
                [!] {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}

            <section
              className="form-section"
              aria-labelledby="price-list-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="price-list-identity">IDENTITY</h2>
                <span className="panel-meta">
                  {kind === "CUSTOMER"
                    ? "CUSTOMER PRICE STRUCTURE"
                    : "PRICE LIST MASTER"}
                </span>
              </div>
              <div className="form-grid">
                {kind === "CUSTOMER" ? (
                  editing ? (
                    <Field
                      label="CUSTOMER"
                      htmlFor={`${idPrefix}-customer`}
                      hint="CUSTOMER IS FIXED ON THIS PRICE STRUCTURE"
                    >
                      <Input
                        id={`${idPrefix}-customer`}
                        data-testid="customer-price-customer-display"
                        value={customerDisplay}
                        readOnly
                        disabled
                      />
                    </Field>
                  ) : (
                    <LookupField
                      id={`${idPrefix}-customer`}
                      label="CUSTOMER"
                      required
                      value={customerDisplay}
                      placeholder="OPEN THE RECORD PICKER"
                      hint="ONE CUSTOMER PRICE STRUCTURE PER CUSTOMER."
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
                  )
                ) : null}
                <Field
                  label="NAME"
                  htmlFor={`${idPrefix}-name`}
                  required={kind === "GENERAL"}
                  hint={
                    kind === "CUSTOMER"
                      ? "OPTIONAL · LEAVE BLANK TO AUTO-NAME FROM THE CUSTOMER CODE"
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
                  label="ACTIVE"
                  htmlFor={`${idPrefix}-active`}
                  hint="INACTIVE LISTS NEVER RESOLVE FOR NEW LINES"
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
                    <span>{isActive ? "ON" : "OFF"}</span>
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
                <h2 id="price-list-ranges">EFFECTIVE RANGES</h2>
                <span className="panel-meta">DATES · PRODUCTS · BREAKS</span>
              </div>
              {errors.ranges?.message ? (
                <div
                  className="error-state"
                  role="alert"
                  data-testid="price-list-ranges-error"
                >
                  [!] {errors.ranges.message}
                </div>
              ) : null}
              <Controller
                control={control}
                name="ranges"
                render={({ field }) => (
                  <PriceListTreeEditor
                    idPrefix={idPrefix}
                    value={field.value}
                    onChange={field.onChange}
                    errors={errors}
                    disabled={!canEdit}
                    products={products}
                    categories={categories}
                    productTypes={productTypes}
                    catalogsLoading={catalogsLoading}
                    catalogsError={catalogsError}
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
                title="STATUS"
                id="price-list-status-title"
                meta="PRICING"
              />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  {kind === "CUSTOMER" ? (
                    <div className="kv">
                      <dt>CUSTOMER</dt>
                      <dd>{customerDisplay || "NEW"}</dd>
                    </div>
                  ) : null}
                  <div className="kv">
                    <dt>RANGES</dt>
                    <dd>{String(watchedRanges.length).padStart(2, "0")}</dd>
                  </div>
                  <div className="kv">
                    <dt>PRODUCTS</dt>
                    <dd>
                      {String(watchedProductCount).padStart(2, "0")}
                    </dd>
                  </div>
                  {record?.ranges.length ? (
                    <div className="kv">
                      <dt>PERIODS</dt>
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

            {editing && canEdit && record?.is_active ? (
              <Panel aria-labelledby="price-list-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="price-list-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION STOPS THIS LIST RESOLVING FOR NEW LINES.
                    ORDER LINES KEEP THEIR PRICES.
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

      {kind === "CUSTOMER" ? (
        <PricingPreviewPanel
          ordinal="03"
          initialCustomerId={selectedCustomerId}
        />
      ) : null}

      {kind === "CUSTOMER" && !editing ? (
        <EntityPicker
          open={customerPickerOpen}
          title="SELECT CUSTOMER"
          searchLabel="Search customers"
          searchPlaceholder="SEARCH CODE OR NAME"
          caption="Customers that can have one price structure."
          records={customersQuery.data?.data ?? []}
          getKey={(row) => row.id}
          getSearchText={(row) => `${row.code} ${row.name}`}
          columns={customerPickerColumns}
          loading={customersQuery.isPending}
          error={
            customersQuery.isError
              ? "THE CUSTOMER CATALOGUE COULD NOT BE LOADED."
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

      <ConfirmDialog
        open={deactivateOpen}
        title={
          kind === "CUSTOMER"
            ? "DEACTIVATE CUSTOMER PRICES"
            : "DEACTIVATE PRICE LIST"
        }
        description={
          record
            ? `${record.name}. ORDER LINES KEEP THEIR PRICES.`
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
