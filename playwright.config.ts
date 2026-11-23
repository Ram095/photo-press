import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'playwright/test';

// The e2e stack is its own: a production build in a temp dir, served by the API server on an uncommon port,
// with a throwaway projects folder and fake AI. It never touches your dev servers (:5173/:5174) or projects/.
const PORT = 5490;
const root = path.join(os.tmpdir(), 'keepsake-e2e');
const dist = path.join(root, 'dist');
const projects = path.join(root, 'projects');

export default defineConfig({
  globalTeardown: './tests/e2e/teardown.ts',
  testDir: 'tests/e2e',
  testMatch: '*.spec.ts',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${PORT}`, viewport: { width: 1440, height: 900 }, acceptDownloads: true },
  webServer: {
    command: `rm -rf "${root}" && node node_modules/vite/bin/vite.js build --outDir "${dist}" --emptyOutDir --logLevel error && node node_modules/tsx/dist/cli.mjs src/server/index.ts`,
    url: `http://127.0.0.1:${PORT}/api/projects`,
    reuseExistingServer: false,
    timeout: 240_000,
    env: { PORT: String(PORT), WEB_DIST: dist, PROJECTS_DIR: projects, AI_FAKE: '1', WEB_ORIGIN: '', NODE_ENV: 'production' },
  },
});
