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
      showToast(editing ? "Payment method updated." : "Payment method created.");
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
          const message = apiErrorMessage(error, "The code already exists.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "The payment method changed since this form was loaded.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "The payment method could not be saved."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!paymentMethodId) {
        throw new Error("No payment method selected.");
      }
      return deactivatePaymentMethod(paymentMethodId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-methods"],
      });
      showToast("Payment method deactivated. Documents keep their method.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/payment-methods" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "The payment method could not be deactivated."),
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
    ? (method?.code ?? "Edit payment method")
    : "New payment method";
  const subtitle = editing
    ? `${method?.name ?? "Payment method master"}`
    : "Create a payment method for purchase and sales documents";

  if (editing && methodQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Edit payment method"
          subtitle="Loading payment method record"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Payment methods", to: "/master-data/payment-methods" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading payment method</strong>
          Reading the payment method master.
        </div>
      </>
    );
  }

  if (editing && methodQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit payment method"
          subtitle="The payment method could not be loaded"
          breadcrumbs={[
            { label: "Master data" },
            { label: "Payment methods", to: "/master-data/payment-methods" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="payment-method-load-error">
          <PanelHead title="Payment method" id="payment-method-load-error" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                methodQuery.error,
                "The payment method could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void methodQuery.refetch()}>Retry</Button>
              <Link className="btn" to="/master-data/payment-methods">
                Back to methods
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
          { label: "Payment methods", to: "/master-data/payment-methods" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/payment-methods">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="payment-method-form"
                disabled={save.isPending}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="payment-method-read-only">
                Read only · partners:payment-method:edit required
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
                    Reload record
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
                <h2 id="payment-method-identity">Identity</h2>
                <span className="panel-meta">Method master</span>
              </div>
              <div className="form-grid">
                <Field
                  label="Code"
                  htmlFor="payment-method-code"
                  required
                  hint={editing ? "Immutable after use" : "e.g. BACS, CARD"}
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
                  label="Name"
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
                  label="Active"
                  htmlFor="payment-method-active"
                  hint="Inactive methods cannot be picked for new records"
                >
                  <label className="check-control" htmlFor="payment-method-active">
                    <input
                      id="payment-method-active"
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

          <aside className="rail" aria-label="Payment method record rail">
            <Panel aria-labelledby="payment-method-status-title">
              <PanelHead title="Status" id="payment-method-status-title" meta="Master data" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "Active" : "Inactive"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>Code</dt>
                    <dd>{method?.code ?? "New"}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && method?.is_active ? (
              <Panel aria-labelledby="payment-method-danger-title">
                <PanelHead
                  title="Danger zone"
                  id="payment-method-danger-title"
                  meta="Audited"
                />
                <div className="danger-zone">
                  <p>
                    Deactivation blocks new picks. Documents keep their method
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
        title="Deactivate payment method"
        description={
          method ? `${method.code} · ${method.name}. Documents keep their method.` : undefined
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
