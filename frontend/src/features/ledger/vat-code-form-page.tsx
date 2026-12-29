import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  createVatCode,
  createVatRate,
  updateVatCode,
  type AccountOut,
  type VatCodeOut,
  type VatRateOut,
} from "./api";
import { VAT_APPLIES_TO, VAT_CATEGORIES } from "./constants";
import { PostingAccountsPanel } from "./posting-accounts-panel";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import { formatDate } from "./format";
import {
  accountsQueryOptions,
  vatCodeQueryOptions,
} from "./queries";
import {
  vatCodeSchema,
  vatRateSchema,
  type VatCodeFormValues,
  type VatRateFormValues,
} from "./schemas";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface VatCodeFormPageProps {
  vatCodeId?: string;
  canEdit: boolean;
  /** accounting:determination:view — gates the posting-accounts panel. */
  canViewPostingAccounts?: boolean;
  /** accounting:determination:edit — gates CHANGE on the panel. */
  canEditPostingAccounts?: boolean;
}

const EMPTY_VALUES: VatCodeFormValues = {
  code: "",
  name: "",
  category: "standard",
  outputAccountId: "",
  inputAccountId: "",
  appliesTo: "BOTH",
  isActive: true,
};

const EMPTY_RATE: VatRateFormValues = {
  ratePct: "",
  validFrom: "",
  validTo: "",
};

function toFormValues(vatCode: VatCodeOut): VatCodeFormValues {
  return {
    code: vatCode.code,
    name: vatCode.name,
    category: vatCode.category,
    outputAccountId: vatCode.output_account_id ?? "",
    inputAccountId: vatCode.input_account_id ?? "",
    appliesTo: vatCode.applies_to ?? "BOTH",
    isActive: vatCode.is_active,
  };
}

