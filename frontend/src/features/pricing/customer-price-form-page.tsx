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
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatMoneyGBP } from "@/features/ledger/format";
import { productsQueryOptions } from "@/features/master-data/queries";
import { customersQueryOptions } from "@/features/partners/queries";
import {
  createCustomerPrice,
  deactivateCustomerPrice,
  namedLabel,
  updateCustomerPrice,
  type CustomerPriceOut,
} from "./api";
import { apiErrorMessage, isConflict } from "./errors";
import {
  customerLabel,
  customerPickerColumns,
  productLabel,
  productPickerColumns,
} from "./picker-columns";
import { PricingPreviewPanel } from "./pricing-preview-panel";
import { customerPriceQueryOptions } from "./queries";
import {
  customerPriceSchema,
  type CustomerPriceFormValues,
} from "./schemas";

export interface CustomerPriceFormPageProps {
  customerPriceId?: string;
  canEdit: boolean;
}

const EMPTY_VALUES: CustomerPriceFormValues = {
  customerId: "",
  customerDisplay: "",
  productId: "",
  productDisplay: "",
  minQty: "1",
  unitPrice: "",
  validFrom: "",
  validTo: "",
  isActive: true,
};

function toFormValues(row: CustomerPriceOut): CustomerPriceFormValues {
  return {
    customerId: row.customer_id,
    customerDisplay: namedLabel(row.customer_code, row.customer_name, ""),
    productId: row.product_id,
    productDisplay: namedLabel(row.product_code, row.product_name, ""),
    minQty: row.min_qty,
    unitPrice: row.unit_price,
    validFrom: row.valid_from ?? "",
    validTo: row.valid_to ?? "",
    isActive: row.is_active,
  };
}

