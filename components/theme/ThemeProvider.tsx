"use client";

import { createContext, useContext, useMemo, useSyncExternalStore } from "react";

export type Theme = "light" | "dark";

const THEME_STORAGE_KEY = "cb_theme";
const THEME_CHANGE_EVENT = "cardano-bounties-theme-change";

type ThemeContextValue = {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

let inMemoryTheme: Theme = "light";
let hasStorageWriteFailure = false;

function getStoredTheme(): Theme {
  if (typeof window === "undefined") return "light";
  if (hasStorageWriteFailure) return inMemoryTheme;

  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "dark" || stored === "light") {
      inMemoryTheme = stored;
      return stored;
    }
    return inMemoryTheme;
  } catch {
    return inMemoryTheme;
  }
}

function getServerTheme(): Theme {
  return "light";
}

function subscribeToThemeChange(onStoreChange: () => void) {
  applyTheme(getStoredTheme());

  function handleStorageChange(event: StorageEvent) {
    if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
    hasStorageWriteFailure = false;
    applyTheme(getStoredTheme());
    onStoreChange();
  }

  function handleThemeChange() {
    applyTheme(getStoredTheme());
    onStoreChange();
  }

  window.addEventListener("storage", handleStorageChange);
  window.addEventListener(THEME_CHANGE_EVENT, handleThemeChange);

  return () => {
    window.removeEventListener("storage", handleStorageChange);
    window.removeEventListener(THEME_CHANGE_EVENT, handleThemeChange);
  };
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const theme = useSyncExternalStore(subscribeToThemeChange, getStoredTheme, getServerTheme);

  const value = useMemo<ThemeContextValue>(() => {
    function setTheme(nextTheme: Theme) {
      inMemoryTheme = nextTheme;
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
        hasStorageWriteFailure = false;
      } catch {
        hasStorageWriteFailure = true;
      }
      applyTheme(nextTheme);
      window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
    }

    return {
      theme,
      setTheme,
      toggleTheme: () => setTheme(theme === "dark" ? "light" : "dark"),
    };
  }, [theme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const value = useContext(ThemeContext);

  if (!value) {
    throw new Error("useTheme must be used within ThemeProvider");
  }

  return value;
}
