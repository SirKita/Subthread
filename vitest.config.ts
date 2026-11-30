import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Phase 0 tests are pure logic; switch a file to happy-dom with
    // `// @vitest-environment happy-dom` once DOM-dependent tests arrive.
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    include: ['src/**/*.test.ts'],
    // Vitest replaces CSS imports with nothing by default. The shared stylesheet is read as
    // text (`?inline`) by the mount helper and by the theming test, so it is the exception.
    css: { include: [/ui.styles.css/] },
  },
});
