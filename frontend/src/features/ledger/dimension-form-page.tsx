import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import type { DimensionValueOut } from "./api";
import { DIMENSION_REQUIRED_FOR } from "./constants";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import {
  createDimensionAndInvalidate,
  createDimensionValueAndInvalidate,
  deactivateDimensionValueAndInvalidate,
  dimensionQueryOptions,
  dimensionValuesQueryOptions,
  updateDimensionAndInvalidate,
  updateDimensionValueAndInvalidate,
} from "./queries";
import {
  dimensionSchema,
  dimensionValueSchema,
  type DimensionFormValues,
  type DimensionValueFormValues,
} from "./schemas";

export interface DimensionFormPageProps {
  dimensionId?: string;
  canEdit: boolean;
  /** accounting:dimension:value:view — gates the values section. */
  canViewValues?: boolean;
  /** accounting:dimension:value:edit — gates value add/edit/deactivate. */
  canEditValues?: boolean;
}

const EMPTY_VALUES: DimensionFormValues = {
  code: "",
  name: "",
  requiredFor: "NONE",
  defaultValueId: "",
  isActive: true,
};

const EMPTY_VALUE: DimensionValueFormValues = {
  code: "",
  name: "",
  isActive: true,
};

function toFormValues(dimension: {
  code: string;
  name: string;
  required_for: DimensionFormValues["requiredFor"];
  default_value_id: string | null;
  is_active: boolean;
}): DimensionFormValues {
  return {
    code: dimension.code,
    name: dimension.name,
    requiredFor: dimension.required_for,
    defaultValueId: dimension.default_value_id ?? "",
    isActive: dimension.is_active,
  };
}

