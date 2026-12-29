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
  createPaymentTerm,
  deactivatePaymentTerm,
  updatePaymentTerm,
  type PaymentTermOut,
} from "./api";
import { apiErrorMessage, conflictField, isConflict } from "./errors";
import { paymentTermQueryOptions } from "./queries";
import {
  paymentTermSchema,
  type PaymentTermFormValues,
} from "./schemas";

export interface PaymentTermFormPageProps {
  paymentTermId?: string;
  canEdit: boolean;
}

const EMPTY_VALUES: PaymentTermFormValues = {
  code: "",
  name: "",
  days: "30",
  validFrom: "",
  validTo: "",
  isActive: true,
};

function toFormValues(term: PaymentTermOut): PaymentTermFormValues {
  return {
    code: term.code,
    name: term.name,
    days: String(term.days),
    validFrom: term.valid_from ?? "",
    validTo: term.valid_to ?? "",
    isActive: term.is_active,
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

export function PaymentTermFormPage({
  paymentTermId,
  canEdit,
}: PaymentTermFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = paymentTermId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);

  const termQuery = useQuery({
    ...paymentTermQueryOptions(paymentTermId ?? ""),
    enabled: editing,
  });

  const {
    register,
    handleSubmit,
    reset,
    setError,
    control,
    formState: { errors, isDirty },
  } = useForm<PaymentTermFormValues>({
    resolver: zodResolver(paymentTermSchema),
    defaultValues: EMPTY_VALUES,
  });

  const isActive = useWatch({ control, name: "isActive" });
  const term = termQuery.data?.data;

  useEffect(() => {
    if (!term) {
      return;
    }
    reset(toFormValues(term));
  }, [reset, term]);

  const save = useMutation({
    mutationFn: async (values: PaymentTermFormValues) => {
      const base = {
        name: values.name,
        days: Number(values.days),
        valid_from: values.validFrom.trim() || null,
        valid_to: values.validTo.trim() || null,
        is_active: values.isActive,
      };
      if (editing && paymentTermId) {
        const currentEtag = termQuery.data?.etag;
        if (!currentEtag) {
          throw new Error(
            t(
              "common.the-record-etag-is-not-available-reload",
              "The record ETag is not available. Reload the record and try again.",
            ),
          );
        }
        return updatePaymentTerm(paymentTermId, base, currentEtag);
      }
      return createPaymentTerm({ code: values.code, ...base });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-terms"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-term"],
      });
      showToast(editing ? t("partners.payment-term-updated", "Payment term updated.") : t("partners.payment-term-created", "Payment term created."));
      void navigate({ to: "/master-data/payment-terms" });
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
              "partners.the-payment-term-changed-since-this-form",
              "The payment term changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, t("partners.the-payment-term-could-not-be-saved", "The payment term could not be saved.")),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!paymentTermId) {
        throw new Error(t("partners.no-payment-term-selected", "No payment term selected."));
      }
      return deactivatePaymentTerm(paymentTermId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-terms"],
      });
      showToast(t(
        "partners.payment-term-deactivated-documents-keep-their-link",
        "Payment term deactivated. Documents keep their link.",
      ));
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/payment-terms" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t(
          "partners.the-payment-term-could-not-be-deactivated",
          "The payment term could not be deactivated.",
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
    const result = await termQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing
    ? (term?.code ?? t("partners.edit-payment-term", "Edit payment term"))
    : t("partners.new-payment-term", "New payment term");
  const subtitle = editing
    ? t(
      "partners.term-days-days",
      "{term} · {days} days",
      { term: term?.name ?? t("partners.payment-term-master", "Payment term master"), days: term?.days ?? "—" },
    )
    : t(
      "partners.create-a-payment-term-for-purchase-and",
      "Create a payment term for purchase and sales documents",
    );

  if (editing && termQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("partners.edit-payment-term", "Edit payment term")}
          subtitle={t("partners.loading-payment-term-record", "Loading payment term record")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("common.payment-terms-2", "Payment terms"), to: "/master-data/payment-terms" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("partners.loading-payment-term", "Loading payment term")}</strong>
          {t("partners.reading-the-payment-term-master", "Reading the payment term master.")}
        </div>
      </>
    );
  }

  if (editing && termQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("partners.edit-payment-term", "Edit payment term")}
          subtitle={t("partners.the-payment-term-could-not-be-loaded", "The payment term could not be loaded")}
          breadcrumbs={[
            { label: t("common.master-data-2", "Master data") },
            { label: t("common.payment-terms-2", "Payment terms"), to: "/master-data/payment-terms" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="payment-term-load-error">
          <PanelHead title={t("partners.payment-term", "Payment term")} id="payment-term-load-error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                termQuery.error,
                t("partners.the-payment-term-could-not-be-loaded-2", "The payment term could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void termQuery.refetch()}>{t("common.action-retry", "Retry")}</Button>
              <Link className="btn" to="/master-data/payment-terms">
                {t("partners.back-to-terms", "Back to terms")}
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
          { label: t("common.payment-terms-2", "Payment terms"), to: "/master-data/payment-terms" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/payment-terms">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="payment-term-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="payment-term-read-only">
                {t(
                  "partners.read-only-partners-payment-term-edit-required",
                  "Read only · partners:payment-term:edit required",
                )}
              </span>
            )}
          </>
        }
      />
      <form id="payment-term-form" onSubmit={onSubmit} noValidate>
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
                data-testid="payment-term-conflict"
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
              aria-labelledby="payment-term-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="payment-term-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("partners.term-master", "Term master")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="payment-term-code"
                  required
                  hint={editing ? t("partners.immutable-after-use", "Immutable after use") : t("partners.e-g-30d-cod", "e.g. 30D, COD")}
                  error={errors.code?.message}
                >
                  <Input
                    id="payment-term-code"
                    autoComplete="off"
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label={t("common.name", "Name")}
                  htmlFor="payment-term-name"
                  required
                  error={errors.name?.message}
                >
                  <Input
                    id="payment-term-name"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("name")}
                  />
                </Field>
                <Field
                  label={t("partners.days", "Days")}
                  htmlFor="payment-term-days"
                  required
                  hint={t("partners.greater-than-zero", "Greater than zero")}
                  error={errors.days?.message}
                >
                  <Input
                    id="payment-term-days"
                    type="number"
                    min={1}
                    step={1}
                    disabled={!canEdit}
                    {...register("days")}
                  />
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="payment-term-active"
                  hint={t(
                    "partners.inactive-terms-cannot-be-picked-for-new",
                    "Inactive terms cannot be picked for new records",
                  )}
                >
                  <label className="check-control" htmlFor="payment-term-active">
                    <input
                      id="payment-term-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>

            <section
              className="form-section"
              aria-labelledby="payment-term-dates"
            >
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="payment-term-dates">{t("partners.effective-dates", "Effective dates")}</h2>
                <span className="panel-meta">{t("common.optional", "Optional")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.valid-from", "Valid from")}
                  htmlFor="payment-term-valid-from"
                  hint={t("partners.leave-blank-for-no-start-bound", "Leave blank for no start bound")}
                  error={errors.validFrom?.message}
                >
                  <Input
                    id="payment-term-valid-from"
                    type="date"
                    disabled={!canEdit}
                    {...register("validFrom")}
                  />
                </Field>
                <Field
                  label={t("common.valid-to", "Valid to")}
                  htmlFor="payment-term-valid-to"
                  hint={t("partners.leave-blank-for-no-end-bound", "Leave blank for no end bound")}
                  error={errors.validTo?.message}
                >
                  <Input
                    id="payment-term-valid-to"
                    type="date"
                    disabled={!canEdit}
                    {...register("validTo")}
                  />
                </Field>
              </div>
            </section>
          </div>

          <aside className="rail" aria-label={t("partners.payment-term-record-rail", "Payment term record rail")}>
            <Panel aria-labelledby="payment-term-status-title">
              <PanelHead
                title={t("common.status", "Status")}
                id="payment-term-status-title"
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
                    <dd>{term?.code ?? t("common.new", "New")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.created", "Created")}</dt>
                    <dd>{formatStamp(term?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.updated", "Updated")}</dt>
                    <dd>{formatStamp(term?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && term?.is_active ? (
              <Panel aria-labelledby="payment-term-danger-title">
                <PanelHead
                  title={t("common.danger-zone", "Danger zone")}
                  id="payment-term-danger-title"
                  meta={t("common.audited", "Audited")}
                />
                <div className="danger-zone">
                  <p>
                    {t(
                      "partners.deactivation-blocks-new-picks-documents-keep-their-2",
                      "Deactivation blocks new picks. Documents keep their term and history remains.",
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
        title={t("partners.deactivate-payment-term", "Deactivate payment term")}
        description={
          term ? t(
            "partners.term-term2-documents-keep-their-link",
            "{term} · {term2}. Documents keep their link.",
            { term: term.code, term2: term.name },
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
