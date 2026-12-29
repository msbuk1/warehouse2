import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  createAccount,
  updateAccount,
  type AccountOut,
  type AccountType,
} from "./api";
import { ACCOUNT_TYPES } from "./constants";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import { accountQueryOptions, accountsQueryOptions } from "./queries";
import { accountSchema, type AccountFormValues } from "./schemas";
import { AccountBalancePanel } from "./account-balance-panel";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface AccountFormPageProps {
  accountId?: string;
  canEdit: boolean;
  /** accounting:account:view; the route guard enforces it, this hides the section defensively. */
  canViewBalance?: boolean;
  /** Report drill prefill for the balance panel (all optional). */
  initialFromDate?: string;
  initialToDate?: string;
  initialAsAt?: string;
}

const EMPTY_VALUES: AccountFormValues = {
  code: "",
  name: "",
  accountType: "ASSET",
  parentId: "",
  description: "",
  isHeader: false,
  isControl: false,
  isActive: true,
};

function toFormValues(account: AccountOut): AccountFormValues {
  return {
    code: account.code,
    name: account.name,
    accountType: account.account_type,
    parentId: account.parent_id ?? "",
    description: account.description ?? "",
    isHeader: account.is_header,
    isControl: account.is_control,
    isActive: account.is_active,
  };
}

