import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Frontend component tests. jsdom environment, the "@" alias of tsconfig.json, and automatic JSX through Oxc (Vite 8; the Next.js tsconfig keeps JSX untouched).
 * pool vmThreads: with this Node version the default worker pools fail to start Vitest's runner on this machine (the backend has the same
 * quirk and runs with --pool=vmThreads); the setting is explicit here so `npm test` works.
 * envDir false: no .env file is ever read by tests.
 */
export default defineConfig({
  envDir: false,
  oxc: { jsx: { runtime: "automatic" } },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { environment: "jsdom", include: ["tests/**/*.test.{ts,tsx}"], pool: "vmThreads", restoreMocks: false },
});
