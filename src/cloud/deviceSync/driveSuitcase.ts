import { File } from 'expo-file-system';

import { shouldSkipCloudSync } from '../../auth/demoAccount';
import { getActiveLibraryOwner } from '../../files/libraryOwner';
import { useSessionStore } from '../../store/sessionStore';
import { inboxDirectory } from '../../files/downloads';
import { safeDisplayFileName, safeTempFileName } from '../../files/fileNames';
import { loadDeviceSyncPrefs, saveDeviceSyncPrefs } from '../../files/deviceSyncPersist';
import { audioDirectory } from '../../files/libraryPaths';
import {
  createDriveFolder,
  deleteDriveFile,
  downloadDriveFile,
  findChildByName,
  findFolderByName,
  getDriveFile,
  hasDriveToken,
  listFolderChildren,
  updateDriveFileMedia,
  uploadDriveFile,
  type DriveFile,
} from '../driveApi';
import {
  applyRemoteSnapshot,
  bagFilesWithoutNumberedTwins,
  bagNameIsNumberedTwin,
  claimedCanonicalAudioNames,
  importLooseAudioFiles,
  listLocalBagFiles,
  mimeForBagName,
  writeSnapshotCopy,
} from './localSuitcase';
import { parseLibrarySnapshot } from './parseSnapshot';

const ROOT_NAME = 'ReWavier';
const AUDIO_NAME = 'Audio';
const LIBRARY_NAME = 'library.json';

export type SuitcaseResult = {
  pushed: number;
  pulled: number;
  message: string;
};

export async function ensureDriveLibraryFolders(): Promise<{ rootId: string; audioId: string }> {
  const prefs = await loadDeviceSyncPrefs();
  let rootId = prefs.driveFolderId;
  if (rootId) {
    const existing = await getDriveFile(rootId);
    if (!existing) {
      rootId = undefined;
    }
  }
  if (!rootId) {
    const found = await findFolderByName(ROOT_NAME);
    if (found && found.name.toLowerCase() === ROOT_NAME.toLowerCase()) {
      rootId = found.id;
    } else {
      rootId = (await createDriveFolder(ROOT_NAME)).id;
    }
  }
  let audioId = prefs.driveAudioFolderId;
  if (audioId) {
    const existing = await getDriveFile(audioId);
    if (!existing) {
      audioId = undefined;
    }
  }
  if (!audioId) {
    const found = await findChildByName(rootId, AUDIO_NAME);
    audioId = found?.id ?? (await createDriveFolder(AUDIO_NAME, rootId)).id;
  }
  await saveDeviceSyncPrefs({ ...prefs, driveFolderId: rootId, driveAudioFolderId: audioId });
  return { rootId, audioId };
}

async function upsertFile(folderId: string, name: string, fileUri: string, remote?: DriveFile) {
  const mimeType = mimeForBagName(name);
  if (remote) {
    await updateDriveFileMedia(remote.id, fileUri, mimeType);
    return;
  }
  await uploadDriveFile({ name, folderId, fileUri, mimeType });
}

async function pullFile(remote: DriveFile): Promise<void> {
  const name = safeDisplayFileName(remote.name);
  let dest: File;
  try {
    dest = new File(audioDirectory(), name);
  } catch {
    dest = new File(audioDirectory(), safeTempFileName('bag', remote.id, remote.name));
  }
  if (dest.exists && dest.size != null && remote.size && Number(remote.size) === dest.size) {
    return;
  }
  const tmp = new File(inboxDirectory(), safeTempFileName('bag', remote.id, remote.name));
  const uri = await downloadDriveFile(remote.id, tmp.uri);
  const source = new File(uri);
  if (dest.exists) {
    dest.delete();
  }
  source.copy(dest);
  try {
    tmp.delete();
  } catch {
    // temp already gone
  }
}

