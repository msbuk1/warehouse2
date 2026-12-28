/**
 * Display preferences. The colour set and the mode together give the four
 * ready-made themes: light, dark, and a colour-blind version of each.
 */
export const THEMES = ["standard", "colour-blind"] as const;

export type Theme = (typeof THEMES)[number];
export type ThemeMode = "light" | "dark";
export type Density = "comfy" | "compact";

export interface DisplayPreferences {
  theme: Theme;
  mode: ThemeMode;
  density: Density;
}

/** Used until a user has saved a choice. Keep index.html in step. */
export const DISPLAY_DEFAULTS: DisplayPreferences = {
  theme: "standard",
  mode: "light",
  density: "comfy",
};

const THEME_COOKIE = "theme";
const THEME_MODE_COOKIE = "theme-mode";
const DENSITY_COOKIE = "density";
const MAX_AGE = 60 * 60 * 24 * 365;

export function isTheme(value: string | null | undefined): value is Theme {
  return THEMES.includes(value as Theme);
}

export function isThemeMode(value: string | null | undefined): value is ThemeMode {
  return value === "light" || value === "dark";
}

export function isDensity(value: string | null | undefined): value is Density {
  return value === "comfy" || value === "compact";
}

export function writeCookie(name: string, value: string) {
  if (typeof document === "undefined") {
    return;
  }
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${MAX_AGE}; samesite=lax`;
}

export function readCookie(name: string): string | null {
  for (const part of document.cookie.split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** What the script in index.html applied before first paint. */
export function readAppliedDisplay(): DisplayPreferences {
  if (typeof document === "undefined") {
    return DISPLAY_DEFAULTS;
  }
  const root = document.documentElement;
  const theme = root.getAttribute("data-theme");
  const density = root.getAttribute("data-density");
  return {
    theme: isTheme(theme) ? theme : DISPLAY_DEFAULTS.theme,
    mode: root.classList.contains("dark") ? "dark" : "light",
    density: isDensity(density) ? density : DISPLAY_DEFAULTS.density,
  };
}

export function applyDisplay({ theme, mode, density }: DisplayPreferences) {
  if (typeof document === "undefined") {
    return;
  }
  const root = document.documentElement;
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-density", density);
  root.classList.toggle("dark", mode === "dark");
  root.style.colorScheme = mode;
  writeCookie(THEME_COOKIE, theme);
  writeCookie(THEME_MODE_COOKIE, mode);
  writeCookie(DENSITY_COOKIE, density);
}
