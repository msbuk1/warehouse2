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
import {
  isVirtualLocationType,
  type LocationType,
} from "@/lib/api/warehouse";
import { locationTypes } from "@/features/master-data/constants";
import { useToast } from "@/components/ui/toast";
import type { LocationRecord } from "@/lib/api/warehouse";
import type { WarehouseRecord } from "@/lib/api/warehouse";
import {
  createLocation,
  deactivateLocation,
  updateLocation,
} from "@/lib/api/warehouse";
import {
  apiErrorMessage,
  conflictField,
  isConflict,
} from "@/features/master-data/errors";
import {
  locationQueryOptions,
  warehousesQueryOptions,
} from "@/features/master-data/queries";
import {
  locationSchema,
  type LocationFormValues,
} from "@/features/master-data/schemas";
import {
  downloadPdfBlob,
  generatePutawayLabelPdf,
} from "@/features/documents/api";
import { activeTemplatesQueryOptions } from "@/features/documents/queries";

export interface LocationFormPageProps {
  locationId?: string;
  canEdit: boolean;
  /** warehouse:location:view — gates the putaway label PDF panel. */
  canViewLocation?: boolean;
}

const EMPTY_VALUES: LocationFormValues = {
  warehouseId: "",
  code: "",
  name: "",
  zone: "",
  rack: "",
  shelf: "",
  capacityWeightKg: "",
  capacityVolumeM3: "",
  locationType: "STANDARD",
  isActive: true,
};

function deriveLocationType(location: LocationRecord): LocationType {
  const known = locationTypes.map((entry) => entry.value);
  if (
    location.location_type &&
    (known as readonly string[]).includes(location.location_type)
  ) {
    return location.location_type;
  }
  // Pre-amendment rows have no type; a derived virtual row was backfilled
  // to IN_TRANSIT by the backend, so virtual falls back to that.
  return location.is_virtual ? "IN_TRANSIT" : "STANDARD";
}

