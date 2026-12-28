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
            "The record ETag is not available. Reload the record and try again.",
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
      showToast(editing ? "Payment term updated." : "Payment term created.");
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
          const message = apiErrorMessage(error, "The code already exists.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "The payment term changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "The payment term could not be saved."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!paymentTermId) {
        throw new Error("No payment term selected.");
      }
      return deactivatePaymentTerm(paymentTermId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-terms"],
      });
      showToast("Payment term deactivated. Documents keep their link.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/payment-terms" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The payment term could not be deactivated."),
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
    ? (term?.code ?? "Edit payment term")
    : "New payment term";
  const subtitle = editing
    ? `${term?.name ?? "Payment term master"} · ${term?.days ?? "—"} days`
    : "Create a payment term for purchase and sales documents";

  if (editing && termQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Edit payment term"
          subtitle="Loading payment term record"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Payment terms", to: "/master-data/payment-terms" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading payment term</strong>
          Reading the payment term master.
        </div>
      </>
    );
  }

  if (editing && termQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit payment term"
          subtitle="The payment term could not be loaded"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Payment terms", to: "/master-data/payment-terms" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="payment-term-load-error">
          <PanelHead title="Payment term" id="payment-term-load-error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                termQuery.error,
                "The payment term could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void termQuery.refetch()}>Retry</Button>
              <Link className="btn" to="/master-data/payment-terms">
                Back to terms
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
          { label: "Payment terms", to: "/master-data/payment-terms" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/payment-terms">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="payment-term-form"
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="payment-term-read-only">
                Read only · partners:payment-term:edit required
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
                    Reload record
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
                <h2 id="payment-term-identity">Identity</h2>
                <span className="panel-meta">Term master</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Code"
                  htmlFor="payment-term-code"
                  required
                  hint={editing ? "Immutable after use" : "e.g. 30D, COD"}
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
                  label="Name"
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
                  label="Days"
                  htmlFor="payment-term-days"
                  required
                  hint="Greater than zero"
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
                  label="Active"
                  htmlFor="payment-term-active"
                  hint="Inactive terms cannot be picked for new records"
                >
                  <label className="check-control" htmlFor="payment-term-active">
                    <input
                      id="payment-term-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "On" : "Off"}</span>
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
                <h2 id="payment-term-dates">Effective dates</h2>
                <span className="panel-meta">Optional</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Valid from"
                  htmlFor="payment-term-valid-from"
                  hint="Leave blank for no start bound"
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
                  label="Valid to"
                  htmlFor="payment-term-valid-to"
                  hint="Leave blank for no end bound"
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

          <aside className="rail" aria-label="Payment term record rail">
            <Panel aria-labelledby="payment-term-status-title">
              <PanelHead
                title="Status"
                id="payment-term-status-title"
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
                    <dd>{term?.code ?? "New"}</dd>
                  </div>
                  <div className="kv">
                    <dt>Created</dt>
                    <dd>{formatStamp(term?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>Updated</dt>
                    <dd>{formatStamp(term?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && term?.is_active ? (
              <Panel aria-labelledby="payment-term-danger-title">
                <PanelHead
                  title="Danger zone"
                  id="payment-term-danger-title"
                  meta="Audited"
                />
                <div className="danger-zone">
                  <p>
                    Deactivation blocks new picks. Documents keep their term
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
        title="Deactivate payment term"
        description={
          term ? `${term.code} · ${term.name}. Documents keep their link.` : undefined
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
