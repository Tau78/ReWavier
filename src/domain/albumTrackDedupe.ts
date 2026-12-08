import type { Album, AlbumVersionFolder } from './library';
import { isSeparatorId, isVersionFolderId } from './library';
import type { Track } from './models';
import { audioMatchKeyLoose } from './sidecar';
import {
  localTrackQuality,
  type LocalRemoteTrack,
  type RemoteAudioMeta,
  uniqueRemotes,
} from '../cloud/remoteAudioChange';

export function trackLooseKey(track: { sourceFileName?: string; title?: string }): string {
  const raw = track.sourceFileName ?? track.title ?? '';
  return raw ? audioMatchKeyLoose(raw) : '';
}

function remoteModifiedMs(remote: RemoteAudioMeta): number {
  const ms = remote.modifiedTime ? Date.parse(remote.modifiedTime) : Number.NaN;
  return Number.isFinite(ms) ? ms : 0;
}

function pickNewestRemote<T extends RemoteAudioMeta>(group: T[]): T {
  return group.reduce((best, item) =>
    remoteModifiedMs(item) > remoteModifiedMs(best) ? item : best,
  );
}

/**
 * Same Drive folder: punctuation twins (loose key) become one remote row.
 * Version takes (01 / 02 / 03) keep distinct loose keys and stay separate.
 */
export function collapseFolderRemotesByLooseKey<T extends RemoteAudioMeta>(remotes: T[]): T[] {
  const deduped = uniqueRemotes(remotes);
  const unkeyed: T[] = [];
  const byLoose = new Map<string, T[]>();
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
  const out: T[] = [...unkeyed];
  for (const group of byLoose.values()) {
    out.push(group.length === 1 ? group[0]! : pickNewestRemote(group));
  }
  return out;
}

function trackPickQuality(track: LocalRemoteTrack & { id: string }): number {
  const remoteMs = track.remoteModifiedAt ? Date.parse(track.remoteModifiedAt) : 0;
  return localTrackQuality(track) * 1_000_000 + (Number.isFinite(remoteMs) ? remoteMs : 0);
}

function healAlbumTrackIds(
  album: Album,
  keep: Set<string>,
  remapId: (id: string) => string,
): Album {
  const versionFolders = ((album.versionFolders ?? [])
    .map((folder): AlbumVersionFolder | null => {
      const trackIds = [...new Set(folder.trackIds.map(remapId).filter((id) => keep.has(id)))];
      if (trackIds.length === 0) {
        return null;
      }
      const chosen = remapId(folder.chosenId);
      return {
        ...folder,
        trackIds,
        chosenId: trackIds.includes(chosen) ? chosen : trackIds[0]!,
      };
    })
    .filter((folder): folder is AlbumVersionFolder => folder != null));

  const nested = new Set(versionFolders.flatMap((folder) => folder.trackIds));
  const folderById = new Map(versionFolders.map((folder) => [folder.id, folder]));
  const sepIds = new Set((album.separators ?? []).map((item) => item.id));
  const nextIds: string[] = [];
  const seen = new Set<string>();

  for (const id of album.trackIds) {
    if (isSeparatorId(id)) {
      if (sepIds.has(id) && !seen.has(id)) {
        seen.add(id);
        nextIds.push(id);
      }
      continue;
    }
    if (isVersionFolderId(id)) {
      if (folderById.has(id) && !seen.has(id)) {
        seen.add(id);
        nextIds.push(id);
      }
      continue;
    }
    const remapped = remapId(id);
    if (!keep.has(remapped) || seen.has(remapped) || nested.has(remapped)) {
      continue;
    }
    seen.add(remapped);
    nextIds.push(remapped);
  }

  for (const folder of versionFolders) {
    if (seen.has(folder.id)) {
      continue;
    }
    for (let i = nextIds.length - 1; i >= 0; i -= 1) {
      if (folder.trackIds.includes(nextIds[i]!)) {
        nextIds.splice(i, 1);
      }
    }
    nextIds.push(folder.id);
    seen.add(folder.id);
  }

  return {
    ...album,
    trackIds: nextIds,
    versionFolders: versionFolders.length > 0 ? versionFolders : undefined,
  };
}

export type HealLooseAlbumDuplicatesResult = {
  album: Album;
  removedTrackIds: string[];
  winnerByLoserId: Map<string, string>;
};

/**
 * Within one album list: collapse rows that share the same loose song name.
 * Skips tracks inside version folders (01 / 02 / 03 product folders).
 */
export function healLooseDuplicateAlbumTracks(
  album: Album,
  tracks: Track[],
): HealLooseAlbumDuplicatesResult {
  const trackById = new Map(tracks.map((track) => [track.id, track]));
  const nestedVersionIds = new Set(
    (album.versionFolders ?? []).flatMap((folder) => folder.trackIds),
  );
  const byLoose = new Map<string, string[]>();
  for (const id of album.trackIds) {
    if (isSeparatorId(id) || isVersionFolderId(id) || nestedVersionIds.has(id)) {
      continue;
    }
    const track = trackById.get(id);
    if (!track) {
      continue;
    }
    const loose = trackLooseKey(track);
    if (!loose) {
      continue;
    }
    const group = byLoose.get(loose) ?? [];
    group.push(id);
    byLoose.set(loose, group);
  }

  const remapId = (id: string): string => id;
  const winnerByLoser = new Map<string, string>();
  for (const ids of byLoose.values()) {
    if (ids.length < 2) {
      continue;
    }
    const candidates = ids.map((id) => trackById.get(id)).filter((track): track is Track => track != null);
    const winner = candidates.reduce((best, track) =>
      trackPickQuality(track) > trackPickQuality(best) ? track : best,
    );
    for (const track of candidates) {
      if (track.id !== winner.id) {
        winnerByLoser.set(track.id, winner.id);
      }
    }
  }

  if (winnerByLoser.size === 0) {
    return { album, removedTrackIds: [], winnerByLoserId: winnerByLoser };
  }

  const keep = new Set(tracks.map((track) => track.id));
  for (const loserId of winnerByLoser.keys()) {
    keep.delete(loserId);
  }
  const remap = (id: string): string => winnerByLoser.get(id) ?? remapId(id);
  const healed = healAlbumTrackIds(album, keep, remap);
  return {
    album: healed,
    removedTrackIds: [...winnerByLoser.keys()],
    winnerByLoserId: winnerByLoser,
  };
}

/** In-memory heal for every Drive album (hydrate / import). */
export function healLooseDuplicateDriveAlbums(
  tracks: Track[],
  albums: Album[],
): { tracks: Track[]; albums: Album[] } {
  let nextAlbums = albums;
  const removed = new Set<string>();
  for (const album of albums) {
    if (album.origin !== 'drive') {
      continue;
    }
    const healed = healLooseDuplicateAlbumTracks(album, tracks);
    if (healed.removedTrackIds.length === 0) {
      continue;
    }
    nextAlbums = nextAlbums.map((item) => (item.id === album.id ? healed.album : item));
    for (const id of healed.removedTrackIds) {
      removed.add(id);
    }
  }
  if (removed.size === 0) {
    return { tracks, albums };
  }
  return {
    tracks: tracks.filter((track) => !removed.has(track.id)),
    albums: nextAlbums,
  };
}