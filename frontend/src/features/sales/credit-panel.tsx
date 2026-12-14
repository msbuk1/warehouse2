import { useId, useState } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/status-pill";
import { formatMoneyGBP } from "@/features/ledger/format";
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
            <span className="dialog-eyebrow">CREDIT CHECK</span>
            <h2 id={titleId} className="dialog-title">
              ACKNOWLEDGED
            </h2>
            <p className="dialog-sub">
              {result.document_number} · {customerLabelText}
            </p>
          </div>
          <IconButton label="Close credit panel" size="sm" onClick={onClose}>
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {result.credit_warning ? (
            <div className="error-state" role="alert" data-testid="credit-warning">
              [!] {result.credit_warning}
            </div>
          ) : null}
          <dl>
            <div className="kv">
              <dt>CREDIT EXPOSURE</dt>
              <dd data-testid="credit-exposure">
                {formatMoneyGBP(result.credit_exposure)}
              </dd>
            </div>
            <div className="kv">
              <dt>CREDIT LIMIT</dt>
              <dd data-testid="credit-limit">
                {formatMoneyGBP(result.credit_limit)}
              </dd>
            </div>
            <div className="kv">
              <dt>OVERRIDE USED</dt>
              <dd data-testid="credit-override-used">
                {result.credit_override_used ? "YES" : "NO"}
              </dd>
            </div>
            <div className="kv">
              <dt>ALLOCATION REQUESTED</dt>
              <dd data-testid="allocation-requested">
                {result.allocation_requested_lines} LINES
              </dd>
            </div>
            <div className="kv">
              <dt>ALLOCATED</dt>
              <dd data-testid="allocation-allocated">
                {result.allocation_allocated_lines} LINES
              </dd>
            </div>
            <div className="kv">
              <dt>SHORTFALL</dt>
              <dd data-testid="allocation-shortfall">
                {result.allocation_shortfall_lines} LINES
              </dd>
            </div>
          </dl>
          <p className="cell-sub" data-testid="allocation-note">
            ALLOCATION RUN AT ACKNOWLEDGMENT — SHORTFALLS NEVER BLOCK
            ACKNOWLEDGMENT. SEE THE ALLOCATIONS SECTION FOR DETAIL.
          </p>
          {result.credit_override_reason ? (
            <p className="cell-sub">
              OVERRIDE REASON: {result.credit_override_reason}
            </p>
          ) : null}
        </div>
        <div className="dialog-foot">
          <Button variant="primary" onClick={onClose} data-testid="credit-panel-done">
            [ DONE ]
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
          <span className="dialog-eyebrow">CREDIT CHECK</span>
          <h2 id={titleId} className="dialog-title">
            ACKNOWLEDGE ORDER
          </h2>
          <p className="dialog-sub">{customerLabelText}</p>
        </div>
        <IconButton label="Close credit panel" size="sm" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div className="dialog-body">
        {error ? (
          <div className="error-state" role="alert" data-testid="credit-panel-error">
            [!] {error}
          </div>
        ) : null}
        {blocked ? (
          <div data-testid="credit-blocked">
            <div className="error-state" role="alert">
              [!] CREDIT EXPOSURE EXCEEDS THE CUSTOMER CREDIT LIMIT.
            </div>
            <dl>
              <div className="kv">
                <dt>CREDIT EXPOSURE</dt>
                <dd data-testid="credit-blocked-exposure">
                  {formatMoneyGBP(blocked.exposure)}
                </dd>
              </div>
              <div className="kv">
                <dt>CREDIT LIMIT</dt>
                <dd data-testid="credit-blocked-limit">
                  {formatMoneyGBP(blocked.limit)}
                </dd>
              </div>
            </dl>
          </div>
        ) : null}
        <dl>
          <div className="kv">
            <dt>CUSTOMER</dt>
            <dd>{customerLabelText}</dd>
          </div>
          <div className="kv">
            <dt>CREDIT LIMIT</dt>
            <dd data-testid="credit-panel-limit">
              {creditLimit !== null ? formatMoneyGBP(creditLimit) : "—"}
            </dd>
          </div>
          <div className="kv">
            <dt>ORDER TOTAL</dt>
            <dd data-testid="credit-panel-order-total">
              {formatMoneyGBP(orderTotal)}
            </dd>
          </div>
          <div className="kv">
            <dt>CREDIT HOLD</dt>
            <dd>
              {onHold ? (
                <StatusPill tone="danger">ON HOLD</StatusPill>
              ) : (
                "NOT ON HOLD"
              )}
            </dd>
          </div>
          <div className="kv">
            <dt>WARN ONLY</dt>
            <dd>{warnOnly ? "YES — PROCEEDS WITH A WARNING" : "NO"}</dd>
          </div>
        </dl>
        <p className="cell-sub">
          EXPOSURE (UNPAID INVOICES + OPEN ORDER VALUE − UNAPPLIED CREDIT) IS
          CALCULATED BY THE SERVER AT ACKNOWLEDGMENT.
        </p>
        {canOverride ? (
          <Field
            label="OVERRIDE REASON"
            htmlFor={reasonId}
            required={blocked !== null}
            hint={
              blocked
                ? "REQUIRED TO PROCEED OVER THE LIMIT · AUDITED"
                : "OPTIONAL NOW · REQUIRED ONLY IF OVER THE LIMIT"
            }
            error={
              blocked && !reasonValid ? "A REASON IS REQUIRED." : undefined
            }
          >
            <Input
              id={reasonId}
              value={reason}
              autoComplete="off"
              maxLength={500}
              disabled={busy}
              placeholder="E.G. DIRECTOR APPROVED OVER LIMIT"
              data-testid="credit-override-reason"
              aria-invalid={blocked && !reasonValid ? true : undefined}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
        ) : blocked ? (
          <p className="cell-sub" data-testid="credit-override-unavailable">
            OVERRIDE NEEDS THE sales:credit:override PERMISSION.
          </p>
        ) : null}
      </div>
      <div className="dialog-foot">
        <Button onClick={onClose} disabled={busy}>
          [ CANCEL ]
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
            {busy ? "[ ACKNOWLEDGING ... ]" : "[ ACKNOWLEDGE ]"}
          </Button>
        ) : null}
      </div>
    </>
  );
}
