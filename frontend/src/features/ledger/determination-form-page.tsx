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
        editing ? "DETERMINATION RULE UPDATED." : "DETERMINATION RULE CREATED.",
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
        apiErrorMessage(error, "THE RULE COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!ruleId) {
        throw new Error("NO RULE SELECTED.");
      }
      return deactivateDeterminationRuleAndInvalidate(queryClient, ruleId);
    },
    onSuccess: () => {
      showToast("DETERMINATION RULE DEACTIVATED.");
      setDeactivateOpen(false);
      setDeactivateError(null);
      void navigate({ to: "/finance/determination" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE RULE COULD NOT BE DEACTIVATED."),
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
    ? (rule ? `${rule.role} RULE` : "EDIT DETERMINATION RULE")
    : "NEW DETERMINATION RULE";
  const subtitle = editing
    ? `${rule?.transaction_type ?? ""} · ${rule?.account_code ?? ""} — ${rule?.account_name ?? "DETERMINATION RULE"}`
    : "CREATE A RULE THAT RESOLVES A POSTING TO ONE ACCOUNT";

  if (editing && ruleQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT DETERMINATION RULE"
          subtitle="LOADING RULE RECORD"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "ACCOUNT DETERMINATION", to: "/finance/determination" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING RULE</strong>
          READING THE DETERMINATION RULE.
        </div>
      </>
    );
  }

  if (editing && ruleQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT DETERMINATION RULE"
          subtitle="THE RULE COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "ACCOUNT DETERMINATION", to: "/finance/determination" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="determination-load-error">
          <PanelHead title="RULE" id="determination-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                ruleQuery.error,
                "THE RULE COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void ruleQuery.refetch()}>
                [ RETRY ]
              </Button>
              <Link className="btn" to="/finance/determination">
                [ BACK TO RULES ]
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
          { label: "FINANCE" },
          { label: "ACCOUNT DETERMINATION", to: "/finance/determination" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/determination">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="determination-rule-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="determination-read-only">
                READ ONLY · accounting:determination:edit REQUIRED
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
                [!] {formError}
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="determination-rule">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="determination-rule">RULE</h2>
                <span className="panel-meta">ROLE · TYPE · ACCOUNT</span>
              </div>
              <div className="form-grid">
                <Field
                  label="ROLE"
                  htmlFor="determination-role"
                  required
                  hint="THE POSTING ROLE THIS RULE RESOLVES"
                  error={errors.role?.message}
                >
                  <Select
                    id="determination-role"
                    disabled={fieldsDisabled}
                    {...register("role")}
                  >
                    {ACCOUNT_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="TRANSACTION TYPE"
                  htmlFor="determination-transaction-type"
                  required
                  hint="GENERIC IS THE COMPANY DEFAULT LAYER"
                  error={errors.transactionType?.message}
                >
                  <Select
                    id="determination-transaction-type"
                    disabled={fieldsDisabled}
                    {...register("transactionType")}
                  >
                    {DETERMINATION_TRANSACTION_TYPES.map((entry) => (
                      <option key={entry} value={entry}>
                        {entry}
                      </option>
                    ))}
                  </Select>
                </Field>
                <AccountLookupField
                  id="determination-account"
                  label="ACCOUNT"
                  required
                  value={watchedAccountId}
                  role={watchedRole}
                  disabled={fieldsDisabled}
                  placeholder="SELECT AN ACCOUNT"
                  hint="FILTERED BY ROLE · ACTIVE, NON-HEADER, TYPE AND CONTROL MUST MATCH"
                  error={errors.accountId?.message}
                  browseLabel="Browse account"
                  pickerTitle="SELECT ACCOUNT"
                  testId="determination-account-display"
                  onChange={(accountId) =>
                    setValue("accountId", accountId, {
                      shouldValidate: true,
                      shouldDirty: true,
                    })
                  }
                />
                <Field
                  label="PRIORITY"
                  htmlFor="determination-priority"
                  required
                  hint="HIGHER PRIORITY WINS WHEN SPECIFICITY TIES"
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
                <h2 id="determination-scope">SCOPE</h2>
                <span className="panel-meta">
                  ALL BLANK = COMPANY DEFAULT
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
                  ONLY DIMENSIONS ALLOWED FOR THE ROLE MAY BE SET. THE SERVER
                  REJECTS OTHER COMBINATIONS AND ANY RULE THAT WOULD CREATE
                  AN AMBIGUOUS MATCH.
                </p>
              </div>
            </section>

            <section
              className="form-section"
              aria-labelledby="determination-validity"
            >
              <div className="form-section-head">
                <span className="ordinal">03</span>
                <h2 id="determination-validity">EFFECTIVE DATES &amp; NOTES</h2>
                <span className="panel-meta">AUDITED CHANGES</span>
              </div>
              <div className="form-grid">
                <Field
                  label="VALID FROM"
                  htmlFor="determination-valid-from"
                  hint="LEAVE BLANK FOR OPEN START"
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
                  label="VALID TO"
                  htmlFor="determination-valid-to"
                  hint="LEAVE BLANK FOR OPEN END"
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
                  label="ACTIVE"
                  htmlFor="determination-active"
                  hint="INACTIVE RULES NEVER RESOLVE"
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
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
                <Field
                  label="NOTES"
                  htmlFor="determination-notes"
                  className="field--full"
                  hint="OPTIONAL · UP TO 500 CHARACTERS"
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
              <PanelHead title="STATUS" id="determination-status-title" meta="LEDGER" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>ROLE</dt>
                    <dd>{watchedRole}</dd>
                  </div>
                  <div className="kv">
                    <dt>TRANSACTION TYPE</dt>
                    <dd>{watchedTransactionType}</dd>
                  </div>
                  <div className="kv">
                    <dt>ACCOUNT</dt>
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
                  title="DANGER ZONE"
                  id="determination-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION STOPS THIS RULE RESOLVING NEW POSTINGS.
                    POSTED JOURNALS KEEP THE ACCOUNT THEY USED.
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

      <ConfirmDialog
        open={deactivateOpen}
        title="DEACTIVATE RULE"
        description={
          rule
            ? `${rule.role} · ${rule.account_code} — ${rule.account_name}. THE RULE IS DEACTIVATED, NOT DELETED.`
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
