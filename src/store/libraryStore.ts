import { File } from 'expo-file-system';
import { Alert, InteractionManager } from 'react-native';
import { create } from 'zustand';

import {
  DEMO_ALBUMS,
  DEMO_FOLDERS,
  DEMO_PLAYLISTS,
  DEMO_SMART,
  DEMO_TRACKS,
  createId,
  isSeparatorId,
  isVersionFolderId,
  mergeAlbumOrderFromCloud,
  trackMatchesSmart,
  type Album,
  type AlbumDocument,
  type AlbumOrigin,
  type AlbumVersionFolder,
  type CollectionKind,
  type Folder,
  type Playlist,
  type SmartPlaylist,
} from '../domain/library';
import { healLooseDuplicateDriveAlbums } from '../domain/albumTrackDedupe';
import {
  collectReferencedTrackIds,
  isDriveBackedOrphan,
} from '../domain/libraryRefs';
import { audioMatchKeyLoose } from '../domain/sidecar';
import {
  albumHasCustomOrder,
  applyAlbumOrderFile,
  orderedAlbumItemIds,
  sortTracksAlphabetically,
  type AlbumOrderFile,
} from '../domain/albumOrder';
import { mergeMemberPushTokens } from '../domain/albumMembers';
import {
  albumContainsTrackId,
  applyAlbumListReorder,
  applyAlbumVersionDrop,
  flattenAlbumTrackIds,
  removeTrackFromVersionFolders,
  renameVersionFolder,
  setVersionFolderChosen,
  unpackVersionFolder,
  versionFolderById,
  withNamedVersionFolder,
  type AlbumListReorderItem,
} from '../domain/albumVersions';
import {
  canWriteWithRole,
  FOLDER_READ_ONLY_MESSAGE,
  roleOfAlbum,
  type FolderRole,
} from '../domain/folderRole';
import { optionalTrackText, type Marker, type Track } from '../domain/models';
import type { LyricAnnotation } from '../domain/lyrics';
import { withPractice, type PracticeIds } from '../domain/practice';
import { isDemoUser } from '../auth/demoAccount';
import {
  adoptLegacyLibraryIfNeeded,
  isWeakerLibrarySnapshot,
  loadLibrarySnapshot,
  saveLibrarySnapshot,
  sanitizeSnapshot,
  shouldPersistAfterHydrate,
  uniquePersistIds,
  waitForLibraryPersistIdle,
  type LibrarySnapshot,
} from '../files/libraryPersist';
import { setActiveLibraryOwner } from '../files/libraryOwner';
import { hydratePlaybackPersist } from '../files/playbackPersist';
import { isDownloaded, playableUri } from '../domain/audioFormats';
import { isDownloadPausedError, trackNeedsFetch } from '../domain/collectionDownloadVisual';
import { downloadDriveFile } from '../cloud/driveApi';
import { safeTempFileName } from '../files/fileNames';
import { audioFileNamesForTrack, migrateTracksToAudioFolder, scanAudioFolder } from '../files/audioFolder';
import {
  copyToDownloads,
  inboxDirectory,
  reconcileTrack,
  removeUri,
} from '../files/downloads';
import { keepMarkerIdsAfterRemoteReplace } from '../cloud/remoteAudioChange';
import { audioMatchKey, sourceFileNameFromTitle } from '../domain/sidecar';
import { writeSidecarToLibrary, removeSidecarFromLibrary, type ImportedBundle } from '../files/libraryFiles';
import { userHasUsage } from '../domain/session';
import { throwIfDownloadPaused, useDownloadProgressStore } from './downloadProgressStore';
import { useSessionStore } from './sessionStore';
import { useSyncStore } from './syncStore';

export type LibraryState = {
  tracks: Track[];
  folders: Folder[];
  albums: Album[];
  playlists: Playlist[];
  smartPlaylists: SmartPlaylist[];
  markersByTrackId: Record<string, Marker[]>;
  peaksByTrackId: Record<string, number[]>;
  downloadingIds: Record<string, number>;
  libraryHydrated: boolean;
  keptAudioNames: string[];
  removedAlbumIds: string[];
  removedDriveFolderIds: string[];
};

export type LibraryActions = {
  setTrackMarkers: (trackId: string, markers: Marker[]) => void;
  createFolder: (
    name: string,
    parentId?: string | null,
    extras?: { driveFolderId?: string },
  ) => string;
  createAlbum: (
    name: string,
    extras?: {
      artist?: string;
      origin?: AlbumOrigin;
      driveFolderName?: string;
      driveFolderId?: string;
      driveSharedDriveId?: string;
      driveRecursive?: boolean;
      driveRole?: FolderRole;
    },
  ) => string;
  linkAlbumDrive: (
    albumId: string,
    folderId: string,
    folderName: string,
    extras?: { driveRecursive?: boolean; driveSharedDriveId?: string; driveRole?: FolderRole },
  ) => void;
  setAlbumDriveRole: (id: string, role: FolderRole) => void;
  touchAlbumSync: (albumId: string) => void;
  updateTrackRemote: (
    trackId: string,
    meta: Pick<Track, 'driveFileId' | 'remoteModifiedAt' | 'remoteSize' | 'remoteHash' | 'sourceFileName'>,
  ) => void;
  markTrackNeedsUpdate: (
    trackId: string,
    meta: Pick<Track, 'driveFileId' | 'remoteModifiedAt' | 'remoteSize' | 'remoteHash' | 'sourceFileName'>,
  ) => void;
  /** Hash matches Drive: record downloadedAt / clear a stale ↻ without re-fetching. */
  confirmLocalTrackBytes: (trackId: string, downloadedAt: number) => void;
  setTrackInbox: (trackId: string, inboxUri: string) => void;
  createPlaylist: (name: string) => string;
  renameFolder: (id: string, name: string) => void;
  deleteFolder: (id: string) => void;
  moveFolder: (id: string, parentId: string | null) => void;
  renameAlbum: (id: string, name: string) => void;
  setAlbumArtwork: (id: string, artworkUri?: string) => void;
  upsertAlbumDocument: (albumId: string, document: AlbumDocument) => void;
  deleteAlbumDocument: (albumId: string, documentId: string) => void;
  setAlbumNotes: (id: string, notes: string, extras?: { updatedAt?: number; fromCloud?: boolean }) => void;
  setAlbumMemberColor: (albumId: string, memberKey: string, color: string) => void;
  applyCloudAlbumMembers: (
    albumId: string,
    input: {
      memberColors: Record<string, string>;
      memberEmails: Record<string, string>;
      memberNames: Record<string, string>;
      memberPushTokens?: Record<string, string>;
      membersUpdatedAt: number;
    },
  ) => void;
  mergeAlbumMemberEmails: (albumId: string, emails: Record<string, string>) => void;
  setMemberPushTokenForUser: (userId: string, pushToken: string) => void;
  addAlbumSeparator: (albumId: string, name: string) => string;
  renameAlbumSeparator: (albumId: string, separatorId: string, name: string) => void;
  deleteAlbumSeparator: (albumId: string, separatorId: string) => void;
  dropAlbumVersion: (albumId: string, sourceId: string, targetId: string) => boolean;
  reorderAlbumList: (albumId: string, items: AlbumListReorderItem[]) => void;
  unpackAlbumVersionFolder: (albumId: string, folderId: string) => void;
  renameAlbumVersionFolder: (albumId: string, folderId: string, name: string) => void;
  chooseAlbumVersion: (albumId: string, folderId: string, trackId: string) => void;
  deleteAlbum: (id: string) => void;
  renamePlaylist: (id: string, name: string) => void;
  deletePlaylist: (id: string) => void;
  renameTrack: (id: string, title: string) => void;
  setTrackArtwork: (id: string, artworkUri?: string) => void;
  setTrackBounds: (id: string, startMs: number, endMs: number) => void;
  setTrackLyrics: (id: string, lyrics?: string) => void;
  setTrackLyricAnnotations: (id: string, annotations: LyricAnnotation[]) => void;
  setTrackChords: (id: string, chords?: string) => void;
  setTrackPractice: (id: string, practice: PracticeIds) => void;
  deleteTrack: (id: string, options?: { deleteFromDevice?: boolean }) => Promise<void>;
  /** Remove Drive rows that no album, playlist or folder uses anymore. */
  pruneDriveOrphanTracks: () => Promise<void>;
  moveTrack: (trackId: string, folderId: string | null) => void;
  addTrackToFolder: (trackId: string, folderId: string) => 'added' | 'exists';
  importBundles: (
    bundles: ImportedBundle[],
    dest?: { folderId?: string | null; albumId?: string; deferSort?: boolean },
  ) => void;
  addTracksToAlbum: (
    albumId: string,
    trackIds: string[],
    options?: { deferSort?: boolean },
  ) => void;
  /** One A→Z pass after Drive listing — avoids list jumping while rows import. */
  refreshAlbumTrackOrder: (albumId: string) => void;
  replaceTrackFile: (trackId: string, fileUri: string, keepMarkerIds: string[]) => void;
  downloadTrack: (trackId: string, options?: { replace?: boolean; quiet?: boolean }) => Promise<void>;
  removeDownload: (trackId: string) => Promise<void>;
  downloadAlbum: (albumId: string) => Promise<void>;
  downloadCollection: (
    kind: 'album' | 'folder',
    id: string,
    options?: { reuseSession?: boolean },
  ) => Promise<number>;
  updateTrackDuration: (id: string, durationMs: number) => void;
  setTrackPeaks: (id: string, peaks: number[]) => void;
  createSmartPlaylist: (playlist: Omit<SmartPlaylist, 'id'>) => string;
  updateSmartPlaylist: (playlist: SmartPlaylist) => void;
  deleteSmartPlaylist: (id: string) => void;
  setCollectionOrder: (
    kind: CollectionKind,
    id: string,
    trackIds: string[],
    extras?: { updatedAt?: number; fromCloud?: boolean },
  ) => void;
  applyCloudAlbumOrder: (albumId: string, parsed: AlbumOrderFile) => void;
  sortCollectionAlphabetically: (kind: CollectionKind, id: string) => void;
  reattachLocalAudio: () => void;
  hydrate: () => Promise<void>;
  unload: () => void;
  getTrack: (id: string) => Track | undefined;
  tracksIn: (kind: CollectionKind, id: string) => Track[];
  foldersIn: (parentId: string | null) => Folder[];
  folderDescendants: (id: string) => Set<string>;
};

