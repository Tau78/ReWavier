import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useFocusEffect, useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  applyPendingRemoteAudioUpdates,
  peekDriveAlbum,
  refreshAlbumDriveRole,
  syncDriveAlbum,
  type DriveAlbumPeek,
  type SyncDriveAlbumResult,
} from '../../cloud/syncEngine';
import { DRIVE_SLOW_MESSAGE, isDriveSlowError } from '../../domain/albumRefresh';
import { canWriteWithRole, folderRoleLine, roleOfAlbum } from '../../domain/folderRole';
import { albumSyncProgressLabel } from '../../domain/albumSyncProgress';
import { orderedAlbumItemIds } from '../../domain/albumOrder';
import { playableAlbumTrackIds, versionFolderById, type AlbumListReorderItem } from '../../domain/albumVersions';
import { isDownloaded } from '../../domain/audioFormats';
import {
  collectionDownloadLabel,
  collectionDownloadVisual,
  isDownloadPausedError,
} from '../../domain/collectionDownloadVisual';
import type { Album, AlbumVersionFolder, CollectionKind } from '../../domain/library';
import { collectionResumeKey } from '../../domain/playbackResume';
import { isSeparatorId, isVersionFolderId } from '../../domain/library';
import { noteAuthorDots } from '../../domain/markers';
import type { Track } from '../../domain/models';
import { recoverAudioRelative } from '../../files/libraryUris';
import { hydratePlaybackPersist } from '../../files/playbackPersist';
import type { RootStackParamList } from '../../navigation/types';
import { isCollectionDownloadBusy, useDownloadProgressStore } from '../../store/downloadProgressStore';
import { flushLibraryPersist, useLibraryStore } from '../../store/libraryStore';
import {
  ingestMentionsForAlbum,
  useNotificationStore,
} from '../../store/notificationStore';
import { usePlayerStore } from '../../store/playerStore';
import { useSyncStore } from '../../store/syncStore';
import { colors, layout } from '../../theme/colors';
import { EmptyGraphic, KindRow } from '../../theme/graphics';
import { AlbumNotificationBell } from './AlbumNotificationBell';
import { AlbumMembersSection } from './AlbumMembersSection';
import { CollectionMarkers } from './CollectionMarkers';
import { CollectionDownloadButton } from './CollectionDownloadButton';
import { AlbumHero, albumListMeta } from './AlbumHero';
import { AlbumDocuments } from './AlbumDocuments';
import { AlbumNotes } from './AlbumNotes';
import { AlbumSeparatorRow, SEPARATOR_ROW_HEIGHT } from './AlbumSeparatorRow';
import { CollectionPlayer } from './CollectionPlayer';
import {
  ensurePlayableAndOpen,
  fromStartOptions,
  playQueue,
  restoreCollectionPlayback,
} from './openTrack';
import { type DropRole, ReorderableTrackList } from './ReorderableTrackList';
import { TrackRow } from './TrackRow';
import { VersionFolderRow } from './VersionFolderRow';
import { useLibraryActions } from './useLibraryActions';

type ReorderFields = {
  rowHeight?: number;
  draggable?: boolean;
  dropRole?: DropRole;
  packWithChildren?: boolean;
  packParentId?: string;
};

type ListItem =
  | ({
      id: string;
      type: 'track';
      track: Track;
    } & ReorderFields)
  | ({
      id: string;
      type: 'separator';
      name: string;
      rowHeight: number;
    } & ReorderFields)
  | ({
      id: string;
      type: 'versions';
      folder: AlbumVersionFolder;
    } & ReorderFields)
  | ({
      id: string;
      type: 'version-track';
      track: Track;
      folderId: string;
    } & ReorderFields);

const VERSION_HEADER_ROW = 60;

function albumListItems(
  album: Album,
  tracks: Track[],
  openVersionIds: Record<string, boolean>,
): ListItem[] {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  const names = new Map((album.separators ?? []).map((item) => [item.id, item.name]));
  const items: ListItem[] = [];
  for (const itemId of orderedAlbumItemIds(album, tracks)) {
    const name = names.get(itemId);
    if (name != null || isSeparatorId(itemId)) {
      items.push({
        id: itemId,
        type: 'separator',
        name: name ?? 'Separatore',
        rowHeight: SEPARATOR_ROW_HEIGHT,
        dropRole: 'none',
      });
      continue;
    }
    const folder = versionFolderById(album, itemId);
    if (folder) {
      const open = openVersionIds[folder.id] === true;
      items.push({
        id: itemId,
        type: 'versions',
        folder,
        rowHeight: VERSION_HEADER_ROW,
        // Open or closed: move the pack (header + open children stay together).
        packWithChildren: true,
        dropRole: 'folder',
      });
      if (open) {
        for (const trackId of folder.trackIds) {
          const track = byId.get(trackId);
          if (track) {
            items.push({
              id: track.id,
              type: 'version-track',
              track,
              folderId: folder.id,
              packParentId: folder.id,
              dropRole: 'folder',
            });
          }
        }
      }
      continue;
    }
    if (isVersionFolderId(itemId)) {
      continue;
    }
    const track = byId.get(itemId);
    if (track) {
      items.push({ id: itemId, type: 'track', track, dropRole: 'group' });
    }
  }
  return items;
}

