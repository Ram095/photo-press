import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const alias = { '@': fileURLToPath(new URL('./src/web', import.meta.url)), '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)) };

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: { name: 'node', environment: 'node', include: ['tests/**/*.test.{ts,tsx}'], exclude: ['tests/web/**'] },
      },
      {
        resolve: { alias },
        test: { name: 'web', environment: 'jsdom', setupFiles: ['tests/web/setup.ts'], css: false, include: ['tests/web/**/*.test.{ts,tsx}'] },
      },
    ],
  },
});
