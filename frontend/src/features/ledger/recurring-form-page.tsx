import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusDot } from "@/components/ui/status-dot";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import type { RecurringFrequency } from "./api";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { formatDate, todayISODate } from "./format";
import {
  JournalLineEditor,
  TemplateLinesReadOnly,
} from "./journal-line-editor";
import {
  assessDraftLines,
  blankDraftLine,
  draftLinesFromTemplateLines,
  toTemplateLineInputs,
  type DraftJournalLine,
} from "./journal-line-helpers";
import {
  accountsQueryOptions,
  createRecurringJournalAndInvalidate,
  deactivateRecurringJournalAndInvalidate,
  journalTemplateQueryOptions,
  journalTemplatesQueryOptions,
  recurringJournalQueryOptions,
  updateRecurringJournalAndInvalidate,
} from "./queries";

export interface RecurringFormPageProps {
  recurringId?: string;
  canEdit: boolean;
}

type SourceMode = "template" | "lines";

const FREQUENCIES: { value: RecurringFrequency; label: string }[] = [
  { value: "MONTHLY", label: "Monthly" },
  { value: "QUARTERLY", label: "Quarterly" },
  { value: "ANNUAL", label: "Annual" },
];

function dayValid(value: string): boolean {
  const day = Number(value);
  return (
    value.trim() !== "" &&
    Number.isInteger(day) &&
    day >= 1 &&
    day <= 31
  );
}

