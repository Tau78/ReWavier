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

function audioStemFromSidecarName(name) {
  const lower = name.toLowerCase();
  if (!lower.endsWith('.rewavier.json')) {
    return null;
  }
  const withoutSuffix = name.slice(0, -'.rewavier.json'.length);
  const parts = withoutSuffix.split('.');
  const maybeSlug = parts.length >= 2 ? parts[parts.length - 1] : '';
  if (parts.length >= 2 && /^[a-z0-9_-]+$/i.test(maybeSlug)) {
    return parts.slice(0, -1).join('.');
  }
  return withoutSuffix;
}

function asAudioNameForCompare(name, wantedExt) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.rewavier.json')) {
    const stem = audioStemFromSidecarName(name);
    return stem ? `${stem}${wantedExt}` : null;
  }
  return name;
}

function bagNameIsNumberedTwin(name, claimed) {
  if (!name || claimed.length === 0) {
    return false;
  }
  for (const want of claimed) {
    const ext = fileExtension(want) || '.mp3';
    const asAudio = asAudioNameForCompare(name, ext);
    if (asAudio && isUniqueAudioFileNameVariant(asAudio, want)) {
      return true;
    }
  }
  return false;
}

function bagFilesWithoutNumberedTwins(files, claimedCanonicalNames = []) {
  const claimed = claimedCanonicalNames.filter(Boolean);
  return files.filter((local) => {
    if (claimed.length > 0 && bagNameIsNumberedTwin(local.name, claimed)) {
      return false;
    }
    return !files.some((other) => {
      if (other.name === local.name) {
        return false;
      }
      if (isUniqueAudioFileNameVariant(local.name, other.name)) {
        return true;
      }
      const otherExt = fileExtension(other.name) || '.mp3';
      const localAs = asAudioNameForCompare(local.name, otherExt);
      if (localAs && isUniqueAudioFileNameVariant(localAs, other.name)) {
        return true;
      }
      const localExt = fileExtension(local.name) || '.mp3';
      const otherAs = asAudioNameForCompare(other.name, localExt);
      if (otherAs && isUniqueAudioFileNameVariant(local.name, otherAs)) {
        return true;
      }
      return false;
    });
  });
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

const room =
  '03. (5125) Room Pt.1 (Echoes from the Void · rock)';
const claimedOnlyTwins = bagFilesWithoutNumberedTwins(
  [
    { name: `${room} 3.mp3` },
    { name: `${room} 3.mauroandreoni.rewavier.json` },
    { name: `${room} 2.mauroandreoni.rewavier.json` },
  ],
  [`${room}.mp3`],
);
assert.deepEqual(claimedOnlyTwins.map((file) => file.name), []);

assert.equal(
  audioStemFromSidecarName('03. Room 3.mauroandreoni.rewavier.json'),
  '03. Room 3',
);
assert.equal(isUniqueAudioFileNameVariant('03. Room 3.mp3', '03. Room.mp3'), true);
assert.equal(
  bagNameIsNumberedTwin('03. Room 3.mauroandreoni.rewavier.json', ['03. Room.mp3']),
  true,
);

console.log('ok bag skips peaks and numbered twins when canonical exists');
console.log('ok claimed canonical names drop lone Song 2/3 audio and sidecars');
