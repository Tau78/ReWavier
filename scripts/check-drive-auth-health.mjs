import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const driveApi = readFileSync(join(root, 'src/cloud/driveApi.ts'), 'utf8');
assert.match(
  driveApi,
  /if \(!auth\.scope\) \{\s*return false;/,
  'hasDriveToken must not treat missing scope as valid',
);
assert.match(driveApi, /flagDriveReconnectNeeded/, 'driveApi must flag reconnect on auth errors');

const health = readFileSync(join(root, 'src/cloud/driveAuthHealth.ts'), 'utf8');
assert.match(health, /markDriveUnlinked/, 'drive auth health must unlink stale Drive session flag');

const home = readFileSync(join(root, 'src/features/home/HomeScreen.tsx'), 'utf8');
assert.match(
  home,
  /needsFileRefresh[\s\S]*navigate\('Settings'\)/,
  'Home banner must open Settings when Drive needs refresh',
);

console.log('check-drive-auth-health: ok');