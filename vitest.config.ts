import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./src/test/setupTests.ts'],
    include: ['src/**/*.test.ts'],
  },
});
