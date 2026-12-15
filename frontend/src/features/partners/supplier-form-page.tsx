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
import { SupplierPerformancePanel } from "@/features/purchasing/supplier-performance-panel";
import { VatCodePicker } from "@/features/ledger/vat-code-picker";
import { PostingAccountsPanel } from "@/features/ledger/posting-accounts-panel";
import { DimensionDefaultsPanel } from "@/features/ledger/dimension-defaults-panel";
import { PartyDesignSection } from "@/features/documents/party-design-section";
import { bankAccountsQueryOptions } from "@/features/banking/queries";
import { Select } from "@/components/ui/select";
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
import { paymentTermsQueryOptions, supplierQueryOptions } from "./queries";
import { supplierSchema, type SupplierFormValues } from "./schemas";

export interface SupplierFormPageProps {
  supplierId?: string;
  canEdit: boolean;
  canViewPaymentTerms: boolean;
  canViewBankDetails: boolean;
  canEditBankDetails: boolean;
  canViewVatCodes: boolean;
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

export function SupplierFormPage({
  supplierId,
  canEdit,
  canViewPaymentTerms,
  canViewBankDetails,
  canEditBankDetails,
  canViewVatCodes,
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
  const supplier = supplierQuery.data?.data;

  const selectedPaymentTerm = (paymentTermsQuery.data?.data ?? []).find(
    (term) => term.id === selectedPaymentTermId,
  );
  const paymentTermDisplay = selectedPaymentTerm
    ? `${selectedPaymentTerm.code} · ${selectedPaymentTerm.name}`
    : selectedPaymentTermId && supplier?.payment_term_id === selectedPaymentTermId
      ? selectedPaymentTermId
      : paymentTermsQuery.isPending && canViewPaymentTerms
        ? "LOADING ..."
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
            "THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.",
          );
        }
        return updateSupplier(supplierId, base, currentEtag);
      }
      return createSupplier({ code: values.code, ...base });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["partners", "suppliers"] });
      void queryClient.invalidateQueries({ queryKey: ["partners", "supplier"] });
      showToast(editing ? "SUPPLIER UPDATED." : "SUPPLIER CREATED.");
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
          const message = apiErrorMessage(error, "THE CODE ALREADY EXISTS.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "THE SUPPLIER CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(apiErrorMessage(error, "THE SUPPLIER COULD NOT BE SAVED."));
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!supplierId) {
        throw new Error("NO SUPPLIER SELECTED.");
      }
      return deactivateSupplier(supplierId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["partners", "suppliers"] });
      showToast("SUPPLIER DEACTIVATED. HISTORY REMAINS.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/suppliers" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE SUPPLIER COULD NOT BE DEACTIVATED."),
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

  const title = editing ? (supplier?.code ?? "EDIT SUPPLIER") : "NEW SUPPLIER";
  const subtitle = editing
    ? `${supplier?.name ?? "SUPPLIER MASTER"} · LAST UPDATED ${formatStamp(supplier?.updated_at)}`
    : "CREATE A SUPPLIER MASTER RECORD";

  if (editing && supplierQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT SUPPLIER"
          subtitle="LOADING SUPPLIER RECORD"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "SUPPLIERS", to: "/master-data/suppliers" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING SUPPLIER</strong>
          READING THE SUPPLIER MASTER.
        </div>
      </>
    );
  }

  if (editing && supplierQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT SUPPLIER"
          subtitle="THE SUPPLIER COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "SUPPLIERS", to: "/master-data/suppliers" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="supplier-load-error">
          <PanelHead title="SUPPLIER" id="supplier-load-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                supplierQuery.error,
                "THE SUPPLIER COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void supplierQuery.refetch()}>
                [ RETRY ]
              </Button>
              <Link className="btn" to="/master-data/suppliers">
                [ BACK TO SUPPLIERS ]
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
          { label: "SUPPLIERS", to: "/master-data/suppliers" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/suppliers">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="supplier-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="supplier-read-only">
                READ ONLY · partners:supplier:edit REQUIRED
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
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="supplier-conflict"
              >
                [!] {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="supplier-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="supplier-identity">IDENTITY</h2>
                <span className="panel-meta">SUPPLIER MASTER</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="supplier-code"
                  required
                  hint={editing ? "IMMUTABLE AFTER USE" : "E.G. SUP-001"}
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
                  label="NAME"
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
                  label="CURRENCY"
                  htmlFor="supplier-currency"
                  required
                  hint="GBP IN V1"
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
                  label="ACTIVE"
                  htmlFor="supplier-active"
                  hint="INACTIVE SUPPLIERS CANNOT RECEIVE PURCHASE ORDERS"
                >
                  <label className="check-control" htmlFor="supplier-active">
                    <input
                      id="supplier-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="supplier-payment">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="supplier-payment">PAYMENT &amp; TAX</h2>
                <span className="panel-meta">TERMS · VAT</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="supplier-payment-term"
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
                  testId="supplier-payment-term-display"
                />
                <Field
                  label="VAT REGISTRATION NUMBER"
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
                  label="TAX STATUS"
                  htmlFor="supplier-tax-status"
                  hint="INFORMATIONAL ONLY · VAT BEHAVIOUR COMES FROM THE DEFAULT VAT CODE"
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
                  label="DEFAULT VAT CODE"
                  value={selectedVatCodeId}
                  onChange={(id) =>
                    setValue("vatCodeId", id, { shouldValidate: true })
                  }
                  canViewVatCodes={canViewVatCodes}
                  disabled={!canEdit}
                  placeholder="NO DEFAULT VAT CODE"
                  fallbackLabel={
                    selectedVatCodeId && supplier?.vat_code_id === selectedVatCodeId
                      ? selectedVatCodeId
                      : undefined
                  }
                  error={errors.vatCodeId?.message}
                  browseLabel="Browse VAT codes"
                  testId="supplier-vat-code-display"
                />
                <Field
                  label="DEFAULT COMPANY BANK ACCOUNT"
                  htmlFor="supplier-default-bank-account"
                  hint="SETTLES SUPPLIER PAYMENTS WHEN THE ENTRY DOES NOT PICK ONE · CLEARABLE"
                  error={errors.defaultBankAccountId?.message}
                >
                  <Select
                    id="supplier-default-bank-account"
                    aria-label="Default company bank account"
                    data-testid="supplier-default-bank-account"
                    disabled={!canEdit}
                    {...register("defaultBankAccountId")}
                  >
                    <option value="">NO DEFAULT BANK ACCOUNT</option>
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
                <h2 id="supplier-contact">CONTACT &amp; LEAD TIME</h2>
                <span className="panel-meta">OPTIONAL CONTACTS</span>
              </div>
              <div className="form-grid">
                <Field
                  label="EMAIL"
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
                  label="PHONE"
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
                  label="LEAD TIME (DAYS)"
                  htmlFor="supplier-lead-time"
                  hint="WHOLE DAYS · LEAVE BLANK IF UNKNOWN"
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
              </div>
            </section>

            <section className="form-section" aria-labelledby="supplier-address">
              <div className="form-section-head">
                <span className="ordinal">04</span>
                <h2 id="supplier-address">ADDRESS</h2>
                <span className="panel-meta">POSTAL ADDRESS</span>
              </div>
              <div className="form-grid">
                <Field label="ADDRESS LINE 1" htmlFor="supplier-address-line1" error={errors.addressLine1?.message}>
                  <Input id="supplier-address-line1" autoComplete="off" disabled={!canEdit} {...register("addressLine1")} />
                </Field>
                <Field label="ADDRESS LINE 2" htmlFor="supplier-address-line2" error={errors.addressLine2?.message}>
                  <Input id="supplier-address-line2" autoComplete="off" disabled={!canEdit} {...register("addressLine2")} />
                </Field>
                <Field label="CITY" htmlFor="supplier-city" error={errors.city?.message}>
                  <Input id="supplier-city" autoComplete="off" disabled={!canEdit} {...register("city")} />
                </Field>
                <Field label="COUNTY" htmlFor="supplier-county" error={errors.county?.message}>
                  <Input id="supplier-county" autoComplete="off" disabled={!canEdit} {...register("county")} />
                </Field>
                <Field label="POSTCODE" htmlFor="supplier-postcode" error={errors.postcode?.message}>
                  <Input id="supplier-postcode" autoComplete="off" disabled={!canEdit} {...register("postcode")} />
                </Field>
                <Field label="COUNTRY CODE" htmlFor="supplier-country-code" hint="ISO ALPHA-2 CODE (E.G. GB)" error={errors.countryCode?.message}>
                  <Input id="supplier-country-code" autoComplete="off" maxLength={2} disabled={!canEdit} {...register("countryCode")} />
                </Field>
              </div>
            </section>

            <BankDetailsSection
              recordType="supplier"
              recordId={supplierId ?? ""}
              editing={editing}
              partnerLabel={supplier ? `${supplier.code} · ${supplier.name}` : "SUPPLIER"}
              hasBankDetails={supplier?.has_bank_details ?? false}
              accountNumberMasked={supplier?.account_number_masked ?? null}
              canViewBankDetails={canViewBankDetails}
              canEditBankDetails={canEditBankDetails}
              ordinal="05"
            />

            <PostingAccountsPanel
              kind="supplier"
              supplierId={supplierId}
              canView={canViewPostingAccounts ?? false}
              canEdit={canEditPostingAccounts ?? false}
              ordinal="06"
            />

            <DimensionDefaultsPanel
              ownerType="supplier"
              ownerId={supplierId}
              canEdit={canEdit}
              ordinal="07"
            />

            {editing ? (
              <SupplierPerformancePanel
                supplierId={supplierId}
                canView={canViewPerformance}
                ordinal="08"
              />
            ) : null}

            {editing && canDesignDocuments ? (
              <PartyDesignSection
                partyKind="supplier"
                partyId={supplierId}
                ordinal="09"
              />
            ) : null}
          </div>

          <aside className="rail" aria-label="Supplier record rail">
            <Panel aria-labelledby="supplier-status-title">
              <PanelHead title="STATUS" id="supplier-status-title" meta="MASTER DATA" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>CODE</dt>
                    <dd>{supplier?.code ?? "NEW"}</dd>
                  </div>
                  <div className="kv">
                    <dt>BANK ACCOUNT</dt>
                    <dd>{supplier ? maskedBankLabel(supplier) : "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CREATED</dt>
                    <dd>{formatStamp(supplier?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>UPDATED</dt>
                    <dd>{formatStamp(supplier?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && supplier?.is_active ? (
              <Panel aria-labelledby="supplier-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="supplier-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION BLOCKS NEW PURCHASE ORDERS. HISTORY REMAINS.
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

      <ConfirmDialog
        open={deactivateOpen}
        title="DEACTIVATE SUPPLIER"
        description={
          supplier
            ? `${supplier.code} · ${supplier.name}. HISTORY REMAINS.`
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
