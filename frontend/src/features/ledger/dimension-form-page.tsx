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
import { DIMENSION_REQUIRED_FOR, requiredForLabel } from "./constants";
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
    header: "Code",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  { key: "name", header: "Name", render: (row) => row.name },
  {
    key: "status",
    header: "Status",
    render: (row) => (row.is_active ? "Active" : "Inactive"),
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
      showToast(editing ? "Dimension updated." : "Dimension created.");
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
          const message = apiErrorMessage(error, "The code already exists.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "The dimension changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "The dimension could not be saved."),
      );
    },
  });

  const saveValue = useMutation({
    mutationFn: (form: DimensionValueFormValues) => {
      if (!dimensionId) {
        throw new Error("No dimension selected.");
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
      showToast(editingValueId ? "Dimension value updated." : "Dimension value added.");
      resetValue(EMPTY_VALUE);
      setEditingValueId(null);
      setFormError(null);
    },
    onError: (error) => {
      setFormError(
        apiErrorMessage(error, "The dimension value could not be saved."),
      );
    },
  });

  const deactivateValue = useMutation({
    mutationFn: (value: DimensionValueOut) => {
      if (!dimensionId) {
        throw new Error("No dimension selected.");
      }
      return deactivateDimensionValueAndInvalidate(
        queryClient,
        dimensionId,
        value.id,
      );
    },
    onSuccess: () => {
      showToast("Dimension value deactivated.");
      setPendingDeactivate(null);
      setDeactivateError(null);
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The dimension value could not be deactivated."),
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

  const title = editing ? (dimension?.code ?? "Edit dimension") : "New dimension";
  const subtitle = editing
    ? `${dimension?.name ?? "Dimension registry"} · ${requiredForLabel(dimension?.required_for)}`
    : "Create a dimension for posting-line analysis";

  const valueColumns: DataTableColumn<DimensionValueOut>[] = [
    {
      key: "code",
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "name", header: "Name", render: (row) => row.name },
    {
      key: "active",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
    {
      key: "actions",
      header: "Action",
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
              Edit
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
                Deactivate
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
          title="Edit dimension"
          subtitle="Loading dimension record"
          breadcrumbs={[
            { label: "Finance" },
            { label: "Dimensions", to: "/finance/dimensions" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading dimension</strong>
          Reading the dimension registry.
        </div>
      </>
    );
  }

  if (editing && dimensionQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit dimension"
          subtitle="The dimension could not be loaded"
          breadcrumbs={[
            { label: "Finance" },
            { label: "Dimensions", to: "/finance/dimensions" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="dimension-load-error">
          <PanelHead title="Dimension" id="dimension-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                dimensionQuery.error,
                "The dimension could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void dimensionQuery.refetch()}>
                Retry
              </Button>
              <Link className="btn" to="/finance/dimensions">
                Back to dimensions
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
          { label: "Finance" },
          { label: "Dimensions", to: "/finance/dimensions" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/dimensions">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="dimension-form"
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="dimension-read-only">
                Read only · accounting:dimension:edit required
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
                {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="dimension-conflict"
              >
                {conflictError}
                <div className="form-actions">
                  <Button type="button" onClick={() => void reloadRecord()}>
                    Reload record
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="dimension-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="dimension-identity">Identity</h2>
                <span className="panel-meta">Immutable code</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Code"
                  htmlFor="dimension-code"
                  required
                  hint={editing ? "Code is immutable" : "e.g. DEPT, PROJECT"}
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
                  label="Name"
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
                  label="Required for"
                  htmlFor="dimension-required-for"
                  required
                  hint="Which posting lines this dimension applies to"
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
                  label="Active"
                  htmlFor="dimension-active"
                  hint="Inactive dimensions cannot be used on new postings"
                >
                  <label className="check-control" htmlFor="dimension-active">
                    <input
                      id="dimension-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "On" : "Off"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="dimension-default">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="dimension-default">Default value</h2>
                <span className="panel-meta">Last resolution step</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="dimension-default-value"
                  label="Default value"
                  value={
                    selectedDefault
                      ? `${selectedDefault.code} · ${selectedDefault.name}`
                      : valuesQuery.isPending && editing && canViewValues
                        ? "Loading…"
                        : ""
                  }
                  placeholder="No default value"
                  disabled={!canEdit || !editing || !canViewValues}
                  hint={
                    !editing
                      ? "Set after the dimension is saved and values are added below"
                      : !canViewValues
                        ? "Values require accounting:dimension:value:view."
                        : "Used when no line, source or master value applies"
                  }
                  error={
                    canViewValues && valuesQuery.isError
                      ? "The dimension values could not be loaded."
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
                  <h2 id="dimension-values">Values</h2>
                  <span className="panel-meta">Flat list · Deactivate, never delete</span>
                </div>
                {!canViewValues ? (
                  <div className="panel-body">
                    <div
                      className="empty-state"
                      data-testid="dimension-values-scope"
                    >
                      Values require accounting:dimension:value:view.
                    </div>
                  </div>
                ) : valuesQuery.isError ? (
                  <div className="panel-body">
                    <div className="error-state" role="alert">
                      {apiErrorMessage(
                        valuesQuery.error,
                        "The dimension values could not be loaded.",
                      )}
                    </div>
                    <div className="form-actions">
                      <Button type="button" onClick={() => void valuesQuery.refetch()}>
                        Retry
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
                      emptyTitle="No values"
                      emptyMessage="No values have been added to this dimension."
                    />
                    {canEditValues ? (
                      <div>
                        <div className="form-grid">
                          <Field
                            label="Value code"
                            htmlFor="dimension-value-code"
                            required
                            hint={
                              editingValueId
                                ? "Code is immutable"
                                : "Unique within this dimension"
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
                            label="Value name"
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
                            label="Active"
                            htmlFor="dimension-value-active"
                            hint="Inactive values cannot be used on new lines"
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
                              <span>{valueIsActive ? "On" : "Off"}</span>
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
                              ? "Saving…"
                              : editingValueId
                                ? "Save value"
                                : "Add value"}
                          </Button>
                          {editingValueId ? (
                            <Button
                              type="button"
                              onClick={() => {
                                setEditingValueId(null);
                                resetValue(EMPTY_VALUE);
                              }}
                            >
                              Cancel edit
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ) : (
                      <div className="panel-body">
                        <p className="cell-sub">
                          Read only · accounting:dimension:value:edit required
                          to change values.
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
              <PanelHead title="Status" id="dimension-status-title" meta="Ledger" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "Active" : "Inactive"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>Required for</dt>
                    <dd>{requiredForLabel(requiredFor)}</dd>
                  </div>
                  <div className="kv">
                    <dt>Default value</dt>
                    <dd>
                      {selectedDefault
                        ? `${selectedDefault.code} · ${selectedDefault.name}`
                        : "Not set"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>Values</dt>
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
        title="Select default value"
        searchLabel="Search dimension values"
        searchPlaceholder="Search code or name"
        caption="Active values of this dimension that can be the default."
        records={defaultPickerRecords}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={valuePickerColumns}
        loading={valuesQuery.isPending}
        error={
          valuesQuery.isError
            ? "The dimension values could not be loaded."
            : undefined
        }
        addedKeys={defaultValueId ? [defaultValueId] : []}
        emptyMessage="No active values"
        onSelect={(row) => {
          setValue("defaultValueId", row.id, { shouldValidate: true });
          setDefaultPickerOpen(false);
        }}
        onClose={() => setDefaultPickerOpen(false)}
      />

      <ConfirmDialog
        open={pendingDeactivate !== null}
        title="Deactivate dimension value"
        description={
          pendingDeactivate
            ? `${pendingDeactivate.code} · ${pendingDeactivate.name}. The value stays on historical postings but cannot be used on new lines.`
            : undefined
        }
        confirmLabel="Deactivate"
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
