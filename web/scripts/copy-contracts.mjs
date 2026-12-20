/* global console, process */
// Copies the server's shared enums into web/src/contracts-ts/ so web code and the web image need no import from api/.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(webDir, '..', 'api', 'src', 'shared', 'domain');
const target = join(webDir, 'src', 'contracts-ts');
mkdirSync(target, { recursive: true });
for (const file of ['error-code.ts', 'validation-rule.ts']) {
  const from = join(source, file);
  if (!existsSync(from)) {
    console.error(`copy-contracts: missing ${from}`);
    process.exit(1);
  }
  copyFileSync(from, join(target, file));
}
