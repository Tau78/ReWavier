import { File } from 'expo-file-system';
import * as LegacyFS from 'expo-file-system/legacy';

import { shouldSkipCloudSync } from '../../auth/demoAccount';
import { preferredAudioName, scanAudioFolder } from '../../files/audioFolder';
import { audioStemFromSidecarName } from '../../files/downloads';
import { fileExtension, isUniqueAudioFileNameVariant } from '../../files/fileNames';
import {
  saveLibrarySnapshot,
  sanitizeSnapshot,
  type LibrarySnapshot,
} from '../../files/libraryPersist';
import { audioDirectory } from '../../files/libraryPaths';
import { flushLibraryPersist, snapshotFrom, useLibraryStore } from '../../store/libraryStore';
import { useSessionStore } from '../../store/sessionStore';
import { keepLocalMedia, mergeLibrarySnapshots, withoutPhoneFiles } from './mergeLibrary';
import { shouldSyncBagFile } from './syncSkip';

export type LocalBagFile = {
  name: string;
  uri: string;
  size?: number;
};

function basename(uri: string): string {
  const clean = uri.split('?')[0] ?? uri;
  const parts = clean.replace(/\/$/, '').split('/');
  return decodeURIComponent(parts[parts.length - 1] ?? '');
}

export function listLocalBagFiles(): LocalBagFile[] {
  const dir = audioDirectory();
  if (!dir.exists) {
    return [];
  }
  try {
    return dir
      .list()
      .map((entry) => {
        const name = basename(entry.uri);
        const file = new File(entry.uri);
        return {
          name,
          uri: entry.uri,
          size: typeof file.size === 'number' ? file.size : undefined,
        };
      })
      .filter((item) => item.name && shouldSyncBagFile(item.name));
  } catch {
    return [];
  }
}

/** Canonical audio basenames owned by tracks (never "Song 3.ext"). */
export function claimedCanonicalAudioNames(
  tracks: Parameters<typeof preferredAudioName>[0][] = useLibraryStore.getState().tracks,
): string[] {
  const names = new Set<string>();
  for (const track of tracks) {
    const preferred = preferredAudioName(track).trim();
    if (preferred) {
      names.add(preferred);
    }
  }
  return [...names];
}

function asAudioNameForCompare(name: string, wantedExt: string): string | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.rewavier.json')) {
    const stem = audioStemFromSidecarName(name);
    return stem ? `${stem}${wantedExt}` : null;
  }
  return name;
}

/** True when bag name is a leftover "Song N" audio/sidecar for a claimed Song.ext. */
export function bagNameIsNumberedTwin(name: string, claimed: string[]): boolean {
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

/**
 * Skip "Song 2.mp3" / "Song 2.*.rewavier.json" leftovers.
 * Uses track-owned canonical names when provided; also drops twins when the
 * non-numbered sibling is present in the same file list.
 */
export function bagFilesWithoutNumberedTwins(
  files: LocalBagFile[],
  claimedCanonicalNames: string[] = [],
): LocalBagFile[] {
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

export function snapshotFromStore(): LibrarySnapshot {
  return snapshotFrom(useLibraryStore.getState());
}

export async function importLooseAudioFiles(): Promise<number> {
  if (shouldSkipCloudSync(useSessionStore.getState().user)) {
    return 0;
  }
  const extras = await scanAudioFolder(useLibraryStore.getState().tracks);
  if (extras.length === 0) {
    return 0;
  }
  useLibraryStore.getState().importBundles(extras);
  return extras.length;
}

export async function applyRemoteSnapshot(remote: LibrarySnapshot): Promise<void> {
  if (shouldSkipCloudSync(useSessionStore.getState().user)) {
    return;
  }
  await flushLibraryPersist();
  const local = snapshotFromStore();
  const incoming = {
    ...remote,
    tracks: remote.tracks.map(withoutPhoneFiles),
  };
  const merged = mergeLibrarySnapshots(local, incoming);
  const cleaned = sanitizeSnapshot({
    ...merged,
    tracks: keepLocalMedia(local.tracks, merged.tracks),
  });
  const tracks = keepLocalMedia(local.tracks, cleaned.tracks);
  useLibraryStore.setState({
    tracks,
    folders: cleaned.folders,
    albums: cleaned.albums,
    playlists: cleaned.playlists,
    smartPlaylists: cleaned.smartPlaylists,
    markersByTrackId: cleaned.markersByTrackId,
    keptAudioNames: cleaned.keptAudioNames ?? [],
    removedAlbumIds: cleaned.removedAlbumIds ?? [],
    removedDriveFolderIds: cleaned.removedDriveFolderIds ?? [],
  });
  await saveLibrarySnapshot({ ...cleaned, tracks });
  await importLooseAudioFiles();
}

export async function writeSnapshotCopy(destUri: string): Promise<void> {
  await LegacyFS.writeAsStringAsync(destUri, JSON.stringify(snapshotFromStore()));
}

export function mimeForBagName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.json')) {
    return 'application/json';
  }
  if (lower.endsWith('.wav')) {
    return 'audio/wav';
  }
  if (lower.endsWith('.mp3')) {
    return 'audio/mpeg';
  }
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4') || lower.endsWith('.aac')) {
    return 'audio/mp4';
  }
  if (lower.endsWith('.aiff') || lower.endsWith('.aif')) {
    return 'audio/aiff';
  }
  if (lower.endsWith('.flac')) {
    return 'audio/flac';
  }
  if (lower.endsWith('.ogg')) {
    return 'audio/ogg';
  }
  return 'application/octet-stream';
}
