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
import { StatusPill } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { PostingAccountsPanel } from "@/features/ledger/posting-accounts-panel";
import { DimensionDefaultsPanel } from "@/features/ledger/dimension-defaults-panel";
import type { WarehouseRecord } from "@/lib/api/warehouse";
import {
  createWarehouse,
  deactivateWarehouse,
  updateWarehouse,
} from "@/lib/api/warehouse";
import {
  apiErrorMessage,
  conflictField,
  isConflict,
} from "@/features/master-data/errors";
import {
  warehouseQueryOptions,
} from "@/features/master-data/queries";
import {
  warehouseSchema,
  type WarehouseFormValues,
} from "@/features/master-data/schemas";

export interface WarehouseFormPageProps {
  warehouseId?: string;
  canEdit: boolean;
  /** accounting:determination:view — gates the posting-accounts panel. */
  canViewPostingAccounts?: boolean;
  /** accounting:determination:edit — gates CHANGE on the panel. */
  canEditPostingAccounts?: boolean;
}

const EMPTY_VALUES: WarehouseFormValues = {
  code: "",
  name: "",
  address: "",
  goodsInInstructions: "",
  isActive: true,
};

function toFormValues(warehouse: WarehouseRecord): WarehouseFormValues {
  return {
    code: warehouse.code,
    name: warehouse.name,
    address: warehouse.address ?? "",
    goodsInInstructions: warehouse.goods_in_instructions ?? "",
    isActive: warehouse.is_active,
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

export function WarehouseFormPage({
  warehouseId,
  canEdit,
  canViewPostingAccounts,
  canEditPostingAccounts,
}: WarehouseFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = warehouseId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const warehouseQuery = useQuery({
    ...warehouseQueryOptions(warehouseId ?? ""),
    enabled: editing,
  });

  const {
    register,
    handleSubmit,
    reset,
    setError,
    control,
    formState: { errors, isDirty },
  } = useForm<WarehouseFormValues>({
    resolver: zodResolver(warehouseSchema),
    defaultValues: EMPTY_VALUES,
  });

  const isActive = useWatch({ control, name: "isActive" });
  const warehouse = warehouseQuery.data?.data;

  useEffect(() => {
    if (!warehouse) {
      return;
    }
    reset(toFormValues(warehouse));
  }, [reset, warehouse]);

  const save = useMutation({
    mutationFn: async (values: WarehouseFormValues) => {
      if (editing && warehouseId) {
        const currentEtag = warehouseQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            "The record ETag is not available. Reload the record and try again.",
          );
        }
        return updateWarehouse(
          warehouseId,
          {
            code: values.code,
            name: values.name,
            address: values.address.trim() || null,
            goods_in_instructions: values.goodsInInstructions || null,
            is_active: values.isActive,
          },
          currentEtag,
        );
      }
      return createWarehouse({
        code: values.code,
        name: values.name,
        address: values.address.trim() || null,
        goods_in_instructions: values.goodsInInstructions || null,
        is_active: values.isActive,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "warehouses"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "warehouse"],
      });
      showToast(editing ? "Warehouse updated." : "Warehouse created.");
      void navigate({ to: "/master-data/warehouses" });
    },
    onError: (error) => {
      if (error instanceof Error && !("status" in error)) {
        setFormError(error.message);
        return;
      }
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
            "The warehouse changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "The warehouse could not be saved."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!warehouseId) {
        throw new Error("No warehouse selected.");
      }
      return deactivateWarehouse(warehouseId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "warehouses"],
      });
      showToast("Warehouse deactivated. Locations and history remain.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/warehouses" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The warehouse could not be deactivated."),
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
    const result = await warehouseQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing ? (warehouse?.code ?? "Edit warehouse") : "New warehouse";
  const subtitle = editing
    ? `${warehouse?.name ?? "Warehouse master"} · Last updated ${formatStamp(warehouse?.updated_at)}`
    : "Create a warehouse site";

  if (editing && warehouseQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Edit warehouse"
          subtitle="Loading warehouse record"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Warehouses", to: "/master-data/warehouses" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading warehouse</strong>
          Reading the warehouse master.
        </div>
      </>
    );
  }

  if (editing && warehouseQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit warehouse"
          subtitle="The warehouse could not be loaded"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Warehouses", to: "/master-data/warehouses" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="warehouse-load-error">
          <PanelHead title="Warehouse" id="warehouse-load-error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                warehouseQuery.error,
                "The warehouse could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void warehouseQuery.refetch()}>
                Retry
              </Button>
              <Link className="btn" to="/master-data/warehouses">
                Back to warehouses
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
          { label: "Warehouses", to: "/master-data/warehouses" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/warehouses">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="warehouse-form"
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="warehouse-read-only">
                Read only · warehouse:warehouse:edit required
              </span>
            )}
          </>
        }
      />
      <form id="warehouse-form" onSubmit={onSubmit} noValidate>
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
                data-testid="warehouse-conflict"
              >
                {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    Reload record
                  </Button>
                </div>
              </div>
            ) : null}

            <section
              className="form-section"
              aria-labelledby="warehouse-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="warehouse-identity">Identity</h2>
                <span className="panel-meta">Site master</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Code"
                  htmlFor="warehouse-code"
                  required
                  hint={editing ? "Immutable after use" : "e.g. MAIN, NORTH"}
                  error={errors.code?.message}
                >
                  <Input
                    id="warehouse-code"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label="Name"
                  htmlFor="warehouse-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="warehouse-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label="Address"
                  htmlFor="warehouse-address"
                  hint="Optional · Postal address for this site"
                  error={errors.address?.message}
                  className="field--full"
                >
                  <Textarea
                    id="warehouse-address"
                    rows={3}
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("address")}
                  />
                </Field>
                <Field
                  label="Goods-in instructions"
                  htmlFor="warehouse-goods-in"
                  hint="Optional · What suppliers need to know, such as opening hours or booking a slot"
                  error={errors.goodsInInstructions?.message}
                  className="field--full"
                >
                  <Textarea
                    id="warehouse-goods-in"
                    rows={3}
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("goodsInInstructions")}
                  />
                </Field>
                <Field
                  label="Active"
                  htmlFor="warehouse-active"
                  hint="Inactive sites block new documents"
                  className="field--full"
                >
                  <label className="check-control" htmlFor="warehouse-active">
                    <input
                      id="warehouse-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "On" : "Off"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <PostingAccountsPanel
              kind="warehouse"
              warehouseId={warehouseId}
              canView={canViewPostingAccounts ?? false}
              canEdit={canEditPostingAccounts ?? false}
              ordinal="02"
            />

            <DimensionDefaultsPanel
              ownerType="warehouse"
              ownerId={warehouseId}
              canEdit={canEdit}
              ordinal="03"
            />
          </div>

          <aside className="rail" aria-label="Warehouse record rail">
            <Panel aria-labelledby="warehouse-status-title">
              <PanelHead
                title="Status"
                id="warehouse-status-title"
                meta="Master data"
              />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "Active" : "Inactive"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>Code</dt>
                    <dd>{warehouse?.code ?? "New"}</dd>
                  </div>
                  <div className="kv">
                    <dt>Created</dt>
                    <dd>{formatStamp(warehouse?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>Updated</dt>
                    <dd>{formatStamp(warehouse?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && warehouse?.is_active ? (
              <Panel aria-labelledby="warehouse-danger-title">
                <PanelHead
                  title="Danger zone"
                  id="warehouse-danger-title"
                  meta="Audited"
                />
                <div className="danger-zone">
                  <p>
                    Deactivation blocks new documents. Locations and stock
                    history remain.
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
        title="Deactivate warehouse"
        description={
          warehouse
            ? `${warehouse.code} · ${warehouse.name}. Locations and history remain.`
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
