import { createContext, useContext } from "react";

export type Theme = "light" | "dark";

const STORAGE_KEY = "owentech.theme";

/** The saved choice, or light (the design's default). localStorage can throw, so every access is guarded. */
export function readSavedTheme(): Theme {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function saveTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Storage unavailable: the choice lasts for this page view only.
  }
}

/** Puts the theme on <html> so every page, dialog and portal picks it up. */
export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

export interface ThemeContextValue {
  theme: Theme;
  setTheme: (theme: Theme) => void;
}

export const ThemeContext = createContext<ThemeContextValue>({ theme: "light", setTheme: () => {} });

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
