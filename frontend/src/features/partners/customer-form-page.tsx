import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { formatMoneyGBP, normalizeMoney2dp } from "@/features/ledger/format";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  createCustomer,
  deactivateCustomer,
  updateCustomer,
  type CustomerGroupOut,
  type CustomerOut,
  type PaymentTermOut,
} from "./api";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import {
  customerGroupsQueryOptions,
  customerQueryOptions,
  paymentTermsQueryOptions,
} from "./queries";
import { customerSchema, type CustomerFormValues } from "./schemas";

export interface CustomerFormPageProps {
  customerId?: string;
  canEdit: boolean;
  canViewPaymentTerms: boolean;
  canViewCustomerGroups: boolean;
}

const EMPTY_VALUES: CustomerFormValues = {
  code: "",
  name: "",
  paymentTermId: "",
  customerGroupId: "",
  creditLimit: "0.00",
  creditHold: false,
  currency: "GBP",
  vatRegistrationNumber: "",
  taxStatus: "",
  email: "",
  phone: "",
  isActive: true,
};

function toFormValues(customer: CustomerOut): CustomerFormValues {
  return {
    code: customer.code,
    name: customer.name,
    paymentTermId: customer.payment_term_id ?? "",
    customerGroupId: customer.customer_group_id ?? "",
    creditLimit: normalizeMoney2dp(customer.credit_limit),
    creditHold: customer.credit_hold,
    currency: customer.currency,
    vatRegistrationNumber: customer.vat_registration_number ?? "",
    taxStatus: customer.tax_status ?? "",
    email: customer.email ?? "",
    phone: customer.phone ?? "",
    isActive: customer.is_active,
  };
}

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

const paymentTermPickerColumns: EntityPickerColumn<PaymentTermOut>[] = [
  {
    key: "code",
    header: "CODE",
    render: (term) => <span className="sku">{term.code}</span>,
  },
  {
    key: "name",
    header: "TERM",
    render: (term) => term.name,
  },
  {
    key: "days",
    header: "DAYS",
    numeric: true,
    render: (term) => `${term.days}`,
  },
  {
    key: "status",
    header: "STATUS",
    render: (term) => (term.is_active ? "ACTIVE" : "INACTIVE"),
  },
];

const customerGroupPickerColumns: EntityPickerColumn<CustomerGroupOut>[] = [
  {
    key: "code",
    header: "CODE",
    render: (group) => <span className="sku">{group.code}</span>,
  },
  {
    key: "name",
    header: "GROUP",
    render: (group) => group.name,
  },
  {
    key: "status",
    header: "STATUS",
    render: (group) => (group.is_active ? "ACTIVE" : "INACTIVE"),
  },
];

