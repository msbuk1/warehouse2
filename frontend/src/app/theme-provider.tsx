import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { ThemeContext, type ThemeContextValue } from "@/lib/theme-context";
import {
  applyTheme,
  isTheme,
  isThemeMode,
  readAppliedTheme,
  type Theme,
  type ThemeMode,
} from "@/lib/theme";

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(readAppliedTheme);

  useEffect(() => {
    applyTheme(state.theme, state.mode);
  }, [state]);

  const setTheme = useCallback((theme: Theme) => {
    setState((current) => ({ ...current, theme }));
  }, []);

  const setMode = useCallback((mode: ThemeMode) => {
    setState((current) => ({ ...current, mode }));
  }, []);

  const toggleMode = useCallback(() => {
    setState((current) => ({
      ...current,
      mode: current.mode === "dark" ? "light" : "dark",
    }));
  }, []);

  const hydrate = useCallback((theme?: Theme | null, mode?: ThemeMode | null) => {
    // A null user preference is the documented NULL fallback: meridian / dark.
    // Only an omitted value keeps whatever the cookies already applied.
    setState((current) => ({
      theme:
        theme === undefined ? current.theme : isTheme(theme) ? theme : "meridian",
      mode:
        mode === undefined ? current.mode : isThemeMode(mode) ? mode : "dark",
    }));
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ ...state, setTheme, setMode, toggleMode, hydrate }),
    [state, setTheme, setMode, toggleMode, hydrate],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
