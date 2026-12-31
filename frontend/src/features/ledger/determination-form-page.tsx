import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import type {
  DeterminationRuleCreateInput,
  DeterminationRuleOut,
  DeterminationRuleUpdateInput,
} from "./api";
import {
  ACCOUNT_ROLES,
  DETERMINATION_TRANSACTION_TYPES,
  EMPTY_DIMENSIONS,
} from "./constants";
import {
  AccountLookupField,
  DeterminationDimensionFields,
} from "./determination-pickers";
import { apiErrorMessage } from "./errors";
import {
  createDeterminationRuleAndInvalidate,
  deactivateDeterminationRuleAndInvalidate,
  determinationRuleQueryOptions,
  updateDeterminationRuleAndInvalidate,
} from "./queries";
import {
  determinationRuleSchema,
  type DeterminationRuleFormValues,
} from "./schemas";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface DeterminationFormPageProps {
  ruleId?: string;
  canEdit: boolean;
}

const EMPTY_VALUES: DeterminationRuleFormValues = {
  transactionType: "GENERIC",
  role: "INVENTORY",
  accountId: "",
  ...EMPTY_DIMENSIONS,
  priority: "0",
  validFrom: "",
  validTo: "",
  notes: "",
  isActive: true,
};

function toFormValues(rule: DeterminationRuleOut): DeterminationRuleFormValues {
  return {
    transactionType: rule.transaction_type as DeterminationRuleFormValues["transactionType"],
    role: rule.role as DeterminationRuleFormValues["role"],
    accountId: rule.account_id,
    warehouseId: rule.warehouse_id ?? "",
    productCategoryCode: rule.product_category_code ?? "",
    productId: rule.product_id ?? "",
    supplierId: rule.supplier_id ?? "",
    customerId: rule.customer_id ?? "",
    customerGroupId: rule.customer_group_id ?? "",
    country: rule.country ?? "",
    priority: String(rule.priority),
    validFrom: rule.valid_from ?? "",
    validTo: rule.valid_to ?? "",
    notes: rule.notes ?? "",
    isActive: rule.is_active,
  };
}

function toPayload(
  values: DeterminationRuleFormValues,
): DeterminationRuleCreateInput {
  return {
    transaction_type: values.transactionType,
    role: values.role,
    account_id: values.accountId,
    warehouse_id: values.warehouseId || null,
    product_category_code: values.productCategoryCode || null,
    product_id: values.productId || null,
    supplier_id: values.supplierId || null,
    customer_id: values.customerId || null,
    customer_group_id: values.customerGroupId || null,
    country: values.country.trim().toUpperCase() || null,
    priority: Number(values.priority),
    valid_from: values.validFrom || null,
    valid_to: values.validTo || null,
    notes: values.notes.trim() || null,
    is_active: values.isActive,
  };
}

