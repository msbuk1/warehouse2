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
import { t } from "@/lib/labels";
import {
  createPaymentMethod,
  deactivatePaymentMethod,
  updatePaymentMethod,
  type PaymentMethodOut,
} from "./api";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import { paymentMethodQueryOptions } from "./queries";
import {
  paymentMethodSchema,
  type PaymentMethodFormValues,
} from "./schemas";

export interface PaymentMethodFormPageProps {
  paymentMethodId?: string;
  canEdit: boolean;
}

const EMPTY_VALUES: PaymentMethodFormValues = {
  code: "",
  name: "",
  isActive: true,
};

function toFormValues(method: PaymentMethodOut): PaymentMethodFormValues {
  return {
    code: method.code,
    name: method.name,
    isActive: method.is_active,
  };
}

export function PaymentMethodFormPage({
  paymentMethodId,
  canEdit,
}: PaymentMethodFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = paymentMethodId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const methodQuery = useQuery({
    ...paymentMethodQueryOptions(paymentMethodId ?? ""),
    enabled: editing,
  });

  const {
    register,
    handleSubmit,
    reset,
    setError,
    control,
    formState: { errors, isDirty },
  } = useForm<PaymentMethodFormValues>({
    resolver: zodResolver(paymentMethodSchema),
    defaultValues: EMPTY_VALUES,
  });

  const isActive = useWatch({ control, name: "isActive" });
  const method = methodQuery.data?.data;

  useEffect(() => {
    if (!method) {
      return;
    }
    reset(toFormValues(method));
  }, [reset, method]);

  const save = useMutation({
    mutationFn: async (values: PaymentMethodFormValues) => {
      const base = {
        name: values.name,
        is_active: values.isActive,
      };
      if (editing && paymentMethodId) {
        return updatePaymentMethod(
          paymentMethodId,
          base,
          methodQuery.data?.etag ?? null,
        );
      }
      return createPaymentMethod({ code: values.code, ...base });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-methods"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-method"],
      });
      showToast(editing ? t("partners.payment-method-updated", "Payment method updated.") : t("partners.payment-method-created", "Payment method created."));
      void navigate({ to: "/master-data/payment-methods" });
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
              "partners.the-payment-method-changed-since-this-form",
              "The payment method changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, t("partners.the-payment-method-could-not-be-saved", "The payment method could not be saved.")),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!paymentMethodId) {
        throw new Error(t("partners.no-payment-method-selected", "No payment method selected."));
      }
      return deactivatePaymentMethod(paymentMethodId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-methods"],
      });
      showToast(t(
        "partners.payment-method-deactivated-documents-keep-their-method",
        "Payment method deactivated. Documents keep their method.",
      ));
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/payment-methods" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "partners.the-payment-method-could-not-be-deactivated",
          "The payment method could not be deactivated.",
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
    const result = await methodQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing
    ? (method?.code ?? t("partners.edit-payment-method", "Edit payment method"))
    : t("partners.new-payment-method", "New payment method");
  const subtitle = editing
    ? `${method?.name ?? t("partners.payment-method-master", "Payment method master")}`
    : t(
      "partners.create-a-payment-method-for-purchase-and",
      "Create a payment method for purchase and sales documents",
    );

  if (editing && methodQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("partners.edit-payment-method", "Edit payment method")}
          subtitle={t("partners.loading-payment-method-record", "Loading payment method record")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("partners.payment-methods", "Payment methods"), to: "/master-data/payment-methods" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("partners.loading-payment-method", "Loading payment method")}</strong>
          {t("partners.reading-the-payment-method-master", "Reading the payment method master.")}
        </div>
      </>
    );
  }

  if (editing && methodQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("partners.edit-payment-method", "Edit payment method")}
          subtitle={t("partners.the-payment-method-could-not-be-loaded", "The payment method could not be loaded")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("partners.payment-methods", "Payment methods"), to: "/master-data/payment-methods" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="payment-method-load-error">
          <PanelHead title={t("common.payment-method", "Payment method")} id="payment-method-load-error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                methodQuery.error,
                t(
                  "partners.the-payment-method-could-not-be-loaded-2",
                  "The payment method could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void methodQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              <Link className="btn" to="/master-data/payment-methods">
                {t("partners.back-to-methods", "Back to methods")}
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
          { label: t("partners.payment-methods", "Payment methods"), to: "/master-data/payment-methods" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/payment-methods">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="payment-method-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="payment-method-read-only">
                {t(
                  "partners.read-only-partners-payment-method-edit-required",
                  "Read only · partners:payment-method:edit required",
                )}
              </span>
            )}
          </>
        }
      />
      <form id="payment-method-form" onSubmit={onSubmit} noValidate>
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
                data-testid="payment-method-conflict"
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
              aria-labelledby="payment-method-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="payment-method-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("partners.method-master", "Method master")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="payment-method-code"
                  required
                  hint={editing ? t("partners.immutable-after-use", "Immutable after use") : t("partners.e-g-bacs-card", "e.g. BACS, CARD")}
                  error={errors.code?.message}
                >
                  <Input
                    id="payment-method-code"
                    autoComplete="off"
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label={t("common.name", "Name")}
                  htmlFor="payment-method-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="payment-method-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="payment-method-active"
                  hint={t(
                    "partners.inactive-methods-cannot-be-picked-for-new",
                    "Inactive methods cannot be picked for new records",
                  )}
                >
                  <label className="check-control" htmlFor="payment-method-active">
                    <input
                      id="payment-method-active"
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

          <aside className="rail" aria-label={t("partners.payment-method-record-rail", "Payment method record rail")}>
            <Panel aria-labelledby="payment-method-status-title">
              <PanelHead title={t("common.status", "Status")} id="payment-method-status-title" meta={t("common.master-data-2", "Master data")} />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>{t("common.code", "Code")}</dt>
                    <dd>{method?.code ?? t("common.new", "New")}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && method?.is_active ? (
              <Panel aria-labelledby="payment-method-danger-title">
                <PanelHead
                  title={t("common.danger-zone", "Danger zone")}
                  id="payment-method-danger-title"
                  meta={t("common.audited", "Audited")}
                />
                <div className="danger-zone">
                  <p>
                    {t(
                      "partners.deactivation-blocks-new-picks-documents-keep-their",
                      "Deactivation blocks new picks. Documents keep their method and history remains.",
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
        title={t("partners.deactivate-payment-method", "Deactivate payment method")}
        description={
          method ? t(
            "partners.method-method2-documents-keep-their-method",
            "{method} · {method2}. Documents keep their method.",
            { method: method.code, method2: method.name },
          ) : undefined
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
