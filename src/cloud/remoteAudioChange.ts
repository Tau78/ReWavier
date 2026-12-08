/** Pure helpers: detect Drive audio version changes and match local ↔ remote. */

import { audioMatchKey, audioMatchKeyLoose } from '../domain/sidecar';

export type RemoteAudioMeta = {
  id: string;
  name: string;
  md5Checksum?: string;
  size?: string;
  modifiedTime?: string;
};

export type LocalRemoteTrack = {
  id?: string;
  driveFileId?: string;
  sourceFileName?: string;
  title?: string;
  fileUri?: string;
  downloaded?: boolean;
  /** Epoch ms when local bytes were last written (download / replace). */
  downloadedAt?: number;
  durationMs?: number;
  remoteHash?: string;
  remoteSize?: number;
  remoteModifiedAt?: string;
};

export function uniqueRemotes<T extends { id: string }>(remotes: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const remote of remotes) {
    if (seen.has(remote.id)) {
      continue;
    }
    seen.add(remote.id);
    out.push(remote);
  }
  return out;
}

export function trackNameMatchesRemote(track: LocalRemoteTrack, remote: RemoteAudioMeta): boolean {
  const remoteKey = audioMatchKey(remote.name);
  const remoteLoose = audioMatchKeyLoose(remote.name);
  if (!remoteKey && !remoteLoose) {
    return false;
  }
  for (const raw of [track.sourceFileName, track.title]) {
    if (!raw) {
      continue;
    }
    if (remoteKey && audioMatchKey(raw) === remoteKey) {
      return true;
    }
    if (remoteLoose && audioMatchKeyLoose(raw) === remoteLoose) {
      return true;
    }
  }
  return false;
}

export function trackMatchesRemote(track: LocalRemoteTrack, remote: RemoteAudioMeta): boolean {
  if (track.driveFileId && track.driveFileId === remote.id) {
    return true;
  }
  return trackNameMatchesRemote(track, remote);
}

export function trackPresentRemotely(
  track: LocalRemoteTrack,
  remotes: RemoteAudioMeta[],
): boolean {
  return remotes.some((remote) => trackMatchesRemote(track, remote));
}

export function localTrackQuality(track: LocalRemoteTrack): number {
  return (track.fileUri ? 4 : 0) + (track.downloaded ? 2 : 0) + ((track.durationMs ?? 0) > 0 ? 1 : 0);
}

/** Keep the copy already on the phone when two locals point at the same remote. */
export function preferDownloadedTrack<T extends LocalRemoteTrack>(tracks: T[]): T | undefined {
  if (tracks.length === 0) {
    return undefined;
  }
  return tracks.reduce((best, track) =>
    localTrackQuality(track) > localTrackQuality(best) ? track : best,
  );
}

/**
 * Locals that belong to this remote:
 * 1) same Drive id
 * 2) delete+reupload (same basename, new id, old id gone) when `remotes` is provided
 * 3) nameless locals matched by basename (not another live Drive file)
 *
 * Never merges two live Drive ids (01 / 02 / 03 stay distinct).
 */
export function driveIdsAreLooseDuplicatesInFolder(
  driveFileId: string,
  otherDriveFileId: string,
  remotes: readonly RemoteAudioMeta[],
): boolean {
  if (driveFileId === otherDriveFileId) {
    return true;
  }
  const left = remotes.find((item) => item.id === driveFileId);
  const right = remotes.find((item) => item.id === otherDriveFileId);
  if (!left || !right) {
    return false;
  }
  const looseLeft = audioMatchKeyLoose(left.name);
  const looseRight = audioMatchKeyLoose(right.name);
  return Boolean(looseLeft && looseLeft === looseRight);
}

export function findLocalsMatchingRemote<T extends LocalRemoteTrack>(
  tracks: T[],
  remote: RemoteAudioMeta,
  remotes?: readonly RemoteAudioMeta[],
): T[] {
  const byId = tracks.filter((track) => track.driveFileId === remote.id);
  if (byId.length > 0) {
    return byId;
  }

  const replaced =
    remotes != null
      ? tracks.filter((track) => remoteReplacesLocalTrack(track, remote, remotes))
      : [];
  if (replaced.length > 0) {
    return replaced;
  }

  if (remotes != null) {
    const looseTwins = tracks.filter(
      (track) =>
        track.driveFileId != null &&
        track.driveFileId !== remote.id &&
        driveIdsAreLooseDuplicatesInFolder(track.driveFileId, remote.id, remotes) &&
        trackNameMatchesRemote(track, remote),
    );
    if (looseTwins.length > 0) {
      return looseTwins;
    }
  }

  // Name match only when the row is not already another Drive file (01 / 02 / 03).
  return tracks.filter((track) => !track.driveFileId && trackNameMatchesRemote(track, remote));
}

export function findBestLocalForRemote<T extends LocalRemoteTrack>(
  tracks: T[],
  remote: RemoteAudioMeta,
  remotes?: readonly RemoteAudioMeta[],
): T | undefined {
  return preferDownloadedTrack(findLocalsMatchingRemote(tracks, remote, remotes));
}

