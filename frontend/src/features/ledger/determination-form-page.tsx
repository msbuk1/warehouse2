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
    productCategoryId: rule.product_category_id ?? "",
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
    product_category_id: values.productCategoryId || null,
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
  const productCategoryId = useWatch({
    control,
    name: "productCategoryId",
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
        editing ? "Determination rule updated." : "Determination rule created.",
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
        apiErrorMessage(error, "The rule could not be saved."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!ruleId) {
        throw new Error("No rule selected.");
      }
      return deactivateDeterminationRuleAndInvalidate(queryClient, ruleId);
    },
    onSuccess: () => {
      showToast("Determination rule deactivated.");
      setDeactivateOpen(false);
      setDeactivateError(null);
      void navigate({ to: "/finance/determination" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The rule could not be deactivated."),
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
    ? (rule ? `${sentenceCase(rule.role)} rule` : "Edit determination rule")
    : "New determination rule";
  const subtitle = editing
    ? `${sentenceCase(rule?.transaction_type) ?? ""} · ${rule?.account_code ?? ""} — ${rule?.account_name ?? "determination rule"}`
    : "Create a rule that resolves a posting to one account";

  if (editing && ruleQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Edit determination rule"
          subtitle="Loading rule record"
          breadcrumbs={[
            { label: "Finance" },
            { label: "Account determination", to: "/finance/determination" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading rule</strong>
          Reading the determination rule.
        </div>
      </>
    );
  }

  if (editing && ruleQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit determination rule"
          subtitle="The rule could not be loaded"
          breadcrumbs={[
            { label: "Finance" },
            { label: "Account determination", to: "/finance/determination" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="determination-load-error">
          <PanelHead title="Rule" id="determination-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                ruleQuery.error,
                "The rule could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void ruleQuery.refetch()}>
                Retry
              </Button>
              <Link className="btn" to="/finance/determination">
                Back to rules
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
          { label: "Finance" },
          { label: "Account determination", to: "/finance/determination" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/determination">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="determination-rule-form"
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="determination-read-only">
                Read only · accounting:determination:edit required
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
                <h2 id="determination-rule">Rule</h2>
                <span className="panel-meta">Role · Type · Account</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Role"
                  htmlFor="determination-role"
                  required
                  hint="The posting role this rule resolves"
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
                  label="Transaction type"
                  htmlFor="determination-transaction-type"
                  required
                  hint="Generic is the company default layer"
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
                  label="Account"
                  required
                  value={watchedAccountId}
                  role={watchedRole}
                  disabled={fieldsDisabled}
                  placeholder="Select an account"
                  hint="Filtered by role · Active, non-header, type and control must match"
                  error={errors.accountId?.message}
                  browseLabel="Browse account"
                  pickerTitle="Select account"
                  testId="determination-account-display"
                  onChange={(accountId) =>
                    setValue("accountId", accountId, {
                      shouldValidate: true,
                      shouldDirty: true,
                    })
                  }
                />
                <Field
                  label="Priority"
                  htmlFor="determination-priority"
                  required
                  hint="Higher priority wins when specificity ties"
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
                <h2 id="determination-scope">Scope</h2>
                <span className="panel-meta">
                  All blank = company default
                </span>
              </div>
              <div className="form-grid">
                <DeterminationDimensionFields
                  idPrefix="determination"
                  value={{
                    warehouseId,
                    productCategoryId,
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
                  Only dimensions allowed for the role may be set. The server
                  rejects other combinations and any rule that would create
                  an ambiguous match.
                </p>
              </div>
            </section>

            <section
              className="form-section"
              aria-labelledby="determination-validity"
            >
              <div className="form-section-head">
                <span className="ordinal">03</span>
                <h2 id="determination-validity">Effective dates &amp; notes</h2>
                <span className="panel-meta">Audited changes</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Valid from"
                  htmlFor="determination-valid-from"
                  hint="Leave blank for open start"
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
                  label="Valid to"
                  htmlFor="determination-valid-to"
                  hint="Leave blank for open end"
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
                  label="Active"
                  htmlFor="determination-active"
                  hint="Inactive rules never resolve"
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
                    <span>{isActive ? "On" : "Off"}</span>
                  </label>
                </Field>
                <Field
                  label="Notes"
                  htmlFor="determination-notes"
                  className="field--full"
                  hint="Optional · Up to 500 characters"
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

          <aside className="rail" aria-label="Determination rule record rail">
            <Panel aria-labelledby="determination-status-title">
              <PanelHead title="Status" id="determination-status-title" meta="Ledger" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "Active" : "Inactive"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>Role</dt>
                    <dd>{sentenceCase(watchedRole)}</dd>
                  </div>
                  <div className="kv">
                    <dt>Transaction type</dt>
                    <dd>{sentenceCase(watchedTransactionType)}</dd>
                  </div>
                  <div className="kv">
                    <dt>Account</dt>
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
                  title="Danger zone"
                  id="determination-danger-title"
                  meta="Audited"
                />
                <div className="danger-zone">
                  <p>
                    Deactivation stops this rule resolving new postings.
                    posted journals keep the account they used.
                  </p>
                  <Button
                    variant="danger"
                    className="btn-block"
                    onClick={() => {
                      setDeactivateError(null);
                      setDeactivateOpen(true);
                    }}
                  >
                    Deactivate
                  </Button>
                </div>
              </Panel>
            ) : null}
          </aside>
        </div>
      </form>

      <ConfirmDialog
        open={deactivateOpen}
        title="Deactivate rule"
        description={
          rule
            ? `${sentenceCase(rule.role)} · ${rule.account_code} — ${rule.account_name}. The rule is deactivated, not deleted.`
            : undefined
        }
        confirmLabel="Deactivate"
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