export function AccountFormPage({
  accountId,
  canEdit,
  canViewBalance = true,
  initialFromDate,
  initialToDate,
  initialAsAt,
}: AccountFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = accountId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const accountQuery = useQuery({
    ...accountQueryOptions(accountId ?? ""),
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
  } = useForm<AccountFormValues>({
    resolver: zodResolver(accountSchema),
    defaultValues: EMPTY_VALUES,
  });

  const parentId = useWatch({ control, name: "parentId" });
  const isActive = useWatch({ control, name: "isActive" });
  const isHeader = useWatch({ control, name: "isHeader" });
  const isControl = useWatch({ control, name: "isControl" });
  const account = accountQuery.data?.data;
  const isSystem = editing && Boolean(account?.is_system);

  useEffect(() => {
    if (!account) {
      return;
    }
    reset(toFormValues(account));
  }, [reset, account]);

  const parent = (accountsQuery.data?.data ?? []).find(
    (row) => row.id === parentId,
  );

  const availableParents = useMemo(
    () =>
      (accountsQuery.data?.data ?? []).filter((row) => row.id !== accountId),
    [accountId, accountsQuery.data?.data],
  );

  const save = useMutation({
    mutationFn: async (values: AccountFormValues) => {
      if (editing && accountId) {
        return updateAccount(
          accountId,
          {
            name: values.name,
            account_type: values.accountType as AccountType,
            parent_id: values.parentId || null,
            description: values.description.trim() || null,
            is_header: values.isHeader,
            is_control: values.isControl,
            is_active: values.isActive,
          },
          accountQuery.data?.etag ?? null,
        );
      }
      return createAccount({
        code: values.code,
        name: values.name,
        account_type: values.accountType as AccountType,
        parent_id: values.parentId || null,
        description: values.description.trim() || null,
        is_header: values.isHeader,
        is_control: values.isControl,
        is_active: values.isActive,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["ledger", "accounts"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger", "account"] });
      showToast(editing ? t("ledger.account-updated", "Account updated.") : t("ledger.account-created", "Account created."));
      void navigate({ to: "/finance/accounts" });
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
              "ledger.the-account-changed-since-this-form-was",
              "The account changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, t("ledger.the-account-could-not-be-saved", "The account could not be saved.")),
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
    const result = await accountQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing ? (account?.code ?? t("ledger.edit-account", "Edit account")) : t("ledger.new-account", "New account");
  const subtitle = editing
    ? `${account?.name ?? t("ledger.chart-of-accounts", "Chart of accounts")} · ${sentenceCase(account?.account_type) ?? ""}`
    : t("ledger.create-an-account-in-the-chart", "Create an account in the chart");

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

  const fieldsDisabled = !canEdit || isSystem;

  if (editing && accountQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("ledger.edit-account", "Edit account")}
          subtitle={t("ledger.loading-account-record", "Loading account record")}
          breadcrumbs={[
            { label: t("ledger.finance", "Finance") },
            { label: t("ledger.accounts", "Accounts"), to: "/finance/accounts" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("ledger.loading-account", "Loading account")}</strong>
          {t("ledger.reading-the-chart-of-accounts", "Reading the chart of accounts.")}
        </div>
      </>
    );
  }

  if (editing && accountQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("ledger.edit-account", "Edit account")}
          subtitle={t("ledger.the-account-could-not-be-loaded", "The account could not be loaded")}
          breadcrumbs={[
            { label: t("ledger.finance", "Finance") },
            { label: t("ledger.accounts", "Accounts"), to: "/finance/accounts" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="account-load-error">
          <PanelHead title={t("common.account", "Account")} id="account-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                accountQuery.error,
                t("ledger.the-account-could-not-be-loaded-2", "The account could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void accountQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              <Link className="btn" to="/finance/accounts">
                {t("ledger.back-to-accounts", "Back to accounts")}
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
          { label: t("ledger.accounts", "Accounts"), to: "/finance/accounts" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/accounts">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="account-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="account-read-only">
                {t(
                  "ledger.read-only-accounting-account-edit-required",
                  "Read only · accounting:account:edit required",
                )}
              </span>
            )}
          </>
        }
      />
      <form id="account-form" onSubmit={onSubmit} noValidate>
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
                data-testid="account-conflict"
              >
                {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    {t("common.reload-record", "Reload record")}
                  </Button>
                </div>
              </div>
            ) : null}
            {isSystem ? (
              <div className="error-state" role="alert">
                {t(
                  "ledger.system-account-type-and-flags-cannot-be",
                  "System account. Type and flags cannot be changed.",
                )}
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="account-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="account-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("ledger.immutable-code", "Immutable code")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="account-code"
                  required
                  hint={editing ? t("common.code-is-immutable", "Code is immutable") : "e.g. 1190"}
                  error={errors.code?.message}
                >
                  <Input
                    id="account-code"
                    autoComplete="off"
                    readOnly={editing}
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label={t("common.name", "Name")}
                  htmlFor="account-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="account-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label={t("ledger.account-type", "Account type")}
                  htmlFor="account-type-input"
                  required
                  hint={isSystem ? t("ledger.system-accounts-cannot-be-re-typed", "System accounts cannot be re-typed") : undefined}
                  error={errors.accountType?.message}
                >
                  <Select
                    id="account-type-input"
                    disabled={fieldsDisabled}
                    {...register("accountType")}
                  >
                    {ACCOUNT_TYPES.map((entry) => (
                      <option key={entry.value} value={entry.value}>
                        {entry.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <LookupField
                  id="account-parent"
                  label={t("ledger.parent-account", "Parent account")}
                  value={
                    parent
                      ? `${parent.code} · ${parent.name}`
                      : accountsQuery.isPending
                        ? "Loading…"
                        : ""
                  }
                  placeholder={t("ledger.no-parent", "No parent")}
                  disabled={!canEdit}
                  hint={
                    isSystem
                      ? t("ledger.parent-can-change-on-system-accounts", "Parent can change on system accounts")
                      : t("ledger.header-the-account-rolls-up-into", "Header the account rolls up into")
                  }
                  onBrowse={() => setPickerOpen(true)}
                  onClear={() =>
                    setValue("parentId", "", { shouldValidate: true })
                  }
                  browseLabel={t("ledger.browse-parent-accounts", "Browse parent accounts")}
                />
                <Field
                  label={t("common.description", "Description")}
                  htmlFor="account-description"
                  hint={t("ledger.optional-what-this-account-is-used-for", "Optional · What this account is used for")}
                  error={errors.description?.message}
                  className="field--full"
                >
                  <Textarea
                    id="account-description"
                    rows={3}
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("description")}
                  />
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="account-flags">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="account-flags">{t("ledger.posting-flags", "Posting flags")}</h2>
                <span className="panel-meta">{t("ledger.header-accounts-take-no-posting", "Header accounts take no posting")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("ledger.header-account", "Header account")}
                  htmlFor="account-header"
                  hint={t("ledger.cannot-be-posted-to-directly", "Cannot be posted to directly")}
                >
                  <label className="check-control" htmlFor="account-header">
                    <input
                      id="account-header"
                      type="checkbox"
                      disabled={fieldsDisabled}
                      {...register("isHeader")}
                    />
                    <span>{isHeader ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
                <Field
                  label={t("ledger.control-account", "Control account")}
                  htmlFor="account-control"
                  hint={t("ledger.posted-only-by-its-subledger", "Posted only by its subledger")}
                >
                  <label className="check-control" htmlFor="account-control">
                    <input
                      id="account-control"
                      type="checkbox"
                      disabled={fieldsDisabled}
                      {...register("isControl")}
                    />
                    <span>{isControl ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="account-active"
                  hint={t(
                    "ledger.inactive-accounts-cannot-receive-postings",
                    "Inactive accounts cannot receive postings",
                  )}
                >
                  <label className="check-control" htmlFor="account-active">
                    <input
                      id="account-active"
                      type="checkbox"
                      disabled={fieldsDisabled}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label={t("ledger.account-record-rail", "Account record rail")}>
            <Panel aria-labelledby="account-status-title">
              <PanelHead title={t("common.status", "Status")} id="account-status-title" meta={t("ledger.ledger", "Ledger")} />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                  {account?.is_system ? (
                    <StatusPill tone="default">{t("common.system", "System")}</StatusPill>
                  ) : null}
                </p>
                <dl>
                  <div className="kv">
                    <dt>{t("ledger.parent", "Parent")}</dt>
                    <dd>{parent?.code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("ledger.header", "Header")}</dt>
                    <dd>{isHeader ? t("common.yes", "Yes") : t("common.no", "No")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("ledger.control", "Control")}</dt>
                    <dd>{isControl ? t("common.yes", "Yes") : t("common.no", "No")}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>
          </aside>
        </div>
      </form>

      {editing && canViewBalance && account ? (
        <AccountBalancePanel
          accountId={account.id}
          accountCode={account.code}
          initialFrom={initialFromDate}
          initialTo={initialToDate}
          asAt={initialAsAt}
        />
      ) : null}

      <EntityPicker
        open={pickerOpen}
        title={t("ledger.select-parent-account", "Select parent account")}
        searchLabel={t("common.search-accounts", "Search accounts")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("ledger.accounts-that-can-be-used-as-the", "Accounts that can be used as the parent account.")}
        records={availableParents}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={pickerColumns}
        loading={accountsQuery.isPending}
        error={
          accountsQuery.isError
            ? t("common.the-chart-of-accounts-could-not-be", "The chart of accounts could not be loaded.")
            : undefined
        }
        addedKeys={parentId ? [parentId] : []}
        emptyMessage={t("ledger.no-other-accounts", "No other accounts")}
        onSelect={(row) => {
          setValue("parentId", row.id, { shouldValidate: true });
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}
