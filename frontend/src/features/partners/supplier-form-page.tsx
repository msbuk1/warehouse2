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
import { BankDetailsDialog } from "./bank-details-dialog";
import {
  createSupplier,
  deactivateSupplier,
  getSupplierBankDetails,
  maskedBankLabel,
  updateSupplier,
  updateSupplierBankDetails,
  type BankDetailsOut,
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
}

const EMPTY_VALUES: SupplierFormValues = {
  code: "",
  name: "",
  paymentTermId: "",
  vatRegistrationNumber: "",
  taxStatus: "",
  currency: "GBP",
  email: "",
  phone: "",
  leadTimeDays: "",
  isActive: true,
};

function toFormValues(supplier: SupplierOut): SupplierFormValues {
  return {
    code: supplier.code,
    name: supplier.name,
    paymentTermId: supplier.payment_term_id ?? "",
    vatRegistrationNumber: supplier.vat_registration_number ?? "",
    taxStatus: supplier.tax_status ?? "",
    currency: supplier.currency,
    email: supplier.email ?? "",
    phone: supplier.phone ?? "",
    leadTimeDays:
      supplier.lead_time_days === null ? "" : String(supplier.lead_time_days),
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
  const [revealedBank, setRevealedBank] = useState<BankDetailsOut | null>(null);
  const [bankLoading, setBankLoading] = useState(false);
  const [bankError, setBankError] = useState<string | null>(null);
  const [bankEditOpen, setBankEditOpen] = useState(false);
  const [bankEditInitial, setBankEditInitial] = useState<BankDetailsOut | null>(
    null,
  );
  const [bankSaveError, setBankSaveError] = useState<string | null>(null);

  const supplierQuery = useQuery({
    ...supplierQueryOptions(supplierId ?? ""),
    enabled: editing,
  });
  const paymentTermsQuery = useQuery({
    ...paymentTermsQueryOptions({ pageSize: 100 }),
    enabled: canViewPaymentTerms,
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
        payment_term_id: values.paymentTermId || null,
        vat_registration_number: values.vatRegistrationNumber.trim() || null,
        tax_status: values.taxStatus.trim() || null,
        currency: values.currency,
        email: values.email.trim() || null,
        phone: values.phone.trim() || null,
        lead_time_days: values.leadTimeDays.trim()
          ? Number(values.leadTimeDays)
          : null,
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

  const saveBank = useMutation({
    mutationFn: (values: {
      accountName: string;
      accountNumber: string;
      sortCode: string;
      iban: string;
      swiftBic: string;
    }) => {
      if (!supplierId) {
        throw new Error("NO SUPPLIER SELECTED.");
      }
      return updateSupplierBankDetails(supplierId, {
        account_name: values.accountName.trim() || null,
        account_number: values.accountNumber.trim() || null,
        sort_code: values.sortCode.trim() || null,
        iban: values.iban.trim() || null,
        swift_bic: values.swiftBic.trim() || null,
      });
    },
    onSuccess: () => {
      setRevealedBank(null);
      setBankEditOpen(false);
      setBankSaveError(null);
      void queryClient.invalidateQueries({ queryKey: ["partners", "suppliers"] });
      void queryClient.invalidateQueries({ queryKey: ["partners", "supplier"] });
      showToast("BANK DETAILS UPDATED.");
    },
    onError: (error) => {
      setBankSaveError(
        apiErrorMessage(error, "THE BANK DETAILS COULD NOT BE SAVED."),
      );
    },
  });

  const revealBank = async () => {
    if (!supplierId || bankLoading) {
      return;
    }
    setBankLoading(true);
    setBankError(null);
    try {
      const details = await getSupplierBankDetails(supplierId);
      setRevealedBank(details);
    } catch (error) {
      setBankError(
        apiErrorMessage(error, "THE BANK DETAILS COULD NOT BE LOADED."),
      );
    } finally {
      setBankLoading(false);
    }
  };

  const openBankEdit = async () => {
    if (!supplierId || bankLoading) {
      return;
    }
    setBankError(null);
    setBankSaveError(null);
    let initial = revealedBank;
    if (!initial && canViewBankDetails && supplier?.has_bank_details) {
      setBankLoading(true);
      try {
        initial = await getSupplierBankDetails(supplierId);
      } catch (error) {
        setBankError(
          apiErrorMessage(error, "THE BANK DETAILS COULD NOT BE LOADED."),
        );
        setBankLoading(false);
        return;
      } finally {
        setBankLoading(false);
      }
    }
    setBankEditInitial(initial);
    setBankEditOpen(true);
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
                  error={errors.taxStatus?.message}
                >
                  <Input
                    id="supplier-tax-status"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("taxStatus")}
                  />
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

            <section className="form-section" aria-labelledby="supplier-bank">
              <div className="form-section-head">
                <span className="ordinal">04</span>
                <h2 id="supplier-bank">BANK DETAILS</h2>
                <span className="panel-meta">MASKED · AUDITED</span>
              </div>
              {!editing ? (
                <div className="panel-body">
                  <div className="empty-state">
                    <strong>SAVE THE SUPPLIER FIRST</strong>
                    BANK DETAILS BECOME AVAILABLE ONCE THE SUPPLIER EXISTS.
                  </div>
                </div>
              ) : (
                <div className="panel-body">
                  <dl>
                    <div className="kv">
                      <dt>BANK ACCOUNT</dt>
                      <dd data-testid="supplier-bank-masked">
                        {supplier ? maskedBankLabel(supplier) : "—"}
                      </dd>
                    </div>
                  </dl>
                  {revealedBank ? (
                    <dl data-testid="supplier-bank-revealed">
                      <div className="kv">
                        <dt>ACCOUNT NAME</dt>
                        <dd>{revealedBank.account_name ?? "—"}</dd>
                      </div>
                      <div className="kv">
                        <dt>ACCOUNT NUMBER</dt>
                        <dd>{revealedBank.account_number ?? "—"}</dd>
                      </div>
                      <div className="kv">
                        <dt>SORT CODE</dt>
                        <dd>{revealedBank.sort_code ?? "—"}</dd>
                      </div>
                      <div className="kv">
                        <dt>IBAN</dt>
                        <dd>{revealedBank.iban ?? "—"}</dd>
                      </div>
                      <div className="kv">
                        <dt>SWIFT / BIC</dt>
                        <dd>{revealedBank.swift_bic ?? "—"}</dd>
                      </div>
                    </dl>
                  ) : null}
                  {bankError ? (
                    <div className="error-state" role="alert">
                      [!] {bankError}
                    </div>
                  ) : null}
                  <p className="field-hint">
                    BANK READS AND CHANGES ARE AUDITED. FULL VALUES NEED
                    partners:banking:view; CHANGES NEED
                    partners:banking:edit.
                  </p>
                  <div className="form-actions">
                    {canViewBankDetails && supplier?.has_bank_details && !revealedBank ? (
                      <Button
                        type="button"
                        disabled={bankLoading}
                        onClick={() => void revealBank()}
                      >
                        {bankLoading ? "[ LOADING ... ]" : "[ REVEAL ]"}
                      </Button>
                    ) : null}
                    {canViewBankDetails && revealedBank ? (
                      <Button
                        type="button"
                        onClick={() => {
                          setRevealedBank(null);
                          setBankError(null);
                        }}
                      >
                        [ HIDE ]
                      </Button>
                    ) : null}
                    {canEditBankDetails ? (
                      <Button
                        type="button"
                        disabled={bankLoading}
                        onClick={() => void openBankEdit()}
                      >
                        [ EDIT BANK DETAILS ]
                      </Button>
                    ) : null}
                    {!canViewBankDetails && !canEditBankDetails ? (
                      <span className="cell-sub">
                        BANK DETAILS REQUIRE partners:banking:view
                      </span>
                    ) : null}
                  </div>
                </div>
              )}
            </section>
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

      <BankDetailsDialog
        open={bankEditOpen}
        supplierLabel={
          supplier ? `${supplier.code} · ${supplier.name}` : "SUPPLIER"
        }
        initial={bankEditInitial}
        busy={saveBank.isPending}
        error={bankSaveError}
        onSave={(values) => saveBank.mutate(values)}
        onClose={() => {
          if (!saveBank.isPending) {
            setBankEditOpen(false);
            setBankSaveError(null);
          }
        }}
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
