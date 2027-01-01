import { defineConfig } from 'vite';

// base './' so the built dist/ folder works from any static host path.
export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 800 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 120000 },
} as never);
