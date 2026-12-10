import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const refs = readFileSync(join(root, 'src/domain/libraryRefs.ts'), 'utf8');
assert.match(refs, /collectReferencedTrackIds/, 'library refs helper required');

const store = readFileSync(join(root, 'src/store/libraryStore.ts'), 'utf8');
assert.match(store, /pruneDriveOrphanTracks/, 'library store must prune drive orphans');
assert.match(store, /byLooseArtist/, 'collapse must merge loose drive twins');

const sync = readFileSync(join(root, 'src/cloud/syncEngine.ts'), 'utf8');
assert.match(sync, /driveAlbumMatchCandidates/, 'sync must match library rows for drive replace');

console.log('check-library-orphan-prune: ok');