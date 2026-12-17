export const THEMES = [
  "as400",
  "classic",
  "nord",
  "gruvbox",
  "meridian",
  "solarized",
] as const;

export type Theme = (typeof THEMES)[number];
export type ThemeMode = "light" | "dark";

export const THEME_LABELS: Record<Theme, string> = {
  as400: "AS/400",
  classic: "CLASSIC",
  nord: "NORD",
  gruvbox: "GRUVBOX",
  meridian: "MERIDIAN",
  solarized: "SOLARIZED",
};

const THEME_COOKIE = "theme";
const THEME_MODE_COOKIE = "theme-mode";
const MAX_AGE = 60 * 60 * 24 * 365;

export function isTheme(value: string | null | undefined): value is Theme {
  return THEMES.includes(value as Theme);
}

export function isThemeMode(value: string | null | undefined): value is ThemeMode {
  return value === "light" || value === "dark";
}

export function readCookie(name: string): string | null {
  if (typeof document === "undefined") {
    return null;
  }
  const prefix = `${name}=`;
  const match = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return match ? decodeURIComponent(match.slice(prefix.length)) : null;
}

export function writeCookie(name: string, value: string) {
  if (typeof document === "undefined") {
    return;
  }
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${MAX_AGE}; samesite=lax`;
}

export function readThemePreference(): { theme: Theme; mode: ThemeMode } {
  const theme = readCookie(THEME_COOKIE);
  const mode = readCookie(THEME_MODE_COOKIE);
  return {
    theme: isTheme(theme) ? theme : "as400",
    mode: isThemeMode(mode) ? mode : "dark",
  };
}

export function readAppliedTheme(): { theme: Theme; mode: ThemeMode } {
  if (typeof document === "undefined") {
    return { theme: "as400", mode: "dark" };
  }
  const theme = document.documentElement.getAttribute("data-theme");
  return {
    theme: isTheme(theme) ? theme : "as400",
    mode: document.documentElement.classList.contains("dark") ? "dark" : "light",
  };
}

export function applyTheme(theme: Theme, mode: ThemeMode, persist = true) {
  if (typeof document === "undefined") {
    return;
  }
  const root = document.documentElement;
  root.setAttribute("data-theme", theme);
  root.classList.toggle("dark", mode === "dark");
  root.style.colorScheme = mode;
  if (persist) {
    writeCookie(THEME_COOKIE, theme);
    writeCookie(THEME_MODE_COOKIE, mode);
  }
}
