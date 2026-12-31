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
import { t } from "@/lib/labels";

export interface ProductCategoryFormPageProps {
  categoryCode?: string;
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
  categoryCode,
  canEdit,
  canViewPostingAccounts,
  canEditPostingAccounts,
}: ProductCategoryFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = categoryCode !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const categoryQuery = useQuery({
    ...productCategoryQueryOptions(categoryCode ?? ""),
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
      if (editing && categoryCode) {
        const currentEtag = categoryQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            t(
              "common.the-record-etag-is-not-available-reload",
              "The record ETag is not available. Reload the record and try again.",
            ),
          );
        }
        return updateProductCategory(categoryCode, payload, currentEtag);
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
          ? t("master-data.product-category-updated", "Product category updated.")
          : t("master-data.product-category-created", "Product category created."),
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
              "master-data.the-product-category-changed-since-this-form",
              "The product category changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, t(
          "master-data.the-product-category-could-not-be-saved",
          "The product category could not be saved.",
        )),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!categoryCode) {
        throw new Error(t("master-data.no-product-category-selected", "No product category selected."));
      }
      return deactivateProductCategory(categoryCode);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-categories"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["master-data", "product-category"],
      });
      showToast(t(
        "master-data.product-category-deactivated-products-keep-their-link",
        "Product category deactivated. Products keep their link.",
      ));
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/product-categories" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "master-data.the-product-category-could-not-be-deactivated",
          "The product category could not be deactivated.",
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
    const result = await categoryQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing
    ? (category?.code ?? t("master-data.edit-product-category", "Edit product category"))
    : t("master-data.new-product-category", "New product category");
  const subtitle = editing
    ? t(
      "master-data.category-code-category2",
      "{category} · Code {category2}",
      { category: category?.name ?? t("master-data.category-master", "Category master"), category2: category?.code ?? "—" },
    )
    : t(
      "master-data.create-a-product-category-for-discount-resolution",
      "Create a product category for discount resolution",
    );

  if (editing && categoryQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("master-data.edit-product-category", "Edit product category")}
          subtitle={t("master-data.loading-category-master-record", "Loading category master record")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            {
              label: t("master-data.product-categories", "Product categories"),
              to: "/master-data/product-categories",
            },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("master-data.loading-product-category", "Loading product category")}</strong>
          {t("master-data.reading-the-category-master", "Reading the category master.")}
        </div>
      </>
    );
  }

  if (editing && categoryQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("master-data.edit-product-category", "Edit product category")}
          subtitle={t(
            "master-data.the-product-category-could-not-be-loaded",
            "The product category could not be loaded",
          )}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            {
              label: t("master-data.product-categories", "Product categories"),
              to: "/master-data/product-categories",
            },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="product-category-load-error">
          <PanelHead
            title={t("master-data.product-category", "Product category")}
            id="product-category-load-error"
          />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                categoryQuery.error,
                t(
                  "master-data.the-product-category-could-not-be-loaded-2",
                  "The product category could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void categoryQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              <Link className="btn" to="/master-data/product-categories">
                {t("master-data.back-to-categories", "Back to categories")}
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
          {
            label: t("master-data.product-categories", "Product categories"),
            to: "/master-data/product-categories",
          },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/product-categories">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="product-category-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span
                className="cell-sub"
                data-testid="product-category-read-only"
              >
                {t(
                  "master-data.read-only-catalog-product-edit-required",
                  "Read only · catalog:product:edit required",
                )}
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
                {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="product-category-conflict"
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
              aria-labelledby="product-category-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="product-category-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("master-data.immutable-once-used", "Immutable once used")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="product-category-code"
                  required
                  hint={t(
                    "master-data.immutable-once-a-product-uses-it-stored",
                    "Immutable once a product uses it · Stored uppercase",
                  )}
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
                  label={t("common.name", "Name")}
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
                  label={t("common.description", "Description")}
                  htmlFor="product-category-description"
                  className="field--full"
                  hint={t("master-data.optional-up-to-200-characters", "Optional · Up to 200 characters")}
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
                  label={t("common.active", "Active")}
                  htmlFor="product-category-active"
                  hint={t(
                    "master-data.inactive-categories-cannot-be-picked-for-new",
                    "Inactive categories cannot be picked for new records",
                  )}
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
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>

            <PostingAccountsPanel
              kind="category"
              categoryCode={categoryCode}
              canView={canViewPostingAccounts ?? false}
              canEdit={canEditPostingAccounts ?? false}
              ordinal="02"
            />

            <DimensionDefaultsPanel
              ownerType="product_category"
              ownerId={categoryCode}
              canEdit={canEdit}
              ordinal="03"
            />
          </div>

          <aside className="rail" aria-label={t("master-data.product-category-record-rail", "Product category record rail")}>
            <Panel aria-labelledby="product-category-status-title">
              <PanelHead
                title={t("common.status", "Status")}
                id="product-category-status-title"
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
                    <dd>{category?.code ?? t("common.new", "New")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.created", "Created")}</dt>
                    <dd>{formatStamp(category?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.updated", "Updated")}</dt>
                    <dd>{formatStamp(category?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && category?.is_active ? (
              <Panel aria-labelledby="product-category-danger-title">
                <PanelHead
                  title={t("common.danger-zone", "Danger zone")}
                  id="product-category-danger-title"
                  meta={t("common.audited", "Audited")}
                />
                <div className="danger-zone">
                  <p>
                    {t(
                      "master-data.deactivation-blocks-new-picks-products-keep-their",
                      "Deactivation blocks new picks. Products keep their category and history remains.",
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
        title={t("master-data.deactivate-product-category", "Deactivate product category")}
        description={
          category ? `${category.code} · ${category.name}.` : undefined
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