const valuePickerColumns: EntityPickerColumn<DimensionValueOut>[] = [
  {
    key: "code",
    header: "CODE",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  { key: "name", header: "NAME", render: (row) => row.name },
  {
    key: "status",
    header: "STATUS",
    render: (row) => (row.is_active ? "ACTIVE" : "INACTIVE"),
  },
];

export function DimensionFormPage({
  dimensionId,
  canEdit,
  canViewValues = false,
  canEditValues = false,
}: DimensionFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = dimensionId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [defaultPickerOpen, setDefaultPickerOpen] = useState(false);
  const [editingValueId, setEditingValueId] = useState<string | null>(null);
  const [pendingDeactivate, setPendingDeactivate] =
    useState<DimensionValueOut | null>(null);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const dimensionQuery = useQuery({
    ...dimensionQueryOptions(dimensionId ?? ""),
    enabled: editing,
  });
  const valuesQuery = useQuery({
    ...dimensionValuesQueryOptions(dimensionId ?? ""),
    enabled: editing && canViewValues,
  });
  const dimension = dimensionQuery.data?.data;
  const values = useMemo(
    () => valuesQuery.data?.data ?? [],
    [valuesQuery.data?.data],
  );

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<DimensionFormValues>({
    resolver: zodResolver(dimensionSchema),
    defaultValues: EMPTY_VALUES,
  });

  const {
    register: registerValue,
    handleSubmit: handleValueSubmit,
    reset: resetValue,
    control: valueControl,
    formState: { errors: valueErrors },
  } = useForm<DimensionValueFormValues>({
    resolver: zodResolver(dimensionValueSchema),
    defaultValues: EMPTY_VALUE,
  });

  const defaultValueId = useWatch({ control, name: "defaultValueId" });
  const requiredFor = useWatch({ control, name: "requiredFor" });
  const isActive = useWatch({ control, name: "isActive" });
  const valueIsActive = useWatch({
    control: valueControl,
    name: "isActive",
  });

  useEffect(() => {
    if (!dimension) {
      return;
    }
    reset(toFormValues(dimension));
  }, [reset, dimension]);

  const selectedDefault = values.find((row) => row.id === defaultValueId);
  const defaultPickerRecords = useMemo(() => {
    const active = values.filter((row) => row.is_active);
    if (selectedDefault && !selectedDefault.is_active) {
      return [selectedDefault, ...active];
    }
    return active;
  }, [values, selectedDefault]);

  const save = useMutation({
    mutationFn: async (form: DimensionFormValues) => {
      if (editing && dimensionId) {
        return updateDimensionAndInvalidate(
          queryClient,
          dimensionId,
          {
            name: form.name,
            required_for: form.requiredFor,
            default_value_id: form.defaultValueId || null,
            is_active: form.isActive,
          },
          dimensionQuery.data?.etag ?? null,
        );
      }
      return createDimensionAndInvalidate(queryClient, {
        code: form.code,
        name: form.name,
        required_for: form.requiredFor,
        default_value_id: null,
        is_active: form.isActive,
      });
    },
    onSuccess: (saved) => {
      showToast(editing ? "DIMENSION UPDATED." : "DIMENSION CREATED.");
      if (editing) {
        void navigate({ to: "/finance/dimensions" });
      } else {
        // Values (and therefore the default value) need an existing
        // dimension, so a create lands on the edit screen like VAT rates.
        void navigate({
          to: "/finance/dimensions/$dimensionId",
          params: { dimensionId: saved.id },
        });
      }
    },
    onError: (error) => {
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
            "THE DIMENSION CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE DIMENSION COULD NOT BE SAVED."),
      );
    },
  });

  const saveValue = useMutation({
    mutationFn: (form: DimensionValueFormValues) => {
      if (!dimensionId) {
        throw new Error("NO DIMENSION SELECTED.");
      }
      if (editingValueId) {
        return updateDimensionValueAndInvalidate(
          queryClient,
          dimensionId,
          editingValueId,
          { name: form.name, is_active: form.isActive },
        );
      }
      return createDimensionValueAndInvalidate(queryClient, dimensionId, {
        code: form.code,
        name: form.name,
        is_active: form.isActive,
      });
    },
    onSuccess: () => {
      showToast(editingValueId ? "DIMENSION VALUE UPDATED." : "DIMENSION VALUE ADDED.");
      resetValue(EMPTY_VALUE);
      setEditingValueId(null);
      setFormError(null);
    },
    onError: (error) => {
      setFormError(
        apiErrorMessage(error, "THE DIMENSION VALUE COULD NOT BE SAVED."),
      );
    },
  });

  const deactivateValue = useMutation({
    mutationFn: (value: DimensionValueOut) => {
      if (!dimensionId) {
        throw new Error("NO DIMENSION SELECTED.");
      }
      return deactivateDimensionValueAndInvalidate(
        queryClient,
        dimensionId,
        value.id,
      );
    },
    onSuccess: () => {
      showToast("DIMENSION VALUE DEACTIVATED.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE DIMENSION VALUE COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const onSubmit = handleSubmit((form) => {
    setFormError(null);
    setConflictError(null);
    if (!canEdit) {
      return;
    }
    save.mutate(form);
  });

  // The values editor is a div + button (product-form pattern): a nested
  // <form> inside the dimension form would not submit reliably.
  const submitValueForm = handleValueSubmit((form) => {
    setFormError(null);
    if (!canEditValues || !editing) {
      return;
    }
    saveValue.mutate(form);
  });

  const reloadRecord = async () => {
    const result = await dimensionQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing ? (dimension?.code ?? "EDIT DIMENSION") : "NEW DIMENSION";
  const subtitle = editing
    ? `${dimension?.name ?? "DIMENSION REGISTRY"} · ${dimension?.required_for ?? ""}`
    : "CREATE A DIMENSION FOR POSTING-LINE ANALYSIS";

  const valueColumns: DataTableColumn<DimensionValueOut>[] = [
    {
      key: "code",
      header: "CODE",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "name", header: "NAME", render: (row) => row.name },
    {
      key: "active",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "ACTIVE" : "INACTIVE"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) =>
        canEditValues ? (
          <span className="row-actions">
            <button
              type="button"
              className="row-action"
              data-testid={`dimension-value-edit-${row.code}`}
              onClick={() => {
                setEditingValueId(row.id);
                resetValue({
                  code: row.code,
                  name: row.name,
                  isActive: row.is_active,
                });
              }}
            >
              [ EDIT ]
            </button>
            {row.is_active ? (
              <button
                type="button"
                className="row-action"
                data-testid={`dimension-value-deactivate-${row.code}`}
                onClick={() => {
                  setDeactivateError(null);
                  setPendingDeactivate(row);
                }}
              >
                [ DEACTIVATE ]
              </button>
            ) : null}
          </span>
        ) : (
          "—"
        ),
    },
  ];

  if (editing && dimensionQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT DIMENSION"
          subtitle="LOADING DIMENSION RECORD"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "DIMENSIONS", to: "/finance/dimensions" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING DIMENSION</strong>
          READING THE DIMENSION REGISTRY.
        </div>
      </>
    );
  }

  if (editing && dimensionQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT DIMENSION"
          subtitle="THE DIMENSION COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "DIMENSIONS", to: "/finance/dimensions" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="dimension-load-error">
          <PanelHead title="DIMENSION" id="dimension-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                dimensionQuery.error,
                "THE DIMENSION COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void dimensionQuery.refetch()}>
                [ RETRY ]
              </Button>
              <Link className="btn" to="/finance/dimensions">
                [ BACK TO DIMENSIONS ]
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
          { label: "FINANCE" },
          { label: "DIMENSIONS", to: "/finance/dimensions" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/dimensions">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="dimension-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="dimension-read-only">
                READ ONLY · accounting:dimension:edit REQUIRED
              </span>
            )}
          </>
        }
      />
      <form id="dimension-form" onSubmit={onSubmit} noValidate>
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
                data-testid="dimension-conflict"
              >
                [!] {conflictError}
                <div className="form-actions">
                  <Button type="button" onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="dimension-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="dimension-identity">IDENTITY</h2>
                <span className="panel-meta">IMMUTABLE CODE</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="dimension-code"
                  required
                  hint={editing ? "CODE IS IMMUTABLE" : "E.G. DEPT, PROJECT"}
                  error={errors.code?.message}
                >
                  <Input
                    id="dimension-code"
                    autoComplete="off"
                    readOnly={editing}
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label="NAME"
                  htmlFor="dimension-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="dimension-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label="REQUIRED FOR"
                  htmlFor="dimension-required-for"
                  required
                  hint="PL_ONLY APPLIES TO REVENUE AND EXPENSE LINES; ALL TO EVERY LINE"
                  error={errors.requiredFor?.message}
                >
                  <Select
                    id="dimension-required-for"
                    disabled={!canEdit}
                    {...register("requiredFor")}
                  >
                    {DIMENSION_REQUIRED_FOR.map((entry) => (
                      <option key={entry.value} value={entry.value}>
                        {entry.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="ACTIVE"
                  htmlFor="dimension-active"
                  hint="INACTIVE DIMENSIONS CANNOT BE USED ON NEW POSTINGS"
                >
                  <label className="check-control" htmlFor="dimension-active">
                    <input
                      id="dimension-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="dimension-default">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="dimension-default">DEFAULT VALUE</h2>
                <span className="panel-meta">LAST RESOLUTION STEP</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="dimension-default-value"
                  label="DEFAULT VALUE"
                  value={
                    selectedDefault
                      ? `${selectedDefault.code} · ${selectedDefault.name}`
                      : valuesQuery.isPending && editing && canViewValues
                        ? "LOADING ..."
                        : ""
                  }
                  placeholder="NO DEFAULT VALUE"
                  disabled={!canEdit || !editing || !canViewValues}
                  hint={
                    !editing
                      ? "SET AFTER THE DIMENSION IS SAVED AND VALUES ARE ADDED BELOW"
                      : !canViewValues
                        ? "VALUES REQUIRE accounting:dimension:value:view."
                        : "USED WHEN NO LINE, SOURCE OR MASTER VALUE APPLIES"
                  }
                  error={
                    canViewValues && valuesQuery.isError
                      ? "THE DIMENSION VALUES COULD NOT BE LOADED."
                      : undefined
                  }
                  onBrowse={() => setDefaultPickerOpen(true)}
                  onClear={() =>
                    setValue("defaultValueId", "", { shouldValidate: true })
                  }
                  browseLabel="Browse default values"
                />
              </div>
            </section>

            {editing ? (
              <section className="form-section" aria-labelledby="dimension-values">
                <div className="form-section-head">
                  <span className="ordinal">03</span>
                  <h2 id="dimension-values">VALUES</h2>
                  <span className="panel-meta">FLAT LIST · DEACTIVATE, NEVER DELETE</span>
                </div>
                {!canViewValues ? (
                  <div className="panel-body">
                    <div
                      className="empty-state"
                      data-testid="dimension-values-scope"
                    >
                      VALUES REQUIRE accounting:dimension:value:view.
                    </div>
                  </div>
                ) : valuesQuery.isError ? (
                  <div className="panel-body">
                    <div className="error-state" role="alert">
                      [!]{" "}
                      {apiErrorMessage(
                        valuesQuery.error,
                        "THE DIMENSION VALUES COULD NOT BE LOADED.",
                      )}
                    </div>
                    <div className="form-actions">
                      <Button type="button" onClick={() => void valuesQuery.refetch()}>
                        [ RETRY ]
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <DataTable
                      columns={valueColumns}
                      rows={values}
                      getRowKey={(row) => row.id}
                      caption="Values of this dimension with active status."
                      emptyTitle="NO VALUES"
                      emptyMessage="NO VALUES HAVE BEEN ADDED TO THIS DIMENSION."
                    />
                    {canEditValues ? (
                      <div>
                        <div className="form-grid">
                          <Field
                            label="VALUE CODE"
                            htmlFor="dimension-value-code"
                            required
                            hint={
                              editingValueId
                                ? "CODE IS IMMUTABLE"
                                : "UNIQUE WITHIN THIS DIMENSION"
                            }
                            error={valueErrors.code?.message}
                          >
                            <Input
                              id="dimension-value-code"
                              autoComplete="off"
                              readOnly={editingValueId !== null}
                              disabled={
                                saveValue.isPending || editingValueId !== null
                              }
                              {...registerValue("code")}
                            />
                          </Field>
                          <Field
                            label="VALUE NAME"
                            htmlFor="dimension-value-name"
                            required
                            error={valueErrors.name?.message}
                          >
                            <Input
                              id="dimension-value-name"
                              autoComplete="off"
                              disabled={saveValue.isPending}
                              {...registerValue("name")}
                            />
                          </Field>
                          <Field
                            label="ACTIVE"
                            htmlFor="dimension-value-active"
                            hint="INACTIVE VALUES CANNOT BE USED ON NEW LINES"
                          >
                            <label
                              className="check-control"
                              htmlFor="dimension-value-active"
                            >
                              <input
                                id="dimension-value-active"
                                type="checkbox"
                                disabled={saveValue.isPending}
                                {...registerValue("isActive")}
                              />
                              <span>{valueIsActive ? "ON" : "OFF"}</span>
                            </label>
                          </Field>
                        </div>
                        <div className="form-actions">
                          <Button
                            variant="primary"
                            type="button"
                            disabled={saveValue.isPending}
                            onClick={() => void submitValueForm()}
                          >
                            {saveValue.isPending
                              ? "[ SAVING ... ]"
                              : editingValueId
                                ? "[ SAVE VALUE ]"
                                : "[ ADD VALUE ]"}
                          </Button>
                          {editingValueId ? (
                            <Button
                              type="button"
                              onClick={() => {
                                setEditingValueId(null);
                                resetValue(EMPTY_VALUE);
                              }}
                            >
                              [ CANCEL EDIT ]
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ) : (
                      <div className="panel-body">
                        <p className="cell-sub">
                          READ ONLY · accounting:dimension:value:edit REQUIRED
                          TO CHANGE VALUES.
                        </p>
                      </div>
                    )}
                  </>
                )}
              </section>
            ) : null}
          </div>

          <aside className="rail" aria-label="Dimension record rail">
            <Panel aria-labelledby="dimension-status-title">
              <PanelHead title="STATUS" id="dimension-status-title" meta="LEDGER" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>REQUIRED FOR</dt>
                    <dd>{requiredFor ?? "NONE"}</dd>
                  </div>
                  <div className="kv">
                    <dt>DEFAULT VALUE</dt>
                    <dd>
                      {selectedDefault
                        ? `${selectedDefault.code} · ${selectedDefault.name}`
                        : "NOT SET"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>VALUES</dt>
                    <dd>{String(values.length).padStart(2, "0")}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>
          </aside>
        </div>
      </form>

      <EntityPicker
        open={defaultPickerOpen}
        title="SELECT DEFAULT VALUE"
        searchLabel="Search dimension values"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Active values of this dimension that can be the default."
        records={defaultPickerRecords}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={valuePickerColumns}
        loading={valuesQuery.isPending}
        error={
          valuesQuery.isError
            ? "THE DIMENSION VALUES COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={defaultValueId ? [defaultValueId] : []}
        emptyMessage="NO ACTIVE VALUES"
        onSelect={(row) => {
          setValue("defaultValueId", row.id, { shouldValidate: true });
          setDefaultPickerOpen(false);
        }}
        onClose={() => setDefaultPickerOpen(false)}
      />

      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="DEACTIVATE DIMENSION VALUE"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.code} · ${pendingDeactivate.name}. THE VALUE STAYS ON HISTORICAL POSTINGS BUT CANNOT BE USED ON NEW LINES.`
            : undefined
        }
        confirmLabel="[ DEACTIVATE ]"
        busy={deactivateValue.isPending}
        error={deactivateError}
        onConfirm={() => {
          if (pendingDeactivate) {
            deactivateValue.mutate(pendingDeactivate);
          }
        }}
        onClose={() => {
          if (!deactivateValue.isPending) {
            setPendingDeactivate(null);
            setDeactivateError(null);
          }
        }}
      />
    </>
  );
}
