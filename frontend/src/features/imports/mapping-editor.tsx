import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  Plus,
  Trash2,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/features/ledger/errors";
import { t } from "@/lib/labels";

import {
  asRecord,
  columnProfileOf,
  createMappingProfile,
  type ImportDefinition,
  type LoadSessionFile,
  type MappingPayload,
  type MappingProfile,
  type RecipeStep,
} from "./api";
import { importKeys } from "./queries";

const RECIPE_OPS = [
  "trim",
  "case",
  "find_replace",
  "number_normalise",
  "date_normalise",
  "dedupe",
  "alias",
] as const;

type RecipeOp = (typeof RECIPE_OPS)[number];

interface RecipeDraft {
  op: RecipeOp;
  fieldsText: string;
  caseMode: string;
  find: string;
  replace: string;
  domain: string;
}

function recipeDraftOf(recipe: RecipeStep): RecipeDraft {
  const op = (RECIPE_OPS as readonly string[]).includes(recipe.op)
    ? (recipe.op as RecipeOp)
    : "trim";
  const fields = recipe.fields ?? [];
  return {
    op,
    fieldsText: fields.join(", "),
    caseMode: recipe.mode ?? "upper",
    find: recipe.find ?? "",
    replace: recipe.replace ?? "",
    domain: recipe.domain ?? "",
  };
}

function draftToRecipe(draft: RecipeDraft): RecipeStep {
  const fields = draft.fieldsText
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const recipe: RecipeStep = { op: draft.op };
  if (fields.length > 0) recipe.fields = fields;
  if (draft.op === "case") recipe.mode = draft.caseMode;
  if (draft.op === "find_replace") {
    recipe.find = draft.find;
    recipe.replace = draft.replace;
  }
  if (draft.op === "alias" && draft.domain.trim()) {
    recipe.domain = draft.domain.trim();
  }
  return recipe;
}

function opWord(op: string): string {
  switch (op) {
    case "trim":
      return t("imports.recipe-trim", "Trim spaces");
    case "case":
      return t("imports.recipe-case", "Change case");
    case "find_replace":
      return t("imports.recipe-find-replace", "Find and replace");
    case "number_normalise":
      return t("imports.recipe-number-normalise", "Number normalise");
    case "date_normalise":
      return t("imports.recipe-date-normalise", "Date normalise");
    case "dedupe":
      return t("imports.recipe-dedupe", "Remove duplicate rows");
    case "alias":
      return t("imports.recipe-alias", "Code alias");
    default:
      return op;
  }
}

function seedSources(
  file: LoadSessionFile,
  definition: ImportDefinition | undefined,
): string[] {
  const profileKeys = Object.keys(columnProfileOf(file));
  if (profileKeys.length > 0) return profileKeys;
  const mappingKeys = Object.keys(file.mapping ?? {});
  if (mappingKeys.length > 0) return mappingKeys;
  return (definition?.columns ?? []).map((column) => column.name);
}

function seedTarget(
  file: LoadSessionFile,
  definition: ImportDefinition | undefined,
  source: string,
): string {
  const pinned = asRecord(file.mapping)[source];
  if (typeof pinned === "string" && pinned) return pinned;
  const known = new Set((definition?.columns ?? []).map((column) => column.name));
  return known.has(source) ? source : "";
}

export interface MappingEditorProps {
  file: LoadSessionFile;
  definition: ImportDefinition | undefined;
  profiles: MappingProfile[];
  saving: boolean;
  saveError: string | null;
  onSave: (payload: MappingPayload) => void;
}

