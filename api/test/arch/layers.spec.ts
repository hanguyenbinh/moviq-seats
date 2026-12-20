import { spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Layer rules of R§2, enforced by dependency-cruiser (.dependency-cruiser.cjs). */
const root = join(__dirname, '..', '..');
const bin = join(root, 'node_modules', 'dependency-cruiser', 'bin', 'dependency-cruise.mjs');

function cruise(target: string): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [bin, target, '--config', '.dependency-cruiser.cjs', '--output-type', 'err'], {
    cwd: root,
    encoding: 'utf8',
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe('architecture layers (R§2)', () => {
  it('happy: the src tree has no dependency violations', () => {
    const r = cruise('src');
    expect(r.out).not.toMatch(/error /);
    expect(r.status).toBe(0);
  }, 60000);

  it('negative: a domain file importing @mikro-orm/core is reported', () => {
    const fixture = join(root, 'src', 'shared', 'domain', 'arch-fixture.tmp.ts');
    writeFileSync(fixture, "import { Entity } from '@mikro-orm/core';\nexport const x = Entity;\n");
    try {
      const r = cruise('src/shared/domain/arch-fixture.tmp.ts');
      expect(r.status).not.toBe(0);
      expect(r.out).toContain('domain-only-domain');
    } finally {
      rmSync(fixture, { force: true });
    }
  }, 60000);
});
