import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/labels";

import { extractPlaceholders } from "./api";

/** One input for each :name in the SQL. The values are bound, never pasted in. */
export function QueryParameters({
  sql,
  values,
  onChange,
}: {
  sql: string;
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  const names = extractPlaceholders(sql);
  if (names.length === 0) {
    return null;
  }
  return (
    <div className="form-grid qw-params" data-testid="qw-params-panel">
      {names.map((name) => (
        <Field
          key={name}
          label={`:${name}`}
          htmlFor={`qw-param-${name}`}
          hint={t("query-writer.value-used-in-the-query", "Value used in the query")}
        >
          <Input
            id={`qw-param-${name}`}
            data-testid={`qw-param-${name}`}
            value={values[name] ?? ""}
            onChange={(event) => onChange({ ...values, [name]: event.target.value })}
          />
        </Field>
      ))}
    </div>
  );
}
