// node --test load/sample-stats.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countPgConnections, evaluate, parseAnon } from './sample-stats.mjs';

test('parseAnon reads the anon line only', () => {
  assert.equal(parseAnon('anon 1234\nfile 99\nanon_thp 5\n'), 1234);
  assert.equal(parseAnon('file 99\n'), null);
});

test('countPgConnections counts ESTABLISHED sockets on local port 5432 (tcp and tcp6)', () => {
  const tcp = [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 00000000:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000    70        0 1 1',
    '   1: 0A1E0003:1538 0A1E0005:9C40 01 00000000:00000000 00:00000000 00000000    70        0 2 1',
    '   2: 0A1E0003:1538 0A1E0006:9C41 01 00000000:00000000 00:00000000 00000000    70        0 3 1',
    '   3: 0A1E0003:9C50 0A1E0007:0050 01 00000000:00000000 00:00000000 00000000     0        0 4 1',
    '   4: 0A1E0003:1538 0A1E0008:9C42 06 00000000:00000000 00:00000000 00000000     0        0 5 1',
  ].join('\n');
  const tcp6 = '   0: 00000000000000000000000001000000:1538 0000:0000 01 0 0\n';
  assert.equal(countPgConnections(tcp + '\n' + tcp6), 3);
});

const series = (name, values) => values.map((v, i) => ({ minute: i, anon: { [name]: v }, connections: 10 }));

test('evaluate: flat memory passes, 20 % growth fails, budget breach fails', () => {
  const flat = series('api-1', Array.from({ length: 31 }, (_, i) => 100 + (i % 2)));
  assert.equal(evaluate(flat, { budget: 70 }).ok, true);
  const growing = series('api-1', Array.from({ length: 31 }, (_, i) => (i < 5 ? 100 : 100 + (i - 5) * 1)));
  const g = evaluate(growing, { budget: 70 });
  assert.equal(g.ok, false);
  assert.ok(g.containers[0].growth > 0.1);
  const over = flat.map((s, i) => ({ ...s, connections: i === 12 ? 80 : 10 }));
  const o = evaluate(over, { budget: 70 });
  assert.equal(o.connectionsOk, false);
  assert.equal(o.ok, false);
});

test('evaluate: no samples around minute 5 is a failure, not a pass', () => {
  const r = evaluate([{ minute: 20, anon: { 'api-1': 5 }, connections: 1 }, { minute: 21, anon: { 'api-1': 5 }, connections: 1 }], { budget: 70 });
  assert.equal(r.ok, false);
  assert.match(r.containers[0].reason, /minute 5/);
});
