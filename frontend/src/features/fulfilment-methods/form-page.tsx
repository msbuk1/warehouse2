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
    .min(1, "Code is required.")
    .max(30, "Code must be 30 characters or fewer."),
  name: z
    .string()
    .trim()
    .min(1, "Name is required.")
    .max(200, "Name must be 200 characters or fewer."),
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
            "The record ETag is not available. Reload the record and try again.",
          );
        }
        return updateFulfilmentMethod(fulfilmentMethodId, payload, currentEtag);
      }
      return createFulfilmentMethod({ code: values.code, ...payload });
    },
    onSuccess: () => {
      invalidate();
      showToast(editing ? "Fulfilment method updated." : "Fulfilment method created.");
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
          const message = formatApiErrorMessage(error, "The code already exists.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          formatApiErrorMessage(
            error,
            "The fulfilment method changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        formatApiErrorMessage(error, "The fulfilment method could not be saved."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!fulfilmentMethodId) {
        throw new Error("No fulfilment method selected.");
      }
      return deactivateFulfilmentMethod(
        fulfilmentMethodId,
        methodQuery.data?.etag ?? undefined,
      );
    },
    onSuccess: () => {
      invalidate();
      showToast("Fulfilment method deactivated. Existing orders keep their route.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/fulfilment-methods" });
    },
    onError: (error) => {
      setDeactivateError(
        formatApiErrorMessage(error, "The fulfilment method could not be deactivated."),
      );
    },
  });

  const remove = useMutation({
    mutationFn: () => {
      if (!fulfilmentMethodId) {
        throw new Error("No fulfilment method selected.");
      }
      return deleteFulfilmentMethod(
        fulfilmentMethodId,
        methodQuery.data?.etag ?? undefined,
      );
    },
    onSuccess: () => {
      invalidate();
      showToast("Fulfilment method deleted.");
      setDeleteOpen(false);
      void navigate({ to: "/master-data/fulfilment-methods" });
    },
    onError: (error) => {
      setDeleteError(
        formatApiErrorMessage(error, "The fulfilment method could not be deleted."),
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
    ? (method?.code ?? "Edit fulfilment method")
    : "New fulfilment method";
  const subtitle = editing
    ? `${method?.name ?? "Fulfilment method"} · ${method ? fulfilmentMethodSummary(method) : "Loading"}`
    : "Create a named set of sales order routing settings";

  if (editing && methodQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Edit fulfilment method"
          subtitle="Loading fulfilment method"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Fulfilment methods", to: "/master-data/fulfilment-methods" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading fulfilment method</strong>
          Reading the fulfilment method settings.
        </div>
      </>
    );
  }

  if (editing && methodQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit fulfilment method"
          subtitle="The fulfilment method could not be loaded"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Fulfilment methods", to: "/master-data/fulfilment-methods" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="method-load-error">
          <PanelHead title="Fulfilment method" id="method-load-error" meta="Error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {formatApiErrorMessage(
                methodQuery.error,
                "The fulfilment method could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void methodQuery.refetch()}>Retry</Button>
              <Link className="btn" to="/master-data/fulfilment-methods">
                Back to fulfilment methods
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
          { label: "Master data" },
          { label: "Fulfilment methods", to: "/master-data/fulfilment-methods" },
          { label: editing ? "Edit" : "New" },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/fulfilment-methods">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="fulfilment-method-form"
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="fulfilment-method-read-only">
                Read only · sales:fulfilment-method:edit required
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
                    Reload record
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="method-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="method-identity">Identity</h2>
                <span className="panel-meta">Settings object</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Code"
                  htmlFor="method-code"
                  required
                  hint={editing ? "Code is fixed once created" : "e.g. STANDARD"}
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
                  label="Name"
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
                <h2 id="method-routing">Routing</h2>
                <span className="panel-meta">Allocation · invoice timing</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Allocation mode"
                  htmlFor="method-allocation-mode"
                  required
                  error={errors.allocationMode?.message}
                >
                  <Select
                    id="method-allocation-mode"
                    disabled={!canEdit}
                    {...register("allocationMode")}
                  >
                    <option value="AUTOMATIC">Automatic allocation</option>
                    <option value="MANUAL">Manual allocation</option>
                  </Select>
                </Field>
                <Field
                  label="Ship complete"
                  htmlFor="method-ship-complete"
                  required
                  error={errors.shipComplete?.message}
                >
                  <Select
                    id="method-ship-complete"
                    disabled={!canEdit}
                    {...register("shipComplete")}
                  >
                    <option value="false">No — part-shipments allowed</option>
                    <option value="true">Yes — ship complete only</option>
                  </Select>
                </Field>
                <Field
                  label="Non-stock invoicing"
                  htmlFor="method-non-stock-invoicing"
                  required
                  error={errors.nonStockInvoicing?.message}
                >
                  <Select
                    id="method-non-stock-invoicing"
                    disabled={!canEdit}
                    {...register("nonStockInvoicing")}
                  >
                    <option value="WITH_GOODS">Non-stock with goods</option>
                    <option value="STRAIGHT_TO_INVOICE">
                      Non-stock straight to invoice
                    </option>
                  </Select>
                </Field>
                <Field
                  label="Invoice timing"
                  htmlFor="method-invoice-timing"
                  required
                  error={errors.invoiceTiming?.message}
                >
                  <Select
                    id="method-invoice-timing"
                    disabled={!canEdit}
                    {...register("invoiceTiming")}
                  >
                    <option value="ON_DESPATCH">Invoice on despatch</option>
                    <option value="ON_ACKNOWLEDGEMENT">
                      Invoice on acknowledgement
                    </option>
                  </Select>
                </Field>
                <Field
                  label="Default warehouse"
                  htmlFor="method-default-warehouse"
                  hint="Optional · blank means the company default"
                  error={errors.defaultWarehouseId?.message}
                >
                  <Select
                    id="method-default-warehouse"
                    disabled={!canEdit}
                    {...register("defaultWarehouseId")}
                  >
                    <option value="">Company default</option>
                    {warehouses.map((warehouse) => (
                      <option key={warehouse.id} value={warehouse.id}>
                        {warehouse.code} · {warehouse.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="Active"
                  htmlFor="method-active"
                  hint="Inactive methods cannot be newly assigned"
                >
                  <label className="check-control" htmlFor="method-active">
                    <input
                      id="method-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "On" : "Off"}</span>
                  </label>
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label="Fulfilment method rail">
            <Panel aria-labelledby="method-status-title">
              <PanelHead title="Status" id="method-status-title" meta="Record" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={method?.is_active === false ? "muted" : "default"}>
                    {method?.is_active === false ? "Inactive" : "Active"}
                  </StatusPill>
                </p>
                <dl className="detail-list">
                  <div>
                    <dt>Version</dt>
                    <dd>{method?.version ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>Updated</dt>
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
                <PanelHead title="Actions" id="method-actions-title" meta="Danger zone" />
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
                        Deactivate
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
                      Delete
                    </Button>
                  </div>
                  <p className="cell-sub">
                    A method used by customers, orders or the company default cannot be
                    deleted. Deactivate it instead.
                  </p>
                </PanelBody>
              </Panel>
            ) : null}
          </aside>
        </div>
      </form>

      <ConfirmDialog
        open={deactivateOpen}
        title="Deactivate fulfilment method"
        description={
          method
            ? `${method.code} · ${method.name}. Existing orders keep their route; new orders cannot pick it.`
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
      <ConfirmDialog
        open={deleteOpen}
        title="Delete fulfilment method"
        description={
          method
            ? `${method.code} · ${method.name} will be removed. This cannot be undone.`
            : undefined
        }
        confirmLabel="Delete"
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
