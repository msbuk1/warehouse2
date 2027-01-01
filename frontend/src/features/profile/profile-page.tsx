import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { Check } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { auth } from "@/features/auth";
import type { AuthUser } from "@/features/auth/auth-adapter";
import { languagesQueryOptions } from "@/features/labels/queries";
import { DEFAULT_LANGUAGE, saveLanguage, t } from "@/lib/labels";
import { DISPLAY_DEFAULTS, type Theme, type ThemeMode } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

interface ReadyMadeTheme {
  label: string;
  theme: Theme;
  mode: ThemeMode;
  /** Swatch colours: page, navigation, then good, warning and problem. */
  swatch: [string, string, string, string, string];
}

/** Swatches show themes that are not active, so they cannot use the tokens. */
const READY_MADE_THEMES: ReadyMadeTheme[] = [
  {
    label: t("profile.light", "Light"),
    theme: "standard",
    mode: "light",
    swatch: ["#f3f5f9", "#0b1f5c", "#0b6b3a", "#c27a00", "#b3202a"],
  },
  {
    label: t("profile.dark", "Dark"),
    theme: "standard",
    mode: "dark",
    swatch: ["#0f131b", "#0a163d", "#63d297", "#d99a1c", "#ff9a9a"],
  },
  {
    label: t("profile.light-colour-blind", "Light, colour blind"),
    theme: "colour-blind",
    mode: "light",
    swatch: ["#f3f5f9", "#0b1f5c", "#00408f", "#ffc24a", "#7d1145"],
  },
  {
    label: t("profile.dark-colour-blind", "Dark, colour blind"),
    theme: "colour-blind",
    mode: "dark",
    swatch: ["#0f131b", "#0a163d", "#a9d4ff", "#ffb000", "#c23c89"],
  },
];

/** Saves the user's language, then reloads so every label is read again. */
function LanguagePanel({ user }: { user: AuthUser }) {
  const languages = useQuery(languagesQueryOptions());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = user.language ?? DEFAULT_LANGUAGE;
  const options = (languages.data ?? []).filter((language) => language.is_active);
  const current = options.some((language) => language.code === saved) ? saved : DEFAULT_LANGUAGE;

  const change = async (language: string) => {
    setSaving(true);
    setError(null);
    try {
      await auth.updateLanguage(language);
    } catch {
      setSaving(false);
      setError(t("profile.language-not-saved", "Your language could not be saved. Try again."));
      return;
    }
    saveLanguage(language);
    window.location.reload();
  };

  return (
    <Panel aria-labelledby="profile-language-title">
      <PanelHead
        title={t("profile.language", "Language")}
        id="profile-language-title"
        meta={t("profile.saved-to-your-account", "Saved to your account")}
      />
      <PanelBody>
        <Field
          label={t("profile.language-for-screens", "Language for screens")}
          htmlFor="profile-language"
          hint={t(
            "profile.language-hint",
            "The page reloads. Anything not translated yet stays in English.",
          )}
          error={
            languages.isError
              ? t("profile.languages-not-loaded", "The languages could not be loaded.")
              : (error ?? undefined)
          }
        >
          <Select
            id="profile-language"
            value={current}
            disabled={saving || options.length === 0}
            onChange={(event) => void change(event.target.value)}
          >
            {/* A language's own name is not a label. */}
            {options.length === 0 ? <option value={current}>English</option> : null}
            {options.map((language) => (
              <option key={language.code} value={language.code}>
                {language.name}
              </option>
            ))}
          </Select>
        </Field>
      </PanelBody>
    </Panel>
  );
}

/** AST-09 cap for the assistant preference text, mirrored by the server. */
const ASSISTANT_CONTEXT_MAX_CHARS = 1000;

/**
 * AST-09: the user's own assistant preferences. Saved to their account and
 * sent with every assistant reply as a labelled preference block; it shapes
 * tone and focus only and never widens access or data scope.
 */
