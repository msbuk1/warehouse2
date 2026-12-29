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
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { SupplierProductsSection } from "@/features/supplier-items/supplier-products-section";
import { SupplierPerformancePanel } from "@/features/purchasing/supplier-performance-panel";
import { VatCodePicker } from "@/features/ledger/vat-code-picker";
import { PostingAccountsPanel } from "@/features/ledger/posting-accounts-panel";
import { DimensionDefaultsPanel } from "@/features/ledger/dimension-defaults-panel";
import { PartyDesignSection } from "@/features/documents/party-design-section";
import { bankAccountsQueryOptions } from "@/features/banking/queries";
import { Select } from "@/components/ui/select";
import { t } from "@/lib/labels";
import { BankDetailsSection } from "./bank-details-section";
import {
  createSupplier,
  deactivateSupplier,
  maskedBankLabel,
  updateSupplier,
  type PaymentTermOut,
  type SupplierOut,
} from "./api";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import { cleanIncoterm, incotermOf, NO_INCOTERM } from "./incoterm";
import { IncotermFields } from "./incoterm-fields";
import { paymentTermsQueryOptions, supplierQueryOptions } from "./queries";
import { supplierSchema, type SupplierFormValues } from "./schemas";

export interface SupplierFormPageProps {
  supplierId?: string;
  canEdit: boolean;
  canViewPaymentTerms: boolean;
  canViewBankDetails: boolean;
  canEditBankDetails: boolean;
  canViewVatCodes: boolean;
  /** catalog:product:view — gates the products section. */
  canViewProducts?: boolean;
  /** catalog:product:edit — gates adding a product. */
  canEditProducts?: boolean;
  /** accounting:determination:view — gates the posting-accounts panel. */
  canViewPostingAccounts?: boolean;
  /** accounting:determination:edit — gates CHANGE on the panel. */
  canEditPostingAccounts?: boolean;
  /** documents:design:edit — gates the party PO design section. */
  canDesignDocuments?: boolean;
  /** purchasing:performance:view — gates the derived performance panel. */
  canViewPerformance?: boolean;
}

const EMPTY_VALUES: SupplierFormValues = {
  code: "",
  name: "",
  defaultBankAccountId: "",
  paymentTermId: "",
  vatRegistrationNumber: "",
  taxStatus: "",
  vatCodeId: "",
  currency: "GBP",
  email: "",
  phone: "",
  leadTimeDays: "",
  incoterm: NO_INCOTERM,
  addressLine1: "",
  addressLine2: "",
  city: "",
  county: "",
  postcode: "",
  countryCode: "",
  isActive: true,
};

