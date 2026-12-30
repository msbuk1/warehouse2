import { Check } from "lucide-react";

import { t } from "@/lib/labels";
import { cn } from "@/lib/utils";

import type { LoadSessionFile } from "./api";
import {
  canVisitStep,
  LOAD_STEPS,
  stepIndex,
  type LoadStep,
} from "./load-flow";

function stepWord(step: LoadStep): string {
  switch (step) {
    case "template":
      return t("imports.step-template", "Template");
    case "upload":
      return t("imports.step-upload", "Upload");
    case "validate":
      return t("imports.step-validate", "Validate");
    case "fix":
      return t("imports.step-fix", "Fix");
    case "commit":
      return t("imports.step-commit", "Commit");
  }
}

export interface LoadStepperProps {
  current: LoadStep;
  files: LoadSessionFile[];
  onNavigate: (step: LoadStep) => void;
}

/** Numbered step strip for the guided load. Completed steps can be revisited;
 * moving forward happens through the work in each step, not the strip. */
export function LoadStepper({ current, files, onNavigate }: LoadStepperProps) {
  const currentIndex = stepIndex(current);
  return (
    <nav aria-label={t("imports.load-steps-nav", "Data load steps")}>
      <ol className="imports-stepper" aria-label={t("imports.load-steps", "Load steps")}>
        {LOAD_STEPS.map((step, index) => {
          const isCurrent = step === current;
          const isComplete = index < currentIndex;
          const canNavigate = !isCurrent && canVisitStep(step, files);
          const content = (
            <>
              <span className="imports-step-number" aria-hidden="true">
                {isComplete ? <Check /> : index + 1}
              </span>
              <span className="imports-step-word">{stepWord(step)}</span>
            </>
          );
          return (
            <li
              key={step}
              className={cn(
                "imports-step",
                isCurrent && "is-current",
                isComplete && "is-complete",
                !isCurrent && !isComplete && "is-pending",
              )}
              aria-current={isCurrent ? "step" : undefined}
            >
              {canNavigate ? (
                <button
                  type="button"
                  className="imports-step-link"
                  onClick={() => onNavigate(step)}
                  aria-label={t("imports.go-to-step", "Go to {step}", {
                    step: stepWord(step),
                  })}
                >
                  {content}
                </button>
              ) : (
                <span className="imports-step-link">{content}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
