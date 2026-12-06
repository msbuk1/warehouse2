import { useRef, useState } from "react";
import { Palette, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { auth } from "@/features/auth";
import { useTheme } from "@/lib/theme-context";
import { THEME_LABELS, THEMES, type Theme, type ThemeMode } from "@/lib/theme";

export function ThemeSwitch() {
  const { theme, mode, setTheme, setMode } = useTheme();
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  const chooseTheme = (option: Theme) => {
    setTheme(option);
    void auth.updateThemePreference(option, mode);
  };

  const chooseMode = (value: string) => {
    const next = value as ThemeMode;
    setMode(next);
    void auth.updateThemePreference(theme, next);
  };

  return (
    <>
      <Button
        size="sm"
        className="theme-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        title="Colour theme and mode"
      >
        <Palette aria-hidden="true" />
        [ {THEME_LABELS[theme]} ]
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        aria-labelledby="theme-dialog-title"
        initialFocusRef={closeRef}
      >
        <div className="dialog-head">
          <div className="dialog-head-main">
            <span className="dialog-eyebrow">DISPLAY</span>
            <h2 className="dialog-title" id="theme-dialog-title">
              THEME
            </h2>
            <p className="dialog-sub">FIVE PALETTES · LIGHT AND DARK</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn icon-btn-sm"
            aria-label="Close theme switch"
            onClick={() => setOpen(false)}
          >
            <X aria-hidden="true" />
          </button>
        </div>
        <div className="dialog-body">
          <div className="dialog-field">
            <span className="mini-label">MODE</span>
            <SegmentedControl
              label="Colour mode"
              options={[
                { value: "light", label: "LIGHT" },
                { value: "dark", label: "DARK" },
              ]}
              value={mode}
              onChange={chooseMode}
            />
          </div>
          <div className="dialog-field">
            <span className="mini-label">PALETTE</span>
            <div className="theme-options">
              {THEMES.map((option: Theme) => (
                <button
                  key={option}
                  type="button"
                  className="theme-option"
                  aria-label={THEME_LABELS[option]}
                  aria-pressed={option === theme}
                  onClick={() => chooseTheme(option)}
                >
                  <span>{THEME_LABELS[option]}</span>
                  <span className="theme-option-state">
                    {option === theme ? "[ ACTIVE ]" : ""}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <p className="auth-hint">
            THE PREFERENCE IS MIRRORED IN THE theme / theme-mode COOKIES AND APPLIED BEFORE FIRST
            PAINT. SIGN-IN HYDRATES IT FROM THE USER RECORD.
          </p>
        </div>
        <div className="dialog-foot">
          <Button onClick={() => setOpen(false)}>[ CLOSE ]</Button>
        </div>
      </Dialog>
    </>
  );
}
