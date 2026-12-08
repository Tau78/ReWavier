import { File } from 'expo-file-system';
import * as LegacyFS from 'expo-file-system/legacy';

import { shouldSkipCloudSync } from '../../auth/demoAccount';
import { scanAudioFolder } from '../../files/audioFolder';
import { isUniqueAudioFileNameVariant } from '../../files/fileNames';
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

/** Skip "Song 2.mp3" when "Song.mp3" is also present (leftover from uniqueAudioFileName). */
export function bagFilesWithoutNumberedTwins(files: LocalBagFile[]): LocalBagFile[] {
  return files.filter(
    (local) =>
      !files.some(
        (other) => other.name !== local.name && isUniqueAudioFileNameVariant(local.name, other.name),
      ),
  );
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
