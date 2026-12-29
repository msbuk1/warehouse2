import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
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
import type { AccountOut } from "@/features/ledger/api";
import { normalizeMoney2dp } from "@/features/ledger/format";
import { accountsQueryOptions } from "@/features/ledger/queries";
import {
  createBankAccount,
  revealBankAccount,
  updateBankAccount,
  type BankAccountOut,
  type BankAccountUpdateInput,
} from "./api";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import { bankAccountsQueryOptions, bankAccountQueryOptions } from "./queries";
import { RevealBankAccountDialog } from "./reveal-bank-account-dialog";
import { bankAccountSchema, type BankAccountFormValues } from "./schemas";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface BankAccountFormPageProps {
  bankAccountId?: string;
  canEdit: boolean;
  canReveal: boolean;
}

const EMPTY_VALUES: BankAccountFormValues = {
  name: "",
  glAccountId: "",
  accountNumber: "",
  sortCode: "",
  currencyCode: "GBP",
  openingBalance: "0.00",
  openingBalanceDate: "",
  isActive: true,
};

/**
 * Masking/edit semantics (verified in banking/schemas.py + routes.py):
 * PATCH omits = unchanged, explicit null clears. So on edit the number
 * fields start BLANK with the masked value as placeholder, and the
 * payload only carries account_number/sort_code when the user typed a
 * new value — saving without touching them can never submit masked
 * placeholder text. Reveal-scope holders get full values prefilled.
 * The GL account is immutable: the picker is disabled on edit.
 */
function toFormValues(account: BankAccountOut): BankAccountFormValues {
  return {
    name: account.name,
    glAccountId: account.gl_account_id,
    accountNumber: account.has_full_details ? (account.account_number ?? "") : "",
    sortCode: account.has_full_details ? (account.sort_code ?? "") : "",
    currencyCode: account.currency_code,
    openingBalance: normalizeMoney2dp(account.opening_balance),
    openingBalanceDate: account.opening_balance_date ?? "",
    isActive: account.is_active,
  };
}

const pickerColumns: EntityPickerColumn<AccountOut>[] = [
  {
    key: "code",
    header: t("common.code", "Code"),
    render: (row) => <span className="sku">{row.code}</span>,
  },
  {
    key: "name",
    header: t("common.name", "Name"),
    render: (row) => row.name,
  },
  {
    key: "type",
    header: t("common.type", "Type"),
    render: (row) => sentenceCase(row.account_type),
  },
];