function toFormValues(location: LocationRecord): LocationFormValues {
  return {
    warehouseId: location.warehouse_id,
    code: location.code,
    name: location.name ?? "",
    zone: location.zone ?? "",
    rack: location.rack ?? "",
    shelf: location.shelf ?? "",
    capacityWeightKg: location.capacity_weight_kg ?? "",
    capacityVolumeM3: location.capacity_volume_m3 ?? "",
    locationType: deriveLocationType(location),
    isActive: location.is_active,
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

export function LocationFormPage({
  locationId,
  canEdit,
  canViewLocation = false,
}: LocationFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = locationId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [labelTemplateChoice, setLabelTemplateChoice] = useState<string | null>(null);
  const [labelBusy, setLabelBusy] = useState(false);
  const [labelError, setLabelError] = useState<string | null>(null);

  const locationQuery = useQuery({
    ...locationQueryOptions(locationId ?? ""),
    enabled: editing,
  });
  const warehousesQuery = useQuery(warehousesQueryOptions({ pageSize: 100 }));

  const labelTemplatesQuery = useQuery({
    ...activeTemplatesQueryOptions({ documentType: "putaway_label" }),
    enabled: editing && canViewLocation,
  });
  const labelTemplates = useMemo(
    () => labelTemplatesQuery.data ?? [],
    [labelTemplatesQuery.data],
  );

  const labelTemplateId =
    labelTemplateChoice ??
    (labelTemplates.find((row) => row.is_default) ?? labelTemplates[0])?.id ??
    "";

  const downloadLabelPdf = async () => {
    if (!locationId || labelBusy) {
      return;
    }
    setLabelBusy(true);
    setLabelError(null);
    try {
      const blob = await generatePutawayLabelPdf(
        locationId,
        labelTemplateId || undefined,
      );
      downloadPdfBlob(
        blob,
        `putaway-${location?.code ?? "label"}.pdf`,
      );
      showToast("PUTAWAY LABEL PDF GENERATED.");
    } catch (error) {
      setLabelError(
        apiErrorMessage(error, "THE PUTAWAY LABEL PDF COULD NOT BE GENERATED."),
      );
    } finally {
      setLabelBusy(false);
    }
  };

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<LocationFormValues>({
    resolver: zodResolver(locationSchema),
    defaultValues: EMPTY_VALUES,
  });

  const warehouseId = useWatch({ control, name: "warehouseId" });
  const locationType = useWatch({ control, name: "locationType" });
  const isVirtual = isVirtualLocationType(locationType);
  const isActive = useWatch({ control, name: "isActive" });
  const location = locationQuery.data?.data;

  useEffect(() => {
    if (!location) {
      return;
    }
    reset(toFormValues(location));
  }, [location, reset]);

  const warehouse = warehousesQuery.data?.data.find(
    (row) => row.id === warehouseId,
  );
  const availableWarehouses = useMemo(
    () =>
      (warehousesQuery.data?.data ?? []).filter((row) => row.is_active),
    [warehousesQuery.data?.data],
  );

  const save = useMutation({
    mutationFn: async (values: LocationFormValues) => {
      const name = values.name.trim();
      const zone = values.zone.trim();
      const rack = values.rack.trim();
      const shelf = values.shelf.trim();
      const capacityWeight = values.capacityWeightKg.trim();
      const capacityVolume = values.capacityVolumeM3.trim();
      if (editing && locationId) {
        const currentEtag = locationQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            "THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.",
          );
        }
        return updateLocation(
          locationId,
          {
            name,
            zone,
            rack,
            shelf,
            location_type: values.locationType,
            is_active: values.isActive,
            ...(capacityWeight
              ? { capacity_weight_kg: capacityWeight }
              : {}),
            ...(capacityVolume
              ? { capacity_volume_m3: capacityVolume }
              : {}),
          },
          currentEtag,
        );
      }
      return createLocation({
        warehouse_id: values.warehouseId,
        code: values.code,
        name: name || null,
        zone: zone || null,
        rack: rack || null,
        shelf: shelf || null,
        capacity_weight_kg: capacityWeight || null,
        capacity_volume_m3: capacityVolume || null,
        location_type: values.locationType,
        is_active: values.isActive,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "locations"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "location"],
      });
      showToast(editing ? "LOCATION UPDATED." : "LOCATION CREATED.");
      void navigate({ to: "/master-data/locations" });
    },
    onError: (error) => {
      if (error instanceof Error && !("status" in error)) {
        setFormError(error.message);
        return;
      }
      if (isConflict(error)) {
        const field = conflictField(error);
        if (field === "code" || field === "warehouse_id") {
          const message = apiErrorMessage(
            error,
            "THE LOCATION CODE ALREADY EXISTS IN THIS WAREHOUSE.",
          );
          if (field === "code") {
            setError("code", { type: "server", message });
          } else {
            setError("warehouseId", { type: "server", message });
          }
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "THE LOCATION CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE LOCATION COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!locationId) {
        throw new Error("NO LOCATION SELECTED.");
      }
      return deactivateLocation(locationId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "locations"],
      });
      showToast("LOCATION DEACTIVATED. STOCK AND HISTORY REMAIN.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/locations" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE LOCATION COULD NOT BE DEACTIVATED."),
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
    const result = await locationQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing ? (location?.code ?? "EDIT LOCATION") : "NEW LOCATION";
  const subtitle = editing
    ? `${warehouse ? `${warehouse.code} · ${warehouse.name}` : "WAREHOUSE LOCATION"} · LAST UPDATED ${formatStamp(location?.updated_at)}`
    : "CREATE A LOCATION INSIDE A WAREHOUSE";

  const pickerColumns = [
    {
      key: "code",
      header: "CODE",
      render: (row: WarehouseRecord) => <span className="sku">{row.code}</span>,
    },
    {
      key: "name",
      header: "WAREHOUSE",
      render: (row: WarehouseRecord) => row.name,
    },
  ];

  if (editing && locationQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT LOCATION"
          subtitle="LOADING LOCATION RECORD"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "LOCATIONS", to: "/master-data/locations" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING LOCATION</strong>
          READING THE LOCATION MASTER.
        </div>
      </>
    );
  }

  if (editing && locationQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT LOCATION"
          subtitle="THE LOCATION COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "LOCATIONS", to: "/master-data/locations" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="location-load-error">
          <PanelHead title="LOCATION" id="location-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                locationQuery.error,
                "THE LOCATION COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void locationQuery.refetch()}>
                [ RETRY ]
              </Button>
              <Link className="btn" to="/master-data/locations">
                [ BACK TO LOCATIONS ]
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
          { label: "LOCATIONS", to: "/master-data/locations" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/locations">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="location-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="location-read-only">
                READ ONLY · warehouse:location:edit REQUIRED
              </span>
            )}
          </>
        }
      />
      <form id="location-form" onSubmit={onSubmit} noValidate>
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
                data-testid="location-conflict"
              >
                [!] {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="location-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="location-identity">IDENTITY</h2>
                <span className="panel-meta">WAREHOUSE KEY</span>
              </div>
              <div className="form-grid">
                <LookupField
                  id="location-warehouse"
                  label="WAREHOUSE"
                  required
                  value={
                    warehouse
                      ? `${warehouse.code} · ${warehouse.name}`
                      : warehousesQuery.isPending
                        ? "LOADING ..."
                        : ""
                  }
                  placeholder="OPEN THE RECORD PICKER"
                  disabled={!canEdit || editing}
                  hint="THE WAREHOUSE IS FIXED AFTER CREATION"
                  error={errors.warehouseId?.message}
                  onBrowse={() => setPickerOpen(true)}
                  browseLabel="Browse warehouses"
                />
                <Field
                  label="CODE"
                  htmlFor="location-code"
                  required
                  hint={editing ? "CODE IS IMMUTABLE" : "E.G. A-01-03"}
                  error={errors.code?.message}
                >
                  <Input
                    id="location-code"
                    autoComplete="off"
                    readOnly={editing}
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label="NAME"
                  htmlFor="location-name"
                  hint="OPTIONAL DISPLAY NAME"
                  error={errors.name?.message}
                >
                  <Input
                    id="location-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
              </div>
            </section>

            <section
              className="form-section"
              aria-labelledby="location-ordering"
            >
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="location-ordering">STORAGE ORDER</h2>
                <span className="panel-meta">ZONE / RACK / SHELF</span>
              </div>
              <div className="form-grid">
                <Field
                  label="ZONE"
                  htmlFor="location-zone"
                  error={errors.zone?.message}
                >
                  <Input
                    id="location-zone"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("zone")}
                  />
                </Field>
                <Field
                  label="RACK"
                  htmlFor="location-rack"
                  error={errors.rack?.message}
                >
                  <Input
                    id="location-rack"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("rack")}
                  />
                </Field>
                <Field
                  label="SHELF"
                  htmlFor="location-shelf"
                  error={errors.shelf?.message}
                >
                  <Input
                    id="location-shelf"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("shelf")}
                  />
                </Field>
              </div>
            </section>

            <section
              className="form-section"
              aria-labelledby="location-capacity"
            >
              <div className="form-section-head">
                <span className="ordinal">03</span>
                <h2 id="location-capacity">CAPACITY &amp; TYPE</h2>
                <span className="panel-meta">OPTIONAL LIMITS</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CAPACITY WEIGHT (KG)"
                  htmlFor="location-capacity-weight"
                  hint={
                    editing
                      ? "LEAVE BLANK TO KEEP THE CURRENT VALUE"
                      : "OPTIONAL · NON-NEGATIVE"
                  }
                  error={errors.capacityWeightKg?.message}
                >
                  <Input
                    id="location-capacity-weight"
                    inputMode="decimal"
                    disabled={!canEdit}
                    {...register("capacityWeightKg")}
                  />
                </Field>
                <Field
                  label="CAPACITY VOLUME (M³)"
                  htmlFor="location-capacity-volume"
                  hint={
                    editing
                      ? "LEAVE BLANK TO KEEP THE CURRENT VALUE"
                      : "OPTIONAL · NON-NEGATIVE"
                  }
                  error={errors.capacityVolumeM3?.message}
                >
                  <Input
                    id="location-capacity-volume"
                    inputMode="decimal"
                    disabled={!canEdit}
                    {...register("capacityVolumeM3")}
                  />
                </Field>
                <Field
                  label="LOCATION TYPE"
                  htmlFor="location-type"
                  required
                  hint="DAMAGED, QC HOLD AND IN TRANSIT ARE VIRTUAL AND EXCLUDED FROM SELLABLE STOCK"
                  error={errors.locationType?.message}
                >
                  <Select
                    id="location-type"
                    disabled={!canEdit}
                    {...register("locationType")}
                  >
                    {locationTypes.map((entry) => (
                      <option key={entry.value} value={entry.value}>
                        {entry.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="ACTIVE"
                  htmlFor="location-active"
                  hint="INACTIVE LOCATIONS ARE EXCLUDED FROM PICKING"
                >
                  <label className="check-control" htmlFor="location-active">
                    <input
                      id="location-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label="Location record rail">
            <Panel aria-labelledby="location-status-title">
              <PanelHead
                title="STATUS"
                id="location-status-title"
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
                    <dt>TYPE</dt>
                    <dd>
                      {locationTypes.find((entry) => entry.value === locationType)?.label ??
                        locationType}
                      {isVirtual ? (
                        <>
                          {" "}
                          <strong>[ VIRTUAL ]</strong>
                        </>
                      ) : (
                        " [ SELLABLE ]"
                      )}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>WAREHOUSE</dt>
                    <dd>{warehouse?.code ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CREATED</dt>
                    <dd>{formatStamp(location?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>UPDATED</dt>
                    <dd>{formatStamp(location?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            <Panel aria-labelledby="location-flags-title">
              <PanelHead
                title="FLAGS"
                id="location-flags-title"
                meta="SELLABLE"
              />
              <PanelBody>
                <ul className="flag-list">
                  <li>
                    <span>VIRTUAL</span>
                    <span className={isVirtual ? "flag-on" : "flag-off"}>
                      {isVirtual ? "[ ON ]" : "[ OFF ]"}
                    </span>
                  </li>
                  <li>
                    <span>ACTIVE</span>
                    <span className={isActive ? "flag-on" : "flag-off"}>
                      {isActive ? "[ ON ]" : "[ OFF ]"}
                    </span>
                  </li>
                  <li>
                    <span>SELLABLE PICKING</span>
                    <span
                      className={
                        isVirtual || !isActive ? "flag-off" : "flag-on"
                      }
                    >
                      {isVirtual || !isActive ? "[ EXCLUDED ]" : "[ INCLUDED ]"}
                    </span>
                  </li>
                </ul>
              </PanelBody>
            </Panel>

            {editing && canViewLocation ? (
              <Panel aria-labelledby="location-label-title">
                <PanelHead
                  title="PUTAWAY LABEL"
                  id="location-label-title"
                  meta="PDF"
                />
                <PanelBody>
                  <Field
                    label="LABEL TEMPLATE"
                    htmlFor="location-label-template"
                    hint="PDF AT EXACT LABEL SIZE — DOWNLOAD ONLY, NEVER STORED."
                    error={labelError ?? undefined}
                  >
                    <Select
                      id="location-label-template"
                      aria-label="Label template"
                      value={labelTemplateId}
                      disabled={labelTemplatesQuery.isPending}
                      onChange={(event) => setLabelTemplateChoice(event.target.value)}
                    >
                      {labelTemplates.length === 0 ? (
                        <option value="">NO ACTIVE TEMPLATE</option>
                      ) : null}
                      {labelTemplates.map((template) => (
                        <option key={template.id} value={template.id}>
                          {template.name}
                          {template.is_default ? " (standard default)" : ""}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <div className="form-actions">
                    <Button
                      disabled={labelBusy || labelTemplates.length === 0}
                      onClick={() => void downloadLabelPdf()}
                    >
                      {labelBusy ? "[ LABEL PDF ... ]" : "[ LABEL PDF ]"}
                    </Button>
                  </div>
                </PanelBody>
              </Panel>
            ) : null}

            {editing && canEdit && location?.is_active ? (
              <Panel aria-labelledby="location-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="location-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION REMOVES THE LOCATION FROM PICKING. STOCK AND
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

      <EntityPicker
        open={pickerOpen}
        title="SELECT WAREHOUSE"
        searchLabel="Search warehouses"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Active warehouses that can own this location."
        records={availableWarehouses}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={pickerColumns}
        loading={warehousesQuery.isPending}
        error={
          warehousesQuery.isError
            ? "THE WAREHOUSE CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        emptyMessage="NO ACTIVE WAREHOUSES"
        onSelect={(row) => {
          setValue("warehouseId", row.id, { shouldValidate: true });
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />

      <ConfirmDialog
        open={deactivateOpen}
        title="DEACTIVATE LOCATION"
        description={
          location
            ? `${location.code}${location.name ? ` · ${location.name}` : ""}. STOCK AND HISTORY REMAIN.`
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
