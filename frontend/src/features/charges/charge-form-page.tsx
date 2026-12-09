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
    header: "SKU",
    render: (row) => <span className="sku">{row.sku}</span>,
  },
  { key: "description", header: "PRODUCT", render: (row) => row.description },
  { key: "status", header: "STATUS", render: (row) => (row.is_active ? "ACTIVE" : "INACTIVE") },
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
      showToast(editing ? "CHARGE DEFINITION UPDATED." : "CHARGE DEFINITION CREATED.");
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
          const message = apiErrorMessage(error, "THE CODE ALREADY EXISTS.");
          setError("code", { type: "server", message });
          setFormError(message);
          return;
        }
        setConflictError(
          apiErrorMessage(
            error,
            "THE CHARGE DEFINITION CHANGED SINCE THIS FORM WAS LOADED.",
          ),
        );
        return;
      }
      setFormError(
        apiErrorMessage(error, "THE CHARGE DEFINITION COULD NOT BE SAVED."),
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
    ? (definition?.code ?? "EDIT CHARGE")
    : "NEW CHARGE";
  const subtitle = editing
    ? `${definition?.description ?? "CHARGE MASTER"} · ${definition?.side ?? ""} · ${definition?.basis ?? ""}`
    : "CREATE A CHARGE DEFINITION FOR DOCUMENTS";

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
    return line.productId && productsQuery.isPending ? "LOADING ..." : "";
  };

  if (editing && definitionQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT CHARGE"
          subtitle="LOADING CHARGE DEFINITION"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "CHARGES", to: "/finance/charges" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING CHARGE DEFINITION</strong>
          READING THE CHARGE DEFINITION MASTER.
        </div>
      </>
    );
  }

  if (editing && definitionQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT CHARGE"
          subtitle="THE CHARGE DEFINITION COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "CHARGES", to: "/finance/charges" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="charge-load-error">
          <PanelHead title="CHARGE DEFINITION" id="charge-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                definitionQuery.error,
                "THE CHARGE DEFINITION COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void definitionQuery.refetch()}>
                [ RETRY ]
              </Button>
              <Link className="btn" to="/finance/charges">
                [ BACK TO CHARGES ]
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
          { label: "FINANCE" },
          { label: "CHARGES", to: "/finance/charges" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/charges">
              [ CANCEL ]
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                type="submit"
                form="charge-form"
                disabled={save.isPending}
              >
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="charge-read-only">
                READ ONLY · charges:definition:edit REQUIRED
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
                [!] {formError}
              </div>
            ) : null}
            {conflictError ? (
              <div className="error-state" role="alert" data-testid="charge-conflict">
                [!] {conflictError}
                <div className="form-actions">
                  <Button onClick={() => void reloadRecord()}>
                    [ RELOAD RECORD ]
                  </Button>
                </div>
              </div>
            ) : null}

            <section className="form-section" aria-labelledby="charge-identity">
              <div className="form-section-head">
                <span className="ordinal">01</span>
                <h2 id="charge-identity">IDENTITY</h2>
                <span className="panel-meta">MASTER KEYS</span>
              </div>
              <div className="form-grid">
                <Field
                  label="CODE"
                  htmlFor="charge-code"
                  required
                  hint={editing ? "CODE IS IMMUTABLE" : "E.G. FREIGHT-IN, HANDLING"}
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
                  label="DESCRIPTION"
                  htmlFor="charge-description"
                  hint="OPTIONAL · SHOWN ON DOCUMENT CHARGES"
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
                <h2 id="charge-terms">CHARGE TERMS</h2>
                <span className="panel-meta">SIDE · BASIS · RATE</span>
              </div>
              <div className="form-grid">
                <Field
                  label="SIDE"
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
                  label="BASIS"
                  htmlFor="charge-basis"
                  required
                  hint="FLAT USES 1 · WEIGHT AND VOLUME USE PRODUCT MEASURES"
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
                  label="APPLIES PER"
                  htmlFor="charge-applies-per"
                  required
                  hint={
                    side === "SALES"
                      ? "SALES: ORDER OR SHIPMENT"
                      : "PURCHASE: ORDER OR RECEIPT"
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
                        {value}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="ACCOUNT ROLE"
                  htmlFor="charge-account-role"
                  required
                  hint={
                    side === "SALES"
                      ? "SALES CHARGES POST TO INCOME"
                      : "PURCHASE CHARGES POST TO EXPENSE, NEVER STOCK"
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
                        {value}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="RATE"
                  htmlFor="charge-rate"
                  required
                  hint="PER UNIT OF BASIS · 0 OR MORE · DECIMAL"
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
                <h2 id="charge-vat-validity">VAT &amp; VALIDITY</h2>
                <span className="panel-meta">EFFECTIVE DATES</span>
              </div>
              <div className="form-grid">
                <VatCodePicker
                  id="charge-vat-code"
                  label="VAT CODE"
                  value={vatCodeId}
                  onChange={(id) =>
                    setValue("vatCodeId", id, { shouldValidate: true })
                  }
                  canViewVatCodes={canViewVatCodes}
                  disabled={!canEdit}
                  placeholder="NO VAT CODE"
                  hint="OPTIONAL · THIS CHARGE CARRIES ITS OWN VAT"
                  error={errors.vatCodeId?.message}
                  browseLabel="Browse VAT codes"
                  testId="charge-vat-code-display"
                />
                <Field
                  label="VALID FROM"
                  htmlFor="charge-valid-from"
                  hint="LEAVE BLANK FOR OPEN START"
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
                  label="VALID TO"
                  htmlFor="charge-valid-to"
                  hint="LEAVE BLANK FOR OPEN END"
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
                  label="ACTIVE"
                  htmlFor="charge-active"
                  hint="INACTIVE DEFINITIONS CANNOT BE ADDED TO DOCUMENTS"
                >
                  <label className="check-control" htmlFor="charge-active">
                    <input
                      id="charge-active"
                      type="checkbox"
                      disabled={!canEdit}
                      {...register("isActive")}
                    />
                    <span>{isActive ? "ON" : "OFF"}</span>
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
                    <h2 id="charge-preview-lines">PREVIEW LINES</h2>
                    <span className="panel-meta">NOT SAVED</span>
                  </div>
                  <div className="panel-body">
                    <p className="cell-sub">
                      SAMPLE LINES FOR THE CALCULATION PREVIEW BELOW. THEY ARE
                      NEVER SAVED; ENTERED ORDERS SUPPLY THEIR OWN LINES.
                    </p>
                  </div>
                  <div className="form-grid">
                    <Field
                      label="DOCUMENT DATE"
                      htmlFor="charge-preview-date"
                      hint="THE DEFINITION MUST BE EFFECTIVE ON THIS DATE"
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
                        label={`LINE ${index + 1} PRODUCT`}
                        value={sampleProductDisplay(line)}
                        placeholder="OPEN THE RECORD PICKER"
                        hint="STOCK LINES ONLY FEED WEIGHT / VOLUME BASES"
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
                        browseLabel={`Browse line ${index + 1} product`}
                        testId={`charge-preview-product-${index + 1}-display`}
                      />
                    ))}
                    {sampleLines.map((line, index) => (
                      <Field
                        key={`sample-qty-${index}`}
                        label={`LINE ${index + 1} QTY (STOCK)`}
                        htmlFor={`charge-preview-qty-${index + 1}`}
                        hint="STOCK-CONVERTED QUANTITY"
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
                  title="PREVIEW CALCULATION"
                />
              </>
            ) : (
              <section className="form-section" aria-labelledby="charge-preview">
                <div className="form-section-head">
                  <span className="ordinal">05</span>
                  <h2 id="charge-preview">PREVIEW CALCULATION</h2>
                  <span className="panel-meta">NOT SAVED</span>
                </div>
                <div className="panel-body">
                  <div className="empty-state">
                    <strong>SAVE FIRST</strong>
                    THE CALCULATION PREVIEW BECOMES AVAILABLE ONCE THIS CHARGE
                    DEFINITION EXISTS.
                  </div>
                </div>
              </section>
            )}
          </div>

          <aside className="rail" aria-label="Charge definition record rail">
            <Panel aria-labelledby="charge-status-title">
              <PanelHead title="STATUS" id="charge-status-title" meta="CHARGES" />
              <PanelBody>
                <p className="rail-status">
                  <StatusPill tone={isActive ? "default" : "muted"}>
                    {isActive ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
                <dl>
                  <div className="kv">
                    <dt>SIDE</dt>
                    <dd>{definition?.side ?? side}</dd>
                  </div>
                  <div className="kv">
                    <dt>BASIS</dt>
                    <dd>{definition?.basis ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>APPLIES PER</dt>
                    <dd>{definition?.applies_per ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>ACCOUNT ROLE</dt>
                    <dd>{definition?.account_role ?? "—"}</dd>
                  </div>
                  <div className="kv">
                    <dt>VALID FROM</dt>
                    <dd>{formatDate(definition?.valid_from)}</dd>
                  </div>
                  <div className="kv">
                    <dt>VALID TO</dt>
                    <dd>{definition?.valid_to ? formatDate(definition.valid_to) : "OPEN"}</dd>
                  </div>
                  <div className="kv">
                    <dt>VERSION</dt>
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
        title="SELECT PRODUCT"
        searchLabel="Search products"
        searchPlaceholder="SEARCH SKU OR DESCRIPTION"
        caption="Products that can feed a preview calculation line."
        records={productsQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.sku} ${row.description}`}
        columns={productPickerColumns}
        loading={productsQuery.isPending}
        error={
          productsQuery.isError
            ? "THE PRODUCT CATALOGUE COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={
          samplePickerLine !== null
            ? [sampleLines[samplePickerLine]?.productId ?? ""].filter(Boolean)
            : []
        }
        emptyMessage="NO MATCHES"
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