export type LibraryStore = LibraryState & LibraryActions;

export function albumForTrack(trackId: string): Album | undefined {
  return useLibraryStore.getState().albums.find((album) => albumContainsTrackId(album, trackId));
}

export function albumRoleForTrack(trackId: string): FolderRole {
  return roleOfAlbum(albumForTrack(trackId));
}

export function albumRoleForAlbumId(albumId: string): FolderRole {
  return roleOfAlbum(useLibraryStore.getState().albums.find((album) => album.id === albumId));
}

function refuseAlbumWrite(albumId: string): boolean {
  if (canWriteWithRole(albumRoleForAlbumId(albumId))) {
    return false;
  }
  Alert.alert(FOLDER_READ_ONLY_MESSAGE);
  return true;
}

function shareAlbumLayout(albumId: string) {
  void flushLibraryPersist();
  void import('../cloud/syncEngine').then((mod) => mod.pushAlbumOrder(albumId)).catch(() => undefined);
}

function refuseTrackWrite(trackId: string): boolean {
  if (canWriteWithRole(albumRoleForTrack(trackId))) {
    return false;
  }
  Alert.alert(FOLDER_READ_ONLY_MESSAGE);
  return true;
}

function sidecarSlug(): string | undefined {
  const user = useSessionStore.getState().user;
  return user && userHasUsage(user, 'band') ? user.authorSlug : undefined;
}

function persistSidecar(track: Track | undefined, markers: Marker[]) {
  if (!track) {
    return;
  }
  void writeSidecarToLibrary(track, markers, sidecarSlug())
    .then(() => import('../cloud/syncEngine').then((mod) => mod.pushSidecarIfShared(track.id)))
    .catch(() => undefined);
}

export function snapshotFrom(state: LibraryState): LibrarySnapshot {
  return {
    version: 2,
    tracks: state.tracks,
    folders: state.folders,
    albums: state.albums,
    playlists: state.playlists,
    smartPlaylists: state.smartPlaylists,
    markersByTrackId: state.markersByTrackId,
    keptAudioNames: state.keptAudioNames,
    removedAlbumIds: state.removedAlbumIds,
    removedDriveFolderIds: state.removedDriveFolderIds,
  };
}

let persistReady = false;
let persistTimer: ReturnType<typeof setTimeout> | undefined;
let libraryHydratePromise: Promise<void> | undefined;
let libraryHydrateExpectedUserId: string | null | undefined;
let libraryHydrateGeneration = 0;

function isHydrateStillCurrent(generation: number, expectedUserId: string | null): boolean {
  if (generation !== libraryHydrateGeneration) {
    return false;
  }
  return (useSessionStore.getState().user?.id ?? null) === expectedUserId;
}

export function waitForLibraryHydrated(): Promise<void> {
  if (useLibraryStore.getState().libraryHydrated) {
    return Promise.resolve();
  }
  if (libraryHydratePromise) {
    return libraryHydratePromise.then(() => {
      if (useLibraryStore.getState().libraryHydrated) {
        return;
      }
      return waitForLibraryHydrated();
    });
  }
  return new Promise((resolve) => {
    const unsub = useLibraryStore.subscribe((state) => {
      if (state.libraryHydrated) {
        unsub();
        resolve();
      }
    });
  });
}

export async function flushLibraryPersist(): Promise<void> {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = undefined;
  }
  if (appStateFlushTimer) {
    clearTimeout(appStateFlushTimer);
    appStateFlushTimer = undefined;
  }
  if (!persistReady) {
    await waitForLibraryPersistIdle();
    return;
  }
  await saveLibrarySnapshot(snapshotFrom(useLibraryStore.getState()));
  await waitForLibraryPersistIdle();
}

/** Coalesce Android inactive/blur/background into one write. */
let appStateFlushTimer: ReturnType<typeof setTimeout> | undefined;

export function scheduleLibraryPersistFlush(): void {
  if (appStateFlushTimer) {
    clearTimeout(appStateFlushTimer);
  }
  appStateFlushTimer = setTimeout(() => {
    appStateFlushTimer = undefined;
    void flushLibraryPersist().catch(() => undefined);
  }, 280);
}

/**
 * After Android background/blur, memory can be empty while library.json still has
 * albums. Restore from disk before cloud sync so Home does not stay blank.
 */
export async function recoverLibraryFromDiskIfWeaker(): Promise<boolean> {
  const user = useSessionStore.getState().user;
  if (!user || isDemoUser(user)) {
    return false;
  }
  await waitForLibraryHydrated();
  const loadResult = await loadLibrarySnapshot({ requireOwnerKey: false });
  if (loadResult.status !== 'loaded') {
    return false;
  }
  const memory = snapshotFrom(useLibraryStore.getState());
  if (!isWeakerLibrarySnapshot(memory, loadResult.snapshot)) {
    return false;
  }
  const disk = loadResult.snapshot;
  useLibraryStore.setState({
    tracks: disk.tracks,
    folders: disk.folders,
    albums: disk.albums,
    playlists: disk.playlists,
    smartPlaylists: disk.smartPlaylists,
    markersByTrackId: disk.markersByTrackId,
    keptAudioNames: disk.keptAudioNames ?? [],
    removedAlbumIds: disk.removedAlbumIds ?? [],
    removedDriveFolderIds: disk.removedDriveFolderIds ?? [],
  });
  persistReady = true;
  return true;
}

function importNameKey(track: { sourceFileName?: string; title: string }): string {
  const raw = track.sourceFileName || track.title || '';
  return raw ? audioMatchKey(raw) : '';
}

function tracksAreSameImport(
  left: { id: string; driveFileId?: string; sourceFileName?: string; title: string },
  right: { id: string; driveFileId?: string; sourceFileName?: string; title: string },
): boolean {
  if (left.id === right.id) {
    return true;
  }
  if (left.driveFileId || right.driveFileId) {
    return Boolean(left.driveFileId && left.driveFileId === right.driveFileId);
  }
  const leftName = importNameKey(left);
  const rightName = importNameKey(right);
  return Boolean(leftName && leftName === rightName);
}

function trackQuality(track: Track): number {
  const remoteMs = track.remoteModifiedAt ? Date.parse(track.remoteModifiedAt) : 0;
  const remoteBonus = Number.isFinite(remoteMs) ? remoteMs / 1e15 : 0;
  return (
    (track.fileUri ? 4 : 0) +
    (track.downloaded ? 2 : 0) +
    (track.durationMs > 0 ? 1 : 0) +
    remoteBonus
  );
}

function findImportedTrack(tracks: Track[], incoming: Track): Track | undefined {
  return tracks.find((track) => tracksAreSameImport(track, incoming));
}

function collapseDuplicateTracks(tracks: Track[], albums: Album[]): { tracks: Track[]; albums: Album[] } {
  const n = tracks.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    let cur = i;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent[rb] = ra;
    }
  };

  const byId = new Map<string, number>();
  const byDrive = new Map<string, number>();
  const byName = new Map<string, number>();
  const byLooseArtist = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const track = tracks[i]!;
    const idHit = byId.get(track.id);
    if (idHit != null) {
      union(i, idHit);
    }
    byId.set(track.id, i);
    if (track.driveFileId) {
      const driveHit = byDrive.get(track.driveFileId);
      if (driveHit != null) {
        union(i, driveHit);
      }
      byDrive.set(track.driveFileId, i);
    }
    const name = importNameKey(track);
    if (name) {
      const nameHit = byName.get(name);
      if (nameHit != null) {
        const other = tracks[nameHit]!;
        if (!track.driveFileId && !other.driveFileId) {
          union(i, nameHit);
        }
      } else {
        byName.set(name, i);
      }
    }
    if (track.driveFileId) {
      const loose = audioMatchKeyLoose(track.sourceFileName || track.title || '');
      if (loose) {
        const artist = track.artist?.trim() || '';
        const looseKey = `${loose}\0${artist}`;
        const looseHit = byLooseArtist.get(looseKey);
        if (looseHit != null) {
          union(i, looseHit);
        } else {
          byLooseArtist.set(looseKey, i);
        }
      }
    }
  }

  const bestByRoot = new Map<number, Track>();
  for (let i = 0; i < n; i++) {
    const track = tracks[i]!;
    const root = find(i);
    const best = bestByRoot.get(root);
    if (!best || trackQuality(track) > trackQuality(best)) {
      bestByRoot.set(root, track);
    }
  }
  const keep = new Set([...bestByRoot.values()].map((track) => track.id));
  const winnerByIndex = new Map<number, string>();
  for (let i = 0; i < n; i++) {
    const best = bestByRoot.get(find(i));
    if (best) {
      winnerByIndex.set(i, best.id);
    }
  }
  const remapId = (id: string): string => {
    const index = byId.get(id);
    if (index == null) {
      return id;
    }
    return winnerByIndex.get(index) ?? id;
  };

  return {
    tracks: tracks.filter((track) => keep.has(track.id)),
    albums: albums.map((album) => healAlbumAfterCollapse(album, keep, remapId)),
  };
}

