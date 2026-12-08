import { useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Panel, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import {
  importJournalsCsv,
  reverseJournal,
  type JournalOut,
  type JournalStatus,
} from "./api";
import {
  apiErrorMessage,
  importRowErrors,
  isUnauthenticated,
} from "./errors";
import { formatDate, formatMoneyGBP } from "./format";
import { journalsQueryOptions } from "./queries";
import { ReverseJournalDialog } from "./reverse-journal-dialog";

export interface JournalListPageProps {
  canCreate: boolean;
  canReverse: boolean;
}

const PAGE_SIZE = 20;

export function JournalListPage({ canCreate, canReverse }: JournalListPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [searchInput, setSearchInput] = useState("");
  const [statusInput, setStatusInput] = useState<JournalStatus | "">("");
  const [applied, setApplied] = useState<{
    search: string;
    status: JournalStatus | "";
  }>({ search: "", status: "" });
  const [page, setPage] = useState(1);
  const [pendingReverse, setPendingReverse] = useState<JournalOut | null>(null);
  const [reverseError, setReverseError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importRows, setImportRows] = useState<string[]>([]);

  const query = useQuery(
    journalsQueryOptions({
      page,
      pageSize: PAGE_SIZE,
      search: applied.search || undefined,
      status: applied.status,
    }),
  );

  const invalidateJournals = () => {
    void queryClient.invalidateQueries({ queryKey: ["ledger", "journals"] });
    void queryClient.invalidateQueries({ queryKey: ["ledger", "journal"] });
  };

  const reverse = useMutation({
    mutationFn: (input: { journal: JournalOut; description: string }) =>
      reverseJournal(input.journal.id, {
        description: input.description || undefined,
      }),
    onSuccess: () => {
      invalidateJournals();
      showToast("JOURNAL REVERSED.");
      setPendingReverse(null);
      setReverseError(null);
    },
    onError: (error) => {
      setReverseError(
        apiErrorMessage(error, "THE JOURNAL COULD NOT BE REVERSED."),
      );
    },
  });

  const importCsv = useMutation({
    mutationFn: (file: File) => importJournalsCsv(file),
    onSuccess: (created) => {
      invalidateJournals();
      showToast("JOURNAL IMPORTED AND POSTED.");
      setImportError(null);
      setImportRows([]);
      void navigate({
        to: "/finance/journals/$journalId",
        params: { journalId: created.id },
      });
    },
    onError: (error) => {
      setImportError(
        apiErrorMessage(error, "THE JOURNAL IMPORT WAS REJECTED."),
      );
      setImportRows(importRowErrors(error));
    },
  });

  const columns: DataTableColumn<JournalOut>[] = [
    {
      key: "number",
      header: "JOURNAL",
      render: (row) => (
        <Link
          className="row-link"
          to="/finance/journals/$journalId"
          params={{ journalId: row.id }}
        >
          {row.journal_number ?? "—"}
        </Link>
      ),
    },
    {
      key: "dates",
      header: "DATES",
      render: (row) => (
        <span>
          {formatDate(row.document_date)} · {formatDate(row.accounting_date)}
        </span>
      ),
    },
    {
      key: "description",
      header: "DESCRIPTION",
      render: (row) => row.description ?? "—",
    },
    {
      key: "totalDebit",
      header: "DEBIT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.total_debit),
    },
    {
      key: "totalCredit",
      header: "CREDIT",
      numeric: true,
      render: (row) => formatMoneyGBP(row.total_credit),
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill
          tone={row.status === "POSTED" ? "success" : "muted"}
          done={row.status === "POSTED"}
        >
          {row.status}
        </StatusPill>
      ),
    },
    {
      key: "flags",
      header: "FLAGS",
      render: (row) => (
        <span className="row-flags">
          {row.is_closing ? <StatusPill tone="warning">CLOSING</StatusPill> : null}
          {!row.is_closing ? "—" : null}
        </span>
      ),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          <Link
            className="row-action"
            to="/finance/journals/$journalId"
            params={{ journalId: row.id }}
          >
            [ VIEW ]
          </Link>
          {row.status === "POSTED" && canReverse && !row.is_closing ? (
            <button
              type="button"
              className="row-action"
              onClick={() => {
                setReverseError(null);
                setPendingReverse(row);
              }}
            >
              [ REVERSE ]
            </button>
          ) : null}
          {row.status === "REVERSED" && row.reversed_by_id ? (
            <Link
              className="row-action"
              to="/finance/journals/$journalId"
              params={{ journalId: row.reversed_by_id }}
            >
              REVERSED BY »
            </Link>
          ) : null}
        </span>
      ),
    },
  ];

  const filterActive = applied.search !== "" || applied.status !== "";

  return (
    <>
      <PageHeader
        title="JOURNALS"
        subtitle="POSTED ON ENTRY · CORRECTIONS BY REVERSING JOURNAL"
        breadcrumbs={[{ label: "FINANCE" }, { label: "JOURNALS" }]}
        actions={
          canCreate ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                aria-label="Import journal CSV"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) {
                    setImportError(null);
                    setImportRows([]);
                    importCsv.mutate(file);
                  }
                }}
              />
              <Button
                disabled={importCsv.isPending}
                onClick={() => fileInputRef.current?.click()}
              >
                {importCsv.isPending ? "[ IMPORTING ... ]" : "[ IMPORT CSV ]"}
              </Button>
              <Link className="btn btn-primary" to="/finance/journals/new">
                [ NEW JOURNAL ]
              </Link>
            </>
          ) : (
            <span className="cell-sub" data-testid="journal-list-read-only">
              READ ONLY · accounting:journal:create REQUIRED
            </span>
          )
        }
      />
      {importError ? (
        <div className="error-state" role="alert">
          [!] {importError}
          {importRows.length > 0 ? (
            <ul>
              {importRows.map((rowError) => (
                <li key={rowError}>{rowError}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <Panel aria-labelledby="journals-title">
        <PanelHead
          title="JOURNAL REGISTER"
          id="journals-title"
          meta={query.data ? `${query.data.pagination.total} RECORDS` : "LOADING"}
        />
        <form
          className="filter-bar"
          aria-label="Journal filters"
          onSubmit={(event) => {
            event.preventDefault();
            setPage(1);
            setApplied({ search: searchInput.trim(), status: statusInput });
          }}
        >
          <div className="filter-field filter-search">
            <label htmlFor="journal-search">SEARCH</label>
            <Input
              id="journal-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="SEARCH NUMBER OR DESCRIPTION"
            />
          </div>
          <div className="filter-field">
            <label htmlFor="journal-status">STATUS</label>
            <Select
              id="journal-status"
              value={statusInput}
              onChange={(event) =>
                setStatusInput(event.target.value as JournalStatus | "")
              }
            >
              <option value="">ALL</option>
              <option value="POSTED">POSTED</option>
              <option value="REVERSED">REVERSED</option>
            </Select>
          </div>
          <div className="filter-actions">
            <Button type="submit">[ APPLY ]</Button>
            <Button
              onClick={() => {
                setSearchInput("");
                setStatusInput("");
                setApplied({ search: "", status: "" });
                setPage(1);
              }}
            >
              [ RESET ]
            </Button>
          </div>
        </form>
        {query.isPending ? (
          <div className="empty-state">
            <strong>LOADING JOURNALS</strong>
            READING THE JOURNAL REGISTER.
          </div>
        ) : query.isError ? (
          <div className="panel-body">
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(query.error, "THE JOURNAL LIST COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button onClick={() => void query.refetch()}>[ RETRY ]</Button>
              {isUnauthenticated(query.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <DataTable
            columns={columns}
            rows={query.data.data}
            getRowKey={(row) => row.id}
            caption="Posted journals with number, dates, description, totals, status and closing flag."
            emptyTitle={filterActive ? "NO MATCHING JOURNALS" : "NO JOURNALS"}
            emptyMessage={
              filterActive
                ? "NO MATCHES FOR THE CURRENT FILTERS."
                : "NO JOURNALS HAVE BEEN POSTED YET."
            }
          />
        )}
        {query.data ? (
          <PanelFoot>
            <Pagination
              page={query.data.pagination.page}
              pageSize={query.data.pagination.page_size}
              total={query.data.pagination.total}
              onPageChange={setPage}
              unit="JOURNALS"
            />
          </PanelFoot>
        ) : null}
      </Panel>
      <ReverseJournalDialog
        open={pendingReverse !== null}
        journalLabel={
          pendingReverse
            ? pendingReverse.journal_number ?? pendingReverse.id
            : ""
        }
        busy={reverse.isPending}
        error={reverseError}
        onConfirm={(description) => {
          if (pendingReverse) {
            reverse.mutate({ journal: pendingReverse, description });
          }
        }}
        onClose={() => {
          if (!reverse.isPending) {
            setPendingReverse(null);
            setReverseError(null);
          }
        }}
      />
    </>
  );
}
