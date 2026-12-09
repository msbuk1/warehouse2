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
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { DimensionDefaultsPanel } from "@/features/ledger/dimension-defaults-panel";
import { PostingAccountsPanel } from "@/features/ledger/posting-accounts-panel";
import type { ProductCategoryRecord } from "@/lib/api/catalog";
import {
  createProductCategory,
  deactivateProductCategory,
  updateProductCategory,
} from "@/lib/api/catalog";
import {
  apiErrorMessage,
  conflictField,
  isConflict,
} from "@/features/master-data/errors";
import { productCategoryQueryOptions } from "@/features/master-data/queries";
import {
  productCategorySchema,
  type ProductCategoryFormValues,
} from "@/features/master-data/schemas";

export interface ProductCategoryFormPageProps {
  categoryId?: string;
  canEdit: boolean;
  /** accounting:determination:view — gates the posting-accounts panel. */
  canViewPostingAccounts?: boolean;
  /** accounting:determination:edit — gates CHANGE on the panel. */
  canEditPostingAccounts?: boolean;
}

const EMPTY_VALUES: ProductCategoryFormValues = {
  code: "",
  name: "",
  description: "",
  isActive: true,
};

function toFormValues(category: ProductCategoryRecord): ProductCategoryFormValues {
  return {
    code: category.code,
    name: category.name,
    description: category.description ?? "",
    isActive: category.is_active,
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

export function ProductCategoryFormPage({
  categoryId,
  canEdit,
  canViewPostingAccounts,
  canEditPostingAccounts,
}: ProductCategoryFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = categoryId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const categoryQuery = useQuery({
    ...productCategoryQueryOptions(categoryId ?? ""),
    enabled: editing,
  });

  const {
    register,
    handleSubmit,
    reset,
    setError,
    control,
    formState: { errors, isDirty },
  } = useForm<ProductCategoryFormValues>({
    resolver: zodResolver(productCategorySchema),
    defaultValues: EMPTY_VALUES,
  });

  const isActive = useWatch({ control, name: "isActive" });
  const category = categoryQuery.data?.data;

  useEffect(() => {
    if (!category) {
      return;
    }
    reset(toFormValues(category));
  }, [category, reset]);

  const save = useMutation({
    mutationFn: async (values: ProductCategoryFormValues) => {
      const payload = {
        code: values.code,
        name: values.name,
        description: values.description.trim() || null,
        is_active: values.isActive,
      };
      if (editing && categoryId) {
        const currentEtag = categoryQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            "THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.",
          );
        }
        return updateProductCategory(categoryId, payload, currentEtag);
      }
      return createProductCategory(payload);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-categories"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-category"],
      });
      showToast(
        editing
          ? "PRODUCT CATEGORY UPDATED."
          : "PRODUCT CATEGORY CREATED.",
      );
      void navigate({ to: "/master-data/product-categories" });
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
            "THE PRODUCT CATEGORY CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE PRODUCT CATEGORY COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!categoryId) {
        throw new Error("NO PRODUCT CATEGORY SELECTED.");
      }
      return deactivateProductCategory(categoryId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-categories"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-category"],
      });
      showToast("PRODUCT CATEGORY DEACTIVATED. PRODUCTS KEEP THEIR LINK.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/product-categories" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE PRODUCT CATEGORY COULD NOT BE DEACTIVATED."),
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
    const result = await categoryQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing
    ? (category?.code ?? "EDIT PRODUCT CATEGORY")
    : "NEW PRODUCT CATEGORY";
  const subtitle = editing
    ? `${category?.name ?? "CATEGORY MASTER"} · CODE ${category?.code ?? "—"}`
    : "CREATE A PRODUCT CATEGORY FOR DISCOUNT RESOLUTION";

  if (editing && categoryQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT PRODUCT CATEGORY"
          subtitle="LOADING CATEGORY MASTER RECORD"
          breadcrumbs={[
            { label: "MASTER DATA" },
            {
              label: "PRODUCT CATEGORIES",
              to: "/master-data/product-categories",
            },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PRODUCT CATEGORY</strong>
          READING THE CATEGORY MASTER.
        </div>
      </>
    );
  }

  if (editing && categoryQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT PRODUCT CATEGORY"
          subtitle="THE PRODUCT CATEGORY COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "MASTER DATA" },
            {
              label: "PRODUCT CATEGORIES",
              to: "/master-data/product-categories",
            },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="product-category-load-error">
          <PanelHead
            title="PRODUCT CATEGORY"
            id="product-category-load-error"
            meta="[!]"
          />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                categoryQuery.error,
                "THE PRODUCT CATEGORY COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void categoryQuery.refetch()}>
                [ RETRY ]
              </Button>
              <Link className="btn" to="/master-data/product-categories">
                [ BACK TO CATEGORIES ]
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
          {
            label: "PRODUCT CATEGORIES",
            to: "/master-data/product-categories",
          },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/product-categories">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="product-category-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span
                className="cell-sub"
                data-testid="product-category-read-only"
              >
                READ ONLY · catalog:product:edit REQUIRED
              </span>
            )}
          </>
        }
      />
      <form id="product-category-form" onSubmit={onSubmit} noValidate>
        <div className="editor-layout">
          <div>
            {formError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="product-category-form-error"
              >
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="product-category-conflict"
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
              aria-labelledby="product-category-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="product-category-identity">IDENTITY</h2>
                <span className="panel-meta">IMMUTABLE ONCE USED</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="product-category-code"
                  required
                  hint="IMMUTABLE ONCE A PRODUCT USES IT · STORED UPPERCASE"
                  error={errors.code?.message}
                >
                  <Input
                    id="product-category-code"
                    autoComplete="off"
                    maxLength={10}
                    disabled={!canEdit}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label="NAME"
                  htmlFor="product-category-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="product-category-name"
                    autoComplete="off"
                    maxLength={100}
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label="DESCRIPTION"
                  htmlFor="product-category-description"
                  className="field--full"
                  hint="OPTIONAL · UP TO 200 CHARACTERS"
                  error={errors.description?.message}
                >
                  <Textarea
                    id="product-category-description"
                    rows={3}
                    maxLength={200}
                    disabled={!canEdit}
                    {...register("description")}
                  />
                </Field>
                <Field
                  label="ACTIVE"
                  htmlFor="product-category-active"
                  hint="INACTIVE CATEGORIES CANNOT BE PICKED FOR NEW RECORDS"
                >
                  <label
                    className="check-control"
                    htmlFor="product-category-active"
                  >
                    <input
                      id="product-category-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
                  </label>
                </Field>
              </div>
            </section>

            <PostingAccountsPanel
              kind="category"
              categoryId={categoryId}
              canView={canViewPostingAccounts ?? false}
              canEdit={canEditPostingAccounts ?? false}
              ordinal="02"
            />

            <DimensionDefaultsPanel
              ownerType="product_category"
              ownerId={categoryId}
              canEdit={canEdit}
              ordinal="03"
            />
          </div>

          <aside className="rail" aria-label="Product category record rail">
            <Panel aria-labelledby="product-category-status-title">
              <PanelHead
                title="STATUS"
                id="product-category-status-title"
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
                    <dd>{category?.code ?? "NEW"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CREATED</dt>
                    <dd>{formatStamp(category?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>UPDATED</dt>
                    <dd>{formatStamp(category?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && category?.is_active ? (
              <Panel aria-labelledby="product-category-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="product-category-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION BLOCKS NEW PICKS. PRODUCTS KEEP THEIR
                    CATEGORY AND HISTORY REMAINS.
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
        title="DEACTIVATE PRODUCT CATEGORY"
        description={
          category ? `${category.code} · ${category.name}.` : undefined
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
