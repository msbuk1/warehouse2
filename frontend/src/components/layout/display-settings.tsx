import { useRef, useState } from "react";
import { Check, Moon, Palette, Rows3, Rows4, Sun, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useToast } from "@/components/ui/toast";
import { auth } from "@/features/auth";
import {
  DISPLAY_DEFAULTS,
  type Density,
  type DisplayPreferences,
  type Theme,
  type ThemeMode,
} from "@/lib/theme";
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

export function DisplaySettings() {
  const { theme, mode, density, setDisplay } = useTheme();
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  const change = (preferences: Partial<DisplayPreferences>) => {
    auth.updateDisplayPreferences(setDisplay(preferences)).catch(() => {
      showToast("Your display choice is on this device only. It could not be saved.");
    });
  };

  const otherDensity: Density = density === "compact" ? "comfy" : "compact";
  const otherMode: ThemeMode = mode === "dark" ? "light" : "dark";

  return (
    <>
      <Button
        aria-label={`Switch to ${otherDensity} spacing`}
        title={`Switch to ${otherDensity} spacing`}
        onClick={() => change({ density: otherDensity })}
      >
        {otherDensity === "compact" ? (
          <Rows4 aria-hidden="true" />
        ) : (
          <Rows3 aria-hidden="true" />
        )}
        <span className="btn-label">{otherDensity === "compact" ? "Compact" : "Comfy"}</span>
      </Button>
      <Button
        aria-label={`Switch to ${otherMode} theme`}
        title={`Switch to ${otherMode} theme`}
        onClick={() => change({ mode: otherMode })}
      >
        {otherMode === "dark" ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
        <span className="btn-label">{otherMode === "dark" ? "Dark" : "Light"}</span>
      </Button>
      <Button
        aria-label="Display settings"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Palette aria-hidden="true" />
        <span className="btn-label">Display</span>
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        aria-labelledby="display-dialog-title"
        initialFocusRef={closeRef}
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <h2 className="dialog-title" id="display-dialog-title">
              Display
            </h2>
            <p className="dialog-sub">Your choices are saved to your account.</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="Close display settings"
            onClick={() => setOpen(false)}
          >
            <X aria-hidden="true" />
          </button>
        </div>
        <div className="dialog-body">
          <div className="dialog-field">
            <span className="field-label">Spacing</span>
            <SegmentedControl
              label="Spacing"
              options={[
                { value: "comfy", label: "Comfy" },
                { value: "compact", label: "Compact" },
              ]}
              value={density}
              onChange={(value) => change({ density: value as Density })}
            />
          </div>
          <div className="dialog-field">
            <span className="field-label" id="theme-options-label">
              Theme
            </span>
            <div className="theme-options" role="group" aria-labelledby="theme-options-label">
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
          </div>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => change(DISPLAY_DEFAULTS)}>Reset to default</Button>
          <Button variant="primary" onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      </Dialog>
    </>
  );
}
