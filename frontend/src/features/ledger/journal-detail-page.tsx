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
import { sentenceCase } from "@/lib/wording";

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
      showToast("Journal reversed.");
      setReverseOpen(false);
      setReverseError(null);
    },
    onError: (error) => {
      setReverseError(
        apiErrorMessage(error, "The journal could not be reversed."),
      );
    },
  });

  if (query.isPending) {
    return (
      <>
        <PageHeader
          title="Journal"
          subtitle="Loading journal"
          breadcrumbs={[
            { label: "Finance" },
            { label: "Journals", to: "/finance/journals" },
            { label: "Journal" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading journal</strong>
          Reading the journal register.
        </div>
      </>
    );
  }

  if (query.isError || !journal) {
    return (
      <>
        <PageHeader
          title="Journal"
          subtitle="The journal could not be loaded"
          breadcrumbs={[
            { label: "Finance" },
            { label: "Journals", to: "/finance/journals" },
            { label: "Journal" },
          ]}
        />
        <Panel aria-labelledby="journal-load-error">
          <PanelHead title="Journal" id="journal-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(query.error, "The journal could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>Retry</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
              <Link className="btn" to="/finance/journals">
                Back to journals
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const title = journal.journal_number ?? "Journal";
  const canReverseThis =
    canReverse && journal.status === "POSTED" && !journal.is_closing;

  return (
    <>
      <PageHeader
        documentRail
        title={title}
        subtitle="Posted on entry · Corrections by reversing journal"
        breadcrumbs={[
          { label: "Finance" },
          { label: "Journals", to: "/finance/journals" },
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
              <StatusPill tone="warning">Closing</StatusPill>
            ) : null}
          </span>
        }
      />
      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="journal-meta-title">
            <PanelHead title="Journal" id="journal-meta-title" meta={sentenceCase(journal.status) ?? undefined} />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Journal</span>
                <span className="doc-meta-value">
                  {journal.journal_number ?? "—"}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Document date</span>
                <span className="doc-meta-value">
                  {formatDate(journal.document_date)}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Accounting date</span>
                <span className="doc-meta-value">
                  {formatDate(journal.accounting_date)}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Status</span>
                <span className="doc-meta-value">{sentenceCase(journal.status)}</span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Description</span>
                <span className="doc-meta-value is-dim">
                  {journal.description ?? "—"}
                </span>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Source</span>
                <span className="doc-meta-value is-dim">
                  {sentenceCase(journal.source_type) ?? "—"}
                </span>
              </div>
            </div>
          </Panel>

          <Panel aria-labelledby="journal-lines-title">
            <PanelHead
              title="Lines"
              id="journal-lines-title"
              meta={`${String(journal.lines.length).padStart(2, "0")} lines`}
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
                      Account
                    </th>
                    <th scope="col">Description</th>
                    <th scope="col" className="num col-debit">
                      Debit
                    </th>
                    <th scope="col" className="num col-credit">
                      Credit
                    </th>
                    <th scope="col" className="col-dimensions">
                      Dimensions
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
                  lines · Posted on entry · Corrections by reversing journal
                </p>
              </div>
              <div className="doc-totals">
                <dl className="totals-list">
                  <div className="totals-row">
                    <dt>Total debit</dt>
                    <dd>{formatMoneyGBP(journal.total_debit)}</dd>
                  </div>
                  <div className="totals-row">
                    <dt>Total credit</dt>
                    <dd>{formatMoneyGBP(journal.total_credit)}</dd>
                  </div>
                  <div className="totals-row is-total">
                    <dt>Difference</dt>
                    <dd className="journal-balanced">Balanced</dd>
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
            <PanelHead title="Status" id="journal-status-title" meta="Ledger" />
            <PanelBody>
              <p className="rail-status">
                <StatusPill
                  tone={journal.status === "POSTED" ? "success" : "muted"}
                  done={journal.status === "POSTED"}
                >
                  {journal.status}
                </StatusPill>
                {journal.is_closing ? (
                  <StatusPill tone="warning">Closing</StatusPill>
                ) : null}
              </p>
              <dl>
                <div className="kv">
                  <dt>Posted</dt>
                  <dd>{formatDate(journal.created_at)}</dd>
                </div>
                {journal.is_closing ? (
                  <div className="kv">
                    <dt>Closing year</dt>
                    <dd>{journal.closing_fiscal_year_id ?? "—"}</dd>
                  </div>
                ) : null}
                {journal.reverses_id ? (
                  <div className="kv">
                    <dt>Reverses</dt>
                    <dd>
                      <Link
                        className="row-link"
                        to="/finance/journals/$journalId"
                        params={{ journalId: journal.reverses_id }}
                      >
                        View original journal
                      </Link>
                    </dd>
                  </div>
                ) : null}
                {journal.reversed_by_id ? (
                  <div className="kv">
                    <dt>Reversed by</dt>
                    <dd>
                      <Link
                        className="row-link"
                        to="/finance/journals/$journalId"
                        params={{ journalId: journal.reversed_by_id }}
                      >
                        View reversal journal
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
                  Reverse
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
