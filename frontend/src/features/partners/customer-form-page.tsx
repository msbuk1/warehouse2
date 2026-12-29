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
import { VatCodePicker } from "@/features/ledger/vat-code-picker";
import { PostingAccountsPanel } from "@/features/ledger/posting-accounts-panel";
import { DimensionDefaultsPanel } from "@/features/ledger/dimension-defaults-panel";
import { PartyDesignSection } from "@/features/documents/party-design-section";
import { bankAccountsQueryOptions } from "@/features/banking/queries";
import { Select } from "@/components/ui/select";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { ReasonDialog } from "@/features/ledger/reason-dialog";
import { AccountHistorySection } from "@/features/credit-control/account-history-section";
import type { FulfilmentMethodOut } from "@/features/fulfilment-methods/api";
import { fulfilmentMethodSummary } from "@/features/fulfilment-methods/labels";
import { fulfilmentMethodsQueryOptions } from "@/features/fulfilment-methods/queries";
import { t } from "@/lib/labels";
import {
  createCustomer,
  deactivateCustomer,
  maskedBankLabel,
  setCustomerCreditHold,
  updateCustomer,
  type CustomerGroupOut,
  type CustomerOut,
  type PaymentTermOut,
} from "./api";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import { BankDetailsSection } from "./bank-details-section";
import { DeliveryAddressesSection } from "./delivery-addresses-section";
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
  canViewBankDetails: boolean;
  canEditBankDetails: boolean;
  canViewVatCodes: boolean;
  /** accounting:determination:view — gates the posting-accounts panel. */
  canViewPostingAccounts?: boolean;
  /** accounting:determination:edit — gates CHANGE on the panel. */
  canEditPostingAccounts?: boolean;
  /** documents:design:edit — gates the party acknowledgement design section. */
  canDesignDocuments?: boolean;
  /** partners:customer:hold — gates the credit-hold place/lift buttons. */
  canHoldCustomer?: boolean;
  /** sales:creditcontrol:view — gates account history and promises reads. */
  canViewCreditControl?: boolean;
  /** sales:creditcontrol:manage — gates promise create/cancel/break. */
  canManageCreditControl?: boolean;
  /** sales:fulfilment-method:view — gates the fulfilment method picker. */
  canViewFulfilmentMethods?: boolean;
}

const EMPTY_VALUES: CustomerFormValues = {
  code: "",
  name: "",
  defaultBankAccountId: "",
  paymentTermId: "",
  customerGroupId: "",
  fulfilmentMethodId: "",
  creditLimit: "0.00",
  currency: "GBP",
  vatRegistrationNumber: "",
  taxStatus: "",
  vatCodeId: "",
  email: "",
  phone: "",
  addressLine1: "",
  addressLine2: "",
  city: "",
  county: "",
  postcode: "",
  countryCode: "",
  isActive: true,
};

