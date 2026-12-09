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
    header: "CODE",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  {
    key: "description",
    header: "DESCRIPTION",
    render: (row) => row.description ?? "—",
  },
  { key: "basis", header: "BASIS", render: (row) => row.basis },
  { key: "appliesPer", header: "APPLIES PER", render: (row) => row.applies_per },
  {
    key: "rate",
    header: "RATE",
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
  title = "DOCUMENT CHARGES",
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
      showToast("CHARGE ADDED.");
    },
    onError: (error) => {
      setPanelError(
        apiErrorMessage(error, "THE CHARGE COULD NOT BE CALCULATED."),
      );
    },
  });

  const effectiveAmount = (row: DocumentChargeSnapshot): string =>
    row.override_amount ?? row.amount;

  const columns: DataTableColumn<DocumentChargeSnapshot>[] = [
    {
      key: "charge",
      header: "CHARGE",
      render: (row) => (
        <span>
          <span className="sku">{row.definition_code}</span>
          {row.definition_name ? ` · ${row.definition_name}` : ""}
          {row.applies_per === "ORDER" ? (
            <span className="cell-sub" data-testid="charge-billed-once">
              {" "}
              [ BILLED ONCE ]
            </span>
          ) : null}
        </span>
      ),
    },
    {
      key: "basisQuantity",
      header: "BASIS QTY",
      numeric: true,
      render: (row) => trimDecimalZeros(row.basis_quantity),
    },
    {
      key: "rate",
      header: "RATE",
      numeric: true,
      render: (row) => trimDecimalZeros(row.rate),
    },
    {
      key: "amount",
      header: "AMOUNT",
      numeric: true,
      render: (row) => (
        <span>
          {formatMoneyGBP(effectiveAmount(row))}
          {row.is_overridden ? (
            <span className="cell-sub" data-testid="charge-overridden">
              {" "}
              [ OVERRIDDEN ]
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
      header: "VAT",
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
      header: "ACCOUNT",
      render: (row) =>
        row.account_code
          ? `${row.account_code} — ${row.account_name ?? ""}`
          : "NOT SET",
    },
    {
      key: "actions",
      header: "ACTION",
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
                [ RESET ]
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
                [ OVERRIDE ]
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
              [ REMOVE ]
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
      setOverrideError("A REASON IS REQUIRED.");
      return;
    }
    if (!overrideAmountValid) {
      setOverrideError("AMOUNT MUST BE 0 OR MORE, AT MOST 2 DECIMAL PLACES.");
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
    showToast("CHARGE OVERRIDDEN.");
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
        <span className="panel-meta">{side} CHARGES</span>
      </div>
      {panelError ? (
        <div className="panel-body">
          <div className="error-state" role="alert" data-testid="charges-panel-error">
            [!] {panelError}
          </div>
        </div>
      ) : null}
      <DataTable
        columns={columns}
        rows={value}
        getRowKey={(row) => row.charge_definition_id}
        caption="Document charges with basis quantity, rate, amount, VAT and posting account, calculated by the server."
        emptyTitle="NO CHARGES"
        emptyMessage="ADD A CHARGE DEFINITION TO CALCULATE A DOCUMENT CHARGE."
      />
      <div className="panel-foot">
        <span>{value.length} CHARGES</span>
        <span data-testid="charges-panel-total">
          TOTAL NET {formatMoneyGBP(totalNet)}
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
            {calculate.isPending ? "[ CALCULATING ... ]" : "[ ADD CHARGE ]"}
          </Button>
        ) : null}
      </div>

      <EntityPicker
        open={pickerOpen}
        title="SELECT CHARGE DEFINITION"
        searchLabel="Search charge definitions"
        searchPlaceholder="SEARCH CODE OR DESCRIPTION"
        caption={`Active ${side} charge definitions that are effective on the document date.`}
        records={definitionsQuery.data?.data ?? []}
        getKey={(row) => row.id}
        getSearchText={(row) =>
          `${row.code} ${row.description ?? ""} ${row.basis} ${row.applies_per}`
        }
        columns={definitionPickerColumns}
        loading={definitionsQuery.isPending}
        error={
          definitionsQuery.isError
            ? "THE CHARGE DEFINITIONS COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={value.map((row) => row.charge_definition_id)}
        emptyMessage="NO ACTIVE CHARGE DEFINITIONS"
        onSelect={(row) => {
          if (
            value.some((entry) => entry.charge_definition_id === row.id)
          ) {
            setPanelError("CHARGE ALREADY ADDED.");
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
                <span className="dialog-eyebrow">AMOUNT OVERRIDE</span>
                <h2 id="charge-override-title" className="dialog-title">
                  OVERRIDE CHARGE
                </h2>
                <p className="dialog-sub">
                  {overrideTarget.definition_code} · CALCULATED{" "}
                  {formatMoneyGBP(overrideTarget.amount)}
                </p>
              </div>
              <IconButton
                label="Close override dialog"
                size="sm"
                onClick={() => setOverrideIndex(null)}
              >
                <X aria-hidden="true" />
              </IconButton>
            </div>
            <div className="dialog-body">
              {overrideError ? (
                <div className="error-state" role="alert">
                  [!] {overrideError}
                </div>
              ) : null}
              <Field
                label="OVERRIDE AMOUNT"
                htmlFor="charge-override-amount"
                required
                hint="GBP · 0 OR MORE · REPLACES THE CALCULATED AMOUNT"
                error={
                  overrideAmountValid
                    ? undefined
                    : "AMOUNT MUST BE 0 OR MORE, AT MOST 2 DECIMAL PLACES."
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
                label="REASON"
                htmlFor="charge-override-reason"
                required
                hint="REQUIRED · STORED WITH THE OVERRIDE"
                error={
                  overrideReasonValid
                    ? undefined
                    : "A REASON IS REQUIRED."
                }
              >
                <Input
                  id="charge-override-reason"
                  autoComplete="off"
                  maxLength={255}
                  placeholder="E.G. AGREED FREIGHT WITH CARRIER"
                  value={overrideReason}
                  onChange={(event) => setOverrideReason(event.target.value)}
                />
              </Field>
            </div>
            <div className="dialog-foot">
              <Button onClick={() => setOverrideIndex(null)}>
                [ CANCEL ]
              </Button>
              <Button
                variant="primary"
                disabled={!overrideCanConfirm}
                data-testid="charge-override-confirm"
                onClick={confirmOverride}
              >
                [ OVERRIDE ]
              </Button>
            </div>
          </>
        ) : null}
      </Dialog>
    </section>
  );
}
