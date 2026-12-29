import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { formatMoneyGBP, sumDecimalStrings } from "@/features/ledger/format";
import { vatCodesQueryOptions } from "@/features/ledger/queries";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";
import {
  calculateCharge,
  type ChargeDefinitionOut,
  type DocumentChargeSnapshot,
} from "./api";
import { trimDecimalZeros } from "./constants";
import { chargeDefinitionsQueryOptions } from "./queries";

export interface SharedChargeLine {
  productId: string;
  quantityStock: string;
  isStock?: boolean;
}

export interface SharedChargesPanelProps {
  side: string;
  lines: SharedChargeLine[];
  documentDate?: string | null;
  fulfilledQuantities?: Record<string, string>;
  value: DocumentChargeSnapshot[];
  onChange: (next: DocumentChargeSnapshot[]) => void;
  canEdit: boolean;
  /** charges:override; gates the OVERRIDE action. */
  canOverride: boolean;
  ordinal?: string;
  title?: string;
}

const definitionPickerColumns: EntityPickerColumn<ChargeDefinitionOut>[] = [
  {
    key: "code",
    header: t("common.code", "Code"),
    render: (row) => <span className="sku">{row.code}</span>,
  },
  {
    key: "description",
    header: t("common.description", "Description"),
    render: (row) => row.description ?? "—",
  },
  { key: "basis", header: t("common.basis", "Basis"), render: (row) => sentenceCase(row.basis) },
  { key: "appliesPer", header: t("common.applies-per", "Applies per"), render: (row) => sentenceCase(row.applies_per) },
  {
    key: "rate",
    header: t("common.rate", "Rate"),
    numeric: true,
    render: (row) => trimDecimalZeros(row.rate),
  },
];

const AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/;

/**
 * The shared document-charges panel (06C, X-28): entered orders mount
 * this on their forms with the document's stock lines. ADD CHARGE picks an
 * active, effective definition for the document side and calls the
 * server-authoritative calculate endpoint — this component never computes
 * a charge amount itself, it only formats what the server returned.
 * OVERRIDE (charges:override) stores an amount plus a mandatory reason on
 * the snapshot; REMOVE drops the row. ORDER-per charges carry a
 * BILLED ONCE hint (display only; billing-once is enforced at invoicing).
 */
