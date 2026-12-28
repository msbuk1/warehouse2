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
      showToast(editing ? "Account updated." : "Account created.");
      void navigate({ to: "/finance/accounts" });
    },
    onError: (error) => {
      if (isConflict(error)) {
        const field = conflictField(error);
        if (field === "code") {
          const message = apiErrorMessage(error, "The code already exists.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "The account changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "The account could not be saved."),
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

  const title = editing ? (account?.code ?? "Edit account") : "New account";
  const subtitle = editing
    ? `${account?.name ?? "Chart of accounts"} · ${sentenceCase(account?.account_type) ?? ""}`
    : "Create an account in the chart";

  const pickerColumns = [
    {
      key: "code",
      header: "Code",
      render: (row: AccountOut) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "Name",
      render: (row: AccountOut) => row.name,
    },
    {
      key: "type",
      header: "Type",
      render: (row: AccountOut) => sentenceCase(row.account_type),
    },
  ];

  const fieldsDisabled = !canEdit || isSystem;

  if (editing && accountQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Edit account"
          subtitle="Loading account record"
          breadcrumbs={[
            { label: "Finance" },
            { label: "Accounts", to: "/finance/accounts" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading account</strong>
          Reading the chart of accounts.
        </div>
      </>
    );
  }

  if (editing && accountQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit account"
          subtitle="The account could not be loaded"
          breadcrumbs={[
            { label: "Finance" },
            { label: "Accounts", to: "/finance/accounts" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="account-load-error">
          <PanelHead title="Account" id="account-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                accountQuery.error,
                "The account could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void accountQuery.refetch()}>
                Retry
              </Button>
              <Link className="btn" to="/finance/accounts">
                Back to accounts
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
          { label: "Finance" },
          { label: "Accounts", to: "/finance/accounts" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/accounts">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="account-form"
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="account-read-only">
                Read only · accounting:account:edit required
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
                    Reload record
                  </Button>
                </div>
              </div>
            ) : null}
            {isSystem ? (
              <div className="error-state" role="alert">
                System account. Type and flags cannot be changed.
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="account-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="account-identity">Identity</h2>
                <span className="panel-meta">Immutable code</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Code"
                  htmlFor="account-code"
                  required
                  hint={editing ? "Code is immutable" : "e.g. 1190"}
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
                  label="Name"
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
                  label="Account type"
                  htmlFor="account-type-input"
                  required
                  hint={isSystem ? "System accounts cannot be re-typed" : undefined}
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
                  label="Parent account"
                  value={
                    parent
                      ? `${parent.code} · ${parent.name}`
                      : accountsQuery.isPending
                        ? "Loading…"
                        : ""
                  }
                  placeholder="No parent"
                  disabled={!canEdit}
                  hint={
                    isSystem
                      ? "Parent can change on system accounts"
                      : "Header the account rolls up into"
                  }
                  onBrowse={() => setPickerOpen(true)}
                  onClear={() =>
                    setValue("parentId", "", { shouldValidate: true })
                  }
                  browseLabel="Browse parent accounts"
                />
                <Field
                  label="Description"
                  htmlFor="account-description"
                  hint="Optional · What this account is used for"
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
                <h2 id="account-flags">Posting flags</h2>
                <span className="panel-meta">Header accounts take no posting</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Header account"
                  htmlFor="account-header"
                  hint="Cannot be posted to directly"
                >
                  <label className="check-control" htmlFor="account-header">
                    <input
                      id="account-header"
                      type="checkbox"
                      disabled={fieldsDisabled}
                      {...register("isHeader")}
                    />
                    <span>{isHeader ? "On" : "Off"}</span>
                  </label>
                </Field>
                <Field
                  label="Control account"
                  htmlFor="account-control"
                  hint="Posted only by its subledger"
                >
                  <label className="check-control" htmlFor="account-control">
                    <input
                      id="account-control"
                      type="checkbox"
                      disabled={fieldsDisabled}
                      {...register("isControl")}
                    />
                    <span>{isControl ? "On" : "Off"}</span>
                  </label>
                </Field>
                <Field
                  label="Active"
                  htmlFor="account-active"
                  hint="Inactive accounts cannot receive postings"
                >
                  <label className="check-control" htmlFor="account-active">
                    <input
                      id="account-active"
                      type="checkbox"
                      disabled={fieldsDisabled}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "On" : "Off"}</span>
                  </label>
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label="Account record rail">
            <Panel aria-labelledby="account-status-title">
              <PanelHead title="Status" id="account-status-title" meta="Ledger" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "Active" : "Inactive"}
                  </StatusPill>
                  {account?.is_system ? (
                    <StatusPill tone="default">System</StatusPill>
                  ) : null}
                </p>
                <dl>
                  <div className="kv">
                    <dt>Parent</dt>
                    <dd>{parent?.code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>Header</dt>
                    <dd>{isHeader ? "Yes" : "No"}</dd>
                  </div>
                  <div className="kv">
                    <dt>Control</dt>
                    <dd>{isControl ? "Yes" : "No"}</dd>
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
        title="Select parent account"
        searchLabel="Search accounts"
        searchPlaceholder="Search code or name"
        caption="Accounts that can be used as the parent account."
        records={availableParents}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={pickerColumns}
        loading={accountsQuery.isPending}
        error={
          accountsQuery.isError
            ? "The chart of accounts could not be loaded."
            : undefined
        }
        addedKeys={parentId ? [parentId] : []}
        emptyMessage="No other accounts"
        onSelect={(row) => {
          setValue("parentId", row.id, { shouldValidate: true });
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}
