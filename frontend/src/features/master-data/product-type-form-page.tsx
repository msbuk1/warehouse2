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
            "THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.",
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
        editing ? "PRODUCT TYPE UPDATED." : "PRODUCT TYPE CREATED.",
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
              ? "THE CODE CANNOT BE USED."
              : "THE NAME ALREADY EXISTS.",
          );
          setError(field, { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "THE PRODUCT TYPE CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE PRODUCT TYPE COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!typeId) {
        throw new Error("NO PRODUCT TYPE SELECTED.");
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
      showToast("PRODUCT TYPE DEACTIVATED. PRODUCTS KEEP THEIR LINK.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/product-types" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE PRODUCT TYPE COULD NOT BE DEACTIVATED."),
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
    ? (productType?.code ?? "EDIT PRODUCT TYPE")
    : "NEW PRODUCT TYPE";
  const subtitle = editing
    ? `${productType?.name ?? "TYPE MASTER"} · CODE ${productType?.code ?? "—"}`
    : "CREATE A PRODUCT TYPE FOR DISCOUNT RESOLUTION AND STORAGE";

  if (editing && typeQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT PRODUCT TYPE"
          subtitle="LOADING TYPE MASTER RECORD"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "PRODUCT TYPES", to: "/master-data/product-types" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PRODUCT TYPE</strong>
          READING THE TYPE MASTER.
        </div>
      </>
    );
  }

  if (editing && typeQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT PRODUCT TYPE"
          subtitle="THE PRODUCT TYPE COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "PRODUCT TYPES", to: "/master-data/product-types" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="product-type-load-error">
          <PanelHead
            title="PRODUCT TYPE"
            id="product-type-load-error"
            meta="[!]"
          />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                typeQuery.error,
                "THE PRODUCT TYPE COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void typeQuery.refetch()}>
                [ RETRY ]
              </Button>
              <Link className="btn" to="/master-data/product-types">
                [ BACK TO TYPES ]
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
          { label: "PRODUCT TYPES", to: "/master-data/product-types" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/product-types">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="product-type-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="product-type-read-only">
                READ ONLY · catalog:product:edit REQUIRED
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
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="product-type-conflict"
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
              aria-labelledby="product-type-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="product-type-identity">IDENTITY</h2>
                <span className="panel-meta">IMMUTABLE ONCE USED</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="product-type-code"
                  required
                  hint="IMMUTABLE ONCE A PRODUCT USES IT · STORED UPPERCASE"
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
                  label="NAME"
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
                  label="REQUIRES REFRIGERATION"
                  htmlFor="product-type-refrigeration"
                  hint="STORAGE AND HANDLING REQUIREMENTS FOLLOW THE TYPE"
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
                      {requiresRefrigeration ? "REFRIGERATED" : "AMBIENT"}
                    </span>
                  </label>
                </Field>
                <Field
                  label="ACTIVE"
                  htmlFor="product-type-active"
                  hint="INACTIVE TYPES CANNOT BE PICKED FOR NEW RECORDS"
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
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label="Product type record rail">
            <Panel aria-labelledby="product-type-status-title">
              <PanelHead
                title="STATUS"
                id="product-type-status-title"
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
                    <dd>{productType?.code ?? "NEW"}</dd>
                  </div>
                  <div className="kv">
                    <dt>REFRIGERATION</dt>
                    <dd>
                      {requiresRefrigeration ? "[ REQUIRED ]" : "[ AMBIENT ]"}
                    </dd>
                  </div>
                  <div className="kv">
                    <dt>CREATED</dt>
                    <dd>{formatStamp(productType?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>UPDATED</dt>
                    <dd>{formatStamp(productType?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && productType?.is_active ? (
              <Panel aria-labelledby="product-type-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="product-type-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION BLOCKS NEW PICKS. PRODUCTS KEEP THEIR TYPE AND
                    HISTORY REMAINS.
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
        title="DEACTIVATE PRODUCT TYPE"
        description={
          productType
            ? `${productType.code} · ${productType.name}.`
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
