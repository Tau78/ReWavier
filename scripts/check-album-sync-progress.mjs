import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const progress = readFileSync(join(root, 'src/store/downloadProgressStore.ts'), 'utf8');
const engine = readFileSync(join(root, 'src/cloud/syncEngine.ts'), 'utf8');
const auto = readFileSync(join(root, 'src/cloud/driveAlbumAutoSync.ts'), 'utf8');
const collection = readFileSync(join(root, 'src/features/library/CollectionScreen.tsx'), 'utf8');
const app = readFileSync(join(root, 'src/app/AuthenticatedApp.tsx'), 'utf8');

assert.match(progress, /beginAlbumSync/);
assert.match(progress, /endAlbumSync/);
assert.match(engine, /beginAlbumSync/);
assert.match(engine, /endAlbumSync/);
assert.match(engine, /setAlbumSyncPhase\(album\.id, 'order'\)/);
assert.match(auto, /installDriveAlbumAutoSync/);
assert.match(auto, /peekDriveAlbum/);
assert.match(app, /installDriveAlbumAutoSync/);
assert.match(collection, /albumSyncProgressLabel/);
assert.match(collection, /frozenAlbumTrackIds/);

const label = readFileSync(join(root, 'src/domain/albumSyncProgress.ts'), 'utf8');
assert.match(label, /albumSyncProgressLabel/);
assert.match(label, /Scarico i brani/);

console.log('check-album-sync-progress: ok');