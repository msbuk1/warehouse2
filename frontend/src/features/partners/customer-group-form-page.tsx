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
import { Select } from "@/components/ui/select";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { DimensionDefaultsPanel } from "@/features/ledger/dimension-defaults-panel";
import { priceListsQueryOptions } from "@/features/pricing/queries";
import {
  createCustomerGroup,
  deactivateCustomerGroup,
  updateCustomerGroup,
  type CustomerGroupOut,
} from "./api";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import { customerGroupQueryOptions } from "./queries";
import {
  customerGroupSchema,
  type CustomerGroupFormValues,
} from "./schemas";

export interface CustomerGroupFormPageProps {
  customerGroupId?: string;
  canEdit: boolean;
}

const EMPTY_VALUES: CustomerGroupFormValues = {
  code: "",
  name: "",
  defaultPriceListId: "",
  isActive: true,
};

function toFormValues(group: CustomerGroupOut): CustomerGroupFormValues {
  return {
    code: group.code,
    name: group.name,
    // Tolerate payloads predating the default price list field.
    defaultPriceListId: group.default_price_list_id ?? "",
    isActive: group.is_active,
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

export function CustomerGroupFormPage({
  customerGroupId,
  canEdit,
}: CustomerGroupFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = customerGroupId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const groupQuery = useQuery({
    ...customerGroupQueryOptions(customerGroupId ?? ""),
    enabled: editing,
  });

  // Default price list options (feature 14). A failed load leaves the
  // picker with just NONE — saving must not depend on this catalogue.
  const priceListsQuery = useQuery({
    ...priceListsQueryOptions({ pageSize: 100 }),
    retry: false,
  });
  const priceLists = priceListsQuery.data?.data ?? [];

  const {
    register,
    handleSubmit,
    reset,
    setError,
    control,
    formState: { errors, isDirty },
  } = useForm<CustomerGroupFormValues>({
    resolver: zodResolver(customerGroupSchema),
    defaultValues: EMPTY_VALUES,
  });

  const isActive = useWatch({ control, name: "isActive" });
  const group = groupQuery.data?.data;

  useEffect(() => {
    if (!group) {
      return;
    }
    reset(toFormValues(group));
  }, [reset, group]);

  const save = useMutation({
    mutationFn: async (values: CustomerGroupFormValues) => {
      if (editing && customerGroupId) {
        const currentEtag = groupQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            "THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.",
          );
        }
        return updateCustomerGroup(
          customerGroupId,
          {
            name: values.name,
            is_active: values.isActive,
            default_price_list_id: values.defaultPriceListId || null,
          },
          currentEtag,
        );
      }
      return createCustomerGroup({
        code: values.code,
        name: values.name,
        is_active: values.isActive,
        default_price_list_id: values.defaultPriceListId || null,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "customer-groups"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["partners", "customer-group"],
      });
      showToast(
        editing ? "CUSTOMER GROUP UPDATED." : "CUSTOMER GROUP CREATED.",
      );
      void navigate({ to: "/master-data/customer-groups" });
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
            "THE CUSTOMER GROUP CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE CUSTOMER GROUP COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!customerGroupId) {
        throw new Error("NO CUSTOMER GROUP SELECTED.");
      }
      return deactivateCustomerGroup(customerGroupId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "customer-groups"],
      });
      showToast("CUSTOMER GROUP DEACTIVATED. CUSTOMERS KEEP THEIR LINK.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/customer-groups" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE CUSTOMER GROUP COULD NOT BE DEACTIVATED."),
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
    const result = await groupQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing
    ? (group?.code ?? "EDIT CUSTOMER GROUP")
    : "NEW CUSTOMER GROUP";
  const subtitle = editing
    ? `${group?.name ?? "CUSTOMER GROUP MASTER"} · LAST UPDATED ${formatStamp(group?.updated_at)}`
    : "CREATE A CUSTOMER GROUP";

  if (editing && groupQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT CUSTOMER GROUP"
          subtitle="LOADING CUSTOMER GROUP RECORD"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "CUSTOMER GROUPS", to: "/master-data/customer-groups" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING CUSTOMER GROUP</strong>
          READING THE CUSTOMER GROUP MASTER.
        </div>
      </>
    );
  }

  if (editing && groupQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT CUSTOMER GROUP"
          subtitle="THE CUSTOMER GROUP COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "CUSTOMER GROUPS", to: "/master-data/customer-groups" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="customer-group-load-error">
          <PanelHead title="CUSTOMER GROUP" id="customer-group-load-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                groupQuery.error,
                "THE CUSTOMER GROUP COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void groupQuery.refetch()}>[ RETRY ]</Button>
              <Link className="btn" to="/master-data/customer-groups">
                [ BACK TO GROUPS ]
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
          { label: "CUSTOMER GROUPS", to: "/master-data/customer-groups" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/customer-groups">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="customer-group-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span
                className="cell-sub"
                data-testid="customer-group-read-only"
              >
                READ ONLY · partners:customer-group:edit REQUIRED
              </span>
            )}
          </>
        }
      />
      <form id="customer-group-form" onSubmit={onSubmit} noValidate>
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
                data-testid="customer-group-conflict"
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
              aria-labelledby="customer-group-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="customer-group-identity">IDENTITY</h2>
                <span className="panel-meta">GROUP MASTER</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="customer-group-code"
                  required
                  hint={editing ? "IMMUTABLE AFTER USE" : "E.G. TRADE, EXPORT"}
                  error={errors.code?.message}
                >
                  <Input
                    id="customer-group-code"
                    autoComplete="off"
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label="NAME"
                  htmlFor="customer-group-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="customer-group-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label="DEFAULT PRICE LIST"
                  htmlFor="customer-group-default-price-list"
                  hint="PRICES FOR CUSTOMERS IN THIS GROUP WHEN NO CUSTOMER PRICE APPLIES"
                  error={errors.defaultPriceListId?.message}
                >
                  <Select
                    id="customer-group-default-price-list"
                    disabled={!canEdit}
                    {...register("defaultPriceListId")}
                  >
                    <option value="">NONE</option>
                    {priceLists.map((priceList) => (
                      <option key={priceList.id} value={priceList.id}>
                        {priceList.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="ACTIVE"
                  htmlFor="customer-group-active"
                  hint="INACTIVE GROUPS CANNOT BE PICKED FOR NEW CUSTOMERS"
                  className="field--full"
                >
                  <label
                    className="check-control"
                    htmlFor="customer-group-active"
                  >
                    <input
                      id="customer-group-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <DimensionDefaultsPanel
              ownerType="customer_group"
              ownerId={customerGroupId}
              canEdit={canEdit}
              ordinal="02"
            />
          </div>

          <aside className="rail" aria-label="Customer group record rail">
            <Panel aria-labelledby="customer-group-status-title">
              <PanelHead
                title="STATUS"
                id="customer-group-status-title"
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
                    <dd>{group?.code ?? "NEW"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CREATED</dt>
                    <dd>{formatStamp(group?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>UPDATED</dt>
                    <dd>{formatStamp(group?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && group?.is_active ? (
              <Panel aria-labelledby="customer-group-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="customer-group-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION BLOCKS NEW PICKS. CUSTOMERS KEEP THEIR GROUP
                    AND HISTORY REMAINS.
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
        title="DEACTIVATE CUSTOMER GROUP"
        description={
          group
            ? `${group.code} · ${group.name}. CUSTOMERS KEEP THEIR LINK.`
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