export function CustomerFormPage({
  customerId,
  canEdit,
  canViewPaymentTerms,
  canViewCustomerGroups,
}: CustomerFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = customerId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [paymentTermPickerOpen, setPaymentTermPickerOpen] = useState(false);
  const [customerGroupPickerOpen, setCustomerGroupPickerOpen] = useState(false);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const customerQuery = useQuery({
    ...customerQueryOptions(customerId ?? ""),
    enabled: editing,
  });
  const paymentTermsQuery = useQuery({
    ...paymentTermsQueryOptions({ pageSize: 100 }),
    enabled: canViewPaymentTerms,
  });
  const customerGroupsQuery = useQuery({
    ...customerGroupsQueryOptions({ pageSize: 100 }),
    enabled: canViewCustomerGroups,
  });

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<CustomerFormValues>({
    resolver: zodResolver(customerSchema),
    defaultValues: EMPTY_VALUES,
  });

  const isActive = useWatch({ control, name: "isActive" });
  const creditHold = useWatch({ control, name: "creditHold" });
  const creditLimit = useWatch({ control, name: "creditLimit" });
  const selectedPaymentTermId = useWatch({ control, name: "paymentTermId" });
  const selectedCustomerGroupId = useWatch({
    control,
    name: "customerGroupId",
  });
  const customer = customerQuery.data?.data;

  const selectedPaymentTerm = (paymentTermsQuery.data?.data ?? []).find(
    (term) => term.id === selectedPaymentTermId,
  );
  const paymentTermDisplay = selectedPaymentTerm
    ? `${selectedPaymentTerm.code} · ${selectedPaymentTerm.name}`
    : selectedPaymentTermId &&
        customer?.payment_term_id === selectedPaymentTermId
      ? selectedPaymentTermId
      : paymentTermsQuery.isPending && canViewPaymentTerms
        ? "LOADING ..."
        : "";

  const selectedCustomerGroup = (customerGroupsQuery.data?.data ?? []).find(
    (group) => group.id === selectedCustomerGroupId,
  );
  const customerGroupDisplay = selectedCustomerGroup
    ? `${selectedCustomerGroup.code} · ${selectedCustomerGroup.name}`
    : selectedCustomerGroupId &&
        customer?.customer_group_id === selectedCustomerGroupId
      ? selectedCustomerGroupId
      : customerGroupsQuery.isPending && canViewCustomerGroups
        ? "LOADING ..."
        : "";

  useEffect(() => {
    if (!customer) {
      return;
    }
    reset(toFormValues(customer));
  }, [reset, customer]);

  const save = useMutation({
    mutationFn: async (values: CustomerFormValues) => {
      const base = {
        name: values.name,
        payment_term_id: values.paymentTermId || null,
        credit_limit: normalizeMoney2dp(values.creditLimit),
        credit_hold: values.creditHold,
        currency: values.currency,
        vat_registration_number: values.vatRegistrationNumber.trim() || null,
        tax_status: values.taxStatus.trim() || null,
        customer_group_id: values.customerGroupId || null,
        email: values.email.trim() || null,
        phone: values.phone.trim() || null,
        is_active: values.isActive,
      };
      if (editing && customerId) {
        const currentEtag = customerQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            "THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.",
          );
        }
        return updateCustomer(customerId, base, currentEtag);
      }
      return createCustomer({ code: values.code, ...base });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["partners", "customers"] });
      void queryClient.invalidateQueries({ queryKey: ["partners", "customer"] });
      showToast(editing ? "CUSTOMER UPDATED." : "CUSTOMER CREATED.");
      void navigate({ to: "/master-data/customers" });
    },
    onError: (error) => {
      if (error instanceof Error && !("status" in error)) {
        setFormError(error.message);
        return;
      }
      if (isConflict(error)) {
        const field = conflictField(error);
        if (field === "code") {
          const message = apiErrorMessage(error, "THE CODE ALREADY EXISTS.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "THE CUSTOMER CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(apiErrorMessage(error, "THE CUSTOMER COULD NOT BE SAVED."));
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!customerId) {
        throw new Error("NO CUSTOMER SELECTED.");
      }
      return deactivateCustomer(customerId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["partners", "customers"] });
      showToast("CUSTOMER DEACTIVATED. HISTORY REMAINS.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/customers" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE CUSTOMER COULD NOT BE DEACTIVATED."),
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
    const result = await customerQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing ? (customer?.code ?? "EDIT CUSTOMER") : "NEW CUSTOMER";
  const subtitle = editing
    ? `${customer?.name ?? "CUSTOMER MASTER"} · LAST UPDATED ${formatStamp(customer?.updated_at)}`
    : "CREATE A CUSTOMER MASTER RECORD";

  if (editing && customerQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT CUSTOMER"
          subtitle="LOADING CUSTOMER RECORD"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "CUSTOMERS", to: "/master-data/customers" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING CUSTOMER</strong>
          READING THE CUSTOMER MASTER.
        </div>
      </>
    );
  }

  if (editing && customerQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT CUSTOMER"
          subtitle="THE CUSTOMER COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "CUSTOMERS", to: "/master-data/customers" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="customer-load-error">
          <PanelHead title="CUSTOMER" id="customer-load-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                customerQuery.error,
                "THE CUSTOMER COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void customerQuery.refetch()}>
                [ RETRY ]
              </Button>
              <Link className="btn" to="/master-data/customers">
                [ BACK TO CUSTOMERS ]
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
          { label: "MASTER DATA" },
          { label: "CUSTOMERS", to: "/master-data/customers" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/customers">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="customer-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="customer-read-only">
                READ ONLY · partners:customer:edit REQUIRED
              </span>
            )}
          </>
        }
      />
      <form id="customer-form" onSubmit={onSubmit} noValidate>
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
                data-testid="customer-conflict"
              >
                [!] {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="customer-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="customer-identity">IDENTITY</h2>
                <span className="panel-meta">CUSTOMER MASTER</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="customer-code"
                  required
                  hint={editing ? "IMMUTABLE AFTER USE" : "E.G. CUS-001"}
                  error={errors.code?.message}
                >
                  <Input
                    id="customer-code"
                    autoComplete="off"
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label="NAME"
                  htmlFor="customer-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="customer-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label="CURRENCY"
                  htmlFor="customer-currency"
                  required
                  hint="GBP IN V1"
                  error={errors.currency?.message}
                >
                  <Input
                    id="customer-currency"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("currency")}
                  />
                </Field>
                <Field
                  label="ACTIVE"
                  htmlFor="customer-active"
                  hint="INACTIVE CUSTOMERS CANNOT RECEIVE NEW ORDERS"
                >
                  <label className="check-control" htmlFor="customer-active">
                    <input
                      id="customer-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="customer-credit">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="customer-credit">PAYMENT &amp; CREDIT</h2>
                <span className="panel-meta">LIMITS · HOLDS</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="customer-payment-term"
                  label="PAYMENT TERM"
                  value={paymentTermDisplay}
                  placeholder="OPEN THE RECORD PICKER"
                  disabled={!canEdit || !canViewPaymentTerms}
                  hint={
                    canViewPaymentTerms
                      ? "OPTIONAL · FOREIGN KEYS ARE PICKED, NEVER TYPED."
                      : "THE PAYMENT TERM CATALOGUE REQUIRES partners:payment-term:view."
                  }
                  error={
                    errors.paymentTermId?.message ??
                    (canViewPaymentTerms && paymentTermsQuery.isError
                      ? "THE PAYMENT TERM CATALOGUE COULD NOT BE LOADED."
                      : undefined)
                  }
                  onBrowse={() => setPaymentTermPickerOpen(true)}
                  onClear={
                    selectedPaymentTermId
                      ? () =>
                          setValue("paymentTermId", "", {
                            shouldValidate: true,
                          })
                      : undefined
                  }
                  browseLabel="Browse payment terms"
                  testId="customer-payment-term-display"
                />
                <LookupField
                  id="customer-customer-group"
                  label="CUSTOMER GROUP"
                  value={customerGroupDisplay}
                  placeholder="OPEN THE RECORD PICKER"
                  disabled={!canEdit || !canViewCustomerGroups}
                  hint={
                    canViewCustomerGroups
                      ? "OPTIONAL · CARRIES THE DEFAULT PRICE LIST IN V1."
                      : "THE CUSTOMER GROUP CATALOGUE REQUIRES partners:customer-group:view."
                  }
                  error={
                    errors.customerGroupId?.message ??
                    (canViewCustomerGroups && customerGroupsQuery.isError
                      ? "THE CUSTOMER GROUP CATALOGUE COULD NOT BE LOADED."
                      : undefined)
                  }
                  onBrowse={() => setCustomerGroupPickerOpen(true)}
                  onClear={
                    selectedCustomerGroupId
                      ? () =>
                          setValue("customerGroupId", "", {
                            shouldValidate: true,
                          })
                      : undefined
                  }
                  browseLabel="Browse customer groups"
                  testId="customer-group-display"
                />
                <Field
                  label="CREDIT LIMIT (GBP)"
                  htmlFor="customer-credit-limit"
                  required
                  hint={
                    creditLimit.trim()
                      ? `FORMATTED ${formatMoneyGBP(creditLimit)}`
                      : "DECIMAL STRING · 0 OR MORE"
                  }
                  error={errors.creditLimit?.message}
                >
                  <Input
                    id="customer-credit-limit"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("creditLimit")}
                  />
                </Field>
                <Field
                  label="CREDIT HOLD"
                  htmlFor="customer-credit-hold"
                  hint="Blocks new order acknowledgements"
                >
                  <label
                    className="check-control"
                    htmlFor="customer-credit-hold"
                  >
                    <input
                      id="customer-credit-hold"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("creditHold")}
                    />
                    <span>{creditHold ? "ON HOLD" : "CLEAR"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="customer-tax">
              <div className="form-section-head">
                <span className="ordinal">03</span>
                <h2 id="customer-tax">TAX &amp; CONTACT</h2>
                <span className="panel-meta">VAT · CONTACTS</span>
              </div>
              <div className="form-grid">
                <Field
                  label="VAT REGISTRATION NUMBER"
                  htmlFor="customer-vat"
                  error={errors.vatRegistrationNumber?.message}
                >
                  <Input
                    id="customer-vat"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("vatRegistrationNumber")}
                  />
                </Field>
                <Field
                  label="TAX STATUS"
                  htmlFor="customer-tax-status"
                  error={errors.taxStatus?.message}
                >
                  <Input
                    id="customer-tax-status"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("taxStatus")}
                  />
                </Field>
                <Field
                  label="EMAIL"
                  htmlFor="customer-email"
                  error={errors.email?.message}
                >
                  <Input
                    id="customer-email"
                    type="email"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("email")}
                  />
                </Field>
                <Field
                  label="PHONE"
                  htmlFor="customer-phone"
                  error={errors.phone?.message}
                >
                  <Input
                    id="customer-phone"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("phone")}
                  />
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label="Customer record rail">
            <Panel aria-labelledby="customer-status-title">
              <PanelHead title="STATUS" id="customer-status-title" meta="MASTER DATA" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>CODE</dt>
                    <dd>{customer?.code ?? "NEW"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CREDIT LIMIT</dt>
                    <dd>{formatMoneyGBP(creditLimit)}</dd>
                  </div>
                  <div className="kv">
                    <dt>CREDIT HOLD</dt>
                    <dd>{creditHold ? "[ ON HOLD ]" : "[ CLEAR ]"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CREATED</dt>
                    <dd>{formatStamp(customer?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>UPDATED</dt>
                    <dd>{formatStamp(customer?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && customer?.is_active ? (
              <Panel aria-labelledby="customer-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="customer-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION BLOCKS NEW ORDERS. HISTORY REMAINS.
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
        open={paymentTermPickerOpen}
        title="SELECT PAYMENT TERM"
        searchLabel="Search payment terms"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Payment terms with code, name, days and status."
        records={paymentTermsQuery.data?.data ?? []}
        getKey={(term) => term.id}
        getSearchText={(term) => `${term.code} ${term.name}`}
        columns={paymentTermPickerColumns}
        loading={paymentTermsQuery.isPending}
        error={
          paymentTermsQuery.isError
            ? "THE PAYMENT TERM CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={selectedPaymentTermId ? [selectedPaymentTermId] : []}
        onSelect={(term) => {
          setValue("paymentTermId", term.id, { shouldValidate: true });
          setPaymentTermPickerOpen(false);
        }}
        onClose={() => setPaymentTermPickerOpen(false)}
      />

      <EntityPicker
        open={customerGroupPickerOpen}
        title="SELECT CUSTOMER GROUP"
        searchLabel="Search customer groups"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Customer groups with code, name and status."
        records={customerGroupsQuery.data?.data ?? []}
        getKey={(group) => group.id}
        getSearchText={(group) => `${group.code} ${group.name}`}
        columns={customerGroupPickerColumns}
        loading={customerGroupsQuery.isPending}
        error={
          customerGroupsQuery.isError
            ? "THE CUSTOMER GROUP CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={selectedCustomerGroupId ? [selectedCustomerGroupId] : []}
        onSelect={(group) => {
          setValue("customerGroupId", group.id, { shouldValidate: true });
          setCustomerGroupPickerOpen(false);
        }}
        onClose={() => setCustomerGroupPickerOpen(false)}
      />

      <ConfirmDialog
        open={deactivateOpen}
        title="DEACTIVATE CUSTOMER"
        description={
          customer
            ? `${customer.code} · ${customer.name}. HISTORY REMAINS.`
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
