import { useId, useState } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/status-pill";
import { formatMoneyGBP } from "@/features/ledger/format";
import { t } from "@/lib/labels";
import type { SalesOrderAcknowledgeOut } from "./api";

export interface CreditBlockedInfo {
  exposure: string;
  limit: string;
}

export interface CreditPanelProps {
  open: boolean;
  customerLabelText: string;
  /** Customer credit limit from the customer record (pre-check display). */
  creditLimit: string | null;
  warnOnly: boolean;
  onHold: boolean;
  orderTotal: string;
  canOverride: boolean;
  busy: boolean;
  error: string | null;
  /** Set after a 409 credit-limit block (figures from the error details). */
  blocked: CreditBlockedInfo | null;
  /** Set after a successful acknowledgment (server decision detail). */
  result: SalesOrderAcknowledgeOut | null;
  onConfirm: (overrideReason?: string) => void;
  onClose: () => void;
}

/**
 * Credit-check panel for acknowledgment (O2C-17). The API exposes the
 * exposure figure only in the acknowledge response (and in the 409
 * block details), so the panel first shows the customer's limit and
 * the order total, submits, then presents the server's exposure /
 * limit / warning / override outcome plus the allocation counts
 * exactly as returned. An over-limit block re-opens the override path
 * (permission + mandatory reason) inside the same dialog.
 */
export function CreditPanel({ open, onClose, ...rest }: CreditPanelProps) {
  const titleId = useId();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={titleId}
      className="confirm-dialog"
    >
      {open ? (
        <CreditPanelBody {...rest} titleId={titleId} onClose={onClose} />
      ) : null}
    </Dialog>
  );
}

interface CreditPanelBodyProps extends Omit<CreditPanelProps, "open" | "onClose"> {
  titleId: string;
  onClose: () => void;
}