function dropDriveOrphanTracks(
  tracks: Track[],
  albums: Album[],
  folders: Folder[],
  playlists: Playlist[],
): Track[] {
  const referenced = collectReferencedTrackIds({ albums, folders, playlists });
  return tracks.filter((track) => !isDriveBackedOrphan(track, referenced));
}

function collapseAndHealDriveDuplicates(
  tracks: Track[],
  albums: Album[],
  folders: Folder[],
  playlists: Playlist[],
): { tracks: Track[]; albums: Album[] } {
  const collapsed = collapseDuplicateTracks(tracks, albums);
  const healed = healLooseDuplicateDriveAlbums(collapsed.tracks, collapsed.albums);
  return {
    tracks: dropDriveOrphanTracks(healed.tracks, healed.albums, folders, playlists),
    albums: healed.albums,
  };
}

/** Keep ver-/sep- rows; remap folder children; re-link orphaned folders stripped from trackIds. */
function healAlbumAfterCollapse(
  album: Album,
  keep: Set<string>,
  remapId: (id: string) => string,
): Album {
  const versionFolders = ((album.versionFolders ?? [])
    .map((folder): AlbumVersionFolder | null => {
      const trackIds = [
        ...new Set(folder.trackIds.map(remapId).filter((id) => keep.has(id))),
      ];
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

  // Folders that still have takes but lost their ver-* slot (old collapse bug).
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

function schedulePersist() {
  if (!persistReady) {
    return;
  }
  if (persistTimer) {
    clearTimeout(persistTimer);
  }
  persistTimer = setTimeout(() => {
    void saveLibrarySnapshot(snapshotFrom(useLibraryStore.getState())).catch(() => undefined);
  }, 250);
}

export const useLibraryStore = create<LibraryStore>((set, get) => ({
  tracks: DEMO_TRACKS,
  folders: DEMO_FOLDERS,
  albums: DEMO_ALBUMS,
  playlists: DEMO_PLAYLISTS,
  smartPlaylists: DEMO_SMART,
  markersByTrackId: {},
  peaksByTrackId: {},
  downloadingIds: {},
  libraryHydrated: false,
  keptAudioNames: [],
  removedAlbumIds: [],
  removedDriveFolderIds: [],

  setTrackMarkers(trackId, markers) {
    set((state) => ({
      markersByTrackId: { ...state.markersByTrackId, [trackId]: markers },
    }));
    persistSidecar(get().getTrack(trackId), markers);
  },

  createFolder(name, parentId = null, extras) {
    const id = createId('folder');
    const trimmed = name.trim() || 'Nuova playlist';
    set((state) => ({
      folders: [
        ...state.folders,
        { id, name: trimmed, parentId, trackIds: [], driveFolderId: extras?.driveFolderId },
      ],
    }));
    return id;
  },

  createAlbum(name, extras) {
    const trimmed = name.trim() || 'Nuovo album';
    const driveFolderId = extras?.driveFolderId?.trim();
    if (driveFolderId) {
      const existing = get().albums.find(
        (album) => album.driveFolderId?.trim() === driveFolderId,
      );
      if (existing) {
        get().linkAlbumDrive(existing.id, driveFolderId, extras?.driveFolderName ?? trimmed, {
          driveSharedDriveId: extras?.driveSharedDriveId,
          driveRecursive: extras?.driveRecursive,
          driveRole: extras?.driveRole,
        });
        if (trimmed && trimmed !== existing.name) {
          set((state) => ({
            albums: state.albums.map((album) =>
              album.id === existing.id
                ? {
                    ...album,
                    name: trimmed,
                    artist: extras?.artist ?? album.artist,
                    origin: extras?.origin ?? album.origin,
                  }
                : album,
            ),
          }));
          void flushLibraryPersist();
        }
        return existing.id;
      }
    }
    const id = createId('album');
    set((state) => ({
      albums: [
        ...state.albums,
        {
          id,
          name: trimmed,
          artist: extras?.artist ?? '',
          trackIds: [],
          origin: extras?.origin ?? 'local',
          driveFolderName: extras?.driveFolderName,
          driveFolderId: extras?.driveFolderId,
          driveSharedDriveId: extras?.driveSharedDriveId,
          driveRecursive: extras?.driveRecursive,
          driveRole: extras?.driveRole,
        },
      ],
      removedAlbumIds: state.removedAlbumIds.filter((item) => item !== id),
      removedDriveFolderIds: driveFolderId
        ? state.removedDriveFolderIds.filter((item) => item !== driveFolderId)
        : state.removedDriveFolderIds,
    }));
    void flushLibraryPersist();
    return id;
  },

  linkAlbumDrive(albumId, folderId, folderName, extras) {
    const driveFolderId = folderId.trim();
    set((state) => {
      const owner = state.albums.find(
        (album) => album.id !== albumId && album.driveFolderId?.trim() === driveFolderId,
      );
      if (owner) {
        // Same Google folder must stay one album — merge into the existing owner.
        const ownerTracks = new Set(owner.trackIds);
        const mergedTracks = [...owner.trackIds];
        const source = state.albums.find((album) => album.id === albumId);
        for (const id of source?.trackIds ?? []) {
          if (!ownerTracks.has(id)) {
            mergedTracks.push(id);
            ownerTracks.add(id);
          }
        }
        return {
          albums: state.albums
            .filter((album) => album.id !== albumId)
            .map((album) =>
              album.id === owner.id
                ? {
                    ...album,
                    origin: 'drive' as const,
                    driveFolderId: folderId,
                    driveFolderName: folderName,
                    driveSharedDriveId: extras?.driveSharedDriveId ?? album.driveSharedDriveId,
                    driveRecursive: extras?.driveRecursive ?? album.driveRecursive,
                    driveRole: extras?.driveRole ?? album.driveRole,
                    trackIds: mergedTracks,
                  }
                : album,
            ),
          removedAlbumIds: uniquePersistIds([
            ...state.removedAlbumIds.filter((item) => item !== owner.id),
            albumId,
          ]),
          removedDriveFolderIds: state.removedDriveFolderIds.filter(
            (item) => item !== driveFolderId,
          ),
        };
      }
      if (!state.albums.some((album) => album.id === albumId)) {
        return {};
      }
      return {
        albums: state.albums.map((album) =>
          album.id === albumId
            ? {
                ...album,
                origin: 'drive',
                driveFolderId: folderId,
                driveFolderName: folderName,
                driveSharedDriveId: extras?.driveSharedDriveId ?? album.driveSharedDriveId,
                driveRecursive: extras?.driveRecursive ?? album.driveRecursive,
                driveRole: extras?.driveRole ?? album.driveRole,
              }
            : album,
        ),
        removedAlbumIds: state.removedAlbumIds.filter((item) => item !== albumId),
        removedDriveFolderIds: driveFolderId
          ? state.removedDriveFolderIds.filter((item) => item !== driveFolderId)
          : state.removedDriveFolderIds,
      };
    });
    void flushLibraryPersist();
  },

  setAlbumDriveRole(id, role) {
    set((state) => ({
      albums: state.albums.map((album) =>
        album.id === id ? { ...album, driveRole: role } : album,
      ),
    }));
  },

  touchAlbumSync(albumId) {
    set((state) => ({
      albums: state.albums.map((album) =>
        album.id === albumId ? { ...album, lastSyncedAt: Date.now() } : album,
      ),
    }));
  },

  updateTrackRemote(trackId, meta) {
    set((state) => ({
      tracks: state.tracks.map((track) =>
        track.id === trackId ? { ...track, ...meta } : track,
      ),
    }));
  },

  markTrackNeedsUpdate(trackId, meta) {
    set((state) => ({
      tracks: state.tracks.map((track) => {
        if (track.id !== trackId) {
          return track;
        }
        return {
          ...track,
          // Adopt the new Drive id (and name) immediately so download hits the right file.
          // Keep applied remoteHash/size/mtime until bytes land — otherwise a failed
          // replace looks "current" forever on the next Aggiorna.
          driveFileId: meta.driveFileId ?? track.driveFileId,
          ...(meta.sourceFileName && meta.sourceFileName !== track.sourceFileName
            ? { sourceFileName: meta.sourceFileName }
            : {}),
          pendingRemoteUpdate: true,
          pendingRemoteHash: meta.remoteHash ?? track.pendingRemoteHash,
          pendingRemoteSize: meta.remoteSize ?? track.pendingRemoteSize,
          pendingRemoteModifiedAt: meta.remoteModifiedAt ?? track.pendingRemoteModifiedAt,
          pendingHideMarkerIds:
            track.pendingHideMarkerIds ?? (state.markersByTrackId[trackId] ?? []).map((marker) => marker.id),
        };
      }),
    }));
  },

  confirmLocalTrackBytes(trackId, downloadedAt) {
    // Only fill a missing downloadedAt. Never clear pendingRemoteUpdate here —
    // that used to mark wrong local bytes as "current" without a Drive re-fetch.
    set((state) => ({
      tracks: state.tracks.map((track) => {
        if (track.id !== trackId || track.downloadedAt != null) {
          return track;
        }
        return {
          ...track,
          downloadedAt,
        };
      }),
    }));
  },

  setTrackInbox(trackId, inboxUri) {
    set((state) => ({
      tracks: state.tracks.map((track) =>
        track.id === trackId
          ? {
              ...track,
              inboxUri,
              downloaded: false,
              durationMs: track.durationMs > 0 ? track.durationMs : 0,
              startMs: undefined,
              endMs: undefined,
            }
          : track,
      ),
      peaksByTrackId: Object.fromEntries(
        Object.entries(state.peaksByTrackId).filter(([id]) => id !== trackId),
      ),
    }));
  },

  createPlaylist(name) {
    const id = createId('pl');
    const trimmed = name.trim() || 'Nuova playlist';
    set((state) => ({
      playlists: [...state.playlists, { id, name: trimmed, trackIds: [] }],
    }));
    return id;
  },

  renameFolder(id, name) {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    set((state) => ({
      folders: state.folders.map((folder) =>
        folder.id === id ? { ...folder, name: trimmed } : folder,
      ),
    }));
  },

  deleteFolder(id) {
    const { folders } = get();
    const doomed = get().folderDescendants(id);
    doomed.add(id);
    const parentId = folders.find((folder) => folder.id === id)?.parentId ?? null;
    set((state) => ({
      folders: state.folders
        .filter((folder) => !doomed.has(folder.id))
        .map((folder) =>
          folder.parentId && doomed.has(folder.parentId)
            ? { ...folder, parentId }
            : folder,
        ),
    }));
  },

  moveFolder(id, parentId) {
    if (id === parentId) {
      return;
    }
    if (parentId && get().folderDescendants(id).has(parentId)) {
      return;
    }
    set((state) => ({
      folders: state.folders.map((folder) =>
        folder.id === id ? { ...folder, parentId } : folder,
      ),
    }));
  },

  renameAlbum(id, name) {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    if (refuseAlbumWrite(id)) {
      return;
    }
    set((state) => ({
      albums: state.albums.map((album) =>
        album.id === id ? { ...album, name: trimmed } : album,
      ),
    }));
  },

  setAlbumArtwork(id, artworkUri) {
    if (refuseAlbumWrite(id)) {
      return;
    }
    const previous = get().albums.find((album) => album.id === id)?.artworkUri;
    if (previous && previous !== artworkUri) {
      void removeUri(previous);
    }
    set((state) => ({
      albums: state.albums.map((album) =>
        album.id === id ? { ...album, artworkUri } : album,
      ),
    }));
  },

  upsertAlbumDocument(albumId, document) {
    set((state) => ({
      albums: state.albums.map((album) => {
        if (album.id !== albumId) {
          return album;
        }
        const current = album.documents ?? [];
        const index = current.findIndex(
          (item) =>
            item.id === document.id ||
            (document.driveFileId && item.driveFileId === document.driveFileId),
        );
        if (index < 0) {
          return { ...album, documents: [...current, document] };
        }
        const previous = current[index];
        if (previous && previous.fileUri !== document.fileUri) {
          void removeUri(previous.fileUri);
        }
        const next = [...current];
        next[index] = { ...previous, ...document };
        return { ...album, documents: next };
      }),
    }));
  },

  deleteAlbumDocument(albumId, documentId) {
    const album = get().albums.find((item) => item.id === albumId);
    const document = album?.documents?.find((item) => item.id === documentId);
    if (document) {
      void removeUri(document.fileUri);
    }
    set((state) => ({
      albums: state.albums.map((item) =>
        item.id === albumId
          ? { ...item, documents: (item.documents ?? []).filter((doc) => doc.id !== documentId) }
          : item,
      ),
    }));
  },

  setAlbumNotes(id, notes, extras = {}) {
    if (!extras.fromCloud && !canWriteWithRole(albumRoleForAlbumId(id))) {
      return;
    }
    const updatedAt = extras.updatedAt ?? Date.now();
    set((state) => ({
      albums: state.albums.map((album) =>
        album.id === id ? { ...album, notes, notesUpdatedAt: updatedAt } : album,
      ),
    }));
    if (!extras.fromCloud) {
      void flushLibraryPersist();
    }
  },

  setAlbumMemberColor(albumId, memberKey, color) {
    if (refuseAlbumWrite(albumId)) {
      return;
    }
    const key = memberKey.trim();
    const nextColor = color.trim();
    if (!key || !nextColor) {
      return;
    }
    set((state) => ({
      albums: state.albums.map((album) => {
        if (album.id !== albumId) {
          return album;
        }
        return {
          ...album,
          memberColors: { ...(album.memberColors ?? {}), [key]: nextColor },
          membersUpdatedAt: Date.now(),
        };
      }),
    }));
    void flushLibraryPersist();
    void import('../cloud/syncEngine').then((mod) => {
      void mod.pushAlbumMembers(albumId);
    });
  },

  applyCloudAlbumMembers(albumId, input) {
    const selfUserId = useSessionStore.getState().user?.id;
    set((state) => ({
      albums: state.albums.map((album) =>
        album.id === albumId
          ? {
              ...album,
              memberColors: input.memberColors,
              memberEmails: { ...(album.memberEmails ?? {}), ...input.memberEmails },
              memberNames: { ...(album.memberNames ?? {}), ...input.memberNames },
              memberPushTokens: mergeMemberPushTokens({
                remote: input.memberPushTokens,
                local: album.memberPushTokens,
                selfUserId,
              }),
              membersUpdatedAt: input.membersUpdatedAt,
            }
          : album,
      ),
    }));
  },

  setMemberPushTokenForUser(userId, pushToken) {
    const key = userId.trim();
    const token = pushToken.trim();
    if (!key || !token.startsWith('ExponentPushToken[')) {
      return;
    }
    const touched: string[] = [];
    set((state) => ({
      albums: state.albums.map((album) => {
        if (album.memberPushTokens?.[key] === token) {
          return album;
        }
        touched.push(album.id);
        return {
          ...album,
          memberPushTokens: { ...(album.memberPushTokens ?? {}), [key]: token },
          membersUpdatedAt: Date.now(),
        };
      }),
    }));
    void flushLibraryPersist();
    void import('../cloud/syncEngine').then((mod) => {
      for (const albumId of touched) {
        void mod.pushAlbumMembers(albumId);
      }
    });
  },

  mergeAlbumMemberEmails(albumId, emails) {
    const entries = Object.entries(emails).filter(([key, email]) => key.trim() && email.trim());
    if (entries.length === 0) {
      return;
    }
    set((state) => ({
      albums: state.albums.map((album) => {
        if (album.id !== albumId) {
          return album;
        }
        const memberEmails = { ...(album.memberEmails ?? {}) };
        for (const [key, email] of entries) {
          memberEmails[key] = email.trim().toLowerCase();
        }
        return { ...album, memberEmails };
      }),
    }));
    void flushLibraryPersist();
  },

  addAlbumSeparator(albumId, name) {
    if (refuseAlbumWrite(albumId)) {
      return '';
    }
    const trimmed = name.trim() || 'Separatore';
    const separatorId = createId('sep');
    set((state) => ({
      albums: state.albums.map((album) =>
        album.id === albumId
          ? {
              ...album,
              trackIds: [...album.trackIds, separatorId],
              separators: [...(album.separators ?? []), { id: separatorId, name: trimmed }],
              orderUpdatedAt: Date.now(),
            }
          : album,
      ),
    }));
    shareAlbumLayout(albumId);
    return separatorId;
  },

  renameAlbumSeparator(albumId, separatorId, name) {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    if (refuseAlbumWrite(albumId)) {
      return;
    }
    set((state) => ({
      albums: state.albums.map((album) =>
        album.id === albumId
          ? {
              ...album,
              separators: (album.separators ?? []).map((item) =>
                item.id === separatorId ? { ...item, name: trimmed } : item,
              ),
              orderUpdatedAt: Date.now(),
            }
          : album,
      ),
    }));
    shareAlbumLayout(albumId);
  },

  deleteAlbumSeparator(albumId, separatorId) {
    if (refuseAlbumWrite(albumId)) {
      return;
    }
    set((state) => ({
      albums: state.albums.map((album) =>
        album.id === albumId
          ? {
              ...album,
              trackIds: album.trackIds.filter((id) => id !== separatorId),
              separators: (album.separators ?? []).filter((item) => item.id !== separatorId),
              orderUpdatedAt: Date.now(),
            }
          : album,
      ),
    }));
    shareAlbumLayout(albumId);
  },

  dropAlbumVersion(albumId, sourceId, targetId) {
    if (refuseAlbumWrite(albumId)) {
      return false;
    }
    let changed = false;
    set((state) => ({
      albums: state.albums.map((album) => {
        if (album.id !== albumId) {
          return album;
        }
        const next = applyAlbumVersionDrop(album, sourceId, targetId, state.tracks);
        if (!next) {
          return album;
        }
        const named = (next.versionFolders ?? []).reduce(
          (current, folder) => withNamedVersionFolder(current, folder.id, state.tracks),
          next,
        );
        changed = true;
        return named;
      }),
    }));
    if (changed) {
      shareAlbumLayout(albumId);
    }
    return changed;
  },

  reorderAlbumList(albumId, items) {
    if (refuseAlbumWrite(albumId)) {
      return;
    }
    set((state) => ({
      albums: state.albums.map((album) => {
        if (album.id !== albumId) {
          return album;
        }
        return applyAlbumListReorder(album, items);
      }),
    }));
    shareAlbumLayout(albumId);
  },

  unpackAlbumVersionFolder(albumId, folderId) {
    if (refuseAlbumWrite(albumId)) {
      return;
    }
    set((state) => ({
      albums: state.albums.map((album) => {
        if (album.id !== albumId) {
          return album;
        }
        return unpackVersionFolder(album, folderId) ?? album;
      }),
    }));
    shareAlbumLayout(albumId);
  },

  renameAlbumVersionFolder(albumId, folderId, name) {
    if (refuseAlbumWrite(albumId)) {
      return;
    }
    set((state) => ({
      albums: state.albums.map((album) => {
        if (album.id !== albumId) {
          return album;
        }
        return renameVersionFolder(album, folderId, name) ?? album;
      }),
    }));
    shareAlbumLayout(albumId);
  },

  chooseAlbumVersion(albumId, folderId, trackId) {
    set((state) => ({
      albums: state.albums.map((album) => {
        if (album.id !== albumId) {
          return album;
        }
        return setVersionFolderChosen(album, folderId, trackId) ?? album;
      }),
    }));
    shareAlbumLayout(albumId);
  },

  deleteAlbum(id) {
    const album = get().albums.find((item) => item.id === id);
    void removeUri(album?.artworkUri);
    for (const document of album?.documents ?? []) {
      void removeUri(document.fileUri);
    }
    const driveFolderId = album?.driveFolderId?.trim();
    set((state) => ({
      albums: state.albums.filter((item) => item.id !== id),
      removedAlbumIds: uniquePersistIds([...state.removedAlbumIds, id]),
      removedDriveFolderIds: driveFolderId
        ? uniquePersistIds([...state.removedDriveFolderIds, driveFolderId])
        : state.removedDriveFolderIds,
    }));
    void flushLibraryPersist().catch(() => undefined);
  },

  renamePlaylist(id, name) {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    set((state) => ({
      playlists: state.playlists.map((playlist) =>
        playlist.id === id ? { ...playlist, name: trimmed } : playlist,
      ),
    }));
  },

  deletePlaylist(id) {
    set((state) => ({
      playlists: state.playlists.filter((playlist) => playlist.id !== id),
    }));
  },

  renameTrack(id, title) {
    const trimmed = title.trim();
    if (!trimmed) {
      return;
    }
    if (refuseTrackWrite(id)) {
      return;
    }
    const previous = get().getTrack(id);
    if (!previous) {
      return;
    }
    const nextSource = sourceFileNameFromTitle(trimmed, previous.sourceFileName);
    const oldSource = previous.sourceFileName ?? `${previous.title}.mp3`;
    const nameChanged =
      oldSource.toLowerCase() !== nextSource.toLowerCase();
    set((state) => ({
      tracks: state.tracks.map((track) =>
        track.id === id ? { ...track, title: trimmed, sourceFileName: nextSource } : track,
      ),
    }));
    const track = get().getTrack(id);
    const markers = get().markersByTrackId[id] ?? [];
    void import('./playerStore').then(({ usePlayerStore }) => {
      const playing = usePlayerStore.getState().track;
      if (playing.id === id) {
        usePlayerStore.setState({
          track: { ...playing, title: trimmed, sourceFileName: nextSource },
        });
      }
    });
    if (!nameChanged) {
      persistSidecar(track, markers);
      return;
    }
    removeSidecarFromLibrary(oldSource, sidecarSlug());
    if (!track) {
      return;
    }
    void writeSidecarToLibrary(track, markers, sidecarSlug())
      .then(() =>
        import('../cloud/syncEngine').then((mod) => mod.followTrackRenameOnDrive(id, oldSource)),
      )
      .catch(() => undefined);
  },

  setTrackArtwork(id, artworkUri) {
    const previous = get().getTrack(id)?.artworkUri;
    if (previous && previous !== artworkUri) {
      void removeUri(previous);
    }
    set((state) => ({
      tracks: state.tracks.map((track) =>
        track.id === id ? { ...track, artworkUri } : track,
      ),
    }));
    void import('./playerStore').then(({ refreshPlayingArtwork }) => {
      refreshPlayingArtwork(id);
    });
  },

  setTrackBounds(id, startMs, endMs) {
    set((state) => ({
      tracks: state.tracks.map((track) =>
        track.id === id ? { ...track, startMs, endMs } : track,
      ),
    }));
    const track = get().getTrack(id);
    persistSidecar(track, get().markersByTrackId[id] ?? []);
  },

  setTrackLyrics(id, lyrics) {
    const next = optionalTrackText(lyrics);
    const len = next?.length ?? 0;
    set((state) => ({
      tracks: state.tracks.map((track) => {
        if (track.id !== id) {
          return track;
        }
        const kept = (track.lyricAnnotations ?? []).filter(
          (item) => item.startChar < len && item.endChar <= len && item.endChar > item.startChar,
        );
        return {
          ...track,
          lyrics: next,
          lyricAnnotations: kept.length > 0 ? kept : undefined,
        };
      }),
    }));
    persistSidecar(get().getTrack(id), get().markersByTrackId[id] ?? []);
    void flushLibraryPersist();
  },

  setTrackLyricAnnotations(id, annotations) {
    set((state) => ({
      tracks: state.tracks.map((track) =>
        track.id === id
          ? {
              ...track,
              lyricAnnotations: annotations.length > 0 ? annotations : undefined,
            }
          : track,
      ),
    }));
    persistSidecar(get().getTrack(id), get().markersByTrackId[id] ?? []);
    void flushLibraryPersist();
  },

  setTrackChords(id, chords) {
    const next = optionalTrackText(chords);
    set((state) => ({
      tracks: state.tracks.map((track) =>
        track.id === id ? { ...track, chords: next } : track,
      ),
    }));
    persistSidecar(get().getTrack(id), get().markersByTrackId[id] ?? []);
    void flushLibraryPersist();
  },

  setTrackPractice(id, practice) {
    set((state) => ({
      tracks: state.tracks.map((track) =>
        track.id === id ? withPractice(track, practice) : track,
      ),
    }));
    const track = get().getTrack(id);
    persistSidecar(track, get().markersByTrackId[id] ?? []);
  },

  async deleteTrack(id, options) {
    const deleteFromDevice = options?.deleteFromDevice === true;
    const track = get().getTrack(id);
    const fileNames = track ? audioFileNamesForTrack(track) : [];
    // Unload before removing files — sync surplus / delete-while-listening must not
    // delete the URI while the native player still holds it.
    const { releaseTrackFromPlayer } = await import('./playerStore');
    await releaseTrackFromPlayer(id);
    if (deleteFromDevice && track) {
      removeSidecarFromLibrary(track.sourceFileName ?? track.title, sidecarSlug());
      await removeUri(track.fileUri);
      await removeUri(track.inboxUri);
      await removeUri(track.artworkUri);
    }
    set((state) => {
      const kept = new Set(state.keptAudioNames);
      if (deleteFromDevice) {
        for (const name of fileNames) {
          kept.delete(name);
        }
      } else {
        for (const name of fileNames) {
          kept.add(name);
        }
      }
      return {
        tracks: state.tracks.filter((item) => item.id !== id),
        folders: state.folders.map((folder) => ({
          ...folder,
          trackIds: folder.trackIds.filter((trackId) => trackId !== id),
        })),
        albums: state.albums.map((album) =>
          removeTrackFromVersionFolders(
            {
              ...album,
              trackIds: album.trackIds.filter((trackId) => trackId !== id),
            },
            id,
          ),
        ),
        playlists: state.playlists.map((playlist) => ({
          ...playlist,
          trackIds: playlist.trackIds.filter((trackId) => trackId !== id),
        })),
        markersByTrackId: Object.fromEntries(
          Object.entries(state.markersByTrackId).filter(([key]) => key !== id),
        ),
        peaksByTrackId: Object.fromEntries(
          Object.entries(state.peaksByTrackId).filter(([key]) => key !== id),
        ),
        keptAudioNames: [...kept],
      };
    });
  },

  async pruneDriveOrphanTracks() {
    const state = get();
    const referenced = collectReferencedTrackIds({
      albums: state.albums,
      folders: state.folders,
      playlists: state.playlists,
    });
    const orphans = state.tracks.filter((track) => isDriveBackedOrphan(track, referenced));
    for (const track of orphans) {
      await get().deleteTrack(track.id, { deleteFromDevice: true });
    }
  },

  moveTrack(trackId, folderId) {
    set((state) => ({
      folders: state.folders.map((folder) => {
        const without = folder.trackIds.filter((id) => id !== trackId);
        if (folder.id === folderId) {
          return { ...folder, trackIds: [...without, trackId] };
        }
        return { ...folder, trackIds: without };
      }),
    }));
  },

  addTrackToFolder(trackId, folderId) {
    const folder = get().folders.find((item) => item.id === folderId);
    if (!folder) {
      return 'exists';
    }
    if (folder.trackIds.includes(trackId)) {
      return 'exists';
    }
    set((state) => ({
      folders: state.folders.map((item) =>
        item.id === folderId ? { ...item, trackIds: [...item.trackIds, trackId] } : item,
      ),
    }));
    return 'added';
  },

  importBundles(bundles, dest = {}) {
    if (bundles.length === 0) {
      return;
    }
    const folderId = dest.folderId ?? null;
    const albumId = dest.albumId;
    const deferSort = dest.deferSort === true;
    const accepted: ImportedBundle[] = [];
    const upgrades: Track[] = [];
    const attachIds: string[] = [];
    let known = [...get().tracks];
    for (const bundle of bundles) {
      const existing = findImportedTrack(known, bundle.track);
      if (existing) {
        const incoming = bundle.track;
        const needsRemoteClaim = Boolean(incoming.driveFileId) && !existing.driveFileId;
        const needsName = Boolean(incoming.sourceFileName) && !existing.sourceFileName;
        if (trackQuality(incoming) > trackQuality(existing) || needsRemoteClaim || needsName) {
          const upgraded = {
            ...existing,
            fileUri: incoming.fileUri || existing.fileUri,
            downloaded: Boolean(incoming.fileUri || existing.fileUri || existing.downloaded),
            downloadedAt: incoming.downloadedAt ?? existing.downloadedAt,
            durationMs: Math.max(existing.durationMs ?? 0, incoming.durationMs ?? 0),
            driveFileId: existing.driveFileId || incoming.driveFileId,
            sourceFileName: existing.sourceFileName || incoming.sourceFileName,
            remoteHash: existing.remoteHash || incoming.remoteHash,
            remoteSize: existing.remoteSize ?? incoming.remoteSize,
            remoteModifiedAt: existing.remoteModifiedAt || incoming.remoteModifiedAt,
          };
          upgrades.push(upgraded);
          known = known.map((track) => (track.id === existing.id ? upgraded : track));
        }
        attachIds.push(existing.id);
        continue;
      }
      accepted.push(bundle);
      known = [...known, bundle.track];
    }
    const ids = [...accepted.map((bundle) => bundle.track.id), ...attachIds].filter(
      (id, index, list) => list.indexOf(id) === index,
    );
    set((state) => {
      const nextMarkers = { ...state.markersByTrackId };
      for (const bundle of accepted) {
        nextMarkers[bundle.track.id] = bundle.markers;
      }
      const tracks = [
        ...state.tracks.map((track) => upgrades.find((item) => item.id === track.id) ?? track),
        ...accepted.map((bundle) => bundle.track),
      ];
      const albums = albumId
        ? state.albums.map((album) =>
            album.id === albumId
              ? {
                  ...album,
                  trackIds: [...album.trackIds, ...ids.filter((id) => !album.trackIds.includes(id))],
                }
              : album,
          )
        : state.albums;
      const collapsed = collapseAndHealDriveDuplicates(
        tracks,
        albums,
        state.folders,
        state.playlists,
      );
      const nextAlbums =
        albumId == null
          ? collapsed.albums
          : collapsed.albums.map((album) => {
              if (album.id !== albumId) {
                return album;
              }
              return {
                ...album,
                trackIds:
                  deferSort || albumHasCustomOrder(album)
                    ? album.trackIds
                    : orderedAlbumItemIds(album, collapsed.tracks),
              };
            });
      return {
        tracks: collapsed.tracks,
        markersByTrackId: nextMarkers,
        folders:
          folderId == null || ids.length === 0
            ? state.folders
            : state.folders.map((folder) =>
                folder.id === folderId
                  ? { ...folder, trackIds: [...folder.trackIds, ...ids.filter((id) => !folder.trackIds.includes(id))] }
                  : folder,
              ),
        albums: nextAlbums,
      };
    });
    for (const bundle of accepted) {
      persistSidecar(bundle.track, bundle.markers);
    }
  },

  addTracksToAlbum(albumId, trackIds, options) {
    const deferSort = options?.deferSort === true;
    set((state) => ({
      albums: state.albums.map((album) => {
        if (album.id !== albumId) {
          return album;
        }
        const already = new Set(flattenAlbumTrackIds(album));
        const appended = trackIds.filter((id) => !already.has(id) && !album.trackIds.includes(id));
        if (appended.length === 0) {
          return album;
        }
        const merged = [...album.trackIds, ...appended];
        return {
          ...album,
          trackIds:
            deferSort || albumHasCustomOrder(album)
              ? merged
              : orderedAlbumItemIds({ ...album, trackIds: merged }, state.tracks),
        };
      }),
    }));
    const album = get().albums.find((item) => item.id === albumId);
    if (album && albumHasCustomOrder(album) && !deferSort) {
      shareAlbumLayout(albumId);
    }
  },

  refreshAlbumTrackOrder(albumId) {
    set((state) => ({
      albums: state.albums.map((album) => {
        if (album.id !== albumId || albumHasCustomOrder(album)) {
          return album;
        }
        return {
          ...album,
          trackIds: orderedAlbumItemIds(album, state.tracks),
        };
      }),
    }));
  },

  replaceTrackFile(trackId, fileUri, keepMarkerIds) {
    const keep = new Set(keepMarkerIds);
    const now = Date.now();
    void import('../audio/extractPeaks').then((mod) => mod.invalidatePeaksWork(trackId));
    set((state) => {
      const current = state.markersByTrackId[trackId] ?? [];
      const nextMarkers = current.map((marker) =>
        keep.has(marker.id) ? marker : { ...marker, hidden: true, updatedAt: now },
      );
      return {
        tracks: state.tracks.map((track) =>
          track.id === trackId
            ? {
                ...track,
                fileUri,
                downloaded: true,
                downloadedAt: Date.now(),
                durationMs: track.durationMs > 0 ? track.durationMs : 0,
                startMs: undefined,
                endMs: undefined,
                // Local replace owns the file now — do not pull an older Drive copy over it.
                pendingRemoteUpdate: undefined,
                pendingHideMarkerIds: undefined,
              }
            : track,
        ),
        markersByTrackId: { ...state.markersByTrackId, [trackId]: nextMarkers },
        peaksByTrackId: Object.fromEntries(
          Object.entries(state.peaksByTrackId).filter(([id]) => id !== trackId),
        ),
      };
    });
    persistSidecar(get().getTrack(trackId), get().markersByTrackId[trackId] ?? []);
  },

  async downloadTrack(trackId, options) {
    const track = get().getTrack(trackId);
    if (!track || get().downloadingIds[trackId] != null) {
      return;
    }
    const replace = options?.replace === true || track.pendingRemoteUpdate === true;
    // Known Drive/import name → always write that basename (never "Song 2.mp3").
    const overwriteCanonical = Boolean(track.sourceFileName?.trim()) || replace;
    if (replace && track.pendingRemoteUpdate !== true && isDownloaded(track)) {
      return;
    }
    if (!replace && isDownloaded(track)) {
      return;
    }
    // Only unload when swapping the file. Background / first-time cache must not
    // kill playback started by openTrack (streaming continues until next load).
    // If this track is current, release without skipping to the next queue item —
    // then reload the same track after bytes land (Drive correct / local stale).
    let resumeAfterReplace:
      | { queueIds: string[]; positionMs: number; wasPlaying: boolean; resumeKey: string | null }
      | undefined;
    if (replace) {
      const { releaseTrackFromPlayer, usePlayerStore } = await import('./playerStore');
      const player = usePlayerStore.getState();
      if (player.track.id === trackId) {
        resumeAfterReplace = {
          queueIds: player.queueIds,
          positionMs: player.positionMs,
          wasPlaying: player.isPlaying,
          resumeKey: player.resumeKey,
        };
        await releaseTrackFromPlayer(trackId, { advanceQueue: false });
      } else {
        await releaseTrackFromPlayer(trackId);
      }
    }
    const progress = useDownloadProgressStore.getState();
    const quiet = options?.quiet === true;
    const ownsSession = !quiet && !progress.active;
    if (ownsSession) {
      progress.beginCollection([trackId]);
    }
    set((state) => ({
      downloadingIds: { ...state.downloadingIds, [trackId]: 0 },
    }));
    let tempUri: string | undefined;
    try {
      throwIfDownloadPaused();
      let source = replace ? undefined : playableUri(track);
      if (!source && track.driveFileId) {
        const dest = new File(inboxDirectory(), safeTempFileName('dl', track.id, track.sourceFileName));
        source = await downloadDriveFile(track.driveFileId, dest.uri, (fraction) => {
          progress.setFileFraction(fraction);
          set((state) => ({
            downloadingIds: { ...state.downloadingIds, [trackId]: Math.round(fraction * 100) },
          }));
        });
        tempUri = source;
      }
      if (!source && track.remoteUri?.startsWith('http')) {
        source = track.remoteUri;
      }
      if (!source) {
        throw new Error('Questo brano non è ancora arrivato. Riprova.');
      }
      const previousUri = track.fileUri;
      const canonicalName = track.sourceFileName ?? `${track.title}.m4a`;
      const fileUri = await copyToDownloads(source, track.id, canonicalName, {
        overwrite: overwriteCanonical,
      });
      if (replace) {
        const keepIds = keepMarkerIdsAfterRemoteReplace(
          get().markersByTrackId[trackId] ?? [],
          track.pendingHideMarkerIds,
        );
        get().replaceTrackFile(trackId, fileUri, keepIds);
        set((state) => {
          const { [trackId]: _, ...rest } = state.downloadingIds;
          return {
            downloadingIds: rest,
            tracks: state.tracks.map((item) => {
              if (item.id !== trackId) {
                return item;
              }
              return {
                ...item,
                remoteHash: item.pendingRemoteHash ?? item.remoteHash,
                remoteSize: item.pendingRemoteSize ?? item.remoteSize,
                remoteModifiedAt: item.pendingRemoteModifiedAt ?? item.remoteModifiedAt,
                pendingRemoteUpdate: undefined,
                pendingRemoteHash: undefined,
                pendingRemoteSize: undefined,
                pendingRemoteModifiedAt: undefined,
                pendingHideMarkerIds: undefined,
              };
            }),
          };
        });
        if (previousUri && previousUri !== fileUri) {
          void removeUri(previousUri);
        }
        const next = get().getTrack(trackId);
        if (next && playableUri(next)) {
          if (resumeAfterReplace) {
            const markers = get().markersByTrackId[trackId] ?? [];
            const { usePlayerStore } = await import('./playerStore');
            usePlayerStore.getState().loadTrack(next, markers, resumeAfterReplace.queueIds, {
              autoPlay: resumeAfterReplace.wasPlaying,
              startAtMs: resumeAfterReplace.positionMs,
              resumeKey: resumeAfterReplace.resumeKey ?? undefined,
            });
          }
          InteractionManager.runAfterInteractions(() => {
            void import('../audio/extractPeaks')
              .then((mod) => mod.ensurePeaks(next))
              .then(async () => {
                const { refreshPlayingPeaks } = await import('./playerStore');
                refreshPlayingPeaks(trackId);
              })
              .catch(() => undefined);
          });
        }
      } else {
        set((state) => {
          const { [trackId]: _, ...rest } = state.downloadingIds;
          return {
            downloadingIds: rest,
            tracks: state.tracks.map((item) =>
              item.id === trackId
                ? {
                    ...item,
                    fileUri,
                    downloaded: true,
                    downloadedAt: Date.now(),
                    remoteHash: item.pendingRemoteHash ?? item.remoteHash,
                    remoteSize: item.pendingRemoteSize ?? item.remoteSize,
                    remoteModifiedAt: item.pendingRemoteModifiedAt ?? item.remoteModifiedAt,
                    pendingRemoteUpdate: undefined,
                    pendingRemoteHash: undefined,
                    pendingRemoteSize: undefined,
                    pendingRemoteModifiedAt: undefined,
                    pendingHideMarkerIds: undefined,
                  }
                : item,
            ),
          };
        });
        if (overwriteCanonical && previousUri && previousUri !== fileUri) {
          void removeUri(previousUri);
        }
        const next = get().getTrack(trackId);
        if (next && playableUri(next)) {
          InteractionManager.runAfterInteractions(() => {
            void import('../audio/extractPeaks')
              .then((mod) => mod.ensurePeaks(next))
              .then(async () => {
                const { refreshPlayingPeaks } = await import('./playerStore');
                refreshPlayingPeaks(trackId);
              })
              .catch(() => undefined);
          });
        }
      }
      await flushLibraryPersist();
      progress.advance();
    } catch (error) {
      set((state) => {
        const { [trackId]: _, ...rest } = state.downloadingIds;
        return { downloadingIds: rest };
      });
      if (isDownloadPausedError(error)) {
        return;
      }
      throw error;
    } finally {
      if (tempUri) {
        try {
          const temp = new File(tempUri);
          if (temp.exists) {
            temp.delete();
          }
        } catch {
          // temp already gone
        }
      }
      if (ownsSession) {
        progress.end();
      }
    }
  },

  async removeDownload(trackId) {
    const track = get().getTrack(trackId);
    if (!track?.fileUri) {
      return;
    }
    const { releaseTrackFromPlayer } = await import('./playerStore');
    await releaseTrackFromPlayer(trackId);
    await removeUri(track.fileUri);
    set((state) => ({
      tracks: state.tracks.map((item) =>
        item.id === trackId
          ? { ...item, fileUri: undefined, downloaded: false, downloadedAt: undefined }
          : item,
      ),
    }));
  },

  async downloadAlbum(albumId) {
    await get().downloadCollection('album', albumId);
  },

  async downloadCollection(kind, id, options) {
    const reuseSession = options?.reuseSession === true;
    const progress = useDownloadProgressStore.getState();
    if (progress.active && progress.mode === 'collection' && !reuseSession) {
      progress.requestPause();
      return 0;
    }
    const tracks = get().tracksIn(kind, id);
    const pending = tracks.filter((track) => !isDownloaded(track) || track.pendingRemoteUpdate);
    const fetchable = pending.filter((track) => trackNeedsFetch(track));
    if (fetchable.length === 0) {
      if (reuseSession) {
        return 0;
      }
      throw new Error(
        pending.length > 0
          ? 'Questi brani non sono ancora arrivati. Riprova.'
          : 'Non c’è nessun brano da scaricare.',
      );
    }
    const { usePlayerStore } = await import('./playerStore');
    const playingId = usePlayerStore.getState().track.id;
    const playingPendingReplace = Boolean(
      playingId &&
        fetchable.some(
          (track) => track.id === playingId && track.pendingRemoteUpdate === true,
        ),
    );
    // Skip the playing row only for first-time cache — not for a Drive byte-replace.
    const toFetch = playingPendingReplace
      ? fetchable
      : playingId
        ? fetchable.filter((track) => track.id !== playingId)
        : fetchable;
    const skippedPlaying = Boolean(
      playingId &&
        fetchable.some((track) => track.id === playingId) &&
        !playingPendingReplace,
    );
    if (toFetch.length === 0) {
      if (reuseSession) {
        return 0;
      }
      if (skippedPlaying) {
        return 0;
      }
      throw new Error(
        pending.length > 0
          ? 'Questi brani non sono ancora arrivati. Riprova.'
          : 'Non c’è nessun brano da scaricare.',
      );
    }
    if (!reuseSession) {
      progress.beginCollection(toFetch.map((track) => track.id));
    }
    let downloaded = 0;
    let failed = 0;
    try {
      for (const track of toFetch) {
        if (useDownloadProgressStore.getState().pauseRequested) {
          break;
        }
        try {
          await get().downloadTrack(track.id, { replace: track.pendingRemoteUpdate === true });
          downloaded += 1;
          await new Promise((resolve) => setTimeout(resolve, 0));
        } catch (error) {
          if (isDownloadPausedError(error)) {
            break;
          }
          // Keep going so one bad file does not leave the rest of the album stale.
          failed += 1;
          progress.advance();
        }
      }
    } finally {
      if (!reuseSession) {
        progress.end();
      }
    }
    if (downloaded === 0 && failed > 0 && !reuseSession) {
      throw new Error('Questo brano non è arrivato sul telefono. Riprova.');
    }
    return downloaded;
  },

  setTrackPeaks(id, peaks) {
    set((state) => ({
      peaksByTrackId: { ...state.peaksByTrackId, [id]: peaks },
    }));
  },

  updateTrackDuration(id, durationMs) {
    if (durationMs <= 0) {
      return;
    }
    set((state) => ({
      tracks: state.tracks.map((track) =>
        track.id === id && track.durationMs !== durationMs ? { ...track, durationMs } : track,
      ),
    }));
  },

  createSmartPlaylist(playlist) {
    const id = createId('smart');
    set((state) => ({
      smartPlaylists: [...state.smartPlaylists, { ...playlist, id }],
    }));
    return id;
  },

  updateSmartPlaylist(playlist) {
    set((state) => ({
      smartPlaylists: state.smartPlaylists.map((item) =>
        item.id === playlist.id ? playlist : item,
      ),
    }));
  },

  sortCollectionAlphabetically(kind, id) {
    if (kind === 'smart') {
      return;
    }
    const state = get();
    const titleOf = (trackId: string) => state.tracks.find((track) => track.id === trackId)?.title ?? trackId;
    const byName = (a: string, b: string) =>
      a.localeCompare(b, 'it', { sensitivity: 'base', numeric: true });

    if (kind === 'folder' || kind === 'playlist') {
      const collection =
        kind === 'folder'
          ? state.folders.find((folder) => folder.id === id)
          : state.playlists.find((playlist) => playlist.id === id);
      if (!collection || collection.trackIds.length < 2) {
        return;
      }
      const sorted = [...collection.trackIds].sort((left, right) => byName(titleOf(left), titleOf(right)));
      get().setCollectionOrder(kind, id, sorted);
      return;
    }

    const album = state.albums.find((item) => item.id === id);
    if (!album || album.trackIds.length < 2) {
      return;
    }
    if (refuseAlbumWrite(id)) {
      return;
    }
    const labelOf = (itemId: string) => {
      const folder = versionFolderById(album, itemId);
      if (folder) {
        return folder.name;
      }
      const separator = (album.separators ?? []).find((item) => item.id === itemId);
      if (separator) {
        return separator.name;
      }
      return titleOf(itemId);
    };
    const sortedTop = [...album.trackIds].sort((left, right) => byName(labelOf(left), labelOf(right)));
    const versionFolders = (album.versionFolders ?? []).map((folder) => ({
      ...folder,
      trackIds: [...folder.trackIds].sort((left, right) => byName(titleOf(left), titleOf(right))),
    }));
    set({
      albums: state.albums.map((item) =>
        item.id === id
          ? {
              ...item,
              trackIds: sortedTop,
              versionFolders: versionFolders.length ? versionFolders : undefined,
              orderUpdatedAt: Date.now(),
            }
          : item,
      ),
    });
    void import('../cloud/syncEngine').then((mod) => mod.pushAlbumOrder(id)).catch(() => undefined);
  },

  setCollectionOrder(kind, id, trackIds, extras = {}) {
    if (kind === 'smart') {
      return;
    }
    if (kind === 'album' && !extras.fromCloud && refuseAlbumWrite(id)) {
      return;
    }
    const updatedAt = extras.updatedAt ?? Date.now();
    const currentIds =
      kind === 'folder'
        ? get().folders.find((folder) => folder.id === id)?.trackIds
        : kind === 'playlist'
          ? get().playlists.find((playlist) => playlist.id === id)?.trackIds
          : get().albums.find((album) => album.id === id)?.trackIds;
    const nestedIds =
      kind === 'album'
        ? (get().albums.find((album) => album.id === id)?.versionFolders ?? []).flatMap(
            (folder) => folder.trackIds,
          )
        : [];
    const nextIds =
      kind === 'album' && extras.fromCloud && currentIds
        ? mergeAlbumOrderFromCloud(currentIds, trackIds, nestedIds)
        : trackIds;
    const same = (current: string[]) =>
      current.length === nextIds.length && current.every((trackId, index) => trackId === nextIds[index]);
    if (currentIds && same(currentIds) && !extras.fromCloud) {
      return;
    }
    set((state) => {
      if (kind === 'folder') {
        return {
          folders: state.folders.map((folder) =>
            folder.id === id && !same(folder.trackIds) ? { ...folder, trackIds: nextIds } : folder,
          ),
        };
      }
      if (kind === 'playlist') {
        return {
          playlists: state.playlists.map((playlist) =>
            playlist.id === id && !same(playlist.trackIds) ? { ...playlist, trackIds: nextIds } : playlist,
          ),
        };
      }
      return {
        albums: state.albums.map((album) =>
          album.id === id
            ? { ...album, trackIds: nextIds, orderUpdatedAt: updatedAt }
            : album,
        ),
      };
    });
    if (kind === 'album' && !extras.fromCloud) {
      shareAlbumLayout(id);
    }
  },

  applyCloudAlbumOrder(albumId, parsed) {
    set((state) => ({
      albums: state.albums.map((album) =>
        album.id === albumId ? applyAlbumOrderFile(album, state.tracks, parsed) : album,
      ),
    }));
  },

  deleteSmartPlaylist(id) {
    set((state) => ({
      smartPlaylists: state.smartPlaylists.filter((item) => item.id !== id),
    }));
  },

  unload() {
    persistReady = false;
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = undefined;
    }
    setActiveLibraryOwner(null);
    useSyncStore.getState().reset();
    set({
      tracks: [],
      folders: [],
      albums: [],
      playlists: [],
      smartPlaylists: [],
      markersByTrackId: {},
      peaksByTrackId: {},
      downloadingIds: {},
      libraryHydrated: false,
      keptAudioNames: [],
      removedAlbumIds: [],
      removedDriveFolderIds: [],
    });
  },

  reattachLocalAudio() {
    set((state) => ({
      tracks: state.tracks.map(reconcileTrack),
    }));
  },

  async hydrate() {
    const expectedUserId = useSessionStore.getState().user?.id ?? null;
    if (libraryHydratePromise && libraryHydrateExpectedUserId === expectedUserId) {
      return libraryHydratePromise;
    }
    const generation = ++libraryHydrateGeneration;
    libraryHydrateExpectedUserId = expectedUserId;
    libraryHydratePromise = (async () => {
      try {
        persistReady = false;
        if (persistTimer) {
          clearTimeout(persistTimer);
          persistTimer = undefined;
        }
        set({ libraryHydrated: false });
        if (!isHydrateStillCurrent(generation, expectedUserId)) {
          return;
        }
        const user = useSessionStore.getState().user;
        if (!user) {
          get().unload();
          return;
        }
        setActiveLibraryOwner(user.id);
        await hydratePlaybackPersist();
        if (!isHydrateStillCurrent(generation, expectedUserId)) {
          return;
        }
        if (!isDemoUser(user)) {
          await adoptLegacyLibraryIfNeeded(user.id);
        }
        if (!isHydrateStillCurrent(generation, expectedUserId)) {
          return;
        }
        const loadResult = await loadLibrarySnapshot({ requireOwnerKey: isDemoUser(user) });
        if (!isHydrateStillCurrent(generation, expectedUserId)) {
          return;
        }
        const snapshot = loadResult.status === 'loaded' ? loadResult.snapshot : null;
        const allowPersist = shouldPersistAfterHydrate(loadResult);
        set({
          tracks: snapshot?.tracks ?? [],
          folders: snapshot?.folders ?? [],
          albums: snapshot?.albums ?? [],
          playlists: snapshot?.playlists ?? [],
          smartPlaylists: snapshot?.smartPlaylists ?? [],
          markersByTrackId: snapshot?.markersByTrackId ?? {},
          peaksByTrackId: {},
          downloadingIds: {},
          keptAudioNames: snapshot?.keptAudioNames ?? [],
          removedAlbumIds: snapshot?.removedAlbumIds ?? [],
          removedDriveFolderIds: snapshot?.removedDriveFolderIds ?? [],
        });
        if (isDemoUser(user)) {
          // Demo has no finishLibraryHydrate — safe to persist the snapshot as-is.
          if (!isHydrateStillCurrent(generation, expectedUserId)) {
            return;
          }
          persistReady = true;
          useSyncStore.getState().reset();
          return;
        }
        // Keep persistReady false through migrate/scan so subscribers cannot write a
        // partial library.json mid-hydrate.
        await finishLibraryHydrate(allowPersist, generation, expectedUserId);
        if (!isHydrateStillCurrent(generation, expectedUserId)) {
          return;
        }
        // Only arm disk writes after a good load or a genuine empty library.
        // If library.json was unreadable, leave persistReady false so a later
        // tap cannot overwrite the on-disk albums with the empty in-memory state.
        persistReady = allowPersist;
        if (allowPersist) {
          schedulePersist();
        }
      } finally {
        if (generation === libraryHydrateGeneration) {
          set({ libraryHydrated: true });
          libraryHydratePromise = undefined;
        }
      }
    })();
    return libraryHydratePromise;
  },

  getTrack(id) {
    return get().tracks.find((track) => track.id === id);
  },

  tracksIn(kind, id) {
    const { tracks, folders, albums, playlists, smartPlaylists, markersByTrackId } = get();
    if (kind === 'smart') {
      const smart = smartPlaylists.find((item) => item.id === id);
      if (!smart) {
        return [];
      }
      return tracks.filter((track) =>
        trackMatchesSmart(track, markersByTrackId[track.id] ?? [], smart),
      );
    }
    const collection =
      kind === 'folder'
        ? folders.find((item) => item.id === id)
        : kind === 'album'
          ? albums.find((item) => item.id === id)
          : playlists.find((item) => item.id === id);
    if (!collection) {
      return [];
    }
    const listed =
      kind === 'album'
        ? flattenAlbumTrackIds(collection as Album)
            .map((trackId) => tracks.find((track) => track.id === trackId))
            .filter((track): track is Track => track != null)
        : collection.trackIds
            .map((trackId) => tracks.find((track) => track.id === trackId))
            .filter((track): track is Track => track != null);
    if (kind === 'album' && !albumHasCustomOrder(collection as Album)) {
      return sortTracksAlphabetically(listed);
    }
    return listed;
  },

  foldersIn(parentId) {
    return get().folders.filter((folder) => folder.parentId === parentId);
  },

  folderDescendants(id) {
    const { folders } = get();
    const result = new Set<string>();
    const visiting = new Set<string>();
    const MAX_DEPTH = 64;
    const visit = (parent: string, depth: number) => {
      if (depth > MAX_DEPTH || visiting.has(parent)) {
        return;
      }
      visiting.add(parent);
      for (const folder of folders) {
        // Skip self-parent and already-collected nodes (cycles / corrupt data).
        if (folder.id === folder.parentId) {
          continue;
        }
        if (folder.parentId === parent && !result.has(folder.id)) {
          result.add(folder.id);
          visit(folder.id, depth + 1);
        }
      }
      visiting.delete(parent);
    };
    visit(id, 0);
    return result;
  },
}));

useLibraryStore.subscribe(schedulePersist);

async function finishLibraryHydrate(
  allowPersist: boolean,
  generation: number,
  expectedUserId: string | null,
) {
  try {
    if (!isHydrateStillCurrent(generation, expectedUserId)) {
      return;
    }
    const cleaned = sanitizeSnapshot(snapshotFrom(useLibraryStore.getState()));
    useLibraryStore.setState({
      tracks: cleaned.tracks,
      folders: cleaned.folders,
      albums: cleaned.albums,
      playlists: cleaned.playlists,
      smartPlaylists: cleaned.smartPlaylists,
      markersByTrackId: cleaned.markersByTrackId,
      keptAudioNames: cleaned.keptAudioNames ?? [],
      removedAlbumIds: cleaned.removedAlbumIds ?? [],
      removedDriveFolderIds: cleaned.removedDriveFolderIds ?? [],
    });
    const { tracks, markersByTrackId: currentMarkers } = useLibraryStore.getState();
    const migrated = await migrateTracksToAudioFolder(tracks);
    if (!isHydrateStillCurrent(generation, expectedUserId)) {
      return;
    }
    const extras = await scanAudioFolder(migrated, useLibraryStore.getState().keptAudioNames);
    if (!isHydrateStillCurrent(generation, expectedUserId)) {
      return;
    }
    const markersByTrackId = { ...currentMarkers };
    for (const bundle of extras) {
      markersByTrackId[bundle.track.id] = bundle.markers;
    }
    const live = useLibraryStore.getState();
    const collapsed = collapseAndHealDriveDuplicates(
      [...migrated, ...extras.map((bundle) => bundle.track)],
      live.albums,
      live.folders,
      live.playlists,
    );
    useLibraryStore.setState({
      tracks: collapsed.tracks,
      albums: collapsed.albums,
      markersByTrackId,
    });
    // persistReady is still false here — schedulePersist is a no-op until hydrate
    // sets it. Outer hydrate persists only when allowPersist is true.
    if (allowPersist && extras.length > 0) {
      schedulePersist();
    }
  } catch {
    // file system busy (iCloud, Files) — keep snapshot already loaded
  }
}