export function DeterminationFormPage({
  ruleId,
  canEdit,
}: DeterminationFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = ruleId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const ruleQuery = useQuery({
    ...determinationRuleQueryOptions(ruleId ?? ""),
    enabled: editing,
  });
  const rule = ruleQuery.data?.data;

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<DeterminationRuleFormValues>({
    resolver: zodResolver(determinationRuleSchema),
    defaultValues: EMPTY_VALUES,
  });

  const watchedRole = useWatch({ control, name: "role" });
  const watchedAccountId = useWatch({ control, name: "accountId" });
  const watchedTransactionType = useWatch({
    control,
    name: "transactionType",
  });
  const isActive = useWatch({ control, name: "isActive" });
  const warehouseId = useWatch({ control, name: "warehouseId" });
  const productCategoryCode = useWatch({
    control,
    name: "productCategoryCode",
  });
  const productId = useWatch({ control, name: "productId" });
  const supplierId = useWatch({ control, name: "supplierId" });
  const customerId = useWatch({ control, name: "customerId" });
  const customerGroupId = useWatch({ control, name: "customerGroupId" });
  const country = useWatch({ control, name: "country" });

  useEffect(() => {
    if (!rule) {
      return;
    }
    reset(toFormValues(rule));
  }, [reset, rule]);

  const save = useMutation({
    mutationFn: async (values: DeterminationRuleFormValues) => {
      const payload = toPayload(values);
      if (editing && ruleId) {
        const etag =
          ruleQuery.data?.etag ??
          (rule ? `"${rule.version}"` : null);
        return updateDeterminationRuleAndInvalidate(
          queryClient,
          ruleId,
          payload as DeterminationRuleUpdateInput,
          etag,
        );
      }
      return createDeterminationRuleAndInvalidate(queryClient, payload);
    },
    onSuccess: (saved) => {
      showToast(
        editing ? t("ledger.determination-rule-updated", "Determination rule updated.") : t("ledger.determination-rule-created", "Determination rule created."),
      );
      setFormError(null);
      if (editing) {
        void navigate({ to: "/finance/determination" });
      } else {
        void navigate({
          to: "/finance/determination/$ruleId",
          params: { ruleId: saved.id },
        });
      }
    },
    onError: (error) => {
      // Server validation (ambiguous scope, dimension not allowed for the
      // role, ineligible account) is shown verbatim.
      setFormError(
        apiErrorMessage(error, t("ledger.the-rule-could-not-be-saved", "The rule could not be saved.")),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!ruleId) {
        throw new Error(t("ledger.no-rule-selected", "No rule selected."));
      }
      return deactivateDeterminationRuleAndInvalidate(queryClient, ruleId);
    },
    onSuccess: () => {
      showToast(t("ledger.determination-rule-deactivated", "Determination rule deactivated."));
      setDeactivateOpen(false);
      setDeactivateError(null);
      void navigate({ to: "/finance/determination" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("ledger.the-rule-could-not-be-deactivated", "The rule could not be deactivated.")),
      );
    },
  });

  const onSubmit = handleSubmit((values) => {
    setFormError(null);
    if (!canEdit) {
      return;
    }
    save.mutate(values);
  });

  const title = editing
    ? (rule ? t("ledger.role-rule", "{role} rule", { role: sentenceCase(rule.role) }) : t("ledger.edit-determination-rule", "Edit determination rule"))
    : t("ledger.new-determination-rule", "New determination rule");
  const subtitle = editing
    ? `${sentenceCase(rule?.transaction_type) ?? ""} · ${rule?.account_code ?? ""} — ${rule?.account_name ?? t("ledger.determination-rule", "determination rule")}`
    : t(
      "ledger.create-a-rule-that-resolves-a-posting",
      "Create a rule that resolves a posting to one account",
    );

  if (editing && ruleQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("ledger.edit-determination-rule", "Edit determination rule")}
          subtitle={t("ledger.loading-rule-record", "Loading rule record")}
          breadcrumbs={[
            { label: t("ledger.finance", "Finance") },
            { label: t("ledger.account-determination", "Account determination"), to: "/finance/determination" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("ledger.loading-rule", "Loading rule")}</strong>
          {t("ledger.reading-the-determination-rule", "Reading the determination rule.")}
        </div>
      </>
    );
  }

  if (editing && ruleQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("ledger.edit-determination-rule", "Edit determination rule")}
          subtitle={t("ledger.the-rule-could-not-be-loaded", "The rule could not be loaded")}
          breadcrumbs={[
            { label: t("ledger.finance", "Finance") },
            { label: t("ledger.account-determination", "Account determination"), to: "/finance/determination" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="determination-load-error">
          <PanelHead title={t("ledger.rule", "Rule")} id="determination-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                ruleQuery.error,
                t("ledger.the-rule-could-not-be-loaded-2", "The rule could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void ruleQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              <Link className="btn" to="/finance/determination">
                {t("ledger.back-to-rules", "Back to rules")}
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const fieldsDisabled = !canEdit || save.isPending;

  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle}
        breadcrumbs={[
          { label: t("ledger.finance", "Finance") },
          { label: t("ledger.account-determination", "Account determination"), to: "/finance/determination" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/determination">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="determination-rule-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="determination-read-only">
                {t(
                  "ledger.read-only-accounting-determination-edit-required",
                  "Read only · accounting:determination:edit required",
                )}
              </span>
            )}
          </>
        }
      />
      <form id="determination-rule-form" onSubmit={onSubmit} noValidate>
        <div className="editor-layout">
          <div>
            {formError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="determination-form-error"
              >
                {formError}
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="determination-rule">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="determination-rule">{t("ledger.rule", "Rule")}</h2>
                <span className="panel-meta">{t("ledger.role-type-account", "Role · Type · Account")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.role", "Role")}
                  htmlFor="determination-role"
                  required
                  hint={t("ledger.the-posting-role-this-rule-resolves", "The posting role this rule resolves")}
                  error={errors.role?.message}
                >
                  <Select
                    id="determination-role"
                    disabled={fieldsDisabled}
                    {...register("role")}
                  >
                    {ACCOUNT_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {sentenceCase(role)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t("ledger.transaction-type", "Transaction type")}
                  htmlFor="determination-transaction-type"
                  required
                  hint={t("ledger.generic-is-the-company-default-layer", "Generic is the company default layer")}
                  error={errors.transactionType?.message}
                >
                  <Select
                    id="determination-transaction-type"
                    disabled={fieldsDisabled}
                    {...register("transactionType")}
                  >
                    {DETERMINATION_TRANSACTION_TYPES.map((entry) => (
                      <option key={entry} value={entry}>
                        {sentenceCase(entry)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <AccountLookupField
                  id="determination-account"
                  label={t("common.account", "Account")}
                  required
                  value={watchedAccountId}
                  role={watchedRole}
                  disabled={fieldsDisabled}
                  placeholder={t("ledger.select-an-account", "Select an account")}
                  hint={t(
                    "ledger.filtered-by-role-active-non-header-type",
                    "Filtered by role · Active, non-header, type and control must match",
                  )}
                  error={errors.accountId?.message}
                  browseLabel={t("ledger.browse-account", "Browse account")}
                  pickerTitle={t("ledger.select-account", "Select account")}
                  testId="determination-account-display"
                  onChange={(accountId) =>
                    setValue("accountId", accountId, {
                      shouldValidate: true,
                      shouldDirty: true,
                    })
                  }
                />
                <Field
                  label={t("ledger.priority", "Priority")}
                  htmlFor="determination-priority"
                  required
                  hint={t(
                    "ledger.higher-priority-wins-when-specificity-ties",
                    "Higher priority wins when specificity ties",
                  )}
                  error={errors.priority?.message}
                >
                  <Input
                    id="determination-priority"
                    inputMode="numeric"
                    autoComplete="off"
                    disabled={fieldsDisabled}
                    {...register("priority")}
                  />
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="determination-scope">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="determination-scope">{t("common.scope", "Scope")}</h2>
                <span className="panel-meta">
                  {t("ledger.all-blank-company-default", "All blank = company default")}
                </span>
              </div>
              <div className="form-grid">
                <DeterminationDimensionFields
                  idPrefix="determination"
                  value={{
                    warehouseId,
                    productCategoryCode,
                    productId,
                    supplierId,
                    customerId,
                    customerGroupId,
                    country,
                  }}
                  disabled={fieldsDisabled}
                  onChange={(field, dimensionValue) =>
                    setValue(field, dimensionValue, {
                      shouldValidate: true,
                      shouldDirty: true,
                    })
                  }
                />
              </div>
              <div className="panel-body">
                <p className="cell-sub">
                  {t(
                    "ledger.only-dimensions-allowed-for-the-role-may",
                    "Only dimensions allowed for the role may be set. The server rejects other combinations and any rule that would create an ambiguous match.",
                  )}
                </p>
              </div>
            </section>

            <section
              className="form-section"
              aria-labelledby="determination-validity"
            >
              <div className="form-section-head">
                <span className="ordinal">03</span>
                <h2 id="determination-validity">{t("ledger.effective-dates-notes", "Effective dates & notes")}</h2>
                <span className="panel-meta">{t("ledger.audited-changes", "Audited changes")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.valid-from", "Valid from")}
                  htmlFor="determination-valid-from"
                  hint={t("ledger.leave-blank-for-open-start", "Leave blank for open start")}
                  error={errors.validFrom?.message}
                >
                  <Input
                    id="determination-valid-from"
                    type="date"
                    disabled={fieldsDisabled}
                    {...register("validFrom")}
                  />
                </Field>
                <Field
                  label={t("common.valid-to", "Valid to")}
                  htmlFor="determination-valid-to"
                  hint={t("ledger.leave-blank-for-open-end", "Leave blank for open end")}
                  error={errors.validTo?.message}
                >
                  <Input
                    id="determination-valid-to"
                    type="date"
                    disabled={fieldsDisabled}
                    {...register("validTo")}
                  />
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="determination-active"
                  hint={t("ledger.inactive-rules-never-resolve", "Inactive rules never resolve")}
                >
                  <label
                    className="check-control"
                    htmlFor="determination-active"
                  >
                    <input
                      id="determination-active"
                      type="checkbox"
                      disabled={fieldsDisabled}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
                <Field
                  label={t("common.notes", "Notes")}
                  htmlFor="determination-notes"
                  className="field--full"
                  hint={t("ledger.optional-up-to-500-characters", "Optional · Up to 500 characters")}
                  error={errors.notes?.message}
                >
                  <Textarea
                    id="determination-notes"
                    rows={3}
                    autoComplete="off"
                    disabled={fieldsDisabled}
                    {...register("notes")}
                  />
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label={t("ledger.determination-rule-record-rail", "Determination rule record rail")}>
            <Panel aria-labelledby="determination-status-title">
              <PanelHead title={t("common.status", "Status")} id="determination-status-title" meta={t("ledger.ledger", "Ledger")} />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>{t("common.role", "Role")}</dt>
                    <dd>{sentenceCase(watchedRole)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("ledger.transaction-type", "Transaction type")}</dt>
                    <dd>{sentenceCase(watchedTransactionType)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.account", "Account")}</dt>
                    <dd>
                      {rule && watchedAccountId === rule.account_id
                        ? `${rule.account_code} — ${rule.account_name}`
                        : watchedAccountId || "—"}
                    </dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && rule?.is_active ? (
              <Panel aria-labelledby="determination-danger-title">
                <PanelHead
                  title={t("common.danger-zone", "Danger zone")}
                  id="determination-danger-title"
                  meta={t("common.audited", "Audited")}
                />
                <div className="danger-zone">
                  <p>
                    {t(
                      "ledger.deactivation-stops-this-rule-resolving-new-postings",
                      "Deactivation stops this rule resolving new postings. posted journals keep the account they used.",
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

      <ConfirmDialog
        open={deactivateOpen}
        title={t("ledger.deactivate-rule", "Deactivate rule")}
        description={
          rule
            ? t(
              "ledger.role-account-code-account-name-the-rule-is-deactivated-2",
              "{role} · {accountCode} — {accountName}. The rule is deactivated, not deleted.",
              { role: sentenceCase(rule.role), accountCode: rule.account_code, accountName: rule.account_name },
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
