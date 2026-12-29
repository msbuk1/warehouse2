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
import { t } from "@/lib/labels";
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
            t(
              "common.the-record-etag-is-not-available-reload",
              "The record ETag is not available. Reload the record and try again.",
            ),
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
        editing ? t("partners.customer-group-updated", "Customer group updated.") : t("partners.customer-group-created", "Customer group created."),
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
          const message = apiErrorMessage(error, t("common.the-code-already-exists", "The code already exists."));
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            t(
              "partners.the-customer-group-changed-since-this-form",
              "The customer group changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, t("partners.the-customer-group-could-not-be-saved", "The customer group could not be saved.")),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!customerGroupId) {
        throw new Error(t("partners.no-customer-group-selected", "No customer group selected."));
      }
      return deactivateCustomerGroup(customerGroupId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "customer-groups"],
      });
      showToast(t(
        "partners.customer-group-deactivated-customers-keep-their-link",
        "Customer group deactivated. Customers keep their link.",
      ));
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/customer-groups" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "partners.the-customer-group-could-not-be-deactivated",
          "The customer group could not be deactivated.",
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
    const result = await groupQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing
    ? (group?.code ?? t("partners.edit-customer-group", "Edit customer group"))
    : t("partners.new-customer-group", "New customer group");
  const subtitle = editing
    ? t(
      "partners.group-last-updated-updated-at",
      "{group} · Last updated {updatedAt}",
      { group: group?.name ?? t("partners.customer-group-master", "Customer group master"), updatedAt: formatStamp(group?.updated_at) },
    )
    : t("partners.create-a-customer-group", "Create a customer group");

  if (editing && groupQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("partners.edit-customer-group", "Edit customer group")}
          subtitle={t("partners.loading-customer-group-record", "Loading customer group record")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("partners.customer-groups", "Customer groups"), to: "/master-data/customer-groups" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("partners.loading-customer-group", "Loading customer group")}</strong>
          {t("partners.reading-the-customer-group-master", "Reading the customer group master.")}
        </div>
      </>
    );
  }

  if (editing && groupQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("partners.edit-customer-group", "Edit customer group")}
          subtitle={t("partners.the-customer-group-could-not-be-loaded", "The customer group could not be loaded")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("partners.customer-groups", "Customer groups"), to: "/master-data/customer-groups" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="customer-group-load-error">
          <PanelHead title={t("common.customer-group", "Customer group")} id="customer-group-load-error" meta="!" />
          <PanelBody>
            <div className="error-state" role="alert">
              {" "}
              {apiErrorMessage(
                groupQuery.error,
                t(
                  "partners.the-customer-group-could-not-be-loaded-2",
                  "The customer group could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void groupQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              <Link className="btn" to="/master-data/customer-groups">
                {t("partners.back-to-groups", "Back to groups")}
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
          { label: t("partners.customer-groups", "Customer groups"), to: "/master-data/customer-groups" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/customer-groups">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="customer-group-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span
                className="cell-sub"
                data-testid="customer-group-read-only"
              >
                {t(
                  "partners.read-only-partners-customer-group-edit-required",
                  "Read only · partners:customer-group:edit required",
                )}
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
                    {t("common.reload-record", "Reload record")}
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
                <h2 id="customer-group-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("partners.group-master", "Group master")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="customer-group-code"
                  required
                  hint={editing ? t("partners.immutable-after-use", "Immutable after use") : t("partners.e-g-trade-export", "e.g. TRADE, EXPORT")}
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
                  label={t("common.name", "Name")}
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
                  label={t("partners.default-price-list", "Default price list")}
                  htmlFor="customer-group-default-price-list"
                  hint={t(
                    "partners.prices-for-customers-in-this-group-when",
                    "Prices for customers in this group when no customer price applies",
                  )}
                  error={errors.defaultPriceListId?.message}
                >
                  <Select
                    id="customer-group-default-price-list"
                    disabled={!canEdit}
                    {...register("defaultPriceListId")}
                  >
                    <option value="">{t("common.none", "None")}</option>
                    {priceLists.map((priceList) => (
                      <option key={priceList.id} value={priceList.id}>
                        {priceList.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="customer-group-active"
                  hint={t(
                    "partners.inactive-groups-cannot-be-picked-for-new",
                    "Inactive groups cannot be picked for new customers",
                  )}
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
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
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

          <aside className="rail" aria-label={t("partners.customer-group-record-rail", "Customer group record rail")}>
            <Panel aria-labelledby="customer-group-status-title">
              <PanelHead
                title={t("common.status", "Status")}
                id="customer-group-status-title"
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
                    <dd>{group?.code ?? t("common.new", "New")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.created", "Created")}</dt>
                    <dd>{formatStamp(group?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.updated", "Updated")}</dt>
                    <dd>{formatStamp(group?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && group?.is_active ? (
              <Panel aria-labelledby="customer-group-danger-title">
                <PanelHead
                  title={t("common.danger-zone", "Danger zone")}
                  id="customer-group-danger-title"
                  meta={t("common.audited", "Audited")}
                />
                <div className="danger-zone">
                  <p>
                    {t(
                      "partners.deactivation-blocks-new-picks-customers-keep-their",
                      "Deactivation blocks new picks. Customers keep their group and history remains.",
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
        title={t("partners.deactivate-customer-group", "Deactivate customer group")}
        description={
          group
            ? t(
              "partners.group-group2-customers-keep-their-link",
              "{group} · {group2}. Customers keep their link.",
              { group: group.code, group2: group.name },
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
