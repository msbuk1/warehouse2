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
      showToast("REMINDER POLICY CREATED INACTIVE. ADD STEPS, THEN ACTIVATE IT.");
      setNewPolicyName("");
      setSelectedPolicyId(policy.id);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, "THE POLICY COULD NOT BE CREATED.")),
  });

  const renamePolicy = useMutation({
    mutationFn: (input: { id: string; name: string }) =>
      patchReminderPolicy(input.id, input.name),
    onSuccess: () => {
      showToast("POLICY RENAMED.");
      setRename(null);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, "THE POLICY COULD NOT BE RENAMED.")),
  });

  const activate = useMutation({
    mutationFn: (id: string) => activateReminderPolicy(id),
    onSuccess: () => {
      showToast("REMINDER POLICY ACTIVATED. OTHER POLICIES WERE DEACTIVATED.");
      setActivateTarget(null);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, "THE POLICY COULD NOT BE ACTIVATED.")),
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
      if (!selectedPolicy) throw new Error("NO POLICY SELECTED.");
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
      showToast(editingStep ? "STEP UPDATED." : "STEP ADDED.");
      setStepOpen(false);
      invalidate();
    },
    onError: (error) =>
      setStepError(apiErrorMessage(error, "THE STEP COULD NOT BE SAVED.")),
  });

  const submitStep = () => {
    const days = Number(stepDays);
    const interval = Number(stepInterval);
    if (!Number.isInteger(days) || days <= 0) {
      setStepError("DAYS OVERDUE MUST BE A POSITIVE WHOLE NUMBER.");
      return;
    }
    if (!Number.isInteger(interval) || interval < 1) {
      setStepError("INTERVAL DAYS MUST BE AT LEAST 1.");
      return;
    }
    if (!stepTemplateId) {
      setStepError("SELECT A MESSAGE TEMPLATE.");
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
          ? "STEP IS REFERENCED BY A REMINDER, SO IT WAS DEACTIVATED INSTEAD OF DELETED."
          : "STEP DELETED.",
      );
      setDeleteTarget(null);
      invalidate();
    },
    onError: (error) =>
      setPageError(apiErrorMessage(error, "THE STEP COULD NOT BE DELETED.")),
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
      showToast(editingTemplate ? "TEMPLATE UPDATED." : "TEMPLATE CREATED.");
      setTemplateOpen(false);
      invalidate();
    },
    // Unknown {{tokens}} arrive as a 422 whose message is shown inline.
    onError: (error) =>
      setTplError(apiErrorMessage(error, "THE TEMPLATE COULD NOT BE SAVED.")),
  });

  const submitTemplate = () => {
    if (!editingTemplate && !tplCode.trim()) {
      setTplError("CODE IS REQUIRED.");
      return;
    }
    if (!tplSubject.trim()) {
      setTplError("SUBJECT IS REQUIRED.");
      return;
    }
    if (!tplBody.trim()) {
      setTplError("BODY IS REQUIRED.");
      return;
    }
    setTplError(null);
    saveTemplate.mutate();
  };

  const policyColumns: DataTableColumn<ReminderPolicyOut>[] = [
    {
      key: "name",
      header: "POLICY",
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
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "ACTIVE" : "INACTIVE"}
        </StatusPill>
      ),
    },
    {
      key: "steps",
      header: "STEPS",
      numeric: true,
      render: (row) => String(row.steps.length),
    },
    {
      key: "actions",
      header: "ACTION",
      render: (row) => (
        <span className="row-actions">
          {!row.is_active && canManage ? (
            <button
              type="button"
              className="row-action"
              data-testid={`policy-activate-${row.id}`}
              onClick={() => setActivateTarget(row)}
            >
              [ ACTIVATE ]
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
            [ STEPS ]
          </button>
        </span>
      ),
    },
  ];

  const stepColumns: DataTableColumn<ReminderPolicyStepOut>[] = [
    {
      key: "days",
      header: "DAYS OVERDUE",
      numeric: true,
      render: (row) => String(row.days_overdue),
    },
    {
      key: "interval",
      header: "INTERVAL DAYS",
      numeric: true,
      render: (row) => String(row.interval_days),
    },
    {
      key: "template",
      header: "TEMPLATE",
      render: (row) => templateById.get(row.template_id)?.code ?? row.template_id,
    },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "ACTIVE" : "INACTIVE"}
        </StatusPill>
      ),
    },
    ...(canManage
      ? [
          {
            key: "actions",
            header: "ACTION",
            render: (row: ReminderPolicyStepOut) => (
              <span className="row-actions">
                <button
                  type="button"
                  className="row-action"
                  data-testid={`step-edit-${row.id}`}
                  onClick={() => openEditStep(row)}
                >
                  [ EDIT ]
                </button>
                <button
                  type="button"
                  className="row-action"
                  data-testid={`step-delete-${row.id}`}
                  onClick={() => setDeleteTarget(row)}
                >
                  [ DELETE ]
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
      header: "CODE",
      render: (row) => <span className="sku">{row.code}</span>,
    },
    { key: "subject", header: "SUBJECT", render: (row) => row.subject },
    {
      key: "status",
      header: "STATUS",
      render: (row) => (
        <StatusPill tone={row.is_active ? "default" : "muted"}>
          {row.is_active ? "ACTIVE" : "INACTIVE"}
        </StatusPill>
      ),
    },
    ...(canManage
      ? [
          {
            key: "actions",
            header: "ACTION",
            render: (row: MessageTemplateOut) => (
              <span className="row-actions">
                <button
                  type="button"
                  className="row-action"
                  data-testid={`template-edit-${row.id}`}
                  onClick={() => openEditTemplate(row)}
                >
                  [ EDIT ]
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
        title="REMINDER POLICIES"
        subtitle="POLICIES, ORDERED STEPS AND MESSAGE TEMPLATES"
        breadcrumbs={[
          { label: "SALES" },
          { label: "CREDIT CONTROL", to: "/sales/credit-control" },
          { label: "POLICIES" },
        ]}
        actions={
          <Link className="btn" to="/sales/credit-control">
            [ BACK TO SUGGESTIONS ]
          </Link>
        }
      />

      {pageError ? (
        <div className="error-state" role="alert">
          [!] {pageError}
        </div>
      ) : null}
      {loadError ? (
        <Panel aria-labelledby="policies-load-error">
          <PanelHead title="POLICIES" id="policies-load-error" meta="[ ! ]" />
          <PanelBody>
            <div className="error-state" role="alert">
              [!]{" "}
              {apiErrorMessage(loadError, "POLICIES COULD NOT BE LOADED.")}
            </div>
            <div className="form-actions">
              <Button
                onClick={() => {
                  void policiesQuery.refetch();
                  void templatesQuery.refetch();
                }}
              >
                [ RETRY ]
              </Button>
              {isUnauthenticated(loadError) ? (
                <Link className="btn" to="/login">
                  [ SIGN IN ]
                </Link>
              ) : null}
            </div>
          </PanelBody>
        </Panel>
      ) : null}

      <Panel aria-labelledby="policies-title">
        <PanelHead
          title="REMINDER POLICIES"
          id="policies-title"
          meta={`${policies.length} POLICIES`}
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
              <label htmlFor="policy-new-name">NEW POLICY NAME</label>
              <Input
                id="policy-new-name"
                data-testid="policy-new-name"
                value={newPolicyName}
                placeholder="E.G. STANDARD CHASE"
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
                {createPolicy.isPending ? "[ CREATING ... ]" : "[ NEW POLICY ]"}
              </Button>
            </div>
          </form>
        ) : (
          <PanelBody>
            <span className="cell-sub">
              READ ONLY · sales:creditcontrol:manage REQUIRED TO CHANGE POLICIES
            </span>
          </PanelBody>
        )}
        <DataTable
          columns={policyColumns}
          rows={policies}
          getRowKey={(row) => row.id}
          caption="Reminder policies with active status and step counts. Selecting a policy opens its steps below."
          emptyTitle="NO POLICIES"
          emptyMessage="NO REMINDER POLICIES HAVE BEEN CREATED YET."
        />
      </Panel>

      {selectedPolicy ? (
        <Panel aria-labelledby="policy-steps-title">
          <PanelHead
            title={`STEPS · ${selectedPolicy.name.toUpperCase()}`}
            id="policy-steps-title"
            meta={
              selectedPolicy.is_active ? "ACTIVE POLICY" : "INACTIVE POLICY"
            }
            actions={
              canManage ? (
                <Button
                  size="sm"
                  data-testid="step-add-open"
                  onClick={openNewStep}
                >
                  [ ADD STEP ]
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
                <label htmlFor="policy-rename">POLICY NAME</label>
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
                  {renamePolicy.isPending ? "[ SAVING ... ]" : "[ SAVE NAME ]"}
                </Button>
              </div>
            </form>
          ) : null}
          <DataTable
            columns={stepColumns}
            rows={selectedPolicy.steps}
            getRowKey={(row) => row.id}
            caption="Ordered steps of the selected policy with days overdue, interval, template and active flag."
            emptyTitle="NO STEPS"
            emptyMessage="THIS POLICY HAS NO STEPS YET. ADD A STEP TO START CHASING."
          />
        </Panel>
      ) : null}

      <Panel aria-labelledby="templates-title">
        <PanelHead
          title="MESSAGE TEMPLATES"
          id="templates-title"
          meta={`${templates.length} TEMPLATES`}
          actions={
            canManage ? (
              <Button
                size="sm"
                variant="primary"
                data-testid="template-new-open"
                onClick={openNewTemplate}
              >
                [ NEW TEMPLATE ]
              </Button>
            ) : undefined
          }
        />
        <DataTable
          columns={templateColumns}
          rows={templates}
          getRowKey={(row) => row.id}
          caption="Message templates with code, subject and active status."
          emptyTitle="NO TEMPLATES"
          emptyMessage="NO MESSAGE TEMPLATES HAVE BEEN CREATED YET."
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
            <span className="dialog-eyebrow">POLICY STEP</span>
            <h2 id={stepTitleId} className="dialog-title">
              {editingStep ? "EDIT STEP" : "ADD STEP"}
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
              [!] {stepError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="step-days">DAYS OVERDUE *</label>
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
            <label htmlFor="step-interval">INTERVAL DAYS *</label>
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
            <label htmlFor="step-template">MESSAGE TEMPLATE *</label>
            <Select
              id="step-template"
              data-testid="step-template"
              value={stepTemplateId}
              disabled={saveStep.isPending}
              onChange={(e) => setStepTemplateId(e.target.value)}
            >
              <option value="">SELECT A TEMPLATE</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code}
                </option>
              ))}
            </Select>
          </div>
          <div className="field">
            <label htmlFor="step-active">ACTIVE</label>
            <label className="check-control" htmlFor="step-active">
              <input
                id="step-active"
                data-testid="step-active"
                type="checkbox"
                checked={stepActive}
                disabled={saveStep.isPending}
                onChange={(e) => setStepActive(e.target.checked)}
              />
              <span>{stepActive ? "ON" : "OFF"}</span>
            </label>
          </div>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setStepOpen(false)} disabled={saveStep.isPending}>
            [ CANCEL ]
          </Button>
          <Button
            variant="primary"
            data-testid="step-submit"
            disabled={saveStep.isPending}
            onClick={submitStep}
          >
            {saveStep.isPending ? "[ SAVING ... ]" : "[ SAVE STEP ]"}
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
            <span className="dialog-eyebrow">MESSAGE TEMPLATE</span>
            <h2 id={templateTitleId} className="dialog-title">
              {editingTemplate ? "EDIT TEMPLATE" : "NEW TEMPLATE"}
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
              [!] {tplError}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="template-code">CODE *</label>
            <Input
              id="template-code"
              data-testid="template-code"
              value={tplCode}
              disabled={saveTemplate.isPending || editingTemplate !== null}
              placeholder="E.G. REMINDER_1"
              onChange={(e) => setTplCode(e.target.value)}
            />
            {editingTemplate ? (
              <p className="field-hint">CODE IS IMMUTABLE AFTER CREATION.</p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="template-subject">SUBJECT *</label>
            <Input
              id="template-subject"
              data-testid="template-subject"
              value={tplSubject}
              disabled={saveTemplate.isPending}
              onChange={(e) => setTplSubject(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="template-body">BODY *</label>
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
            <label htmlFor="template-active">ACTIVE</label>
            <label className="check-control" htmlFor="template-active">
              <input
                id="template-active"
                data-testid="template-active"
                type="checkbox"
                checked={tplActive}
                disabled={saveTemplate.isPending}
                onChange={(e) => setTplActive(e.target.checked)}
              />
              <span>{tplActive ? "ON" : "OFF"}</span>
            </label>
          </div>
        </div>
        <div className="dialog-foot">
          <Button
            onClick={() => setTemplateOpen(false)}
            disabled={saveTemplate.isPending}
          >
            [ CANCEL ]
          </Button>
          <Button
            variant="primary"
            data-testid="template-submit"
            disabled={saveTemplate.isPending}
            onClick={submitTemplate}
          >
            {saveTemplate.isPending ? "[ SAVING ... ]" : "[ SAVE TEMPLATE ]"}
          </Button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={activateTarget !== null}
        title="ACTIVATE POLICY"
        description={
          activateTarget
            ? `${activateTarget.name}. ACTIVATING THIS POLICY DEACTIVATES ANY OTHER ACTIVE POLICY.`
            : ""
        }
        confirmLabel="[ ACTIVATE ]"
        busyLabel="[ ACTIVATING ... ]"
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
        title="DELETE STEP"
        description={
          deleteTarget
            ? `STEP AT ${deleteTarget.days_overdue} DAYS OVERDUE. IF A REMINDER REFERENCES IT, THE SERVER DEACTIVATES IT INSTEAD OF DELETING IT.`
            : ""
        }
        confirmLabel="[ DELETE ]"
        busyLabel="[ DELETING ... ]"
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
