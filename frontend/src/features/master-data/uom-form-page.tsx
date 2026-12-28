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
            "The record ETag is not available. Reload the record and try again.",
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
      showToast(editing ? "Unit of measure updated." : "Unit of measure created.");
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
          const message = apiErrorMessage(error, "The code already exists.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "The unit of measure changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "The unit of measure could not be saved."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!uomId) {
        throw new Error("No unit of measure selected.");
      }
      return deactivateUom(uomId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["master-data", "uoms"] });
      showToast("Unit of measure deactivated.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/uoms" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The unit of measure could not be deactivated."),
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

  const title = editing ? (uom?.code ?? "Edit UOM") : "New unit of measure";
  const subtitle = editing
    ? `${uom?.description ?? "Unit master"} · Precision ${uom?.precision ?? "—"} dp`
    : "Create a unit of measure and its quantity precision";

  const pickerColumns = [
    {
      key: "code",
      header: "Code",
      render: (row: UomRecord) => <span className="sku">{row.code}</span>,
    },
    {
      key: "description",
      header: "Description",
      render: (row: UomRecord) => row.description,
    },
    {
      key: "precision",
      header: "Precision",
      numeric: true,
      render: (row: UomRecord) => `${row.precision} dp`,
    },
  ];

  if (editing && uomQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Edit unit of measure"
          subtitle="Loading unit master record"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Units of measure", to: "/master-data/uoms" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading unit of measure</strong>
          Reading the unit master.
        </div>
      </>
    );
  }

  if (editing && uomQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit unit of measure"
          subtitle="The unit of measure could not be loaded"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Units of measure", to: "/master-data/uoms" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="uom-load-error">
          <PanelHead title="Unit of measure" id="uom-load-error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                uomQuery.error,
                "The unit of measure could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void uomQuery.refetch()}>Retry</Button>
              <Link className="btn" to="/master-data/uoms">
                Back to units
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
          { label: "Units of measure", to: "/master-data/uoms" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/uoms">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="uom-form"
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="uom-read-only">
                Read only · catalog:uom:edit required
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
                    Reload record
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="uom-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="uom-identity">Identity</h2>
                <span className="panel-meta">Immutable code</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Code"
                  htmlFor="uom-code"
                  required
                  hint={editing ? "Code is immutable" : "e.g. EA, KG, M"}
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
                  label="Description"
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
                  label="Quantity precision"
                  htmlFor="uom-precision"
                  required
                  hint="Decimal places · 0 to 4"
                  error={errors.precision?.message}
                >
                  <Select
                    id="uom-precision"
                    disabled={!canEdit}
                    {...register("precision")}
                  >
                    {quantityPrecisions.map((value) => (
                      <option key={value} value={value}>
                        {value} decimal places
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="Active"
                  htmlFor="uom-active"
                  hint="Inactive units cannot be picked"
                >
                  <label className="check-control" htmlFor="uom-active">
                    <input
                      id="uom-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "On" : "Off"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="uom-conversion">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="uom-conversion">Conversion</h2>
                <span className="panel-meta">Optional base unit</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="uom-base"
                  label="Base unit of measure"
                  value={
                    baseUom
                      ? `${baseUom.code} · ${baseUom.description}`
                      : uomsQuery.isPending
                        ? "LOADING ..."
                        : ""
                  }
                  placeholder="No base unit"
                  disabled={!canEdit}
                  hint="The unit this one converts to"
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
                  browseLabel="Browse base units of measure"
                />
                <Field
                  label="Conversion factor"
                  htmlFor="uom-factor"
                  hint="One this unit equals N base units"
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

          <aside className="rail" aria-label="Unit of measure record rail">
            <Panel aria-labelledby="uom-status-title">
              <PanelHead title="Status" id="uom-status-title" meta="Master data" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "Active" : "Inactive"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>Precision</dt>
                    <dd>{precision} decimal places</dd>
                  </div>
                  <div className="kv">
                    <dt>Base UOM</dt>
                    <dd>{baseUom?.code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>Created</dt>
                    <dd>{formatStamp(uom?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>Updated</dt>
                    <dd>{formatStamp(uom?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && uom?.is_active ? (
              <Panel aria-labelledby="uom-danger-title">
                <PanelHead
                  title="Danger zone"
                  id="uom-danger-title"
                  meta="Audited"
                />
                <div className="danger-zone">
                  <p>
                    Deactivation removes the unit from new records. Existing
                    quantities keep their precision.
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

      <EntityPicker
        open={pickerOpen}
        title="Select base unit of measure"
        searchLabel="Search units of measure"
        searchPlaceholder="Search code or description"
        caption="Active units of measure that can be used as the base unit."
        records={availableBaseUoms}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.description}`}
        columns={pickerColumns}
        loading={uomsQuery.isPending}
        error={
          uomsQuery.isError
            ? "The unit catalogue could not be loaded."
            : undefined
        }
        addedKeys={baseUomId ? [baseUomId] : []}
        emptyMessage="No other active units"
        onSelect={(row) => {
          setValue("baseUomId", row.id, { shouldValidate: true });
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />

      <ConfirmDialog
        open={deactivateOpen}
        title="Deactivate unit of measure"
        description={
          uom ? `${uom.code} · ${uom.description}.` : undefined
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
