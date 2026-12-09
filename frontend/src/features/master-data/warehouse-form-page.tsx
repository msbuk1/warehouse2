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
  isActive: true,
};

function toFormValues(warehouse: WarehouseRecord): WarehouseFormValues {
  return {
    code: warehouse.code,
    name: warehouse.name,
    address: warehouse.address ?? "",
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
            "THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.",
          );
        }
        return updateWarehouse(
          warehouseId,
          {
            code: values.code,
            name: values.name,
            address: values.address.trim() || null,
            is_active: values.isActive,
          },
          currentEtag,
        );
      }
      return createWarehouse({
        code: values.code,
        name: values.name,
        address: values.address.trim() || null,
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
      showToast(editing ? "WAREHOUSE UPDATED." : "WAREHOUSE CREATED.");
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
          const message = apiErrorMessage(error, "THE CODE ALREADY EXISTS.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "THE WAREHOUSE CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE WAREHOUSE COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!warehouseId) {
        throw new Error("NO WAREHOUSE SELECTED.");
      }
      return deactivateWarehouse(warehouseId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "warehouses"],
      });
      showToast("WAREHOUSE DEACTIVATED. LOCATIONS AND HISTORY REMAIN.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/warehouses" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE WAREHOUSE COULD NOT BE DEACTIVATED."),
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

  const title = editing ? (warehouse?.code ?? "EDIT WAREHOUSE") : "NEW WAREHOUSE";
  const subtitle = editing
    ? `${warehouse?.name ?? "WAREHOUSE MASTER"} · LAST UPDATED ${formatStamp(warehouse?.updated_at)}`
    : "CREATE A WAREHOUSE SITE";

  if (editing && warehouseQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT WAREHOUSE"
          subtitle="LOADING WAREHOUSE RECORD"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "WAREHOUSES", to: "/master-data/warehouses" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING WAREHOUSE</strong>
          READING THE WAREHOUSE MASTER.
        </div>
      </>
    );
  }

  if (editing && warehouseQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT WAREHOUSE"
          subtitle="THE WAREHOUSE COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "WAREHOUSES", to: "/master-data/warehouses" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="warehouse-load-error">
          <PanelHead title="WAREHOUSE" id="warehouse-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                warehouseQuery.error,
                "THE WAREHOUSE COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void warehouseQuery.refetch()}>
                [ RETRY ]
              </Button>
              <Link className="btn" to="/master-data/warehouses">
                [ BACK TO WAREHOUSES ]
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
          { label: "MASTER DATA" },
          { label: "WAREHOUSES", to: "/master-data/warehouses" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/warehouses">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="warehouse-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="warehouse-read-only">
                READ ONLY · warehouse:warehouse:edit REQUIRED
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
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="warehouse-conflict"
              >
                [!] {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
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
                <h2 id="warehouse-identity">IDENTITY</h2>
                <span className="panel-meta">SITE MASTER</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="warehouse-code"
                  required
                  hint={editing ? "IMMUTABLE AFTER USE" : "E.G. MAIN, NORTH"}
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
                  label="NAME"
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
                  label="ADDRESS"
                  htmlFor="warehouse-address"
                  hint="OPTIONAL · POSTAL ADDRESS FOR THIS SITE"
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
                  label="ACTIVE"
                  htmlFor="warehouse-active"
                  hint="INACTIVE SITES BLOCK NEW DOCUMENTS"
                  className="field--full"
                >
                  <label className="check-control" htmlFor="warehouse-active">
                    <input
                      id="warehouse-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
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
                title="STATUS"
                id="warehouse-status-title"
                meta="MASTER DATA"
              />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>CODE</dt>
                    <dd>{warehouse?.code ?? "NEW"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CREATED</dt>
                    <dd>{formatStamp(warehouse?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>UPDATED</dt>
                    <dd>{formatStamp(warehouse?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && warehouse?.is_active ? (
              <Panel aria-labelledby="warehouse-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="warehouse-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION BLOCKS NEW DOCUMENTS. LOCATIONS AND STOCK
                    HISTORY REMAIN.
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
        title="DEACTIVATE WAREHOUSE"
        description={
          warehouse
            ? `${warehouse.code} · ${warehouse.name}. LOCATIONS AND HISTORY REMAIN.`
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
