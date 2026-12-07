const { resolve } = require('node:path');
const { configDefaults, defineConfig } = require('vitest/config');

const frontendSource = resolve(__dirname, '../front-end-web/src').replaceAll('\\', '/');
const frontendSourcePattern = new RegExp(`^${frontendSource.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`);

module.exports = defineConfig({
  test: {
    environment: 'node',
    pool: 'threads',
    maxWorkers: 1,
    fileParallelism: false,
    clearMocks: true,
    server: { deps: { inline: [frontendSourcePattern] } },
    // The package runs the disposition fixture separately with node:test.
    exclude: [...configDefaults.exclude, 'tests/integration/cv-legacy-disposition.test.cjs'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.js'],
      exclude: ['src/server.js', 'src/config/prisma.js']
    }
  }
});
