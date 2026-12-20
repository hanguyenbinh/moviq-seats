/** Layer rules of research.md R§2. Checked by api/test/arch/layers.spec.ts. */
const MODULES = '(shared|identity|events|notifications|admin)';
module.exports = {
  forbidden: [
    {
      name: 'domain-only-domain',
      comment: 'domain imports only its own domain and shared/domain, and no packages',
      severity: 'error',
      from: { path: `^src/${MODULES}/domain/` },
      to: { pathNot: [`^src/$1/domain/`, '^src/shared/domain/'], dependencyTypesNot: ['core'] },
    },
    {
      name: 'application-no-outer-layers',
      comment: 'application imports domain and ports only: no infrastructure, no web, no packages',
      severity: 'error',
      from: { path: `^src/${MODULES}/application/` },
      to: { pathNot: [`^src/${MODULES}/(domain|application)/`], dependencyTypesNot: ['core'] },
    },
    {
      name: 'infrastructure-not-web',
      severity: 'error',
      from: { path: `^src/${MODULES}/infrastructure/` },
      to: { path: `^src/${MODULES}/web/` },
    },
    {
      name: 'web-not-infrastructure',
      comment: 'controllers reach infrastructure only through ports; module files wire adapters',
      severity: 'error',
      from: { path: `^src/${MODULES}/web/` },
      to: { path: `^src/${MODULES}/infrastructure/` },
    },
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    exclude: { path: '\\.spec\\.ts$' },
  },
};
