import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatApiErrorMessage } from "@/lib/api/client";
import { warehousesQueryOptions } from "@/features/master-data/queries";
import { conflictField, isConflict } from "@/features/partners/errors";
import { t } from "@/lib/labels";
import {
  createFulfilmentMethod,
  deactivateFulfilmentMethod,
  deleteFulfilmentMethod,
  updateFulfilmentMethod,
  type FulfilmentMethodOut,
} from "./api";
import { fulfilmentMethodSummary } from "./labels";
import { fulfilmentMethodQueryOptions } from "./queries";

export interface FulfilmentMethodFormPageProps {
  fulfilmentMethodId?: string;
  canEdit: boolean;
}

const schema = z.object({
  code: z
    .string()
    .trim()
    .min(1, t("common.code-is-required", "Code is required."))
    .max(30, t("common.code-must-be-30-characters-or-fewer", "Code must be 30 characters or fewer.")),
  name: z
    .string()
    .trim()
    .min(1, t("common.name-is-required", "Name is required."))
    .max(200, t("common.name-must-be-200-characters-or-fewer", "Name must be 200 characters or fewer.")),
  allocationMode: z.enum(["AUTOMATIC", "MANUAL"]),
  shipComplete: z.enum(["true", "false"]),
  nonStockInvoicing: z.enum(["WITH_GOODS", "STRAIGHT_TO_INVOICE"]),
  invoiceTiming: z.enum(["ON_DESPATCH", "ON_ACKNOWLEDGEMENT"]),
  defaultWarehouseId: z.string(),
  isActive: z.boolean(),
});

type FormValues = z.infer<typeof schema>;

const EMPTY_VALUES: FormValues = {
  code: "",
  name: "",
  allocationMode: "AUTOMATIC",
  shipComplete: "false",
  nonStockInvoicing: "WITH_GOODS",
  invoiceTiming: "ON_DESPATCH",
  defaultWarehouseId: "",
  isActive: true,
};

