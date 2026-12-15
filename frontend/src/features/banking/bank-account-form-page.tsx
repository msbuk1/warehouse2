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
    header: "CODE",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  {
    key: "name",
    header: "NAME",
    render: (row) => row.name,
  },
  {
    key: "type",
    header: "TYPE",
    render: (row) => row.account_type,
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
          ? "LOADING ..."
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
      showToast(editing ? "BANK ACCOUNT UPDATED." : "BANK ACCOUNT CREATED.");
      void navigate({ to: "/finance/bank-accounts" });
    },
    onError: (error) => {
      if (isConflict(error)) {
        const field = conflictField(error);
        if (field === "gl_account_id") {
          const message = apiErrorMessage(
            error,
            "THAT GL ACCOUNT IS ALREADY LINKED TO A BANK ACCOUNT.",
          );
          setError("glAccountId", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "THE BANK ACCOUNT CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE BANK ACCOUNT COULD NOT BE SAVED."),
      );
    },
  });

  const reveal = useMutation({
    mutationFn: () => {
      if (!bankAccountId) throw new Error("NO BANK ACCOUNT SELECTED.");
      return revealBankAccount(bankAccountId);
    },
    onSuccess: (full) => {
      setRevealed(full);
      setRevealError(null);
    },
    onError: (error) => {
      setRevealError(
        apiErrorMessage(error, "THE BANK ACCOUNT DETAILS COULD NOT BE REVEALED."),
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

  const title = editing ? (account?.name ?? "EDIT BANK ACCOUNT") : "NEW BANK ACCOUNT";
  const subtitle = editing
    ? `${account?.gl_account_code ?? ""} · ${account?.gl_account_name ?? "COMPANY BANK ACCOUNT"}`
    : "LINK A CASH-AT-BANK GL ACCOUNT TO THIS BANK ACCOUNT";

  const numberHint = editing
    ? account?.has_full_details
      ? "FULL VALUES VISIBLE · LEAVE BLANK TO KEEP"
      : "LEAVE BLANK TO KEEP THE STORED VALUE · ENTER A NEW VALUE TO REPLACE IT"
    : "FULL ENTRY · OPTIONAL IN V1";

  if (editing && accountQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT BANK ACCOUNT"
          subtitle="LOADING BANK ACCOUNT RECORD"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "BANK ACCOUNTS", to: "/finance/bank-accounts" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING BANK ACCOUNT</strong>
          READING THE BANK ACCOUNT.
        </div>
      </>
    );
  }

  if (editing && accountQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT BANK ACCOUNT"
          subtitle="THE BANK ACCOUNT COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "BANK ACCOUNTS", to: "/finance/bank-accounts" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="bank-account-load-error">
          <PanelHead title="BANK ACCOUNT" id="bank-account-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                accountQuery.error,
                "THE BANK ACCOUNT COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void accountQuery.refetch()}>[ RETRY ]</Button>
              <Link className="btn" to="/finance/bank-accounts">
                [ BACK TO BANK ACCOUNTS ]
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
          { label: "FINANCE" },
          { label: "BANK ACCOUNTS", to: "/finance/bank-accounts" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/bank-accounts">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="bank-account-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="bank-account-read-only">
                READ ONLY · accounting:bank:edit REQUIRED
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
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div className="error-state" role="alert" data-testid="bank-account-conflict">
                [!] {conflictError}
                <div className="form-actions">
                  <Button type="button" onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="bank-account-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="bank-account-identity">IDENTITY</h2>
                <span className="panel-meta">GL LINK IS IMMUTABLE</span>
              </div>
              <div className="form-grid">
                <Field
                  label="NAME"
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
                  label="GL ACCOUNT"
                  required
                  value={glDisplay}
                  placeholder="OPEN THE RECORD PICKER"
                  disabled={!canEdit || editing}
                  hint={
                    editing
                      ? "GL ACCOUNT IS IMMUTABLE AFTER CREATION"
                      : "CASH-AT-BANK ASSET ACCOUNT · ALREADY-LINKED ACCOUNTS ARE HIDDEN"
                  }
                  error={errors.glAccountId?.message}
                  onBrowse={() => setPickerOpen(true)}
                  onClear={
                    !editing && glAccountId
                      ? () => setValue("glAccountId", "", { shouldValidate: true })
                      : undefined
                  }
                  browseLabel="Browse GL accounts"
                  testId="bank-account-gl-display"
                />
                <Field
                  label="CURRENCY"
                  htmlFor="bank-account-currency"
                  hint="GBP IN V1"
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
                  label="ACTIVE"
                  htmlFor="bank-account-active"
                  hint="INACTIVE ACCOUNTS CANNOT SETTLE PAYMENTS"
                >
                  <label className="check-control" htmlFor="bank-account-active">
                    <input
                      id="bank-account-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="bank-account-details">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="bank-account-details">BANK DETAILS</h2>
                <span className="panel-meta">MASKED · REVEAL AUDITED</span>
              </div>
              <div className="form-grid">
                <Field
                  label="ACCOUNT NUMBER"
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
                        ? (account?.account_number ?? "NOT SET")
                        : undefined
                    }
                    {...register("accountNumber")}
                  />
                </Field>
                <Field
                  label="SORT CODE"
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
                        ? (account?.sort_code ?? "NOT SET")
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
                      {reveal.isPending ? "[ REVEALING ... ]" : "[ REVEAL ]"}
                    </Button>
                    <span className="field-hint">REVEAL IS AUDITED.</span>
                  </div>
                </div>
              ) : null}
              {editing && account?.has_full_details ? (
                <div className="panel-body">
                  <p className="field-hint">
                    FULL DETAILS ARE VISIBLE WITH accounting:bank:reveal.
                  </p>
                </div>
              ) : null}
            </section>

            <section className="form-section" aria-labelledby="bank-account-opening">
              <div className="form-section-head">
                <span className="ordinal">03</span>
                <h2 id="bank-account-opening">OPENING BALANCE</h2>
                <span className="panel-meta">RECONCILIATION START POINT</span>
              </div>
              <div className="form-grid">
                <Field
                  label="OPENING BALANCE"
                  htmlFor="bank-account-opening-balance"
                  required
                  hint="SIGNED DECIMAL · NEGATIVE FOR AN OVERDRAWN OPENING"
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
                  label="OPENING BALANCE DATE"
                  htmlFor="bank-account-opening-date"
                  hint={
                    editing
                      ? "REQUIRED WHEN THE BALANCE IS NOT ZERO · LEAVE BLANK TO KEEP"
                      : "REQUIRED WHEN THE BALANCE IS NOT ZERO"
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

          <aside className="rail" aria-label="Bank account record rail">
            <Panel aria-labelledby="bank-account-status-title">
              <PanelHead title="STATUS" id="bank-account-status-title" meta="BANKING" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>GL ACCOUNT</dt>
                    <dd>{selectedGl?.code ?? account?.gl_account_code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>ACCOUNT NUMBER</dt>
                    <dd>{account?.account_number ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>SORT CODE</dt>
                    <dd>{account?.sort_code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>VERSION</dt>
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
        title="SELECT GL ACCOUNT"
        searchLabel="Search GL accounts"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Asset GL accounts that can be linked to this bank account."
        records={assetAccounts}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name} ${row.account_type}`}
        columns={pickerColumns}
        loading={accountsQuery.isPending}
        error={
          accountsQuery.isError
            ? "THE CHART OF ACCOUNTS COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={glAccountId ? [glAccountId] : []}
        emptyMessage="NO UNLINKED ASSET ACCOUNTS"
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