function AssistantPreferences({ user }: { user: AuthUser }) {
  const router = useRouter();
  const { showToast } = useToast();
  const [draft, setDraft] = useState(user.assistantContext ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const overLimit = draft.length > ASSISTANT_CONTEXT_MAX_CHARS;

  const save = async () => {
    if (overLimit) {
      setError(
        t(
          "profile.assistant-preferences-too-long",
          "Too long — keep it to 1,000 characters or fewer.",
        ),
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await auth.updateAssistantContext(draft);
      // Reads the session again so the saved text is what the page shows.
      await router.invalidate();
      showToast(t("profile.assistant-preferences-saved", "Assistant preferences saved."));
    } catch {
      setError(
        t(
          "profile.assistant-preferences-not-saved",
          "Your assistant preferences could not be saved. Try again.",
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel aria-labelledby="profile-assistant-title">
      <PanelHead
        title={t("profile.assistant-preferences", "Assistant preferences")}
        id="profile-assistant-title"
        meta={t("profile.saved-to-your-account", "Saved to your account")}
      />
      <PanelBody>
        <Field
          label={t("profile.assistant-preferences-label", "Your preferences for the assistant")}
          htmlFor="profile-assistant-context"
          hint={t(
            "profile.assistant-preferences-hint",
            "Up to 1,000 characters. This shapes the assistant's tone and focus only — it cannot give you access to anything new, and it never changes what data you can see.",
          )}
          error={
            overLimit
              ? t(
                  "profile.assistant-preferences-too-long",
                  "Too long — keep it to 1,000 characters or fewer.",
                )
              : (error ?? undefined)
          }
        >
          <Textarea
            id="profile-assistant-context"
            rows={4}
            value={draft}
            disabled={saving}
            onChange={(event) => setDraft(event.target.value)}
          />
        </Field>
      </PanelBody>
      <PanelFoot>
        <span>{`${draft.length} / ${ASSISTANT_CONTEXT_MAX_CHARS}`}</span>
        <Button onClick={() => void save()} disabled={saving || overLimit}>
          {t("profile.save-preferences", "Save preferences")}
        </Button>
      </PanelFoot>
    </Panel>
  );
}

/** Whether the user may switch the inspector on; the server checks it again (INS-02). */
const INSPECTOR_PERMISSION = "reports:query:view";

function ReportingTools({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const { showToast } = useToast();
  const [saving, setSaving] = useState(false);

  const change = async () => {
    setSaving(true);
    try {
      await auth.setInspectorEnabled(!enabled);
      // Reads the session again, which adds or removes the inspector at once.
      await router.invalidate();
    } catch {
      showToast(t(
        "profile.the-record-inspector-setting-could-not-be",
        "The record inspector setting could not be saved, so it has not changed.",
      ));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel aria-labelledby="profile-reporting-title">
      <PanelHead
        title={t("profile.reporting-tools", "Reporting tools")}
        id="profile-reporting-title"
        meta={t(
          "profile.shown-because-you-have-the-reporting-role",
          "Shown because you have the Reporting role",
        )}
      />
      <PanelBody>
        <div className="setting-row">
          <div>
            <strong id="inspector-switch-label">{t("profile.record-inspector", "Record inspector")}</strong>
            <p id="inspector-switch-hint">
              {t(
                "profile.adds-a-small-tab-to-the-right",
                "Adds a small tab to the right-hand edge of every page. Use it to see all the data behind a customer, supplier or product, and to query or export it.",
              )}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={enabled}
            aria-labelledby="inspector-switch-label"
            aria-describedby="inspector-switch-hint"
            disabled={saving}
            onClick={() => void change()}
          />
        </div>
      </PanelBody>
    </Panel>
  );
}

export function ProfilePage({ user }: { user: AuthUser }) {
  const { theme, mode, setDisplay } = useTheme();
  const { showToast } = useToast();

  const change = (choice: { theme: Theme; mode: ThemeMode }) => {
    auth.updateDisplayPreferences(setDisplay(choice)).catch(() => {
      showToast(t(
        "profile.your-theme-is-on-this-device-only",
        "Your theme is on this device only. It could not be saved.",
      ));
    });
  };

  return (
    <>
      <PageHeader
        title={t("profile.user-profile", "User profile")}
        subtitle={t("profile.your-details-and-personal-settings", "Your details and personal settings")}
        breadcrumbs={[{ label: t("profile.user-profile", "User profile") }]}
      />
      <div className="profile-grid">
        <div className="stack">
          <Panel aria-labelledby="profile-theme-title">
            <PanelHead title={t("profile.theme", "Theme")} id="profile-theme-title" meta={t("profile.saved-to-your-account", "Saved to your account")} />
            <PanelBody>
              <div className="theme-options" role="group" aria-labelledby="profile-theme-title">
                {READY_MADE_THEMES.map((option) => {
                  const active = option.theme === theme && option.mode === mode;
                  const [page, navigation, ...status] = option.swatch;
                  return (
                    <button
                      key={option.label}
                      type="button"
                      className="theme-option"
                      aria-pressed={active}
                      onClick={() => change({ theme: option.theme, mode: option.mode })}
                    >
                      <span className="theme-swatch" aria-hidden="true">
                        <span style={{ background: navigation }} />
                        <span className="theme-swatch-body" style={{ background: page }}>
                          {status.map((colour) => (
                            <i key={colour} style={{ background: colour }} />
                          ))}
                        </span>
                      </span>
                      <span className="theme-option-label">
                        {option.label}
                        {active ? <Check aria-hidden="true" /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </PanelBody>
            <PanelFoot>
              <span>{t("profile.changes-apply-straight-away", "Changes apply straight away")}</span>
              <Button
                onClick={() =>
                  change({ theme: DISPLAY_DEFAULTS.theme, mode: DISPLAY_DEFAULTS.mode })
                }
              >
                {t("profile.reset-to-default", "Reset to default")}
              </Button>
            </PanelFoot>
          </Panel>
          <LanguagePanel user={user} />
          <AssistantPreferences user={user} />
          {user.permissions.includes(INSPECTOR_PERMISSION) ? (
            <ReportingTools enabled={user.inspectorEnabled === true} />
          ) : null}
        </div>
        <Panel aria-labelledby="profile-details-title">
          <PanelHead title={t("profile.your-details", "Your details")} id="profile-details-title" />
          <PanelBody>
            <dl className="kv">
              <dt>{t("common.name", "Name")}</dt>
              <dd>
                <strong>{user.displayName}</strong>
              </dd>
            </dl>
            <dl className="kv">
              <dt>{t("common.login", "Login")}</dt>
              <dd>{user.login}</dd>
            </dl>
            <dl className="kv">
              <dt>{t("common.roles", "Roles")}</dt>
              <dd>{user.roles.join(" · ") || t("common.none", "None")}</dd>
            </dl>
            <dl className="kv">
              <dt>{t("profile.permissions-held", "Permissions held")}</dt>
              <dd>{user.permissions.length}</dd>
            </dl>
            <dl className="kv">
              <dt>{t("profile.location-scope", "Location scope")}</dt>
              <dd>{user.locationScope ? user.locationScope.join(" · ") : t("profile.all-locations", "All locations")}</dd>
            </dl>
            {user.breakGlass.length > 0 ? (
              <dl className="kv">
                <dt>{t("profile.break-glass", "Break glass")}</dt>
                <dd>
                  <strong>
                    {user.breakGlass.map((grant) => grant.roleCode).join(" · ")}
                  </strong>
                </dd>
              </dl>
            ) : null}
          </PanelBody>
        </Panel>
      </div>
    </>
  );
}
