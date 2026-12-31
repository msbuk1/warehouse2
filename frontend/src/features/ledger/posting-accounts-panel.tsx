import { useId, useMemo, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { useToast } from "@/components/ui/toast";
import {
  createDeterminationRuleAndInvalidate,
  effectiveAccountQueryOptions,
  allAccountsQueryOptions,
} from "./queries";
import {
  POSTING_ACCOUNT_ROLES,
  ROLE_METADATA,
  eligibleAccounts,
  sourceLabel,
  type AccountRole,
} from "./constants";
import {
  type AccountOut,
  type DeterminationRuleCreateInput,
  type EffectiveAccountOut,
} from "./api";
import { apiErrorMessage } from "./errors";
import { t } from "@/lib/labels";
import { sentenceCase } from "@/lib/wording";

export type PostingAccountsKind =
  | "product"
  | "category"
  | "warehouse"
  | "supplier"
  | "customer"
  | "vatCode";

export interface PostingAccountsPanelProps {
  kind: PostingAccountsKind;
  /** The master record this panel is mounted on (edit screens). */
  recordId?: string;
  productId?: string;
  categoryCode?: string;
  warehouseId?: string;
  supplierId?: string;
  customerId?: string;
  vatCodeId?: string;
  /** Defaults to the roles applicable to the kind. */
  roles?: AccountRole[];
  /** accounting:determination:view (defaults to false: no fetch, scope hint). */
  canView?: boolean;
  /** accounting:determination:edit; gates the CHANGE action. */
  canEdit?: boolean;
  /** Section ordinal in the host form, e.g. "07". */
  ordinal?: string;
}

interface PostingRow {
  role: AccountRole;
  result?: EffectiveAccountOut;
  error?: unknown;
  pending: boolean;
}

const accountPickerColumns: EntityPickerColumn<AccountOut>[] = [
  {
    key: "code",
    header: t("common.code", "Code"),
    render: (row) => <span className="sku">{row.code}</span>,
  },
  { key: "name", header: t("common.name", "Name"), render: (row) => row.name },
  { key: "type", header: t("common.type", "Type"), render: (row) => sentenceCase(row.account_type) },
  {
    key: "control",
    header: t("ledger.control", "Control"),
    render: (row) => (row.is_control ? t("common.yes", "Yes") : t("common.no", "No")),
  },
];

/**
 * The master-record "Posting accounts" panel (GLD-03): one row per
 * applicable role showing the effective account (`code — name`) and where
 * it came from. CHANGE writes a record-level GENERIC rule for this record;
 * blank (no record yet, or no permission) never invents an account.
 * VAT-code accounts live on the code itself, so that panel is read-only:
 * the VAT roles have no rule dimensions (GLD-06).
 */
export function PostingAccountsPanel(props: PostingAccountsPanelProps) {
  const { kind, canView = false, canEdit = false, ordinal } = props;
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const headingId = useId();
  const [pickerRole, setPickerRole] = useState<AccountRole | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [savedRole, setSavedRole] = useState<AccountRole | null>(null);

  const recordId =
    props.recordId ??
    (kind === "product"
      ? props.productId
      : kind === "category"
        ? props.categoryCode
        : kind === "warehouse"
          ? props.warehouseId
          : kind === "supplier"
            ? props.supplierId
            : kind === "customer"
              ? props.customerId
              : props.vatCodeId);

  const roles = useMemo(
    () => props.roles ?? POSTING_ACCOUNT_ROLES[kind] ?? [],
    [props.roles, kind],
  );

  const queriesEnabled = canView && Boolean(recordId);
  const effectiveQueries = useQueries({
    queries: roles.map((role) =>
      effectiveAccountQueryOptions(
        {
          role,
          transactionType: "GENERIC",
          warehouseId: kind === "warehouse" ? recordId : undefined,
          productCategoryCode: kind === "category" ? recordId : undefined,
          productId: kind === "product" ? recordId : undefined,
          supplierId: kind === "supplier" ? recordId : undefined,
          customerId: kind === "customer" ? recordId : undefined,
          vatCodeId: kind === "vatCode" ? recordId : undefined,
        },
        queriesEnabled,
      ),
    ),
  });

  const accountsQuery = useQuery({
    ...allAccountsQueryOptions({}),
    enabled: pickerRole !== null,
  });
  const pickerAccounts = useMemo(
    () => eligibleAccounts(accountsQuery.data?.data ?? [], pickerRole),
    [accountsQuery.data?.data, pickerRole],
  );

  const buildCreateInput = (
    role: AccountRole,
    accountId: string,
  ): DeterminationRuleCreateInput => {
    const base: DeterminationRuleCreateInput = {
      transaction_type: "GENERIC",
      role,
      account_id: accountId,
    };
    if (!recordId) {
      return base;
    }
    switch (kind) {
      case "product":
        return { ...base, product_id: recordId };
      case "category":
        return { ...base, product_category_code: recordId };
      case "warehouse":
        return { ...base, warehouse_id: recordId };
      case "supplier":
        return { ...base, supplier_id: recordId };
      case "customer":
        return { ...base, customer_id: recordId };
      default:
        return base;
    }
  };

  const changeAccount = useMutation({
    mutationFn: (input: { account: AccountOut; role: AccountRole }) => {
      if (!recordId) {
        throw new Error(t("ledger.no-posting-account-role-selected", "No posting account role selected."));
      }
      return createDeterminationRuleAndInvalidate(
        queryClient,
        buildCreateInput(input.role, input.account.id),
      );
    },
    onSuccess: (_created, variables) => {
      showToast(t("ledger.posting-account-updated", "Posting account updated."));
      setPanelError(null);
      setSavedRole(variables.role);
    },
    onError: (error) => {
      setPanelError(
        apiErrorMessage(error, t("ledger.the-posting-account-could-not-be-saved", "The posting account could not be saved.")),
      );
      setSavedRole(null);
    },
  });

  const canChange = canEdit && kind !== "vatCode" && Boolean(recordId);

  const rows: PostingRow[] = roles.map((role, index) => {
    const query = effectiveQueries[index];
    return {
      role,
      result: query?.data,
      error: query?.error,
      pending: queriesEnabled && query?.isPending === true,
    };
  });

  const columns: DataTableColumn<PostingRow>[] = [
    {
      key: "role",
      header: t("common.role", "Role"),
      render: (row) => <span className="sku">{sentenceCase(row.role)}</span>,
    },
    {
      key: "account",
      header: t("ledger.effective-account", "Effective account"),
      render: (row) => {
        if (row.pending) {
          return t("common.loading-2", "Loading…");
        }
        if (row.error) {
          return apiErrorMessage(
            row.error,
            t(
              "ledger.the-effective-account-could-not-be-loaded",
              "The effective account could not be loaded.",
            ),
          );
        }
        return row.result?.code
          ? `${row.result.code} — ${row.result.name ?? ""}`
          : t("common.not-set", "Not set");
      },
    },
    {
      key: "source",
      header: t("common.source", "Source"),
      render: (row) => {
        if (row.pending || row.error) {
          return "—";
        }
        return sourceLabel(row.result?.source);
      },
    },
    {
      key: "action",
      header: t("common.action", "Action"),
      render: (row) =>
        canChange ? (
          <button
            type="button"
            className="row-action"
            disabled={changeAccount.isPending}
            onClick={() => {
              setPanelError(null);
              setSavedRole(null);
              setPickerRole(row.role);
            }}
          >
            {t("ledger.action-change", "Change")}
          </button>
        ) : (
          "—"
        ),
    },
  ];

  const pickerCurrentAccountId = pickerRole
    ? (rows.find((row) => row.role === pickerRole)?.result?.account_id ??
      null)
    : null;
  const pickerMetadata = pickerRole ? ROLE_METADATA[pickerRole] : undefined;

  return (
    <section
      className="form-section"
      aria-labelledby={headingId}
      data-testid="posting-accounts-panel"
    >
      <div className="form-section-head">
        {ordinal ? <span className="ordinal">{ordinal}</span> : null}
        <h2 id={headingId}>{t("ledger.posting-accounts", "Posting accounts")}</h2>
        <span className="panel-meta">{t("ledger.gl-determination", "GL determination")}</span>
      </div>
      {!recordId ? (
        <div className="panel-body">
          <div className="empty-state">
            <strong>{t("ledger.save-first", "Save first")}</strong>
            {t(
              "ledger.posting-accounts-become-available-once-this-record",
              "Posting accounts become available once this record exists.",
            )}
          </div>
        </div>
      ) : !canView ? (
        <div className="panel-body">
          <div className="empty-state" data-testid="posting-accounts-scope">
            {t(
              "ledger.posting-accounts-require-accounting-determination-view",
              "Posting accounts require accounting:determination:view.",
            )}
          </div>
        </div>
      ) : (
        <>
          {panelError ? (
            <div className="panel-body">
              <div
                className="error-state"
                role="alert"
                data-testid="posting-accounts-error"
              >
                {panelError}
              </div>
            </div>
          ) : null}
          {changeAccount.isPending ? (
            <div className="panel-body">
              <p className="cell-sub">{t("common.saving", "Saving…")}</p>
            </div>
          ) : null}
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.role}
            caption={t(
              "ledger.effective-posting-account-and-source-for-each",
              "Effective posting account and source for each account role on this record.",
            )}
            emptyTitle={t("ledger.no-posting-accounts", "No posting accounts")}
            emptyMessage={t("ledger.no-roles-apply-to-this-record", "No roles apply to this record.")}
          />
          {kind === "vatCode" ? (
            <div className="panel-body">
              <p className="cell-sub">
                {t(
                  "ledger.from-vat-code-the-output-and-input",
                  "From VAT code · The output and input accounts are set on this VAT code in the accounts section above.",
                )}
              </p>
            </div>
          ) : !canEdit ? (
            <div className="panel-body">
              <p className="cell-sub">
                {t(
                  "ledger.read-only-accounting-determination-edit-required-to",
                  "Read only · accounting:determination:edit required to change these accounts.",
                )}
              </p>
            </div>
          ) : savedRole ? (
            <div className="panel-body">
              <p className="cell-sub" data-testid="posting-accounts-saved">
                {t(
                  "ledger.saved-role-updated-for-this-record",
                  "{savedRole} updated for this record.",
                  { savedRole: sentenceCase(savedRole) },
                )}
              </p>
            </div>
          ) : null}
        </>
      )}

      <EntityPicker
        open={pickerRole !== null}
        title={t(
          "ledger.select-picker-role-account",
          "Select {pickerRole} account",
          { pickerRole: pickerRole ?? "" },
        )}
        searchLabel={t("common.search-accounts", "Search accounts")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t("ledger.accounts-eligible-for-role-picker-role-account-types-active", "Accounts eligible for role {pickerRole}{accountTypes}, active and not header accounts.", { pickerRole: pickerRole ?? "", accountTypes: pickerMetadata
            ? ` (${pickerMetadata.accountTypes.join(t("common.or-between", " or "))}, ${
                pickerMetadata.requiresControl ? t("ledger.control-2", "control") : t("ledger.non-control", "non-control")
              })`
            : "" })}
        records={pickerAccounts}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name} ${row.account_type}`}
        columns={accountPickerColumns}
        loading={accountsQuery.isPending}
        error={
          accountsQuery.isError
            ? t("common.the-chart-of-accounts-could-not-be", "The chart of accounts could not be loaded.")
            : undefined
        }
        addedKeys={pickerCurrentAccountId ? [pickerCurrentAccountId] : []}
        emptyMessage={t("common.no-eligible-accounts", "No eligible accounts")}
        onSelect={(row) => {
          setPanelError(null);
          if (pickerRole) {
            changeAccount.mutate({ account: row, role: pickerRole });
          }
        }}
        onClose={() => setPickerRole(null)}
      />
    </section>
  );
}
