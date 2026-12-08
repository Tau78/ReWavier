import assert from 'node:assert/strict';

const SIDECAR_SUFFIX = '.rewavier.json';

function isPeaksCacheName(fileName) {
  return fileName.toLowerCase().endsWith('.peaks.json');
}

function isSidecarName(fileName) {
  const lower = fileName.toLowerCase();
  if (lower === 'rewavier.order.json' || lower === '.rewavier.order.json') {
    return false;
  }
  if (isPeaksCacheName(fileName)) {
    return false;
  }
  return lower.endsWith(SIDECAR_SUFFIX);
}

function isAudioName(fileName) {
  return /\.(wav|aiff|aif|mp4|mp3|aac|m4a|caf|flac|ogg)$/i.test(fileName);
}

function shouldSyncBagFile(name) {
  if (!name || name.startsWith('.')) {
    return false;
  }
  if (isPeaksCacheName(name)) {
    return false;
  }
  return isAudioName(name) || isSidecarName(name);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fileExtension(name) {
  const match = name.match(/(\.[a-zA-Z0-9]{2,8})$/);
  return match?.[1] ?? '';
}

function isUniqueAudioFileNameVariant(diskName, wantedName) {
  if (!wantedName || diskName === wantedName) {
    return false;
  }
  const ext = fileExtension(wantedName);
  const base = ext ? wantedName.slice(0, -ext.length) : wantedName;
  if (!base) {
    return false;
  }
  const diskExt = fileExtension(diskName);
  if (diskExt.toLowerCase() !== ext.toLowerCase()) {
    return false;
  }
  const diskBase = diskExt ? diskName.slice(0, -diskExt.length) : diskName;
  return new RegExp(`^${escapeRegExp(base)} [0-9]+$`).test(diskBase);
}

function bagFilesWithoutNumberedTwins(files) {
  return files.filter(
    (local) =>
      !files.some(
        (other) => other.name !== local.name && isUniqueAudioFileNameVariant(local.name, other.name),
      ),
  );
}

assert.equal(isPeaksCacheName('Song 2.peaks.json'), true);
assert.equal(isSidecarName('Song.peaks.json'), false);
assert.equal(isSidecarName('Song.mauroandreoni.rewavier.json'), true);
assert.equal(isSidecarName('notes.json'), false);
assert.equal(shouldSyncBagFile('Song 2.peaks.json'), false);
assert.equal(shouldSyncBagFile('Song.mp3'), true);
assert.equal(shouldSyncBagFile('Song.mauroandreoni.rewavier.json'), true);

const bag = bagFilesWithoutNumberedTwins([
  { name: '09. Room Pt.2.mp3' },
  { name: '09. Room Pt.2 2.mp3' },
  { name: '05. First Ripples 2.mp3' },
]);
assert.deepEqual(
  bag.map((file) => file.name).sort(),
  ['05. First Ripples 2.mp3', '09. Room Pt.2.mp3'],
);

console.log('ok bag skips peaks and numbered twins when canonical exists');
