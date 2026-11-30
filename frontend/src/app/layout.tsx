import type { Metadata } from "next";
import "./globals.css";

const themePreferenceBootstrap = `const systemMode = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
document.documentElement.dataset.superAdminThemeMode = systemMode;
try {
  const mode = localStorage.getItem("ai-call-theme-mode");
  document.documentElement.dataset.themeMode = mode === "light" ? "light" : "dark";
  const superAdminMode = localStorage.getItem("ai-call-super-admin-theme-mode");
  if (superAdminMode === "light" || superAdminMode === "dark") {
    document.documentElement.dataset.superAdminThemeMode = superAdminMode;
  }
} catch {
  document.documentElement.dataset.themeMode = "dark";
}`;

export const metadata: Metadata = {
  title: "AI Call Intelligence",
  description: "AI Call Intelligence Platform",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" data-theme-mode="dark" data-super-admin-theme-mode="dark" suppressHydrationWarning>
      <head>
        <script id="theme-mode-bootstrap" dangerouslySetInnerHTML={{ __html: themePreferenceBootstrap }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
