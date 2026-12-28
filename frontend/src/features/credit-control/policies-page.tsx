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
      showToast("Reminder policy created inactive. Add steps, then activate it.");
      setNewPolicyName("");
      setSelectedPolicyId(policy.id);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, "The policy could not be created.")),
  });

  const renamePolicy = useMutation({
    mutationFn: (input: { id: string; name: string }) =>
      patchReminderPolicy(input.id, input.name),
    onSuccess: () => {
      showToast("Policy renamed.");
      setRename(null);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, "The policy could not be renamed.")),
  });

  const activate = useMutation({
    mutationFn: (id: string) => activateReminderPolicy(id),
    onSuccess: () => {
      showToast("Reminder policy activated. Other policies were deactivated.");
      setActivateTarget(null);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, "The policy could not be activated.")),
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
      if (!selectedPolicy) throw new Error("No policy selected.");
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
      showToast(editingStep ? "Step updated." : "Step added.");
      setStepOpen(false);
      invalidate();
    },
    onError: (error) =>
      setStepError(apiErrorMessage(error, "The step could not be saved.")),
  });

  const submitStep = () => {
    const days = Number(stepDays);
    const interval = Number(stepInterval);
    if (!Number.isInteger(days) || days <= 0) {
      setStepError("Days overdue must be a positive whole number.");
      return;
    }
    if (!Number.isInteger(interval) || interval < 1) {
      setStepError("Interval days must be at least 1.");
      return;
    }
    if (!stepTemplateId) {
      setStepError("Select a message template.");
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
          ? "Step is referenced by a reminder, so it was deactivated instead of deleted."
          : "Step deleted.",
      );
      setDeleteTarget(null);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, "The step could not be deleted.")),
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
      showToast(editingTemplate ? "Template updated." : "Template created.");
      setTemplateOpen(false);
      invalidate();
    },
    // Unknown {{tokens}} arrive as a 422 whose message is shown inline.
    onError: (error) =>
      setTplError(apiErrorMessage(error, "The template could not be saved.")),
  });

  const submitTemplate = () => {
    if (!editingTemplate && !tplCode.trim()) {
      setTplError("Code is required.");
      return;
    }
    if (!tplSubject.trim()) {
      setTplError("Subject is required.");
      return;
    }
    if (!tplBody.trim()) {
      setTplError("Body is required.");
      return;
    }
    setTplError(null);
    saveTemplate.mutate();
  };

  const policyColumns: DataTableColumn<ReminderPolicyOut>[] = [
    {
      key: "name",
      header: "Policy",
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
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
    {
      key: "steps",
      header: "Steps",
      numeric: true,
      render: (row) => String(row.steps.length),
    },
    {
      key: "actions",
      header: "Action",
      render: (row) => (
        <span className="row-actions">
          {!row.is_active && canManage ? (
            <button
              type="button"
              className="row-action"
              data-testid={`policy-activate-${row.id}`}
              onClick={() => setActivateTarget(row)}
            >
              Activate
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
            Steps
          </button>
        </span>
      ),
    },
  ];

  const stepColumns: DataTableColumn<ReminderPolicyStepOut>[] = [
    {
      key: "days",
      header: "Days overdue",
      numeric: true,
      render: (row) => String(row.days_overdue),
    },
    {
      key: "interval",
      header: "Interval days",
      numeric: true,
      render: (row) => String(row.interval_days),
    },
    {
      key: "template",
      header: "Template",
      render: (row) => templateById.get(row.template_id)?.code ?? row.template_id,
    },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
    ...(canManage
      ? [
          {
            key: "actions",
            header: "Action",
            render: (row: ReminderPolicyStepOut) => (
              <span className="row-actions">
                <button
                  type="button"
                  className="row-action"
                  data-testid={`step-edit-${row.id}`}
                  onClick={() => openEditStep(row)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="row-action"
                  data-testid={`step-delete-${row.id}`}
                  onClick={() => setDeleteTarget(row)}
                >
                  Delete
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
      header: "Code",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "subject", header: "Subject", render: (row) => row.subject },
    {
      key: "status",
      header: "Status",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "Active" : "Inactive"}
        </StatusPill>
      ),
    },
    ...(canManage
      ? [
          {
            key: "actions",
            header: "Action",
            render: (row: MessageTemplateOut) => (
              <span className="row-actions">
                <button
                  type="button"
                  className="row-action"
                  data-testid={`template-edit-${row.id}`}
                  onClick={() => openEditTemplate(row)}
                >
                  Edit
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
        title="Reminder policies"
        subtitle="Policies, ordered steps and message templates"
        breadcrumbs={[
          { label: "Sales" },
          { label: "Credit control", to: "/sales/credit-control" },
          { label: "Policies" },
        ]}
        actions={
          <Link className="btn" to="/sales/credit-control">
            Back to suggestions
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
          <PanelHead title="Policies" id="policies-load-error" meta="!" />
          <PanelBody>
            <div className="error-state" role="alert">
              {apiErrorMessage(loadError, "Policies could not be loaded.")}
            </div>
            <div className="form-actions">
              <Button
                onClick={() => {
                  void policiesQuery.refetch();
                  void templatesQuery.refetch();
                }}
              >
                Retry
              </Button>
              {isUnauthenticated(loadError) ? (
                <Link className="btn" to="/login">
                  Sign in
                </Link>
              ) : null}
            </div>
          </PanelBody>
        </Panel>
      ) : null}

      <Panel aria-labelledby="policies-title">
        <PanelHead
          title="Reminder policies"
          id="policies-title"
          meta={`${policies.length} policies`}
        />
        {canManage ? (
          <form
            className="filter-bar"
            aria-label="New reminder policy"
            onSubmit={(event) => {
              event.preventDefault();
              if (newPolicyName.trim()) createPolicy.mutate(newPolicyName.trim());
            }}
          >
            <div className="filter-field filter-search">
              <label htmlFor="policy-new-name">New policy name</label>
              <Input
                id="policy-new-name"
                data-testid="policy-new-name"
                value={newPolicyName}
                placeholder="e.g. Standard chase"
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
                {createPolicy.isPending ? "Creating…" : "New policy"}
              </Button>
            </div>
          </form>
        ) : (
          <PanelBody>
            <span className="cell-sub">
              Read only · sales:creditcontrol:manage required to change policies
            </span>
          </PanelBody>
        )}
        <DataTable
          columns={policyColumns}
          rows={policies}
          getRowKey={(row) => row.id}
          caption="Reminder policies with active status and step counts. Selecting a policy opens its steps below."
          emptyTitle="No policies"
          emptyMessage="No reminder policies have been created yet."
        />
      </Panel>

      {selectedPolicy ? (
        <Panel aria-labelledby="policy-steps-title">
          <PanelHead
            title={`Steps · ${selectedPolicy.name}`}
            id="policy-steps-title"
            meta={
              selectedPolicy.is_active ? "Active policy" : "Inactive policy"
            }
            actions={
              canManage ? (
                <Button
                  size="sm"
                  data-testid="step-add-open"
                  onClick={openNewStep}
                >
                  Add step
                </Button>
              ) : undefined
            }
          />
          {canManage ? (
            <form
              className="filter-bar"
              aria-label="Rename selected policy"
              onSubmit={(event) => {
                event.preventDefault();
                const name = (rename ?? selectedPolicy.name).trim();
                if (name)
                  renamePolicy.mutate({ id: selectedPolicy.id, name });
              }}
            >
              <div className="filter-field filter-search">
                <label htmlFor="policy-rename">Policy name</label>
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
                  {renamePolicy.isPending ? "Saving…" : "Save name"}
                </Button>
              </div>
            </form>
          ) : null}
          <DataTable
            columns={stepColumns}
            rows={selectedPolicy.steps}
            getRowKey={(row) => row.id}
            caption="Ordered steps of the selected policy with days overdue, interval, template and active flag."
            emptyTitle="No steps"
            emptyMessage="This policy has no steps yet. Add a step to start chasing."
          />
        </Panel>
      ) : null}

      <Panel aria-labelledby="templates-title">
        <PanelHead
          title="Message templates"
          id="templates-title"
          meta={`${templates.length} templates`}
          actions={
            canManage ? (
              <Button
                size="sm"
                variant="primary"
                data-testid="template-new-open"
                onClick={openNewTemplate}
              >
                New template
              </Button>
            ) : undefined
          }
        />
        <DataTable
          columns={templateColumns}
          rows={templates}
          getRowKey={(row) => row.id}
          caption="Message templates with code, subject and active status."
          emptyTitle="No templates"
          emptyMessage="No message templates have been created yet."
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
            <span className="dialog-eyebrow">Policy step</span>
            <h2 id={stepTitleId} className="dialog-title">
              {editingStep ? "Edit step" : "Add step"}
            </h2>
          </div>
          <IconButton
            label="Close step dialog"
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
            <label htmlFor="step-days">Days overdue *</label>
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
            <label htmlFor="step-interval">Interval days *</label>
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
            <label htmlFor="step-template">Message template *</label>
            <Select
              id="step-template"
              data-testid="step-template"
              value={stepTemplateId}
              disabled={saveStep.isPending}
              onChange={(e) => setStepTemplateId(e.target.value)}
            >
              <option value="">Select a template</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code}
                </option>
              ))}
            </Select>
          </div>
          <div className="field">
            <label htmlFor="step-active">Active</label>
            <label className="check-control" htmlFor="step-active">
              <input
                id="step-active"
                data-testid="step-active"
                type="checkbox"
                checked={stepActive}
                disabled={saveStep.isPending}
                onChange={(e) => setStepActive(e.target.checked)}
              />
              <span>{stepActive ? "On" : "Off"}</span>
            </label>
          </div>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setStepOpen(false)} disabled={saveStep.isPending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            data-testid="step-submit"
            disabled={saveStep.isPending}
            onClick={submitStep}
          >
            {saveStep.isPending ? "Saving…" : "Save step"}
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
            <span className="dialog-eyebrow">Message template</span>
            <h2 id={templateTitleId} className="dialog-title">
              {editingTemplate ? "Edit template" : "New template"}
            </h2>
          </div>
          <IconButton
            label="Close template dialog"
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
            <label htmlFor="template-code">Code *</label>
            <Input
              id="template-code"
              data-testid="template-code"
              value={tplCode}
              disabled={saveTemplate.isPending || editingTemplate !== null}
              placeholder="e.g. REMINDER_1"
              onChange={(e) => setTplCode(e.target.value)}
            />
            {editingTemplate ? (
              <p className="field-hint">Code is immutable after creation.</p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="template-subject">Subject *</label>
            <Input
              id="template-subject"
              data-testid="template-subject"
              value={tplSubject}
              disabled={saveTemplate.isPending}
              onChange={(e) => setTplSubject(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="template-body">Body *</label>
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
            <label htmlFor="template-active">Active</label>
            <label className="check-control" htmlFor="template-active">
              <input
                id="template-active"
                data-testid="template-active"
                type="checkbox"
                checked={tplActive}
                disabled={saveTemplate.isPending}
                onChange={(e) => setTplActive(e.target.checked)}
              />
              <span>{tplActive ? "On" : "Off"}</span>
            </label>
          </div>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setTemplateOpen(false)}
            disabled={saveTemplate.isPending}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            data-testid="template-submit"
            disabled={saveTemplate.isPending}
            onClick={submitTemplate}
          >
            {saveTemplate.isPending ? "Saving…" : "Save template"}
          </Button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={activateTarget !== null}
        title="Activate policy"
        description={
          activateTarget
            ? `${activateTarget.name}. Activating this policy deactivates any other active policy.`
            : ""
        }
        confirmLabel="Activate"
        busyLabel="Activating…"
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
        title="Delete step"
        description={
          deleteTarget
            ? `Step at ${deleteTarget.days_overdue} days overdue. If a reminder references it, the server deactivates it instead of deleting it.`
            : ""
        }
        confirmLabel="Delete"
        busyLabel="Deleting…"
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
