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
      showToast(editing ? "PAYMENT METHOD UPDATED." : "PAYMENT METHOD CREATED.");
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
          const message = apiErrorMessage(error, "THE CODE ALREADY EXISTS.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "THE PAYMENT METHOD CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE PAYMENT METHOD COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!paymentMethodId) {
        throw new Error("NO PAYMENT METHOD SELECTED.");
      }
      return deactivatePaymentMethod(paymentMethodId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-methods"],
      });
      showToast("PAYMENT METHOD DEACTIVATED. DOCUMENTS KEEP THEIR METHOD.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/payment-methods" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE PAYMENT METHOD COULD NOT BE DEACTIVATED."),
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
    ? (method?.code ?? "EDIT PAYMENT METHOD")
    : "NEW PAYMENT METHOD";
  const subtitle = editing
    ? `${method?.name ?? "PAYMENT METHOD MASTER"}`
    : "CREATE A PAYMENT METHOD FOR PURCHASE AND SALES DOCUMENTS";

  if (editing && methodQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT PAYMENT METHOD"
          subtitle="LOADING PAYMENT METHOD RECORD"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "PAYMENT METHODS", to: "/master-data/payment-methods" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PAYMENT METHOD</strong>
          READING THE PAYMENT METHOD MASTER.
        </div>
      </>
    );
  }

  if (editing && methodQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT PAYMENT METHOD"
          subtitle="THE PAYMENT METHOD COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "PAYMENT METHODS", to: "/master-data/payment-methods" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="payment-method-load-error">
          <PanelHead title="PAYMENT METHOD" id="payment-method-load-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                methodQuery.error,
                "THE PAYMENT METHOD COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void methodQuery.refetch()}>[ RETRY ]</Button>
              <Link className="btn" to="/master-data/payment-methods">
                [ BACK TO METHODS ]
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
          { label: "PAYMENT METHODS", to: "/master-data/payment-methods" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/payment-methods">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="payment-method-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="payment-method-read-only">
                READ ONLY · partners:payment-method:edit REQUIRED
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
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="payment-method-conflict"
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
              aria-labelledby="payment-method-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="payment-method-identity">IDENTITY</h2>
                <span className="panel-meta">METHOD MASTER</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="payment-method-code"
                  required
                  hint={editing ? "IMMUTABLE AFTER USE" : "E.G. BACS, CARD"}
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
                  label="NAME"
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
                  label="ACTIVE"
                  htmlFor="payment-method-active"
                  hint="INACTIVE METHODS CANNOT BE PICKED FOR NEW RECORDS"
                >
                  <label className="check-control" htmlFor="payment-method-active">
                    <input
                      id="payment-method-active"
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

          <aside className="rail" aria-label="Payment method record rail">
            <Panel aria-labelledby="payment-method-status-title">
              <PanelHead title="STATUS" id="payment-method-status-title" meta="MASTER DATA" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>CODE</dt>
                    <dd>{method?.code ?? "NEW"}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && method?.is_active ? (
              <Panel aria-labelledby="payment-method-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="payment-method-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION BLOCKS NEW PICKS. DOCUMENTS KEEP THEIR METHOD
                    AND HISTORY REMAINS.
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
        title="DEACTIVATE PAYMENT METHOD"
        description={
          method ? `${method.code} · ${method.name}. DOCUMENTS KEEP THEIR METHOD.` : undefined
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