function toFormValues(customer: CustomerOut): CustomerFormValues {
  return {
    code: customer.code,
    name: customer.name,
    defaultBankAccountId: customer.default_bank_account_id ?? "",
    paymentTermId: customer.payment_term_id ?? "",
    customerGroupId: customer.customer_group_id ?? "",
    fulfilmentMethodId: customer.fulfilment_method_id ?? "",
    creditLimit: normalizeMoney2dp(customer.credit_limit),
    currency: customer.currency,
    vatRegistrationNumber: customer.vat_registration_number ?? "",
    taxStatus: customer.tax_status ?? "",
    vatCodeId: customer.vat_code_id ?? "",
    email: customer.email ?? "",
    phone: customer.phone ?? "",
    addressLine1: customer.address_line1 ?? "",
    addressLine2: customer.address_line2 ?? "",
    city: customer.city ?? "",
    county: customer.county ?? "",
    postcode: customer.postcode ?? "",
    countryCode: customer.country_code ?? "",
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
    header: t("common.code", "Code"),
    render: (term) => <span className="sku">{term.code}</span>,
  },
  {
    key: "name",
    header: t("partners.term", "Term"),
    render: (term) => term.name,
  },
  {
    key: "days",
    header: t("partners.days", "Days"),
    numeric: true,
    render: (term) => `${term.days}`,
  },
  {
    key: "status",
    header: t("common.status", "Status"),
    render: (term) => (term.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")),
  },
];

const customerGroupPickerColumns: EntityPickerColumn<CustomerGroupOut>[] = [
  {
    key: "code",
    header: t("common.code", "Code"),
    render: (group) => <span className="sku">{group.code}</span>,
  },
  {
    key: "name",
    header: t("partners.group", "Group"),
    render: (group) => group.name,
  },
  {
    key: "status",
    header: t("common.status", "Status"),
    render: (group) => (group.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")),
  },
];

const fulfilmentMethodPickerColumns: EntityPickerColumn<FulfilmentMethodOut>[] = [
  {
    key: "code",
    header: t("common.code", "Code"),
    render: (method) => <span className="sku">{method.code}</span>,
  },
  {
    key: "name",
    header: t("common.name", "Name"),
    render: (method) => method.name,
  },
  {
    key: "summary",
    header: t("common.settings", "Settings"),
    render: (method) => fulfilmentMethodSummary(method),
  },
  {
    key: "status",
    header: t("common.status", "Status"),
    render: (method) => (method.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")),
  },
];

export function CustomerFormPage({
  customerId,
  canEdit,
  canViewPaymentTerms,
  canViewCustomerGroups,
  canViewBankDetails,
  canEditBankDetails,
  canViewVatCodes,
  canViewPostingAccounts,
  canEditPostingAccounts,
  canDesignDocuments = false,
  canHoldCustomer = false,
  canViewCreditControl = false,
  canManageCreditControl = false,
  canViewFulfilmentMethods = true,
}: CustomerFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = customerId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [paymentTermPickerOpen, setPaymentTermPickerOpen] = useState(false);
  const [customerGroupPickerOpen, setCustomerGroupPickerOpen] = useState(false);
  const [fulfilmentMethodPickerOpen, setFulfilmentMethodPickerOpen] = useState(false);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [holdDialogOpen, setHoldDialogOpen] = useState(false);
  const [holdError, setHoldError] = useState<string | null>(null);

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
  const fulfilmentMethodsQuery = useQuery({
    ...fulfilmentMethodsQueryOptions({ isActive: true, pageSize: 100 }),
    enabled: canViewFulfilmentMethods,
  });
  const bankAccountsQuery = useQuery({
    ...bankAccountsQueryOptions({ pageSize: 100 }),
    retry: false,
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
  const creditLimit = useWatch({ control, name: "creditLimit" });
  const selectedPaymentTermId = useWatch({ control, name: "paymentTermId" });
  const selectedCustomerGroupId = useWatch({
    control,
    name: "customerGroupId",
  });
  const selectedFulfilmentMethodId = useWatch({
    control,
    name: "fulfilmentMethodId",
  });
  const selectedVatCodeId = useWatch({ control, name: "vatCodeId" });
  const customer = customerQuery.data?.data;
  // Credit hold is server-owned state (changed only via the hold/unhold
  // commands with a reason), read from the loaded record, never the form.
  const creditHold = customer?.credit_hold ?? false;

  const selectedPaymentTerm = (paymentTermsQuery.data?.data ?? []).find(
    (term) => term.id === selectedPaymentTermId,
  );
  const paymentTermDisplay = selectedPaymentTerm
    ? `${selectedPaymentTerm.code} · ${selectedPaymentTerm.name}`
    : selectedPaymentTermId &&
        customer?.payment_term_id === selectedPaymentTermId
      ? selectedPaymentTermId
      : paymentTermsQuery.isPending && canViewPaymentTerms
        ? t("common.loading-2", "Loading…")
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
        ? t("common.loading-2", "Loading…")
        : "";

  const selectedFulfilmentMethod = (
    fulfilmentMethodsQuery.data?.data ?? []
  ).find((method) => method.id === selectedFulfilmentMethodId);
  const fulfilmentMethodDisplay = selectedFulfilmentMethod
    ? `${selectedFulfilmentMethod.code} · ${selectedFulfilmentMethod.name}`
    : selectedFulfilmentMethodId &&
        customer?.fulfilment_method_id === selectedFulfilmentMethodId
      ? selectedFulfilmentMethodId
      : fulfilmentMethodsQuery.isPending && canViewFulfilmentMethods
        ? t("common.loading-2", "Loading…")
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
        // Feature 13: explicit null clears the default (backend UNSET semantics).
        default_bank_account_id: values.defaultBankAccountId || null,
        payment_term_id: values.paymentTermId || null,
        credit_limit: normalizeMoney2dp(values.creditLimit),
        currency: values.currency,
        vat_registration_number: values.vatRegistrationNumber.trim() || null,
        tax_status: values.taxStatus.trim() || null,
        vat_code_id: values.vatCodeId || null,
        customer_group_id: values.customerGroupId || null,
        fulfilment_method_id: values.fulfilmentMethodId || null,
        email: values.email.trim() || null,
        phone: values.phone.trim() || null,
        address_line1: values.addressLine1.trim() || null,
        address_line2: values.addressLine2.trim() || null,
        city: values.city.trim() || null,
        county: values.county.trim() || null,
        postcode: values.postcode.trim() || null,
        country_code: values.countryCode.trim().toUpperCase() || null,
        is_active: values.isActive,
      };
      if (editing && customerId) {
        const currentEtag = customerQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            t(
              "common.the-record-etag-is-not-available-reload",
              "The record ETag is not available. Reload the record and try again.",
            ),
          );
        }
        return updateCustomer(customerId, base, currentEtag);
      }
      return createCustomer({ code: values.code, ...base });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["partners", "customers"] });
      void queryClient.invalidateQueries({ queryKey: ["partners", "customer"] });
      // An address marked same as billing follows this record (CDA-03).
      void queryClient.invalidateQueries({
        queryKey: ["partners", "delivery-addresses"],
      });
      showToast(editing ? t("partners.customer-updated", "Customer updated.") : t("partners.customer-created", "Customer created."));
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
          const message = apiErrorMessage(error, t("common.the-code-already-exists", "The code already exists."));
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            t(
              "partners.the-customer-changed-since-this-form-was",
              "The customer changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(apiErrorMessage(error, t("partners.the-customer-could-not-be-saved", "The customer could not be saved.")));
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!customerId) {
        throw new Error(t("partners.no-customer-selected", "No customer selected."));
      }
      return deactivateCustomer(customerId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["partners", "customers"] });
      showToast(t("partners.customer-deactivated-history-remains", "Customer deactivated. History remains."));
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/customers" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("partners.the-customer-could-not-be-deactivated", "The customer could not be deactivated.")),
      );
    },
  });

  const creditHoldMutation = useMutation({
    mutationFn: (reason: string) => {
      if (!customerId) {
        throw new Error(t("partners.no-customer-selected", "No customer selected."));
      }
      return setCustomerCreditHold(customerId, !creditHold, reason.trim());
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["partners", "customers"] });
      void queryClient.invalidateQueries({ queryKey: ["partners", "customer"] });
      showToast(creditHold ? t("partners.credit-hold-lifted", "Credit hold lifted.") : t("partners.credit-hold-placed", "Credit hold placed."));
      setHoldDialogOpen(false);
      setHoldError(null);
    },
    onError: (error) => {
      setHoldError(
        apiErrorMessage(error, t("partners.the-credit-hold-could-not-be-changed", "The credit hold could not be changed.")),
      );
    },
  });

  const confirmCreditHold = (reason: string) => {
    if (reason.trim().length < 3) {
      setHoldError(t(
        "partners.a-reason-of-at-least-3-characters",
        "A reason of at least 3 characters is required.",
      ));
      return;
    }
    setHoldError(null);
    creditHoldMutation.mutate(reason.trim());
  };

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

  const title = editing ? (customer?.code ?? t("partners.edit-customer", "Edit customer")) : t("partners.new-customer", "New customer");
  const subtitle = editing
    ? t(
      "partners.customer-last-updated-updated-at",
      "{customer} · Last updated {updatedAt}",
      { customer: customer?.name ?? t("partners.customer-master", "Customer master"), updatedAt: formatStamp(customer?.updated_at) },
    )
    : t("partners.create-a-customer-master-record", "Create a customer master record");

  if (editing && customerQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("partners.edit-customer", "Edit customer")}
          subtitle={t("partners.loading-customer-record", "Loading customer record")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("partners.customers", "Customers"), to: "/master-data/customers" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("partners.loading-customer", "Loading customer")}</strong>
          {t("partners.reading-the-customer-master", "Reading the customer master.")}
        </div>
      </>
    );
  }

  if (editing && customerQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("partners.edit-customer", "Edit customer")}
          subtitle={t("partners.the-customer-could-not-be-loaded", "The customer could not be loaded")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("partners.customers", "Customers"), to: "/master-data/customers" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="customer-load-error">
          <PanelHead title={t("common.customer", "Customer")} id="customer-load-error" meta="!" />
          <PanelBody>
            <div className="error-state" role="alert">
              {" "}
              {apiErrorMessage(
                customerQuery.error,
                t("partners.the-customer-could-not-be-loaded-2", "The customer could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void customerQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              <Link className="btn" to="/master-data/customers">
                {t("partners.back-to-customers", "Back to customers")}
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
          { label: t("common.master-data-2", "Master data") },
          { label: t("partners.customers", "Customers"), to: "/master-data/customers" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/customers">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="customer-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="customer-read-only">
                {t(
                  "partners.read-only-partners-customer-edit-required",
                  "Read only · partners:customer:edit required",
                )}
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
                {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="customer-conflict"
              >
                {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    {t("common.reload-record", "Reload record")}
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="customer-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="customer-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("partners.customer-master", "Customer master")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="customer-code"
                  required
                  hint={editing ? t("partners.immutable-after-use", "Immutable after use") : t("partners.e-g-cus-001", "e.g. CUS-001")}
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
                  label={t("common.name", "Name")}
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
                  label={t("common.currency", "Currency")}
                  htmlFor="customer-currency"
                  required
                  hint={t("partners.gbp-in-v1", "GBP in V1")}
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
                  label={t("common.active", "Active")}
                  htmlFor="customer-active"
                  hint={t(
                    "partners.inactive-customers-cannot-receive-new-orders",
                    "Inactive customers cannot receive new orders",
                  )}
                >
                  <label className="check-control" htmlFor="customer-active">
                    <input
                      id="customer-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="customer-credit">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="customer-credit">{t("partners.payment-credit", "Payment & credit")}</h2>
                <span className="panel-meta">{t("partners.limits-holds", "Limits · Holds")}</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="customer-payment-term"
                  label={t("partners.payment-term", "Payment term")}
                  value={paymentTermDisplay}
                  placeholder={t("common.open-the-record-picker", "Open the record picker")}
                  disabled={!canEdit || !canViewPaymentTerms}
                  hint={
                    canViewPaymentTerms
                      ? t(
                        "partners.optional-foreign-keys-are-picked-never-typed",
                        "Optional · Foreign keys are picked, never typed.",
                      )
                      : t(
                        "partners.the-payment-term-catalogue-requires-partners-payment",
                        "The payment term catalogue requires partners:payment-term:view.",
                      )
                  }
                  error={
                    errors.paymentTermId?.message ??
                    (canViewPaymentTerms && paymentTermsQuery.isError
                      ? t(
                        "partners.the-payment-term-catalogue-could-not-be",
                        "The payment term catalogue could not be loaded.",
                      )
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
                  browseLabel={t("partners.browse-payment-terms", "Browse payment terms")}
                  testId="customer-payment-term-display"
                />
                <LookupField
                  id="customer-customer-group"
                  label={t("common.customer-group", "Customer group")}
                  value={customerGroupDisplay}
                  placeholder={t("common.open-the-record-picker", "Open the record picker")}
                  disabled={!canEdit || !canViewCustomerGroups}
                  hint={
                    canViewCustomerGroups
                      ? t(
                        "partners.optional-carries-the-default-price-list-in",
                        "Optional · Carries the default price list in V1.",
                      )
                      : t(
                        "partners.the-customer-group-catalogue-requires-partners-customer",
                        "The customer group catalogue requires partners:customer-group:view.",
                      )
                  }
                  error={
                    errors.customerGroupId?.message ??
                    (canViewCustomerGroups && customerGroupsQuery.isError
                      ? t(
                        "partners.the-customer-group-catalogue-could-not-be",
                        "The customer group catalogue could not be loaded.",
                      )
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
                  browseLabel={t("common.browse-customer-groups", "Browse customer groups")}
                  testId="customer-group-display"
                />
                <LookupField
                  id="customer-fulfilment-method"
                  label={t("common.fulfilment-method", "Fulfilment method")}
                  value={fulfilmentMethodDisplay}
                  placeholder={t("common.company-default", "Company default")}
                  disabled={!canEdit || !canViewFulfilmentMethods}
                  hint={
                    canViewFulfilmentMethods
                      ? t(
                        "partners.optional-new-orders-inherit-it-blank-uses",
                        "Optional · New orders inherit it; blank uses the company default.",
                      )
                      : t(
                        "partners.the-fulfilment-method-settings-require-sales-fulfilment",
                        "The fulfilment method settings require sales:fulfilment-method:view.",
                      )
                  }
                  error={
                    errors.fulfilmentMethodId?.message ??
                    (canViewFulfilmentMethods && fulfilmentMethodsQuery.isError
                      ? t(
                        "common.the-fulfilment-methods-could-not-be-loaded",
                        "The fulfilment methods could not be loaded.",
                      )
                      : undefined)
                  }
                  onBrowse={() => setFulfilmentMethodPickerOpen(true)}
                  onClear={
                    selectedFulfilmentMethodId
                      ? () =>
                          setValue("fulfilmentMethodId", "", {
                            shouldValidate: true,
                          })
                      : undefined
                  }
                  browseLabel={t("partners.browse-fulfilment-methods", "Browse fulfilment methods")}
                  testId="customer-fulfilment-method-display"
                />
                <Field
                  label={t("partners.credit-limit-gbp", "Credit limit, GBP")}
                  htmlFor="customer-credit-limit"
                  required
                  hint={
                    creditLimit.trim()
                      ? t(
                        "partners.formatted-credit-limit",
                        "Formatted {creditLimit}",
                        { creditLimit: formatMoneyGBP(creditLimit) },
                      )
                      : t("partners.decimal-string-0-or-more", "Decimal string · 0 or more")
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
                  label={t("partners.credit-hold", "Credit hold")}
                  htmlFor="customer-credit-hold-status"
                  hint={t("partners.blocks-new-order-acknowledgements", "Blocks new order acknowledgements")}
                >
                  <div className="form-actions-inline">
                    <span
                      id="customer-credit-hold-status"
                      data-testid="customer-credit-hold-status"
                    >
                      <StatusPill tone={creditHold ? "danger" : "success"}>
                        {creditHold ? t("partners.on-hold", "On hold") : t("partners.clear", "Clear")}
                      </StatusPill>
                    </span>
                    {editing && canHoldCustomer ? (
                      <Button
                        type="button"
                        disabled={creditHoldMutation.isPending}
                        onClick={() => {
                          setHoldError(null);
                          setHoldDialogOpen(true);
                        }}
                      >
                        {creditHold ? t("partners.lift-hold", "Lift hold") : t("partners.place-hold", "Place hold")}
                      </Button>
                    ) : null}
                  </div>
                </Field>
                <Field
                  label={t("partners.default-company-bank-account", "Default company bank account")}
                  htmlFor="customer-default-bank-account"
                  hint={t(
                    "partners.settles-customer-receipts-when-the-entry-does",
                    "Settles customer receipts when the entry does not pick one · Clearable",
                  )}
                  error={errors.defaultBankAccountId?.message}
                >
                  <Select
                    id="customer-default-bank-account"
                    aria-label={t("partners.default-company-bank-account", "Default company bank account")}
                    data-testid="customer-default-bank-account"
                    disabled={!canEdit}
                    {...register("defaultBankAccountId")}
                  >
                    <option value="">{t("partners.no-default-bank-account", "No default bank account")}</option>
                    {(bankAccountsQuery.data?.data ?? []).map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name}
                      </option>
                    ))}
                    {(() => {
                      const currentId = customer?.default_bank_account_id ?? "";
                      const known = (bankAccountsQuery.data?.data ?? []).some(
                        (account) => account.id === currentId,
                      );
                      return currentId && !known ? (
                        <option value={currentId}>{currentId}</option>
                      ) : null;
                    })()}
                  </Select>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="customer-tax">
              <div className="form-section-head">
                <span className="ordinal">03</span>
                <h2 id="customer-tax">{t("partners.tax-contact", "Tax & contact")}</h2>
                <span className="panel-meta">{t("partners.vat-contacts", "VAT · Contacts")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("partners.vat-registration-number", "VAT registration number")}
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
                  label={t("partners.tax-status", "Tax status")}
                  htmlFor="customer-tax-status"
                  hint={t(
                    "partners.informational-only-vat-behaviour-comes-from-the",
                    "Informational only · VAT behaviour comes from the default VAT code",
                  )}
                  error={errors.taxStatus?.message}
                >
                  <Input
                    id="customer-tax-status"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("taxStatus")}
                  />
                </Field>
                <VatCodePicker
                  id="customer-vat-code"
                  label={t("partners.default-vat-code", "Default VAT code")}
                  value={selectedVatCodeId}
                  onChange={(id) =>
                    setValue("vatCodeId", id, { shouldValidate: true })
                  }
                  canViewVatCodes={canViewVatCodes}
                  disabled={!canEdit}
                  placeholder={t("partners.no-default-vat-code", "No default VAT code")}
                  fallbackLabel={
                    selectedVatCodeId && customer?.vat_code_id === selectedVatCodeId
                      ? selectedVatCodeId
                      : undefined
                  }
                  error={errors.vatCodeId?.message}
                  browseLabel={t("common.browse-vat-codes", "Browse VAT codes")}
                  testId="customer-vat-code-display"
                />
                <Field
                  label={t("common.email", "Email")}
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
                  label={t("common.phone", "Phone")}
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

            <section className="form-section" aria-labelledby="customer-address">
              <div className="form-section-head">
                <span className="ordinal">04</span>
                <h2 id="customer-address">{t("partners.billing-address", "Billing address")}</h2>
                <span className="panel-meta">{t("partners.used-on-invoices-and-statements", "Used on invoices and statements")}</span>
              </div>
              <div className="form-grid">
                <Field label={t("common.address-line-1", "Address line 1")} htmlFor="customer-address-line1" error={errors.addressLine1?.message}>
                  <Input id="customer-address-line1" autoComplete="off" disabled={!canEdit} {...register("addressLine1")} />
                </Field>
                <Field label={t("partners.address-line-2", "Address line 2")} htmlFor="customer-address-line2" error={errors.addressLine2?.message}>
                  <Input id="customer-address-line2" autoComplete="off" disabled={!canEdit} {...register("addressLine2")} />
                </Field>
                <Field label={t("partners.city", "City")} htmlFor="customer-city" error={errors.city?.message}>
                  <Input id="customer-city" autoComplete="off" disabled={!canEdit} {...register("city")} />
                </Field>
                <Field label={t("partners.county", "County")} htmlFor="customer-county" error={errors.county?.message}>
                  <Input id="customer-county" autoComplete="off" disabled={!canEdit} {...register("county")} />
                </Field>
                <Field label={t("common.postcode", "Postcode")} htmlFor="customer-postcode" error={errors.postcode?.message}>
                  <Input id="customer-postcode" autoComplete="off" disabled={!canEdit} {...register("postcode")} />
                </Field>
                <Field label={t("partners.country-code", "Country code")} htmlFor="customer-country-code" hint={t("partners.iso-alpha-2-code-e-g-gb", "ISO alpha-2 code (e.g. GB)")} error={errors.countryCode?.message}>
                  <Input id="customer-country-code" autoComplete="off" maxLength={2} disabled={!canEdit} {...register("countryCode")} />
                </Field>
              </div>
            </section>

            <DeliveryAddressesSection
              customer={customer ?? null}
              canEdit={canEdit}
              ordinal="05"
            />

            <BankDetailsSection
              recordType="customer"
              recordId={customerId ?? ""}
              editing={editing}
              partnerLabel={customer ? `${customer.code} · ${customer.name}` : t("common.customer", "Customer")}
              hasBankDetails={customer?.has_bank_details ?? false}
              accountNumberMasked={customer?.account_number_masked ?? null}
              canViewBankDetails={canViewBankDetails}
              canEditBankDetails={canEditBankDetails}
              ordinal="06"
            />

            <PostingAccountsPanel
              kind="customer"
              customerId={customerId}
              canView={canViewPostingAccounts ?? false}
              canEdit={canEditPostingAccounts ?? false}
              ordinal="07"
            />

            <DimensionDefaultsPanel
              ownerType="customer"
              ownerId={customerId}
              canEdit={canEdit}
              ordinal="08"
            />

            {editing && canDesignDocuments ? (
              <PartyDesignSection
                partyKind="customer"
                partyId={customerId}
                ordinal="09"
              />
            ) : null}

            {editing && customerId && canViewCreditControl ? (
              <AccountHistorySection
                customerId={customerId}
                canView={canViewCreditControl}
                canManage={canManageCreditControl}
                historyOrdinal="11"
                promisesOrdinal="10"
              />
            ) : null}
          </div>

          <aside className="rail" aria-label={t("partners.customer-record-rail", "Customer record rail")}>
            <Panel aria-labelledby="customer-status-title">
              <PanelHead title={t("common.status", "Status")} id="customer-status-title" meta={t("common.master-data-2", "Master data")} />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>{t("common.code", "Code")}</dt>
                    <dd>{customer?.code ?? t("common.new", "New")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("partners.credit-limit", "Credit limit")}</dt>
                    <dd>{formatMoneyGBP(creditLimit)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("partners.credit-hold", "Credit hold")}</dt>
                    <dd>{creditHold ? t("partners.on-hold", "On hold") : t("partners.clear", "Clear")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.bank-account", "Bank account")}</dt>
                    <dd>{customer ? maskedBankLabel(customer) : "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.created", "Created")}</dt>
                    <dd>{formatStamp(customer?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.updated", "Updated")}</dt>
                    <dd>{formatStamp(customer?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && customer?.is_active ? (
              <Panel aria-labelledby="customer-danger-title">
                <PanelHead
                  title={t("common.danger-zone", "Danger zone")}
                  id="customer-danger-title"
                  meta={t("common.audited", "Audited")}
                />
                <div className="danger-zone">
                  <p>
                    {t(
                      "partners.deactivation-blocks-new-orders-history-remains",
                      "Deactivation blocks new orders. History remains.",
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

      <EntityPicker
        open={paymentTermPickerOpen}
        title={t("partners.select-payment-term", "Select payment term")}
        searchLabel={t("partners.search-payment-terms", "Search payment terms")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "partners.payment-terms-with-code-name-days-and",
          "Payment terms with code, name, days and status.",
        )}
        records={paymentTermsQuery.data?.data ?? []}
        getKey={(term) => term.id}
        getSearchText={(term) => `${term.code} ${term.name}`}
        columns={paymentTermPickerColumns}
        loading={paymentTermsQuery.isPending}
        error={
          paymentTermsQuery.isError
            ? t(
              "partners.the-payment-term-catalogue-could-not-be",
              "The payment term catalogue could not be loaded.",
            )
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
        title={t("common.select-customer-group", "Select customer group")}
        searchLabel={t("partners.search-customer-groups", "Search customer groups")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "partners.customer-groups-with-code-name-and-status",
          "Customer groups with code, name and status.",
        )}
        records={customerGroupsQuery.data?.data ?? []}
        getKey={(group) => group.id}
        getSearchText={(group) => `${group.code} ${group.name}`}
        columns={customerGroupPickerColumns}
        loading={customerGroupsQuery.isPending}
        error={
          customerGroupsQuery.isError
            ? t(
              "partners.the-customer-group-catalogue-could-not-be",
              "The customer group catalogue could not be loaded.",
            )
            : undefined
        }
        addedKeys={selectedCustomerGroupId ? [selectedCustomerGroupId] : []}
        onSelect={(group) => {
          setValue("customerGroupId", group.id, { shouldValidate: true });
          setCustomerGroupPickerOpen(false);
        }}
        onClose={() => setCustomerGroupPickerOpen(false)}
      />

      <EntityPicker
        open={fulfilmentMethodPickerOpen}
        title={t("partners.select-fulfilment-method", "Select fulfilment method")}
        searchLabel={t("common.search-fulfilment-methods", "Search fulfilment methods")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "partners.active-fulfilment-methods-new-orders-inherit-the",
          "Active fulfilment methods. New orders inherit the customer's method.",
        )}
        records={fulfilmentMethodsQuery.data?.data ?? []}
        getKey={(method) => method.id}
        getSearchText={(method) => `${method.code} ${method.name}`}
        columns={fulfilmentMethodPickerColumns}
        loading={fulfilmentMethodsQuery.isPending}
        error={
          fulfilmentMethodsQuery.isError
            ? t(
              "common.the-fulfilment-methods-could-not-be-loaded",
              "The fulfilment methods could not be loaded.",
            )
            : undefined
        }
        addedKeys={selectedFulfilmentMethodId ? [selectedFulfilmentMethodId] : []}
        onSelect={(method) => {
          setValue("fulfilmentMethodId", method.id, { shouldValidate: true });
          setFulfilmentMethodPickerOpen(false);
        }}
        onClose={() => setFulfilmentMethodPickerOpen(false)}
      />

      <ReasonDialog
        open={holdDialogOpen}
        title={creditHold ? t("partners.lift-credit-hold", "Lift credit hold") : t("partners.place-credit-hold", "Place credit hold")}
        subject={
          customer
            ? `${customer.code} · ${customer.name}`
            : undefined
        }
        note={t(
          "partners.a-reason-of-at-least-3-characters-2",
          "A reason of at least 3 characters is required and is audited.",
        )}
        confirmLabel={creditHold ? t("partners.lift-hold", "Lift hold") : t("partners.place-hold", "Place hold")}
        busyLabel={t("common.action-working", "Working…")}
        busy={creditHoldMutation.isPending}
        error={holdError}
        onConfirm={confirmCreditHold}
        onClose={() => {
          if (!creditHoldMutation.isPending) {
            setHoldDialogOpen(false);
            setHoldError(null);
          }
        }}
      />

      <ConfirmDialog
        open={deactivateOpen}
        title={t("partners.deactivate-customer", "Deactivate customer")}
        description={
          customer
            ? t(
              "partners.customer-customer2-history-remains",
              "{customer} · {customer2}. History remains.",
              { customer: customer.code, customer2: customer.name },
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
