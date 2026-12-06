import { formatMinorGBP } from "@/lib/sample-data";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Panel, PanelBody, PanelFoot, PanelHead } from "./panel";
import { StatusDot } from "./status-dot";

export interface JournalLine {
  id: string;
  account: string;
  description: string;
  debitMinor: number;
  creditMinor: number;
}

export interface JournalEntryProps {
  number: string;
  date: string;
  period: string;
  reference: string;
  description: string;
  lines: JournalLine[];
  accountsPostable?: boolean;
  periodOpen?: boolean;
  onPost?: () => void;
  className?: string;
}

interface JournalCheck {
  label: string;
  value: string;
  ok: boolean;
}

export function JournalEntry({
  number,
  date,
  period,
  reference,
  description,
  lines,
  accountsPostable = true,
  periodOpen = true,
  onPost,
  className,
}: JournalEntryProps) {
  const totalDebit = lines.reduce((sum, line) => sum + line.debitMinor, 0);
  const totalCredit = lines.reduce((sum, line) => sum + line.creditMinor, 0);
  const difference = totalDebit - totalCredit;
  const isBalanced = difference === 0 && lines.length >= 2;
  const everyLineOneSided = lines.every(
    (line) =>
      (line.debitMinor > 0 && line.creditMinor === 0) ||
      (line.creditMinor > 0 && line.debitMinor === 0),
  );
  const checks: JournalCheck[] = [
    { label: "PERIOD OPEN", value: periodOpen ? "OPEN" : "CLOSED", ok: periodOpen },
    {
      label: "BALANCED",
      value: isBalanced ? "BALANCED" : `DIFF ${formatMinorGBP(Math.abs(difference))}`,
      ok: isBalanced,
    },
    {
      label: "TWO OR MORE LINES",
      value: String(lines.length).padStart(2, "0"),
      ok: lines.length >= 2,
    },
    {
      label: "ONE-SIDED LINES",
      value: everyLineOneSided ? "YES" : "NO",
      ok: everyLineOneSided,
    },
    {
      label: "ACCOUNTS POSTABLE",
      value: accountsPostable ? "YES" : "NO",
      ok: accountsPostable,
    },
  ];
  const canPost = checks.every((check) => check.ok);

  return (
    <div className={cn("document-layout", className)}>
      <div className="stack">
        <Panel aria-labelledby="journal-meta-title">
          <PanelHead title="JOURNAL" id="journal-meta-title" meta={period} />
          <div className="doc-meta-grid">
            <div className="doc-meta-cell">
              <span className="doc-meta-label">JOURNAL</span>
              <span className="doc-meta-value">{number}</span>
            </div>
            <div className="doc-meta-cell">
              <span className="doc-meta-label">DATE</span>
              <span className="doc-meta-value">{date}</span>
            </div>
            <div className="doc-meta-cell">
              <span className="doc-meta-label">PERIOD</span>
              <span className="doc-meta-value">{period}</span>
            </div>
            <div className="doc-meta-cell">
              <span className="doc-meta-label">REFERENCE</span>
              <span className="doc-meta-value">{reference}</span>
            </div>
            <div className="doc-meta-cell">
              <span className="doc-meta-label">DESCRIPTION</span>
              <span className="doc-meta-value is-dim">{description}</span>
            </div>
          </div>
        </Panel>

        <Panel aria-labelledby="journal-lines-title">
          <PanelHead
            title="LINES"
            id="journal-lines-title"
            meta={`${String(lines.length).padStart(2, "0")} LINES`}
          />
          <div className="table-scroll">
            <table className="data-table doc-table">
              <caption className="sr-only">
                Journal lines with account, description, debit and credit.
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="col-account">ACCOUNT</th>
                  <th scope="col">DESCRIPTION</th>
                  <th scope="col" className="num col-debit">DEBIT</th>
                  <th scope="col" className="num col-credit">CREDIT</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.id}>
                    <td className="col-account">{line.account}</td>
                    <td className="desc">{line.description}</td>
                    <td className="num">{line.debitMinor ? formatMinorGBP(line.debitMinor) : ""}</td>
                    <td className="num">{line.creditMinor ? formatMinorGBP(line.creditMinor) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="doc-summary">
            <div className="doc-summary-left">
              <p className="doc-summary-note">
                <strong>{String(lines.length).padStart(2, "0")}</strong> LINES ·
                POSTED ON ENTRY · CORRECTIONS BY REVERSING JOURNAL
              </p>
            </div>
            <div className="doc-totals">
              <dl className="totals-list">
                <div className="totals-row">
                  <dt>TOTAL DEBIT</dt>
                  <dd>{formatMinorGBP(totalDebit)}</dd>
                </div>
                <div className="totals-row">
                  <dt>TOTAL CREDIT</dt>
                  <dd>{formatMinorGBP(totalCredit)}</dd>
                </div>
                <div className="totals-row is-total">
                  <dt>DIFFERENCE</dt>
                  <dd className={isBalanced ? "journal-balanced" : "journal-unbalanced"}>
                    {isBalanced
                      ? "[ BALANCED ]"
                      : `OUT OF BALANCE [ ${formatMinorGBP(Math.abs(difference))} ]`}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </Panel>
      </div>

      <aside className="rail" aria-label="Journal checks">
        <Panel aria-labelledby="journal-checks-title">
          <PanelHead title="CHECKS" id="journal-checks-title" meta="BEFORE POSTING" />
          <PanelBody>
            <ul className="checks-list">
              {checks.map((check) => (
                <li key={check.label} className={check.ok ? "check-ok" : "check-warn"}>
                  <StatusDot tone={check.ok ? "bright" : "faint"} />
                  <span className="check-label">{check.label}</span>
                  <span className="check-value">{check.value}</span>
                </li>
              ))}
            </ul>
            <p className="checks-note">
              A JOURNAL POSTS ON ENTRY. THERE IS NO DRAFT STATE.
            </p>
          </PanelBody>
          <PanelFoot>
            <Button variant="primary" className="btn-block" disabled={!canPost} onClick={onPost}>
              [ POST ]
            </Button>
          </PanelFoot>
        </Panel>
      </aside>
    </div>
  );
}