export function RecurringFormPage({
  recurringId,
  canEdit,
}: RecurringFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = recurringId !== undefined;

  const [name, setName] = useState("");
  const [frequency, setFrequency] = useState<RecurringFrequency>("MONTHLY");
  const [postingDay, setPostingDay] = useState("1");
  const [reversalDay, setReversalDay] = useState("1");
  const [startDate, setStartDate] = useState(todayISODate());
  const [endDate, setEndDate] = useState("");
  const [sourceMode, setSourceMode] = useState<SourceMode>("lines");
  const [templateId, setTemplateId] = useState("");
  const [lines, setLines] = useState<DraftJournalLine[]>([
    blankDraftLine(),
    blankDraftLine(),
  ]);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDeactivate, setPendingDeactivate] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [loadedScheduleId, setLoadedScheduleId] = useState<string | null>(
    null,
  );

  const recurringQuery = useQuery({
    ...recurringJournalQueryOptions(recurringId ?? ""),
    enabled: editing,
  });
  const schedule = recurringQuery.data;
  const templatesQuery = useQuery(journalTemplatesQueryOptions());
  const templateQuery = useQuery({
    ...journalTemplateQueryOptions(templateId),
    enabled: sourceMode === "template" && Boolean(templateId),
  });
  const accountsQuery = useQuery(accountsQueryOptions({ pageSize: 100 }));

  // Load the editing schedule into the form once, during render (the React
  // pattern for resetting state when a prop/query value changes).
  if (schedule && loadedScheduleId !== schedule.id) {
    setLoadedScheduleId(schedule.id);
    setName(schedule.name);
    setFrequency(schedule.frequency);
    setPostingDay(String(schedule.posting_day));
    setReversalDay(String(schedule.reversal_day));
    setStartDate(schedule.start_date.slice(0, 10));
    setEndDate(schedule.end_date ? schedule.end_date.slice(0, 10) : "");
    if (schedule.template_id) {
      setSourceMode("template");
      setTemplateId(schedule.template_id);
    } else {
      setSourceMode("lines");
      setLines(draftLinesFromTemplateLines(schedule.lines));
    }
  }

  const accounts = useMemo(
    () => accountsQuery.data?.data ?? [],
    [accountsQuery.data?.data],
  );
  const accountById = useMemo(
    () => new Map(accounts.map((row) => [row.id, row])),
    [accounts],
  );
  const assessment = assessDraftLines(lines, accountById);

  const templates = useMemo(
    () => templatesQuery.data?.data ?? [],
    [templatesQuery.data?.data],
  );
  const templateOptions = useMemo(() => {
    const active = templates.filter((row) => row.is_active);
    const current = templates.find((row) => row.id === templateId);
    if (current && !active.some((row) => row.id === current.id)) {
      return [current, ...active];
    }
    return active;
  }, [templates, templateId]);

  // Snapshot shown for the picked template: prefer the single-template
  // read, fall back to the list entry, then the editing schedule's lines.
  const snapshotLines =
    templateQuery.data?.lines ??
    templates.find((row) => row.id === templateId)?.lines ??
    (editing && schedule?.template_id === templateId
      ? schedule.lines
      : undefined);

  const nameValid = name.trim().length > 0;
  const datesValid =
    startDate.trim() !== "" && (endDate === "" || endDate >= startDate);
  const sourceValid =
    sourceMode === "template"
      ? Boolean(templateId)
      : assessment.canSubmit;
  const canSubmit =
    canEdit &&
    nameValid &&
    dayValid(postingDay) &&
    dayValid(reversalDay) &&
    datesValid &&
    sourceValid;

  const buildInput = () => ({
    name: name.trim(),
    template_id: sourceMode === "template" ? templateId : null,
    frequency,
    posting_day: Number(postingDay),
    start_date: startDate,
    end_date: endDate || null,
    reversal_day: Number(reversalDay),
    ...(sourceMode === "lines"
      ? { lines: toTemplateLineInputs(lines) }
      : {}),
  });

  const save = useMutation({
    mutationFn: () => {
      if (editing && recurringId) {
        return updateRecurringJournalAndInvalidate(
          queryClient,
          recurringId,
          buildInput(),
        );
      }
      return createRecurringJournalAndInvalidate(queryClient, buildInput());
    },
    onSuccess: () => {
      showToast(editing ? "Recurring journal saved." : "Recurring journal created.");
      void navigate({ to: "/finance/recurring" });
    },
    onError: (error) => {
      setFormError(
        apiErrorMessage(error, "The recurring journal could not be saved."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () =>
      deactivateRecurringJournalAndInvalidate(queryClient, recurringId ?? ""),
    onSuccess: () => {
      showToast("Recurring journal deactivated.");
      setPendingDeactivate(false);
      void navigate({ to: "/finance/recurring" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(
          error,
          "The recurring journal could not be deactivated.",
        ),
      );
    },
  });

  const isDirty =
    name.trim() !== "" ||
    lines.some(
      (line) =>
        line.accountId !== "" ||
        line.debit.trim() !== "" ||
        line.credit.trim() !== "",
    );

  if (editing && recurringQuery.isPending) {
    return (
      <>
        <PageHeader
          title="Edit recurring journal"
          subtitle="Loading recurring journal"
          breadcrumbs={[
            { label: "Finance" },
            { label: "Recurring", to: "/finance/recurring" },
            { label: "Edit" },
          ]}
        />
        <div className="empty-state">
          <strong>Loading recurring journal</strong>
          Reading the recurring schedule.
        </div>
      </>
    );
  }

  if (editing && recurringQuery.isError) {
    return (
      <>
        <PageHeader
          title="Edit recurring journal"
          subtitle="The recurring journal could not be loaded"
          breadcrumbs={[
            { label: "Finance" },
            { label: "Recurring", to: "/finance/recurring" },
            { label: "Edit" },
          ]}
        />
        <Panel aria-labelledby="recurring-load-error">
          <PanelHead title="Recurring journal" id="recurring-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                recurringQuery.error,
                "The recurring journal could not be loaded.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void recurringQuery.refetch()}>
                Retry
              </Button>
              {isUnauthenticated(recurringQuery.error) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
              <Link className="btn" to="/finance/recurring">
                Back to recurring
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const title = editing
    ? (schedule?.name ?? "Edit recurring journal")
    : "New recurring journal";

  const checks = [
    { label: "Name", ok: nameValid, value: nameValid ? "Yes" : "No" },
    {
      label: "Posting day 1-31",
      ok: dayValid(postingDay),
      value: dayValid(postingDay) ? "Yes" : "No",
    },
    {
      label: "Reversal day 1-31",
      ok: dayValid(reversalDay),
      value: dayValid(reversalDay) ? "Yes" : "No",
    },
    { label: "Dates", ok: datesValid, value: datesValid ? "Yes" : "No" },
    {
      label: "Source lines",
      ok: sourceValid,
      value: sourceValid ? "Yes" : "No",
    },
  ];

  return (
    <>
      <PageHeader
        documentRail
        title={title}
        subtitle="Suggestion only on the due date · Posting is the control · No approval"
        breadcrumbs={[
          { label: "Finance" },
          { label: "Recurring", to: "/finance/recurring" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/recurring">
              Cancel
            </Link>
            {canEdit ? (
              <Button
                variant="primary"
                disabled={!canSubmit || save.isPending}
                onClick={() => {
                  setFormError(null);
                  save.mutate();
                }}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="recurring-read-only">
                Read only · accounting:recurring:edit required
              </span>
            )}
          </>
        }
      />
      {formError ? (
        <div className="error-state" role="alert">
          {formError}
        </div>
      ) : null}
      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="recurring-meta-title">
            <PanelHead title="Schedule" id="recurring-meta-title" meta="Cadence" />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Name *</span>
                <Input
                  id="recurring-name"
                  aria-label="Recurring journal name"
                  value={name}
                  autoComplete="off"
                  disabled={!canEdit}
                  placeholder="e.g. Monthly rent"
                  aria-invalid={nameValid ? undefined : true}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Frequency</span>
                <Select
                  id="recurring-frequency"
                  aria-label="Frequency"
                  disabled={!canEdit}
                  value={frequency}
                  onChange={(event) =>
                    setFrequency(event.target.value as RecurringFrequency)
                  }
                >
                  {FREQUENCIES.map((entry) => (
                    <option key={entry.value} value={entry.value}>
                      {entry.label}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Posting day *</span>
                <Input
                  id="recurring-posting-day"
                  aria-label="Posting day"
                  type="number"
                  min={1}
                  max={31}
                  disabled={!canEdit}
                  value={postingDay}
                  aria-invalid={dayValid(postingDay) ? undefined : true}
                  onChange={(event) => setPostingDay(event.target.value)}
                />
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Reversal day *</span>
                <Input
                  id="recurring-reversal-day"
                  aria-label="Reversal day"
                  type="number"
                  min={1}
                  max={31}
                  disabled={!canEdit}
                  value={reversalDay}
                  aria-invalid={dayValid(reversalDay) ? undefined : true}
                  onChange={(event) => setReversalDay(event.target.value)}
                />
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">Start date *</span>
                <Input
                  id="recurring-start-date"
                  aria-label="Start date"
                  type="date"
                  disabled={!canEdit}
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                />
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">End date</span>
                <Input
                  id="recurring-end-date"
                  aria-label="End date"
                  type="date"
                  disabled={!canEdit}
                  value={endDate}
                  aria-invalid={datesValid ? undefined : true}
                  onChange={(event) => setEndDate(event.target.value)}
                />
              </div>
              {schedule ? (
                <>
                  <div className="doc-meta-cell">
                    <span className="doc-meta-label">Next run date</span>
                    <span className="doc-meta-value">
                      {formatDate(schedule.next_run_date)}
                    </span>
                  </div>
                  <div className="doc-meta-cell">
                    <span className="doc-meta-label">Status</span>
                    <span className="doc-meta-value">
                      {schedule.is_active ? "Active" : "Inactive"}
                    </span>
                  </div>
                </>
              ) : null}
            </div>
          </Panel>

          <Panel aria-labelledby="recurring-source-title">
            <PanelHead title="Source" id="recurring-source-title" meta="Lines or template" />
            <PanelBody>
              <div className="field">
                <span className="field-label" id="recurring-source-label">
                  Lines come from
                </span>
                <div
                  role="radiogroup"
                  aria-labelledby="recurring-source-label"
                  className="filter-actions"
                >
                  <label className="check-control">
                    <input
                      id="recurring-source-template"
                      type="radio"
                      name="recurring-source"
                      checked={sourceMode === "template"}
                      disabled={!canEdit}
                      onChange={() => setSourceMode("template")}
                    />
                    <span>Use template</span>
                  </label>
                  <label className="check-control">
                    <input
                      id="recurring-source-lines"
                      type="radio"
                      name="recurring-source"
                      checked={sourceMode === "lines"}
                      disabled={!canEdit}
                      onChange={() => setSourceMode("lines")}
                    />
                    <span>Use lines</span>
                  </label>
                </div>
              </div>
              {sourceMode === "template" ? (
                <div className="field">
                  <label htmlFor="recurring-template">Template *</label>
                  <Select
                    id="recurring-template"
                    aria-label="Template"
                    disabled={!canEdit || templatesQuery.isPending}
                    value={templateId}
                    onChange={(event) => setTemplateId(event.target.value)}
                  >
                    <option value="">
                      {templatesQuery.isPending
                        ? "Loading templates…"
                        : "Select template"}
                    </option>
                    {templateOptions.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name}
                      </option>
                    ))}
                  </Select>
                  {templatesQuery.isError ? (
                    <p className="field-error" role="alert">
                      The templates could not be loaded.
                    </p>
                  ) : null}
                  <p className="field-hint">
                    The template lines are copied as a snapshot when this
                    schedule is saved. Later template changes do not change
                    this schedule.
                  </p>
                </div>
              ) : null}
            </PanelBody>
            {sourceMode === "template" ? (
              snapshotLines && snapshotLines.length > 0 ? (
                <TemplateLinesReadOnly lines={snapshotLines} />
              ) : (
                <div className="empty-state">
                  <strong>No template lines</strong>
                  Pick a template to see its lines.
                </div>
              )
            ) : (
              <JournalLineEditor
                lines={lines}
                onChange={setLines}
                accounts={accounts}
                accountsLoading={accountsQuery.isPending}
                accountsError={accountsQuery.isError}
                idPrefix="recurring-line"
                disabled={!canEdit}
              />
            )}
          </Panel>
        </div>

        <aside className="rail" aria-label="Recurring checks">
          <Panel aria-labelledby="recurring-checks-title">
            <PanelHead title="Checks" id="recurring-checks-title" meta="Before saving" />
            <PanelBody>
              <ul className="checks-list">
                {checks.map((check) => (
                  <li
                    key={check.label}
                    className={check.ok ? "check-ok" : "check-warn"}
                  >
                    <StatusDot tone={check.ok ? "bright" : "faint"} />
                    <span className="check-label">{check.label}</span>
                    <span className="check-value">{check.value}</span>
                  </li>
                ))}
              </ul>
              <p className="checks-note">
                A due schedule creates a suggestion on the workbench. It never
                posts automatically. Posting a suggestion schedules one
                automatic reversal.
              </p>
              {schedule ? (
                <p className="rail-status">
                  <StatusPill tone={schedule.is_active ? "default" : "muted"}>
                    {schedule.is_active ? "Active" : "Inactive"}
                  </StatusPill>
                </p>
              ) : null}
            </PanelBody>
            {editing && canEdit && schedule?.is_active ? (
              <PanelFoot>
                <Button
                  variant="danger"
                  className="btn-block"
                  onClick={() => {
                    setDeactivateError(null);
                    setPendingDeactivate(true);
                  }}
                >
                  Deactivate
                </Button>
              </PanelFoot>
            ) : null}
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={pendingDeactivate}
        title="Deactivate recurring journal"
        description={
          schedule
            ? `${schedule.name}. No new suggestions are created after deactivation.`
            : undefined
        }
        confirmLabel="Deactivate"
        busy={deactivate.isPending}
        error={deactivateError}
        onConfirm={() => deactivate.mutate()}
        onClose={() => {
          if (!deactivate.isPending) {
            setPendingDeactivate(false);
            setDeactivateError(null);
          }
        }}
      />
    </>
  );
}
