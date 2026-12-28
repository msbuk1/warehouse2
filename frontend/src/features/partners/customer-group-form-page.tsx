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
            "The record ETag is not available. Reload the record and try again.",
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
        editing ? "Customer group updated." : "Customer group created.",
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
          const message = apiErrorMessage(error, "The code already exists.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "The customer group changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "The customer group could not be saved."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!customerGroupId) {
        throw new Error("No customer group selected.");
      }
      return deactivateCustomerGroup(customerGroupId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "customer-groups"],
      });
      showToast("Customer group deactivated. Customers keep their link.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/customer-groups" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The customer group could not be deactivated."),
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
    ? (group?.code ?? "Edit customer group")
    : "New customer group";
  const subtitle = editing
    ? `${group?.name ?? "Customer group master"} · Last updated ${formatStamp(group?.updated_at)}`
    : "Create a customer group";

  if (editing && groupQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Edit customer group"
          subtitle="Loading customer group record"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Customer groups", to: "/master-data/customer-groups" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading customer group</strong>
          Reading the customer group master.
        </div>
      </>
    );
  }

  if (editing && groupQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit customer group"
          subtitle="The customer group could not be loaded"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Customer groups", to: "/master-data/customer-groups" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="customer-group-load-error">
          <PanelHead title="Customer group" id="customer-group-load-error" meta="!" />
          <PanelBody>
            <div className="error-state" role="alert">
              {" "}
              {apiErrorMessage(
                groupQuery.error,
                "The customer group could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void groupQuery.refetch()}>Retry</Button>
              <Link className="btn" to="/master-data/customer-groups">
                Back to groups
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
          { label: "Customer groups", to: "/master-data/customer-groups" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/customer-groups">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="customer-group-form"
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span
                className="cell-sub"
                data-testid="customer-group-read-only"
              >
                Read only · partners:customer-group:edit required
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
                {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="customer-group-conflict"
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
              aria-labelledby="customer-group-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="customer-group-identity">Identity</h2>
                <span className="panel-meta">Group master</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Code"
                  htmlFor="customer-group-code"
                  required
                  hint={editing ? "Immutable after use" : "e.g. TRADE, EXPORT"}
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
                  label="Name"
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
                  label="Default price list"
                  htmlFor="customer-group-default-price-list"
                  hint="Prices for customers in this group when no customer price applies"
                  error={errors.defaultPriceListId?.message}
                >
                  <Select
                    id="customer-group-default-price-list"
                    disabled={!canEdit}
                    {...register("defaultPriceListId")}
                  >
                    <option value="">None</option>
                    {priceLists.map((priceList) => (
                      <option key={priceList.id} value={priceList.id}>
                        {priceList.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="Active"
                  htmlFor="customer-group-active"
                  hint="Inactive groups cannot be picked for new customers"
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
                    <span>{isActive ? "On" : "Off"}</span>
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
                title="Status"
                id="customer-group-status-title"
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
                    <dd>{group?.code ?? "New"}</dd>
                  </div>
                  <div className="kv">
                    <dt>Created</dt>
                    <dd>{formatStamp(group?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>Updated</dt>
                    <dd>{formatStamp(group?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && group?.is_active ? (
              <Panel aria-labelledby="customer-group-danger-title">
                <PanelHead
                  title="Danger zone"
                  id="customer-group-danger-title"
                  meta="Audited"
                />
                <div className="danger-zone">
                  <p>
                    Deactivation blocks new picks. Customers keep their group
                    and history remains.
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
        title="Deactivate customer group"
        description={
          group
            ? `${group.code} · ${group.name}. Customers keep their link.`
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
