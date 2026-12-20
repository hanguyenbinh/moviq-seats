// Docker HEALTHCHECK: exits 0 when GET /api/health answers 200 (T006). Excluded from coverage (docs/COVERAGE.md).
const port = process.env.PORT ?? '3000';
fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2500) })
  .then((res) => process.exit(res.ok ? 0 : 1))
  .catch(() => process.exit(1));
