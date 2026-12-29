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
import { t } from "@/lib/labels";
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
      showToast(editing ? t("ledger.template-saved", "Template saved.") : t("common.template-created", "Template created."));
      void navigate({ to: "/finance/templates" });
    },
    onError: (error) => {
      setFormError(
        apiErrorMessage(error, t("common.the-template-could-not-be-saved", "The template could not be saved.")),
      );
    },
  });

  const deactivate = useMutation({
    mutationFn: () =>
      deactivateJournalTemplateAndInvalidate(queryClient, templateId ?? ""),
    onSuccess: () => {
      showToast(t("ledger.template-deactivated", "Template deactivated."));
      setPendingDeactivate(false);
      void navigate({ to: "/finance/templates" });
    },
    onError: (error) => {
      setDeactivateError(
        apiErrorMessage(error, t("ledger.the-template-could-not-be-deactivated", "The template could not be deactivated.")),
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
          title={t("ledger.edit-template", "Edit template")}
          subtitle={t("ledger.loading-template-2", "Loading template")}
          breadcrumbs={[
            { label: t("ledger.finance", "Finance") },
            { label: t("ledger.templates", "Templates"), to: "/finance/templates" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <div className="empty-state">
          <strong>{t("ledger.loading-template-2", "Loading template")}</strong>
          {t("ledger.reading-the-journal-template", "Reading the journal template.")}
        </div>
      </>
    );
  }

  if (editing && templateQuery.isError) {
    return (
      <>
        <PageHeader
          title={t("ledger.edit-template", "Edit template")}
          subtitle={t("ledger.the-template-could-not-be-loaded-2", "The template could not be loaded")}
          breadcrumbs={[
            { label: t("ledger.finance", "Finance") },
            { label: t("ledger.templates", "Templates"), to: "/finance/templates" },
            { label: t("common.edit", "Edit") },
          ]}
        />
        <Panel aria-labelledby="template-load-error">
          <PanelHead title={t("ledger.template", "Template")} id="template-load-error" meta="" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(
                templateQuery.error,
                t("ledger.the-template-could-not-be-loaded", "The template could not be loaded."),
              )}
            </div>
            <div className="form-actions">
              <Button onClick={() => void templateQuery.refetch()}>
                {t("common.action-retry", "Retry")}
              </Button>
              {isUnauthenticated(templateQuery.error) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
              <Link className="btn" to="/finance/templates">
                {t("ledger.back-to-templates", "Back to templates")}
              </Link>
            </div>
          </PanelBody>
        </Panel>
      </>
    );
  }

  const title = editing ? (template?.name ?? t("ledger.edit-template", "Edit template")) : t("common.new-template", "New template");

  return (
    <>
      <PageHeader
        documentRail
        title={title}
        subtitle={t(
          "ledger.no-accounting-effect-lines-must-balance-deactivated",
          "No accounting effect · Lines must balance · Deactivated, never deleted",
        )}
        breadcrumbs={[
          { label: t("ledger.finance", "Finance") },
          { label: t("ledger.templates", "Templates"), to: "/finance/templates" },
          { label: title },
        ]}
        unsaved={isDirty}
        actions={
          <>
            <Link className="btn" to="/finance/templates">
              {t("common.cancel", "Cancel")}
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
                {save.isPending ? t("common.action-saving", "Saving…") : t("common.action-save", "Save")}
              </Button>
            ) : (
              <span className="cell-sub" data-testid="template-read-only">
                {t(
                  "ledger.read-only-accounting-template-edit-required",
                  "Read only · accounting:template:edit required",
                )}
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
          <Panel aria-labelledby="template-meta-title">
            <PanelHead title={t("ledger.template", "Template")} id="template-meta-title" meta={t("ledger.lines-only", "Lines only")} />
            <div className="doc-meta-grid">
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("ledger.name", "Name *")}</span>
                <Input
                  id="template-name"
                  aria-label={t("ledger.template-name", "Template name")}
                  value={name}
                  autoComplete="off"
                  disabled={!canEdit}
                  placeholder={t("ledger.e-g-monthly-rent-accrual", "e.g. Monthly rent accrual")}
                  aria-invalid={nameValid ? undefined : true}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("common.description", "Description")}</span>
                <Input
                  id="template-description"
                  aria-label={t("ledger.template-description", "Template description")}
                  value={description}
                  autoComplete="off"
                  disabled={!canEdit}
                  placeholder={t("common.optional", "Optional")}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </div>
              <div className="doc-meta-cell">
                <span className="doc-meta-label">{t("ledger.effect", "Effect")}</span>
                <span className="doc-meta-value is-dim">
                  {t("ledger.none-until-a-journal-posts-it", "None until a journal posts it")}
                </span>
              </div>
            </div>
          </Panel>

          <Panel aria-labelledby="template-lines-title">
            <PanelHead
              title={t("common.lines", "Lines")}
              id="template-lines-title"
              meta={t("common.count-lines", "{count} lines", { count: String(lines.length).padStart(2, "0") })}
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

        <aside className="rail" aria-label={t("ledger.template-checks", "Template checks")}>
          <Panel aria-labelledby="template-checks-title">
            <PanelHead
              title={t("common.checks", "Checks")}
              id="template-checks-title"
              meta={t("ledger.before-saving", "Before saving")}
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
                  <span className="check-label">{t("common.name", "Name")}</span>
                  <span className="check-value">
                    {nameValid ? t("common.yes", "Yes") : t("common.no", "No")}
                  </span>
                </li>
              </ul>
              <p className="checks-note">
                {t(
                  "ledger.a-template-has-no-accounting-effect-and",
                  "A template has no accounting effect and no schedule. System, header and control accounts are rejected by the server.",
                )}
              </p>
              {template ? (
                <p className="rail-status">
                  <StatusPill tone={template.is_active ? "default" : "muted"}>
                    {template.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}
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
                  {t("common.action-deactivate", "Deactivate")}
                </Button>
              ) : null}
            </PanelFoot>
          </Panel>
        </aside>
      </div>

      <ConfirmDialog
        open={pendingDeactivate}
        title={t("ledger.deactivate-template", "Deactivate template")}
        description={
          template
            ? t("ledger.confirm-deactivate-template", "{name}. The template is deactivated, not deleted.", { name: template.name })
            : undefined
        }
        confirmLabel={t("common.action-deactivate", "Deactivate")}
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
