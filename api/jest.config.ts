import type { Config } from 'jest';

const tsJest: Config['transform'] = {
  '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json', isolatedModules: true }],
};

const config: Config = {
  projects: [
    {
      displayName: 'unit',
      rootDir: '.',
      testEnvironment: 'node',
      transform: tsJest,
      testMatch: ['<rootDir>/src/**/*.spec.ts', '<rootDir>/test/arch/*.spec.ts'],
    },
    {
      displayName: 'int',
      rootDir: '.',
      testEnvironment: 'node',
      transform: tsJest,
      testMatch: ['<rootDir>/test/int/*.int-spec.ts'],
      globalSetup: '<rootDir>/test/support/global-setup.ts',
      setupFilesAfterEnv: ['<rootDir>/test/support/teardown-each-file.ts'],
    },
  ],
  testTimeout: 30000,
  // Exclusions and reasons: docs/COVERAGE.md.
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.spec.ts',
    '!src/main.ts',
    '!src/worker.ts',
    '!src/migrate.ts',
    '!src/healthcheck.ts',
    '!src/load/**',
  ],
  // branches 88.5: ts-jest (isolatedModules) emits decorator-metadata ternaries that no test can reach; each admin
  // controller adds more, so the reachable ceiling fell below 89 (docs/COVERAGE.md; user decision 2026-12-20).
  coverageThreshold: { global: { lines: 95, branches: 88.5, functions: 95, statements: 95 } },
  coverageDirectory: 'coverage',
};

export default config;
