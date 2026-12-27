import { createContext, useContext } from "react";

import type { Density, DisplayPreferences, Theme, ThemeMode } from "./theme";

export interface StoredDisplayPreferences {
  theme: Theme | null;
  themeMode: ThemeMode | null;
  density: Density | null;
}

export interface ThemeContextValue extends DisplayPreferences {
  /** Apply part of the preferences on this device; returns the full result. */
  setDisplay: (change: Partial<DisplayPreferences>) => DisplayPreferences;
  /** Load the signed-in user's saved choices. Null means the default. */
  hydrate: (stored: StoredDisplayPreferences) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within ThemeProvider");
  }
  return context;
}
