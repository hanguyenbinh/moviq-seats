// handleSummary: one machine-readable line per container, read by scripts/load-run.mjs ("SUMMARY_JSON {...}").
export const TREND_STATS = ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'];

function thresholdsOf(metric) {
  const out = {};
  const t = metric.thresholds || {};
  Object.keys(t).forEach(function (expr) {
    out[expr] = typeof t[expr] === 'object' ? !!t[expr].ok : !t[expr];
  });
  return out;
}

export function summarize(data, shard) {
  const metrics = {};
  Object.keys(data.metrics).forEach(function (name) {
    const m = data.metrics[name];
    metrics[name] = { type: m.type, values: m.values, thresholds: thresholdsOf(m) };
  });
  return { shard: shard, durationMs: data.state ? data.state.testRunDurationMs : null, metrics: metrics };
}

export function summaryOutput(data, shard) {
  return { stdout: 'SUMMARY_JSON ' + JSON.stringify(summarize(data, shard)) + '\n' };
}
