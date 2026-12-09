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
  categoryId?: string;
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
    header: "CODE",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  { key: "name", header: "NAME", render: (row) => row.name },
  { key: "type", header: "TYPE", render: (row) => row.account_type },
  {
    key: "control",
    header: "CONTROL",
    render: (row) => (row.is_control ? "YES" : "NO"),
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
        ? props.categoryId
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
          productCategoryId: kind === "category" ? recordId : undefined,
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
        return { ...base, product_category_id: recordId };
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
        throw new Error("NO POSTING ACCOUNT ROLE SELECTED.");
      }
      return createDeterminationRuleAndInvalidate(
        queryClient,
        buildCreateInput(input.role, input.account.id),
      );
    },
    onSuccess: (_created, variables) => {
      showToast("POSTING ACCOUNT UPDATED.");
      setPanelError(null);
      setSavedRole(variables.role);
    },
    onError: (error) => {
      setPanelError(
        apiErrorMessage(error, "THE POSTING ACCOUNT COULD NOT BE SAVED."),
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
      header: "ROLE",
      render: (row) => <span className="sku">{row.role}</span>,
    },
    {
      key: "account",
      header: "EFFECTIVE ACCOUNT",
      render: (row) => {
        if (row.pending) {
          return "LOADING ...";
        }
        if (row.error) {
          return apiErrorMessage(
            row.error,
            "THE EFFECTIVE ACCOUNT COULD NOT BE LOADED.",
          );
        }
        return row.result?.code
          ? `${row.result.code} — ${row.result.name ?? ""}`
          : "NOT SET";
      },
    },
    {
      key: "source",
      header: "SOURCE",
      render: (row) => {
        if (row.pending || row.error) {
          return "—";
        }
        return sourceLabel(row.result?.source);
      },
    },
    {
      key: "action",
      header: "ACTION",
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
            [ CHANGE ]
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
        <h2 id={headingId}>POSTING ACCOUNTS</h2>
        <span className="panel-meta">GL DETERMINATION</span>
      </div>
      {!recordId ? (
        <div className="panel-body">
          <div className="empty-state">
            <strong>SAVE FIRST</strong>
            POSTING ACCOUNTS BECOME AVAILABLE ONCE THIS RECORD EXISTS.
          </div>
        </div>
      ) : !canView ? (
        <div className="panel-body">
          <div className="empty-state" data-testid="posting-accounts-scope">
            POSTING ACCOUNTS REQUIRE accounting:determination:view.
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
                [!] {panelError}
              </div>
            </div>
          ) : null}
          {changeAccount.isPending ? (
            <div className="panel-body">
              <p className="cell-sub">[ SAVING ... ]</p>
            </div>
          ) : null}
          <DataTable
            columns={columns}
            rows={rows}
            getRowKey={(row) => row.role}
            caption="Effective posting account and source for each account role on this record."
            emptyTitle="NO POSTING ACCOUNTS"
            emptyMessage="NO ROLES APPLY TO THIS RECORD."
          />
          {kind === "vatCode" ? (
            <div className="panel-body">
              <p className="cell-sub">
                FROM VAT CODE · THE OUTPUT AND INPUT ACCOUNTS ARE SET ON THIS
                VAT CODE IN THE ACCOUNTS SECTION ABOVE.
              </p>
            </div>
          ) : !canEdit ? (
            <div className="panel-body">
              <p className="cell-sub">
                READ ONLY · accounting:determination:edit REQUIRED TO CHANGE
                THESE ACCOUNTS.
              </p>
            </div>
          ) : savedRole ? (
            <div className="panel-body">
              <p className="cell-sub" data-testid="posting-accounts-saved">
                {savedRole} UPDATED FOR THIS RECORD.
              </p>
            </div>
          ) : null}
        </>
      )}

      <EntityPicker
        open={pickerRole !== null}
        title={`SELECT ${pickerRole ?? ""} ACCOUNT`}
        searchLabel="Search accounts"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption={`Accounts eligible for role ${pickerRole ?? ""}${
          pickerMetadata
            ? ` (${pickerMetadata.accountTypes.join(" OR ")}, ${
                pickerMetadata.requiresControl ? "CONTROL" : "NON-CONTROL"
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
            ? "THE CHART OF ACCOUNTS COULD NOT BE LOADED."
            : undefined
        }
        addedKeys={pickerCurrentAccountId ? [pickerCurrentAccountId] : []}
        emptyMessage="NO ELIGIBLE ACCOUNTS"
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