export function CustomerPriceFormPage({
  customerPriceId,
  canEdit,
}: CustomerPriceFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = customerPriceId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [productPickerOpen, setProductPickerOpen] = useState(false);

  const priceQuery = useQuery({
    ...customerPriceQueryOptions(customerPriceId ?? ""),
    enabled: editing,
  });
  const customersQuery = useQuery(customersQueryOptions({ pageSize: 100 }));
  const productsQuery = useQuery(productsQueryOptions({ pageSize: 100 }));

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<CustomerPriceFormValues>({
    resolver: zodResolver(customerPriceSchema),
    defaultValues: EMPTY_VALUES,
  });

  const isActive = useWatch({ control, name: "isActive" });
  const unitPrice = useWatch({ control, name: "unitPrice" });
  const selectedCustomerId = useWatch({ control, name: "customerId" });
  const customerDisplayValue = useWatch({ control, name: "customerDisplay" });
  const selectedProductId = useWatch({ control, name: "productId" });
  const productDisplayValue = useWatch({ control, name: "productDisplay" });
  const record = priceQuery.data?.data;

  const selectedCustomer = (customersQuery.data?.data ?? []).find(
    (row) => row.id === selectedCustomerId,
  );
  const customerDisplay = selectedCustomer
    ? customerLabel(selectedCustomer)
    : customerDisplayValue ||
      (selectedCustomerId && customersQuery.isPending ? "LOADING ..." : "");
  const selectedProduct = (productsQuery.data?.data ?? []).find(
    (row) => row.id === selectedProductId,
  );
  const productDisplay = selectedProduct
    ? productLabel(selectedProduct)
    : productDisplayValue ||
      (selectedProductId && productsQuery.isPending ? "LOADING ..." : "");

  useEffect(() => {
    if (!record) {
      return;
    }
    reset(toFormValues(record));
  }, [reset, record]);

  const save = useMutation({
    mutationFn: async (values: CustomerPriceFormValues) => {
      const base = {
        customer_id: values.customerId,
        product_id: values.productId,
        min_qty: values.minQty.trim(),
        unit_price: values.unitPrice.trim(),
        valid_from: values.validFrom.trim() || null,
        valid_to: values.validTo.trim() || null,
        is_active: values.isActive,
      };
      if (editing && customerPriceId) {
        return updateCustomerPrice(
          customerPriceId,
          base,
          priceQuery.data?.etag,
        );
      }
      return createCustomerPrice(base);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["pricing", "customer-prices"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["pricing", "customer-price"],
      });
      showToast(editing ? "CUSTOMER PRICE UPDATED." : "CUSTOMER PRICE CREATED.");
      void navigate({ to: "/sales/customer-prices" });
    },
    onError: (error) => {
      if (isConflict(error)) {
        setConflictError(
          apiErrorMessage(
            error,
            "THE CUSTOMER PRICE CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE CUSTOMER PRICE COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!customerPriceId) {
        throw new Error("NO CUSTOMER PRICE SELECTED.");
      }
      return deactivateCustomerPrice(customerPriceId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["pricing", "customer-prices"],
      });
      showToast("CUSTOMER PRICE DEACTIVATED. ORDER LINES KEEP THEIR PRICES.");
      setDeactivateOpen(false);
      void navigate({ to: "/sales/customer-prices" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE CUSTOMER PRICE COULD NOT BE DEACTIVATED."),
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
    const result = await priceQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing
    ? (record
        ? namedLabel(record.customer_code, record.customer_name, "EDIT CUSTOMER PRICE")
        : "EDIT CUSTOMER PRICE")
    : "NEW CUSTOMER PRICE";
  const subtitle = editing
    ? `${record ? namedLabel(record.product_code, record.product_name, "PRODUCT") : "PRODUCT"} · MIN QTY ${record?.min_qty ?? "—"}`
    : "CREATE A NEGOTIATED PRICE FOR ONE CUSTOMER AND PRODUCT";

  if (editing && priceQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT CUSTOMER PRICE"
          subtitle="LOADING CUSTOMER PRICE RECORD"
          breadcrumbs={[
            { label: "SALES" },
            { label: "CUSTOMER PRICES", to: "/sales/customer-prices" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING CUSTOMER PRICE</strong>
          READING THE CUSTOMER PRICE MASTER.
        </div>
      </>
    );
  }

  if (editing && priceQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT CUSTOMER PRICE"
          subtitle="THE CUSTOMER PRICE COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "SALES" },
            { label: "CUSTOMER PRICES", to: "/sales/customer-prices" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="customer-price-load-error">
          <PanelHead title="CUSTOMER PRICE" id="customer-price-load-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                priceQuery.error,
                "THE CUSTOMER PRICE COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void priceQuery.refetch()}>[ RETRY ]</Button>
              <Link className="btn" to="/sales/customer-prices">
                [ BACK TO CUSTOMER PRICES ]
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
          { label: "CUSTOMER PRICES", to: "/sales/customer-prices" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/sales/customer-prices">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="customer-price-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="customer-price-read-only">
                READ ONLY · sales:pricing:edit REQUIRED
              </span>
            )}
          </>
        }
      />
      <form id="customer-price-form" onSubmit={onSubmit} noValidate>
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
                data-testid="customer-price-conflict"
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
              aria-labelledby="customer-price-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="customer-price-identity">IDENTITY</h2>
                <span className="panel-meta">CUSTOMER PRICE MASTER</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="customer-price-customer"
                  label="CUSTOMER"
                  required
                  value={customerDisplay}
                  placeholder="OPEN THE RECORD PICKER"
                  hint="A CUSTOMER PRICE BEATS ANY PRICE LIST."
                  error={errors.customerId?.message}
                  disabled={!canEdit}
                  onBrowse={() => setCustomerPickerOpen(true)}
                  onClear={
                    selectedCustomerId
                      ? () => {
                          setValue("customerId", "", {
                            shouldDirty: true,
                            shouldValidate: true,
                          });
                          setValue("customerDisplay", "", {
                            shouldDirty: true,
                          });
                        }
                      : undefined
                  }
                  browseLabel="Browse customers"
                  testId="customer-price-customer-display"
                />
                <LookupField
                  id="customer-price-product"
                  label="PRODUCT"
                  required
                  value={productDisplay}
                  placeholder="OPEN THE RECORD PICKER"
                  hint="FOREIGN KEYS ARE PICKED, NEVER TYPED."
                  error={errors.productId?.message}
                  disabled={!canEdit}
                  onBrowse={() => setProductPickerOpen(true)}
                  onClear={
                    selectedProductId
                      ? () => {
                          setValue("productId", "", {
                            shouldDirty: true,
                            shouldValidate: true,
                          });
                          setValue("productDisplay", "", {
                            shouldDirty: true,
                          });
                        }
                      : undefined
                  }
                  browseLabel="Browse products"
                  testId="customer-price-product-display"
                />
                <Field
                  label="ACTIVE"
                  htmlFor="customer-price-active"
                  hint="INACTIVE PRICES NEVER RESOLVE FOR NEW LINES"
                >
                  <label className="check-control" htmlFor="customer-price-active">
                    <input
                      id="customer-price-active"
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
              aria-labelledby="customer-price-terms"
            >
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="customer-price-terms">PRICE TERMS</h2>
                <span className="panel-meta">QUANTITY BREAK · VALIDITY</span>
              </div>
              <div className="form-grid">
                <Field
                  label="MIN QTY"
                  htmlFor="customer-price-min-qty"
                  required
                  hint="SALES UOM QTY · GREATER THAN ZERO"
                  error={errors.minQty?.message}
                >
                  <Input
                    id="customer-price-min-qty"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("minQty")}
                  />
                </Field>
                <Field
                  label="UNIT PRICE (GBP)"
                  htmlFor="customer-price-unit-price"
                  required
                  hint={
                    unitPrice.trim()
                      ? `FORMATTED ${formatMoneyGBP(unitPrice)}`
                      : "DECIMAL STRING · 0 OR MORE"
                  }
                  error={errors.unitPrice?.message}
                >
                  <Input
                    id="customer-price-unit-price"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("unitPrice")}
                  />
                </Field>
                <Field
                  label="VALID FROM"
                  htmlFor="customer-price-valid-from"
                  hint="LEAVE BLANK FOR NO START BOUND"
                  error={errors.validFrom?.message}
                >
                  <Input
                    id="customer-price-valid-from"
                    type="date"
                    disabled={!canEdit}
                    {...register("validFrom")}
                  />
                </Field>
                <Field
                  label="VALID TO"
                  htmlFor="customer-price-valid-to"
                  hint="LEAVE BLANK FOR NO END BOUND"
                  error={errors.validTo?.message}
                >
                  <Input
                    id="customer-price-valid-to"
                    type="date"
                    disabled={!canEdit}
                    {...register("validTo")}
                  />
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label="Customer price record rail">
            <Panel aria-labelledby="customer-price-status-title">
              <PanelHead title="STATUS" id="customer-price-status-title" meta="PRICING" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>CUSTOMER</dt>
                    <dd>{record ? namedLabel(record.customer_code, record.customer_name, record.customer_id) : customerDisplay || "NEW"}</dd>
                  </div>
                  <div className="kv">
                    <dt>PRODUCT</dt>
                    <dd>{record ? namedLabel(record.product_code, record.product_name, record.product_id) : productDisplay || "NEW"}</dd>
                  </div>
                  <div className="kv">
                    <dt>MIN QTY</dt>
                    <dd>{record?.min_qty ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>UNIT PRICE</dt>
                    <dd>{record ? formatMoneyGBP(record.unit_price) : "—"}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && record?.is_active ? (
              <Panel aria-labelledby="customer-price-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="customer-price-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION STOPS THIS PRICE RESOLVING FOR NEW LINES.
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

      <PricingPreviewPanel
        ordinal="03"
        initialProductId={selectedProductId}
        initialCustomerId={selectedCustomerId}
      />

      <EntityPicker
        open={customerPickerOpen}
        title="SELECT CUSTOMER"
        searchLabel="Search customers"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Customers with negotiated prices."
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
          setValue("customerDisplay", customerLabel(row), {
            shouldDirty: true,
          });
          setCustomerPickerOpen(false);
        }}
        onClose={() => setCustomerPickerOpen(false)}
      />

      <EntityPicker
        open={productPickerOpen}
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
        caption="Products that can carry a negotiated price."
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
        addedKeys={selectedProductId ? [selectedProductId] : []}
        onSelect={(row) => {
          setValue("productId", row.id, {
            shouldDirty: true,
            shouldValidate: true,
          });
          setValue("productDisplay", productLabel(row), {
            shouldDirty: true,
          });
          setProductPickerOpen(false);
        }}
        onClose={() => setProductPickerOpen(false)}
      />

      <ConfirmDialog
        open={deactivateOpen}
        title="DEACTIVATE CUSTOMER PRICE"
        description={
          record
            ? `${namedLabel(record.customer_code, record.customer_name, record.customer_id)} · ${namedLabel(record.product_code, record.product_name, record.product_id)}. ORDER LINES KEEP THEIR PRICES.`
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