export function MappingEditor({
  file,
  definition,
  profiles,
  saving,
  saveError,
  onSave,
}: MappingEditorProps) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const columns = definition?.columns ?? [];
  const [rows, setRows] = useState(() =>
    seedSources(file, definition).map((source) => ({
      source,
      target: seedTarget(file, definition, source),
    })),
  );
  const [recipes, setRecipes] = useState<RecipeDraft[]>(() =>
    ((file.recipes ?? []) as RecipeStep[]).map((recipe) =>
      recipeDraftOf(asRecord(recipe) as unknown as RecipeStep),
    ),
  );
  const [pickedProfileId, setPickedProfileId] = useState("");
  const [profileName, setProfileName] = useState("");
  const [profileSource, setProfileSource] = useState("");

  const pickedProfile = profiles.find((profile) => profile.id === pickedProfileId);
  const hasDedupe = recipes.some((recipe) => recipe.op === "dedupe");

  const buildMapping = (): Record<string, string> => {
    const mapping: Record<string, string> = {};
    for (const row of rows) {
      if (row.target) mapping[row.source] = row.target;
    }
    return mapping;
  };

  const buildRecipes = (): RecipeStep[] => recipes.map(draftToRecipe);

  const createProfile = useMutation({
    mutationFn: (key: string) =>
      createMappingProfile(
        {
          definition_key: file.definition_key,
          source_system: profileSource.trim(),
          name: profileName.trim(),
          mapping: buildMapping(),
          recipes: buildRecipes(),
        },
        key,
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: importKeys.mappingProfiles(file.definition_key),
      });
      showToast(t("imports.mapping-profile-saved", "Mapping profile saved."));
    },
  });

  const usePickedProfile = () => {
    if (!pickedProfile) return;
    const mapping = asRecord(pickedProfile.mapping);
    setRows((current) =>
      current.map((row) => {
        const target = mapping[row.source];
        return {
          source: row.source,
          target: typeof target === "string" ? target : row.target,
        };
      }),
    );
    setRecipes(
      ((pickedProfile.recipes ?? []) as RecipeStep[]).map((recipe) =>
        recipeDraftOf(asRecord(recipe) as unknown as RecipeStep),
      ),
    );
  };

  const setDedupe = (on: boolean) => {
    if (on) {
      if (!hasDedupe) {
        setRecipes((current) => [
          ...current,
          recipeDraftOf({ op: "dedupe" }),
        ]);
      }
    } else {
      setRecipes((current) =>
        current.filter((recipe) => recipe.op !== "dedupe"),
      );
    }
  };

  const moveRecipe = (index: number, direction: -1 | 1) => {
    setRecipes((current) => {
      const next = [...current];
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const updateRecipe = (index: number, change: Partial<RecipeDraft>) => {
    setRecipes((current) =>
      current.map((recipe, i) => (i === index ? { ...recipe, ...change } : recipe)),
    );
  };

  const notMappedWord = t("imports.not-mapped", "Not mapped");

  return (
    <div className="imports-editor">
      <h3>{t("imports.mapping-heading", "Column mapping")}</h3>
      <p className="cell-sub">
        {t(
          "imports.mapping-hint",
          "Map each column in your file to a column in the template. Columns with the same name are mapped for you.",
        )}
      </p>
      <div className="form-grid">
        {rows.map((row, index) => (
          <Field
            key={`${row.source}-${index}`}
            label={row.source}
            htmlFor={`import-map-${file.id}-${index}`}
          >
            <Select
              id={`import-map-${file.id}-${index}`}
              value={row.target}
              onChange={(event) =>
                setRows((current) =>
                  current.map((item, i) =>
                    i === index ? { ...item, target: event.target.value } : item,
                  ),
                )
              }
            >
              <option value="">{notMappedWord}</option>
              {columns.map((column) => (
                <option key={column.name} value={column.name}>
                  {column.name}
                  {column.required
                    ? ` · ${t("imports.column-required-suffix", "required")}`
                    : ""}
                </option>
              ))}
            </Select>
          </Field>
        ))}
      </div>

      <h3>{t("imports.recipes-heading", "Clean-up steps")}</h3>
      <p className="cell-sub">
        {t(
          "imports.recipes-hint",
          "Steps run in order on the mapped values. Leave fields blank to apply a step to every column.",
        )}
      </p>
      <label className="imports-check">
        <input
          type="checkbox"
          checked={hasDedupe}
          onChange={(event) => setDedupe(event.target.checked)}
        />
        <span>
          {t(
            "imports.dedupe-checkbox",
            "Remove duplicate rows before validation",
          )}
        </span>
      </label>
      {recipes.map((recipe, index) => (
        <div className="imports-recipe-row" key={`recipe-${index}`}>
          <Field
            label={t("imports.recipe-step", "Step")}
            htmlFor={`import-recipe-op-${file.id}-${index}`}
          >
            <Select
              id={`import-recipe-op-${file.id}-${index}`}
              value={recipe.op}
              onChange={(event) =>
                updateRecipe(index, { op: event.target.value as RecipeOp })
              }
            >
              {RECIPE_OPS.map((op) => (
                <option key={op} value={op}>
                  {opWord(op)}
                </option>
              ))}
            </Select>
          </Field>
          {recipe.op === "case" ? (
            <Field
              label={t("imports.recipe-case-mode", "Case")}
              htmlFor={`import-recipe-case-${file.id}-${index}`}
            >
              <Select
                id={`import-recipe-case-${file.id}-${index}`}
                value={recipe.caseMode}
                onChange={(event) =>
                  updateRecipe(index, { caseMode: event.target.value })
                }
              >
                <option value="upper">
                  {t("imports.case-upper", "Upper case")}
                </option>
                <option value="lower">
                  {t("imports.case-lower", "Lower case")}
                </option>
                <option value="title">
                  {t("imports.case-title", "Title case")}
                </option>
              </Select>
            </Field>
          ) : null}
          {recipe.op === "find_replace" ? (
            <>
              <Field
                label={t("imports.recipe-find", "Find")}
                htmlFor={`import-recipe-find-${file.id}-${index}`}
              >
                <Input
                  id={`import-recipe-find-${file.id}-${index}`}
                  value={recipe.find}
                  onChange={(event) =>
                    updateRecipe(index, { find: event.target.value })
                  }
                />
              </Field>
              <Field
                label={t("imports.recipe-replace", "Replace with")}
                htmlFor={`import-recipe-replace-${file.id}-${index}`}
              >
                <Input
                  id={`import-recipe-replace-${file.id}-${index}`}
                  value={recipe.replace}
                  onChange={(event) =>
                    updateRecipe(index, { replace: event.target.value })
                  }
                />
              </Field>
            </>
          ) : null}
          {recipe.op === "alias" ? (
            <Field
              label={t("imports.recipe-alias-domain", "Alias domain")}
              htmlFor={`import-recipe-domain-${file.id}-${index}`}
            >
              <Input
                id={`import-recipe-domain-${file.id}-${index}`}
                value={recipe.domain}
                onChange={(event) =>
                  updateRecipe(index, { domain: event.target.value })
                }
              />
            </Field>
          ) : null}
          {recipe.op !== "dedupe" && recipe.op !== "alias" ? (
            <Field
              label={t("imports.recipe-fields", "Fields")}
              htmlFor={`import-recipe-fields-${file.id}-${index}`}
              hint={t(
                "imports.recipe-fields-hint",
                "Column names separated by commas. Blank means every column.",
              )}
            >
              <Input
                id={`import-recipe-fields-${file.id}-${index}`}
                value={recipe.fieldsText}
                onChange={(event) =>
                  updateRecipe(index, { fieldsText: event.target.value })
                }
              />
            </Field>
          ) : null}
          <div className="imports-recipe-actions">
            <Button
              size="sm"
              aria-label={t("imports.recipe-move-up", "Move step up")}
              disabled={index === 0}
              onClick={() => moveRecipe(index, -1)}
            >
              <ArrowUp aria-hidden="true" data-icon="inline-start" />
              {t("imports.action-up", "Up")}
            </Button>
            <Button
              size="sm"
              aria-label={t("imports.recipe-move-down", "Move step down")}
              disabled={index === recipes.length - 1}
              onClick={() => moveRecipe(index, 1)}
            >
              <ArrowDown aria-hidden="true" data-icon="inline-start" />
              {t("imports.action-down", "Down")}
            </Button>
            <Button
              size="sm"
              variant="danger"
              aria-label={t("imports.recipe-remove", "Remove step")}
              onClick={() =>
                setRecipes((current) =>
                  current.filter((_, i) => i !== index),
                )
              }
            >
              <Trash2 aria-hidden="true" data-icon="inline-start" />
              {t("imports.action-remove", "Remove")}
            </Button>
          </div>
        </div>
      ))}
      <div className="imports-actions">
        <Button
          onClick={() =>
            setRecipes((current) => [...current, recipeDraftOf({ op: "trim" })])
          }
        >
          <Plus aria-hidden="true" data-icon="inline-start" />
          {t("imports.add-clean-up-step", "Add clean-up step")}
        </Button>
        <Button
          variant="primary"
          disabled={saving}
          onClick={() =>
            onSave({
              mapping: buildMapping(),
              recipes: buildRecipes(),
              profile_id: pickedProfile ? pickedProfile.id : null,
              resolved_aliases: asRecord(file.resolved_aliases),
            })
          }
        >
          {saving
            ? t("imports.saving-mapping", "Saving mapping…")
            : t("imports.save-mapping", "Save mapping")}
        </Button>
      </div>
      {saveError ? (
        <div className="error-state" role="alert">
          {saveError}
        </div>
      ) : null}

      <h3>{t("imports.mapping-profiles-heading", "Saved mappings")}</h3>
      {profiles.length > 0 ? (
        <div className="imports-actions">
          <Field
            label={t("imports.saved-mapping", "Saved mapping")}
            htmlFor={`import-profile-pick-${file.id}`}
          >
            <Select
              id={`import-profile-pick-${file.id}`}
              value={pickedProfileId}
              onChange={(event) => setPickedProfileId(event.target.value)}
            >
              <option value="">
                {t("imports.no-saved-mapping", "No saved mapping")}
              </option>
              {profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name} · {profile.source_system}
                </option>
              ))}
            </Select>
          </Field>
          <Button disabled={!pickedProfile} onClick={usePickedProfile}>
            {t("imports.use-saved-mapping", "Use saved mapping")}
          </Button>
        </div>
      ) : (
        <p className="cell-sub">
          {t(
            "imports.no-saved-mappings",
            "No saved mappings for this kind of file yet.",
          )}
        </p>
      )}
      <div className="form-grid">
        <Field
          label={t("imports.profile-name", "Profile name")}
          htmlFor={`import-profile-name-${file.id}`}
        >
          <Input
            id={`import-profile-name-${file.id}`}
            value={profileName}
            onChange={(event) => setProfileName(event.target.value)}
          />
        </Field>
        <Field
          label={t("imports.profile-source-system", "Source system")}
          htmlFor={`import-profile-source-${file.id}`}
          hint={t(
            "imports.profile-source-hint",
            "Where the file comes from, for example a legacy system name.",
          )}
        >
          <Input
            id={`import-profile-source-${file.id}`}
            value={profileSource}
            onChange={(event) => setProfileSource(event.target.value)}
          />
        </Field>
      </div>
      {createProfile.isError ? (
        <div className="error-state" role="alert">
          {apiErrorMessage(
            createProfile.error,
            t(
              "imports.mapping-profile-save-failed",
              "The mapping profile could not be saved.",
            ),
          )}
        </div>
      ) : null}
      <div className="imports-actions">
        <Button
          disabled={
            createProfile.isPending ||
            !profileName.trim() ||
            !profileSource.trim()
          }
          onClick={() => createProfile.mutate(crypto.randomUUID())}
        >
          {createProfile.isPending
            ? t("imports.saving-profile", "Saving profile…")
            : t("imports.save-as-mapping-profile", "Save as mapping profile")}
        </Button>
        {pickedProfile ? (
          <span className="cell-sub">
            <X aria-hidden="true" data-icon="inline-start" />
            {t(
              "imports.profile-pinned-on-save",
              "Saving the mapping pins the picked profile on this file.",
            )}
          </span>
        ) : null}
      </div>
    </div>
  );
}
