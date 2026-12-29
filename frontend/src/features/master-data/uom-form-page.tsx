import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EntityPicker } from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import type { UomRecord } from "@/lib/api/catalog";
import { createUom, deactivateUom, updateUom } from "@/lib/api/catalog";
import { quantityPrecisions } from "@/features/master-data/constants";
import {
  apiErrorMessage,
  conflictField,
  isConflict,
} from "@/features/master-data/errors";
import {
  uomQueryOptions,
  uomsQueryOptions,
} from "@/features/master-data/queries";
import {
  uomSchema,
  type UomFormValues,
} from "@/features/master-data/schemas";
import { t } from "@/lib/labels";

export interface UomFormPageProps {
  uomId?: string;
  canEdit: boolean;
}

const EMPTY_VALUES: UomFormValues = {
  code: "",
  description: "",
  precision: "0",
  baseUomId: "",
  conversionFactor: "",
  isActive: true,
};

function toFormValues(uom: UomRecord): UomFormValues {
  return {
    code: uom.code,
    description: uom.description,
    precision: String(uom.precision),
    baseUomId: uom.base_uom_id ?? "",
    conversionFactor: uom.conversion_factor ?? "",
    isActive: uom.is_active,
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

export function UomFormPage({ uomId, canEdit }: UomFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = uomId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const uomQuery = useQuery({
    ...uomQueryOptions(uomId ?? ""),
    enabled: editing,
  });
  const uomsQuery = useQuery(uomsQueryOptions({ pageSize: 100 }));

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<UomFormValues>({
    resolver: zodResolver(uomSchema),
    defaultValues: EMPTY_VALUES,
  });

  const baseUomId = useWatch({ control, name: "baseUomId" });
  const isActive = useWatch({ control, name: "isActive" });
  const precision = useWatch({ control, name: "precision" });
  const uom = uomQuery.data?.data;

  useEffect(() => {
    if (!uom) {
      return;
    }
    reset(toFormValues(uom));
  }, [reset, uom]);

  const baseUom = uomsQuery.data?.data.find((row) => row.id === baseUomId);
  const availableBaseUoms = useMemo(
    () =>
      (uomsQuery.data?.data ?? []).filter(
        (row) => row.id !== uomId && row.is_active,
      ),
    [uomId, uomsQuery.data?.data],
  );

  const save = useMutation({
    mutationFn: async (values: UomFormValues) => {
      const conversionFactor = values.conversionFactor.trim();
      if (editing && uomId) {
        const currentEtag = uomQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            t(
              "common.the-record-etag-is-not-available-reload",
              "The record ETag is not available. Reload the record and try again.",
            ),
          );
        }
        const payload = {
          description: values.description,
          precision: Number(values.precision),
          conversion_factor: conversionFactor || null,
          is_active: values.isActive,
          ...(values.baseUomId ? { base_uom_id: values.baseUomId } : {}),
        };
        return updateUom(uomId, payload, currentEtag);
      }
      return createUom({
        code: values.code,
        description: values.description,
        precision: Number(values.precision),
        base_uom_id: values.baseUomId || null,
        conversion_factor: conversionFactor || null,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["master-data", "uoms"] });
      void queryClient.invalidateQueries({ queryKey: ["master-data", "uom"] });
      showToast(editing ? t("master-data.unit-of-measure-updated", "Unit of measure updated.") : t("master-data.unit-of-measure-created", "Unit of measure created."));
      void navigate({ to: "/master-data/uoms" });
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
              "master-data.the-unit-of-measure-changed-since-this",
              "The unit of measure changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, t("master-data.the-unit-of-measure-could-not-be-2", "The unit of measure could not be saved.")),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!uomId) {
        throw new Error(t("master-data.no-unit-of-measure-selected", "No unit of measure selected."));
      }
      return deactivateUom(uomId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["master-data", "uoms"] });
      showToast(t("master-data.unit-of-measure-deactivated", "Unit of measure deactivated."));
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/uoms" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "master-data.the-unit-of-measure-could-not-be",
          "The unit of measure could not be deactivated.",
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
    const result = await uomQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing ? (uom?.code ?? t("master-data.edit-uom", "Edit UOM")) : t("master-data.new-unit-of-measure", "New unit of measure");
  const subtitle = editing
    ? t(
      "master-data.description-precision-precision-dp",
      "{description} · Precision {precision} dp",
      { description: uom?.description ?? t("master-data.unit-master", "Unit master"), precision: uom?.precision ?? "—" },
    )
    : t(
      "master-data.create-a-unit-of-measure-and-its",
      "Create a unit of measure and its quantity precision",
    );

  const pickerColumns = [
    {
      key: "code",
      header: t("common.code", "Code"),
      render: (row: UomRecord) => <span className="sku">{row.code}</span>,
    },
    {
      key: "description",
      header: t("common.description", "Description"),
      render: (row: UomRecord) => row.description,
    },
    {
      key: "precision",
      header: t("master-data.precision", "Precision"),
      numeric: true,
      render: (row: UomRecord) => t("master-data.precision-dp", "{precision} dp", { precision: row.precision }),
    },
  ];

  if (editing && uomQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("master-data.edit-unit-of-measure", "Edit unit of measure")}
          subtitle={t("master-data.loading-unit-master-record", "Loading unit master record")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("master-data.units-of-measure", "Units of measure"), to: "/master-data/uoms" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("master-data.loading-unit-of-measure", "Loading unit of measure")}</strong>
          {t("master-data.reading-the-unit-master", "Reading the unit master.")}
        </div>
      </>
    );
  }

  if (editing && uomQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("master-data.edit-unit-of-measure", "Edit unit of measure")}
          subtitle={t("master-data.the-unit-of-measure-could-not-be-3", "The unit of measure could not be loaded")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("master-data.units-of-measure", "Units of measure"), to: "/master-data/uoms" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="uom-load-error">
          <PanelHead title={t("master-data.unit-of-measure", "Unit of measure")} id="uom-load-error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                uomQuery.error,
                t("master-data.the-unit-of-measure-could-not-be-4", "The unit of measure could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void uomQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              <Link className="btn" to="/master-data/uoms">
                {t("master-data.back-to-units", "Back to units")}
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
          { label: t("master-data.units-of-measure", "Units of measure"), to: "/master-data/uoms" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/uoms">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="uom-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="uom-read-only">
                {t("master-data.read-only-catalog-uom-edit-required", "Read only · catalog:uom:edit required")}
              </span>
            )}
          </>
        }
      />
      <form id="uom-form" onSubmit={onSubmit} noValidate>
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
                data-testid="uom-conflict"
              >
                {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    {t("common.reload-record", "Reload record")}
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="uom-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="uom-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("master-data.immutable-code", "Immutable code")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="uom-code"
                  required
                  hint={editing ? t("common.code-is-immutable", "Code is immutable") : t("master-data.e-g-ea-kg-m", "e.g. EA, KG, M")}
                  error={errors.code?.message}
                >
                  <Input
                    id="uom-code"
                    autoComplete="off"
                    readOnly={editing}
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label={t("common.description", "Description")}
                  htmlFor="uom-description"
                  required
                  error={errors.description?.message}
                >
                  <Input
                    id="uom-description"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("description")}
                  />
                </Field>
                <Field
                  label={t("master-data.quantity-precision", "Quantity precision")}
                  htmlFor="uom-precision"
                  required
                  hint={t("master-data.decimal-places-0-to-4", "Decimal places · 0 to 4")}
                  error={errors.precision?.message}
                >
                  <Select
                    id="uom-precision"
                    disabled={!canEdit}
                    {...register("precision")}
                  >
                    {quantityPrecisions.map((value) => (
                      <option key={value} value={value}>
                        {t("master-data.value-decimal-places", "{value} decimal places", { value })}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="uom-active"
                  hint={t("master-data.inactive-units-cannot-be-picked", "Inactive units cannot be picked")}
                >
                  <label className="check-control" htmlFor="uom-active">
                    <input
                      id="uom-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="uom-conversion">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="uom-conversion">{t("master-data.conversion", "Conversion")}</h2>
                <span className="panel-meta">{t("master-data.optional-base-unit", "Optional base unit")}</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="uom-base"
                  label={t("master-data.base-unit-of-measure", "Base unit of measure")}
                  value={
                    baseUom
                      ? `${baseUom.code} · ${baseUom.description}`
                      : uomsQuery.isPending
                        ? "LOADING ..."
                        : ""
                  }
                  placeholder={t("master-data.no-base-unit", "No base unit")}
                  disabled={!canEdit}
                  hint={t("master-data.the-unit-this-one-converts-to", "The unit this one converts to")}
                  error={errors.baseUomId?.message}
                  onBrowse={() => setPickerOpen(true)}
                  onClear={
                    editing
                      ? undefined
                      : () => {
                          setValue("baseUomId", "", { shouldValidate: true });
                          setValue("conversionFactor", "");
                        }
                  }
                  browseLabel={t("master-data.browse-base-units-of-measure", "Browse base units of measure")}
                />
                <Field
                  label={t("master-data.conversion-factor", "Conversion factor")}
                  htmlFor="uom-factor"
                  hint={t("master-data.one-this-unit-equals-n-base-units", "One this unit equals N base units")}
                  error={errors.conversionFactor?.message}
                >
                  <Input
                    id="uom-factor"
                    inputMode="decimal"
                    disabled={!canEdit || !baseUomId}
                    {...register("conversionFactor")}
                  />
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label={t("master-data.unit-of-measure-record-rail", "Unit of measure record rail")}>
            <Panel aria-labelledby="uom-status-title">
              <PanelHead title={t("common.status", "Status")} id="uom-status-title" meta={t("common.master-data-2", "Master data")} />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>{t("master-data.precision", "Precision")}</dt>
                    <dd>{t("master-data.precision-decimal-places", "{precision} decimal places", { precision })}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("master-data.base-uom", "Base UOM")}</dt>
                    <dd>{baseUom?.code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.created", "Created")}</dt>
                    <dd>{formatStamp(uom?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.updated", "Updated")}</dt>
                    <dd>{formatStamp(uom?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && uom?.is_active ? (
              <Panel aria-labelledby="uom-danger-title">
                <PanelHead
                  title={t("common.danger-zone", "Danger zone")}
                  id="uom-danger-title"
                  meta={t("common.audited", "Audited")}
                />
                <div className="danger-zone">
                  <p>
                    {t(
                      "master-data.deactivation-removes-the-unit-from-new-records",
                      "Deactivation removes the unit from new records. Existing quantities keep their precision.",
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

      <EntityPicker
        open={pickerOpen}
        title={t("master-data.select-base-unit-of-measure", "Select base unit of measure")}
        searchLabel={t("master-data.search-units-of-measure", "Search units of measure")}
        searchPlaceholder={t("master-data.search-code-or-description", "Search code or description")}
        caption={t(
          "master-data.active-units-of-measure-that-can-be",
          "Active units of measure that can be used as the base unit.",
        )}
        records={availableBaseUoms}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.description}`}
        columns={pickerColumns}
        loading={uomsQuery.isPending}
        error={
          uomsQuery.isError
            ? t(
              "master-data.the-unit-catalogue-could-not-be-loaded",
              "The unit catalogue could not be loaded.",
            )
            : undefined
        }
        addedKeys={baseUomId ? [baseUomId] : []}
        emptyMessage={t("master-data.no-other-active-units", "No other active units")}
        onSelect={(row) => {
          setValue("baseUomId", row.id, { shouldValidate: true });
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />

      <ConfirmDialog
        open={deactivateOpen}
        title={t("master-data.deactivate-unit-of-measure", "Deactivate unit of measure")}
        description={
          uom ? `${uom.code} · ${uom.description}.` : undefined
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
