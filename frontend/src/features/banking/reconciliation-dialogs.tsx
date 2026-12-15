import { useId, useMemo, useState } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import {
  EntityPicker,
  type EntityPickerColumn,
} from "@/components/ui/entity-picker";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { LookupField } from "@/components/ui/lookup-field";
import { Select } from "@/components/ui/select";
import type { AccountOut } from "@/features/ledger/api";
import {
  compareDecimalStrings,
  formatMoneyGBP,
} from "@/features/ledger/format";
import type {
  BankChargeKind,
  BankTransactionLineOut,
} from "./api";

export interface PostChargeInput {
  kind: BankChargeKind;
  account_id: string | null;
  description: string | null;
}

export interface PostChargeDialogProps {
  open: boolean;
  line: BankTransactionLineOut | null;
  accounts: AccountOut[];
  accountsLoading?: boolean;
  accountsError?: boolean;
  busy?: boolean;
  error?: string | null;
  onClose: () => void;
  onConfirm: (input: PostChargeInput) => void;
}

const accountColumns: EntityPickerColumn<AccountOut>[] = [
  {
    key: "code",
    header: "CODE",
    render: (row) => <span className="sku">{row.code}</span>,
  },
  {
    key: "name",
    header: "NAME",
    render: (row) => row.name,
  },
  {
    key: "type",
    header: "TYPE",
    render: (row) => row.account_type,
  },
];

/**
 * Post a bank-charge / interest journal for one unmatched bank line.
 * Sign rules (backend): CHARGE and INTEREST_PAID need a negative (money
 * out) line; INTEREST_RECEIVED needs a positive line. The account picker
 * is EXPENSE-filtered for charge kinds and REVENUE-filtered for interest
 * received; blank means the account-determination default.
 */
export function PostChargeDialog({
  open,
  onClose,
  ...props
}: PostChargeDialogProps) {
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} className="confirm-dialog">
      {open ? (
        <PostChargeBody {...props} titleId={titleId} onClose={onClose} />
      ) : null}
    </Dialog>
  );
}

interface PostChargeBodyProps extends Omit<PostChargeDialogProps, "open" | "onClose"> {
  titleId: string;
  onClose: () => void;
}