function toFormValues(supplier: SupplierOut): SupplierFormValues {
  return {
    code: supplier.code,
    name: supplier.name,
    defaultBankAccountId: supplier.default_bank_account_id ?? "",
    paymentTermId: supplier.payment_term_id ?? "",
    vatRegistrationNumber: supplier.vat_registration_number ?? "",
    taxStatus: supplier.tax_status ?? "",
    vatCodeId: supplier.vat_code_id ?? "",
    currency: supplier.currency,
    email: supplier.email ?? "",
    phone: supplier.phone ?? "",
    leadTimeDays:
      supplier.lead_time_days === null ? "" : String(supplier.lead_time_days),
    incoterm: incotermOf(supplier),
    addressLine1: supplier.address_line1 ?? "",
    addressLine2: supplier.address_line2 ?? "",
    city: supplier.city ?? "",
    county: supplier.county ?? "",
    postcode: supplier.postcode ?? "",
    countryCode: supplier.country_code ?? "",
    isActive: supplier.is_active,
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

export function SupplierFormPage({
  supplierId,
  canEdit,
  canViewPaymentTerms,
  canViewBankDetails,
  canEditBankDetails,
  canViewVatCodes,
  canViewProducts = false,
  canEditProducts = false,
  canViewPostingAccounts,
  canEditPostingAccounts,
  canDesignDocuments = false,
  canViewPerformance = false,
}: SupplierFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = supplierId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [paymentTermPickerOpen, setPaymentTermPickerOpen] = useState(false);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const supplierQuery = useQuery({
    ...supplierQueryOptions(supplierId ?? ""),
    enabled: editing,
  });
  const paymentTermsQuery = useQuery({
    ...paymentTermsQueryOptions({ pageSize: 100 }),
    enabled: canViewPaymentTerms,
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
  } = useForm<SupplierFormValues>({
    resolver: zodResolver(supplierSchema),
    defaultValues: EMPTY_VALUES,
  });

  const isActive = useWatch({ control, name: "isActive" });
  const selectedPaymentTermId = useWatch({ control, name: "paymentTermId" });
  const selectedVatCodeId = useWatch({ control, name: "vatCodeId" });
  const incoterm = useWatch({ control, name: "incoterm" });
  const supplier = supplierQuery.data?.data;

  const selectedPaymentTerm = (paymentTermsQuery.data?.data ?? []).find(
    (term) => term.id === selectedPaymentTermId,
  );
  const paymentTermDisplay = selectedPaymentTerm
    ? `${selectedPaymentTerm.code} · ${selectedPaymentTerm.name}`
    : selectedPaymentTermId && supplier?.payment_term_id === selectedPaymentTermId
      ? selectedPaymentTermId
      : paymentTermsQuery.isPending && canViewPaymentTerms
        ? t("common.loading-2", "Loading…")
        : "";

  useEffect(() => {
    if (!supplier) {
      return;
    }
    reset(toFormValues(supplier));
  }, [reset, supplier]);

  const save = useMutation({
    mutationFn: async (values: SupplierFormValues) => {
      const base = {
        name: values.name,
        // Feature 13: explicit null clears the default (backend UNSET semantics).
        default_bank_account_id: values.defaultBankAccountId || null,
        payment_term_id: values.paymentTermId || null,
        vat_registration_number: values.vatRegistrationNumber.trim() || null,
        tax_status: values.taxStatus.trim() || null,
        vat_code_id: values.vatCodeId || null,
        currency: values.currency,
        email: values.email.trim() || null,
        phone: values.phone.trim() || null,
        lead_time_days: values.leadTimeDays.trim()
          ? Number(values.leadTimeDays)
          : null,
        ...cleanIncoterm(values.incoterm),
        address_line1: values.addressLine1.trim() || null,
        address_line2: values.addressLine2.trim() || null,
        city: values.city.trim() || null,
        county: values.county.trim() || null,
        postcode: values.postcode.trim() || null,
        country_code: values.countryCode.trim().toUpperCase() || null,
        is_active: values.isActive,
      };
      if (editing && supplierId) {
        const currentEtag = supplierQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            t(
              "common.the-record-etag-is-not-available-reload",
              "The record ETag is not available. Reload the record and try again.",
            ),
          );
        }
        return updateSupplier(supplierId, base, currentEtag);
      }
      return createSupplier({ code: values.code, ...base });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["partners", "suppliers"] });
      void queryClient.invalidateQueries({ queryKey: ["partners", "supplier"] });
      showToast(editing ? t("partners.supplier-updated", "Supplier updated.") : t("partners.supplier-created", "Supplier created."));
      void navigate({ to: "/master-data/suppliers" });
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
              "partners.the-supplier-changed-since-this-form-was",
              "The supplier changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(apiErrorMessage(error, t("partners.the-supplier-could-not-be-saved", "The supplier could not be saved.")));
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!supplierId) {
        throw new Error(t("partners.no-supplier-selected", "No supplier selected."));
      }
      return deactivateSupplier(supplierId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["partners", "suppliers"] });
      showToast(t("partners.supplier-deactivated-history-remains", "Supplier deactivated. History remains."));
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/suppliers" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("partners.the-supplier-could-not-be-deactivated", "The supplier could not be deactivated.")),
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
    const result = await supplierQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing ? (supplier?.code ?? t("partners.edit-supplier", "Edit supplier")) : t("partners.new-supplier", "New supplier");
  const subtitle = editing
    ? t(
      "partners.supplier-last-updated-updated-at",
      "{supplier} · Last updated {updatedAt}",
      { supplier: supplier?.name ?? t("partners.supplier-master", "Supplier master"), updatedAt: formatStamp(supplier?.updated_at) },
    )
    : t("partners.create-a-supplier-master-record", "Create a supplier master record");

  if (editing && supplierQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("partners.edit-supplier", "Edit supplier")}
          subtitle={t("partners.loading-supplier-record", "Loading supplier record")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("common.suppliers", "Suppliers"), to: "/master-data/suppliers" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("partners.loading-supplier", "Loading supplier")}</strong>
          {t("partners.reading-the-supplier-master", "Reading the supplier master.")}
        </div>
      </>
    );
  }

  if (editing && supplierQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("partners.edit-supplier", "Edit supplier")}
          subtitle={t("partners.the-supplier-could-not-be-loaded", "The supplier could not be loaded")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("common.suppliers", "Suppliers"), to: "/master-data/suppliers" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="supplier-load-error">
          <PanelHead title={t("common.supplier", "Supplier")} id="supplier-load-error" meta="!" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                supplierQuery.error,
                t("partners.the-supplier-could-not-be-loaded-2", "The supplier could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void supplierQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              <Link className="btn" to="/master-data/suppliers">
                {t("partners.back-to-suppliers", "Back to suppliers")}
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
          { label: t("common.suppliers", "Suppliers"), to: "/master-data/suppliers" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/suppliers">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="supplier-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="supplier-read-only">
                {t(
                  "partners.read-only-partners-supplier-edit-required",
                  "Read only · partners:supplier:edit required",
                )}
              </span>
            )}
          </>
        }
      />
      <form id="supplier-form" onSubmit={onSubmit} noValidate>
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
                data-testid="supplier-conflict"
              >
                {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    {t("common.reload-record", "Reload record")}
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="supplier-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="supplier-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("partners.supplier-master", "Supplier master")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="supplier-code"
                  required
                  hint={editing ? t("partners.immutable-after-use", "Immutable after use") : t("partners.e-g-sup-001", "e.g. SUP-001")}
                  error={errors.code?.message}
                >
                  <Input
                    id="supplier-code"
                    autoComplete="off"
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label={t("common.name", "Name")}
                  htmlFor="supplier-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="supplier-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label={t("common.currency", "Currency")}
                  htmlFor="supplier-currency"
                  required
                  hint={t("partners.gbp-in-v1", "GBP in V1")}
                  error={errors.currency?.message}
                >
                  <Input
                    id="supplier-currency"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("currency")}
                  />
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="supplier-active"
                  hint={t(
                    "partners.inactive-suppliers-cannot-receive-purchase-orders",
                    "Inactive suppliers cannot receive purchase orders",
                  )}
                >
                  <label className="check-control" htmlFor="supplier-active">
                    <input
                      id="supplier-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="supplier-payment">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="supplier-payment">{t("partners.payment-tax", "Payment & tax")}</h2>
                <span className="panel-meta">{t("partners.terms-vat", "Terms · VAT")}</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="supplier-payment-term"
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
                  testId="supplier-payment-term-display"
                />
                <Field
                  label={t("partners.vat-registration-number", "VAT registration number")}
                  htmlFor="supplier-vat"
                  error={errors.vatRegistrationNumber?.message}
                >
                  <Input
                    id="supplier-vat"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("vatRegistrationNumber")}
                  />
                </Field>
                <Field
                  label={t("partners.tax-status", "Tax status")}
                  htmlFor="supplier-tax-status"
                  hint={t(
                    "partners.informational-only-vat-behaviour-comes-from-the",
                    "Informational only · VAT behaviour comes from the default VAT code",
                  )}
                  error={errors.taxStatus?.message}
                >
                  <Input
                    id="supplier-tax-status"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("taxStatus")}
                  />
                </Field>
                <VatCodePicker
                  id="supplier-vat-code"
                  label={t("partners.default-vat-code", "Default VAT code")}
                  value={selectedVatCodeId}
                  onChange={(id) =>
                    setValue("vatCodeId", id, { shouldValidate: true })
                  }
                  canViewVatCodes={canViewVatCodes}
                  disabled={!canEdit}
                  placeholder={t("partners.no-default-vat-code", "No default VAT code")}
                  fallbackLabel={
                    selectedVatCodeId && supplier?.vat_code_id === selectedVatCodeId
                      ? selectedVatCodeId
                      : undefined
                  }
                  error={errors.vatCodeId?.message}
                  browseLabel={t("common.browse-vat-codes", "Browse VAT codes")}
                  testId="supplier-vat-code-display"
                />
                <Field
                  label={t("partners.default-company-bank-account", "Default company bank account")}
                  htmlFor="supplier-default-bank-account"
                  hint={t(
                    "partners.settles-supplier-payments-when-the-entry-does",
                    "Settles supplier payments when the entry does not pick one · Clearable",
                  )}
                  error={errors.defaultBankAccountId?.message}
                >
                  <Select
                    id="supplier-default-bank-account"
                    aria-label={t("partners.default-company-bank-account", "Default company bank account")}
                    data-testid="supplier-default-bank-account"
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
                      const currentId = supplier?.default_bank_account_id ?? "";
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

            <section className="form-section" aria-labelledby="supplier-contact">
              <div className="form-section-head">
                <span className="ordinal">03</span>
                <h2 id="supplier-contact">{t("partners.contact-delivery", "Contact & delivery")}</h2>
                <span className="panel-meta">{t("partners.optional-contacts", "Optional contacts")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.email", "Email")}
                  htmlFor="supplier-email"
                  error={errors.email?.message}
                >
                  <Input
                    id="supplier-email"
                    type="email"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("email")}
                  />
                </Field>
                <Field
                  label={t("common.phone", "Phone")}
                  htmlFor="supplier-phone"
                  error={errors.phone?.message}
                >
                  <Input
                    id="supplier-phone"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("phone")}
                  />
                </Field>
                <Field
                  label={t("common.lead-time-days", "Lead time, days")}
                  htmlFor="supplier-lead-time"
                  hint={t("partners.whole-days-leave-blank-if-unknown", "Whole days · Leave blank if unknown")}
                  error={errors.leadTimeDays?.message}
                >
                  <Input
                    id="supplier-lead-time"
                    type="number"
                    min={0}
                    step={1}
                    disabled={!canEdit}
                    {...register("leadTimeDays")}
                  />
                </Field>
                <IncotermFields
                  idPrefix="supplier"
                  value={incoterm}
                  onChange={(next) =>
                    setValue("incoterm", next, { shouldDirty: true })
                  }
                  disabled={!canEdit}
                  hint={t(
                    "partners.optional-who-arranges-carriage-and-to-where",
                    "Optional · Who arranges carriage, and to where",
                  )}
                />
              </div>
            </section>

            <section className="form-section" aria-labelledby="supplier-address">
              <div className="form-section-head">
                <span className="ordinal">04</span>
                <h2 id="supplier-address">{t("partners.address", "Address")}</h2>
                <span className="panel-meta">{t("partners.postal-address", "Postal address")}</span>
              </div>
              <div className="form-grid">
                <Field label={t("common.address-line-1", "Address line 1")} htmlFor="supplier-address-line1" error={errors.addressLine1?.message}>
                  <Input id="supplier-address-line1" autoComplete="off" disabled={!canEdit} {...register("addressLine1")} />
                </Field>
                <Field label={t("partners.address-line-2", "Address line 2")} htmlFor="supplier-address-line2" error={errors.addressLine2?.message}>
                  <Input id="supplier-address-line2" autoComplete="off" disabled={!canEdit} {...register("addressLine2")} />
                </Field>
                <Field label={t("partners.city", "City")} htmlFor="supplier-city" error={errors.city?.message}>
                  <Input id="supplier-city" autoComplete="off" disabled={!canEdit} {...register("city")} />
                </Field>
                <Field label={t("partners.county", "County")} htmlFor="supplier-county" error={errors.county?.message}>
                  <Input id="supplier-county" autoComplete="off" disabled={!canEdit} {...register("county")} />
                </Field>
                <Field label={t("common.postcode", "Postcode")} htmlFor="supplier-postcode" error={errors.postcode?.message}>
                  <Input id="supplier-postcode" autoComplete="off" disabled={!canEdit} {...register("postcode")} />
                </Field>
                <Field label={t("partners.country-code", "Country code")} htmlFor="supplier-country-code" hint={t("partners.iso-alpha-2-code-e-g-gb", "ISO alpha-2 code (e.g. GB)")} error={errors.countryCode?.message}>
                  <Input id="supplier-country-code" autoComplete="off" maxLength={2} disabled={!canEdit} {...register("countryCode")} />
                </Field>
              </div>
            </section>

            {supplierId ? (
              <SupplierProductsSection
                supplierId={supplierId}
                canView={canViewProducts}
                canEdit={canEditProducts}
                ordinal="05"
              />
            ) : null}

            <BankDetailsSection
              recordType="supplier"
              recordId={supplierId ?? ""}
              editing={editing}
              partnerLabel={supplier ? `${supplier.code} · ${supplier.name}` : t("common.supplier", "Supplier")}
              hasBankDetails={supplier?.has_bank_details ?? false}
              accountNumberMasked={supplier?.account_number_masked ?? null}
              canViewBankDetails={canViewBankDetails}
              canEditBankDetails={canEditBankDetails}
              ordinal={editing ? "06" : "05"}
            />

            <PostingAccountsPanel
              kind="supplier"
              supplierId={supplierId}
              canView={canViewPostingAccounts ?? false}
              canEdit={canEditPostingAccounts ?? false}
              ordinal={editing ? "07" : "06"}
            />

            <DimensionDefaultsPanel
              ownerType="supplier"
              ownerId={supplierId}
              canEdit={canEdit}
              ordinal={editing ? "08" : "07"}
            />

            {editing ? (
              <SupplierPerformancePanel
                supplierId={supplierId}
                canView={canViewPerformance}
                ordinal="09"
              />
            ) : null}

            {editing && canDesignDocuments ? (
              <PartyDesignSection
                partyKind="supplier"
                partyId={supplierId}
                ordinal="10"
              />
            ) : null}
          </div>

          <aside className="rail" aria-label={t("partners.supplier-record-rail", "Supplier record rail")}>
            <Panel aria-labelledby="supplier-status-title">
              <PanelHead title={t("common.status", "Status")} id="supplier-status-title" meta={t("common.master-data-2", "Master data")} />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>{t("common.code", "Code")}</dt>
                    <dd>{supplier?.code ?? t("common.new", "New")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.bank-account", "Bank account")}</dt>
                    <dd>{supplier ? maskedBankLabel(supplier) : "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.created", "Created")}</dt>
                    <dd>{formatStamp(supplier?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.updated", "Updated")}</dt>
                    <dd>{formatStamp(supplier?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && supplier?.is_active ? (
              <Panel aria-labelledby="supplier-danger-title">
                <PanelHead
                  title={t("common.danger-zone", "Danger zone")}
                  id="supplier-danger-title"
                  meta={t("common.audited", "Audited")}
                />
                <div className="danger-zone">
                  <p>
                    {t(
                      "partners.deactivation-blocks-new-purchase-orders-history-remains",
                      "Deactivation blocks new purchase orders. History remains.",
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

      <ConfirmDialog
        open={deactivateOpen}
        title={t("partners.deactivate-supplier", "Deactivate supplier")}
        description={
          supplier
            ? t(
              "partners.supplier-supplier2-history-remains",
              "{supplier} · {supplier2}. History remains.",
              { supplier: supplier.code, supplier2: supplier.name },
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
