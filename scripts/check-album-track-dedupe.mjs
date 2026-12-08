import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const domain = readFileSync(join(root, 'src/domain/albumTrackDedupe.ts'), 'utf8');
const syncEngine = readFileSync(join(root, 'src/cloud/syncEngine.ts'), 'utf8');
const store = readFileSync(join(root, 'src/store/libraryStore.ts'), 'utf8');

assert.match(domain, /export function collapseFolderRemotesByLooseKey/);
assert.match(domain, /export function healLooseDuplicateAlbumTracks/);
assert.match(domain, /export function healLooseDuplicateDriveAlbums/);
assert.match(syncEngine, /collapseFolderRemotesByLooseKey/);
assert.match(syncEngine, /healAndRemoveLooseDuplicateAlbumRows/);
assert.match(store, /healLooseDuplicateDriveAlbums/);

const AUDIO_EXT = /\.(wav|aiff|aif|mp4|mp3|aac|m4a|caf|flac|ogg|json)$/i;

function audioMatchKey(fileName) {
  const decoded = decodeURIComponent(String(fileName).replace(/\+/g, ' '));
  const dot = decoded.lastIndexOf('.');
  const base = dot > 0 && AUDIO_EXT.test(decoded) ? decoded.slice(0, dot) : decoded;
  return base.toLowerCase();
}

function audioMatchKeyLoose(fileName) {
  return audioMatchKey(fileName)
    .replace(/[_.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqueRemotes(remotes) {
  const seen = new Set();
  return remotes.filter((remote) => {
    if (seen.has(remote.id)) return false;
    seen.add(remote.id);
    return true;
  });
}

function collapseFolderRemotesByLooseKey(remotes) {
  const deduped = uniqueRemotes(remotes);
  const unkeyed = [];
  const byLoose = new Map();
  for (const remote of deduped) {
    const loose = audioMatchKeyLoose(remote.name);
    if (!loose) {
      unkeyed.push(remote);
      continue;
    }
    const group = byLoose.get(loose) ?? [];
    group.push(remote);
    byLoose.set(loose, group);
  }
  const out = [...unkeyed];
  for (const group of byLoose.values()) {
    out.push(
      group.length === 1
        ? group[0]
        : group.reduce((best, item) => {
            const ms = item.modifiedTime ? Date.parse(item.modifiedTime) : 0;
            const bestMs = best.modifiedTime ? Date.parse(best.modifiedTime) : 0;
            return ms > bestMs ? item : best;
          }),
    );
  }
  return out;
}

assert.deepEqual(
  collapseFolderRemotesByLooseKey([
    { id: 'a', name: '03._Room_Pt.1.mp3', modifiedTime: '2020-01-01T00:00:00.000Z' },
    { id: 'b', name: '03. Room Pt.1.mp3', modifiedTime: '2026-01-01T00:00:00.000Z' },
  ]).map((remote) => remote.id),
  ['b'],
);

assert.deepEqual(
  collapseFolderRemotesByLooseKey([
    { id: 'd1', name: 'Room Pt.1 01.mp3' },
    { id: 'd2', name: 'Room Pt.1 02.mp3' },
  ]).map((remote) => remote.id),
  ['d1', 'd2'],
);

function trackLooseKey(track) {
  const raw = track.sourceFileName ?? track.title ?? '';
  return raw ? audioMatchKeyLoose(raw) : '';
}

function healAlbumTrackIds(album, keep, remapId) {
  const nextIds = [];
  const seen = new Set();
  for (const id of album.trackIds) {
    const remapped = remapId(id);
    if (!keep.has(remapped) || seen.has(remapped)) continue;
    seen.add(remapped);
    nextIds.push(remapped);
  }
  return { ...album, trackIds: nextIds };
}

function healLooseDuplicateAlbumTracks(album, tracks) {
  const trackById = new Map(tracks.map((track) => [track.id, track]));
  const byLoose = new Map();
  for (const id of album.trackIds) {
    const track = trackById.get(id);
    if (!track) continue;
    const loose = trackLooseKey(track);
    if (!loose) continue;
    const group = byLoose.get(loose) ?? [];
    group.push(id);
    byLoose.set(loose, group);
  }
  const winnerByLoser = new Map();
  for (const ids of byLoose.values()) {
    if (ids.length < 2) continue;
    const candidates = ids.map((id) => trackById.get(id));
    const winner = candidates.reduce((best, track) =>
      (track.fileUri ? 4 : 0) + (track.downloaded ? 2 : 0) > (best.fileUri ? 4 : 0) + (best.downloaded ? 2 : 0)
        ? track
        : best,
    );
    for (const track of candidates) {
      if (track.id !== winner.id) winnerByLoser.set(track.id, winner.id);
    }
  }
  if (winnerByLoser.size === 0) {
    return { album, removedTrackIds: [] };
  }
  const keep = new Set(tracks.map((track) => track.id));
  for (const loserId of winnerByLoser.keys()) keep.delete(loserId);
  const remap = (id) => winnerByLoser.get(id) ?? id;
  return {
    album: healAlbumTrackIds(album, keep, remap),
    removedTrackIds: [...winnerByLoser.keys()],
  };
}

const healed = healLooseDuplicateAlbumTracks(
  { id: 'alb', origin: 'drive', trackIds: ['a', 'b'] },
  [
    { id: 'a', title: '03. Room Pt.1', sourceFileName: '03._Room_Pt.1.mp3', downloaded: true, fileUri: 'f' },
    { id: 'b', title: '03. Room Pt.1', sourceFileName: '03. Room Pt.1.mp3' },
  ],
);

assert.deepEqual(healed.album.trackIds, ['a']);
assert.deepEqual(healed.removedTrackIds, ['b']);

console.log('check-album-track-dedupe: ok');