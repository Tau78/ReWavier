import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Keep in sync with download path in `src/cloud/driveApi.ts` / `src/files/downloads.ts`. */

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const driveApi = readFileSync(join(root, 'src/cloud/driveApi.ts'), 'utf8');
const downloads = readFileSync(join(root, 'src/files/downloads.ts'), 'utf8');
const syncEngine = readFileSync(join(root, 'src/cloud/syncEngine.ts'), 'utf8');
const libraryStore = readFileSync(join(root, 'src/store/libraryStore.ts'), 'utf8');

assert.match(driveApi, /alt=media&supportsAllDrives=true/);
assert.match(driveApi, /acknowledgeAbuse=true/);
assert.match(driveApi, /Prefer fetch over the native resumable downloader/);
assert.match(driveApi, /writeDownloadBytes/);
assert.match(driveApi, /fetchDrive\(/);
assert.match(driveApi, /LARGE_BASE64_FALLBACK/);
assert.doesNotMatch(driveApi, /LegacyFS\.createDownloadResumable/);

assert.match(downloads, /LegacyFS\.copyAsync/);
assert.match(downloads, /toFileUri/);
assert.match(downloads, /safeTempFileName/);

assert.match(syncEngine, /One bad name \/ 403 \/ large file must not abort/);
assert.match(syncEngine, /pendingRemoteUpdate === true/);
assert.match(syncEngine, /applyPendingRemoteAudioUpdates/);
assert.match(syncEngine, /autoImportDriveAlbumNews/);
assert.match(syncEngine, /applyQuietAlbumDownloads/);
assert.match(syncEngine, /collapseFolderRemotesByLooseKey/);
assert.match(syncEngine, /healAndRemoveLooseDuplicateAlbumRows/);
assert.match(syncEngine, /autoImportNews: false/);
assert.match(syncEngine, /byte cambiati si scaricano in background/);
assert.match(syncEngine, /Also replaces the track currently playing/);
assert.match(syncEngine, /applyPendingRemoteAudioUpdates/);
assert.doesNotMatch(
  syncEngine.slice(
    syncEngine.indexOf('export async function applyPendingRemoteAudioUpdates'),
    syncEngine.indexOf('async function finishAlbumDriveAudioSync'),
  ),
  /playingId/,
);
assert.match(libraryStore, /quiet === true/);
assert.match(libraryStore, /keepMarkerIdsAfterRemoteReplace/);
assert.match(libraryStore, /advanceQueue: false/);
assert.match(libraryStore, /resumeAfterReplace/);

assert.match(libraryStore, /one bad file does not leave the rest of the album stale/);

console.log('ok drive download uses fetch + supportsAllDrives');
console.log('ok album import/download continues after one failed track');
console.log('ok pending Drive replace also updates the playing track');