function syncStillForOwner(owner: string | null): boolean {
  return (
    getActiveLibraryOwner() === owner &&
    !shouldSkipCloudSync(useSessionStore.getState().user)
  );
}

export async function syncDriveSuitcase(): Promise<SuitcaseResult> {
  if (shouldSkipCloudSync(useSessionStore.getState().user)) {
    return { pushed: 0, pulled: 0, message: '' };
  }
  const owner = getActiveLibraryOwner();
  if (!(await hasDriveToken())) {
    return {
      pushed: 0,
      pulled: 0,
      message: 'Per iPhone e Android collega Google: usa la cartella ReWavier su Drive.',
    };
  }

  const { rootId, audioId } = await ensureDriveLibraryFolders();
  let pushed = 0;
  let pulled = 0;

  if (!syncStillForOwner(owner)) {
    return { pushed: 0, pulled: 0, message: '' };
  }

  const remoteLibrary = await findChildByName(rootId, LIBRARY_NAME);
  if (remoteLibrary) {
    const tmp = new File(inboxDirectory(), 'bag-library.json');
    await downloadDriveFile(remoteLibrary.id, tmp.uri);
    const parsed = await parseLibrarySnapshot(tmp.uri);
    if (tmp.exists) {
      tmp.delete();
    }
    if (parsed) {
      await applyRemoteSnapshot(parsed);
      pulled += 1;
    }
  }

  const remoteFiles = (await listFolderChildren(audioId)).files;
  const remoteByName = new Map(remoteFiles.map((file) => [file.name.toLowerCase(), file]));
  const localFiles = listLocalBagFiles();
  const localByName = new Map(localFiles.map((file) => [file.name.toLowerCase(), file]));
  const claimed = claimedCanonicalAudioNames();

  for (const remote of remoteFiles) {
    if (!syncStillForOwner(owner)) {
      return { pushed: 0, pulled, message: '' };
    }
    // Never re-download leftover "Song 2/3" twins — delete them from the suitcase.
    if (bagNameIsNumberedTwin(remote.name, claimed)) {
      try {
        await deleteDriveFile(remote.id);
      } catch {
        // best-effort remote cleanup
      }
      continue;
    }
    const local = localByName.get(remote.name.toLowerCase());
    if (!local) {
      await pullFile(remote);
      pulled += 1;
      continue;
    }
    if (remote.size && local.size && Number(remote.size) !== local.size && remote.modifiedTime) {
      const remoteMs = Date.parse(remote.modifiedTime);
      if (Number.isFinite(remoteMs)) {
        await pullFile(remote);
        pulled += 1;
      }
    }
  }

  if (!syncStillForOwner(owner)) {
    return { pushed: 0, pulled, message: '' };
  }

  await importLooseAudioFiles();

  for (const local of bagFilesWithoutNumberedTwins(listLocalBagFiles(), claimedCanonicalAudioNames())) {
    const remote = remoteByName.get(local.name.toLowerCase());
    if (remote && remote.size && local.size && Number(remote.size) === local.size) {
      continue;
    }
    await upsertFile(audioId, local.name, local.uri, remote);
    pushed += 1;
  }

  const snapshotUri = new File(inboxDirectory(), 'bag-library-out.json').uri;
  await writeSnapshotCopy(snapshotUri);
  const libraryRemote = await findChildByName(rootId, LIBRARY_NAME);
  await upsertFile(rootId, LIBRARY_NAME, snapshotUri, libraryRemote ?? undefined);
  pushed += 1;
  try {
    new File(snapshotUri).delete();
  } catch {
    // ignore
  }

  const prefs = await loadDeviceSyncPrefs();
  await saveDeviceSyncPrefs({ ...prefs, lastDriveAt: Date.now() });

  return {
    pushed,
    pulled,
    message:
      pulled > 0 || pushed > 1
        ? 'Libreria allineata su Drive. La trovi nella cartella ReWavier.'
        : 'Drive è già in pari.',
  };
}
