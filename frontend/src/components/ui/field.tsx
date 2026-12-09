import {
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";

import { cn } from "@/lib/utils";

export interface FieldProps {
  label: string;
  htmlFor: string;
  required?: boolean;
  hint?: string;
  error?: string;
  className?: string;
  children: ReactNode;
}

export function Field({
  label,
  htmlFor,
  required = false,
  hint,
  error,
  className,
  children,
}: FieldProps) {
  const hintId = hint ? `${htmlFor}-hint` : undefined;
  const errorId = error ? `${htmlFor}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  const control = isValidElement(children)
    ? cloneElement(
        children as ReactElement<{
          "aria-describedby"?: string;
          "aria-invalid"?: boolean;
        }>,
        {
          "aria-describedby": describedBy,
          ...(error ? { "aria-invalid": true } : {}),
        },
      )
    : children;
  return (
    <div className={cn("field", className)}>
      <div className="field-head">
        <label htmlFor={htmlFor}>
          {label}
          {required ? (
            <span className="required" aria-hidden="true">
              {" "}*
            </span>
          ) : null}
        </label>
        {hint ? (
          <p className="field-hint" id={hintId}>
            {hint}
          </p>
        ) : null}
      </div>
      {control}
      {error ? (
        <p className="field-error" id={errorId} role="alert">
          [!] {error}
        </p>
      ) : null}
    </div>
  );
}
