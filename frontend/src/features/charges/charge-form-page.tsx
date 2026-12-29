import { useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { VatCodePicker } from "@/features/ledger/vat-code-picker";
import { apiErrorMessage, conflictField, isConflict } from "@/features/ledger/errors";
import { formatDate, todayISODate } from "@/features/ledger/format";
import { productsQueryOptions } from "@/features/master-data/queries";
import type { ProductRecord } from "@/lib/api/catalog";
import type {
  ChargeDefinitionOut,
  DocumentChargeSnapshot,
} from "./api";
import { ChargeEffectivePanel } from "./charge-effective-panel";
import { SharedChargesPanel, type SharedChargeLine } from "./charges-panel";
import {
  ACCOUNT_ROLES_BY_SIDE,
  APPLIES_PER_BY_SIDE,
  CHARGE_BASES,
  CHARGE_SIDES,
  type ChargeAccountRole,
  type ChargeAppliesPer,
  type ChargeSide,
} from "./constants";
import {
  chargeDefinitionQueryOptions,
  createChargeDefinitionAndInvalidate,
  updateChargeDefinitionAndInvalidate,
} from "./queries";
import { chargeDefinitionSchema, type ChargeFormValues } from "./schemas";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export interface ChargeFormPageProps {
  chargeId?: string;
  canEdit: boolean;
  /** accounting:vat:view — gates the VAT code picker catalogue. */
  canViewVatCodes: boolean;
  /** accounting:determination:edit — gates CHANGE on the posting panel. */
  canEditPostingAccount?: boolean;
  /** charges:override — gates OVERRIDE on the preview charges panel. */
  canOverrideCharges?: boolean;
}

const EMPTY_VALUES: ChargeFormValues = {
  code: "",
  description: "",
  side: "SALES",
  basis: "FLAT",
  appliesPer: "ORDER",
  accountRole: "SALES_REVENUE",
  rate: "0.00",
  vatCodeId: "",
  validFrom: "",
  validTo: "",
  isActive: true,
};

function toFormValues(definition: ChargeDefinitionOut): ChargeFormValues {
  return {
    code: definition.code,
    description: definition.description ?? "",
    side: (definition.side as ChargeSide) || "SALES",
    basis: (definition.basis as ChargeFormValues["basis"]) || "FLAT",
    appliesPer:
      (definition.applies_per as ChargeAppliesPer) || "ORDER",
    accountRole:
      (definition.account_role as ChargeAccountRole) || "SALES_REVENUE",
    rate: definition.rate,
    vatCodeId: definition.vat_code_id ?? "",
    validFrom: definition.valid_from ?? "",
    validTo: definition.valid_to ?? "",
    isActive: definition.is_active,
  };
}

const productPickerColumns: EntityPickerColumn<ProductRecord>[] = [
  {
    key: "sku",
    header: t("common.sku", "SKU"),
    render: (row) => <span className="sku">{row.sku}</span>,
  },
  { key: "description", header: t("common.product", "Product"), render: (row) => row.description },
  { key: "status", header: t("common.status", "Status"), render: (row) => (row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")) },
];

interface SampleLine {
  productId: string;
  quantityStock: string;
}

/**
 * Charge definition form (06C): master-data identity and charge terms with
 * side-constrained applies-per and account-role selects, a nullable VAT
 * code picker, the effective posting-account panel, and — on the edit
 * screen — a PREVIEW calculation block. The preview mounts the shared
 * document-charges panel fed by two editable sample lines managed here;
 * its values are never persisted (future document features mount the same
 * panel on entered orders with real lines) but they exercise the real
 * server calculation and override paths end to end.
 */
export function ChargeFormPage({
  chargeId,
  canEdit,
  canViewVatCodes,
  canEditPostingAccount = false,
  canOverrideCharges = false,
}: ChargeFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = chargeId !== undefined;
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [sampleLines, setSampleLines] = useState<SampleLine[]>([
    { productId: "", quantityStock: "" },
    { productId: "", quantityStock: "" },
  ]);
  const [samplePickerLine, setSamplePickerLine] = useState<number | null>(null);
  const [previewDate, setPreviewDate] = useState(todayISODate());
  const [previewCharges, setPreviewCharges] = useState<DocumentChargeSnapshot[]>([]);

  const definitionQuery = useQuery({
    ...chargeDefinitionQueryOptions(chargeId ?? ""),
    enabled: editing,
  });
  const productsQuery = useQuery({
    ...productsQueryOptions({ pageSize: 100 }),
    enabled: editing,
  });

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    control,
    formState: { errors, isDirty },
  } = useForm<ChargeFormValues>({
    resolver: zodResolver(chargeDefinitionSchema),
    defaultValues: EMPTY_VALUES,
  });

  const side = useWatch({ control, name: "side" });
  const appliesPer = useWatch({ control, name: "appliesPer" });
  const accountRole = useWatch({ control, name: "accountRole" });
  const vatCodeId = useWatch({ control, name: "vatCodeId" });
  const isActive = useWatch({ control, name: "isActive" });
  const definition = definitionQuery.data?.data;

  useEffect(() => {
    if (!definition) {
      return;
    }
    reset(toFormValues(definition));
  }, [definition, reset]);

  const [previewChargeId, setPreviewChargeId] = useState(chargeId);
  if (previewChargeId !== chargeId) {
    setPreviewChargeId(chargeId);
    setPreviewCharges([]);
  }

  const handleSideChange = (nextSide: ChargeSide) => {
    setValue("side", nextSide, { shouldValidate: true });
    const applies = APPLIES_PER_BY_SIDE[nextSide];
    if (!applies.includes(appliesPer as ChargeAppliesPer)) {
      setValue("appliesPer", applies[0], { shouldValidate: true });
    }
    const roles = ACCOUNT_ROLES_BY_SIDE[nextSide];
    if (!roles.includes(accountRole as ChargeAccountRole)) {
      setValue("accountRole", roles[0], { shouldValidate: true });
    }
  };

  const save = useMutation({
    mutationFn: async (values: ChargeFormValues) => {
      const payload = {
        description: values.description.trim() || null,
        side: values.side,
        basis: values.basis,
        applies_per: values.appliesPer,
        rate: values.rate.trim(),
        vat_code_id: values.vatCodeId || null,
        account_role: values.accountRole,
        valid_from: values.validFrom || null,
        valid_to: values.validTo || null,
        is_active: values.isActive,
      };
      if (editing && chargeId) {
        return updateChargeDefinitionAndInvalidate(
          queryClient,
          chargeId,
          payload,
          definitionQuery.data?.etag ?? null,
        );
      }
      return createChargeDefinitionAndInvalidate(queryClient, {
        code: values.code.trim().toUpperCase(),
        ...payload,
      });
    },
    onSuccess: (saved) => {
      showToast(editing ? t("charges.charge-definition-updated", "Charge definition updated.") : t("charges.charge-definition-created", "Charge definition created."));
      if (editing) {
        reset(toFormValues(saved));
        void definitionQuery.refetch();
      } else {
        void navigate({
          to: "/finance/charges/$chargeId",
          params: { chargeId: saved.id },
        });
      }
    },
    onError: (error) => {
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
              "charges.the-charge-definition-changed-since-this-form",
              "The charge definition changed since this form was loaded.",
            ),
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, t(
          "charges.the-charge-definition-could-not-be-saved",
          "The charge definition could not be saved.",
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
    const result = await definitionQuery.refetch();
    if (result.data) {
      reset(toFormValues(result.data.data));
      setConflictError(null);
      setFormError(null);
    }
  };

  const title = editing
    ? (definition?.code ?? t("charges.edit-charge", "Edit charge"))
    : t("charges.new-charge", "New charge");
  const subtitle = editing
    ? `${definition?.description ?? t("charges.charge-master", "Charge master")} · ${sentenceCase(definition?.side) ?? ""} · ${sentenceCase(definition?.basis) ?? ""}`
    : t(
      "charges.create-a-charge-definition-for-documents",
      "Create a charge definition for documents",
    );

  const sharedLines: SharedChargeLine[] = sampleLines.map((line) => ({
    productId: line.productId,
    quantityStock: line.quantityStock,
  }));

  const productById = new Map(
    (productsQuery.data?.data ?? []).map((row) => [row.id, row]),
  );
  const sampleProductDisplay = (line: SampleLine): string => {
    const product = productById.get(line.productId);
    if (product) {
      return `${product.sku} · ${product.description}`;
    }
    return line.productId && productsQuery.isPending ? t("common.loading-2", "Loading…") : "";
  };

  if (editing && definitionQuery.isPending) {
    return (
      <>
        <PageHeader
          title={t("charges.edit-charge", "Edit charge")}
          subtitle={t("charges.loading-charge-definition", "Loading charge definition")}
          breadcrumbs={[
            { label: t("charges.finance", "Finance") },
            { label: t("common.charges", "Charges"), to: "/finance/charges" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("charges.loading-charge-definition", "Loading charge definition")}</strong>
          {t("charges.reading-the-charge-definition-master", "Reading the charge definition master.")}
        </div>
      </>
    );
  }

  if (editing && definitionQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("charges.edit-charge", "Edit charge")}
          subtitle={t(
            "charges.the-charge-definition-could-not-be-loaded",
            "The charge definition could not be loaded",
          )}
          breadcrumbs={[
            { label: t("charges.finance", "Finance") },
            { label: t("common.charges", "Charges"), to: "/finance/charges" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="charge-load-error">
          <PanelHead title={t("charges.charge-definition", "Charge definition")} id="charge-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                definitionQuery.error,
                t(
                  "charges.the-charge-definition-could-not-be-loaded-2",
                  "The charge definition could not be loaded.",
                ),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void definitionQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              <Link className="btn" to="/finance/charges">
                {t("charges.back-to-charges", "Back to charges")}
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
          { label: t("charges.finance", "Finance") },
          { label: t("common.charges", "Charges"), to: "/finance/charges" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/charges">
              {t("common.cancel", "Cancel")}
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="charge-form"
                disabled={save.isPending}
              >
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="charge-read-only">
                {t(
                  "charges.read-only-charges-definition-edit-required",
                  "Read only · charges:definition:edit required",
                )}
              </span>
            )}
          </>
        }
      />
      <form id="charge-form" onSubmit={onSubmit} noValidate>
        <div className="editor-layout">
          <div>
            {formError ? (
              <div className="error-state" role="alert">
                {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div className="error-state" role="alert" data-testid="charge-conflict">
                {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    {t("common.reload-record", "Reload record")}
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="charge-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="charge-identity">{t("common.identity", "Identity")}</h2>
                <span className="panel-meta">{t("charges.master-keys", "Master keys")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("common.code", "Code")}
                  htmlFor="charge-code"
                  required
                  hint={editing ? t("common.code-is-immutable", "Code is immutable") : t("charges.e-g-freight-in-handling", "e.g. FREIGHT-IN, HANDLING")}
                  error={errors.code?.message}
                >
                  <Input
                    id="charge-code"
                    autoComplete="off"
                    readOnly={editing}
                    disabled={!canEdit || editing}
                    {...register("code")}
                  />
                </Field>
                <Field
                  label={t("common.description", "Description")}
                  htmlFor="charge-description"
                  hint={t("charges.optional-shown-on-document-charges", "Optional · Shown on document charges")}
                  error={errors.description?.message}
                >
                  <Textarea
                    id="charge-description"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("description")}
                  />
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="charge-terms">
              <div className="form-section-head">
                <span className="ordinal">02</span>
                <h2 id="charge-terms">{t("charges.charge-terms", "Charge terms")}</h2>
                <span className="panel-meta">{t("charges.side-basis-rate", "Side · Basis · Rate")}</span>
              </div>
              <div className="form-grid">
                <Field
                  label={t("charges.side", "Side")}
                  htmlFor="charge-side"
                  required
                  error={errors.side?.message}
                >
                  <Select
                    id="charge-side"
                    disabled={!canEdit}
                    {...register("side", {
                      onChange: (event) =>
                        handleSideChange(event.target.value as ChargeSide),
                    })}
                  >
                    {CHARGE_SIDES.map((entry) => (
                      <option key={entry.value} value={entry.value}>
                        {entry.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t("common.basis", "Basis")}
                  htmlFor="charge-basis"
                  required
                  hint={t(
                    "charges.flat-uses-1-weight-and-volume-use",
                    "Flat uses 1 · Weight and volume use product measures",
                  )}
                  error={errors.basis?.message}
                >
                  <Select
                    id="charge-basis"
                    disabled={!canEdit}
                    {...register("basis")}
                  >
                    {CHARGE_BASES.map((entry) => (
                      <option key={entry.value} value={entry.value}>
                        {entry.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t("common.applies-per", "Applies per")}
                  htmlFor="charge-applies-per"
                  required
                  hint={
                    side === "SALES"
                      ? t("charges.sales-order-or-shipment", "Sales: order or shipment")
                      : t("charges.purchase-order-or-receipt", "Purchase: order or receipt")
                  }
                  error={errors.appliesPer?.message}
                >
                  <Select
                    id="charge-applies-per"
                    disabled={!canEdit}
                    {...register("appliesPer")}
                  >
                    {APPLIES_PER_BY_SIDE[side].map((value) => (
                      <option key={value} value={value}>
                        {sentenceCase(value)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t("charges.account-role", "Account role")}
                  htmlFor="charge-account-role"
                  required
                  hint={
                    side === "SALES"
                      ? t("charges.sales-charges-post-to-income", "Sales charges post to income")
                      : t(
                        "charges.purchase-charges-post-to-expense-never-stock",
                        "Purchase charges post to expense, never stock",
                      )
                  }
                  error={errors.accountRole?.message}
                >
                  <Select
                    id="charge-account-role"
                    disabled={!canEdit}
                    {...register("accountRole")}
                  >
                    {ACCOUNT_ROLES_BY_SIDE[side].map((value) => (
                      <option key={value} value={value}>
                        {sentenceCase(value)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t("common.rate", "Rate")}
                  htmlFor="charge-rate"
                  required
                  hint={t("charges.per-unit-of-basis-0-or-more", "Per unit of basis · 0 or more · Decimal")}
                  error={errors.rate?.message}
                >
                  <Input
                    id="charge-rate"
                    inputMode="decimal"
                    autoComplete="off"
                    disabled={!canEdit}
                    {...register("rate")}
                  />
                </Field>
              </div>
            </section>

            <section className="form-section" aria-labelledby="charge-vat-validity">
              <div className="form-section-head">
                <span className="ordinal">03</span>
                <h2 id="charge-vat-validity">{t("charges.vat-validity", "VAT & validity")}</h2>
                <span className="panel-meta">{t("charges.effective-dates", "Effective dates")}</span>
              </div>
              <div className="form-grid">
                <VatCodePicker
                  id="charge-vat-code"
                  label={t("common.vat-code", "VAT code")}
                  value={vatCodeId}
                  onChange={(id) =>
                    setValue("vatCodeId", id, { shouldValidate: true })
                  }
                  canViewVatCodes={canViewVatCodes}
                  disabled={!canEdit}
                  placeholder={t("common.no-vat-code", "No VAT code")}
                  hint={t(
                    "charges.optional-this-charge-carries-its-own-vat",
                    "Optional · This charge carries its own VAT",
                  )}
                  error={errors.vatCodeId?.message}
                  browseLabel={t("common.browse-vat-codes", "Browse VAT codes")}
                  testId="charge-vat-code-display"
                />
                <Field
                  label={t("common.valid-from", "Valid from")}
                  htmlFor="charge-valid-from"
                  hint={t("charges.leave-blank-for-open-start", "Leave blank for open start")}
                  error={errors.validFrom?.message}
                >
                  <Input
                    id="charge-valid-from"
                    type="date"
                    disabled={!canEdit}
                    {...register("validFrom")}
                  />
                </Field>
                <Field
                  label={t("common.valid-to", "Valid to")}
                  htmlFor="charge-valid-to"
                  hint={t("charges.leave-blank-for-open-end", "Leave blank for open end")}
                  error={errors.validTo?.message}
                >
                  <Input
                    id="charge-valid-to"
                    type="date"
                    disabled={!canEdit}
                    {...register("validTo")}
                  />
                </Field>
                <Field
                  label={t("common.active", "Active")}
                  htmlFor="charge-active"
                  hint={t(
                    "charges.inactive-definitions-cannot-be-added-to-documents",
                    "Inactive definitions cannot be added to documents",
                  )}
                >
                  <label className="check-control" htmlFor="charge-active">
                    <input
                      id="charge-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? t("common.on", "On") : t("common.off", "Off")}</span>
                  </label>
                </Field>
              </div>
            </section>

            <ChargeEffectivePanel
              definitionId={definition?.id ?? chargeId}
              accountRole={definition?.account_role ?? "SALES_REVENUE"}
              side={definition?.side ?? "SALES"}
              canEdit={canEditPostingAccount}
              ordinal="04"
            />

            {editing ? (
              <>
                <section className="form-section" aria-labelledby="charge-preview-lines">
                  <div className="form-section-head">
                    <span className="ordinal">05</span>
                    <h2 id="charge-preview-lines">{t("charges.preview-lines", "Preview lines")}</h2>
                    <span className="panel-meta">{t("charges.not-saved", "Not saved")}</span>
                  </div>
                  <div className="panel-body">
                    <p className="cell-sub">
                      {t(
                        "charges.sample-lines-for-the-calculation-preview-below",
                        "Sample lines for the calculation preview below. They are never saved; entered orders supply their own lines.",
                      )}
                    </p>
                  </div>
                  <div className="form-grid">
                    <Field
                      label={t("common.document-date", "Document date")}
                      htmlFor="charge-preview-date"
                      hint={t(
                        "charges.the-definition-must-be-effective-on-this",
                        "The definition must be effective on this date",
                      )}
                    >
                      <Input
                        id="charge-preview-date"
                        type="date"
                        value={previewDate}
                        onChange={(event) => setPreviewDate(event.target.value)}
                      />
                    </Field>
                    {sampleLines.map((line, index) => (
                      <LookupField
                        key={`sample-product-${index}`}
                        id={`charge-preview-product-${index + 1}`}
                        label={t("charges.line-index-product", "Line {index} product", { index: index + 1 })}
                        value={sampleProductDisplay(line)}
                        placeholder={t("common.open-the-record-picker", "Open the record picker")}
                        hint={t(
                          "charges.stock-lines-only-feed-weight-volume-bases",
                          "Stock lines only feed weight / volume bases",
                        )}
                        onBrowse={() => setSamplePickerLine(index)}
                        onClear={
                          line.productId
                            ? () =>
                                setSampleLines((rows) =>
                                  rows.map((row, rowIndex) =>
                                    rowIndex === index
                                      ? { ...row, productId: "" }
                                      : row,
                                  ),
                                )
                            : undefined
                        }
                        browseLabel={t("charges.browse-line-index-product", "Browse line {index} product", { index: index + 1 })}
                        testId={`charge-preview-product-${index + 1}-display`}
                      />
                    ))}
                    {sampleLines.map((line, index) => (
                      <Field
                        key={`sample-qty-${index}`}
                        label={t("charges.line-index-qty-stock", "Line {index} qty, stock", { index: index + 1 })}
                        htmlFor={`charge-preview-qty-${index + 1}`}
                        hint={t("charges.stock-converted-quantity", "Stock-converted quantity")}
                      >
                        <Input
                          id={`charge-preview-qty-${index + 1}`}
                          inputMode="decimal"
                          autoComplete="off"
                          value={line.quantityStock}
                          data-testid={`charge-preview-qty-${index + 1}`}
                          onChange={(event) =>
                            setSampleLines((rows) =>
                              rows.map((row, rowIndex) =>
                                rowIndex === index
                                  ? { ...row, quantityStock: event.target.value }
                                  : row,
                              ),
                            )
                          }
                        />
                      </Field>
                    ))}
                  </div>
                </section>

                <SharedChargesPanel
                  side={definition?.side ?? "SALES"}
                  lines={sharedLines}
                  documentDate={previewDate || null}
                  value={previewCharges}
                  onChange={setPreviewCharges}
                  canEdit
                  canOverride={canOverrideCharges}
                  ordinal="06"
                  title={t("charges.preview-calculation", "Preview calculation")}
                />
              </>
            ) : (
              <section className="form-section" aria-labelledby="charge-preview">
                <div className="form-section-head">
                  <span className="ordinal">05</span>
                  <h2 id="charge-preview">{t("charges.preview-calculation", "Preview calculation")}</h2>
                  <span className="panel-meta">{t("charges.not-saved", "Not saved")}</span>
                </div>
                <div className="panel-body">
                  <div className="empty-state">
                    <strong>{t("charges.save-first", "Save first")}</strong>
                    {t(
                      "charges.the-calculation-preview-becomes-available-once-this",
                      "The calculation preview becomes available once this charge definition exists.",
                    )}
                  </div>
                </div>
              </section>
            )}
          </div>

          <aside className="rail" aria-label={t("charges.charge-definition-record-rail", "Charge definition record rail")}>
            <Panel aria-labelledby="charge-status-title">
              <PanelHead title={t("common.status", "Status")} id="charge-status-title" meta={t("common.charges", "Charges")} />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? t("common.active", "Active") : t("common.inactive", "Inactive")}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>{t("charges.side", "Side")}</dt>
                    <dd>{sentenceCase(definition?.side ?? side)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.basis", "Basis")}</dt>
                    <dd>{sentenceCase(definition?.basis) ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.applies-per", "Applies per")}</dt>
                    <dd>{sentenceCase(definition?.applies_per) ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("charges.account-role", "Account role")}</dt>
                    <dd>{sentenceCase(definition?.account_role) ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.valid-from", "Valid from")}</dt>
                    <dd>{formatDate(definition?.valid_from)}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.valid-to", "Valid to")}</dt>
                    <dd>{definition?.valid_to ? formatDate(definition.valid_to) : t("common.open", "Open")}</dd>
                  </div>
                  <div className="kv">
                    <dt>{t("common.version", "Version")}</dt>
                    <dd>{String(definition?.version ?? 0).padStart(2, "0")}</dd>
                  </div>
                </dl>
              </PanelBody>
            </Panel>
          </aside>
        </div>
      </form>

      <EntityPicker
        open={samplePickerLine !== null}
        title={t("common.select-product", "Select product")}
        searchLabel={t("common.search-products", "Search products")}
        searchPlaceholder={t("common.search-sku-or-description", "Search SKU or description")}
        caption={t(
          "charges.products-that-can-feed-a-preview-calculation",
          "Products that can feed a preview calculation line.",
        )}
        records={productsQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? t(
              "charges.the-product-catalogue-could-not-be-loaded",
              "The product catalogue could not be loaded.",
            )
            : undefined
        }
        addedKeys={
          samplePickerLine !== null
            ? [sampleLines[samplePickerLine]?.productId ?? ""].filter(Boolean)
            : []
        }
        emptyMessage={t("common.no-matches", "No matches")}
        onSelect={(row) => {
          if (samplePickerLine !== null) {
            setSampleLines((rows) =>
              rows.map((entry, index) =>
                index === samplePickerLine
                  ? { ...entry, productId: row.id }
                  : entry,
              ),
            );
          }
        }}
        onClose={() => setSamplePickerLine(null)}
      />
    </>
  );
}
