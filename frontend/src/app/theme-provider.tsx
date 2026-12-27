import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import {
  ThemeContext,
  type StoredDisplayPreferences,
  type ThemeContextValue,
} from "@/lib/theme-context";
import {
  applyDisplay,
  DISPLAY_DEFAULTS,
  readAppliedDisplay,
  type DisplayPreferences,
} from "@/lib/theme";

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(readAppliedDisplay);

  useEffect(() => {
    applyDisplay(state);
  }, [state]);

  const setDisplay = useCallback(
    (change: Partial<DisplayPreferences>) => {
      const next = { ...state, ...change };
      setState(next);
      return next;
    },
    [state],
  );

  const hydrate = useCallback((stored: StoredDisplayPreferences) => {
    setState({
      theme: stored.theme ?? DISPLAY_DEFAULTS.theme,
      mode: stored.themeMode ?? DISPLAY_DEFAULTS.mode,
      density: stored.density ?? DISPLAY_DEFAULTS.density,
    });
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ ...state, setDisplay, hydrate }),
    [state, setDisplay, hydrate],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
