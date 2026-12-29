import { t } from "@/lib/labels";
import { cn } from "@/lib/utils";

export type WorkflowStepState = "done" | "current" | "pending";

export interface WorkflowStep {
  label: string;
  meta?: string;
  state: WorkflowStepState;
}

export interface WorkflowStripProps {
  steps: WorkflowStep[];
  label?: string;
  className?: string;
}

export function WorkflowStrip({
  steps,
  label = t("common.document-workflow", "Document workflow"),
  className,
}: WorkflowStripProps) {
  return (
    <ol className={cn("workflow", className)} aria-label={label}>
      {steps.map((step, index) => (
        <li
          key={`${step.label}-${index}`}
          className={cn("flow-step", `is-${step.state}`)}
        >
          <span className="flow-top">
            <span className="flow-label">{step.label}</span>
          </span>
          {step.meta ? <span className="flow-meta">{step.meta}</span> : null}
        </li>
      ))}
    </ol>
  );
}
