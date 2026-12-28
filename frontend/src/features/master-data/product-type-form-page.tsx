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

export interface ProductTypeFormPageProps {
  typeId?: string;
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
  typeId,
  canEdit,
}: ProductTypeFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = typeId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const typeQuery = useQuery({
    ...productTypeQueryOptions(typeId ?? ""),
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
      if (editing && typeId) {
        const currentEtag = typeQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            "The record ETag is not available. Reload the record and try again.",
          );
        }
        return updateProductType(typeId, payload, currentEtag);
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
        editing ? "Product type updated." : "Product type created.",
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
              ? "The code cannot be used."
              : "The name already exists.",
          );
          setError(field, { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "The product type changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "The product type could not be saved."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!typeId) {
        throw new Error("No product type selected.");
      }
      return deactivateProductType(typeId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-types"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-type"],
      });
      showToast("Product type deactivated. Products keep their link.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/product-types" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The product type could not be deactivated."),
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
    ? (productType?.code ?? "Edit product type")
    : "New product type";
  const subtitle = editing
    ? `${productType?.name ?? "Type master"} · Code ${productType?.code ?? "—"}`
    : "Create a product type for discount resolution and storage";

  if (editing && typeQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Edit product type"
          subtitle="Loading type master record"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Product types", to: "/master-data/product-types" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading product type</strong>
          Reading the type master.
        </div>
      </>
    );
  }

  if (editing && typeQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit product type"
          subtitle="The product type could not be loaded"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Product types", to: "/master-data/product-types" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="product-type-load-error">
          <PanelHead
            title="Product type"
            id="product-type-load-error"
          />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                typeQuery.error,
                "The product type could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void typeQuery.refetch()}>
                Retry
              </Button>
              <Link className="btn" to="/master-data/product-types">
                Back to types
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
          { label: "Product types", to: "/master-data/product-types" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/product-types">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="product-type-form"
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="product-type-read-only">
                Read only · catalog:product:edit required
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
                    Reload record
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
                <h2 id="product-type-identity">Identity</h2>
                <span className="panel-meta">Immutable once used</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Code"
                  htmlFor="product-type-code"
                  required
                  hint="Immutable once a product uses it · Stored uppercase"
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
                  label="Name"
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
                  label="Requires refrigeration"
                  htmlFor="product-type-refrigeration"
                  hint="Storage and handling requirements follow the type"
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
                      {requiresRefrigeration ? "Refrigerated" : "Ambient"}
                    </span>
                  </label>
                </Field>
                <Field
                  label="Active"
                  htmlFor="product-type-active"
                  hint="Inactive types cannot be picked for new records"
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
                    <span>{isActive ? "On" : "Off"}</span>
                  </label>
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label="Product type record rail">
            <Panel aria-labelledby="product-type-status-title">
              <PanelHead
                title="Status"
                id="product-type-status-title"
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
                    <dd>{productType?.code ?? "New"}</dd>
                  </div>
                  <div className="kv">
                    <dt>Refrigeration</dt>
                    <dd>
                      {requiresRefrigeration ? "Required" : "Ambient"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>Created</dt>
                    <dd>{formatStamp(productType?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>Updated</dt>
                    <dd>{formatStamp(productType?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && productType?.is_active ? (
              <Panel aria-labelledby="product-type-danger-title">
                <PanelHead
                  title="Danger zone"
                  id="product-type-danger-title"
                  meta="Audited"
                />
                <div className="danger-zone">
                  <p>
                    Deactivation blocks new picks. Products keep their type and
                    history remains.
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
        title="Deactivate product type"
        description={
          productType
            ? `${productType.code} · ${productType.name}.`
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
