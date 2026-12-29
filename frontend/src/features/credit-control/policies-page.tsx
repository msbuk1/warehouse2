import { useId, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Panel, PanelBody, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { StatusPill } from "@/components/ui/status-pill";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { t } from "@/lib/labels";
import {
  activateReminderPolicy,
  createMessageTemplate,
  createReminderPolicy,
  createReminderPolicyStep,
  deleteReminderPolicyStep,
  patchMessageTemplate,
  patchReminderPolicy,
  patchReminderPolicyStep,
  type MessageTemplateOut,
  type ReminderPolicyOut,
  type ReminderPolicyStepOut,
} from "./api";
import { TEMPLATE_TOKEN_HINT } from "./constants";
import { apiErrorMessage, isUnauthenticated } from "./errors";
import {
  messageTemplatesQueryOptions,
  reminderPoliciesQueryOptions,
} from "./queries";

export interface PoliciesPageProps {
  canManage: boolean;
}

/**
 * Reminder policies and message templates admin (feature 25): policy
 * list with activation, an ordered-steps editor for the selected
 * policy, and template create/edit where unknown merge tokens are
 * surfaced from the server (422) inside the dialog.
 */
export function PoliciesPage({ canManage }: PoliciesPageProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const stepTitleId = useId();
  const templateTitleId = useId();

  const policiesQuery = useQuery(reminderPoliciesQueryOptions());
  const templatesQuery = useQuery(messageTemplatesQueryOptions());
  const policies = policiesQuery.data?.data ?? [];
  const templates = templatesQuery.data?.data ?? [];
  const templateById = new Map(templates.map((t) => [t.id, t]));

  const [selectedPolicyId, setSelectedPolicyId] = useState("");
  const selectedPolicy =
    policies.find((p) => p.id === selectedPolicyId) ?? policies[0];

  const [newPolicyName, setNewPolicyName] = useState("");
  const [rename, setRename] = useState<string | null>(null);
  const [activateTarget, setActivateTarget] = useState<ReminderPolicyOut | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({
      queryKey: ["credit-control", "reminder-policies"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["credit-control", "message-templates"],
    });
  };

  const createPolicy = useMutation({
    mutationFn: (name: string) => createReminderPolicy(name),
    onSuccess: (policy) => {
      showToast(t(
        "credit-control.reminder-policy-created-inactive-add-steps-then",
        "Reminder policy created inactive. Add steps, then activate it.",
      ));
      setNewPolicyName("");
      setSelectedPolicyId(policy.id);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, t("credit-control.the-policy-could-not-be-created", "The policy could not be created."))),
  });

  const renamePolicy = useMutation({
    mutationFn: (input: { id: string; name: string }) =>
      patchReminderPolicy(input.id, input.name),
    onSuccess: () => {
      showToast(t("credit-control.policy-renamed", "Policy renamed."));
      setRename(null);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, t("credit-control.the-policy-could-not-be-renamed", "The policy could not be renamed."))),
  });

  const activate = useMutation({
    mutationFn: (id: string) => activateReminderPolicy(id),
    onSuccess: () => {
      showToast(t(
        "credit-control.reminder-policy-activated-other-policies-were-deactivated",
        "Reminder policy activated. Other policies were deactivated.",
      ));
      setActivateTarget(null);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, t("credit-control.the-policy-could-not-be-activated", "The policy could not be activated."))),
  });

  // Step editor dialog -------------------------------------------------------
  const [stepOpen, setStepOpen] = useState(false);
  const [editingStep, setEditingStep] = useState<ReminderPolicyStepOut | null>(null);
  const [stepDays, setStepDays] = useState("");
  const [stepInterval, setStepInterval] = useState("");
  const [stepTemplateId, setStepTemplateId] = useState("");
  const [stepActive, setStepActive] = useState(true);
  const [stepError, setStepError] = useState<string | null>(null);

  const openNewStep = () => {
    setEditingStep(null);
    setStepDays("");
    setStepInterval("");
    setStepTemplateId(templates[0]?.id ?? "");
    setStepActive(true);
    setStepError(null);
    setStepOpen(true);
  };
  const openEditStep = (step: ReminderPolicyStepOut) => {
    setEditingStep(step);
    setStepDays(String(step.days_overdue));
    setStepInterval(String(step.interval_days));
    setStepTemplateId(step.template_id);
    setStepActive(step.is_active);
    setStepError(null);
    setStepOpen(true);
  };

  const saveStep = useMutation({
    mutationFn: async () => {
      if (!selectedPolicy) throw new Error(t("credit-control.no-policy-selected", "No policy selected."));
      const days = Number(stepDays);
      const interval = Number(stepInterval);
      if (editingStep) {
        return patchReminderPolicyStep(editingStep.id, {
          days_overdue: days,
          interval_days: interval,
          template_id: stepTemplateId,
          is_active: stepActive,
        });
      }
      return createReminderPolicyStep(selectedPolicy.id, {
        days_overdue: days,
        interval_days: interval,
        template_id: stepTemplateId,
        is_active: stepActive,
      });
    },
    onSuccess: () => {
      showToast(editingStep ? t("credit-control.step-updated", "Step updated.") : t("credit-control.step-added", "Step added."));
      setStepOpen(false);
      invalidate();
    },
    onError: (error) =>
      setStepError(apiErrorMessage(error, t("credit-control.the-step-could-not-be-saved", "The step could not be saved."))),
  });

  const submitStep = () => {
    const days = Number(stepDays);
    const interval = Number(stepInterval);
    if (!Number.isInteger(days) || days <= 0) {
      setStepError(t(
        "credit-control.days-overdue-must-be-a-positive-whole",
        "Days overdue must be a positive whole number.",
      ));
      return;
    }
    if (!Number.isInteger(interval) || interval < 1) {
      setStepError(t("credit-control.interval-days-must-be-at-least-1", "Interval days must be at least 1."));
      return;
    }
    if (!stepTemplateId) {
      setStepError(t("credit-control.select-a-message-template", "Select a message template."));
      return;
    }
    setStepError(null);
    saveStep.mutate();
  };

  const [deleteTarget, setDeleteTarget] = useState<ReminderPolicyStepOut | null>(null);
  const deleteStep = useMutation({
    mutationFn: (id: string) => deleteReminderPolicyStep(id),
    onSuccess: (result) => {
      // Referenced steps are deactivated server-side (200) instead of
      // deleted (204); surface whichever happened, plainly.
      showToast(
        result
          ? t(
            "credit-control.step-is-referenced-by-a-reminder-so",
            "Step is referenced by a reminder, so it was deactivated instead of deleted.",
          )
          : t("credit-control.step-deleted", "Step deleted."),
      );
      setDeleteTarget(null);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, t("credit-control.the-step-could-not-be-deleted", "The step could not be deleted."))),
  });

  // Template dialog ------------------------------------------------------------
  const [templateOpen, setTemplateOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] =
    useState<MessageTemplateOut | null>(null);
  const [tplCode, setTplCode] = useState("");
  const [tplSubject, setTplSubject] = useState("");
  const [tplBody, setTplBody] = useState("");
  const [tplActive, setTplActive] = useState(true);
  const [tplError, setTplError] = useState<string | null>(null);

  const openNewTemplate = () => {
    setEditingTemplate(null);
    setTplCode("");
    setTplSubject("");
    setTplBody("");
    setTplActive(true);
    setTplError(null);
    setTemplateOpen(true);
  };
  const openEditTemplate = (t: MessageTemplateOut) => {
    setEditingTemplate(t);
    setTplCode(t.code);
    setTplSubject(t.subject);
    setTplBody(t.body);
    setTplActive(t.is_active);
    setTplError(null);
    setTemplateOpen(true);
  };

  const saveTemplate = useMutation({
    mutationFn: async () => {
      if (editingTemplate) {
        return patchMessageTemplate(editingTemplate.id, {
          subject: tplSubject.trim(),
          body: tplBody,
          is_active: tplActive,
        });
      }
      return createMessageTemplate({
        code: tplCode.trim(),
        subject: tplSubject.trim(),
        body: tplBody,
        is_active: tplActive,
      });
    },
    onSuccess: () => {
      showToast(editingTemplate ? t("credit-control.template-updated", "Template updated.") : t("common.template-created", "Template created."));
      setTemplateOpen(false);
      invalidate();
    },
    // Unknown {{tokens}} arrive as a 422 whose message is shown inline.
    onError: (error) =>
      setTplError(apiErrorMessage(error, t("common.the-template-could-not-be-saved", "The template could not be saved."))),
  });

  const submitTemplate = () => {
    if (!editingTemplate && !tplCode.trim()) {
      setTplError(t("common.code-is-required", "Code is required."));
      return;
    }
    if (!tplSubject.trim()) {
      setTplError(t("credit-control.subject-is-required", "Subject is required."));
      return;
    }
    if (!tplBody.trim()) {
      setTplError(t("credit-control.body-is-required", "Body is required."));
      return;
    }
    setTplError(null);
    saveTemplate.mutate();
  };

  const policyColumns: DataTableColumn<ReminderPolicyOut>[] = [
    {
      key: "name",
      header: t("credit-control.policy", "Policy"),
      render: (row) => (
        <button
          type="button"
          className="row-action"
          data-testid={`policy-select-${row.id}`}
          aria-pressed={selectedPolicy?.id === row.id}
          onClick={() => {
            setSelectedPolicyId(row.id);
            setRename(null);
          }}
        >
          {row.name}
        </button>
      ),
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}
        </StatusPill>
      ),
    },
    {
      key: "steps",
      header: t("credit-control.steps", "Steps"),
      numeric: true,
      render: (row) => String(row.steps.length),
    },
    {
      key: "actions",
      header: t("common.action", "Action"),
      render: (row) => (
        <span className="row-actions">
          {!row.is_active && canManage ? (
            <button
              type="button"
              className="row-action"
              data-testid={`policy-activate-${row.id}`}
              onClick={() => setActivateTarget(row)}
            >
              {t("common.action-activate", "Activate")}
            </button>
          ) : null}
          <button
            type="button"
            className="row-action"
            data-testid={`policy-steps-${row.id}`}
            onClick={() => {
              setSelectedPolicyId(row.id);
              setRename(null);
            }}
          >
            {t("credit-control.action-steps", "Steps")}
          </button>
        </span>
      ),
    },
  ];

  const stepColumns: DataTableColumn<ReminderPolicyStepOut>[] = [
    {
      key: "days",
      header: t("credit-control.days-overdue", "Days overdue"),
      numeric: true,
      render: (row) => String(row.days_overdue),
    },
    {
      key: "interval",
      header: t("credit-control.interval-days", "Interval days"),
      numeric: true,
      render: (row) => String(row.interval_days),
    },
    {
      key: "template",
      header: t("credit-control.template", "Template"),
      render: (row) => templateById.get(row.template_id)?.code ?? row.template_id,
    },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}
        </StatusPill>
      ),
    },
    ...(canManage
      ? [
          {
            key: "actions",
            header: t("common.action", "Action"),
            render: (row: ReminderPolicyStepOut) => (
              <span className="row-actions">
                <button
                  type="button"
                  className="row-action"
                  data-testid={`step-edit-${row.id}`}
                  onClick={() => openEditStep(row)}
                >
                  {t("common.action-edit", "Edit")}
                </button>
                <button
                  type="button"
                  className="row-action"
                  data-testid={`step-delete-${row.id}`}
                  onClick={() => setDeleteTarget(row)}
                >
                  {t("common.action-delete", "Delete")}
                </button>
              </span>
            ),
          } satisfies DataTableColumn<ReminderPolicyStepOut>,
        ]
      : []),
  ];

  const templateColumns: DataTableColumn<MessageTemplateOut>[] = [
    {
      key: "code",
      header: t("common.code", "Code"),
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "subject", header: t("credit-control.subject", "Subject"), render: (row) => row.subject },
    {
      key: "status",
      header: t("common.status", "Status"),
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? t("common.active", "Active") : t("common.inactive", "Inactive")}
        </StatusPill>
      ),
    },
    ...(canManage
      ? [
          {
            key: "actions",
            header: t("common.action", "Action"),
            render: (row: MessageTemplateOut) => (
              <span className="row-actions">
                <button
                  type="button"
                  className="row-action"
                  data-testid={`template-edit-${row.id}`}
                  onClick={() => openEditTemplate(row)}
                >
                  {t("common.action-edit", "Edit")}
                </button>
              </span>
            ),
          } satisfies DataTableColumn<MessageTemplateOut>,
        ]
      : []),
  ];

  const loadError = policiesQuery.error ?? templatesQuery.error;

  return (
    <>
      <PageHeader
        title={t("credit-control.reminder-policies", "Reminder policies")}
        subtitle={t(
          "credit-control.policies-ordered-steps-and-message-templates",
          "Policies, ordered steps and message templates",
        )}
        breadcrumbs={[
          { label: t("common.sales", "Sales") },
          { label: t("credit-control.credit-control", "Credit control"), to: "/sales/credit-control" },
          { label: t("credit-control.policies", "Policies") },
        ]}
        actions={
          <Link className="btn" to="/sales/credit-control">
            {t("credit-control.back-to-suggestions", "Back to suggestions")}
          </Link>
        }
      />

      {pageError ? (
        <div className="error-state" role="alert">
          {pageError}
        </div>
      ) : null}
      {loadError ? (
        <Panel aria-labelledby="policies-load-error">
          <PanelHead title={t("credit-control.policies", "Policies")} id="policies-load-error" meta="!" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(loadError, t("credit-control.policies-could-not-be-loaded", "Policies could not be loaded."))}
            </div>
            <div className="form-actions">
              <Button
                onClick={() => {
                  void policiesQuery.refetch();
                  void templatesQuery.refetch();
                }}
              >
                {t("common.action-retry", "Retry")}
              </Button>
              {isUnauthenticated(loadError) ? (
                <Link className="btn" to="/login">
                  {t("common.sign-in", "Sign in")}
                </Link>
              ) : null}
            </div>
          </PanelBody>
        </Panel>
      ) : null}

      <Panel aria-labelledby="policies-title">
        <PanelHead
          title={t("credit-control.reminder-policies", "Reminder policies")}
          id="policies-title"
          meta={t("credit-control.policies-policies", "{policies} policies", { policies: policies.length })}
        />
        {canManage ? (
          <form
            className="filter-bar"
            aria-label={t("credit-control.new-reminder-policy", "New reminder policy")}
            onSubmit={(event) => {
              event.preventDefault();
              if (newPolicyName.trim()) createPolicy.mutate(newPolicyName.trim());
            }}
          >
            <div className="filter-field filter-search">
              <label htmlFor="policy-new-name">{t("credit-control.new-policy-name", "New policy name")}</label>
              <Input
                id="policy-new-name"
                data-testid="policy-new-name"
                value={newPolicyName}
                placeholder={t("credit-control.e-g-standard-chase", "e.g. Standard chase")}
                disabled={createPolicy.isPending}
                onChange={(e) => setNewPolicyName(e.target.value)}
              />
            </div>
            <div className="filter-actions">
              <Button
                type="submit"
                variant="primary"
                data-testid="policy-create"
                disabled={createPolicy.isPending || !newPolicyName.trim()}
              >
                {createPolicy.isPending ? t("common.action-creating", "Creating…") : t("credit-control.new-policy", "New policy")}
              </Button>
            </div>
          </form>
        ) : (
          <PanelBody>
            <span className="cell-sub">
              {t(
                "credit-control.read-only-sales-creditcontrol-manage-required-to",
                "Read only · sales:creditcontrol:manage required to change policies",
              )}
            </span>
          </PanelBody>
        )}
        <DataTable
          columns={policyColumns}
          rows={policies}
          getRowKey={(row) => row.id}
          caption={t(
            "credit-control.reminder-policies-with-active-status-and-step",
            "Reminder policies with active status and step counts. Selecting a policy opens its steps below.",
          )}
          emptyTitle={t("credit-control.no-policies", "No policies")}
          emptyMessage={t(
            "credit-control.no-reminder-policies-have-been-created-yet",
            "No reminder policies have been created yet.",
          )}
        />
      </Panel>

      {selectedPolicy ? (
        <Panel aria-labelledby="policy-steps-title">
          <PanelHead
            title={t(
              "credit-control.steps-selected-policy",
              "Steps · {selectedPolicy}",
              { selectedPolicy: selectedPolicy.name },
            )}
            id="policy-steps-title"
            meta={
              selectedPolicy.is_active ? t("credit-control.active-policy", "Active policy") : t("credit-control.inactive-policy", "Inactive policy")
            }
            actions={
              canManage ? (
                <Button
                  size="sm"
                  data-testid="step-add-open"
                  onClick={openNewStep}
                >
                  {t("credit-control.add-step", "Add step")}
                </Button>
              ) : undefined
            }
          />
          {canManage ? (
            <form
              className="filter-bar"
              aria-label={t("credit-control.rename-selected-policy", "Rename selected policy")}
              onSubmit={(event) => {
                event.preventDefault();
                const name = (rename ?? selectedPolicy.name).trim();
                if (name)
                  renamePolicy.mutate({ id: selectedPolicy.id, name });
              }}
            >
              <div className="filter-field filter-search">
                <label htmlFor="policy-rename">{t("credit-control.policy-name", "Policy name")}</label>
                <Input
                  id="policy-rename"
                  data-testid="policy-rename"
                  value={rename ?? selectedPolicy.name}
                  disabled={renamePolicy.isPending}
                  onChange={(e) => setRename(e.target.value)}
                />
              </div>
              <div className="filter-actions">
                <Button
                  type="submit"
                  data-testid="policy-rename-save"
                  disabled={renamePolicy.isPending}
                >
                  {renamePolicy.isPending ? t("common.action-saving", "Saving…") : t("credit-control.save-name", "Save name")}
                </Button>
              </div>
            </form>
          ) : null}
          <DataTable
            columns={stepColumns}
            rows={selectedPolicy.steps}
            getRowKey={(row) => row.id}
            caption={t(
              "credit-control.ordered-steps-of-the-selected-policy-with",
              "Ordered steps of the selected policy with days overdue, interval, template and active flag.",
            )}
            emptyTitle={t("credit-control.no-steps", "No steps")}
            emptyMessage={t(
              "credit-control.this-policy-has-no-steps-yet-add",
              "This policy has no steps yet. Add a step to start chasing.",
            )}
          />
        </Panel>
      ) : null}

      <Panel aria-labelledby="templates-title">
        <PanelHead
          title={t("credit-control.message-templates", "Message templates")}
          id="templates-title"
          meta={t(
            "credit-control.templates-templates",
            "{templates} templates",
            { templates: templates.length },
          )}
          actions={
            canManage ? (
              <Button
                size="sm"
                variant="primary"
                data-testid="template-new-open"
                onClick={openNewTemplate}
              >
                {t("common.new-template", "New template")}
              </Button>
            ) : undefined
          }
        />
        <DataTable
          columns={templateColumns}
          rows={templates}
          getRowKey={(row) => row.id}
          caption={t(
            "credit-control.message-templates-with-code-subject-and-active",
            "Message templates with code, subject and active status.",
          )}
          emptyTitle={t("credit-control.no-templates", "No templates")}
          emptyMessage={t(
            "credit-control.no-message-templates-have-been-created-yet",
            "No message templates have been created yet.",
          )}
        />
      </Panel>

      <Dialog
        open={stepOpen}
        onClose={() => {
          if (!saveStep.isPending) setStepOpen(false);
        }}
        aria-labelledby={stepTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("credit-control.policy-step", "Policy step")}</span>
            <h2 id={stepTitleId} className="dialog-title">
              {editingStep ? t("credit-control.edit-step", "Edit step") : t("credit-control.add-step", "Add step")}
            </h2>
          </div>
          <IconButton
            label={t("credit-control.close-step-dialog", "Close step dialog")}
            size="sm"
            onClick={() => {
              if (!saveStep.isPending) setStepOpen(false);
            }}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {stepError ? (
            <div className="error-state" role="alert" data-testid="step-error">
              {stepError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="step-days">{t("credit-control.days-overdue-2", "Days overdue *")}</label>
            <Input
              id="step-days"
              data-testid="step-days"
              type="number"
              min={1}
              value={stepDays}
              disabled={saveStep.isPending}
              onChange={(e) => setStepDays(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="step-interval">{t("credit-control.interval-days-2", "Interval days *")}</label>
            <Input
              id="step-interval"
              data-testid="step-interval"
              type="number"
              min={1}
              value={stepInterval}
              disabled={saveStep.isPending}
              onChange={(e) => setStepInterval(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="step-template">{t("credit-control.message-template", "Message template *")}</label>
            <Select
              id="step-template"
              data-testid="step-template"
              value={stepTemplateId}
              disabled={saveStep.isPending}
              onChange={(e) => setStepTemplateId(e.target.value)}
            >
              <option value="">{t("credit-control.select-a-template", "Select a template")}</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code}
                </option>
              ))}
            </Select>
          </div>
          <div className="field">
            <label htmlFor="step-active">{t("common.active", "Active")}</label>
            <label className="check-control" htmlFor="step-active">
              <input
                id="step-active"
                data-testid="step-active"
                type="checkbox"
                checked={stepActive}
                disabled={saveStep.isPending}
                onChange={(e) => setStepActive(e.target.checked)}
              />
              <span>{stepActive ? t("common.on", "On") : t("common.off", "Off")}</span>
            </label>
          </div>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setStepOpen(false)} disabled={saveStep.isPending}>
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="primary"
            data-testid="step-submit"
            disabled={saveStep.isPending}
            onClick={submitStep}
          >
            {saveStep.isPending ? t("common.action-saving", "Saving…") : t("credit-control.save-step", "Save step")}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={templateOpen}
        onClose={() => {
          if (!saveTemplate.isPending) setTemplateOpen(false);
        }}
        aria-labelledby={templateTitleId}
        className="confirm-dialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">{t("credit-control.message-template-2", "Message template")}</span>
            <h2 id={templateTitleId} className="dialog-title">
              {editingTemplate ? t("credit-control.edit-template", "Edit template") : t("common.new-template", "New template")}
            </h2>
          </div>
          <IconButton
            label={t("credit-control.close-template-dialog", "Close template dialog")}
            size="sm"
            onClick={() => {
              if (!saveTemplate.isPending) setTemplateOpen(false);
            }}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <div className="dialog-body">
          {tplError ? (
            <div
              className="error-state"
              role="alert"
              data-testid="template-error"
            >
              {tplError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="template-code">{t("credit-control.code", "Code *")}</label>
            <Input
              id="template-code"
              data-testid="template-code"
              value={tplCode}
              disabled={saveTemplate.isPending || editingTemplate !== null}
              placeholder={t("credit-control.e-g-reminder-1", "e.g. REMINDER_1")}
              onChange={(e) => setTplCode(e.target.value)}
            />
            {editingTemplate ? (
              <p className="field-hint">{t("credit-control.code-is-immutable-after-creation", "Code is immutable after creation.")}</p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="template-subject">{t("credit-control.subject-2", "Subject *")}</label>
            <Input
              id="template-subject"
              data-testid="template-subject"
              value={tplSubject}
              disabled={saveTemplate.isPending}
              onChange={(e) => setTplSubject(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="template-body">{t("credit-control.body", "Body *")}</label>
            <Textarea
              id="template-body"
              data-testid="template-body"
              value={tplBody}
              disabled={saveTemplate.isPending}
              onChange={(e) => setTplBody(e.target.value)}
            />
            <p className="field-hint">{TEMPLATE_TOKEN_HINT}</p>
          </div>
          <div className="field">
            <label htmlFor="template-active">{t("common.active", "Active")}</label>
            <label className="check-control" htmlFor="template-active">
              <input
                id="template-active"
                data-testid="template-active"
                type="checkbox"
                checked={tplActive}
                disabled={saveTemplate.isPending}
                onChange={(e) => setTplActive(e.target.checked)}
              />
              <span>{tplActive ? t("common.on", "On") : t("common.off", "Off")}</span>
            </label>
          </div>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setTemplateOpen(false)}
            disabled={saveTemplate.isPending}
          >
            {t("common.action-cancel", "Cancel")}
          </Button>
          <Button
            variant="primary"
            data-testid="template-submit"
            disabled={saveTemplate.isPending}
            onClick={submitTemplate}
          >
            {saveTemplate.isPending ? t("common.action-saving", "Saving…") : t("credit-control.save-template", "Save template")}
          </Button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={activateTarget !== null}
        title={t("credit-control.activate-policy", "Activate policy")}
        description={
          activateTarget
            ? t("credit-control.confirm-activate-policy", "{name}. Activating this policy deactivates any other active policy.", { name: activateTarget.name })
            : ""
        }
        confirmLabel={t("common.action-activate", "Activate")}
        busyLabel={t("credit-control.action-activating", "Activating…")}
        busy={activate.isPending}
        onConfirm={() => {
          if (activateTarget) activate.mutate(activateTarget.id);
        }}
        onClose={() => {
          if (!activate.isPending) setActivateTarget(null);
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={t("credit-control.delete-step", "Delete step")}
        description={
          deleteTarget
            ? t(
              "credit-control.step-at-days-overdue-days-overdue-if-a",
              "Step at {daysOverdue} days overdue. If a reminder references it, the server deactivates it instead of deleting it.",
              { daysOverdue: deleteTarget.days_overdue },
            )
            : ""
        }
        confirmLabel={t("common.action-delete", "Delete")}
        busyLabel={t("credit-control.action-deleting", "Deleting…")}
        busy={deleteStep.isPending}
        onConfirm={() => {
          if (deleteTarget) deleteStep.mutate(deleteTarget.id);
        }}
        onClose={() => {
          if (!deleteStep.isPending) setDeleteTarget(null);
        }}
      />
    </>
  );
}
