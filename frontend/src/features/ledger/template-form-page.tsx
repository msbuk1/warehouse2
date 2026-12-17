import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { StatusDot } from "@/components/ui/status-dot";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import { JournalLineEditor } from "./journal-line-editor";
import {
  assessDraftLines,
  blankDraftLine,
  draftLinesFromTemplateLines,
  toTemplateLineInputs,
  type DraftJournalLine,
} from "./journal-line-helpers";
import {
  accountsQueryOptions,
  deactivateJournalTemplateAndInvalidate,
  createJournalTemplateAndInvalidate,
  journalTemplateQueryOptions,
  updateJournalTemplateAndInvalidate,
} from "./queries";

export interface TemplateFormPageProps {
  templateId?: string;
  canEdit: boolean;
}

export function TemplateFormPage({
  templateId,
  canEdit,
}: TemplateFormPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const editing = templateId !== undefined;

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [lines, setLines] = useState<DraftJournalLine[]>([
    blankDraftLine(),
    blankDraftLine(),
  ]);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDeactivate, setPendingDeactivate] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string | null>(null);
  const [loadedTemplateId, setLoadedTemplateId] = useState<string | null>(
    null,
  );

  const templateQuery = useQuery({
    ...journalTemplateQueryOptions(templateId ?? ""),
    enabled: editing,
  });
  const accountsQuery = useQuery(accountsQueryOptions({ pageSize: 100 }));
  const template = templateQuery.data;

  // Load the editing template into the form once, during render.
  if (template && loadedTemplateId !== template.id) {
    setLoadedTemplateId(template.id);
    setName(template.name);
    setDescription(template.description ?? "");
    setLines(draftLinesFromTemplateLines(template.lines));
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
  const nameValid = name.trim().length > 0;
  const canSubmit = canEdit && nameValid && assessment.canSubmit;

  const save = useMutation({
    mutationFn: () => {
      const input = {
        name: name.trim(),
        description: description.trim() || null,
        lines: toTemplateLineInputs(lines),
      };
      if (editing && templateId) {
        return updateJournalTemplateAndInvalidate(
          queryClient,
          templateId,
          input,
        );
      }
      return createJournalTemplateAndInvalidate(queryClient, input);
    },
    onSuccess: () => {
      showToast(editing ? "TEMPLATE SAVED." : "TEMPLATE CREATED.");
      void navigate({ to: "/finance/templates" });
    },
    onError: (error) => {
      setFormError(
        apiErrorMessage(error, "THE TEMPLATE COULD NOT BE SAVED."),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () =>
      deactivateJournalTemplateAndInvalidate(queryClient, templateId ?? ""),
    onSuccess: () => {
      showToast("TEMPLATE DEACTIVATED.");
      setPendingDeactivate(false);
      void navigate({ to: "/finance/templates" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, "THE TEMPLATE COULD NOT BE DEACTIVATED."),
      );
    },
  });

  const isDirty =
    name.trim() !== "" ||
    description.trim() !== "" ||
    lines.some(
      (line) =>
        line.accountId !== "" ||
        line.debit.trim() !== "" ||
        line.credit.trim() !== "" ||
        line.description.trim() !== "",
    );

  if (editing && templateQuery.isPending) {
    return (
      <>
        <PageHeader
          title="EDIT TEMPLATE"
          subtitle="LOADING TEMPLATE"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "TEMPLATES", to: "/finance/templates" },
            { label: "EDIT" },
          ]}
        />
        <div className="empty-state">
          <strong>LOADING TEMPLATE</strong>
          READING THE JOURNAL TEMPLATE.
        </div>
      </>
    );
  }

  if (editing && templateQuery.isError) {
    return (
      <>
        <PageHeader
          title="EDIT TEMPLATE"
          subtitle="THE TEMPLATE COULD NOT BE LOADED"
          breadcrumbs={[
            { label: "FINANCE" },
            { label: "TEMPLATES", to: "/finance/templates" },
            { label: "EDIT" },
          ]}
        />
        <Panel aria-labelledby="template-load-error">
          <PanelHead title="TEMPLATE" id="template-load-error" meta="[!]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(
                templateQuery.error,
                "THE TEMPLATE COULD NOT BE LOADED.",
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void templateQuery.refetch()}>
                [ RETRY ]
              </Button>
              {isUnauthenticated(templateQuery.error) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
              <Link className="btn" to="/finance/templates">
                [ BACK TO TEMPLATES ]
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const title = editing ? (template?.name ?? "EDIT TEMPLATE") : "NEW TEMPLATE";

  return (
    <>
      <PageHeader
        documentRail
        title={title}
        subtitle="NO ACCOUNTING EFFECT · LINES MUST BALANCE · DEACTIVATED, NEVER DELETED"
        breadcrumbs={[
          { label: "FINANCE" },
          { label: "TEMPLATES", to: "/finance/templates" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/templates">
              [ CANCEL ]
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
                {save.isPending ? "[ SAVING ... ]" : "[ SAVE ]"}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="template-read-only">
                READ ONLY · accounting:template:edit REQUIRED
              </span>
            )}
          </>
        }
      />
      {formError ? (
        <div className="error-state" role="alert">
          [!] {formError}
        </div>
      ) : null}
      <div className="document-layout">
        <div className="stack">
          <Panel aria-labelledby="template-meta-title">
            <PanelHead title="TEMPLATE" id="template-meta-title" meta="LINES ONLY" />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">NAME *</span>
                <Input
                  id="template-name"
                  aria-label="Template name"
                  value={name}
                  autoComplete="off"
                  disabled={!canEdit}
                  placeholder="E.G. MONTHLY RENT ACCRUAL"
                  aria-invalid={nameValid ? undefined : true}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">DESCRIPTION</span>
                <Input
                  id="template-description"
                  aria-label="Template description"
                  value={description}
                  autoComplete="off"
                  disabled={!canEdit}
                  placeholder="OPTIONAL"
                  onChange={(event) => setDescription(event.target.value)}
                />
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">EFFECT</span>
                <span className="doc-meta-value is-dim">
                  NONE UNTIL A JOURNAL POSTS IT
                </span>
              </div>
            </div>
          </Panel>

          <Panel aria-labelledby="template-lines-title">
            <PanelHead
              title="LINES"
              id="template-lines-title"
              meta={`${String(lines.length).padStart(2, "0")} LINES`}
            />
            <JournalLineEditor
              lines={lines}
              onChange={setLines}
              accounts={accounts}
              accountsLoading={accountsQuery.isPending}
              accountsError={accountsQuery.isError}
              idPrefix="template-line"
              disabled={!canEdit}
            />
          </Panel>
        </div>

        <aside className="rail" aria-label="Template checks">
          <Panel aria-labelledby="template-checks-title">
            <PanelHead
              title="CHECKS"
              id="template-checks-title"
              meta="BEFORE SAVING"
            />
            <PanelBody>
              <ul className="checks-list">
                {assessment.checks.map((check) => (
                  <li
                    key={check.label}
                    className={check.ok ? "check-ok" : "check-warn"}
                  >
                    <StatusDot tone={check.ok ? "bright" : "faint"} />
                    <span className="check-label">{check.label}</span>
                    <span className="check-value">{check.value}</span>
                  </li>
                ))}
                <li className={nameValid ? "check-ok" : "check-warn"}>
                  <StatusDot tone={nameValid ? "bright" : "faint"} />
                  <span className="check-label">NAME</span>
                  <span className="check-value">
                    {nameValid ? "YES" : "NO"}
                  </span>
                </li>
              </ul>
              <p className="checks-note">
                A TEMPLATE HAS NO ACCOUNTING EFFECT AND NO SCHEDULE. SYSTEM,
                HEADER AND CONTROL ACCOUNTS ARE REJECTED BY THE SERVER.
              </p>
              {template ? (
                <p className="rail-status">
                  <StatusPill tone={template.is_active ? "default" : "muted"}>
                    {template.is_active ? "ACTIVE" : "INACTIVE"}
                  </StatusPill>
                </p>
              ) : null}
            </PanelBody>
            <PanelFoot>
              {editing && canEdit && template?.is_active ? (
                <Button
                  variant="danger"
                  className="btn-block"
                  onClick={() => {
                    setDeactivateError(null);
                    setPendingDeactivate(true);
                  }}
                >
                  [ DEACTIVATE ]
                </Button>
              ) : null}
            </PanelFoot>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={pendingDeactivate}
        title="DEACTIVATE TEMPLATE"
        description={
          template
            ? `${template.name}. THE TEMPLATE IS DEACTIVATED, NOT DELETED.`
            : undefined
        }
        confirmLabel="[ DEACTIVATE ]"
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
