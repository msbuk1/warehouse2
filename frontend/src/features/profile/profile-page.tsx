import { Check } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelFoot, PanelHead } from "@/components/ui/panel";
import { useToast } from "@/components/ui/toast";
import { auth } from "@/features/auth";
import type { AuthUser } from "@/features/auth/auth-adapter";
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
    label: "Light",
    theme: "standard",
    mode: "light",
    swatch: ["#f3f5f9", "#0b1f5c", "#0b6b3a", "#c27a00", "#b3202a"],
  },
  {
    label: "Dark",
    theme: "standard",
    mode: "dark",
    swatch: ["#0f131b", "#0a163d", "#63d297", "#d99a1c", "#ff9a9a"],
  },
  {
    label: "Light, colour blind",
    theme: "colour-blind",
    mode: "light",
    swatch: ["#f3f5f9", "#0b1f5c", "#00408f", "#ffc24a", "#7d1145"],
  },
  {
    label: "Dark, colour blind",
    theme: "colour-blind",
    mode: "dark",
    swatch: ["#0f131b", "#0a163d", "#a9d4ff", "#ffb000", "#c23c89"],
  },
];

export function ProfilePage({ user }: { user: AuthUser }) {
  const { theme, mode, setDisplay } = useTheme();
  const { showToast } = useToast();

  const change = (choice: { theme: Theme; mode: ThemeMode }) => {
    auth.updateDisplayPreferences(setDisplay(choice)).catch(() => {
      showToast("Your theme is on this device only. It could not be saved.");
    });
  };

  return (
    <>
      <PageHeader
        title="User profile"
        subtitle="Your details and personal settings"
        breadcrumbs={[{ label: "User profile" }]}
      />
      <div className="profile-grid">
        <Panel aria-labelledby="profile-theme-title">
          <PanelHead title="Theme" id="profile-theme-title" meta="Saved to your account" />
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
            <span>Changes apply straight away</span>
            <Button
              onClick={() =>
                change({ theme: DISPLAY_DEFAULTS.theme, mode: DISPLAY_DEFAULTS.mode })
              }
            >
              Reset to default
            </Button>
          </PanelFoot>
        </Panel>
        <Panel aria-labelledby="profile-details-title">
          <PanelHead title="Your details" id="profile-details-title" />
          <PanelBody>
            <dl className="kv">
              <dt>Name</dt>
              <dd>
                <strong>{user.displayName}</strong>
              </dd>
            </dl>
            <dl className="kv">
              <dt>Login</dt>
              <dd>{user.login}</dd>
            </dl>
            <dl className="kv">
              <dt>Roles</dt>
              <dd>{user.roles.join(" · ") || "None"}</dd>
            </dl>
            <dl className="kv">
              <dt>Permissions held</dt>
              <dd>{user.permissions.length}</dd>
            </dl>
            <dl className="kv">
              <dt>Location scope</dt>
              <dd>{user.locationScope ? user.locationScope.join(" · ") : "All locations"}</dd>
            </dl>
            {user.breakGlass.length > 0 ? (
              <dl className="kv">
                <dt>Break glass</dt>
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
