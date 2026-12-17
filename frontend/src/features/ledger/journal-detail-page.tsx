import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { reverseJournal } from "./api";
import { dimensionSourceLabel } from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { formatDate, formatMoneyGBP } from "./format";
import { journalQueryOptions } from "./queries";
import { ReverseJournalDialog } from "./reverse-journal-dialog";
import { ScheduledReversalPanel } from "./scheduled-reversal-panel";

export interface JournalDetailPageProps {
  journalId: string;
  canReverse: boolean;
  /** accounting:recurring:post or accounting:period:reopen. */
  canCancelScheduledReversal?: boolean;
}

export function JournalDetailPage({
  journalId,
  canReverse,
  canCancelScheduledReversal = false,
}: JournalDetailPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);

  const query = useQuery(journalQueryOptions(journalId));
  const journal = query.data;

  const reverse = useMutation({
    mutationFn: (description: string) =>
      reverseJournal(journalId, {
        description: description || undefined,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["ledger", "journals"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger", "journal"] });
      // A manual reversal cancels any pending scheduled reversal server-side.
      void queryClient.invalidateQueries({
        queryKey: ["ledger", "journal-scheduled-reversal"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["ledger", "scheduled-reversals"],
      });
      showToast("JOURNAL REVERSED.");
      setReverseOpen(false);
      setReverseError(null);
    },
    onError: (error) => {
      setReverseError(
        apiErrorMessage(error, "THE JOURNAL COULD NOT BE REVERSED."),
      );
    },
  });

  if (query.isPending) {
    return (
      <>
        <PageHeader
          title="JOURNAL"
          subtitle="LOADING JOURNAL"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "JOURNALS", to: "/finance/journals" },
            { label: "JOURNAL" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING JOURNAL</strong>
          READING THE JOURNAL REGISTER.
        </div>
      </>
    );
  }

  if (query.isError || !journal) {
    return (
      <>
        <PageHeader
          title="JOURNAL"
          subtitle="THE JOURNAL COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "JOURNALS", to: "/finance/journals" },
            { label: "JOURNAL" },
          ]}
        />
        <Panel aria-labelledby="journal-load-error">
          <PanelHead title="JOURNAL" id="journal-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE JOURNAL COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/finance/journals">
                [ BACK TO JOURNALS ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const title = journal.journal_number ?? "JOURNAL";
  const canReverseThis =
    canReverse && journal.status === "POSTED" && !journal.is_closing;

  return (
    <>
      <PageHeader
        documentRail
        title={title}
        subtitle="POSTED ON ENTRY · CORRECTIONS BY REVERSING JOURNAL"
        breadcrumbs={[
          { label: "FINANCE" },
          { label: "JOURNALS", to: "/finance/journals" },
          { label: title },
        ]}
        actions={
          <span className="doc-status-line">
            <StatusPill
              tone={journal.status === "POSTED" ? "success" : "muted"}
              done={journal.status === "POSTED"}
            >
              {journal.status}
            </StatusPill>
            {journal.is_closing ? (
              <StatusPill tone="warning">CLOSING</StatusPill>
            ) : null}
          </span>
        }
      />
      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="journal-meta-title">
            <PanelHead title="JOURNAL" id="journal-meta-title" meta={journal.status} />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">JOURNAL</span>
                <span className="doc-meta-value">
                  {journal.journal_number ?? "—"}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">DOCUMENT DATE</span>
                <span className="doc-meta-value">
                  {formatDate(journal.document_date)}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">ACCOUNTING DATE</span>
                <span className="doc-meta-value">
                  {formatDate(journal.accounting_date)}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">STATUS</span>
                <span className="doc-meta-value">{journal.status}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">DESCRIPTION</span>
                <span className="doc-meta-value is-dim">
                  {journal.description ?? "—"}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">SOURCE</span>
                <span className="doc-meta-value is-dim">
                  {journal.source_type
                    ? `${journal.source_type} · ${journal.source_id ?? "—"}`
                    : "—"}
                </span>
              </div>
            </div>
          </Panel>

          <Panel aria-labelledby="journal-lines-title">
            <PanelHead
              title="LINES"
              id="journal-lines-title"
              meta={`${String(journal.lines.length).padStart(2, "0")} LINES`}
            />
            <div className="table-scroll">
              <table className="data-table doc-table journal-lines-table">
                <caption className="sr-only">
                  Journal lines with account, description, debit, credit and
                  dimensions.
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className="col-account">
                      ACCOUNT
                    </th>
                    <th scope="col">DESCRIPTION</th>
                    <th scope="col" className="num col-debit">
                      DEBIT
                    </th>
                    <th scope="col" className="num col-credit">
                      CREDIT
                    </th>
                    <th scope="col" className="col-dimensions">
                      DIMENSIONS
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {journal.lines.map((line) => (
                    <tr key={line.id}>
                      <td className="col-account">
                        {line.account_code} · {line.account_name}
                      </td>
                      <td className="desc">{line.description ?? "—"}</td>
                      <td className="num">
                        {formatMoneyGBP(line.debit) === "£0.00"
                          ? ""
                          : formatMoneyGBP(line.debit)}
                      </td>
                      <td className="num">
                        {formatMoneyGBP(line.credit) === "£0.00"
                          ? ""
                          : formatMoneyGBP(line.credit)}
                      </td>
                      <td className="col-dimensions">
                        {(line.dimensions ?? []).length > 0 ? (
                          <span className="dimension-list">
                            {(line.dimensions ?? []).map((entry) => (
                              <span
                                key={entry.dimension_id}
                                className="cell-sub"
                                data-testid={`journal-line-dimension-${entry.dimension_code}`}
                              >
                                {entry.dimension_code}={entry.value_code} ·{" "}
                                {dimensionSourceLabel(entry.source)}{" "}
                              </span>
                            ))}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="doc-summary">
              <div className="doc-summary-left">
                <p className="doc-summary-note">
                  <strong>
                    {String(journal.lines.length).padStart(2, "0")}
                  </strong>{" "}
                  LINES · POSTED ON ENTRY · CORRECTIONS BY REVERSING JOURNAL
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>TOTAL DEBIT</dt>
                    <dd>{formatMoneyGBP(journal.total_debit)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>TOTAL CREDIT</dt>
                    <dd>{formatMoneyGBP(journal.total_credit)}</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>DIFFERENCE</dt>
                    <dd className="journal-balanced">[ BALANCED ]</dd>
                  </div>
                </dl>
              </div>
            </div>
          </Panel>

          <ScheduledReversalPanel
            journalId={journalId}
            canCancel={canCancelScheduledReversal}
          />
        </div>

        <aside className="rail" aria-label="Journal status">
          <Panel aria-labelledby="journal-status-title">
            <PanelHead title="STATUS" id="journal-status-title" meta="LEDGER" />
            <PanelBody>
              <p className="rail-status">
                <StatusPill
                  tone={journal.status === "POSTED" ? "success" : "muted"}
                  done={journal.status === "POSTED"}
                >
                  {journal.status}
                </StatusPill>
                {journal.is_closing ? (
                  <StatusPill tone="warning">CLOSING</StatusPill>
                ) : null}
              </p>
              <dl>
                <div className="kv">
                  <dt>POSTED</dt>
                  <dd>{formatDate(journal.created_at)}</dd>
                </div>
                {journal.is_closing ? (
                  <div className="kv">
                    <dt>CLOSING YEAR</dt>
                    <dd>{journal.closing_fiscal_year_id ?? "—"}</dd>
                  </div>
                ) : null}
                {journal.reverses_id ? (
                  <div className="kv">
                    <dt>REVERSES</dt>
                    <dd>
                      <Link
                        className="row-link"
                        to="/finance/journals/$journalId"
                        params={{ journalId: journal.reverses_id }}
                      >
                        VIEW ORIGINAL JOURNAL
                      </Link>
                    </dd>
                  </div>
                ) : null}
                {journal.reversed_by_id ? (
                  <div className="kv">
                    <dt>REVERSED BY</dt>
                    <dd>
                      <Link
                        className="row-link"
                        to="/finance/journals/$journalId"
                        params={{ journalId: journal.reversed_by_id }}
                      >
                        VIEW REVERSAL JOURNAL
                      </Link>
                    </dd>
                  </div>
                ) : null}
              </dl>
              {canReverseThis ? (
                <Button
                  variant="danger"
                  className="btn-block"
                  onClick={() => {
                    setReverseError(null);
                    setReverseOpen(true);
                  }}
                >
                  [ REVERSE ]
                </Button>
              ) : null}
            </PanelBody>
          </Panel>
        </aside>
      </div>

      <ReverseJournalDialog
        open={reverseOpen}
        journalLabel={journal.journal_number ?? journal.id}
        busy={reverse.isPending}
        error={reverseError}
        onConfirm={(description) => reverse.mutate(description)}
        onClose={() => {
          if (!reverse.isPending) {
            setReverseOpen(false);
            setReverseError(null);
          }
        }}
      />
    </>
  );
}
