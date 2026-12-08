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
            "THE RECORD ETAG IS NOT AVAILABLE. RELOAD THE RECORD AND TRY AGAIN.",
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
      showToast(editing ? "PAYMENT TERM UPDATED." : "PAYMENT TERM CREATED.");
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
          const message = apiErrorMessage(error, "THE CODE ALREADY EXISTS.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "THE PAYMENT TERM CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE PAYMENT TERM COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () => {
      if (!paymentTermId) {
        throw new Error("NO PAYMENT TERM SELECTED.");
      }
      return deactivatePaymentTerm(paymentTermId);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["partners", "payment-terms"],
      });
      showToast("PAYMENT TERM DEACTIVATED. DOCUMENTS KEEP THEIR LINK.");
      setDeactivateOpen(false);
      void navigate({ to: "/master-data/payment-terms" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE PAYMENT TERM COULD NOT BE DEACTIVATED."),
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
    ? (term?.code ?? "EDIT PAYMENT TERM")
    : "NEW PAYMENT TERM";
  const subtitle = editing
    ? `${term?.name ?? "PAYMENT TERM MASTER"} · ${term?.days ?? "—"} DAYS`
    : "CREATE A PAYMENT TERM FOR PURCHASE AND SALES DOCUMENTS";

  if (editing && termQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT PAYMENT TERM"
          subtitle="LOADING PAYMENT TERM RECORD"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "PAYMENT TERMS", to: "/master-data/payment-terms" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING PAYMENT TERM</strong>
          READING THE PAYMENT TERM MASTER.
        </div>
      </>
    );
  }

  if (editing && termQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT PAYMENT TERM"
          subtitle="THE PAYMENT TERM COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "MASTER DATA" },
            { label: "PAYMENT TERMS", to: "/master-data/payment-terms" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="payment-term-load-error">
          <PanelHead title="PAYMENT TERM" id="payment-term-load-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                termQuery.error,
                "THE PAYMENT TERM COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void termQuery.refetch()}>[ RETRY ]</Button>
              <Link className="btn" to="/master-data/payment-terms">
                [ BACK TO TERMS ]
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
          { label: "PAYMENT TERMS", to: "/master-data/payment-terms" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/master-data/payment-terms">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="payment-term-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="payment-term-read-only">
                READ ONLY · partners:payment-term:edit REQUIRED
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
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div
                className="error-state"
                role="alert"
                data-testid="payment-term-conflict"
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
              aria-labelledby="payment-term-identity"
            >
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="payment-term-identity">IDENTITY</h2>
                <span className="panel-meta">TERM MASTER</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="payment-term-code"
                  required
                  hint={editing ? "IMMUTABLE AFTER USE" : "E.G. 30D, COD"}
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
                  label="NAME"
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
                  label="DAYS"
                  htmlFor="payment-term-days"
                  required
                  hint="GREATER THAN ZERO"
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
                  label="ACTIVE"
                  htmlFor="payment-term-active"
                  hint="INACTIVE TERMS CANNOT BE PICKED FOR NEW RECORDS"
                >
                  <label className="check-control" htmlFor="payment-term-active">
                    <input
                      id="payment-term-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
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
                <h2 id="payment-term-dates">EFFECTIVE DATES</h2>
                <span className="panel-meta">OPTIONAL</span>
              </div>
              <div className="form-grid">
                <Field
                  label="VALID FROM"
                  htmlFor="payment-term-valid-from"
                  hint="LEAVE BLANK FOR NO START BOUND"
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
                  label="VALID TO"
                  htmlFor="payment-term-valid-to"
                  hint="LEAVE BLANK FOR NO END BOUND"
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
                title="STATUS"
                id="payment-term-status-title"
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
                    <dd>{term?.code ?? "NEW"}</dd>
                  </div>
                  <div className="kv">
                    <dt>CREATED</dt>
                    <dd>{formatStamp(term?.created_at)}</dd>
                  </div>
                  <div className="kv">
                    <dt>UPDATED</dt>
                    <dd>{formatStamp(term?.updated_at)}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>

            {editing && canEdit && term?.is_active ? (
              <Panel aria-labelledby="payment-term-danger-title">
                <PanelHead
                  title="DANGER ZONE"
                  id="payment-term-danger-title"
                  meta="AUDITED"
                />
                <div className="danger-zone">
                  <p>
                    DEACTIVATION BLOCKS NEW PICKS. DOCUMENTS KEEP THEIR TERM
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
        title="DEACTIVATE PAYMENT TERM"
        description={
          term ? `${term.code} · ${term.name}. DOCUMENTS KEEP THEIR LINK.` : undefined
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
