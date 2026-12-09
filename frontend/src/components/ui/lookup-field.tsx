import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Input } from "./input";

export interface LookupFieldProps {
  id: string;
  label: string;
  value: string;
  placeholder?: string;
  required?: boolean;
  hint?: string;
  error?: string;
  disabled?: boolean;
  onBrowse: () => void;
  onClear?: () => void;
  browseLabel?: string;
  className?: string;
  testId?: string;
}

/**
 * A foreign key is picked, never typed: a read-only value plus the browse
 * button that opens the record picker (DESIGN.md, record picker).
 */
export function LookupField({
  id,
  label,
  value,
  placeholder = "SELECT WITH THE PICKER",
  required = false,
  hint,
  error,
  disabled = false,
  onBrowse,
  onClear,
  browseLabel,
  className,
  testId,
}: LookupFieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <div className={cn("field", className)}>
      <div className="field-head">
        <label htmlFor={id}>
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
      <div className="lookup-control">
        <Input
          id={id}
          value={value}
          placeholder={placeholder}
          readOnly
          disabled={disabled}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          aria-haspopup="dialog"
          onClick={disabled ? undefined : onBrowse}
          onKeyDown={
            disabled
              ? undefined
              : (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onBrowse();
                  }
                }
          }
          data-testid={testId}
        />
        <Button
          type="button"
          size="sm"
          disabled={disabled}
          aria-label={browseLabel ?? `Browse ${label.toLowerCase()}`}
          onClick={onBrowse}
        >
          [ ... ]
        </Button>
        {onClear && value ? (
          <Button
            type="button"
            size="sm"
            disabled={disabled}
            aria-label={`Clear ${label.toLowerCase()}`}
            onClick={onClear}
          >
            [ CLEAR ]
          </Button>
        ) : null}
      </div>
      {error ? (
        <p className="field-error" id={errorId} role="alert">
          [!] {error}
        </p>
      ) : null}
    </div>
  );
}
