import { defineConfig } from 'vitest/config';

// Tests run the park simulation headless: jsdom stands in for the browser and
// tests/helpers/setup.ts replaces asset loading, so no GPU or network is needed.
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/helpers/setup.ts'],
    testTimeout: 120_000,
  },
});