export type RemoteClaimSet = {
  ids: Set<string>;
  names: Set<string>;
};

export function createRemoteClaimSet(): RemoteClaimSet {
  return { ids: new Set(), names: new Set() };
}

export function remoteIsClaimed(claimed: RemoteClaimSet, remote: RemoteAudioMeta): boolean {
  return claimed.ids.has(remote.id);
}

export function claimRemote(claimed: RemoteClaimSet, remote: RemoteAudioMeta): void {
  claimed.ids.add(remote.id);
}

/**
 * Locals that should leave the album: missing on Drive, or extras for a remote
 * that already has a better local (downloaded / fileUri wins).
 * Two Drive ids (Song 01 / Song 02) are two rows — never surplus of each other.
 */
export function surplusLocalTracks<T extends LocalRemoteTrack & { id: string }>(
  tracks: T[],
  remotes: RemoteAudioMeta[],
): T[] {
  const claimedTrackIds = new Set<string>();
  const claimed = createRemoteClaimSet();
  const unique = uniqueRemotes(remotes);
  const remoteIds = new Set(unique.map((remote) => remote.id));
  for (const remote of unique) {
    if (remoteIsClaimed(claimed, remote)) {
      continue;
    }
    const candidates = tracks.filter(
      (track) =>
        !claimedTrackIds.has(track.id) && findLocalsMatchingRemote([track], remote, unique).length > 0,
    );
    const best = preferDownloadedTrack(candidates);
    if (!best) {
      continue;
    }
    claimedTrackIds.add(best.id);
    claimRemote(claimed, remote);
  }
  return tracks.filter((track) => {
    if (claimedTrackIds.has(track.id)) {
      return false;
    }
    if (track.driveFileId && remoteIds.has(track.driveFileId)) {
      const claimedForSameSong = unique.some(
        (remote) =>
          claimed.ids.has(remote.id) &&
          driveIdsAreLooseDuplicatesInFolder(track.driveFileId!, remote.id, unique),
      );
      if (claimedForSameSong) {
        return true;
      }
      return false;
    }
    return true;
  });
}

/**
 * Prefer content hash. Size alone must not hide a same-length replace when Drive
 * has an md5 we have never stored locally (that used to stamp the new hash without
 * re-downloading). Mtime only when hash cannot decide.
 *
 * Also: if meta was stamped without a download, hash/mtime can match Drive while
 * local bytes are older — then downloadedAt vs remote modifiedTime still catches it.
 *
 * Missing downloadedAt alone is NOT a content change (would mark a whole album ↻
 * and ask for Aggiorna). Soft-confirm that timestamp elsewhere when the hash matches.
 */
export function remoteAudioChanged(track: LocalRemoteTrack, remote: RemoteAudioMeta): boolean {
  const remoteMs = remote.modifiedTime ? Date.parse(remote.modifiedTime) : Number.NaN;
  const localBytesStale =
    track.downloadedAt != null &&
    Number.isFinite(remoteMs) &&
    remoteMs > track.downloadedAt;

  if (remote.md5Checksum && track.remoteHash) {
    if (remote.md5Checksum !== track.remoteHash) {
      return true;
    }
    return localBytesStale;
  }
  // Remote has a checksum we never recorded → treat as changed until we download.
  if (remote.md5Checksum && !track.remoteHash) {
    return true;
  }
  if (remote.size != null && remote.size !== '' && track.remoteSize != null) {
    if (Number(remote.size) !== track.remoteSize) {
      return true;
    }
    // Same size, no hashes: fall through to mtime (do not assume identical).
  }
  if (remote.modifiedTime && track.remoteModifiedAt) {
    if (Date.parse(remote.modifiedTime) > Date.parse(track.remoteModifiedAt)) {
      return true;
    }
    return localBytesStale;
  }
  if (localBytesStale) {
    return true;
  }
  return Boolean(remote.modifiedTime && !track.remoteModifiedAt);
}

/**
 * Delete+reupload on Drive keeps the same file name but creates a new file id.
 * Version folders keep both ids in the tree — those must not count as a replace.
 */
export function remoteReplacesLocalTrack(
  track: LocalRemoteTrack,
  remote: RemoteAudioMeta,
  remotes: readonly RemoteAudioMeta[],
): boolean {
  if (!track.driveFileId || track.driveFileId === remote.id) {
    return false;
  }
  if (!trackNameMatchesRemote(track, remote)) {
    return false;
  }
  return !remotes.some((item) => item.id === track.driveFileId);
}

/**
 * After a Drive byte-replace, hide the notes that existed when the change was
 * seen. Notes added later stay visible. Missing snapshot → hide all current.
 */
export function keepMarkerIdsAfterRemoteReplace(
  markers: readonly { id: string }[],
  pendingHideMarkerIds?: readonly string[],
): string[] {
  if (!pendingHideMarkerIds) {
    return [];
  }
  const hide = new Set(pendingHideMarkerIds);
  return markers.filter((marker) => !hide.has(marker.id)).map((marker) => marker.id);
}
