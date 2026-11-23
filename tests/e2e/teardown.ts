import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Removes the e2e stack's temp build and projects (the path matches playwright.config.ts). */
export default async function globalTeardown(): Promise<void> {
  await fs.rm(path.join(os.tmpdir(), 'keepsake-e2e'), { recursive: true, force: true });
}