function PostChargeBody({
  line,
  accounts,
  accountsLoading = false,
  accountsError = false,
  busy = false,
  error,
  onClose,
  onConfirm,
  titleId,
}: PostChargeBodyProps) {
  const kindId = useId();
  const descriptionId = useId();
  const isOut = line ? compareDecimalStrings(line.amount, "0") < 0 : false;
  const [kind, setKind] = useState<BankChargeKind>(
    line && !isOut ? "INTEREST_RECEIVED" : "CHARGE",
  );
  const [accountId, setAccountId] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [description, setDescription] = useState(
    () => line?.reference ?? line?.description ?? "",
  );

  const needsNegative = kind === "CHARGE" || kind === "INTEREST_PAID";
  const signInvalid = line
    ? needsNegative
      ? compareDecimalStrings(line.amount, "0") >= 0
      : compareDecimalStrings(line.amount, "0") <= 0
    : true;

  const filteredAccounts = useMemo(() => {
    const wantedType = kind === "INTEREST_RECEIVED" ? "REVENUE" : "EXPENSE";
    return accounts.filter(
      (row) => row.account_type === wantedType && !row.is_header,
    );
  }, [accounts, kind]);
  const selectedAccount = accounts.find((row) => row.id === accountId);

  if (!line) return null;

  const signHint = needsNegative
    ? `LINE ${formatMoneyGBP(line.amount)} · ${kind} NEEDS A NEGATIVE (OUT) LINE`
    : `LINE ${formatMoneyGBP(line.amount)} · INTEREST_RECEIVED NEEDS A POSITIVE (IN) LINE`;

  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">POST JOURNAL</span>
          <h2 id={titleId} className="dialog-title">
            POST BANK CHARGE
          </h2>
          <p className="dialog-sub">
            {line.reference ?? line.description ?? "BANK LINE"} ·{" "}
            {formatMoneyGBP(line.amount)}. POSTING CREATES THE JOURNAL AND
            MATCHES THIS LINE AS A CHARGE.
          </p>
        </div>
        <IconButton label="Close post charge" size="sm" onClick={onClose} disabled={busy}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert">
            [!] {error}
          </div>
        ) : null}
        <div className="form-grid">
          <div className="field">
            <label htmlFor={kindId}>KIND *</label>
            <div className="field-control">
              <Select
                id={kindId}
                aria-label="Charge kind"
                data-testid="post-charge-kind"
                value={kind}
                disabled={busy}
                onChange={(event) => {
                  setKind(event.target.value as BankChargeKind);
                  setAccountId("");
                }}
              >
                <option value="CHARGE">CHARGE</option>
                <option value="INTEREST_PAID">INTEREST PAID</option>
                <option value="INTEREST_RECEIVED">INTEREST RECEIVED</option>
              </Select>
            </div>
            <p className={signInvalid ? "field-error" : "field-hint"} data-testid="post-charge-sign-hint">
              [!] {signHint}
              {signInvalid ? " — CORRECT THE KIND BEFORE POSTING" : ""}
            </p>
          </div>
          <LookupField
            id="post-charge-account"
            label={kind === "INTEREST_RECEIVED" ? "INTEREST ACCOUNT" : "CHARGE ACCOUNT"}
            value={
              selectedAccount
                ? `${selectedAccount.code} · ${selectedAccount.name}`
                : "DETERMINATION DEFAULT"
            }
            placeholder="DETERMINATION DEFAULT"
            disabled={busy}
            hint={
              accountsError
                ? "THE CHART OF ACCOUNTS COULD NOT BE LOADED — THE DETERMINATION DEFAULT STILL APPLIES."
                : "LEAVE BLANK FOR THE DETERMINATION DEFAULT"
            }
            onBrowse={() => setPickerOpen(true)}
            onClear={
              accountId
                ? () => setAccountId("")
                : undefined
            }
            browseLabel="Browse charge accounts"
            testId="post-charge-account-display"
          />
          <div className="field field--full">
            <label htmlFor={descriptionId}>DESCRIPTION</label>
            <div className="field-control">
              <Input
                id={descriptionId}
                aria-label="Charge description"
                data-testid="post-charge-description"
                autoComplete="off"
                maxLength={255}
                value={description}
                disabled={busy}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
          </div>
        </div>
        <p className="field-hint" data-testid="post-charge-default-label">
          ACCOUNT BLANK = DETERMINATION DEFAULT
        </p>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          [ CANCEL ]
        </Button>
        <Button
          variant="primary"
          disabled={busy || signInvalid}
          data-testid="post-charge-submit"
          onClick={() =>
            onConfirm({
              kind,
              account_id: accountId || null,
              description: description.trim() || null,
            })
          }
        >
          {busy ? "[ POSTING ... ]" : "[ POST CHARGE ]"}
        </Button>
      </div>

      <EntityPicker
        open={pickerOpen}
        title={
          kind === "INTEREST_RECEIVED" ? "SELECT INTEREST ACCOUNT" : "SELECT CHARGE ACCOUNT"
        }
        searchLabel="Search accounts"
        searchPlaceholder="SEARCH CODE OR NAME"
        caption="Accounts eligible for this bank charge kind."
        records={filteredAccounts}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={accountColumns}
        loading={accountsLoading}
        error={accountsError ? "THE CHART OF ACCOUNTS COULD NOT BE LOADED." : undefined}
        addedKeys={accountId ? [accountId] : []}
        emptyMessage="NO ELIGIBLE ACCOUNTS"
        onSelect={(row) => {
          setAccountId(row.id);
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}

export interface ExcludeDialogProps {
  open: boolean;
  line: BankTransactionLineOut | null;
  busy?: boolean;
  error?: string | null;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}

/** Exclude one bank line from reconciliation; the reason is mandatory. */
export function ExcludeDialog({
  open,
  onClose,
  ...props
}: ExcludeDialogProps) {
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby={titleId} className="confirm-dialog">
      {open ? <ExcludeBody {...props} titleId={titleId} onClose={onClose} /> : null}
    </Dialog>
  );
}

interface ExcludeBodyProps extends Omit<ExcludeDialogProps, "open" | "onClose"> {
  titleId: string;
  onClose: () => void;
}

function ExcludeBody({
  line,
  busy = false,
  error,
  onClose,
  onConfirm,
  titleId,
}: ExcludeBodyProps) {
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const reasonMissing = reason.trim() === "";

  if (!line) return null;

  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">EXCLUDE</span>
          <h2 id={titleId} className="dialog-title">
            EXCLUDE BANK LINE
          </h2>
          <p className="dialog-sub">
            {line.reference ?? line.description ?? "BANK LINE"} ·{" "}
            {formatMoneyGBP(line.amount)}. EXCLUDED LINES LEAVE THE
            RECONCILIATION UNTIL UNEXCLUDED.
          </p>
        </div>
        <IconButton label="Close exclude" size="sm" onClick={onClose} disabled={busy}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert">
            [!] {error}
          </div>
        ) : null}
        <div className="field">
          <label htmlFor={reasonId}>REASON *</label>
          <div className="field-control">
            <Input
              id={reasonId}
              aria-label="Exclusion reason"
              data-testid="exclude-reason"
              autoComplete="off"
              maxLength={500}
              value={reason}
              disabled={busy}
              aria-invalid={reasonMissing ? true : undefined}
              placeholder="E.G. DUPLICATE STATEMENT LINE"
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          {reasonMissing ? (
            <p className="field-error" data-testid="exclude-reason-error">
              [!] REASON IS REQUIRED
            </p>
          ) : (
            <p className="field-hint">RECORDED ON THE EXCLUSION</p>
          )}
        </div>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          [ CANCEL ]
        </Button>
        <Button
          variant="danger"
          disabled={busy || reasonMissing}
          data-testid="exclude-submit"
          onClick={() => onConfirm(reason.trim())}
        >
          {busy ? "[ EXCLUDING ... ]" : "[ EXCLUDE ]"}
        </Button>
      </div>
    </>
  );
}