function toFormValues(method: FulfilmentMethodOut): FormValues {
  return {
    code: method.code,
    name: method.name,
    allocationMode:
      method.allocation_mode === "MANUAL" ? "MANUAL" : "AUTOMATIC",
    shipComplete: method.ship_complete ? "true" : "false",
    nonStockInvoicing:
      method.non_stock_invoicing === "STRAIGHT_TO_INVOICE"
        ? "STRAIGHT_TO_INVOICE"
        : "WITH_GOODS",
    invoiceTiming:
      method.invoice_timing === "ON_ACKNOWLEDGEMENT"
        ? "ON_ACKNOWLEDGEMENT"
        : "ON_DESPATCH",
    defaultWarehouseId: method.default_warehouse_id ?? "",
    isActive: method.is_active,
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

export function FulfilmentMethodFormPage({
  fulfilmentMethodId,
  canEdit,
}: FulfilmentMethodFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = fulfilmentMethodId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const methodQuery = useQuery({
    ...fulfilmentMethodQueryOptions(fulfilmentMethodId ?? ""),
    enabled: editing,
  });
  const warehousesQuery = useQuery(
    warehousesQueryOptions({ isActive: true, pageSize: 100 }),
  );
  const warehouses = warehousesQuery.data?.data ?? [];

  const {
    register,
    handleSubmit,
    reset,
    setError,
    control,
    formState: { errors, isDirty },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: EMPTY_VALUES,
  });

  const isActive = useWatch({ control, name: "isActive" });
  const method = methodQuery.data?.data;

  useEffect(() => {
    if (!method) {
      return;
    }
    reset(toFormValues(method));
  }, [reset, method]);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["sales", "fulfilment-method"] });
    void queryClient.invalidateQueries({ queryKey: ["sales", "fulfilment-methods"] });
  };

  const save = useMutation({
    mutationFn: async (values: FormValues) => {
      const payload = {
        name: values.name,
        allocation_mode: values.allocationMode,
        ship_complete: values.shipComplete === "true",
        non_stock_invoicing: values.nonStockInvoicing,
        invoice_timing: values.invoiceTiming,
        default_warehouse_id: values.defaultWarehouseId || null,
        is_active: values.isActive,
      };
      if (editing && fulfilmentMethodId) {
        const currentEtag = methodQuery.data?.etag ?? null;
        if (!currentEtag) {
          throw new Error(
            t(
              "common.the-record-etag-is-not-available-reload",
              "The record ETag is not available. Reload the record and try again.",
            ),
          );
        }
        return updateFulfilmentMethod(fulfilmentMethodId, payload, currentEtag);
      }
      return createFulfilmentMethod({ code: values.code, ...payload });
    },
    onSuccess: () => {
      invalidate();
      showToast(editing ? t("fulfilment-methods.fulfilment-method-updated", "Fulfilment method updated.") : t("fulfilment-methods.fulfilment-method-created", "Fulfilment method created."));
      void navigate({ to: "/master-data/fulfilment-methods" });
    },
    onError: (error) => {
      if (error instanceof Error && !("status" in error)) {
        setFormError(error.message);
        return;
      }
      if (isConflict(error)) {
        const field = conflictField(error);
        if (field === "code") {
          const message = formatApiErrorMessage(error, t("common.the-code-already-exists", "The code already exists."));
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          formatApiErrorMessage(
            error,
            t(
              "fulfilment-methods.the-fulfilment-method-changed-since-this-form",
              "The fulfilment method changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        formatApiErrorMessage(error, t(
          "fulfilment-methods.the-fulfilment-method-could-not-be-saved",
          "The fulfilment method could not be saved.",
        )),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!fulfilmentMethodId) {
        throw new Error(t("fulfilment-methods.no-fulfilment-method-selected", "No fulfilment method selected."));
      }
      return deactivateFulfilmentMethod(
        fulfilmentMethodId,
        methodQuery.data?.etag ?? undefined,
      );
    },
    onSuccess: () => {
      invalidate();
      showToast(t(
        "fulfilment-methods.fulfilment-method-deactivated-existing-orders-keep-their",
        "Fulfilment method deactivated. Existing orders keep their route.",
      ));
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/fulfilment-methods" });
    },
    onError: (error) => {
      setDeactivateError(
        formatApiErrorMessage(error, t(
          "fulfilment-methods.the-fulfilment-method-could-not-be-deactivated",
          "The fulfilment method could not be deactivated.",
        )),
      );
    },
  });

  const remove = useMutation({
    mutationFn: () => {
      if (!fulfilmentMethodId) {
        throw new Error(t("fulfilment-methods.no-fulfilment-method-selected", "No fulfilment method selected."));
      }
      return deleteFulfilmentMethod(
        fulfilmentMethodId,
        methodQuery.data?.etag ?? undefined,
      );
    },
    onSuccess: () => {
      invalidate();
      showToast(t("fulfilment-methods.fulfilment-method-deleted", "Fulfilment method deleted."));
      setDeleteOpen(false);
      void navigate({ to: "/master-data/fulfilment-methods" });
    },
    onError: (error) => {
      setDeleteError(
        formatApiErrorMessage(error, t(
          "fulfilment-methods.the-fulfilment-method-could-not-be-deleted",
          "The fulfilment method could not be deleted.",
        )),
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
    const result = await methodQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing
    ? (method?.code ?? t("fulfilment-methods.edit-fulfilment-method", "Edit fulfilment method"))
    : t("fulfilment-methods.new-fulfilment-method", "New fulfilment method");
  const subtitle = editing
    ? `${method?.name ?? t("common.fulfilment-method", "Fulfilment method")} · ${method ? fulfilmentMethodSummary(method) : t("common.loading", "Loading")}`
    : t(
      "fulfilment-methods.create-a-named-set-of-sales-order",
      "Create a named set of sales order routing settings",
    );

  if (editing && methodQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("fulfilment-methods.edit-fulfilment-method", "Edit fulfilment method")}
          subtitle={t("fulfilment-methods.loading-fulfilment-method", "Loading fulfilment method")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("fulfilment-methods.fulfilment-methods", "Fulfilment methods"), to: "/master-data/fulfilment-methods" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("fulfilment-methods.loading-fulfilment-method", "Loading fulfilment method")}</strong>
          {t(
            "fulfilment-methods.reading-the-fulfilment-method-settings",
            "Reading the fulfilment method settings.",
          )}
        </div>
      </>
    );
  }

  if (editing && methodQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("fulfilment-methods.edit-fulfilment-method", "Edit fulfilment method")}
          subtitle={t(
            "fulfilment-methods.the-fulfilment-method-could-not-be-loaded",
            "The fulfilment method could not be loaded",
          )}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("fulfilment-methods.fulfilment-methods", "Fulfilment methods"), to: "/master-data/fulfilment-methods" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="method-load-error">
          <PanelHead title={t("common.fulfilment-method", "Fulfilment method")} id="method-load-error" meta={t("common.error", "Error")} />
          <PanelBody>
            <div className="error-state" role="alert">
              {formatApiErrorMessage(
                methodQuery.error,
                t(
                  "fulfilment-methods.the-fulfilment-method-could-not-be-loaded-2",
                  "The fulfilment method could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void methodQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              <Link className="btn" to="/master-data/fulfilment-methods">
                {t("fulfilment-methods.back-to-fulfilment-methods", "Back to fulfilment methods")}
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
          { label: t("common.master-data-2", "Master data") },
          { label: t("fulfilment-methods.fulfilment-methods", "Fulfilment methods"), to: "/master-data/fulfilment-methods" },
          { label: editing ? t("common.edit", "Edit") : t("common.new", "New") },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/fulfilment-methods">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="fulfilment-method-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="fulfilment-method-read-only">
                {t(
                  "fulfilment-methods.read-only-sales-fulfilment-method-edit-required",
                  "Read only · sales:fulfilment-method:edit required",
                )}
              </span>
            )}
          </>
        }
      />
      <form id="fulfilment-method-form" onSubmit={onSubmit} noValidate>
        <div className="editor-layout">
          <div>
            {formError ? (
              <div className="error-state" role="alert">
                {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div className="error-state" role="alert" data-testid="method-conflict">
                {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    {t("common.reload-record", "Reload record")}
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="method-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="method-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("fulfilment-methods.settings-object", "Settings object")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="method-code"
                  required
                  hint={editing ? t("fulfilment-methods.code-is-fixed-once-created", "Code is fixed once created") : t("fulfilment-methods.e-g-standard", "e.g. STANDARD")}
                  error={errors.code?.message}
                >
                  <Input
                    id="method-code"
                    autoComplete="off"
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label={t("common.name", "Name")}
                  htmlFor="method-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="method-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="method-routing">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="method-routing">{t("fulfilment-methods.routing", "Routing")}</h2>
                <span className="panel-meta">{t("fulfilment-methods.allocation-invoice-timing", "Allocation · invoice timing")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("fulfilment-methods.allocation-mode", "Allocation mode")}
                  htmlFor="method-allocation-mode"
                  required
                  error={errors.allocationMode?.message}
                >
                  <Select
                    id="method-allocation-mode"
                    disabled={!canEdit}
                    {...register("allocationMode")}
                  >
                    <option value="AUTOMATIC">{t("fulfilment-methods.automatic-allocation", "Automatic allocation")}</option>
                    <option value="MANUAL">{t("fulfilment-methods.manual-allocation", "Manual allocation")}</option>
                  </Select>
                </Field>
                <Field
                  label={t("fulfilment-methods.ship-complete", "Ship complete")}
                  htmlFor="method-ship-complete"
                  required
                  error={errors.shipComplete?.message}
                >
                  <Select
                    id="method-ship-complete"
                    disabled={!canEdit}
                    {...register("shipComplete")}
                  >
                    <option value="false">{t("fulfilment-methods.no-part-shipments-allowed", "No — part-shipments allowed")}</option>
                    <option value="true">{t("fulfilment-methods.yes-ship-complete-only", "Yes — ship complete only")}</option>
                  </Select>
                </Field>
                <Field
                  label={t("fulfilment-methods.non-stock-invoicing", "Non-stock invoicing")}
                  htmlFor="method-non-stock-invoicing"
                  required
                  error={errors.nonStockInvoicing?.message}
                >
                  <Select
                    id="method-non-stock-invoicing"
                    disabled={!canEdit}
                    {...register("nonStockInvoicing")}
                  >
                    <option value="WITH_GOODS">{t("fulfilment-methods.non-stock-with-goods", "Non-stock with goods")}</option>
                    <option value="STRAIGHT_TO_INVOICE">
                      {t("fulfilment-methods.non-stock-straight-to-invoice", "Non-stock straight to invoice")}
                    </option>
                  </Select>
                </Field>
                <Field
                  label={t("fulfilment-methods.invoice-timing", "Invoice timing")}
                  htmlFor="method-invoice-timing"
                  required
                  error={errors.invoiceTiming?.message}
                >
                  <Select
                    id="method-invoice-timing"
                    disabled={!canEdit}
                    {...register("invoiceTiming")}
                  >
                    <option value="ON_DESPATCH">{t("fulfilment-methods.invoice-on-despatch", "Invoice on despatch")}</option>
                    <option value="ON_ACKNOWLEDGEMENT">
                      {t("fulfilment-methods.invoice-on-acknowledgement", "Invoice on acknowledgement")}
                    </option>
                  </Select>
                </Field>
                <Field
                  label={t("fulfilment-methods.default-warehouse", "Default warehouse")}
                  htmlFor="method-default-warehouse"
                  hint={t(
                    "fulfilment-methods.optional-blank-means-the-company-default",
                    "Optional · blank means the company default",
                  )}
                  error={errors.defaultWarehouseId?.message}
                >
                  <Select
                    id="method-default-warehouse"
                    disabled={!canEdit}
                    {...register("defaultWarehouseId")}
                  >
                    <option value="">{t("common.company-default", "Company default")}</option>
                    {warehouses.map((warehouse) => (
                      <option key={warehouse.id} value={warehouse.id}>
                        {warehouse.code} · {warehouse.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="method-active"
                  hint={t(
                    "fulfilment-methods.inactive-methods-cannot-be-newly-assigned",
                    "Inactive methods cannot be newly assigned",
                  )}
                >
                  <label className="check-control" htmlFor="method-active">
                    <input
                      id="method-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label={t("fulfilment-methods.fulfilment-method-rail", "Fulfilment method rail")}>
            <Panel aria-labelledby="method-status-title">
              <PanelHead title={t("common.status", "Status")} id="method-status-title" meta={t("fulfilment-methods.record", "Record")} />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={method?.is_active === false ? "muted" : "default"}>
                    {method?.is_active === false ? t("common.inactive", "Inactive") : t("common.active", "Active")}
                  </StatusPill>
                </p>
                <dl className="detail-list">
                  <div>
                    <dt>{t("common.version", "Version")}</dt>
                    <dd>{method?.version ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>{t("common.updated", "Updated")}</dt>
                    <dd>{formatStamp(method?.updated_at)}</dd>
                  </div>
                </dl>
                {method ? (
                  <p className="cell-sub" data-testid="method-summary">
                    {fulfilmentMethodSummary(method)}
                  </p>
                ) : null}
              </PanelBody>
            </Panel>
            {editing && canEdit ? (
              <Panel aria-labelledby="method-actions-title">
                <PanelHead title={t("common.actions", "Actions")} id="method-actions-title" meta={t("common.danger-zone", "Danger zone")} />
                <PanelBody>
                  {method?.is_active ? (
                    <div className="form-actions">
                      <Button
                        variant="danger"
                        type="button"
                        onClick={() => {
                          setDeactivateError(null);
                          setDeactivateOpen(true);
                        }}
                      >
                        {t("common.action-deactivate", "Deactivate")}
                      </Button>
                    </div>
                  ) : null}
                  <div className="form-actions">
                    <Button
                      variant="danger"
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteOpen(true);
                      }}
                    >
                      {t("common.action-delete", "Delete")}
                    </Button>
                  </div>
                  <p className="cell-sub">
                    {t(
                      "fulfilment-methods.a-method-used-by-customers-orders-or",
                      "A method used by customers, orders or the company default cannot be deleted. Deactivate it instead.",
                    )}
                  </p>
                </PanelBody>
              </Panel>
            ) : null}
          </aside>
        </div>
      </form>

      <ConfirmDialog
        open={deactivateOpen}
        title={t("fulfilment-methods.deactivate-fulfilment-method", "Deactivate fulfilment method")}
        description={
          method
            ? t(
              "fulfilment-methods.method-method2-existing-orders-keep-their-route",
              "{method} · {method2}. Existing orders keep their route; new orders cannot pick it.",
              { method: method.code, method2: method.name },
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
      <ConfirmDialog
        open={deleteOpen}
        title={t("fulfilment-methods.delete-fulfilment-method", "Delete fulfilment method")}
        description={
          method
            ? t(
              "fulfilment-methods.method-method2-will-be-removed-this-cannot",
              "{method} · {method2} will be removed. This cannot be undone.",
              { method: method.code, method2: method.name },
            )
            : undefined
        }
        confirmLabel={t("common.action-delete", "Delete")}
        busy={remove.isPending}
        error={deleteError}
        onConfirm={() => remove.mutate()}
        onClose={() => {
          if (!remove.isPending) {
            setDeleteOpen(false);
            setDeleteError(null);
          }
        }}
      />
    </>
  );
}
