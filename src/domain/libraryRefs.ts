import type { Album, Folder, Playlist } from './library';
import { isSeparatorId, isVersionFolderId } from './library';

export function collectReferencedTrackIds(input: {
  albums: Album[];
  folders: Folder[];
  playlists: Playlist[];
}): Set<string> {
  const out = new Set<string>();
  for (const folder of input.folders) {
    for (const id of folder.trackIds) {
      out.add(id);
    }
  }
  for (const playlist of input.playlists) {
    for (const id of playlist.trackIds) {
      out.add(id);
    }
  }
  for (const album of input.albums) {
    for (const id of album.trackIds) {
      if (isSeparatorId(id) || isVersionFolderId(id)) {
        continue;
      }
      out.add(id);
    }
    for (const versionFolder of album.versionFolders ?? []) {
      for (const id of versionFolder.trackIds) {
        out.add(id);
      }
    }
  }
  return out;
}

/** Leftover Drive rows after replace/sync — not a manual import. */
export function isDriveBackedOrphan(track: { id: string; driveFileId?: string; remoteModifiedAt?: string; remoteUri?: string }, referenced: Set<string>): boolean {
  if (referenced.has(track.id)) {
    return false;
  }
  return Boolean(track.driveFileId || track.remoteModifiedAt || track.remoteUri);
}