export function VatCodeFormPage({
  vatCodeId,
  canEdit,
  canViewPostingAccounts,
  canEditPostingAccounts,
}: VatCodeFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = vatCodeId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [pickerField, setPickerField] = useState<
    "outputAccountId" | "inputAccountId" | null
  >(null);

  const vatCodeQuery = useQuery({
    ...vatCodeQueryOptions(vatCodeId ?? ""),
    enabled: editing,
  });
  const accountsQuery = useQuery(accountsQueryOptions({ pageSize: 100 }));

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<VatCodeFormValues>({
    resolver: zodResolver(vatCodeSchema),
    defaultValues: EMPTY_VALUES,
  });

  const {
    register: registerRate,
    handleSubmit: handleRateSubmit,
    reset: resetRate,
    formState: { errors: rateErrors },
  } = useForm<VatRateFormValues>({
    resolver: zodResolver(vatRateSchema),
    defaultValues: EMPTY_RATE,
  });

  const outputAccountId = useWatch({ control, name: "outputAccountId" });
  const inputAccountId = useWatch({ control, name: "inputAccountId" });
  const isActive = useWatch({ control, name: "isActive" });
  const vatCode = vatCodeQuery.data?.data;

  useEffect(() => {
    if (!vatCode) {
      return;
    }
    reset(toFormValues(vatCode));
  }, [reset, vatCode]);

  const accountById = useMemo(
    () => new Map((accountsQuery.data?.data ?? []).map((row) => [row.id, row])),
    [accountsQuery.data?.data],
  );
  const pickerAccounts = useMemo(
    () =>
      (accountsQuery.data?.data ?? []).filter(
        (row) => row.is_active && !row.is_header,
      ),
    [accountsQuery.data?.data],
  );

  const accountValue = (accountId: string) => {
    const account = accountById.get(accountId);
    return account ? `${account.code} · ${account.name}` : "";
  };

  const categoryOptions = useMemo(() => {
    const current = vatCode?.category;
    if (current && !(VAT_CATEGORIES as readonly string[]).includes(current)) {
      return [current, ...VAT_CATEGORIES];
    }
    return [...VAT_CATEGORIES];
  }, [vatCode?.category]);

  const save = useMutation({
    mutationFn: async (values: VatCodeFormValues) => {
      if (editing && vatCodeId) {
        return updateVatCode(
          vatCodeId,
          {
            name: values.name,
            category: values.category,
            output_account_id: values.outputAccountId || null,
            input_account_id: values.inputAccountId || null,
            applies_to: values.appliesTo,
            is_active: values.isActive,
          },
          vatCodeQuery.data?.etag ?? null,
        );
      }
      return createVatCode({
        code: values.code,
        name: values.name,
        category: values.category,
        output_account_id: values.outputAccountId || null,
        input_account_id: values.inputAccountId || null,
        applies_to: values.appliesTo,
        is_active: values.isActive,
      });
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ["ledger", "vat-codes"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger", "vat-code"] });
      showToast(editing ? t("ledger.vat-code-updated", "VAT code updated.") : t("ledger.vat-code-created", "VAT code created."));
      if (editing) {
        void navigate({ to: "/finance/vat-codes" });
      } else {
        void navigate({
          to: "/finance/vat-codes/$vatCodeId",
          params: { vatCodeId: saved.id },
        });
      }
    },
    onError: (error) => {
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
              "ledger.the-vat-code-changed-since-this-form",
              "The VAT code changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(apiErrorMessage(error, t("ledger.the-vat-code-could-not-be-saved", "The VAT code could not be saved.")));
    },
  });

  const addRate = useMutation({
    mutationFn: (values: VatRateFormValues) => {
      if (!vatCodeId) {
        throw new Error(t("ledger.no-vat-code-selected", "No VAT code selected."));
      }
      return createVatRate(vatCodeId, {
        rate_pct: values.ratePct.trim(),
        valid_from: values.validFrom || null,
        valid_to: values.validTo || null,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["ledger", "vat-codes"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger", "vat-code"] });
      showToast(t("ledger.vat-rate-added", "VAT rate added."));
      resetRate(EMPTY_RATE);
    },
    onError: (error) => {
      setFormError(
        apiErrorMessage(error, t("ledger.the-vat-rate-could-not-be-added", "The VAT rate could not be added.")),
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

  const onRateSubmit = handleRateSubmit((values) => {
    setFormError(null);
    if (!canEdit || !editing) {
      return;
    }
    addRate.mutate(values);
  });

  const reloadRecord = async () => {
    const result = await vatCodeQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing ? (vatCode?.code ?? t("ledger.edit-vat-code", "Edit VAT code")) : t("ledger.new-vat-code", "New VAT code");
  const subtitle = editing
    ? `${vatCode?.name ?? t("ledger.vat-master", "VAT master")} · ${vatCode?.category ?? ""}`
    : t(
      "ledger.create-a-vat-code-and-its-effective",
      "Create a VAT code and its effective-dated rates",
    );

  const pickerColumns = [
    {
      key: "code",
      header: t("common.code", "Code"),
      render: (row: AccountOut) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: t("common.name", "Name"),
      render: (row: AccountOut) => row.name,
    },
    {
      key: "type",
      header: t("common.type", "Type"),
      render: (row: AccountOut) => sentenceCase(row.account_type),
    },
  ];

  const rateColumns: DataTableColumn<VatRateOut>[] = [
    {
      key: "rate",
      header: t("ledger.rate", "Rate %"),
      numeric: true,
      render: (row) => `${row.rate_pct}%`,
    },
    {
      key: "validFrom",
      header: t("common.valid-from", "Valid from"),
      render: (row) => formatDate(row.valid_from),
    },
    {
      key: "validTo",
      header: t("common.valid-to", "Valid to"),
      render: (row) => (row.valid_to ? formatDate(row.valid_to) : t("common.open", "Open")),
    },
  ];

  const pickerValue =
    pickerField === "outputAccountId"
      ? outputAccountId
      : pickerField === "inputAccountId"
        ? inputAccountId
        : "";

  if (editing && vatCodeQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("ledger.edit-vat-code", "Edit VAT code")}
          subtitle={t("ledger.loading-vat-code-record", "Loading VAT code record")}
          breadcrumbs={[
            { label: t("ledger.finance", "Finance") },
            { label: t("ledger.vat-codes", "VAT codes"), to: "/finance/vat-codes" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("ledger.loading-vat-code", "Loading VAT code")}</strong>
          {t("ledger.reading-the-vat-code-master", "Reading the VAT code master.")}
        </div>
      </>
    );
  }

  if (editing && vatCodeQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("ledger.edit-vat-code", "Edit VAT code")}
          subtitle={t("ledger.the-vat-code-could-not-be-loaded", "The VAT code could not be loaded")}
          breadcrumbs={[
            { label: t("ledger.finance", "Finance") },
            { label: t("ledger.vat-codes", "VAT codes"), to: "/finance/vat-codes" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="vat-load-error">
          <PanelHead title={t("common.vat-code", "VAT code")} id="vat-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                vatCodeQuery.error,
                t("ledger.the-vat-code-could-not-be-loaded-2", "The VAT code could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void vatCodeQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              <Link className="btn" to="/finance/vat-codes">
                {t("ledger.back-to-vat-codes", "Back to VAT codes")}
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
          { label: t("ledger.finance", "Finance") },
          { label: t("ledger.vat-codes", "VAT codes"), to: "/finance/vat-codes" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/vat-codes">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="vat-code-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="vat-read-only">
                {t("ledger.read-only-accounting-vat-edit-required", "Read only · accounting:vat:edit required")}
              </span>
            )}
          </>
        }
      />
      <form id="vat-code-form" onSubmit={onSubmit} noValidate>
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
                data-testid="vat-conflict"
              >
                {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    {t("common.reload-record", "Reload record")}
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="vat-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="vat-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("ledger.static-category", "Static category")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="vat-code"
                  required
                  hint={editing ? t("common.code-is-immutable", "Code is immutable") : t("ledger.e-g-std-red-zero", "e.g. STD, RED, ZERO")}
                  error={errors.code?.message}
                >
                  <Input
                    id="vat-code"
                    autoComplete="off"
                    readOnly={editing}
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label={t("common.name", "Name")}
                  htmlFor="vat-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="vat-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label={t("common.category", "Category")}
                  htmlFor="vat-category"
                  required
                  error={errors.category?.message}
                >
                  <Select
                    id="vat-category"
                    disabled={!canEdit}
                    {...register("category")}
                  >
                    {categoryOptions.map((value) => (
                      <option key={value} value={value}>
                        {value.toUpperCase()}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t("ledger.applies-to", "Applies to")}
                  htmlFor="vat-applies-to"
                  required
                  hint={t(
                    "ledger.which-document-directions-this-code-may-be",
                    "Which document directions this code may be used on",
                  )}
                  error={errors.appliesTo?.message}
                >
                  <Select
                    id="vat-applies-to"
                    disabled={!canEdit}
                    {...register("appliesTo")}
                  >
                    {VAT_APPLIES_TO.map((entry) => (
                      <option key={entry.value} value={entry.value}>
                        {entry.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="vat-active"
                  hint={t(
                    "ledger.inactive-codes-cannot-be-used-on-new",
                    "Inactive codes cannot be used on new documents",
                  )}
                >
                  <label className="check-control" htmlFor="vat-active">
                    <input
                      id="vat-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="vat-accounts">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="vat-accounts">{t("ledger.accounts", "Accounts")}</h2>
                <span className="panel-meta">{t("ledger.optional-determination", "Optional determination")}</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="vat-output-account"
                  label={t("ledger.output-account", "Output account")}
                  value={
                    outputAccountId
                      ? accountValue(outputAccountId)
                      : accountsQuery.isPending
                        ? "Loading…"
                        : ""
                  }
                  placeholder={t("ledger.no-output-account", "No output account")}
                  disabled={!canEdit}
                  hint={t("ledger.liability-account-credited-on-sales", "Liability account credited on sales")}
                  onBrowse={() => setPickerField("outputAccountId")}
                  onClear={() =>
                    setValue("outputAccountId", "", { shouldValidate: true })
                  }
                  browseLabel={t("ledger.browse-output-accounts", "Browse output accounts")}
                />
                <LookupField
                  id="vat-input-account"
                  label={t("ledger.input-account", "Input account")}
                  value={
                    inputAccountId
                      ? accountValue(inputAccountId)
                      : accountsQuery.isPending
                        ? "Loading…"
                        : ""
                  }
                  placeholder={t("ledger.no-input-account", "No input account")}
                  disabled={!canEdit}
                  hint={t("ledger.asset-account-debited-on-purchases", "Asset account debited on purchases")}
                  onBrowse={() => setPickerField("inputAccountId")}
                  onClear={() =>
                    setValue("inputAccountId", "", { shouldValidate: true })
                  }
                  browseLabel={t("ledger.browse-input-accounts", "Browse input accounts")}
                />
              </div>
            </section>

            {editing ? (
              <section className="form-section" aria-labelledby="vat-rates">
                <div className="form-section-head">
                  <span className="ordinal">03</span>
                  <h2 id="vat-rates">{t("ledger.rates", "Rates")}</h2>
                  <span className="panel-meta">{t("ledger.effective-dated", "Effective-dated")}</span>
                </div>
                <DataTable
                  columns={rateColumns}
                  rows={vatCode?.rates ?? []}
                  getRowKey={(row) => row.id}
                  caption={t("ledger.effective-dated-vat-rates-for-this-code", "Effective-dated VAT rates for this code.")}
                  emptyTitle={t("ledger.no-rates", "No rates")}
                  emptyMessage={t("ledger.no-rates-have-been-set-for-this", "No rates have been set for this code.")}
                />
                {canEdit ? (
                  <form onSubmit={onRateSubmit} noValidate>
                    <div className="form-grid">
                      <Field
                        label={t("ledger.rate", "Rate %")}
                        htmlFor="vat-rate-pct"
                        required
                        hint={t("ledger.e-g-20-or-5", "e.g. 20 or 5")}
                        error={rateErrors.ratePct?.message}
                      >
                        <Input
                          id="vat-rate-pct"
                          inputMode="decimal"
                          autoComplete="off"
                          disabled={addRate.isPending}
                          {...registerRate("ratePct")}
                        />
                      </Field>
                      <Field
                        label={t("common.valid-from", "Valid from")}
                        htmlFor="vat-rate-from"
                        hint={t("ledger.leave-blank-for-open-start", "Leave blank for open start")}
                        error={rateErrors.validFrom?.message}
                      >
                        <Input
                          id="vat-rate-from"
                          type="date"
                          disabled={addRate.isPending}
                          {...registerRate("validFrom")}
                        />
                      </Field>
                      <Field
                        label={t("common.valid-to", "Valid to")}
                        htmlFor="vat-rate-to"
                        hint={t("ledger.leave-blank-for-open-end", "Leave blank for open end")}
                        error={rateErrors.validTo?.message}
                      >
                        <Input
                          id="vat-rate-to"
                          type="date"
                          disabled={addRate.isPending}
                          {...registerRate("validTo")}
                        />
                      </Field>
                    </div>
                    <div className="form-actions">
                      <Button
                        variant="primary"
                        type="submit"
                        disabled={addRate.isPending}
                      >
                        {addRate.isPending ? t("common.action-adding", "Adding…") : t("ledger.add-rate", "Add rate")}
                      </Button>
                    </div>
                  </form>
                ) : null}
              </section>
            ) : null}

            <PostingAccountsPanel
              kind="vatCode"
              vatCodeId={vatCodeId}
              canView={canViewPostingAccounts ?? false}
              canEdit={canEditPostingAccounts ?? false}
              ordinal={editing ? "04" : "03"}
            />
          </div>

          <aside className="rail" aria-label={t("ledger.vat-code-record-rail", "VAT code record rail")}>
            <Panel aria-labelledby="vat-status-title">
              <PanelHead title={t("common.status", "Status")} id="vat-status-title" meta={t("ledger.ledger", "Ledger")} />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>{t("ledger.applies-to", "Applies to")}</dt>
                    <dd>{sentenceCase(vatCode?.applies_to) ?? t("ledger.both", "Both")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("ledger.output-account", "Output account")}</dt>
                    <dd>{accountValue(outputAccountId) || "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("ledger.input-account", "Input account")}</dt>
                    <dd>{accountValue(inputAccountId) || "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("ledger.rates", "Rates")}</dt>
                    <dd>{String(vatCode?.rates.length ?? 0).padStart(2, "0")}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>
          </aside>
        </div>
      </form>

      <EntityPicker
        open={pickerField !== null}
        title={t("ledger.select-account", "Select account")}
        searchLabel={t("common.search-accounts", "Search accounts")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "ledger.active-accounts-that-can-be-used-for",
          "Active accounts that can be used for VAT determination.",
        )}
        records={pickerAccounts}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={pickerColumns}
        loading={accountsQuery.isPending}
        error={
          accountsQuery.isError
            ? t("common.the-chart-of-accounts-could-not-be", "The chart of accounts could not be loaded.")
            : undefined
        }
        addedKeys={pickerValue ? [pickerValue] : []}
        emptyMessage={t("ledger.no-postable-accounts", "No postable accounts")}
        onSelect={(row) => {
          if (pickerField) {
            setValue(pickerField, row.id, { shouldValidate: true });
          }
          setPickerField(null);
        }}
        onClose={() => setPickerField(null)}
      />
    </>
  );
}
