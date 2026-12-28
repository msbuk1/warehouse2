import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { useToast } from "@/components/ui/toast";
import type {
  AccountOut,
  DeterminationRuleCreateInput,
  EffectiveAccountOut,
} from "@/features/ledger/api";
import {
  ROLE_METADATA,
  eligibleAccounts,
  type AccountRole,
  type DeterminationTransactionType,
} from "@/features/ledger/constants";
import { apiErrorMessage } from "@/features/ledger/errors";
import { allAccountsQueryOptions, createDeterminationRuleAndInvalidate } from "@/features/ledger/queries";
import { chargeSourceLabel, TRANSACTION_TYPE_BY_SIDE, type ChargeSide } from "./constants";
import { chargeEffectiveAccountQueryOptions } from "./queries";
import { plainCase, sentenceCase } from "@/lib/wording";

export interface ChargeEffectivePanelProps {
  /** The saved charge definition this panel resolves an account for. */
  definitionId?: string;
  /** The definition's saved account role (one row is shown). */
  accountRole: string;
  /** The definition's saved side, picking the invoice transaction type. */
  side: string;
  /** accounting:determination:edit; gates the CHANGE action. */
  canEdit?: boolean;
  /** Section ordinal in the host form, e.g. "04". */
  ordinal?: string;
}

