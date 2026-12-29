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
import { t } from "@/lib/labels";
import { plainCase, sentenceCase } from "@/lib/wording";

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
    header: t("common.code", "Code"),
    render: (row) => <span className="sku">{row.code}</span>,
  },
  {
    key: "name",
    header: t("common.name", "Name"),
    render: (row) => row.name,
  },
  {
    key: "type",
    header: t("common.type", "Type"),
    render: (row) => sentenceCase(row.account_type),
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
    ? t(
      "banking.line-amount-plain-case-needs-a-negative-out",
      "Line {amount} · {plainCase} needs a negative (out) line",
      { amount: formatMoneyGBP(line.amount), plainCase: plainCase(kind.replaceAll("_", " "), false) },
    )
    : t(
      "banking.line-amount-interest-received-needs-a-positive",
      "Line {amount} · interest received needs a positive (in) line",
      { amount: formatMoneyGBP(line.amount) },
    );

  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{t("banking.post-journal", "Post journal")}</span>
          <h2 id={titleId} className="dialog-title">
            {t("banking.post-bank-charge", "Post bank charge")}
          </h2>
          <p className="dialog-sub">
            {line.reference ?? line.description ?? t("banking.bank-line", "Bank line")} ·{" "}
            {formatMoneyGBP(line.amount)}{t(
              "banking.posting-creates-the-journal-and-matches-this",
              ". Posting creates the journal and matches this line as a charge.",
            )}
          </p>
        </div>
        <IconButton label={t("banking.close-post-charge", "Close post charge")} size="sm" onClick={onClose} disabled={busy}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert">
            {error}
          </div>
        ) : null}
        <div className="form-grid">
          <div className="field">
            <label htmlFor={kindId}>{t("banking.kind", "Kind *")}</label>
            <div className="field-control">
              <Select
                id={kindId}
                aria-label={t("banking.charge-kind", "Charge kind")}
                data-testid="post-charge-kind"
                value={kind}
                disabled={busy}
                onChange={(event) => {
                  setKind(event.target.value as BankChargeKind);
                  setAccountId("");
                }}
              >
                <option value="CHARGE">{t("common.charge", "Charge")}</option>
                <option value="INTEREST_PAID">{t("banking.interest-paid", "Interest paid")}</option>
                <option value="INTEREST_RECEIVED">{t("banking.interest-received", "Interest received")}</option>
              </Select>
            </div>
            <p className={signInvalid ? "field-error" : "field-hint"} data-testid="post-charge-sign-hint">
              {signHint}
              {signInvalid ? ` ${t("banking.correct-the-kind-before-posting", "— correct the kind before posting")}` : ""}
            </p>
          </div>
          <LookupField
            id="post-charge-account"
            label={kind === "INTEREST_RECEIVED" ? t("banking.interest-account", "Interest account") : t("banking.charge-account", "Charge account")}
            value={
              selectedAccount
                ? `${selectedAccount.code} · ${selectedAccount.name}`
                : "Determination default"
            }
            placeholder={t("banking.determination-default", "Determination default")}
            disabled={busy}
            hint={
              accountsError
                ? t(
                  "banking.the-chart-of-accounts-could-not-be",
                  "The chart of accounts could not be loaded — the determination default still applies.",
                )
                : t(
                  "banking.leave-blank-for-the-determination-default",
                  "Leave blank for the determination default",
                )
            }
            onBrowse={() => setPickerOpen(true)}
            onClear={
              accountId
                ? () => setAccountId("")
                : undefined
            }
            browseLabel={t("banking.browse-charge-accounts", "Browse charge accounts")}
            testId="post-charge-account-display"
          />
          <div className="field field--full">
            <label htmlFor={descriptionId}>{t("common.description", "Description")}</label>
            <div className="field-control">
              <Input
                id={descriptionId}
                aria-label={t("banking.charge-description", "Charge description")}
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
          {t("banking.account-blank-determination-default", "Account blank = determination default")}
        </p>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          {t("common.action-cancel", "Cancel")}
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
          {busy ? t("common.action-posting", "Posting…") : t("banking.post-charge", "Post charge")}
        </Button>
      </div>

      <EntityPicker
        open={pickerOpen}
        title={
          kind === "INTEREST_RECEIVED" ? t("banking.select-interest-account", "Select interest account") : t("banking.select-charge-account", "Select charge account")
        }
        searchLabel={t("common.search-accounts", "Search accounts")}
        searchPlaceholder={t("common.search-code-or-name", "Search code or name")}
        caption={t(
          "banking.accounts-eligible-for-this-bank-charge-kind",
          "Accounts eligible for this bank charge kind.",
        )}
        records={filteredAccounts}
        getKey={(row) => row.id}
        getSearchText={(row) => `${row.code} ${row.name}`}
        columns={accountColumns}
        loading={accountsLoading}
        error={accountsError ? t("common.the-chart-of-accounts-could-not-be", "The chart of accounts could not be loaded.") : undefined}
        addedKeys={accountId ? [accountId] : []}
        emptyMessage={t("common.no-eligible-accounts", "No eligible accounts")}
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
          <span className="dialog-eyebrow">{t("banking.exclude", "Exclude")}</span>
          <h2 id={titleId} className="dialog-title">
            {t("banking.exclude-bank-line", "Exclude bank line")}
          </h2>
          <p className="dialog-sub">
            {line.reference ?? line.description ?? t("banking.bank-line", "Bank line")} ·{" "}
            {formatMoneyGBP(line.amount)}{t(
              "banking.excluded-lines-leave-the-reconciliation-until-unexcluded",
              ". Excluded lines leave the reconciliation until unexcluded.",
            )}
          </p>
        </div>
        <IconButton label={t("banking.close-exclude", "Close exclude")} size="sm" onClick={onClose} disabled={busy}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert">
            {error}
          </div>
        ) : null}
        <div className="field">
          <label htmlFor={reasonId}>{t("common.reason-2", "Reason *")}</label>
          <div className="field-control">
            <Input
              id={reasonId}
              aria-label={t("banking.exclusion-reason", "Exclusion reason")}
              data-testid="exclude-reason"
              autoComplete="off"
              maxLength={500}
              value={reason}
              disabled={busy}
              aria-invalid={reasonMissing ? true : undefined}
              placeholder={t("banking.e-g-duplicate-statement-line", "e.g. Duplicate statement line")}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          {reasonMissing ? (
            <p className="field-error" data-testid="exclude-reason-error">
              {t("banking.reason-is-required", "Reason is required")}
            </p>
          ) : (
            <p className="field-hint">{t("banking.recorded-on-the-exclusion", "Recorded on the exclusion")}</p>
          )}
        </div>
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          {t("common.action-cancel", "Cancel")}
        </Button>
        <Button
          variant="danger"
          disabled={busy || reasonMissing}
          data-testid="exclude-submit"
          onClick={() => onConfirm(reason.trim())}
        >
          {busy ? t("banking.action-excluding", "Excluding…") : t("banking.action-exclude", "Exclude")}
        </Button>
      </div>
    </>
  );
}
