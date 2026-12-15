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
      showToast(editing ? "ACCOUNT UPDATED." : "ACCOUNT CREATED.");
      void navigate({ to: "/finance/accounts" });
    },
    onError: (error) => {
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
            "THE ACCOUNT CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE ACCOUNT COULD NOT BE SAVED."),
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

  const title = editing ? (account?.code ?? "EDIT ACCOUNT") : "NEW ACCOUNT";
  const subtitle = editing
    ? `${account?.name ?? "CHART OF ACCOUNTS"} · ${account?.account_type ?? ""}`
    : "CREATE AN ACCOUNT IN THE CHART";

  const pickerColumns = [
    {
      key: "code",
      header: "CODE",
      render: (row: AccountOut) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "NAME",
      render: (row: AccountOut) => row.name,
    },
    {
      key: "type",
      header: "TYPE",
      render: (row: AccountOut) => row.account_type,
    },
  ];

  const fieldsDisabled = !canEdit || isSystem;

  if (editing && accountQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT ACCOUNT"
          subtitle="LOADING ACCOUNT RECORD"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "ACCOUNTS", to: "/finance/accounts" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING ACCOUNT</strong>
          READING THE CHART OF ACCOUNTS.
        </div>
      </>
    );
  }

  if (editing && accountQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT ACCOUNT"
          subtitle="THE ACCOUNT COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "ACCOUNTS", to: "/finance/accounts" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="account-load-error">
          <PanelHead title="ACCOUNT" id="account-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                accountQuery.error,
                "THE ACCOUNT COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void accountQuery.refetch()}>
                [ RETRY ]
              </Button>
              <Link className="btn" to="/finance/accounts">
                [ BACK TO ACCOUNTS ]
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
          { label: "ACCOUNTS", to: "/finance/accounts" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/accounts">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="account-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="account-read-only">
                READ ONLY · accounting:account:edit REQUIRED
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
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="account-conflict"
              >
                [!] {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}
            {isSystem ? (
              <div className="error-state" role="alert">
                [!] SYSTEM ACCOUNT. TYPE AND FLAGS CANNOT BE CHANGED.
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="account-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="account-identity">IDENTITY</h2>
                <span className="panel-meta">IMMUTABLE CODE</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="account-code"
                  required
                  hint={editing ? "CODE IS IMMUTABLE" : "E.G. 1190"}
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
                  label="NAME"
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
                  label="ACCOUNT TYPE"
                  htmlFor="account-type-input"
                  required
                  hint={isSystem ? "SYSTEM ACCOUNTS CANNOT BE RE-TYPED" : undefined}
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
                  label="PARENT ACCOUNT"
                  value={
                    parent
                      ? `${parent.code} · ${parent.name}`
                      : accountsQuery.isPending
                        ? "LOADING ..."
                        : ""
                  }
                  placeholder="NO PARENT"
                  disabled={!canEdit}
                  hint={
                    isSystem
                      ? "PARENT CAN CHANGE ON SYSTEM ACCOUNTS"
                      : "HEADER THE ACCOUNT ROLLS UP INTO"
                  }
                  onBrowse={() => setPickerOpen(true)}
                  onClear={() =>
                    setValue("parentId", "", { shouldValidate: true })
                  }
                  browseLabel="Browse parent accounts"
                />
                <Field
                  label="DESCRIPTION"
                  htmlFor="account-description"
                  hint="OPTIONAL · WHAT THIS ACCOUNT IS USED FOR"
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
                <h2 id="account-flags">POSTING FLAGS</h2>
                <span className="panel-meta">HEADER ACCOUNTS TAKE NO POSTING</span>
              </div>
              <div className="form-grid">
                <Field
                  label="HEADER ACCOUNT"
                  htmlFor="account-header"
                  hint="CANNOT BE POSTED TO DIRECTLY"
                >
                  <label className="check-control" htmlFor="account-header">
                    <input
                      id="account-header"
                      type="checkbox"
                      disabled={fieldsDisabled}
                      {...register("isHeader")}
                    />
                    <span>{isHeader ? "ON" : "OFF"}</span>
                  </label>
                </Field>
                <Field
                  label="CONTROL ACCOUNT"
                  htmlFor="account-control"
                  hint="POSTED ONLY BY ITS SUBLEDGER"
                >
                  <label className="check-control" htmlFor="account-control">
                    <input
                      id="account-control"
                      type="checkbox"
                      disabled={fieldsDisabled}
                      {...register("isControl")}
                    />
                    <span>{isControl ? "ON" : "OFF"}</span>
                  </label>
                </Field>
                <Field
                  label="ACTIVE"
                  htmlFor="account-active"
                  hint="INACTIVE ACCOUNTS CANNOT RECEIVE POSTINGS"
                >
                  <label className="check-control" htmlFor="account-active">
                    <input
                      id="account-active"
                      type="checkbox"
                      disabled={fieldsDisabled}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label="Account record rail">
            <Panel aria-labelledby="account-status-title">
              <PanelHead title="STATUS" id="account-status-title" meta="LEDGER" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                  {account?.is_system ? (
                    <StatusPill tone="default">SYSTEM</StatusPill>
                  ) : null}
                </p>
                <dl>
                  <div className="kv">
                    <dt>PARENT</dt>
                    <dd>{parent?.code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>HEADER</dt>
                    <dd>{isHeader ? "YES" : "NO"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CONTROL</dt>
                    <dd>{isControl ? "YES" : "NO"}</dd>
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
        title="SELECT PARENT ACCOUNT"
        searchLabel="Search accounts"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Accounts that can be used as the parent account."
        records={availableParents}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={pickerColumns}
        loading={accountsQuery.isPending}
        error={
          accountsQuery.isError
            ? "THE CHART OF ACCOUNTS COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={parentId ? [parentId] : []}
        emptyMessage="NO OTHER ACCOUNTS"
        onSelect={(row) => {
          setValue("parentId", row.id, { shouldValidate: true });
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}