function CreditPanelBody({
  customerLabelText,
  creditLimit,
  warnOnly,
  onHold,
  orderTotal,
  canOverride,
  busy,
  error,
  blocked,
  result,
  onConfirm,
  onClose,
  titleId,
}: CreditPanelBodyProps) {
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const reasonValid = reason.trim().length > 0;

  if (result) {
    return (
      <>
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("sales.credit-check", "Credit check")}</span>
            <h2 id={titleId} className="dialog-title">
              {t("sales.acknowledged", "Acknowledged")}
            </h2>
            <p className="dialog-sub">
              {result.document_number} · {customerLabelText}
            </p>
          </div>
          <IconButton label={t("sales.close-credit-panel", "Close credit panel")} size="sm" onClick={onClose}>
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {result.credit_warning ? (
            <div className="error-state" role="alert" data-testid="credit-warning">
              {result.credit_warning}
            </div>
          ) : null}
          <dl>
            <div className="kv">
              <dt>{t("sales.credit-exposure", "Credit exposure")}</dt>
              <dd data-testid="credit-exposure">
                {formatMoneyGBP(result.credit_exposure)}
              </dd>
            </div>
            <div className="kv">
              <dt>{t("sales.credit-limit", "Credit limit")}</dt>
              <dd data-testid="credit-limit">
                {formatMoneyGBP(result.credit_limit)}
              </dd>
            </div>
            <div className="kv">
              <dt>{t("sales.override-used", "Override used")}</dt>
              <dd data-testid="credit-override-used">
                {result.credit_override_used ? t("common.yes", "Yes") : t("common.no", "No")}
              </dd>
            </div>
            <div className="kv">
              <dt>{t("sales.allocation-requested", "Allocation requested")}</dt>
              <dd data-testid="allocation-requested">
                {t(
                  "sales.allocation-requested-lines-lines",
                  "{allocationRequestedLines} lines",
                  { allocationRequestedLines: result.allocation_requested_lines },
                )}
              </dd>
            </div>
            <div className="kv">
              <dt>{t("common.allocated", "Allocated")}</dt>
              <dd data-testid="allocation-allocated">
                {t(
                  "sales.allocation-allocated-lines-lines",
                  "{allocationAllocatedLines} lines",
                  { allocationAllocatedLines: result.allocation_allocated_lines },
                )}
              </dd>
            </div>
            <div className="kv">
              <dt>{t("sales.shortfall", "Shortfall")}</dt>
              <dd data-testid="allocation-shortfall">
                {t(
                  "sales.allocation-shortfall-lines-lines",
                  "{allocationShortfallLines} lines",
                  { allocationShortfallLines: result.allocation_shortfall_lines },
                )}
              </dd>
            </div>
          </dl>
          <p className="cell-sub" data-testid="allocation-note">
            {t(
              "sales.allocation-run-at-acknowledgment-shortfalls-never-block",
              "Allocation run at acknowledgment — shortfalls never block acknowledgment. See the allocations section for detail.",
            )}
          </p>
          {result.credit_override_reason ? (
            <p className="cell-sub">
              {t(
                "sales.override-reason-credit-override-reason",
                "Override reason: {creditOverrideReason}",
                { creditOverrideReason: result.credit_override_reason },
              )}
            </p>
          ) : null}
        </div>
        <div className="dialog-foot">
          <Button variant="primary" onClick={onClose} data-testid="credit-panel-done">
            {t("sales.action-done", "Done")}
          </Button>
        </div>
      </>
    );
  }

  const confirmDisabled =
    busy || (blocked !== null && canOverride && !reasonValid);
  const showConfirm = !(blocked !== null && !canOverride);

  return (
    <>
      <div className="dialog-head">
        <div className="dialog-head-main">
          <span className="dialog-eyebrow">{t("sales.credit-check", "Credit check")}</span>
          <h2 id={titleId} className="dialog-title">
            {t("sales.acknowledge-order", "Acknowledge order")}
          </h2>
          <p className="dialog-sub">{customerLabelText}</p>
        </div>
        <IconButton label={t("sales.close-credit-panel", "Close credit panel")} size="sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert" data-testid="credit-panel-error">
            {error}
          </div>
        ) : null}
        {blocked ? (
          <div data-testid="credit-blocked">
            <div className="error-state" role="alert">
              {t(
                "sales.credit-exposure-exceeds-the-customer-credit-limit",
                "Credit exposure exceeds the customer credit limit.",
              )}
            </div>
            <dl>
              <div className="kv">
                <dt>{t("sales.credit-exposure", "Credit exposure")}</dt>
                <dd data-testid="credit-blocked-exposure">
                  {formatMoneyGBP(blocked.exposure)}
                </dd>
              </div>
              <div className="kv">
                <dt>{t("sales.credit-limit", "Credit limit")}</dt>
                <dd data-testid="credit-blocked-limit">
                  {formatMoneyGBP(blocked.limit)}
                </dd>
              </div>
            </dl>
          </div>
        ) : null}
        <dl>
          <div className="kv">
            <dt>{t("common.customer", "Customer")}</dt>
            <dd>{customerLabelText}</dd>
          </div>
          <div className="kv">
            <dt>{t("sales.credit-limit", "Credit limit")}</dt>
            <dd data-testid="credit-panel-limit">
              {creditLimit !== null ? formatMoneyGBP(creditLimit) : "—"}
            </dd>
          </div>
          <div className="kv">
            <dt>{t("sales.order-total", "Order total")}</dt>
            <dd data-testid="credit-panel-order-total">
              {formatMoneyGBP(orderTotal)}
            </dd>
          </div>
          <div className="kv">
            <dt>{t("sales.credit-hold", "Credit hold")}</dt>
            <dd>
              {onHold ? (
                <StatusPill tone="danger">{t("sales.on-hold", "On hold")}</StatusPill>
              ) : (
                t("sales.not-on-hold", "Not on hold")
              )}
            </dd>
          </div>
          <div className="kv">
            <dt>{t("sales.warn-only", "Warn only")}</dt>
            <dd>{warnOnly ? t("sales.yes-proceeds-with-a-warning", "Yes — proceeds with a warning") : t("common.no", "No")}</dd>
          </div>
        </dl>
        <p className="cell-sub">
          {t(
            "sales.exposure-unpaid-invoices-open-order-value-unapplied",
            "Exposure (unpaid invoices + open order value − unapplied credit) is calculated by the server at acknowledgment.",
          )}
        </p>
        {canOverride ? (
          <Field
            label={t("sales.override-reason", "Override reason")}
            htmlFor={reasonId}
            required={blocked !== null}
            hint={
              blocked
                ? t(
                  "sales.required-to-proceed-over-the-limit-audited",
                  "Required to proceed over the limit · Audited",
                )
                : t(
                  "sales.optional-now-required-only-if-over-the",
                  "Optional now · Required only if over the limit",
                )
            }
            error={
              blocked && !reasonValid ? t("common.a-reason-is-required", "A reason is required.") : undefined
            }
          >
            <Input
              id={reasonId}
              value={reason}
              autoComplete="off"
              maxLength={500}
              disabled={busy}
              placeholder={t("sales.e-g-director-approved-over-limit", "e.g. Director approved over limit")}
              data-testid="credit-override-reason"
              aria-invalid={blocked && !reasonValid ? true : undefined}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
        ) : blocked ? (
          <p className="cell-sub" data-testid="credit-override-unavailable">
            {t(
              "sales.override-needs-the-sales-credit-override-permission",
              "Override needs the sales:credit:override permission.",
            )}
          </p>
        ) : null}
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          {t("common.action-cancel", "Cancel")}
        </Button>
        {showConfirm ? (
          <Button
            variant="primary"
            disabled={confirmDisabled}
            data-testid="credit-panel-confirm"
            onClick={() =>
              onConfirm(reason.trim() ? reason.trim() : undefined)
            }
          >
            {busy ? t("sales.action-acknowledging", "Acknowledging…") : t("sales.action-acknowledge", "Acknowledge")}
          </Button>
        ) : null}
      </div>
    </>
  );
}
