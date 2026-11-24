/**
 * Vitest configuration for the backend.
 *
 * envDir: false — Vite (which Vitest runs on) normally reads `.env`, `.env.local`,
 * `.env.<mode>` and `.env.<mode>.local` from `envDir` (default: the project root) when it
 * starts. Setting it to `false` disables that loader completely, so no test run ever reads
 * `backend/.env` or any other environment file, wherever Vitest is started from.
 *
 * Tests that need configuration must provide fabricated values explicitly (for example
 * with vi.stubEnv). Variables already present in the test process's own environment are
 * unaffected; only the automatic loading of environment FILES is disabled.
 *
 * Test discovery, reporters and every other option keep Vitest's defaults.
 */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  envDir: false,
});
