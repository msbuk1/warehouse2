import { t, tx } from "@/lib/labels";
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
    { label: t("common.period-open", "Period open"), value: periodOpen ? t("common.open", "Open") : t("common.closed", "Closed"), ok: periodOpen },
    {
      label: t("common.balanced", "Balanced"),
      value: isBalanced ? t("common.balanced", "Balanced") : t(
        "common.diff-difference",
        "Diff {difference}",
        { difference: formatMinorGBP(Math.abs(difference)) },
      ),
      ok: isBalanced,
    },
    {
      label: t("common.two-or-more-lines", "Two or more lines"),
      value: String(lines.length).padStart(2, "0"),
      ok: lines.length >= 2,
    },
    {
      label: t("common.one-sided-lines", "One-sided lines"),
      value: everyLineOneSided ? t("common.yes", "Yes") : t("common.no", "No"),
      ok: everyLineOneSided,
    },
    {
      label: t("common.accounts-postable", "Accounts postable"),
      value: accountsPostable ? t("common.yes", "Yes") : t("common.no", "No"),
      ok: accountsPostable,
    },
  ];
  const canPost = checks.every((check) => check.ok);

  return (
    <div className={cn("document-layout", className)}>
      <div className="stack">
        <Panel aria-labelledby="journal-meta-title">
          <PanelHead title={t("common.journal", "Journal")} id="journal-meta-title" meta={period} />
          <div className="doc-meta-grid">
            <div className="doc-meta-cell">
              <span className="doc-meta-label">{t("common.journal", "Journal")}</span>
              <span className="doc-meta-value">{number}</span>
            </div>
            <div className="doc-meta-cell">
              <span className="doc-meta-label">{t("common.date", "Date")}</span>
              <span className="doc-meta-value">{date}</span>
            </div>
            <div className="doc-meta-cell">
              <span className="doc-meta-label">{t("common.period", "Period")}</span>
              <span className="doc-meta-value">{period}</span>
            </div>
            <div className="doc-meta-cell">
              <span className="doc-meta-label">{t("common.reference", "Reference")}</span>
              <span className="doc-meta-value">{reference}</span>
            </div>
            <div className="doc-meta-cell">
              <span className="doc-meta-label">{t("common.description", "Description")}</span>
              <span className="doc-meta-value is-dim">{description}</span>
            </div>
          </div>
        </Panel>

        <Panel aria-labelledby="journal-lines-title">
          <PanelHead
            title={t("common.lines", "Lines")}
            id="journal-lines-title"
            meta={t("common.count-lines", "{count} lines", { count: String(lines.length).padStart(2, "0") })}
          />
          <div className="table-scroll">
            <table className="data-table doc-table">
              <caption className="sr-only">
                {t(
                  "common.journal-lines-with-account-description-debit-and",
                  "Journal lines with account, description, debit and credit.",
                )}
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="col-account">{t("common.account", "Account")}</th>
                  <th scope="col">{t("common.description", "Description")}</th>
                  <th scope="col" className="num col-debit">{t("common.debit", "Debit")}</th>
                  <th scope="col" className="num col-credit">{t("common.credit", "Credit")}</th>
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
                {tx(
                  "common.count-lines-posted-on-entry-corrections-by",
                  "{count} lines · posted on entry · Corrections by reversing journal",
                  { count: <strong>{String(lines.length).padStart(2, "0")}</strong> },
                )}
              </p>
            </div>
            <div className="doc-totals">
              <dl className="totals-list">
                <div className="totals-row">
                  <dt>{t("common.total-debit", "Total debit")}</dt>
                  <dd>{formatMinorGBP(totalDebit)}</dd>
                </div>
                <div className="totals-row">
                  <dt>{t("common.total-credit", "Total credit")}</dt>
                  <dd>{formatMinorGBP(totalCredit)}</dd>
                </div>
                <div className="totals-row is-total">
                  <dt>{t("common.difference", "Difference")}</dt>
                  <dd className={isBalanced ? "journal-balanced" : "journal-unbalanced"}>
                    {isBalanced
                      ? t("common.balanced", "Balanced")
                      : t(
                        "common.out-of-balance-difference",
                        "Out of balance {difference}",
                        { difference: formatMinorGBP(Math.abs(difference)) },
                      )}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </Panel>
      </div>

      <aside className="rail" aria-label={t("common.journal-checks", "Journal checks")}>
        <Panel aria-labelledby="journal-checks-title">
          <PanelHead title={t("common.checks", "Checks")} id="journal-checks-title" meta={t("common.before-posting", "Before posting")} />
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
              {t(
                "common.a-journal-posts-on-entry-there-is",
                "A journal posts on entry. There is no draft state.",
              )}
            </p>
          </PanelBody>
          <PanelFoot>
            <Button variant="primary" className="btn-block" disabled={!canPost} onClick={onPost}>
              {t("common.action-post", "Post")}
            </Button>
          </PanelFoot>
        </Panel>
      </aside>
    </div>
  );
}