export function BankAccountFormPage({
  bankAccountId,
  canEdit,
  canReveal,
}: BankAccountFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = bankAccountId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [revealed, setRevealed] = useState<BankAccountOut | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);

  const accountQuery = useQuery({
    ...bankAccountQueryOptions(bankAccountId ?? ""),
    enabled: editing,
  });
  const accountsQuery = useQuery(accountsQueryOptions({ pageSize: 100 }));
  // GL accounts already linked to a bank account cannot be re-linked.
  const linkedGlQuery = useQuery({
    ...bankAccountsQueryOptions({ pageSize: 100 }),
    enabled: !editing,
  });

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<BankAccountFormValues>({
    resolver: zodResolver(bankAccountSchema),
    defaultValues: EMPTY_VALUES,
  });

  const glAccountId = useWatch({ control, name: "glAccountId" });
  const isActive = useWatch({ control, name: "isActive" });
  const account = accountQuery.data?.data;

  useEffect(() => {
    if (!account) return;
    reset(toFormValues(account));
  }, [reset, account]);

  const linkedGlIds = useMemo(
    () => new Set((linkedGlQuery.data?.data ?? []).map((row) => row.gl_account_id)),
    [linkedGlQuery.data?.data],
  );

  const assetAccounts = useMemo(
    () =>
      (accountsQuery.data?.data ?? []).filter(
        (row) =>
          row.account_type === "ASSET" &&
          !row.is_header &&
          (editing ? row.id === glAccountId : !linkedGlIds.has(row.id)),
      ),
    [accountsQuery.data?.data, editing, glAccountId, linkedGlIds],
  );
  const selectedGl = (accountsQuery.data?.data ?? []).find(
    (row) => row.id === glAccountId,
  );
  const glDisplay = selectedGl
    ? `${selectedGl.code} · ${selectedGl.name}`
    : account?.gl_account_code
      ? `${account.gl_account_code} · ${account.gl_account_name ?? ""}`
      : glAccountId
        ? glAccountId
        : accountsQuery.isPending
          ? t("common.loading-2", "Loading…")
          : "";

  const save = useMutation({
    mutationFn: async (values: BankAccountFormValues) => {
      if (editing && bankAccountId) {
        const input: BankAccountUpdateInput = {
          name: values.name.trim(),
          currency_code: values.currencyCode.trim().toUpperCase(),
          opening_balance: normalizeMoney2dp(values.openingBalance),
          is_active: values.isActive,
        };
        // Blank = keep (omit the key); never send masked placeholder text.
        if (values.accountNumber.trim()) {
          input.account_number = values.accountNumber.trim();
        }
        if (values.sortCode.trim()) {
          input.sort_code = values.sortCode.trim();
        }
        if (values.openingBalanceDate.trim()) {
          input.opening_balance_date = values.openingBalanceDate.trim();
        }
        return updateBankAccount(
          bankAccountId,
          input,
          accountQuery.data?.etag ?? null,
        );
      }
      return createBankAccount({
        name: values.name.trim(),
        gl_account_id: values.glAccountId,
        account_number: values.accountNumber.trim() || null,
        sort_code: values.sortCode.trim() || null,
        currency_code: values.currencyCode.trim().toUpperCase(),
        opening_balance: normalizeMoney2dp(values.openingBalance),
        opening_balance_date: values.openingBalanceDate.trim() || null,
        is_active: values.isActive,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["banking", "bank-accounts"] });
      void queryClient.invalidateQueries({ queryKey: ["banking", "bank-account"] });
      showToast(editing ? t("banking.bank-account-updated", "Bank account updated.") : t("banking.bank-account-created", "Bank account created."));
      void navigate({ to: "/finance/bank-accounts" });
    },
    onError: (error) => {
      if (isConflict(error)) {
        const field = conflictField(error);
        if (field === "gl_account_id") {
          const message = apiErrorMessage(
            error,
            t(
              "banking.that-gl-account-is-already-linked-to",
              "That GL account is already linked to a bank account.",
            ),
          );
          setError("glAccountId", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            t(
              "banking.the-bank-account-changed-since-this-form",
              "The bank account changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, t("banking.the-bank-account-could-not-be-saved", "The bank account could not be saved.")),
      );
    },
  });

  const reveal = useMutation({
    mutationFn: () => {
      if (!bankAccountId) throw new Error(t("banking.no-bank-account-selected", "No bank account selected."));
      return revealBankAccount(bankAccountId);
    },
    onSuccess: (full) => {
      setRevealed(full);
      setRevealError(null);
    },
    onError: (error) => {
      setRevealError(
        apiErrorMessage(error, t(
          "banking.the-bank-account-details-could-not-be",
          "The bank account details could not be revealed.",
        )),
      );
    },
  });

  const onSubmit = handleSubmit((values) => {
    setFormError(null);
    setConflictError(null);
    if (!canEdit) return;
    save.mutate(values);
  });

  const reloadRecord = async () => {
    const result = await accountQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing ? (account?.name ?? t("banking.edit-bank-account", "Edit bank account")) : t("banking.new-bank-account", "New bank account");
  const subtitle = editing
    ? `${account?.gl_account_code ?? ""} · ${account?.gl_account_name ?? t("banking.company-bank-account", "company bank account")}`
    : t(
      "banking.link-a-cash-at-bank-gl-account",
      "Link a cash-at-bank GL account to this bank account",
    );

  const numberHint = editing
    ? account?.has_full_details
      ? t(
        "banking.full-values-visible-leave-blank-to-keep",
        "Full values visible · Leave blank to keep",
      )
      : t(
        "banking.leave-blank-to-keep-the-stored-value",
        "Leave blank to keep the stored value · Enter a new value to replace it",
      )
    : t("banking.full-entry-optional-in-v1", "Full entry · Optional in V1");

  if (editing && accountQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("banking.edit-bank-account", "Edit bank account")}
          subtitle={t("banking.loading-bank-account-record", "Loading bank account record")}
          breadcrumbs={[
            { label: t("common.banking", "Banking") },
            { label: t("banking.bank-accounts", "Bank accounts"), to: "/finance/bank-accounts" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("banking.loading-bank-account", "Loading bank account")}</strong>
          {t("banking.reading-the-bank-account", "Reading the bank account.")}
        </div>
      </>
    );
  }

  if (editing && accountQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("banking.edit-bank-account", "Edit bank account")}
          subtitle={t("banking.the-bank-account-could-not-be-loaded", "The bank account could not be loaded")}
          breadcrumbs={[
            { label: t("common.banking", "Banking") },
            { label: t("banking.bank-accounts", "Bank accounts"), to: "/finance/bank-accounts" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="bank-account-load-error">
          <PanelHead title={t("common.bank-account", "Bank account")} id="bank-account-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                accountQuery.error,
                t("banking.the-bank-account-could-not-be-loaded-2", "The bank account could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void accountQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              <Link className="btn" to="/finance/bank-accounts">
                {t("banking.back-to-bank-accounts", "Back to bank accounts")}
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
          { label: t("common.banking", "Banking") },
          { label: t("banking.bank-accounts", "Bank accounts"), to: "/finance/bank-accounts" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/bank-accounts">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="bank-account-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="bank-account-read-only">
                {t(
                  "banking.read-only-accounting-bank-edit-required",
                  "Read only · accounting:bank:edit required",
                )}
              </span>
            )}
          </>
        }
      />
      <form id="bank-account-form" onSubmit={onSubmit} noValidate>
        <div className="editor-layout">
          <div>
            {formError ? (
              <div className="error-state" role="alert">
                {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div className="error-state" role="alert" data-testid="bank-account-conflict">
                {conflictError}
                <div className="form-actions">
                  <Button type="button" onClick={() => void reloadRecord()}>
                    {t("common.reload-record", "Reload record")}
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="bank-account-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="bank-account-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("banking.gl-link-is-immutable", "GL link is immutable")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.name", "Name")}
                  htmlFor="bank-account-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="bank-account-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <LookupField
                  id="bank-account-gl"
                  label={t("banking.gl-account", "GL account")}
                  required
                  value={glDisplay}
                  placeholder={t("common.open-the-record-picker", "Open the record picker")}
                  disabled={!canEdit || editing}
                  hint={
                    editing
                      ? t("banking.gl-account-is-immutable-after-creation", "GL account is immutable after creation")
                      : t(
                        "banking.cash-at-bank-asset-account-already-linked",
                        "Cash-at-bank asset account · Already-linked accounts are hidden",
                      )
                  }
                  error={errors.glAccountId?.message}
                  onBrowse={() => setPickerOpen(true)}
                  onClear={
                    !editing && glAccountId
                      ? () => setValue("glAccountId", "", { shouldValidate: true })
                      : undefined
                  }
                  browseLabel={t("banking.browse-gl-accounts", "Browse GL accounts")}
                  testId="bank-account-gl-display"
                />
                <Field
                  label={t("common.currency", "Currency")}
                  htmlFor="bank-account-currency"
                  hint={t("banking.gbp-in-v1", "GBP in V1")}
                  error={errors.currencyCode?.message}
                >
                  <Input
                    id="bank-account-currency"
                    autoComplete="off"
                    maxLength={3}
                    disabled={!canEdit}
                    {...register("currencyCode")}
                  />
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="bank-account-active"
                  hint={t(
                    "banking.inactive-accounts-cannot-settle-payments",
                    "Inactive accounts cannot settle payments",
                  )}
                >
                  <label className="check-control" htmlFor="bank-account-active">
                    <input
                      id="bank-account-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="bank-account-details">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="bank-account-details">{t("banking.bank-details", "Bank details")}</h2>
                <span className="panel-meta">{t("banking.masked-reveal-audited", "Masked · Reveal audited")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("banking.account-number", "Account number")}
                  htmlFor="bank-account-number"
                  hint={numberHint}
                  error={errors.accountNumber?.message}
                >
                  <Input
                    id="bank-account-number"
                    autoComplete="off"
                    disabled={!canEdit}
                    placeholder={
                      editing && !account?.has_full_details
                        ? (account?.account_number ?? t("common.not-set", "Not set"))
                        : undefined
                    }
                    {...register("accountNumber")}
                  />
                </Field>
                <Field
                  label={t("banking.sort-code", "Sort code")}
                  htmlFor="bank-account-sort-code"
                  hint={numberHint}
                  error={errors.sortCode?.message}
                >
                  <Input
                    id="bank-account-sort-code"
                    autoComplete="off"
                    disabled={!canEdit}
                    placeholder={
                      editing && !account?.has_full_details
                        ? (account?.sort_code ?? t("common.not-set", "Not set"))
                        : undefined
                    }
                    {...register("sortCode")}
                  />
                </Field>
              </div>
              {editing && canReveal && !account?.has_full_details ? (
                <div className="panel-body">
                  <div className="form-actions">
                    <Button
                      type="button"
                      disabled={reveal.isPending}
                      onClick={() => reveal.mutate()}
                    >
                      {reveal.isPending ? t("banking.action-revealing", "Revealing…") : t("banking.action-reveal", "Reveal")}
                    </Button>
                    <span className="field-hint">{t("banking.reveal-is-audited", "Reveal is audited.")}</span>
                  </div>
                </div>
              ) : null}
              {editing && account?.has_full_details ? (
                <div className="panel-body">
                  <p className="field-hint">
                    {t(
                      "banking.full-details-are-visible-with-accounting-bank",
                      "Full details are visible with accounting:bank:reveal.",
                    )}
                  </p>
                </div>
              ) : null}
            </section>

            <section className="form-section" aria-labelledby="bank-account-opening">
              <div className="form-section-head">
                <span className="ordinal">03</span>
                <h2 id="bank-account-opening">{t("common.opening-balance", "Opening balance")}</h2>
                <span className="panel-meta">{t("banking.reconciliation-start-point", "Reconciliation start point")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.opening-balance", "Opening balance")}
                  htmlFor="bank-account-opening-balance"
                  required
                  hint={t(
                    "banking.signed-decimal-negative-for-an-overdrawn-opening",
                    "Signed decimal · Negative for an overdrawn opening",
                  )}
                  error={errors.openingBalance?.message}
                >
                  <Input
                    id="bank-account-opening-balance"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("openingBalance")}
                  />
                </Field>
                <Field
                  label={t("banking.opening-balance-date", "Opening balance date")}
                  htmlFor="bank-account-opening-date"
                  hint={
                    editing
                      ? t(
                        "banking.required-when-the-balance-is-not-zero",
                        "Required when the balance is not zero · Leave blank to keep",
                      )
                      : t("banking.required-when-the-balance-is-not-zero-2", "Required when the balance is not zero")
                  }
                  error={errors.openingBalanceDate?.message}
                >
                  <Input
                    id="bank-account-opening-date"
                    type="date"
                    disabled={!canEdit}
                    {...register("openingBalanceDate")}
                  />
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label={t("banking.bank-account-record-rail", "Bank account record rail")}>
            <Panel aria-labelledby="bank-account-status-title">
              <PanelHead title={t("common.status", "Status")} id="bank-account-status-title" meta={t("common.banking", "Banking")} />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>{t("banking.gl-account", "GL account")}</dt>
                    <dd>{selectedGl?.code ?? account?.gl_account_code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("banking.account-number", "Account number")}</dt>
                    <dd>{account?.account_number ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("banking.sort-code", "Sort code")}</dt>
                    <dd>{account?.sort_code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.version", "Version")}</dt>
                    <dd>{account?.version ?? "—"}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>
          </aside>
        </div>
      </form>

      <EntityPicker
        open={pickerOpen}
        title={t("banking.select-gl-account", "Select GL account")}
        searchLabel={t("banking.search-gl-accounts", "Search GL accounts")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "banking.asset-gl-accounts-that-can-be-linked",
          "Asset GL accounts that can be linked to this bank account.",
        )}
        records={assetAccounts}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name} ${row.account_type}`}
        columns={pickerColumns}
        loading={accountsQuery.isPending}
        error={
          accountsQuery.isError
            ? t("common.the-chart-of-accounts-could-not-be", "The chart of accounts could not be loaded.")
            : undefined
        }
        addedKeys={glAccountId ? [glAccountId] : []}
        emptyMessage={t("banking.no-unlinked-asset-accounts", "No unlinked asset accounts")}
        onSelect={(row) => {
          setValue("glAccountId", row.id, { shouldValidate: true, shouldDirty: true });
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />

      <RevealBankAccountDialog
        open={revealed !== null || revealError !== null}
        account={revealed}
        error={revealError}
        busy={reveal.isPending}
        onClose={() => {
          setRevealed(null);
          setRevealError(null);
        }}
      />
    </>
  );
}