type Nav = NativeStackNavigationProp<RootStackParamList, 'Collection'>;
type Route = RouteProp<RootStackParamList, 'Collection'>;

const KIND_LABEL: Record<CollectionKind, string> = {
  folder: 'Playlist',
  album: 'Album',
  playlist: 'Playlist',
  smart: 'Condizioni',
};

export function CollectionScreen() {
  const navigation = useNavigation<Nav>();
  const { kind, id } = useRoute<Route>().params;
  const folders = useLibraryStore((s) => s.folders);
  const albums = useLibraryStore((s) => s.albums);
  const playlists = useLibraryStore((s) => s.playlists);
  const smartPlaylists = useLibraryStore((s) => s.smartPlaylists);
  const markersByTrackId = useLibraryStore((s) => s.markersByTrackId);
  const allTracks = useLibraryStore((s) => s.tracks);
  const downloadingIds = useLibraryStore((s) => s.downloadingIds);
  const albumSync = useDownloadProgressStore((s) => s.albumSync);
  const [frozenAlbumTrackIds, setFrozenAlbumTrackIds] = useState<string[] | null>(null);
  useEffect(() => {
    if (kind === 'album' && albumSync?.albumId === id) {
      setFrozenAlbumTrackIds((current) => {
        if (current) {
          return current;
        }
        const live = albums.find((item) => item.id === id);
        return live?.trackIds ? [...live.trackIds] : null;
      });
      return;
    }
    setFrozenAlbumTrackIds(null);
  }, [albumSync?.albumId, id, kind, albums]);
  const tracks = useMemo(
    () => useLibraryStore.getState().tracksIn(kind, id),
    [kind, id, folders, albums, playlists, smartPlaylists, markersByTrackId, allTracks],
  );
  const childFolders = useMemo(
    () => (kind === 'folder' ? folders.filter((folder) => folder.parentId === id) : []),
    [kind, id, folders],
  );
  const actions = useLibraryActions(kind === 'folder' ? id : null, (openedKind, openedId) => {
    navigation.push('Collection', { kind: openedKind, id: openedId });
  });

  const title =
    kind === 'folder'
      ? folders.find((item) => item.id === id)?.name
      : kind === 'album'
        ? albums.find((item) => item.id === id)?.name
        : kind === 'playlist'
          ? playlists.find((item) => item.id === id)?.name
          : smartPlaylists.find((item) => item.id === id)?.name;

  const [dragging, setDragging] = useState(false);
  const [openVersionIds, setOpenVersionIds] = useState<Record<string, boolean>>({});
  const album = kind === 'album' ? albums.find((item) => item.id === id) : undefined;
  const albumForList = useMemo(() => {
    if (!album) {
      return undefined;
    }
    if (kind === 'album' && albumSync?.albumId === id && frozenAlbumTrackIds) {
      return { ...album, trackIds: frozenAlbumTrackIds };
    }
    return album;
  }, [album, albumSync?.albumId, id, kind, frozenAlbumTrackIds]);
  const albumWritable = canWriteWithRole(roleOfAlbum(album));
  const canReorder = kind !== 'smart' && albumWritable;
  const isDriveAlbum = album?.origin === 'drive';
  const syncStatus = useSyncStore((s) => s.status);
  const [pulling, setPulling] = useState(false);
  const [showAlbumInfo, setShowAlbumInfo] = useState(false);
  /** True while Aggiorna is checking Drive / importing — drives button spinner. */
  const [albumRefreshBusy, setAlbumRefreshBusy] = useState(false);
  const albumRefreshJobRef = useRef<Promise<void> | null>(null);
  const reportRefreshWhenDoneRef = useRef(false);
  /** Ignore a second Aggiorna/pull while the result alert is still up. */
  const refreshCooldownUntilRef = useRef(0);
  const peekJobRef = useRef<Promise<DriveAlbumPeek> | null>(null);
  const heldFileUriRef = useRef<Map<string, string>>(new Map());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const downloadActive = useDownloadProgressStore((s) => s.active);
  const downloadMode = useDownloadProgressStore((s) => s.mode);
  const downloadQueueIds = useDownloadProgressStore((s) => s.queueIds);
  const driveNews = useDownloadProgressStore((s) => s.driveNewsById[id] ?? 0);
  const collectionBusy = downloadActive && downloadMode === 'collection';
  const blockedIds = useMemo(
    () => (collectionBusy ? new Set(downloadQueueIds) : new Set<string>()),
    [collectionBusy, downloadQueueIds],
  );
  const peekAlbum = useCallback(async (): Promise<DriveAlbumPeek> => {
    const empty: DriveAlbumPeek = { newRemoteCount: 0, changedTrackIds: [] };
    // Allow peek while syncing — returning empty made Aggiorna look dead.
    if (!isDriveAlbum || isCollectionDownloadBusy() || albumRefreshJobRef.current) {
      return empty;
    }
    if (peekJobRef.current) {
      return peekJobRef.current;
    }
    const job = (async () => {
      await flushLibraryPersist();
      useLibraryStore.getState().reattachLocalAudio();
      return await peekDriveAlbum(id);
    })();
    peekJobRef.current = job;
    try {
      return await job;
    } finally {
      if (peekJobRef.current === job) {
        peekJobRef.current = null;
      }
    }
  }, [isDriveAlbum, id]);
  const refreshFromDrive = useCallback(async () => {
    try {
      await peekAlbum();
    } catch {
      // The Aggiorna button pulses when peek finds news; no text on the page.
    }
  }, [peekAlbum]);
  useFocusEffect(
    useCallback(() => {
      if (isDriveAlbum) {
        void refreshAlbumDriveRole(id);
        if (!albumRefreshJobRef.current) {
          void refreshFromDrive();
        }
        // Resume any replace left pending (e.g. after pause or a previous build).
        const pendingIds = useLibraryStore
          .getState()
          .tracksIn('album', id)
          .filter((track) => track.pendingRemoteUpdate === true)
          .map((track) => track.id);
        if (pendingIds.length > 0) {
          void applyPendingRemoteAudioUpdates(pendingIds);
        }
      }
      return () => {
        if (mountedRef.current) {
          setPulling(false);
        }
      };
    }, [isDriveAlbum, id, refreshFromDrive]),
  );
  const displayTracks = useMemo(() => {
    const held = heldFileUriRef.current;
    const nextHeld = syncStatus === 'syncing' ? new Map(held) : new Map<string, string>();
    const mapped = tracks.map((track) => {
      const recovered = recoverAudioRelative(track);
      const fileUri =
        recovered.fileUri || (syncStatus === 'syncing' ? held.get(track.id) : undefined);
      if (fileUri) {
        nextHeld.set(track.id, fileUri);
        return {
          ...track,
          fileUri,
          inboxUri: recovered.inboxUri ?? track.inboxUri,
          downloaded: true,
        };
      }
      if (isDownloaded(track) && track.fileUri) {
        nextHeld.set(track.id, track.fileUri);
      }
      return track;
    });
    heldFileUriRef.current = nextHeld;
    return mapped;
  }, [tracks, syncStatus]);
  const listItems = useMemo<ListItem[]>(
    () =>
      albumForList
        ? albumListItems(albumForList, displayTracks, openVersionIds)
        : displayTracks.map((track) => ({ id: track.id, type: 'track' as const, track })),
    [albumForList, displayTracks, openVersionIds],
  );
  const albumSyncLabel =
    kind === 'album' && albumSync?.albumId === id
      ? albumSyncProgressLabel(albumSync.phase, albumSync.done, albumSync.total)
      : null;
  const listItemsRef = useRef(listItems);
  listItemsRef.current = listItems;
  const trackIds = useMemo(
    () => (album ? playableAlbumTrackIds(album) : tracks.map((track) => track.id)),
    [album, tracks],
  );
  const collectionKey =
    kind === 'album' || kind === 'playlist' || kind === 'folder'
      ? collectionResumeKey(kind, id)
      : undefined;
  useFocusEffect(
    useCallback(() => {
      if (!collectionKey || trackIds.length === 0) {
        return;
      }
      let cancelled = false;
      void hydratePlaybackPersist().then(() => {
        if (!cancelled) {
          restoreCollectionPlayback(collectionKey, trackIds);
        }
      });
      if (kind === 'album') {
        void useNotificationStore
          .getState()
          .hydrate()
          .then(() => {
            if (!cancelled) {
              ingestMentionsForAlbum(id);
            }
          });
      }
      return () => {
        cancelled = true;
      };
    }, [collectionKey, trackIds, kind, id]),
  );
  const playerTrackId = usePlayerStore((s) => s.track.id);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isPlayingThisAlbum =
    Boolean(album) && isPlaying && tracks.some((track) => track.id === playerTrackId);
  const subtitle =
    kind === 'album'
      ? album?.origin === 'drive'
        ? `Drive · ${album.trackIds.length} tracce`
        : album?.artist || `${album?.trackIds.length ?? 0} tracce`
      : kind === 'smart'
        ? `${smartPlaylists.find((item) => item.id === id)?.conditions?.length ?? 0} regole`
        : `${tracks.length} tracce`;

  const downloadKind = kind === 'folder' ? 'folder' : 'album';
  const downloadVisual = collectionDownloadVisual({
    active: collectionBusy,
    missingLocal: displayTracks.some((track) => !isDownloaded(track)),
    // Only brand-new Drive files. Byte replaces download in the background (no Aggiorna).
    driveHasNews: driveNews > 0,
  });
  const downloadButtonBusy = albumRefreshBusy || collectionBusy;
  const alreadyHereMessage =
    kind === 'folder'
      ? 'Tutti i brani di questa playlist sono già qui.'
      : 'Tutti i brani di questo album sono già qui.';
  const reportCollectionError = (error: unknown) => {
    if (isDownloadPausedError(error)) {
      return;
    }
    if (isDriveSlowError(error)) {
      Alert.alert('Drive', DRIVE_SLOW_MESSAGE);
      return;
    }
    const raw = error instanceof Error ? error.message : '';
    const technical =
      /file:\/\/|Illegal character|HostFunction|java\.lang|downloadAsync|does not exist/i.test(raw);
    Alert.alert(
      'Download',
      raw && !technical ? raw : 'Questo brano non è arrivato sul telefono. Riprova.',
    );
  };
  const applyCollectionNews = (options?: { fromButton?: boolean }) => {
    const fromButton = options?.fromButton === true;
    if (Date.now() < refreshCooldownUntilRef.current) {
      return;
    }
    if (fromButton) {
      reportRefreshWhenDoneRef.current = true;
    }
    if (albumRefreshJobRef.current) {
      return;
    }
    const job = (async () => {
      if (mountedRef.current) {
        setAlbumRefreshBusy(true);
      }
      const trackCountBefore = useLibraryStore
        .getState()
        .tracksIn(kind === 'folder' ? 'folder' : 'album', id).length;
      try {
        let syncResult: SyncDriveAlbumResult = {
          added: 0,
          removed: 0,
          versioned: 0,
          notesPulled: 0,
        };
        if (isDriveAlbum) {
          syncResult = await syncDriveAlbum(id);
        }
        if (!mountedRef.current) {
          return;
        }
        if (syncResult.skipped === 'no-google') {
          if (reportRefreshWhenDoneRef.current) {
            Alert.alert('Drive', 'Collega Google per aggiornare questo album.');
          }
          return;
        }
        if (useDownloadProgressStore.getState().pauseRequested) {
          return;
        }
        const playingId = usePlayerStore.getState().track.id;
        const inAlbum = new Set(
          useLibraryStore
            .getState()
            .tracksIn(kind === 'folder' ? 'folder' : 'album', id)
            .map((track) => track.id),
        );
        const pendingAll = useLibraryStore
          .getState()
          .tracks.filter(
            (track) =>
              inAlbum.has(track.id) &&
              (!isDownloaded(track) || track.pendingRemoteUpdate === true),
          );
        const skippedPlaying = Boolean(
          playingId && pendingAll.some((track) => track.id === playingId),
        );
        const pending = pendingAll.filter((track) => track.id !== playingId);
        let downloaded = 0;
        if (pending.length > 0) {
          useDownloadProgressStore.getState().beginCollection(pending.map((track) => track.id));
          try {
            if (!useDownloadProgressStore.getState().pauseRequested) {
              downloaded = await useLibraryStore.getState().downloadCollection(downloadKind, id, {
                reuseSession: true,
              });
            }
          } finally {
            useDownloadProgressStore.getState().end();
          }
        }
        if (isDriveAlbum) {
          await peekDriveAlbum(id).catch(() => undefined);
        }
        if (!mountedRef.current || !reportRefreshWhenDoneRef.current) {
          return;
        }
        const trackCountAfter = useLibraryStore
          .getState()
          .tracksIn(kind === 'folder' ? 'folder' : 'album', id).length;
        const addedNow = Math.max(0, trackCountAfter - trackCountBefore);
        if (skippedPlaying && downloaded === 0 && addedNow === 0) {
          Alert.alert(
            'Aggiorna',
            'Il brano in ascolto non è stato aggiornato. Quando lo fermi, tocca di nuovo Aggiorna.',
          );
          return;
        }
        const stillPending = useLibraryStore
          .getState()
          .tracks.filter(
            (track) =>
              inAlbum.has(track.id) &&
              track.id !== playingId &&
              (!isDownloaded(track) || track.pendingRemoteUpdate === true),
          ).length;
        if (addedNow > 0) {
          Alert.alert(
            'Drive',
            addedNow === 1
              ? 'Ho aggiunto 1 brano nuovo dall’album su Drive.'
              : `Ho aggiunto ${addedNow} brani nuovi dall’album su Drive.`,
          );
          return;
        }
        if (downloaded > 0 || syncResult.versioned > 0) {
          Alert.alert(
            'Drive',
            stillPending > 0
              ? 'Album aggiornato. Qualche brano non è ancora arrivato: tocca di nuovo Aggiorna.'
              : 'Album aggiornato. I brani nuovi o modificati sono sul telefono.',
          );
          return;
        }
        if (syncResult.notesPulled > 0) {
          Alert.alert(
            'Drive',
            syncResult.notesPulled === 1
              ? 'Ho portato 1 appunto dai compagni.'
              : `Ho portato ${syncResult.notesPulled} appunti dai compagni.`,
          );
          return;
        }
        Alert.alert('Sul telefono', alreadyHereMessage);
      } catch (error) {
        useDownloadProgressStore.getState().end();
        if (mountedRef.current) {
          reportCollectionError(error);
        }
      } finally {
        reportRefreshWhenDoneRef.current = false;
        refreshCooldownUntilRef.current = Date.now() + 2000;
        useDownloadProgressStore.getState().clearPauseRequested();
        if (mountedRef.current) {
          setAlbumRefreshBusy(false);
        }
      }
    })().finally(() => {
      if (albumRefreshJobRef.current === job) {
        albumRefreshJobRef.current = null;
      }
    });
    albumRefreshJobRef.current = job;
  };
  const startCollectionDownload = () => {
    if (downloadVisual === 'pause') {
      useDownloadProgressStore.getState().requestPause();
      return;
    }
    if (albumRefreshBusy || albumRefreshJobRef.current) {
      return;
    }
    if (isDriveAlbum) {
      applyCollectionNews({ fromButton: true });
      return;
    }
    if (downloadButtonBusy) {
      return;
    }
    if (displayTracks.length === 0) {
      Alert.alert('Download', 'Non c’è nessun brano da scaricare.');
      return;
    }
    void useLibraryStore
      .getState()
      .downloadCollection(downloadKind, id)
      .catch(reportCollectionError);
  };
  const downloadLabel = collectionDownloadLabel(downloadVisual, downloadKind);
  const warnBlocked = () => {
    Alert.alert('Ascolto', 'Aspetta: questo brano si sta aggiornando.');
  };

  const playAlbum = () => {
    if (isPlayingThisAlbum) {
      usePlayerStore.getState().pause();
      return;
    }
    if (playerTrackId && tracks.some((track) => track.id === playerTrackId)) {
      usePlayerStore.getState().play();
      return;
    }
    void hydratePlaybackPersist().then(() => {
      if (playQueue(trackIds, collectionKey ? { collectionKey } : undefined)) {
        return;
      }
      Alert.alert(
        'Ascolto',
        tracks.length === 0
          ? 'Questo album è vuoto. Aggiungi un audio e poi tocca Play.'
          : 'Nessuna traccia è ancora ascoltabile. Scaricala sul telefono e riprova.',
      );
    });
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable
          onPress={() => navigation.goBack()}
          hitSlop={layout.hitSlop}
          accessibilityRole="button"
          accessibilityLabel="Indietro"
        >
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <View style={styles.headerText}>
          {kind === 'album' ? (
            <View style={styles.headerAlbumLine}>
              <KindRow label={KIND_LABEL[kind]} />
              <Text style={styles.headerAlbumName} numberOfLines={1}>
                {title ?? 'Senza nome'}
              </Text>
            </View>
          ) : (
            <>
              <KindRow label={KIND_LABEL[kind]} />
              <Text style={styles.title} numberOfLines={1}>
                {title ?? 'Senza nome'}
              </Text>
              <Text style={styles.subtitle}>{subtitle}</Text>
            </>
          )}
        </View>
        {kind === 'smart' ? (
          <Pressable
            onPress={() => navigation.navigate('Conditions', { id })}
            hitSlop={layout.hitSlop}
          >
            <Text style={styles.edit}>Modifica</Text>
          </Pressable>
        ) : kind === 'album' ? (
          <View style={styles.headerButtons}>
            <AlbumNotificationBell albumId={id} queueIds={trackIds} />
            <CollectionDownloadButton
              visual={downloadVisual}
              busy={downloadButtonBusy}
              busyLabel={
                albumRefreshBusy && !collectionBusy ? 'Aggiornamento in corso' : 'Download in corso'
              }
              idleLabel={downloadLabel}
              onPress={startCollectionDownload}
            />
            <Pressable
              onPress={() => actions.openAlbumMenu(id)}
              style={({ pressed }) => [styles.plus, pressed && styles.plusPressed]}
              accessibilityRole="button"
              accessibilityLabel="Album"
            >
              <Text style={styles.plusGlyph}>＋</Text>
            </Pressable>
          </View>
        ) : kind === 'folder' ? (
          <View style={styles.headerButtons}>
            <CollectionDownloadButton
              visual={downloadVisual}
              busy={downloadButtonBusy}
              busyLabel="Download in corso"
              idleLabel={downloadLabel}
              onPress={startCollectionDownload}
            />
            <Pressable
              onPress={() => actions.openFolderCreateMenu()}
              style={({ pressed }) => [styles.plus, pressed && styles.plusPressed]}
              accessibilityRole="button"
              accessibilityLabel="Nuovo"
            >
              <Text style={styles.plusGlyph}>＋</Text>
            </Pressable>
          </View>
        ) : kind === 'playlist' ? (
          <Pressable
            onPress={() => actions.openPlaylistMenu(id)}
            style={({ pressed }) => [styles.plus, pressed && styles.plusPressed]}
            accessibilityRole="button"
            accessibilityLabel="Playlist"
          >
            <Text style={styles.plusGlyph}>⋯</Text>
          </Pressable>
        ) : (
          <View style={styles.editSpacer} />
        )}
      </View>

      <View style={styles.scrollHost}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        scrollEnabled={!dragging}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          isDriveAlbum ? (
            <RefreshControl
              refreshing={pulling}
              onRefresh={() => {
                if (
                  !mountedRef.current ||
                  albumRefreshBusy ||
                  albumRefreshJobRef.current ||
                  Date.now() < refreshCooldownUntilRef.current
                ) {
                  return;
                }
                setPulling(true);
                // Full album refresh (import new + download changes), not peek-only.
                applyCollectionNews({ fromButton: false });
                const wait = albumRefreshJobRef.current;
                void (wait ?? Promise.resolve()).finally(() => {
                  if (mountedRef.current) {
                    setPulling(false);
                  }
                });
              }}
              tintColor={colors.accent}
              colors={[colors.accent]}
            />
          ) : undefined
        }
      >
        {album ? (
          <AlbumHero
            album={album}
            isPlayingThisAlbum={isPlayingThisAlbum}
            onPlay={playAlbum}
          />
        ) : null}
        {album ? (
          <View style={styles.toolbar}>
            {canReorder && listItems.length > 1 ? (
              <Pressable
                onPress={() => useLibraryStore.getState().sortCollectionAlphabetically(kind, id)}
                style={({ pressed }) => [styles.sortIconBtn, pressed && styles.sortBtnPressed]}
                accessibilityRole="button"
                accessibilityLabel="Ordina per nome"
              >
                <Text style={styles.sortGlyph}>A→Z</Text>
              </Pressable>
            ) : null}
            <Text style={styles.toolbarMeta} numberOfLines={1}>
              {albumSyncLabel ?? albumListMeta(album, tracks.length)}
            </Text>
            <Pressable
              onPress={() => setShowAlbumInfo((open) => !open)}
              hitSlop={layout.hitSlop}
              accessibilityRole="button"
              accessibilityLabel={showAlbumInfo ? 'Nascondi info album' : 'Info album'}
              accessibilityState={{ expanded: showAlbumInfo }}
              style={({ pressed }) => [styles.infoBtn, pressed && styles.infoBtnPressed]}
            >
              <Text style={styles.infoGlyph}>i</Text>
            </Pressable>
          </View>
        ) : null}
        {album && showAlbumInfo ? (
          <View style={styles.infoCard}>
            {album.driveFolderId ? (
              <Text style={styles.infoLine}>{folderRoleLine(roleOfAlbum(album))}</Text>
            ) : null}
            {isDriveAlbum ? (
              <Text style={styles.infoLine}>
                Se il pulsante in alto pulsa, c’è qualcosa da scaricare. Toccalo, oppure trascina in
                basso.
              </Text>
            ) : null}
            {canReorder && listItems.length > 1 ? (
              <Text style={styles.infoLine}>
                Tieni premuto e trascina: sopra o sotto compare “Sposta qui”. Al centro di un altro
                brano: “Crea cartella”. Sopra una cartella chiusa: “Metti nella cartella”. Fuori dalla
                cartella: lo stacchi.
              </Text>
            ) : null}
            <AlbumMembersSection album={album} markersByTrackId={markersByTrackId} />
          </View>
        ) : null}
        {album ? (
          <CollectionMarkers
            tracks={tracks}
            markersByTrackId={markersByTrackId}
            memberColors={album.memberColors}
          />
        ) : null}
        {!album && canReorder && listItems.length > 1 ? (
          <Text style={styles.hint}>Tieni premuto una traccia e trascinala per riordinare.</Text>
        ) : null}
        {!album && canReorder && listItems.length > 1 ? (
          <Pressable
            onPress={() => useLibraryStore.getState().sortCollectionAlphabetically(kind, id)}
            style={({ pressed }) => [styles.sortBtn, pressed && styles.sortBtnPressed]}
            accessibilityRole="button"
            accessibilityLabel="Riordina in ordine alfabetico"
          >
            <Text style={styles.sortGlyph}>A→Z</Text>
            <Text style={styles.sortLabel}>Ordina per nome</Text>
          </Pressable>
        ) : null}
        {childFolders.length > 0 ? (
          <View style={[styles.card, styles.cardGap]}>
            {childFolders.map((folder) => (
              <Pressable
                key={folder.id}
                onPress={() => navigation.push('Collection', { kind: 'folder', id: folder.id })}
                onLongPress={() => actions.openFolderMenu(folder)}
                delayLongPress={280}
                style={styles.subfolder}
              >
                <Text style={styles.subfolderName}>{folder.name}</Text>
                <Text style={styles.subfolderMeta}>{folder.trackIds.length} tracce</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <View style={styles.card}>
          {listItems.length === 0 ? (
            <View style={styles.emptyBox}>
              <EmptyGraphic />
              <Text style={styles.empty}>
                {kind === 'smart'
                  ? 'Nessuna traccia soddisfa queste condizioni.'
                  : 'Questa raccolta è vuota. Tieni premuto per i comandi, o importa un audio.'}
              </Text>
            </View>
          ) : (
            <ReorderableTrackList
              items={listItems}
              enabled={canReorder}
              onDraggingChange={setDragging}
              onReorder={(itemIds) => {
                if (!album) {
                  useLibraryStore.getState().setCollectionOrder(kind, id, itemIds);
                  return;
                }
                const meta = new Map(listItemsRef.current.map((item) => [item.id, item]));
                const reorderItems: AlbumListReorderItem[] = itemIds.map((itemId) => {
                  const item = meta.get(itemId);
                  if (item?.type === 'version-track') {
                    return { id: itemId, kind: 'version-track', folderId: item.folderId };
                  }
                  return { id: itemId, kind: 'top' };
                });
                useLibraryStore.getState().reorderAlbumList(id, reorderItems);
              }}
              onDropOn={
                album
                  ? (sourceId, targetId) =>
                      useLibraryStore.getState().dropAlbumVersion(album.id, sourceId, targetId)
                  : undefined
              }
              renderItem={(item) =>
                item.type === 'separator' ? (
                  <AlbumSeparatorRow
                    name={item.name}
                    onPress={() => actions.openSeparatorMenu(id, item.id, item.name)}
                  />
                ) : item.type === 'versions' ? (
                  <VersionFolderRow
                    folder={item.folder}
                    tracks={item.folder.trackIds
                      .map((trackId) => tracks.find((track) => track.id === trackId))
                      .filter((track): track is Track => track != null)}
                    open={openVersionIds[item.folder.id] === true}
                    embedChildren={false}
                    swipeEnabled={!dragging}
                    playerTrackId={playerTrackId}
                    noteAuthorsOf={(trackId) =>
                      noteAuthorDots(markersByTrackId[trackId] ?? [], album?.memberColors)
                    }
                    downloadingOf={(trackId) => downloadingIds[trackId] != null}
                    blockedOf={(trackId) => blockedIds.has(trackId)}
                    onToggle={() =>
                      setOpenVersionIds((current) => ({
                        ...current,
                        [item.folder.id]: !current[item.folder.id],
                      }))
                    }
                    onPlayChosen={() => {
                      const chosenId = item.folder.chosenId;
                      if (blockedIds.has(chosenId)) {
                        warnBlocked();
                        return;
                      }
                      void ensurePlayableAndOpen(chosenId, trackIds, {
                        autoPlay: true,
                        resumeKey: collectionKey,
                      }).then((opened) => {
                        if (!opened) {
                          Alert.alert('Ascolto', 'Questo brano non è ancora arrivato. Riprova tra un attimo.');
                        }
                      });
                    }}
                    onPlayVersion={(track) => {
                      if (blockedIds.has(track.id)) {
                        warnBlocked();
                        return;
                      }
                      useLibraryStore.getState().chooseAlbumVersion(id, item.folder.id, track.id);
                      void ensurePlayableAndOpen(track.id, trackIds, {
                        autoPlay: true,
                        resumeKey: collectionKey,
                      }).then((opened) => {
                        if (!opened) {
                          Alert.alert('Ascolto', 'Questo brano non è ancora arrivato. Riprova tra un attimo.');
                        }
                      });
                    }}
                    onMenu={() => actions.openVersionFolderMenu(id, item.folder)}
                    onVersionMenu={(track) => actions.openTrackMenu(track)}
                    onSwipeDelete={(track) => actions.confirmDeleteTrack(track)}
                  />
                ) : item.type === 'version-track' ? (
                  <View style={styles.versionChild}>
                    <TrackRow
                      track={item.track}
                      hideArtist
                      active={
                        item.track.id === playerTrackId ||
                        versionFolderById(album!, item.folderId)?.chosenId === item.track.id
                      }
                      noteAuthors={noteAuthorDots(markersByTrackId[item.track.id] ?? [])}
                      downloading={downloadingIds[item.track.id] != null}
                      blocked={blockedIds.has(item.track.id)}
                      swipeEnabled={!dragging}
                      onPress={() => {
                        if (blockedIds.has(item.track.id)) {
                          warnBlocked();
                          return;
                        }
                        useLibraryStore.getState().chooseAlbumVersion(id, item.folderId, item.track.id);
                        void ensurePlayableAndOpen(item.track.id, trackIds, {
                          autoPlay: true,
                          resumeKey: collectionKey,
                        }).then(
                          (opened) => {
                            if (!opened) {
                              Alert.alert(
                                'Ascolto',
                                'Questo brano non è ancora arrivato. Riprova tra un attimo.',
                              );
                            }
                          },
                        );
                      }}
                      onDoublePress={() => {
                        if (blockedIds.has(item.track.id)) {
                          warnBlocked();
                          return;
                        }
                        useLibraryStore.getState().chooseAlbumVersion(id, item.folderId, item.track.id);
                        void ensurePlayableAndOpen(
                          item.track.id,
                          trackIds,
                          fromStartOptions({ resumeKey: collectionKey }),
                        ).then((opened) => {
                          if (!opened) {
                            Alert.alert(
                              'Ascolto',
                              'Questo brano non è ancora arrivato. Riprova tra un attimo.',
                            );
                          }
                        });
                      }}
                      onArtwork={() => actions.pickTrackArtwork(item.track)}
                      onMenu={() => actions.openTrackMenu(item.track)}
                      onSwipeDelete={() => actions.confirmDeleteTrack(item.track)}
                      onDownload={() => {
                        void useLibraryStore.getState().downloadTrack(item.track.id).catch((error) => {
                          Alert.alert(
                            'Download',
                            error instanceof Error ? error.message : 'Download non riuscito',
                          );
                        });
                      }}
                    />
                  </View>
                ) : (
                  <TrackRow
                    track={item.track}
                    hideArtist={kind === 'album'}
                    active={item.track.id === playerTrackId}
                    noteAuthors={noteAuthorDots(markersByTrackId[item.track.id] ?? [])}
                    downloading={downloadingIds[item.track.id] != null}
                    blocked={blockedIds.has(item.track.id)}
                    swipeEnabled={!dragging}
                    onPress={() => {
                      if (blockedIds.has(item.track.id)) {
                        warnBlocked();
                        return;
                      }
                      void ensurePlayableAndOpen(item.track.id, trackIds, {
                        autoPlay: kind === 'album' || kind === 'folder',
                        resumeKey: collectionKey,
                      }).then((opened) => {
                        if (opened) {
                          usePlayerStore.getState().setDockExpanded(true);
                          return;
                        }
                        Alert.alert(
                          'Ascolto',
                          'Questo brano non è ancora arrivato. Riprova tra un attimo.',
                        );
                      });
                    }}
                    onDoublePress={() => {
                      if (blockedIds.has(item.track.id)) {
                        warnBlocked();
                        return;
                      }
                      void ensurePlayableAndOpen(
                        item.track.id,
                        trackIds,
                        fromStartOptions({ resumeKey: collectionKey }),
                      ).then((opened) => {
                        if (opened) {
                          usePlayerStore.getState().setDockExpanded(true);
                          return;
                        }
                        Alert.alert(
                          'Ascolto',
                          'Questo brano non è ancora arrivato. Riprova tra un attimo.',
                        );
                      });
                    }}
                    onArtwork={() => actions.pickTrackArtwork(item.track)}
                    onMenu={() => actions.openTrackMenu(item.track)}
                    onSwipeDelete={() => actions.confirmDeleteTrack(item.track)}
                    onDownload={() => {
                      void useLibraryStore.getState().downloadTrack(item.track.id).catch((error) => {
                        Alert.alert(
                          'Download',
                          error instanceof Error ? error.message : 'Download non riuscito',
                        );
                      });
                    }}
                  />
                )
              }
            />
          )}
        </View>
        {album ? (
          <>
            <AlbumNotes albumId={album.id} notes={album.notes} />
            <AlbumDocuments documents={album.documents ?? []} />
          </>
        ) : null}
        {kind === 'folder' ? (
          <CollectionMarkers tracks={tracks} markersByTrackId={markersByTrackId} />
        ) : null}
      </ScrollView>
      </View>
      <CollectionPlayer />
      {actions.modals}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 10,
    gap: 4,
  },
  back: {
    color: colors.textMuted,
    fontSize: 34,
    lineHeight: 36,
    width: 28,
    marginTop: -4,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
  },
  headerAlbumLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    marginTop: 8,
  },
  headerAlbumName: {
    flex: 1,
    minWidth: 0,
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  title: {
    color: colors.text,
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  subtitle: {
    marginTop: 2,
    color: colors.textMuted,
    fontSize: 13,
  },
  edit: {
    color: colors.accent,
    fontSize: 15,
    fontWeight: '700',
    marginTop: 18,
  },
  plus: {
    width: 44,
    height: 44,
    borderRadius: 22,
    marginTop: 4,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plusPressed: {
    opacity: 0.7,
  },
  headerButtons: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  plusGlyph: {
    color: colors.accent,
    fontSize: 22,
    fontWeight: '600',
    marginTop: -2,
  },
  editSpacer: {
    width: 28,
  },
  hint: {
    paddingHorizontal: 20,
    paddingBottom: 8,
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 18,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 2,
    paddingTop: 2,
    paddingBottom: 12,
  },
  toolbarMeta: {
    flex: 1,
    minWidth: 0,
    color: colors.textMuted,
    fontSize: 13,
  },
  sortIconBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  infoBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoBtnPressed: {
    opacity: 0.7,
  },
  infoGlyph: {
    color: colors.textMuted,
    fontSize: 15,
    fontWeight: '700',
    fontStyle: 'italic',
  },
  infoCard: {
    marginBottom: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    gap: 8,
  },
  infoLine: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 18,
  },
  sortBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 8,
    marginBottom: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  sortBtnPressed: {
    opacity: 0.7,
  },
  sortGlyph: {
    color: colors.accent,
    fontSize: 13,
    fontWeight: '700',
  },
  sortLabel: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  scrollHost: {
    flex: 1,
  },
  scroll: {
    paddingHorizontal: 16,
    paddingBottom: 100,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  cardGap: {
    marginBottom: 12,
  },
  subfolder: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  subfolderName: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
  },
  subfolderMeta: {
    color: colors.textMuted,
    fontSize: 12,
  },
  emptyBox: {
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 18,
  },
  empty: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  versionChild: {
    paddingLeft: 18,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
});