export function SharedChargesPanel({
  side,
  lines,
  documentDate,
  fulfilledQuantities,
  value,
  onChange,
  canEdit,
  canOverride,
  ordinal,
  title = t("charges.document-charges", "Document charges"),
}: SharedChargesPanelProps) {
  const { showToast } = useToast();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [overrideIndex, setOverrideIndex] = useState<number | null>(null);
  const [overrideAmount, setOverrideAmount] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideError, setOverrideError] = useState<string | null>(null);

  const definitionsQuery = useQuery({
    ...chargeDefinitionsQueryOptions({ side, isActive: true, pageSize: 100 }),
    enabled: canEdit,
  });
  // VAT codes only label the snapshotted VAT on each row; a failed lookup
  // (e.g. no accounting:vat:view) degrades to showing the rate alone.
  const vatCodesQuery = useQuery(vatCodesQueryOptions());
  const vatCodeById = useMemo(
    () =>
      new Map(
        (vatCodesQuery.data?.data ?? []).map((row) => [row.id, row.code]),
      ),
    [vatCodesQuery.data?.data],
  );

  const calculate = useMutation({
    mutationFn: (definition: ChargeDefinitionOut) =>
      calculateCharge({
        definition_id: definition.id,
        document_date: documentDate || undefined,
        lines: lines
          .filter((line) => line.productId)
          .map((line) => ({
            product_id: line.productId,
            quantity_stock: line.quantityStock.trim() || "0",
            ...(line.isStock !== undefined ? { is_stock: line.isStock } : {}),
          })),
        fulfilled_quantities: fulfilledQuantities,
      }),
    onSuccess: (result, definition) => {
      const snapshot: DocumentChargeSnapshot = {
        charge_definition_id: definition.id,
        definition_code: definition.code,
        definition_name: definition.description,
        side: definition.side,
        basis: definition.basis,
        applies_per: definition.applies_per,
        rate: String(definition.rate),
        basis_quantity: String(result.basis_quantity),
        amount: String(result.amount),
        vat_code_id: result.vat_code_id ?? definition.vat_code_id ?? null,
        vat_rate_pct:
          result.vat_rate_pct !== null && result.vat_rate_pct !== undefined
            ? String(result.vat_rate_pct)
            : null,
        account_role: definition.account_role,
        account_id: result.account_id ?? null,
        account_code: result.account_code ?? null,
        account_name: result.account_name ?? null,
        override_amount: null,
        override_reason: null,
        is_overridden: false,
      };
      onChange([...value, snapshot]);
      setPanelError(null);
      showToast(t("charges.charge-added", "Charge added."));
    },
    onError: (error) => {
      setPanelError(
        apiErrorMessage(error, t("charges.the-charge-could-not-be-calculated", "The charge could not be calculated.")),
      );
    },
  });

  const effectiveAmount = (row: DocumentChargeSnapshot): string =>
    row.override_amount ?? row.amount;

  const columns: DataTableColumn<DocumentChargeSnapshot>[] = [
    {
      key: "charge",
      header: t("common.charge", "Charge"),
      render: (row) => (
        <span>
          <span className="sku">{row.definition_code}</span>
          {row.definition_name ? ` · ${row.definition_name}` : ""}
          {row.applies_per === "ORDER" ? (
            <span className="cell-sub" data-testid="charge-billed-once">
              {" "}
              {t("charges.billed-once", "billed once")}
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: "basisQuantity",
      header: t("common.basis-qty", "Basis qty"),
      numeric: true,
      render: (row) => trimDecimalZeros(row.basis_quantity),
    },
    {
      key: "rate",
      header: t("common.rate", "Rate"),
      numeric: true,
      render: (row) => trimDecimalZeros(row.rate),
    },
    {
      key: "amount",
      header: t("common.amount", "Amount"),
      numeric: true,
      render: (row) => (
        <span>
          {formatMoneyGBP(effectiveAmount(row))}
          {row.is_overridden ? (
            <span className="cell-sub" data-testid="charge-overridden">
              {" "}
              {t("charges.overridden", "overridden")}
            </span>
          ) : null}
          {row.override_reason ? (
            <span className="cell-sub"> · {row.override_reason}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: "vat",
      header: t("common.vat", "VAT"),
      render: (row) => {
        const code = row.vat_code_id ? vatCodeById.get(row.vat_code_id) : undefined;
        const rate =
          row.vat_rate_pct !== null && row.vat_rate_pct !== undefined
            ? `${trimDecimalZeros(row.vat_rate_pct)}%`
            : null;
        if (code && rate) {
          return `${code} ${rate}`;
        }
        return rate ?? "—";
      },
    },
    {
      key: "account",
      header: t("common.account", "Account"),
      render: (row) =>
        row.account_code
          ? `${row.account_code} — ${row.account_name ?? ""}`
          : t("common.not-set", "Not set"),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row, index) => (
        <span className="row-actions">
          {canOverride ? (
            row.is_overridden ? (
              <button
                type="button"
                className="row-action"
                onClick={() => {
                  const next = value.map((entry, entryIndex) =>
                    entryIndex === index
                      ? {
                          ...entry,
                          override_amount: null,
                          override_reason: null,
                          is_overridden: false,
                        }
                      : entry,
                  );
                  onChange(next);
                }}
              >
                {t("common.action-reset", "Reset")}
              </button>
            ) : (
              <button
                type="button"
                className="row-action"
                data-testid={`charge-override-${row.definition_code}`}
                onClick={() => {
                  setOverrideIndex(index);
                  setOverrideAmount(row.amount);
                  setOverrideReason("");
                  setOverrideError(null);
                }}
              >
                {t("charges.action-override", "Override")}
              </button>
            )
          ) : null}
          {canEdit ? (
            <button
              type="button"
              className="row-action"
              data-testid={`charge-remove-${row.definition_code}`}
              onClick={() =>
                onChange(value.filter((_, entryIndex) => entryIndex !== index))
              }
            >
              {t("common.action-remove", "Remove")}
            </button>
          ) : null}
        </span>
      ),
    },
  ];

  const totalNet = sumDecimalStrings(value.map(effectiveAmount));
  const overrideTarget =
    overrideIndex !== null ? value[overrideIndex] : undefined;
  const overrideReasonValid = overrideReason.trim().length > 0;
  const overrideAmountValid = AMOUNT_PATTERN.test(overrideAmount.trim());
  const overrideCanConfirm =
    overrideReasonValid &&
    overrideAmountValid &&
    overrideReason.trim().length <= 255;

  const confirmOverride = () => {
    if (overrideIndex === null || !overrideTarget) {
      return;
    }
    if (!overrideReasonValid) {
      setOverrideError(t("common.a-reason-is-required", "A reason is required."));
      return;
    }
    if (!overrideAmountValid) {
      setOverrideError(t("charges.amount-must-be-0-or-more-at", "Amount must be 0 or more, at most 2 decimal places."));
      return;
    }
    const next = value.map((entry, index) =>
      index === overrideIndex
        ? {
            ...entry,
            override_amount: overrideAmount.trim(),
            override_reason: overrideReason.trim(),
            is_overridden: true,
          }
        : entry,
    );
    onChange(next);
    setOverrideIndex(null);
    showToast(t("charges.charge-overridden", "Charge overridden."));
  };

  return (
    <section
      className="form-section"
      aria-labelledby="document-charges-title"
      data-testid="document-charges-panel"
    >
      <div className="form-section-head">
        {ordinal ? <span className="ordinal">{ordinal}</span> : null}
        <h2 id="document-charges-title">{title}</h2>
        <span className="panel-meta">{t("charges.side-charges", "{side} charges", { side: sentenceCase(side) })}</span>
      </div>
      {panelError ? (
        <div className="panel-body">
          <div className="error-state" role="alert" data-testid="charges-panel-error">
            {panelError}
          </div>
        </div>
      ) : null}
      <DataTable
        columns={columns}
        rows={value}
        getRowKey={(row) => row.charge_definition_id}
        caption={t(
          "charges.document-charges-with-basis-quantity-rate-amount",
          "Document charges with basis quantity, rate, amount, VAT and posting account, calculated by the server.",
        )}
        emptyTitle={t("common.no-charges", "No charges")}
        emptyMessage={t(
          "charges.add-a-charge-definition-to-calculate-a",
          "Add a charge definition to calculate a document charge.",
        )}
      />
      <div className="panel-foot">
        <span>{t("charges.count-charges", "{count} charges", { count: value.length })}</span>
        <span data-testid="charges-panel-total">
          {t("charges.total-net-total-net", "Total net {totalNet}", { totalNet: formatMoneyGBP(totalNet) })}
        </span>
        {canEdit ? (
          <Button
            type="button"
            disabled={calculate.isPending}
            onClick={() => {
              setPanelError(null);
              setPickerOpen(true);
            }}
          >
            {calculate.isPending ? t("charges.action-calculating", "Calculating…") : t("charges.add-charge", "Add charge")}
          </Button>
        ) : null}
      </div>

      <EntityPicker
        open={pickerOpen}
        title={t("charges.select-charge-definition", "Select charge definition")}
        searchLabel={t("charges.search-charge-definitions", "Search charge definitions")}
        searchPlaceholder={t("charges.search-code-or-description", "Search code or description")}
        caption={t(
          "charges.active-side-charge-definitions-that-are-effective",
          "Active {side} charge definitions that are effective on the document date.",
          { side },
        )}
        records={definitionsQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) =>
          `${row.code} ${row.description ?? ""} ${row.basis} ${row.applies_per}`
        }
        columns={definitionPickerColumns}
        loading={definitionsQuery.isPending}
        error={
          definitionsQuery.isError
            ? t(
              "charges.the-charge-definitions-could-not-be-loaded",
              "The charge definitions could not be loaded.",
            )
            : undefined
        }
        addedKeys={value.map((row) => row.charge_definition_id)}
        emptyMessage={t("charges.no-active-charge-definitions", "No active charge definitions")}
        onSelect={(row) => {
          if (
            value.some((entry) => entry.charge_definition_id === row.id)
          ) {
            setPanelError(t("charges.charge-already-added", "Charge already added."));
            return;
          }
          calculate.mutate(row);
        }}
        onClose={() => setPickerOpen(false)}
      />

      <Dialog
        open={overrideIndex !== null}
        onClose={() => setOverrideIndex(null)}
        aria-labelledby="charge-override-title"
        className="confirm-dialog"
      >
        {overrideIndex !== null && overrideTarget ? (
          <>
            <div className="dialog-head">
              <div className="dialog-head-main">
                <span className="dialog-eyebrow">{t("charges.amount-override", "Amount override")}</span>
                <h2 id="charge-override-title" className="dialog-title">
                  {t("charges.override-charge", "Override charge")}
                </h2>
                <p className="dialog-sub">
                  {overrideTarget.definition_code} · {t(
                    "charges.calculated-amount",
                    "Calculated {amount}",
                    { amount: formatMoneyGBP(overrideTarget.amount) },
                  )}
                </p>
              </div>
              <IconButton
                label={t("charges.close-override-dialog", "Close override dialog")}
                size="sm"
                onClick={() => setOverrideIndex(null)}
              >
                <X aria-hidden="true" />
              </IconButton>
            </div>
            <div className="dialog-body">
              {overrideError ? (
                <div className="error-state" role="alert">
                  {overrideError}
                </div>
              ) : null}
              <Field
                label={t("charges.override-amount", "Override amount")}
                htmlFor="charge-override-amount"
                required
                hint={t(
                  "charges.gbp-0-or-more-replaces-the-calculated",
                  "GBP · 0 or more · Replaces the calculated amount",
                )}
                error={
                  overrideAmountValid
                    ? undefined
                    : t("charges.amount-must-be-0-or-more-at", "Amount must be 0 or more, at most 2 decimal places.")
                }
              >
                <Input
                  id="charge-override-amount"
                  inputMode="decimal"
                  autoComplete="off"
                  value={overrideAmount}
                  onChange={(event) => setOverrideAmount(event.target.value)}
                />
              </Field>
              <Field
                label={t("common.reason", "Reason")}
                htmlFor="charge-override-reason"
                required
                hint={t("charges.required-stored-with-the-override", "Required · Stored with the override")}
                error={
                  overrideReasonValid
                    ? undefined
                    : t("common.a-reason-is-required", "A reason is required.")
                }
              >
                <Input
                  id="charge-override-reason"
                  autoComplete="off"
                  maxLength={255}
                  placeholder={t("charges.e-g-agreed-freight-with-carrier", "e.g. Agreed freight with carrier")}
                  value={overrideReason}
                  onChange={(event) => setOverrideReason(event.target.value)}
                />
              </Field>
            </div>
            <div className="dialog-foot">
              <Button onClick={() => setOverrideIndex(null)}>
                {t("common.action-cancel", "Cancel")}
              </Button>
              <Button
                variant="primary"
                disabled={!overrideCanConfirm}
                data-testid="charge-override-confirm"
                onClick={confirmOverride}
              >
                {t("charges.action-override", "Override")}
              </Button>
            </div>
          </>
        ) : null}
      </Dialog>
    </section>
  );
}
