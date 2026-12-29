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
import { t } from "@/lib/labels";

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
            t(
              "common.the-record-etag-is-not-available-reload",
              "The record ETag is not available. Reload the record and try again.",
            ),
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
      showToast(editing ? t("master-data.warehouse-updated", "Warehouse updated.") : t("master-data.warehouse-created", "Warehouse created."));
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
          const message = apiErrorMessage(error, t("common.the-code-already-exists", "The code already exists."));
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            t(
              "master-data.the-warehouse-changed-since-this-form-was",
              "The warehouse changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, t("master-data.the-warehouse-could-not-be-saved", "The warehouse could not be saved.")),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!warehouseId) {
        throw new Error(t("master-data.no-warehouse-selected", "No warehouse selected."));
      }
      return deactivateWarehouse(warehouseId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "warehouses"],
      });
      showToast(t(
        "master-data.warehouse-deactivated-locations-and-history-remain",
        "Warehouse deactivated. Locations and history remain.",
      ));
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/warehouses" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "master-data.the-warehouse-could-not-be-deactivated",
          "The warehouse could not be deactivated.",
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
    const result = await warehouseQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing ? (warehouse?.code ?? t("master-data.edit-warehouse", "Edit warehouse")) : t("master-data.new-warehouse", "New warehouse");
  const subtitle = editing
    ? t(
      "master-data.warehouse-last-updated-updated-at",
      "{warehouse} · Last updated {updatedAt}",
      { warehouse: warehouse?.name ?? t("master-data.warehouse-master", "Warehouse master"), updatedAt: formatStamp(warehouse?.updated_at) },
    )
    : t("master-data.create-a-warehouse-site", "Create a warehouse site");

  if (editing && warehouseQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("master-data.edit-warehouse", "Edit warehouse")}
          subtitle={t("master-data.loading-warehouse-record", "Loading warehouse record")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("master-data.warehouses", "Warehouses"), to: "/master-data/warehouses" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("master-data.loading-warehouse", "Loading warehouse")}</strong>
          {t("master-data.reading-the-warehouse-master", "Reading the warehouse master.")}
        </div>
      </>
    );
  }

  if (editing && warehouseQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("master-data.edit-warehouse", "Edit warehouse")}
          subtitle={t("master-data.the-warehouse-could-not-be-loaded", "The warehouse could not be loaded")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("master-data.warehouses", "Warehouses"), to: "/master-data/warehouses" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="warehouse-load-error">
          <PanelHead title={t("common.warehouse", "Warehouse")} id="warehouse-load-error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                warehouseQuery.error,
                t("master-data.the-warehouse-could-not-be-loaded-2", "The warehouse could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void warehouseQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              <Link className="btn" to="/master-data/warehouses">
                {t("master-data.back-to-warehouses", "Back to warehouses")}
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
          { label: t("master-data.warehouses", "Warehouses"), to: "/master-data/warehouses" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/warehouses">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="warehouse-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="warehouse-read-only">
                {t(
                  "master-data.read-only-warehouse-warehouse-edit-required",
                  "Read only · warehouse:warehouse:edit required",
                )}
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
                    {t("common.reload-record", "Reload record")}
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
                <h2 id="warehouse-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("master-data.site-master", "Site master")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="warehouse-code"
                  required
                  hint={editing ? t("master-data.immutable-after-use", "Immutable after use") : t("master-data.e-g-main-north", "e.g. MAIN, NORTH")}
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
                  label={t("common.name", "Name")}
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
                  label={t("master-data.address", "Address")}
                  htmlFor="warehouse-address"
                  hint={t(
                    "master-data.optional-postal-address-for-this-site",
                    "Optional · Postal address for this site",
                  )}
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
                  label={t("master-data.goods-in-instructions", "Goods-in instructions")}
                  htmlFor="warehouse-goods-in"
                  hint={t(
                    "master-data.optional-what-suppliers-need-to-know-such",
                    "Optional · What suppliers need to know, such as opening hours or booking a slot",
                  )}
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
                  label={t("common.active", "Active")}
                  htmlFor="warehouse-active"
                  hint={t("master-data.inactive-sites-block-new-documents", "Inactive sites block new documents")}
                  className="field--full"
                >
                  <label className="check-control" htmlFor="warehouse-active">
                    <input
                      id="warehouse-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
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

          <aside className="rail" aria-label={t("master-data.warehouse-record-rail", "Warehouse record rail")}>
            <Panel aria-labelledby="warehouse-status-title">
              <PanelHead
                title={t("common.status", "Status")}
                id="warehouse-status-title"
                meta={t("common.master-data-2", "Master data")}
              />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>{t("common.code", "Code")}</dt>
                    <dd>{warehouse?.code ?? t("common.new", "New")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.created", "Created")}</dt>
                    <dd>{formatStamp(warehouse?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.updated", "Updated")}</dt>
                    <dd>{formatStamp(warehouse?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && warehouse?.is_active ? (
              <Panel aria-labelledby="warehouse-danger-title">
                <PanelHead
                  title={t("common.danger-zone", "Danger zone")}
                  id="warehouse-danger-title"
                  meta={t("common.audited", "Audited")}
                />
                <div className="danger-zone">
                  <p>
                    {t(
                      "master-data.deactivation-blocks-new-documents-locations-and-stock",
                      "Deactivation blocks new documents. Locations and stock history remain.",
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
        title={t("master-data.deactivate-warehouse", "Deactivate warehouse")}
        description={
          warehouse
            ? t(
              "master-data.warehouse-warehouse2-locations-and-history-remain",
              "{warehouse} · {warehouse2}. Locations and history remain.",
              { warehouse: warehouse.code, warehouse2: warehouse.name },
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
