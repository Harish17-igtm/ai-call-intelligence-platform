"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type ThemeMode = "dark" | "light";

interface ThemeContextValue {
  readonly mode: ThemeMode;
  readonly ready: boolean;
  readonly setMode: (mode: ThemeMode) => void;
  readonly toggleMode: () => void;
}

const THEME_STORAGE_KEY = "ai-call-theme-mode";
const SUPER_ADMIN_THEME_STORAGE_KEY = "ai-call-super-admin-theme-mode";
const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useThemeMode(): ThemeContextValue | null {
  return useContext(ThemeContext);
}

export function ThemeProvider({ roleCode, children }: { roleCode: string; children: ReactNode }) {
  const supportsRoleTheme = roleCode === "COMPANY_ADMIN" || roleCode === "MANAGER" || roleCode === "EMPLOYEE";
  const isSuperAdmin = roleCode === "SUPER_ADMIN";
  const [mode, setMode] = useState<ThemeMode>("dark");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (isSuperAdmin) {
      let initialMode: ThemeMode = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
      try {
        const storedMode = window.localStorage.getItem(SUPER_ADMIN_THEME_STORAGE_KEY);
        if (storedMode === "light" || storedMode === "dark") initialMode = storedMode;
      } catch {
        // The system preference remains available when storage is unavailable.
      }
      document.documentElement.dataset.superAdminThemeMode = initialMode;
      setMode(initialMode);
    } else if (supportsRoleTheme) {
      try {
        const storedMode = window.localStorage.getItem(THEME_STORAGE_KEY);
        const initialMode: ThemeMode = storedMode === "light" ? "light" : "dark";
        document.documentElement.dataset.themeMode = initialMode;
        setMode(initialMode);
      } catch {
        document.documentElement.dataset.themeMode = "dark";
        setMode("dark");
      }
    }
    setReady(true);
  }, [isSuperAdmin, supportsRoleTheme]);

  const changeMode = useCallback((nextMode: ThemeMode) => {
    if (isSuperAdmin) {
      document.documentElement.dataset.superAdminThemeMode = nextMode;
    } else {
      document.documentElement.dataset.themeMode = nextMode;
    }
    setMode(nextMode);
    try {
      window.localStorage.setItem(isSuperAdmin ? SUPER_ADMIN_THEME_STORAGE_KEY : THEME_STORAGE_KEY, nextMode);
    } catch {
      // The current-page theme still changes when storage is unavailable.
    }
  }, [isSuperAdmin]);

  const toggleMode = useCallback(() => changeMode(mode === "dark" ? "light" : "dark"), [changeMode, mode]);
  const value = useMemo(() => ({ mode, ready, setMode: changeMode, toggleMode }), [changeMode, mode, ready, toggleMode]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
