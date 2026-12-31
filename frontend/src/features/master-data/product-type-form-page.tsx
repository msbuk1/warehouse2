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
import { useToast } from "@/components/ui/toast";
import type { ProductTypeRecord } from "@/lib/api/catalog";
import {
  createProductType,
  deactivateProductType,
  updateProductType,
} from "@/lib/api/catalog";
import {
  apiErrorMessage,
  conflictField,
  isConflict,
} from "@/features/master-data/errors";
import { productTypeQueryOptions } from "@/features/master-data/queries";
import {
  productTypeSchema,
  type ProductTypeFormValues,
} from "@/features/master-data/schemas";
import { t } from "@/lib/labels";

export interface ProductTypeFormPageProps {
  typeCode?: string;
  canEdit: boolean;
}

const EMPTY_VALUES: ProductTypeFormValues = {
  code: "",
  name: "",
  requiresRefrigeration: false,
  isActive: true,
};

function toFormValues(productType: ProductTypeRecord): ProductTypeFormValues {
  return {
    code: productType.code,
    name: productType.name,
    requiresRefrigeration: productType.requires_refrigeration,
    isActive: productType.is_active,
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

export function ProductTypeFormPage({
  typeCode,
  canEdit,
}: ProductTypeFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = typeCode !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const typeQuery = useQuery({
    ...productTypeQueryOptions(typeCode ?? ""),
    enabled: editing,
  });

  const {
    register,
    handleSubmit,
    reset,
    setError,
    control,
    formState: { errors, isDirty },
  } = useForm<ProductTypeFormValues>({
    resolver: zodResolver(productTypeSchema),
    defaultValues: EMPTY_VALUES,
  });

  const isActive = useWatch({ control, name: "isActive" });
  const requiresRefrigeration = useWatch({
    control,
    name: "requiresRefrigeration",
  });
  const productType = typeQuery.data?.data;

  useEffect(() => {
    if (!productType) {
      return;
    }
    reset(toFormValues(productType));
  }, [productType, reset]);

  const save = useMutation({
    mutationFn: async (values: ProductTypeFormValues) => {
      const payload = {
        code: values.code,
        name: values.name,
        requires_refrigeration: values.requiresRefrigeration,
        is_active: values.isActive,
      };
      if (editing && typeCode) {
        const currentEtag = typeQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            t(
              "common.the-record-etag-is-not-available-reload",
              "The record ETag is not available. Reload the record and try again.",
            ),
          );
        }
        return updateProductType(typeCode, payload, currentEtag);
      }
      return createProductType(payload);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-types"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-type"],
      });
      showToast(
        editing ? t("master-data.product-type-updated", "Product type updated.") : t("master-data.product-type-created", "Product type created."),
      );
      void navigate({ to: "/master-data/product-types" });
    },
    onError: (error) => {
      if (error instanceof Error && !("status" in error)) {
        setFormError(error.message);
        return;
      }
      if (isConflict(error)) {
        const field = conflictField(error);
        if (field === "code" || field === "name") {
          const message = apiErrorMessage(
            error,
            field === "code"
              ? t("master-data.the-code-cannot-be-used", "The code cannot be used.")
              : t("master-data.the-name-already-exists", "The name already exists."),
          );
          setError(field, { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            t(
              "master-data.the-product-type-changed-since-this-form",
              "The product type changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, t("master-data.the-product-type-could-not-be-saved", "The product type could not be saved.")),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!typeCode) {
        throw new Error(t("master-data.no-product-type-selected", "No product type selected."));
      }
      return deactivateProductType(typeCode);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-types"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-type"],
      });
      showToast(t(
        "master-data.product-type-deactivated-products-keep-their-link",
        "Product type deactivated. Products keep their link.",
      ));
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/product-types" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "master-data.the-product-type-could-not-be-deactivated",
          "The product type could not be deactivated.",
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
    const result = await typeQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing
    ? (productType?.code ?? t("master-data.edit-product-type", "Edit product type"))
    : t("master-data.new-product-type", "New product type");
  const subtitle = editing
    ? t(
      "master-data.product-type-code-product-type2",
      "{productType} · Code {productType2}",
      { productType: productType?.name ?? t("master-data.type-master", "Type master"), productType2: productType?.code ?? "—" },
    )
    : t(
      "master-data.create-a-product-type-for-discount-resolution",
      "Create a product type for discount resolution and storage",
    );

  if (editing && typeQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("master-data.edit-product-type", "Edit product type")}
          subtitle={t("master-data.loading-type-master-record", "Loading type master record")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("master-data.product-types", "Product types"), to: "/master-data/product-types" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("master-data.loading-product-type", "Loading product type")}</strong>
          {t("master-data.reading-the-type-master", "Reading the type master.")}
        </div>
      </>
    );
  }

  if (editing && typeQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("master-data.edit-product-type", "Edit product type")}
          subtitle={t("master-data.the-product-type-could-not-be-loaded", "The product type could not be loaded")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("master-data.product-types", "Product types"), to: "/master-data/product-types" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="product-type-load-error">
          <PanelHead
            title={t("master-data.product-type", "Product type")}
            id="product-type-load-error"
          />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                typeQuery.error,
                t("master-data.the-product-type-could-not-be-loaded-2", "The product type could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void typeQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              <Link className="btn" to="/master-data/product-types">
                {t("master-data.back-to-types", "Back to types")}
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
          { label: t("master-data.product-types", "Product types"), to: "/master-data/product-types" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/product-types">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="product-type-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="product-type-read-only">
                {t(
                  "master-data.read-only-catalog-product-edit-required",
                  "Read only · catalog:product:edit required",
                )}
              </span>
            )}
          </>
        }
      />
      <form id="product-type-form" onSubmit={onSubmit} noValidate>
        <div className="editor-layout">
          <div>
            {formError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="product-type-form-error"
              >
                {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="product-type-conflict"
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
              aria-labelledby="product-type-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="product-type-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("master-data.immutable-once-used", "Immutable once used")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="product-type-code"
                  required
                  hint={t(
                    "master-data.immutable-once-a-product-uses-it-stored",
                    "Immutable once a product uses it · Stored uppercase",
                  )}
                  error={errors.code?.message}
                >
                  <Input
                    id="product-type-code"
                    autoComplete="off"
                    maxLength={20}
                    disabled={!canEdit}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label={t("common.name", "Name")}
                  htmlFor="product-type-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="product-type-name"
                    autoComplete="off"
                    maxLength={100}
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label={t("master-data.requires-refrigeration", "Requires refrigeration")}
                  htmlFor="product-type-refrigeration"
                  hint={t(
                    "master-data.storage-and-handling-requirements-follow-the-type",
                    "Storage and handling requirements follow the type",
                  )}
                >
                  <label
                    className="check-control"
                    htmlFor="product-type-refrigeration"
                  >
                    <input
                      id="product-type-refrigeration"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("requiresRefrigeration")}
                    />
                    <span>
                      {requiresRefrigeration ? t("master-data.refrigerated", "Refrigerated") : t("master-data.ambient", "Ambient")}
                    </span>
                  </label>
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="product-type-active"
                  hint={t(
                    "master-data.inactive-types-cannot-be-picked-for-new",
                    "Inactive types cannot be picked for new records",
                  )}
                >
                  <label
                    className="check-control"
                    htmlFor="product-type-active"
                  >
                    <input
                      id="product-type-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label={t("master-data.product-type-record-rail", "Product type record rail")}>
            <Panel aria-labelledby="product-type-status-title">
              <PanelHead
                title={t("common.status", "Status")}
                id="product-type-status-title"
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
                    <dd>{productType?.code ?? t("common.new", "New")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("master-data.refrigeration", "Refrigeration")}</dt>
                    <dd>
                      {requiresRefrigeration ? t("common.required", "Required") : t("master-data.ambient", "Ambient")}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.created", "Created")}</dt>
                    <dd>{formatStamp(productType?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.updated", "Updated")}</dt>
                    <dd>{formatStamp(productType?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && productType?.is_active ? (
              <Panel aria-labelledby="product-type-danger-title">
                <PanelHead
                  title={t("common.danger-zone", "Danger zone")}
                  id="product-type-danger-title"
                  meta={t("common.audited", "Audited")}
                />
                <div className="danger-zone">
                  <p>
                    {t(
                      "master-data.deactivation-blocks-new-picks-products-keep-their-2",
                      "Deactivation blocks new picks. Products keep their type and history remains.",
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
        title={t("master-data.deactivate-product-type", "Deactivate product type")}
        description={
          productType
            ? `${productType.code} · ${productType.name}.`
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