const accountPickerColumns: EntityPickerColumn<AccountOut>[] = [
  {
    key: "code",
    header: "Code",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  { key: "name", header: "Name", render: (row) => row.name },
  { key: "type", header: "Type", render: (row) => sentenceCase(row.account_type) },
  {
    key: "control",
    header: "Control",
    render: (row) => (row.is_control ? "Yes" : "No"),
  },
];

interface EffectiveRow {
  role: string;
  result?: EffectiveAccountOut;
  error?: unknown;
  pending: boolean;
}

/**
 * The charge-definition effective-account panel (06C, GLD-03): the account
 * the definition's role resolves to through feature 06A with the
 * charge_definition dimension, shown as `code — name` plus its source, or
 * NOT SET. CHANGE (accounting:determination:edit) writes a determination
 * rule scoped to this definition under the side's invoice transaction type,
 * with the account picker filtered by the role metadata (PURCHASE_EXPENSE
 * and FREIGHT_IN are EXPENSE, SALES_REVENUE is REVENUE). A dedicated panel
 * rather than a PostingAccountsPanel variant, because resolution goes
 * through the charge-definitions effective-account endpoint.
 */
export function ChargeEffectivePanel({
  definitionId,
  accountRole,
  side,
  canEdit = false,
  ordinal,
}: ChargeEffectivePanelProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const effectiveQuery = useQuery(
    chargeEffectiveAccountQueryOptions(definitionId ?? "", Boolean(definitionId)),
  );
  const accountsQuery = useQuery({
    ...allAccountsQueryOptions({}),
    enabled: pickerOpen,
  });
  const pickerAccounts = useMemo(
    () => eligibleAccounts(accountsQuery.data?.data ?? [], accountRole),
    [accountsQuery.data?.data, accountRole],
  );
  const pickerMetadata = ROLE_METADATA[accountRole as AccountRole];

  const changeAccount = useMutation({
    mutationFn: (account: AccountOut) => {
      if (!definitionId) {
        throw new Error("No charge definition selected.");
      }
      const input: DeterminationRuleCreateInput = {
        transaction_type: (TRANSACTION_TYPE_BY_SIDE[side as ChargeSide] ??
          "GENERIC") as DeterminationTransactionType,
        role: accountRole as AccountRole,
        account_id: account.id,
        charge_definition_id: definitionId,
      };
      return createDeterminationRuleAndInvalidate(queryClient, input);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["charges", "effective-account"],
      });
      showToast("Posting account updated.");
      setPanelError(null);
      setSaved(true);
    },
    onError: (error) => {
      setPanelError(
        apiErrorMessage(error, "The posting account could not be saved."),
      );
      setSaved(false);
    },
  });

  const canChange = canEdit && Boolean(definitionId);
  const rows: EffectiveRow[] = [
    {
      role: accountRole,
      result: effectiveQuery.data,
      error: effectiveQuery.error,
      pending: effectiveQuery.isPending,
    },
  ];

  const columns: DataTableColumn<EffectiveRow>[] = [
    {
      key: "role",
      header: "Role",
      render: (row) => <span className="sku">{sentenceCase(row.role)}</span>,
    },
    {
      key: "account",
      header: "Effective account",
      render: (row) => {
        if (row.pending) {
          return "Loading…";
        }
        if (row.error) {
          return apiErrorMessage(
            row.error,
            "The effective account could not be loaded.",
          );
        }
        return row.result?.code
          ? `${row.result.code} — ${row.result.name ?? ""}`
          : "Not set";
      },
    },
    {
      key: "source",
      header: "Source",
      render: (row) => {
        if (row.pending || row.error) {
          return "—";
        }
        return chargeSourceLabel(row.result?.source);
      },
    },
    {
      key: "action",
      header: "Action",
      render: () =>
        canChange ? (
          <button
            type="button"
            className="row-action"
            disabled={changeAccount.isPending}
            onClick={() => {
              setPanelError(null);
              setSaved(false);
              setPickerOpen(true);
            }}
          >
            Change
          </button>
        ) : (
          "—"
        ),
    },
  ];

  return (
    <section
      className="form-section"
      aria-labelledby="charge-effective-title"
      data-testid="charge-effective-panel"
    >
      <div className="form-section-head">
        {ordinal ? <span className="ordinal">{ordinal}</span> : null}
        <h2 id="charge-effective-title">Posting account</h2>
        <span className="panel-meta">Charge definition</span>
      </div>
      {!definitionId ? (
        <div className="panel-body">
          <div className="empty-state">
            <strong>Save first</strong>
            The posting account becomes available once this charge definition
            exists.
          </div>
        </div>
      ) : (
        <>
          {panelError ? (
            <div className="panel-body">
              <div className="error-state" role="alert" data-testid="charge-effective-error">
                {panelError}
              </div>
            </div>
          ) : null}
          {changeAccount.isPending ? (
            <div className="panel-body">
              <p className="cell-sub">Saving…</p>
            </div>
          ) : null}
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.role}
            caption="Effective posting account and source for this charge definition's account role."
            emptyTitle="No posting account"
            emptyMessage="No role applies to this charge definition."
          />
          {!canEdit ? (
            <div className="panel-body">
              <p className="cell-sub">
                Read only · accounting:determination:edit required to change
                this account.
              </p>
            </div>
          ) : saved ? (
            <div className="panel-body">
              <p className="cell-sub" data-testid="charge-effective-saved">
                {sentenceCase(accountRole)} updated for this charge definition.
              </p>
            </div>
          ) : null}
        </>
      )}

      <EntityPicker
        open={pickerOpen}
        title={`Select ${plainCase(accountRole.replaceAll("_", " "), false)} account`}
        searchLabel="Search accounts"
        searchPlaceholder="Search code or name"
        caption={`Accounts eligible for the ${plainCase(accountRole.replaceAll("_", " "), false)} role${
          pickerMetadata
            ? ` (${pickerMetadata.accountTypes.map((type) => plainCase(type, false)).join(" or ")}, ${
                pickerMetadata.requiresControl ? "control" : "non-control"
              })`
            : ""
        }, active and not header accounts.`}
        records={pickerAccounts}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name} ${row.account_type}`}
        columns={accountPickerColumns}
        loading={accountsQuery.isPending}
        error={
          accountsQuery.isError
            ? "The chart of accounts could not be loaded."
            : undefined
        }
        addedKeys={
          effectiveQuery.data?.account_id
            ? [effectiveQuery.data.account_id]
            : []
        }
        emptyMessage="No eligible accounts"
        onSelect={(row) => {
          setPanelError(null);
          changeAccount.mutate(row);
        }}
        onClose={() => setPickerOpen(false)}
      />
    </section>
  );
}
