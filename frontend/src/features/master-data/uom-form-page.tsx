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
            "THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.",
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
      showToast(editing ? "UNIT OF MEASURE UPDATED." : "UNIT OF MEASURE CREATED.");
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
          const message = apiErrorMessage(error, "THE CODE ALREADY EXISTS.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "THE UNIT OF MEASURE CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE UNIT OF MEASURE COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!uomId) {
        throw new Error("NO UNIT OF MEASURE SELECTED.");
      }
      return deactivateUom(uomId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["master-data", "uoms"] });
      showToast("UNIT OF MEASURE DEACTIVATED.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/uoms" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE UNIT OF MEASURE COULD NOT BE DEACTIVATED."),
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

  const title = editing ? (uom?.code ?? "EDIT UOM") : "NEW UNIT OF MEASURE";
  const subtitle = editing
    ? `${uom?.description ?? "UNIT MASTER"} · PRECISION ${uom?.precision ?? "—"} DP`
    : "CREATE A UNIT OF MEASURE AND ITS QUANTITY PRECISION";

  const pickerColumns = [
    {
      key: "code",
      header: "CODE",
      render: (row: UomRecord) => <span className="sku">{row.code}</span>,
    },
    {
      key: "description",
      header: "DESCRIPTION",
      render: (row: UomRecord) => row.description,
    },
    {
      key: "precision",
      header: "PRECISION",
      numeric: true,
      render: (row: UomRecord) => `${row.precision} DP`,
    },
  ];

  if (editing && uomQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT UNIT OF MEASURE"
          subtitle="LOADING UNIT MASTER RECORD"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "UNITS OF MEASURE", to: "/master-data/uoms" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING UNIT OF MEASURE</strong>
          READING THE UNIT MASTER.
        </div>
      </>
    );
  }

  if (editing && uomQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT UNIT OF MEASURE"
          subtitle="THE UNIT OF MEASURE COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "UNITS OF MEASURE", to: "/master-data/uoms" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="uom-load-error">
          <PanelHead title="UNIT OF MEASURE" id="uom-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                uomQuery.error,
                "THE UNIT OF MEASURE COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void uomQuery.refetch()}>[ RETRY ]</Button>
              <Link className="btn" to="/master-data/uoms">
                [ BACK TO UNITS ]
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
          { label: "UNITS OF MEASURE", to: "/master-data/uoms" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/uoms">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="uom-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="uom-read-only">
                READ ONLY · catalog:uom:edit REQUIRED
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
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="uom-conflict"
              >
                [!] {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="uom-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="uom-identity">IDENTITY</h2>
                <span className="panel-meta">IMMUTABLE CODE</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="uom-code"
                  required
                  hint={editing ? "CODE IS IMMUTABLE" : "E.G. EA, KG, M"}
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
                  label="DESCRIPTION"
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
                  label="QUANTITY PRECISION"
                  htmlFor="uom-precision"
                  required
                  hint="DECIMAL PLACES · 0 TO 4"
                  error={errors.precision?.message}
                >
                  <Select
                    id="uom-precision"
                    disabled={!canEdit}
                    {...register("precision")}
                  >
                    {quantityPrecisions.map((value) => (
                      <option key={value} value={value}>
                        {value} DECIMAL PLACES
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="ACTIVE"
                  htmlFor="uom-active"
                  hint="INACTIVE UNITS CANNOT BE PICKED"
                >
                  <label className="check-control" htmlFor="uom-active">
                    <input
                      id="uom-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="uom-conversion">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="uom-conversion">CONVERSION</h2>
                <span className="panel-meta">OPTIONAL BASE UNIT</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="uom-base"
                  label="BASE UNIT OF MEASURE"
                  value={
                    baseUom
                      ? `${baseUom.code} · ${baseUom.description}`
                      : uomsQuery.isPending
                        ? "LOADING ..."
                        : ""
                  }
                  placeholder="NO BASE UNIT"
                  disabled={!canEdit}
                  hint="THE UNIT THIS ONE CONVERTS TO"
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
                  label="CONVERSION FACTOR"
                  htmlFor="uom-factor"
                  hint="ONE THIS UNIT EQUALS N BASE UNITS"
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
              <PanelHead title="STATUS" id="uom-status-title" meta="MASTER DATA" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>PRECISION</dt>
                    <dd>{precision} DECIMAL PLACES</dd>
                  </div>
                  <div className="kv">
                    <dt>BASE UOM</dt>
                    <dd>{baseUom?.code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CREATED</dt>
                    <dd>{formatStamp(uom?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>UPDATED</dt>
                    <dd>{formatStamp(uom?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && uom?.is_active ? (
              <Panel aria-labelledby="uom-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="uom-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION REMOVES THE UNIT FROM NEW RECORDS. EXISTING
                    QUANTITIES KEEP THEIR PRECISION.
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

      <EntityPicker
        open={pickerOpen}
        title="SELECT BASE UNIT OF MEASURE"
        searchLabel="Search units of measure"
        searchPlaceholder="SEARCH CODE OR DESCRIPTION"
        caption="Active units of measure that can be used as the base unit."
        records={availableBaseUoms}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.description}`}
        columns={pickerColumns}
        loading={uomsQuery.isPending}
        error={
          uomsQuery.isError
            ? "THE UNIT CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={baseUomId ? [baseUomId] : []}
        emptyMessage="NO OTHER ACTIVE UNITS"
        onSelect={(row) => {
          setValue("baseUomId", row.id, { shouldValidate: true });
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />

      <ConfirmDialog
        open={deactivateOpen}
        title="DEACTIVATE UNIT OF MEASURE"
        description={
          uom ? `${uom.code} · ${uom.description}.` : undefined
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
